import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { CHANNELS, EVENT_CHANNELS } from '@shared/channels'
import type { OneDeskClient, Unsubscribe } from '@shared/client'
import type { Workspace, Repo, Issue, Memo, Run, QueueSnapshot, InboxBlocked, InboxCounts, InboxDigest, McpStatus, PlanUsage, ItemChange, IssueUpdateResult, MemoUpdateResult, Asset, AssetUpdateResult, GlobalRoots, AgentPaths, CommandListResult, AgentStatuses, AgentProbes, AgentModelChoices, AppInfo, ConfigFile, AssetBody, FileSearchResult, ReportData, HomeRunning, HomeSetup, FileTreeResult, FileOpenResult, FileSaveResult, FileProbeResult, TerminalSession, TerminalTab, TerminalShellOption, TerminalData, TerminalExit, TerminalShellSetting, WslDistros } from '@shared/models'
import type { RunEvent } from '@shared/events'
import type { IntegrationProgress } from '@shared/models'
import type { DispatchTargets, HandResult, HomeModelSetting, TaskProposal, HomeConversationPlace, Proposal, Drawing, DrawingSummary, SaveSceneResult, ScheduleFireView, SchedulePreview, ScheduleView, SummarySettings, DelegationModel, DelegationPolicy, DelegationView, EndDelegationResult, WorktreeChanges } from '@shared/models'

/**
 * ipcRenderer.invoke가 실패하면 Electron이 오류를
 * "Error invoking remote method '<channel>': Error: <원본 메시지>" 형태로
 * 두 번 감싸서 던진다. 렌더러는 전송 계층을 몰라야 하므로(설계 §4 규칙 2)
 * 채널명과 이중 Error: 접두사를 벗겨 원본 메시지만 남긴다.
 * 정규식이 매칭되지 않으면(포맷이 바뀐 경우) 메시지를 잃지 않도록 원본을 그대로 던진다.
 */
async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return await ipcRenderer.invoke(channel, ...args)
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    const m = raw.match(/^Error invoking remote method '[^']*': (?:\w*Error: )?([\s\S]*)$/)
    throw new Error(m?.[1] ?? raw)
  }
}

const client: OneDeskClient = {
  workspaces: {
    list: () => call<Workspace[]>(CHANNELS.workspacesList),
    create: (input) => call<Workspace>(CHANNELS.workspacesCreate, input),
    rename: (id, name) => call<Workspace>(CHANNELS.workspacesRename, id, name),
    updateDefaults: (input) => call<Workspace>(CHANNELS.workspacesUpdateDefaults, input),
    updatePaths: (input) => call<Workspace>(CHANNELS.workspacesUpdatePaths, input),
    checkAgents: (workspaceId) => call<AgentStatuses>(CHANNELS.workspacesCheckAgents, workspaceId),
    probeAgents: (workspaceId, refresh) =>
      call<AgentProbes>(CHANNELS.workspacesProbeAgents, workspaceId, refresh),
    modelChoices: (workspaceId, cwd) => call<AgentModelChoices>(CHANNELS.workspacesModelChoices, workspaceId, cwd),
    remove: (id) => call<void>(CHANNELS.workspacesRemove, id),
    home: () => call<HomeConversationPlace>(CHANNELS.workspacesHome)
  },
  repos: {
    list: (workspaceId) => call<Repo[]>(CHANNELS.reposList, workspaceId),
    create: (input) => call<Repo>(CHANNELS.reposCreate, input),
    rename: (id, name) => call<Repo>(CHANNELS.reposRename, id, name),
    update: (input) => call<Repo>(CHANNELS.reposUpdate, input),
    remove: (id) => call<void>(CHANNELS.reposRemove, id),
    openInEditor: (id) => call<void>(CHANNELS.reposOpenInEditor, id)
  },
  issues: {
    list: (query) => call<Issue[]>(CHANNELS.issuesList, query),
    create: (input) => call<Issue>(CHANNELS.issuesCreate, input),
    update: (input) => call<Issue>(CHANNELS.issuesUpdate, input),
    updateIfUnchanged: (input) =>
      call<IssueUpdateResult>(CHANNELS.issuesUpdateIfUnchanged, input),
    remove: (id) => call<void>(CHANNELS.issuesRemove, id),
    markSeen: (id) => call<void>(CHANNELS.issuesMarkSeen, id)
  },
  memos: {
    list: (query) => call<Memo[]>(CHANNELS.memosList, query),
    create: (input) => call<Memo>(CHANNELS.memosCreate, input),
    update: (input) => call<Memo>(CHANNELS.memosUpdate, input),
    updateIfUnchanged: (input) =>
      call<MemoUpdateResult>(CHANNELS.memosUpdateIfUnchanged, input),
    remove: (id) => call<void>(CHANNELS.memosRemove, id)
  },
  drawings: {
    list: (query) => call<DrawingSummary[]>(CHANNELS.drawingsList, query),
    get: (id) => call<Drawing | null>(CHANNELS.drawingsGet, id),
    create: (input) => call<Drawing>(CHANNELS.drawingsCreate, input),
    rename: (id, title) => call<DrawingSummary>(CHANNELS.drawingsRename, id, title),
    saveScene: (input) => call<SaveSceneResult>(CHANNELS.drawingsSaveScene, input),
    remove: (id) => call<void>(CHANNELS.drawingsRemove, id)
  },
  reports: {
    build: (input) => call<ReportData>(CHANNELS.reportsBuild, input)
  },
  home: {
    running: () => call<HomeRunning[]>(CHANNELS.homeRunning),
    setup: () => call<HomeSetup>(CHANNELS.homeSetup)
  },
  proposals: {
    pending: (workspaceId) => call<Proposal[]>(CHANNELS.proposalsPending, workspaceId),
    accept: (id, choice) => call<{ issue: Issue; conversation: Run }>(CHANNELS.proposalsAccept, id, choice),
    decline: (id) => call<Proposal>(CHANNELS.proposalsDecline, id),
    tasks: (rootRunId) => call<TaskProposal[]>(CHANNELS.proposalsTasks, rootRunId),
    acceptTask: (id, input) => call<HandResult>(CHANNELS.proposalsAcceptTask, id, input)
  },
  schedules: {
    list: () => call<ScheduleView[]>(CHANNELS.schedulesList),
    create: (input) => call<ScheduleView>(CHANNELS.schedulesCreate, input),
    update: (id, input) => call<ScheduleView>(CHANNELS.schedulesUpdate, id, input),
    setEnabled: (id, enabled) => call<ScheduleView>(CHANNELS.schedulesSetEnabled, id, enabled),
    remove: (id) => call<void>(CHANNELS.schedulesRemove, id),
    runNow: (id) => call<Run>(CHANNELS.schedulesRunNow, id),
    fires: (id) => call<ScheduleFireView[]>(CHANNELS.schedulesFires, id),
    preview: (trigger, timeZone) => call<SchedulePreview>(CHANNELS.schedulesPreview, trigger, timeZone)
  },
  delegations: {
    list: (workspaceId) => call<DelegationView[]>(CHANNELS.delegationsList, workspaceId),
    create: (issueId) => call<DelegationView>(CHANNELS.delegationsCreate, issueId),
    end: (issueId, input) => call<EndDelegationResult>(CHANNELS.delegationsEnd, issueId, input),
    retry: (issueId) => call<DelegationView>(CHANNELS.delegationsRetry, issueId),
    changes: (issueId) => call<WorktreeChanges | null>(CHANNELS.delegationsChanges, issueId),
    openInEditor: (issueId) => call<void>(CHANNELS.delegationsOpenInEditor, issueId),
    policy: (workspaceId) => call<DelegationPolicy>(CHANNELS.delegationsPolicy, workspaceId),
    setPolicy: (workspaceId, input) => call<DelegationPolicy>(CHANNELS.delegationsSetPolicy, workspaceId, input),
    handNew: (input) => call<HandResult>(CHANNELS.delegationsHandNew, input),
    targets: () => call<DispatchTargets>(CHANNELS.delegationsTargets),
    repoReason: (repoId) => call<string | null>(CHANNELS.delegationsRepoReason, repoId)
  },
  assets: {
    list: (query) => call<Asset[]>(CHANNELS.assetsList, query),
    createAuthored: (input) => call<Asset>(CHANNELS.assetsCreateAuthored, input),
    updateIfUnchanged: (input) =>
      call<AssetUpdateResult>(CHANNELS.assetsUpdateIfUnchanged, input),
    remove: (id) => call<void>(CHANNELS.assetsRemove, id),
    rescan: (workspaceId) => call<Asset[]>(CHANNELS.assetsRescan, workspaceId),
    readBody: (id) => call<AssetBody>(CHANNELS.assetsReadBody, id)
  },
  files: {
    search: (input) => call<FileSearchResult>(CHANNELS.filesSearch, input),
    tree: (input) => call<FileTreeResult>(CHANNELS.filesTree, input),
    open: (ref) => call<FileOpenResult>(CHANNELS.filesOpen, ref),
    save: (input) => call<FileSaveResult>(CHANNELS.filesSave, input),
    probe: (ref) => call<FileProbeResult>(CHANNELS.filesProbe, ref)
  },
  commands: {
    list: (target) => call<CommandListResult>(CHANNELS.commandsList, target),
    refresh: (target) => call<CommandListResult>(CHANNELS.commandsRefresh, target)
  },
  settings: {
    globalRoots: () => call<GlobalRoots>(CHANNELS.settingsGetGlobalRoots),
    setGlobalRoots: (roots) => call<GlobalRoots>(CHANNELS.settingsSetGlobalRoots, roots),
    agentPaths: () => call<AgentPaths>(CHANNELS.settingsGetAgentPaths),
    setAgentPaths: (paths) => call<AgentPaths>(CHANNELS.settingsSetAgentPaths, paths),
    terminalShell: () => call<TerminalShellSetting>(CHANNELS.settingsGetTerminalShell),
    wslClaudePath: () => call<string | null>(CHANNELS.settingsGetWslClaudePath),
    setWslClaudePath: (path) => call<string | null>(CHANNELS.settingsSetWslClaudePath, path),
    wslGlobalRoots: () => call<string[]>(CHANNELS.settingsGetWslGlobalRoots),
    setWslGlobalRoots: (roots) => call<string[]>(CHANNELS.settingsSetWslGlobalRoots, roots),
    setTerminalShell: (path) => call<TerminalShellSetting>(CHANNELS.settingsSetTerminalShell, path),
    sessionIdleMinutes: () => call<number>(CHANNELS.settingsGetSessionIdleMinutes),
    setSessionIdleMinutes: (minutes) => call<number>(CHANNELS.settingsSetSessionIdleMinutes, minutes),
    summaryModel: () => call<string>(CHANNELS.settingsGetSummaryModel),
    setSummaryModel: (model) => call<string>(CHANNELS.settingsSetSummaryModel, model),
    summarySettings: () => call<SummarySettings>(CHANNELS.settingsGetSummarySettings),
    setSummarySettings: (value) => call<SummarySettings>(CHANNELS.settingsSetSummarySettings, value),
    delegationModel: () => call<DelegationModel | null>(CHANNELS.settingsGetDelegationModel),
    setDelegationModel: (value) => call<DelegationModel | null>(CHANNELS.settingsSetDelegationModel, value),
    homeModel: () => call<HomeModelSetting>(CHANNELS.settingsGetHomeModel),
    setHomeModel: (value) => call<HomeModelSetting>(CHANNELS.settingsSetHomeModel, value)
  },
  wsl: {
    listDistros: () => call<WslDistros>(CHANNELS.wslListDistros)
  },
  terminal: {
    startTest: (input) => call<import('@shared/models').CliTestSession>(CHANNELS.terminalStartTest, input),
    stopTest: () => call<void>(CHANNELS.terminalStopTest),
    open: (input) => call<TerminalTab[]>(CHANNELS.terminalOpen, input),
    shells: (input) => call<TerminalShellOption[]>(CHANNELS.terminalShells, input),
    create: (input) => call<TerminalSession>(CHANNELS.terminalCreate, input),
    attach: (ref) => call<TerminalSession>(CHANNELS.terminalAttach, ref),
    restart: (input) => call<TerminalSession>(CHANNELS.terminalRestart, input),
    close: (ref) => call<void>(CHANNELS.terminalClose, ref),
    write: (tabId, data) => { ipcRenderer.send(CHANNELS.terminalWrite, tabId, data) },
    resize: (tabId, cols, rows) => { ipcRenderer.send(CHANNELS.terminalResize, tabId, cols, rows) }
  },
  runs: {
    list: (workspaceId) => call<Run[]>(CHANNELS.runsList, workspaceId),
    start: (input) => call<Run>(CHANNELS.runsStart, input),
    cancel: (runId) => call<void>(CHANNELS.runsCancel, runId),
    readLog: (runId) => call<RunEvent[]>(CHANNELS.runsReadLog, runId),
    queueSnapshot: () => call<QueueSnapshot>(CHANNELS.runsQueueSnapshot),
    setConcurrencyLimit: (n) => call<QueueSnapshot>(CHANNELS.runsSetConcurrencyLimit, n),
    inbox: () => call<Run[]>(CHANNELS.runsInbox),
    inboxCounts: () => call<InboxCounts>(CHANNELS.runsInboxCounts),
    inboxBlocked: () => call<InboxBlocked[]>(CHANNELS.runsInboxBlocked),
    inboxDigests: (rootRunIds) => call<InboxDigest[]>(CHANNELS.runsInboxDigests, rootRunIds),
    summarize: (rootRunIds) => call<void>(CHANNELS.runsSummarize, rootRunIds),
    markReviewed: (runId, kind) => call<Run>(CHANNELS.runsMarkReviewed, runId, kind),
    resume: (input) => call<Run>(CHANNELS.runsResume, input),
    close: (rootRunId) => call<Run>(CHANNELS.runsClose, rootRunId),
    rename: (rootRunId, title) => call<Run>(CHANNELS.runsRename, rootRunId, title),
    assignIssue: (rootRunId, issueId) => call<Run>(CHANNELS.runsAssignIssue, rootRunId, issueId)
  },
  mcp: {
    status: () => call<McpStatus>(CHANNELS.mcpStatus)
  },
  account: {
    planUsage: () => call<PlanUsage | null>(CHANNELS.accountPlanUsage)
  },
  app: {
    info: () => call<AppInfo>(CHANNELS.appInfo),
    reveal: (target) => call<void>(CHANNELS.appReveal, target),
    configFiles: (workspaceId) => call<ConfigFile[]>(CHANNELS.appConfigFiles, workspaceId),
    openConfigFile: (ref) => call<void>(CHANNELS.appOpenConfigFile, ref),
    pickDirectory: (options) => call<string | null>(CHANNELS.appPickDirectory, options),
    pickFile: () => call<string | null>(CHANNELS.appPickFile),
    openPanelWindow: (scope) => call<void>(CHANNELS.appOpenPanelWindow, scope),
    openDrawingWindow: (drawingId) => call<void>(CHANNELS.appOpenDrawingWindow, drawingId)
  },
  events: {
    // contextBridge는 함수를 프록시로 넘기므로 이 클로저가 렌더러에서 호출 가능하다.
    onRunEvent(cb: (event: RunEvent) => void): Unsubscribe {
      const listener = (_e: IpcRendererEvent, event: RunEvent) => cb(event)
      ipcRenderer.on(EVENT_CHANNELS.runEvent, listener)
      return () => { ipcRenderer.off(EVENT_CHANNELS.runEvent, listener) }
    },
    onIntegrationProgress(cb) {
      const listener = (_e: IpcRendererEvent, event: IntegrationProgress) => cb(event)
      ipcRenderer.on(EVENT_CHANNELS.integrationProgress, listener)
      return () => { ipcRenderer.off(EVENT_CHANNELS.integrationProgress, listener) }
    },
    onRunUpdate(cb: (run: Run) => void): Unsubscribe {
      const listener = (_e: IpcRendererEvent, run: Run) => cb(run)
      ipcRenderer.on(EVENT_CHANNELS.runUpdate, listener)
      return () => { ipcRenderer.off(EVENT_CHANNELS.runUpdate, listener) }
    },
    onQueueUpdate(cb: (snapshot: QueueSnapshot) => void): Unsubscribe {
      const listener = (_e: IpcRendererEvent, snapshot: QueueSnapshot) => cb(snapshot)
      ipcRenderer.on(EVENT_CHANNELS.queueUpdate, listener)
      return () => { ipcRenderer.off(EVENT_CHANNELS.queueUpdate, listener) }
    },
    onInboxUpdate(cb: (counts: InboxCounts) => void): Unsubscribe {
      const listener = (_e: IpcRendererEvent, counts: InboxCounts) => cb(counts)
      ipcRenderer.on(EVENT_CHANNELS.inboxUpdate, listener)
      return () => { ipcRenderer.off(EVENT_CHANNELS.inboxUpdate, listener) }
    },
    onMcpStatus(cb: (status: McpStatus) => void): Unsubscribe {
      const listener = (_e: IpcRendererEvent, status: McpStatus) => cb(status)
      ipcRenderer.on(EVENT_CHANNELS.mcpStatusUpdate, listener)
      return () => { ipcRenderer.off(EVENT_CHANNELS.mcpStatusUpdate, listener) }
    },
    onPlanUsage(cb: (usage: PlanUsage) => void): Unsubscribe {
      const listener = (_e: IpcRendererEvent, usage: PlanUsage) => cb(usage)
      ipcRenderer.on(EVENT_CHANNELS.planUsageUpdate, listener)
      return () => { ipcRenderer.off(EVENT_CHANNELS.planUsageUpdate, listener) }
    },
    onItemChanged(cb: (change: ItemChange) => void): Unsubscribe {
      const listener = (_e: IpcRendererEvent, change: ItemChange) => cb(change)
      ipcRenderer.on(EVENT_CHANNELS.itemChanged, listener)
      return () => { ipcRenderer.off(EVENT_CHANNELS.itemChanged, listener) }
    },
    onTerminalData(cb: (data: TerminalData) => void): Unsubscribe {
      const listener = (_e: IpcRendererEvent, data: TerminalData) => cb(data)
      ipcRenderer.on(EVENT_CHANNELS.terminalData, listener)
      return () => { ipcRenderer.off(EVENT_CHANNELS.terminalData, listener) }
    },
    onTerminalExit(cb: (exit: TerminalExit) => void): Unsubscribe {
      const listener = (_e: IpcRendererEvent, exit: TerminalExit) => cb(exit)
      ipcRenderer.on(EVENT_CHANNELS.terminalExit, listener)
      return () => { ipcRenderer.off(EVENT_CHANNELS.terminalExit, listener) }
    }
  }
}

contextBridge.exposeInMainWorld('oneDesk', client)
