// Coding agents in the built-in terminal: start one (here or in a new worktree), and tell the user when one finished
// or asks something while they were looking elsewhere.
import { useEffect } from 'react'
import { create } from 'zustand'
import { useStore } from '../state/store'
import { focusSession, newSession, setActiveSession, setAgentHooks, toggleTerminal, useTerminals, type TermMeta } from '../state/terminals'
import { AGENTS, agentCommandLine, agentDef, agentForCommandLine, programOf, type AgentId } from '../agents/agents'
import { agentSummary } from '../agents/summary'
import type { MenuItem } from '../ui/ContextMenu'
import { basename } from '../util/format'

const store = () => useStore.getState()

/** Whether each agent's program is on the login shell's PATH; null until checked. Aliases are not seen, so a missing
 *  program only gets a hint and can still be started. */
export const useAgentAvailability = create<{ found: Partial<Record<AgentId, boolean>> | null }>(() => ({ found: null }))

export function refreshAgentAvailability() {
  const prefs = store().prefs
  const programs = AGENTS.map((a) => programOf(agentCommandLine(prefs, a.id)) ?? a.program)
  window.app.findExecutables(programs).then(
    (paths) => useAgentAvailability.setState({ found: Object.fromEntries(AGENTS.map((a, i) => [a.id, !!paths[i]])) }),
    () => undefined
  )
}

/** The first agent found on the PATH, else Claude Code. */
export function defaultAgent(): AgentId {
  const found = useAgentAvailability.getState().found
  return AGENTS.find((a) => found?.[a.id])?.id ?? 'claude'
}

/** Open a terminal tab of `repo` that starts the agent, in `cwd` (another worktree) when given. */
export function startAgent(repo: string, id: AgentId, opts: { cwd?: string; label?: string } = {}): string {
  const key = newSession(repo, { cwd: opts.cwd, label: opts.label, agent: { id, command: agentCommandLine(store().prefs, id) } })
  toggleTerminal(repo, true)
  return key
}

/** Create a worktree on a new branch and start the agent in it. */
export function startAgentInWorktree(id?: AgentId) {
  store().setModal({ kind: 'worktree', agent: id ?? defaultAgent() })
}

export function agentMenuItems(repo: string): MenuItem[] {
  const found = useAgentAvailability.getState().found
  return [
    ...AGENTS.map((a) => ({
      label: `Start ${a.name}`,
      hint: found && !found[a.id] ? 'not on PATH' : undefined,
      onClick: () => void startAgent(repo, a.id)
    })),
    { label: 'Start an agent in a new worktree…', onClick: () => startAgentInWorktree() }
  ]
}

/** Bring a session on screen: its repo tab, the panel and the session itself. */
export function showSession(meta: Pick<TermMeta, 'key' | 'repo'>) {
  if (store().tabs.includes(meta.repo)) store().setActiveTab(meta.repo)
  setActiveSession(meta.repo, meta.key)
  toggleTerminal(meta.repo, true)
  setTimeout(() => focusSession(meta.key), 0)
}

/** The window title an agent sets, without its status glyphs (Claude Code puts a spinner or ✳ in front). */
function cleanTitle(title: string): string {
  return title.replace(/^[^\p{L}\p{N}]+/u, '').trim()
}

function announce(meta: TermMeta, note: string | null) {
  const s = store()
  if (!s.prefs.agentNotifications || !meta.agent) return
  const name = agentDef(meta.agent).name
  const repoName = s.repos[meta.repo]?.info?.name ?? basename(meta.repo)
  const where = meta.label ? `${repoName} · ${meta.label}` : repoName
  const task = cleanTitle(meta.title)
  const title = `${name} is waiting for you`
  const body = note ?? (task && task !== name ? `${where}: ${task}` : where)
  if (!document.hasFocus()) void window.app.notify(title, body).catch(() => undefined)
  else s.toast({ kind: 'info', title, message: body, action: { label: 'Show', run: () => showSession(meta) }, duration: 8000 })
}

setAgentHooks({
  detect: (line) => agentForCommandLine(line, store().prefs),
  isWatched: (meta) => {
    const t = useTerminals.getState()
    return document.hasFocus() && t.visible && store().activeTab === meta.repo && t.active[meta.repo] === meta.key
  },
  attention: announce
})

/**
 * Report this window's agents to the menu bar icon (macOS) whenever their list or state changes, and bring one on
 * screen when it is picked there.
 */
export function useMenuBarAgents() {
  useEffect(() => {
    if (window.app.platform !== 'darwin') return
    const repoName = (repo: string) => store().repos[repo]?.info?.name ?? basename(repo)
    let sent = '[]'
    let timer: ReturnType<typeof setTimeout> | null = null
    const send = () => {
      timer = null
      const list = agentSummary(useTerminals.getState().sessions, repoName)
      const json = JSON.stringify(list)
      if (json === sent) return
      sent = json
      window.app.setAgentStatus(list).catch(() => (sent = ''))
    }
    // sessions also change with every new window title an agent sets: look a little later, once
    const offTerminals = useTerminals.subscribe(() => {
      timer ??= setTimeout(send, 300)
    })
    const offShow = window.app.onShowAgent((key) => {
      const meta = useTerminals.getState().sessions.find((m) => m.key === key)
      if (meta) showSession(meta)
    })
    return () => {
      offTerminals()
      offShow()
      if (timer) clearTimeout(timer)
    }
  }, [])
}
