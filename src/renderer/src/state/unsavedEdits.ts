// Unsaved edits in the file explorer's editor: views that would close the editor ask first.
import type { CenterView } from './store'

interface Guard {
  repo: string
  /** The views that keep the editor open (the same file in the explorer) */
  keeps(view: CenterView): boolean
  /** Ask whether to leave; true discards the edits */
  confirmLeave(): Promise<boolean>
}

let guard: Guard | null = null

export function setUnsavedGuard(g: Guard | null) {
  guard = g
}

/**
 * Null when `repo` can move to `next` (or close, without `next`) right away; otherwise a promise of whether the user
 * agreed to discard the unsaved edits.
 */
export function leaveCheck(repo: string, next?: CenterView): Promise<boolean> | null {
  const g = guard
  if (!g || g.repo !== repo || (next && g.keeps(next))) return null
  return g.confirmLeave().then((ok) => {
    if (ok && guard === g) guard = null
    return ok
  })
}
