// The left panel as one flat list of rows: every section header, folder and item in display order, each with a fixed
// height (only message rows are measured), so the panel can render just the rows in view.
import type { CSSProperties } from 'react'
import type { PullRequest, WorkflowJob, WorkflowRun } from '@shared/integrations'
import type { Ref, Remote, Stash, Submodule, Worktree } from '@shared/types'
import { fuzzyMatch } from './fuzzy'
import type { RefTreeNode } from './refTree'

export type SectionId = 'local' | 'remote' | 'pullRequests' | 'actions' | 'tags' | 'stashes' | 'submodules' | 'worktrees'

/** Actions runs shown before "Show more" */
export const ACTIONS_PAGE = 15

/** First guess at a message row's height, until it is measured */
export const MESSAGE_ESTIMATE = { plain: 26, withAction: 56 }

/** What the button of a message row does */
export type MessageAction = 'connectPrs' | 'retryPrs' | 'connectActions' | 'retryRuns'

interface Base {
  /** Stable and unique in the list; for sections and folders also the key of their collapsed state */
  key: string
  height: number
  /** aria-level: 1 for section headers */
  level: number
}

interface Item extends Base {
  /** aria-setsize / aria-posinset among the row's siblings */
  setSize: number
  posInSet: number
}

export type LeftPanelRow =
  | (Item & { kind: 'section'; section: SectionId; count: number | null; expanded: boolean })
  | (Item & { kind: 'folder'; variant: 'refs' | 'remote' | 'pullRequests'; label: string; count: number; expanded: boolean; indent: number; remote?: Remote })
  | (Item & { kind: 'ref'; ref: Ref; label: string; match?: number[]; indent: number })
  | (Item & { kind: 'stash'; stash: Stash })
  | (Item & { kind: 'submodule'; submodule: Submodule })
  | (Item & { kind: 'worktree'; worktree: Worktree })
  | (Item & { kind: 'pr'; pr: PullRequest })
  | (Item & { kind: 'run'; run: WorkflowRun; expanded: boolean })
  | (Item & { kind: 'job'; job: WorkflowJob; run: WorkflowRun })
  | (Item & { kind: 'more'; label: string })
  | (Base & { kind: 'empty'; text: string; indent?: number })
  | (Base & { kind: 'message'; text: string; error?: boolean; action?: MessageAction; indent?: number })

/** Rows keyboard focus moves between (empty and message rows are not tree items) */
export function isTreeItem(row: LeftPanelRow): boolean {
  return row.kind !== 'empty' && row.kind !== 'message'
}

/** Pull requests of a repository on a host whose API Karen supports */
export interface PullRequestsInput {
  kind: string
  /** "GitHub", "GitLab" */
  label: string
  /** "owner/repo" */
  path: string
  connected: boolean
  /** null while the first list loads */
  list: PullRequest[] | null
  error: string | null
}

export interface ActionsInput {
  /** "owner/repo" */
  path: string
  connected: boolean
  /** null while the list (for the branch shown) loads */
  runs: WorkflowRun[] | null
  error: string | null
  /** "Show more" was clicked */
  more: boolean
  /** Only the current branch's runs are listed: its name, or null when there is no current branch */
  onlyCurrent: boolean
  branch: string | null
  /** Runs opened to show their jobs */
  open: ReadonlySet<number>
  /** Jobs of the open runs: null while loading */
  jobs: ReadonlyMap<number, { jobs: WorkflowJob[] | null; error: string | null }>
}

export interface LeftPanelInput {
  /** Trimmed filter text; filtering opens every section and folder */
  filter: string
  /** Collapsed state of a section or folder key (already false for everything while filtering) */
  isCollapsed(key: string): boolean
  /** The density's row height (`--row-h`) */
  rowHeight: number
  locals: { tree: RefTreeNode[]; total: number }
  remotes: { remote: Remote; tree: RefTreeNode[] }[]
  remoteTotal: number
  /** Tags already filtered and sorted */
  tags: { items: { ref: Ref; match?: number[] }[]; total: number }
  stashes: Stash[]
  submodules: Submodule[]
  worktrees: Worktree[]
  /** Absent when the repository is not on a supported host */
  pullRequests?: PullRequestsInput
  /** Absent when the repository is not on GitHub */
  actions?: ActionsInput
  /** Measured heights of message rows, by key */
  measured?: ReadonlyMap<string, number>
}

const PR_GROUPS = [
  { key: 'pr:mine', label: 'Mine', pick: (p: PullRequest) => p.mine },
  { key: 'pr:review', label: 'Waiting for my review', pick: (p: PullRequest) => p.reviewRequested },
  { key: 'pr:all', label: 'All open', pick: () => true }
]

/** Every row of the left panel, in order. */
export function leftPanelRows(input: LeftPanelInput): LeftPanelRow[] {
  const { filter: f, isCollapsed, rowHeight } = input
  const itemH = rowHeight - 4
  const match = (text: string) => !f || fuzzyMatch(f, text) !== null
  const rows: LeftPanelRow[] = []
  const pos = { setSize: 0, posInSet: 0 }

  const section = (id: SectionId, count: number | null): boolean => {
    const expanded = !isCollapsed(id)
    rows.push({ kind: 'section', key: id, section: id, count, expanded, level: 1, height: rowHeight, ...pos })
    return expanded
  }
  const empty = (key: string, text: string, level: number, indent?: number) => rows.push({ kind: 'empty', key, text, level, indent, height: itemH })
  const message = (key: string, text: string, level: number, opts: { error?: boolean; action?: MessageAction; indent?: number } = {}) =>
    rows.push({
      kind: 'message',
      key,
      text,
      level,
      ...opts,
      height: input.measured?.get(key) ?? (opts.action ? MESSAGE_ESTIMATE.withAction : MESSAGE_ESTIMATE.plain)
    })
  const tree = (nodes: RefTreeNode[], depth: number) => {
    for (const n of nodes) {
      const level = 2 + depth
      if (n.ref) {
        rows.push({ kind: 'ref', key: n.key, ref: n.ref, label: n.label, match: n.match, indent: 24 + depth * 14, level, height: itemH, ...pos })
        continue
      }
      const expanded = !isCollapsed(n.key)
      rows.push({ kind: 'folder', variant: 'refs', key: n.key, label: n.label, count: n.count, expanded, indent: 10 + depth * 14, level, height: itemH, ...pos })
      if (expanded) tree(n.children, depth + 1)
    }
  }

  if (section('local', input.locals.total)) {
    tree(input.locals.tree, 0)
    if (input.locals.total === 0) empty('empty:local', 'No local branches', 2)
  }

  if (section('remote', input.remoteTotal)) {
    for (const { remote, tree: nodes } of input.remotes) {
      const key = `remote:${remote.name}`
      const expanded = !isCollapsed(key)
      const count = nodes.reduce((n, t) => n + t.count, 0)
      rows.push({ kind: 'folder', variant: 'remote', key, label: remote.name, count, expanded, indent: 10, remote, level: 2, height: itemH, ...pos })
      if (expanded) tree(nodes, 1)
    }
    if (input.remotes.length === 0) empty('empty:remote', 'No remotes — click + to add one', 2)
  }

  const prs = input.pullRequests
  if (prs && section('pullRequests', prs.list?.length || null)) {
    if (!prs.connected) {
      message('msg:pr', `Add a ${prs.label} token to list pull requests for ${prs.path}.`, 2, { action: 'connectPrs' })
    } else if (!prs.list) {
      if (prs.error) message('msg:pr', prs.error, 2, { error: true, action: 'retryPrs' })
      else message('msg:pr', 'Loading…', 2)
    } else {
      if (prs.error) message('msg:pr', prs.error, 2, { error: true })
      const items = prs.list.filter((p) => match(`#${p.number} ${p.title} ${p.author} ${p.headBranch}`))
      for (const g of PR_GROUPS) {
        const picked = items.filter(g.pick)
        if (g.key !== 'pr:all' && picked.length === 0) continue
        const expanded = !isCollapsed(g.key)
        rows.push({ kind: 'folder', variant: 'pullRequests', key: g.key, label: g.label, count: picked.length, expanded, indent: 10, level: 2, height: itemH, ...pos })
        if (!expanded) continue
        for (const pr of picked) rows.push({ kind: 'pr', key: `${g.key}:${pr.number}`, pr, level: 3, height: itemH, ...pos })
        if (picked.length === 0) empty(`empty:${g.key}`, f ? 'No match' : 'No open pull requests', 3)
      }
    }
  }

  const act = input.actions
  if (act && section('actions', null)) {
    if (!act.connected) {
      message('msg:actions', `Add a GitHub token to see the Actions runs of ${act.path}.`, 2, { action: 'connectActions' })
    } else if (!act.runs) {
      if (act.error) message('msg:actions', act.error, 2, { error: true, action: 'retryRuns' })
      else message('msg:actions', 'Loading…', 2)
    } else {
      if (act.error) message('msg:actions', act.error, 2, { error: true })
      const { matched: runs, shown } = shownRuns(act.runs, f, act.more)
      for (const run of shown) {
        const expanded = act.open.has(run.id)
        rows.push({ kind: 'run', key: `run:${run.id}`, run, expanded, level: 2, height: itemH, ...pos })
        if (!expanded) continue
        const jobs = act.jobs.get(run.id)
        if (jobs?.error) message(`jobs:${run.id}`, jobs.error, 3, { error: true, indent: 40 })
        else if (!jobs?.jobs) empty(`jobs:${run.id}`, 'Loading jobs…', 3, 40)
        else if (jobs.jobs.length === 0) empty(`jobs:${run.id}`, 'No jobs', 3, 40)
        else for (const job of jobs.jobs) rows.push({ kind: 'job', key: `job:${run.id}:${job.id}`, job, run, level: 3, height: itemH, ...pos })
      }
      if (runs.length === 0)
        empty('empty:actions', f ? 'No match' : act.onlyCurrent ? `No runs on ${act.branch ?? 'this branch'}` : 'No workflow runs', 2)
      if (!act.more && !f && runs.length > ACTIONS_PAGE)
        rows.push({ kind: 'more', key: 'more:actions', label: `Show ${runs.length - ACTIONS_PAGE} more…`, level: 2, height: itemH, ...pos })
    }
  }

  if (section('tags', input.tags.total)) {
    for (const t of input.tags.items)
      rows.push({ kind: 'ref', key: t.ref.fullName, ref: t.ref, label: t.ref.name, match: t.match, indent: 24, level: 2, height: itemH, ...pos })
    if (input.tags.total === 0) empty('empty:tags', 'No tags', 2)
  }

  if (section('stashes', input.stashes.length)) {
    for (const stash of input.stashes) if (match(stash.message)) rows.push({ kind: 'stash', key: `stash:${stash.sha}`, stash, level: 2, height: itemH, ...pos })
    if (input.stashes.length === 0) empty('empty:stashes', 'No stashes', 2)
  }

  if (section('submodules', input.submodules.length)) {
    for (const sm of input.submodules) if (match(sm.path)) rows.push({ kind: 'submodule', key: `sm:${sm.path}`, submodule: sm, level: 2, height: itemH, ...pos })
    if (input.submodules.length === 0) empty('empty:submodules', 'No submodules', 2)
  }

  if (section('worktrees', input.worktrees.length)) {
    for (const wt of input.worktrees)
      if (match(wt.path) || match(wt.branch ?? '')) rows.push({ kind: 'worktree', key: `wt:${wt.path}`, worktree: wt, level: 2, height: itemH, ...pos })
    if (input.worktrees.length === 0) empty('empty:worktrees', 'No worktrees', 2)
  }

  setPositions(rows)
  return rows
}

/** Fills aria-setsize / aria-posinset: siblings are the tree items of one level under the same parent. */
function setPositions(rows: LeftPanelRow[]) {
  // the open group of each level: its rows so far
  const groups: (Item[] | undefined)[] = []
  const close = (fromLevel: number) => {
    for (let l = fromLevel; l < groups.length; l++) {
      const g = groups[l]
      if (g) for (const r of g) r.setSize = g.length
      groups[l] = undefined
    }
  }
  for (const row of rows) {
    if (!isTreeItem(row)) continue
    const item = row as Item
    close(item.level + 1)
    const g = (groups[item.level] ??= [])
    g.push(item)
    item.posInSet = g.length
  }
  close(0)
}

/** Top of every row, plus the total height at the end (`offsets[rows.length]`). */
export function rowOffsets(rows: readonly { height: number }[]): number[] {
  const out = new Array<number>(rows.length + 1)
  out[0] = 0
  for (let i = 0; i < rows.length; i++) out[i + 1] = out[i] + rows[i].height
  return out
}

/** Index of the row at `y` (clamped to the rows), by binary search over `rowOffsets`. */
export function rowAt(offsets: readonly number[], y: number): number {
  const n = offsets.length - 1
  if (n <= 0) return 0
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (offsets[mid] <= y) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** The range of rows to mount for a scroll position: those in view plus `overscan` rows each side, `[first, last)`. */
export function visibleRange(offsets: readonly number[], top: number, height: number, overscan = 10): [number, number] {
  const n = offsets.length - 1
  if (n <= 0) return [0, 0]
  const first = Math.max(0, rowAt(offsets, top) - overscan)
  const last = Math.min(n, rowAt(offsets, top + Math.max(0, height)) + 1 + overscan)
  return [first, last]
}

/** The row keyboard Left moves to from row `i`: the nearest tree item above it on a lower level, or -1. */
export function parentIndex(rows: readonly LeftPanelRow[], i: number): number {
  const level = rows[i]?.level ?? 1
  for (let j = i - 1; j >= 0; j--) if (isTreeItem(rows[j]) && rows[j].level < level) return j
  return -1
}

/** The next tree item from `i` in direction `step` (±1), or `i` when there is none. */
export function nextItem(rows: readonly LeftPanelRow[], i: number, step: number, count = 1): number {
  let found = i
  let left = count
  for (let j = i + step; j >= 0 && j < rows.length && left > 0; j += step) {
    if (!isTreeItem(rows[j])) continue
    found = j
    left--
  }
  return found
}

/** Attributes the panel puts on every row it mounts: position, roving tab stop and the row's place in the tree. */
export interface RowAttrs {
  'data-key': string
  tabIndex?: number
  'aria-level'?: number
  'aria-setsize'?: number
  'aria-posinset'?: number
  style: CSSProperties
}

/** The Actions runs listed: those the filter matches, the first page unless "Show more" was clicked or a filter is set. */
export function shownRuns(runs: readonly WorkflowRun[], filter: string, more: boolean): { matched: WorkflowRun[]; shown: WorkflowRun[] } {
  const matched = runs.filter((r) => !filter || fuzzyMatch(filter, `${r.workflow} ${r.title} ${r.branch ?? ''} #${r.number} ${r.event}`) !== null)
  return { matched, shown: more || filter ? matched : matched.slice(0, ACTIONS_PAGE) }
}
