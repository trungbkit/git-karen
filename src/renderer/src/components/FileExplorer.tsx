// The file explorer: the working copy's files as a tree (what git sees: tracked files and untracked ones that are not
// ignored) and the selected file: highlighted text with the lines changed since the index marked, Markdown previews and
// images, and an editor (CodeMirror, loaded on demand) for text files. It follows edits made outside Karen (a coding
// agent in the terminal) as they land on disk; while you edit, it tells you instead of replacing your changes.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import type { FileDiff, ImageBlob, RepoFile } from '@shared/types'
import { COMMANDS } from '@shared/commands'
import { useStore, type RepoTab } from '../state/store'
import { useTerminals } from '../state/terminals'
import { Icon } from '../ui/Icon'
import { showContextMenu, type MenuItem } from '../ui/ContextMenu'
import { Markdown } from '../ui/Markdown'
import { DelayedDiffSkeleton } from '../ui/Skeleton'
import { confirm } from '../ui/dialogs'
import { LazyCodeEditor, type CodeEditorHandle } from '../ui/LazyCodeEditor'
import { setUnsavedGuard } from '../state/unsavedEdits'
import { forDisk, forEditing, textFormat } from '../util/textFormat'
import { useTokens } from '../highlight/useHighlight'
import { TokenLine } from '../highlight/Highlighted'
import { fuzzyFilter } from '../util/fuzzy'
import { joinPath } from '../util/format'
import { resolveRepoPath } from '../util/markdown'
import { rowHeight } from '../ui/appearance'
import { explorerCommandFor, formatKeys, shortcutFor } from '../keybindings'
import { ancestorDirs, buildFileTree, changeIndex, flattenTree, lineMarks, type ChangeKind, type FileTreeNode, type LineMark } from '../util/fileTree'
import { formatBytes, imageMime, isSvgPath } from './ImageDiff'
import { consumeFilterFocus, isFileChanged, mentionInAgent, mentionText, rememberExplorerFile, saveFile } from '../actions/explorerActions'
import '../styles/detail.css'
import '../styles/explorer.css'

/** Why the file cannot be edited here, or null when it can. */
function notEditable(f: RepoFile): string | null {
  if (f.binary) return 'Binary files are not edited here'
  if (f.truncated) return 'The file is too large to edit here (over 2 MB)'
  if (!f.utf8) return 'The file is not UTF-8 text'
  return null
}

/** What the explorer's header asks of the editor. */
interface EditorApi {
  save(): Promise<void>
}

const MARKDOWN = /\.(md|markdown|mdx)$/i
const isMarkdown = (path: string) => MARKDOWN.test(path)
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** Tree state kept per repo while the app runs: closing and reopening the explorer finds it as it was. */
interface TreeState {
  expanded: Set<string>
  filter: string
  changedOnly: boolean
}
const treeStates = new Map<string, TreeState>()
const treeState = (repo: string): TreeState => {
  let s = treeStates.get(repo)
  if (!s) treeStates.set(repo, (s = { expanded: new Set(), filter: '', changedOnly: false }))
  return s
}

const TREE_WIDTH_KEY = 'kc.explorerTreeWidth'
const readTreeWidth = () => {
  const v = Number(localStorage.getItem(TREE_WIDTH_KEY))
  return v >= 160 ? v : 260
}

/** Text views longer than this render only the lines in view (and do not wrap). */
const VIRTUAL_LINES = 3000
/** What readFile loads at most (src-tauri/src/git/files.rs) */
const MAX_TEXT_BYTES = 2 * 1024 * 1024
const LINE_HEIGHT = 20
const OVERSCAN = 30

/** The repo's files, listed again after every refresh (the watcher's, or one after an operation). */
function useRepoFiles(repo: RepoTab): { files: string[] | null; error: string | null } {
  const [state, setState] = useState<{ files: string[] | null; error: string | null }>({ files: null, error: null })
  useEffect(() => {
    let cancelled = false
    window.git.listFiles(repo.path).then(
      (files) =>
        !cancelled &&
        setState((prev) =>
          prev.files && prev.files.length === files.length && prev.files.every((f, i) => f === files[i]) ? prev : { files, error: null }
        ),
      (e: Error) => !cancelled && setState({ files: null, error: e.message })
    )
    return () => {
      cancelled = true
    }
    // repo.status is replaced on every refresh: the signal that files may have come or gone
  }, [repo.path, repo.status])
  return state
}

type Loaded<T> = { path: string; value: T | undefined; error: string | null }

/** Load `load(path)` again whenever `token` changes, keeping the last result on screen while it does (no flicker). */
function useLive<T>(path: string, token: unknown, load: () => Promise<T>, enabled = true): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ path, value: undefined, error: null })
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    load().then(
      (value) => !cancelled && setState({ path, value, error: null }),
      (e: Error) => !cancelled && setState({ path, value: undefined, error: e.message })
    )
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, token, enabled])
  return state.path === path ? state : { path, value: undefined, error: null }
}

const CHANGE_LABEL: Record<ChangeKind, string> = {
  modified: 'Modified',
  added: 'New',
  deleted: 'Deleted',
  conflicted: 'Conflicted',
  renamed: 'Renamed'
}

// ---------------------------------------------------------------------------------------------------------------- tree

function FileTree({
  repo,
  files,
  selected,
  changes,
  onOpen
}: {
  repo: RepoTab
  files: string[]
  selected: string | undefined
  changes: ReturnType<typeof changeIndex>
  onOpen(path: string): void
}) {
  const initial = treeState(repo.path)
  const [expanded, setExpanded] = useState<Set<string>>(initial.expanded)
  const [filter, setFilter] = useState(initial.filter)
  const [changedOnly, setChangedOnly] = useState(initial.changedOnly)
  const [focus, setFocus] = useState<string | null>(selected ?? null)
  const [revealDir, setRevealDir] = useState<string | null>(null)
  const ROW = useStore((s) => rowHeight(s.prefs.density))
  const listRef = useRef<HTMLDivElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const [view, setView] = useState({ top: 0, height: 0 })

  useEffect(() => {
    treeStates.set(repo.path, { expanded, filter, changedOnly })
  }, [repo.path, expanded, filter, changedOnly])

  // focus the filter when the explorer is opened from the keyboard or the palette (now, or once the files are listed)
  useEffect(() => {
    const onFocus = () => consumeFilterFocus() && filterRef.current?.focus()
    onFocus()
    window.addEventListener('kc:focusExplorerFilter', onFocus)
    return () => window.removeEventListener('kc:focusExplorerFilter', onFocus)
  }, [])

  // a breadcrumb folder: show it in the tree, open
  useEffect(() => {
    const onReveal = (e: Event) => {
      const dir = (e as CustomEvent<string>).detail
      setFilter('')
      setChangedOnly(false)
      setExpanded((prev) => new Set([...prev, ...ancestorDirs(dir), dir]))
      setFocus(dir)
      setRevealDir(dir)
    }
    window.addEventListener('kc:explorerReveal', onReveal)
    return () => window.removeEventListener('kc:explorerReveal', onReveal)
  }, [])

  const submodules = useMemo(() => new Set(repo.submodules.map((s) => s.path)), [repo.submodules])
  const shown = useMemo(() => (changedOnly ? files.filter((f) => changes.files.has(f)) : files), [files, changedOnly, changes])
  const root = useMemo(() => buildFileTree(shown, submodules), [shown, submodules])
  // with "changed only" every folder is open: the point is to see the changes
  const openDirs = useMemo(() => (changedOnly ? changes.dirs : expanded), [changedOnly, changes.dirs, expanded])
  const query = filter.trim()
  const matches = useMemo(() => (query ? fuzzyFilter(shown, query, (p) => p, 300) : null), [shown, query])
  const rows = useMemo(() => (matches ? null : flattenTree(root, openDirs)), [matches, root, openDirs])
  const count = matches ? matches.length : rows!.length

  // reveal the file the view opened on: open its folders and scroll it into view
  useEffect(() => {
    if (!selected) return
    setFocus(selected)
    const dirs = ancestorDirs(selected)
    if (dirs.some((d) => !expanded.has(d))) setExpanded((prev) => new Set([...prev, ...dirs]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected])

  const indexOf = (path: string | null) => (path === null ? -1 : matches ? matches.findIndex((m) => m.item === path) : rows!.findIndex((r) => r.node.path === path))
  const reveal = (i: number) => {
    const el = listRef.current
    if (!el || i < 0) return
    const top = i * ROW
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight
  }
  const selectedIndex = selected ? indexOf(selected) : -1
  useEffect(() => {
    if (selectedIndex >= 0) {
      const el = listRef.current
      if (el && (selectedIndex * ROW < el.scrollTop || selectedIndex * ROW + ROW > el.scrollTop + el.clientHeight))
        el.scrollTop = Math.max(0, selectedIndex * ROW - el.clientHeight / 3)
    }
    // only when the selected file changes (or appears after loading), not on every expand
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, selectedIndex >= 0])

  useEffect(() => {
    if (revealDir === null || !rows) return
    // a folder joined with its only subfolder ("src/main") is one row: the first row at or under the folder
    const i = rows.findIndex((r) => r.node.path === revealDir || r.node.path.startsWith(`${revealDir}/`))
    if (i >= 0) {
      setFocus(rows[i].node.path)
      if (listRef.current) listRef.current.scrollTop = Math.max(0, i * ROW - listRef.current.clientHeight / 3)
    }
    setRevealDir(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealDir, rows])

  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    const update = () => setView({ top: el.scrollTop, height: el.clientHeight })
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [])

  const toggle = (path: string) => {
    if (changedOnly) return
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(path)) next.add(path)
      return next
    })
  }

  const menu = (e: MouseEvent, node: FileTreeNode) => {
    e.preventDefault()
    const items: MenuItem[] = node.dir
      ? [
          { label: 'Add folder to agent prompt', onClick: () => mentionInAgent(repo.path, `${node.path}/`) },
          'separator',
          { label: 'Show in folder', onClick: () => void window.app.showInFolder(joinPath(repo.path, node.path)) },
          { label: 'Copy folder path', onClick: () => void navigator.clipboard.writeText(node.path) },
          ...(!node.submodule && !changedOnly
            ? (['separator', { label: 'Collapse all', onClick: () => setExpanded(new Set()) }] as MenuItem[])
            : [])
        ]
      : fileMenu(repo, node.path, changes.files.get(node.path))
    showContextMenu(e, items)
  }

  const rowItem = (node: FileTreeNode, depth: number, open: boolean | undefined, i: number, label?: ReactNode) => {
    const change = node.dir ? undefined : changes.files.get(node.path)
    const dirChanged = node.dir && changes.dirs.has(node.path)
    return (
      <div
        key={node.path}
        id={`fx-row-${i}`}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={node.dir && !node.submodule ? !!open : undefined}
        aria-selected={!node.dir && node.path === selected}
        className={`file-row fx-row ${node.dir ? 'folder-row' : ''} ${!node.dir && node.path === selected ? 'selected' : ''} ${focus === node.path ? 'lead' : ''} ${change ?? ''} ${dirChanged ? 'has-changes' : ''}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        title={node.submodule ? `${node.path} (submodule)` : node.path}
        onClick={() => {
          setFocus(node.path)
          if (node.submodule) return
          if (node.dir) toggle(node.path)
          else onOpen(node.path)
        }}
        onContextMenu={(e) => menu(e, node)}
      >
        {node.dir ? (
          <>
            <Icon name={node.submodule ? 'submodule' : open ? 'chevron-down' : 'chevron-right'} size={11} />
            <Icon name="folder" size={13} />
          </>
        ) : (
          <Icon name={imageMime(node.path) ? 'image' : 'file'} size={13} className="fx-file-icon" />
        )}
        <span className="file-name">{label ?? node.name}</span>
        {change && <span className={`fx-badge ${change}`} title={CHANGE_LABEL[change]} />}
        {dirChanged && !open && <span className="fx-dot" title="Has changes" />}
      </div>
    )
  }

  const onKeyDown = (e: KeyboardEvent) => {
    const i = indexOf(focus)
    const move = (j: number) => {
      const path = matches ? matches[j]?.item : rows![j]?.node.path
      if (path === undefined) return
      setFocus(path)
      reveal(j)
    }
    const node = matches ? (matches[i] ? { path: matches[i].item, dir: false, submodule: false } : null) : rows![i]?.node
    const row = rows?.[i]
    if (e.key === 'ArrowDown') move(Math.min(count - 1, i + 1))
    else if (e.key === 'ArrowUp') move(Math.max(0, i - 1))
    else if (e.key === 'Home') move(0)
    else if (e.key === 'End') move(count - 1)
    else if (e.key === 'ArrowRight' && row?.node.dir && !row.expanded) toggle(row.node.path)
    else if (e.key === 'ArrowLeft' && row?.node.dir && row.expanded) toggle(row.node.path)
    else if (e.key === 'ArrowLeft' && row && row.depth > 0) {
      let j = i - 1
      while (j >= 0 && rows![j].depth >= row.depth) j--
      if (j >= 0) move(j)
    } else if ((e.key === 'Enter' || e.key === ' ') && node && !node.submodule) {
      if (node.dir) toggle(node.path)
      else onOpen(node.path)
    } else if (e.key === 'Escape' && query) {
      setFilter('')
      e.stopPropagation()
    } else return
    e.preventDefault()
  }

  const first = Math.max(0, Math.floor(view.top / ROW) - 10)
  const last = Math.min(count, Math.ceil((view.top + view.height) / ROW) + 10)
  const focusIndex = indexOf(focus)

  return (
    <div className="fx-side">
      <div className="fx-filter">
        <Icon name="search" size={12} />
        <input
          ref={filterRef}
          value={filter}
          placeholder="Go to file…"
          aria-label="Filter files"
          spellCheck={false}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              listRef.current?.focus()
              if (indexOf(focus) < 0) {
                const path = matches ? matches[0]?.item : rows![0]?.node.path
                if (path) setFocus(path)
              }
            } else if (e.key === 'Enter' && matches?.[0]) {
              e.preventDefault()
              onOpen(matches[0].item)
            } else if (e.key === 'Escape' && filter) {
              e.preventDefault()
              e.stopPropagation()
              setFilter('')
            }
          }}
        />
        {filter && (
          <button className="icon-btn" title="Clear" aria-label="Clear filter" onClick={() => setFilter('')}>
            <Icon name="x" size={11} />
          </button>
        )}
        <button
          className={`icon-btn ${changedOnly ? 'on' : ''}`}
          title={changedOnly ? 'Show all files' : 'Show changed files only'}
          aria-pressed={changedOnly}
          aria-label="Changed files only"
          onClick={() => setChangedOnly(!changedOnly)}
        >
          <Icon name="edit" size={12} />
          {changes.files.size > 0 && <span className="fx-count">{changes.files.size}</span>}
        </button>
      </div>
      <div
        ref={listRef}
        className="file-list scroll fx-tree"
        role="tree"
        aria-label="Files"
        tabIndex={0}
        aria-activedescendant={focusIndex >= 0 ? `fx-row-${focusIndex}` : undefined}
        onKeyDown={onKeyDown}
      >
        {count === 0 ? (
          <div className="empty-list">{query ? 'No files match.' : changedOnly ? 'No changed files.' : 'No files.'}</div>
        ) : (
          <div style={{ height: count * ROW, paddingTop: first * ROW }}>
            {matches
              ? matches.slice(first, last).map(({ item, match }, k) => {
                  const node: FileTreeNode = { name: baseName(item), path: item, dir: false, children: [] }
                  return rowItem(node, 0, undefined, first + k, <MatchLabel path={item} indices={match.indices} />)
                })
              : rows!.slice(first, last).map((r, k) => rowItem(r.node, r.depth, r.expanded, first + k))}
          </div>
        )}
      </div>
    </div>
  )
}

/** A filtered path: folder dimmed, the matched characters marked. */
function MatchLabel({ path, indices }: { path: string; indices: number[] }) {
  const set = new Set(indices)
  const cut = path.lastIndexOf('/') + 1
  const part = (from: number, to: number) =>
    Array.from(path.slice(from, to), (ch, k) => (set.has(from + k) ? <mark key={k}>{ch}</mark> : ch))
  return (
    <span className="path">
      {cut > 0 && <span className="path-dir file-dir">{part(0, cut)}</span>}
      <span className="path-base">{part(cut, path.length)}</span>
    </span>
  )
}

function fileMenu(repo: RepoTab, path: string, change: ChangeKind | undefined, line?: number): MenuItem[] {
  const { setCenter } = useStore.getState()
  return [
    // at a line the caller offers its own, with the selected lines
    !line && { label: 'Add to agent prompt', onClick: () => mentionInAgent(repo.path, path) },
    ...(change && change !== 'added'
      ? [{ label: 'Show changes', onClick: () => setCenter({ kind: 'diff', target: { kind: 'working', path, staged: false } }) } as MenuItem]
      : []),
    'separator',
    { label: 'File history', onClick: () => setCenter({ kind: 'history', path, blame: false }) },
    { label: 'File blame', onClick: () => setCenter({ kind: 'history', path, blame: true }) },
    'separator',
    { label: line ? `Open in external editor at line ${line}` : 'Open in external editor', onClick: () => void window.app.openInEditor(repo.path, path, line) },
    { label: 'Show in folder', onClick: () => void window.app.showInFolder(joinPath(repo.path, path)) },
    { label: 'Copy file path', onClick: () => void navigator.clipboard.writeText(path) },
    { label: 'Copy agent reference', onClick: () => void navigator.clipboard.writeText(mentionText(path).trim()) }
  ]
}

// ---------------------------------------------------------------------------------------------------------- the file

function CodeView({
  repo,
  path,
  text,
  marks,
  wrap,
  change
}: {
  repo: RepoTab
  path: string
  text: string
  marks: Map<number, LineMark>
  wrap: boolean
  change: ChangeKind | undefined
}) {
  const lines = useMemo(() => {
    const all = text.split('\n')
    if (all.length > 1 && all[all.length - 1] === '') all.pop()
    return all
  }, [text])
  const tokens = useTokens(path, text)
  const [sel, setSel] = useState<[number, number] | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 800 })
  const virtual = lines.length > VIRTUAL_LINES
  const gutter = Math.max(3, String(lines.length).length)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !virtual) return
    const update = () => setView({ top: el.scrollTop, height: el.clientHeight })
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [virtual])

  // lines removed at the very end are marked on the last line
  const markAt = (n: number) => marks.get(n) ?? (n === lines.length && marks.has(n + 1) ? marks.get(n + 1) : undefined)
  const range = sel ? ([Math.min(sel[0], sel[1]), Math.max(sel[0], sel[1])] as const) : null

  const clickLine = (e: MouseEvent, n: number) => {
    if (e.shiftKey && sel) setSel([sel[0], n])
    else if (range && range[0] === n && range[1] === n) setSel(null)
    else setSel([n, n])
  }
  const menu = (e: MouseEvent, n: number) => {
    e.preventDefault()
    const r = range && n >= range[0] && n <= range[1] ? range : ([n, n] as const)
    if (!range || r !== range) setSel([r[0], r[1]])
    const label = r[0] === r[1] ? `line ${r[0]}` : `lines ${r[0]}–${r[1]}`
    showContextMenu(e, [
      { label: `Add ${label} to agent prompt`, onClick: () => mentionInAgent(repo.path, path, r) },
      { label: `Copy ${label}`, onClick: () => void navigator.clipboard.writeText(lines.slice(r[0] - 1, r[1]).join('\n')) },
      { label: 'Copy reference', onClick: () => void navigator.clipboard.writeText(`${path}:${r[0] === r[1] ? r[0] : `${r[0]}-${r[1]}`}`) },
      'separator',
      ...fileMenu(repo, path, change, r[0])
    ])
  }

  const first = virtual ? Math.max(0, Math.floor(view.top / LINE_HEIGHT) - OVERSCAN) : 0
  const last = virtual ? Math.min(lines.length, Math.ceil((view.top + view.height) / LINE_HEIGHT) + OVERSCAN) : lines.length
  const rows = []
  for (let i = first; i < last; i++) {
    const n = i + 1
    const mark = markAt(n)
    const on = range && n >= range[0] && n <= range[1]
    rows.push(
      <div key={n} className={`fx-line ${on ? 'sel' : ''}`} onContextMenu={(e) => menu(e, n)}>
        <span className={`fx-mark ${mark ?? ''}`} title={mark === 'add' ? 'Added' : mark === 'mod' ? 'Changed' : mark === 'del' ? 'Lines removed here' : undefined} />
        <span className="ln" onClick={(e) => clickLine(e, n)} title="Click to select, Shift-click for a range, right-click for more">
          {n}
        </span>
        <span className="code">{tokens?.[i] && lines[i] ? <TokenLine tokens={tokens[i]} /> : lines[i] || ' '}</span>
      </div>
    )
  }

  return (
    <div ref={ref} className={`fx-code ${wrap && !virtual ? 'wrap' : ''}`} style={{ '--gutter': `${gutter + 1}ch` } as CSSProperties}>
      {virtual ? <div style={{ height: lines.length * LINE_HEIGHT, paddingTop: first * LINE_HEIGHT }}>{rows}</div> : rows}
    </div>
  )
}

function ImageView({ path, image, error }: { path: string; image: ImageBlob | null | undefined; error: string | null }) {
  const [fit, setFit] = useState(true)
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)
  const mime = imageMime(path)!
  if (error) return <div className="view-message">{error}</div>
  if (image === undefined) return <DelayedDiffSkeleton label="Loading image" />
  if (image === null) return <div className="view-message">The file is no longer there.</div>
  return (
    <div className="fx-image">
      <div className="fx-image-info">
        {dims && (
          <span>
            {dims.w} × {dims.h}
          </span>
        )}
        <span>{formatBytes(image.size)}</span>
        <span className="grow" />
        <div className="seg">
          <button className={fit ? 'on' : ''} onClick={() => setFit(true)}>
            Fit
          </button>
          <button className={!fit ? 'on' : ''} onClick={() => setFit(false)}>
            100%
          </button>
        </div>
      </div>
      <div className={`fx-image-stage ${fit ? 'fit' : ''}`}>
        <img
          src={`data:${mime};base64,${image.base64}`}
          alt={path}
          onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        />
      </div>
    </div>
  )
}

function FileViewer({
  repo,
  path,
  change,
  mode,
  wrap,
  editing,
  onEditable,
  onDirty,
  apiRef
}: {
  repo: RepoTab
  path: string
  change: ChangeKind | undefined
  mode: 'preview' | 'source'
  wrap: boolean
  editing: boolean
  onEditable(reason: string | null): void
  onDirty(dirty: boolean): void
  apiRef: { current: EditorApi | null }
}) {
  const image = !!imageMime(path)
  const svg = isSvgPath(path)
  const showImage = image && (!svg || mode === 'preview')
  // repo.status changes after every refresh the watcher starts: the file may have changed on disk
  const token = repo.status
  const file = useLive<RepoFile>(path, token, () => window.git.readFile(repo.path, path), !showImage)
  const blob = useLive<ImageBlob | null>(path, token, () => window.git.imageBlob(repo.path, null, path), showImage)
  const tracked = change === 'modified' || change === 'renamed' || change === 'conflicted'
  const diff = useLive<FileDiff | null>(path, token, () => window.git.diff(repo.path, { kind: 'working', path, staged: false }), tracked && !showImage)
  const marks = useMemo(() => lineMarks(tracked ? diff.value : null), [diff.value, tracked])
  const blocked = showImage ? 'Images are not edited here' : file.value ? notEditable(file.value) : file.error ? file.error : 'Loading'
  useEffect(() => onEditable(blocked), [blocked, onEditable])

  if (showImage) return <ImageView path={path} image={blob.value} error={blob.error} />
  if (file.error)
    return (
      <div className="view-message">
        <Icon name="warning" size={22} />
        <span>{file.error}</span>
      </div>
    )
  const f = file.value
  if (!f) return <DelayedDiffSkeleton label="Loading file" />
  if (f.binary)
    return (
      <div className="view-message">
        <Icon name="file" size={26} />
        <span>
          Binary file · {formatBytes(f.size)}
        </span>
        <div className="fx-actions-row">
          <button className="btn small" onClick={() => void window.app.openInEditor(repo.path, path)}>
            Open in external editor
          </button>
          <button className="btn small" onClick={() => void window.app.showInFolder(joinPath(repo.path, path))}>
            Show in folder
          </button>
        </div>
      </div>
    )
  const text = f.text ?? ''
  if (editing && !blocked) return <FileEditPane repo={repo} path={path} file={f} marks={marks} wrap={wrap} onDirty={onDirty} apiRef={apiRef} />
  return (
    <>
      {f.truncated && (
        <div className="fx-banner">
          <Icon name="warning" size={12} /> Showing the first {formatBytes(MAX_TEXT_BYTES)} of {formatBytes(f.size)}. Open the file in your editor to see all of it.
        </div>
      )}
      {isMarkdown(path) && mode === 'preview' ? (
        <div
          className="fx-md"
          onClickCapture={(e) => {
            // a relative link to another file of the repository opens it here
            const href = (e.target as HTMLElement).closest('a')?.getAttribute('href') ?? ''
            if (!href || href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href)) return
            const target = resolveRepoPath(path, href.replace(/[?#].*$/, ''))
            if (!target) return
            e.preventDefault()
            e.stopPropagation()
            useStore.getState().setCenter({ kind: 'files', path: target })
          }}
        >
          <Markdown source={text} base={{ repo: repo.path, rev: null, path }} />
        </div>
      ) : text.length === 0 ? (
        <div className="view-message">This file is empty.</div>
      ) : (
        <CodeView key={path} repo={repo} path={path} text={text} marks={marks} wrap={wrap} change={change} />
      )}
    </>
  )
}

/**
 * The editor of a text file. It starts from the file as read and saves over it only if it did not change on disk
 * meanwhile. Changes on disk (a coding agent, an undo) replace the text while nothing is unsaved; otherwise a banner
 * offers to reload the file or to keep the edits and overwrite it.
 */
function FileEditPane({
  repo,
  path,
  file,
  marks,
  wrap,
  onDirty,
  apiRef
}: {
  repo: RepoTab
  path: string
  file: RepoFile
  marks: Map<number, LineMark>
  wrap: boolean
  onDirty(dirty: boolean): void
  apiRef: { current: EditorApi | null }
}) {
  const editor = useRef<CodeEditorHandle>(null)
  const name = baseName(path)
  const [initial] = useState(() => forEditing(file.text ?? ''))
  /** The file on disk the edits apply to: what a save checks is still there */
  const [base, setBase] = useState(() => ({ text: file.text ?? '', etag: file.etag }))
  const format = useMemo(() => textFormat(base.text), [base.text])
  /** Every version of the file seen so far: a read that started before a save and lands after it is not news */
  const seen = useRef(new Set([file.etag]))
  const [dirty, setDirty] = useState(false)
  const [changedOnDisk, setChangedOnDisk] = useState(false)
  const [busy, setBusy] = useState(false)

  const adopt = (next: { text: string; etag: string }) => {
    seen.current.add(next.etag)
    setBase(next)
  }

  // the file changed on disk
  useEffect(() => {
    if (seen.current.has(file.etag)) return
    seen.current.add(file.etag)
    if (dirty || notEditable(file) || file.text == null) return setChangedOnDisk(true)
    adopt({ text: file.text, etag: file.etag })
    editor.current?.load(forEditing(file.text))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file])

  const save = async (etag = base.etag) => {
    const handle = editor.current
    if (!handle || busy) return
    const text = handle.text()
    const disk = forDisk(text, format)
    setBusy(true)
    try {
      const next = await saveFile(repo.path, path, disk, etag)
      adopt({ text: disk, etag: next })
      handle.setBaseline(text)
      setChangedOnDisk(false)
    } catch (e) {
      if (isFileChanged(e)) setChangedOnDisk(true)
      else useStore.getState().toast({ kind: 'error', title: `Could not save ${name}`, message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const fresh = async () => {
    const f = await window.git.readFile(repo.path, path)
    seen.current.add(f.etag)
    const why = notEditable(f)
    if (why || f.text == null) throw new Error(why ?? 'The file is empty')
    return f
  }
  const reload = () =>
    void fresh().then(
      (f) => {
        adopt({ text: f.text!, etag: f.etag })
        editor.current?.load(forEditing(f.text!))
        setChangedOnDisk(false)
      },
      (e: Error) => useStore.getState().toast({ kind: 'error', title: `Could not reload ${name}`, message: e.message })
    )
  const overwrite = () =>
    void fresh().then(
      (f) => save(f.etag),
      // gone or no longer text: saving writes it back as it is in the editor, which the file's last etag allows
      (e: Error) => useStore.getState().toast({ kind: 'error', title: `Could not overwrite ${name}`, message: e.message })
    )

  useEffect(() => {
    apiRef.current = { save: () => save() }
    return () => {
      apiRef.current = null
    }
  })

  // views that would close the editor ask before dropping unsaved edits
  useEffect(() => {
    if (!dirty) return
    setUnsavedGuard({
      repo: repo.path,
      keeps: (v) => v.kind === 'files' && v.path === path,
      confirmLeave: () => confirm(`Discard your changes to ${name}?`, 'They are not saved.', { confirmLabel: 'Discard', danger: true })
    })
    return () => setUnsavedGuard(null)
  }, [dirty, repo.path, path, name])

  return (
    <>
      {changedOnDisk && (
        <div className="fx-banner">
          <Icon name="warning" size={12} /> {name} changed on disk since you started editing{dirty ? '; your edits are not saved' : ''}.
          <span className="grow" />
          <button className="btn small" onClick={reload} title="Drop your edits and show the file as it is on disk">
            Reload
          </button>
          <button className="btn small" onClick={overwrite} title="Save your version over the one on disk">
            Overwrite
          </button>
        </div>
      )}
      <LazyCodeEditor
        className="fx-editor"
        handleRef={editor}
        path={path}
        value={initial}
        marks={marks}
        wrap={wrap}
        autoFocus
        ariaLabel={`Editing ${path}`}
        onDirty={(d) => {
          setDirty(d)
          onDirty(d)
        }}
      />
    </>
  )
}

// ------------------------------------------------------------------------------------------------------------ the view

function Breadcrumbs({ path, onDir }: { path: string; onDir(dir: string): void }) {
  const parts = path.split('/')
  return (
    <span className="fx-crumbs" title={path}>
      {parts.map((p, i) => {
        const at = parts.slice(0, i + 1).join('/')
        const lastPart = i === parts.length - 1
        return (
          <span key={at} className="fx-crumb">
            {i > 0 && <span className="sep">/</span>}
            {lastPart ? <span className="current">{p}</span> : <button onClick={() => onDir(at)}>{p}</button>}
          </span>
        )
      })}
    </span>
  )
}

const readPref = (key: string, fallback: boolean) => {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : v === '1'
  } catch {
    return fallback
  }
}
const writePref = (key: string, on: boolean) => {
  try {
    localStorage.setItem(key, on ? '1' : '0')
  } catch {
    // not kept
  }
}

export function FileExplorer({ repo, path }: { repo: RepoTab; path?: string }) {
  const { setCenter } = useStore.getState()
  const { files, error } = useRepoFiles(repo)
  const changes = useMemo(() => changeIndex(repo.status), [repo.status])
  const [treeWidth, setTreeWidth] = useState(readTreeWidth)
  const [mode, setMode] = useState<'preview' | 'source'>('preview')
  const [wrap, setWrap] = useState(() => readPref('kc.explorerWrap', false))
  const [editing, setEditing] = useState(false)
  const [editBlocked, setEditBlocked] = useState<string | null>('Loading')
  const [dirty, setDirty] = useState(false)
  const editorApi = useRef<EditorApi | null>(null)
  const leaveEditing = async () => {
    if (dirty && !(await confirm('Discard your changes?', 'The edits to this file are not saved.', { confirmLabel: 'Discard', danger: true }))) return
    setDirty(false)
    setEditing(false)
  }
  const startEditing = () => {
    if (!editing && !editBlocked) setEditing(true)
  }
  const agentRunning = useTerminals((s) => s.sessions.some((m) => m.repo === repo.path && m.agent && !m.exited))
  // unsaved edits make the store ask before the file changes (state/unsavedEdits.ts)
  const open = (p: string) => setCenter({ kind: 'files', path: p })

  useEffect(() => rememberExplorerFile(repo.path, path), [repo.path, path])
  // another file (opened from elsewhere) starts in the viewer
  useEffect(() => {
    setEditing(false)
    setDirty(false)
  }, [path])

  // E edits the open file, mod+S saves it (also while typing in the editor)
  const keyAction = useRef<(command: string) => boolean>(() => false)
  keyAction.current = (command) => {
    if (command === 'explorer:edit' && path && !editing && !editBlocked) {
      setEditing(true)
      return true
    }
    if (command === 'explorer:save' && editing) {
      void editorApi.current?.save()
      return true
    }
    return false
  }
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const command = explorerCommandFor(e)
      if (command && keyAction.current(command)) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // nothing picked yet: start on the README when there is one
  useEffect(() => {
    if (path || !files) return
    const readme = files.find((f) => /^readme(\.(md|markdown|txt|rst))?$/i.test(f))
    if (readme) open(readme)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, path])

  const exists = !path || !files || files.includes(path)
  const change = path ? changes.files.get(path) : undefined
  const previewable = !!path && (isMarkdown(path) || isSvgPath(path))

  const startResize = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const startX = e.clientX
    const start = treeWidth
    let latest = start
    const move = (ev: globalThis.MouseEvent) => {
      latest = Math.round(Math.min(640, Math.max(160, start + ev.clientX - startX)))
      setTreeWidth(latest)
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.classList.remove('resizing-col')
      try {
        localStorage.setItem(TREE_WIDTH_KEY, String(latest))
      } catch {
        // not kept
      }
    }
    document.body.classList.add('resizing-col')
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <div className="view fx">
      <div className="view-head">
        <Icon name="tree" size={14} />
        {path ? (
          <Breadcrumbs
            path={path}
            onDir={(dir) => window.dispatchEvent(new CustomEvent('kc:explorerReveal', { detail: dir }))}
          />
        ) : (
          <span className="title">Files</span>
        )}
        {change && <span className={`fx-tag ${change}`}>{CHANGE_LABEL[change]}</span>}
        <span className="grow" />
        {path && previewable && (
          <div className="seg">
            <button className={mode === 'preview' ? 'on' : ''} onClick={() => setMode('preview')}>
              Preview
            </button>
            <button className={mode === 'source' ? 'on' : ''} onClick={() => setMode('source')}>
              Source
            </button>
          </div>
        )}
        {path && exists && editing && (
          <button className="btn small primary" disabled={!dirty} title={`Save the file (${formatKeys('mod+s')})`} onClick={() => void editorApi.current?.save()}>
            Save
          </button>
        )}
        {path && exists && (
          <button
            className={`btn small ${editing ? 'on' : ''}`}
            disabled={!editing && !!editBlocked}
            title={editing ? 'Back to viewing the file' : (editBlocked ?? 'Edit this file (E)')}
            aria-pressed={editing}
            onClick={() => (editing ? void leaveEditing() : startEditing())}
          >
            <Icon name="edit" size={12} /> {editing ? 'Done' : 'Edit'}
          </button>
        )}
        {path && !imageMime(path) && (
          <button
            className={`icon-btn ${wrap ? 'on' : ''}`}
            title={wrap ? 'Do not wrap lines' : 'Wrap long lines'}
            aria-pressed={wrap}
            aria-label="Wrap lines"
            onClick={() => {
              setWrap(!wrap)
              writePref('kc.explorerWrap', !wrap)
            }}
          >
            <Icon name="wrap" size={13} />
          </button>
        )}
        {path && change && change !== 'added' && (
          <button className="btn small" title="The file's uncommitted changes" onClick={() => setCenter({ kind: 'diff', target: { kind: 'working', path, staged: false } })}>
            <Icon name="diff-view" size={12} /> Changes
          </button>
        )}
        {path && (
          <button
            className="btn small"
            title={agentRunning ? 'Type @file at the coding agent’s prompt in the terminal' : 'Start a coding agent first (terminal panel)'}
            onClick={() => mentionInAgent(repo.path, path)}
          >
            <Icon name="sparkle" size={12} /> Add to prompt
          </button>
        )}
        {path && (
          <button className="icon-btn" title="File history" aria-label="File history" onClick={() => setCenter({ kind: 'history', path, blame: false })}>
            <Icon name="history" size={13} />
          </button>
        )}
        {path && (
          <button className="icon-btn" title="Open in external editor" aria-label="Open in external editor" onClick={() => void window.app.openInEditor(repo.path, path)}>
            <Icon name="external" size={13} />
          </button>
        )}
        {path && (
          <button className="icon-btn" title="More" aria-label="More" onClick={(e) => showContextMenu(e, fileMenu(repo, path, change))}>
            <Icon name="dots" size={13} />
          </button>
        )}
        <button className="icon-btn" title={`Close (${shortcutFor(COMMANDS.showFiles) ?? 'Esc'})`} aria-label="Close" onClick={() => setCenter({ kind: 'graph' })}>
          <Icon name="x" size={14} />
        </button>
      </div>
      <div className="fx-body" style={{ gridTemplateColumns: `${treeWidth}px 4px minmax(0, 1fr)` }}>
        {error ? (
          <div className="view-message">{error}</div>
        ) : files ? (
          <FileTree key={repo.path} repo={repo} files={files} selected={path} changes={changes} onOpen={open} />
        ) : (
          <div className="fx-side">
            <DelayedDiffSkeleton label="Listing files" />
          </div>
        )}
        <div className="fx-resize" onMouseDown={startResize} role="separator" aria-orientation="vertical" aria-label="Resize file tree" />
        <div className="fx-main">
          {!path ? (
            <div className="view-message">
              <Icon name="tree" size={28} />
              <span>Pick a file to view it.</span>
              <span className="muted">Changes made by you or a coding agent show up here as they are saved.</span>
            </div>
          ) : !exists ? (
            <div className="view-message">
              <Icon name="warning" size={22} />
              <span>{path} is not a file of the working copy: it was deleted, or .gitignore excludes it.</span>
            </div>
          ) : (
            <FileViewer
              key={path}
              repo={repo}
              path={path}
              change={change}
              mode={mode}
              wrap={wrap}
              editing={editing}
              onEditable={setEditBlocked}
              onDirty={setDirty}
              apiRef={editorApi}
            />
          )}
        </div>
      </div>
    </div>
  )
}
