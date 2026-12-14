// Restoring the last session's tabs: every tab comes back at once, but only the focused repository is opened and
// read; the others wait until they are shown.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PREFERENCES } from '@shared/types'

vi.mock('./terminals', () => ({ closeRepoSessions: () => undefined }))

/** Git calls by kind, with the repo each ran in */
let calls: Record<string, string[]>
/** Repos git.open rejects (a folder that is gone) */
let missing: Set<string>

const record = (kind: string, repo: string) => (calls[kind] ??= []).push(repo)

function fakeGit() {
  const empty = { staged: [], unstaged: [], conflicted: [], headSha: 'c0' }
  return {
    open: async (path: string) => {
      record('open', path)
      if (missing.has(path)) throw new Error(`Folder does not exist: ${path}`)
      return { name: path.slice(1), path, gitDir: `${path}/.git`, isBare: false }
    },
    watch: async (repo: string) => record('watch', repo),
    unwatch: async (repo: string) => record('unwatch', repo),
    status: async (repo: string) => (record('status', repo), empty),
    refs: async () => [],
    stashes: async () => [],
    remotes: async () => [],
    submodules: async () => [],
    worktrees: async () => [],
    log: async (repo: string) => (record('log', repo), [])
  }
}

async function restore(openTabs: string[], activeTab: string | null) {
  vi.resetModules()
  ;(globalThis as { window?: unknown }).window = {
    git: fakeGit(),
    app: {
      platform: 'darwin',
      getState: async () => ({ recent: [], openTabs, activeTab, preferences: DEFAULT_PREFERENCES, workspaces: [] }),
      setOpenTabs: async () => undefined,
      onRepoChanged: () => () => undefined,
      onWatchFailed: () => () => undefined
    }
  }
  const { useStore } = await import('./store')
  await useStore.getState().init()
  await settle()
  return useStore
}

const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  calls = {}
  missing = new Set()
})

describe('restoring tabs', () => {
  it('opens every tab but reads only the focused one', async () => {
    const store = await restore(['/a', '/b', '/c'], '/b')
    const s = store.getState()
    expect(s.tabs).toEqual(['/a', '/b', '/c'])
    expect(s.activeTab).toBe('/b')
    expect(calls.open).toEqual(['/b'])
    expect(calls.watch).toEqual(['/b'])
    expect(calls.log).toEqual(['/b'])
    expect(s.repos['/a'].pending).toBe(true)
    expect(s.repos['/c'].pending).toBe(true)
    expect(s.repos['/b'].pending).toBe(false)
    expect(s.repos['/b'].info?.name).toBe('b')
    expect(s.repos['/b'].loading).toBe(false)
  })

  it('focuses the last tab when the saved focus is not among them', async () => {
    const store = await restore(['/a', '/b'], null)
    expect(store.getState().activeTab).toBe('/b')
    expect(calls.open).toEqual(['/b'])
  })

  it('reads a tab the first time it is shown, and only then', async () => {
    const store = await restore(['/a', '/b'], '/b')
    store.getState().setActiveTab('/a')
    await settle()
    expect(calls.open).toEqual(['/b', '/a'])
    expect(calls.watch).toEqual(['/b', '/a'])
    expect(store.getState().repos['/a'].pending).toBe(false)
    store.getState().setActiveTab('/b')
    store.getState().setActiveTab('/a')
    await settle()
    expect(calls.open).toEqual(['/b', '/a'])
    expect(calls.log).toEqual(['/b', '/a'])
  })

  it('leaves a tab not shown yet alone on refresh and close', async () => {
    const store = await restore(['/a', '/b'], '/b')
    await store.getState().refresh('/a', { log: true })
    await store.getState().loadMoreCommits('/a')
    expect(calls.status).toEqual(['/b'])
    expect(calls.log).toEqual(['/b'])
    store.getState().closeTab('/a')
    expect(calls.unwatch).toBeUndefined()
  })

  it('loads a restored tab when its path is opened again', async () => {
    const store = await restore(['/a', '/b'], '/b')
    await store.getState().openRepo('/a')
    await settle()
    expect(store.getState().activeTab).toBe('/a')
    expect(calls.log).toEqual(['/b', '/a'])
  })

  it('keeps a tab whose folder is gone, with the error', async () => {
    missing.add('/a')
    const store = await restore(['/a', '/b'], '/b')
    store.getState().setActiveTab('/a')
    await settle()
    const tab = store.getState().repos['/a']
    expect(store.getState().tabs).toContain('/a')
    expect(tab.pending).toBe(false)
    expect(tab.loading).toBe(false)
    expect(tab.error).toMatch(/does not exist/)
    expect(calls.watch).toEqual(['/b'])
  })
})
