// The "Advanced" part of the clone dialog: what the form holds, how it becomes `CloneOptions`, and the last choice
// kept in localStorage (not in preferences: it is a habit of this machine, not a setting). Pure apart from storage.
import type { CloneOptions } from '@shared/types'

export type HistoryMode = 'full' | 'depth' | 'since'

export interface CloneAdvanced {
  history: HistoryMode
  /** As typed, for `history: 'depth'` */
  depth: string
  /** YYYY-MM-DD, for `history: 'since'` */
  since: string
  singleBranch: boolean
  /** Branch to check out (and the only one with `singleBranch`); empty: the remote's default */
  branch: string
  /** One folder per line; empty: the whole tree */
  folders: string
  blobless: boolean
}

export const DEFAULT_ADVANCED: CloneAdvanced = {
  history: 'full',
  depth: '1',
  since: '',
  singleBranch: false,
  branch: '',
  folders: '',
  blobless: false
}

const STORAGE_KEY = 'karen.cloneAdvanced'
const MAX_DEPTH = 1_000_000

/** The folders typed, one per line: trimmed, without a leading "./" or trailing "/", blank lines and repeats dropped. */
export function parseFolders(text: string): string[] {
  const out: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const d = line.trim().replace(/^\.\/+/, '').replace(/\/+$/, '')
    if (d && !out.includes(d)) out.push(d)
  }
  return out
}

/** Why a folder cannot be part of a sparse checkout, or null when it can. Mirrors `sparse_dir` in args.rs. */
export function folderError(dir: string): string | null {
  if (dir.startsWith('/') || /^[A-Za-z]:/.test(dir)) return `“${dir}”: use a folder inside the repository, not an absolute path`
  if (dir.startsWith('-')) return `“${dir}”: a folder cannot start with “-”`
  if (dir.includes('\\')) return `“${dir}”: separate folders with “/”`
  if (dir.split('/').some((p) => p === '' || p === '.' || p === '..')) return `“${dir}”: “.”, “..” and empty parts are not allowed`
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(dir)) return `“${dir}”: contains a control character`
  return null
}

function validDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]
}

/** The options to clone with, or the first thing to fix in the form. Undefined fields mean git's default. */
export function toCloneOptions(a: CloneAdvanced): { opts: CloneOptions; error: string | null } {
  const opts: CloneOptions = {}
  if (a.history === 'depth') {
    const n = Number(a.depth.trim())
    if (!Number.isInteger(n) || n < 1 || n > MAX_DEPTH) return { opts, error: 'Number of commits: a whole number from 1 to 1,000,000' }
    opts.depth = n
  } else if (a.history === 'since') {
    if (!validDate(a.since.trim())) return { opts, error: 'History since: a date as YYYY-MM-DD' }
    opts.shallowSince = a.since.trim()
  }
  if (a.singleBranch) opts.singleBranch = true
  const branch = a.branch.trim()
  if (branch) {
    if (branch.startsWith('-') || /\s/.test(branch)) return { opts, error: `Branch: “${branch}” is not a valid branch name` }
    opts.branch = branch
  }
  const folders = parseFolders(a.folders)
  for (const f of folders) {
    const error = folderError(f)
    if (error) return { opts, error: `Folders: ${error}` }
  }
  if (folders.length > 0) opts.sparse = folders
  if (a.blobless) opts.blobless = true
  return { opts, error: null }
}

/** Whether any option leaves out part of the repository (the dialog then opens the Advanced section). */
export function isPartial(a: CloneAdvanced): boolean {
  return a.history !== 'full' || a.singleBranch || !!a.branch.trim() || parseFolders(a.folders).length > 0 || a.blobless
}

/** A short line for the closed Advanced section, e.g. "Last 1 commit · only src, docs". Empty for a full clone. */
export function describeAdvanced(a: CloneAdvanced): string {
  const parts: string[] = []
  if (a.history === 'depth') parts.push(`last ${a.depth.trim() || '?'} commit${a.depth.trim() === '1' ? '' : 's'}`)
  if (a.history === 'since') parts.push(`history since ${a.since.trim() || '?'}`)
  if (a.singleBranch) parts.push(a.branch.trim() ? `only ${a.branch.trim()}` : 'default branch only')
  else if (a.branch.trim()) parts.push(`check out ${a.branch.trim()}`)
  const folders = parseFolders(a.folders)
  if (folders.length > 0) parts.push(`folders: ${folders.join(', ')}`)
  else if (a.blobless) parts.push('file contents on demand')
  const s = parts.join(' · ')
  return s && s[0].toUpperCase() + s.slice(1)
}

/** The last choice, minus the branch and folders (they belong to one repository). */
export function loadAdvanced(storage: Pick<Storage, 'getItem'> = localStorage): CloneAdvanced {
  try {
    const raw = JSON.parse(storage.getItem(STORAGE_KEY) ?? 'null') as Partial<CloneAdvanced> | null
    if (!raw || typeof raw !== 'object') return DEFAULT_ADVANCED
    const history: HistoryMode = raw.history === 'depth' || raw.history === 'since' ? raw.history : 'full'
    return {
      ...DEFAULT_ADVANCED,
      history,
      depth: typeof raw.depth === 'string' && raw.depth ? raw.depth : DEFAULT_ADVANCED.depth,
      since: typeof raw.since === 'string' ? raw.since : '',
      singleBranch: raw.singleBranch === true,
      blobless: raw.blobless === true
    }
  } catch {
    return DEFAULT_ADVANCED
  }
}

export function saveAdvanced(a: CloneAdvanced, storage: Pick<Storage, 'setItem'> = localStorage): void {
  const { history, depth, since, singleBranch, blobless } = a
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ history, depth, since, singleBranch, blobless }))
  } catch {
    // storage full or unavailable: the next clone starts from the defaults
  }
}
