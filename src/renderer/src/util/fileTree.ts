// The file explorer's tree: built from the flat, sorted list `git ls-files` gives, flattened into the rows shown.
import type { FileChange, FileDiff } from '@shared/types'

export interface FileTreeNode {
  /** Shown name; a chain of folders with nothing else in them is one node, e.g. "src/main/java" */
  name: string
  /** Full path from the repository root ('' for the root) */
  path: string
  dir: boolean
  children: FileTreeNode[]
  /** A submodule's folder (listed by git as one entry) */
  submodule?: boolean
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Folders first, then by name, numbers in natural order (file2 before file10). */
function compareNodes(a: FileTreeNode, b: FileTreeNode): number {
  return Number(b.dir) - Number(a.dir) || collator.compare(a.name, b.name)
}

/** The tree of `paths` ('/'-separated). Paths in `submodules` are shown as folders that cannot be opened. */
export function buildFileTree(paths: readonly string[], submodules: ReadonlySet<string> = new Set()): FileTreeNode {
  const root: FileTreeNode = { name: '', path: '', dir: true, children: [] }
  const dirs = new Map<string, FileTreeNode>([['', root]])
  const dirFor = (path: string): FileTreeNode => {
    let node = dirs.get(path)
    if (node) return node
    const slash = path.lastIndexOf('/')
    const parent = dirFor(slash < 0 ? '' : path.slice(0, slash))
    node = { name: path.slice(slash + 1), path, dir: true, children: [] }
    parent.children.push(node)
    dirs.set(path, node)
    return node
  }
  for (const path of paths) {
    const slash = path.lastIndexOf('/')
    const parent = dirFor(slash < 0 ? '' : path.slice(0, slash))
    const sub = submodules.has(path)
    parent.children.push({ name: path.slice(slash + 1), path, dir: sub, children: [], submodule: sub || undefined })
  }
  const finish = (node: FileTreeNode): FileTreeNode => {
    node.children = node.children.map(finish).sort(compareNodes)
    // a folder whose only content is one folder: show both as one row
    if (node.path && node.dir && !node.submodule && node.children.length === 1) {
      const only = node.children[0]
      if (only.dir && !only.submodule) return { ...only, name: `${node.name}/${only.name}` }
    }
    return node
  }
  return finish(root)
}

export interface TreeRow {
  node: FileTreeNode
  depth: number
  /** Folders only */
  expanded?: boolean
}

/** The rows shown: every child of an expanded folder, depth first. */
export function flattenTree(root: FileTreeNode, expanded: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = []
  const walk = (node: FileTreeNode, depth: number) => {
    for (const child of node.children) {
      if (!child.dir || child.submodule) {
        rows.push({ node: child, depth })
        continue
      }
      const open = expanded.has(child.path)
      rows.push({ node: child, depth, expanded: open })
      if (open) walk(child, depth + 1)
    }
  }
  walk(root, 0)
  return rows
}

/** Every folder above `path`: 'a/b/c.ts' gives ['a', 'a/b']. */
export function ancestorDirs(path: string): string[] {
  const parts = path.split('/')
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
}

/** How a working-copy file differs from HEAD, for the explorer's markers (untracked counts as added). */
export type ChangeKind = 'modified' | 'added' | 'deleted' | 'conflicted' | 'renamed'

/** Per path, the change shown for it, and the folders that hold changed files. Conflicts win over other changes. */
export function changeIndex(changes: { staged: FileChange[]; unstaged: FileChange[]; conflicted: FileChange[] } | null): {
  files: Map<string, ChangeKind>
  dirs: Set<string>
} {
  const files = new Map<string, ChangeKind>()
  const kind = (f: FileChange): ChangeKind =>
    f.status === 'added' || f.status === 'untracked'
      ? 'added'
      : f.status === 'deleted'
        ? 'deleted'
        : f.status === 'renamed' || f.status === 'copied'
          ? 'renamed'
          : f.status === 'conflicted'
            ? 'conflicted'
            : 'modified'
  // staged first so an unstaged edit of a staged new file stays "added"
  for (const f of changes?.staged ?? []) files.set(f.path, kind(f))
  for (const f of changes?.unstaged ?? []) if (!files.has(f.path)) files.set(f.path, kind(f))
  for (const f of changes?.conflicted ?? []) files.set(f.path, 'conflicted')
  const dirs = new Set<string>()
  for (const path of files.keys()) for (const dir of ancestorDirs(path)) dirs.add(dir)
  return { files, dirs }
}

/** A gutter marker on a line of the file: added, changed, or lines deleted just above it. */
export type LineMark = 'add' | 'mod' | 'del'

/**
 * Gutter markers for the new side of a diff, by 1-based line number: lines a change only added, lines that
 * replaced removed ones, and the line below lines that were only removed (the last line when they were at the end).
 */
export function lineMarks(diff: FileDiff | null | undefined): Map<number, LineMark> {
  const marks = new Map<number, LineMark>()
  if (!diff || diff.binary) return marks
  for (const hunk of diff.hunks) {
    let dels = 0
    let adds: number[] = []
    let next = hunk.newStart
    const flush = () => {
      if (adds.length) for (const n of adds) marks.set(n, dels ? 'mod' : 'add')
      else if (dels) marks.set(Math.max(1, next), marks.get(Math.max(1, next)) ?? 'del')
      dels = 0
      adds = []
    }
    for (const line of hunk.lines) {
      if (line.type === 'del') {
        if (adds.length) flush()
        dels++
      } else if (line.type === 'add') {
        adds.push(line.newLine ?? next)
        next = (line.newLine ?? next) + 1
      } else if (line.type === 'context') {
        flush()
        next = (line.newLine ?? next) + 1
      }
    }
    flush()
  }
  return marks
}
