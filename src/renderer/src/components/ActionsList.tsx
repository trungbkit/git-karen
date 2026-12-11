// "Actions" section of the left panel: the repository's recent GitHub Actions runs on every branch (or the current
// one), live while something runs. A run opens into its jobs, a job into its log; the context menu re-runs, cancels,
// opens on GitHub or shows the commit in the graph. Shown only for GitHub repos.
import { useCallback, useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import type { CiState, WorkflowJob, WorkflowRun } from '@shared/integrations'
import { useStore, type RepoTab } from '../state/store'
import { FAST_POLL_MS, useHosting, useRepoHosting, useWorkflowRuns } from '../state/hosting'
import { openIntegrationsSettings, openPullRequest } from '../actions/hostingActions'
import { copyText, fetchMoreHistory } from '../actions/refActions'
import { showContextMenu, type MenuItem } from '../ui/ContextMenu'
import { Icon } from '../ui/Icon'
import { fuzzyMatch } from '../util/fuzzy'
import { relativeTime } from '../util/format'
import { scrollToSha } from '../graph/nav'
import { CiIcon } from '../graph/CiBadge'
import { jobState } from './JobLogView'
import '../styles/hosting.css'

/** Runs shown before "Show more" */
const PAGE = 15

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

interface Props {
  repo: RepoTab
  filter: string
  isCollapsed(key: string): boolean
  onToggle(key: string): void
}

export function ActionsSection({ repo, filter, isCollapsed, onToggle }: Props) {
  const collapsed = isCollapsed('actions')
  const info = useRepoHosting(repo.path)
  const [onlyCurrent, setOnlyCurrent] = useState(false)
  const [more, setMore] = useState(false)
  const [open, setOpen] = useState<Set<number>>(new Set())
  const branch = onlyCurrent ? currentBranch(repo) : null
  const state = useWorkflowRuns(repo.path, !collapsed, branch)
  // re-render the ages and running durations
  const [, setNow] = useState(0)
  useEffect(() => {
    if (collapsed) return
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [collapsed])
  if (info?.kind !== 'github') return null

  const f = filter.trim()
  const all = state?.branch === branch ? (state?.list ?? []) : []
  const runs = all.filter((r) => !f || fuzzyMatch(f, `${r.workflow} ${r.title} ${r.branch ?? ''} #${r.number} ${r.event}`) !== null)
  const running = all.filter((r) => r.status !== 'completed').length
  const shown = more || f ? runs : runs.slice(0, PAGE)
  const toggleRun = (id: number) =>
    setOpen((s) => {
      const next = new Set(s)
      if (!next.delete(id)) next.add(id)
      return next
    })

  let body: ReactNode
  if (!info.connected) {
    body = (
      <div className="lp-pr-msg">
        <span>Add a GitHub token to see the Actions runs of {info.path}.</span>
        <button className="btn small" onClick={openIntegrationsSettings}>
          Connect GitHub…
        </button>
      </div>
    )
  } else if (!state?.list || state.branch !== branch) {
    body = state?.error ? (
      <div className="lp-pr-msg error">
        <span>{state.error}</span>
        <button className="btn small" onClick={() => void useHosting.getState().loadRuns(repo.path, branch)}>
          Retry
        </button>
      </div>
    ) : (
      <div className="lp-pr-msg">Loading…</div>
    )
  } else {
    body = (
      <>
        {state.error && <div className="lp-pr-msg error">{state.error}</div>}
        {shown.map((run) => (
          <RunRow key={run.id} repo={repo} run={run} open={open.has(run.id)} onToggle={() => toggleRun(run.id)} />
        ))}
        {runs.length === 0 && <div className="lp-empty">{f ? 'No match' : onlyCurrent ? `No runs on ${branch ?? 'this branch'}` : 'No workflow runs'}</div>}
        {!more && !f && runs.length > PAGE && (
          <div className="lp-row lp-more" role="treeitem" style={{ paddingLeft: 24 }} onClick={() => setMore(true)}>
            <span className="ellipsis">Show {runs.length - PAGE} more…</span>
          </div>
        )}
      </>
    )
  }

  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.stopPropagation()
    fn()
  }
  return (
    <div className="lp-section">
      <div
        className="lp-section-header"
        role="treeitem"
        aria-expanded={!collapsed}
        onClick={() => onToggle('actions')}
        onContextMenu={(e) =>
          showContextMenu(e, [
            { label: 'All branches', hint: onlyCurrent ? undefined : '✓', onClick: () => setOnlyCurrent(false) },
            { label: 'Current branch only', hint: onlyCurrent ? '✓' : undefined, onClick: () => setOnlyCurrent(true) },
            'separator',
            !!info.connected && { label: 'Open Actions on GitHub', onClick: () => void window.app.openExternal(`${info.webUrl}/actions`) }
          ])
        }
      >
        <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={11} />
        <Icon name="workflow" size={13} />
        <span className="lp-section-title">Actions</span>
        {running > 0 && (
          <span className="lp-run-badge" title={`${running} running or queued`}>
            <CiIcon state="pending" size={10} /> {running}
          </span>
        )}
        {info.connected && (
          <>
            <button
              className={`icon-btn lp-add${onlyCurrent ? ' on' : ''}`}
              title={onlyCurrent ? `Showing ${branch ?? 'the current branch'} only; click for all branches` : 'Show the current branch only'}
              aria-label="Current branch only"
              aria-pressed={onlyCurrent}
              onClick={stop(() => setOnlyCurrent((v) => !v))}
            >
              <Icon name="branch" size={12} />
            </button>
            <button className="icon-btn lp-add" title="Refresh" aria-label="Refresh Actions runs" onClick={stop(() => void useHosting.getState().loadRuns(repo.path, branch))}>
              <Icon name="refresh" size={12} className={state?.loading ? 'spin' : undefined} />
            </button>
          </>
        )}
      </div>
      {!collapsed && <div className="lp-section-body">{body}</div>}
    </div>
  )
}

function RunRow({ repo, run, open, onToggle }: { repo: RepoTab; run: WorkflowRun; open: boolean; onToggle(): void }) {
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
    <>
      <div
        className={`lp-row lp-run${active ? ' active' : ''}`}
        role="treeitem"
        aria-expanded={open}
        aria-label={`${run.workflow} #${run.number} ${STATE_LABEL[state]}, ${run.title}`}
        style={{ paddingLeft: 10 }}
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
      {open && <RunJobs repo={repo.path} run={run} />}
    </>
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

function RunJobs({ repo, run }: { repo: string; run: WorkflowRun }) {
  const remote = useHosting((s) => s.info[repo]?.remote ?? null)
  const [jobs, setJobs] = useState<WorkflowJob[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    try {
      setJobs(await window.integrations.workflowJobs(repo, remote, run.id))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [repo, remote, run.id])
  // reload when the run changes (a job finished, a re-run started), and keep up while it runs
  useEffect(() => void load(), [load, run.updatedAt, run.attempt])
  const active = run.status !== 'completed' || !!jobs?.some((j) => j.status !== 'completed')
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => document.visibilityState !== 'hidden' && void load(), FAST_POLL_MS)
    return () => clearInterval(id)
  }, [active, load])

  if (error) return <div className="lp-pr-msg error" style={{ paddingLeft: 40 }}>{error}</div>
  if (!jobs) return <div className="lp-empty" style={{ paddingLeft: 40 }}>Loading jobs…</div>
  if (jobs.length === 0) return <div className="lp-empty" style={{ paddingLeft: 40 }}>No jobs</div>
  return (
    <>
      {jobs.map((job) => {
        const state = jobState(job.status, job.conclusion)
        const took = duration(job.startedAt, job.completedAt)
        return (
          <div
            key={job.id}
            className="lp-row lp-job"
            role="treeitem"
            style={{ paddingLeft: 40 }}
            title={`${job.name}: ${statusText(job.status, job.conclusion)}${took ? ` in ${took}` : ''}\nClick to read the log`}
            onClick={() => useStore.getState().setModal({ kind: 'jobLog', jobId: job.id })}
            onContextMenu={(e) =>
              showContextMenu(e, [
                { label: 'Read log…', onClick: () => useStore.getState().setModal({ kind: 'jobLog', jobId: job.id }) },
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
      })}
    </>
  )
}
