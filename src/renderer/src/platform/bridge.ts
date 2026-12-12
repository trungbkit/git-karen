// Installs window.git, window.app, window.ai and window.term on top of Tauri IPC. Must be imported before any UI module.
// Every git/app call goes through one allowlisted dispatcher in the Rust backend (src-tauri/src/lib.rs).
import { Channel, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { IntegrationsApi } from '@shared/integrations'
import { GIT_METHODS } from '@shared/gitMethods'
import { DEFAULT_PREFERENCES, IPC, type AiApi, type AiStreamEvent, type AppApi, type AppState, type GitApi, type Preferences, type TerminalApi } from '@shared/types'

async function call<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args)
  } catch (e) {
    // Rust errors arrive as plain strings; callers expect Error objects with the git message intact
    throw new Error(typeof e === 'string' ? e : e instanceof Error ? e.message : String(e), { cause: e })
  }
}

function subscribe<T>(event: string, cb: (payload: T) => void): () => void {
  return disposable(listen<T>(event, (e) => cb(e.payload)))
}

/** Sync unsubscribe for an async listener registration. */
function disposable(registration: Promise<() => void>): () => void {
  let unlisten: (() => void) | null = null
  let disposed = false
  void registration.then((u) => {
    if (disposed) u()
    else unlisten = u
  })
  return () => {
    disposed = true
    unlisten?.()
  }
}

const git = Object.fromEntries(
  Object.keys(GIT_METHODS).map((method) => [method, (...args: unknown[]) => call('git_call', { method, args })])
) as unknown as GitApi

const appCall = <T>(method: string, ...args: unknown[]) => call<T>('app_call', { method, args })

// Preference defaults and allowed keys live in the shared contract; the backend stores whatever it is given.
const withDefaults = (prefs: Partial<Preferences>): Preferences => ({ ...DEFAULT_PREFERENCES, ...prefs })
const knownPrefs = (prefs: Partial<Preferences>) =>
  Object.fromEntries(Object.entries(prefs).filter(([k]) => k in DEFAULT_PREFERENCES)) as Partial<Preferences>

function detectPlatform(): string {
  const injected = (window as { __KC_PLATFORM__?: string }).__KC_PLATFORM__
  if (injected) return injected
  const ua = navigator.userAgent
  return /Mac/.test(ua) ? 'darwin' : /Win/.test(ua) ? 'win32' : 'linux'
}

const app: AppApi = {
  async getState() {
    const s = await appCall<AppState>('getState')
    return { ...s, preferences: withDefaults(knownPrefs(s.preferences)) }
  },
  setOpenTabs: (tabs, active) => appCall('setOpenTabs', tabs, active),
  addRecent: (path) => appCall('addRecent', path),
  toggleFavorite: (path) => appCall('toggleFavorite', path),
  removeRecent: (path) => appCall('removeRecent', path),
  async setPreferences(prefs) {
    return withDefaults(knownPrefs(await appCall<Partial<Preferences>>('setPreferences', knownPrefs(prefs))))
  },
  pickDirectory: (title) => appCall('pickDirectory', title),
  openExternal: (url) => appCall('openExternal', url),
  showInFolder: (path) => appCall('showInFolder', path),
  openInEditor: (repo, file, line) => appCall('openInEditor', repo, file, line),
  openTerminal: (repo) => appCall('openTerminal', repo),
  findExecutables: (names) => appCall('findExecutables', names),
  notify: (title, body) => appCall('notify', title, body ?? null),
  setWorkspaces: (workspaces) => appCall('setWorkspaces', workspaces),
  takeOpenRequests: () => appCall('takeOpenRequests'),
  discoverRepos: (dirs) => appCall('discoverRepos', dirs),
  onOpenRequests: (cb) => subscribe<null>(IPC.openRequests, () => cb()),
  cliStatus: () => appCall('cliStatus'),
  installCli: () => appCall('installCli'),
  updateStatus: () => appCall('updateStatus'),
  checkForUpdates: (download) => appCall('checkForUpdates', download ?? true),
  downloadUpdate: () => appCall('downloadUpdate'),
  installUpdate: () => appCall('installUpdate'),
  agentUsage: () => appCall('agentUsage'),
  onUpdateStatus: (cb) => subscribe(IPC.update, cb),
  onRepoChanged: (cb) => subscribe(IPC.repoChanged, cb),
  onWatchFailed: (cb) => subscribe(IPC.watchFailed, cb),
  onAskPass: (cb) => subscribe(IPC.askpass, cb),
  onAskPassDone: (cb) => subscribe(IPC.askpassDone, cb),
  answerAskPass: (id, answer) => appCall('answerAskPass', id, answer),
  onProgress: (cb) => subscribe(IPC.progress, cb),
  onCommand: (cb) => subscribe<string>(IPC.command, cb),
  takeCommands: () => appCall('takeCommands'),
  setAgentStatus: (agents) => appCall('setAgentStatus', agents),
  onShowAgent: (cb) => subscribe<string>(IPC.showAgent, cb),
  onFullscreenChange(cb) {
    // entering and leaving native fullscreen both resize the window
    const win = getCurrentWindow()
    let last: boolean | null = null
    const check = () =>
      void win.isFullscreen().then((full) => {
        if (full !== last) cb((last = full))
      })
    check()
    return disposable(win.onResized(check))
  },
  setWindowBackground: (color) => appCall('setWindowBackground', color),
  systemAppearance: () => appCall('systemAppearance'),
  platform: detectPlatform()
}

const aiCall = <T>(method: string, ...args: unknown[]) => call<T>('ai_call', { method, args })

const ai: AiApi = {
  status: () => aiCall('status'),
  update: (settings, secrets) => aiCall('update', settings ?? null, secrets ?? null),
  complete: (prompt, maxTokens, model, effort) => aiCall('complete', prompt, maxTokens ?? null, model ?? null, effort || null),
  verify: (credential, secret) => aiCall('verify', credential, secret ?? null),
  stream(id, prompt, onEvent, opts = {}) {
    const channel = new Channel<AiStreamEvent>()
    channel.onmessage = onEvent
    return call('ai_stream', { id, prompt, maxTokens: opts.maxTokens ?? null, model: opts.model || null, effort: opts.effort || null, onEvent: channel })
  },
  cancel: (id) => aiCall('cancel', id)
}

type TermEvent = { kind: 'data'; data: string } | { kind: 'exit'; code: number }
const dataListeners = new Set<(id: string, data: string) => void>()
const exitListeners = new Set<(id: string, exitCode: number) => void>()

const term: TerminalApi = {
  async create(cwd, cols, rows) {
    // The id is chosen here so output that arrives before create() resolves is already attributed.
    const id = crypto.randomUUID()
    const onEvent = new Channel<TermEvent>()
    onEvent.onmessage = (e) => {
      if (e.kind === 'data') for (const cb of dataListeners) cb(id, e.data)
      else for (const cb of exitListeners) cb(id, e.code)
    }
    await call('term_create', { id, cwd, cols, rows, onEvent })
    return id
  },
  write: (id, data) => call('term_write', { id, data }),
  resize: (id, cols, rows) => call('term_resize', { id, cols, rows }),
  kill: (id) => call('term_kill', { id }),
  onData(cb) {
    dataListeners.add(cb)
    return () => dataListeners.delete(cb)
  },
  onExit(cb) {
    exitListeners.add(cb)
    return () => exitListeners.delete(cb)
  }
}

const hostingCall = <T>(method: string, ...args: unknown[]) => call<T>('integrations_call', { method, args })

const integrations: IntegrationsApi = {
  accounts: () => hostingCall('accounts'),
  saveHost: (config) => hostingCall('saveHost', config),
  removeHost: (host) => hostingCall('removeHost', host),
  setToken: (host, token) => hostingCall('setToken', host, token),
  test: (host) => hostingCall('test', host),
  ghStatus: () => hostingCall('ghStatus'),
  sshAliases: () => hostingCall('sshAliases'),
  useGh: (host, enabled, user) => hostingCall('useGh', host, enabled, user),
  repoInfo: (repo, remote) => hostingCall('repoInfo', repo, remote ?? null),
  pullRequests: (repo, remote) => hostingCall('pullRequests', repo, remote ?? null),
  reviewerSuggestions: (repo, remote) => hostingCall('reviewerSuggestions', repo, remote ?? null),
  closedPullRequests: (repo, remote, branches) => hostingCall('closedPullRequests', repo, remote, branches),
  createPullRequest: (repo, input) => hostingCall('createPullRequest', repo, input),
  pullRequest: (repo, remote, number) => hostingCall('pullRequest', repo, remote, number),
  commentPullRequest: (repo, remote, number, body) => hostingCall('commentPullRequest', repo, remote, number, body),
  reviewPullRequest: (repo, remote, number, input) => hostingCall('reviewPullRequest', repo, remote, number, input),
  mergePullRequest: (repo, remote, number, input) => hostingCall('mergePullRequest', repo, remote, number, input),
  jobLog: (repo, remote, jobId) => hostingCall('jobLog', repo, remote, jobId),
  checkoutPullRequest: (repo, remote, number, headBranch, sameRepo) => hostingCall('checkoutPullRequest', repo, remote, number, headBranch, sameRepo),
  fetchPullRequest: (repo, remote, number, headBranch, sameRepo, baseBranch) =>
    hostingCall('fetchPullRequest', repo, remote, number, headBranch, sameRepo, baseBranch),
  workflowRuns: (repo, remote, branch, limit) => hostingCall('workflowRuns', repo, remote, branch, limit ?? null),
  workflowJobs: (repo, remote, runId) => hostingCall('workflowJobs', repo, remote, runId),
  rerunWorkflow: (repo, remote, runId, failedOnly) => hostingCall('rerunWorkflow', repo, remote, runId, failedOnly),
  cancelWorkflow: (repo, remote, runId) => hostingCall('cancelWorkflow', repo, remote, runId),
  ciStatuses: (repo, remote, shas, maxAgeSecs, hot) => hostingCall('ciStatuses', repo, remote, shas, maxAgeSecs, hot ?? []),
  authorAvatars: (repo, remote, shas) => hostingCall('authorAvatars', repo, remote, shas)
}

window.git = git
window.app = app
window.ai = ai
window.term = term
window.integrations = integrations
