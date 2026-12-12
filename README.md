# Karen

**The Git client built for coding with AI agents.** Run Claude Code or OpenCode next to your commit graph, watch every file they touch as it lands on disk, review the change line by line, and ship it in one flow, all in one window.

Karen is a local-first desktop Git client for macOS, Linux and Windows, built on your system `git`, with no account, cloud or telemetry.

<!--
  Main screenshot goes here (see docs/images/README.md for the list of shots):
  ![Karen showing the commit graph, a commit's changed files and the staging panel](docs/images/main.png)
-->

## Vibe coding in Karen

Most Git clients show you history. Karen is also where the work happens:

1. **Start an agent** from the toolbar, the terminal panel or the command palette: Claude Code or OpenCode runs in the built-in terminal, optionally in **its own worktree on a new branch**, so several agents can work side by side without stepping on each other (each one gets a WIP row in the graph).
2. **Point it at files.** Browse the repository in the file explorer (`⌘E` / `Ctrl+E`) and click **Add to prompt**, or right-click a few lines, to type an `@file` reference straight into the agent's prompt.
3. **Watch it work.** The explorer follows the disk live: open files reload as the agent saves them, changed lines get green and blue gutter markers, and changed files and folders light up in the tree. A badge on the tab tells you when the agent is working or waiting for you, with a system notification while Karen is in the background. On macOS the menu bar icon shows every agent of every repository, and clicking one takes you to its terminal.
4. **Review and ship.** Stage by hunk or line, let AI write the commit message or split the work into several commits, then push and open the pull request in one step. Anything destructive comes with an Undo.

## Highlights

- **A cockpit for coding agents:** Claude Code and OpenCode in the built-in terminal, one worktree per agent, working/waiting badges and notifications, and on macOS a menu bar icon that shows every agent at a glance.
- **A file explorer that keeps up with your agent:** the working copy as a tree with a "Go to file" filter, syntax-highlighted code with changed-line markers, Markdown previews and images, refreshed as files change on disk, and an editor to fix a few lines without leaving Karen.
- **A graph that keeps up with big histories:** virtualised rows, older commits loaded as you scroll, and history search by message, author, SHA, path or content.
- **Precise staging and review:** stage by file, hunk or line; split and word-level diffs; blame and file history that follow renames.
- **Safe history editing:** interactive rebase, a three-way merge tool, an Undo toast after destructive actions, and previews of what an action would lose.
- **Pull requests and CI** from GitHub and GitLab (including self-hosted) with your own token or the GitHub CLI: checkout, create, review, and Actions logs.
- **Optional AI with your own key** (Anthropic, OpenAI or Gemini): commit messages, splitting changes into commits, conflict resolution, PR review.
- **Looks you can pick:** dark, light, Nord, Solarized, a sci-fi HUD style and a festive Christmas look, or your own accent colour.
- **Small and fast:** a Tauri app on your system `git`, with no bundled Git engine or browser runtime to download.
- **Local-first:** no account, no telemetry; tokens and keys stay in the OS keychain and never reach the UI.

<details>
<summary><strong>All features</strong></summary>

#### Repositories
- Open, clone (with progress) and init repositories; several repositories open at once in tabs
- Partial clones for big repositories: only recent history (last N commits or since a date), one branch, file contents on demand, or only some folders (sparse checkout); fetch more history later from the end of the graph, and change the checked-out folders from Repository › Sparse Checkout…
- Welcome screen with recent and favourite repositories, and discovery of repositories in chosen folders
- Workspaces: named groups of repositories with branch, ahead/behind and change counts for each
- `karen [path]` command line tool, `karen://` links, and drag and drop of folders onto the window
- File watcher that refreshes the view (ignoring what `.gitignore` excludes), and auto-fetch on an interval with a "behind" banner
- Clone, fetch, pull and push can be stopped from the toolbar; a fetch never holds up committing
- Username, password, SSH key passphrase and host key prompts from git and ssh appear in a dialog (nothing is stored)

#### Files
- File explorer (`⌘E` / `Ctrl+E`, the toolbar's Files button, or View file in any file menu): the working copy as a tree, with what `.gitignore` excludes left out
- "Go to file" fuzzy filter, a "changed files only" toggle, and changed files and folders marked in the tree
- Text files with syntax highlighting, line numbers, line wrap and gutter markers for lines added, changed or removed since the index
- Markdown files as a rendered preview (relative links and images open from the repository) or as source; SVG as a picture or source
- Images (PNG, JPEG, GIF, WebP, SVG, BMP, ICO, AVIF) with their size and dimensions, fitted or at 100%
- Follows the disk: the tree and the open file reload as files are saved, by you or a coding agent
- Edit a text file in place (`E`, then `⌘S` / `Ctrl+S`): the same syntax colours, find (`⌘F`), undo, line moves and bracket matching; the file keeps its line endings, a save can be undone from the toast, and when the file changes on disk while you have unsaved edits Karen asks whether to reload it or overwrite it
- Add a file, a folder or selected lines to the coding agent's prompt as an `@file` reference; copy the path or a `path:line` reference; open the file in your external editor at a line

#### Commit graph
- Virtualised commit graph with its own lane layout, in a rich (avatars) or compact style
- Older commits load as you scroll to the end, down to the first commit; picking a branch whose tip is further back loads up to it. In a shallow clone the graph shows where the downloaded history stops
- Optional author, date, SHA, changes and description columns, with resizable widths
- Search by message, author or SHA, plus `path:` and `content:` filters that search the history
- Hide or solo branches, and save the result as named view presets
- A WIP row for the working copy and for every other worktree with uncommitted changes
- Commit details with changed files, signature status (OpenPGP, SSH, X.509) and issue links
- Compare view: two commits, or a branch against the default branch (ahead/behind and changed files)

#### Staging and committing
- Stage, unstage and discard by file, hunk or line, with the keyboard or the mouse; edit a hunk before staging it, in the code editor
- Commit with templates, amend, sign-off, signing (and a signing test), and skipping hooks
- Co-authored-by picker from recent authors, commit message history, and an optional Conventional Commits type/scope picker and lint
- Push after commit, and `.gitignore` entries from the file list

#### Diffs and review
- Unified and split diffs with word-level changes, syntax highlighting, whitespace toggle and expandable context
- Image diffs in three modes
- File history that follows renames, and blame that follows moved and copied lines and steps back through history
- Open a file in your external editor at a given line

#### Branches, tags and history
- Create, rename, delete, check out and set upstream for branches; check out remote branches as tracking branches
- A left panel that stays fast with thousands of branches and tags: only the rows in view are drawn, with a filter, folders by `/` prefix, and full keyboard and screen reader support
- Clean up merged branches: list the local branches already merged into a remote or local branch, including squash and rebase merges, and delete them, and optionally their branches on the remote, in one step
- Annotated and lightweight tags, pushed to or deleted from remotes
- Merge (fast-forward only, no fast-forward, squash), rebase, cherry-pick, revert and reset (soft, mixed, hard)
- Interactive rebase: pick, reword, squash, fixup, drop and edit
- Continue, skip or abort a merge, rebase, cherry-pick or revert in progress
- Three-way merge tool with its own diff3, or take "ours"/"theirs" for whole files; the merged output is a code editor with syntax colours and find

#### Remotes and hosting
- Fetch (with prune), pull (merge, fast-forward only, rebase) and push (force, set upstream), with progress
- Add, edit and remove remotes
- GitHub and GitLab (including self-hosted) with your own token: pull request list, PR checkout, PR creation and CI status badges
- Bitbucket and Azure DevOps remotes are detected and get web links
- Tokens are kept in the OS keychain and never reach the UI

#### Stashes, submodules, worktrees, Gitflow and LFS
- Stash (optionally with untracked files), apply, pop and drop
- Add and update submodules
- Add, remove, lock and prune worktrees, with a panel showing each worktree's changes
- Gitflow: init, then start and finish feature, release and hotfix branches (built in, no git-flow install needed)
- Git LFS: track patterns, and fetch, pull, push, prune and checkout

#### Undo and recovery
- An Undo toast after destructive actions (discard, amend, pull, reset, branch delete, stash pop and drop, force push and more)
- Previews of what an action would lose: discarded lines, unmerged or orphaned commits
- Reflog view of HEAD to get back to any earlier state

#### AI (optional, with your own key)
- Commit messages and pull request titles and descriptions from Anthropic (Claude), OpenAI or Gemini
- Smart commit: stage → commit → push → open a pull request in one flow, against configurable target branches
- Split the working-tree changes into several commits grouped by the AI
- Resolve merge conflicts with AI: one run takes every conflicted file of the merge, rebase or cherry-pick together, with a live log of what the AI is doing as it streams; it explains each choice, fills each file for you to review, and saves all resolved files at once
- Summarize selected commits: what they change taken together, grouped by area, with anything worth a closer look (multi-select panel or the commit context menu)
- Review pull requests with AI from the Pull requests list: the PR is fetched without checking it out, diffed against its base like the provider does, and reviewed with findings by severity and a verdict
- For conflict resolution and PR review you pick the model (Claude Opus 5.5 by default on Anthropic, the last pick is remembered) and can add your own instructions to the prompt
- Quick setup right where AI is needed (smart commit, split, Preferences): paste a key, the provider is recognised from it, and it is checked with a tiny request before it is saved
- Keys are kept in the OS keychain (or a file only you can read when no keychain is available) and stay in the backend; environment variables such as `ANTHROPIC_API_KEY` are picked up as well

#### Interface
- Command palette, fuzzy finder, and keyboard shortcuts for most actions (with a shortcut reference)
- Built-in terminal, or your external terminal
- Coding agents in the built-in terminal: start Claude Code or OpenCode from the terminal panel, the toolbar or the command palette, optionally in a new worktree on its own branch (its changes show as a WIP row in the graph); a badge on the terminal and repository tabs shows an agent working or waiting for you, with a notification while Karen is in the background
- Menu bar icon (macOS): every coding agent and whether it is working or waiting for you (the icon changes and counts the waiting ones, also on the Dock icon); clicking an agent brings its repository tab and terminal forward, and the menu opens recent repositories, favourites first (Preferences → External tools turns it off)
- A terminal that types like you expect: Shift+Enter starts a new line in agent prompts, and Vietnamese and other input methods (Telex, VNI) keep accented letters in order
- A gallery of looks (dark, light, Nord, Solarized, HUD with glow, grid and scanlines, and Christmas with snow and lights), following the system theme, with a custom accent colour and compact density
- First-run guide on the welcome screen
- Automatic updates from GitHub releases: downloaded in the background, installed when you restart (Preferences → General turns them off; Check for Updates in the Karen menu, or the Help menu on Windows and Linux, checks now)

</details>

## Install

Download the installer for your system from the [latest release](https://github.com/trungbkit/git-karen/releases/latest):

| System | File |
|---|---|
| macOS, Apple Silicon (M1 and later) | `Karen_<version>_aarch64.dmg` |
| macOS, Intel | `Karen_<version>_x64.dmg` |
| Windows 10 and 11 (x64) | `Karen_<version>_x64-setup.exe` (or `Karen_<version>_x64_en-US.msi` for managed installs) |
| Debian, Ubuntu (x64) | `Karen_<version>_amd64.deb` |
| Fedora, openSUSE (x64) | `Karen-<version>-1.x86_64.rpm` |
| Other Linux (x64) | `Karen_<version>_amd64.AppImage` |

Karen runs the `git` already on your machine: it needs `git` 2.30 or later on `PATH`, and `git-lfs` for the LFS features. Once installed, Karen updates itself from GitHub releases (Preferences → General turns this off).

**macOS: first launch.** The macOS build is not notarized by Apple yet, so macOS blocks it the first time with "Karen cannot be opened" or "Karen is damaged". After moving Karen to Applications, either:
- run `xattr -dr com.apple.quarantine /Applications/Karen.app` in Terminal, or
- open Karen once, then go to System Settings → Privacy & Security and click **Open Anyway** (right-click → Open no longer works on macOS 15 and later).

**Windows: first launch.** The installer is not code-signed, so SmartScreen may show "Windows protected your PC". Click **More info**, then **Run anyway**.

## Network access

Karen has no account, telemetry or crash reporting. Apart from what `git` itself does with your remotes, these are the only connections it makes:

| What | Sent where | When | Turn it off |
|---|---|---|---|
| Fetch, pull, push, clone | Your remotes, through `git` | When you run them (including fetching more history of a shallow clone), and auto-fetch every minute by default. In a clone made with *Download file contents on demand* or *Only these folders*, git also downloads file contents the first time something needs them | Preferences → General → Auto-fetch interval `0` |
| Author avatars | A SHA-256 hash of each author's email to Gravatar; GitHub `noreply` addresses load from `avatars.githubusercontent.com`; for GitHub repositories you have connected, commit SHAs to GitHub's API to find the author's account | When commits with those authors are on screen | Preferences → UI customization → *Show author avatars* (initials are shown instead) |
| Hosting | The GitHub or GitLab API of the repository's host, with your token or the GitHub CLI's | Only for hosts you connect in Preferences → Integrations: pull requests, CI status, issues and Actions, polled while the window is visible | Disconnect the host |
| AI | The provider you configured (or the base URL you set): the diff, commit messages, conflicting files or pull request diff the feature needs, plus your instructions | Only when you run an AI action, and a tiny request to check a key when you save it | Leave AI unconfigured |
| Updates | `latest.json` from this repository's GitHub releases, then the installer when a newer version exists | 15 seconds after launch and every 6 hours | Preferences → General → *Check for updates automatically* |
| Images in Markdown | The hosts of `https:` images referenced by a Markdown preview or a pull request description | When you open one | Not configurable |

Bitbucket and Azure DevOps remotes only get web links; Karen makes no requests to them. Hosting and AI requests go through the system `curl` and honour `HTTPS_PROXY` and `NO_PROXY`.

## Platform support

| Platform | Status | Notes |
|---|---|---|
| macOS 13 or later (Apple Silicon, Intel) | Main platform | Developed and used daily |
| Linux x64 | Experimental | Built and released with every version, tested less. Needs WebKitGTK 4.1 (Ubuntu 22.04, Debian 12, Fedora 36 or later). Without a Secret Service (GNOME Keyring, KWallet), AI keys are kept in a file only you can read |
| Windows 10 and 11 x64 | Experimental | Built and released with every version, tested less. The `karen` command line tool is not available |

There are no arm64 builds for Linux or Windows yet. Reports from Linux and Windows are welcome.

## Development

### Requirements
- Node 22 or later
- Rust 1.80 or later (`rustup`), plus the platform prerequisites for [Tauri 2](https://tauri.app/start/prerequisites/) (on macOS, the Xcode command line tools)
- `git` 2.30 or later on `PATH` (and `git-lfs` for the LFS features)

### Commands
```sh
npm install
npm run dev          # start the app (Vite hot reload for the UI, Rust rebuilt on change)
npm test             # renderer tests (vitest) and backend tests (cargo test)
npm run typecheck
npm run lint         # ESLint (Rust: cargo fmt and cargo clippy, see CONTRIBUTING.md)
npm run build        # release app bundle in src-tauri/target/release/bundle/
npm run package:mac  # macOS .app and .dmg; pass arm64, x64 or universal
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for scope and design choices, and [docs/TODO.md](docs/TODO.md) for open work.

## Releasing

### Versions
Versions follow [semantic versioning](https://semver.org/):
- **patch** (1.1.0 → 1.1.1): fixes only;
- **minor** (1.1.1 → 1.2.0): at least one new feature (a `feat` commit since the last release);
- **major** (1.2.0 → 2.0.0): an upgrade that drops a supported system or cannot keep the user's settings and data without a manual step.

Up to 1.0.15 every release was a patch release, including those with new features; the rule above applies from the next release on.

Release notes are generated from the merged pull requests and grouped by label (`enhancement`, `bug`, `documentation`, `dependencies`; see [.github/release.yml](.github/release.yml)). Label a pull request `skip-changelog` to leave it out.

### Cutting a release
Bump the version (in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`), commit and tag in one step:
```sh
npm run bump -- 1.0.1          # or: patch | minor | major
git push origin HEAD && git push origin v1.0.1
```
Add `--push` to push the commit and tag right away, or `--no-commit` to only edit the files.
The [Release workflow](.github/workflows/release.yml) builds macOS (arm64 and x64 `.dmg`), Linux (`.deb`, `.rpm`, `.AppImage`) and Windows (`.exe`, `.msi`) installers and publishes them as a GitHub release. Running the workflow by hand from the Actions tab builds the same installers as workflow artifacts without releasing.

### Updater signing
The in-app updater installs only packages signed with the key whose public half is `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. The Release workflow signs every installer with it and, before publishing, uploads `latest.json` (the version, notes, and each platform's download URL and signature), which the app reads from the latest release.

Add the private key as repository secrets before tagging a release; a tag build fails without them:

| Secret | Value |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Contents of the private key file (`npx tauri signer generate -w ~/.tauri/karen-updater.key` creates a pair) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Its password; leave the secret out when the key has none |

Keep a backup of the private key: without it, installed copies can no longer be updated, and a new key pair only reaches users who install a release by hand. Local builds (`npm run build`, `npm run package:mac`) do not need the key; they make no updater packages.

### macOS signing
Without a paid Apple Developer Program membership the macOS build is ad-hoc signed and not notarized, so Gatekeeper blocks it on first launch (see [Install](#install)); each release carries the workaround in its notes. To sign with a Developer ID certificate and notarize instead, add these repository secrets (Settings → Secrets and variables → Actions); the workflow uses them as soon as they exist:

| Secret | Value |
|---|---|
| `APPLE_CERTIFICATE` | The **Developer ID Application** certificate and its private key, exported from Keychain Access as `.p12`, base64 encoded: `base64 -i cert.p12 \| pbcopy` |
| `APPLE_CERTIFICATE_PASSWORD` | The password chosen when exporting the `.p12` |
| `APPLE_SIGNING_IDENTITY` | Optional, e.g. `Developer ID Application: Your Name (TEAMID)`; taken from the certificate when omitted |
| `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_P8` | For notarization: App Store Connect API issuer ID, key ID and the contents of the `.p8` key file |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | Or notarize with an Apple ID, an [app-specific password](https://support.apple.com/102654) and the team ID |

## Layout
```
src/shared/          IPC contract (types.ts) and command ids
src-tauri/           Tauri (Rust) backend: git CLI service, parsers, file watcher, terminals (pty), app state, menu
src/renderer/        React UI: graph/, components/, diff/ (patch building, diff3), state/ (zustand)
  src/platform/      bridge.ts: window.git, window.app and window.term on top of Tauri IPC
orca-git-graph/      Separate plugin, see below
```

`orca-git-graph/` is not part of the Karen app: it is a standalone plugin that draws a read-only commit graph in a sidebar panel of [Orca](https://github.com/stablyai/orca), using Karen's lane layout. It has its own [README](orca-git-graph/README.md), version and tests (`npm test` inside the folder), and is not built or shipped with Karen.

## Contributing
Bug reports, fixes and testing on Linux and Windows are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately as described in [SECURITY.md](SECURITY.md). Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License
[MIT](LICENSE)
