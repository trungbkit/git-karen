// AI help for merge conflicts: one prompt with every conflict of every conflicted file (base, both sides and the
// lines around each), and the parser for the merged lines that come back. The files go to the AI together, so it
// resolves the whole conflict at once and sees how the files relate; only when they are too large for one reply are
// they split into batches. Pure functions only; actions/aiResolve.ts makes the calls.
import { merge3, renderMerge, splitLines, type Chunk } from '../diff/merge3'
import type { ConflictFile } from '@shared/types'

/** Unchanged lines shown before and after each conflict. */
const CONTEXT_LINES = 12
/** Conflicting text one request carries at most; beyond it the reply could not hold every resolution. */
export const MAX_BATCH_CHARS = 60_000
/** Reply budget of one request (the backend streams replies up to 32k tokens). */
const MAX_REPLY_TOKENS = 32_000

/** One conflicted file to resolve: its merge, split into stable, merged and conflicting chunks. */
export interface ConflictInput {
  path: string
  chunks: Chunk[]
}

export interface ConflictPromptInput {
  files: ConflictInput[]
  /** The operation that stopped on the conflict ("merge", "rebase", "cherry-pick"…), when known */
  operation?: string | null
  /** Conflicted files resolved in other requests, named so the AI knows the whole picture */
  others?: string[]
}

/** Lines of the non-conflict chunks next to chunk `index`, walking backwards (`dir` -1) or forwards (+1). */
function around(chunks: Chunk[], index: number, dir: -1 | 1): string[] {
  const out: string[] = []
  for (let i = index + dir; i >= 0 && i < chunks.length && out.length < CONTEXT_LINES; i += dir) {
    const c = chunks[i]
    if (c.kind === 'conflict') break
    const lines = dir < 0 ? [...c.lines].reverse() : c.lines
    for (const l of lines) {
      if (out.length >= CONTEXT_LINES) break
      out.push(l)
    }
  }
  return dir < 0 ? out.reverse() : out
}

const block = (label: string, lines: string[]) => `${label}:\n${lines.length ? lines.join('\n') : '(nothing)'}`

/** Sides as the conflict view labels them; a rebase replays the incoming commits onto the current branch. */
function sidesNote(operation?: string | null): string {
  if (operation === 'rebase') return 'This is a rebase: OURS is the branch being rebased onto, THEIRS is the commit being replayed on top of it.'
  if (operation === 'cherry-pick' || operation === 'revert') return `This is a ${operation}: OURS is the current branch, THEIRS is the change being applied.`
  return 'OURS is the current branch, THEIRS is the branch being merged in.'
}

export const conflictCount = (chunks: Chunk[]) => chunks.filter((c) => c.kind === 'conflict').length

/** Characters of conflicting text (base and both sides) in a file's conflicts. */
export function conflictChars(chunks: Chunk[]): number {
  return chunks.reduce((n, c) => (c.kind === 'conflict' ? n + [...c.base, ...c.ours, ...c.theirs].join('\n').length : n), 0)
}

/** Reply budget: roughly what the two sides add up to, plus room for the notes. */
export function conflictMaxTokens(files: ConflictInput[]): number {
  let chars = 0
  let conflicts = 0
  for (const f of files) {
    for (const c of f.chunks) {
      if (c.kind !== 'conflict') continue
      chars += [...c.ours, ...c.theirs].join('\n').length
      conflicts++
    }
  }
  return Math.min(MAX_REPLY_TOKENS, Math.max(1000, Math.ceil(chars / 3) + 150 * conflicts))
}

/**
 * Group the files into as few requests as their size allows (one, unless they are large), keeping their order.
 * A file too large for any request on its own is returned in `tooLarge`.
 */
export function planBatches(files: ConflictInput[], limit = MAX_BATCH_CHARS): { batches: ConflictInput[][]; tooLarge: string[] } {
  const batches: ConflictInput[][] = []
  const tooLarge: string[] = []
  let current: ConflictInput[] = []
  let size = 0
  for (const f of files) {
    const n = conflictChars(f.chunks)
    if (n > limit) {
      tooLarge.push(f.path)
      continue
    }
    if (current.length && size + n > limit) {
      batches.push(current)
      current = []
      size = 0
    }
    current.push(f)
    size += n
  }
  if (current.length) batches.push(current)
  return { batches, tooLarge }
}

/** The prompt for every conflict of `files`; null when they have none. */
export function buildConflictPrompt({ files, operation, others = [] }: ConflictPromptInput): string | null {
  const sections: string[] = []
  let total = 0
  files.forEach((f, fi) => {
    const parts: string[] = []
    let n = 0
    f.chunks.forEach((c, i) => {
      if (c.kind !== 'conflict') return
      n++
      parts.push(
        [
          `### File ${fi + 1}, conflict ${n}`,
          block('Lines before', around(f.chunks, i, -1)),
          block('BASE (common ancestor)', c.base),
          block('OURS', c.ours),
          block('THEIRS', c.theirs),
          block('Lines after', around(f.chunks, i, 1))
        ].join('\n\n')
      )
    })
    total += n
    sections.push(`## File ${fi + 1}: \`${f.path}\` (${n} ${n === 1 ? 'conflict' : 'conflicts'})\n\n${parts.join('\n\n')}`)
  })
  if (total === 0) return null
  const list = files.map((f, i) => `${i + 1}. \`${f.path}\``).join('\n')
  const rest = others.length ? `\n\nThe same operation also conflicts in ${others.map((p) => `\`${p}\``).join(', ')}; those are resolved separately.` : ''
  return `You are resolving the git merge conflicts of one operation, all at once. ${sidesNote(operation)}

The conflicted files:
${list}${rest}

For each conflict you get the common ancestor (BASE), both versions (OURS, THEIRS) and the unchanged lines around it. Write the lines that should replace the conflict. The files belong to the same change, so keep them consistent with each other (renamed symbols, changed signatures, moved code).

## Rules
- Keep the intent of both sides. When they are compatible (both add imports, cases, fields, tests…), combine them, without duplicates.
- When they truly contradict, pick the version that fits the surrounding code and the other changes, and say so in the note.
- Compare each side with BASE to tell what each one actually changed; a side identical to BASE changed nothing there.
- Write exact file content: same indentation and style, no conflict markers, no line numbers, no code fences, no comments about the merge.
- Never repeat the "Lines before" or "Lines after"; they stay in the file as they are.

${sections.join('\n\n')}

## Reply format
Go through the files and their conflicts in order. For each conflict write one note, then one resolution, and nothing else:
<note file="1" conflict="1">One short sentence: what you kept from each side and why.</note>
<resolution file="1" conflict="1">
the merged lines (leave it empty to remove the lines)
</resolution>`
}

export interface ConflictResolutions {
  /** Merged lines per conflict; null where the reply had no usable resolution */
  lines: (string[] | null)[]
  notes: (string | null)[]
}

const MARKER = /^(<{7}|={7}|>{7}|\|{7})( |$)/
const RESOLUTION = /<resolution\s+file="(\d+)"\s+conflict="(\d+)"\s*>\n?([\s\S]*?)<\/resolution>/g
const NOTE = /<note\s+file="(\d+)"\s+conflict="(\d+)"\s*>([\s\S]*?)<\/note>/g

const clean = (raw: string) => raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/\r/g, '')

/**
 * Read the reply's blocks, for files with `counts[i]` conflicts each. A block that still has conflict markers is
 * unusable. Works on a reply that is still arriving: only finished blocks count.
 */
export function parseConflictResolutions(raw: string, counts: number[]): ConflictResolutions[] {
  const out = counts.map((n) => ({ lines: Array.from({ length: n }, (): string[] | null => null), notes: Array.from({ length: n }, (): string | null => null) }))
  const at = (file: string, conflict: string) => {
    const f = out[Number(file) - 1]
    const i = Number(conflict) - 1
    return f && i >= 0 && i < f.lines.length ? { f, i } : null
  }
  const text = clean(raw)
  for (const m of text.matchAll(RESOLUTION)) {
    const hit = at(m[1], m[2])
    if (!hit) continue
    let body = m[3].replace(/\n$/, '')
    // a fence around the block is formatting, not content
    const fenced = /^```[\w-]*\n([\s\S]*?)\n?```$/.exec(body.trim())
    if (fenced) body = fenced[1]
    const lines = body === '' ? [] : body.split('\n')
    hit.f.lines[hit.i] = lines.some((l) => MARKER.test(l)) ? null : lines
  }
  for (const m of text.matchAll(NOTE)) {
    const hit = at(m[1], m[2])
    if (hit) hit.f.notes[hit.i] = m[3].trim() || null
  }
  return out
}

/** Identifies the content a resolution was made for: a file that changed since must not get it. */
export function conflictKey(file: Pick<ConflictFile, 'base' | 'ours' | 'theirs'>): string {
  // FNV-1a over the three versions
  let h = 0x811c9dc5
  for (const part of [file.base ?? '\0', file.ours ?? '\0', file.theirs ?? '\0']) {
    for (let i = 0; i < part.length; i++) h = Math.imul(h ^ part.charCodeAt(i), 0x01000193)
    h = Math.imul(h ^ 0xff, 0x01000193)
  }
  const len = (file.base?.length ?? 0) + (file.ours?.length ?? 0) + (file.theirs?.length ?? 0)
  return `${(h >>> 0).toString(16)}:${len}`
}

/** The merge of a two-sided conflict file. */
export function fileChunks(file: ConflictFile): Chunk[] {
  return file.ours !== null && file.theirs !== null ? merge3(splitLines(file.base), splitLines(file.ours), splitLines(file.theirs)) : []
}

/** The file's text with the conflicts replaced by `lines` (unresolved ones left out), keeping its final newline. */
export function resolvedText(file: ConflictFile, chunks: Chunk[], lines: (string[] | null)[]): string {
  const out = renderMerge(
    chunks,
    lines.map(() => ({ ours: false, theirs: false })),
    lines
  )
  const trailingNewline = (file.ours ?? file.theirs ?? '').endsWith('\n')
  return out.join('\n') + (trailingNewline && out.length ? '\n' : '')
}
