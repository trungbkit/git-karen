// Commit message helpers for the composer: lint warnings, Conventional Commits prefixes and scopes, trailers
// (Co-authored-by), commit.template drafts and the per-repo message history. Pure functions only.

/** Summary length that starts to be long (counter turns amber: git tools cut it about there) and the most it may be. */
export const SUMMARY_SOFT_LIMIT = 72
export const SUMMARY_LIMIT = 200
/** Column commit descriptions are wrapped at */
export const BODY_WRAP = 72
export const HISTORY_LIMIT = 20

export const CONVENTIONAL_TYPES = ['feat', 'fix', 'chore', 'docs', 'refactor', 'test', 'style', 'perf', 'ci', 'build', 'revert'] as const

export type LintRule = 'title-length' | 'title-period' | 'blank-line' | 'body-length' | 'conventional'

export interface LintWarning {
  rule: LintRule
  message: string
}

/** The message as git will store it with --cleanup=strip: comment lines and leading blank lines dropped. */
function stripped(message: string): string[] {
  const lines = message.replace(/\r/g, '').split('\n').filter((l) => !l.startsWith('#'))
  while (lines.length && !lines[0].trim()) lines.shift()
  return lines
}

/**
 * Style warnings for a commit message (never a reason to refuse the commit): a title over SUMMARY_LIMIT characters, a
 * title ending with a period, no blank line between the title and the body, description lines that could be wrapped at
 * BODY_WRAP and, with `conventional`, a title that is not `type(scope): description`.
 */
export function lintCommitMessage(message: string, opts: { conventional?: boolean } = {}): LintWarning[] {
  const lines = stripped(message)
  const title = (lines[0] ?? '').trimEnd()
  if (!title) return []
  const out: LintWarning[] = []
  if (title.length > SUMMARY_LIMIT) out.push({ rule: 'title-length', message: `Summary is ${title.length} characters; keep it within ${SUMMARY_LIMIT}.` })
  if (/[^.]\.$/.test(title) || title === '.') out.push({ rule: 'title-period', message: 'Summary ends with a period.' })
  if (lines.length > 1 && lines[1].trim()) out.push({ rule: 'blank-line', message: 'Leave a blank line between the summary and the description.' })
  const long = overlongLines(lines.slice(1)).length
  if (long)
    out.push({ rule: 'body-length', message: `${long === 1 ? 'A description line is' : `${long} description lines are`} over ${BODY_WRAP} characters.` })
  if (opts.conventional && !parseConventional(title))
    out.push({ rule: 'conventional', message: 'Summary is not in Conventional Commits form: type(scope): description.' })
  return out
}

// ------------------------------------------------------------- conventional

export interface ConventionalTitle {
  type: string
  scope: string
  breaking: boolean
  subject: string
}

const CONVENTIONAL_RE = /^([a-z]+)(?:\(([^()]*)\))?(!)?: (.*)$/i

/** Split `type(scope)!: subject`; null when the title is not in that form. */
export function parseConventional(title: string): ConventionalTitle | null {
  const m = CONVENTIONAL_RE.exec(title)
  if (!m) return null
  return { type: m[1].toLowerCase(), scope: m[2] ?? '', breaking: !!m[3], subject: m[4] }
}

/**
 * Rewrite a title's Conventional Commits prefix, keeping its subject (and a "!" breaking marker). An empty type
 * removes the prefix; a title without one gets it in front.
 */
export function withConventional(title: string, next: { type: string; scope: string }): string {
  const current = parseConventional(title)
  const subject = current ? current.subject : title.trimStart()
  if (!next.type) return subject
  const scope = next.scope.trim()
  return `${next.type}${scope ? `(${scope})` : ''}${current?.breaking ? '!' : ''}: ${subject}`
}

/** Scope suggestions: the top-level folders of the changed files, most files first. Files at the root suggest none. */
export function scopesFromPaths(paths: string[]): string[] {
  const counts = new Map<string, number>()
  for (const p of paths) {
    const slash = p.indexOf('/')
    if (slash <= 0) continue
    const dir = p.slice(0, slash)
    counts.set(dir, (counts.get(dir) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([dir]) => dir)
}

// ----------------------------------------------------------------- trailers

const TRAILER_RE = /^[A-Za-z][\w-]*: \S/

export function coAuthorTrailer(author: { name: string; email: string }): string {
  return `Co-authored-by: ${author.name} <${author.email}>`
}

/**
 * Add a trailer line (e.g. "Co-authored-by: Ann <ann@x.io>") to a commit description: into the trailer block that ends
 * it, or as a new paragraph. A trailer already present (by key and value, ignoring case) is not added twice.
 */
export function addTrailer(description: string, trailer: string): string {
  const lines = description.replace(/\r/g, '').replace(/\s+$/, '').split('\n')
  if (lines.some((l) => l.trim().toLowerCase() === trailer.toLowerCase())) return description
  const text = lines.join('\n')
  if (!text.trim()) return trailer
  // the last paragraph, ignoring comment lines git strips
  const last = text.split(/\n\s*\n/).pop()!.split('\n').filter((l) => !l.startsWith('#'))
  const inTrailers = last.length > 0 && last.every((l) => TRAILER_RE.test(l))
  return `${text}${inTrailers ? '\n' : '\n\n'}${trailer}`
}

// ----------------------------------------------------------------- wrapping

/**
 * Indexes of the lines longer than `width` that wrapping may break: not code (in a ``` fence or indented by 4), not a
 * comment, not in the trailer block that ends the text, and with a space to break at.
 */
function overlongLines(lines: string[], width = BODY_WRAP): number[] {
  const paragraphStart = lines.reduce((start, l, i) => (l.trim() ? start : i + 1), 0)
  const tail = lines.slice(paragraphStart).filter((l) => l.trim())
  const trailersFrom = tail.length > 0 && tail.every((l) => TRAILER_RE.test(l)) ? paragraphStart : lines.length
  const out: number[] = []
  let fenced = false
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) fenced = !fenced
    else if (!fenced && i < trailersFrom && l.length > width && !/^( {4}|\t)/.test(l) && !l.startsWith('#') && /\S\s+\S/.test(l.trim())) out.push(i)
  })
  return out
}

/** One line broken at spaces to `width`; list items ("- ", "1. ") continue under their text. */
function wrapLine(line: string, width: number): string[] {
  const m = /^(\s*)((?:[-*+]|\d+[.)])\s+)?/.exec(line)!
  const lead = m[0]
  const indent = m[1] + ' '.repeat(m[2]?.length ?? 0)
  const out: string[] = []
  let cur = lead
  let empty = true
  for (const word of line.slice(lead.length).split(/\s+/).filter(Boolean)) {
    if (!empty && cur.length + 1 + word.length > width) {
      out.push(cur)
      cur = indent + word
    } else cur += (empty ? '' : ' ') + word
    empty = false
  }
  out.push(cur)
  return out
}

/** A description with its long prose lines broken at `width` (code, trailers and short lines are kept as they are). */
export function wrapDescription(text: string, width = BODY_WRAP): string {
  const lines = text.replace(/\r/g, '').split('\n')
  const long = new Set(overlongLines(lines, width))
  return lines.flatMap((l, i) => (long.has(i) ? wrapLine(l, width) : [l])).join('\n')
}

// -------------------------------------------------------- drafts & history

/** A draft from `commit.template`: its first line is the summary unless it is a comment; the rest is the description. */
export function templateDraft(template: string): { summary: string; description: string } {
  const lines = template.replace(/\r/g, '').split('\n')
  const first = lines[0] ?? ''
  const isSummary = !first.startsWith('#')
  const rest = (isSummary ? lines.slice(1) : lines).join('\n').replace(/^\n+/, '').replace(/\s+$/, '')
  return { summary: isSummary ? first : '', description: rest }
}

/** A message as `git commit --cleanup=strip` stores it: no comment lines, trailing spaces or repeated blank lines. */
export function cleanMessage(message: string): string {
  return stripped(message)
    .map((l) => l.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Put a committed message (cleaned up) at the front of the history, without duplicates, keeping the latest `limit`. */
export function rememberMessage(history: string[], message: string, limit = HISTORY_LIMIT): string[] {
  const m = cleanMessage(message)
  if (!m) return history
  return [m, ...history.filter((h) => h !== m)].slice(0, limit)
}
