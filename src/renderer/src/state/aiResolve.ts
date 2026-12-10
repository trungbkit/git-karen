// Resolving a whole conflict with AI: every conflicted file of the repo goes to the AI in one streamed request (split
// into batches only when too large), with a live log of what it is doing. The results stay here, by repo, so the
// conflict view can show each file's resolution for review, and "Save all" can write them in one go.
import { create } from 'zustand'
import { AI_CANCELLED, type AiEffort, type ConflictFile, type RepoOperation } from '@shared/types'
import {
  buildConflictPrompt,
  conflictCount,
  conflictKey,
  conflictMaxTokens,
  fileChunks,
  parseConflictResolutions,
  planBatches,
  resolvedText,
  type ConflictInput
} from '../smart/conflict'
import { effortLabel, modelLabel, withUserNotes } from '../smart/aiTask'
import { useStore } from './store'

export type AiFileState =
  /** Waiting for its batch */
  | 'queued'
  /** In the request that is streaming */
  | 'working'
  /** Every conflict has a resolution */
  | 'resolved'
  /** Some conflicts have one */
  | 'partial'
  /** The AI returned nothing usable for it */
  | 'failed'
  /** Not sent to the AI: `reason` says why */
  | 'skipped'
  /** No conflicting lines once merged line by line: nothing for the AI to do */
  | 'auto'

export interface AiFileResult {
  path: string
  /** conflictKey of the content the result is for */
  key: string
  state: AiFileState
  conflicts: number
  lines: (string[] | null)[]
  notes: (string | null)[]
  reason?: string
  /** The user dropped the AI's result for this file */
  discarded?: boolean
}

export type AiLogKind = 'info' | 'step' | 'note' | 'ok' | 'warn' | 'error'

export interface AiLogLine {
  id: number
  at: number
  kind: AiLogKind
  text: string
  /** The file the line is about, to open it from the log */
  path?: string
}

export interface AiResolveSession {
  phase: 'running' | 'done' | 'failed' | 'cancelled'
  model: string
  effort: AiEffort
  startedAt: number
  endedAt?: number
  files: AiFileResult[]
  log: AiLogLine[]
  /** The reply of the request that is streaming (the log shows its tail) */
  live: string
  /** What the model shares of its thinking in that request */
  thinking: string
  /** Request number and count, when the files need more than one */
  batch: { index: number; count: number }
  error?: string
}

/** Sessions by repo path. */
export const useAiResolve = create<Record<string, AiResolveSession>>(() => ({}))

/** The stream id of each repo's running request, and whether the user asked to stop. */
const running = new Map<string, { streamId: string | null; cancelled: boolean }>()
let logSeq = 0

function update(repo: string, fn: (s: AiResolveSession) => Partial<AiResolveSession>) {
  useAiResolve.setState((all) => {
    const s = all[repo]
    return s ? { [repo]: { ...s, ...fn(s) } } : {}
  })
}

function log(repo: string, kind: AiLogKind, text: string, path?: string) {
  update(repo, (s) => ({ log: [...s.log, { id: ++logSeq, at: Date.now(), kind, text, path }] }))
}

function setFile(repo: string, path: string, patch: Partial<AiFileResult>) {
  update(repo, (s) => ({ files: s.files.map((f) => (f.path === path ? { ...f, ...patch } : f)) }))
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Whether `text` (the file without conflicts) looks binary. */
const binary = (f: ConflictFile) => [f.base, f.ours, f.theirs].some((t) => t?.includes('\0'))

export function isResolving(repo: string): boolean {
  return useAiResolve.getState()[repo]?.phase === 'running'
}

/** The AI's result for a file, if it was made for this exact content and not discarded. */
export function resultFor(session: AiResolveSession | undefined, file: ConflictFile): AiFileResult | null {
  const r = session?.files.find((f) => f.path === file.path)
  if (!r || r.discarded || r.key !== conflictKey(file)) return null
  return r.lines.some((l) => l !== null) ? r : null
}

export function discardFile(repo: string, path: string) {
  setFile(repo, path, { discarded: true })
}

/** Forget the session (its results and log). */
export function clearAiResolve(repo: string) {
  if (isResolving(repo)) return
  useAiResolve.setState((all) => {
    const { [repo]: _gone, ...rest } = all
    return rest
  }, true)
}

// once a repo has no conflicted file left (all saved, or the operation ended), its finished session is over
useStore.subscribe((state) => {
  for (const [repo, session] of Object.entries(useAiResolve.getState())) {
    const status = state.repos[repo]?.status
    if (session.phase !== 'running' && (!state.repos[repo] || (status && status.conflicted.length === 0))) clearAiResolve(repo)
  }
})

export function cancelAiResolve(repo: string) {
  const r = running.get(repo)
  if (!r) return
  r.cancelled = true
  log(repo, 'warn', 'Stopping…')
  if (r.streamId) void window.ai.cancel(r.streamId)
}

export interface AiResolveOptions {
  model: string
  /** Shown in the log when `model` is empty (the configured one) */
  modelName?: string
  effort: AiEffort
  notes: string
  operation?: RepoOperation | null
}

/** Resolve every conflicted file of `repo` with AI. Resolves when the session ends; its outcome is in the store. */
export async function resolveAllWithAi(repo: string, opts: AiResolveOptions): Promise<void> {
  if (running.has(repo)) return
  const paths = (useStore.getState().repos[repo]?.status?.conflicted ?? []).map((f) => f.path)
  const control = { streamId: null as string | null, cancelled: false }
  running.set(repo, control)
  const startedAt = Date.now()
  useAiResolve.setState({
    [repo]: { phase: 'running', model: opts.model, effort: opts.effort, startedAt, files: [], log: [], live: '', thinking: '', batch: { index: 0, count: 0 } }
  })
  const name = opts.model ? modelLabel(opts.model) : opts.modelName ? modelLabel(opts.modelName) : 'the configured model'
  try {
    log(repo, 'info', `Reading ${plural(paths.length, 'conflicted file')}…`)
    const loaded = await Promise.all(
      paths.map((p) =>
        window.git.conflict(repo, p).then(
          (file) => ({ path: p, file, error: null as string | null }),
          (e: Error) => ({ path: p, file: null, error: e.message })
        )
      )
    )
    const files: AiFileResult[] = []
    const inputs: ConflictInput[] = []
    for (const { path, file, error } of loaded) {
      const base = { path, key: file ? conflictKey(file) : '', conflicts: 0, lines: [], notes: [] }
      if (!file) {
        files.push({ ...base, state: 'skipped', reason: `Could not read it: ${error}` })
        continue
      }
      if (file.ours === null || file.theirs === null) {
        const reason = file.ours === null ? 'Deleted on A, modified on B' : 'Modified on A, deleted on B'
        files.push({ ...base, state: 'skipped', reason: `${reason}: pick which version to keep` })
        continue
      }
      if (binary(file)) {
        files.push({ ...base, state: 'skipped', reason: 'Binary file: pick a side' })
        continue
      }
      const chunks = fileChunks(file)
      const n = conflictCount(chunks)
      if (n === 0) {
        files.push({ ...base, state: 'auto', reason: 'No conflicting lines; it merges line by line' })
        continue
      }
      files.push({ ...base, state: 'queued', conflicts: n, lines: Array(n).fill(null), notes: Array(n).fill(null) })
      inputs.push({ path, chunks })
    }
    const { batches, tooLarge } = planBatches(inputs)
    for (const p of tooLarge) {
      const f = files.find((x) => x.path === p)!
      Object.assign(f, { state: 'skipped', reason: 'Too large for one AI reply: resolve it by hand' })
    }
    update(repo, () => ({ files, batch: { index: 0, count: batches.length } }))
    for (const f of files) {
      if (f.state === 'queued') log(repo, 'info', `${f.path}: ${plural(f.conflicts, 'conflict')}`, f.path)
      else log(repo, 'warn', `${f.path}: ${f.reason}`, f.path)
    }
    if (batches.length === 0) {
      log(repo, 'warn', 'Nothing to send to the AI.')
      update(repo, () => ({ phase: 'done', endedAt: Date.now() }))
      return
    }

    for (let b = 0; b < batches.length && !control.cancelled; b++) {
      await runBatch(repo, batches[b], b, batches.length, inputs, opts, name, control)
    }

    const final = useAiResolve.getState()[repo]
    const sent = final?.files.filter((f) => f.conflicts > 0 && f.state !== 'skipped') ?? []
    const done = sent.reduce((n, f) => n + f.lines.filter((l) => l !== null).length, 0)
    const total = sent.reduce((n, f) => n + f.conflicts, 0)
    const secs = Math.round((Date.now() - startedAt) / 1000)
    if (control.cancelled) {
      log(repo, 'warn', `Stopped after ${secs}s; ${done} of ${plural(total, 'conflict')} resolved so far.`)
      update(repo, (s) => ({ phase: 'cancelled', endedAt: Date.now(), files: s.files.map(unsent) }))
    } else {
      log(repo, done === total ? 'ok' : 'warn', `Done in ${secs}s: resolved ${done} of ${plural(total, 'conflict')} in ${plural(sent.length, 'file')}. Review each file, then save.`)
      update(repo, () => ({ phase: done > 0 ? 'done' : 'failed', endedAt: Date.now(), error: done > 0 ? undefined : 'The AI returned no usable resolution.' }))
    }
  } catch (e) {
    log(repo, 'error', (e as Error).message)
    update(repo, (s) => ({ phase: 'failed', endedAt: Date.now(), error: (e as Error).message, files: s.files.map(unsent) }))
  } finally {
    running.delete(repo)
    update(repo, () => ({ live: '', thinking: '' }))
  }
}

/** A file's state from the resolutions it has. */
function settle(f: AiFileResult): AiFileResult {
  const got = f.lines.filter((l) => l !== null).length
  return { ...f, state: got === f.conflicts ? 'resolved' : got > 0 ? 'partial' : 'failed' }
}

/** A file whose request never finished: settled on what arrived, or marked as not sent. */
function unsent(f: AiFileResult): AiFileResult {
  if (f.state === 'working') return settle(f)
  return f.state === 'queued' ? { ...f, state: 'skipped', reason: 'Not sent: the AI stopped before it' } : f
}

/** How often the streamed reply is copied into the store (and the log checked for finished blocks). */
const FLUSH_MS = 120

async function runBatch(
  repo: string,
  batch: ConflictInput[],
  index: number,
  count: number,
  all: ConflictInput[],
  opts: AiResolveOptions,
  name: string,
  control: { streamId: string | null; cancelled: boolean }
) {
  const paths = batch.map((f) => f.path)
  const counts = batch.map((f) => conflictCount(f.chunks))
  const total = counts.reduce((a, b) => a + b, 0)
  const others = all.map((f) => f.path).filter((p) => !paths.includes(p))
  const prompt = withUserNotes(buildConflictPrompt({ files: batch, operation: opts.operation, others })!, opts.notes)
  update(repo, (s) => ({
    batch: { index, count },
    live: '',
    thinking: '',
    files: s.files.map((f) => (paths.includes(f.path) ? { ...f, state: 'working' } : f))
  }))
  const effort = opts.effort ? ` · ${effortLabel(opts.effort).toLowerCase()} effort` : ''
  const part = count > 1 ? ` (part ${index + 1} of ${count})` : ''
  log(repo, 'step', `Sending ${plural(batch.length, 'file')} with ${plural(total, 'conflict')} to ${name}${effort}${part}…`)

  let text = ''
  let thinking = ''
  let dirty = false
  let thinkingLogged = false
  let firstTextAt = 0
  const seenNotes = new Set<string>()
  const seenLines = new Set<string>()
  const thinkStart = Date.now()

  /** Copy the reply so far into the store and log the conflicts it finished. */
  const flush = () => {
    if (!dirty) return
    dirty = false
    const parsed = parseConflictResolutions(text, counts)
    const lines: { kind: AiLogKind; text: string; path: string }[] = []
    parsed.forEach((r, fi) => {
      const path = paths[fi]
      r.notes.forEach((note, ci) => {
        const k = `${fi}:${ci}`
        if (note && !seenNotes.has(k)) {
          seenNotes.add(k)
          lines.push({ kind: 'note', text: `${path} · conflict ${ci + 1}: ${note}`, path })
        }
      })
      r.lines.forEach((l, ci) => {
        const k = `${fi}:${ci}`
        if (l && !seenLines.has(k)) {
          seenLines.add(k)
          lines.push({ kind: 'ok', text: `${path} · conflict ${ci + 1} merged (${plural(l.length, 'line')})`, path })
        }
      })
    })
    update(repo, (s) => ({
      live: text,
      thinking: thinking.slice(-4000),
      files: s.files.map((f) => {
        const fi = paths.indexOf(f.path)
        return fi < 0 ? f : { ...f, lines: parsed[fi].lines, notes: parsed[fi].notes }
      }),
      log: lines.length ? [...s.log, ...lines.map((l) => ({ ...l, id: ++logSeq, at: Date.now() }))] : s.log
    }))
  }
  const timer = setInterval(flush, FLUSH_MS)
  const streamId = crypto.randomUUID()
  control.streamId = streamId
  try {
    const reply = await window.ai.stream(
      streamId,
      prompt,
      (e) => {
        if (e.kind === 'status') log(repo, 'info', e.text)
        else if (e.kind === 'thinking') {
          if (!thinkingLogged) {
            thinkingLogged = true
            log(repo, 'info', 'The model is thinking…')
          }
          thinking += e.text
          dirty = true
        } else {
          if (!firstTextAt) {
            firstTextAt = Date.now()
            const secs = Math.round((firstTextAt - thinkStart) / 1000)
            log(repo, 'info', `Writing the resolutions${secs >= 2 ? ` (after ${secs}s)` : ''}…`)
          }
          text += e.text
          dirty = true
        }
      },
      { maxTokens: conflictMaxTokens(batch), model: opts.model || undefined, effort: opts.effort || undefined }
    )
    text = reply.text
    dirty = true
    flush()
    if (reply.truncated) log(repo, 'warn', 'The reply reached its length limit and was cut off; the conflicts after that point have no resolution.')
  } catch (e) {
    flush()
    const message = (e as Error).message
    if (message !== AI_CANCELLED) {
      // nothing arrived: the session fails with this error; otherwise what did arrive is kept
      if (!text) throw e
      log(repo, 'error', `${message} The resolutions written before it are kept.`)
    }
  } finally {
    clearInterval(timer)
    control.streamId = null
  }
  update(repo, (s) => ({ files: s.files.map((f) => (paths.includes(f.path) ? settle(f) : f)) }))
  for (const f of useAiResolve.getState()[repo]?.files.filter((f) => paths.includes(f.path)) ?? []) {
    const missing = f.lines.filter((l) => l === null).length
    if (missing > 0) log(repo, 'warn', `${f.path}: ${plural(missing, 'conflict')} without a usable resolution; pick a side for ${missing === 1 ? 'it' : 'them'}.`, f.path)
  }
}

/** The file the conflict view has open, written as shown there (with the user's picks and edits), or left alone. */
export type CurrentFile = { path: string; content: string } | { path: string; skip: true }

/**
 * Write every fully resolved file (and those that merge line by line) and mark them resolved. Files the AI resolved
 * only partly are left for review. Returns the paths written.
 */
export async function saveAiResolutions(repo: string, current?: CurrentFile): Promise<string[]> {
  const session = useAiResolve.getState()[repo]
  if (!session) return []
  const conflicted = new Set((useStore.getState().repos[repo]?.status?.conflicted ?? []).map((f) => f.path))
  const targets = session.files.filter((f) => conflicted.has(f.path) && !f.discarded && (f.state === 'resolved' || f.state === 'auto'))
  const written: string[] = []
  const ok = await useStore.getState().run(
    'Saving AI resolutions',
    async (r) => {
      if (current && 'content' in current && conflicted.has(current.path)) {
        await window.git.resolveConflict(r, current.path, current.content)
        written.push(current.path)
      }
      for (const t of targets) {
        if (t.path === current?.path) continue
        const file = await window.git.conflict(r, t.path)
        // the file changed since the AI saw it: leave it for review
        if (conflictKey(file) !== t.key) continue
        await window.git.resolveConflict(r, t.path, resolvedText(file, fileChunks(file), t.lines))
        written.push(t.path)
      }
    },
    { log: false, repo }
  )
  if (ok && written.length) {
    const left = [...conflicted].filter((p) => !written.includes(p)).length
    useStore.getState().toast({
      kind: 'success',
      title: `Saved ${plural(written.length, 'file')}`,
      message: left > 0 ? `${plural(left, 'file')} still conflicted` : 'All conflicts resolved; continue the operation from the right panel'
    })
  }
  return written
}

/** Files `saveAiResolutions` would write, besides the open one. */
export function savableCount(repo: string, session: AiResolveSession | undefined): number {
  if (!session) return 0
  const conflicted = new Set((useStore.getState().repos[repo]?.status?.conflicted ?? []).map((f) => f.path))
  return session.files.filter((f) => conflicted.has(f.path) && !f.discarded && (f.state === 'resolved' || f.state === 'auto')).length
}
