// SSH host aliases from ~/.ssh/config, so Preferences > Integrations can suggest them: a second GitHub account is
// usually a `Host github-work` block with `HostName github.com`, and remotes written as git@github-work:owner/repo.git.
// Only read to make suggestions; nothing here decides how git or ssh connect.
use std::path::{Path, PathBuf};

use serde::Serialize;

/// Nested `Include`s followed at most this deep (ssh itself stops at 16)
const MAX_DEPTH: usize = 8;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SshAlias {
    /// The name a remote uses (`Host github-work`), lowercased
    pub alias: String,
    /// What it connects to (`HostName github.com`), lowercased
    pub host_name: String,
}

/// One line of a config file that matters here.
#[derive(Debug, PartialEq)]
enum Item {
    Alias(SshAlias),
    Include(String),
}

/// Aliases with a literal HostName in the user's ~/.ssh/config (and the files it includes), in the order ssh reads
/// them. Unreadable files give nothing.
pub fn aliases(home: &Path) -> Vec<SshAlias> {
    let ssh_dir = home.join(".ssh");
    let mut out = vec![];
    read_file(&ssh_dir.join("config"), home, &ssh_dir, 0, &mut out);
    out
}

fn read_file(path: &Path, home: &Path, ssh_dir: &Path, depth: usize, out: &mut Vec<SshAlias>) {
    if depth > MAX_DEPTH {
        return;
    }
    let Ok(text) = std::fs::read_to_string(path) else { return };
    for item in parse(&text) {
        match item {
            // ssh uses the first HostName that applies to a host, wherever it appears
            Item::Alias(a) => {
                if !out.iter().any(|o| o.alias == a.alias) {
                    out.push(a);
                }
            }
            Item::Include(pattern) => {
                for file in include_paths(&pattern, home, ssh_dir) {
                    read_file(&file, home, ssh_dir, depth + 1, out);
                }
            }
        }
    }
}

/// `Keyword args` or `Keyword=args`.
fn split_keyword(line: &str) -> (&str, &str) {
    let end = line.find(|c: char| c.is_whitespace() || c == '=').unwrap_or(line.len());
    let rest = line[end..].trim_start();
    let rest = rest.strip_prefix('=').unwrap_or(rest).trim_start();
    (&line[..end], rest)
}

/// Whitespace-separated arguments; double quotes group one with spaces.
fn split_args(s: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted) = (vec![], String::new(), false);
    for c in s.chars() {
        match c {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn parse(text: &str) -> Vec<Item> {
    let mut items = vec![];
    // the literal names of the current `Host` block (none inside `Match` or wildcard-only blocks)
    let mut names: Vec<String> = vec![];
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, rest) = split_keyword(line);
        let args = split_args(rest);
        match key.to_ascii_lowercase().as_str() {
            "host" => names = args.into_iter().filter(|p| !p.starts_with('!') && !p.contains(['*', '?'])).map(|p| p.to_ascii_lowercase()).collect(),
            "match" => names.clear(),
            "include" => items.extend(args.into_iter().map(Item::Include)),
            "hostname" => {
                let Some(target) = args.first().map(|t| t.to_ascii_lowercase()) else { continue };
                // tokens like %h depend on the connection, so such a HostName names no provider
                if target.contains('%') {
                    continue;
                }
                items.extend(names.iter().filter(|n| **n != target).map(|n| Item::Alias(SshAlias { alias: n.clone(), host_name: target.clone() })));
            }
            _ => {}
        }
    }
    items
}

/// The files an `Include` argument names: `~` expanded, relative paths under ~/.ssh, `*` and `?` matched in the last
/// path component, sorted like ssh's glob.
fn include_paths(pattern: &str, home: &Path, ssh_dir: &Path) -> Vec<PathBuf> {
    let path = if let Some(rest) = pattern.strip_prefix("~/") {
        home.join(rest)
    } else if Path::new(pattern).is_absolute() {
        PathBuf::from(pattern)
    } else {
        ssh_dir.join(pattern)
    };
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_string()) else { return vec![] };
    if !name.contains(['*', '?']) {
        return vec![path];
    }
    let Some(dir) = path.parent() else { return vec![] };
    let Ok(entries) = std::fs::read_dir(dir) else { return vec![] };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| !t.is_dir()) && glob_match(&name, &e.file_name().to_string_lossy()))
        .map(|e| e.path())
        .collect();
    files.sort();
    files
}

/// `*` (any run) and `?` (one character) matching of a whole file name.
fn glob_match(pattern: &str, name: &str) -> bool {
    let (p, n): (Vec<char>, Vec<char>) = (pattern.chars().collect(), name.chars().collect());
    let (mut pi, mut ni, mut star, mut mark) = (0, 0, None, 0);
    while ni < n.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == n[ni]) {
            pi += 1;
            ni += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ni;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ni = mark;
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|&c| c == '*')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn alias(a: &str, h: &str) -> SshAlias {
        SshAlias { alias: a.into(), host_name: h.into() }
    }

    #[test]
    fn parses_host_blocks() {
        let text = r#"
# personal
Host github.com
  HostName github.com
Host github-work gh-w *.corp !bastion
    HostName=GitHub.com
    IdentityFile ~/.ssh/id_work
host "gitlab-alt"
  hostname gitlab.com
Host jump
  HostName %h.example.com
Match host foo
  HostName github.com
Host *
  HostName ignored.example
Include conf.d/*
"#;
        assert_eq!(
            parse(text),
            vec![
                Item::Alias(alias("github-work", "github.com")),
                Item::Alias(alias("gh-w", "github.com")),
                Item::Alias(alias("gitlab-alt", "gitlab.com")),
                Item::Include("conf.d/*".into()),
            ]
        );
    }

    #[test]
    fn matches_globs() {
        assert!(glob_match("*", "work"));
        assert!(glob_match("*.conf", "a.conf"));
        assert!(!glob_match("*.conf", "a.conf.bak"));
        assert!(glob_match("gh-?", "gh-1"));
        assert!(!glob_match("gh-?", "gh-12"));
    }

    #[test]
    fn follows_includes_and_keeps_the_first_hostname() {
        let home = tempfile::tempdir().unwrap();
        let ssh = home.path().join(".ssh");
        std::fs::create_dir_all(ssh.join("conf.d")).unwrap();
        std::fs::write(ssh.join("config"), "Include conf.d/*.conf\nHost github-work\n  HostName github.com\nInclude ~/.ssh/loop\n").unwrap();
        std::fs::write(ssh.join("conf.d/b.conf"), "Host github-work\n  HostName gitlab.com\n").unwrap();
        std::fs::write(ssh.join("conf.d/a.conf"), "Host personal\n  HostName github.com\n").unwrap();
        std::fs::write(ssh.join("conf.d/skip.txt"), "Host nope\n  HostName github.com\n").unwrap();
        // a file including itself stops at the depth limit
        std::fs::write(ssh.join("loop"), "Include loop\nHost looped\n HostName github.com\n").unwrap();
        assert_eq!(aliases(home.path()), vec![alias("personal", "github.com"), alias("github-work", "gitlab.com"), alias("looped", "github.com")]);
        assert!(aliases(&home.path().join("missing")).is_empty());
    }
}
