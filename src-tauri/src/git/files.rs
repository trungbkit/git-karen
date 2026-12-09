// Browsing the working copy: the files git sees (tracked, plus untracked ones that are not ignored) and their
// contents, for the file explorer.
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
    let plain = !path.is_empty()
        && !path.chars().any(|c| c.is_control())
        && rel.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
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
        let mut files: Vec<String> = split_z(&listed)
            .filter(|p| !p.ends_with('/') && !gone.contains(p) && seen.insert(*p))
            .map(String::from)
            .collect();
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
        let mut bytes = Vec::with_capacity(size.min(MAX_TEXT_BYTES) as usize);
        let file = tokio::fs::File::open(&full).await.map_err(|e| format!("{path}: {e}"))?;
        file.take(MAX_TEXT_BYTES).read_to_end(&mut bytes).await.map_err(|e| format!("{path}: {e}"))?;
        if looks_binary(&bytes) {
            return Ok(RepoFile { size, binary: true, text: None, truncated: false });
        }
        let truncated = size > bytes.len() as u64;
        // a cut can split a multi-byte character; lossy decoding turns its start into one replacement char
        let text = String::from_utf8_lossy(&bytes).into_owned();
        Ok(RepoFile { size, binary: false, text: Some(text), truncated })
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
