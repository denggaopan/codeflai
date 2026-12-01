import type { BrowserWindow, Dialog, IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron'

import type {
  AppInfo,
  AppSnapshot,
  DeleteSessionResult,
  IssueRun,
  LarkSaveConfigRequest,
  LarkStatus,
  ProjectRecord,
  SessionRecord,
  ShutdownResult,
  ThemePreference,
  UpdateCheckResult,
  UpdateDownloadResult,
  UpdateInstallResult,
  WorkspaceState
} from '../../shared/contracts'
import {
  cloneProjectRequestSchema,
  createSessionRequestSchema,
  firstInputRequestSchema,
  larkPairingRequestSchema,
  larkRemoveMemberRequestSchema,
  larkSaveConfigRequestSchema,
  larkSessionIdleRequestSchema,
  notificationIdleRequestSchema,
  openExternalLinkRequestSchema,
  projectIdRequestSchema,
  reorderProjectsRequestSchema,
  reorderSessionsRequestSchema,
  renameSessionRequestSchema,
  sessionIdRequestSchema,
  setAutoLaunchRequestSchema,
  setThemeRequestSchema,
  setWindowPinnedRequestSchema,
  terminalResizeRequestSchema,
  terminalWriteRequestSchema,
  workspaceStateSchema
} from '../../shared/contracts'
import { IPC } from '../../shared/ipc'
import type { AppInfoService } from '../services/app-info-service'
import type { ExternalAppService } from '../services/external-app-service'
import type { NotificationService } from '../services/notification-service'
import type { PowerService } from '../services/power-service'
import type { ProjectService } from '../services/project-service'
import type { SessionCoordinator } from '../services/session-coordinator'
import type { TerminalService } from '../services/terminal-service'
import type { UpdaterService } from '../services/updater-service'
import type { TerminalReplay } from '../../shared/pty-protocol'

/**
 * The slice of the terminal implementation this layer needs, structural rather than the
 * concrete service: production wiring injects `PtyHostClient` — a proxy to the resident
 * pty-host process that holds the PTYs across UI restarts — and falls back to the in-process
 * `TerminalService` when no host can be reached.
 *
 * `replay` exists only on the host client. Without a host there is no retained output to hand
 * back, so `terminal:replay` answers `undefined` and a terminal simply opens empty, exactly as
 * it did before the host existed.
 */
export type IpcTerminal = Pick<TerminalService, 'write' | 'resize' | 'on'> & {
  replay?(sessionId: string): Promise<TerminalReplay>
}

/**
 * What the IPC layer needs from the Lark bridge, as one seam: the composition root joins the
 * store (config, pairing, whitelist) and the bridge (connection, idle reports) behind it, and
 * owns the status fan-out so a reopened window can subscribe again.
 */
export interface LarkIpcPort {
  status(): Promise<LarkStatus>
  saveConfig(request: LarkSaveConfigRequest): Promise<void>
  startPairing(role: 'owner' | 'member', projectId?: string): Promise<void>
  removeMember(openId: string): Promise<void>
  applyConfig(): Promise<void>
  reportIdle(sessionId: string): Promise<void>
  onStatusChanged(listener: (status: LarkStatus) => void): () => void
}

export type RegisterIpcDependencies = {
  ipcMain: IpcMain
  dialog: Dialog
  window: BrowserWindow
  projectService: ProjectService
  coordinator: SessionCoordinator
  externalAppService: ExternalAppService
  appInfoService: AppInfoService
  updaterService: UpdaterService
  powerService: PowerService
  notificationService: NotificationService
  lark: LarkIpcPort
  terminalService: IpcTerminal
  getSnapshot: () => Promise<AppSnapshot>
  saveWorkspace: (workspace: WorkspaceState) => Promise<void>
  applyTheme: (theme: ThemePreference) => void
  /** Returns the flag the window actually ended up with, which the renderer renders. */
  applyPinned: (pinned: boolean) => boolean
  /**
   * Writes text to the system clipboard. Injected rather than imported so tests never touch
   * the real clipboard; production wiring hands over Electron's `clipboard.writeText`.
   */
  copyText: (text: string) => void
}

type InvokeHandler = (event: IpcMainInvokeEvent, payload?: unknown) => unknown

const publish = (window: BrowserWindow, channel: string, payload: unknown): void => {
  if (window.webContents.isDestroyed()) return
  window.webContents.send(channel, payload)
}

/**
 * Registers every main-process IPC handler and event publisher for the Codeflai desktop
 * app. Every command parses its renderer-supplied request with the matching Zod schema
 * from shared/contracts.ts before touching a service; unknown project/session ids are
 * left for the services to reject with their own typed errors (SessionNotFoundError,
 * ProjectNotFoundError, ...) rather than being pre-checked here. Returns a single
 * disposer that removes every handler/listener registered by this call.
 */
export function registerIpc(deps: RegisterIpcDependencies): () => void {
  const {
    ipcMain,
    dialog,
    window,
    projectService,
    coordinator,
    externalAppService,
    appInfoService,
    updaterService,
    powerService,
    notificationService,
    lark,
    terminalService,
    getSnapshot,
    saveWorkspace,
    applyTheme,
    applyPinned,
    copyText
  } = deps

  const invokeHandlers: ReadonlyArray<readonly [string, InvokeHandler]> = [
    [IPC.snapshotGet, async (): Promise<AppSnapshot> => getSnapshot()],

    [IPC.larkStatusGet, async (): Promise<LarkStatus> => lark.status()],
    [
      IPC.larkSaveConfig,
      async (_event, payload): Promise<LarkStatus> => {
        await lark.saveConfig(larkSaveConfigRequestSchema.parse(payload))
        await lark.applyConfig()
        return lark.status()
      }
    ],
    [
      IPC.larkStartPairing,
      async (_event, payload): Promise<LarkStatus> => {
        const request = larkPairingRequestSchema.parse(payload)
        await lark.startPairing(request.role, request.projectId)
        return lark.status()
      }
    ],
    [
      IPC.larkRemoveMember,
      async (_event, payload): Promise<LarkStatus> => {
        await lark.removeMember(larkRemoveMemberRequestSchema.parse(payload).openId)
        return lark.status()
      }
    ],
    [IPC.workspaceSave, async (_event, payload): Promise<void> => saveWorkspace(workspaceStateSchema.parse(payload))],

    [
      IPC.projectAdd,
      async (): Promise<ProjectRecord | null> => {
        const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
        const selectedPath = result.filePaths[0]
        if (result.canceled || !selectedPath) return null
        return projectService.register(selectedPath)
      }
    ],

    [
      IPC.projectReopen,
      async (_event, payload): Promise<ProjectRecord> => {
        const { projectId } = projectIdRequestSchema.parse(payload)
        return projectService.reopen(projectId)
      }
    ],

    [
      IPC.projectRemoveRecent,
      async (_event, payload): Promise<void> => {
        const { projectId } = projectIdRequestSchema.parse(payload)
        await projectService.removeRecent(projectId)
      }
    ],

    [
      IPC.projectCloneDirectory,
      async (): Promise<string | null> => {
        const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] })
        return result.canceled ? null : result.filePaths[0] ?? null
      }
    ],

    [
      IPC.projectClone,
      async (_event, payload): Promise<ProjectRecord> => projectService.clone(cloneProjectRequestSchema.parse(payload))
    ],

    [
      // No payload: the renderer can only ask for "stop the clone you are running", never name
      // a process to kill -- the same shape as the parameterless shutdown and update requests.
      IPC.projectCloneCancel,
      async (): Promise<void> => {
        projectService.cancelClone()
      }
    ],

    [
      IPC.projectReorder,
      async (_event, payload): Promise<ProjectRecord[]> => {
        const { orderedProjectIds } = reorderProjectsRequestSchema.parse(payload)
        return projectService.reorder(orderedProjectIds)
      }
    ],

    [
      IPC.projectOpenVSCode,
      async (_event, payload): Promise<void> => {
        const { projectId } = projectIdRequestSchema.parse(payload)
        const project = await projectService.get(projectId)
        await externalAppService.openInVSCode(project)
      }
    ],

    [
      IPC.projectOpenFolder,
      async (_event, payload): Promise<void> => {
        const { projectId } = projectIdRequestSchema.parse(payload)
        const project = await projectService.get(projectId)
        await externalAppService.openInExplorer(project)
      }
    ],

    [
      IPC.projectOpenRepository,
      async (_event, payload): Promise<void> => {
        const { projectId } = projectIdRequestSchema.parse(payload)
        const project = await projectService.get(projectId)
        await externalAppService.openRepository(project)
      }
    ],

    [
      IPC.projectCopyPath,
      async (_event, payload): Promise<string> => {
        // Only the project id crosses IPC, exactly as for the open-folder actions: the path
        // that reaches the clipboard is the one the main process has on record.
        const { projectId } = projectIdRequestSchema.parse(payload)
        const project = await projectService.get(projectId)
        copyText(project.path)
        // Handed back so the renderer can name the copied path in its confirmation notice.
        return project.path
      }
    ],

    [
      IPC.projectRemove,
      async (_event, payload): Promise<void> => {
        const { projectId } = projectIdRequestSchema.parse(payload)
        await coordinator.removeProject(projectId)
      }
    ],

    // No payload: the main process picks the projects (Git ones hosting an ordinary session) and
    // runs a fixed read-only git query, so the renderer never names a directory to run git in.
    [IPC.projectBranches, async (): Promise<Record<string, string>> => projectService.currentBranches()],

    [
      IPC.projectIssueRuns,
      async (_event, payload): Promise<IssueRun[]> => {
        const { projectId } = projectIdRequestSchema.parse(payload)
        return coordinator.issueRunsFor(projectId)
      }
    ],

    [
      IPC.sessionCreate,
      async (_event, payload): Promise<SessionRecord> => {
        const { projectId, kind, worktree, initialPrompt, title } = createSessionRequestSchema.parse(payload)
        return coordinator.create(projectId, kind, { worktree, initialPrompt, title })
      }
    ],

    [
      IPC.sessionRestore,
      async (_event, payload): Promise<SessionRecord> => {
        const { sessionId } = sessionIdRequestSchema.parse(payload)
        return coordinator.restore(sessionId)
      }
    ],

    [
      IPC.sessionRename,
      async (_event, payload): Promise<SessionRecord> => {
        const { sessionId, title } = renameSessionRequestSchema.parse(payload)
        return coordinator.rename(sessionId, title)
      }
    ],

    [
      IPC.sessionStop,
      async (_event, payload): Promise<void> => {
        const { sessionId } = sessionIdRequestSchema.parse(payload)
        await coordinator.stop(sessionId)
      }
    ],

    [
      IPC.sessionReorder,
      async (_event, payload): Promise<SessionRecord[]> => {
        const { orderedSessionIds } = reorderSessionsRequestSchema.parse(payload)
        return coordinator.reorder(orderedSessionIds)
      }
    ],

    [
      IPC.sessionDelete,
      async (_event, payload): Promise<DeleteSessionResult> => {
        const { sessionId } = sessionIdRequestSchema.parse(payload)
        return coordinator.delete(sessionId)
      }
    ],

    [
      // Answers the output the pty-host retained for a session so a terminal the current
      // window has never drawn can be repainted. Never rejects: a session the host is not
      // holding (never started, stopped long ago), a host that has gone away, and a build
      // running without a host at all all mean "nothing to repaint", which is a blank
      // terminal rather than a broken one.
      IPC.terminalReplay,
      async (_event, payload): Promise<TerminalReplay | undefined> => {
        const { sessionId } = sessionIdRequestSchema.parse(payload)
        if (terminalService.replay === undefined) return undefined
        try {
          return await terminalService.replay(sessionId)
        } catch (error) {
          console.error(`registerIpc: terminal:replay failed for session ${sessionId}.`, error)
          return undefined
        }
      }
    ],

    [
      IPC.sessionFirstInput,
      async (_event, payload): Promise<void> => {
        const { sessionId, text } = firstInputRequestSchema.parse(payload)
        await coordinator.submitFirstInput(sessionId, text)
      }
    ],

    [
      IPC.themeSet,
      async (_event, payload): Promise<void> => {
        const { theme } = setThemeRequestSchema.parse(payload)
        applyTheme(theme)
      }
    ],

    [
      IPC.windowPinnedSet,
      async (_event, payload): Promise<boolean> => {
        const { pinned } = setWindowPinnedRequestSchema.parse(payload)
        return applyPinned(pinned)
      }
    ],

    [IPC.appInfoGet, async (): Promise<AppInfo> => appInfoService.info()],

    [IPC.appUpdateCheck, async (): Promise<UpdateCheckResult> => appInfoService.checkForUpdates()],

    // The three update commands carry no payload on purpose: UpdaterService resolves the
    // release asset itself, so the renderer can never name the file that gets downloaded
    // and executed. There is nothing to parse, but the sender check below still applies.
    [IPC.appUpdateDownload, async (): Promise<UpdateDownloadResult> => updaterService.download()],

    [IPC.appUpdateCancel, async (): Promise<void> => updaterService.cancel()],

    [IPC.appUpdateInstall, async (): Promise<UpdateInstallResult> => updaterService.install()],

    [
      IPC.appOpenLink,
      async (_event, payload): Promise<void> => {
        const { target } = openExternalLinkRequestSchema.parse(payload)
        await appInfoService.openLink(target)
      }
    ],

    [IPC.appAutoLaunchGet, async (): Promise<boolean> => appInfoService.autoLaunch()],

    // Carries no payload for the same reason the update commands do not: the command that
    // shuts the machine down lives in PowerService, so the renderer asks for *the* shutdown
    // and can never name what runs. The ten-second countdown the user can cancel happens in
    // the renderer before this is ever called (see the app store's auto-shutdown watcher).
    [IPC.systemShutdown, async (): Promise<ShutdownResult> => powerService.shutdown()],

    [
      IPC.appAutoLaunchSet,
      async (_event, payload): Promise<boolean> => {
        const { enabled } = setAutoLaunchRequestSchema.parse(payload)
        return appInfoService.setAutoLaunch(enabled)
      }
    ]
  ]

  const assertOwningSender = (event: IpcMainInvokeEvent | IpcMainEvent): void => {
    if (event.sender !== window.webContents) throw new Error('Unauthorized IPC sender.')
  }

  for (const [channel, handler] of invokeHandlers) {
    ipcMain.handle(channel, async (event, payload) => {
      assertOwningSender(event)
      return handler(event, payload)
    })
  }

  // terminal:write and terminal:resize are one-way, send-only channels: there is no
  // invoke/reply round trip, so a parse failure or a downstream service error (e.g. the
  // PTY already exited) is logged and dropped rather than thrown back across ipcMain's
  // listener dispatch, which has no rejection path back to the renderer.
  const onTerminalWrite = (event: IpcMainEvent, payload: unknown): void => {
    if (event.sender !== window.webContents) return
    const parsed = terminalWriteRequestSchema.safeParse(payload)
    if (!parsed.success) return
    try {
      terminalService.write(parsed.data.sessionId, parsed.data.data)
    } catch (error) {
      console.error(`registerIpc: terminal:write failed for session ${parsed.data.sessionId}.`, error)
    }
  }

  const onTerminalResize = (event: IpcMainEvent, payload: unknown): void => {
    if (event.sender !== window.webContents) return
    const parsed = terminalResizeRequestSchema.safeParse(payload)
    if (!parsed.success) return
    try {
      terminalService.resize(parsed.data.sessionId, parsed.data.cols, parsed.data.rows)
    } catch (error) {
      console.error(`registerIpc: terminal:resize failed for session ${parsed.data.sessionId}.`, error)
    }
  }

  const onNotificationIdle = (event: IpcMainEvent, payload: unknown): void => {
    if (event.sender !== window.webContents) return
    const parsed = notificationIdleRequestSchema.safeParse(payload)
    if (!parsed.success) return
    notificationService.notify(parsed.data)
  }

  const onLarkSessionIdle = (event: IpcMainEvent, payload: unknown): void => {
    if (event.sender !== window.webContents) return
    const parsed = larkSessionIdleRequestSchema.safeParse(payload)
    if (!parsed.success) {
      console.error('registerIpc: lark:session-idle carried an invalid payload.')
      return
    }
    void lark.reportIdle(parsed.data.sessionId)
  }

  ipcMain.on(IPC.terminalWrite, onTerminalWrite)
  ipcMain.on(IPC.terminalResize, onTerminalResize)
  ipcMain.on(IPC.notificationIdle, onNotificationIdle)
  ipcMain.on(IPC.larkSessionIdle, onLarkSessionIdle)

  const unsubscribeState = coordinator.onStateChanged((state) => {
    publish(window, IPC.stateChanged, state)
  })
  const unsubscribeTerminalData = terminalService.on('data', (payload) => {
    publish(window, IPC.terminalData, payload)
  })
  const unsubscribeTerminalExit = terminalService.on('exit', (payload) => {
    publish(window, IPC.terminalExit, payload)
  })
  const unsubscribeUpdateProgress = updaterService.onProgress((progress) => {
    publish(window, IPC.appUpdateProgress, progress)
  })
  const unsubscribeCloneProgress = projectService.onProgress((progress) => {
    publish(window, IPC.projectCloneProgress, progress)
  })
  const unsubscribeLarkStatus = lark.onStatusChanged((status) => {
    publish(window, IPC.larkStatusChanged, status)
  })
  const unsubscribeNotificationActivate = notificationService.onActivate((sessionId) => {
    publish(window, IPC.notificationActivate, { sessionId })
  })

  return () => {
    for (const [channel] of invokeHandlers) {
      ipcMain.removeHandler(channel)
    }
    ipcMain.removeListener(IPC.terminalWrite, onTerminalWrite)
    ipcMain.removeListener(IPC.terminalResize, onTerminalResize)
    ipcMain.removeListener(IPC.notificationIdle, onNotificationIdle)
    ipcMain.removeListener(IPC.larkSessionIdle, onLarkSessionIdle)
    unsubscribeState()
    unsubscribeTerminalData()
    unsubscribeTerminalExit()
    unsubscribeUpdateProgress()
    unsubscribeCloneProgress()
    unsubscribeLarkStatus()
    unsubscribeNotificationActivate()
  }
}
