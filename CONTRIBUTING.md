# Contributing to Karen

Thanks for helping. Bug reports, fixes, tests on Linux and Windows, and small focused features are all welcome.
For anything larger than a bug fix, open an issue first so we can agree on the approach before you write the code.

## What Karen will not take

Karen is a local-first Git client. Pull requests that add any of these will be declined, however well made:

- accounts, sign-in to a Karen service, or cloud sync
- team or shared features (shared workspaces, shared patches, presence)
- licence keys, trials or paid-feature gating
- telemetry, analytics or crash reporting that sends data anywhere

Connections to Git hosts and AI providers are fine when they use the user's own token or key and happen only
for features the user turns on. Any new outgoing connection must be added to **Network access** in the README.

## Setting up

You need:

- Node 22 or later
- Rust 1.80 or later (`rustup`), plus the platform prerequisites for [Tauri 2](https://tauri.app/start/prerequisites/)
  (on macOS, the Xcode command line tools)
- `git` 2.30 or later on `PATH` (and `git-lfs` for the LFS features)

```sh
npm install
npm run dev
```

`npm run dev` starts the app with hot reload for the UI and rebuilds the Rust backend when it changes.

### Use a separate profile

If you also use an installed copy of Karen, run the development build with its own profile so it does not touch
your recent repositories, tabs and settings:

```sh
KAREN_USER_DATA="$(mktemp -d)" npm run dev
```

With `KAREN_USER_DATA` set, the app keeps its state in that folder and runs next to the installed app instead of
handing over to it.

## Checks

Run these before opening a pull request:

```sh
npm run typecheck
npm run lint         # oxlint (config in .oxlintrc.json)
npm run test:web     # vitest
npm run test:rust    # cargo test
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

`npm test` runs both test suites. Format Rust code with `cargo fmt` (the settings are in `src-tauri/rustfmt.toml`).
TypeScript has no formatter: match the surrounding style (no semicolons, single quotes, long lines). A lint warning
that is deliberate gets an `eslint-disable-next-line` comment that says why.

To keep the commit that formatted the Rust code out of `git blame`:

```sh
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

## Code conventions

The full set is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#conventions). The ones that come up most:

- **Git commands** live in `src-tauri/src/git/`. Declare a new one in `src/shared/types.ts`, list it in
  `GIT_METHODS` (`src/shared/gitMethods.ts`) and add its arm in `GitService::call`.
  `src/renderer/src/platform/ipcContract.test.ts` fails when the two sides disagree on a method name.
- **Arguments:** a string from the UI or a hosting API that becomes a positional git argument goes through a check
  in `src-tauri/src/git/args.rs` (`rev_arg`, `branch_name`, `remote_url`, …); paths go after `--`.
- **User actions** go through `src/renderer/src/actions/` and `keybindings.ts`, so the menu, command palette and
  shortcuts share one implementation.
- **Preferences:** a new one goes in `PreferencesModal.tsx` and `DEFAULT_PREFERENCES` in `src/shared/types.ts`.
- **Tests:** pure logic gets vitest tests; Rust parsers get `cargo test`; git operations get integration tests
  against real temporary repositories.
- **Security:** keep the Content Security Policy in `src-tauri/tauri.conf.json` and the capabilities in
  `src-tauri/capabilities/default.json` as tight as they are. Do not render HTML from git or hosting data with
  `innerHTML`. Tokens and keys stay in the Rust backend and the OS keychain; they never go to the webview.

Match the style of the surrounding code. Keep pull requests to one change; unrelated refactoring makes them hard
to review.

## Commits and pull requests

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/), as in the existing history:

```
feat(graph): load older commits when scrolling to the end
fix(git): validate names, revisions and URLs from IPC before they reach git
docs(readme): …   test(ipc): …   ci: …   chore(deps): …
```

The scope is the area you changed (`graph`, `diff`, `staging`, `git`, `ai`, `hosting`, `ui`, …). Explain why in
the body when the subject does not say it.

In the pull request, describe what changed and how you tested it. Mention which systems you ran it on, and add a
screenshot for visible changes. Do not change the version number; releases are cut separately.

## Reporting bugs

Use the bug report form in [Issues](https://github.com/trungbkit/git-karen/issues/new/choose). Include your system,
the Karen version (shown in Preferences → General) and `git --version`.

Report security problems privately instead: see [SECURITY.md](SECURITY.md).

## Licence

By contributing, you agree that your contributions are licensed under the [MIT licence](LICENSE).
