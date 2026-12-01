import { useEffect, useRef, useState } from 'react'

import type { ProjectRecord, SessionRecord } from '../../../shared/contracts'
import newFolderIconUrl from '../assets/new_folder.svg'
import closeIconUrl from '../assets/close.svg'
import optionsIconUrl from '../assets/options.svg'
import removeIconUrl from '../assets/remove.svg'
import sessionIconUrl from '../assets/session.svg'
import vscodeIconUrl from '../assets/vscode.svg'
import { useTranslation } from '../i18n/use-translation'
import { repoHostIcon } from '../repo-host-icons'
import { sessionKindLabelKey } from '../session-kind-options'
import { isAgentDone, isSessionRestartable } from '../session-status'
import { useAppStore } from '../store/use-app-store'
import ConfirmDialog from './ConfirmDialog'
import AddProjectDialog from './AddProjectDialog'
import IssueRunsDialog from './IssueRunsDialog'
import SessionLauncher from './SessionLauncher'
import SessionSearch from './SessionSearch'
import SettingsDialog from './SettingsDialog'
import SessionFilters, { type SessionStatusFilter } from './SessionFilters'
import SessionRow, { TrashGlyph } from './SessionRow'
import { useDragSort, type DropPlacement } from './use-drag-sort'
import { branchProjectsKey, useProjectBranches } from './use-project-branches'
import { ROW_POPOVER_GAP, useScrollportPopoverLayout } from './use-scrollport-popover'

function FolderGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" className="icon icon-folder">
      <path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6z" fill="currentColor" />
    </svg>
  )
}

function CopyPathGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" className="icon icon-copy-path">
      <path
        d="M9 3h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm0 2v10h8V5H9z"
        fill="currentColor"
      />
      <path d="M5 7v12a2 2 0 0 0 2 2h9v-2H7V7H5z" fill="currentColor" />
    </svg>
  )
}

function AutoResolveGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" className="icon icon-auto-resolve"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 12a8 8 0 0 1 13.6-5.7L20 8M20 4v4h-4M20 12a8 8 0 0 1-13.6 5.7L4 16M4 20v-4h4" />
    </svg>
  )
}

function HistoryGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" className="icon icon-issue-history"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l3 2" />
    </svg>
  )
}

function ResolveNowGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" className="icon icon-resolve-now">
      <path d="M8 5v14l11-7z" fill="currentColor" />
    </svg>
  )
}

function CheckGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" className="icon icon-check project-options-menu-check"
      fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12l4 4L19 7" />
    </svg>
  )
}

/**
 * Left navigation: project actions, search and filters above project groups, with
 * Settings docked at the bottom-left.
 * Each project label and options trigger are sibling buttons, with menu and launcher sibling
 * popovers. Every stopPropagation() call is defensive rather than load-bearing: it keeps a
 * click on an action from ever being interpreted as also activating the row, even if the DOM
 * nesting changes later.
 */
export default function ProjectSidebar() {
  const { t } = useTranslation()
  const platform = useAppStore((state) => state.platform)
  const appState = useAppStore((state) => state.appState)
  const projectBranches = useProjectBranches(branchProjectsKey(appState))
  const capabilities = useAppStore((state) => state.capabilities)
  const activeProjectId = useAppStore((state) => state.activeProjectId)
  const activeSessionId = useAppStore((state) => state.activeSessionId)
  const collapsedProjectIds = useAppStore((state) => state.collapsedProjectIds)
  const toggleProjectCollapsed = useAppStore((state) => state.toggleProjectCollapsed)
  const setProjectsCollapsed = useAppStore((state) => state.setProjectsCollapsed)
  const searchQuery = useAppStore((state) => state.searchQuery)
  const idleAgentSessionIds = useAppStore((state) => state.idleAgentSessionIds)
  const unreadSessionIds = useAppStore((state) => state.unreadSessionIds)
  const creatingSession = useAppStore((state) => state.creatingSession)
  const setSearchQuery = useAppStore((state) => state.setSearchQuery)
  const setActiveProject = useAppStore((state) => state.setActiveProject)
  const reorderProjects = useAppStore((state) => state.reorderProjects)
  const setActiveSession = useAppStore((state) => state.setActiveSession)
  const restoreSession = useAppStore((state) => state.restoreSession)
  const reorderSessions = useAppStore((state) => state.reorderSessions)
  const stopSession = useAppStore((state) => state.stopSession)
  const deleteSession = useAppStore((state) => state.deleteSession)
  const openProjectInVSCode = useAppStore((state) => state.openProjectInVSCode)
  const openProjectFolder = useAppStore((state) => state.openProjectFolder)
  const copyProjectPath = useAppStore((state) => state.copyProjectPath)
  const openProjectRepository = useAppStore((state) => state.openProjectRepository)
  const removeProject = useAppStore((state) => state.removeProject)
  const deleteProjectSessions = useAppStore((state) => state.deleteProjectSessions)
  const createSession = useAppStore((state) => state.createSession)
  const sessionKindPreferences = useAppStore((state) => state.sessionKindPreferences)
  const launcherOpen = useAppStore((state) => state.launcherOpen)
  const openLauncher = useAppStore((state) => state.openLauncher)
  const closeLauncher = useAppStore((state) => state.closeLauncher)
  const issueAutomation = useAppStore((state) => state.issueAutomation)
  const setProjectIssueAutomation = useAppStore((state) => state.setProjectIssueAutomation)
  const resolveIssueNow = useAppStore((state) => state.resolveIssueNow)

  const [pendingDelete, setPendingDelete] = useState<SessionRecord | null>(null)
  const [pendingStop, setPendingStop] = useState<SessionRecord | null>(null)
  const [statusFilter, setStatusFilter] = useState<SessionStatusFilter>('all')
  const [addProjectOpen, setAddProjectOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pendingRemove, setPendingRemove] = useState<ProjectRecord | null>(null)
  const [pendingDeleteAll, setPendingDeleteAll] = useState<ProjectRecord | null>(null)
  const [issueHistoryProject, setIssueHistoryProject] = useState<ProjectRecord | null>(null)
  const [openOptionsProjectId, setOpenOptionsProjectId] = useState<string | null>(null)
  const [launcherFocusRequest, setLauncherFocusRequest] = useState(0)
  const optionsTriggerRef = useRef<HTMLButtonElement | null>(null)
  const optionsMenuRef = useRef<HTMLDivElement | null>(null)
  const projectGroupsRef = useRef<HTMLDivElement | null>(null)
  const searchTriggerRef = useRef<HTMLButtonElement | null>(null)

  const closeProjectOptions = (restoreFocus = false): void => {
    if (restoreFocus) optionsTriggerRef.current?.focus()
    setOpenOptionsProjectId(null)
  }

  // The menu remains inside the sidebar's scrolling project area even when its row sits at
  // the scrollport edge. Dismissal here skips focus restoration on purpose: the trigger it
  // would return focus to has scrolled out of view.
  const optionsMenuLayout = useScrollportPopoverLayout({
    openKey: openOptionsProjectId,
    popoverRef: optionsMenuRef,
    scrollportRef: projectGroupsRef,
    anchorSelector: '[data-project-row]',
    triggerSelector: '.project-options-trigger',
    gap: ROW_POPOVER_GAP,
    onDismiss: () => setOpenOptionsProjectId(null)
  })

  // Project drag-reordering: the whole project row is the drag handle unless the pointer began
  // in the options trigger, menu, or launcher. Dragging is disabled while a session filter is
  // active — the filtered view hides rows, so a drop position would be ambiguous.
  const [draggingProjectId, setDraggingProjectId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ projectId: string; position: 'before' | 'after' } | null>(null)
  const dragOriginIsExemptRef = useRef(false)

  // Focus restoration for the launcher: the project options trigger that opened it gets
  // keyboard/screen-reader focus back when the launcher closes (close button, Escape, or a
  // successful creation collapsing it), instead of focus being dropped to <body>.
  const launcherTriggerRef = useRef<HTMLButtonElement | null>(null)
  const wasLauncherOpenRef = useRef(false)

  // Cmd+T creates an ordinary Shell session, macOS only. Windows has no counterpart: Ctrl+T is a
  // live key inside the shells and agent CLIs we host, and a document-level listener would eat it
  // before the focused terminal ever sees it.
  useEffect(() => {
    if (platform !== 'darwin') return

    const handleShortcut = (event: KeyboardEvent): void => {
      if (
        event.repeat ||
        !event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        (event.code !== 'KeyT' && event.key.toLowerCase() !== 't')
      ) {
        return
      }

      if (!activeProjectId || !sessionKindPreferences.shell.enabled) return
      event.preventDefault()
      void createSession(activeProjectId, 'shell', false)
    }

    document.addEventListener('keydown', handleShortcut)
    return () => document.removeEventListener('keydown', handleShortcut)
  }, [activeProjectId, createSession, platform, sessionKindPreferences])

  useEffect(() => {
    if (launcherOpen) {
      launcherTriggerRef.current
        ?.closest<HTMLElement>('[data-project-row]')
        ?.querySelector<HTMLButtonElement>('[data-launcher-item] button:not(:disabled)')
        // preventScroll for the same reason as the options menu: the launcher is an absolutely
        // positioned popover that can sit outside the scrollport when focus lands on it.
        ?.focus({ preventScroll: true })
    } else if (wasLauncherOpenRef.current && !launcherOpen) {
      launcherTriggerRef.current?.focus()
      launcherTriggerRef.current = null
    }
    wasLauncherOpenRef.current = launcherOpen
  }, [launcherFocusRequest, launcherOpen])

  useEffect(() => {
    if (!openOptionsProjectId) return

    const menu = optionsMenuRef.current
    // preventScroll: this passive effect runs before the placement layout effect's re-render
    // commits, so the menu is still at its provisional "below" offset. Letting the browser
    // scroll it into view would jump the project list and re-enter updateLayout through the
    // scroll listener; the layout effect keeps the menu inside the scrollport by itself.
    menu?.querySelector<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true })

    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (
        target instanceof Node &&
        (menu?.contains(target) || optionsTriggerRef.current?.contains(target))
      ) {
        return
      }
      closeProjectOptions()
    }

    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [openOptionsProjectId])

  useEffect(() => {
    if (openOptionsProjectId && !appState.projects.some((project) => project.id === openOptionsProjectId)) {
      setOpenOptionsProjectId(null)
    }
  }, [appState.projects, openOptionsProjectId])

  // Focus restoration for the delete confirmation: remembers whichever "Delete" button
  // opened it so focus can return there once the dialog closes (Cancel, Escape, or a
  // completed/failed delete that leaves the row in place), instead of being dropped to
  // <body>.
  const pendingDeleteTriggerRef = useRef<HTMLButtonElement | null>(null)
  const pendingStopTriggerRef = useRef<HTMLButtonElement | null>(null)

  const handleRowActivate = (session: SessionRecord): void => {
    if (isSessionRestartable(session)) {
      void restoreSession(session.id)
    } else {
      setActiveSession(session.id, session.projectId)
    }
  }

  // The hook reports a single move; the IPC takes the complete order, so the move is replayed
  // against the persisted list. Sessions in other projects keep their positions, and the drag
  // surface has already confined source and target to the same project.
  const handleSessionMove = (sourceId: string, targetId: string, placement: DropPlacement): void => {
    const orderedIds = appState.sessions.map((session) => session.id).filter((id) => id !== sourceId)
    const targetIndex = orderedIds.indexOf(targetId)
    if (targetIndex === -1) return
    orderedIds.splice(placement === 'before' ? targetIndex : targetIndex + 1, 0, sourceId)
    if (orderedIds.some((id, index) => appState.sessions[index]?.id !== id)) void reorderSessions(orderedIds)
  }

  const sessionSorting = useDragSort('application/x-codeflai-session', handleSessionMove)

  const handleRequestStop = (session: SessionRecord, trigger: HTMLButtonElement): void => {
    pendingStopTriggerRef.current = trigger
    setPendingStop(session)
  }

  const restoreStopTriggerFocus = (): void => {
    pendingStopTriggerRef.current?.focus()
    pendingStopTriggerRef.current = null
  }

  const handleConfirmStop = async (): Promise<void> => {
    if (!pendingStop) return
    const session = pendingStop
    setPendingStop(null)
    await stopSession(session.id)
    restoreStopTriggerFocus()
  }

  const handleCancelStop = (): void => {
    setPendingStop(null)
    restoreStopTriggerFocus()
  }

  const handleRequestDelete = (session: SessionRecord, trigger: HTMLButtonElement): void => {
    pendingDeleteTriggerRef.current = trigger
    setPendingDelete(session)
  }

  const restoreDeleteTriggerFocus = (): void => {
    pendingDeleteTriggerRef.current?.focus()
    pendingDeleteTriggerRef.current = null
  }

  const handleConfirmDelete = async (): Promise<void> => {
    if (!pendingDelete) return
    const session = pendingDelete
    setPendingDelete(null)
    await deleteSession(session.id)
    restoreDeleteTriggerFocus()
  }

  const handleCancelDelete = (): void => {
    setPendingDelete(null)
    restoreDeleteTriggerFocus()
  }

  // "Remove from list" is the one project action that goes through a confirmation: the
  // options menu closes first (returning focus to its trigger, which is also where focus goes
  // back to on Cancel), then the dialog takes over. On confirm the row is gone, so there is
  // nothing to restore focus to.
  const handleRequestRemove = (project: ProjectRecord): void => {
    closeProjectOptions(true)
    setPendingRemove(project)
  }

  const handleConfirmRemove = async (): Promise<void> => {
    if (!pendingRemove) return
    const project = pendingRemove
    setPendingRemove(null)
    await removeProject(project.id)
  }

  const handleCancelRemove = (): void => {
    setPendingRemove(null)
    optionsTriggerRef.current?.focus()
  }

  // "Delete all sessions" has the same shape as removal, except that the project row survives,
  // so focus has somewhere to return to after a confirm as well as after a cancel. The store
  // deletes each session through the ordinary single-session path (stop, dirty-worktree check,
  // record removal), so a worktree with uncommitted changes keeps its session exactly as it
  // would under a one-by-one delete — the dialog says so up front.
  const handleRequestDeleteAll = (project: ProjectRecord): void => {
    closeProjectOptions(true)
    setPendingDeleteAll(project)
  }

  const handleConfirmDeleteAll = async (): Promise<void> => {
    if (!pendingDeleteAll) return
    const project = pendingDeleteAll
    setPendingDeleteAll(null)
    await deleteProjectSessions(project.id)
    optionsTriggerRef.current?.focus()
  }

  const handleCancelDeleteAll = (): void => {
    setPendingDeleteAll(null)
    optionsTriggerRef.current?.focus()
  }

  const pendingDeleteAllCount = pendingDeleteAll
    ? appState.sessions.filter((session) => session.projectId === pendingDeleteAll.id).length
    : 0

  const pendingRemoveSessionCount = pendingRemove
    ? appState.sessions.filter((session) => session.projectId === pendingRemove.id).length
    : 0
  const removePrompt = pendingRemove
    ? pendingRemoveSessionCount > 0
      ? t('sidebar.removeProjectWithSessionsPrompt', { project: pendingRemove.name, count: pendingRemoveSessionCount })
      : t('sidebar.removeProjectPrompt', { project: pendingRemove.name })
    : undefined

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const filtering = normalizedQuery !== '' || statusFilter !== 'all'
  const [resultFolds, setResultFolds] = useState<{ query: string; status: SessionStatusFilter; ids: string[] }>({
    query: normalizedQuery, status: statusFilter, ids: []
  })
  // New criteria reveal matches; folding results never overwrites saved workspace folds.
  if (resultFolds.query !== normalizedQuery || resultFolds.status !== statusFilter) {
    setResultFolds({ query: normalizedQuery, status: statusFilter, ids: [] })
  }
  const dragEnabled = !filtering
  const filteredSessions = appState.sessions.filter((session) => {
    const status = isAgentDone(session, idleAgentSessionIds[session.id] === true) ? 'done' : session.status
    return (statusFilter === 'all' || status === statusFilter) && session.title.toLowerCase().includes(normalizedQuery)
  })
  const matchingProjectIds = new Set(filteredSessions.map((session) => session.projectId))
  const targetProjectIds = appState.projects
    .filter((project) => !filtering || matchingProjectIds.has(project.id))
    .map((project) => project.id)
  const isProjectExpanded = (projectId: string): boolean =>
    !(filtering && matchingProjectIds.has(projectId) ? resultFolds.ids : collapsedProjectIds).includes(projectId)
  const hasExpandedProjects = targetProjectIds.some(isProjectExpanded)
  const foldActionLabel = filtering
    ? t(hasExpandedProjects ? 'sidebar.collapseResults' : 'sidebar.expandResults')
    : t(hasExpandedProjects ? 'sidebar.collapseAllProjects' : 'sidebar.expandAllProjects')

  const toggleAllProjects = (): void => {
    if (filtering) {
      setResultFolds((current) => ({
        ...current,
        ids: hasExpandedProjects
          ? [...new Set([...current.ids, ...targetProjectIds])]
          : current.ids.filter((id) => !targetProjectIds.includes(id))
      }))
    } else {
      setProjectsCollapsed(targetProjectIds, hasExpandedProjects)
    }
  }

  const clearDragState = (): void => {
    dragOriginIsExemptRef.current = false
    setDraggingProjectId(null)
    setDropTarget(null)
  }

  const handleProjectOptionsMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeProjectOptions(true)
      return
    }

    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()

    const menuItems = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)'))
    if (menuItems.length === 0) return

    const activeIndex = menuItems.indexOf(document.activeElement as HTMLButtonElement)
    let nextIndex: number
    switch (event.key) {
      case 'ArrowDown':
        nextIndex = activeIndex === -1 || activeIndex === menuItems.length - 1 ? 0 : activeIndex + 1
        break
      case 'ArrowUp':
        nextIndex = activeIndex <= 0 ? menuItems.length - 1 : activeIndex - 1
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = menuItems.length - 1
        break
      default:
        return
    }
    menuItems[nextIndex]?.focus()
  }

  const handleProjectOptionsMenuBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
      closeProjectOptions()
    }
  }

  const handleRowPointerDownCapture = (event: React.PointerEvent<HTMLDivElement>): void => {
    dragOriginIsExemptRef.current =
      event.target instanceof Element && event.target.closest('[data-project-actions], .project-options-menu, .session-launcher') !== null
  }

  const clearDragOrigin = (): void => {
    dragOriginIsExemptRef.current = false
  }

  const handleRowDragStart = (event: React.DragEvent<HTMLDivElement>, projectId: string): void => {
    if (dragOriginIsExemptRef.current) {
      event.preventDefault()
      event.stopPropagation()
      clearDragState()
      return
    }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', projectId)
    setDraggingProjectId(projectId)
  }

  const handleRowDragOver = (event: React.DragEvent<HTMLDivElement>, projectId: string): void => {
    if (!draggingProjectId || draggingProjectId === projectId) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    if (dropTarget?.projectId !== projectId || dropTarget.position !== position) {
      setDropTarget({ projectId, position })
    }
  }

  const handleRowDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    if (!draggingProjectId || !dropTarget) {
      clearDragState()
      return
    }
    const orderedIds = appState.projects.map((project) => project.id).filter((id) => id !== draggingProjectId)
    const targetIndex = orderedIds.indexOf(dropTarget.projectId)
    if (targetIndex === -1) {
      clearDragState()
      return
    }
    orderedIds.splice(dropTarget.position === 'before' ? targetIndex : targetIndex + 1, 0, draggingProjectId)
    const changed = orderedIds.some((id, index) => appState.projects[index]?.id !== id)
    if (changed) void reorderProjects(orderedIds)
    clearDragState()
  }

  return (
    <aside className="project-sidebar">
      <div className="project-sidebar-header">
        <button
          type="button"
          className="add-project-button"
          aria-label={t('sidebar.addProject')}
          title={t('sidebar.addProject')}
          aria-haspopup="dialog"
          onClick={() => {
            closeProjectOptions()
            closeLauncher()
            setAddProjectOpen(true)
          }}
        >
          <span aria-hidden="true" className="add-project-icon" style={{ maskImage: `url("${newFolderIconUrl}")` }} />
        </button>
        <SessionSearch value={searchQuery} onChange={setSearchQuery} triggerRef={searchTriggerRef} />
        <SessionFilters value={statusFilter} onChange={setStatusFilter} />
        <button
          type="button"
          className="project-fold-toggle"
          aria-label={foldActionLabel}
          title={foldActionLabel}
          disabled={targetProjectIds.length === 0}
          onClick={toggleAllProjects}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d={hasExpandedProjects ? 'm8 3 4 4 4-4M4 10h16M4 14h16m-12 7 4-4 4 4' : 'm8 6 4-4 4 4M4 10h16M4 14h16m-12 4 4 4 4-4'} />
          </svg>
        </button>
      </div>

      {creatingSession && (
        <div className="session-creation-status" role="status" aria-live="polite" aria-atomic="true">
          <span className="session-creation-spinner" aria-hidden="true" />
          <div>
            <span>{t('launcher.creatingSession')}</span>
            <span className="session-creation-project">
              {appState.projects.find((project) => project.id === creatingSession.projectId)?.name}
            </span>
          </div>
        </div>
      )}

      <div className="project-groups" ref={projectGroupsRef} {...sessionSorting.rootProps}>
        {filtering && filteredSessions.length === 0 && (
          <div className="session-filter-empty">
            <p role="status">{t('sidebar.noMatchingSessions')}</p>
            <button type="button" onClick={() => { setSearchQuery(''); setStatusFilter('all'); searchTriggerRef.current?.focus() }}>
              {t('sidebar.clearFilters')}
            </button>
          </div>
        )}
        {appState.projects.map((project) => {
          const expanded = isProjectExpanded(project.id)
          const visibleSessions = filteredSessions.filter((session) => session.projectId === project.id)
          const unreadCount = visibleSessions.filter((session) => unreadSessionIds.includes(session.id)).length
          // Counted over every session, not the filtered view: "Delete all" means all of them.
          const sessionCount = appState.sessions.filter((session) => session.projectId === project.id).length
          const automationOn = issueAutomation.projects.includes(project.id)
          const automationAgent = issueAutomation.agent
          // Why the manual entry is disabled, or null when the agent can run. The switch stays
          // usable either way so a project already on can still be switched off.
          const agentProblem: string | null = !sessionKindPreferences[automationAgent].enabled
            ? t('sidebar.autoResolveAgentOff', { kind: t(sessionKindLabelKey(automationAgent)) })
            : !capabilities[automationAgent].available
              ? capabilities[automationAgent].detail
              : null
          const remoteProblem: string | null = project.repoRemote ? null : t('sidebar.autoResolveNeedsRemote')

          return (
            <section key={project.id} className="project-group">
              {/*
                Plain container: the collapse toggle and options trigger are SIBLING
                <button> elements rather than real buttons nested inside a
                role="button" div. A role="button" element must not have focusable
                descendants (screen readers flatten/misreport that, and it produces two tab
                stops where the accessible tree advertises one), so the label itself is a
                native <button> here and gets keyboard (Enter/Space) activation for free.
              */}
              <div
                className="project-row"
                data-project-row
                draggable={dragEnabled}
                data-dragging={draggingProjectId === project.id ? 'true' : undefined}
                data-drop={dropTarget?.projectId === project.id ? dropTarget.position : undefined}
                onDragStart={(event) => handleRowDragStart(event, project.id)}
                onDragOver={(event) => handleRowDragOver(event, project.id)}
                onDrop={handleRowDrop}
                onDragEnd={clearDragState}
                onPointerDownCapture={handleRowPointerDownCapture}
                onPointerUp={clearDragOrigin}
                onPointerCancel={clearDragOrigin}
              >
                <button
                  type="button"
                  className="project-row-label"
                  aria-expanded={expanded}
                  aria-controls={`project-sessions-${project.id}`}
                  onClick={() => {
                    if (filtering && matchingProjectIds.has(project.id)) {
                      setResultFolds((current) => ({
                        ...current,
                        ids: expanded ? [...current.ids, project.id] : current.ids.filter((id) => id !== project.id)
                      }))
                    } else {
                      toggleProjectCollapsed(project.id)
                    }
                  }}
                >
                  <span className="project-name" title={project.name}>
                    {project.name}
                    {unreadCount > 0 && <span className="project-unread-count" aria-label={t('sidebar.unreadCount', { count: unreadCount })} title={t('sidebar.unreadCount', { count: unreadCount })}>{unreadCount}</span>}
                    {automationOn && (
                      <span className="project-automation-glyph" role="img" aria-label={t('sidebar.autoResolveOn')} title={t('sidebar.autoResolveOn')}>
                        <AutoResolveGlyph />
                      </span>
                    )}
                  </span>
                  <span className="project-path" title={project.path}>
                    {project.path}
                  </span>
                </button>
                <div className="project-actions" data-project-actions>
                  <button
                    type="button"
                    className="project-options-trigger"
                    aria-label={t('sidebar.projectOptions', { project: project.name })}
                    aria-haspopup="menu"
                    aria-expanded={openOptionsProjectId === project.id}
                    onPointerDown={(event) => {
                      if (openOptionsProjectId === project.id) event.preventDefault()
                    }}
                    onClick={(event) => {
                      event.stopPropagation()
                      optionsTriggerRef.current = event.currentTarget
                      if (openOptionsProjectId === project.id) {
                        closeProjectOptions(true)
                      } else {
                        // The launcher anchors to the same row edge as this menu, so it is
                        // dismissed rather than left stacked underneath.
                        closeLauncher()
                        setOpenOptionsProjectId(project.id)
                      }
                    }}
                  >
                    <img
                      src={openOptionsProjectId === project.id ? closeIconUrl : optionsIconUrl}
                      alt=""
                      width={16}
                      height={16}
                      className="icon icon-options"
                    />
                  </button>
                </div>
                {openOptionsProjectId === project.id && (
                  <div
                    className="project-options-menu"
                    role="menu"
                    aria-label={t('sidebar.projectOptions', { project: project.name })}
                    data-placement={optionsMenuLayout.placement}
                    data-clamped={optionsMenuLayout.maxHeight !== null}
                    style={
                      {
                        '--project-options-menu-max-height':
                          optionsMenuLayout.maxHeight === null ? undefined : `${optionsMenuLayout.maxHeight}px`
                      } as React.CSSProperties
                    }
                    ref={optionsMenuRef}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={handleProjectOptionsMenuKeyDown}
                    onBlur={handleProjectOptionsMenuBlur}
                  >
                    <button
                      type="button"
                      className="project-options-menu-item"
                      role="menuitem"
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation()
                        launcherTriggerRef.current = optionsTriggerRef.current
                        setOpenOptionsProjectId(null)
                        setActiveProject(project.id)
                        openLauncher()
                        setLauncherFocusRequest((request) => request + 1)
                      }}
                    >
                      <img src={sessionIconUrl} alt="" width={16} height={16} className="icon icon-session" />
                      {t('sidebar.newSession')}
                    </button>
                    <button
                      type="button"
                      className="project-options-menu-item"
                      role="menuitem"
                      title={capabilities.vscode.available ? undefined : capabilities.vscode.detail}
                      disabled={!capabilities.vscode.available}
                      tabIndex={-1}
                      onPointerDown={(event) => {
                        if (!capabilities.vscode.available) event.preventDefault()
                      }}
                      onClick={(event) => {
                        event.stopPropagation()
                        closeProjectOptions(true)
                        void openProjectInVSCode(project.id)
                      }}
                    >
                      <img src={vscodeIconUrl} alt="" width={16} height={16} className="icon icon-vscode" />
                      {t('sidebar.openInVSCode')}
                    </button>
                    <button
                      type="button"
                      className="project-options-menu-item"
                      role="menuitem"
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation()
                        closeProjectOptions(true)
                        void openProjectFolder(project.id)
                      }}
                    >
                      <FolderGlyph />
                      {t('sidebar.openProjectFolder')}
                    </button>
                    <button
                      type="button"
                      className="project-options-menu-item"
                      role="menuitem"
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation()
                        closeProjectOptions(true)
                        void copyProjectPath(project.id)
                      }}
                    >
                      <CopyPathGlyph />
                      {t('sidebar.copyProjectPath')}
                    </button>
                    {project.repoRemote && (
                      <button
                        type="button"
                        className="project-options-menu-item"
                        role="menuitem"
                        tabIndex={-1}
                        onClick={(event) => {
                          event.stopPropagation()
                          closeProjectOptions(true)
                          void openProjectRepository(project.id)
                        }}
                      >
                        <img
                          src={repoHostIcon(project.repoRemote.host).url}
                          alt=""
                          width={16}
                          height={16}
                          className={repoHostIcon(project.repoRemote.host).className}
                        />
                        {t('sidebar.openRepository')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="project-options-menu-item"
                      role="menuitemcheckbox"
                      aria-checked={automationOn}
                      disabled={remoteProblem !== null}
                      title={remoteProblem ?? agentProblem ?? undefined}
                      tabIndex={-1}
                      onPointerDown={(event) => {
                        if (remoteProblem !== null) event.preventDefault()
                      }}
                      onClick={(event) => {
                        event.stopPropagation()
                        closeProjectOptions(true)
                        setProjectIssueAutomation(project.id, !automationOn)
                      }}
                    >
                      <AutoResolveGlyph />
                      {t('sidebar.autoResolveIssues')}
                      {automationOn && <CheckGlyph />}
                    </button>
                    <button
                      type="button"
                      className="project-options-menu-item"
                      role="menuitem"
                      disabled={remoteProblem !== null || agentProblem !== null}
                      title={remoteProblem ?? agentProblem ?? undefined}
                      tabIndex={-1}
                      onPointerDown={(event) => {
                        if (remoteProblem !== null || agentProblem !== null) event.preventDefault()
                      }}
                      onClick={(event) => {
                        event.stopPropagation()
                        closeProjectOptions(true)
                        void resolveIssueNow(project.id)
                      }}
                    >
                      <ResolveNowGlyph />
                      {t('sidebar.resolveIssueNow')}
                    </button>
                    {/* Always enabled: the history is worth reading even after the project lost
                        its remote or its agent was switched off, which is when it explains most. */}
                    <button
                      type="button"
                      className="project-options-menu-item"
                      role="menuitem"
                      aria-haspopup="dialog"
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation()
                        closeProjectOptions(true)
                        setIssueHistoryProject(project)
                      }}
                    >
                      <HistoryGlyph />
                      {t('sidebar.issueHistory')}
                    </button>
                    <button
                      type="button"
                      className="project-options-menu-item"
                      role="menuitem"
                      disabled={sessionCount === 0}
                      tabIndex={-1}
                      onPointerDown={(event) => {
                        if (sessionCount === 0) event.preventDefault()
                      }}
                      onClick={(event) => {
                        event.stopPropagation()
                        handleRequestDeleteAll(project)
                      }}
                    >
                      <TrashGlyph />
                      {t('sidebar.deleteAllSessions')}
                    </button>
                    <button
                      type="button"
                      className="project-options-menu-item"
                      role="menuitem"
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation()
                        handleRequestRemove(project)
                      }}
                    >
                      <img src={removeIconUrl} alt="" width={16} height={16} className="icon icon-remove icon-mono" />
                      {t('sidebar.removeProject')}
                    </button>
                  </div>
                )}
                {launcherOpen && activeProjectId === project.id && (
                  <SessionLauncher
                    projectId={project.id}
                    scrollportRef={projectGroupsRef}
                    onScrolledOutOfView={() => {
                      // Clearing the remembered trigger suppresses the usual focus restoration:
                      // it has scrolled out of the project list, and refocusing it would scroll
                      // the list back to a row the user just navigated away from.
                      launcherTriggerRef.current = null
                      closeLauncher()
                    }}
                  />
                )}
              </div>

              {expanded && (
                <ul className="session-list" id={`project-sessions-${project.id}`}>
                  {visibleSessions.map((session) => (
                    <SessionRow
                      key={session.id}
                      session={session}
                      active={session.id === activeSessionId}
                      onActivate={() => handleRowActivate(session)}
                      dragProps={{
                        ...sessionSorting.sourceProps(session.id, project.id, dragEnabled),
                        ...sessionSorting.targetProps(session.id, project.id, dragEnabled)
                      }}
                      onRequestStop={(trigger) => handleRequestStop(session, trigger)}
                      onRequestDelete={(trigger) => handleRequestDelete(session, trigger)}
                      onRowHidden={() => searchTriggerRef.current?.focus()}
                      branch={project.repoRoot !== undefined ? (projectBranches ? projectBranches[project.id] ?? null : undefined) : null}
                    />
                  ))}
                </ul>
              )}
            </section>
          )
        })}
      </div>

      <div className="project-sidebar-footer">
        <button
          type="button"
          className="sidebar-settings"
          aria-label={t('titleBar.settings')}
          title={t('titleBar.settings')}
          aria-haspopup="dialog"
          onClick={() => setSettingsOpen(true)}
        >
          <svg
            className="icon"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      {addProjectOpen && <AddProjectDialog onClose={() => setAddProjectOpen(false)} />}

      {/* Deliberately not `destructive`: Stop is reversible — restoring resumes the same
          conversation and the worktree is untouched — so Confirm keeps initial focus and
          Cancel-first focus stays reserved for Delete. */}
      <ConfirmDialog
        open={pendingStop !== null}
        title={t('sidebar.stopSessionTitle')}
        description={pendingStop ? t('sidebar.stopSessionPrompt', { title: pendingStop.title }) : undefined}
        confirmLabel={t('sidebar.stopSession')}
        onConfirm={() => void handleConfirmStop()}
        onCancel={handleCancelStop}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        title={t('sidebar.deleteSessionTitle')}
        description={pendingDelete ? t('sidebar.deleteSessionPrompt', { title: pendingDelete.title }) : undefined}
        confirmLabel={t('common.delete')}
        destructive
        onConfirm={() => void handleConfirmDelete()}
        onCancel={handleCancelDelete}
      />

      <ConfirmDialog
        open={pendingRemove !== null}
        title={t('sidebar.removeProjectTitle')}
        description={removePrompt}
        confirmLabel={t('common.remove')}
        destructive
        onConfirm={() => void handleConfirmRemove()}
        onCancel={handleCancelRemove}
      />

      <ConfirmDialog
        open={pendingDeleteAll !== null}
        title={t('sidebar.deleteAllSessionsTitle')}
        description={
          pendingDeleteAll
            ? t('sidebar.deleteAllSessionsPrompt', { project: pendingDeleteAll.name, count: pendingDeleteAllCount })
            : undefined
        }
        confirmLabel={t('common.delete')}
        destructive
        onConfirm={() => void handleConfirmDeleteAll()}
        onCancel={handleCancelDeleteAll}
      />

      <IssueRunsDialog project={issueHistoryProject} onClose={() => setIssueHistoryProject(null)} />
    </aside>
  )
}
