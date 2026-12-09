import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AiEffort, ConflictFile, RepoOperation } from '@shared/types'
import { useStore, type RepoTab } from '../state/store'
import { Icon } from '../ui/Icon'
import { confirm } from '../ui/dialogs'
import { chunkRows, merge3, mergeOutputRanges, renderMerge, splitLines, type Chunk, type ConflictChoice } from '../diff/merge3'
import { useTokens } from '../highlight/useHighlight'
import { TokenLine } from '../highlight/Highlighted'
import { scrollBehavior } from '../ui/appearance'
import { buildConflictPrompt, conflictMaxTokens, parseConflictResolutions } from '../smart/conflict'
import { effortLabel, modelLabel, withUserNotes } from '../smart/aiTask'
import { conflictCommandFor, formatKeys } from '../keybindings'
import { AiQuickSetup } from './AiQuickSetup'
import { AiTaskOptions, useAiTaskChoice } from './AiTaskOptions'
import { pathLabel } from './FileList'
import '../styles/detail.css'

type Side = 'ours' | 'theirs'
const OTHER: Record<Side, Side> = { ours: 'theirs', theirs: 'ours' }
const LETTER: Record<Side, 'A' | 'B'> = { ours: 'A', theirs: 'B' }

/** Matches the 20px line height of the panes and the output (detail.css). */
const LINE_H = 20
/** Top padding of the output textarea. */
const OUT_PAD = 4

type AiState =
  | { kind: 'idle' }
  | { kind: 'setup' }
  /** Picking the model and effort, and adding instructions, before the AI runs */
  | { kind: 'compose' }
  | { kind: 'running'; model: string; effort: AiEffort }
  | { kind: 'error'; message: string }
  /** `resolved`: the conflicts the reply had usable lines for */
  | { kind: 'done'; notes: (string | null)[]; resolved: boolean[]; model: string }

/** How one conflict is currently resolved. */
type ConflictState = 'open' | 'ours' | 'theirs' | 'both' | 'ai'

function stateOf(choice: ConflictChoice | undefined, ai: boolean): ConflictState {
  if (ai) return 'ai'
  if (choice?.ours && choice.theirs) return 'both'
  if (choice?.ours) return 'ours'
  if (choice?.theirs) return 'theirs'
  return 'open'
}

const STATE_LABEL: Record<ConflictState, string> = { open: 'Unresolved', ours: 'Using A', theirs: 'Using B', both: 'A + B', ai: 'AI merged' }

interface SideInfo {
  title: string
  detail: string
}

/** What A and B are for the operation that stopped; a rebase replays your commits onto the other branch. */
function sideInfo(op: RepoOperation | null | undefined, branch: string | null | undefined): Record<Side, SideInfo> {
  const current = branch ? `${branch} (ours)` : 'HEAD (ours)'
  switch (op) {
    case 'rebase':
      return { ours: { title: 'Base', detail: 'branch being rebased onto (ours)' }, theirs: { title: 'Your commit', detail: 'being replayed (theirs)' } }
    case 'cherry-pick':
      return { ours: { title: 'Current', detail: current }, theirs: { title: 'Cherry-picked', detail: 'commit being applied (theirs)' } }
    case 'revert':
      return { ours: { title: 'Current', detail: current }, theirs: { title: 'Revert', detail: 'change being undone (theirs)' } }
    default:
      return { ours: { title: 'Current', detail: current }, theirs: { title: 'Incoming', detail: 'branch being merged in (theirs)' } }
  }
}

const OP_LABEL: Record<RepoOperation, string> = { merge: 'Merging', rebase: 'Rebasing', 'cherry-pick': 'Cherry-picking', revert: 'Reverting', bisect: 'Bisecting' }

function SideBadge({ side }: { side: Side }) {
  return <span className={`side-badge ${side}`}>{LETTER[side]}</span>
}

function Pane({
  path,
  side,
  chunks,
  choices,
  aiResolved,
  current,
  onToggle,
  onFocus,
  registerRef
}: {
  path: string
  side: Side
  chunks: Chunk[]
  choices: ConflictChoice[]
  /** Conflicts whose output the AI wrote */
  aiResolved: boolean[]
  current: number
  onToggle(conflict: number): void
  onFocus(conflict: number): void
  registerRef(conflict: number, side: Side, el: HTMLDivElement | null): void
}) {
  // The pane shows this side's full file (stable lines + this side of every chunk), so tokenize it as one document.
  const text = useMemo(() => chunks.flatMap((c) => (c.kind === 'stable' ? c.lines : c[side])).join('\n'), [chunks, side])
  const tokens = useTokens(path, text)
  let lineNo = 1
  let conflictNo = -1
  return (
    <div className="merge-pane-content">
      {chunks.map((chunk, ci) => {
        const lines = chunk.kind === 'stable' ? chunk.lines : chunk[side]
        const start = lineNo
        lineNo += lines.length
        const body = lines.map((l, i) => (
          <div className="mline" key={i}>
            <span className="ln">{start + i}</span>
            <span>{l && tokens?.[start + i - 1] ? <TokenLine tokens={tokens[start + i - 1]} /> : l || ' '}</span>
          </div>
        ))
        // pad the shorter side so both panes stay aligned line for line (and scroll together)
        const pad = chunkRows(chunk) - lines.length
        const filler =
          pad > 0 ? (
            <div className="mfill" style={{ height: pad * LINE_H }}>
              {chunk.kind === 'conflict' && lines.length === 0 && <span>Deleted on this side</span>}
            </div>
          ) : null
        if (chunk.kind === 'stable') return <div key={ci}>{body}</div>
        if (chunk.kind === 'resolved') {
          const changedHere = chunk.side === side || chunk.side === 'both'
          return (
            <div key={ci} className={`mchunk ${changedHere ? 'changed' : ''}`} title={changedHere ? 'Changed on this side only; merged automatically' : undefined}>
              {body}
              {filler}
            </div>
          )
        }
        const n = ++conflictNo
        const taken = choices[n]?.[side] ?? false
        const state = stateOf(choices[n], aiResolved[n])
        const cls = ['mchunk', 'conflict', state === 'open' ? 'open' : taken ? 'taken' : 'dropped', state === 'ai' && 'ai', n === current && 'current']
        return (
          <div key={ci} ref={(el) => registerRef(n, side, el)} className={cls.filter(Boolean).join(' ')} onClick={() => onFocus(n)}>
            <div className="mchunk-head">
              <span className="mchunk-title">Conflict {n + 1}</span>
              <span className={`mstate ${state}`}>{STATE_LABEL[state]}</span>
              <span className="grow" />
              <span className="muted">
                {lines.length} {lines.length === 1 ? 'line' : 'lines'}
              </span>
              <button
                className={`mtake ${side} ${taken ? 'on' : ''}`}
                aria-pressed={taken}
                title={taken ? `Drop ${LETTER[side]}'s lines from the output (${formatKeys(LETTER[side].toLowerCase())})` : `Use ${LETTER[side]}'s lines in the output (${formatKeys(LETTER[side].toLowerCase())})`}
                onClick={(e) => {
                  e.stopPropagation()
                  onToggle(n)
                }}
              >
                {taken ? <Icon name="check" size={11} /> : <Icon name="plus" size={11} />}
                {taken ? `Using ${LETTER[side]}` : `Take ${LETTER[side]}`}
              </button>
            </div>
            {body}
            {filler}
          </div>
        )
      })}
    </div>
  )
}

export function ConflictView({ repo, path }: { repo: RepoTab; path: string }) {
  const { setCenter, run } = useStore.getState()
  const [file, setFile] = useState<ConflictFile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [choices, setChoices] = useState<ConflictChoice[]>([])
  const [output, setOutput] = useState('')
  const [edited, setEdited] = useState(false)
  const [current, setCurrent] = useState(0)
  /** Per conflict, the AI's merged lines (replacing the chosen sides) */
  const [overrides, setOverrides] = useState<(string[] | null)[]>([])
  const [ai, setAi] = useState<AiState>({ kind: 'idle' })
  const aiChoice = useAiTaskChoice()
  // instructions are about one file's conflicts
  const { setNotes } = aiChoice
  useEffect(() => setNotes(''), [repo.path, path, setNotes])
  const refs = useRef(new Map<string, HTMLDivElement>())
  const paneRefs = { ours: useRef<HTMLDivElement>(null), theirs: useRef<HTMLDivElement>(null) }
  /** The pane the user scrolls; only it drives the other, so a smooth scroll is not cut short by the echo. */
  const scrollLeader = useRef<Side>('ours')
  const outputRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const bandsRef = useRef<HTMLDivElement>(null)

  const operation = repo.status?.operation
  const sides = sideInfo(operation, repo.status?.branch)
  const conflictedFiles = repo.status?.conflicted ?? []
  const fileIndex = conflictedFiles.findIndex((f) => f.path === path)

  useEffect(() => {
    let cancelled = false
    setFile(null)
    setError(null)
    window.git.conflict(repo.path, path).then(
      (f) => !cancelled && setFile(f),
      (e: Error) => !cancelled && setError(e.message)
    )
    return () => {
      cancelled = true
    }
  }, [repo.path, path])

  const chunks = useMemo(
    () => (file && file.ours !== null && file.theirs !== null ? merge3(splitLines(file.base), splitLines(file.ours), splitLines(file.theirs)) : []),
    [file]
  )
  const conflictCount = chunks.filter((c) => c.kind === 'conflict').length
  // an AI reply that arrives after another file (or a reloaded one) took over the view must not land in it
  const chunksRef = useRef(chunks)
  chunksRef.current = chunks
  const trailingNewline = !!file && (file.ours ?? file.theirs ?? '').endsWith('\n')

  const render = (ch: ConflictChoice[], ov: (string[] | null)[] = overrides) => {
    const lines = renderMerge(chunks, ch, ov)
    return lines.join('\n') + (trailingNewline && lines.length ? '\n' : '')
  }

  useEffect(() => {
    const initial = Array.from({ length: conflictCount }, () => ({ ours: false, theirs: false }))
    setChoices(initial)
    setOverrides([])
    setOutput(render(initial, []))
    setEdited(false)
    setCurrent(0)
    setAi({ kind: 'idle' })
    // open the file at its first conflict
    if (conflictCount > 0) scrollPanesTo(0, 'auto')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chunks])

  /** Where each conflict sits in the output; only meaningful while the output is not edited by hand. */
  const ranges = useMemo(() => mergeOutputRanges(chunks, choices, overrides), [chunks, choices, overrides])
  const states = Array.from({ length: conflictCount }, (_, i) => stateOf(choices[i], !!overrides[i]))
  const resolvedCount = states.filter((s) => s !== 'open').length
  const nextOpen = (from: number) => {
    for (let k = 1; k <= conflictCount; k++) {
      const i = (from + k) % conflictCount
      if (states[i] === 'open') return i
    }
    return -1
  }

  const confirmDiscardEdits = async () =>
    !edited || (await confirm('Discard manual edits?', 'Changing a selection regenerates the output and discards your manual edits.', { confirmLabel: 'Regenerate' }))

  /** False when the user kept their manual edits instead. */
  const updateChoices = async (next: ConflictChoice[], ov = overrides) => {
    if (!(await confirmDiscardEdits())) return false
    setChoices(next)
    setOverrides(ov)
    setOutput(render(next, ov))
    setEdited(false)
    return true
  }

  // picking a side by hand takes that conflict back from the AI
  const toggle = (side: Side) => (n: number) => {
    if (ai.kind === 'running' || n < 0 || n >= conflictCount) return
    setCurrent(n)
    void updateChoices(
      choices.map((c, i) => (i === n ? { ...c, [side]: !c[side] } : c)),
      overrides.map((o, i) => (i === n ? null : o))
    )
  }

  /** Show the model picker and instructions box, or the provider setup when none is connected. */
  const openAi = async () => {
    if (!file || ai.kind === 'running') return
    if (ai.kind === 'compose') {
      setAi({ kind: 'idle' })
      return
    }
    const status = await aiChoice.refresh()
    setAi(status && !status.active ? { kind: 'setup' } : { kind: 'compose' })
  }

  const resolveWithAi = async () => {
    if (!file || ai.kind === 'running') return
    const built = buildConflictPrompt({ path, chunks, operation })
    if (!built) {
      setAi({ kind: 'error', message: 'These conflicts are too large for the AI to resolve in one reply. Resolve them by hand.' })
      return
    }
    if (!(await confirmDiscardEdits())) return
    const { model, effort } = aiChoice
    setAi({ kind: 'running', model, effort })
    const asked = chunks
    try {
      const raw = await window.ai.complete(withUserNotes(built, aiChoice.notes), conflictMaxTokens(chunks), model || undefined, effort || undefined)
      if (chunksRef.current !== asked) return
      const { lines, notes } = parseConflictResolutions(raw, conflictCount)
      if (lines.every((l) => l === null)) throw new Error('The AI returned no usable resolution. Try again, or resolve by hand.')
      const cleared = choices.map(() => ({ ours: false, theirs: false }))
      setChoices(cleared)
      setOverrides(lines)
      setOutput(render(cleared, lines))
      setEdited(false)
      setAi({ kind: 'done', notes, resolved: lines.map((l) => l !== null), model })
      const first = lines.findIndex((l) => l === null)
      if (first >= 0) goTo(first)
    } catch (e) {
      if (chunksRef.current === asked) setAi({ kind: 'error', message: (e as Error).message })
    }
  }

  const reset = () => {
    void updateChoices(
      choices.map(() => ({ ours: false, theirs: false })),
      []
    ).then((ok) => ok && setAi({ kind: 'idle' }))
  }

  /** Keep the line numbers and conflict bands of the output under its text. */
  const syncOutputLayers = () => {
    const t = outputRef.current
    if (!t) return
    const y = `translateY(${-t.scrollTop}px)`
    if (gutterRef.current) gutterRef.current.style.transform = y
    if (bandsRef.current) bandsRef.current.style.transform = y
  }
  useLayoutEffect(syncOutputLayers, [output])

  const scrollOutputTo = (n: number) => {
    const t = outputRef.current
    const r = ranges[n]
    if (!t || !r || edited) return
    const mid = OUT_PAD + ((r.start + r.end) / 2) * LINE_H
    t.scrollTo({ top: Math.max(0, mid - t.clientHeight / 2), behavior: scrollBehavior() })
  }

  /** Make conflict `n` the current one without moving the panes (the user is looking at it already). */
  const focus = (n: number) => {
    if (n === current) return
    setCurrent(n)
    scrollOutputTo(n)
  }

  // show where a pick (or the AI, or a reset) changed the output
  useEffect(() => {
    scrollOutputTo(current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ranges])

  /** Centre conflict `idx` in pane A; pane B follows it. */
  function scrollPanesTo(idx: number, behavior: ScrollBehavior = scrollBehavior()) {
    const body = paneRefs.ours.current
    const el = refs.current.get(`${idx}:ours`)
    if (!body || !el) return
    scrollLeader.current = 'ours'
    const top = el.offsetHeight > body.clientHeight - 2 * LINE_H ? el.offsetTop - LINE_H : el.offsetTop - (body.clientHeight - el.offsetHeight) / 2
    body.scrollTo({ top: Math.max(0, top), behavior })
  }

  const goTo = (n: number) => {
    if (conflictCount === 0) return
    const idx = (n + conflictCount) % conflictCount
    setCurrent(idx)
    scrollPanesTo(idx)
    scrollOutputTo(idx)
  }

  const onPaneScroll = (side: Side) => () => {
    if (scrollLeader.current !== side) return
    const from = paneRefs[side].current
    const to = paneRefs[OTHER[side]].current
    if (!from || !to) return
    if (to.scrollTop !== from.scrollTop) to.scrollTop = from.scrollTop
    if (to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft
  }

  const close = () => setCenter({ kind: 'graph' })

  const openFile = (p: string) => setCenter({ kind: 'conflict', path: p })
  const goFile = (delta: number) => {
    if (conflictedFiles.length < 2) return
    const i = fileIndex < 0 ? 0 : (fileIndex + delta + conflictedFiles.length) % conflictedFiles.length
    openFile(conflictedFiles[i].path)
  }

  /** After resolving this file: the next conflicted file in the list, or back to the graph when none is left. */
  const advance = (order: string[]) => {
    const left = new Set((useStore.getState().repos[repo.path]?.status?.conflicted ?? []).map((f) => f.path))
    left.delete(path)
    if (left.size === 0) return close()
    const at = order.indexOf(path)
    const rotated = at < 0 ? order : [...order.slice(at + 1), ...order.slice(0, at)]
    openFile(rotated.find((p) => left.has(p)) ?? [...left][0])
  }

  const successMessage = () => {
    const remaining = conflictedFiles.filter((f) => f.path !== path).length
    if (remaining > 0) return `Resolved ${path} · ${remaining} ${remaining === 1 ? 'file' : 'files'} left`
    return operation && operation !== 'bisect' ? `Resolved ${path} · all conflicts resolved, continue the ${operation} from the right panel` : `Resolved ${path}`
  }

  const save = async () => {
    if (!file || file.ours === null || file.theirs === null) return
    const unresolved = conflictCount - resolvedCount
    if (
      unresolved > 0 &&
      !edited &&
      !(await confirm(
        'Save with unresolved conflicts?',
        `${unresolved} ${unresolved === 1 ? 'conflict has' : 'conflicts have'} no side selected; ${unresolved === 1 ? 'its' : 'their'} lines will be left out of the file.`,
        { confirmLabel: 'Save anyway' }
      ))
    )
      return
    const order = conflictedFiles.map((f) => f.path)
    const message = successMessage()
    if (await run('Resolving conflict', (r) => window.git.resolveConflict(r, path, output), { success: message, log: false })) advance(order)
  }

  const takeWhole = async (side: Side) => {
    const order = conflictedFiles.map((f) => f.path)
    const message = successMessage()
    if (await run('Resolving conflict', (r) => window.git.takeSide(r, [path], side), { success: message, log: false })) advance(order)
  }

  // keyboard: [ ] move between conflicts, a / b take a side, ⌥↑ ⌥↓ switch files, ⌘S saves
  const keyAction = (command: string) => {
    switch (command) {
      case 'conflict:next':
        return goTo(current + 1)
      case 'conflict:prev':
        return goTo(current - 1)
      case 'conflict:takeA':
        return toggle('ours')(current)
      case 'conflict:takeB':
        return toggle('theirs')(current)
      case 'conflict:nextFile':
        return goFile(1)
      case 'conflict:prevFile':
        return goFile(-1)
      case 'conflict:save':
        return void save()
    }
  }
  const keyActionRef = useRef(keyAction)
  keyActionRef.current = keyAction
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const command = conflictCommandFor(e)
      if (!command) return
      e.preventDefault()
      keyActionRef.current(command)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const twoSided = !!file && file.ours !== null && file.theirs !== null
  const head = (
    <div className="dv-head">
      <Icon name="merge" size={14} />
      <span className="dv-path" title={path}>
        {pathLabel(path)}
      </span>
      {operation && operation !== 'bisect' && (
        <span className="op-chip" title={`A ${operation} is in progress`}>
          {OP_LABEL[operation]}
          {operation === 'merge' && repo.status?.branch ? ` into ${repo.status.branch}` : ''}
        </span>
      )}
      <span className="grow" />
      {conflictedFiles.length > 1 && (
        <span className="dv-nav" title="Conflicted files">
          <button className="icon-btn" title={`Previous conflicted file (${formatKeys('alt+up')})`} aria-label="Previous conflicted file" onClick={() => goFile(-1)}>
            <Icon name="chevron-left" size={13} />
          </button>
          <span className="count">
            {fileIndex >= 0 ? `File ${fileIndex + 1} / ${conflictedFiles.length}` : `${conflictedFiles.length} files`}
          </span>
          <button className="icon-btn" title={`Next conflicted file (${formatKeys('alt+down')})`} aria-label="Next conflicted file" onClick={() => goFile(1)}>
            <Icon name="chevron-right" size={13} />
          </button>
        </span>
      )}
      <button className="icon-btn" title="Close (Esc)" aria-label="Close (Esc)" onClick={close}>
        <Icon name="x" size={14} />
      </button>
    </div>
  )

  const open = conflictCount - resolvedCount
  const tools = twoSided && (
    <div className="dv-tools">
      {conflictCount > 0 ? (
        <>
          <span className="dv-nav">
            <button className="icon-btn" title={`Previous conflict (${formatKeys('[')})`} aria-label="Previous conflict" onClick={() => goTo(current - 1)}>
              <Icon name="chevron-up" size={13} />
            </button>
            <span className="count">
              Conflict {current + 1} / {conflictCount}
            </span>
            <button className="icon-btn" title={`Next conflict (${formatKeys(']')})`} aria-label="Next conflict" onClick={() => goTo(current + 1)}>
              <Icon name="chevron-down" size={13} />
            </button>
          </span>
          <span className="merge-progress" title={edited ? 'Counts the sides picked; the output has manual edits' : undefined}>
            <span className="merge-progress-bar">
              <span style={{ width: `${(resolvedCount / conflictCount) * 100}%` }} />
            </span>
            {open === 0 ? (
              <span className="ok">
                <Icon name="check" size={12} /> All {conflictCount} resolved
              </span>
            ) : (
              <>
                <span>
                  {resolvedCount} of {conflictCount} resolved
                </span>
                <button className="link-btn" onClick={() => goTo(nextOpen(current))}>
                  Next unresolved
                </button>
              </>
            )}
          </span>
        </>
      ) : (
        <span className="merge-progress">
          <span className="ok">
            <Icon name="check" size={12} /> No conflicting lines; everything merged automatically
          </span>
        </span>
      )}
      <span className="grow" />
      {conflictCount > 0 && (
        <button
          className="btn small"
          disabled={ai.kind === 'running'}
          title="Let AI merge both sides of every conflict; you pick the model, can add instructions, and review the output before saving"
          onClick={() => void openAi()}
        >
          {ai.kind === 'running' ? <span className="spinner small" /> : <Icon name="sparkle" size={12} />} {ai.kind === 'running' ? 'Resolving…' : 'Resolve with AI'}
        </button>
      )}
      {conflictCount > 0 && (
        <button className="btn small" disabled={ai.kind === 'running' || (resolvedCount === 0 && !edited)} title="Clear every pick and manual edit" onClick={reset}>
          Reset
        </button>
      )}
      <button className="btn small primary" disabled={ai.kind === 'running'} title={`Write the output to the file and mark it resolved (${formatKeys('mod+s')})`} onClick={() => void save()}>
        <Icon name="check" size={12} /> Save & mark resolved
      </button>
    </div>
  )

  const frame = (body: ReactNode) => (
    <div className="view conflict-view">
      {head}
      {body}
    </div>
  )

  if (error) return frame(<div className="view-message">{error}</div>)
  if (!file) return frame(<div className="view-message">Loading conflict…</div>)
  if (file.ours === null || file.theirs === null) {
    const deletedHere = file.ours === null
    return frame(
      <div className="view-message">
        <Icon name="warning" size={20} />
        <div>
          {deletedHere ? (
            <>
              Deleted on <b>A · {sides.ours.title}</b> and modified on <b>B · {sides.theirs.title}</b>.
            </>
          ) : (
            <>
              Modified on <b>A · {sides.ours.title}</b> and deleted on <b>B · {sides.theirs.title}</b>.
            </>
          )}
        </div>
        <div className="merge-choice">
          <button className="merge-choice-card" onClick={() => void takeWhole('ours')}>
            <SideBadge side="ours" />
            <b>{deletedHere ? 'Keep it deleted' : 'Keep the file'}</b>
            <span className="muted">{deletedHere ? 'Remove the file, as A did' : 'Keep A’s modified version'}</span>
          </button>
          <button className="merge-choice-card" onClick={() => void takeWhole('theirs')}>
            <SideBadge side="theirs" />
            <b>{deletedHere ? 'Keep the file' : 'Delete the file'}</b>
            <span className="muted">{deletedHere ? 'Keep B’s modified version' : 'Remove the file, as B did'}</span>
          </button>
        </div>
      </div>
    )
  }

  const registerRef = (n: number, side: Side, el: HTMLDivElement | null) => {
    const k = `${n}:${side}`
    if (el) refs.current.set(k, el)
    else refs.current.delete(k)
  }

  const aiResolved = overrides.map((o) => o !== null)
  const outputLines = output.split('\n').length - (output.endsWith('\n') ? 1 : 0)
  const gutter = Array.from({ length: Math.max(1, outputLines) }, (_, i) => i + 1).join('\n')

  const pane = (side: Side) => (
    <div className="merge-pane">
      <div className="merge-pane-head">
        <SideBadge side={side} />
        <span className="merge-side-title">{sides[side].title}</span>
        <span className="merge-side-detail" title={sides[side].detail}>
          {sides[side].detail}
        </span>
        <span className="grow" />
        <button
          className="btn ghost small"
          disabled={ai.kind === 'running'}
          title={`Resolve the whole file with ${LETTER[side]}'s version and mark it resolved`}
          onClick={() => void takeWhole(side)}
        >
          Use all of {LETTER[side]}
        </button>
      </div>
      <div
        className="merge-pane-body"
        ref={paneRefs[side]}
        onScroll={onPaneScroll(side)}
        onPointerEnter={() => (scrollLeader.current = side)}
        onFocus={() => (scrollLeader.current = side)}
      >
        <Pane
          path={path}
          side={side}
          chunks={chunks}
          choices={choices}
          aiResolved={aiResolved}
          current={current}
          onToggle={toggle(side)}
          onFocus={focus}
          registerRef={registerRef}
        />
      </div>
    </div>
  )

  return frame(
    <>
      {tools}
      {ai.kind === 'setup' && (
        <div className="ai-merge">
          <AiQuickSetup
            why="to resolve these conflicts"
            onConnected={(s) => s.active && void aiChoice.refresh().then(() => setAi({ kind: 'compose' }))}
            onDismiss={() => setAi({ kind: 'idle' })}
          />
        </div>
      )}
      {ai.kind === 'compose' && (
        <div className="ai-merge">
          <AiTaskOptions
            choice={aiChoice}
            placeholder="Your instructions for the AI (optional), e.g. “keep the new API from B, but the logging from A”. ⌘/Ctrl+Enter to resolve."
            onSubmit={() => void resolveWithAi()}
          >
            <button className="btn small" onClick={() => setAi({ kind: 'idle' })}>
              Cancel
            </button>
            <button className="btn small primary" onClick={() => void resolveWithAi()}>
              <Icon name="sparkle" size={12} /> Resolve {conflictCount === 1 ? 'conflict' : `${conflictCount} conflicts`}
            </button>
          </AiTaskOptions>
        </div>
      )}
      {ai.kind === 'running' && (
        <div className="ai-merge">
          <div className="ai-merge-head">
            <span className="spinner small" />
            <span className="muted">
              Resolving with {ai.model ? modelLabel(ai.model) : 'AI'}
              {ai.effort && ` · ${effortLabel(ai.effort).toLowerCase()} effort`}…
            </span>
          </div>
        </div>
      )}
      {ai.kind === 'error' && (
        <div className="ai-merge">
          <div className="ai-merge-head">
            <Icon name="sparkle" size={13} />
            <span className="field-error">{ai.message}</span>
            <span className="grow" />
            <button className="icon-btn" title="Dismiss" aria-label="Dismiss" onClick={() => setAi({ kind: 'idle' })}>
              <Icon name="x" size={12} />
            </button>
          </div>
        </div>
      )}
      {ai.kind === 'done' && (
        <div className="ai-merge">
          <div className="ai-merge-head">
            <Icon name="sparkle" size={13} />
            <b>
              AI resolved {ai.resolved.filter(Boolean).length} of {conflictCount} {conflictCount === 1 ? 'conflict' : 'conflicts'}.
            </b>
            {ai.model && <span className="muted">({modelLabel(ai.model)})</span>}
            <span className="muted">Review the output before saving; picking a side takes a conflict back.</span>
            <span className="grow" />
            <button className="btn small" onClick={reset}>
              Discard AI result
            </button>
          </div>
          {ai.notes.map((note, i) => (
            <div key={i} className="ai-merge-note">
              <button className="btn ghost small" onClick={() => goTo(i)}>
                Conflict {i + 1}
              </button>
              {aiResolved[i] ? (
                <span>{note ?? 'Resolved.'}</span>
              ) : choices[i]?.ours || choices[i]?.theirs ? (
                <span className="muted">You picked the sides by hand.</span>
              ) : (
                <span className="field-error">{ai.resolved[i] ? 'Taken back from the AI; pick a side.' : 'No usable resolution; pick a side.'}</span>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="merge">
        <div className="merge-top">
          {pane('ours')}
          {pane('theirs')}
        </div>
        <div className="merge-output">
          <div className="merge-pane-head">
            <Icon name="file" size={12} />
            <span className="merge-side-title">Output</span>
            <span className="merge-side-detail">what will be saved to {path.split('/').pop()}</span>
            {edited && <span className="merge-edited">edited by hand</span>}
            <span className="grow" />
            {!edited && conflictCount > 0 && (
              <span className="merge-legend">
                <span className="mkey taken" /> picked
                <span className="mkey ai" /> AI
                <span className="mkey open" /> unresolved
              </span>
            )}
          </div>
          <div className="merge-out-body">
            <div className="merge-gutter" aria-hidden>
              <div ref={gutterRef}>
                <pre>{gutter}</pre>
                {!edited &&
                  ranges
                    .filter((r) => states[r.index] === 'open')
                    .map((r) => (
                      <span key={r.index} className="mgut-mark" style={{ top: OUT_PAD + r.start * LINE_H - 8 }} title={`Conflict ${r.index + 1}: no side picked`}>
                        {r.index + 1}
                      </span>
                    ))}
              </div>
            </div>
            <div className="merge-editor">
              <div className="merge-bands" ref={bandsRef} aria-hidden>
                {!edited &&
                  ranges.map((r) => {
                    const s = states[r.index]
                    const cls = `mband ${s === 'open' ? 'open' : s === 'ai' ? 'ai' : 'taken'} ${r.index === current ? 'current' : ''}`
                    return <div key={r.index} className={cls} style={{ top: OUT_PAD + r.start * LINE_H, height: (r.end - r.start) * LINE_H }} />
                  })}
              </div>
              <textarea
                ref={outputRef}
                spellCheck={false}
                wrap="off"
                aria-label="Merged output"
                readOnly={ai.kind === 'running'}
                value={output}
                onScroll={syncOutputLayers}
                onChange={(e) => {
                  setOutput(e.target.value)
                  setEdited(true)
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
