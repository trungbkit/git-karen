import { describe, expect, it } from 'vitest'
import type { FileChange, WorkingStatus } from '@shared/types'
import { ancestorsOf, changesOutside, folderChildren, folderRows, inCone, minimalDirs } from './sparse'

describe('inCone', () => {
  const dirs = ['src/app', 'docs']
  it('keeps the chosen folders and everything below them', () => {
    expect(inCone('src/app/main.ts', dirs)).toBe(true)
    expect(inCone('src/app/deep/x/y.ts', dirs)).toBe(true)
    expect(inCone('docs/guide/a.md', dirs)).toBe(true)
  })
  it('keeps top-level files and the files of the folders leading to a chosen one', () => {
    expect(inCone('README.md', dirs)).toBe(true)
    expect(inCone('src/index.ts', dirs)).toBe(true)
  })
  it('leaves out other folders, including siblings with a common prefix', () => {
    expect(inCone('src/lib/a.ts', dirs)).toBe(false)
    expect(inCone('src/application/a.ts', dirs)).toBe(false)
    expect(inCone('test/a.ts', dirs)).toBe(false)
    expect(inCone('docs2/a.md', dirs)).toBe(false)
  })
  it('with no folder keeps only the top-level files', () => {
    expect(inCone('a.txt', [])).toBe(true)
    expect(inCone('a/b.txt', [])).toBe(false)
  })
})

describe('minimalDirs', () => {
  it('drops folders under a chosen parent and repeats', () => {
    expect(minimalDirs(['src/app', 'src', 'docs', 'src/lib/x', 'docs', 'srcx'])).toEqual(['docs', 'src', 'srcx'])
    expect(minimalDirs([])).toEqual([])
  })
})

describe('changesOutside', () => {
  const f = (path: string): FileChange => ({ path, status: 'modified' })
  const status = {
    staged: [f('src/lib/a.ts')],
    unstaged: [f('src/app/b.ts'), f('README.md'), f('src/lib/a.ts')],
    conflicted: [f('test/c.ts')]
  } as WorkingStatus
  it('lists the changed files the new folders leave out', () => {
    expect(changesOutside(status, ['src/app'])).toEqual(['src/lib/a.ts', 'test/c.ts'])
  })
  it('is empty when sparse checkout is turned off or nothing is known', () => {
    expect(changesOutside(status, null)).toEqual([])
    expect(changesOutside(null, ['x'])).toEqual([])
  })
})

describe('folder tree', () => {
  const children = folderChildren(['docs', 'src', 'src/app', 'src/app/ui', 'src/lib'])
  it('shows the top folders, and the children of expanded ones', () => {
    expect(folderRows(children, new Set()).map((r) => r.path)).toEqual(['docs', 'src'])
    const rows = folderRows(children, new Set(['src', 'src/app']))
    expect(rows.map((r) => [r.name, r.depth, r.hasChildren])).toEqual([
      ['docs', 0, false],
      ['src', 0, true],
      ['app', 1, true],
      ['ui', 2, false],
      ['lib', 1, false]
    ])
  })
  it('names the folders to expand to show one', () => {
    expect(ancestorsOf('a/b/c')).toEqual(['a', 'a/b'])
    expect(ancestorsOf('a')).toEqual([])
  })
})
