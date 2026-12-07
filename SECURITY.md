# Security policy

## Supported versions

Only the latest release gets security fixes. Karen updates itself from GitHub releases unless automatic updates
are turned off in Preferences → General; if you turned them off, update before reporting a problem.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: on the repository's **Security** tab, choose
[**Report a vulnerability**](https://github.com/trungbkit/git-karen/security/advisories/new). Only the maintainers
can see the report.

Include what you found, the steps to reproduce it, the Karen version and your system. You should get a first
answer within a week. Once a fix is released, the advisory is published with credit to you, unless you prefer
otherwise.

## What counts

Things we especially want to hear about:

- a repository, remote, pull request or link (`karen://`) that makes Karen run commands or code the user did not ask for
- a way for content shown in the app (diffs, commit messages, Markdown, pull request text) to run script in the
  window or get around its Content Security Policy
- hosting tokens, AI keys or passwords typed into credential prompts reaching disk, logs, the webview or another
  process
- the updater installing a package that is not signed with the release key

Problems in `git`, `ssh`, `curl` or the system WebView themselves should go to those projects, though we would like
to know if Karen uses them in an unsafe way.
