// Rows of the left panel's "Pull requests" section: mine, waiting for my review, and all open, from the hosting API with
// the user's token. Shown only for repos on GitHub or GitLab. The panel lists the rows (`util/leftPanelRows.ts`); the
// list itself comes from `usePullRequests` (`state/hosting.ts`).
import type { MouseEvent } from 'react'
import type { PullRequest } from '@shared/integrations'
import type { RepoTab } from '../state/store'
import { useHosting } from '../state/hosting'
import { checkoutPullRequest, openCreatePullRequest, pullRequestMenuItems, revealPullRequest } from '../actions/hostingActions'
import { showContextMenu } from '../ui/ContextMenu'
import { Icon } from '../ui/Icon'
import { relativeTime } from '../util/format'
import type { RowAttrs } from '../util/leftPanelRows'
import { CiIcon } from '../graph/CiBadge'
import '../styles/hosting.css'

/** Buttons of the section header: refresh (when connected) and create. */
export function PullRequestsHeaderButtons({ repo, connected, loading }: { repo: string; connected: boolean; loading: boolean }) {
  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.stopPropagation()
    fn()
  }
  return (
    <>
      {connected && (
        <button className="icon-btn lp-add" title="Refresh" aria-label="Refresh pull requests" onClick={stop(() => void useHosting.getState().loadPrs(repo))}>
          <Icon name="refresh" size={12} className={loading ? 'spin' : undefined} />
        </button>
      )}
      <button className="icon-btn lp-add" title="Create pull request" aria-label="Create pull request" onClick={stop(() => openCreatePullRequest())}>
        <Icon name="plus" size={12} />
      </button>
    </>
  )
}

export function PullRequestRow({ repo, pr, attrs }: { repo: RepoTab; pr: PullRequest; attrs: RowAttrs }) {
  const updated = Date.parse(pr.updatedAt)
  const tip = [
    `#${pr.number} ${pr.title}`,
    `${pr.headRepo && !pr.sameRepo ? `${pr.headRepo}:` : ''}${pr.headBranch} → ${pr.baseBranch}`,
    `by ${pr.author}${Number.isNaN(updated) ? '' : `, updated ${relativeTime(updated)}`}`,
    pr.reviewers.length ? `Reviewers: ${pr.reviewers.join(', ')}` : '',
    `Double-click to check out${pr.url.includes('/pull/') ? ' · right-click to review, merge or read check logs' : ''}`
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <div
      {...attrs}
      className="lp-row lp-pr"
      role="treeitem"
      aria-label={`#${pr.number} ${pr.title}, by ${pr.author}${pr.draft ? ', draft' : ''}${pr.checks ? `, checks ${pr.checks}` : ''}`}
      style={{ ...attrs.style, paddingLeft: 24 }}
      title={tip}
      onClick={() => revealPullRequest(repo, pr)}
      onDoubleClick={() => void checkoutPullRequest(repo, pr)}
      onContextMenu={(e) => showContextMenu(e, pullRequestMenuItems(repo, pr))}
    >
      {pr.checks ? <CiIcon state={pr.checks} /> : <Icon name="pull-request" size={13} />}
      <span className="lp-pr-num">#{pr.number}</span>
      <span className="ellipsis lp-name">{pr.title}</span>
      {pr.draft && <span className="lp-pr-draft">draft</span>}
      <span className="lp-pr-author">{pr.author}</span>
    </div>
  )
}
