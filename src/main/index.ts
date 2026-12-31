import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, session } from 'electron'
import { createGitProxyLookup } from './infrastructure/git-proxy'
import type { Dialog } from 'electron'

import { AGENT_KINDS, type AgentKind } from '../shared/agent-kinds'
import {
  hostPlatformSchema,
  type AppSnapshot,
  type CapabilityState,
  type HostPlatform,
  type SessionRecord,
  type ToolAvailability
} from '../shared/contracts'
import { legacyPtyHostEndpoint, type TerminalReplay } from '../shared/pty-protocol'
import { cliLocator, type CliLocator } from './infrastructure/cli-locator'
import { commandRunner } from './infrastructure/command-runner'
import { registerIpc, type LarkIpcPort } from './ipc/register-ipc'
import { createAgentTyper } from './lark/agent-typer'
import { LarkBridgeService } from './lark/lark-bridge-service'
import { FileLarkClient } from './lark/file-lark-client'
import { SdkLarkClient, type LarkClient } from './lark/lark-client'
import { LarkStore, type SecretCipher } from './lark/lark-store'
import type { LarkStatus } from '../shared/contracts'
import { createBeforeQuitHandler } from './shutdown-controller'
import { createSecondInstanceHandler } from './single-instance'
import { AppInfoService } from './services/app-info-service'
import { completeLegacyHostMigration, isLegacyUiRunning, prepareBrandMigration, type BrandMigrationResult } from './services/brand-migration'
import { ExternalAppService } from './services/external-app-service'
import { ProjectService } from './services/project-service'
import { migrateWindowsLoginItem } from './services/login-item-migration'
import { PowerService } from './services/power-service'
import { NotificationService } from './services/notification-service'
import { electronNotificationFactory, electronNotificationSurface } from './infrastructure/electron-notifications'
import { PtyHostClient } from './services/pty-host-client'
import { PtyHostLauncher } from './services/pty-host-launcher'
import { PtyHostRuntime } from './services/pty-host-runtime'
import { SessionCoordinator } from './services/session-coordinator'
import { IssueOutcomeWatcher } from './services/issue-outcome-watcher'
import { FileIssueRunHistory } from './services/issue-run-history'
import { attachSessions, type TerminalImplementation } from './services/session-attachment'
import { SessionStore } from './services/session-store'
import { DirectoryPromptFileStore, type PromptFileStore } from './services/prompt-file-store'
import { TerminalService, type TerminalEventMap, type TerminalStartOptions } from './services/terminal-service'
import {
  createCliTitleAdapter,
  TitleService,
  type SpawnedTitleProcess,
  type TitleAdapter,
  type TitleProcessSpawner
} from './services/title-service'
import {
  UpdaterService,
  type FetchLike as UpdaterFetchLike,
  type InstallerSpawner,
  type UpdaterFileSystem
} from './services/updater-service'
import { WorktreeService } from './services/worktree-service'
import { applyWindowPinned, applyWindowTheme, createMainWindow } from './window'

// Shown verbatim in the launcher under a kind whose CLI could not be found, so each names the
// executable actually looked up (which is not always the kind — see AGENT_LAUNCH).
const agentUnavailableDetail: Readonly<Record<AgentKind, string>> = {
  claude: 'Install the Claude Code CLI (claude) and sign in.',
  codex: 'Install the Codex CLI (codex) and sign in.',
  gemini: 'Install the Gemini CLI (gemini) and sign in.',
  copilot: 'Install the GitHub Copilot CLI (copilot) and sign in.',
  cursor: 'Install the Cursor CLI (agent) and sign in.',
  comate: 'Install the Comate CLI (comatecli) and sign in.',
  qwen: 'Install the Qwen Code CLI (qwen) and sign in.'
}

type AgentLocator = Pick<CliLocator, 'resolveAgent'>
type TerminalLocator = Pick<CliLocator, 'resolveShell' | 'resolvePowerShell' | 'resolveAgent'>

const parsedPlatform = hostPlatformSchema.safeParse(process.platform)
if (!parsedPlatform.success) {
  throw new Error(`Unsupported platform: ${process.platform}. Codeflai supports Windows and macOS only.`)
}
const runtimePlatform: HostPlatform = parsedPlatform.data

const buildGetSnapshot = (
  coordinator: SessionCoordinator,
  projectService: Pick<ProjectService, 'refreshRemotes'>,
  externalAppService: ExternalAppService,
  agentLocator: AgentLocator,
  store: Pick<SessionStore, 'recoveryWarning'>,
  platform: HostPlatform,
  /**
   * Settles once the pty-host has been consulted and the session list reconciled against the
   * PTYs it is actually holding. Awaited here, rather than blocking the window, so the first
   * list the renderer ever draws is already the truth: without it a session that outlived the
   * previous window would be painted from the persisted intent, and a terminal opened in that
   * gap would ask for a replay no host had answered for yet and stay blank for good.
   */
  sessionsReconciled: Promise<void>
): (() => Promise<AppSnapshot>) => {
  return async () => {
    await sessionsReconciled
    // Every agent kind is probed, including the ones switched off by default: the renderer can
    // enable one at any moment without another snapshot, and the launcher looks availability
    // up by kind with nothing to fall back to.
    const [state, agentPaths, vscode] = await Promise.all([
      // Remotes are re-read before the state is handed out so the sidebar's repository
      // entries reflect the working trees as they are now, not as they were when added.
      projectService.refreshRemotes().then(() => coordinator.snapshot()),
      Promise.all(AGENT_KINDS.map(async (kind) => [kind, await agentLocator.resolveAgent(kind)] as const)),
      externalAppService.capabilities()
    ])

    const capabilities: CapabilityState = {
      ...(Object.fromEntries(
        agentPaths.map(([kind, path]) => [
          kind,
          path ? { available: true, detail: path } : { available: false, detail: agentUnavailableDetail[kind] }
        ])
      ) as Record<AgentKind, ToolAvailability>),
      ...vscode
    }

    const recoveryWarning = store.recoveryWarning()
    return recoveryWarning ? { platform, state, capabilities, recoveryWarning } : { platform, state, capabilities }
  }
}

/**
 * ---------------------------------------------------------------------------------------
 * End-to-end test composition (CODEFLAI_E2E=1 only)
 * ---------------------------------------------------------------------------------------
 * Every switch below is read ONLY here, in the composition root, and wired through the
 * existing constructor/dependency-injection seams already exposed by TerminalService,
 * TitleService, ExternalAppService, and registerIpc's `dialog` dependency. None of those
 * services branch on environment variables themselves, and the bypass argv values
 * (`--dangerously-skip-permissions` / `--dangerously-bypass-approvals-and-sandbox`) are never
 * touched here — only the resolved *executable* changes for the agent kinds in E2E mode, exactly
 * as production TerminalService/TitleService launch adapters would apply their fixed argv to
 * whatever executable the locator resolves. When CODEFLAI_E2E is unset (every production
 * build), none of this file's E2E helpers are invoked and behavior is byte-for-byte identical
 * to the code path that existed before this test-mode composition was added.
 */

const isE2E = process.env.CODEFLAI_E2E === '1'

const buildE2ETerminalLocator = (agentCommand: string): TerminalLocator => ({
  resolveShell: () => cliLocator.resolveShell(),
  resolvePowerShell: () => cliLocator.resolvePowerShell(),
  resolveAgent: async () => agentCommand
})

const buildE2ETitleAdapters = (
  agentCommand: string,
  titleArgvLogPath: string | undefined,
  platform: HostPlatform
): Partial<Record<'claude' | 'codex', TitleAdapter>> => {
  const locator: AgentLocator = { resolveAgent: async () => agentCommand }
  const processSpawner: TitleProcessSpawner = (file, args, options) =>
    spawn(file, [...args], {
      ...options,
      env: titleArgvLogPath ? { ...process.env, CODEFLAI_E2E_ARGV_LOG: titleArgvLogPath } : process.env
    }) as unknown as SpawnedTitleProcess

  return {
    claude: createCliTitleAdapter('claude', locator, processSpawner, { platform }),
    codex: createCliTitleAdapter('codex', locator, processSpawner, { platform })
  }
}

const buildE2EExternalAppService = (platform: HostPlatform): ExternalAppService =>
  new ExternalAppService(
    cliLocator,
    async () => true,
    async () => {
      // Mocked launch: E2E coverage asserts the row action fires without toggling the
      // project row, never that a real VS Code window opens.
    },
    async () => '',
    process.env,
    async () => {
      // Mocked browser: the repository action must never open a real browser from the suite.
    },
    platform
  )

/**
 * An offline stand-in for one published GitHub release, supplied by the E2E suite as JSON in
 * CODEFLAI_E2E_RELEASE. Without it the release endpoint answers 404 — what that endpoint
 * really returns for this repository today — and the suite exercises the "no release" path.
 * With it, the whole update journey runs against the real services: the real SemVer
 * comparison, the real asset picker and host allowlist, and a real streamed write into the
 * suite's own user-data directory. Only the network and the installer process are replaced.
 */
type E2EReleaseFixture = {
  release: unknown
  installerUrl: string
  installerBytes: number
  installLog: string | undefined
}

const readE2EReleaseFixture = (): E2EReleaseFixture | undefined => {
  const raw = process.env.CODEFLAI_E2E_RELEASE
  if (!raw) return undefined

  const release = JSON.parse(raw) as { assets?: ReadonlyArray<{ browser_download_url?: string; size?: number }> }
  const asset = release.assets?.[0]
  if (!asset?.browser_download_url) return undefined

  return {
    release,
    installerUrl: asset.browser_download_url,
    installerBytes: asset.size ?? 0,
    installLog: process.env.CODEFLAI_E2E_INSTALL_LOG
  }
}

const e2eReleaseFixture = isE2E ? readE2EReleaseFixture() : undefined

const RELEASE_NOT_FOUND = { ok: false, status: 404, json: async () => null }

// Splits the two requests the update flow makes: the release metadata, and the installer
// itself. The installer body is yielded in chunks so the throttled progress reporting and the
// renderer's progress bar are both exercised, not short-circuited by a single frame.
const buildE2EReleaseFetch = (fixture: E2EReleaseFixture): UpdaterFetchLike => {
  const CHUNK_BYTES = 64 * 1024

  return async (url) => {
    if (url !== fixture.installerUrl) return { ok: true, status: 200, json: async () => fixture.release }

    return {
      ok: true,
      status: 200,
      headers: { get: (name) => (name.toLowerCase() === 'content-length' ? String(fixture.installerBytes) : null) },
      json: async () => null,
      body: (async function* () {
        for (let sent = 0; sent < fixture.installerBytes; sent += CHUNK_BYTES) {
          yield new Uint8Array(Math.min(CHUNK_BYTES, fixture.installerBytes - sent)).fill(0x41)
        }
      })()
    }
  }
}

const buildE2EAppInfoService = (platform: HostPlatform): AppInfoService =>
  new AppInfoService(
    () => app.getVersion(),
    e2eReleaseFixture
      ? async () => ({ ok: true, status: 200, json: async () => e2eReleaseFixture.release })
      : async () => RELEASE_NOT_FOUND,
    async () => {
      // Mocked launch: E2E asserts the Settings action fires, never that a real browser opens.
    },
    // In-memory login item: the suite must never write the real Windows "Run" registry key.
    (() => {
      let openAtLogin = false
      return {
        getOpenAtLogin: () => openAtLogin,
        setOpenAtLogin: (next: boolean) => {
          openAtLogin = next
        }
      }
    })(),
    undefined,
    platform
  )

// An updater that cannot reach the network, the disk, or a child process: with no release
// fixture the E2E suite must not be able to download a real installer or launch one. The 404
// stand-in stops the flow where production would when no release exists, so the renderer's
// "no update available" path is still the code path under test.
const buildE2EUpdaterService = (fixture: E2EReleaseFixture | undefined, platform: HostPlatform): UpdaterService => {
  const unusableFileSystem: UpdaterFileSystem = {
    ensureDirectory: async () => undefined,
    fileSize: async () => undefined,
    openWriteStream: async () => {
      throw new Error('The E2E updater never writes to disk.')
    },
    rename: async () => undefined,
    remove: async () => undefined,
    listFiles: async () => []
  }

  // Records the installer path the service would have executed. The real spawn is the one
  // thing this flow cannot rehearse — running an installer would modify the machine — so it
  // is replaced by the smallest possible observable side effect. It still has to behave like
  // a ChildProcess and announce 'spawn', because the service (rightly) refuses to quit until
  // the OS confirms the installer actually started.
  const recordingSpawner: InstallerSpawner = (file) => {
    if (fixture?.installLog) writeFileSync(fixture.installLog, file, 'utf8')

    const spawnListeners: Array<() => void> = []
    queueMicrotask(() => {
      for (const listener of spawnListeners) listener()
    })

    return {
      unref: () => undefined,
      on: (event: 'error' | 'spawn', listener: (error?: Error) => void) => {
        if (event === 'spawn') spawnListeners.push(listener as () => void)
      }
    } as ReturnType<InstallerSpawner>
  }

  return new UpdaterService(
    () => app.getVersion(),
    fixture ? buildE2EReleaseFetch(fixture) : async () => RELEASE_NOT_FOUND,
    () => app.getPath('userData'),
    // With a fixture the real filesystem is used, against the suite's own --user-data-dir:
    // the streamed write, the size check, and the .part rename are all real.
    fixture ? undefined : unusableFileSystem,
    fixture
      ? recordingSpawner
      : () => {
          throw new Error('The E2E updater never launches an installer.')
        },
    () => {
      // Mocked quit: the suite drives the window lifecycle itself, and quitting here would
      // tear down the window mid-assertion.
    },
    undefined,
    undefined,
    platform
  )
}

/**
 * A PowerService that cannot power the machine off. The auto-shutdown watcher is renderer
 * state and stays switched off by default, so the suite never asks for a shutdown — but the
 * one command in this application that would end the test run has to be unreachable from E2E
 * whatever a spec does, so the runner underneath it is replaced by one that only records.
 */
const buildE2EPowerService = (platform: HostPlatform): PowerService =>
  new PowerService(
    {
      run: async (file, args) => {
        const logPath = process.env.CODEFLAI_E2E_SHUTDOWN_LOG
        if (logPath) writeFileSync(logPath, [file, ...args].join(' '), 'utf8')
        return { stdout: '', stderr: '', exitCode: 0 }
      }
    },
    platform
  )

/**
 * A NotificationService that cannot raise a toast. Notifications default to on and fire when
 * the window is unattended, which a Playwright-driven window frequently is — without this the
 * suite would spray real system notifications across the machine running it. The badge is left
 * alone: it is confined to the app's own taskbar button.
 */
const buildE2ENotificationService = (window: BrowserWindow): NotificationService =>
  new NotificationService(
    electronNotificationSurface(window),
    { isSupported: () => false, create: () => ({ show: () => undefined, onClick: () => undefined }) }
  )

const buildE2EDialog = (projectPath: string | undefined): Dialog =>
  ({
    showOpenDialog: async () =>
      projectPath ? { canceled: false, filePaths: [projectPath] } : { canceled: true, filePaths: [] }
  }) as unknown as Dialog

/**
 * Forwards every call to whichever implementation this launch settles on.
 *
 * The coordinator and the IPC handlers must be wired before the pty-host connection attempt
 * can finish: the window has to open promptly, and the renderer's first request has to find
 * its handler already registered. But which implementation answers is only known once that
 * attempt resolves — the resident host if it can be reached, in-process PTYs if it cannot.
 *
 * Subscriptions taken before that point are held and re-issued against the winner. No other
 * call can arrive early, because the renderer cannot name a session before `snapshot:get`
 * answers, and that waits on the same reconciliation (see buildGetSnapshot).
 */
class DeferredTerminal implements TerminalImplementation {
  private target: TerminalImplementation | undefined
  private readonly heldSubscriptions: Array<(target: TerminalImplementation) => void> = []

  bind(target: TerminalImplementation): void {
    this.target = target
    for (const attach of this.heldSubscriptions.splice(0)) attach(target)
  }

  private require(): TerminalImplementation {
    if (!this.target) throw new Error('The terminal implementation was used before the pty-host attempt finished.')
    return this.target
  }

  on<K extends keyof TerminalEventMap>(event: K, listener: (payload: TerminalEventMap[K]) => void): () => void {
    const bound = this.target
    if (bound) return bound.on(event, listener)

    let dispose: (() => void) | undefined
    let cancelled = false
    this.heldSubscriptions.push((target) => {
      if (!cancelled) dispose = target.on(event, listener)
    })
    return () => {
      cancelled = true
      dispose?.()
    }
  }

  async start(session: SessionRecord, options?: TerminalStartOptions): Promise<void> {
    return this.require().start(session, options)
  }

  write(sessionId: string, data: string): void {
    this.require().write(sessionId, data)
  }

  resize(sessionId: string, cols: number, rows: number): void {
    this.require().resize(sessionId, cols, rows)
  }

  async stop(sessionId: string): Promise<void> {
    return this.require().stop(sessionId)
  }

  async stopAll(): Promise<void> {
    return this.require().stopAll()
  }

  isRunning(sessionId: string): boolean {
    return this.require().isRunning(sessionId)
  }

  async replay(sessionId: string): Promise<TerminalReplay> {
    const target = this.require()
    // The in-process fallback retains nothing, so there is nothing to repaint from. Reported
    // as a failure rather than an empty screen because the IPC layer already folds a failed
    // replay into "open this terminal empty", which is exactly right here.
    if (!target.replay) throw new Error('This terminal implementation retains no output to replay.')
    return target.replay(sessionId)
  }

  async detach(): Promise<void> {
    const target = this.require()
    if (target.detach) return target.detach()
    // The fallback owns its PTYs and they die with this process regardless, so stopping them
    // deliberately beats having the OS tear them down in the middle of a write.
    return target.stopAll()
  }
}

/**
 * Records the host's pid for the E2E suite, whose whole point is that the host is still alive
 * after the app it was started by has exited — so the suite needs a handle on it to clean up,
 * and to assert the keepalive at all. Nothing in the application reads this.
 */
const recordE2EHostPid = (hostPid: number): void => {
  const logPath = process.env.CODEFLAI_E2E_HOST_PID_LOG
  if (logPath === undefined) return
  try {
    writeFileSync(logPath, String(hostPid), 'utf8')
  } catch (error) {
    console.error('Codeflai: failed to record the pty-host pid for the E2E suite.', error)
  }
}

/** The App Secret is encrypted with the OS keystore; the ciphertext travels as base64 inside config.json. */
const electronCipher: SecretCipher = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
  decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, 'base64'))
}

const e2eLarkCipher: SecretCipher = {
  isAvailable: () => true,
  encrypt: (plain) => Buffer.from(plain, 'utf8').toString('base64'),
  decrypt: (cipher) => Buffer.from(cipher, 'base64').toString('utf8')
}

/**
 * The Lark bridge is application-scoped (one connection, one whitelist), but the window it
 * reports status to is not: `onStatusChanged` is what each `openMainWindow()` re-subscribes, so
 * a window reopened on macOS keeps receiving status. The client and cipher are the only things
 * that differ between production and a test composition, hence they are the parameters.
 */
const buildLarkBridge = (options: {
  client: LarkClient
  cipher: SecretCipher
  coordinator: SessionCoordinator
  agentLocator: AgentLocator
  promptFiles: PromptFileStore
  terminal: Pick<DeferredTerminal, 'write'>
}): { bridge: LarkBridgeService; ipc: LarkIpcPort } => {
  const larkStore = new LarkStore(join(app.getPath('userData'), 'lark'), options.cipher)
  const statusListeners = new Set<(status: LarkStatus) => void>()
  const bridge = new LarkBridgeService({
    store: larkStore,
    client: options.client,
    sessions: options.coordinator,
    runner: commandRunner,
    agentAvailable: async (agent) => (await options.agentLocator.resolveAgent(agent)) !== undefined,
    reports: {
      read: (sessionId) => options.promptFiles.readReport(sessionId),
      remove: (sessionId) => options.promptFiles.removeReport(sessionId)
    },
    // The same write the renderer's keystrokes take, so a follow-up lands like typing would.
    typeInto: createAgentTyper((sessionId, data) => options.terminal.write(sessionId, data)),
    onStatus: (status) => {
      for (const listener of [...statusListeners]) listener(status)
    }
  })
  const ipc: LarkIpcPort = {
    status: () => bridge.status(),
    saveConfig: (request) => larkStore.saveConfig(request),
    startPairing: (role, projectId) => bridge.startPairing(role, projectId),
    removeMember: (openId) => larkStore.removeMember(openId),
    applyConfig: () => bridge.applyConfig(),
    reportIdle: (sessionId) => bridge.reportIdle(sessionId),
    onStatusChanged: (listener) => {
      statusListeners.add(listener)
      return () => {
        statusListeners.delete(listener)
      }
    }
  }
  return { bridge, ipc }
}

const customUserData = app.commandLine.getSwitchValue('user-data-dir')
const userDataPath = customUserData ? resolve(customUserData) : join(app.getPath('appData'), 'Codeflai')
app.setName('Codeflai')
if (runtimePlatform === 'win32') app.setAppUserModelId('com.codeflai.desktop')
app.setPath('userData', userDataPath)
app.setPath('sessionData', userDataPath)

let brandMigration: BrandMigrationResult = {}
try {
  const testLegacyPath = isE2E ? process.env.CODEFLAI_E2E_LEGACY_USER_DATA : undefined
  if (!customUserData || testLegacyPath) {
    const knownLegacyPaths = ['CodeFly', 'codefly'].map((name) => join(app.getPath('appData'), name))
    const preferredLegacy = join(app.getPath('appData'), app.isPackaged ? 'CodeFly' : 'codefly')
    const legacyUserDataPath = testLegacyPath ?? (existsSync(preferredLegacy) ? preferredLegacy : knownLegacyPaths.find(existsSync) ?? preferredLegacy)
    const legacyWasPackaged = testLegacyPath
      ? process.env.CODEFLAI_E2E_LEGACY_PACKAGED === '1'
      : basename(legacyUserDataPath) === 'CodeFly'
    brandMigration = prepareBrandMigration({
      userDataPath,
      legacyUserDataPath,
      legacyHostUserDataPath: legacyWasPackaged ? legacyUserDataPath : `${legacyUserDataPath}::dev`,
      allowedLegacyPaths: testLegacyPath ? [testLegacyPath] : knownLegacyPaths,
      isLegacyAppRunning: testLegacyPath ? () => false : () => isLegacyUiRunning(runtimePlatform)
    })
  }
} catch (error) {
  dialog.showErrorBox('Codeflai migration could not finish', error instanceof Error ? error.message : String(error))
  app.exit(1)
}

/**
 * One Codeflai per profile. A second launch against a profile that is already open — the
 * shortcut clicked after launch-at-login had opened the app, or a double launch — must not run
 * at all: Chromium cannot lock the Local Storage database the first process holds, so it
 * silently hands the second window an empty in-memory store, and every renderer preference
 * (theme, language, quick prompts, the quick prompt bar switch…) reads as its default, while
 * two SessionStores take turns rewriting one state.json. The lock is keyed on the userData path
 * (Electron uses DIR_USER_DATA), which keeps the E2E suite's --user-data-dir instances and a
 * second Windows account independent of the installed profile — so it comes after setPath.
 * It also comes after the brand migration: on Windows the lock creates a `lockfile` inside
 * userData, and a profile that already has a file in it is one the migration treats as
 * migrated. The losing process runs that (idempotent) migration and then quits; the winner gets
 * a `second-instance` event and brings its window forward (wired next to `activate` below).
 */
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.whenReady().then(() => {
    try {
      migrateWindowsLoginItem({
        platform: runtimePlatform, isPackaged: app.isPackaged,
        executablePath: process.execPath, customProfile: Boolean(customUserData) || isE2E, loginItems: app
      })
    } catch (error) {
      // Leave the legacy startup entry in place so migration can retry next launch.
      console.error('Codeflai could not migrate launch-at-login settings.', error)
    }
    const statePath = join(app.getPath('userData'), 'state.json')
    const store = new SessionStore(statePath)
    const projectService = new ProjectService(
      store, undefined, undefined, undefined, undefined, runtimePlatform,
      createGitProxyLookup((url) => session.defaultSession.resolveProxy(url), process.env)
    )
    const worktreeService = new WorktreeService()

    const e2eAgentCommand = isE2E ? process.env.CODEFLAI_E2E_AGENT_CMD : undefined

    const agentLocator: AgentLocator = e2eAgentCommand ? buildE2ETerminalLocator(e2eAgentCommand) : cliLocator
    const terminalService = e2eAgentCommand
      ? new TerminalService(buildE2ETerminalLocator(e2eAgentCommand), undefined, undefined, runtimePlatform)
      : new TerminalService(cliLocator, undefined, undefined, runtimePlatform)
    const titleService = e2eAgentCommand
      ? new TitleService(buildE2ETitleAdapters(e2eAgentCommand, process.env.CODEFLAI_E2E_TITLE_ARGV_LOG, runtimePlatform))
      : new TitleService()
    const externalAppService = isE2E
      ? buildE2EExternalAppService(runtimePlatform)
      : new ExternalAppService(undefined, undefined, undefined, undefined, undefined, undefined, runtimePlatform)
    const appInfoService = isE2E
      ? buildE2EAppInfoService(runtimePlatform)
      : new AppInfoService(undefined, undefined, undefined, undefined, undefined, runtimePlatform)
    const updaterService = isE2E
      ? buildE2EUpdaterService(e2eReleaseFixture, runtimePlatform)
      : new UpdaterService(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, runtimePlatform)
    const powerService = isE2E ? buildE2EPowerService(runtimePlatform) : new PowerService(undefined, runtimePlatform)
    const dialogForIpc = isE2E ? buildE2EDialog(process.env.CODEFLAI_E2E_PROJECT) : dialog

    /**
     * The resident pty-host: it holds every PTY, so closing this window, reloading the renderer,
     * or installing an update leaves the agents running and the next launch attaches to them.
     *
     * The endpoint is derived from the userData path, which keeps a second Windows account and
     * the E2E suite's own --user-data-dir on hosts of their own. A dev run is separated from an
     * installed build explicitly, even though both use the same userData: their `out/` builds
     * differ, and a `npm run dev` window adopting the sessions of the installed Codeflai (or the
     * reverse) would run this build's UI against the other build's host.
     */
    const ptyHostRuntime = new PtyHostRuntime({
      platform: runtimePlatform,
      isPackaged: app.isPackaged,
      execPath: process.execPath,
      appPath: app.getAppPath(),
      userDataPath,
      appVersion: app.getVersion()
    })
    const ptyHostLauncher = new PtyHostLauncher(
      app.isPackaged ? userDataPath : `${userDataPath}::dev`,
      app.getVersion(),
      async () => ({ ...(await ptyHostRuntime.resolve()), logPath: join(userDataPath, 'pty-host.log') }),
      undefined, undefined, runtimePlatform, undefined, undefined, undefined, undefined,
      brandMigration.legacyHostUserDataPath
        ? [legacyPtyHostEndpoint(brandMigration.legacyHostUserDataPath, runtimePlatform)]
        : [],
      () => completeLegacyHostMigration(userDataPath)
    )
    const ptyHostClient = new PtyHostClient(ptyHostLauncher)
    ptyHostClient.onDisconnected(() => {
      // Deliberately not turned into 'stopped' status or a reconnect: a dropped socket says
      // nothing about whether the PTYs behind it died, and guessing either way is worse than
      // waiting. Restarting Codeflai reconciles against whatever is really there.
      console.error('Codeflai: the pty-host connection dropped. Restart Codeflai to reattach or resume its sessions.')
    })

    const terminal = new DeferredTerminal()
    // Prompt files for automatic issue sessions live beside state.json, never in a project.
    const promptFiles = new DirectoryPromptFileStore(join(app.getPath('userData'), 'issue-automation'))
    // Its own file rather than a field of state.json, so it survives the sessions it describes.
    const issueRuns = new FileIssueRunHistory(join(app.getPath('userData'), 'issue-automation', 'history.json'))
    const coordinator = new SessionCoordinator(store, projectService, worktreeService, terminal, titleService, undefined, undefined, promptFiles, issueRuns)
    const sessionsReconciled = attachSessions({
      terminal,
      coordinator,
      client: ptyHostClient,
      fallback: terminalService,
      onHostAttached: recordE2EHostPid
    }).catch((error: unknown) => {
      dialog.showErrorBox('Codeflai could not reconnect your terminals', error instanceof Error ? error.message : String(error))
      app.exit(1)
    })
    // Lark bridge: app-level, started after reconciliation so its baseline of session statuses
    // is the reconciled one. Unconfigured it stays `off` and touches no network.
    const { bridge: larkBridge, ipc: larkIpc } = buildLarkBridge({
      // E2E swaps the network client for a directory-backed one and the keystore for plain
      // base64 (always available), the only two things that differ from production.
      client: isE2E
        ? new FileLarkClient(
            process.env.CODEFLAI_E2E_LARK_DIR ?? join(userDataPath, 'lark-e2e'),
            join(app.getAppPath(), 'e2e', 'fixtures', 'lark-image.png')
          )
        : new SdkLarkClient(),
      cipher: isE2E ? e2eLarkCipher : electronCipher,
      coordinator,
      agentLocator,
      promptFiles,
      terminal
    })
    void sessionsReconciled.then(() => larkBridge.start()).catch((error: unknown) => {
      console.error('Codeflai: the Lark bridge could not start.', error)
    })
    // Polls the result files of automatic issue sessions (rename on a claimed issue, delete on
    // "no issue"). Started after reconciliation so its first snapshot is the reconciled one.
    const issueOutcomeWatcher = new IssueOutcomeWatcher(coordinator)
    void sessionsReconciled.then(() => issueOutcomeWatcher.start()).catch((error: unknown) => {
      console.error('Codeflai: the issue outcome watcher could not start.', error)
    })

    /**
     * Opens the main window and wires everything that belongs to *that window*: the notification
     * service holding a reference to it, and the IPC layer whose sender check and broadcasts both
     * target its webContents. The services above are application-scoped and are deliberately not
     * rebuilt here — only the per-window half is.
     *
     * This has to be callable more than once. macOS keeps the app running after the last window
     * closes, so `activate` opens a fresh one — and closing a window runs `disposeIpc`, which
     * removes every handler and every broadcast subscription. A second window opened without
     * repeating this wiring gets no IPC at all: its first `getSnapshot()` rejects and the app
     * never finishes loading.
     */
    const openMainWindow = (): void => {
      const window = createMainWindow(runtimePlatform)

      const notificationService = isE2E
        ? buildE2ENotificationService(window)
        : new NotificationService(electronNotificationSurface(window), electronNotificationFactory())

      const disposeIpc = registerIpc({
        ipcMain,
        dialog: dialogForIpc,
        window,
        projectService,
        coordinator,
        externalAppService,
        appInfoService,
        updaterService,
        powerService,
        notificationService,
        lark: larkIpc,
        terminalService: terminal,
        saveWorkspace: (workspace) => store.saveWorkspace(workspace),
        getSnapshot: buildGetSnapshot(
          coordinator,
          projectService,
          externalAppService,
          agentLocator,
          store,
          runtimePlatform,
          sessionsReconciled
        ),
        applyTheme: (theme) => applyWindowTheme(window, theme, runtimePlatform),
        applyPinned: (pinned) => applyWindowPinned(window, pinned),
        copyText: (text) => clipboard.writeText(text)
      })

      window.on('closed', () => {
        disposeIpc()
      })
    }

    openMainWindow()

    // The user launched Codeflai again while this one held the single-instance lock (see
    // requestSingleInstanceLock above): that process has quit, so show them this window.
    app.on('second-instance', createSecondInstanceHandler({
      windows: () => BrowserWindow.getAllWindows(),
      openWindow: openMainWindow
    }))

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        openMainWindow()
      }
    })

    app.on(
      'before-quit',
      createBeforeQuitHandler({
        shutdown: () => {
          issueOutcomeWatcher.dispose()
          larkBridge.dispose()
          return coordinator.shutdown()
        },
        quit: () => app.quit(),
        onError: (error) => {
          console.error('Failed to shut down SessionCoordinator cleanly before quit.', error)
        }
      })
    )
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })
}
