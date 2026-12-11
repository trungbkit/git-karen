// Browsing the working copy: the files git sees (tracked, plus untracked ones that are not ignored) and their
// contents, for the file explorer, and saving the files its editor changes.
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use tokio::io::AsyncReadExt;

use super::service::{GitService, Res};
use crate::types::*;

/// Most text the file explorer loads from one file, in bytes; longer files are cut and marked `truncated`.
pub const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;

/// How far into a file git looks for a NUL byte to call it binary (`buffer_is_binary` in git's xdiff).
const BINARY_SNIFF_BYTES: usize = 8000;

fn a(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

/// `path` as a file of the working copy: relative, without `..`, and (after following symlinks) inside the repo.
async fn worktree_file(repo: &str, path: &str) -> Res<PathBuf> {
    let rel = Path::new(path);
    let plain = !path.is_empty() && !path.chars().any(|c| c.is_control()) && rel.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    if !plain {
        return Err(format!("{path}: not a path inside the repository"));
    }
    let root = tokio::fs::canonicalize(repo).await.map_err(|e| format!("{repo}: {e}"))?;
    let full = tokio::fs::canonicalize(root.join(rel)).await.map_err(|e| format!("{path}: {e}"))?;
    if !full.starts_with(&root) {
        return Err(format!("{path} points outside the repository"));
    }
    Ok(full)
}

/// Whether bytes look like a binary file: a NUL byte near the start, as git decides.
pub fn looks_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(BINARY_SNIFF_BYTES)].contains(&0)
}

/// What tells two states of a file apart: its size and modification time.
fn etag_of(meta: &std::fs::Metadata) -> String {
    let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
    format!("{}-{mtime}", meta.len())
}

/// The error `writeFile` returns when the file changed on disk after it was read; the renderer looks for this prefix.
pub const FILE_CHANGED: &str = "FILE_CHANGED";

/// Split a NUL-separated `ls-files -z` listing.
fn split_z(out: &str) -> impl Iterator<Item = &str> {
    out.split('\0').filter(|p| !p.is_empty())
}

impl GitService {
    /// Every file of the working copy git knows about: tracked files still on disk plus untracked files that are
    /// not ignored, sorted. Nested repositories (untracked folders with their own `.git`) are left out.
    pub async fn list_files(&self, repo: &str) -> Res<Vec<String>> {
        let (listed, deleted) = tokio::try_join!(
            self.out(repo, a(&["ls-files", "-z", "--cached", "--others", "--exclude-standard"])),
            self.out(repo, a(&["ls-files", "-z", "--deleted"]))
        )?;
        let gone: HashSet<&str> = split_z(&deleted).collect();
        let mut seen = HashSet::new();
        let mut files: Vec<String> = split_z(&listed).filter(|p| !p.ends_with('/') && !gone.contains(p) && seen.insert(*p)).map(String::from).collect();
        files.sort_unstable();
        Ok(files)
    }

    /// A working-copy file for viewing: its size, whether it is binary and, for text, up to `MAX_TEXT_BYTES` of it.
    pub async fn read_file(&self, repo: &str, path: &str) -> Res<RepoFile> {
        let full = worktree_file(repo, path).await?;
        let meta = tokio::fs::metadata(&full).await.map_err(|e| format!("{path}: {e}"))?;
        if meta.is_dir() {
            return Err(format!("{path} is a folder"));
        }
        let size = meta.len();
        let etag = etag_of(&meta);
        let mut bytes = Vec::with_capacity(size.min(MAX_TEXT_BYTES) as usize);
        let file = tokio::fs::File::open(&full).await.map_err(|e| format!("{path}: {e}"))?;
        file.take(MAX_TEXT_BYTES).read_to_end(&mut bytes).await.map_err(|e| format!("{path}: {e}"))?;
        if looks_binary(&bytes) {
            return Ok(RepoFile { size, binary: true, text: None, truncated: false, utf8: false, etag });
        }
        let truncated = size > bytes.len() as u64;
        let utf8 = std::str::from_utf8(&bytes).is_ok();
        // a cut can split a multi-byte character; lossy decoding turns its start into one replacement char
        let text = String::from_utf8_lossy(&bytes).into_owned();
        Ok(RepoFile { size, binary: false, text: Some(text), truncated, utf8, etag })
    }

    /// Saves `text` over an existing working-copy file, unless it changed on disk since it was read as `etag` (then
    /// the error starts with `FILE_CHANGED`). The file is replaced in one step (a temporary file renamed over it) and
    /// keeps its permissions. Returns the new etag.
    pub async fn write_file(&self, repo: &str, path: &str, text: &str, etag: &str) -> Res<String> {
        let full = worktree_file(repo, path).await?;
        let _g = self.lock(repo).await;
        let meta = tokio::fs::metadata(&full).await.map_err(|e| format!("{path}: {e}"))?;
        if meta.is_dir() {
            return Err(format!("{path} is a folder"));
        }
        if etag_of(&meta) != etag {
            return Err(format!("{FILE_CHANGED}: {path} changed on disk since it was opened"));
        }
        let name = full.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let tmp = full.with_file_name(format!(".{name}.karen-{}.tmp", std::process::id()));
        let written = async {
            tokio::fs::write(&tmp, text.as_bytes()).await?;
            tokio::fs::set_permissions(&tmp, meta.permissions()).await?;
            tokio::fs::rename(&tmp, &full).await
        }
        .await;
        if let Err(e) = written {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(format!("{path}: {e}"));
        }
        let meta = tokio::fs::metadata(&full).await.map_err(|e| format!("{path}: {e}"))?;
        Ok(etag_of(&meta))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_binary_by_nul_byte() {
        assert!(!looks_binary(b"plain text\nwith lines\n"));
        assert!(!looks_binary("tiếng Việt có dấu".as_bytes()));
        assert!(looks_binary(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"));
        // a NUL past the sniffed prefix does not count, as in git
        let mut late = vec![b'a'; BINARY_SNIFF_BYTES];
        late.push(0);
        assert!(!looks_binary(&late));
    }

    #[tokio::test]
    async fn refuses_paths_outside_the_repo() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().to_string_lossy().into_owned();
        std::fs::write(dir.path().join("a.txt"), "a").unwrap();
        assert!(worktree_file(&repo, "a.txt").await.is_ok());
        for bad in ["", "../a.txt", "/etc/hosts", "x/../../a.txt", "a\n.txt"] {
            assert!(worktree_file(&repo, bad).await.is_err(), "{bad:?} should be refused");
        }
    }

    #[tokio::test]
    async fn reads_utf8_flag_and_etag() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().to_string_lossy().into_owned();
        std::fs::write(dir.path().join("ok.txt"), "tiếng Việt\n").unwrap();
        std::fs::write(dir.path().join("latin1.txt"), b"caf\xe9\n").unwrap();
        let svc = GitService::new(std::sync::Arc::new(super::super::service::NoHooks));
        let ok = svc.read_file(&repo, "ok.txt").await.unwrap();
        assert!(ok.utf8 && !ok.etag.is_empty());
        assert!(!svc.read_file(&repo, "latin1.txt").await.unwrap().utf8);
    }

    #[tokio::test]
    async fn writes_a_file_and_refuses_a_stale_etag() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().to_string_lossy().into_owned();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "one\r\n").unwrap();
        let svc = GitService::new(std::sync::Arc::new(super::super::service::NoHooks));
        let read = svc.read_file(&repo, "a.txt").await.unwrap();
        let etag = svc.write_file(&repo, "a.txt", "two\r\n", &read.etag).await.unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"two\r\n");
        assert_ne!(etag, read.etag);
        // saving again from the first read is refused: the file changed since then
        let err = svc.write_file(&repo, "a.txt", "three", &read.etag).await.unwrap_err();
        assert!(err.starts_with(FILE_CHANGED), "{err}");
        assert_eq!(std::fs::read(&file).unwrap(), b"two\r\n");
        // with the new tag it saves, and leaves no temporary file behind
        svc.write_file(&repo, "a.txt", "three", &etag).await.unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "three");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn write_refuses_new_files_and_paths_outside() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().to_string_lossy().into_owned();
        let svc = GitService::new(std::sync::Arc::new(super::super::service::NoHooks));
        assert!(svc.write_file(&repo, "new.txt", "x", "0-0").await.is_err());
        assert!(svc.write_file(&repo, "../x.txt", "x", "0-0").await.is_err());
        assert!(!dir.path().join("new.txt").exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn write_keeps_the_executable_bit() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().to_string_lossy().into_owned();
        let file = dir.path().join("run.sh");
        std::fs::write(&file, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        let svc = GitService::new(std::sync::Arc::new(super::super::service::NoHooks));
        let read = svc.read_file(&repo, "run.sh").await.unwrap();
        svc.write_file(&repo, "run.sh", "#!/bin/sh\necho hi\n", &read.etag).await.unwrap();
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o755);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn refuses_symlinks_leaving_the_repo() {
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.txt"), "s").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().to_string_lossy().into_owned();
        std::os::unix::fs::symlink(outside.path().join("secret.txt"), dir.path().join("link.txt")).unwrap();
        std::fs::write(dir.path().join("inside.txt"), "i").unwrap();
        std::os::unix::fs::symlink(dir.path().join("inside.txt"), dir.path().join("ok.txt")).unwrap();
        assert!(worktree_file(&repo, "link.txt").await.is_err());
        assert!(worktree_file(&repo, "ok.txt").await.is_ok());
    }
}
