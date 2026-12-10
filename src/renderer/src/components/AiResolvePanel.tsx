// The AI resolving a whole conflict: which files it works on, a live log of what it is doing (with the tail of the
// reply as it streams in), and, once done, saving every resolved file at once. Shown at the top of the conflict view.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { cancelAiResolve, clearAiResolve, type AiFileResult, type AiLogKind, type AiResolveSession } from '../state/aiResolve'
import { effortLabel, modelLabel } from '../smart/aiTask'
import { Icon } from '../ui/Icon'
import { pathLabel } from './FileList'

const STATE_TITLE: Record<AiFileResult['state'], string> = {
  queued: 'Waiting',
  working: 'The AI is working on it',
  resolved: 'Every conflict resolved',
  partial: 'Some conflicts resolved',
  failed: 'No usable resolution',
  skipped: 'Not sent to the AI',
  auto: 'Merges line by line; nothing for the AI to do'
}

const KIND_MARK: Record<AiLogKind, string> = { info: '·', step: '›', note: '✎', ok: '✓', warn: '!', error: '✕' }

function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}

/** The last `n` lines of `text`. */
const tail = (text: string, n: number) => text.split('\n').slice(-n).join('\n')

function FileChip({ f, current, onOpen }: { f: AiFileResult; current: boolean; onOpen(): void }) {
  const done = f.lines.filter((l) => l !== null).length
  const icon =
    f.state === 'working' ? (
      <span className="spinner small" />
    ) : f.state === 'resolved' || f.state === 'auto' ? (
      <Icon name="check" size={11} />
    ) : f.state === 'queued' ? (
      <Icon name="dots" size={11} />
    ) : (
      <Icon name="warning" size={11} />
    )
  return (
    <button className={`ai-run-file ${f.state} ${current ? 'on' : ''} ${f.discarded ? 'discarded' : ''}`} title={`${f.path}\n${f.reason ?? STATE_TITLE[f.state]}${f.discarded ? ' (discarded)' : ''}`} onClick={onOpen}>
      {icon}
      <span className="ai-run-file-name">{pathLabel(f.path)}</span>
      {f.conflicts > 0 && (
        <span className="ai-run-file-count">
          {done}/{f.conflicts}
        </span>
      )}
    </button>
  )
}

export function AiResolvePanel({
  repo,
  session,
  current,
  saveCount,
  onSaveAll
}: {
  repo: string
  session: AiResolveSession
  /** The file the conflict view shows */
  current: string
  /** Files "Save all" would write, the open one included */
  saveCount: number
  onSaveAll(): void
}) {
  const runningNow = session.phase === 'running'
  const [showLog, setShowLog] = useState(true)
  const [now, setNow] = useState(Date.now())
  const logRef = useRef<HTMLDivElement>(null)
  /** The log follows new lines until the user scrolls up */
  const stick = useRef(true)

  useEffect(() => {
    if (!runningNow) return
    setShowLog(true)
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [runningNow])

  useLayoutEffect(() => {
    const el = logRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [session.log.length, session.live, session.thinking, showLog])

  const open = (path: string) => {
    const conflicted = useStore.getState().repos[repo]?.status?.conflicted ?? []
    if (conflicted.some((f) => f.path === path)) useStore.getState().setCenter({ kind: 'conflict', path }, repo)
  }

  const sent = session.files.filter((f) => f.conflicts > 0 && f.state !== 'skipped')
  const total = sent.reduce((n, f) => n + f.conflicts, 0)
  const done = sent.reduce((n, f) => n + f.lines.filter((l) => l !== null).length, 0)
  const model = session.model ? modelLabel(session.model) : 'AI'
  const meta = [
    !runningNow && session.model ? model : null,
    session.effort ? `${effortLabel(session.effort).toLowerCase()} effort` : null,
    elapsed((session.endedAt ?? now) - session.startedAt),
    runningNow && session.batch.count > 1 ? `part ${session.batch.index + 1} of ${session.batch.count}` : null
  ]
    .filter(Boolean)
    .join(' · ')

  const title = runningNow
    ? `Resolving ${session.files.length} conflicted ${session.files.length === 1 ? 'file' : 'files'} with ${model}…`
    : session.phase === 'cancelled'
      ? `Stopped: ${done} of ${total} conflicts resolved`
      : session.phase === 'failed'
        ? session.error ?? 'The AI could not resolve the conflicts'
        : `AI resolved ${done} of ${total} ${total === 1 ? 'conflict' : 'conflicts'} in ${sent.length} ${sent.length === 1 ? 'file' : 'files'}`

  const liveText = session.live ? tail(session.live, 8) : session.thinking ? tail(session.thinking, 5) : ''

  return (
    <div className="ai-merge ai-run">
      <div className="ai-merge-head">
        {runningNow ? <span className="spinner small" /> : <Icon name="sparkle" size={13} />}
        <b className={session.phase === 'failed' ? 'field-error' : undefined}>{title}</b>
        <span className="muted">{meta}</span>
        <span className="grow" />
        <button className="btn ghost small" aria-expanded={showLog} onClick={() => setShowLog((v) => !v)} title={showLog ? 'Hide the log' : 'Show what the AI did'}>
          <Icon name={showLog ? 'chevron-up' : 'chevron-down'} size={12} /> Log
        </button>
        {runningNow ? (
          <button className="btn small" onClick={() => cancelAiResolve(repo)}>
            Stop
          </button>
        ) : (
          <>
            <button className="btn small" title="Drop every AI resolution and the log" onClick={() => clearAiResolve(repo)}>
              Discard all
            </button>
            <button
              className="btn small primary"
              disabled={saveCount === 0}
              title={saveCount === 0 ? 'No file is fully resolved' : 'Write every fully resolved file and mark it resolved; files with open conflicts stay for review'}
              onClick={onSaveAll}
            >
              <Icon name="check" size={12} /> Save {saveCount} resolved {saveCount === 1 ? 'file' : 'files'}
            </button>
          </>
        )}
      </div>
      {session.files.length > 0 && (
        <div className="ai-run-files">
          {session.files.map((f) => (
            <FileChip key={f.path} f={f} current={f.path === current} onOpen={() => open(f.path)} />
          ))}
        </div>
      )}
      {showLog && (
        <div
          className="ai-run-log"
          ref={logRef}
          role="log"
          aria-live="polite"
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
          }}
        >
          {session.log.map((l) => (
            <div key={l.id} className={`ai-run-line ${l.kind}`}>
              <span className="ai-run-time">+{elapsed(l.at - session.startedAt)}</span>
              <span className="ai-run-mark">{KIND_MARK[l.kind]}</span>
              {l.path ? (
                <button className="link-btn ai-run-text" title={`Open ${l.path}`} onClick={() => open(l.path!)}>
                  {l.text}
                </button>
              ) : (
                <span className="ai-run-text">{l.text}</span>
              )}
            </div>
          ))}
          {runningNow && liveText && (
            <pre className={`ai-run-live ${session.live ? '' : 'thinking'}`} title={session.live ? 'The reply as it is written' : 'What the model is thinking'}>
              {liveText}
              <span className="ai-run-caret" />
            </pre>
          )}
        </div>
      )}
    </div>
  )
}
