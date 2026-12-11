// "Actions" section of the left panel: the repository's recent GitHub Actions runs on every branch (or the current
// one), live while something runs. A run opens into its jobs, a job into its log; the context menu re-runs, cancels,
// opens on GitHub or shows the commit in the graph. Shown only for GitHub repos. The panel lists the rows
// (`util/leftPanelRows.ts`); `useActionRuns` holds the data.
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import type { CiState, WorkflowJob, WorkflowRun } from '@shared/integrations'
import { useStore, type RepoTab } from '../state/store'
import { FAST_POLL_MS, useHosting, useRepoHosting, useWorkflowRuns } from '../state/hosting'
import { openPullRequest } from '../actions/hostingActions'
import { copyText, fetchMoreHistory } from '../actions/refActions'
import { showContextMenu, type MenuItem } from '../ui/ContextMenu'
import { Icon } from '../ui/Icon'
import { relativeTime } from '../util/format'
import { shownRuns, type ActionsInput, type RowAttrs } from '../util/leftPanelRows'
import { scrollToSha } from '../graph/nav'
import { CiIcon } from '../graph/CiBadge'
import { jobState } from './JobLogView'
import '../styles/hosting.css'

const STATE_LABEL: Record<CiState, string> = { success: 'passed', failure: 'failed', pending: 'running', neutral: 'skipped' }

export function runState(run: Pick<WorkflowRun, 'status' | 'conclusion'>): CiState {
  return jobState(run.status, run.conclusion)
}

function statusText(status: string, conclusion: string | null): string {
  if (status === 'completed') return (conclusion ?? 'completed').replace(/_/g, ' ')
  return status.replace(/_/g, ' ')
}

/** "1m 05s", "12s", "1h 02m" */
export function duration(fromIso: string | null, toIso: string | null, now = Date.now()): string {
  const from = fromIso ? Date.parse(fromIso) : NaN
  if (Number.isNaN(from)) return ''
  const to = toIso ? Date.parse(toIso) : now
  const secs = Math.max(0, Math.round(((Number.isNaN(to) ? now : to) - from) / 1000))
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m ${String(secs % 60).padStart(2, '0')}s`
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`
}

/** The branch the current one pushes to (its upstream's name on the remote), or its own name. */
function currentBranch(repo: RepoTab): string | null {
  const head = repo.refs.find((r) => r.type === 'local' && r.isHead)
  if (!head) return null
  const up = head.upstream?.match(/^refs\/remotes\/[^/]+\/(.+)$/)
  return up?.[1] ?? head.name
}

function revealCommit(repo: RepoTab, sha: string) {
  const s = useStore.getState()
  if (repo.center.kind !== 'graph') s.setCenter({ kind: 'graph' })
  s.select({ kind: 'commit', shas: [sha] })
  if (scrollToSha(sha)) return
  void s.loadCommitsUntil(sha, repo.path).then((found) => {
    if (found) setTimeout(() => scrollToSha(sha), 50)
    else if (useStore.getState().repos[repo.path]?.status?.shallow)
      s.toast({
        kind: 'info',
        title: 'The commit is not in the graph',
        message: `${sha.slice(0, 7)} hasn't been fetched. This is a shallow clone: it may be older than the history downloaded.`,
        action: { label: 'Fetch more history…', run: () => void fetchMoreHistory() }
      })
    else s.toast({ kind: 'info', title: 'The commit is not in the graph', message: `${sha.slice(0, 7)} hasn't been fetched, or it is older than the commits loaded.` })
  })
}

async function actOnRun(repo: string, run: WorkflowRun, what: 'rerun' | 'rerunFailed' | 'cancel') {
  const s = useStore.getState()
  const h = useHosting.getState()
  const remote = h.info[repo]?.remote ?? null
  const name = `${run.workflow} #${run.number}`
  try {
    if (what === 'cancel') await window.integrations.cancelWorkflow(repo, remote, run.id)
    else await window.integrations.rerunWorkflow(repo, remote, run.id, what === 'rerunFailed')
    s.toast({ kind: 'success', title: what === 'cancel' ? `Cancelling ${name}` : `Re-running ${name}` })
    h.markHot(repo, [run.sha])
    // GitHub takes a moment to queue the new attempt
    setTimeout(() => void useHosting.getState().loadRuns(repo, useHosting.getState().runs[repo]?.branch ?? null), 2000)
  } catch (e) {
    s.toast({
      kind: 'error',
      title: what === 'cancel' ? `Could not cancel ${name}` : `Could not re-run ${name}`,
      message: `${(e as Error).message} Re-running and cancelling need a token allowed to write Actions.`
    })
  }
}

function runMenuItems(repo: RepoTab, run: WorkflowRun): MenuItem[] {
  const active = run.status !== 'completed'
  const failed = !active && (run.conclusion === 'failure' || run.conclusion === 'cancelled' || run.conclusion === 'timed_out')
  return [
    { label: 'Show commit in graph', onClick: () => revealCommit(repo, run.sha) },
    ...run.pullRequests.slice(0, 3).map((n) => ({ label: `Pull request #${n}…`, onClick: () => openPullRequest(n) })),
    'separator',
    !active && failed && { label: 'Re-run failed jobs', onClick: () => void actOnRun(repo.path, run, 'rerunFailed') },
    !active && { label: 'Re-run all jobs', onClick: () => void actOnRun(repo.path, run, 'rerun') },
    active && { label: 'Cancel run', danger: true, onClick: () => void actOnRun(repo.path, run, 'cancel') },
    'separator',
    { label: 'Open on GitHub', onClick: () => void window.app.openExternal(run.url) },
    { label: 'Copy link', onClick: () => copyText(run.url, 'Link copied') },
    { label: 'Copy commit SHA', onClick: () => copyText(run.sha) },
    { label: 'Refresh list', onClick: () => void useHosting.getState().loadRuns(repo.path, useHosting.getState().runs[repo.path]?.branch ?? null) }
  ]
}

export interface RunJobsState {
  /** null while loading */
  jobs: WorkflowJob[] | null
  error: string | null
}

export interface ActionRuns {
  /** What the panel lists; absent when the repository is not on GitHub */
  input?: ActionsInput
  /** Runs running or queued */
  running: number
  loading: boolean
  onlyCurrent: boolean
  setOnlyCurrent(value: boolean): void
  /** The branch listed when `onlyCurrent` */
  branch: string | null
  showMore(): void
  toggleRun(id: number): void
}

/**
 * The Actions section's data and state: the repository's runs (on every branch or the current one), loaded and polled
 * while the section is open, which runs are opened and their jobs, polled while they run.
 */
export function useActionRuns(repo: RepoTab, collapsed: boolean, filter: string): ActionRuns {
  const info = useRepoHosting(repo.path)
  const [onlyCurrent, setOnlyCurrent] = useState(false)
  const [more, setMore] = useState(false)
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set())
  const branch = onlyCurrent ? currentBranch(repo) : null
  const state = useWorkflowRuns(repo.path, !collapsed, branch)
  // re-render the ages and running durations
  const [, setNow] = useState(0)
  useEffect(() => {
    if (collapsed) return
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [collapsed])

  const github = info?.kind === 'github'
  const runs = state && state.branch === branch ? state.list : null
  // the open runs on screen load their jobs
  const openRuns = github && info.connected && !collapsed && runs && open.size > 0 ? shownRuns(runs, filter.trim(), more).shown.filter((r) => open.has(r.id)) : []
  const jobs = useRunJobs(repo.path, openRuns)
  const toggleRun = useCallback(
    (id: number) =>
      setOpen((prev) => {
        const next = new Set(prev)
        if (!next.delete(id)) next.add(id)
        return next
      }),
    []
  )
  const path = github ? info.path : null
  const connected = !!info?.connected
  const error = state?.error ?? null
  // the same object while nothing changed, so the panel does not list its rows again on every render
  const input = useMemo<ActionsInput | undefined>(
    () => (path === null ? undefined : { path, connected, runs, error, more, onlyCurrent, branch, open, jobs }),
    [path, connected, runs, error, more, onlyCurrent, branch, open, jobs]
  )
  return {
    input,
    running: (runs ?? []).filter((r) => r.status !== 'completed').length,
    loading: !!state?.loading,
    onlyCurrent,
    setOnlyCurrent,
    branch,
    showMore: () => setMore(true),
    toggleRun
  }
}

/** Jobs of `runs`: loaded when a run opens and when it changes (a job finished, a re-run started), polled while it runs. */
function useRunJobs(repo: string, runs: readonly WorkflowRun[]): ReadonlyMap<number, RunJobsState> {
  const remote = useHosting((s) => s.info[repo]?.remote ?? null)
  const [jobs, setJobs] = useState<ReadonlyMap<number, RunJobsState>>(() => new Map())
  // runs open now: an answer for a run closed meanwhile is dropped
  const openIds = useRef<ReadonlySet<number>>(new Set())
  const load = useCallback(
    async (id: number) => {
      try {
        const list = await window.integrations.workflowJobs(repo, remote, id)
        if (openIds.current.has(id)) setJobs((m) => new Map(m).set(id, { jobs: list, error: null }))
      } catch (e) {
        if (openIds.current.has(id)) setJobs((m) => new Map(m).set(id, { jobs: m.get(id)?.jobs ?? null, error: (e as Error).message }))
      }
    },
    [repo, remote]
  )

  // the version of each open run last loaded, for the `load` it was loaded with
  const loaded = useRef({ load, versions: new Map<number, string>() })
  const signature = runs.map((r) => `${r.id}:${r.updatedAt}:${r.attempt}`).join(',')
  useEffect(() => {
    if (loaded.current.load !== load) loaded.current = { load, versions: new Map() }
    const { versions } = loaded.current
    const ids = new Set(runs.map((r) => r.id))
    openIds.current = ids
    // a closed run forgets its jobs: opened again, it loads them afresh
    for (const id of [...versions.keys()]) if (!ids.has(id)) versions.delete(id)
    setJobs((m) => ([...m.keys()].every((id) => ids.has(id)) ? m : new Map([...m].filter(([id]) => ids.has(id)))))
    for (const r of runs) {
      const version = `${r.updatedAt}:${r.attempt}`
      if (versions.get(r.id) === version) continue
      versions.set(r.id, version)
      void load(r.id)
    }
    // `signature` stands for `runs`, a new array every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, load])

  // keep up while a run or one of its jobs runs
  const active = runs
    .filter((r) => r.status !== 'completed' || !!jobs.get(r.id)?.jobs?.some((j) => j.status !== 'completed'))
    .map((r) => r.id)
    .join(',')
  useEffect(() => {
    if (!active) return
    const ids = active.split(',').map(Number)
    const id = setInterval(() => {
      if (document.visibilityState !== 'hidden') for (const run of ids) void load(run)
    }, FAST_POLL_MS)
    return () => clearInterval(id)
  }, [active, load])
  return jobs
}

/** The section header's running badge and its buttons: current branch only, refresh. */
export function ActionsHeaderExtras({ repo, actions, connected }: { repo: string; actions: ActionRuns; connected: boolean }) {
  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.stopPropagation()
    fn()
  }
  const { running, onlyCurrent, branch } = actions
  return (
    <>
      {running > 0 && (
        <span className="lp-run-badge" title={`${running} running or queued`}>
          <CiIcon state="pending" size={10} /> {running}
        </span>
      )}
      {connected && (
        <>
          <button
            className={`icon-btn lp-add${onlyCurrent ? ' on' : ''}`}
            title={onlyCurrent ? `Showing ${branch ?? 'the current branch'} only; click for all branches` : 'Show the current branch only'}
            aria-label="Current branch only"
            aria-pressed={onlyCurrent}
            onClick={stop(() => actions.setOnlyCurrent(!onlyCurrent))}
          >
            <Icon name="branch" size={12} />
          </button>
          <button className="icon-btn lp-add" title="Refresh" aria-label="Refresh Actions runs" onClick={stop(() => void useHosting.getState().loadRuns(repo, branch))}>
            <Icon name="refresh" size={12} className={actions.loading ? 'spin' : undefined} />
          </button>
        </>
      )}
    </>
  )
}

/** Context menu of the section header. */
export function actionsHeaderMenu(actions: ActionRuns, connected: boolean, webUrl: string): MenuItem[] {
  return [
    { label: 'All branches', hint: actions.onlyCurrent ? undefined : '✓', onClick: () => actions.setOnlyCurrent(false) },
    { label: 'Current branch only', hint: actions.onlyCurrent ? '✓' : undefined, onClick: () => actions.setOnlyCurrent(true) },
    'separator',
    connected && { label: 'Open Actions on GitHub', onClick: () => void window.app.openExternal(`${webUrl}/actions`) }
  ]
}

export function RunRow({ repo, run, open, onToggle, attrs }: { repo: RepoTab; run: WorkflowRun; open: boolean; onToggle(): void; attrs: RowAttrs }) {
  const state = runState(run)
  const active = run.status !== 'completed'
  const created = Date.parse(run.createdAt)
  const took = duration(run.startedAt ?? run.createdAt, active ? null : run.updatedAt)
  const tip = [
    `${run.workflow} #${run.number}${run.attempt > 1 ? ` (attempt ${run.attempt})` : ''}: ${statusText(run.status, run.conclusion)}${took ? ` in ${took}` : ''}`,
    run.title,
    `${run.event.replace(/_/g, ' ')}${run.branch ? ` on ${run.branch}` : ''} · ${run.sha.slice(0, 7)}${run.actor ? ` by ${run.actor}` : ''}`,
    Number.isNaN(created) ? '' : `Started ${relativeTime(created)}`,
    'Click for jobs · double-click to show the commit · right-click to re-run or cancel'
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <div
      {...attrs}
      className={`lp-row lp-run${active ? ' active' : ''}`}
      role="treeitem"
      aria-expanded={open}
      aria-label={`${run.workflow} #${run.number} ${STATE_LABEL[state]}, ${run.title}`}
      style={{ ...attrs.style, paddingLeft: 10 }}
      title={tip}
      onClick={onToggle}
      onDoubleClick={() => revealCommit(repo, run.sha)}
      onContextMenu={(e) => showContextMenu(e, runMenuItems(repo, run))}
    >
      <Icon name={open ? 'chevron-down' : 'chevron-right'} size={11} />
      <CiIcon state={state} />
      <span className="ellipsis lp-name">
        <span className="lp-run-wf">{run.workflow}</span> <span className="lp-run-title">{run.title}</span>
      </span>
      {run.branch && <span className="lp-run-branch ellipsis">{run.branch}</span>}
      <span className="lp-run-age">{active ? took : Number.isNaN(created) ? '' : shortAge(created)}</span>
    </div>
  )
}

export function JobRow({ job, attrs }: { job: WorkflowJob; attrs: RowAttrs }) {
  const state = jobState(job.status, job.conclusion)
  const took = duration(job.startedAt, job.completedAt)
  const openLog = () => useStore.getState().setModal({ kind: 'jobLog', jobId: job.id })
  return (
    <div
      {...attrs}
      className="lp-row lp-job"
      role="treeitem"
      style={{ ...attrs.style, paddingLeft: 40 }}
      title={`${job.name}: ${statusText(job.status, job.conclusion)}${took ? ` in ${took}` : ''}\nClick to read the log`}
      onClick={openLog}
      onContextMenu={(e) =>
        showContextMenu(e, [
          { label: 'Read log…', onClick: openLog },
          !!job.url && { label: 'Open on GitHub', onClick: () => void window.app.openExternal(job.url) },
          !!job.url && { label: 'Copy link', onClick: () => copyText(job.url, 'Link copied') }
        ])
      }
    >
      <CiIcon state={state} size={11} />
      <span className="ellipsis lp-name">{job.name}</span>
      <span className="lp-run-age">{took}</span>
    </div>
  )
}

/** "now", "5m", "3h", "2d" */
function shortAge(ms: number, now = Date.now()): string {
  const m = Math.floor(Math.max(0, now - ms) / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}
