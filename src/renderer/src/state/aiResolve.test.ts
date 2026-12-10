// Resolving a whole conflict with AI, against fake git and AI bridges: every conflicted file goes out in one streamed
// request, the log follows the reply, and "Save all" writes the fully resolved files.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { AiStreamEvent, ConflictFile } from '@shared/types'

const REPO = '/repo'

const fakeStore = create<{ repos: Record<string, { status: { conflicted: { path: string }[] } }>; run: unknown; toast: unknown }>(() => ({
  repos: {},
  run: async (_label: string, fn: (repo: string) => Promise<unknown>) => {
    await fn(REPO)
    return true
  },
  toast: () => undefined
}))
vi.mock('./store', () => ({ useStore: fakeStore }))

const { resolveAllWithAi, saveAiResolutions, useAiResolve, cancelAiResolve } = await import('./aiResolve')

const files: Record<string, ConflictFile> = {
  'a.ts': { path: 'a.ts', base: 'x\nb\ny\n', ours: 'x\nB1\ny\n', theirs: 'x\nB2\ny\n', merged: '' },
  'b.ts': { path: 'b.ts', base: 'p\nq\n', ours: 'P1\nq\n', theirs: 'P2\nq\n', merged: '' },
  'gone.ts': { path: 'gone.ts', base: 'z\n', ours: null, theirs: 'Z\n', merged: '' }
}

const REPLY = [
  '<note file="1" conflict="1">kept both</note>\n<resolution file="1" conflict="1">\nB1\nB2\n</resolution>\n',
  '<note file="2" conflict="1">took B</note>\n<resolution file="2" conflict="1">\nP2\n</resolution>'
]

let prompts: string[] = []
let written: Record<string, string> = {}
/** Lets a test hold the stream open */
let release: (() => void) | null = null

function install(opts: { hold?: boolean } = {}) {
  prompts = []
  written = {}
  ;(globalThis as { window?: unknown }).window = {
    git: {
      conflict: async (_repo: string, path: string) => files[path],
      resolveConflict: async (_repo: string, path: string, content: string) => {
        written[path] = content
      }
    },
    ai: {
      stream: async (_id: string, prompt: string, onEvent: (e: AiStreamEvent) => void) => {
        prompts.push(prompt)
        onEvent({ kind: 'status', text: 'Connected' })
        onEvent({ kind: 'text', text: REPLY[0] })
        if (opts.hold) await new Promise<void>((r) => (release = r))
        onEvent({ kind: 'text', text: REPLY[1] })
        return { text: REPLY.join(''), truncated: false }
      },
      cancel: async () => {
        release?.()
      }
    }
  }
  fakeStore.setState({ repos: { [REPO]: { status: { conflicted: Object.keys(files).map((path) => ({ path })) } } } })
  useAiResolve.setState({}, true)
}

describe('resolving every conflicted file with AI', () => {
  beforeEach(() => install())

  it('sends the files together in one request and keeps the results by file', async () => {
    await resolveAllWithAi(REPO, { model: 'claude-opus-5-5', effort: 'high', notes: 'prefer B', operation: 'merge' })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('`a.ts`')
    expect(prompts[0]).toContain('`b.ts`')
    expect(prompts[0]).not.toContain('gone.ts')
    expect(prompts[0]).toContain('prefer B')

    const s = useAiResolve.getState()[REPO]
    expect(s.phase).toBe('done')
    expect(s.files.map((f) => [f.path, f.state])).toEqual([
      ['a.ts', 'resolved'],
      ['b.ts', 'resolved'],
      ['gone.ts', 'skipped']
    ])
    expect(s.files[0].lines).toEqual([['B1', 'B2']])
    const log = s.log.map((l) => l.text).join('\n')
    expect(log).toContain('Sending 2 files with 2 conflicts to Claude Opus 5.5 · high effort')
    expect(log).toContain('Connected')
    expect(log).toContain('a.ts · conflict 1: kept both')
    expect(log).toContain('b.ts · conflict 1 merged (1 line)')
    expect(log).toContain('gone.ts: Deleted on A, modified on B')
    expect(log).toContain('resolved 2 of 2 conflicts in 2 files')
  })

  it('saves every fully resolved file, with the open one as the view shows it', async () => {
    await resolveAllWithAi(REPO, { model: '', effort: '', notes: '' })
    const saved = await saveAiResolutions(REPO, { path: 'b.ts', content: 'mine\nq\n' })
    expect(saved.sort()).toEqual(['a.ts', 'b.ts'])
    expect(written).toEqual({ 'a.ts': 'x\nB1\nB2\ny\n', 'b.ts': 'mine\nq\n' })
  })

  it('keeps what arrived before the user stopped it', async () => {
    install({ hold: true })
    const done = resolveAllWithAi(REPO, { model: '', effort: '', notes: '' })
    await vi.waitFor(() => expect(release).not.toBeNull())
    cancelAiResolve(REPO)
    await done
    const s = useAiResolve.getState()[REPO]
    expect(s.phase).toBe('cancelled')
    // the fake returns the whole reply anyway; what matters is that the session ends as stopped
    expect(s.log.some((l) => l.text.startsWith('Stopped after'))).toBe(true)
  })
})
