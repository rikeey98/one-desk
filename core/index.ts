import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, statSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from './db/open'
import { createWorkspaceRepository } from './db/repositories/workspace'
import { createRepoRepository } from './db/repositories/repo'
import { createAssetRepository } from './db/repositories/asset'
import { createAssetService } from './assets/service'
import { createSummaryRepository } from './db/repositories/summary'
import { createSummaryAsker } from './summaries/ask'
import { createSummaryService } from './summaries/service'
import { summaryTargetOf } from './summaries/target'
import { readAssetBody } from './assets/body'
import { createCommandService } from './commands/service'
import { createAgentProbeService } from './agent/service'
import { createModelCatalog } from './agent/models'
import { createModelChoiceCatalog } from './agent/modelChoices'
import { checkAuth } from './agent/auth'
import { runCli, runCliIn, runQueryIn } from './agent/exec'
import { probeCommands } from './commands/probe'
import { describeCommands } from './commands/describe'
import type { GlobalRoots } from './db/repositories/setting'
import type {
  UpdateRepoInput, AppPaths, ConfigFile, FileSearchInput, BuildReportInput, ReportData, FileTreeInput, FileRef, FileSaveInput
, AgentEnv, WslDistros, HomeRunning, HomeSetup, HomeConversationPlace } from '@shared/models'
import { PANEL_KINDS, type PanelScope } from '@shared/panelWindow'
import { createFileService } from './files/service'
import { createTerminalService, type SpawnPty } from './terminal/service'
import { discoverShells, resolveShell, resolveShellKey, shellEnv, type ShellLookup } from './terminal/shell'
import { findExecutable } from './runner/executable'
import { appLoaderEnv, userProcessEnv } from './runner/userEnv'
import { taskkillTree, taskkillTreeSync } from './runner/terminate'
import { buildReport } from './reports/build'
import { homeSetup, runningTurns, type RunningSources } from './home/running'
import { applyRunEvent, dropRun, type LiveMap } from './home/live'
import { createIssueRepository } from './db/repositories/issue'
import { createMemoRepository } from './db/repositories/memo'
import { createDrawingRepository } from './db/repositories/drawing'
import { createRunRepository } from './db/repositories/run'
import { createProposalRepository } from './db/repositories/proposal'
import { createProposalService } from './proposals/service'
import { createInboxReader } from './inbox'
import { createTaskService } from './tasks/hand'
import { homeConversationSettled } from './tasks/settle'
import { buildRoster } from './context/roster'
import { readRepoLead } from './home/readme'
import { createDelegationRepository } from './db/repositories/delegation'
import { createWorktreeRepository } from './db/repositories/worktree'
import { createWorktreeService } from './worktrees/service'
import { runSetup, setupEnv } from './worktrees/setup'
import { guardDelegated } from './delegations/guard'
import { createDelegationService } from './delegations/service'
import { createDispatcher } from './delegations/dispatcher'
import { createRunManager } from './runner/manager'
import { createExecutionService } from './execution'
import { claudeCodeAdapter } from './runner/adapters/claudeCode'
import { opencodeAdapter } from './runner/adapters/opencode'
import { resolveAgentPath } from './runner/agentPath'
import { envOfRepo, HOST_ENV, type ProcessEnvSpec } from './wsl/env'
import { createWslPreflight } from './wsl/preflight'
import { createWslPaths } from './wsl/paths'
import { createWslHome, expandWslRoots } from './wsl/home'
import { createConfigFiles } from './app/configFiles'
import { listDistros } from './wsl/distros'
import { folderStartOf } from './wsl/folderStart'
import { isWslUnc, parseWslPath } from '@shared/wslPath'
import { pathKey, repoOfCwd } from '@shared/repoPath'
import { killGroup, killGroupSync, killSession, killSessionSync } from './wsl/kill'
import { LAUNCHER_FILE } from './wsl/launch'
import type { AgentDefaults } from './runner/agentPath'
import type { PreflightResult } from './runner/types'
import { findVscodeExecutable, newWindowArgs } from './editor/vscodeLaunch'
import { vscodeFolderUrl } from './editor/vscodeUrl'
import type { AgentModelChoices, AgentProbes, AgentStatuses, ModelChoices } from '@shared/models'
import { createSettingRepository } from './db/repositories/setting'
import { createRunQueue } from './runner/queue'
import { createMcpHost } from './mcp/host'
import {
  notifyingIssues, notifyingMemos, notifyingAssets, notifyingRepos, notifyingWorkspaces,
  announcingAssignedConversations, notifyingProposals, notifyingDrawings, notifyingSchedules, notifyingDelegations, type Notify
} from './changes'
import { HOME_LOCKED, lockHomeCreate, lockHomeWorkspace, type IsHome } from './homeGuard'
import { createScheduleRepository } from './db/repositories/schedule'
import { createScheduler } from './schedules/scheduler'
import { presentContext, validateScheduleInput } from './schedules/input'
import { nextSlots, validateTrigger } from './schedules/clock'
import { consoleErrorSink, NotFoundError, type ErrorSink } from './errors'
import type { AgentAdapter } from './runner/types'
import type { RunEvent } from '@shared/events'
import type {
  AcceptIssueProposal, AgentKind, AgentPaths, DispatchTargets, Drawing, HandInput, HandResult, HomeModelSetting, TaskProposal, InboxBlocked, InboxCounts, InboxDigest, Issue, ItemChange, Proposal, McpStatus, PlanUsage, QueueSnapshot, Repo, Run,
  Schedule, ScheduleFire, ScheduleFireView, ScheduleInput, SchedulePreview, ScheduleView,
  SummarySettings, DelegationModel, DelegationPolicy, DelegationPolicyInput, DelegationView, EndDelegationInput, EndDelegationResult, WorktreeChanges,
  CliTestInput, TerminalCreateInput, TerminalData, TerminalExit, TerminalOpenInput, TerminalTabInput, TerminalTabRef,
  TerminalShellSetting, Workspace
} from '@shared/models'

/**
 * agent 종류 → 어댑터. **밖으로 꺼낸 이유는 테스트가 이 한 줄을 볼 수 있게
 * 하기 위해서다** — 배선(맵 한 줄)은 그 자체로 되돌릴 수 있는 변이이고,
 * 과거 두 단계에서 새어나간 자리는 예외 없이 이런 한 줄이었다.
 */
export function createAdapters(): Record<AgentKind, AgentAdapter> {
  return {
    'claude-code': claudeCodeAdapter,
    opencode: opencodeAdapter
  }
}

export interface CoreOptions {
  /** DB와 로그를 둘 디렉토리. Electron의 userData 경로를 main이 넘긴다. */
  dataDir: string
  /** 마이그레이션 디렉토리 (패키징 시 위치가 달라진다) */
  migrationsDir: string
  /**
   * MCP stdio 브리지의 경로 (패키징 시 위치가 달라진다).
   *
   * 생략하면 `core/mcp/bridge.mjs`를 이 파일 기준으로 찾는다 — 테스트와
   * `pnpm dev`가 그 경로로 돈다. 패키징된 앱은 main이 resourcesPath를 넘긴다.
   */
  bridgePath?: string
  /**
   * WSL 런처 스크립트(`core/wsl/launcher.sh`)의 경로 — 브리지와 같은 이유로 extraResources다(`docs/sdlc/wsl-support/` FR-10).
   * 생략하면 이 파일 기준으로 찾는다(테스트·`pnpm dev`). 패키징된 앱은 main이 resourcesPath를 넘긴다.
   */
  launcherPath?: string
  /** 브리지를 띄울 실행 파일. 기본은 현재 프로세스(패키징 앱에서는 Electron 바이너리). */
  execPath?: string
  /**
   * 사용자 홈 디렉토리. 글로벌 asset 경로의 기본값이 여기서 나온다.
   *
   * **`core/`가 스스로 알지 않는다.** `os.homedir()`를 여기서 부르면 테스트가 개발자의
   * 실제 홈을 훑게 되어 사람마다 결과가 달라진다. main이 `app.getPath('home')`을 넘기고,
   * 테스트는 임시 디렉토리를 넘긴다. 선택 인자로 두지 않는다 — 빠뜨리면 글로벌 경로가
   * 조용히 비고, 그것이 이번에 고치려던 증상 그 자체다.
   */
  homeDir: string
  /**
   * 코드 칸 터미널의 pty를 띄우는 함수 — main이 `node-pty`의 `spawn`을 넘긴다(docs/sdlc/code-editor/terminal-spec.md FR-21).
   * 네이티브 모듈이라 core가 직접 import하지 않고 받는다 — 단위 테스트는 가짜를 넘긴다. **선택 인자로 두지 않는다** — main의
   * 한 줄을 빠뜨려도 조용히 컴파일되면 터미널만 죽는다(`homeDir`와 같은 규칙).
   */
  spawnPty: SpawnPty
  /**
   * WSL 가용성 판정에만 쓴다 (docs/sdlc/wsl-support/ FR-4) — Windows가 아니면 `agentEnv: 'wsl'`을 저장도 거부한다. 기본은
   * `process.platform`. 테스트가 `win32`를 넘겨 개발 장비에서 WSL repo를 둔다. 터미널·취소의 플랫폼 갈래는 이 값을 보지 않는다.
   */
  platform?: NodeJS.Platform
  /**
   * 정기 실행의 확인 간격 (docs/sdlc/scheduled-runs/ FR-13). 기본 30초. e2e는 main이 `ONE_DESK_SCHEDULE_TICK_MS`를 읽어 길게 넘겨 부팅 때의
   * 한 번만 돌게 한다(놓친 실행을 결정적으로 본다).
   */
  scheduleTickMs?: number
  /** core가 삼킨 오류를 흘려보낼 곳. 기본은 stderr */
  onError?: ErrorSink
}

const RUN_EVENT = 'run-event'
const RUN_UPDATE = 'run-update'
const QUEUE_UPDATE = 'queue-update'
const INBOX_UPDATE = 'inbox-update'
const MCP_STATUS = 'mcp-status'
const PLAN_USAGE = 'plan-usage'
const ITEM_CHANGED = 'item-changed'
const TERMINAL_DATA = 'terminal-data'
const TERMINAL_EXIT = 'terminal-exit'

export function createCore(opts: CoreOptions) {
  const onError = opts.onError ?? consoleErrorSink

  // 정보 탭이 보여주는 경로는 여기서 실제로 여는 것과 같은 값이어야 한다 — 따로
  // 조립하면 어긋난 자리를 아무도 못 본다.
  const dbFile = join(opts.dataDir, 'one-desk.db')
  const logDir = join(opts.dataDir, 'logs')

  const db = openDb({
    file: dbFile,
    migrationsDir: opts.migrationsDir
  })

  const emitter = new EventEmitter()

  /**
   * 바뀜 알림 (docs/sdlc/item-windows/ spec FR-17). 저장소를 **여기서 한 번** 감싸고, 감싼 것을 IPC 표면과
   * MCP `deps`에 같이 넘긴다 — MCP 쪽만 맨 저장소를 받으면 agent가 고친 것이 패널 창에 안 보인다.
   * 리스너가 던지면 삼킨다: 쓰기는 이미 끝났고, 알림 하나 때문에 그 쓰기가 실패로 보이면 안 된다.
   */
  const notify: Notify = (change) => {
    try { emitter.emit(ITEM_CHANGED, change) } catch (err) { onError('바뀜 알림 실패', err) }
    // 막힌 맡김에는 run이 없다 — run의 알림에만 기대면 배지가 오르지 않는다 (home-dispatch plan §0의 7)
    if (change.kind === 'delegation') {
      try { emitInbox() } catch (err) { onError('인박스 알림 실패', err) }
    }
  }
  /**
   * 홈 대화가 사는 숨은 workspace (docs/sdlc/home-conversation/ FR-2·FR-6). 부팅에 없으면 만들고 그 id는 앱이 사는 동안 같다. 저장소의
   * `list()`는 홈을 주지 않으므로 사이드바·리포트·홈 카드·asset 스캔은 손대지 않아도 홈을 안 본다(FR-3). 홈 행에 손대는 길은 아래의 가드가
   * 막는다(FR-4) — 감싼 저장소를 IPC 표면과 MCP `deps`가 같이 받는다(바뀜 알림과 같은 규칙).
   */
  const workspaceRows = createWorkspaceRepository(db)
  const homeWorkspaceId = workspaceRows.ensureHome().id
  const isHome: IsHome = (workspaceId) => workspaceId === homeWorkspaceId
  const homeCwd = join(opts.dataDir, 'home-conversation')
  mkdirSync(homeCwd, { recursive: true })
  const workspaces = lockHomeWorkspace(notifyingWorkspaces(workspaceRows, notify), isHome)
  const runs = createRunRepository(db)
  // 맡긴 이슈 (docs/sdlc/delegated-issues/). 감싼 것을 디스패처·가드가 받고, 닫기 흐름은 맨 저장소로 쓴다(FR-23).
  // **MCP deps에는 넘기지 않는다** — workspace를 넘는 목록이고 agent가 스스로 맡기거나 거두면 안 된다(NFR-4).
  const delegationRows = createDelegationRepository(db)
  const delegations = notifyingDelegations(delegationRows, notify)
  const worktreeRows = createWorktreeRepository(db)
  // 할당된 대화의 이슈 이름·삭제를 대화 화면이 곧바로 따라간다 (docs/sdlc/conversation-issue/ FR-26).
  // 알림이 던져도 쓰기는 이미 끝났다 — notify와 같이 삼킨다.
  // **맡긴 이슈의 가드가 그 위에 한 번 씌워진다** (delegated-issues FR-8) — IPC 표면과 MCP deps가 같은 것을 받아야 agent의
  // `update_issue`도 시작한 맡김의 이슈를 완료로 못 바꾼다.
  const issues = lockHomeCreate(guardDelegated(announcingAssignedConversations(
    notifyingIssues(createIssueRepository(db), notify),
    runs,
    (run) => {
      try { emitter.emit(RUN_UPDATE, run) } catch (err) { onError('대화 갱신 알림 실패', err) }
    }
  ), { delegations, worktrees: worktreeRows }), 'create', isHome)
  const memos = lockHomeCreate(notifyingMemos(createMemoRepository(db), notify), 'create', isHome)
  // repo의 그림 (docs/sdlc/drawings/ FR-4·FR-6). IPC 표면만 받는다 — MCP deps에는 넘기지 않는다: agent는 그림을 못 본다(intent 결정 4)
  const drawings = notifyingDrawings(createDrawingRepository(db), notify)
  // agent의 제안 (docs/sdlc/agent-proposals/ FR-12) — 감싼 것을 MCP deps와 IPC 표면이 같이 받는다. 받기는 맨 저장소로(FR-18)
  const proposalRows = createProposalRepository(db, onError)
  const proposals = notifyingProposals(proposalRows, notify)
  const proposalService = createProposalService({
    db, runs, issues: createIssueRepository(db), proposals: proposalRows, repos: createRepoRepository(db)
  })
  const repos = lockHomeCreate(notifyingRepos(createRepoRepository(db), notify), 'create', isHome)
  // 정기 실행 (docs/sdlc/scheduled-runs/). 감싼 것을 스케줄러와 IPC 표면이 같이 받는다 — 스케줄러의 기록·끄기도 화면에 닿는다.
  // **MCP deps에는 넘기지 않는다**(FR-25) — workspace를 넘는 목록이다.
  const schedules = notifyingSchedules(createScheduleRepository(db, onError), notify)
  const assetRows = lockHomeCreate(notifyingAssets(createAssetRepository(db), notify), 'createAuthored', isHome)
  const settings = createSettingRepository(db, opts.homeDir)
  /**
   * 실행 파일 경로의 유일한 해석 자리 — 실행·설정 화면·슬래시 커맨드·인증 확인이 전부 여기를 탄다.
   * 앱 기본값은 매번 읽는다(설정에서 바뀐다). `docs/sdlc/agent-path-default/` FR-1.
   */
  const agentDefaults = (): AgentDefaults => ({ ...settings.agentPaths(), claudeWsl: settings.wslClaudePath() })
  const agentPathOf = (kind: AgentKind, env: ProcessEnvSpec, workspace: Workspace | null) =>
    resolveAgentPath(kind, env, workspace, agentDefaults())
  const workspaceOf = (workspaceId: string) => workspaces.list().find((w) => w.id === workspaceId) ?? null

  const wslSupported = (opts.platform ?? process.platform) === 'win32'

  /**
   * `agentEnv: 'wsl'`의 조건 (wsl-support FR-2·FR-4) — Windows여야 하고 경로가 `\\wsl$\<배포판>\…` 모양이어야 한다. 저장소는
   * 파일시스템도 OS도 모르므로 여기서 본다. host repo의 경로가 WSL 폴더인 것은 막지 않는다.
   */
  const assertWslRepo = (agentEnv: AgentEnv | undefined, path: string): void => {
    if (agentEnv !== 'wsl') return
    if (!wslSupported) throw new Error('WSL은 Windows에서만 쓸 수 있습니다')
    if (!parseWslPath(path)) throw new Error(`WSL repo의 경로는 \\\\wsl$\\<배포판>\\… 이어야 합니다: ${path}`)
  }

  /**
   * repo 경로는 있는 폴더여야 한다 — 실행의 cwd가 그대로 이 값이라 없는 경로를 받아 두면 다음 실행이 원인을 모르는 ENOENT로
   * 끝난다.
   */
  const assertRepoPath = (path: string): void => {
    let isDir = false
    try { isDir = statSync(path).isDirectory() } catch { isDir = false }
    if (!isDir) throw new Error(`존재하지 않는 경로입니다: ${path}`)
  }

  /** 그 workspace의 첫 WSL repo (FR-13) — `checkAgents`·`probeAgents`의 `wsl` 칸이 보는 것 */
  const firstWslRepo = (workspaceId: string): { distro: string; cwd: string } | null => {
    for (const r of repos.list(workspaceId)) {
      const env = envOfRepo(r)
      if (env.kind === 'wsl') return { distro: env.distro, cwd: r.path }
    }
    return null
  }

  /**
   * WSL 안의 claude 판정 (wsl-support FR-13) — 설정 화면과 실행이 같이 쓴다. 캐시는 `probeAgents(refresh)`가 비운다. `test -x`·
   * `bash -lc 'command -v claude'`는 agent CLI가 아니라 로그인 셸로 한 번 더 감싸지 않는다(`runQueryIn`, §4-C)
   */
  const wslPreflight = createWslPreflight({
    run: (env, executable, args) => runQueryIn(env)({ executable, args })
  })

  /**
   * "이 작업 디렉토리에서 이 CLI를 띄울 수 있나"의 **유일한 판정** (wsl-support FR-7·FR-13). 실행 서비스의
   * `resolveExecutable`·슬래시 커맨드 probe·인증 확인이 전부 여기를 탄다 — 갈라지면 설정 화면은 초록인데 실행은 막힌다.
   * WSL repo면 claude는 WSL 안에서 판정하고 opencode는 아직 막는다(FR-7 — 어댑터는 repo를 모르므로 여기서 가른다).
   */
  const preflightFor = (kind: AgentKind, workspaceId: string, cwd: string, pathOverride: string | null = null): Promise<PreflightResult> => {
    return preflightIn(kind, envOfCwd(workspaceId, cwd), workspaceOf(workspaceId), pathOverride)
  }

  /**
   * `pathOverride`는 연동 테스트가 그 턴에만 준 실행 파일이다 — 저장된 해석(`agentPathOf`) 전체를 대신한다. 판정(.cmd 거부·버전 게이트·
   * WSL 안의 `test -x`)은 저장된 경로와 같은 길을 탄다.
   */
  const preflightIn = (kind: AgentKind, env: ProcessEnvSpec, ws: Workspace | null, pathOverride: string | null = null): Promise<PreflightResult> => {
    const path = pathOverride ?? agentPathOf(kind, env, ws)
    if (env.kind === 'wsl') {
      if (kind === 'opencode') {
        return Promise.resolve({ ok: false, reason: 'WSL repo에서는 OpenCode를 아직 쓸 수 없습니다' })
      }
      return wslPreflight.claude(env.distro, path)
    }
    return adapters[kind].preflight(path)
  }

  /**
   * 그 작업 디렉토리의 프로세스를 어디서 띄우나 (`docs/sdlc/wsl-support/` spec FR-8) — cwd와 경로가 같은 그 workspace의
   * repo의 `agentEnv`. 실행 서비스의 `envOfCwd`와 같은 판정이다(둘 다 `envOfRepo`). 등록된 repo가 아니면 host.
   */
  const envOfCwd = (workspaceId: string, cwd: string): ProcessEnvSpec => {
    // 화면·실행 서비스와 같은 `repoOfCwd`다 — 맡긴 이슈의 worktree도 그 repo의 환경이다 (delegated-issues FR-10)
    const found = repoOfCwd(cwd, repos.list(workspaceId))
    return found ? envOfRepo(found) : HOST_ENV
  }

  const commands = createCommandService({
    probe: async ({ workspaceId, cwd }) => {
      const resolved = await preflightFor('claude-code', workspaceId, cwd)
      const result = resolved.ok && resolved.executable
        ? await probeCommands({ executable: resolved.executable, cwd, env: envOfCwd(workspaceId, cwd) })
        : {
            slashCommands: [], terminalSlashCommands: [], plugins: [],
            model: null, version: null,
            error: resolved.reason ?? 'claude 실행 파일을 찾을 수 없습니다'
          }
      if (result.error) onError('커맨드 목록 조회 실패', new Error(result.error))
      return result
    },
    describe: (input) => describeCommands({ ...input, homeDir: opts.homeDir }),
    // 실패를 캐시할 때 적어 두고, 로그인한 뒤 그 실패를 버리는 데 쓴다
    // (docs/sdlc/command-cache-auth/ FR-2·FR-3). 실행 파일 해석은 probe와 같은 길이다.
    checkAuth: async ({ workspaceId, cwd }) => {
      const resolved = await preflightFor('claude-code', workspaceId, cwd)
      if (!resolved.ok || !resolved.executable) return 'unknown'
      return (await checkAuth('claude-code', resolved.executable, runCliIn(envOfCwd(workspaceId, cwd)))).state
    }
  })

  /**
   * WSL (`docs/sdlc/wsl-support/`). pidfile은 `<dataDir>/wsl/<id>.pid`(run은 runId, 터미널은 `term-<repoId>`) — 끝나면 지우고,
   * 지난 실행이 남긴 것은 여기서 디렉토리째 치운다(FR-19, MCP 설정 파일과 같은 규칙). **asset 서비스보다 먼저 선언한다** —
   * 부팅 스캔이 같은 틱에 `globalRoots`를 부를 수 있어 뒤에 두면 TDZ다(`settings`와 같은 함정).
   */
  const wslDir = join(opts.dataDir, 'wsl')
  rmSync(wslDir, { recursive: true, force: true })
  const wslPaths = createWslPaths({ userDataDir: opts.dataDir })
  const launcherPath = opts.launcherPath ?? LAUNCHER_FILE
  // 홈은 passwd가 정한다 — `~/.profile`과 무관한데 프로필이 찍는 글자에 깨지기만 하므로 로그인 셸 밖이다(`runQueryIn`, §4-C)
  const wslHome = createWslHome({ run: (env, executable, args) => runQueryIn(env)({ executable, args }) })
  // 에이전트 현황 패널의 설정 파일 (docs/sdlc/agent-status/ FR-6~9). 배포판 홈은 글로벌 skill 경로와 같은 캐시다
  const configFiles = createConfigFiles({
    homeDir: opts.homeDir,
    repos,
    wslHome: (distro) => wslHome.of(distro),
    isFile: async (path) => {
      try { return (await stat(path)).isFile() } catch { return false }
    }
  })
  /** run·터미널이 같이 쓰는 런처 경로 (FR-10·11) — 런처 스크립트와 pidfile의 Linux 경로, pidfile의 Windows 경로 */
  const wslLauncherFor = async (distro: string, id: string) => {
    mkdirSync(wslDir, { recursive: true })
    const pidfileHost = join(wslDir, `${id}.pid`)
    const [path, pidfile] = await Promise.all([wslPaths.toLinux(distro, launcherPath), wslPaths.toLinux(distro, pidfileHost)])
    return { path, pidfile, pidfileHost }
  }

  const rawAssetService = createAssetService({
    assets: assetRows,
    repos,
    // 설정에서 바뀌므로 매번 읽는다. WSL repo가 있는 workspace는 그 distro마다 WSL 글로벌 경로를 더한다 (wsl-support FR-27) —
    // 홈을 못 물은 distro는 그 distro만 빠지고 나머지는 훑는다.
    globalRoots: async (workspaceId) => {
      const roots = settings.globalRoots()
      const out = [...roots.claude, ...roots.opencode]
      const distros = new Set<string>()
      for (const r of repos.list(workspaceId)) {
        const env = envOfRepo(r)
        if (env.kind === 'wsl') distros.add(env.distro)
      }
      for (const distro of distros) {
        try {
          out.push(...expandWslRoots(settings.wslGlobalRoots(), distro, await wslHome.of(distro)))
        } catch (err) {
          onError(`WSL(${distro})의 글로벌 skill 경로를 훑지 못했습니다`, err)
        }
      }
      return out
    },
    // repo가 없는 workspace에도 글로벌은 보여야 하므로 workspace 저장소에서 받는다.
    workspaceIds: () => workspaces.list().map((w) => w.id)
  })

  /**
   * 스캔이 끝나면 그 workspace의 asset 목록이 바뀌었을 수 있다 — 한 번 알린다(FR-17). 스캔이 쓰는 저장소
   * 메서드(upsert·prune·move)는 래퍼가 감싸지 않으므로 행마다 알리지 않는다.
   */
  const assetService = {
    ...rawAssetService,
    async scanAll() {
      await rawAssetService.scanAll()
      for (const w of workspaces.list()) notify({ workspaceId: w.id, kind: 'asset' })
    },
    async scanWorkspace(workspaceId: string) {
      // 홈에는 repo가 없지만 스캔은 글로벌 루트를 그 workspace 아래에 쌓는다 — 홈 run이 끝날 때마다 홈 행에 asset이 생긴다 (plan §0-2)
      if (isHome(workspaceId)) return
      await rawAssetService.scanWorkspace(workspaceId)
      notify({ workspaceId, kind: 'asset' })
    },
    async scanRepo(workspaceId: string, repoId: string) {
      await rawAssetService.scanRepo(workspaceId, repoId)
      notify({ workspaceId, kind: 'asset' })
    }
  }

  // 부팅 스캔 (설계 §3-2). await하지 않는다 — 앱이 뜨는 것을 막지 않는다.
  // 실패해도 앱은 정상이고 목록만 낡으므로 onError로 흘려보낸다.
  void assetService.scanAll().catch((err: unknown) => onError('asset 부팅 스캔 실패', err))

  // 앱 시작 시 유령 run 정리 (설계 §11). 프로세스가 없는데 running/pending으로
  // 남아 있는 run은 이전 실행이 비정상 종료된 흔적이다.
  runs.reapStale()

  const mcp = createMcpHost({
    deps: { repos, issues, memos, runs, proposals, workspaces },
    configDir: join(opts.dataDir, 'mcp'),
    execPath: opts.execPath ?? process.execPath,
    // 리눅스 패키지에서는 앱이 뜬 LD_LIBRARY_PATH — agent가 물려준 사용자의 값으로는 브리지(Electron)가 못 뜰 수 있다(linux-launch-env)
    execEnv: appLoaderEnv(process.env),
    // 번들되지 않는 원본 .mjs다 — import.meta.url 기준으로 찾는다.
    bridgePath: opts.bridgePath ?? fileURLToPath(new URL('./mcp/bridge.mjs', import.meta.url)),
    // WSL run의 설정 파일 경로 변환 (wsl-support FR-21) — 런처와 같은 캐시다
    toLinux: (distro, windowsPath) => wslPaths.toLinux(distro, windowsPath),
    onError
  })

  const adapters = createAdapters()
  /**
   * 모델 목록 조회. 실행 파일마다 캐시하므로 설정 화면과 실행 패널이 나눠 쓴다.
   */
  const modelCatalog = createModelCatalog(runCli)
  /**
   * 모델 피커의 목록 (docs/sdlc/model-picker/ FR-10). opencode의 이름은 위 캐시를 그대로 쓰고, claude는 `initialize` 제어
   * 요청으로 묻는다 — 실행 환경을 묶은 통로(`runCliIn`)라 WSL repo면 WSL 안의 claude가 답한다.
   */
  const modelChoices = createModelChoiceCatalog({
    run: runCliIn,
    listNames: (kind, executable, dialect) => modelCatalog.list(kind, executable, dialect)
  })

  /**
   * 준비 상태의 느린 칸들 (docs/sdlc/agent-setup/).
   *
   * **`checkAgents`와 나란히 두되 합치지 않는다.** 그쪽은 파일 검사뿐이라 즉시
   * 답하고, 이쪽은 1~1.6초가 걸린다. 합치면 workspace를 고를 때마다 화면이
   * 그만큼 비어 있게 된다(spec NFR-4).
   *
   * 실행 파일 해석은 `checkAgents`와 **같은 길**을 탄다 — 갈라지면 한 화면 안에서
   * 두 줄이 다른 말을 한다.
   */
  const agentProbes = createAgentProbeService({
    // host 칸은 workspace 설정으로, wsl 칸(cwd가 있다)은 그 repo의 판정으로 — 실행과 같은 길 (wsl-support FR-13)
    preflight: (kind, workspaceId, cwd) => cwd
      ? preflightFor(kind, workspaceId, cwd)
      : adapters[kind].preflight(agentPathOf(kind, HOST_ENV, workspaceOf(workspaceId))),
    checkAuth: (kind, executable, env, dialect) => checkAuth(kind, executable, runCliIn(env), dialect),
    // 실행 직전 확인을 못 하는 opencode 2.x의 안내 — 판정은 어댑터의 몫이다 (opencode-v2 FR-8a·NFR-1)
    statusNote: async (kind, pre) => (await adapters[kind].statusNote?.(pre)) ?? null,
    wslRepo: firstWslRepo,
    // 슬래시 커맨드 probe와 **같은 캐시**다 — 실행 패널이 이미 돌렸으면 CLI가
    // 새로 뜨지 않는다(spec NFR-3).
    agentInfo: (target) => commands.agentInfo(target),
    listModels: (kind, executable, dialect) => modelCatalog.list(kind, executable, dialect),
    // 실행 패널이 cwd를 고르는 규칙과 같다 (StartRunInput.cwd의 주석).
    firstRepoPath: (workspaceId) => repos.list(workspaceId)[0]?.path ?? null
  })


  const queue = createRunQueue({
    limit: settings.concurrencyLimit(),
    onChange: (snapshot) => {
      emitter.emit(QUEUE_UPDATE, snapshot)
      // 슬롯이 비었을 수 있다 — 기다리던 맡김을 꺼낸다 (delegated-issues FR-24)
      kickDispatcher()
    }
  })
  /** 디스패처는 실행 서비스 뒤에 만들어진다 — 그 전의 큐 변화는 아무것도 하지 않는다 */
  let kickDispatcher: () => void = () => {}

  let planUsage: PlanUsage | null = null
  // 돌고 있는 턴의 지금 도는 도구·마지막 텍스트 — 홈이 묻는다(docs/sdlc/home/ §6-1). **메모리뿐이다** — planUsage와 같은 모양.
  const live: LiveMap = new Map()
  const manager = createRunManager({
    adapters,
    logDir,
    onEvent: (event) => {
      applyRunEvent(live, event)
      emitter.emit(RUN_EVENT, event)
    },
    onError,
    // 계정의 것이라 run이 아니라 앱에 매단다. **메모리의 마지막 값 하나뿐이다** — 저장하지 않는다
    // (docs/sdlc/plan-usage/ FR-1). 여러 run이 동시에 돌면 마지막으로 온 것이 이긴다(FR-6).
    onPlanUsage: (usage) => {
      planUsage = usage
      emitter.emit(PLAN_USAGE, usage)
    },
    // 대화마다 프로세스가 턴 사이에 남는다 (docs/sdlc/agent-sessions/ FR-9·27). 턴이 끝날 때마다 묻는다 — 설정을 바꾸면 다음에
    // 끝나는 턴부터 따른다(이미 놀고 있는 프로세스의 타이머는 그대로다)
    sessionIdleMs: () => settings.sessionIdleMinutes() * 60_000
  })

  /**
   * 그 repo의 폴더를 작업 디렉토리로 떠 있는 agent 프로세스를 내린다 — repo를 지웠거나 경로·실행 환경을 바꿨다 (agent-sessions FR-9의 4).
   * **그 repo에서 가른 worktree에서 도는 것도 같이다** (delegated-issues FR-10) — 넘기는 행은 바꾸기 **전**의 것이다.
   */
  const retireSessionsOf = (target: Pick<Repo, 'path' | 'worktreePaths'>): void => {
    const keys = new Set([target.path, ...target.worktreePaths].map(pathKey))
    manager.retireCwd((cwd) => keys.has(pathKey(cwd)))
  }

  /**
   * `@` 파일 참조 (docs/sdlc/input-triggers/). 피커의 검색과 보낼 때의 해석이 **같은 서비스**다 —
   * 같은 git 목록을 봐야 피커에 없는 `.env`가 손으로 치면 실리는 일이 없다.
   */
  const files = createFileService({ getRepo: (id) => repos.get(id) })

  /**
   * 코드 칸의 터미널 (docs/sdlc/code-editor/terminal-spec.md, docs/sdlc/terminal-tabs/) — repo마다 탭 여럿. 셸은 렌더러가 넘긴 **키**를
   * 등록부(`resolveShellKey`)가 풀고, repo 경로는 그 workspace의 repo에서 여기서 정한다 — 렌더러는 경로를 넘기지 못한다(FR-18).
   */
  const shellLookup = (): ShellLookup => ({
    platform: process.platform,
    env: process.env,
    find: (name) => findExecutable(name),
    exists: (path) => access(path).then(() => true, () => false)
  })
  const resolveTerminalShell = (key: string, repo: Repo) =>
    resolveShellKey(key, envOfRepo(repo), shellLookup(), settings.terminalShell())
  function repoOf(workspaceId: string, repoId: string): Repo {
    const repo = repos.get(repoId)
    if (repo.workspaceId !== workspaceId) throw new Error(`이 workspace의 repo가 아닙니다: ${repoId}`)
    return repo
  }
  const terminal = createTerminalService({
    spawnPty: opts.spawnPty,
    resolveShell: resolveTerminalShell,
    // `기본` 표식은 `+`가 실제로 띄울 셸과 같은 해석이다 (terminal-tabs NFR-3)
    discover: async (repo) => {
      const lookup = shellLookup()
      const fallback = await resolveTerminalShell('default', repo)
      return discoverShells(envOfRepo(repo), lookup, fallback.file)
    },
    newId: randomUUID,
    repoOf,
    // 사용자의 LD_LIBRARY_PATH를 되돌린 **뒤에** 앱의 변수를 걷는다 — shellEnv가 ONE_DESK_*를 지우므로 순서가 바뀌면 표식이 먼저
    // 사라져 셸이 앱의 값을 물려받는다(linux-launch-env)
    env: () => shellEnv(userProcessEnv(process.env)),
    killTree: taskkillTree,
    killTreeSync: taskkillTreeSync,
    // WSL repo의 셸 (wsl-support FR-29·30) — 런처는 run과 같은 것, 종료는 안에서 **세션**째(작업 제어가 작업마다 그룹을 만든다)
    killSession,
    killSessionSync,
    // pidfile은 탭마다다 (terminal-tabs FR-21) — 한 repo의 WSL 탭 둘이 같은 파일을 쓰면 하나를 닫을 때 다른 탭의 세션을 겨눈다
    wslLauncher: (distro, tabId) => wslLauncherFor(distro, `term-${tabId}`),
    hostCwd: opts.dataDir,
    platform: process.platform,
    onData: (data) => {
      try { emitter.emit(TERMINAL_DATA, data) } catch (err) { onError('터미널 출력 알림 실패', err) }
    },
    onExit: (exit) => {
      try { emitter.emit(TERMINAL_EXIT, exit) } catch (err) { onError('터미널 끝남 알림 실패', err) }
    },
    onError
  })

  /** 홈 대화가 첫 턴에 받는 repo 목록 (home-dispatch FR-10·11). 설명이 빈 repo만 README를 읽는다 */
  const homeRoster = async (): Promise<string | null> => {
    const known = workspaces.list().flatMap((w) => {
      const all = issues.list({ workspaceId: w.id })
      return repos.list(w.id).map((r) => ({ workspace: w, repo: r, issues: all.filter((i) => i.repoIds.includes(r.id)) }))
    })
    return buildRoster(await Promise.all(known.map(async ({ workspace, repo, issues: tagged }) => ({
      id: repo.id,
      name: repo.name,
      workspaceName: workspace.name,
      about: repo.description?.trim() || await readRepoLead(repo.path),
      issues: tagged.map((i) => ({ id: i.id, title: i.title, open: i.status !== 'done', updatedAt: i.updatedAt }))
    }))))
  }

  const execution = createExecutionService({
    db,
    runs,
    manager,
    queue,
    mcp,
    onError,
    // 이 한 줄이 빠지면 멘션이 전부 중화될 뿐 아무것도 실리지 않는다 — 실패가 조용하다.
    files,
    // WSL run의 런처 — 이 한 줄이 빠지면 WSL repo의 run이 "런처가 배선되지 않았습니다"로 끝난다.
    wsl: { launcherFor: wslLauncherFor },
    // 홈 run은 읽기 전용 + 홈 폴더로만 (home-conversation FR-5·FR-6)
    home: { workspaceId: homeWorkspaceId, cwd: homeCwd, roster: homeRoster },
    // 설정 화면·probe와 같은 판정이다 (wsl-support FR-7·13)
    resolveExecutable: preflightFor,
    onRunUpdate: (run) => {
      emitter.emit(RUN_UPDATE, run)
      // 종료·취소·확인 표시가 전부 이 경로를 지난다.
      emitInbox()
      // 맡긴 이슈의 단계는 그 대화의 턴에서 파생한다 (delegated-issues FR-4) — 턴이 바뀌면 맡김도 바뀐 것이다. run push는 앱 창에만
      // 가므로 바뀜 알림으로 낸다: 패널 창의 이슈 상세도 띠를 다시 읽는다. 사람이 이어 보낸 턴도 같은 대화라 같이 알린다.
      try {
        if (delegationRows.ofConversation(run.rootRunId ?? run.id)) notify({ workspaceId: run.workspaceId, kind: 'delegation' })
      } catch (err) { onError('맡김 갱신 알림 실패', err) }
      // 끝난 run이면 그 workspace를 다시 훑는다. agent가 실행 중에 만든 skill 파일이
      // 새로고침 없이 목록에 뜬다. 확인함/보관 같은 후속 갱신으로는 돌지 않는다.
      if (run.endedAt !== null) {
        // 결과 없이 죽은 run(실패·취소)의 스냅샷도 여기서 지운다 — result 이벤트는 성공한 run만 낸다
        dropRun(live, run.id)
        // 정기 실행이 낸 run이면 연속 실패를 판정한다 (scheduled-runs FR-20). 던져도 run의 알림은 계속한다
        try { scheduler.onRunFinished(run) } catch (err) { onError('정기 실행의 결과 판정 실패', err) }
        // 맡긴 이슈의 첫 턴이면 연속 실패를 판정하고, 빈 슬롯으로 다음 맡김을 꺼낸다 (delegated-issues FR-24·31)
        try {
          dispatcher.onRunFinished(run)
          dispatcher.kick()
        } catch (err) { onError('맡긴 이슈의 결과 판정 실패', err) }
        void assetService.scanWorkspace(run.workspaceId)
          .catch((err: unknown) => onError('run 후 asset 재스캔 실패', err))
        if (isHome(run.workspaceId)) {
          try { settleHomeConversation(run.rootRunId ?? run.id) } catch (err) { onError('홈 대화의 확인 처리 실패', err) }
        }
      }
    }
  })

  /**
   * 정기 실행의 타이머 (docs/sdlc/scheduled-runs/ FR-13·14). **`runs.reapStale()` 뒤에** 만들고 곧바로 돌린다 — 앞이면 지난 실행의 running
   * 행 때문에 "앞 실행이 돌고 있다"로 건너뛴다. 사람의 실행과 같은 `execution`을 탄다(NFR-2). `shutdown()`이 맨 먼저 멈춘다.
   */
  const scheduler = createScheduler({
    schedules,
    runs,
    repos,
    presentContext: (workspaceId, context) => presentContext(db, workspaceId, context),
    execution,
    now: () => Date.now(),
    ...(opts.scheduleTickMs !== undefined ? { tickMs: opts.scheduleTickMs } : {}),
    onError
  })
  scheduler.start()

  /**
   * 맡긴 이슈 (docs/sdlc/delegated-issues/). worktree는 git을 한 자리(`core/git/run.ts`)로 부르고, 닫기 흐름은 맨 저장소로 쓴 뒤
   * 한 번 알린다. **디스패처는 `runs.reapStale()`과 스케줄러 뒤에 만든다** (FR-30) — 앞이면 지난 실행의 running 행을 "도는 턴"으로
   * 세어 꺼내지 않는다. 만들기 직전에 준비 도중 꺼진 맡김을 기다림으로 되돌린다(`ensure`가 멱등이라 다시 돌아도 된다).
   */
  const worktreeService = createWorktreeService({
    worktrees: worktreeRows,
    now: () => Date.now(),
    // `Repo.worktreePaths`가 바뀌었다 — 렌더러가 repo 목록을 다시 읽어야 그 대화가 `기타`에서 올라온다 (FR-7)
    onOpened: (workspaceId) => notify({ workspaceId, kind: 'repo' })
  })
  const delegationService = createDelegationService({
    db,
    delegations: delegationRows,
    worktrees: worktreeRows,
    issues: createIssueRepository(db),
    repos,
    runs,
    git: worktreeService,
    envOfRepo,
    retireAndWait: (conversationId) => manager.retireAndWait(conversationId),
    hasModel: () => settings.delegationModel() !== null,
    queueLimit: () => queue.snapshot().limit,
    notify,
    onEnded: ({ conversationId }) => {
      if (conversationId !== null) {
        try { emitter.emit(RUN_UPDATE, runs.get(conversationId)) } catch (err) { onError('대화 갱신 알림 실패', err) }
      }
      emitInbox()
    },
    now: () => Date.now(),
    platform: process.platform
  })
  /** 제안에 다 답했으면 확인한 것으로 친다 (home-dispatch FR-19) — 받기 · 그만두기 · 홈 턴의 끝이 부른다 */
  function settleHomeConversation(rootRunId: string): void {
    const root = runs.get(rootRunId)
    if (!isHome(root.workspaceId) || root.reviewedAt !== null) return
    if (!homeConversationSettled(runs.conversationsOf([rootRunId]).get(rootRunId) ?? [], proposalRows.tasksOf(rootRunId))) return
    emitter.emit(RUN_UPDATE, runs.markReviewed(rootRunId, 'confirmed'))
    emitInbox()
  }

  /** 인박스와 배지 — run과 맡김을 함께 본다 (home-dispatch FR-7). IPC와 알림이 이것 하나를 쓴다 */
  const inboxReader = createInboxReader({
    runs,
    delegations: () => delegationService.list(null),
    blocked: () => delegationRows.list(null).filter((d) => d.stage === 'blocked'),
    issueOf: (id) => {
      try { return issues.get(id) } catch (err) {
        if (err instanceof NotFoundError) return null
        throw err
      }
    }
  })
  /** 할 일을 이슈로 만들어 맡기는 길 (home-dispatch FR-19·20). 맡김 서비스와 같은 규칙으로 맨 저장소를 쓴다 */
  const taskService = createTaskService({
    db,
    issues: createIssueRepository(db),
    repos,
    workspaces,
    delegations: delegationRows,
    proposals: proposalRows,
    worktrees: worktreeRows,
    git: worktreeService,
    hasModel: () => settings.delegationModel() !== null,
    queueLimit: () => queue.snapshot().limit,
    notify,
    now: () => Date.now(),
    platform: process.platform
  })
  async function handTask(input: HandInput, proposalId: string | null): Promise<HandResult> {
    const handed = await taskService.hand(input, proposalId)
    if (handed.delegated) dispatcher.kick()
    // 이미 맡겼다 — 확인 처리의 실패를 맡기지 못한 것으로 말하지 않는다
    if (proposalId !== null) {
      try { settleHomeConversation(proposalRows.get(proposalId).rootRunId) } catch (err) { onError('홈 대화의 확인 처리 실패', err) }
    }
    return handed
  }
  delegations.requeuePreparing(Date.now())
  const dispatcher = createDispatcher({
    delegations,
    issues,
    repos,
    runs,
    git: worktreeService,
    runSetup: (command, target) => runSetup(command, { cwd: target.worktreePath, env: setupEnv(process.env, target) }),
    execution,
    queue,
    model: () => settings.delegationModel(),
    now: () => Date.now(),
    platform: process.platform,
    ...(opts.scheduleTickMs !== undefined ? { tickMs: opts.scheduleTickMs } : {}),
    onError
  })
  kickDispatcher = () => dispatcher.kick()
  dispatcher.start()

  /** 살아 있는 worktree의 주인은 지울 수 없다 (FR-21). 준비 중인 맡김이 있으면 그 worktree가 곧 생긴다 — 같이 막는다 */
  function assertNoLiveWorktrees(workspaceId: string, count: number, message: (n: number) => string): void {
    if (delegations.list(workspaceId).some((d) => d.stage === 'preparing')) {
      throw new Error('맡긴 이슈를 준비하는 중입니다. 잠시 뒤에 다시 해 주세요')
    }
    if (count > 0) throw new Error(message(count))
  }
  const repoWorktreesMessage = (n: number) => `이 repo에 맡긴 이슈의 worktree가 ${n}개 있습니다 — 먼저 닫거나 거두세요`

  /** 폴더를 VS Code **새 창**으로 연다. CLI를 못 찾으면 URL을 돌려준다 — 여는 것은 electron의 `shell`이다 */
  async function openFolderInEditor(path: string): Promise<{ fallbackUrl: string | null }> {
    const exe = await findVscodeExecutable()
    if (!exe) return { fallbackUrl: vscodeFolderUrl(path) }

    // detached + unref: VS Code가 앱보다 오래 살아야 하고, 앱이 그 프로세스를
    // 기다리지 않아야 한다. stdio를 열어두면 파이프가 차면서 VS Code가 멈춘다.
    const child = spawn(exe, newWindowArgs(path), { detached: true, stdio: 'ignore' })
    child.on('error', (err) => onError('VS Code를 띄우지 못했습니다', err))
    child.unref()
    return { fallbackUrl: null }
  }

  /** 정기 실행 + 화면이 보일 것 (FR-24) */
  function scheduleView(s: Schedule): ScheduleView {
    let nextAt: number | null = null
    if (s.enabled) {
      try { nextAt = nextSlots(s.trigger, s.timeZone, s.anchorAt, 1)[0] ?? null } catch (err) { onError('정기 실행의 다음 시각 계산 실패', err) }
    }
    let repoName: string | null = null
    if (s.repoId !== null) {
      try { repoName = repos.get(s.repoId).name } catch (err) { if (!(err instanceof NotFoundError)) throw err }
    }
    const last = schedules.lastFire(s.id)
    return { ...s, nextAt, repoName, lastFire: last ? fireView(last) : null }
  }

  function fireView(fire: ScheduleFire): ScheduleFireView {
    if (fire.runId === null) return { ...fire, runStatus: null, needsAnswer: false, conversationId: null }
    try {
      const run = runs.get(fire.runId)
      return { ...fire, runStatus: run.status, needsAnswer: run.needsAnswer, conversationId: run.rootRunId ?? run.id }
    } catch (err) {
      if (!(err instanceof NotFoundError)) throw err
      return { ...fire, runStatus: null, needsAnswer: false, conversationId: null }
    }
  }

  /**
   * 인박스 소속이 바뀔 수 있는 쓰기 뒤마다 부른다.
   * 배지는 항상 보이므로 push가 필요하다 — run 하나 단위인 onRunUpdate로는
   * 전역 카운트를 표현할 수 없고, 렌더러는 현재 workspace의 run만 안다.
   */
  function emitInbox(): void {
    emitter.emit(INBOX_UPDATE, inboxReader.counts())
  }

  /** 인박스의 AI 요약 (docs/sdlc/inbox-summary/). workspace를 넘는 화면의 것이라 MCP deps에 넘기지 않는다(FR-16) */
  const summaries = createSummaryService({
    rows: createSummaryRepository(db),
    conversations: (ids) => runs.conversationsOf(ids),
    asker: createSummaryAsker({
      preflight: preflightFor,
      envOfCwd,
      runCliIn,
      opencode: adapters.opencode,
      sessionDeps: { onError, killGroup, killGroupSync },
      emptyDir: join(opts.dataDir, 'summaries')
    }),
    target: (turn) => summaryTargetOf(
      settings.summarySettings(), turn.agentKind, workspaceOf(turn.workspaceId)?.defaultModelOpencode ?? null
    ),
    onChange: emitInbox,
    onError
  })

  /** 홈 요약의 소스 — `reports.build`와 같은 묶음에 인박스·스냅샷·큐를 더한 것 */
  function homeSources(): RunningSources {
    return {
      workspaces: () => workspaces.list(),
      home: () => workspaces.home(),
      repos: (workspaceId) => repos.list(workspaceId),
      runs: (workspaceId) => runs.list(workspaceId),
      live: (runId) => live.get(runId) ?? null
    }
  }

  // MCP 서버를 부팅과 함께 띄운다. **await하지 않는다** — 포트 하나 때문에
  // 창이 늦게 뜰 이유가 없다. start()는 던지지 않고 실패를 상태로 남기므로,
  // 여기서 할 일은 결과를 화면 쪽으로 흘려보내는 것뿐이다.
  void mcp.start().then((status) => { emitter.emit(MCP_STATUS, status) })

  return {
    /**
     * repo와 같은 이유로 저장소에 한 가지를 얹는다 — IPC 핸들러를 얇게 두려면
     * 조합이 여기 있어야 한다.
     */
    workspaces: {
      ...workspaces,

      /** 홈 대화의 자리 — 숨은 행과 대화가 뜨는 빈 폴더 (FR-6, plan §0-3). 렌더러는 이것으로 홈 도크를 그리고 홈 run의 cwd를 안다 */
      home(): HomeConversationPlace {
        mkdirSync(homeCwd, { recursive: true })
        return { workspace: workspaceRows.ensureHome(), cwd: homeCwd }
      },

      /**
       * 지우기 전에 그 아래 repo의 셸을 끝낸다 — 지우고 나면 repo 목록이 cascade로 사라진다 (terminal-spec FR-10).
       * run 행도 cascade로 사라지므로, 지울 로그 폴더의 id를 먼저 받아 둔다.
       */
      remove(id: string) {
        assertNoLiveWorktrees(id, worktreeRows.liveCountOfWorkspace(id),
          (n) => `맡긴 이슈 ${n}건의 worktree가 남아 있습니다 — 먼저 닫거나 거두세요`)
        const owned = repos.list(id)
        const ownedRuns = runs.list(id)
        const runIds = ownedRuns.map((run) => run.id)
        // 행이 사라지면 화면에서 멈출 길이 없다 — 지우기 전에 멈춘다. 기다리는 것부터: 도는 것을 먼저 멈추면 그 슬롯을 예약이 받는다.
        for (const status of ['pending', 'running'] as const) {
          for (const run of ownedRuns) if (run.status === status) execution.cancel(run.id)
        }
        const result = workspaces.remove(id)
        for (const repo of owned) terminal.killRepo(repo.id)
        // 그 workspace의 대화에 매인 agent 프로세스도 내린다 — 도는 턴은 위에서 멈췄다 (agent-sessions FR-9의 4)
        for (const root of new Set(ownedRuns.map((run) => run.rootRunId ?? run.id))) manager.retire(root)
        void manager.removeLogs(runIds)
        // 그 workspace의 대화와 막힌 맡김이 같이 사라졌다
        emitInbox()
        return result
      },

      /**
       * 지금 이 workspace로 실행하면 두 CLI가 각각 어디서 잡히는가 (설계 §595).
       *
       * **실행 서비스의 `resolveExecutable`과 같은 판정을 쓴다.** 따로 구현하면
       * 설정 화면은 초록인데 실행 버튼은 막히는(또는 그 반대의) 상태가 생긴다.
       * 그래서 `resolveAgentPath` → 어댑터 `preflight`를 그대로 탄다 —
       * `ONE_DESK_AGENT_PATH`가 잡혀 있으면 그것이 이기는 것까지 같다.
       *
       * 대부분 파일 접근 검사와 PATH 탐색뿐이라 값싸다. **예외는 opencode의 버전 확인**
       * (`docs/sdlc/conversation-fixes/` spec FR-17)이다 — 처음 한 번은 `--version`을
       * 띄우지만 (경로, 크기, mtime)으로 캐시하므로 그 뒤에는 stat만 한다. 그 캐시는
       * 실행과 나눠 쓴다(같은 preflight다).
       */
      async checkAgents(workspaceId: string): Promise<AgentStatuses> {
        const ws = workspaces.list().find((w) => w.id === workspaceId) ?? null
        const wsl = firstWslRepo(workspaceId)
        const [claude, opencode, wslClaude] = await Promise.all([
          adapters['claude-code'].preflight(agentPathOf('claude-code', HOST_ENV, ws)),
          adapters['opencode'].preflight(agentPathOf('opencode', HOST_ENV, ws)),
          // wsl 칸 (wsl-support FR-13) — 실행과 같은 판정(`preflightFor`)
          wsl ? preflightFor('claude-code', workspaceId, wsl.cwd) : Promise.resolve(null)
        ])
        // 방언은 화면에 나가지 않는다 — 실행 경로 안에서만 흐른다 (opencode-v2 NFR-1·NFR-4)
        const opencodeStatus: PreflightResult = { ...opencode }
        delete opencodeStatus.dialect
        const statuses: AgentStatuses = { 'claude-code': claude, opencode: opencodeStatus }
        if (wsl && wslClaude) statuses.wsl = { ...wslClaude, distro: wsl.distro }
        return statuses
      },

      /**
       * 느린 칸들 — 인증과 모델 (docs/sdlc/agent-setup/ FR-1).
       *
       * **`checkAgents`를 대신하지 않는다.** 화면은 둘을 같이 불러 빠른 것으로
       * 먼저 그리고, 이 결과가 오면 채운다(FR-7).
       *
       * `refresh`는 캐시를 버린다 — `다시 확인` 버튼이 쓴다. 버리지 않으면
       * 로그인을 마치고 눌러도 옛 답이 그대로 온다.
       */
      async probeAgents(workspaceId: string, refresh = false): Promise<AgentProbes> {
        if (refresh) {
          wslPreflight.clear()
          modelCatalog.refresh()
          modelChoices.refresh()
          // 첫 repo만이 아니다 — 실행 패널에서 다른 repo를 골랐으면 그 cwd의 옛 실패가
          // 남는다(docs/sdlc/command-cache-auth/ FR-1). 비우기만 하고 띄우지는 않는다.
          for (const repo of repos.list(workspaceId)) commands.invalidate(repo.path)
        }
        return agentProbes.probeAgents(workspaceId)
      },

      /**
       * 모델 피커의 목록 — 두 agent의 것을 함께 (docs/sdlc/model-picker/ FR-10·11).
       *
       * **피커를 열 때만 부른다.** claude는 프로세스를 한 번 띄우므로(모델 호출은 없다) 늘 떠 있는 입력 카드가 그릴 때마다
       * 부르면 안 된다 — `probeAgents`를 하단 줄에 걸지 않는 것과 같은 이유다. 실행 파일 해석은 실행과 같은 길
       * (`preflightFor`)이라, WSL repo의 OpenCode처럼 실행이 막는 조합은 여기서도 까닭과 함께 빈 목록이다.
       * **던지지 않는다** — 목록이 없어도 칸은 쓸 수 있다.
       */
      async modelChoices(workspaceId: string, cwd: string): Promise<AgentModelChoices> {
        const none = (error: string): ModelChoices => ({ models: [], cliDefault: null, error })
        const one = async (kind: AgentKind): Promise<ModelChoices> => {
          try {
            if (cwd === '') return none('작업 디렉토리를 고르면 목록을 불러옵니다.')
            const pre = await preflightFor(kind, workspaceId, cwd)
            if (!pre.ok || !pre.executable) return none(pre.reason ?? '실행 파일을 찾을 수 없습니다')
            return await modelChoices.choices({
              kind, executable: pre.executable, dialect: pre.dialect ?? null, env: envOfCwd(workspaceId, cwd), cwd
            })
          } catch (err) {
            return none(`모델 목록을 조회하지 못했습니다 (${err instanceof Error ? err.message : String(err)})`)
          }
        }
        const [claude, opencode] = await Promise.all([one('claude-code'), one('opencode')])
        return { 'claude-code': claude, opencode }
      }
    },
    commands,
    /** WSL (wsl-support FR-4). 읽기 전용 — 렌더러가 distro·경로를 정하는 통로가 아니다(FR-32) */
    wsl: {
      async listDistros(): Promise<WslDistros> {
        if (!wslSupported) {
          return { supported: false, distros: [], defaultDistro: null, reason: 'WSL은 Windows에서만 쓸 수 있습니다' }
        }
        const out = await listDistros({ platform: 'win32' })
        return { supported: true, ...out }
      },

      /**
       * 등록 폼의 `WSL` 버튼이 여는 대화상자의 시작 폴더 (`docs/sdlc/wsl-repo-setup/` FR-11) — 기본 배포판의 홈 UNC. 렌더러는
       * "WSL에서"라는 뜻만 넘기고(`pickStartOf`) 배포판·경로는 여기서 정한다. 홈은 글로벌 skill 경로와 같은 캐시다.
       */
      async folderStart(): Promise<string | null> {
        if (!wslSupported) return null
        return folderStartOf({ list: () => listDistros({ platform: 'win32' }), home: (distro) => wslHome.of(distro) })
      }
    },
    files: {
      search: (input: FileSearchInput) => files.search(input),
      // 코드 칸 (docs/sdlc/code-editor/) — repo id + 상대 경로로만 받는다. 판정은 전부 서비스에 있다.
      tree: (input: FileTreeInput) => files.tree(input),
      open: (ref: FileRef) => files.open(ref),
      save: (input: FileSaveInput) => files.save(input),
      probe: (ref: FileRef) => files.probe(ref)
    },

    /**
     * repo 저장소에 "등록하면 곧바로 훑는다"만 얹는다 (설계 §3-2).
     * IPC 핸들러를 얇게 두기 위해 여기서 붙인다 — 핸들러는 core 호출만 한다.
     */
    repos: {
      ...repos,

      /** 지운 repo의 셸을 끝낸다 (terminal-spec FR-10) */
      remove(id: string) {
        let removed: Repo | null = null
        try { removed = repos.get(id) } catch (err) { if (!(err instanceof NotFoundError)) throw err }
        if (removed) assertNoLiveWorktrees(removed.workspaceId, worktreeRows.liveCountOfRepo(id), repoWorktreesMessage)
        const workspaceId = removed?.workspaceId ?? null
        const result = repos.remove(id)
        terminal.killRepo(id)
        // 그 폴더에서 떠 있는 agent 프로세스도 내린다 — 남으면 지운 repo의 폴더를 붙잡는다 (agent-sessions FR-9의 4)
        if (removed) retireSessionsOf(removed)
        // 그 repo를 쓰던 정기 실행을 끈다 — 지우지 않는다 (scheduled-runs FR-21). 외래키가 repo_id를 null로 만들었다
        if (workspaceId !== null) schedules.disableMissingRepo(workspaceId)
        return result
      },

      /**
       * repo를 VS Code **새 창**으로 연다.
       *
       * URL 스킴은 마지막으로 쓰던 창을 재사용해 그 폴더를 덮어쓴다 — 보고 있던
       * 작업이 사라진다. 새 창을 열려면 CLI의 `--new-window`뿐이다
       * (microsoft/vscode#141548은 아직 열려 있다).
       *
       * **CLI를 못 찾으면 URL로 되돌아간다.** macOS에서 "Install 'code' command in
       * PATH"를 누른 적 없는 사람에게는 CLI가 없는데, 그때 아무 일도 안 일어나면
       * 버튼이 고장난 것처럼 보인다. 기존 창에 열리더라도 열리는 편이 낫다.
       * 그 URL을 여는 것은 electron의 `shell`이라 여기서 하지 않고 돌려준다.
       */
      openInEditor(id: string): Promise<{ fallbackUrl: string | null }> {
        return openFolderInEditor(repos.get(id).path)
      },
      async create(input: Parameters<typeof repos.create>[0]) {
        assertWslRepo(input.agentEnv, input.path)
        // 등록 때 WSL 경로는 보지 않는다 — stat이 꺼진 VM을 깨운다(wsl-repo-setup §5의 1). 대화상자가 고른 폴더가 대부분이다
        if (!isWslUnc(input.path)) assertRepoPath(input.path)
        const made = repos.create(input)
        // **스캔을 기다린 뒤에 돌려준다.** 기다리지 않으면 화면이 목록을 다시 읽는
        // 시점에 스캔이 아직 안 끝나 있어, 방금 등록한 repo의 asset이 새로고침을
        // 누르기 전까지 안 보인다. 디렉토리 셋을 읽는 일이라 비용이 작다.
        //
        // 스캔 실패가 등록을 무르지는 않는다 — repo는 등록됐고, 목록만 비어 보인다.
        try {
          await assetService.scanRepo(made.workspaceId, made.id)
        } catch (err) {
          onError('repo 등록 후 asset 스캔 실패', err)
        }
        return made
      },

      /**
       * 이름·설명·경로를 고친다 (settings-screen spec FR-8). 경로가 바뀌면 저장소가
       * asset의 file_path를 같은 트랜잭션에서 옮기고(FR-9), 여기서 그 repo를 다시
       * 훑어 lastSeenAt을 새 자리에서 찍는다.
       *
       * 경로의 존재는 여기서 본다 — 저장소는 파일시스템을 모른다. 실행의 cwd가 되는
       * 값이라 없는 경로를 받아 두면 다음 실행이 조용히 실패한다.
       */
      async update(input: UpdateRepoInput) {
        const before = repos.get(input.id)
        // WSL로 바꾸면 그 worktree에서 돌던 대화가 다른 환경으로 뜬다 — 맡긴 이슈는 host repo만이다 (delegated-issues FR-21)
        if (input.agentEnv === 'wsl' && before.agentEnv !== 'wsl') {
          assertNoLiveWorktrees(before.workspaceId, worktreeRows.liveCountOfRepo(before.id), repoWorktreesMessage)
        }
        // 존재 검사는 경로를 **바꿀 때**다 — 같은 경로를 다시 보내는 저장(실행 환경만 바꾸는 것)이 드라이브를 뺀 날 막히면 안 된다.
        if (input.path !== undefined && input.path.trim() !== before.path) assertRepoPath(input.path.trim())
        assertWslRepo(input.agentEnv ?? before.agentEnv, (input.path ?? before.path).trim())
        const { id, ...patch } = input
        const updated = repos.update(id, patch)
        if (updated.agentEnv !== before.agentEnv) {
          // 환경이 다르면 다른 claude다 (wsl-support FR-3) — 셸은 옛 환경에서 돌고 커맨드·agent 정보 캐시는 옛 판정이다
          terminal.killRepo(updated.id)
          commands.invalidate(updated.path)
        }
        // 옛 경로·옛 환경에서 떠 있는 agent 프로세스를 내린다 — 다음 턴은 새 자리에서 새로 뜬다 (agent-sessions FR-9의 4).
        // 서명(cwd·실행 환경)이 달라 어차피 다시 뜨지만, 그 대화에 다음 턴이 없으면 옛 폴더를 유지 시간만큼 붙잡는다
        if (updated.agentEnv !== before.agentEnv || updated.path !== before.path) retireSessionsOf(before)
        if (updated.path !== before.path) {
          // 옛 경로에서 계속 돌면 칸의 repo와 셸의 디렉토리가 갈린다 (terminal-spec FR-10)
          terminal.killRepo(updated.id)
          // worktree의 `.git`이 옛 repo 폴더를 가리킨다 — 옮긴 repo에서 고친다. 폴더는 만든 자리에 남는다 (delegated-issues FR-22)
          if (worktreeRows.liveCountOfRepo(updated.id) > 0) {
            try {
              if (!await worktreeService.repair(updated)) onError('worktree를 고치지 못했습니다', new Error(updated.path))
            } catch (err) {
              onError('worktree를 고치지 못했습니다', err)
            }
          }
          // 등록 때와 같은 이유로 기다린다. 실패가 갱신을 무르지는 않는다.
          try {
            await assetService.scanRepo(updated.workspaceId, updated.id)
          } catch (err) {
            onError('repo 경로 변경 후 asset 스캔 실패', err)
          }
        }
        return updated
      }
    },

    assets: {
      list: assetRows.list,
      createAuthored: assetRows.createAuthored,
      updateIfUnchanged: assetRows.updateIfUnchanged,
      remove: assetRows.remove,

      /** 다시 훑고 갱신된 목록을 준다. 새로고침 버튼이 부른다 */
      async rescan(workspaceId: string) {
        await assetService.scanWorkspace(workspaceId)
        return assetRows.list({ workspaceId })
      },

      /**
       * 본문. **id로만 받는다** — 경로는 DB에서 찾는다. 렌더러가 임의 파일을 읽는
       * 통로가 되면 안 된다 (docs/sdlc/repo-instructions/ FR-3·NFR-2).
       */
      readBody(id: string) {
        return readAssetBody(assetRows.get(id))
      }
    },

    settings: {
      globalRoots: () => settings.globalRoots(),

      /** 터미널 셸 (terminal-spec FR-11). `resolved`는 지금 잡히는 셸 — 비었으면 기본값이고 설정 칸의 placeholder가 말한다 */
      async terminalShell(): Promise<TerminalShellSetting> {
        const path = settings.terminalShell()
        return { path, resolved: (await resolveShell(path, shellLookup())).file }
      },

      /** 없는 파일은 거부한다 — 저장해 두면 다음 셸이 조용히 못 뜬다. 빈 값은 기본값으로 돌아간다 */
      async setTerminalShell(path: string | null): Promise<TerminalShellSetting> {
        const trimmed = (path ?? '').trim()
        if (trimmed !== '') {
          let isFile = false
          try { isFile = statSync(trimmed).isFile() } catch { isFile = false }
          if (!isFile) throw new Error(`셸 파일이 없습니다: ${trimmed}`)
        }
        settings.setTerminalShell(trimmed === '' ? null : trimmed)
        return this.terminalShell()
      },

      /** 노는 agent 프로세스의 유지 시간(분) (agent-sessions FR-27). 0이면 턴이 끝나는 대로 내린다 */
      sessionIdleMinutes: (): number => settings.sessionIdleMinutes(),

      /** 검증은 저장소가 한다 — 범위 밖이면 던진다. 지금 놀고 있는 프로세스는 건드리지 않는다 */
      setSessionIdleMinutes: (minutes: number): number => settings.setSessionIdleMinutes(minutes),

      summaryModel: (): string => settings.summaryModel(),
      setSummaryModel: (model: string): string => settings.setSummaryModel(model),
      /** 인박스 요약을 누가 어느 모델로 쓰나 (`docs/sdlc/inbox-summary/` FR-17·18). 검증은 저장소가 한다 */
      summarySettings: (): SummarySettings => settings.summarySettings(),
      setSummarySettings: (value: SummarySettings): SummarySettings => settings.setSummarySettings(value),

      /** CLI 기본 경로 — workspace가 비워 둔 agent에 쓴다 (`docs/sdlc/agent-path-default/`). */
      agentPaths: (): AgentPaths => settings.agentPaths(),
      setAgentPaths: (paths: AgentPaths): AgentPaths => settings.setAgentPaths(paths),
      /** WSL 안의 claude 경로 (wsl-support FR-12) — Windows 둘과 절도 저장도 따로다. 바꾸면 WSL 판정 캐시를 비운다 */
      wslClaudePath: (): string | null => settings.wslClaudePath(),
      setWslClaudePath: (path: string | null): string | null => {
        const saved = settings.setWslClaudePath(path)
        wslPreflight.clear()
        return saved
      },
      /** WSL 글로벌 skill 경로 (FR-27) — 저장하면 곧바로 다시 훑는다(Windows 글로벌과 같다) */
      wslGlobalRoots: (): string[] => settings.wslGlobalRoots(),
      async setWslGlobalRoots(roots: string[]): Promise<string[]> {
        const saved = settings.setWslGlobalRoots(roots)
        await assetService.scanAll()
        return saved
      },

      /**
       * 경로를 저장하고 **곧바로 전부 다시 훑는다.**
       *
       * 설정 화면은 본문을 차지하므로 저장 직후 사용자는 asset 목록을 보고 있지 않다.
       * 저장만 하고 끝내면 workspace로 돌아가 새로고침을 눌러야 반영되는데, 그 한
       * 단계를 사람이 기억할 이유가 없다.
       */
      async setGlobalRoots(roots: GlobalRoots) {
        const saved = settings.setGlobalRoots(roots)
        await assetService.scanAll()
        return saved
      },

      homeModel: (): HomeModelSetting => settings.homeModel(),
      setHomeModel: (value: DelegationModel | null): HomeModelSetting => settings.setHomeModel(value),

      /** 맡긴 이슈를 돌리는 모델 (delegated-issues FR-32). 정하면 기다리던 맡김이 곧바로 나간다 */
      delegationModel: () => settings.delegationModel(),
      setDelegationModel(value: DelegationModel | null): DelegationModel | null {
        const saved = settings.setDelegationModel(value)
        dispatcher.kick()
        return saved
      }
    },

    /**
     * 맡긴 이슈 (docs/sdlc/delegated-issues/ FR-35). 렌더러는 **이슈 id만** 넘긴다 — 경로도 명령도 넘기지 못한다.
     * 꺼내는 것은 디스패처이고 여기는 사람이 누른 것뿐이다. 넷(`create`·`retry`·`setPolicy`·자동 모델 저장)이 디스패처를 깨운다.
     */
    delegations: {
      list: (workspaceId: string | null): DelegationView[] => delegationService.list(workspaceId),
      async create(issueId: string): Promise<DelegationView> {
        const view = await delegationService.create(issueId)
        dispatcher.kick()
        return view
      },
      /** repo를 미리 골라 보낸 할 일 (home-dispatch FR-20) — 제안을 받는 것과 같은 길이다 */
      handNew: (input: HandInput): Promise<HandResult> => handTask(input, null),
      targets: (): DispatchTargets => taskService.targets(),
      repoReason: (repoId: string): Promise<string | null> => taskService.repoReason(repoId),
      end: (issueId: string, input: EndDelegationInput): Promise<EndDelegationResult> => delegationService.end(issueId, input),
      retry(issueId: string): DelegationView {
        const view = delegationService.retry(issueId)
        dispatcher.kick()
        return view
      },
      changes: (issueId: string): Promise<WorktreeChanges | null> => delegationService.changes(issueId),
      /** 그 맡김의 worktree를 편집기로 연다 — `repos.openInEditor`와 같은 길 */
      openInEditor(issueId: string): Promise<{ fallbackUrl: string | null }> {
        const worktree = delegationService.worktreeOf(issueId)
        if (!worktree) throw new Error('이 맡김에는 worktree가 없습니다')
        return openFolderInEditor(worktree.path)
      },
      policy(workspaceId: string): DelegationPolicy {
        return delegations.policy(workspaceId)
      },
      setPolicy(workspaceId: string, input: DelegationPolicyInput): DelegationPolicy {
        if (isHome(workspaceId)) throw new Error(HOME_LOCKED)
        // 없는 workspace면 외래키가 던진다
        const saved = delegations.setPolicy(workspaceId, input, Date.now())
        dispatcher.kick()
        return saved
      }
    },

    issues,
    memos,
    drawings: {
      ...drawings,
      /** IPC의 `get` — 없으면 null이다. 렌더러는 오류의 클래스를 볼 수 없어 "지워졌다"를 값으로 받는다 */
      find(id: string): Drawing | null {
        try {
          return drawings.get(id)
        } catch (err) {
          if (err instanceof NotFoundError) return null
          throw err
        }
      }
    },
    runs,
    execution,

    /**
     * 그림 창을 열어도 되는 그림인가 (docs/sdlc/drawings/ FR-9). 렌더러가 보낸 값을 믿지 않는다 — 문자열이고 있는 그림이어야 한다.
     * 창을 만드는 것은 electron의 일이라 판정만 여기 둔다(`panelScope`와 같은 구조). 그림 id를 돌려준다.
     */
    drawingWindowTarget(input: unknown): string {
      if (typeof input !== 'string' || input === '') throw new Error('열 수 없는 그림입니다')
      return drawings.get(input).id
    },

    /**
     * 기간 리포트 (`docs/sdlc/period-report/` FR-1). workspace를 넘어 읽는 유일한 길이고, MCP `deps`에는
     * 넘기지 않는다 — agent는 여전히 자기 workspace만 본다(전체 설계 §8).
     */
    reports: {
      build: (input: BuildReportInput): ReportData => buildReport({
        workspaces: () => workspaces.list(),
        issues: (workspaceId) => issues.list({ workspaceId }),
        memos: (workspaceId) => memos.list({ workspaceId }),
        runs: (workspaceId) => runs.list(workspaceId)
      }, input)
    },

    /** 워크스페이스를 넘어 읽는 둘째 길이고 `reports`와 같은 규칙이다 — MCP `deps`에는 넘기지 않는다 (`docs/sdlc/home/` FR-1). */
    home: {
      running: (): HomeRunning[] => runningTurns(homeSources()),
      setup: (): HomeSetup => homeSetup(homeSources())
    },

    /** 테스트용. MCP 서버가 아직 안 떴으면 null. */
    mcpPort: (): number | null => mcp.port(),

    /**
     * 정보 탭이 보여주는 실제 위치. 앱 버전은 electron의 것이라 여기 없다 — main이
     * 이 값에 버전을 더해 돌려준다(경계 규칙 1).
     */
    paths: (): AppPaths => ({ dataDir: opts.dataDir, dbFile, logDir }),

    /**
     * 지금 떠 있는 agent 프로세스의 수 — 턴을 도는 것과 다음 턴을 기다리는 것 (agent-sessions FR-28). 에이전트 현황 패널이 열 때
     * 한 번 읽는다. push하지 않는다.
     */
    liveAgentProcesses(): number {
      const live = manager.liveSessions()
      return live.busy + live.idle
    },

    /**
     * 에이전트 현황 패널의 설정 파일 (docs/sdlc/agent-status/ FR-6~9). 렌더러는 (종류, repo id)만 넘긴다 — `pathOf`가 그것을
     * 검증해 경로로 바꾸고, 여는 것은 electron이다(`paths`·`reveal.ts`와 같은 구조).
     */
    configFiles: {
      list: (workspaceId: string | null): Promise<ConfigFile[]> => configFiles.list(workspaceId),
      pathOf: (ref: unknown): Promise<string> => configFiles.pathOf(ref)
    },

    /**
     * 패널 창을 열어도 되는 범위인가 (docs/sdlc/item-windows/ FR-12). 렌더러가 보낸 값을 그대로 믿지 않는다 —
     * workspace가 있고, repo가 있으면 그 workspace 소속이어야 한다. 정규화한 범위를 돌려주고, 아니면 던진다.
     * 창을 만드는 것은 electron의 일이라 판정만 여기 둔다(`reveal.ts`와 같은 구조).
     */
    panelScope(input: unknown): PanelScope {
      if (typeof input !== 'object' || input === null) throw new Error('열 수 없는 창입니다')
      const { kind, workspaceId, repoId } = input as Record<string, unknown>
      if (typeof kind !== 'string' || !(PANEL_KINDS as readonly string[]).includes(kind)) {
        throw new Error(`열 수 없는 창입니다: ${String(kind)}`)
      }
      if (typeof workspaceId !== 'string' || !workspaces.list().some((w) => w.id === workspaceId)) {
        throw new Error(`workspace를 찾을 수 없습니다: ${String(workspaceId)}`)
      }
      if (repoId !== null) {
        if (typeof repoId !== 'string') throw new Error('열 수 없는 창입니다')
        if (repos.get(repoId).workspaceId !== workspaceId) {
          throw new Error(`이 workspace의 repo가 아닙니다: ${repoId}`)
        }
      }
      return { kind: kind as PanelScope['kind'], workspaceId, repoId: repoId as string | null }
    },

    /** 전역 실행 슬롯. workspace와 무관하다 (설계 §6 — 제약의 근거가 머신 자원이다). */
    queue: {
      snapshot: (): QueueSnapshot => queue.snapshot(),

      /** 상한을 바꾸고 저장한다. 검증은 setting 저장소가 하므로 잘못된 값은 여기서 던진다. */
      setLimit(n: number): QueueSnapshot {
        settings.setConcurrencyLimit(n)
        queue.setLimit(n)
        return queue.snapshot()
      }
    },

    /**
     * 대화의 수명 주기 (`docs/sdlc/conversation-lifecycle/`).
     *
     * 저장소(`runs`)를 그대로 내보내지 않고 여기에 감싸는 이유는 **이벤트** 때문이다 —
     * 두 동작 모두 run 행과 배지를 함께 바꾸므로 `RUN_UPDATE`와 `emitInbox()`가
     * 짝으로 나가야 한다. `inbox.markReviewed`가 같은 이유로 여기 있다.
     */
    conversations: {
      /** 대화를 끝낸다. 확인도 겸하므로 배지에서 내려간다 (spec FR-12). */
      close(rootRunId: string): Run {
        const closed = runs.close(rootRunId)
        // 끝낸 대화의 agent 프로세스를 내린다 — 놀고 있으면 지금, 도는 턴이 있으면 그 턴 뒤에 (agent-sessions FR-9의 4)
        manager.retire(rootRunId)
        emitter.emit(RUN_UPDATE, closed)
        emitInbox()
        return closed
      },

      /** 대화에 이름을 붙인다. 빈 값은 파생으로 되돌린다 (spec FR-14). */
      rename(rootRunId: string, title: string): Run {
        const renamed = runs.rename(rootRunId, title)
        emitter.emit(RUN_UPDATE, renamed)
        emitInbox()
        return renamed
      },

      /** 대화의 할당 이슈를 바꾼다. null이면 뗀다 (`docs/sdlc/conversation-issue/` FR-6·FR-7). */
      assignIssue(rootRunId: string, issueId: string | null): Run {
        const assigned = runs.assignIssue(rootRunId, issueId)
        emitter.emit(RUN_UPDATE, assigned)
        emitInbox()
        return assigned
      }
    },

    /**
     * agent의 제안 (`docs/sdlc/agent-proposals/` FR-17~20). 받기는 사람이 누른 버튼이고 IPC로만 온다 — MCP에 받는 도구가 없다.
     * 알림은 **트랜잭션이 끝난 뒤** 한 번 낸다(FR-18) — `conversations.assignIssue`가 내는 짝(`RUN_UPDATE`·`emitInbox`)에 이슈·제안
     * 바뀜을 더한 것이다. 되돌린 받기는 아무것도 알리지 않는다.
     */
    proposals: {
      pending: (workspaceId: string): Proposal[] => proposalService.pending(workspaceId),

      accept(id: string, choice: AcceptIssueProposal): { issue: Issue; conversation: Run } {
        const { issue, conversation, created } = proposalService.accept(id, choice)
        if (created) notify({ workspaceId: issue.workspaceId, kind: 'issue' })
        notify({ workspaceId: conversation.workspaceId, kind: 'proposal' })
        emitter.emit(RUN_UPDATE, conversation)
        emitInbox()
        return { issue, conversation }
      },

      decline(id: string): Proposal {
        const declined = proposalService.decline(id)
        notify({ workspaceId: declined.workspaceId, kind: 'proposal' })
        if (declined.kind === 'task') settleHomeConversation(declined.rootRunId)
        return declined
      },

      /** 홈 대화 하나의 할 일 제안 전부 — 받은 것도 준다. 줄이 `맡겼습니다`로 남아야 한다 (home-dispatch FR-19) */
      tasks: (rootRunId: string): TaskProposal[] => proposalRows.tasksOf(rootRunId),

      /** 할 일 제안을 받는다. 제안의 글이 아니라 **사람이 보고 있던 글**(`input`)로 이슈를 만든다 */
      acceptTask: (id: string, input: HandInput): Promise<HandResult> => handTask(input, id)
    },

    /** 지금 사용자의 손이 필요한 대화. 모든 workspace를 가로지른다 (설계 §4·§5). */
    inbox: {
      list: (): Run[] => inboxReader.list(),
      counts: (): InboxCounts => inboxReader.counts(),
      blocked: (): InboxBlocked[] => inboxReader.blocked(),
      digests: (rootRunIds: string[]): InboxDigest[] => summaries.digests(rootRunIds),
      /** 맡기고 곧바로 돌아온다 — 진행과 결과는 인박스 알림 뒤의 `digests`에 있다 */
      summarize: (rootRunIds: string[]): void => summaries.request(rootRunIds),

      markReviewed(runId: string, kind: 'confirmed' | 'archived'): Run {
        const reviewed = runs.markReviewed(runId, kind)
        emitter.emit(RUN_UPDATE, reviewed)
        emitInbox()
        return reviewed
      }
    },

    /** 스트림 이벤트 구독. 반환된 함수를 부르면 해제된다. */
    onRunEvent(cb: (event: RunEvent) => void): () => void {
      emitter.on(RUN_EVENT, cb)
      return () => { emitter.off(RUN_EVENT, cb) }
    },

    /** run 행의 변화 구독. 시작 이후의 상태 변화는 이 경로로만 알 수 있다. */
    onRunUpdate(cb: (run: Run) => void): () => void {
      emitter.on(RUN_UPDATE, cb)
      return () => { emitter.off(RUN_UPDATE, cb) }
    },

    /** 큐가 바뀔 때마다 새 스냅샷을 준다. run 하나 단위인 onRunUpdate로는 표현되지 않는다. */
    onQueueUpdate(cb: (snapshot: QueueSnapshot) => void): () => void {
      emitter.on(QUEUE_UPDATE, cb)
      return () => { emitter.off(QUEUE_UPDATE, cb) }
    },

    /** 인박스 건수가 바뀔 때마다 준다. 사이드바 배지가 이걸로 산다. */
    onInboxUpdate(cb: (counts: InboxCounts) => void): () => void {
      emitter.on(INBOX_UPDATE, cb)
      return () => { emitter.off(INBOX_UPDATE, cb) }
    },

    /** MCP 서버의 기동 상태. 사이드바 하단이 이걸 보여준다. */
    mcpStatus(): McpStatus {
      return mcp.status()
    },

    /**
     * 기동 상태가 바뀔 때 준다.
     *
     * **읽기(mcpStatus)와 구독이 둘 다 필요하다.** 부팅 기동은 비동기라 창이
     * 먼저 뜰 수 있는데, 구독만 있으면 이미 지나간 전이를 놓쳐 화면이 영원히
     * '시작 중'으로 굳는다. 읽기만 있으면 창이 먼저 떴을 때 같은 자리에서 멈춘다.
     */
    onMcpStatus(cb: (status: McpStatus) => void): () => void {
      emitter.on(MCP_STATUS, cb)
      return () => { emitter.off(MCP_STATUS, cb) }
    },

    /**
     * 이슈·메모·asset·repo·workspace가 바뀔 때 준다 (docs/sdlc/item-windows/ FR-17). IPC로 온 쓰기와 MCP로
     * 온 쓰기, asset 스캔이 전부 이 길이다. 모든 창이 듣는다.
     */
    /** 코드 칸의 터미널 (docs/sdlc/code-editor/terminal-spec.md, docs/sdlc/terminal-tabs/) — 핸들러는 이것을 한 줄씩 부른다 */
    terminal: {
      async startTest(input: CliTestInput) {
        const { workspaceId, repoId, agent, mode, cols, rows } = input
        if (agent !== 'claude-code' && agent !== 'opencode') throw new Error('지원하지 않는 CLI입니다')
        if (mode !== 'interactive' && mode !== 'version') throw new Error('지원하지 않는 테스트입니다')
        if (![cols, rows].every((n) => Number.isInteger(n) && n > 0 && n <= 1000)) throw new Error('잘못된 터미널 크기입니다')
        const workspace = workspaceId === null ? null : workspaceOf(workspaceId)
        if (!workspace && (workspaceId !== null || repoId !== null)) throw new Error('워크스페이스를 확인하세요')
        const repo = repoId !== null && workspace ? repoOf(workspace.id, repoId) : null
        const location = repo ?? { id: 'cli-test', path: join(opts.dataDir, 'cli-test'), agentEnv: 'host' as const }
        if (!repo) mkdirSync(location.path, { recursive: true })
        const env = envOfRepo(location)
        const configured = agentPathOf(agent, env, workspace)
        try {
          return await terminal.startTest(location, { cols, rows }, async () => {
            const status = await preflightIn(agent, env, workspace)
            if (!status.ok || !status.executable) throw new Error(status.reason ?? '실행 파일을 찾지 못했습니다')
            return { file: status.executable, name: agent, args: mode === 'version' ? ['--version'] : [] }
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          throw new Error(`${message}\n설정 경로: ${configured ?? 'PATH'}\n작업 폴더: ${location.path}`)
        }
      },
      stopTest: terminal.stopTest,
      open: (input: TerminalOpenInput) => terminal.open(input),
      shells: (input: { workspaceId: string; repoId: string }) => terminal.shells(input),
      create: (input: TerminalCreateInput) => terminal.create(input),
      attach: (ref: TerminalTabRef) => terminal.attach(ref),
      restart: (input: TerminalTabInput) => terminal.restart(input),
      close: (ref: TerminalTabRef) => terminal.close(ref),
      write: (tabId: string, data: string) => { terminal.write(tabId, data) },
      resize: (tabId: string, cols: number, rows: number) => { terminal.resize(tabId, cols, rows) }
    },

    /** 셸 출력 — 16ms마다 모은 덩어리 (terminal-spec FR-20) */
    onTerminalData(cb: (data: TerminalData) => void): () => void {
      emitter.on(TERMINAL_DATA, cb)
      return () => { emitter.off(TERMINAL_DATA, cb) }
    },

    onTerminalExit(cb: (exit: TerminalExit) => void): () => void {
      emitter.on(TERMINAL_EXIT, cb)
      return () => { emitter.off(TERMINAL_EXIT, cb) }
    },

    /**
     * 정기 실행 (docs/sdlc/scheduled-runs/ FR-24). workspace를 넘는 목록이다 — 화면 전용이고 MCP `deps`에는 넘기지 않는다(FR-25).
     * 검증은 `validateScheduleInput` 한 자리이고 만들기·고치기가 같이 탄다.
     */
    schedules: {
      list(): ScheduleView[] {
        return schedules.list().map(scheduleView)
      },
      create(input: ScheduleInput): ScheduleView {
        const now = Date.now()
        return scheduleView(schedules.create(validateScheduleInput(db, input, now), now))
      },
      update(id: string, input: ScheduleInput): ScheduleView {
        const now = Date.now()
        return scheduleView(schedules.update(id, validateScheduleInput(db, input, now), now))
      },
      setEnabled(id: string, enabled: boolean): ScheduleView {
        return scheduleView(schedules.setEnabled(id, enabled, Date.now()))
      },
      remove(id: string): void {
        schedules.remove(id)
      },
      runNow(id: string): Promise<Run> {
        return scheduler.runNow(id)
      },
      fires(id: string): ScheduleFireView[] {
        return schedules.fires(id).map(fireView)
      },
      /** 편집 칸의 미리보기 — 판정은 저장과 같은 `validateTrigger`다(FR-9) */
      preview(trigger: unknown, timeZone: unknown): SchedulePreview {
        const now = Date.now()
        const checked = validateTrigger(trigger, timeZone, now)
        if (!checked.ok) return { ok: false, error: checked.error }
        return { ok: true, next: nextSlots(checked.trigger, timeZone as string, now, 3) }
      },
      /** 절전에서 깼다 — main의 powerMonitor가 부른다(FR-14) */
      wake(): Promise<void> {
        return scheduler.wake()
      }
    },

    onItemChanged(cb: (change: ItemChange) => void): () => void {
      emitter.on(ITEM_CHANGED, cb)
      return () => { emitter.off(ITEM_CHANGED, cb) }
    },

    /** 마지막으로 받은 요금제 사용률. 앱을 켠 뒤 claude 실행이 없었으면 null (docs/sdlc/plan-usage/) */
    planUsage(): PlanUsage | null {
      return planUsage
    },

    /** 요금제 사용률이 올 때마다 준다. 읽기와 둘 다 있는 이유는 onMcpStatus와 같다 */
    onPlanUsage(cb: (usage: PlanUsage) => void): () => void {
      emitter.on(PLAN_USAGE, cb)
      return () => { emitter.off(PLAN_USAGE, cb) }
    },

    /**
     * 실행 중인 agent 프로세스를 정리하고 DB 연결을 닫는다.
     *
     * better-sqlite3는 마지막 연결이 정상적으로 닫힐 때 WAL을 체크포인트하므로,
     * 이걸 부르면 종료 시점의 데이터가 메인 DB 파일에 반영된다.
     * 백업(openDb의 backupIfNeeded)이 온전한 상태를 복사하게 된다.
     */
    shutdown(): void {
      // 맨 먼저 — 종료 중에 새 run을 띄우지 않는다 (scheduled-runs FR-14)
      scheduler.stop()
      // 새로 꺼내지 않고, 떠 있는 준비 명령을 돌아오기 전에 트리째 끝낸다 (delegated-issues FR-30)
      dispatcher.stop()
      summaries.stop()
      manager.cancelAll()
      // 셸과 셸이 띄운 프로세스(dev 서버)도 트리째, 기다려서 끝낸다 (terminal-spec FR-9)
      terminal.killAll()
      // 토큰과 설정 파일을 함께 치운다. 프로세스가 죽어도 파일은 남는다.
      mcp.close()
      db.$client.close()
    }
  }
}

export type Core = ReturnType<typeof createCore>
