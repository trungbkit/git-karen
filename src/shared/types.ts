// Shared contract between the main process (git backend) and the renderer.
// Everything that crosses the IPC boundary must be plain, structured-cloneable data.
import type { IssueLinkConfig } from './integrations'

export interface Signature {
  name: string
  email: string
  /** Unix epoch milliseconds */
  date: number
}

export interface Commit {
  sha: string
  parents: string[]
  author: Signature
  committer: Signature
  /** First line of the message */
  summary: string
  /** Rest of the message after the summary (may be empty) */
  body: string
  /** Ref names pointing at this commit, e.g. "refs/heads/main", "refs/tags/v1" */
  refs: string[]
  /** At the edge of a shallow clone: its parents were not downloaded (git reports none) */
  grafted?: boolean
}

export type RefType = 'local' | 'remote' | 'tag' | 'stash' | 'head'

export interface Ref {
  /** Full ref name, e.g. "refs/heads/main" */
  fullName: string
  /** Short display name, e.g. "main", "origin/main", "v1.0" */
  name: string
  type: RefType
  sha: string
  /** For local branches: upstream full name, e.g. "refs/remotes/origin/main" */
  upstream?: string
  ahead?: number
  behind?: number
  /** For remote branches: remote name */
  remote?: string
  isHead?: boolean
  /** For annotated tags: tag message */
  message?: string
  /** Committer date of the commit the ref points at (Unix epoch milliseconds) */
  date?: number
  /** Author of the commit the ref points at */
  author?: string
  /** Summary of the commit the ref points at */
  summary?: string
  /** Remote branch its remote's HEAD points at (the remote's default branch) */
  isDefault?: boolean
}

export interface Stash {
  index: number
  /** "stash@{0}" */
  ref: string
  sha: string
  message: string
  date: number
  /** SHA of the commit the stash was based on */
  baseSha: string
}

export interface Remote {
  name: string
  fetchUrl: string
  pushUrl: string
}

export interface Submodule {
  name: string
  path: string
  url: string
  sha: string
  /** ' ' in sync, '-' not initialised, '+' out of sync, 'U' conflicts */
  state: 'clean' | 'uninitialized' | 'modified' | 'conflict'
}

export interface Worktree {
  path: string
  head: string
  branch?: string
  isMain: boolean
  locked: boolean
  lockReason?: string
  detached: boolean
  prunable: boolean
  /** Uncommitted changes of a linked worktree (absent for the worktree that was queried) */
  changes?: WorktreeChanges
}

export interface WorktreeChanges {
  modified: number
  added: number
  deleted: number
  conflicted: number
}

export type FileStatusCode =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'untracked'
  | 'conflicted'
  | 'typechange'

export interface FileChange {
  path: string
  oldPath?: string
  status: FileStatusCode
  additions?: number
  deletions?: number
  binary?: boolean
}

export interface WorkingStatus {
  branch: string | null
  detached: boolean
  headSha: string | null
  upstream?: string
  ahead: number
  behind: number
  staged: FileChange[]
  unstaged: FileChange[]
  conflicted: FileChange[]
  /** In-progress operation, if any */
  operation: RepoOperation | null
  /** A shallow clone: the history stops at grafted commits (`Commit.grafted`) */
  shallow: boolean
  /** Only part of the tree is checked out; null when sparse checkout is off */
  sparse: SparseState | null
}

export interface SparseState {
  /** Cone mode: `paths` are folders. Otherwise they are gitignore-style patterns. */
  cone: boolean
  paths: string[]
}

/** What `clone` downloads and checks out. Empty: everything. */
export interface CloneOptions {
  /** Only the newest N commits of each branch (1 to 1,000,000) */
  depth?: number
  /** Only commits since this date, YYYY-MM-DD */
  shallowSince?: string
  /** Fetch one branch only (`branch`, or the remote's default) */
  singleBranch?: boolean
  /** The branch to check out; default: the remote's default branch */
  branch?: string
  /** Check out only these folders (sparse checkout, cone mode) */
  sparse?: string[]
  /** Download file contents when first needed (`--filter=blob:none`); implied by `sparse` */
  blobless?: boolean
}

export type RepoOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect'

export interface DiffLine {
  type: 'context' | 'add' | 'del' | 'meta'
  content: string
  oldLine?: number
  newLine?: number
}

export interface DiffHunk {
  header: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: DiffLine[]
}

export interface FileDiff {
  path: string
  oldPath?: string
  binary: boolean
  hunks: DiffHunk[]
  /** Raw patch header lines (diff --git ..., index ..., ---, +++) needed to rebuild partial patches */
  headerLines: string[]
  isNew?: boolean
  isDeleted?: boolean
}

export interface CommitStats {
  additions: number
  deletions: number
  files: number
}

export interface CommitDetail {
  commit: Commit
  files: FileChange[]
}

/** Two revisions side by side: `ahead` commits are only on `to`, `behind` only on `from`. */
export interface CommitComparison {
  /** null when the histories share no commit */
  mergeBase: string | null
  /** Changes of `to` against the merge base (three-dot) or against `from` (two-dot) */
  files: FileChange[]
  /** Newest first, at most 500 */
  ahead: Commit[]
  behind: Commit[]
  aheadCount: number
  behindCount: number
}

export interface BlameLine {
  sha: string
  author: string
  date: number
  summary: string
  line: number
  content: string
  /** Line number in the commit's version of the file */
  origLine: number
  /** The file's path in that commit (differs after renames, or for lines copied from another file) */
  path: string
  /** The commit's parent and the file's path there; absent where the line's commit created the file */
  previous?: { sha: string; path: string }
}

/** A commit of a file's history (`git log --follow`) with the file's path in it. */
export interface FileHistoryCommit extends Commit {
  path: string
  /** Path before the commit when it renamed or copied the file */
  oldPath?: string
}

/** A file's contents at a revision, for image diffs. */
export interface ImageBlob {
  base64: string
  /** Bytes */
  size: number
}

/** A working-copy file for the file explorer: its text (up to 2 MB) or, for a binary file, only its size. */
export interface RepoFile {
  /** Bytes on disk */
  size: number
  binary: boolean
  /** Absent for binary files */
  text?: string
  /** `text` holds only the start of the file */
  truncated: boolean
  /** The bytes read are valid UTF-8 (false when `text` holds replacement characters) */
  utf8: boolean
  /** Size and modification time as read: writeFile refuses to save over a file whose tag changed */
  etag: string
}

export type DiffTarget =
  | { kind: 'working'; path: string; staged: boolean }
  /** `oldPath` (where a renamed file came from) makes the diff show the rename */
  | { kind: 'commit'; sha: string; path: string; oldPath?: string }
  | { kind: 'compare'; from: string; to: string; path: string }

export interface DiffOptions {
  /** Lines of context around each change (git's default is 3) */
  context?: number
  ignoreWhitespace?: boolean
}

/** `keep` moves HEAD like hard but refuses to overwrite uncommitted changes (used by undo) */
export type ResetMode = 'soft' | 'mixed' | 'hard' | 'keep'

export interface RebaseTodoItem {
  action: 'pick' | 'reword' | 'squash' | 'fixup' | 'drop' | 'edit'
  sha: string
  /** New message, used for reword/squash */
  message?: string
}

export interface LogOptions {
  /** Max commits to return. Default 2000. */
  limit?: number
  skip?: number
  /** Include all refs (branches, remotes, tags, stashes). Default true. */
  all?: boolean
}

export interface ConflictFile {
  path: string
  base: string | null
  ours: string | null
  theirs: string | null
  /** Current working-tree content (with conflict markers) */
  merged: string
}

/** One HEAD reflog record, newest first. */
export interface ReflogEntry {
  index: number
  /** "HEAD@{3}" */
  selector: string
  sha: string
  /** What moved HEAD, e.g. "commit", "checkout", "reset", "rebase (finish)" */
  action: string
  message: string
  /** Unix epoch milliseconds */
  date: number
}

/** Work-tree content of a file saved before a discard; `blob` is null when the file did not exist. */
export interface FileBackup {
  path: string
  blob: string | null
  executable: boolean
}

/** What discarding work-tree changes would lose. */
export interface DiscardImpact {
  files: number
  additions: number
  deletions: number
  untracked: number
  binary: number
}

/** A local branch that may be cleaned up, with what a quick scan against the base branch found (see GitApi.mergedBranches). */
export interface MergedBranch {
  name: string
  sha: string
  /** merged: its tip is in the base; gone: its upstream was deleted, not known whether its work reached the base;
   *  unknown: neither, only a squash check (GitApi.checkSquashMerged) can tell */
  reason: 'merged' | 'gone' | 'unknown'
  /** Its upstream was deleted on the remote */
  gone: boolean
  /** Full name of its upstream, when that still exists */
  upstream?: string
  /** Its upstream holds nothing the base lacks, so deleting it on the remote loses no work */
  upstreamMerged: boolean
  /** Its upstream may be deleted and points at the same commit, so it counts as merged once the branch is squash merged */
  upstreamMatches: boolean
  /** Path of the worktree that has it checked out */
  worktree?: string
  date?: number
  author?: string
  summary?: string
}

/** Whether a branch's changes reached the base branch as other commits (squash or rebase merge). */
export interface SquashCheck {
  name: string
  squashed: boolean
  /** Commits of the branch whose changes are not in the base, newest first, at most 20 */
  unmerged: { sha: string; summary: string }[]
  /** Total number of such commits */
  unmergedCount: number
}

export interface BranchDeletion {
  name: string
  /** git's message when the branch could not be deleted */
  error?: string
}

export interface BranchImpact {
  /** Commits of the branch missing from HEAD */
  unmerged: number
  /** Commits reachable from no other branch, remote branch or tag */
  orphaned: number
}

/** Someone who authored recent commits (for Co-authored-by trailers), most commits first. */
export interface Author {
  name: string
  email: string
  commits: number
}

/** Signature of a signed commit. `unverified`: git cannot check it (key unknown, no allowed signers file). */
export interface CommitSignature {
  status: 'good' | 'untrusted' | 'expired' | 'revoked' | 'bad' | 'unverified'
  format: 'openpgp' | 'ssh' | 'x509'
  signer: string | null
  key: string | null
}

export interface CommitOptions {
  amend?: boolean
  /** With amend, change only the message: staged changes stay staged and out of the commit */
  messageOnly?: boolean
  noVerify?: boolean
  /** Add a Signed-off-by trailer */
  signoff?: boolean
  /** true signs (-S), false never signs, absent follows commit.gpgsign */
  sign?: boolean
}

export interface RepoInfo {
  path: string
  name: string
  gitDir: string
  isBare: boolean
}

/** A repository found by scanning the discovery folders (`AppApi.discoverRepos`). */
export interface DiscoveredRepo {
  path: string
  name: string
  /** Last change to its index or HEAD (Unix epoch milliseconds), 0 when unknown */
  modified: number
}

export interface RecentRepo {
  path: string
  name: string
  lastOpened: number
  favorite?: boolean
}

/** A named list of repositories shown together in the workspace view. */
export interface Workspace {
  name: string
  /** Repository paths */
  repos: string[]
}

/** What the workspace view shows for a repository (one `git status`, no line counts). */
export interface RepoSummary {
  branch: string | null
  detached: boolean
  headSha: string | null
  upstream?: string
  ahead: number
  behind: number
  /** Files with uncommitted changes (staged, unstaged, untracked or conflicted); an untracked folder counts once */
  changes: number
  conflicted: number
  operation: RepoOperation | null
}

/** Graph search filters that need the history itself (`path:` and `content:`). */
export interface SearchLogOptions {
  /** Pathspecs; a commit matches when it touches any of them */
  paths?: string[]
  /** Commits that add or remove this string (`git log -S`) */
  content?: string
  /** Oldest commit date to walk to (Unix epoch milliseconds) */
  since?: number
  limit?: number
}

/**
 * A path to open from outside the window: the command line (or Finder / the Dock), a karen:// link,
 * a file or folder dropped on the window, or the recent repositories of the menu bar icon.
 */
export interface OpenRequest {
  path: string
  source: 'cli' | 'link' | 'drop' | 'tray'
}

/** A coding agent in a built-in terminal, as the menu bar icon shows it (src-tauri/src/tray.rs). */
export interface AgentStatus {
  /** The terminal session */
  key: string
  repo: string
  repoName: string
  /** The agent's name, e.g. "Claude Code" */
  agent: string
  /** Shown after the repository, e.g. the branch of the worktree the agent runs in */
  label?: string
  /** Waiting for the user and not yet looked at: 'attention' */
  activity: 'idle' | 'working' | 'attention'
}

/** The `karen [path]` command line tool. */
export interface CliStatus {
  /** macOS and Linux */
  supported: boolean
  installed: boolean
  /** Where the command goes on the PATH */
  linkPath: string
  /** The script the link points to */
  scriptPath: string
  /** Shell command that installs it with elevated rights */
  manualCommand: string
}

export interface Preferences {
  /** 'system' follows the OS light/dark setting (dark or light theme), live */
  theme: ThemeName | 'system'
  /** Custom accent colour (#rrggbb); empty uses the theme's own, 'system' the macOS accent colour */
  accentColor: string
  /** Row heights of the graph, file lists and left panel (CSS `--row-h`) */
  density: 'comfortable' | 'compact'
  islandLayout: boolean
  /** Look of controls, menus and lists: Karen's own, after native macOS apps, or a HUD (works with any theme) */
  uiStyle: UiStyle
  /** HUD style only: glow on live states (HEAD, focus, running work) */
  hudGlow: 'off' | 'subtle' | 'strong'
  /** HUD style only: a faint grid behind the graph and panels */
  hudGrid: boolean
  /** HUD style only: faint horizontal scanlines over the window */
  hudScanlines: boolean
  /** HUD style only: pulses and sweeps (always off when the system asks to reduce motion) */
  hudMotion: boolean
  /** Christmas theme only: falling snow and Santa's sleigh (always off when the system asks to reduce motion) */
  xmasSnow: boolean
  /** Christmas theme only: lights, snow on the status bar, the winter scene, a star on HEAD and candy-cane scrollbars */
  xmasDecor: boolean
  autoFetchMinutes: number
  defaultBranchName: string
  /** Commits in the graph's first page, and in each page loaded when scrolling to its end */
  commitLimit: number
  showAuthorColumn: boolean
  showDateColumn: boolean
  showShaColumn: boolean
  /** Graph "Changes" column: +/- bar and file count per commit */
  showChangesColumn: boolean
  /** Show the commit description after the summary in the graph */
  showCommitDescription: boolean
  /** Gravatar avatars on graph nodes (falls back to initials) */
  showAvatars: boolean
  /** 'rich' = avatar nodes (22px lanes), 'compact' = small dots (10px lanes) */
  graphMode: 'rich' | 'compact'
  /** A WIP row in the graph for every other worktree with uncommitted changes */
  showWorktreeWips: boolean
  /** Persisted graph column widths, keyed by column id */
  graphColumnWidths: Record<string, number>
  externalEditor: string
  /** Arguments opening a file at a line, with {file} and {line}; empty picks them from the editor's name */
  editorLineArgs: string
  externalTerminal: string
  /** Command lines typed into the built-in terminal to start each coding agent (flags allowed) */
  claudeCommand: string
  opencodeCommand: string
  /** Tell when a coding agent in the built-in terminal finishes or needs input (tab badges; a notification when Karen is in the background; on macOS a count on the Dock icon) */
  agentNotifications: boolean
  /** macOS: an icon in the menu bar with the state of every coding agent, recent repositories and a way back to each */
  showMenuBarIcon: boolean
  /** Usage limits of the Claude Code, Codex and OpenCode subscriptions in the status bar (checked every few minutes) */
  showAgentUsage: boolean
  diffTool: string
  mergeTool: string
  rememberTabs: boolean
  dateFormat: 'relative' | 'absolute'
  pushAfterCommit: boolean
  /** Terminal button toggles the built-in terminal (false: opens the external terminal) */
  useInAppTerminal: boolean
  /** git -c gpg / signing handled by user's git config */
  fontSize: number
  /** Font family of the interface / of code, diffs and the terminal; empty uses the built-in stack (CSS `--font-ui`, `--font-mono`) */
  uiFont: string
  monoFont: string
  /** Colour code in diff, blame and merge views */
  syntaxHighlighting: boolean
  /** Main layout column widths (px), set by dragging the panel splitters */
  leftPanelWidth: number
  rightPanelWidth: number
  /** Smart commit: comma-separated branches to open pull requests against */
  smartCommitTargets: string
  /** Comma-separated branches that smart commit only merges through the hosting UI, never locally, and that
   *  clean up merged branches never offers */
  protectedBranches: string
  /** Order of branches in the left panel: by name, or most recent commit first */
  branchSort: 'name' | 'date'
  /** Left panel folders opened or closed by hand, by repo path, then folder key (true = collapsed) */
  collapsedGroups: Record<string, Record<string, boolean>>
  /** Saved graph views, by repo path */
  viewPresets: Record<string, ViewPreset[]>
  /** Clean up merged branches: last base and remote choice, by repo path */
  cleanup: Record<string, { base?: string; alsoRemote?: boolean }>
  /** Issue links in commit messages, by repo path (absent = provider #123 links only) */
  issueLinks: Record<string, IssueLinkConfig>
  /** Commit composer: Conventional Commits type and scope pickers, and a lint for the format */
  conventionalCommits: boolean
  /** Latest commit messages, newest first, by repo path */
  commitHistory: Record<string, string[]>
  /** Folders the welcome screen scans for repositories (two levels deep); `~` is the home folder */
  repoScanDirs: string[]
  /** The first-run guide on the welcome screen was finished or dismissed */
  onboardingDone: boolean
  /** Guide steps already done: 'open', 'palette', 'shortcuts' */
  onboardingSteps: string[]
  /** Check for new releases at launch and every few hours, and download them in the background */
  autoUpdate: boolean
}

export type ThemeName = 'dark' | 'light' | 'nord' | 'solarized' | 'hud' | 'christmas'

export type UiStyle = 'default' | 'macos' | 'hud'

/** Preferences a graph view preset captures. */
export const GRAPH_VIEW_KEYS = [
  'showAuthorColumn',
  'showDateColumn',
  'showShaColumn',
  'showChangesColumn',
  'showCommitDescription',
  'showAvatars',
  'graphMode',
  'graphColumnWidths'
] as const

export type GraphViewPrefs = Pick<Preferences, (typeof GRAPH_VIEW_KEYS)[number]>

/** A named graph view: hidden and soloed refs, columns, column widths and graph style. */
export interface ViewPreset {
  name: string
  hiddenRefs: string[]
  soloRefs: string[]
  view: GraphViewPrefs
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'dark',
  accentColor: '',
  density: 'comfortable',
  islandLayout: false,
  uiStyle: 'default',
  hudGlow: 'subtle',
  hudGrid: true,
  hudScanlines: false,
  hudMotion: true,
  xmasSnow: true,
  xmasDecor: true,
  autoFetchMinutes: 1,
  defaultBranchName: 'main',
  commitLimit: 2000,
  showAuthorColumn: true,
  showDateColumn: true,
  showShaColumn: false,
  showChangesColumn: false,
  showCommitDescription: true,
  showAvatars: true,
  graphMode: 'rich',
  showWorktreeWips: true,
  graphColumnWidths: {},
  externalEditor: 'code',
  editorLineArgs: '',
  externalTerminal: 'Terminal',
  claudeCommand: 'claude',
  opencodeCommand: 'opencode',
  agentNotifications: true,
  showMenuBarIcon: true,
  showAgentUsage: true,
  diffTool: '',
  mergeTool: '',
  rememberTabs: true,
  dateFormat: 'relative',
  pushAfterCommit: false,
  useInAppTerminal: true,
  fontSize: 13,
  uiFont: '',
  monoFont: '',
  syntaxHighlighting: true,
  leftPanelWidth: 260,
  rightPanelWidth: 380,
  smartCommitTargets: 'uat,main',
  protectedBranches: 'main,master,uat,staging',
  branchSort: 'name',
  collapsedGroups: {},
  viewPresets: {},
  cleanup: {},
  issueLinks: {},
  conventionalCommits: false,
  commitHistory: {},
  repoScanDirs: ['~/Projects', '~/git', '~/Personal'],
  onboardingDone: false,
  onboardingSteps: [],
  autoUpdate: true
}

export interface AppState {
  recent: RecentRepo[]
  openTabs: string[]
  activeTab: string | null
  preferences: Preferences
  workspaces: Workspace[]
}

/** A debounced batch of file-system changes in an open repo. `refs`: HEAD, branches, tags or stashes moved (reload the
 * history); `worktree`: only the index or work-tree files changed (the status is enough). */
export interface RepoChangedEvent {
  repo: string
  scope: 'refs' | 'worktree'
}

/** An open repo cannot be watched, or only partly (e.g. the inotify watch limit on Linux); `message` says why */
export interface WatchFailedEvent {
  repo: string
  message: string
}

/** git or ssh asks the user something during a remote operation (src-tauri/src/askpass.rs) */
export interface AskPassPrompt {
  id: number
  /** The repository, or a clone's destination folder */
  repo: string
  /** The git operation asking, e.g. "fetch", "push", "clone" */
  operation: string
  /** Exactly what git or ssh asked, e.g. "Password for 'https://alice@github.com': " */
  prompt: string
  /** ssh's SSH_ASKPASS_PROMPT: "confirm" (a yes/no question) or "none" (a notice) */
  sshPrompt: string | null
}

/** Long-running git output streamed to the renderer (fetch/pull/push/clone progress). */
export interface ProgressEvent {
  repo: string
  op: string
  message: string
}

/** What each step of the smart commit pipeline (stage -> commit -> push -> PR) would have to do. */
export interface SmartStatus {
  branch: string | null
  /** origin, or the first remote */
  remote: string | null
  hasCommits: boolean
  /** Tracked files modified but not staged */
  unstaged: boolean
  untracked: boolean
  staged: boolean
  /** The branch has commits the remote lacks (or isn't on the remote at all). Assumes a fresh fetch. */
  unpushed: boolean
  /** The GitHub CLI is installed */
  gh: boolean
}

/** Raw changes a commit would contain, for the AI to describe. */
export interface PendingDiff {
  diff: string
  /** New files (they appear in no diff); empty unless unstaged changes were included */
  untracked: string[]
}

/** What a pull request from a branch into `remote/target` would contain. */
export interface BranchComparison {
  targetExists: boolean
  /** Subjects of the commits the branch adds, newest first */
  commits: string[]
  stat: string
  diff: string
}

/** One commit's message and patch (merges against their first parent), for describing a selection of commits. */
export interface CommitPatch {
  sha: string
  author: string
  message: string
  diff: string
}

export interface PrTemplate {
  path: string
  content: string
}

export interface PullRequestResult {
  status: 'created' | 'exists' | 'skipped'
  url?: string
  /** Why it was skipped */
  message?: string
}

/**
 * The API exposed on `window.git` and `window.app` (installed by src/renderer/src/platform/bridge.ts).
 * Every repo-scoped call takes the repo path as its first argument.
 */
export interface GitApi {
  // repository lifecycle
  open(path: string): Promise<RepoInfo>
  init(path: string, defaultBranch?: string): Promise<RepoInfo>
  clone(url: string, dest: string, opts?: CloneOptions): Promise<RepoInfo>

  // reading
  log(repo: string, opts?: LogOptions): Promise<Commit[]>
  refs(repo: string): Promise<Ref[]>
  stashes(repo: string): Promise<Stash[]>
  remotes(repo: string): Promise<Remote[]>
  submodules(repo: string): Promise<Submodule[]>
  worktrees(repo: string): Promise<Worktree[]>
  status(repo: string): Promise<WorkingStatus>
  commitDetail(repo: string, sha: string): Promise<CommitDetail>
  /** `threeDot` (default true) diffs against the merge base, like `git diff from...to` */
  compareCommits(repo: string, from: string, to: string, threeDot?: boolean): Promise<CommitComparison>
  diff(repo: string, target: DiffTarget, opts?: DiffOptions): Promise<FileDiff | null>
  fileContent(repo: string, rev: string | null, path: string): Promise<string>
  /** Follows moved and copied lines (`-M -C`); `rev` blames the file as it was in that commit */
  blame(repo: string, path: string, rev?: string): Promise<BlameLine[]>
  /** Follows renames: each commit carries the file's path in it */
  fileHistory(repo: string, path: string, limit?: number): Promise<FileHistoryCommit[]>
  /** The file's bytes in the working copy (`rev` null), the index (`rev` '') or a revision; null when absent there */
  imageBlob(repo: string, rev: string | null, path: string): Promise<ImageBlob | null>
  /** Files of the working copy: tracked ones still on disk and untracked ones that are not ignored, sorted */
  listFiles(repo: string): Promise<string[]>
  /** A working-copy file for viewing (refuses paths that lead outside the repository) */
  readFile(repo: string, path: string): Promise<RepoFile>
  /** Save text over an existing working-copy file read as `etag`; fails with FILE_CHANGED when it changed since. Returns the new etag. */
  writeFile(repo: string, path: string, text: string, etag: string): Promise<string>
  searchCommits(repo: string, query: string, limit?: number): Promise<Commit[]>
  /** Shas of graph commits (newest first) matching the path / content filters */
  searchLog(repo: string, opts: SearchLogOptions): Promise<string[]>
  repoSummary(repo: string): Promise<RepoSummary>
  /** Line/file counts per commit (merges are diffed against their first parent). */
  commitStats(repo: string, shas: string[]): Promise<Record<string, CommitStats>>
  conflict(repo: string, path: string): Promise<ConflictFile>

  // staging
  stage(repo: string, paths: string[]): Promise<void>
  unstage(repo: string, paths: string[]): Promise<void>
  stageAll(repo: string): Promise<void>
  unstageAll(repo: string): Promise<void>
  discard(repo: string, paths: string[]): Promise<void>
  /** Apply a (partial) patch to the index (stage) or reverse-apply it (unstage), or to the work tree (discard). */
  applyPatch(repo: string, patch: string, opts: { cached: boolean; reverse: boolean }): Promise<void>
  resolveConflict(repo: string, path: string, content: string): Promise<void>
  takeSide(repo: string, paths: string[], side: 'ours' | 'theirs'): Promise<void>
  ignore(repo: string, pattern: string): Promise<void>

  // committing
  commit(repo: string, message: string, opts?: CommitOptions): Promise<string>
  headMessage(repo: string): Promise<string>
  /** Contents of the file `commit.template` points at, or null */
  commitTemplate(repo: string): Promise<string | null>
  /** Authors of the latest `limit` commits on all branches (default 500) */
  recentAuthors(repo: string, limit?: number): Promise<Author[]>
  /** Sign a throwaway commit object, optionally with another gpg.format / user.signingkey; resolves to the format used */
  testSigning(repo: string | null, format?: string | null, key?: string | null): Promise<string>
  /** null when the commit is not signed */
  signatureStatus(repo: string, sha: string): Promise<CommitSignature | null>
  /** Staged and unstaged changes of every tracked file against HEAD (untracked files excluded) */
  headDiff(repo: string): Promise<FileDiff[]>

  // branches & tags
  createBranch(repo: string, name: string, startPoint?: string, checkout?: boolean): Promise<void>
  deleteBranch(repo: string, name: string, force?: boolean): Promise<void>
  deleteRemoteBranch(repo: string, remote: string, name: string): Promise<void>
  /** Every local branch that may be cleaned up, compared with `base` (e.g. "refs/remotes/origin/main"): merged,
   *  upstream deleted, or unknown until checked for squash merges. Built-in, Gitflow, base and `opts.protected`
   *  branches are never listed; checked-out branches come with their worktree. */
  mergedBranches(repo: string, base: string, opts?: { protected?: string[] }): Promise<MergedBranch[]>
  /** Whether each local branch of `names` reached `base` through a squash or rebase merge, in the order of `names` */
  checkSquashMerged(repo: string, base: string, names: string[]): Promise<SquashCheck[]>
  /** Force-delete local branches; one failure does not stop the others */
  deleteBranches(repo: string, names: string[]): Promise<BranchDeletion[]>
  deleteRemoteBranches(repo: string, remote: string, names: string[]): Promise<void>
  renameBranch(repo: string, oldName: string, newName: string): Promise<void>
  /** Point a branch that no worktree has checked out at `sha`; fails when it no longer points at `from`. */
  moveBranch(repo: string, name: string, sha: string, from: string): Promise<void>
  checkout(repo: string, ref: string): Promise<void>
  /** Checkout a remote branch, creating a local tracking branch */
  checkoutRemote(repo: string, remoteRef: string, localName?: string): Promise<void>
  setUpstream(repo: string, branch: string, upstream: string): Promise<void>
  createTag(repo: string, name: string, sha: string, message?: string): Promise<void>
  deleteTag(repo: string, name: string): Promise<void>
  pushTag(repo: string, remote: string, name: string): Promise<void>
  deleteRemoteTag(repo: string, remote: string, name: string): Promise<void>

  // history manipulation
  merge(repo: string, ref: string, opts?: { ffOnly?: boolean; noFf?: boolean; squash?: boolean }): Promise<void>
  rebase(repo: string, onto: string): Promise<void>
  interactiveRebase(repo: string, onto: string, todo: RebaseTodoItem[]): Promise<void>
  cherryPick(repo: string, shas: string[]): Promise<void>
  revert(repo: string, sha: string): Promise<void>
  reset(repo: string, sha: string, mode: ResetMode): Promise<void>
  continueOperation(repo: string): Promise<void>
  abortOperation(repo: string): Promise<void>
  skipOperation(repo: string): Promise<void>

  // stashes
  stashSave(repo: string, message?: string, includeUntracked?: boolean): Promise<void>
  stashApply(repo: string, index: number): Promise<void>
  stashPop(repo: string, index: number): Promise<void>
  stashDrop(repo: string, index: number): Promise<void>

  // remotes
  /** `background`: an automatic fetch, stopped when it prints nothing for 90 s (a hung connection) */
  fetch(repo: string, remote?: string, prune?: boolean, background?: boolean): Promise<void>
  pull(repo: string, mode?: 'ff' | 'ff-only' | 'rebase'): Promise<void>
  /** Shallow clones: fetch `deepen` more commits behind the history's edge, or all of it (null). Default remote when null. */
  fetchHistory(repo: string, remote: string | null, deepen: number | null): Promise<void>
  /** `set` replaces the checked-out folders (turning sparse checkout on), `add` adds some, `disable` checks out everything. Cone mode. */
  sparseCheckout(repo: string, action: 'set' | 'add' | 'disable', paths: string[]): Promise<void>
  /** Every folder in HEAD's tree, sorted, including those a sparse checkout leaves out */
  treeFolders(repo: string): Promise<string[]>
  push(repo: string, opts?: { remote?: string; branch?: string; force?: boolean; setUpstream?: boolean }): Promise<void>
  addRemote(repo: string, name: string, url: string): Promise<void>
  removeRemote(repo: string, name: string): Promise<void>
  editRemote(repo: string, name: string, url: string): Promise<void>

  // submodules & worktrees
  submoduleUpdate(repo: string, path?: string): Promise<void>
  submoduleAdd(repo: string, url: string, path: string): Promise<void>
  worktreeAdd(repo: string, path: string, ref: string, newBranch?: string, lock?: boolean): Promise<void>
  worktreeRemove(repo: string, path: string, force?: boolean): Promise<void>
  worktreeLock(repo: string, path: string, lock: boolean, reason?: string): Promise<void>
  worktreePrune(repo: string): Promise<void>

  // config
  /** The value in effect, or with `local` only the repository's own .git/config; `repo` null reads the global config */
  getConfig(repo: string | null, key: string, local?: boolean): Promise<string | null>
  setConfig(repo: string | null, key: string, value: string, global?: boolean): Promise<void>
  /** Remove a config key (no error when it is not set) */
  unsetConfig(repo: string | null, key: string, global?: boolean): Promise<void>

  // gitflow (git-flow-avh style, implemented natively)
  gitflowInit(repo: string, config: GitflowConfig): Promise<void>
  gitflowConfig(repo: string): Promise<GitflowConfig | null>
  gitflowStart(repo: string, kind: GitflowKind, name: string): Promise<void>
  gitflowFinish(repo: string, kind: GitflowKind, name: string, opts?: { tagMessage?: string; deleteBranch?: boolean }): Promise<void>

  // lfs
  lfsInstalled(repo: string): Promise<boolean>
  lfsTrack(repo: string, pattern: string): Promise<void>
  lfsCommand(repo: string, cmd: 'fetch' | 'pull' | 'push' | 'prune' | 'checkout'): Promise<void>

  // smart commit (AI commit messages and pull requests)
  smartStatus(repo: string): Promise<SmartStatus>
  pendingDiff(repo: string, includeUnstaged: boolean): Promise<PendingDiff>
  compareBranch(repo: string, from: string, target: string, remote: string): Promise<BranchComparison>
  prTemplate(repo: string): Promise<PrTemplate | null>
  /** Message and patch of each commit, in the order given (at most 100) */
  commitPatches(repo: string, shas: string[]): Promise<CommitPatch[]>
  /** Open a GitHub PR with the gh CLI, unless the branches aren't on the remote, nothing is new, or one is open */
  createPullRequest(repo: string, remote: string, from: string, to: string, title: string, body: string): Promise<PullRequestResult>

  // undo & recovery
  /** HEAD reflog, newest first (default limit 1000) */
  reflog(repo: string, limit?: number): Promise<ReflogEntry[]>
  /** Commit a revision points at, or null when it does not exist */
  resolveRef(repo: string, rev: string): Promise<string | null>
  /** Commits reachable from `include` but from none of `exclude` */
  countCommits(repo: string, include: string, exclude?: string[]): Promise<number>
  branchImpact(repo: string, branch: string): Promise<BranchImpact>
  discardImpact(repo: string, paths: string[]): Promise<DiscardImpact>
  /** Dangling stash commit of the uncommitted changes to tracked files (null when there are none) */
  snapshot(repo: string): Promise<string | null>
  applySnapshot(repo: string, sha: string): Promise<void>
  /** Put a stash commit back on the stash list */
  stashStore(repo: string, sha: string, message: string): Promise<void>
  /** Revert a stash pop: drop its changes, re-apply the `snapshot` taken before it and restore the entry */
  undoStashPop(repo: string, sha: string, message: string, snapshot: string | null): Promise<void>
  /** Move a branch back to `sha`; the checked-out branch (or detached HEAD, `branch` null) via reset --keep */
  restoreBranch(repo: string, branch: string | null, sha: string): Promise<void>
  backupFiles(repo: string, paths: string[]): Promise<FileBackup[]>
  restoreFiles(repo: string, backups: FileBackup[]): Promise<void>
  /** Push a commit to `remote/branch`; with `lease` it is forced only while the remote is still at that commit */
  pushSha(repo: string, remote: string, sha: string, branch: string, lease?: string | null): Promise<void>

  /**
   * Stop the clone, fetch, pull or push running on `repo` (a clone: its destination folder), including ones waiting
   * for another to finish. They fail with `GIT_CANCELLED`. Resolves to whether anything was running.
   */
  cancelOperation(repo: string): Promise<boolean>

  // watching
  watch(repo: string): Promise<void>
  unwatch(repo: string): Promise<void>
}

export type GitflowKind = 'feature' | 'release' | 'hotfix'

export interface GitflowConfig {
  master: string
  develop: string
  feature: string
  release: string
  hotfix: string
  versionTag: string
}

/** Where releases are published (the updater reads `latest.json` from the latest one) */
export const RELEASES_URL = 'https://github.com/trungbkit/git-karen/releases'

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'upToDate'
  /** Found and not downloaded: not yet, or the download failed (`error`) */
  | 'available'
  | 'downloading'
  /** Downloaded and verified; installed on restart */
  | 'ready'
  | 'installing'
  /** The check failed (`error`) */
  | 'error'

/** App update state, shared by every window (src-tauri/src/updater.rs). */
export interface UpdateStatus {
  phase: UpdatePhase
  currentVersion: string
  /** The release the last check found */
  version: string | null
  notes: string | null
  /** RFC 3339 */
  date: string | null
  downloaded: number
  total: number | null
  error: string | null
  /** Unix ms of the last check that reached the server */
  checkedAt: number | null
  /** False in development builds: they check but never download or install */
  canInstall: boolean
}

/** One limit window of a subscription (src-tauri/src/agent_usage.rs) */
export interface UsageWindow {
  /** "5-hour", "Weekly", "Premium requests"… */
  label: string
  /** 0–100 */
  usedPercent: number
  /** Unix ms */
  resetsAt: number | null
}

/** One subscription a coding agent uses: Claude, ChatGPT, GitHub Copilot, or API keys (no limits) */
export interface UsageSource {
  provider: string
  plan: string | null
  windows: UsageWindow[]
  note: string | null
  error: string | null
}

export type UsageAgentId = 'claude' | 'codex' | 'opencode'

export interface AgentUsage {
  id: UsageAgentId
  name: string
  /** False when the agent has no sign-in on this machine */
  signedIn: boolean
  sources: UsageSource[]
  /** Unix ms */
  checkedAt: number
}

export interface AppApi {
  getState(): Promise<AppState>
  setOpenTabs(tabs: string[], active: string | null): Promise<void>
  addRecent(path: string): Promise<RecentRepo[]>
  toggleFavorite(path: string): Promise<RecentRepo[]>
  removeRecent(path: string): Promise<RecentRepo[]>
  setPreferences(prefs: Partial<Preferences>): Promise<Preferences>
  pickDirectory(title?: string): Promise<string | null>
  openExternal(url: string): Promise<void>
  showInFolder(path: string): Promise<void>
  /** With a line, opens the file there (see `Preferences.editorLineArgs`) */
  openInEditor(repo: string, file?: string, line?: number): Promise<void>
  openTerminal(repo: string): Promise<void>
  /** Full path of each program on the login shell's PATH, or null (bare names only; aliases are not seen) */
  findExecutables(names: string[]): Promise<(string | null)[]>
  /** A system notification, and a dock bounce / taskbar flash on the window */
  notify(title: string, body?: string): Promise<void>
  /** Replace every workspace (names must be unique) */
  setWorkspaces(workspaces: Workspace[]): Promise<Workspace[]>
  /** Paths waiting to be opened (command line, links, drops); each is handed to one window only */
  takeOpenRequests(): Promise<OpenRequest[]>
  /** Repositories in these folders and up to two levels below them (`~` = home); hidden folders and node_modules are skipped */
  discoverRepos(dirs: string[]): Promise<DiscoveredRepo[]>
  /** Called when there are open requests to take. Returns an unsubscribe fn. */
  onOpenRequests(cb: () => void): () => void
  cliStatus(): Promise<CliStatus>
  /** Link the command line tool onto the PATH; fails with the command to run by hand when not permitted */
  installCli(): Promise<CliStatus>
  /** Subscribe to repo file-system changes (debounced). Returns an unsubscribe fn. */
  onRepoChanged(cb: (e: RepoChangedEvent) => void): () => void
  /** Automatic refresh stopped working for a repo (at most once per watch). Returns an unsubscribe fn. */
  onWatchFailed(cb: (e: WatchFailedEvent) => void): () => void
  /** git or ssh needs a username, password, passphrase or a yes/no answer. Returns an unsubscribe fn. */
  onAskPass(cb: (prompt: AskPassPrompt) => void): () => void
  /** A prompt was answered (maybe in another window), cancelled or abandoned by git */
  onAskPassDone(cb: (id: number) => void): () => void
  /** Reply to a prompt; null cancels it (git then stops with an authentication error) */
  answerAskPass(id: number, answer: string | null): Promise<boolean>
  onProgress(cb: (e: ProgressEvent) => void): () => void
  /** Menu / global commands dispatched from the main process (e.g. "view:toggleFuzzyFinder") */
  onCommand(cb: (command: string) => void): () => void
  /** Commands sent to this window before its page could receive them (the menu bar icon opened it) */
  takeCommands(): Promise<string[]>
  /** This window's coding agents, for the menu bar icon (an empty list when it has none) */
  setAgentStatus(agents: AgentStatus[]): Promise<void>
  /** The user picked one of this window's agents in the menu bar icon's menu. Returns an unsubscribe fn. */
  onShowAgent(cb: (key: string) => void): () => void
  updateStatus(): Promise<UpdateStatus>
  /** Ask the release server for a newer version; `download` (default true) fetches one in the background */
  checkForUpdates(download?: boolean): Promise<UpdateStatus>
  downloadUpdate(): Promise<UpdateStatus>
  /** Install the downloaded update and restart into it (on Windows the installer quits the app) */
  installUpdate(): Promise<void>
  onUpdateStatus(cb: (status: UpdateStatus) => void): () => void
  /** Usage limits of Claude Code, Codex and OpenCode, from each agent's own sign-in on this machine */
  agentUsage(): Promise<AgentUsage[]>
  /** Called with the window's native fullscreen state now and whenever it changes. Returns an unsubscribe fn. */
  onFullscreenChange(cb: (fullscreen: boolean) => void): () => void
  /** Native window background (`#rrggbb`, the theme's --bg-app); new windows open with the last one */
  setWindowBackground(color: string): Promise<void>
  /** OS appearance settings pages cannot read (macOS; defaults elsewhere) */
  systemAppearance(): Promise<SystemAppearance>
  platform: string
}

export interface SystemAppearance {
  /** The system accent colour (#rrggbb); null where the OS has none */
  accentColor: string | null
  /** Accessibility: Reduce transparency */
  reduceTransparency: boolean
  /** Accessibility: Increase contrast */
  increaseContrast: boolean
}

export type AiProvider = 'anthropic' | 'openai' | 'gemini'
export type AiCredential = 'anthropicOauthToken' | 'anthropicApiKey' | 'openaiApiKey' | 'geminiApiKey'
/** How hard Claude thinks before answering; empty keeps thinking to a minimum (fastest, cheapest) */
export type AiEffort = '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AiSettings {
  /** 'auto' uses the first provider with a credential: Anthropic, then OpenAI, then Gemini */
  provider: 'auto' | AiProvider
  /** Empty strings mean the default */
  anthropicModel: string
  openaiModel: string
  geminiModel: string
  anthropicBaseUrl: string
  openaiBaseUrl: string
  geminiBaseUrl: string
  timeoutSeconds: number
  /** Total attempts per request, including the first */
  attempts: number
}

export interface AiStatus {
  settings: AiSettings
  /** Where each credential comes from. Keys never leave the backend; `hint` is masked or an env var name. */
  /** Where each credential comes from: saved in the keychain, saved in ai.json (the keychain could not be used), or the environment */
  secrets: Record<AiCredential, { source: 'keychain' | 'file' | 'env' | null; hint: string | null }>
  /** The provider requests go to, or null when no credential is available */
  active: { provider: AiProvider; model: string; credential: AiCredential } | null
  defaultModels: Record<AiProvider, string>
}

/** A credential that answered a test request */
export interface AiVerified {
  provider: AiProvider
  model: string
  reply: string
}

/** AI providers with the user's own key (Rust backend), exposed as `window.ai`. */
export interface AiApi {
  status(): Promise<AiStatus>
  /** Merge settings; a credential set to a string is stored, set to null is removed */
  update(settings?: Partial<AiSettings>, secrets?: Partial<Record<AiCredential, string | null>>): Promise<AiStatus>
  /**
   * Send one prompt to the active provider and return its reply text. `model` overrides the configured one; `effort`
   * (Claude only) lets it think at that level instead of as little as possible.
   */
  complete(prompt: string, maxTokens?: number, model?: string, effort?: AiEffort): Promise<string>
  /**
   * Like `complete`, but `onEvent` gets the reply as the model writes it (and its thinking, when it shares any). `id`
   * names the request for `cancel`, which makes it fail with `AI_CANCELLED`.
   */
  stream(id: string, prompt: string, onEvent: (e: AiStreamEvent) => void, opts?: { maxTokens?: number; model?: string; effort?: AiEffort }): Promise<AiStreamReply>
  cancel(id: string): Promise<void>
  /** Test one credential with a tiny request: the typed `secret` (not saved), or else the saved or environment one */
  verify(credential: AiCredential, secret?: string): Promise<AiVerified>
}

/** What a streamed AI request reports while it runs (ai::StreamEvent in src-tauri/src/ai.rs). */
export type AiStreamEvent =
  /** Connection progress, retries and warnings */
  | { kind: 'status'; text: string }
  /** Reasoning the model shares while it works */
  | { kind: 'thinking'; text: string }
  /** The next piece of the reply */
  | { kind: 'text'; text: string }

export interface AiStreamReply {
  text: string
  /** The reply stopped at the token limit, so its end is missing */
  truncated: boolean
}

/** The error message of a stream stopped with `ai.cancel` (CANCELLED in src-tauri/src/ai.rs). */
export const AI_CANCELLED = 'Cancelled'

/** Built-in terminal (portable-pty in the Rust backend), exposed as `window.term`. */
export interface TerminalApi {
  /** Spawn the user's login shell in `cwd`. Returns the terminal id. */
  create(cwd: string, cols: number, rows: number): Promise<string>
  write(id: string, data: string): Promise<void>
  resize(id: string, cols: number, rows: number): Promise<void>
  kill(id: string): Promise<void>
  onData(cb: (id: string, data: string) => void): () => void
  onExit(cb: (id: string, exitCode: number) => void): () => void
}

/** The error message of a git operation stopped with `cancelOperation` (CANCELLED in src-tauri/src/git/exec.rs). */
export const GIT_CANCELLED = 'Cancelled'

export function isCancelled(e: unknown): boolean {
  return e instanceof Error && e.message === GIT_CANCELLED
}

/** Event names the Rust backend emits (must match src-tauri/src/lib.rs and menu.rs). */
export const IPC = {
  repoChanged: 'evt:repoChanged',
  watchFailed: 'evt:watchFailed',
  askpass: 'evt:askpass',
  askpassDone: 'evt:askpassDone',
  progress: 'evt:progress',
  command: 'evt:command',
  openRequests: 'evt:openRequests',
  showAgent: 'evt:showAgent',
  update: 'evt:update'
} as const
