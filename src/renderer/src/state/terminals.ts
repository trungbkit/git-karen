// Built-in terminal sessions. xterm instances live outside React (they must survive tab switches and
// re-renders); the zustand store only holds the metadata the panel renders.
import { create } from 'zustand'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { ActivityTracker, type Activity } from '../agents/activity'
import { agentDef, LineTracker, type AgentId } from '../agents/agents'
import { coalesce } from './coalesce'
import { AccentedKeyInput, shiftEnter } from './terminalInput'

export interface TermMeta {
  key: string
  /** The repo tab the session belongs to */
  repo: string
  /** Where its shell started: the repo, or another worktree of it */
  cwd: string
  title: string
  exited: boolean
  /** A coding agent started from Karen or typed into the shell */
  agent?: AgentId
  /** Shown before the title, e.g. the branch of the worktree the session runs in */
  label?: string
  /** Agent sessions only: working, or waiting for the user and not yet looked at */
  activity: Activity
}

interface Session {
  meta: TermMeta
  term: Terminal
  fit: FitAddon
  el: HTMLDivElement
  ptyId: string | null
  opened: boolean
  /** Accented or multi-letter text typed by input methods that post key events (see terminalInput.ts) */
  accented: AccentedKeyInput
  /** Keystrokes typed before the pty finished spawning */
  pending: string
  /** Command line typed once the shell is ready (an agent started from Karen) */
  startup: string | null
  startupTimer: ReturnType<typeof setTimeout> | null
  lines: LineTracker
  tracker: ActivityTracker
  /** The screen's text at the last check, and the pending check */
  screen: string
  screenTimer: ReturnType<typeof setTimeout> | null
}

/** What the agent features need from the rest of the app (registered by actions/agentActions.ts). */
export interface AgentHooks {
  /** The agent a command line typed into a shell starts */
  detect(line: string): AgentId | null
  /** The user is looking at this session right now */
  isWatched(meta: TermMeta): boolean
  /** An agent finished or asks something while nobody looked; `note` is its own message, if it sent one */
  attention(meta: TermMeta, note: string | null): void
}

let hooks: AgentHooks | null = null

/**
 * The app shortcut a key typed in the terminal triggers (keybindings.ts registers it). Registered rather than imported:
 * keybindings imports the agent actions, which register their hooks here, so importing it from here would run them
 * before this module has finished loading.
 */
let appShortcut: (e: KeyboardEvent) => string | undefined = () => undefined

export function setTerminalShortcuts(fn: (e: KeyboardEvent) => string | undefined) {
  appShortcut = fn
}

export function setAgentHooks(h: AgentHooks) {
  hooks = h
}

interface TerminalsState {
  visible: boolean
  height: number
  sessions: TermMeta[]
  /** Active session key per repo */
  active: Record<string, string>
}

const HEIGHT_KEY = 'kc.terminalHeight'
export const DEFAULT_TERMINAL_HEIGHT = 260

function readHeight(): number {
  try {
    const v = Number(localStorage.getItem(HEIGHT_KEY))
    return v >= 100 ? v : DEFAULT_TERMINAL_HEIGHT
  } catch {
    return DEFAULT_TERMINAL_HEIGHT
  }
}

export const useTerminals = create<TerminalsState>(() => ({
  visible: false,
  height: readHeight(),
  sessions: [],
  active: {}
}))

const sessions = new Map<string, Session>()
const byPty = new Map<string, Session>()
let seq = 0
let fontSize = 13
let listening = false

/**
 * Sends input to a pty in the order it was typed. Each write is its own IPC call and the backend runs calls
 * concurrently, so a burst could otherwise land shuffled: Vietnamese input methods (Vikey, OpenKey, EVKey...) erase
 * the letter just typed with backspaces and type the accented one within a millisecond, and a backspace that
 * overtakes the new letter deletes it. Input typed while a write is in flight goes out, joined, right after it.
 */
const writePty = coalesce<string, string>((id, data) => window.term.write(id, data), (a, b) => a + b)

function cssVar(style: CSSStyleDeclaration, name: string): string | undefined {
  const v = style.getPropertyValue(name).trim()
  return v || undefined
}

/** xterm theme built from the --term-* tokens of the theme (styles/theme.css, styles/themes/) (re-read on theme switch). */
export function terminalTheme(): ITheme {
  const s = getComputedStyle(document.documentElement)
  const c = (n: string) => cssVar(s, `--term-${n}`)
  return {
    background: c('bg'),
    foreground: c('fg'),
    cursor: c('cursor'),
    cursorAccent: c('bg'),
    selectionBackground: c('selection'),
    black: c('black'),
    red: c('red'),
    green: c('green'),
    yellow: c('yellow'),
    blue: c('blue'),
    magenta: c('magenta'),
    cyan: c('cyan'),
    white: c('white'),
    brightBlack: c('bright-black'),
    brightRed: c('bright-red'),
    brightGreen: c('bright-green'),
    brightYellow: c('bright-yellow'),
    brightBlue: c('bright-blue'),
    brightMagenta: c('bright-magenta'),
    brightCyan: c('bright-cyan'),
    brightWhite: c('bright-white')
  }
}

function fontFamily(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace'
}

function listen() {
  if (listening) return
  listening = true
  window.term.onData((id, data) => {
    const s = byPty.get(id)
    if (!s) return
    s.term.write(data)
    // the shell printed its prompt: type the startup command once it has been quiet for a moment
    if (s.startup) armStartup(s, 250)
    if (s.meta.agent) scheduleScreenCheck(s)
  })
  setInterval(() => {
    const now = Date.now()
    for (const s of sessions.values()) if (s.meta.agent) applyActivity(s, s.tracker.tick(now))
  }, 1000)
  // coming back to the window counts as looking at the terminal on screen
  window.addEventListener('focus', () => {
    for (const s of sessions.values()) if (s.meta.activity === 'attention' && hooks?.isWatched(s.meta)) markSeen(s.meta.key)
  })
  window.term.onExit((id, code) => {
    const s = byPty.get(id)
    if (!s) return
    byPty.delete(id)
    s.ptyId = null
    s.term.write(`\r\n\x1b[2m[Process exited with code ${code}]\x1b[0m\r\n`)
    updateMeta(s.meta.key, { exited: true, activity: 'idle' })
  })
  // Follow theme and accent colour switches (the accent is an inline style on <html>).
  new MutationObserver(() => {
    const theme = terminalTheme()
    for (const s of sessions.values()) s.term.options.theme = theme
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
}

function updateMeta(key: string, patch: Partial<TermMeta>) {
  const s = sessions.get(key)
  if (s) s.meta = { ...s.meta, ...patch }
  useTerminals.setState((st) => ({ sessions: st.sessions.map((m) => (m.key === key ? { ...m, ...patch } : m)) }))
}

function armStartup(s: Session, delay: number) {
  if (s.startupTimer) clearTimeout(s.startupTimer)
  s.startupTimer = setTimeout(() => {
    s.startupTimer = null
    if (!s.startup || !s.ptyId) return
    void writePty(s.ptyId, `${s.startup}\r`)
    s.startup = null
    // like a keystroke: the echo and the agent's start-up screen are not a turn of work
    s.tracker.input(Date.now())
  }, delay)
}

/** The text of the screen (the bottom of the normal buffer, or the alternate screen of a full-screen program). */
function screenText(term: Terminal): string {
  const b = term.buffer.active
  const rows: string[] = []
  for (let i = 0; i < term.rows; i++) rows.push(b.getLine(b.baseY + i)?.translateToString(true) ?? '')
  return rows.join('\n')
}

/** Compare the screen with the last check a little after output arrives (xterm parses writes asynchronously). */
function scheduleScreenCheck(s: Session) {
  if (s.screenTimer) return
  s.screenTimer = setTimeout(() => {
    s.screenTimer = null
    if (!sessions.has(s.meta.key)) return
    const text = screenText(s.term)
    if (text === s.screen) return
    s.screen = text
    applyActivity(s, s.tracker.change(Date.now()))
  }, 300)
}

function applyActivity(s: Session, next: Activity | null, note: string | null = null) {
  if (!next) return
  if (next === 'attention' && hooks?.isWatched(s.meta)) {
    s.tracker.seen()
    next = 'idle'
  }
  if (next === s.meta.activity) return
  updateMeta(s.meta.key, { activity: next })
  if (next === 'attention') hooks?.attention(s.meta, note)
}

/** The program rang the bell or sent a notification (OSC 9 / OSC 777). */
function agentSignal(s: Session, note: string | null) {
  if (s.meta.agent) applyActivity(s, s.tracker.signal(Date.now()), note)
}

/** The user looked at a session: clear its "waiting" badge. */
export function markSeen(key: string) {
  const s = sessions.get(key)
  if (s && s.tracker.seen()) updateMeta(key, { activity: 'idle' })
}

function shellName(): string {
  return window.app.platform === 'win32' ? 'powershell' : 'shell'
}

export interface SessionOptions {
  /** Start the shell here instead of the repo (another worktree) */
  cwd?: string
  /** Type this command line once the shell is ready and track it as this agent */
  agent?: { id: AgentId; command: string }
  label?: string
}

/** Create a session for `repo` (its pty spawns when the session is first shown) and make it active. */
export function newSession(repo: string, opts: SessionOptions = {}): string {
  listen()
  const key = `t${++seq}`
  const term = new Terminal({
    fontFamily: fontFamily(),
    fontSize,
    cursorBlink: true,
    scrollback: 5000,
    macOptionIsMeta: true,
    allowProposedApi: true,
    theme: terminalTheme()
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon((_e, uri) => void window.app.openExternal(uri).catch(() => undefined)))
  const el = document.createElement('div')
  el.className = 'term-host'
  const meta: TermMeta = {
    key,
    repo,
    cwd: opts.cwd ?? repo,
    title: opts.agent ? agentDef(opts.agent.id).name : shellName(),
    exited: false,
    agent: opts.agent?.id,
    label: opts.label,
    activity: 'idle'
  }
  const session: Session = {
    meta,
    term,
    fit,
    el,
    ptyId: null,
    opened: false,
    accented: new AccentedKeyInput((text) => term.input(text, true)),
    pending: '',
    startup: opts.agent?.command ?? null,
    startupTimer: null,
    lines: new LineTracker(),
    tracker: new ActivityTracker(),
    screen: '',
    screenTimer: null
  }
  sessions.set(key, session)

  // Keep app-level toggles and tab switching working while the terminal has focus.
  term.attachCustomKeyEventHandler(
    (e) => !appShortcut(e) && shiftEnter(e, (text) => term.input(text, true)) && session.accented.key(e)
  )
  term.onData((data) => {
    if (session.ptyId) void writePty(session.ptyId, data)
    else if (!session.meta.exited) session.pending += data
    const typed = session.lines.feed(data)
    if (!session.meta.agent) {
      const agent = typed.map((line) => hooks?.detect(line)).find(Boolean)
      if (agent) updateMeta(key, { agent })
    }
    if (session.meta.agent) applyActivity(session, session.tracker.input(Date.now()))
  })
  term.onResize(({ cols, rows }) => {
    session.tracker.resize(Date.now())
    if (session.ptyId) void window.term.resize(session.ptyId, cols, rows)
  })
  term.onTitleChange((title) => title && updateMeta(key, { title }))
  term.onBell(() => agentSignal(session, null))
  // OSC 9 (iTerm2, and ConEmu's 9;4 progress, which is not a notification) and OSC 777 (notify;title;body)
  term.parser.registerOscHandler(9, (data) => {
    if (!/^\d+;/.test(data)) agentSignal(session, data.trim() || null)
    return true
  })
  term.parser.registerOscHandler(777, (data) => {
    const [kind, title, ...body] = data.split(';')
    if (kind === 'notify') agentSignal(session, [title, body.join(';')].filter(Boolean).join(': ') || null)
    return true
  })

  useTerminals.setState((st) => ({ sessions: [...st.sessions, meta], active: { ...st.active, [repo]: key } }))
  return key
}

/** Mount the session's element into `container` (spawning the pty on first mount) and fit it. */
export function attachSession(key: string, container: HTMLElement) {
  const s = sessions.get(key)
  if (!s) return
  if (s.el.parentElement !== container) {
    container.replaceChildren(s.el)
  }
  if (!s.opened) {
    s.opened = true
    s.term.open(s.el)
    s.term.textarea?.addEventListener('beforeinput', (e) => s.accented.beforeInput(e), true)
    fitSession(key)
    void spawn(s)
  } else {
    fitSession(key)
    s.term.refresh(0, s.term.rows - 1)
  }
}

async function spawn(s: Session) {
  try {
    const id = await window.term.create(s.meta.cwd, s.term.cols, s.term.rows)
    if (!sessions.has(s.meta.key)) {
      // closed while spawning
      void window.term.kill(id)
      return
    }
    s.ptyId = id
    byPty.set(id, s)
    if (s.pending) {
      void writePty(id, s.pending)
      s.pending = ''
    }
    // a shell that prints nothing before its prompt still gets the command
    if (s.startup) armStartup(s, 3000)
  } catch (e) {
    s.term.write(`\x1b[31mFailed to start shell: ${(e as Error).message}\x1b[0m\r\n`)
    updateMeta(s.meta.key, { exited: true })
  }
}

export function fitSession(key: string) {
  const s = sessions.get(key)
  if (!s?.opened || !s.el.isConnected || s.el.clientWidth === 0) return
  try {
    s.fit.fit()
  } catch {
    // not measurable yet
  }
}

export function focusSession(key: string | undefined) {
  if (!key) return
  sessions.get(key)?.term.focus()
  markSeen(key)
}

export function clearSession(key: string) {
  sessions.get(key)?.term.clear()
}

export function setActiveSession(repo: string, key: string) {
  useTerminals.setState((st) => ({ active: { ...st.active, [repo]: key } }))
}

export function closeSession(key: string, opts: { keepPanel?: boolean } = {}) {
  const s = sessions.get(key)
  if (!s) return
  sessions.delete(key)
  if (s.startupTimer) clearTimeout(s.startupTimer)
  if (s.screenTimer) clearTimeout(s.screenTimer)
  if (s.ptyId) {
    byPty.delete(s.ptyId)
    void window.term.kill(s.ptyId)
  }
  s.term.dispose()
  s.el.remove()
  useTerminals.setState((st) => {
    const remaining = st.sessions.filter((m) => m.key !== key)
    const active = { ...st.active }
    if (active[s.meta.repo] === key) {
      const sibling = remaining.filter((m) => m.repo === s.meta.repo).pop()
      if (sibling) active[s.meta.repo] = sibling.key
      else delete active[s.meta.repo]
    }
    // Closing the last session of the visible repo hides the panel.
    const hide = !opts.keepPanel && !remaining.some((m) => m.repo === s.meta.repo)
    return { sessions: remaining, active, visible: hide ? false : st.visible }
  })
}

/** Kill every session of a repo (its tab was closed). */
export function closeRepoSessions(repo: string) {
  for (const m of useTerminals.getState().sessions) if (m.repo === repo) closeSession(m.key, { keepPanel: true })
}

/** Show/hide the panel; showing a repo without sessions creates one. */
export function toggleTerminal(repo: string | null, show?: boolean) {
  const st = useTerminals.getState()
  // A repo without sessions has nothing to show, so "toggle" means open there.
  const next = show ?? !(st.visible && (!repo || st.active[repo]))
  if (next && repo && !st.active[repo]) newSession(repo)
  useTerminals.setState({ visible: next })
  if (!next && document.activeElement?.closest('.term-panel')) (document.activeElement as HTMLElement).blur()
}

export function setTerminalHeight(height: number) {
  useTerminals.setState({ height })
  try {
    localStorage.setItem(HEIGHT_KEY, String(Math.round(height)))
  } catch {
    // storage unavailable: height just won't persist
  }
}

export function setTerminalFontSize(size: number) {
  fontSize = size
  for (const [key, s] of sessions) {
    s.term.options.fontSize = size
    fitSession(key)
  }
}

/**
 * Type `text` at the prompt of a coding agent of `repo` (the active session when it runs one, else the newest), show
 * the panel and focus it. Returns false when no agent is running for the repo.
 */
export function typeIntoAgent(repo: string, text: string): boolean {
  const st = useTerminals.getState()
  const agents = st.sessions.filter((m) => m.repo === repo && m.agent && !m.exited)
  const target = agents.find((m) => m.key === st.active[repo]) ?? agents[agents.length - 1]
  const s = target && sessions.get(target.key)
  if (!s) return false
  setActiveSession(repo, s.meta.key)
  useTerminals.setState({ visible: true })
  s.term.input(text, true)
  setTimeout(() => focusSession(s.meta.key), 0)
  return true
}
