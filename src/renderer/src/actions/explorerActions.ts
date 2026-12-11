// The file explorer: opening it on a file, saving what its editor changed, and handing files to the coding agent in
// the built-in terminal.
import { useStore } from '../state/store'
import { offerUndo } from './undo'
import { typeIntoAgent } from '../state/terminals'
import { agentDef } from '../agents/agents'
import { defaultAgent, startAgent } from './agentActions'

/** Show the file explorer of the active repo, on `path` when given (else the file it showed last). */
export function openExplorer(path?: string) {
  const s = useStore.getState()
  const repo = s.repos[s.activeTab]
  if (!repo) return
  const last = repo.center.kind === 'files' ? repo.center.path : lastFile.get(repo.path)
  s.setCenter({ kind: 'files', path: path ?? last })
}

let filterFocusWanted = false

/** Whether the explorer's filter should take the focus (asked once by the shortcut or the palette). */
export function consumeFilterFocus(): boolean {
  const wanted = filterFocusWanted
  filterFocusWanted = false
  return wanted
}

/** Open the explorer with its "Go to file" filter focused, or close it (back to the graph). */
export function toggleExplorer() {
  const s = useStore.getState()
  const repo = s.repos[s.activeTab]
  if (!repo) return
  if (repo.center.kind === 'files') return s.setCenter({ kind: 'graph' })
  openExplorer()
  filterFocusWanted = true
  // an explorer already listing its files takes it now; one still loading asks when its tree mounts
  setTimeout(() => window.dispatchEvent(new CustomEvent('kc:focusExplorerFilter')), 0)
}

/** The file each repo's explorer showed last, so reopening it comes back there. */
const lastFile = new Map<string, string>()

export function rememberExplorerFile(repo: string, path: string | undefined) {
  if (path) lastFile.set(repo, path)
}

/** `@path` (or `@path` plus the line range) the way coding agents take a file reference. */
export function mentionText(path: string, lines?: readonly [number, number]): string {
  const ref = /\s/.test(path) ? `@"${path}"` : `@${path}`
  if (!lines) return `${ref} `
  const [a, b] = lines[0] <= lines[1] ? lines : [lines[1], lines[0]]
  return `${ref} (${a === b ? `line ${a}` : `lines ${a}-${b}`}) `
}

/** Type a reference to the file at the prompt of the repo's coding agent, or offer to start one. */
export function mentionInAgent(repo: string, path: string, lines?: readonly [number, number]) {
  if (typeIntoAgent(repo, mentionText(path, lines))) return
  const id = defaultAgent()
  const name = agentDef(id).name
  useStore.getState().toast({
    kind: 'info',
    title: 'No coding agent is running',
    message: `Start ${name} in the terminal, then add the file to its prompt again.`,
    action: { label: `Start ${name}`, run: () => void startAgent(repo, id) }
  })
}

/** Whether a writeFile error says the file changed on disk since it was read. */
export function isFileChanged(e: unknown): boolean {
  return (e instanceof Error ? e.message : String(e)).includes('FILE_CHANGED')
}

/**
 * Save the explorer's edits to `path` (read as `etag`), keeping the previous content so the save can be undone.
 * Returns the new etag; throws a FILE_CHANGED error (see isFileChanged) when the file changed on disk meanwhile.
 */
export async function saveFile(repo: string, path: string, text: string, etag: string): Promise<string> {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const backups = await window.git.backupFiles(repo, [path])
  const next = await window.git.writeFile(repo, path, text, etag)
  offerUndo(repo, `Save ${name}`, (r) => window.git.restoreFiles(r, backups), { title: `Saved ${name}` })
  void useStore.getState().refresh(repo)
  return next
}
