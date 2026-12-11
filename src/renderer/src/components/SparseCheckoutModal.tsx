// Repository › Sparse Checkout…: choose the folders written to the work tree (cone mode), or check out everything.
import { useEffect, useMemo, useState } from 'react'
import { useActiveRepo, useStore } from '../state/store'
import { Modal } from '../ui/Modal'
import { Icon } from '../ui/Icon'
import { confirm, type ImpactLine } from '../ui/dialogs'
import { ancestorsOf, changesOutside, folderChildren, folderRows, minimalDirs, within } from '../util/sparse'
import '../styles/detail.css'

/** Most folders listed while filtering */
const MATCH_CAP = 300
/** Changed files named in the warning before the rest are counted */
const SHOWN_CHANGES = 8

export function SparseCheckoutModal() {
  const repo = useActiveRepo()
  const { setModal, run } = useStore.getState()
  const sparse = repo?.status?.sparse ?? null
  const [folders, setFolders] = useState<string[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [enabled, setEnabled] = useState(sparse !== null)
  // non-cone patterns are not folders: start from nothing chosen
  const [chosen, setChosen] = useState<string[]>(() => (sparse?.cone ? sparse.paths : []))
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set((sparse?.cone ? sparse.paths : []).flatMap(ancestorsOf)))
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const close = () => !busy && setModal(null)

  const repoPath = repo?.path
  useEffect(() => {
    if (!repoPath) return
    let live = true
    window.git.treeFolders(repoPath).then(
      (f) => live && setFolders(f),
      (e: Error) => live && setLoadError(e.message)
    )
    return () => {
      live = false
    }
  }, [repoPath])

  const children = useMemo(() => folderChildren(folders ?? []), [folders])
  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return folderRows(children, expanded)
    return (folders ?? [])
      .filter((f) => f.toLowerCase().includes(q))
      .slice(0, MATCH_CAP)
      .map((path) => ({ path, name: path, depth: 0, hasChildren: false }))
  }, [children, expanded, folders, filter])

  if (!repo) return null
  const dirs = minimalDirs(chosen)
  const coveredBy = (path: string) => dirs.find((d) => d !== path && within(path, d))
  const toggle = (path: string, on: boolean) => setChosen((c) => (on ? [...c.filter((d) => !within(d, path)), path] : c.filter((d) => d !== path)))
  const toggleOpen = (path: string) =>
    setExpanded((e) => {
      const next = new Set(e)
      if (!next.delete(path)) next.add(path)
      return next
    })

  const unchanged = enabled ? sparse?.cone === true && sameList(sparse.paths, dirs) : sparse === null
  const canApply = !busy && !unchanged && (!enabled || dirs.length > 0)

  const apply = async () => {
    const outside = changesOutside(repo.status, enabled ? dirs : null)
    if (outside.length > 0) {
      const impact: ImpactLine[] = outside.slice(0, SHOWN_CHANGES).map((p) => ({ text: p, tone: 'muted' }))
      if (outside.length > SHOWN_CHANGES) impact.push({ text: `and ${outside.length - SHOWN_CHANGES} more`, tone: 'muted' })
      const ok = await confirm(
        `${outside.length} changed file${outside.length === 1 ? ' is' : 's are'} outside the chosen folders`,
        'Git keeps files with uncommitted changes on disk rather than lose them, so their folders stay in the work tree. Commit or stash them first to leave those folders out cleanly.',
        { confirmLabel: 'Apply anyway', impact: Promise.resolve(impact) }
      )
      if (!ok) return
    }
    setBusy(true)
    const label = !enabled ? 'Checking out every folder' : sparse ? 'Changing the sparse checkout' : 'Turning on sparse checkout'
    const ok = await run(label, (r) => (enabled ? window.git.sparseCheckout(r, 'set', dirs) : window.git.sparseCheckout(r, 'disable', [])), {
      log: false,
      success: enabled ? `Checked out ${dirs.length} folder${dirs.length === 1 ? '' : 's'}` : 'Every folder is checked out'
    })
    setBusy(false)
    if (ok) setModal(null)
  }

  return (
    <Modal
      title="Sparse checkout"
      onClose={close}
      width={560}
      footer={
        <>
          <button className="btn" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" disabled={!canApply} onClick={() => void apply()}>
            {busy ? 'Applying…' : 'Apply'}
          </button>
        </>
      }
    >
      <label className="check">
        <input type="checkbox" checked={enabled} disabled={busy} onChange={(e) => setEnabled(e.target.checked)} />
        Check out only some folders
      </label>
      <span className="field-hint">
        The other folders leave the work tree; their history stays, and commits still cover the whole repository. Files at the top level are always checked out.
      </span>
      {sparse && !sparse.cone && (
        <div className="field-warning">
          This repository uses sparse patterns ({sparse.paths.length}). Applying switches it to folders (cone mode) with the folders chosen here.
        </div>
      )}
      {enabled && (
        <div className="sparse-picker">
          <input
            type="search"
            placeholder="Filter folders"
            aria-label="Filter folders"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="sparse-tree" role="tree" aria-label="Folders" aria-multiselectable>
            {loadError ? (
              <div className="form-error">{loadError}</div>
            ) : folders === null ? (
              <div className="muted">Loading folders…</div>
            ) : rows.length === 0 ? (
              <div className="muted">{filter ? 'No folder matches.' : 'This repository has no folders.'}</div>
            ) : (
              rows.map((row) => {
                const parent = coveredBy(row.path)
                const on = dirs.includes(row.path) || !!parent
                return (
                  <div key={row.path} className="sparse-row" role="treeitem" aria-selected={on} aria-level={row.depth + 1} aria-expanded={row.hasChildren ? expanded.has(row.path) : undefined} style={{ paddingLeft: 4 + row.depth * 16 }}>
                    {row.hasChildren ? (
                      <button className="sparse-twisty" aria-label={expanded.has(row.path) ? `Collapse ${row.name}` : `Expand ${row.name}`} onClick={() => toggleOpen(row.path)}>
                        <Icon name={expanded.has(row.path) ? 'chevron-down' : 'chevron-right'} size={12} />
                      </button>
                    ) : (
                      <span className="sparse-twisty" />
                    )}
                    <label className="check" title={parent ? `Included with ${parent}` : row.path}>
                      <input type="checkbox" checked={on} disabled={!!parent || busy} onChange={(e) => toggle(row.path, e.target.checked)} />
                      <Icon name="folder" size={12} />
                      <span className="mono">{row.name}</span>
                    </label>
                  </div>
                )
              })
            )}
          </div>
          <div className="sparse-chosen muted">
            {dirs.length === 0 ? 'No folder chosen: only the top-level files would stay.' : `${dirs.length} folder${dirs.length === 1 ? '' : 's'}: ${dirs.join(', ')}`}
          </div>
        </div>
      )}
    </Modal>
  )
}

function sameList(a: string[], b: string[]): boolean {
  const x = [...a].sort()
  const y = [...b].sort()
  return x.length === y.length && x.every((v, i) => v === y[i])
}
