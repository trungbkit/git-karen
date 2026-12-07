# Screenshots

Images used by the top-level `README.md`. None are checked in yet; the README has a commented-out
placeholder where the main one goes.

## How to take them

- Run a development build with its own profile, so the installed app and its recent repositories stay
  out of the shots: `KAREN_USER_DATA="$(mktemp -d)" npm run dev`.
- Open a public repository (for example a clone of a well-known open source project), never a private one.
  Check that no private repository names, emails or tokens appear anywhere in the window, including
  recent repositories, tabs and the terminal.
- Dark theme, default density, window about 1440 × 900. Save as PNG; keep each file under about 500 KB
  (`pngquant` or `oxipng` help).

## Shots needed

| File | What it shows |
|---|---|
| `main.png` | The main window: commit graph with several branches and tags, a selected commit's changed files on the right. Used at the top of the README |
| `staging.png` | Staging by hunk: a modified file with one hunk staged and one not, and a commit message being written |
| `diff.png` | A split diff with word-level changes and syntax highlighting |
| `merge.png` | The conflict view or three-way merge tool on a file with conflicts |

Once a file is added, uncomment the image line in the README (or add it under the matching section).
