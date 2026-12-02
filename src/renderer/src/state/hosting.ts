// Renderer-side cache for the hosting integration: where each repo is hosted, CI status of the commits on screen,
// the open pull requests and the recent Actions runs. The backend caches CI too and owns the tokens; this store only
// holds what the UI shows.
//
// Keeping CI current: a commit becomes "hot" for a while when a remote branch moves to it (a push from here, the
// terminal or anyone else, seen by a fetch) or when one of its runs changes. Hot commits are asked again whatever the
// backend cached (no checks yet, or a result a re-run will replace), and while anything is hot or running CI is polled
// every 20 seconds instead of on the auto-fetch cadence.
import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import type { CiStatus, PullRequestList, RepoHosting, WorkflowRun } from '@shared/integrations'
import type { Ref } from '@shared/types'
import { useStore } from './store'
import { compileRules, type CompiledRule } from '../util/issueLinks'

export interface PrState {
  list: PullRequestList | null
  error: string | null
  loading: boolean
  /** When the list was last loaded (ms) */
  at: number
}

export interface RunsState {
  list: WorkflowRun[] | null
  /** The branch the list was loaded for; null for all branches */
  branch: string | null
  error: string | null
  loading: boolean
  /** When the list was last loaded (ms) */
  at: number
}

/** How long a commit stays hot after a branch moved to it or one of its runs changed */
export const HOT_MS = 10 * 60_000
/** How often CI and runs are asked while something is hot or running */
export const FAST_POLL_MS = 20_000

interface HostingState {
  /** Absent = not loaded, null = not on a recognized provider */
  info: Record<string, RepoHosting | null>
  /** Remotes (and account generation) the info was loaded for */
  infoKey: Record<string, string>
  ci: Record<string, Record<string, CiStatus>>
  prs: Record<string, PrState>
  /** repo → sha → when it became hot (ms) */
  hot: Record<string, Record<string, number>>
  runs: Record<string, RunsState>
  /** Bumped when tokens or hosts change, so everything reloads */
  generation: number
  loadInfo(repo: string, key: string): Promise<RepoHosting | null>
  loadPrs(repo: string): Promise<void>
  /** Poll CI of `shas` and of every hot commit */
  pollCi(repo: string, shas: string[], maxAgeSecs: number): Promise<void>
  markHot(repo: string, shas: string[]): void
  /** Commits still hot (expired ones are dropped) */
  hotShas(repo: string): string[]
  loadRuns(repo: string, branch: string | null): Promise<void>
  invalidate(): void
}

const inflightInfo = new Map<string, Promise<RepoHosting | null>>()
const inflightPrs = new Set<string>()
const inflightCi = new Set<string>()
/** Polls asked for while one was running: run once more when it ends, so a push isn't missed */
const queuedCi = new Map<string, { shas: string[]; maxAgeSecs: number }>()
const inflightRuns = new Set<string>()

const isActive = (r: WorkflowRun) => r.status !== 'completed'

export const useHosting = create<HostingState>((set, get) => ({
  info: {},
  infoKey: {},
  ci: {},
  prs: {},
  hot: {},
  runs: {},
  generation: 0,

  loadInfo(repo, key) {
    const id = `${repo}\n${key}`
    const pending = inflightInfo.get(id)
    if (pending) return pending
    const p = window.integrations
      .repoInfo(repo)
      .catch(() => null)
      .then((info) => {
        set((s) => ({ info: { ...s.info, [repo]: info }, infoKey: { ...s.infoKey, [repo]: key } }))
        return info
      })
      .finally(() => inflightInfo.delete(id))
    inflightInfo.set(id, p)
    return p
  },

  async loadPrs(repo) {
    const info = get().info[repo]
    if (!info?.connected || inflightPrs.has(repo)) return
    inflightPrs.add(repo)
    const prev = get().prs[repo]
    set((s) => ({ prs: { ...s.prs, [repo]: { list: prev?.list ?? null, error: null, loading: true, at: prev?.at ?? 0 } } }))
    try {
      const list = await window.integrations.pullRequests(repo, info.remote)
      set((s) => ({ prs: { ...s.prs, [repo]: { list, error: null, loading: false, at: Date.now() } } }))
    } catch (e) {
      set((s) => ({ prs: { ...s.prs, [repo]: { list: prev?.list ?? null, error: (e as Error).message, loading: false, at: Date.now() } } }))
    } finally {
      inflightPrs.delete(repo)
    }
  },

  async pollCi(repo, shas, maxAgeSecs) {
    const info = get().info[repo]
    if (!info?.connected || !info.apiSupported) return
    if (inflightCi.has(repo)) {
      const q = queuedCi.get(repo)
      queuedCi.set(repo, { shas: [...new Set([...(q?.shas ?? []), ...shas])], maxAgeSecs: Math.min(q?.maxAgeSecs ?? maxAgeSecs, maxAgeSecs) })
      return
    }
    const hot = get().hotShas(repo)
    const all = [...new Set([...hot, ...shas])]
    if (all.length === 0) return
    inflightCi.add(repo)
    try {
      const res = await window.integrations.ciStatuses(repo, info.remote, all, Math.round(maxAgeSecs), hot)
      const known = get().ci[repo] ?? {}
      const changed = Object.entries(res).filter(([sha, st]) => JSON.stringify(known[sha]) !== JSON.stringify(st))
      if (changed.length) set((s) => ({ ci: { ...s.ci, [repo]: { ...s.ci[repo], ...Object.fromEntries(changed) } } }))
    } catch {
      // background polling stays quiet; the PR list reports connection problems
    } finally {
      inflightCi.delete(repo)
      const q = queuedCi.get(repo)
      queuedCi.delete(repo)
      if (q) void get().pollCi(repo, q.shas, q.maxAgeSecs)
    }
  },

  markHot(repo, shas) {
    if (shas.length === 0) return
    const now = Date.now()
    set((s) => ({ hot: { ...s.hot, [repo]: { ...s.hot[repo], ...Object.fromEntries(shas.map((sha) => [sha.toLowerCase(), now])) } } }))
  },

  hotShas(repo) {
    const hot = get().hot[repo]
    if (!hot) return []
    const now = Date.now()
    const live = Object.entries(hot).filter(([, at]) => now - at < HOT_MS)
    if (live.length !== Object.keys(hot).length) set((s) => ({ hot: { ...s.hot, [repo]: Object.fromEntries(live) } }))
    return live.map(([sha]) => sha)
  },

  async loadRuns(repo, branch) {
    const info = get().info[repo]
    if (!info?.connected || info.kind !== 'github' || inflightRuns.has(repo)) return
    inflightRuns.add(repo)
    const prev = get().runs[repo]
    const same = prev?.branch === branch
    const keep = same ? (prev?.list ?? null) : null
    set((s) => ({ runs: { ...s.runs, [repo]: { list: keep, branch, error: null, loading: true, at: same ? (prev?.at ?? 0) : 0 } } }))
    try {
      const list = await window.integrations.workflowRuns(repo, info.remote, branch)
      set((s) => ({ runs: { ...s.runs, [repo]: { list, branch, error: null, loading: false, at: Date.now() } } }))
      // runs that started, finished or were re-run since the last look: their commits' badges in the graph follow
      const before = new Map((keep ?? []).map((r) => [r.id, r.updatedAt]))
      const now = Date.now()
      const changed = list.filter((r) =>
        keep ? before.get(r.id) !== r.updatedAt : isActive(r) || now - Date.parse(r.updatedAt) < HOT_MS
      )
      const shas = [...new Set(changed.map((r) => r.sha))]
      if (shas.length) {
        get().markHot(repo, shas)
        void get().pollCi(repo, [], 15)
      }
    } catch (e) {
      set((s) => ({ runs: { ...s.runs, [repo]: { list: keep, branch, error: (e as Error).message, loading: false, at: Date.now() } } }))
    } finally {
      inflightRuns.delete(repo)
    }
  },

  invalidate() {
    set((s) => ({ info: {}, infoKey: {}, ci: {}, prs: {}, hot: {}, runs: {}, generation: s.generation + 1 }))
  }
}))

/** Tips of the remote branches, as a stable key that changes when one moves. */
function remoteTips(refs: Ref[] | undefined): string {
  if (!refs) return ''
  return refs
    .filter((r) => r.type === 'remote' && !r.name.endsWith('/HEAD'))
    .map((r) => `${r.sha}@${r.date ?? 0}`)
    .sort()
    .join(',')
}

/**
 * Commits a remote branch moved to become hot: a push from the app or the terminal, or someone's push brought by a
 * fetch. On first sight only those committed in the last few minutes count (the app was opened right after a push).
 */
function useHotRemoteTips(repo: string, enabled: boolean, onHot: () => void) {
  const tips = useStore((s) => remoteTips(s.repos[repo]?.refs))
  const seen = useRef<{ repo: string; shas: Set<string> } | null>(null)
  const notify = useRef(onHot)
  notify.current = onHot
  useEffect(() => {
    if (!enabled) return
    const entries = tips ? tips.split(',').map((t) => t.split('@')) : []
    const shas = new Set(entries.map(([sha]) => sha))
    const prev = seen.current?.repo === repo ? seen.current.shas : null
    seen.current = { repo, shas }
    const now = Date.now()
    const fresh = prev ? [...shas].filter((s) => !prev.has(s)) : entries.filter(([, date]) => now - Number(date) < HOT_MS).map(([sha]) => sha)
    if (fresh.length === 0) return
    useHosting.getState().markHot(repo, fresh)
    notify.current()
  }, [repo, tips, enabled])
}

/** Where the repo is hosted (loaded on first use and whenever its remotes or the accounts change). */
export function useRepoHosting(repo: string): RepoHosting | null | undefined {
  const remotes = useStore((s) => s.repos[repo]?.remotes)
  const generation = useHosting((s) => s.generation)
  const info = useHosting((s) => s.info[repo])
  const loadedKey = useHosting((s) => s.infoKey[repo])
  const key = `${generation}|${(remotes ?? []).map((r) => `${r.name}=${r.fetchUrl}`).join('|')}`
  useEffect(() => {
    if (remotes && loadedKey !== key) void useHosting.getState().loadInfo(repo, key)
  }, [repo, key, loadedKey, remotes])
  return loadedKey === key ? info : undefined
}

const rulesCache = new Map<string, { config: unknown; info: unknown; rules: CompiledRule[] }>()

/** Compiled issue link rules for a repo, shared by every row that renders a message. */
export function useIssueRules(repo: string): CompiledRule[] {
  const config = useStore((s) => s.prefs.issueLinks?.[repo])
  const info = useRepoHosting(repo)
  const cached = rulesCache.get(repo)
  if (cached && cached.config === config && cached.info === info) return cached.rules
  const rules = compileRules(config, info ? { kind: info.kind, webUrl: info.webUrl, issueUrl: info.issueUrl } : null)
  rulesCache.set(repo, { config, info, rules })
  return rules
}

/** Seconds a CI result may be reused for: the auto-fetch interval, or an hour when auto-fetch is off. */
const ciMaxAge = (minutes: number) => (minutes > 0 ? minutes * 60 : 3600)

/**
 * Keep the CI status of the commits on screen (and of hot commits) current: load what is missing shortly after
 * scrolling stops; refresh every 20 seconds while a commit is hot or a check on screen is running, otherwise on the
 * auto-fetch cadence; and when the window comes back. Only for repos with a connected token.
 */
export function useCiPolling(repo: string, visibleShas: string[]) {
  const info = useRepoHosting(repo)
  const minutes = useStore((s) => s.prefs.autoFetchMinutes)
  const shas = useRef(visibleShas)
  shas.current = visibleShas
  const enabled = !!info?.connected && info.apiSupported
  const key = visibleShas.join(',')
  const last = useRef(0)
  const poll = (maxAgeSecs: number) => {
    last.current = Date.now()
    void useHosting.getState().pollCi(repo, shas.current, maxAgeSecs)
  }
  const pollRef = useRef(poll)
  pollRef.current = poll
  useHotRemoteTips(repo, enabled, () => pollRef.current(15))
  useEffect(() => {
    if (!enabled) return
    const t = setTimeout(() => pollRef.current(ciMaxAge(minutes)), 400)
    return () => clearTimeout(t)
  }, [repo, key, enabled, minutes])
  useEffect(() => {
    if (!enabled) return
    const busy = () => {
      const st = useHosting.getState()
      const ci = st.ci[repo] ?? {}
      return st.hotShas(repo).length > 0 || shas.current.some((s) => ci[s]?.state === 'pending')
    }
    // a little under the interval, so results from the previous tick count as stale
    const due = () => minutes > 0 && Date.now() - last.current >= minutes * 60_000 - 1000
    const tick = () => {
      if (document.visibilityState === 'hidden') return
      if (busy()) pollRef.current(15)
      else if (due()) pollRef.current(Math.max(30, minutes * 60 - 5))
    }
    const id = setInterval(tick, FAST_POLL_MS)
    const onVisible = () => document.visibilityState === 'visible' && tick()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [repo, enabled, minutes])
}

/**
 * The recent Actions runs of a GitHub repo while the list is shown: loaded on show, then refreshed every 20 seconds
 * while a run is active or a commit is hot (a push lands its runs within seconds), otherwise on the auto-fetch cadence.
 */
export function useWorkflowRuns(repo: string, active: boolean, branch: string | null): RunsState | undefined {
  const info = useRepoHosting(repo)
  const minutes = useStore((s) => s.prefs.autoFetchMinutes)
  const state = useHosting((s) => s.runs[repo])
  const enabled = active && !!info?.connected && info.kind === 'github'
  const running = !!state?.list?.some(isActive)
  useHotRemoteTips(repo, enabled, () => void useHosting.getState().loadRuns(repo, branch))
  useEffect(() => {
    if (!enabled) return
    const st = useHosting.getState().runs[repo]
    if (!st || st.branch !== branch || Date.now() - st.at > 15_000) void useHosting.getState().loadRuns(repo, branch)
    let last = Date.now()
    const tick = () => {
      if (document.visibilityState === 'hidden') return
      const fast = running || useHosting.getState().hotShas(repo).length > 0
      const due = minutes > 0 && Date.now() - last >= Math.max(1, minutes) * 60_000 - 1000
      if (!fast && !due) return
      last = Date.now()
      void useHosting.getState().loadRuns(repo, branch)
    }
    const id = setInterval(tick, FAST_POLL_MS)
    const onVisible = () => document.visibilityState === 'visible' && tick()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [repo, enabled, branch, running, minutes])
  return state
}

/** Load the PR list when shown, then refresh it on the auto-fetch cadence (at most every 2 minutes). */
export function usePullRequests(repo: string, active: boolean): PrState | undefined {
  const info = useRepoHosting(repo)
  const minutes = useStore((s) => s.prefs.autoFetchMinutes)
  const state = useHosting((s) => s.prs[repo])
  const connected = !!info?.connected
  useEffect(() => {
    if (!active || !connected) return
    const st = useHosting.getState().prs[repo]
    if (!st || Date.now() - st.at > 60_000) void useHosting.getState().loadPrs(repo)
    if (minutes <= 0) return
    const id = setInterval(() => {
      if (document.visibilityState !== 'hidden') void useHosting.getState().loadPrs(repo)
    }, Math.max(2, minutes) * 60_000)
    return () => clearInterval(id)
  }, [repo, active, connected, minutes])
  return state
}
