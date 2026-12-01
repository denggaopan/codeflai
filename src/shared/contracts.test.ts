import { describe, expect, it } from 'vitest'

import {
  appStateSchema,
  larkSaveConfigRequestSchema,
  capabilityStateSchema,
  createSessionRequestSchema,
  firstInputRequestSchema,
  hostPlatformSchema,
  projectIdRequestSchema,
  reorderProjectsRequestSchema,
  renameSessionRequestSchema,
  sessionKindSchema,
  sessionRecordSchema,
  sessionIdRequestSchema,
  openExternalLinkRequestSchema,
  storedSessionKindPreferencesSchema,
  DEFAULT_SESSION_KIND_PREFERENCES,
  setAutoLaunchRequestSchema,
  setThemeRequestSchema,
  setWindowPinnedRequestSchema,
  terminalWriteRequestSchema,
  terminalResizeRequestSchema,
  workspaceStateSchema
} from './contracts'
import type { SessionRecord } from './contracts'
import { IPC } from './ipc'
import { PTY_PROTOCOL_VERSION, ptyRequestSchema } from './pty-protocol'

describe('shared contracts', () => {
  it('keeps legacy sessions readable, still accepting the retired archive flag and manual-title metadata', () => {
    expect(sessionRecordSchema.parse(validWorktreeSession)).toEqual(validWorktreeSession)
    for (const session of [validWorktreeSession, { ...validWorktreeSession, mode: 'ordinary' }]) {
      const updated = { ...session, archived: true, titleManuallySet: true }
      expect(sessionRecordSchema.parse(updated)).toEqual(updated)
      expect(sessionRecordSchema.safeParse({ ...session, archived: 'true' }).success).toBe(false)
      expect(sessionRecordSchema.safeParse({ ...session, titleManuallySet: 'true' }).success).toBe(false)
    }
  })

  it('trims manual titles and accepts only nonempty titles up to 200 characters', () => {
    expect(renameSessionRequestSchema.parse({ sessionId: 's1', title: '  Fix login  ' })).toEqual({
      sessionId: 's1', title: 'Fix login'
    })
    expect(renameSessionRequestSchema.safeParse({ sessionId: 's1', title: 'a'.repeat(200) }).success).toBe(true)
    for (const invalid of [
      {}, { sessionId: '', title: 'Title' }, { sessionId: 's1', title: '  \t ' },
      { sessionId: 's1', title: 'a'.repeat(201) }, { sessionId: 's1', title: 1 },
      { sessionId: 's1', title: 'Title', extra: true }
    ]) {
      expect(renameSessionRequestSchema.safeParse(invalid).success).toBe(false)
    }
  })

  it('preserves optional unread session ids without requiring them in legacy workspace state', () => {
    const legacy = { activeProjectId: null, activeSessionId: null, collapsedProjectIds: [] }
    expect(workspaceStateSchema.parse(legacy)).toEqual(legacy)
    expect(workspaceStateSchema.parse({ ...legacy, unreadSessionIds: ['s1'] })).toEqual({ ...legacy, unreadSessionIds: ['s1'] })
    expect(workspaceStateSchema.safeParse({ ...legacy, unreadSessionIds: [''] }).success).toBe(false)
  })

  it('rejects a create-session request without a valid session kind', () => {
    expect(createSessionRequestSchema.safeParse({ projectId: 'p1', kind: 'bash' }).success).toBe(false)
  })

  it('accepts the native Shell kind and only the supported desktop platforms', () => {
    expect(sessionKindSchema.safeParse('shell').success).toBe(true)
    expect(createSessionRequestSchema.safeParse({ projectId: 'p1', kind: 'shell' }).success).toBe(true)
    expect(hostPlatformSchema.safeParse('win32').success).toBe(true)
    expect(hostPlatformSchema.safeParse('darwin').success).toBe(true)
    expect(hostPlatformSchema.safeParse('linux').success).toBe(false)
  })

  it('treats an omitted worktree flag as "run in the project directory"', () => {
    const parsed = createSessionRequestSchema.parse({ projectId: 'p1', kind: 'claude' })
    expect(parsed.worktree).toBe(false)
    expect(createSessionRequestSchema.parse({ projectId: 'p1', kind: 'claude', worktree: true }).worktree).toBe(true)
    expect(createSessionRequestSchema.safeParse({ projectId: 'p1', kind: 'claude', worktree: 'yes' }).success).toBe(false)
  })

  it('accepts the automatic-issue fields only within their bounds', () => {
    const parsed = createSessionRequestSchema.parse({ projectId: 'p1', kind: 'claude', worktree: true, initialPrompt: 'Do it', title: '  Auto issue 10-09 14:30 ' })
    expect(parsed.initialPrompt).toBe('Do it')
    expect(parsed.title).toBe('Auto issue 10-09 14:30')
    expect(createSessionRequestSchema.parse({ projectId: 'p1', kind: 'claude' })).not.toHaveProperty('initialPrompt')
    expect(createSessionRequestSchema.safeParse({ projectId: 'p1', kind: 'claude', initialPrompt: '' }).success).toBe(false)
    expect(createSessionRequestSchema.safeParse({ projectId: 'p1', kind: 'claude', initialPrompt: 'x'.repeat(20_001) }).success).toBe(false)
    expect(createSessionRequestSchema.safeParse({ projectId: 'p1', kind: 'claude', title: '   ' }).success).toBe(false)
    expect(createSessionRequestSchema.safeParse({ projectId: 'p1', kind: 'claude', title: 't'.repeat(201) }).success).toBe(false)
  })

  // The opt-in agents default to off so the launcher does not grow five entries for CLIs the
  // user may not have; their worktree switch still defaults on, so enabling one immediately
  // offers the same isolated-worktree entry Claude and Codex have.
  it('offers the established kinds by default and leaves the opt-in agents switched off', () => {
    expect(DEFAULT_SESSION_KIND_PREFERENCES).toEqual({
      shell: { enabled: false, worktree: false },
      powershell: { enabled: true, worktree: false },
      cmd: { enabled: true, worktree: false },
      claude: { enabled: true, worktree: true },
      codex: { enabled: true, worktree: true },
      gemini: { enabled: false, worktree: true },
      copilot: { enabled: false, worktree: true },
      cursor: { enabled: false, worktree: true },
      comate: { enabled: false, worktree: true },
      qwen: { enabled: false, worktree: true }
    })
  })

  it('reads stored session-kind preferences leniently so a partial or foreign value still merges', () => {
    expect(storedSessionKindPreferencesSchema.parse({ claude: { worktree: false } })).toEqual({ claude: { worktree: false } })
    expect(storedSessionKindPreferencesSchema.parse({ shell: { enabled: true } })).toEqual({ shell: { enabled: true } })
    // Keys this build does not know about are dropped rather than failing the whole read.
    expect(storedSessionKindPreferencesSchema.parse({ cmd: { enabled: false, bash: true }, zsh: {} })).toEqual({
      cmd: { enabled: false }
    })
    expect(storedSessionKindPreferencesSchema.safeParse({ claude: { worktree: 'yes' } }).success).toBe(false)
    // A build that predates the opt-in agents stored nothing for them; a build that has them
    // must still read its own writes back.
    expect(storedSessionKindPreferencesSchema.parse({ cursor: { enabled: true }, comate: { worktree: false } })).toEqual({
      cursor: { enabled: true },
      comate: { worktree: false }
    })
  })

  it('rejects unknown fields in every IPC request', () => {
    for (const valid of [
      createSessionRequestSchema.safeParse({ projectId: 'p1', kind: 'powershell', unexpected: true }).success,
      sessionIdRequestSchema.safeParse({ sessionId: 's1', unexpected: true }).success,
      projectIdRequestSchema.safeParse({ projectId: 'p1', unexpected: true }).success,
      terminalWriteRequestSchema.safeParse({ sessionId: 's1', data: 'ls', unexpected: true }).success,
      terminalResizeRequestSchema.safeParse({ sessionId: 's1', cols: 80, rows: 24, unexpected: true }).success,
      firstInputRequestSchema.safeParse({ sessionId: 's1', text: 'hello', unexpected: true }).success,
      setThemeRequestSchema.safeParse({ theme: 'dark', unexpected: true }).success
    ]) {
      expect(valid).toBe(false)
    }
  })

  it('accepts the initial application state', () => {
    expect(appStateSchema.safeParse({ version: 1, projects: [], sessions: [] }).success).toBe(true)
  })

  it('rejects unknown fields in application state records and capabilities', () => {
    const project = {
      id: 'p1',
      name: 'Project',
      path: 'E:/project',
      createdAt: '2026-08-26T00:00:00.000Z'
    }
    const ordinarySession = {
      id: 's1',
      projectId: 'p1',
      kind: 'powershell',
      title: 'Terminal',
      titleState: 'pending',
      createdAt: '2026-08-26T00:00:00.000Z',
      mode: 'ordinary',
      launchPath: 'E:/project',
      status: 'creating'
    }
    const capabilities = {
      claude: { available: true, detail: 'installed' },
      codex: { available: true, detail: 'installed' },
      gemini: { available: true, detail: 'installed' },
      copilot: { available: true, detail: 'installed' },
      cursor: { available: true, detail: 'installed' },
      comate: { available: true, detail: 'installed' },
      qwen: { available: true, detail: 'installed' },
      vscode: { available: true, detail: 'installed' }
    }

    // Every agent kind is probed at startup, so the snapshot must carry an entry for each —
    // the launcher reads availability by kind and has nowhere to fall back to.
    expect(capabilityStateSchema.safeParse(capabilities).success).toBe(true)

    expect(appStateSchema.safeParse({ version: 1, projects: [], sessions: [], unexpected: true }).success).toBe(false)
    expect(appStateSchema.safeParse({ version: 1, projects: [{ ...project, unexpected: true }], sessions: [] }).success).toBe(false)
    expect(appStateSchema.safeParse({ version: 1, projects: [], sessions: [{ ...ordinarySession, unexpected: true }] }).success).toBe(false)
    expect(capabilityStateSchema.safeParse({ ...capabilities, unexpected: true }).success).toBe(false)
    expect(capabilityStateSchema.safeParse({ ...capabilities, claude: { ...capabilities.claude, unexpected: true } }).success).toBe(false)
  })

  it('rejects worktree sessions missing any worktree metadata', () => {
    const session = {
      id: 's1',
      projectId: 'p1',
      kind: 'powershell',
      title: 'Terminal',
      titleState: 'pending',
      createdAt: '2026-08-26T00:00:00.000Z',
      mode: 'worktree',
      worktreeName: 'feature-branch',
      worktreePath: 'E:/project/.worktrees/feature-branch',
      branchName: 'feature/branch',
      launchPath: 'E:/project',
      status: 'creating'
    }

    for (const field of ['worktreeName', 'worktreePath', 'branchName'] as const) {
      const invalidSession = { ...session }
      delete invalidSession[field]

      expect(sessionRecordSchema.safeParse(invalidSession).success).toBe(false)
    }
  })

  it('accepts ordinary sessions with omitted or valid optional worktree metadata', () => {
    const ordinarySession = {
      id: 's1',
      projectId: 'p1',
      kind: 'powershell',
      title: 'Terminal',
      titleState: 'pending',
      createdAt: '2026-08-26T00:00:00.000Z',
      mode: 'ordinary',
      launchPath: 'E:/project',
      status: 'creating'
    }

    expect(sessionRecordSchema.safeParse(ordinarySession).success).toBe(true)
    expect(
      sessionRecordSchema.safeParse({
        ...ordinarySession,
        worktreeName: 'feature-branch',
        worktreePath: 'E:/project/.worktrees/feature-branch',
        branchName: 'feature/branch'
      }).success
    ).toBe(true)
  })

  it('rejects empty optional worktree metadata on ordinary sessions', () => {
    const ordinarySession = {
      id: 's1',
      projectId: 'p1',
      kind: 'powershell',
      title: 'Terminal',
      titleState: 'pending',
      createdAt: '2026-08-26T00:00:00.000Z',
      mode: 'ordinary',
      launchPath: 'E:/project',
      status: 'creating'
    }

    for (const field of ['worktreeName', 'worktreePath', 'branchName'] as const) {
      expect(sessionRecordSchema.safeParse({ ...ordinarySession, [field]: '' }).success).toBe(false)
    }
  })

  it('validates terminal write and first-input length boundaries', () => {
    const maxData = 'a'.repeat(65536)

    expect(terminalWriteRequestSchema.safeParse({ sessionId: 's1', data: maxData }).success).toBe(true)
    expect(terminalWriteRequestSchema.safeParse({ sessionId: 's1', data: `${maxData}a` }).success).toBe(false)
    expect(firstInputRequestSchema.safeParse({ sessionId: 's1', text: '' }).success).toBe(false)
    expect(firstInputRequestSchema.safeParse({ sessionId: 's1', text: maxData }).success).toBe(true)
    expect(firstInputRequestSchema.safeParse({ sessionId: 's1', text: `${maxData}a` }).success).toBe(false)
  })

  it('validates terminal resize boundaries and integer dimensions', () => {
    for (const [dimensions, expected] of [
      [{ cols: 1, rows: 1 }, true],
      [{ cols: 1000, rows: 1000 }, true],
      [{ cols: 0, rows: 24 }, false],
      [{ cols: 80, rows: 1001 }, false],
      [{ cols: 80.5, rows: 24 }, false]
    ] as const) {
      expect(terminalResizeRequestSchema.safeParse({ sessionId: 's1', ...dimensions }).success).toBe(expected)
    }
  })

  it('accepts only a non-empty list of non-empty project ids for project reordering', () => {
    expect(reorderProjectsRequestSchema.safeParse({ orderedProjectIds: ['p1', 'p2'] }).success).toBe(true)
    expect(reorderProjectsRequestSchema.safeParse({ orderedProjectIds: [] }).success).toBe(false)
    expect(reorderProjectsRequestSchema.safeParse({ orderedProjectIds: ['p1', ''] }).success).toBe(false)
    expect(reorderProjectsRequestSchema.safeParse({}).success).toBe(false)
    expect(reorderProjectsRequestSchema.safeParse({ orderedProjectIds: ['p1'], extra: true }).success).toBe(false)
  })

  it('accepts only the known themes', () => {
    for (const theme of ['dark', 'light', 'vs-dark', 'abyss', 'monokai', 'solarized-dark', 'tomorrow-night-blue']) {
      expect(setThemeRequestSchema.safeParse({ theme }).success).toBe(true)
    }
    expect(setThemeRequestSchema.safeParse({ theme: 'blue' }).success).toBe(false)
    expect(setThemeRequestSchema.safeParse({}).success).toBe(false)
  })

  // The named targets are the whole point of the schema: the renderer never sends a URL,
  // so anything that is not one of the three known keys must be rejected here.
  it('accepts only the three whitelisted external link targets', () => {
    expect(openExternalLinkRequestSchema.safeParse({ target: 'repository' }).success).toBe(true)
    expect(openExternalLinkRequestSchema.safeParse({ target: 'changelog' }).success).toBe(true)
    expect(openExternalLinkRequestSchema.safeParse({ target: 'download' }).success).toBe(true)
    expect(openExternalLinkRequestSchema.safeParse({ target: 'https://example.test' }).success).toBe(false)
    expect(openExternalLinkRequestSchema.safeParse({}).success).toBe(false)
    expect(openExternalLinkRequestSchema.safeParse({ target: 'repository', extra: true }).success).toBe(false)
  })

  it('accepts only a boolean auto-launch request', () => {
    expect(setAutoLaunchRequestSchema.safeParse({ enabled: true }).success).toBe(true)
    expect(setAutoLaunchRequestSchema.safeParse({ enabled: false }).success).toBe(true)
    expect(setAutoLaunchRequestSchema.safeParse({ enabled: 'true' }).success).toBe(false)
    expect(setAutoLaunchRequestSchema.safeParse({}).success).toBe(false)
    expect(setAutoLaunchRequestSchema.safeParse({ enabled: true, extra: 1 }).success).toBe(false)
  })

  it('accepts only a boolean window-pin request', () => {
    expect(setWindowPinnedRequestSchema.safeParse({ pinned: true }).success).toBe(true)
    expect(setWindowPinnedRequestSchema.safeParse({ pinned: false }).success).toBe(true)
    expect(setWindowPinnedRequestSchema.safeParse({ pinned: 'true' }).success).toBe(false)
    expect(setWindowPinnedRequestSchema.safeParse({}).success).toBe(false)
    expect(setWindowPinnedRequestSchema.safeParse({ pinned: true, extra: 1 }).success).toBe(false)
  })

  it('defines every IPC channel once', () => {
    expect(IPC).toEqual({
      snapshotGet: 'snapshot:get',
      workspaceSave: 'workspace:save',
      projectAdd: 'project:add',
      projectReopen: 'project:reopen',
      projectRemoveRecent: 'project:remove-recent',
      projectCloneDirectory: 'project:clone-directory',
      projectClone: 'project:clone',
      projectCloneCancel: 'project:clone-cancel',
      projectCloneProgress: 'project:clone-progress',
      projectOpenVSCode: 'project:open-vscode',
      projectOpenFolder: 'project:open-folder',
      projectOpenRepository: 'project:open-repository',
      projectCopyPath: 'project:copy-path',
      projectRemove: 'project:remove',
      projectReorder: 'project:reorder',
      projectIssueRuns: 'project:issue-runs',
      projectBranches: 'project:branches',
      sessionCreate: 'session:create',
      sessionRestore: 'session:restore',
      sessionRename: 'session:rename',
      sessionStop: 'session:stop',
      sessionReorder: 'session:reorder',
      sessionDelete: 'session:delete',
      sessionFirstInput: 'session:first-input',
      themeSet: 'theme:set',
      windowPinnedSet: 'window:pinned-set',
      appInfoGet: 'app:info',
      appUpdateCheck: 'app:update-check',
      appUpdateDownload: 'app:update-download',
      appUpdateCancel: 'app:update-cancel',
      appUpdateInstall: 'app:update-install',
      appOpenLink: 'app:open-link',
      appAutoLaunchGet: 'app:auto-launch-get',
      appAutoLaunchSet: 'app:auto-launch-set',
      systemShutdown: 'system:shutdown',
      terminalWrite: 'terminal:write',
      terminalResize: 'terminal:resize',
      notificationIdle: 'notification:idle',
      terminalReplay: 'terminal:replay',
      stateChanged: 'state:changed',
      notificationActivate: 'notification:activate',
      terminalData: 'terminal:data',
      terminalExit: 'terminal:exit',
      appUpdateProgress: 'app:update-progress',
      larkStatusGet: 'lark:status-get',
      larkSaveConfig: 'lark:save-config',
      larkStartPairing: 'lark:start-pairing',
      larkRemoveMember: 'lark:remove-member',
      larkStatusChanged: 'lark:status-changed',
      larkSessionIdle: 'lark:session-idle'
    })
    expect(new Set(Object.values(IPC)).size).toBe(Object.values(IPC).length)
  })
})

const validWorktreeSession: SessionRecord = {
  id: 's1',
  projectId: 'p1',
  kind: 'powershell',
  title: 'Terminal',
  titleState: 'pending',
  createdAt: '2026-08-26T00:00:00.000Z',
  mode: 'worktree',
  worktreeName: 'feature-branch',
  worktreePath: 'E:/project/.worktrees/feature-branch',
  branchName: 'feature/branch',
  launchPath: 'E:/project',
  status: 'creating'
}

// @ts-expect-error Worktree sessions must include all worktree metadata.
const incompleteWorktreeSession: SessionRecord = {
  id: 's1',
  projectId: 'p1',
  kind: 'powershell',
  title: 'Terminal',
  titleState: 'pending',
  createdAt: '2026-08-26T00:00:00.000Z',
  mode: 'worktree',
  worktreeName: 'feature-branch',
  worktreePath: 'E:/project/.worktrees/feature-branch',
  launchPath: 'E:/project',
  status: 'creating'
}

void incompleteWorktreeSession

describe('larkSaveConfigRequestSchema', () => {
  const request = (appId: string) => ({ enabled: true, domain: 'feishu', appId })

  it('accepts an App ID in the format the open platform issues, and an empty one', () => {
    expect(larkSaveConfigRequestSchema.parse(request('cli_a8af37daa578d029')).appId).toBe('cli_a8af37daa578d029')
    expect(larkSaveConfigRequestSchema.parse(request('  cli_a8af37daa578d029 ')).appId).toBe('cli_a8af37daa578d029')
    expect(larkSaveConfigRequestSchema.parse(request('')).appId).toBe('')
  })

  it.each(['cli_x', 'cli_a8af37daa578d02', 'cli_a8af37daa578d0299', 'xli_a8af37daa578d029', 'cli_a8af37daa578d02-'])(
    'rejects the App ID %j',
    (appId) => {
      expect(larkSaveConfigRequestSchema.safeParse(request(appId)).success).toBe(false)
    }
  )
})

describe('pty-protocol spawn', () => {
  const spawn = { type: 'spawn', id: 1, sessionId: 's1', kind: 'claude', launchPath: 'C:\\x', resume: false, cols: 80, rows: 24 }

  it('speaks version 3 so a host with the v2 prompt-file field is retired rather than confused', () => {
    expect(PTY_PROTOCOL_VERSION).toBe(3)
  })

  it('carries an optional initial prompt with a bounded file path and a source', () => {
    const initialPrompt = { file: 'C:\\p\\s1.md', source: 'task', skill: 'fast-do' }
    expect(ptyRequestSchema.parse({ ...spawn, initialPrompt })).toMatchObject({ initialPrompt })
    expect(ptyRequestSchema.safeParse(spawn).success).toBe(true)
    expect(ptyRequestSchema.safeParse({ ...spawn, initialPrompt: { file: '', source: 'issue' } }).success).toBe(false)
    expect(ptyRequestSchema.safeParse({ ...spawn, initialPrompt: { file: 'x'.repeat(1025), source: 'issue' } }).success).toBe(false)
    expect(ptyRequestSchema.safeParse({ ...spawn, initialPrompt: { file: 'C:\\p.md', source: 'other' } }).success).toBe(false)
  })

  it('rejects the retired initialPromptFile field and a skill name outside the allowed alphabet', () => {
    expect(ptyRequestSchema.safeParse({ ...spawn, initialPromptFile: 'C:\\p\\s1.md' }).success).toBe(false)
    expect(ptyRequestSchema.safeParse({ ...spawn, initialPrompt: { file: 'C:\\p.md', source: 'task', skill: 'a b' } }).success).toBe(false)
  })
})
