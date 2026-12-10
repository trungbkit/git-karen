import { describe, expect, it } from 'vitest'
import type { AgentUsage } from '@shared/types'
import { effectiveUsed, formatReset, peakWindow, shownAgents, usageLevel } from './agentUsage'

const agent = (over: Partial<AgentUsage>): AgentUsage => ({ id: 'claude', name: 'Claude Code', signedIn: true, sources: [], checkedAt: 0, ...over })
const src = (windows: AgentUsage['sources'][number]['windows'], error: string | null = null) => ({ provider: 'Claude', plan: null, windows, note: null, error })

describe('agent usage', () => {
  it('picks the fullest window across sources, treating passed resets as unused', () => {
    const a = agent({
      sources: [
        src([{ label: '5-hour', usedPercent: 95, resetsAt: 1000 }, { label: 'Weekly', usedPercent: 40, resetsAt: 9000 }]),
        src([{ label: 'Premium requests', usedPercent: 60, resetsAt: null }])
      ]
    })
    expect(peakWindow(a, 500)?.label).toBe('5-hour')
    expect(peakWindow(a, 2000)?.label).toBe('Premium requests')
    expect(effectiveUsed({ label: 'x', usedPercent: 50, resetsAt: 10 }, 20)).toBe(0)
    expect(peakWindow(agent({}))).toBeNull()
  })

  it('grades usage', () => {
    expect([10, 70, 89.9, 90, 100].map(usageLevel)).toEqual(['ok', 'warn', 'warn', 'high', 'high'])
  })

  it('formats the time to the reset', () => {
    const now = 1_000_000
    expect(formatReset(now - 1, now)).toBe('reset')
    expect(formatReset(now + 40_000, now)).toBe('resets in 40s')
    expect(formatReset(now + 25 * 60_000, now)).toBe('resets in 25m')
    expect(formatReset(now + (2 * 60 + 15) * 60_000, now)).toBe('resets in 2h 15m')
    expect(formatReset(now + 3 * 3_600_000, now)).toBe('resets in 3h')
    expect(formatReset(now + (3 * 24 + 4) * 3_600_000, now)).toBe('resets in 3d 4h')
  })

  it('shows signed-in agents that have limits or an error', () => {
    const list = [
      agent({ id: 'claude', sources: [src([{ label: 'Weekly', usedPercent: 1, resetsAt: null }])] }),
      agent({ id: 'codex', signedIn: false }),
      agent({ id: 'opencode', sources: [{ ...src([]), note: 'API keys' }] })
    ]
    expect(shownAgents(list).map((a) => a.id)).toEqual(['claude'])
    expect(shownAgents([agent({ sources: [src([], 'expired')] })])).toHaveLength(1)
  })
})
