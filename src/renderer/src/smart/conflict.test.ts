import { describe, expect, it } from 'vitest'
import { merge3, renderMerge } from '../diff/merge3'
import { buildConflictPrompt, conflictKey, conflictMaxTokens, parseConflictResolutions, planBatches, resolvedText } from './conflict'

const L = (s: string) => s.split(' ')

describe('conflict prompt', () => {
  const chunks = merge3(L('a b c d'), L('a B1 c d'), L('a B2 c d'))
  const files = [
    { path: 'f.ts', chunks },
    { path: 'g.ts', chunks: merge3(L('x y'), L('X1 y'), L('X2 y')) }
  ]

  it('shows every conflict of every file with base, both sides and context', () => {
    const prompt = buildConflictPrompt({ files, operation: 'merge' })!
    expect(prompt).toContain('## File 1: `f.ts` (1 conflict)')
    expect(prompt).toContain('### File 1, conflict 1')
    expect(prompt).toContain('Lines before:\na')
    expect(prompt).toContain('BASE (common ancestor):\nb')
    expect(prompt).toContain('OURS:\nB1')
    expect(prompt).toContain('THEIRS:\nB2')
    expect(prompt).toContain('Lines after:\nc\nd')
    expect(prompt).toContain('## File 2: `g.ts`')
    expect(prompt).toContain('OURS:\nX1')
    expect(prompt).not.toContain('### File 1, conflict 2')
    expect(prompt).toContain('<resolution file="1" conflict="1">')
  })

  it('names the files resolved in other requests', () => {
    expect(buildConflictPrompt({ files: files.slice(0, 1), others: ['g.ts'] })).toContain('also conflicts in `g.ts`')
  })

  it('explains the sides of a rebase', () => {
    expect(buildConflictPrompt({ files, operation: 'rebase' })).toContain('commit being replayed')
  })

  it('has nothing to ask without conflicts', () => {
    expect(buildConflictPrompt({ files: [{ path: 'f', chunks: merge3(L('a'), L('a'), L('b')) }] })).toBeNull()
  })

  it('sizes the reply to the conflicts', () => {
    expect(conflictMaxTokens(files)).toBe(1000)
    const big = merge3(['x'], ['y'.repeat(60000)], ['z'.repeat(60000)])
    expect(conflictMaxTokens([{ path: 'b', chunks: big }])).toBe(32000)
  })

  it('sends the files together unless they are too large for one reply', () => {
    const sized = (path: string, n: number) => ({ path, chunks: merge3(['b'], ['o'.repeat(n)], ['t']) })
    const a = sized('a', 10)
    const b = sized('b', 10)
    expect(planBatches([a, b]).batches).toEqual([[a, b]])
    const c = sized('c', 50)
    const huge = sized('huge', 500)
    const plan = planBatches([a, c, huge, b], 70)
    expect(plan.batches.map((x) => x.map((f) => f.path))).toEqual([['a', 'c'], ['b']])
    expect(plan.tooLarge).toEqual(['huge'])
  })
})

describe('parseConflictResolutions', () => {
  it('reads resolutions and notes by file and conflict', () => {
    const raw =
      'Sure.\n<note file="1" conflict="2">kept x</note>\n<resolution file="1" conflict="2">\n```ts\nx\n```\n</resolution>\n<resolution file="1" conflict="1">\nB1\nB2\n</resolution>\n<note file="1" conflict="1"> both </note>\n<resolution file="2" conflict="1">\ny\n</resolution>'
    expect(parseConflictResolutions(raw, [2, 1])).toEqual([
      { lines: [['B1', 'B2'], ['x']], notes: ['both', 'kept x'] },
      { lines: [['y']], notes: [null] }
    ])
  })

  it('treats an empty block as removing the lines, and rejects leftover markers and unknown ids', () => {
    const raw =
      '<resolution file="1" conflict="1">\n</resolution><resolution file="1" conflict="2">\n<<<<<<< HEAD\na\n</resolution><resolution file="1" conflict="9">\nz\n</resolution><resolution file="3" conflict="1">\nz\n</resolution>'
    expect(parseConflictResolutions(raw, [3])[0].lines).toEqual([[], null, null])
  })

  it('counts only finished blocks of a reply that is still arriving', () => {
    const raw = '<note file="1" conflict="1">ok</note>\n<resolution file="1" conflict="1">\nhalf'
    expect(parseConflictResolutions(raw, [1])).toEqual([{ lines: [null], notes: ['ok'] }])
  })

  it('renders over the chosen sides', () => {
    const chunks = merge3(L('a b c'), L('a B1 c'), L('a B2 c'))
    expect(renderMerge(chunks, [{ ours: true, theirs: false }], [['X', 'Y']])).toEqual(L('a X Y c'))
    expect(renderMerge(chunks, [{ ours: true, theirs: false }], [null])).toEqual(L('a B1 c'))
  })
})

describe('saving a resolution', () => {
  it('keys the content the AI saw', () => {
    const f = { base: 'a', ours: 'b', theirs: 'c' }
    expect(conflictKey(f)).toBe(conflictKey({ ...f }))
    expect(conflictKey(f)).not.toBe(conflictKey({ ...f, theirs: 'd' }))
    expect(conflictKey({ base: null, ours: 'ab', theirs: '' })).not.toBe(conflictKey({ base: null, ours: 'a', theirs: 'b' }))
  })

  it('writes the merged text with the final newline the file had', () => {
    const file = { path: 'f', base: 'a\nb\nc\n', ours: 'a\nB1\nc\n', theirs: 'a\nB2\nc\n', merged: '' }
    const chunks = merge3(L('a b c'), L('a B1 c'), L('a B2 c'))
    expect(resolvedText(file, chunks, [['X']])).toBe('a\nX\nc\n')
  })
})
