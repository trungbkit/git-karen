import { useMemo, useState } from 'react'
import type { Ref } from '@shared/types'
import { useActiveRepo, useStore, type RepoTab } from '../state/store'
import { Modal } from '../ui/Modal'
import { Icon } from '../ui/Icon'
import { validateRefName } from '../ui/dialogs'
import { remoteBranchName } from '../actions/refActions'
import { suggestWorktreePath, worktreeLabel } from '../actions/worktreeActions'
import { basename, joinPath, shortSha } from '../util/format'
import { AGENTS, agentDef, type AgentId } from '../agents/agents'
import { startAgent, useAgentAvailability } from '../actions/agentActions'
import '../styles/shell.css'

export function WorktreeModal() {
  const modal = useStore((s) => s.modal)
  const repo = useActiveRepo()
  if (modal?.kind !== 'worktree' || !repo) return null
  return <WorktreeForm repo={repo} initialRef={modal.ref} initialAgent={modal.agent} />
}

interface RefPlan {
  /** The ref the user typed resolved against the repo's refs */
  ref?: Ref
  /** Branch name to suggest for a new branch */
  suggestion: string
  /** Why a new branch is required, if it is */
  needsBranch: string | null
  /** What happens when no new branch is given */
  note: string | null
}

function plan(repo: RepoTab, value: string): RefPlan {
  const v = value.trim()
  const ref = repo.refs.find((r) => r.type !== 'stash' && r.type !== 'head' && (r.name === v || r.fullName === v))
  if (ref?.type === 'local') {
    const holder = repo.worktrees.find((wt) => wt.branch === ref.name)
    if (holder)
      return {
        ref,
        suggestion: '',
        needsBranch: `${ref.name} is already checked out in ${holder.path === repo.path ? 'this worktree' : worktreeLabel(holder) + ' (' + holder.path + ')'}. Enter a new branch name.`,
        note: null
      }
    return { ref, suggestion: '', needsBranch: null, note: `Checks out ${ref.name}.` }
  }
  if (ref?.type === 'remote') {
    const local = remoteBranchName(ref)
    const exists = repo.refs.some((r) => r.type === 'local' && r.name === local)
    return {
      ref,
      suggestion: exists ? '' : local,
      needsBranch: null,
      note: exists ? `A local ${local} already exists; without a new branch the worktree gets a detached HEAD.` : null
    }
  }
  const label = ref?.type === 'tag' ? ref.name : /^[0-9a-f]{7,40}$/i.test(v) ? shortSha(v) : v
  return { ref, suggestion: '', needsBranch: null, note: v ? `Without a new branch, ${label} is checked out as a detached HEAD.` : null }
}

/** Branch suggested for an agent's worktree, e.g. claude/1209-1430 */
function agentBranch(agent: AgentId, now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${agentDef(agent).program}/${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`
}

function WorktreeForm({ repo, initialRef, initialAgent }: { repo: RepoTab; initialRef?: string; initialAgent?: AgentId }) {
  const setModal = useStore((s) => s.setModal)
  const { run, openRepo } = useStore.getState()
  const [refValue, setRefValue] = useState(initialRef ?? repo.status?.branch ?? 'HEAD')
  const p = useMemo(() => plan(repo, refValue), [repo, refValue])
  const [branch, setBranch] = useState('')
  const [branchTouched, setBranchTouched] = useState(false)
  const [pathValue, setPathValue] = useState<string | null>(null)
  const [lock, setLock] = useState(false)
  const [agent, setAgent] = useState<AgentId | ''>(initialAgent ?? '')
  // an agent runs in this tab's terminal, next to the graph that shows the worktree's changes
  const [open, setOpen] = useState(!initialAgent)
  const [busy, setBusy] = useState(false)
  const found = useAgentAvailability((s) => s.found)
  const [stamp] = useState(() => new Date())

  const newBranch = branchTouched ? branch : p.suggestion || (agent ? agentBranch(agent, stamp) : '')
  const nameForPath = newBranch.trim() || (p.ref ? (p.ref.type === 'remote' ? remoteBranchName(p.ref) : p.ref.name) : refValue.trim())
  const path = pathValue ?? suggestWorktreePath(repo, nameForPath)

  const branchError = newBranch.trim()
    ? (validateRefName(newBranch.trim()) ?? (repo.refs.some((r) => r.type === 'local' && r.name === newBranch.trim()) ? `A local branch ${newBranch.trim()} already exists` : null))
    : p.needsBranch
  const pathError = !path.trim() ? 'Choose a folder' : repo.worktrees.some((wt) => wt.path === path.trim()) ? 'A worktree already uses this folder' : null
  const insideRepo = path.trim().startsWith(repo.path + '/')
  const invalid = !refValue.trim() || !!branchError || !!pathError || busy

  const refOptions = useMemo(
    () =>
      repo.refs
        .filter((r) => r.type === 'local' || r.type === 'tag' || (r.type === 'remote' && !r.name.endsWith('/HEAD')))
        .map((r) => r.name),
    [repo.refs]
  )

  const close = () => !busy && setModal(null)
  const submit = async () => {
    if (invalid) return
    setBusy(true)
    const target = path.trim()
    const ok = await run('Creating worktree', (r) => window.git.worktreeAdd(r, target, refValue.trim(), newBranch.trim() || undefined, lock), {
      success: 'Worktree created'
    })
    setBusy(false)
    if (!ok) return
    setModal(null)
    const opened = open && (await openRepo(target).then(() => true, () => false))
    if (agent) {
      if (opened) startAgent(target, agent)
      else startAgent(repo.path, agent, { cwd: target, label: newBranch.trim() || basename(target) })
    }
  }

  return (
    <Modal
      title={
        <span className="wt-modal-title">
          <Icon name="worktree" size={15} /> {agent ? `Start ${agentDef(agent).name} in a new worktree` : 'Create worktree'}
        </span>
      }
      onClose={close}
      width={560}
      footer={
        <>
          <button className="btn" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" disabled={invalid} onClick={() => void submit()}>
            {busy ? 'Creating…' : agent ? `Create and start ${agentDef(agent).name}` : 'Create worktree'}
          </button>
        </>
      }
    >
      <div className="field">
        <label>Reference to check out</label>
        <input
          autoFocus
          list="kc-worktree-refs"
          value={refValue}
          placeholder="Branch, tag or commit"
          onChange={(e) => setRefValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
        <datalist id="kc-worktree-refs">
          {refOptions.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
      </div>
      <div className="field">
        <label>New branch to create {p.needsBranch ? '' : '(optional)'}</label>
        <input
          value={newBranch}
          placeholder={p.suggestion || 'Leave empty to check out the reference'}
          onChange={(e) => {
            setBranchTouched(true)
            setBranch(e.target.value)
          }}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
        {branchError ? <span className="field-error">{branchError}</span> : p.note && !newBranch.trim() && <span className="field-hint">{p.note}</span>}
      </div>
      <div className="field">
        <label>Working directory</label>
        <div className="dir-picker">
          <input value={path} onChange={(e) => setPathValue(e.target.value)} placeholder="/path/to/worktree" />
          <button
            className="btn"
            onClick={async () => {
              // pick the parent folder; the worktree gets its own sub-folder in it
              const dir = await window.app.pickDirectory('Choose where to put the worktree')
              if (dir) setPathValue(joinPath(dir, basename(path) || 'worktree'))
            }}
          >
            Browse…
          </button>
        </div>
        {pathError ? (
          <span className="field-error">{pathError}</span>
        ) : (
          insideRepo && <span className="field-warning">The folder is inside this repository's working directory. Make sure it is ignored in .gitignore.</span>
        )}
      </div>
      <div className="field">
        <label>Coding agent</label>
        <select value={agent} onChange={(e) => setAgent(e.target.value as AgentId | '')}>
          <option value="">None</option>
          {AGENTS.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {found && !found[a.id] ? ' (not found on PATH)' : ''}
            </option>
          ))}
        </select>
        {agent && (
          <span className="field-hint">
            {open ? 'Starts in the terminal of the new tab.' : "Starts in this tab's terminal, inside the new worktree. Its changes show as a WIP row in the graph."}
          </span>
        )}
      </div>
      <label className="check">
        <input type="checkbox" checked={lock} onChange={(e) => setLock(e.target.checked)} />
        Lock this worktree (it will not be pruned)
      </label>
      <label className="check">
        <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />
        Open the worktree in a new tab
      </label>
    </Modal>
  )
}
