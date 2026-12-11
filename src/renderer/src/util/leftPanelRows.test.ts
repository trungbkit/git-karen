import { describe, expect, it } from 'vitest'
import type { PullRequest, WorkflowJob, WorkflowRun } from '@shared/integrations'
import type { Ref, Remote, Stash, Submodule, Worktree } from '@shared/types'
import { buildRefTree, filterRefItems } from './refTree'
import {
  ACTIONS_PAGE,
  MESSAGE_ESTIMATE,
  isTreeItem,
  leftPanelRows,
  nextItem,
  parentIndex,
  rowAt,
  rowOffsets,
  visibleRange,
  type ActionsInput,
  type LeftPanelInput,
  type LeftPanelRow
} from './leftPanelRows'

const H = 28
const branch = (name: string): Ref => ({ fullName: `refs/heads/${name}`, name, type: 'local', sha: 'a'.repeat(40) })
const remoteRef = (remote: string, name: string): Ref => ({ fullName: `refs/remotes/${remote}/${name}`, name: `${remote}/${name}`, type: 'remote', remote, sha: 'b'.repeat(40) })
const tag = (name: string): Ref => ({ fullName: `refs/tags/${name}`, name, type: 'tag', sha: 'c'.repeat(40) })
const origin: Remote = { name: 'origin', fetchUrl: 'git@example.com:o/r.git', pushUrl: 'git@example.com:o/r.git' }
const stash = (index: number, message: string): Stash => ({ index, ref: `stash@{${index}}`, sha: `${index}`.repeat(40), message, date: 0 }) as Stash
const pr = (number: number, extra: Partial<PullRequest> = {}): PullRequest =>
  ({ number, title: `PR ${number}`, author: 'me', headBranch: `b${number}`, mine: false, reviewRequested: false, ...extra }) as PullRequest
const run = (id: number, extra: Partial<WorkflowRun> = {}): WorkflowRun =>
  ({ id, workflow: 'CI', title: `run ${id}`, branch: 'main', number: id, event: 'push', status: 'completed', ...extra }) as WorkflowRun
const job = (id: number): WorkflowJob => ({ id, name: `job ${id}`, status: 'completed' }) as WorkflowJob

/** Input with nothing in it but the given parts; nothing collapsed unless listed */
function input(parts: Partial<LeftPanelInput> & { collapsed?: string[]; branches?: string[] } = {}): LeftPanelInput {
  const { collapsed = [], branches = [], ...rest } = parts
  const filter = rest.filter ?? ''
  const items = filterRefItems(
    branches.map((b) => ({ path: b, ref: branch(b) })),
    filter
  )
  return {
    filter,
    isCollapsed: (key) => !filter && collapsed.includes(key),
    rowHeight: H,
    locals: { tree: buildRefTree(items, 'local'), total: branches.length },
    remotes: [],
    remoteTotal: 0,
    tags: { items: [], total: 0 },
    stashes: [],
    submodules: [],
    worktrees: [],
    ...rest
  }
}

/** Rows as short strings: kind and key */
const keys = (rows: LeftPanelRow[]) => rows.map((r) => `${r.kind}:${r.key}`)
const sectionsOnly = ['local', 'remote', 'tags', 'stashes', 'submodules', 'worktrees']

describe('leftPanelRows', () => {
  it('lists every section with its empty text, in order', () => {
    const rows = leftPanelRows(input())
    expect(rows.filter((r) => r.kind === 'section').map((r) => r.key)).toEqual(sectionsOnly)
    expect(rows.filter((r) => r.kind === 'empty').map((r) => (r.kind === 'empty' ? r.text : ''))).toEqual([
      'No local branches',
      'No remotes — click + to add one',
      'No tags',
      'No stashes',
      'No submodules',
      'No worktrees'
    ])
  })

  it('shows only the header of a collapsed section', () => {
    const rows = leftPanelRows(input({ branches: ['main'], collapsed: sectionsOnly }))
    expect(keys(rows)).toEqual(sectionsOnly.map((k) => `section:${k}`))
    expect(rows.every((r) => r.kind === 'section' && !r.expanded && r.height === H)).toBe(true)
  })

  it('flattens branch folders with their depth, and skips the children of collapsed folders', () => {
    const branches = ['main', 'feature/a', 'feature/ui/menu']
    const open = leftPanelRows(input({ branches, collapsed: sectionsOnly.slice(1) }))
    expect(keys(open)).toEqual([
      'section:local',
      'folder:local/feature/',
      'folder:local/feature/ui/',
      'ref:local/feature/ui/menu',
      'ref:local/feature/a',
      'ref:local/main',
      ...sectionsOnly.slice(1).map((k) => `section:${k}`)
    ])
    const menu = open[3]
    expect(menu.kind === 'ref' && [menu.level, menu.indent, menu.height]).toEqual([4, 24 + 2 * 14, H - 4])
    const ui = open[2]
    expect(ui.kind === 'folder' && [ui.level, ui.indent, ui.count]).toEqual([3, 10 + 14, 1])

    const closed = leftPanelRows(input({ branches, collapsed: [...sectionsOnly.slice(1), 'local/feature/'] }))
    expect(keys(closed).slice(0, 3)).toEqual(['section:local', 'folder:local/feature/', 'ref:local/main'])
  })

  it('opens everything while filtering and filters stashes', () => {
    const rows = leftPanelRows(
      input({ filter: 'wip', branches: ['main', 'feature/wip-x'], stashes: [stash(0, 'WIP on main'), stash(1, 'other')], collapsed: ['stashes', 'local/feature/'] })
    )
    expect(keys(rows)).toContain('ref:local/feature/wip-x')
    expect(keys(rows)).not.toContain('ref:local/main')
    expect(rows.filter((r) => r.kind === 'stash').map((r) => (r.kind === 'stash' ? r.stash.message : ''))).toEqual(['WIP on main'])
  })

  it('puts remote branches under a folder per remote', () => {
    const tree = buildRefTree([{ path: 'main', ref: remoteRef('origin', 'main') }], 'remote:origin')
    const rows = leftPanelRows(input({ remotes: [{ remote: origin, tree }], remoteTotal: 1 }))
    const i = rows.findIndex((r) => r.key === 'remote:origin')
    const folder = rows[i]
    expect(folder.kind === 'folder' && [folder.variant, folder.remote?.name, folder.count, folder.level, folder.indent]).toEqual(['remote', 'origin', 1, 2, 10])
    const ref = rows[i + 1]
    expect(ref.kind === 'ref' && [ref.label, ref.level, ref.indent]).toEqual(['main', 3, 38])
  })

  it('lists tags, submodules and worktrees', () => {
    const rows = leftPanelRows(
      input({
        tags: { items: [{ ref: tag('v2') }, { ref: tag('v1') }], total: 2 },
        submodules: [{ name: 'lib', path: 'vendor/lib', url: 'u', state: 'clean' } as Submodule],
        worktrees: [{ path: '/r', head: 'h', isMain: true } as Worktree]
      })
    )
    expect(keys(rows).filter((k) => /^(ref|submodule|worktree):/.test(k))).toEqual(['ref:refs/tags/v2', 'ref:refs/tags/v1', 'submodule:sm:vendor/lib', 'worktree:wt:/r'])
  })

  it('numbers siblings for screen readers', () => {
    const rows = leftPanelRows(input({ branches: ['main', 'feature/a', 'feature/b'] }))
    const pos = (key: string) => {
      const r = rows.find((x) => x.key === key)!
      return 'setSize' in r ? [r.posInSet, r.setSize] : null
    }
    expect(pos('local')).toEqual([1, 6])
    expect(pos('worktrees')).toEqual([6, 6])
    expect(pos('local/feature/')).toEqual([1, 2])
    expect(pos('local/main')).toEqual([2, 2])
    expect(pos('local/feature/b')).toEqual([2, 2])
  })

  describe('pull requests', () => {
    const base = { kind: 'github', label: 'GitHub', path: 'o/r', connected: true, error: null }

    it('asks for a token when not connected', () => {
      const rows = leftPanelRows(input({ pullRequests: { ...base, connected: false, list: null } }))
      const msg = rows.find((r) => r.kind === 'message')!
      expect(msg.kind === 'message' && [msg.action, msg.text, msg.height]).toEqual(['connectPrs', 'Add a GitHub token to list pull requests for o/r.', MESSAGE_ESTIMATE.withAction])
      expect(rows[rows.indexOf(msg) - 1].key).toBe('pullRequests')
    })

    it('uses the measured height of a message row', () => {
      const rows = leftPanelRows(input({ pullRequests: { ...base, list: null, error: 'Bad token' }, measured: new Map([['msg:pr', 71]]) }))
      const msg = rows.find((r) => r.kind === 'message')!
      expect(msg.kind === 'message' && [msg.action, msg.error, msg.height]).toEqual(['retryPrs', true, 71])
    })

    it('groups pull requests, leaving out empty groups but "All open"', () => {
      const list = [pr(1, { mine: true }), pr(2)]
      const rows = leftPanelRows(input({ pullRequests: { ...base, list } }))
      const prKeys = keys(rows).filter((k) => k.startsWith('folder:pr') || k.startsWith('pr:'))
      expect(prKeys).toEqual(['folder:pr:mine', 'pr:pr:mine:1', 'folder:pr:all', 'pr:pr:all:1', 'pr:pr:all:2'])
      const header = rows.find((r) => r.key === 'pullRequests')!
      expect(header.kind === 'section' && header.count).toBe(2)

      const none = leftPanelRows(input({ pullRequests: { ...base, list: [] }, collapsed: [] }))
      expect(none.find((r) => r.key === 'empty:pr:all')).toMatchObject({ text: 'No open pull requests' })
      const collapsed = leftPanelRows(input({ pullRequests: { ...base, list }, collapsed: ['pr:all'] }))
      expect(keys(collapsed)).not.toContain('pr:pr:all:2')
    })
  })

  describe('Actions', () => {
    const base: ActionsInput = { path: 'o/r', connected: true, runs: [], error: null, more: false, onlyCurrent: false, branch: null, open: new Set(), jobs: new Map() }
    const runs = Array.from({ length: ACTIONS_PAGE + 3 }, (_, i) => run(i + 1))

    it('shows a page of runs and a "Show more" row', () => {
      const rows = leftPanelRows(input({ actions: { ...base, runs } }))
      expect(rows.filter((r) => r.kind === 'run')).toHaveLength(ACTIONS_PAGE)
      expect(rows.find((r) => r.kind === 'more')).toMatchObject({ label: 'Show 3 more…', level: 2 })
      const all = leftPanelRows(input({ actions: { ...base, runs, more: true } }))
      expect(all.filter((r) => r.kind === 'run')).toHaveLength(ACTIONS_PAGE + 3)
      expect(all.some((r) => r.kind === 'more')).toBe(false)
    })

    it('lists the jobs of an open run, or their state', () => {
      const open = new Set([1, 2, 3])
      const jobs = new Map([
        [1, { jobs: [job(10), job(11)], error: null }],
        [2, { jobs: null, error: null }],
        [3, { jobs: null, error: 'Not found' }]
      ])
      const rows = leftPanelRows(input({ actions: { ...base, runs: runs.slice(0, 4), open, jobs } }))
      expect(keys(rows).filter((k) => /^(run|job|empty|message):(run|job|jobs)/.test(k))).toEqual([
        'run:run:1',
        'job:job:1:10',
        'job:job:1:11',
        'run:run:2',
        'empty:jobs:2',
        'run:run:3',
        'message:jobs:3',
        'run:run:4'
      ])
      expect(rows.find((r) => r.key === 'job:1:10')).toMatchObject({ level: 3 })
      expect(rows.find((r) => r.key === 'run:1')).toMatchObject({ expanded: true })
    })

    it('says when no run is on the current branch', () => {
      const rows = leftPanelRows(input({ actions: { ...base, onlyCurrent: true, branch: 'dev' } }))
      expect(rows.find((r) => r.key === 'empty:actions')).toMatchObject({ text: 'No runs on dev' })
    })

    it('shows "Loading…" until the runs come', () => {
      const rows = leftPanelRows(input({ actions: { ...base, runs: null } }))
      expect(rows.find((r) => r.key === 'msg:actions')).toMatchObject({ text: 'Loading…', height: MESSAGE_ESTIMATE.plain })
    })
  })
})

describe('row geometry', () => {
  const rows = [{ height: 28 }, { height: 24 }, { height: 56 }, { height: 24 }]
  const offsets = rowOffsets(rows)

  it('sums the heights', () => {
    expect(offsets).toEqual([0, 28, 52, 108, 132])
  })

  it('finds the row at a position', () => {
    expect(rowAt(offsets, 0)).toBe(0)
    expect(rowAt(offsets, 27.5)).toBe(0)
    expect(rowAt(offsets, 28)).toBe(1)
    expect(rowAt(offsets, 100)).toBe(2)
    expect(rowAt(offsets, 1000)).toBe(3)
    expect(rowAt(offsets, -5)).toBe(0)
    expect(rowAt([0], 10)).toBe(0)
  })

  it('takes the rows in view plus the overscan', () => {
    expect(visibleRange(offsets, 30, 30, 0)).toEqual([1, 3])
    expect(visibleRange(offsets, 30, 30, 1)).toEqual([0, 4])
    expect(visibleRange(offsets, 0, 0, 10)).toEqual([0, 4])
    expect(visibleRange([0], 0, 100)).toEqual([0, 0])
    const many = rowOffsets(Array.from({ length: 10_000 }, () => ({ height: 24 })))
    expect(visibleRange(many, 24 * 5000, 240, 10)).toEqual([4990, 5021])
  })
})

describe('keyboard moves', () => {
  const rows = leftPanelRows(input({ branches: ['main', 'feature/a'], collapsed: ['remote', 'tags', 'submodules', 'worktrees'] }))
  const at = (key: string) => rows.findIndex((r) => r.key === key)

  it('steps over rows that are not tree items', () => {
    const stashes = at('stashes')
    expect(rows[stashes + 1].kind).toBe('empty')
    expect(nextItem(rows, stashes, 1)).toBe(at('submodules'))
    expect(nextItem(rows, at('submodules'), -1)).toBe(stashes)
    expect(nextItem(rows, at('local'), 1, 3)).toBe(at('local/main'))
    expect(nextItem(rows, rows.length - 1, 1)).toBe(rows.length - 1)
    expect(isTreeItem(rows[nextItem(rows, -1, 1)])).toBe(true)
  })

  it('finds the parent row', () => {
    expect(parentIndex(rows, at('local/feature/a'))).toBe(at('local/feature/'))
    expect(parentIndex(rows, at('local/main'))).toBe(at('local'))
    expect(parentIndex(rows, at('local'))).toBe(-1)
  })
})
