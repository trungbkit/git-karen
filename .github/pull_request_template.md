## What and why

<!-- What this changes and the reason. Link the issue it fixes: "Fixes #123". -->

## How it was tested

<!-- Tests added or changed, and what you checked by hand in the app. -->

Ran on: <!-- macOS / Linux / Windows -->

## Checklist

- [ ] `npm run typecheck`, `npm run lint`, `npm run test:web` and `npm run test:rust` pass
- [ ] Rust changes: `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings` are clean
- [ ] New logic has tests (vitest for TypeScript, `cargo test` for Rust)
- [ ] Commit messages follow Conventional Commits (`feat(scope): …`, `fix(scope): …`)
- [ ] No new outgoing connection, or it is listed under **Network access** in the README
- [ ] README or `docs/` updated if behaviour changed; screenshot attached for visible changes
