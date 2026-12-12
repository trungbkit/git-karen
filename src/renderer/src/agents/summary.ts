// The coding agents of the built-in terminals, per repository (tab badges) and as one list (the menu bar icon).
import type { AgentStatus } from '@shared/types'
import type { Activity } from './activity'
import { agentDef, type AgentId } from './agents'

/** What the summaries read of a terminal session (`TermMeta` in state/terminals.ts). */
export interface AgentSession {
  key: string
  repo: string
  agent?: AgentId
  label?: string
  exited: boolean
  activity: Activity
}

const running = (sessions: readonly AgentSession[]) => sessions.filter((m): m is AgentSession & { agent: AgentId } => !!m.agent && !m.exited)

/** The agents still running, for the menu bar icon, in session order. */
export function agentSummary(sessions: readonly AgentSession[], repoName: (repo: string) => string): AgentStatus[] {
  return running(sessions).map((m) => ({
    key: m.key,
    repo: m.repo,
    repoName: repoName(m.repo),
    agent: agentDef(m.agent).name,
    ...(m.label ? { label: m.label } : {}),
    activity: m.activity
  }))
}

/** The state of a repository's agents: one waiting for the user wins over one working; null when none is busy. */
export function repoAgentState(sessions: readonly AgentSession[], repo: string): 'attention' | 'working' | null {
  const agents = running(sessions).filter((m) => m.repo === repo)
  return agents.some((m) => m.activity === 'attention') ? 'attention' : agents.some((m) => m.activity === 'working') ? 'working' : null
}
