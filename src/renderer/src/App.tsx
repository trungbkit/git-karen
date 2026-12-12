import { useEffect, type CSSProperties } from 'react'
import { useActiveRepo, useStore, WORKSPACE_TAB } from './state/store'
import { TabsBar } from './components/TabsBar'
import { Toolbar } from './components/Toolbar'
import { LeftPanel } from './components/LeftPanel'
import { RightPanel } from './components/RightPanel'
import { StatusBar } from './components/StatusBar'
import { Welcome } from './components/Welcome'
import { Graph } from './graph/Graph'
import { DiffView } from './components/DiffView'
import { ConflictView } from './components/ConflictView'
import { RebasePanel } from './components/RebasePanel'
import { FileHistoryView } from './components/FileHistoryView'
import { ReflogView } from './components/ReflogView'
import { CompareView } from './components/CompareView'
import { AiReportView } from './components/AiReportView'
import { FileExplorer } from './components/FileExplorer'
import { TerminalPanel } from './components/TerminalPanel'
import { useTerminals } from './state/terminals'
import { FuzzyFinder } from './components/FuzzyFinder'
import { Modals } from './components/Modals'
import { useKeybindings } from './keybindings'
import { useAutoFetch } from './state/autoFetch'
import { Toasts } from './ui/Toasts'
import { DialogHost } from './ui/dialogs'
import { ContextMenuHost } from './ui/ContextMenu'
import { Splitter } from './ui/Splitter'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { DEFAULT_PREFERENCES } from '@shared/types'
import { WorkspaceView } from './components/WorkspaceView'
import { AskPassDialog } from './components/AskPassDialog'
import { useAskPassEvents } from './state/askpass'
import { useFileDragHint, useOpenRequests } from './actions/openActions'
import { useMenuBarAgents } from './actions/agentActions'
import { applyAppearance, fontStack } from './ui/appearance'
import { SeasonalOverlay } from './ui/seasonal'
import { syncWindowBackground, useSystemAppearance, useWindowActive } from './ui/systemAppearance'
// installs the explained git error toasts (with fixes) into the store's `run`
import './actions/errorActions'
import { useProgressEvents } from './state/progress'
import { useAgentUsagePolling } from './state/agentUsage'
import { useUpdateEvents } from './state/updates'

export function App() {
  const init = useStore((s) => s.init)
  const ready = useStore((s) => s.ready)
  const theme = useStore((s) => s.prefs.theme)
  const accentColor = useStore((s) => s.prefs.accentColor)
  const density = useStore((s) => s.prefs.density)
  const islandLayout = useStore((s) => s.prefs.islandLayout)
  const uiStyle = useStore((s) => s.prefs.uiStyle)
  const hudGlow = useStore((s) => s.prefs.hudGlow)
  const hudGrid = useStore((s) => s.prefs.hudGrid)
  const hudScanlines = useStore((s) => s.prefs.hudScanlines)
  const hudMotion = useStore((s) => s.prefs.hudMotion)
  const xmasDecor = useStore((s) => s.prefs.xmasDecor)
  const fontSize = useStore((s) => s.prefs.fontSize)
  const uiFont = useStore((s) => s.prefs.uiFont)
  const monoFont = useStore((s) => s.prefs.monoFont)
  const showLeft = useStore((s) => s.showLeftPanel)
  const showRight = useStore((s) => s.showDetailPanel)
  const leftWidth = useStore((s) => s.prefs.leftPanelWidth)
  const rightWidth = useStore((s) => s.prefs.rightPanelWidth)
  const setPrefs = useStore((s) => s.setPrefs)
  const repo = useActiveRepo()
  const showTerminal = useTerminals((s) => s.visible)

  useEffect(() => {
    void init()
  }, [init])

  const system = useSystemAppearance()
  useWindowActive()

  useEffect(() => {
    // 'system' follows the OS setting live: the media query fires when it changes
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      void applyAppearance({ theme, accentColor, density, uiStyle, hudGlow, hudGrid, hudScanlines, hudMotion, xmasDecor }, mq.matches, system).then(
        (applied) => applied && syncWindowBackground()
      )
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme, accentColor, density, uiStyle, hudGlow, hudGrid, hudScanlines, hudMotion, xmasDecor, system])

  useEffect(() => {
    document.documentElement.style.setProperty('--font-size', `${fontSize}px`)
  }, [fontSize])

  useEffect(() => {
    const s = document.documentElement.style
    s.setProperty('--font-ui', fontStack(uiFont ?? '', 'var(--font-ui-default)'))
    s.setProperty('--font-mono', fontStack(monoFont ?? '', 'var(--font-mono-default)'))
  }, [uiFont, monoFont])

  useKeybindings()
  useAutoFetch()
  useOpenRequests()
  useProgressEvents()
  useUpdateEvents()
  useAgentUsagePolling()
  useAskPassEvents()
  useMenuBarAgents()
  const draggingFiles = useFileDragHint()
  const workspaceTab = useStore((s) => s.activeTab === WORKSPACE_TAB)
  // a dialog that failed clears once another one opens (or none)
  const modalKind = useStore((s) => s.modal?.kind ?? null)
  const setModal = useStore((s) => s.setModal)

  if (!ready) return null

  return (
    <div className="app">
      <TabsBar />
      {repo ? (
        <>
          <Toolbar repo={repo} />
          <div className={islandLayout ? 'app-body island' : 'app-body'} style={{ '--left-w': `${leftWidth}px`, '--right-w': `${rightWidth}px` } as CSSProperties}>
            {showLeft && (
              <ErrorBoundary region="The left panel" resetKey={repo.path} className="panel-left">
                <LeftPanel repo={repo} />
              </ErrorBoundary>
            )}
            {showLeft && (
              <Splitter
                side="left"
                cssVar="--left-w"
                width={leftWidth}
                min={180}
                defaultWidth={DEFAULT_PREFERENCES.leftPanelWidth}
                onCommit={(w) => void setPrefs({ leftPanelWidth: w })}
              />
            )}
            <div className="center">
              <ErrorBoundary region="The center view" resetKey={`${repo.path}\n${repo.center.kind}`} className="error-boundary-fill">
                {repo.center.kind === 'graph' && <Graph repo={repo} />}
                {repo.center.kind === 'diff' && <DiffView repo={repo} target={repo.center.target} cwd={repo.center.cwd} />}
                {repo.center.kind === 'conflict' && <ConflictView repo={repo} path={repo.center.path} compose={repo.center.compose} />}
                {repo.center.kind === 'rebase' && <RebasePanel repo={repo} onto={repo.center.onto} shas={repo.center.shas} />}
                {repo.center.kind === 'history' && <FileHistoryView repo={repo} path={repo.center.path} blame={repo.center.blame} />}
                {repo.center.kind === 'reflog' && <ReflogView repo={repo} />}
                {repo.center.kind === 'compare' && <CompareView repo={repo} from={repo.center.from} to={repo.center.to} />}
                {repo.center.kind === 'ai' && <AiReportView repo={repo} task={repo.center.task} />}
                {repo.center.kind === 'files' && <FileExplorer repo={repo} path={repo.center.path} />}
              </ErrorBoundary>
              {showTerminal && (
                <ErrorBoundary region="The terminal" resetKey={repo.path}>
                  <TerminalPanel key={repo.path} repo={repo} />
                </ErrorBoundary>
              )}
            </div>
            {showRight && (
              <Splitter
                side="right"
                cssVar="--right-w"
                width={rightWidth}
                min={280}
                defaultWidth={DEFAULT_PREFERENCES.rightPanelWidth}
                onCommit={(w) => void setPrefs({ rightPanelWidth: w })}
              />
            )}
            {showRight && (
              <ErrorBoundary region="The details panel" resetKey={repo.path} className="panel-right">
                <RightPanel repo={repo} />
              </ErrorBoundary>
            )}
          </div>
        </>
      ) : workspaceTab ? (
        <ErrorBoundary region="The workspace view" className="error-boundary-fill">
          <WorkspaceView />
        </ErrorBoundary>
      ) : (
        <ErrorBoundary region="The welcome screen" className="error-boundary-fill">
          <Welcome />
        </ErrorBoundary>
      )}
      <StatusBar repo={repo} />
      <FuzzyFinder />
      <ErrorBoundary region="The dialog" resetKey={modalKind} className="error-boundary-overlay" dismiss={{ label: 'Close', run: () => setModal(null) }}>
        <Modals />
      </ErrorBoundary>
      <DialogHost />
      <ErrorBoundary region="The sign-in dialog">
        <AskPassDialog />
      </ErrorBoundary>
      <ContextMenuHost />
      <Toasts />
      <SeasonalOverlay />
      {draggingFiles && (
        <div className="drop-hint">
          <span>Drop a folder or file to open its repository</span>
        </div>
      )}
    </div>
  )
}
