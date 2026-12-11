// Sparse checkout in cone mode, as git applies it: the folders chosen with everything below them, plus the files
// directly inside the top folder and inside every folder on the way down to a chosen one. Pure.
import type { WorkingStatus } from '@shared/types'

const parentOf = (path: string) => {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

/** Whether `dir` is `folder` or below it. */
export const within = (dir: string, folder: string) => dir === folder || dir.startsWith(`${folder}/`)

/** Whether a cone-mode sparse checkout of `dirs` writes the file at `path` to the work tree. */
export function inCone(path: string, dirs: string[]): boolean {
  const parent = parentOf(path)
  // files of the top folder and of the folders leading to a chosen one
  if (parent === '' || dirs.some((d) => within(d, parent))) return true
  return dirs.some((d) => within(path, d))
}

/** The chosen folders without those already covered by a chosen parent, sorted. */
export function minimalDirs(dirs: string[]): string[] {
  const sorted = [...new Set(dirs)].sort()
  return sorted.filter((d) => !sorted.some((o) => o !== d && within(d, o)))
}

/**
 * Files with uncommitted changes (staged, unstaged, untracked or conflicted) that a sparse checkout of `dirs` would
 * take out of the work tree. Git leaves them in place rather than lose the changes. Null `dirs`: sparse checkout
 * off, nothing is taken out.
 */
export function changesOutside(status: WorkingStatus | null, dirs: string[] | null): string[] {
  if (!status || !dirs) return []
  const paths = new Set([...status.staged, ...status.unstaged, ...status.conflicted].map((f) => f.path))
  return [...paths].filter((p) => !inCone(p, dirs)).sort()
}

export interface FolderRow {
  path: string
  name: string
  depth: number
  hasChildren: boolean
}

/** Child folders by parent ('' for the top), from a sorted list of every folder. */
export function folderChildren(folders: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const f of folders) {
    const p = parentOf(f)
    const list = out.get(p)
    if (list) list.push(f)
    else out.set(p, [f])
  }
  return out
}

/** The rows of the folder tree: the top folders, and the children of each expanded one, depth first. */
export function folderRows(children: Map<string, string[]>, expanded: Set<string>): FolderRow[] {
  const rows: FolderRow[] = []
  const walk = (parent: string, depth: number) => {
    for (const path of children.get(parent) ?? []) {
      const hasChildren = children.has(path)
      rows.push({ path, name: path.slice(parent ? parent.length + 1 : 0), depth, hasChildren })
      if (hasChildren && expanded.has(path)) walk(path, depth + 1)
    }
  }
  walk('', 0)
  return rows
}

/** The folders leading down to `path` (not `path` itself), top first: those to expand to show it. */
export function ancestorsOf(path: string): string[] {
  const parts = path.split('/')
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
}
