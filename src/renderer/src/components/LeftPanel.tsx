import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import type { Ref, Stash, Submodule, Worktree } from '@shared/types'
import { useStore, type RepoTab } from '../state/store'
import { refreshCleanupHint, useCleanupHintCount, useCleanupHints } from '../state/cleanupHints'
import { useHosting, usePullRequests, useRepoHosting } from '../state/hosting'
import { Icon, type IconName } from '../ui/Icon'
import { contextMenuFromKeyboard, showContextMenu, type MenuItem } from '../ui/ContextMenu'
import { prompt } from '../ui/dialogs'
import { rowHeight } from '../ui/appearance'
import {
  addRemote,
  checkoutRef,
  copyText,
  createBranchAt,
  createTagAt,
  fetchMoreHistory,
  refMenuItems,
  remoteBranchName,
  remoteMenuItems,
  stashChanges,
  stashMenuItems
} from '../actions/refActions'
import { openIntegrationsSettings } from '../actions/hostingActions'
import { changeCount, createWorktree, openWorktree, worktreeLabel, worktreeMenuItems } from '../actions/worktreeActions'
import { basename, joinPath, relativeTime } from '../util/format'
import { buildRefTree, filterRefItems } from '../util/refTree'
import {
  isTreeItem,
  leftPanelRows,
  nextItem,
  parentIndex,
  rowOffsets,
  visibleRange,
  type LeftPanelRow,
  type MessageAction,
  type PullRequestsInput,
  type RowAttrs
} from '../util/leftPanelRows'
import { scrollToSha } from '../graph/nav'
import { RefCard, useHoverCard } from '../graph/RefCard'
import { PullRequestRow, PullRequestsHeaderButtons } from './PullRequestList'
import { ActionsHeaderExtras, JobRow, RunRow, actionsHeaderMenu, useActionRuns } from './ActionsList'
import '../styles/shell.css'
import { SeasonalScene } from '../ui/seasonal'

// The left panel: branches, remotes, pull requests, Actions runs, tags, stashes, submodules and worktrees. Everything
// is flattened into one list of rows (`util/leftPanelRows.ts`) and only the rows in view are mounted, so a repository
// with thousands of branches scrolls as smoothly as one with ten.

/** Sections and folders collapsed until the user opens them */
const DEFAULT_COLLAPSED: Record<string, boolean> = { tags: true }

/** Select a ref's commit, scroll the graph to it and flash the row; explain when the graph does not show it. */
async function revealRef(repo: RepoTab, ref: Ref) {
  const s = useStore.getState()
  if (repo.center.kind !== 'graph') s.setCenter({ kind: 'graph' })
  s.select({ kind: 'commit', shas: [ref.sha] })
  if (scrollToSha(ref.sha)) return
  const hidden = repo.hiddenRefs.includes(ref.fullName)
  const soloedOut = repo.soloRefs.length > 0 && !repo.soloRefs.includes(ref.fullName)
  // wait for the graph to lay out the newly shown history
  const revealSoon = () => setTimeout(() => scrollToSha(ref.sha), 50)
  if (!hidden && !soloedOut) {
    // older than the commits loaded so far: load more until it is there
    if (await s.loadCommitsUntil(ref.sha, repo.path)) return void revealSoon()
    const tab = useStore.getState().repos[repo.path]
    if (!tab || tab.historyComplete) return
    const shallow = tab.status?.shallow === true
    s.toast({
      kind: 'info',
      title: `${ref.name} is not in the graph`,
      message: `Its commit is older than the ${tab.commits.length.toLocaleString()} newest commits.${shallow ? ' This is a shallow clone: some older history may not be downloaded yet.' : ''}`,
      ...(shallow ? { action: { label: 'Fetch more history…', run: () => void fetchMoreHistory() } } : {})
    })
    return
  }
  const showIt = () => {
    if (hidden) s.toggleHidden(ref.fullName)
    else s.updateRepo(repo.path, { soloRefs: [] })
    revealSoon()
  }
  s.toast({
    kind: 'info',
    title: `${ref.name} is not in the graph`,
    message: hidden ? 'It is hidden in the graph.' : 'Other branches are soloed.',
    action: { label: hidden ? 'Show it' : 'Show all', run: showIt }
  })
}

function revealStash(repo: RepoTab, st: Stash) {
  const s = useStore.getState()
  if (repo.center.kind !== 'graph') s.setCenter({ kind: 'graph' })
  s.select({ kind: 'stash', index: st.index })
  scrollToSha(st.sha)
}

/** Rows mounted above and below the ones in view */
const OVERSCAN = 10

export function LeftPanel({ repo }: { repo: RepoTab }) {
  const [filter, setFilter] = useState('')
  const s = useStore.getState()
  const branchSort = useStore((st) => st.prefs.branchSort)
  const allCollapsed = useStore((st) => st.prefs.collapsedGroups)
  const ROW = useStore((st) => rowHeight(st.prefs.density))
  const cleanupCount = useCleanupHintCount(repo.path)
  const refreshed = repo.status !== null
  // the hint's first scan, once the repository's first refresh brought its branches
  useEffect(() => {
    if (refreshed && !useCleanupHints.getState().names[repo.path]) void refreshCleanupHint(repo.path)
  }, [repo.path, refreshed])
  const saved = allCollapsed[repo.path]
  const f = filter.trim()

  // folder state is remembered per repo; filtering opens everything
  const collapsedState = (key: string) => saved?.[key] ?? DEFAULT_COLLAPSED[key] ?? false
  const toggle = (key: string) => void s.setPrefs({ collapsedGroups: { ...allCollapsed, [repo.path]: { ...saved, [key]: !collapsedState(key) } } })
  const isCollapsed = useCallback((key: string) => (f ? false : (saved?.[key] ?? DEFAULT_COLLAPSED[key] ?? false)), [f, saved])

  const locals = useMemo(() => repo.refs.filter((r) => r.type === 'local'), [repo.refs])
  const remotesRefs = useMemo(() => repo.refs.filter((r) => r.type === 'remote' && !r.name.endsWith('/HEAD')), [repo.refs])
  const tags = useMemo(
    () =>
      repo.refs
        .filter((r) => r.type === 'tag')
        .sort((a, b) => (branchSort === 'date' && (b.date ?? 0) - (a.date ?? 0)) || b.name.localeCompare(a.name, undefined, { numeric: true })),
    [repo.refs, branchSort]
  )

  const localTree = useMemo(() => buildRefTree(filterRefItems(locals.map((r) => ({ path: r.name, ref: r })), f), 'local', branchSort), [locals, f, branchSort])
  const remoteTrees = useMemo(
    () =>
      repo.remotes.map((remote) => {
        const items = remotesRefs.filter((r) => (r.remote ?? r.name.split('/')[0]) === remote.name).map((r) => ({ path: remoteBranchName(r), ref: r }))
        return { remote, tree: buildRefTree(filterRefItems(items, f), `remote:${remote.name}`, branchSort) }
      }),
    [repo.remotes, remotesRefs, f, branchSort]
  )
  const tagItems = useMemo(() => filterRefItems(tags.map((t) => ({ path: t.name, ref: t })), f), [tags, f])
  const headSha = repo.status?.headSha ?? null

  // pull requests and Actions runs, loaded while their section is open
  const hosting = useRepoHosting(repo.path)
  const prState = usePullRequests(repo.path, !isCollapsed('pullRequests'))
  const pullRequests = useMemo<PullRequestsInput | undefined>(
    () =>
      hosting?.apiSupported
        ? { kind: hosting.kind, label: hosting.label, path: hosting.path, connected: hosting.connected, list: prState?.list?.items ?? null, error: prState?.error ?? null }
        : undefined,
    [hosting, prState?.list, prState?.error]
  )
  const actions = useActionRuns(repo, isCollapsed('actions'), filter)

  // message rows wrap: their height is measured once mounted
  const [measured, setMeasured] = useState<ReadonlyMap<string, number>>(() => new Map())
  const rows = useMemo(
    () =>
      leftPanelRows({
        filter: f,
        isCollapsed,
        rowHeight: ROW,
        locals: { tree: localTree, total: locals.length },
        remotes: remoteTrees,
        remoteTotal: remotesRefs.length,
        tags: { items: tagItems, total: tags.length },
        stashes: repo.stashes,
        submodules: repo.submodules,
        worktrees: repo.worktrees,
        pullRequests,
        actions: actions.input,
        measured
      }),
    [f, isCollapsed, ROW, localTree, locals.length, remoteTrees, remotesRefs.length, tagItems, tags.length, repo.stashes, repo.submodules, repo.worktrees, pullRequests, actions.input, measured]
  )
  const offsets = useMemo(() => rowOffsets(rows), [rows])
  const indexByKey = useMemo(() => new Map(rows.map((r, i) => [r.key, i])), [rows])

  // looked up once for all rows instead of a scan per row
  const hidden = useMemo(() => new Set(repo.hiddenRefs), [repo.hiddenRefs])
  const soloed = useMemo(() => new Set(repo.soloRefs), [repo.soloRefs])
  const worktreeOf = useMemo(() => {
    const map = new Map<string, Worktree>()
    for (const wt of repo.worktrees) if (wt.branch && wt.path !== repo.path && !map.has(wt.branch)) map.set(wt.branch, wt)
    return map
  }, [repo.worktrees, repo.path])

  // the window of rows in view
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 0, width: 0 })
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const update = () => setView((v) => (v.top === el.scrollTop && v.height === el.clientHeight && v.width === el.clientWidth ? v : { top: el.scrollTop, height: el.clientHeight, width: el.clientWidth }))
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [])
  const [first, last] = visibleRange(offsets, view.top, view.height, OVERSCAN)

  // one Tab stop for the whole tree: the row focused last, else the selected one, else the first
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const selection = repo.selection
  const tabRow = useMemo(() => {
    const focused = focusKey === null ? undefined : indexByKey.get(focusKey)
    if (focused !== undefined && isTreeItem(rows[focused])) return focused
    const selected = rows.findIndex((r) => isSelected(r, selection))
    return selected >= 0 ? selected : rows.findIndex(isTreeItem)
  }, [rows, indexByKey, focusKey, selection])

  const rowElement = (key: string) => [...(listRef.current?.children ?? [])].find((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.key === key)
  // a row focused from the keyboard that was not mounted yet: focus it once rendered
  const pendingFocus = useRef<string | null>(null)
  useLayoutEffect(() => {
    const key = pendingFocus.current
    if (key === null) return
    pendingFocus.current = null
    rowElement(key)?.focus({ preventScroll: true })
  })
  // measure the message rows mounted: when rows change, scroll into view, or rewrap at a new width
  useLayoutEffect(() => {
    let next: Map<string, number> | null = null
    for (const el of listRef.current?.children ?? []) {
      if (!(el instanceof HTMLElement) || el.dataset.measure === undefined) continue
      const key = el.dataset.key!
      const h = el.offsetHeight
      if (h > 0 && measured.get(key) !== h) (next ??= new Map(measured)).set(key, h)
    }
    if (next) setMeasured(next)
  }, [rows, first, last, view.width, measured])

  const scrollToRow = (i: number) => {
    const el = scrollRef.current
    if (!el) return
    if (offsets[i] < el.scrollTop) el.scrollTop = offsets[i]
    else if (offsets[i + 1] > el.scrollTop + el.clientHeight) el.scrollTop = offsets[i + 1] - el.clientHeight
  }
  const focusRow = (i: number) => {
    const row = rows[i]
    if (!row) return
    scrollToRow(i)
    const el = rowElement(row.key)
    if (el) el.focus({ preventScroll: true })
    else pendingFocus.current = row.key
    setFocusKey(row.key)
  }

  // arrows move between rows, Right/Left open and close sections and folders
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return
    const el = e.target as HTMLElement
    // keys on buttons inside a row belong to the buttons
    const i = el.getAttribute('role') === 'treeitem' && el.dataset.key !== undefined ? indexByKey.get(el.dataset.key) : undefined
    if (i === undefined) return
    const row = rows[i]
    const expanded = 'expanded' in row ? row.expanded : undefined
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 0) / ROW) - 1)
    if (e.key === 'ArrowDown') focusRow(nextItem(rows, i, 1))
    else if (e.key === 'ArrowUp') focusRow(nextItem(rows, i, -1))
    else if (e.key === 'PageDown') focusRow(nextItem(rows, i, 1, page))
    else if (e.key === 'PageUp') focusRow(nextItem(rows, i, -1, page))
    else if (e.key === 'Home') focusRow(nextItem(rows, -1, 1))
    else if (e.key === 'End') focusRow(nextItem(rows, rows.length, -1))
    else if (e.key === 'Enter' || e.key === ' ') el.click()
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) contextMenuFromKeyboard(el)
    else if (e.key === 'ArrowRight' && expanded === false) el.click()
    else if (e.key === 'ArrowRight' && expanded === true) {
      const j = nextItem(rows, i, 1)
      if (j !== i && rows[j].level > row.level) focusRow(j)
    } else if (e.key === 'ArrowLeft' && expanded === true) el.click()
    else if (e.key === 'ArrowLeft' && parentIndex(rows, i) >= 0) focusRow(parentIndex(rows, i))
    else return
    e.preventDefault()
  }
  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    const key = (e.target as HTMLElement).closest<HTMLElement>('[role="treeitem"][data-key]')?.dataset.key
    if (key !== undefined && key !== focusKey) setFocusKey(key)
  }

  const run = s.run

  const addSubmodule = async () => {
    const res = await prompt({
      title: 'Add submodule',
      fields: [
        { name: 'url', label: 'Repository URL', validate: (v) => (v.trim() ? null : 'URL is required') },
        { name: 'path', label: 'Path inside this repository', validate: (v) => (v.trim() ? null : 'Path is required') }
      ],
      confirmLabel: 'Add submodule'
    })
    if (res) await run('Adding submodule', (r) => window.git.submoduleAdd(r, res.url.trim(), res.path.trim()), { success: 'Submodule added' })
  }

  const section = (row: Extract<LeftPanelRow, { kind: 'section' }>, attrs: RowAttrs) => {
    const common = { row, attrs, onToggle: toggle }
    switch (row.section) {
      case 'local':
        return (
          <SectionHeader
            {...common}
            title="Local"
            icon="computer"
            onAdd={() => void createBranchAt()}
            addTitle="Create branch"
            menu={[
              { label: 'Create branch', onClick: () => void createBranchAt() },
              { label: 'Clean up merged branches…', onClick: () => s.setModal({ kind: 'cleanupBranches' }) }
            ]}
            badge={
              cleanupCount > 0 && (
                <button
                  className="lp-badge"
                  title={`${cleanupCount} local branch${cleanupCount === 1 ? ' is' : 'es are'} merged or had their upstream deleted`}
                  onClick={(e) => {
                    e.stopPropagation()
                    s.setModal({ kind: 'cleanupBranches' })
                  }}
                >
                  {cleanupCount} to clean up
                </button>
              )
            }
          />
        )
      case 'remote':
        return <SectionHeader {...common} title="Remote" icon="remote" onAdd={() => void addRemote()} addTitle="Add remote" />
      case 'pullRequests':
        return (
          <SectionHeader
            {...common}
            title={hosting?.kind === 'gitlab' ? 'Merge requests' : 'Pull requests'}
            icon="pull-request"
            buttons={<PullRequestsHeaderButtons repo={repo.path} connected={!!hosting?.connected} loading={!!prState?.loading} />}
          />
        )
      case 'actions':
        return (
          <SectionHeader
            {...common}
            title="Actions"
            icon="workflow"
            menu={actionsHeaderMenu(actions, !!hosting?.connected, hosting?.webUrl ?? '')}
            badge={<ActionsHeaderExtras repo={repo.path} actions={actions} connected={!!hosting?.connected} />}
          />
        )
      case 'tags':
        return <SectionHeader {...common} title="Tags" icon="tag" onAdd={headSha ? () => void createTagAt(headSha) : undefined} addTitle="Create tag at HEAD" />
      case 'stashes':
        return <SectionHeader {...common} title="Stashes" icon="stash" onAdd={() => void stashChanges()} addTitle="Stash changes" />
      case 'submodules':
        return <SectionHeader {...common} title="Submodules" icon="submodule" onAdd={() => void addSubmodule()} addTitle="Add submodule" />
      case 'worktrees':
        return <SectionHeader {...common} title="Worktrees" icon="worktree" onAdd={() => createWorktree()} addTitle="Create worktree" />
    }
  }

  const messageButton = (action: MessageAction) => {
    const [label, onClick] =
      action === 'connectPrs'
        ? [`Connect ${hosting?.label ?? 'account'}…`, openIntegrationsSettings]
        : action === 'connectActions'
          ? ['Connect GitHub…', openIntegrationsSettings]
          : action === 'retryPrs'
            ? ['Retry', () => void useHosting.getState().loadPrs(repo.path)]
            : ['Retry', () => void useHosting.getState().loadRuns(repo.path, actions.branch)]
    return (
      <button className="btn small" onClick={onClick}>
        {label}
      </button>
    )
  }

  const renderRow = (row: LeftPanelRow, i: number) => {
    const attrs: RowAttrs = {
      'data-key': row.key,
      style: { position: 'absolute', top: offsets[i], left: 0, right: 0, height: row.kind === 'message' ? undefined : row.height }
    }
    if ('setSize' in row) {
      attrs.tabIndex = i === tabRow ? 0 : -1
      attrs['aria-level'] = row.level
      attrs['aria-setsize'] = row.setSize
      attrs['aria-posinset'] = row.posInSet
    }
    switch (row.kind) {
      case 'section':
        return <Fragment key={row.key}>{section(row, attrs)}</Fragment>
      case 'folder':
        return <FolderRow key={row.key} repo={repo} row={row} attrs={attrs} onToggle={toggle} />
      case 'ref':
        return (
          <RefRow
            key={row.key}
            repo={repo}
            refItem={row.ref}
            label={row.label}
            match={row.match}
            indent={row.indent}
            hidden={hidden.has(row.ref.fullName)}
            soloed={soloed.has(row.ref.fullName)}
            worktree={row.ref.type === 'local' ? worktreeOf.get(row.ref.name) : undefined}
            attrs={attrs}
          />
        )
      case 'stash':
        return <StashRow key={row.key} repo={repo} st={row.stash} attrs={attrs} />
      case 'submodule':
        return <SubmoduleRow key={row.key} repo={repo} sm={row.submodule} attrs={attrs} />
      case 'worktree':
        return <WorktreeRow key={row.key} repo={repo} wt={row.worktree} attrs={attrs} />
      case 'pr':
        return <PullRequestRow key={row.key} repo={repo} pr={row.pr} attrs={attrs} />
      case 'run':
        return <RunRow key={row.key} repo={repo} run={row.run} open={row.expanded} onToggle={() => actions.toggleRun(row.run.id)} attrs={attrs} />
      case 'job':
        return <JobRow key={row.key} job={row.job} attrs={attrs} />
      case 'more':
        return (
          <div key={row.key} {...attrs} className="lp-row lp-more" role="treeitem" style={{ ...attrs.style, paddingLeft: 24 }} onClick={actions.showMore}>
            <span className="ellipsis">{row.label}</span>
          </div>
        )
      case 'empty':
        return (
          <div key={row.key} {...attrs} className="lp-empty" style={{ ...attrs.style, paddingLeft: row.indent }}>
            {row.text}
          </div>
        )
      case 'message':
        return (
          <div key={row.key} {...attrs} data-measure="" className={`lp-pr-msg${row.error ? ' error' : ''}`} style={{ ...attrs.style, paddingLeft: row.indent }}>
            <span>{row.text}</span>
            {row.action && messageButton(row.action)}
          </div>
        )
    }
  }

  // the rows in view, and the Tab stop wherever it is, so the tree keeps one
  const mounted: number[] = []
  if (tabRow >= 0 && tabRow < first) mounted.push(tabRow)
  for (let i = first; i < last; i++) mounted.push(i)
  if (tabRow >= last) mounted.push(tabRow)

  return (
    <div className="panel-left">
      <div className="lp-filter">
        <Icon name="search" size={12} />
        <input
          value={filter}
          placeholder="Filter"
          aria-label="Filter branches, tags and stashes"
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setFilter('')
            // Down moves from the filter into the tree
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              focusRow(tabRow)
            }
          }}
        />
        {filter && (
          <button className="icon-btn" title="Clear filter" aria-label="Clear filter" onClick={() => setFilter('')}>
            <Icon name="x" size={11} />
          </button>
        )}
        <button
          className={`icon-btn ${branchSort === 'date' ? 'on' : ''}`}
          title={branchSort === 'date' ? 'Branches sorted by most recent commit (click to sort by name)' : 'Branches sorted by name (click to sort by most recent commit)'}
          aria-label={branchSort === 'date' ? 'Sort branches by name' : 'Sort branches by most recent commit'}
          onClick={() => void s.setPrefs({ branchSort: branchSort === 'date' ? 'name' : 'date' })}
        >
          <Icon name={branchSort === 'date' ? 'history' : 'sort'} size={12} />
        </button>
      </div>
      <div className="lp-scroll" ref={scrollRef} role="tree" aria-label="Branches, remotes, tags and stashes" onKeyDown={onKeyDown} onFocus={onFocus}>
        <div className="lp-rows" ref={listRef} role="presentation" style={{ height: offsets[rows.length] }}>
          {mounted.map((i) => renderRow(rows[i], i))}
        </div>
      </div>
      <SeasonalScene />
      <div className="lp-footer">
        <button className="btn ghost small" onClick={() => s.setModal({ kind: 'gitflow' })} title="Gitflow">
          <Icon name="gitflow" size={13} /> Gitflow
        </button>
        <button className="btn ghost small" onClick={() => s.setModal({ kind: 'lfs' })} title="Git LFS">
          <Icon name="lfs" size={13} /> LFS
        </button>
      </div>
    </div>
  )
}

/** Whether a row shows the current selection (where Tab lands when no row was focused yet). */
function isSelected(row: LeftPanelRow, selection: RepoTab['selection']): boolean {
  if (!selection) return false
  if (row.kind === 'ref') return selection.kind === 'commit' && selection.shas.length === 1 && selection.shas[0] === row.ref.sha
  if (row.kind === 'stash') return selection.kind === 'stash' && selection.index === row.stash.index
  if (row.kind === 'worktree') return selection.kind === 'worktree' && selection.path === row.worktree.path
  return false
}

function SectionHeader(props: {
  row: Extract<LeftPanelRow, { kind: 'section' }>
  attrs: RowAttrs
  title: string
  icon: IconName
  onToggle(key: string): void
  onAdd?: () => void
  addTitle?: string
  /** Context menu of the section header */
  menu?: MenuItem[]
  /** Shown after the title, e.g. a hint button */
  badge?: ReactNode
  /** Buttons in place of the add button */
  buttons?: ReactNode
}) {
  const { row } = props
  return (
    <div
      {...props.attrs}
      className="lp-section-header"
      role="treeitem"
      aria-expanded={row.expanded}
      onClick={() => props.onToggle(row.key)}
      onContextMenu={props.menu ? (e) => showContextMenu(e, props.menu!) : undefined}
    >
      <Icon name={row.expanded ? 'chevron-down' : 'chevron-right'} size={11} />
      <Icon name={props.icon} size={13} />
      <span className="lp-section-title">{props.title}</span>
      {props.badge}
      {row.count !== null && <span className="lp-count">{row.count}</span>}
      {props.buttons}
      {props.onAdd && (
        <button
          className="icon-btn lp-add"
          title={props.addTitle}
          aria-label={props.addTitle}
          onClick={(e) => {
            e.stopPropagation()
            props.onAdd!()
          }}
        >
          <Icon name="plus" size={12} />
        </button>
      )}
    </div>
  )
}

function FolderRow({ repo, row, attrs, onToggle }: { repo: RepoTab; row: Extract<LeftPanelRow, { kind: 'folder' }>; attrs: RowAttrs; onToggle(key: string): void }) {
  const remote = row.remote
  return (
    <div
      {...attrs}
      className="lp-row lp-folder"
      role="treeitem"
      aria-expanded={row.expanded}
      style={{ ...attrs.style, paddingLeft: row.indent }}
      title={remote?.fetchUrl}
      onClick={() => onToggle(row.key)}
      onContextMenu={remote ? (e) => showContextMenu(e, remoteMenuItems(repo, remote)) : undefined}
    >
      <Icon name={row.expanded ? 'chevron-down' : 'chevron-right'} size={11} />
      {row.variant === 'remote' ? <Icon name={remote?.fetchUrl.includes('github') ? 'github' : 'remote'} size={13} /> : row.variant === 'refs' && <Icon name="folder" size={13} />}
      <span className="ellipsis">{row.label}</span>
      <span className="lp-count">{row.count}</span>
    </div>
  )
}

/** A label with the characters a filter matched in bold. */
function Matched({ text, match }: { text: string; match?: number[] }) {
  if (!match?.length) return <>{text}</>
  const hit = new Set(match)
  const parts: ReactNode[] = []
  let i = 0
  while (i < text.length) {
    let j = i
    const on = hit.has(i)
    while (j < text.length && hit.has(j) === on) j++
    parts.push(on ? <b key={i} className="lp-match">{text.slice(i, j)}</b> : text.slice(i, j))
    i = j
  }
  return <>{parts}</>
}

function RefRow(props: {
  repo: RepoTab
  refItem: Ref
  label: string
  match?: number[]
  indent: number
  hidden: boolean
  soloed: boolean
  /** Another worktree that has the branch checked out */
  worktree?: Worktree
  attrs: RowAttrs
}) {
  const { repo, refItem: ref, label, hidden, soloed, worktree, attrs } = props
  const s = useStore.getState()
  const card = useHoverCard()
  const selected = repo.selection?.kind === 'commit' && repo.selection.shas.length === 1 && repo.selection.shas[0] === ref.sha
  const icon: IconName = ref.type === 'tag' ? 'tag' : ref.type === 'remote' ? 'remote' : 'branch'
  const onContext = (e: MouseEvent) => showContextMenu(e, refMenuItems(repo, ref))
  return (
    <div
      {...attrs}
      role="treeitem"
      aria-selected={selected}
      aria-label={`${ref.isHead ? 'Current branch ' : ''}${label}${ref.ahead ? `, ${ref.ahead} ahead` : ''}${ref.behind ? `, ${ref.behind} behind` : ''}`}
      className={`lp-row ${ref.isHead ? 'head' : ''} ${selected ? 'selected' : ''} ${hidden ? 'hidden-ref' : ''}`}
      style={{ ...attrs.style, paddingLeft: props.indent }}
      onClick={() => void revealRef(repo, ref)}
      onDoubleClick={() => void checkoutRef(repo, ref)}
      onContextMenu={onContext}
      onMouseEnter={card.onMouseEnter}
      onMouseLeave={card.onMouseLeave}
    >
      {ref.isHead ? (
        <Icon name="check" size={13} className="lp-head-icon" />
      ) : worktree ? (
        <span title={`Checked out in worktree ${worktree.path}`}>
          <Icon name="worktree" size={13} />
        </span>
      ) : (
        <Icon name={icon} size={13} />
      )}
      <span className="ellipsis lp-name">
        <Matched text={label} match={props.match} />
      </span>
      {(ref.ahead ?? 0) > 0 && <span className="lp-badge">↑{ref.ahead}</span>}
      {(ref.behind ?? 0) > 0 && <span className="lp-badge">↓{ref.behind}</span>}
      <span className="lp-actions">
        <button
          className={`icon-btn ${soloed ? 'on' : ''}`}
          title={soloed ? 'Unsolo' : 'Solo (show only this)'}
          aria-label={soloed ? `Unsolo ${ref.name}` : `Solo ${ref.name} (show only this)`}
          onClick={(e) => {
            e.stopPropagation()
            s.toggleSolo(ref.fullName)
          }}
        >
          S
        </button>
        {!ref.isHead && (
          <button
            className={`icon-btn ${hidden ? 'on' : ''}`}
            title={hidden ? 'Show in graph' : 'Hide in graph'}
            aria-label={hidden ? `Show ${ref.name} in graph` : `Hide ${ref.name} in graph`}
            onClick={(e) => {
              e.stopPropagation()
              s.toggleHidden(ref.fullName)
            }}
          >
            <Icon name={hidden ? 'eye-off' : 'eye'} size={12} />
          </button>
        )}
      </span>
      {card.anchor && <RefCard repo={repo} refItem={ref} anchor={card.anchor} placement="right" />}
    </div>
  )
}

function StashRow({ repo, st, attrs }: { repo: RepoTab; st: Stash; attrs: RowAttrs }) {
  const selected = repo.selection?.kind === 'stash' && repo.selection.index === st.index
  return (
    <div
      {...attrs}
      role="treeitem"
      aria-selected={selected}
      className={`lp-row ${selected ? 'selected' : ''}`}
      style={{ ...attrs.style, paddingLeft: 24 }}
      title={`${st.ref} · ${relativeTime(st.date)}`}
      onClick={() => revealStash(repo, st)}
      onContextMenu={(e) => showContextMenu(e, stashMenuItems(repo, st))}
    >
      <Icon name="stash" size={13} />
      <span className="ellipsis">{st.message}</span>
    </div>
  )
}

const SUBMODULE_STATE: Record<Submodule['state'], { label: string; cls: string }> = {
  clean: { label: 'in sync', cls: 'ok' },
  uninitialized: { label: 'not initialized', cls: 'warn' },
  modified: { label: 'out of sync', cls: 'warn' },
  conflict: { label: 'conflict', cls: 'danger' }
}

function SubmoduleRow({ repo, sm, attrs }: { repo: RepoTab; sm: Submodule; attrs: RowAttrs }) {
  const s = useStore.getState()
  const fullPath = joinPath(repo.path, sm.path)
  const state = SUBMODULE_STATE[sm.state]
  const open = () => void s.openRepo(fullPath).catch(() => undefined)
  return (
    <div
      {...attrs}
      className="lp-row"
      role="treeitem"
      style={{ ...attrs.style, paddingLeft: 24 }}
      title={`${sm.path}\n${sm.url}`}
      onDoubleClick={open}
      onContextMenu={(e) =>
        showContextMenu(e, [
          { label: 'Open submodule', onClick: open, disabled: sm.state === 'uninitialized' },
          { label: sm.state === 'uninitialized' ? 'Initialize submodule' : 'Update submodule', onClick: () => void s.run('Updating submodule', (r) => window.git.submoduleUpdate(r, sm.path)) },
          'separator',
          { label: 'Copy path', onClick: () => copyText(sm.path) },
          { label: 'Copy URL', onClick: () => copyText(sm.url) }
        ])
      }
    >
      <Icon name="submodule" size={13} />
      <span className="ellipsis lp-name">{sm.name || sm.path}</span>
      <span className={`lp-state ${state.cls}`}>{state.label}</span>
    </div>
  )
}

function WorktreeRow({ repo, wt, attrs }: { repo: RepoTab; wt: Worktree; attrs: RowAttrs }) {
  const s = useStore.getState()
  const showWips = useStore((st) => st.prefs.showWorktreeWips)
  const isCurrent = wt.path === repo.path
  const changes = changeCount(wt)
  const selected = repo.selection?.kind === 'worktree' && repo.selection.path === wt.path
  const label = worktreeLabel(wt)
  const folder = basename(wt.path)
  const select = () => {
    if (repo.center.kind !== 'graph') s.setCenter({ kind: 'graph' })
    if (isCurrent) s.select(repo.status && repo.status.staged.length + repo.status.unstaged.length > 0 ? { kind: 'wip' } : wt.head ? { kind: 'commit', shas: [wt.head] } : null)
    else if (changes > 0 && showWips) s.select({ kind: 'worktree', path: wt.path })
    else if (wt.head) s.select({ kind: 'commit', shas: [wt.head] })
  }
  const menu = (e: MouseEvent) => {
    e.stopPropagation()
    showContextMenu(e, worktreeMenuItems(repo, wt))
  }
  const c = wt.changes
  return (
    <div
      {...attrs}
      role="treeitem"
      aria-selected={selected}
      className={`lp-row lp-wt ${isCurrent ? 'head' : ''} ${selected ? 'selected' : ''} ${wt.prunable ? 'prunable' : ''}`}
      style={{ ...attrs.style, paddingLeft: 10 }}
      title={`Working directory: ${wt.path}${wt.locked ? `\nLocked${wt.lockReason ? `: ${wt.lockReason}` : ''}` : ''}${wt.prunable ? '\nPrunable: the folder is missing' : ''}`}
      onClick={select}
      onDoubleClick={() => !isCurrent && !wt.prunable && openWorktree(wt.path)}
      onContextMenu={menu}
    >
      <span className="lp-wt-status">
        {wt.locked ? <Icon name="lock" size={12} className="warn" /> : wt.prunable ? <Icon name="scissors" size={12} className="caution" /> : null}
      </span>
      <Icon name={wt.isMain ? 'home' : 'worktree'} size={13} className="lp-wt-icon" />
      <span className="ellipsis lp-name">
        {label}
        {folder !== label && <span className="lp-wt-folder"> {folder}</span>}
      </span>
      {isCurrent && <span className="lp-state ok">current</span>}
      {c && changes > 0 && (
        <span className="lp-wip" title={`Uncommitted: ${[c.modified && `${c.modified} modified`, c.added && `${c.added} added`, c.deleted && `${c.deleted} deleted`, c.conflicted && `${c.conflicted} conflicted`].filter(Boolean).join(', ')}`}>
          {changes}
        </span>
      )}
      <span className="lp-actions">
        <button className="icon-btn" title="Worktree actions" aria-label="Worktree actions" onClick={menu}>
          <Icon name="dots" size={12} />
        </button>
      </span>
    </div>
  )
}
