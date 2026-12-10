// Status bar: how close Claude Code, Codex and OpenCode are to their subscription limits. The bar shows each agent's
// fullest window; a click opens a card with every window, when it resets, and a refresh button.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentUsage, UsageSource, UsageWindow } from '@shared/types'
import { effectiveUsed, formatReset, peakWindow, refreshAgentUsage, shownAgents, useAgentUsage, usageLevel } from '../state/agentUsage'
import { useStore } from '../state/store'
import { relativeTime } from '../util/format'
import { Icon } from '../ui/Icon'

const SHORT: Record<AgentUsage['id'], string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' }

export function AgentUsageIndicator() {
  const enabled = useStore((s) => s.prefs.showAgentUsage)
  const agents = useAgentUsage((s) => s.agents)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [, tick] = useState(0)
  // keep "resets in" and stale windows current between checks
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(t)
  }, [])
  if (!enabled || !agents) return null
  const shown = shownAgents(agents)
  if (shown.length === 0) return null
  const now = Date.now()

  return (
    <>
      <button
        className="sb-item sb-link sb-usage"
        title="Usage limits of the coding agents"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => {
          if (anchor) return setAnchor(null)
          setAnchor(e.currentTarget.getBoundingClientRect())
          void refreshAgentUsage()
        }}
      >
        <Icon name="gauge" size={12} />
        {shown.map((a) => {
          const peak = peakWindow(a, now)
          const failed = !peak && a.sources.some((s) => s.error)
          const used = peak ? effectiveUsed(peak, now) : 0
          return (
            <span key={a.id} className={`sb-usage-agent usage-${failed ? 'error' : usageLevel(used)}`}>
              {SHORT[a.id]} {failed ? '!' : `${Math.round(used)}%`}
            </span>
          )
        })}
      </button>
      {anchor && createPortal(<UsageCard anchor={anchor} onClose={() => setAnchor(null)} />, document.body)}
    </>
  )
}

function UsageCard({ anchor, onClose }: { anchor: DOMRect; onClose(): void }) {
  const { agents, loading, error, checkedAt } = useAgentUsage()
  const el = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const card = el.current?.getBoundingClientRect()
    if (!card) return
    const left = Math.max(8, Math.min(anchor.right - card.width, window.innerWidth - card.width - 8))
    setPos({ left, top: Math.max(8, anchor.top - card.height - 6) })
  }, [anchor, agents, loading])
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!el.current?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    // the click that opened the card is still dispatching: listen from the next tick
    const t = setTimeout(() => window.addEventListener('mousedown', down, true))
    window.addEventListener('keydown', key)
    return () => {
      clearTimeout(t)
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('keydown', key)
    }
  }, [onClose])
  const now = Date.now()

  return (
    <div ref={el} role="dialog" aria-label="Coding agent usage" className="usage-card" style={pos ?? { left: -9999, top: -9999 }}>
      <div className="usage-card-head">
        <Icon name="gauge" size={13} />
        <span>Usage limits</span>
        <span className="usage-card-checked">{loading ? 'Checking…' : checkedAt ? `Checked ${relativeTime(checkedAt, now)}` : ''}</span>
        <button className="icon-btn" title="Check now" aria-label="Check usage now" disabled={loading} onClick={() => void refreshAgentUsage(true)}>
          <Icon name="refresh" size={12} className={loading ? 'spin' : undefined} />
        </button>
      </div>
      {error && <div className="usage-error">{error}</div>}
      {agents?.map((a) => (
        <section key={a.id} className="usage-agent">
          <div className="usage-agent-name">{a.name}</div>
          {!a.signedIn ? (
            <div className="usage-note">Not signed in on this computer.</div>
          ) : (
            a.sources.map((s, i) => <SourceView key={i} source={s} showProvider={a.id === 'opencode' || a.sources.length > 1} now={now} />)
          )}
        </section>
      ))}
    </div>
  )
}

function SourceView({ source, showProvider, now }: { source: UsageSource; showProvider: boolean; now: number }) {
  return (
    <div className="usage-source">
      {(showProvider || source.plan) && (
        <div className="usage-source-head">
          {showProvider && <span>{source.provider}</span>}
          {source.plan && <span className="usage-plan">{source.plan}</span>}
        </div>
      )}
      {source.windows.map((w, i) => (
        <WindowRow key={i} w={w} now={now} />
      ))}
      {source.note && <div className="usage-note">{source.note}</div>}
      {source.error && <div className="usage-error">{source.error}</div>}
    </div>
  )
}

function WindowRow({ w, now }: { w: UsageWindow; now: number }) {
  const used = effectiveUsed(w, now)
  const level = usageLevel(used)
  return (
    <div className="usage-window">
      <div className="usage-window-line">
        <span>{w.label}</span>
        <span className={`usage-pct usage-${level}`}>{Math.round(used)}%</span>
      </div>
      <div className="usage-bar" role="meter" aria-label={w.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used)}>
        <div className={`usage-fill usage-${level}`} style={{ width: `${used}%` }} />
      </div>
      {w.resetsAt !== null && (
        <div className="usage-reset" title={new Date(w.resetsAt).toLocaleString()}>
          {formatReset(w.resetsAt, now)}
        </div>
      )}
    </div>
  )
}
