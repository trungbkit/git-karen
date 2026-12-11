// Partial copies of a repository: shallow history (`--depth`, `--shallow-since`, fetching more later) and sparse
// checkouts (only some folders in the work tree, cone mode).
use super::args::{branch_name, date_arg, depth_arg, remote_name, sparse_dir};
use super::service::{GitService, Res};
use crate::types::*;

fn a(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

/// The folders of a sparse checkout, checked and without repeats. Empty when there are none.
fn sparse_dirs(dirs: &[String]) -> Res<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for d in dirs.iter().filter(|d| !d.trim().is_empty()) {
        let d = sparse_dir(d)?;
        if !out.contains(&d) {
            out.push(d);
        }
    }
    Ok(out)
}

/// The options `clone` adds before `-- <url> <dest>`, and the folders to check out afterwards (sparse).
pub(super) fn clone_args(o: &CloneOptions) -> Res<(Vec<String>, Vec<String>)> {
    let sparse = sparse_dirs(o.sparse.as_deref().unwrap_or_default())?;
    let mut out = Vec::new();
    let mut shallow = false;
    if let Some(n) = o.depth {
        out.push(format!("--depth={}", depth_arg(n)?));
        shallow = true;
    }
    if let Some(date) = o.shallow_since.as_deref().filter(|d| !d.is_empty()) {
        out.push(format!("--shallow-since={}", date_arg(date)?));
        shallow = true;
    }
    if o.single_branch == Some(true) {
        out.push("--single-branch".into());
    } else if shallow {
        // a shallow clone fetches one branch unless told otherwise; keep every branch, only their history is cut
        out.push("--no-single-branch".into());
    }
    if let Some(b) = o.branch.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
        out.push(format!("--branch={}", branch_name(b)?));
    }
    // a sparse checkout needs the contents of its folders only: download the rest when (if ever) it is needed
    if o.blobless == Some(true) || !sparse.is_empty() {
        out.push("--filter=blob:none".into());
    }
    if !sparse.is_empty() {
        out.push("--sparse".into());
    }
    if shallow {
        out.push("--shallow-submodules".into());
    }
    Ok((out, sparse))
}

impl GitService {
    /// Whether only part of the tree is checked out, and which part. One git call when it is off.
    pub(super) async fn sparse_state(&self, repo: &str) -> Res<Option<SparseState>> {
        let cfg = self.read(repo, a(&["config", "--type=bool", "--get-regexp", r"^core\.sparsecheckout"]), &[0, 1]).await?;
        let on = |key: &str| cfg.stdout.lines().any(|l| l.split_once(' ') == Some((key, "true")));
        if !on("core.sparsecheckout") {
            return Ok(None);
        }
        let list = self.read(repo, a(&["sparse-checkout", "list"]), &[0, 128]).await?;
        let paths = list.stdout.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect();
        Ok(Some(SparseState { cone: on("core.sparsecheckoutcone"), paths }))
    }

    /// Download older history of a shallow clone: `deepen` more commits behind each grafted commit, or all of it
    /// (`None`). From `remote`, or the default remote.
    pub async fn fetch_history(&self, repo: &str, remote: Option<String>, deepen: Option<u32>) -> Res<()> {
        let remote = match remote.filter(|r| !r.is_empty()) {
            Some(r) => remote_name(&r)?.to_string(),
            None => self.default_remote(repo).await?,
        };
        let deepen = deepen.map(depth_arg).transpose()?;
        let op = self.remote_op(repo);
        let _n = self.net_lock(repo, &op).await?;
        // checked under the lock: another fetch may just have completed the history
        if self.out(repo, a(&["rev-parse", "--is-shallow-repository"])).await?.trim() != "true" {
            return Ok(());
        }
        let how = deepen.map_or_else(|| "--unshallow".to_string(), |n| format!("--deepen={n}"));
        let opts = self.remote_opts(repo, "fetch", &op);
        self.write_opts(repo, vec!["fetch".into(), "--progress".into(), how, remote], opts).await?;
        Ok(())
    }

    /// Change which folders are checked out. `set` replaces the list (and turns sparse checkout on), `add` adds to
    /// it, `disable` checks out everything again. Always cone mode. In a partial (blobless) clone, checking out more
    /// downloads contents, so this runs like a pull: network lock, then the write lock.
    pub async fn sparse_checkout(&self, repo: &str, action: &str, paths: Vec<String>) -> Res<()> {
        let dirs = sparse_dirs(&paths)?;
        let args = match action {
            "set" | "add" if dirs.is_empty() => return Err("Choose at least one folder".into()),
            "set" => [a(&["sparse-checkout", "set", "--cone", "--"]), dirs].concat(),
            "add" => [a(&["sparse-checkout", "add", "--"]), dirs].concat(),
            "disable" => a(&["sparse-checkout", "disable"]),
            _ => return Err(format!("Invalid sparse checkout action: {action}")),
        };
        let op = self.remote_op(repo);
        let _n = self.net_lock(repo, &op).await?;
        let _g = self.write_lock(repo, &op).await?;
        let opts = self.remote_opts(repo, "sparse-checkout", &op);
        self.write_opts(repo, args, opts).await?;
        Ok(())
    }

    /// Every folder in the tree of HEAD, sorted, including those a sparse checkout leaves out of the work tree.
    pub async fn tree_folders(&self, repo: &str) -> Res<Vec<String>> {
        if !self.has_head(repo).await? {
            return Ok(vec![]);
        }
        let out = self.out(repo, a(&["-c", "core.quotepath=false", "ls-tree", "-d", "-r", "--name-only", "-z", "HEAD"])).await?;
        let mut dirs: Vec<String> = out.split('\0').filter(|d| !d.is_empty()).map(String::from).collect();
        dirs.sort_unstable();
        Ok(dirs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(f: impl FnOnce(&mut CloneOptions)) -> CloneOptions {
        let mut o = CloneOptions::default();
        f(&mut o);
        o
    }

    #[test]
    fn clone_args_for_each_option() {
        assert_eq!(clone_args(&CloneOptions::default()).unwrap(), (vec![], vec![]));
        let (args, _) = clone_args(&opts(|o| o.depth = Some(1))).unwrap();
        assert_eq!(args, ["--depth=1", "--no-single-branch", "--shallow-submodules"]);
        let (args, _) = clone_args(&opts(|o| {
            o.shallow_since = Some("2024-01-31".into());
            o.single_branch = Some(true);
            o.branch = Some(" dev ".into());
        }))
        .unwrap();
        assert_eq!(args, ["--shallow-since=2024-01-31", "--single-branch", "--branch=dev", "--shallow-submodules"]);
        let (args, sparse) = clone_args(&opts(|o| o.sparse = Some(vec!["src/".into(), "".into(), "docs".into(), "src".into()]))).unwrap();
        assert_eq!(args, ["--filter=blob:none", "--sparse"]);
        assert_eq!(sparse, ["src", "docs"]);
        let (args, _) = clone_args(&opts(|o| o.blobless = Some(true))).unwrap();
        assert_eq!(args, ["--filter=blob:none"]);
    }

    #[test]
    fn clone_args_reject_bad_values() {
        assert!(clone_args(&opts(|o| o.depth = Some(0))).is_err());
        assert!(clone_args(&opts(|o| o.shallow_since = Some("--upload-pack=x".into()))).is_err());
        assert_eq!(clone_args(&opts(|o| o.branch = Some("-f".into()))), Err("Invalid branch name: -f".into()));
        assert_eq!(clone_args(&opts(|o| o.sparse = Some(vec!["../x".into()]))), Err("Invalid folder: ../x".into()));
    }
}
