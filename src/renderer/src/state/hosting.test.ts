// Keeping CI current through the hosting store, against a fake integrations bridge: hot commits are always asked
// again, runs that changed make their commits hot, and a poll asked for during another one isn't lost.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CiStatus, RepoHosting, WorkflowRun } from '@shared/integrations'

vi.mock('./terminals', () => ({ closeRepoSessions: () => undefined }))

const REPO = '/repo'
const sha = (c: string) => c.repeat(40)
const info: RepoHosting = {
  remote: 'origin', kind: 'github', label: 'GitHub', host: 'github.com', path: 'o/r', owner: 'o', name: 'r',
  webUrl: 'https://github.com/o/r', issueUrl: '', apiSupported: true, connected: true
}

let ciCalls: { shas: string[]; maxAge: number; hot: string[]; finish(): void }[] = []
let holdCi = false
let runs: WorkflowRun[] = []

function run(id: number, s: string, updatedAt: string, status = 'completed'): WorkflowRun {
  return {
    id, workflow: 'CI', title: 't', number: id, attempt: 1, event: 'push', status, conclusion: status === 'completed' ? 'success' : null,
    branch: 'main', sha: s, actor: null, url: '', createdAt: updatedAt, updatedAt, startedAt: null, pullRequests: []
  }
}

beforeEach(() => {
  ciCalls = []
  holdCi = false
  runs = []
  ;(globalThis as unknown as { window: unknown }).window = {
    integrations: {
      ciStatuses: (_repo: string, _remote: string, shas: string[], maxAge: number, hot: string[]) =>
        new Promise<Record<string, CiStatus>>((resolve) => {
          const call = { shas, maxAge, hot, finish: () => resolve({}) }
          ciCalls.push(call)
          if (!holdCi) call.finish()
        }),
      workflowRuns: async () => runs
    }
  }
})

async function fresh() {
  vi.resetModules()
  const { useHosting } = await import('./hosting')
  useHosting.setState({ info: { [REPO]: info }, hot: {}, runs: {}, ci: {} })
  return useHosting.getState
}

describe('hosting store: CI freshness', () => {
  it('asks for hot commits with every poll, even when they are not on screen', async () => {
    const get = await fresh()
    get().markHot(REPO, [sha('a')])
    await get().pollCi(REPO, [sha('b')], 60)
    expect(ciCalls[0].shas).toEqual([sha('a'), sha('b')])
    expect(ciCalls[0].hot).toEqual([sha('a')])
  })

  it('forgets hot commits after a while', async () => {
    const get = await fresh()
    get().markHot(REPO, [sha('a')])
    const at = Date.now() - 11 * 60_000
    get().hot[REPO][sha('a')] = at
    expect(get().hotShas(REPO)).toEqual([])
  })

  it('runs a poll asked for while another was in flight once that one ends', async () => {
    const get = await fresh()
    holdCi = true
    const first = get().pollCi(REPO, [sha('a')], 60)
    await get().pollCi(REPO, [sha('b')], 15)
    expect(ciCalls).toHaveLength(1)
    holdCi = false
    ciCalls[0].finish()
    await first
    await vi.waitFor(() => expect(ciCalls).toHaveLength(2))
    expect(ciCalls[1].shas).toEqual([sha('b')])
    expect(ciCalls[1].maxAge).toBe(15)
  })

  it('makes the commits of runs that changed hot and polls them', async () => {
    const get = await fresh()
    const old = new Date(Date.now() - 3600_000).toISOString()
    runs = [run(1, sha('a'), old), run(2, sha('b'), old)]
    await get().loadRuns(REPO, null)
    // first load: only active or recently updated runs count
    expect(get().hotShas(REPO)).toEqual([])
    runs = [run(3, sha('c'), new Date().toISOString(), 'queued'), run(1, sha('a'), new Date().toISOString()), run(2, sha('b'), old)]
    await get().loadRuns(REPO, null)
    expect(get().hotShas(REPO).sort()).toEqual([sha('a'), sha('c')])
    await vi.waitFor(() => expect(ciCalls.at(-1)?.hot.sort()).toEqual([sha('a'), sha('c')]))
  })
})
