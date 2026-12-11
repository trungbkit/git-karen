import { useEffect, useState } from 'react'
import { isCancelled } from '@shared/types'
import { useStore } from '../state/store'
import { Modal } from '../ui/Modal'
import { joinPath } from '../util/format'
import { reduceProgress, type OperationProgress } from '../util/progress'
import { ProgressBar, progressText } from '../ui/Progress'
import { describeAdvanced, isPartial, loadAdvanced, saveAdvanced, toCloneOptions, type CloneAdvanced } from '../util/cloneOptions'
import '../styles/shell.css'

/** Derive a folder name from a clone URL: https://host/a/b.git -> b */
export function repoNameFromUrl(url: string): string {
  const trimmed = url.trim().replace(/[\\/]+$/, '').replace(/\.git$/, '')
  const last = trimmed.split(/[/:\\]/).pop() ?? ''
  return last
}

function DirPicker({ value, onChange, title }: { value: string; onChange(v: string): void; title: string }) {
  return (
    <div className="dir-picker">
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="/path/to/folder" />
      <button
        className="btn"
        onClick={async () => {
          const dir = await window.app.pickDirectory(title)
          if (dir) onChange(dir)
        }}
      >
        Browse…
      </button>
    </div>
  )
}

export function CloneModal() {
  const modal = useStore((s) => s.modal)
  if (modal?.kind !== 'clone') return null
  return <CloneForm />
}

function CloneForm() {
  const setModal = useStore((s) => s.setModal)
  const openRepo = useStore((s) => s.openRepo)
  const [url, setUrl] = useState('')
  const [parent, setParent] = useState('')
  const [name, setName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  const [progress, setProgress] = useState<OperationProgress | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [advanced, setAdvanced] = useState<CloneAdvanced>(loadAdvanced)
  const [showAdvanced, setShowAdvanced] = useState(() => isPartial(advanced))
  const options = toCloneOptions(advanced)

  useEffect(() => {
    if (!nameTouched) setName(repoNameFromUrl(url))
  }, [url, nameTouched])

  useEffect(() => window.app.onProgress((e) => e.op === 'clone' && setProgress((p) => reduceProgress(p, 'clone', e.message))), [])

  const dest = parent && name ? joinPath(parent, name) : ''
  const close = () => !busy && setModal(null)
  // stops the clone (the backend removes the partial folder); the dialog stays open with the form as it was
  const cancelClone = () => void window.git.cancelOperation(dest)
  const submit = async () => {
    if (!url.trim() || !dest) return
    if (options.error) {
      setShowAdvanced(true)
      setError(options.error)
      return
    }
    saveAdvanced(advanced)
    setBusy(true)
    setError(null)
    setProgress(undefined)
    try {
      const info = await window.git.clone(url.trim(), dest, options.opts)
      setModal(null)
      await openRepo(info.path)
    } catch (e) {
      if (!isCancelled(e)) setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Clone a repository"
      onClose={close}
      width={560}
      footer={
        <>
          <button className="btn" onClick={busy ? cancelClone : close}>
            {busy ? 'Stop clone' : 'Cancel'}
          </button>
          <button className="btn primary" disabled={busy || !url.trim() || !dest} onClick={() => void submit()}>
            {busy ? 'Cloning…' : 'Clone'}
          </button>
        </>
      }
    >
      <div className="field">
        <label>Repository URL</label>
        <input autoFocus value={url} placeholder="https://github.com/owner/repo.git or git@host:owner/repo.git" onChange={(e) => setUrl(e.target.value)} />
      </div>
      <div className="field">
        <label>Where to clone to</label>
        <DirPicker value={parent} onChange={setParent} title="Choose a parent folder" />
      </div>
      <div className="field">
        <label>Folder name</label>
        <input
          value={name}
          onChange={(e) => {
            setNameTouched(true)
            setName(e.target.value)
          }}
        />
      </div>
      {dest && <div className="muted mono modal-note">{dest}</div>}
      <CloneAdvancedFields value={advanced} onChange={setAdvanced} open={showAdvanced} onToggle={setShowAdvanced} disabled={busy} />
      {busy && (
        <div className="clone-progress">
          <ProgressBar value={progress?.overall ?? null} label="Clone progress" />
          <div className="progress-line mono">
            {progress
              ? [progress.overall !== null && `${progress.overall}%`, progressText(progress), progress.detail].filter(Boolean).join(' · ')
              : 'Starting clone…'}
          </div>
        </div>
      )}
      {error && <div className="form-error">{error}</div>}
    </Modal>
  )
}

function CloneAdvancedFields({
  value,
  onChange,
  open,
  onToggle,
  disabled
}: {
  value: CloneAdvanced
  onChange(v: CloneAdvanced): void
  open: boolean
  onToggle(open: boolean): void
  disabled: boolean
}) {
  const set = (patch: Partial<CloneAdvanced>) => onChange({ ...value, ...patch })
  const summary = describeAdvanced(value)
  return (
    <details className="clone-advanced" open={open} onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary>
        Advanced{!open && summary && <span className="clone-advanced-summary"> — {summary}</span>}
      </summary>
      <fieldset className="clone-advanced-body" disabled={disabled}>
        <div className="field">
          <span className="field-label" id="clone-history">
            History
          </span>
          <div className="clone-history" role="radiogroup" aria-labelledby="clone-history">
            <label className="check">
              <input type="radio" name="clone-history" checked={value.history === 'full'} onChange={() => set({ history: 'full' })} />
              Full
            </label>
            <label className="check">
              <input type="radio" name="clone-history" checked={value.history === 'depth'} onChange={() => set({ history: 'depth' })} />
              Last
              <input
                className="clone-depth"
                type="number"
                min={1}
                max={1_000_000}
                aria-label="Number of commits"
                value={value.depth}
                onFocus={() => set({ history: 'depth' })}
                onChange={(e) => set({ history: 'depth', depth: e.target.value })}
              />
              commits
            </label>
            <label className="check">
              <input type="radio" name="clone-history" checked={value.history === 'since'} onChange={() => set({ history: 'since' })} />
              Since
              <input
                type="date"
                aria-label="History since"
                value={value.since}
                onFocus={() => set({ history: 'since' })}
                onChange={(e) => set({ history: 'since', since: e.target.value })}
              />
            </label>
          </div>
          <span className="field-hint">A shallow clone downloads only recent commits. The graph shows where history stops, and you can fetch more later.</span>
        </div>
        <div className="field">
          <label className="check">
            <input type="checkbox" checked={value.singleBranch} onChange={(e) => set({ singleBranch: e.target.checked })} />
            Only this branch
          </label>
          <input
            value={value.branch}
            placeholder="Default branch"
            aria-label="Branch to check out"
            onChange={(e) => set({ branch: e.target.value })}
          />
          <span className="field-hint">
            {value.singleBranch
              ? 'Downloads this branch only (leave empty for the default branch); later fetches stay on it.'
              : 'The branch to check out; leave empty for the default branch. Every branch is downloaded.'}
          </span>
        </div>
        <div className="field">
          <label htmlFor="clone-folders">Only these folders</label>
          <textarea
            id="clone-folders"
            className="mono"
            rows={3}
            placeholder={'One folder per line, e.g.\nsrc\ndocs/guide'}
            value={value.folders}
            onChange={(e) => set({ folders: e.target.value })}
          />
          <span className="field-hint">
            Sparse checkout: only these folders (and the files at the top level) are written to disk. Change the list later from Repository › Sparse Checkout….
          </span>
        </div>
        <div className="field">
          <label className="check">
            <input type="checkbox" checked={value.blobless || value.folders.trim() !== ''} disabled={value.folders.trim() !== ''} onChange={(e) => set({ blobless: e.target.checked })} />
            Download file contents on demand
          </label>
          <span className="field-hint">
            Gets every commit but only the file contents checked out; older contents download when you open them (needs the network then).
            {value.folders.trim() !== '' && ' Always on with a folder list.'}
          </span>
        </div>
      </fieldset>
    </details>
  )
}

export function InitModal() {
  const modal = useStore((s) => s.modal)
  if (modal?.kind !== 'init') return null
  return <InitForm />
}

function InitForm() {
  const setModal = useStore((s) => s.setModal)
  const openRepo = useStore((s) => s.openRepo)
  const defaultBranch = useStore((s) => s.prefs.defaultBranchName)
  const [parent, setParent] = useState('')
  const [name, setName] = useState('')
  const [branch, setBranch] = useState(defaultBranch || 'main')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const dest = parent && name.trim() ? joinPath(parent, name.trim()) : ''
  const close = () => !busy && setModal(null)
  const submit = async () => {
    if (!dest) return
    setBusy(true)
    setError(null)
    try {
      const info = await window.git.init(dest, branch.trim() || undefined)
      setModal(null)
      await openRepo(info.path)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Initialize a repository"
      onClose={close}
      width={520}
      footer={
        <>
          <button className="btn" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !dest} onClick={() => void submit()}>
            Create repository
          </button>
        </>
      }
    >
      <div className="field">
        <label>Name</label>
        <input autoFocus value={name} placeholder="my-project" onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label>Initialize in</label>
        <DirPicker value={parent} onChange={setParent} title="Choose a parent folder" />
      </div>
      <div className="field">
        <label>Default branch name</label>
        <input value={branch} onChange={(e) => setBranch(e.target.value)} />
      </div>
      {dest && <div className="muted mono modal-note">{dest}</div>}
      {error && <div className="form-error">{error}</div>}
    </Modal>
  )
}
