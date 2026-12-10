// Usage limits of the coding agents' subscriptions (src-tauri/src/agent_usage.rs), for the status bar. Checked a few
// seconds after launch, then every few minutes while the preference is on; opening the card checks again when the
// last result is more than a minute old.
import { useEffect } from 'react'
import { create } from 'zustand'
import type { AgentUsage, UsageWindow } from '@shared/types'
import { useStore } from './store'

export const POLL_MS = 5 * 60_000
/** Opening the card re-checks results older than this */
export const STALE_MS = 60_000
const FIRST_CHECK_MS = 5_000

interface UsageState {
  agents: AgentUsage[] | null
  loading: boolean
  error: string | null
  /** Unix ms of the last finished check */
  checkedAt: number | null
}

export const useAgentUsage = create<UsageState>(() => ({ agents: null, loading: false, error: null, checkedAt: null }))

let inFlight: Promise<void> | null = null

/** Check now, unless a check is running or (without `force`) the last one is recent. */
export function refreshAgentUsage(force = false): Promise<void> {
  const { checkedAt } = useAgentUsage.getState()
  if (inFlight) return inFlight
  if (!force && checkedAt && Date.now() - checkedAt < STALE_MS) return Promise.resolve()
  useAgentUsage.setState({ loading: true })
  inFlight = window.app
    .agentUsage()
    .then(
      (agents) => useAgentUsage.setState({ agents, error: null }),
      (e) => useAgentUsage.setState({ error: (e as Error).message ?? String(e) })
    )
    .finally(() => {
      useAgentUsage.setState({ loading: false, checkedAt: Date.now() })
      inFlight = null
    })
  return inFlight
}

/** Keeps the usage current while the preference is on (mounted once, in App). */
export function useAgentUsagePolling() {
  const enabled = useStore((s) => s.prefs.showAgentUsage)
  useEffect(() => {
    if (!enabled) return
    const first = setTimeout(() => void refreshAgentUsage(true), FIRST_CHECK_MS)
    const every = setInterval(() => void refreshAgentUsage(true), POLL_MS)
    return () => {
      clearTimeout(first)
      clearInterval(every)
    }
  }, [enabled])
}

/** The window closest to its limit across an agent's subscriptions; one whose reset has passed counts as unused. */
export function peakWindow(agent: AgentUsage, now = Date.now()): UsageWindow | null {
  let peak: UsageWindow | null = null
  for (const src of agent.sources) {
    for (const w of src.windows) {
      const used = effectiveUsed(w, now)
      if (!peak || used > effectiveUsed(peak, now)) peak = w
    }
  }
  return peak
}

export function effectiveUsed(w: UsageWindow, now = Date.now()): number {
  return w.resetsAt !== null && w.resetsAt <= now ? 0 : w.usedPercent
}

export type UsageLevel = 'ok' | 'warn' | 'high'

export function usageLevel(percent: number): UsageLevel {
  return percent >= 90 ? 'high' : percent >= 70 ? 'warn' : 'ok'
}

/** "resets in 2h 15m", "resets in 3d 4h", "resets in 40s"; "reset" once passed */
export function formatReset(resetsAt: number, now = Date.now()): string {
  const s = Math.round((resetsAt - now) / 1000)
  if (s <= 0) return 'reset'
  const d = Math.floor(s / 86_400)
  const h = Math.floor((s % 86_400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d > 0) return `resets in ${d}d${h ? ` ${h}h` : ''}`
  if (h > 0) return `resets in ${h}h${m ? ` ${m}m` : ''}`
  if (m > 0) return `resets in ${m}m`
  return `resets in ${s}s`
}

/** Agents worth a place in the status bar: signed in with at least one limit, or with an error to show. */
export function shownAgents(agents: AgentUsage[]): AgentUsage[] {
  return agents.filter((a) => a.signedIn && a.sources.some((s) => s.windows.length > 0 || s.error))
}
