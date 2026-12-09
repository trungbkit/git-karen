import { describe, expect, it } from 'vitest'
import type { DiffLine, FileDiff } from '@shared/types'
import { ancestorDirs, buildFileTree, changeIndex, flattenTree, lineMarks } from './fileTree'

const names = (rows: { node: { name: string }; depth: number }[]) => rows.map((r) => `${'  '.repeat(r.depth)}${r.node.name}`)

describe('buildFileTree', () => {
  const paths = ['README.md', 'src/app/main.ts', 'src/app/util/a.ts', 'src/index.ts', 'docs/guide/intro.md', 'file10.txt', 'file2.txt', 'vendor/lib']

  it('puts folders first and sorts names naturally', () => {
    const root = buildFileTree(paths, new Set(['vendor/lib']))
    expect(root.children.map((c) => c.name)).toEqual(['docs/guide', 'src', 'vendor', 'file2.txt', 'file10.txt', 'README.md'])
  })

  it('joins chains of single folders into one row', () => {
    const root = buildFileTree(paths)
    const docs = root.children.find((c) => c.name === 'docs/guide')!
    expect(docs.path).toBe('docs/guide')
    expect(docs.children.map((c) => c.path)).toEqual(['docs/guide/intro.md'])
  })

  it('shows submodules as folders without contents', () => {
    const root = buildFileTree(paths, new Set(['vendor/lib']))
    const vendor = root.children.find((c) => c.name === 'vendor')!
    // a submodule is never merged into its parent folder
    expect(vendor.children).toMatchObject([{ name: 'lib', dir: true, submodule: true, children: [] }])
  })

  it('flattens only expanded folders', () => {
    const root = buildFileTree(paths)
    expect(names(flattenTree(root, new Set()))).toEqual(['docs/guide', 'src', 'vendor', 'file2.txt', 'file10.txt', 'README.md'])
    expect(names(flattenTree(root, new Set(['src', 'src/app'])))).toEqual([
      'docs/guide',
      'src',
      '  app',
      '    util',
      '    main.ts',
      '  index.ts',
      'vendor',
      'file2.txt',
      'file10.txt',
      'README.md'
    ])
  })
})

describe('ancestorDirs', () => {
  it('lists every folder above a path', () => {
    expect(ancestorDirs('a/b/c.ts')).toEqual(['a', 'a/b'])
    expect(ancestorDirs('top.ts')).toEqual([])
  })
})

describe('changeIndex', () => {
  it('maps statuses and marks the folders holding changes', () => {
    const { files, dirs } = changeIndex({
      staged: [{ path: 'src/new.ts', status: 'added' }],
      unstaged: [
        { path: 'src/new.ts', status: 'modified' },
        { path: 'lib/x/y.ts', status: 'modified' },
        { path: 'notes.md', status: 'untracked' }
      ],
      conflicted: [{ path: 'src/c.ts', status: 'conflicted' }]
    })
    expect(Object.fromEntries(files)).toEqual({ 'src/new.ts': 'added', 'lib/x/y.ts': 'modified', 'notes.md': 'added', 'src/c.ts': 'conflicted' })
    expect([...dirs].sort()).toEqual(['lib', 'lib/x', 'src'])
  })
})

describe('lineMarks', () => {
  const diff = (newStart: number, lines: DiffLine[]): FileDiff => ({
    path: 'f',
    binary: false,
    headerLines: [],
    hunks: [{ header: '', oldStart: newStart, oldLines: 0, newStart, newLines: 0, lines }]
  })
  const ctx = (n: number): DiffLine => ({ type: 'context', content: '', oldLine: n, newLine: n })
  const add = (n: number): DiffLine => ({ type: 'add', content: '', newLine: n })
  const del = (n: number): DiffLine => ({ type: 'del', content: '', oldLine: n })

  it('tells added, replaced and removed lines apart', () => {
    const marks = lineMarks(diff(1, [ctx(1), add(2), add(3), ctx(4), del(5), add(5), ctx(6), del(7), del(8), ctx(7)]))
    expect(Object.fromEntries(marks)).toEqual({ 2: 'add', 3: 'add', 5: 'mod', 7: 'del' })
  })

  it('marks the line after lines removed at the end', () => {
    expect(Object.fromEntries(lineMarks(diff(3, [ctx(3), del(4)])))).toEqual({ 4: 'del' })
  })

  it('has nothing for binary or missing diffs', () => {
    expect(lineMarks(null).size).toBe(0)
    expect(lineMarks({ ...diff(1, [add(1)]), binary: true }).size).toBe(0)
  })
})
