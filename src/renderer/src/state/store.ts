import { create } from 'zustand'
import type {
  Commit,
  DiffTarget,
  Preferences,
  RecentRepo,
  Ref,
  Remote,
  RepoInfo,
  Stash,
  Submodule,
  WorkingStatus,
  Workspace,
  Worktree
} from '@shared/types'
import { DEFAULT_PREFERENCES, isCancelled } from '@shared/types'
import type { PullRequest } from '@shared/integrations'
import { closeRepoSessions } from './terminals'
import type { AgentId } from '../agents/agents'
import { clearProgress } from './progress'
import { coalesce } from './coalesce'
import { logLimit, nextPageLimit, reachedEnd, revealLimits } from './logPaging'
import { leaveCheck } from './unsavedEdits'

export type Selection =
  | { kind: 'wip' }
  | { kind: 'commit'; shas: string[] }
  | { kind: 'stash'; index: number }
  /** Uncommitted changes of another worktree (its WIP row in the graph) */
  | { kind: 'worktree'; path: string }
  | null

/** An AI write-up: a summary of commits (oldest first) or a review of a pull request. */
export type AiTask = { kind: 'summary'; shas: string[] } | { kind: 'review'; pr: PullRequest }

/** What the center area shows. The graph is the default; others open on top of it. */
export type CenterView =
  | { kind: 'graph' }
  /** `cwd` reads the diff from another worktree (read-only) instead of this repo */
  | { kind: 'diff'; target: DiffTarget; cwd?: string }
  /** `compose` opens the AI options right away, to resolve every conflicted file */
  | { kind: 'conflict'; path: string; compose?: boolean }
  | { kind: 'rebase'; onto: string; shas: string[] }
  | { kind: 'history'; path: string; blame: boolean }
  /** HEAD reflog, for recovering lost commits */
  | { kind: 'reflog' }
  /** Two revisions (branch names or shas) side by side: what `to` changes and adds compared to `from` */
  | { kind: 'compare'; from: string; to: string }
  | { kind: 'ai'; task: AiTask }
  /** The working copy's files: a tree and the file `path` (text, Markdown or image) */
  | { kind: 'files'; path?: string }

export interface RepoTab {
  path: string
  /**
   * A tab of the last session not looked at yet: the repository is not opened, watched or read until the tab is
   * first activated (see `loadPending`), so startup only loads the tab that had the focus.
   */
  pending?: boolean
  info: RepoInfo | null
  commits: Commit[]
  /** Commits the log is asked for once the user scrolled past the first page (`prefs.commitLimit`); kept by refreshes */
  logLimit?: number
  /** The loaded log reaches the first commit: there is nothing older to load */
  historyComplete: boolean
  /** A page of older commits is loading */
  loadingMore: boolean
  refs: Ref[]
  stashes: Stash[]
  remotes: Remote[]
  submodules: Submodule[]
  worktrees: Worktree[]
  status: WorkingStatus | null
  selection: Selection
  center: CenterView
  /** Full ref names hidden from the graph */
  hiddenRefs: string[]
  /** Full ref names soloed in the graph (empty = show all) */
  soloRefs: string[]
  loading: boolean
  error: string | null
  /** Label of the git operation currently running, e.g. "Pushing" */
  busy: string | null
  /** When `busy` was set (ms since epoch), for the elapsed time */
  busySince?: number
  /** The last operation `run` finished, for the toolbar's brief "done" state */
  lastRun?: { label: string; ok: boolean; at: number; ms: number }
}

export interface Toast {
  id: number
  kind: 'info' | 'success' | 'error'
  title: string
  message?: string
  /** A button on the toast, e.g. Undo */
  action?: { label: string; run(): void }
  /** More buttons after `action`, e.g. the fixes for a git error (util/gitErrors.ts) */
  actions?: { label: string; run(): void }[]
  /** Raw text under the message (git's own error output), in a smaller monospace block */
  detail?: string
  /** Milliseconds before it hides (default 4s, 8s for errors) */
  duration?: number
}

export type ModalState =
  | null
  /** `section` opens Preferences on a given page */
  | { kind: 'preferences'; section?: 'general' | 'ui' | 'tools' | 'ai' | 'identity' | 'integrations' }
  | { kind: 'clone' }
  | { kind: 'init' }
  | { kind: 'gitflow' }
  | { kind: 'lfs' }
  | { kind: 'keybindings' }
  /** Create worktree; `ref` preselects the reference to check out, `agent` starts a coding agent in it */
  | { kind: 'worktree'; ref?: string; agent?: AgentId }
  /** Stage, commit, push and open pull requests, with AI-written texts; `prOnly` just pushes and opens the PRs, preparing right away */
  | { kind: 'smartCommit'; prOnly?: boolean }
  /** Create a pull request through the hosting API (or open the provider's page without a token) */
  | { kind: 'createPullRequest'; head?: string; base?: string }
  /** A GitHub pull request: conversation, review, checks with their logs, merge */
  | { kind: 'pullRequest'; number: number; tab?: 'conversation' | 'checks' | 'merge' }
  /** The log of a GitHub Actions job */
  | { kind: 'jobLog'; jobId: number }
  /** base: remote branch to compare with (full ref name); the remote's default branch when absent */
  | { kind: 'cleanupBranches'; base?: string }
  /** Let the AI group all uncommitted changes into several commits, made one after another */
  | { kind: 'splitCommit' }
  /** Choose the folders of a sparse checkout, or turn it off */
  | { kind: 'sparseCheckout' }

export const WELCOME_TAB = '__welcome__'
/** The workspace view: a table of the repositories of a workspace */
export const WORKSPACE_TAB = '__workspace__'

/** Tabs that are not a repository (never persisted, watched or reopened). */
export function isSpecialTab(path: string): boolean {
  return path === WELCOME_TAB || path === WORKSPACE_TAB
}

interface StoreState {
  ready: boolean
  tabs: string[]
  activeTab: string
  repos: Record<string, RepoTab>
  recent: RecentRepo[]
  workspaces: Workspace[]
  /** The tabs of the last session are open again (paths from the command line wait for this) */
  restored: boolean
  prefs: Preferences
  showLeftPanel: boolean
  showDetailPanel: boolean
  /** `branches` is the branch switcher */
  fuzzyFinder: null | 'commands' | 'repos' | 'history' | 'branches'
  modal: ModalState
  toasts: Toast[]

  init(): Promise<void>
  openRepo(path: string): Promise<void>
  closeTab(path: string): void
  setActiveTab(path: string): void
  /** Show the workspace tab, adding it when needed */
  openWorkspaceTab(): void
  setWorkspaces(workspaces: Workspace[]): Promise<void>
  refresh(path?: string, opts?: { log?: boolean }): Promise<void>
  /** Load older commits into the graph: one more page, or up to `limit` commits */
  loadMoreCommits(path?: string, limit?: number): Promise<void>
  /** Load older commits until `sha` is in the graph or history ends (up to logPaging's REVEAL_CAP); whether it is */
  loadCommitsUntil(sha: string, path?: string): Promise<boolean>
  select(selection: Selection, path?: string): void
  setCenter(view: CenterView, path?: string): void
  updateRepo(path: string, patch: Partial<RepoTab>): void
  toggleHidden(fullName: string): void
  toggleSolo(fullName: string): void
  setPrefs(patch: Partial<Preferences>): Promise<void>
  setModal(modal: ModalState): void
  setFuzzyFinder(mode: StoreState['fuzzyFinder']): void
  toggleLeftPanel(): void
  toggleDetailPanel(): void
  toast(t: Omit<Toast, 'id'>): void
  dismissToast(id: number): void
  /**
   * Run a git operation against the active repo (or `opts.repo`) with a busy indicator, error toast and refresh.
   * Returns true if the operation succeeded.
   */
  run(label: string, fn: (repo: string) => Promise<unknown>, opts?: { success?: string; log?: boolean; repo?: string }): Promise<boolean>
}

function emptyRepo(path: string): RepoTab {
  return {
    path,
    info: null,
    commits: [],
    historyComplete: false,
    loadingMore: false,
    refs: [],
    stashes: [],
    remotes: [],
    submodules: [],
    worktrees: [],
    status: null,
    selection: null,
    center: { kind: 'graph' },
    hiddenRefs: [],
    soloRefs: [],
    loading: true,
    error: null,
    busy: null
  }
}

let toastId = 0

interface LoadOptions {
  /** Reload the log (always done while none is loaded) */
  log: boolean
  /** Reload status, refs, stashes, remotes, submodules and worktrees; a page of older commits needs only the log */
  full: boolean
}

/**
 * One refresh of a repo: status, refs and the rest, plus the log when asked (or when none is loaded yet). The log
 * keeps as many commits as were loaded by scrolling (`logLimit`), read when the run starts.
 */
async function loadRepo(repo: string, opts: LoadOptions) {
  const get = useStore.getState
  const tab = get().repos[repo]
  if (!tab) return
  const limit = logLimit(get().prefs.commitLimit, tab.logLimit)
  const loadLog = opts.log || tab.commits.length === 0
  try {
    const [rest, commits] = await Promise.all([
      opts.full
        ? Promise.all([
            window.git.status(repo),
            window.git.refs(repo),
            window.git.stashes(repo),
            window.git.remotes(repo),
            window.git.submodules(repo).catch(() => []),
            window.git.worktrees(repo).catch(() => [])
          ])
        : null,
      loadLog ? window.git.log(repo, { limit }) : null
    ])
    const [status, refs, stashes, remotes, submodules, worktrees] = rest ?? []
    get().updateRepo(repo, {
      ...(rest ? { status, refs, stashes, remotes, submodules, worktrees } : {}),
      ...(commits ? { commits, historyComplete: reachedEnd(commits.length, limit) } : {}),
      loading: false,
      error: null
    })
  } catch (e) {
    get().updateRepo(repo, { loading: false, error: (e as Error).message })
  }
}

/**
 * Refreshes and loads of older commits never overlap per repo (an older result could otherwise land after a newer
 * one): calls made while one runs share a single follow-up run, which does everything any of them asked for.
 */
const queueRefresh = coalesce(loadRepo, (a: LoadOptions, b: LoadOptions) => ({ log: a.log || b.log, full: a.full || b.full }))

/**
 * Builds the toast of a failed `run`. actions/errorActions.ts replaces it with one that explains common git errors
 * and offers fixes (it needs the repo actions, which import this module).
 */
let errorToast: (label: string, error: Error, repo: string) => Omit<Toast, 'id'> = (label, e) => ({
  kind: 'error',
  title: `${label} failed`,
  message: e.message
})

export function setErrorToast(build: typeof errorToast) {
  errorToast = build
}

/**
 * Open a restored tab's repository the first time it is shown: resolve it, watch it and load its graph. A folder
 * that is gone or no longer a repository leaves the tab with the error, for the user to close.
 */
async function loadPending(path: string) {
  const get = useStore.getState
  if (!get().repos[path]?.pending) return
  get().updateRepo(path, { pending: false })
  let info: RepoInfo
  try {
    info = await window.git.open(path)
  } catch (e) {
    get().updateRepo(path, { loading: false, error: (e as Error).message })
    return
  }
  if (!get().repos[path]) return
  get().updateRepo(path, { info })
  void window.git.watch(path)
  await get().refresh(path, { log: true })
}

/** Record a step of the first-run guide on the welcome screen (opening a repo, the palette, the shortcuts). */
function markOnboardingStep(step: 'open' | 'palette' | 'shortcuts') {
  const { prefs, setPrefs } = useStore.getState()
  if (prefs.onboardingDone || prefs.onboardingSteps.includes(step)) return
  void setPrefs({ onboardingSteps: [...prefs.onboardingSteps, step] })
}

export const useStore = create<StoreState>((set, get) => ({
  ready: false,
  tabs: [WELCOME_TAB],
  activeTab: WELCOME_TAB,
  repos: {},
  recent: [],
  workspaces: [],
  restored: false,
  prefs: DEFAULT_PREFERENCES,
  showLeftPanel: true,
  showDetailPanel: true,
  fuzzyFinder: null,
  modal: null,
  toasts: [],

  async init() {
    const state = await window.app.getState()
    set({ recent: state.recent, prefs: state.preferences, workspaces: state.workspaces, ready: true })
    // users of earlier versions (repositories opened, no guide step recorded) skip the first-run guide
    const p = state.preferences
    if (!p.onboardingDone && p.onboardingSteps.length === 0 && state.recent.length > 0) void get().setPrefs({ onboardingDone: true })
    // every tab of the last session comes back at once; only the focused one is read now, the others when shown
    const saved = state.preferences.rememberTabs ? [...new Set(state.openTabs.filter((p) => p && !isSpecialTab(p)))] : []
    if (saved.length > 0) {
      const active = state.activeTab && saved.includes(state.activeTab) ? state.activeTab : saved[saved.length - 1]
      set((s) => {
        const tabs = s.tabs.filter((t) => t !== WELCOME_TAB)
        const added = saved.filter((p) => !tabs.includes(p))
        const repos = { ...s.repos }
        for (const p of added) repos[p] = { ...emptyRepo(p), pending: true }
        return { tabs: [...added, ...tabs], repos, activeTab: active }
      })
      void loadPending(active)
    }
    // the watcher says whether the history may have moved; a saved file only changes the status
    window.app.onRepoChanged(({ repo, scope }) => {
      if (get().repos[repo]) void get().refresh(repo, { log: scope === 'refs' })
    })
    window.app.onWatchFailed(({ repo, message }) => {
      const tab = get().repos[repo]
      if (!tab) return
      get().toast({
        kind: 'error',
        title: `Automatic refresh is off for ${tab.info?.name ?? repo}`,
        message: `Changes made outside Karen show up after a refresh (${window.app.platform === 'darwin' ? '⌘R' : 'Ctrl+R'}) or an operation in the app.`,
        detail: message,
        duration: 20_000
      })
    })
    set({ restored: true })
  },

  async openRepo(path) {
    const existing = get().tabs.find((t) => t === path)
    if (existing) {
      set({ activeTab: existing })
      return
    }
    let info: RepoInfo
    try {
      info = await window.git.open(path)
    } catch (e) {
      get().toast({ kind: 'error', title: 'Could not open repository', message: (e as Error).message })
      throw e
    }
    // a concurrent open of the same repo (e.g. init() running twice under StrictMode) may have won the race
    if (get().tabs.includes(info.path)) {
      set({ activeTab: info.path })
      return
    }
    const tabs = get().tabs.filter((t) => t !== WELCOME_TAB).concat(info.path)
    set((s) => ({
      tabs,
      activeTab: info.path,
      repos: { ...s.repos, [info.path]: { ...emptyRepo(info.path), info } }
    }))
    const recent = await window.app.addRecent(info.path)
    set({ recent })
    markOnboardingStep('open')
    void window.app.setOpenTabs(tabs.filter((t) => !isSpecialTab(t)), info.path)
    void window.git.watch(info.path)
    await get().refresh(info.path, { log: true })
  },

  closeTab(path) {
    const wait = leaveCheck(path)
    if (wait) {
      void wait.then((ok) => ok && get().closeTab(path))
      return
    }
    closeRepoSessions(path)
    const { tabs, activeTab, repos } = get()
    const idx = tabs.indexOf(path)
    let next = tabs.filter((t) => t !== path)
    if (next.length === 0) next = [WELCOME_TAB]
    const nextActive = activeTab === path ? next[Math.max(0, idx - 1)] ?? next[0] : activeTab
    const { [path]: _closed, ...rest } = repos
    if (!isSpecialTab(path) && !repos[path]?.pending) void window.git.unwatch(path)
    set({ tabs: next, activeTab: nextActive, repos: rest })
    void window.app.setOpenTabs(next.filter((t) => !isSpecialTab(t)), isSpecialTab(nextActive) ? null : nextActive)
  },

  setActiveTab(path) {
    const wait = path === get().activeTab ? null : leaveCheck(get().activeTab)
    if (wait) {
      void wait.then((ok) => ok && get().setActiveTab(path))
      return
    }
    set({ activeTab: path })
    void window.app.setOpenTabs(get().tabs.filter((t) => !isSpecialTab(t)), isSpecialTab(path) ? null : path)
  },

  openWorkspaceTab() {
    const { tabs } = get()
    set({ tabs: tabs.includes(WORKSPACE_TAB) ? tabs : [...tabs.filter((t) => t !== WELCOME_TAB), WORKSPACE_TAB], activeTab: WORKSPACE_TAB })
  },

  async setWorkspaces(workspaces) {
    set({ workspaces })
    set({ workspaces: await window.app.setWorkspaces(workspaces) })
  },

  refresh(path, opts = {}) {
    const repo = path ?? get().activeTab
    // a restored tab not shown yet is read when it is (loadPending)
    if (!get().repos[repo] || get().repos[repo].pending) return Promise.resolve()
    return queueRefresh(repo, { log: !!opts.log, full: true })
  },

  async loadMoreCommits(path, target) {
    const repo = path ?? get().activeTab
    const tab = get().repos[repo]
    if (!tab || tab.pending || tab.historyComplete) return
    const pageSize = get().prefs.commitLimit
    const limit = target ?? nextPageLimit(pageSize, tab.logLimit)
    if (limit <= logLimit(pageSize, tab.logLimit)) return
    // the limit is read when the run starts; a refresh already running finishes first with the smaller one
    get().updateRepo(repo, { logLimit: limit, loadingMore: true })
    await queueRefresh(repo, { log: true, full: false })
    // a later, larger request still in flight clears it itself
    if (get().repos[repo]?.logLimit === limit) get().updateRepo(repo, { loadingMore: false })
  },

  async loadCommitsUntil(sha, path) {
    const repo = path ?? get().activeTab
    const shown = () => {
      const tab = get().repos[repo]
      return !!tab && tab.commits.some((c) => c.sha === sha)
    }
    const tab = get().repos[repo]
    if (!tab) return false
    for (const limit of revealLimits(logLimit(get().prefs.commitLimit, tab.logLimit), get().prefs.commitLimit)) {
      if (shown() || !get().repos[repo] || get().repos[repo].historyComplete) break
      await get().loadMoreCommits(repo, limit)
    }
    return shown()
  },

  select(selection, path) {
    const repo = path ?? get().activeTab
    get().updateRepo(repo, { selection })
  },

  setCenter(view, path) {
    const repo = path ?? get().activeTab
    const wait = leaveCheck(repo, view)
    if (wait) {
      void wait.then((ok) => ok && get().updateRepo(repo, { center: view }))
      return
    }
    get().updateRepo(repo, { center: view })
  },

  updateRepo(path, patch) {
    set((s) => (s.repos[path] ? { repos: { ...s.repos, [path]: { ...s.repos[path], ...patch } } } : s))
  },

  toggleHidden(fullName) {
    const repo = get().repos[get().activeTab]
    if (!repo) return
    const hiddenRefs = repo.hiddenRefs.includes(fullName)
      ? repo.hiddenRefs.filter((r) => r !== fullName)
      : [...repo.hiddenRefs, fullName]
    get().updateRepo(repo.path, { hiddenRefs })
  },

  toggleSolo(fullName) {
    const repo = get().repos[get().activeTab]
    if (!repo) return
    const soloRefs = repo.soloRefs.includes(fullName)
      ? repo.soloRefs.filter((r) => r !== fullName)
      : [...repo.soloRefs, fullName]
    get().updateRepo(repo.path, { soloRefs })
  },

  async setPrefs(patch) {
    // show the change right away (panel toggles, column drags); the backend's copy wins once saved
    set((s) => ({ prefs: { ...s.prefs, ...patch } }))
    const prefs = await window.app.setPreferences(patch)
    set({ prefs })
  },

  setModal(modal) {
    set({ modal })
    if (modal?.kind === 'keybindings') markOnboardingStep('shortcuts')
  },

  setFuzzyFinder(mode) {
    set({ fuzzyFinder: mode })
    if (mode === 'commands') markOnboardingStep('palette')
  },

  toggleLeftPanel() {
    set((s) => ({ showLeftPanel: !s.showLeftPanel }))
  },

  toggleDetailPanel() {
    set((s) => ({ showDetailPanel: !s.showDetailPanel }))
  },

  toast(t) {
    const id = ++toastId
    set((s) => ({ toasts: [...s.toasts, { ...t, id }] }))
    // errors with fixes to pick from stay longer; a toast under the pointer or holding the focus waits
    const expire = () => {
      if (document.querySelector(`[data-toast="${id}"]:is(:hover, :focus-within)`)) return void setTimeout(expire, 2000)
      get().dismissToast(id)
    }
    setTimeout(expire, t.duration ?? (t.kind === 'error' ? (t.actions?.length ? 15_000 : 8000) : 4000))
  },

  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
  },

  async run(label, fn, opts = {}) {
    const repo = opts.repo ?? get().activeTab
    if (!get().repos[repo]) return false
    const since = Date.now()
    let ok = false
    get().updateRepo(repo, { busy: label, busySince: since })
    // progress of an earlier operation (or of an auto-fetch) must not show under this label
    clearProgress(repo)
    try {
      await fn(repo)
      ok = true
      if (opts.success) get().toast({ kind: 'success', title: opts.success })
      return true
    } catch (e) {
      // the user stopped it (toolbar): not an error
      if (!isCancelled(e)) get().toast(errorToast(label, e instanceof Error ? e : new Error(String(e)), repo))
      return false
    } finally {
      const at = Date.now()
      get().updateRepo(repo, { busy: null, busySince: undefined, lastRun: { label, ok, at, ms: at - since } })
      clearProgress(repo)
      await get().refresh(repo, { log: opts.log ?? true })
    }
  }
}))

// whatever makes a restored tab active (a click, a shortcut, closing the tab before it, opening its path again) loads it
useStore.subscribe((s, prev) => {
  if (s.activeTab !== prev.activeTab && s.repos[s.activeTab]?.pending) void loadPending(s.activeTab)
})

/** The active repo tab, or null when the welcome tab is active. */
export function useActiveRepo(): RepoTab | null {
  return useStore((s) => s.repos[s.activeTab] ?? null)
}
