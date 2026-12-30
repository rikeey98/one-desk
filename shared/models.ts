import type { ScheduleTrigger } from './scheduleTrigger'
import type { RunUsage } from './events'
export type AgentKind = 'claude-code' | 'opencode'
export type Permission = 'read_only' | 'edit' | 'full'
/**
 * repo의 claude 실행 환경 (`docs/sdlc/wsl-support/`). `host`는 앱이 도는 OS, `wsl`은 경로(`\\wsl$\<distro>\…`)가 가리키는
 * WSL2 배포판 안 — 그 repo의 **모든 프로세스**(claude·probe·git·터미널)가 `wsl.exe -d <distro>`로 뜬다.
 */
export type AgentEnv = 'host' | 'wsl'

/**
 * MCP 서버의 기동 상태. 앱이 켜져 있는 동안 이 셋 중 하나다.
 *
 * `stopped`가 없는 이유: 부팅이 곧 기동이다. close() 이후는 앱이 종료되는
 * 중이라 아무도 보지 않는다.
 */
export type McpStatus =
  | { state: 'starting' }
  | { state: 'listening'; port: number }
  | { state: 'failed'; message: string }

/** 요금제 한도 창 하나 (`docs/sdlc/plan-usage/`). */
export interface PlanWindow {
  /** 0~1 */
  utilization: number
  /** epoch ms. CLI는 초로 주고 어댑터가 바꾼다 */
  resetsAt: number
}

/**
 * Claude 구독의 5시간·7일 한도 사용률 — **계정의 것이고 저장하지 않는다**(spec FR-1). core가 메모리에
 * 마지막 값 하나만 쥔다. 초과 사용·크레딧 상태는 싣지 않는다(FR-2).
 */
export interface PlanUsage {
  fiveHour: PlanWindow | null
  sevenDay: PlanWindow | null
  /** 지금 한도에 막혔는가 (`status: rejected`) */
  limited: boolean
  /** 앱이 이 값을 받은 시각(epoch ms) */
  observedAt: number
}
/**
 * 무엇이 바뀌었는가 — 창 사이 동기화의 알림 (docs/sdlc/item-windows/ spec FR-17·18). 어느 행인지는 싣지
 * 않는다: 받는 쪽은 그 workspace의 그 종류 목록을 다시 읽을 뿐이다.
 */
export interface ItemChange {
  workspaceId: string
  kind: 'issue' | 'memo' | 'asset' | 'repo' | 'workspace' | 'proposal' | 'drawing' | 'schedule' | 'delegation'
}

/**
 * agent의 제안 (`docs/sdlc/agent-proposals/` spec FR-1~3). 사람이 받기 전에는 이슈·메모·대화의 어떤 행도 바꾸지 않는다.
 */
export type ProposalStatus = 'pending' | 'accepted' | 'declined'

/**
 * `conversation-issue` 제안의 내용. 선택 필드(`?`)를 쓰지 않고 null로 채운다 — DB에 들어갔다 나오는 JSON이라 "키가 없다"와
 * "null"이 갈리면 읽는 쪽이 둘을 다 다뤄야 한다(FR-2).
 */
export interface ConversationIssuePayload {
  /** 한 줄, 1~200자. 기존 이슈를 고른 제안에도 있다 — 그 이슈가 지워졌을 때의 대안이다 */
  title: string
  body: string
  repoIds: string[]
  source: IssueSource | null
  kind: IssueKind | null
  priority: IssuePriority | null
  /** 같은 일을 하는 열린 이슈. 있으면 배너가 그것을 먼저 권한다 */
  existingIssueId: string | null
}

export interface ProposalBase {
  id: string
  workspaceId: string
  /** 제안을 낸 대화(뿌리) */
  rootRunId: string
  /** 제안을 낸 턴 */
  runId: string
  status: ProposalStatus
  createdAt: number
  decidedAt: number | null
}

export interface IssueProposal extends ProposalBase {
  kind: 'conversation-issue'
  payload: ConversationIssuePayload
  /** existingIssueId를 읽는 시점의 이슈. 지워졌거나 다른 workspace면 null (`Run.issue`와 같은 규칙) */
  existingIssue: { id: string; title: string; status: IssueStatus } | null
}

/** 둘째 사이클이 갈래를 더한다 */
export type Proposal = IssueProposal

/** 이슈화 제안을 받는 방법 (FR-17). `new`는 사람이 고친 제목으로 새 이슈를, `existing`은 제안한 기존 이슈를 */
export type AcceptIssueProposal = { mode: 'new'; title: string } | { mode: 'existing' }

export type IssueStatus = 'open' | 'doing' | 'done'
/** 이슈가 어디서 왔는가 */
export type IssueSource = 'customer' | 'plan' | 'meeting' | 'dev'
/** 무슨 일인가 */
export type IssueKind = 'bug' | 'feature' | 'refactor' | 'docs' | 'research'
/** 얼마나 급한가. **나열 순서가 곧 급한 순서다** — 그룹 순서가 여기서 나온다. */
export type IssuePriority = 'urgent' | 'week' | 'someday'

export interface Workspace {
  id: string
  name: string
  description: string | null
  defaultAgentKind: AgentKind
  defaultModelClaude: string | null
  defaultModelOpencode: string | null
  /**
   * claude의 `--effort` 기본값. null이면 플래그를 붙이지 않는다(= CLI 자신의 기본값).
   *
   * **opencode의 `--variant`와 컬럼이 갈린 것은 모델과 같은 이유다**(전체 설계 §199) —
   * claude의 `high`와 opencode의 `high`는 다른 것을 가리킨다. 하나로 합치면 agent를
   * 바꾼 순간 상대가 모르는 값이 넘어간다.
   */
  defaultEffortClaude: string | null
  /** opencode의 `--variant` 기본값. provider마다 값이 다르므로 목록이 없다 */
  defaultVariantOpencode: string | null
  defaultPermission: Permission
  claudePath: string | null
  opencodePath: string | null
  /** 홈 대화의 숨은 행이면 'home' (docs/sdlc/home-conversation/ FR-2). 렌더러는 이것이 아니라 id로 가른다(plan §5-1) */
  kind: WorkspaceKind
  createdAt: number
  updatedAt: number
}

export type WorkspaceKind = 'normal' | 'home'

/** 홈 대화의 자리 (docs/sdlc/home-conversation/ FR-6) — 숨은 workspace 행과 그 대화가 뜨는 빈 폴더 */
export interface HomeConversationPlace {
  workspace: Workspace
  cwd: string
}

export interface Repo {
  id: string
  workspaceId: string
  name: string
  path: string
  description: string | null
  sortOrder: number
  agentEnv: AgentEnv
  /** 맡긴 이슈의 worktree를 만든 직후 그 폴더에서 돌리는 명령 한 줄. 없으면 null (`docs/sdlc/delegated-issues/` spec FR-6) */
  setupCommand: string | null
  /**
   * 이 repo에서 가른 worktree의 경로 전부 — **치운 것도 남는다**. 그 경로를 작업 디렉토리로 돈 대화를 이 repo로 부르려는 것이다
   * (`repoOfCwd`, spec FR-9). **필수다** — 선택이면 빠뜨린 한 자리만 worktree 대화를 `기타`로 부른다.
   */
  worktreePaths: string[]
  createdAt: number
}

export interface Issue {
  id: string
  workspaceId: string
  title: string
  body: string
  status: IssueStatus
  repoIds: string[]
  createdAt: number
  updatedAt: number
  closedAt: number | null
  source: IssueSource | null
  kind: IssueKind | null
  priority: IssuePriority | null
  /** 축 셋이 다 채워진 시각. null이면 훑기 대기열이다. **저장소가 파생한다.** */
  triagedAt: number | null
  /** 사람이 상세를 연 시각. updatedAt과 분리돼 있다 — agent는 이것을 못 올린다. */
  seenAt: number | null
  /**
   * 마지막으로 doing이 된 시각. **저장소가 파생하고** 되돌려도 지우지 않는다. 0009 이전 이슈는 null
   * (`docs/sdlc/timestamps/` FR-1·FR-3).
   */
  startedAt: number | null
}

export interface Memo {
  id: string
  workspaceId: string
  title: string
  body: string
  repoIds: string[]
  createdAt: number
  updatedAt: number
}

export interface CreateWorkspaceInput {
  name: string
  description?: string | null
}

/**
 * workspace의 실행 기본값을 한 번에 세운다 (전체 설계 §403).
 *
 * **부분 갱신이 아니다 — 세 값을 전부 받는다.** 저장소가 `update`가 아니라
 * `rename`만 열어 두었던 이유가 "호출자마다 다른 부분 갱신을 보내면 무엇이
 * 덮이는지 흐려진다"였다. 한 화면이 세 칸을 함께 저장하므로 전부 받으면 그
 * 흐림이 생기지 않는다.
 *
 * 모델을 agent별로 나눈 것은 두 CLI의 지정 형식이 다르기 때문이다 — claude는
 * `sonnet` 같은 별칭, opencode는 `provider/model`이다 (전체 설계 §199).
 * **빈 문자열은 null로 저장한다.** null은 "CLI 자신의 기본값에 맡긴다"는 뜻이고,
 * 빈 문자열을 그대로 두면 어댑터가 `-m ''`를 붙이게 된다.
 */
export interface UpdateWorkspaceDefaultsInput {
  id: string
  defaultAgentKind: AgentKind
  defaultModelClaude: string | null
  defaultModelOpencode: string | null
  /** claude의 `--effort`. 빈 문자열은 null로 저장한다 */
  defaultEffortClaude: string | null
  /** opencode의 `--variant`. 빈 문자열은 null로 저장한다 */
  defaultVariantOpencode: string | null
  /**
   * 새 실행이 시작할 권한. **전체 허용으로 올리는 것은 화면이 별도 확인을 받은
   * 뒤에 보낸다**(전체 설계 §403). 저장소는 그 절차를 강제하지 않는다 — 확인은
   * 사용자에게 묻는 일이라 UI의 몫이고, 여기서 막으면 MCP나 스크립트가 같은
   * 값을 쓸 길이 아예 없어진다.
   */
  defaultPermission: Permission
}

/**
 * CLI 실행 파일의 경로를 workspace 단위로 못박는다 (전체 설계 §595).
 *
 * **기본값과 따로 저장한다.** 기본값은 "새 실행을 어떻게 시작할까"이고 이것은
 * "이 장비에서 CLI가 어디 있나"다 — 섞으면 PATH가 깨져 경로를 고치러 온 사람이
 * 모델 기본값까지 함께 덮어쓰게 된다.
 *
 * null이면 어댑터가 PATH를 뒤진다. 빈 문자열은 null로 저장한다.
 */
export interface UpdateWorkspacePathsInput {
  id: string
  claudePath: string | null
  opencodePath: string | null
}

/**
 * 지금 이 workspace로 실행하면 어느 실행 파일이 쓰이는가. 어댑터 preflight의
 * 결과를 그대로 나른다 — 실행을 막는 것과 같은 판정이라 화면이 보여주는 것과
 * 실행 버튼이 걸리는 것이 어긋나지 않는다.
 */
export interface AgentStatus {
  ok: boolean
  /** 실제로 쓸 실행 파일의 절대 경로 (ok일 때) */
  executable?: string
  /** 실패 사유. 사용자에게 그대로 보여준다 */
  reason?: string
}

/** WSL 안의 claude 판정 — workspace에 WSL repo가 있을 때만, 첫 WSL repo의 distro로 (docs/sdlc/wsl-support/ FR-13) */
export interface WslAgentStatus extends AgentStatus {
  distro: string
}
export type AgentStatuses = Record<AgentKind, AgentStatus> & { wsl?: WslAgentStatus }

/**
 * 이 CLI로 **지금 대화가 되는가**의 둘째 칸 (docs/sdlc/agent-setup/ FR-1).
 *
 * **셋으로 가른 것이 FR-3이다.** `ok: boolean`에 사유를 붙이는 모양으로는
 * "자격 증명이 0개다"와 "조회를 못 했다"가 같은 칸에 들어간다 — 전자는 사용자가
 * 고칠 일이고 후자는 우리가 모른다는 뜻이라, 같은 말로 적으면 거짓말이 된다.
 */
export type AgentAuth =
  /** 로그인돼 있다. `method`·`plan`은 알려주는 CLI만 채운다 */
  | { state: 'ok'; method: string | null; plan: string | null }
  /** 로그인이 안 돼 있다. `hint`는 사용자가 칠 명령이다 */
  | { state: 'none'; hint: string }
  /** 조회를 못 했다 — **`none`이 아니다.** 옛 CLI, 깨진 출력, 타임아웃 */
  | { state: 'unknown'; reason: string }

/**
 * 셋째 칸 — 지금 이 설정으로 돌리면 어떤 모델 이름이 넘어가는가.
 *
 * **`resolved`는 "유효하다"가 아니다.** claude의 `init`은 모델을 검증하지 않는다 —
 * 없는 이름 `gpt-9`도 그대로 되돌려 준다(2026-09-22 실측). 화면 문구가 이 선을
 * 넘으면 안 된다.
 */
export type AgentModel =
  /** init이 해석해 준 이름. 별칭은 풀려서 온다 (`sonnet` → `claude-sonnet-5`) */
  | { state: 'resolved'; model: string }
  /** 일부러 돌리지 않았다 — 인증 없음 / cwd 없음 / opencode(관측 수단이 없다) */
  | { state: 'skipped'; reason: string }
  /** 돌렸는데 못 얻었다 */
  | { state: 'unknown'; reason: string }

/**
 * `checkAgents`(빠른 칸)와 **따로** 조회하는 느린 칸들.
 *
 * 실행 파일 경로를 여기 담지 않는다 — 그것은 `AgentStatus`의 몫이고, 두 곳이 같은
 * 값을 주면 화면이 어느 쪽을 믿을지 모호해진다.
 */
export interface AgentProbe {
  auth: AgentAuth
  model: AgentModel
  /** CLI 버전. 알려주지 않으면 null */
  version: string | null
  /**
   * 모델 칸의 제안 목록. opencode는 `opencode models`가 준 값이고,
   * claude는 조회 수단이 없어 **항상 빈 배열**이다 — 화면이 자기 별칭 표를 쓴다.
   */
  models: string[]
  /**
   * 통과한 실행 파일에 붙는 안내 (docs/sdlc/opencode-v2/ FR-8a) — 실행은 되지만 미리 알아야 하는 제약이다
   * ("전체 허용만 실행됩니다"). 없으면 null. 오류가 아니다.
   */
  note: string | null
}

export interface WslAgentProbe extends AgentProbe {
  distro: string
}
export type AgentProbes = Record<AgentKind, AgentProbe> & { wsl?: WslAgentProbe }

/**
 * 모델 피커의 한 줄 (docs/sdlc/model-picker/ FR-10). CLI가 알려 준 것만 담는다 — 계정 정보 같은 다른 필드는 IPC를 넘지 않는다.
 */
export interface ModelOption {
  /** CLI에 넘기는 이름 (`--model` · `session/set_config_option`) */
  value: string
  /** 화면에 보일 이름. CLI가 주지 않으면 null이고 화면은 `value`를 보인다 */
  label: string | null
  description: string | null
  /**
   * 이 모델이 받는 effort 단계. **null은 "모른다"**(화면이 자기 표를 쓴다), **빈 배열은 "effort를 받지 않는다"**다.
   * claude만 알려 준다(`supportedEffortLevels`) — opencode의 variant는 떠 있는 세션만 알아 늘 null이다.
   */
  efforts: string[] | null
}

/** 한 agent의 모델 목록 (FR-10) */
export interface ModelChoices {
  models: ModelOption[]
  /** 모델을 비웠을 때 CLI가 쓰는 것 — claude의 `default` 줄. 모르면 null */
  cliDefault: { description: string | null; efforts: string[] | null } | null
  /** 목록을 얻지 못한 까닭. 있어도 칸은 쓸 수 있다 — 화면이 별칭 표와 직접 입력으로 돌아간다 */
  error: string | null
}

export type AgentModelChoices = Record<AgentKind, ModelChoices>

/** 설치된 WSL 배포판 (docs/sdlc/wsl-support/ FR-4). `supported`가 false면(Windows가 아니다) 목록은 늘 비어 있다 */
export interface WslDistros {
  supported: boolean
  distros: string[]
  /**
   * 기본 배포판 (`docs/sdlc/wsl-repo-setup/` FR-12) — 하나뿐이면 그것, 여럿이면 `wsl --list --verbose`의 `*`. 못 정하면 null이고
   * 그때 등록 폼의 `WSL` 버튼은 목록의 첫 배포판에서 연다
   */
  defaultDistro: string | null
  /** 목록을 못 얻은 이유. 얻었으면 null */
  reason: string | null
}

/** 폴더 선택 대화상자의 선택 인자 (`docs/sdlc/wsl-repo-setup/` FR-2·13). 시작 경로가 아니라 뜻만 넘긴다 */
export interface PickDirectoryOptions {
  /** `wsl`이면 기본 배포판의 홈에서 연다 — 그 폴더는 core가 정한다 */
  start?: 'wsl'
}

export interface CreateRepoInput {
  workspaceId: string
  name: string
  path: string
  description?: string | null
  /** 기본 `host` */
  agentEnv?: AgentEnv
}

/**
 * 등록된 repo의 값을 고친다. 넘어온 필드만 바뀐다. 경로를 바꾸면 그 아래 asset의
 * file_path가 함께 옮겨지고 다시 훑는다 (settings-screen spec FR-9).
 */
/** core가 실제로 여는 위치. 정보 탭이 보여준다 */
export interface AppPaths {
  dataDir: string
  dbFile: string
  logDir: string
}

/** 정보 탭. 버전은 electron(main)이 더한다 — core는 모른다 */
export interface AppInfo extends AppPaths {
  version: string
  /**
   * 지금 떠 있는 agent 프로세스의 수 — 턴을 도는 것과 다음 턴을 기다리는 것 (docs/sdlc/agent-sessions/ FR-28).
   * 읽은 순간의 값이다. push하지 않는다.
   */
  liveAgentProcesses: number
}

/**
 * 노는 agent 프로세스 유지 시간의 상한 — 분 (docs/sdlc/agent-sessions/ FR-27). 설정 화면의 칸과 core의 저장소가 같은 수를 본다 —
 * 따로 적으면 화면이 받는 값을 core가 거부한다.
 */
export const SESSION_IDLE_MAX_MINUTES = 120

/** 인박스의 AI 요약을 쓰는 Claude 모델의 기본값 (docs/sdlc/inbox-summary/ FR-12) */
export const DEFAULT_SUMMARY_MODEL = 'haiku'

/** 인박스의 AI 요약을 누가 쓰나 (docs/sdlc/inbox-summary/ FR-17). `same`은 그 대화를 한 agent다 */
export type SummaryAgent = 'same' | AgentKind
export const SUMMARY_AGENTS: readonly SummaryAgent[] = ['same', 'claude-code', 'opencode']

/** 인박스 요약의 설정 — 앱 전체에 하나다 (FR-17·18). 저장은 셋을 함께 받는다 */
export interface SummarySettings {
  agent: SummaryAgent
  /** 앱 탭의 `요약 모델`과 같은 값. 비어 있지 않다 — 정하지 않았으면 기본값이다 */
  claudeModel: string
  /** OpenCode로 고른 동안에만 쓴다. 비었으면 그 대화가 속한 workspace의 OpenCode 기본 모델이다 */
  opencodeModel: string
}

/** 정보 탭의 "폴더 열기"가 열 수 있는 대상. 경로가 아니라 이름이다 (spec NFR-3) */
export type RevealTarget = 'data' | 'logs'

/**
 * 에이전트 현황 패널이 여는 설정 파일의 종류 (`docs/sdlc/agent-status/` FR-6). 앞의 셋은 이 장비의 것, `repo-*`는 repo 루트의
 * 것, `wsl-*`는 WSL repo가 도는 배포판 홈의 것이다. **경로가 아니라 이 이름을 넘긴다** — 경로는 core가 정한다(`RevealTarget`과 같은 이유).
 */
export type ConfigFileKey =
  | 'claude-settings' | 'claude-state' | 'opencode-config'
  | 'repo-claude-settings' | 'repo-claude-local' | 'repo-mcp' | 'repo-opencode'
  | 'wsl-claude-settings'

/** 설정 파일 하나를 가리키는 것 — 장비의 것이면 `repoId`가 null, repo·WSL의 것이면 그 repo id */
export interface ConfigFileRef {
  key: ConfigFileKey
  repoId: string | null
}

/** 설정 파일 하나. 없으면 `exists`가 false이고 `path`는 만들면 생길 자리다 */
export interface ConfigFile extends ConfigFileRef {
  path: string
  exists: boolean
}

export interface UpdateRepoInput {
  id: string
  name?: string
  path?: string
  description?: string | null
  agentEnv?: AgentEnv
  /** 빈 문자열은 null로 저장한다. 한 줄, 1,000자까지 (`docs/sdlc/delegated-issues/` spec FR-34) */
  setupCommand?: string | null
}

export interface CreateIssueInput {
  workspaceId: string
  title: string
  body?: string
  repoIds?: string[]
  source?: IssueSource
  kind?: IssueKind
  priority?: IssuePriority
}

export interface UpdateIssueInput {
  id: string
  title?: string
  body?: string
  status?: IssueStatus
  repoIds?: string[]
  source?: IssueSource
  kind?: IssueKind
  priority?: IssuePriority
}

/**
 * 낙관적 잠금을 쓰는 갱신 (설계 §6). 사람의 편집 화면만 쓴다.
 * agent(MCP)는 잠기지 않는 `update`를 그대로 쓴다.
 */
export interface GuardedUpdateIssueInput extends UpdateIssueInput {
  /** 화면이 마지막으로 읽은 updatedAt. 이것과 다르면 저장하지 않는다. */
  expectedUpdatedAt: number
}

/** 충돌은 던지지 않고 값으로 온다 — preload가 오류 클래스를 벗겨내기 때문이다. */
export type IssueUpdateResult =
  | { ok: true; issue: Issue }
  | { ok: false; current: Issue }

export interface CreateMemoInput {
  workspaceId: string
  title: string
  body?: string
  repoIds?: string[]
}

export interface UpdateMemoInput {
  id: string
  title?: string
  body?: string
  repoIds?: string[]
}

export interface GuardedUpdateMemoInput extends UpdateMemoInput {
  expectedUpdatedAt: number
}

export type MemoUpdateResult =
  | { ok: true; memo: Memo }
  | { ok: false; current: Memo }

/**
 * repo의 그림 (docs/sdlc/drawings/ spec §2). 그림은 repo 하나에 속하고 repo를 지우면 같이 지워진다.
 * 목록은 장면 없이(`DrawingSummary`), 하나를 열 때만 장면을 싣는다 — 목록마다 모든 장면을 나르지 않게.
 */
export interface DrawingSummary {
  id: string
  workspaceId: string
  repoId: string
  title: string
  createdAt: number
  /** 낙관적 잠금의 버전이기도 하다 — 장면 저장·이름 바꾸기가 올린다 */
  updatedAt: number
}

export interface Drawing extends DrawingSummary {
  /**
   * Excalidraw 파일과 같은 머리에 요소 배열만 싣는 JSON(`{ type, version, source, elements }`). **지운 요소를 묘비로 남긴다** —
   * 창 둘이 합칠 때 그것이 없으면 다른 창이 지운 요소를 되살린다(spec §0). core는 모양만 본다.
   */
  scene: string
}

/** repoId가 없으면 그 workspace의 그림 전부 — repo 삭제의 개수 경고가 쓴다 (spec FR-19) */
export interface DrawingListQuery {
  workspaceId: string
  repoId?: string
}

export interface CreateDrawingInput {
  workspaceId: string
  repoId: string
  /** 없으면 core가 `그림 N`을 붙인다 (spec FR-5) */
  title?: string
}

export interface SaveSceneInput {
  id: string
  scene: string
  expectedUpdatedAt: number
}

/** 메모의 `updateIfUnchanged`와 같은 모양 — 충돌은 오류가 아니라 결과다 */
export type SaveSceneResult =
  | { ok: true; drawing: DrawingSummary }
  | { ok: false; current: Drawing }

/** repoId가 주어지면 그 repo에 태그된 항목 + 태그가 없는 공통 항목을 함께 반환한다 (설계 §9). */
export interface ListQuery {
  workspaceId: string
  repoId?: string
}

export type RunStatus =
  | 'pending' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'interrupted'

/**
 * `file`은 지시문의 `@경로`에서만 생긴다 — 요청(`ContextItemRef`)으로 오면 core가 거부한다
 * (docs/sdlc/input-triggers/ FR-9). 그 id는 `<repoId>:<repo 상대 경로>`다(FR-15).
 */
export type ContextItemType = 'repo' | 'issue' | 'memo' | 'asset' | 'file'

export interface ContextItemRef {
  type: ContextItemType
  id: string
}

/** 화면에 보이는 맥락 항목. 요청(ContextItemRef)에는 label이 없다. */
export interface ContextItemView extends ContextItemRef {
  /** 지금의 이름 — repo.name · issue.title · memo.title · asset.name */
  label: string
}

export interface Run {
  id: string
  workspaceId: string
  agentKind: AgentKind
  model: string | null
  /**
   * 이 run에 넘긴 effort(claude의 `--effort`) 또는 variant(opencode의 `--variant`).
   * 행이 `agentKind`를 이미 알고 있어 해석이 갈리지 않는다 — `model`과 같은 규칙이다.
   *
   * **관측본 컬럼이 없다.** `actualModel`이 따로 있는 이유는 CLI가 모델을 되돌려
   * 주기 때문인데, effort는 어느 CLI도 되돌려 주지 않는다(docs/sdlc/run-info/ 실측).
   * 여기 들어 있는 값이 **요청이자 기록의 전부**다.
   */
  effort: string | null
  cwd: string
  permission: Permission
  userPrompt: string
  assembledPrompt: string
  status: RunStatus
  externalSessionId: string | null
  parentRunId: string | null
  /** 대화의 뿌리. 낡은 행은 null이고 그때는 자기 자신이 뿌리다 (설계 §2) */
  rootRunId: string | null
  /**
   * 사용자가 붙인 대화 이름 (`docs/sdlc/conversation-lifecycle/` FR-9·FR-11).
   *
   * **뿌리 행에서만 의미가 있다.** null이면 화면이 파생한다 — 담긴 이슈·메모의
   * 이름, 없으면 repo 이름, 그것도 없으면 첫 지시의 첫 줄.
   *
   * 스프레드가 새 컬럼을 흘려보내는 것에 기대지 않고 **여기 명시한다**(FR-10).
   */
  title: string | null
  /** 대화를 끝낸 시각. 뿌리 행에서만 의미가 있고 null이면 진행 중이다 */
  closedAt: number | null
  /**
   * 이 대화에 할당된 이슈 (`docs/sdlc/conversation-issue/` FR-1~3). **뿌리 행에서만 의미가 있다.**
   * 이름은 core가 읽는 시점에 붙이고, 지워진 이슈면 null이다 — 날것의 `issue_id`는 싣지 않는다(FR-2).
   */
  issue: AssignedIssue | null
  resultText: string | null
  needsAnswer: boolean
  timeoutMs: number | null
  exitCode: number | null
  errorMessage: string | null
  logPath: string
  reviewedAt: number | null
  reviewedKind: 'confirmed' | 'archived' | null
  startedAt: number | null
  endedAt: number | null
  createdAt: number
  contextItems: ContextItemView[]
  /**
   * 그 턴이 무엇으로 돌았고 얼마나 썼는지 (`docs/sdlc/run-info/`).
   * 스트림이 알려주지 않았거나 이 기능 이전의 run이면 null이고, 그때 화면은
   * 줄 자체를 그리지 않는다 (spec FR-2).
   */
  usage: RunUsage | null
}

/** 실행 요청이 반환되기 전에도 설정 화면이 자기 테스트의 run을 식별한다. */
export interface IntegrationProgress {
  testId: string
  runId: string
  at: number
  stage: 'preflight' | 'queue' | 'prepare' | 'session' | 'model' | 'send' | 'response'
  detail?: string
}

/** 렌더러가 실행을 요청할 때 넘기는 것 */
export interface StartRunInput {
  /**
   * 설정의 연동 테스트가 보낸 턴 (docs/sdlc/integration-test/). `id`로 단계 알림을 제 것과 맞추고, `agentPath`가 있으면 저장된 경로
   * 대신 그 실행 파일로 이 턴만 띄운다. 그 밖에는 보통 대화와 같다.
   */
  integrationTest?: { id: string; agentPath?: string | null }
  workspaceId: string
  agentKind: AgentKind
  model?: string | null
  /** claude면 `--effort`, opencode면 `--variant`. 비우면 그 인자를 붙이지 않는다 */
  effort?: string | null
  /** 작업 디렉토리. repo를 고르지 않으면 workspace의 첫 repo 경로 */
  cwd: string
  permission: Permission
  userPrompt: string
  context: ContextItemRef[]
  /** 이어서 실행할 원본 run */
  parentRunId?: string
  timeoutMs?: number | null
  /**
   * 이 이슈가 할당된 새 대화로 시작한다 (`docs/sdlc/conversation-issue/` FR-5). parentRunId와 함께 올 수
   * 없다. 없으면 담은 맥락에 이슈가 정확히 하나일 때 그것이 할당된다(FR-27).
   */
  issueId?: string | null
}

/** 대화에 할당된 이슈 — id와 core가 읽는 시점의 제목 */
export interface AssignedIssue {
  id: string
  title: string
}

/**
 * 대화를 이어받아 실행한다.
 *
 * StartRunInput에도 parentRunId가 있지만 그것은 "원본을 가리키는 기록"일 뿐
 * 세션을 이어받지 않는다. resume은 external_session_id까지 이어받는다.
 */
export interface ResumeRunInput {
  /** 이어받을 대화 (= root run의 id) */
  conversationId: string
  model?: string | null
  /**
   * 이 턴의 effort/variant. **이어받지 않고 매 턴 새로 받는다** — agentKind·cwd와
   * 달리 세션에 묶인 값이 아니다(모델과 같은 규칙).
   */
  effort?: string | null
  permission: Permission
  userPrompt: string
  /** 기본은 빈 배열 — 이전 대화가 이미 세션에 있다 (설계 §6) */
  context: ContextItemRef[]
}

/** 도크의 슬롯 표시기가 쓰는 전역 실행 현황. workspace와 무관하다. */
export interface QueueSnapshot {
  /** 지금 슬롯을 쥔 run 수. 상한을 낮추면 일시적으로 limit보다 클 수 있다. */
  running: number
  limit: number
  waiting: number
}

/** 인박스 카드가 보일 대화의 정리 (docs/sdlc/inbox-summary/) */
export interface InboxDigest {
  /** 뿌리 run id */
  conversationId: string
  title: string
  turns: number
  /** 시작해서 끝난 턴이 있는가 — 없으면 요약할 것이 없다 */
  summarizable: boolean
  /** `newerTurns`는 요약한 뒤 끝난 턴의 수 — 0보다 크면 낡았다 */
  summary: { text: string; createdAt: number; newerTurns: number } | null
  /** 메모리에만 있다. `running`은 차례를 기다리는 것도 포함한다 */
  job: { state: 'idle' } | { state: 'running' } | { state: 'failed'; error: string }
}

/** 사이드바 배지가 쓰는 미처리 건수. 인박스는 모든 workspace를 가로지른다. */
export interface InboxCounts {
  total: number
  /** workspace id → 그 workspace의 미처리 건수. 0인 workspace는 키가 없다. */
  byWorkspace: Record<string, number>
}

/**
 * `instructions`는 repo 루트의 CLAUDE.md·AGENTS.md다 (docs/sdlc/repo-instructions/).
 * 보기 전용이다 — CLI가 실행할 때 알아서 싣는 파일이라 맥락에 담으면 두 번 들어간다.
 * 앱에서 작성할 수도 없다.
 */
export type AssetKind = 'skill' | 'agent' | 'instructions'

/** discovered asset의 본문. 파일을 못 읽으면 던지지 않고 실패로 온다 (preload가 오류 클래스를 벗긴다) */
export type AssetBody =
  | { ok: true; content: string }
  | { ok: false; reason: string }
export type AssetSource = 'discovered' | 'authored'

/** `@` 피커의 한 줄. repo 상대 경로이고 구분자는 늘 `/`다 (docs/sdlc/input-triggers/ §5-1) */
export interface FileHit {
  path: string
}

/**
 * 파일 검색 결과. 못 찾는 **이유**(git 저장소가 아님 등)는 던지지 않고 `ok: false`로 온다 —
 * preload가 IPC 오류의 클래스를 벗기므로(`AssetBody`와 같다).
 */
export type FileSearchResult =
  | { ok: true; files: FileHit[]; truncated: boolean }
  | { ok: false; reason: string }

/** 렌더러는 경로를 넘기지 않는다 — repo id와 질의뿐이다 */
export interface FileSearchInput {
  workspaceId: string
  repoId: string
  query: string
  /**
   * 어느 목록에서 찾나 (docs/sdlc/folder-view/ FR-5). `mention`은 git 목록이다 — 고른 파일의 내용이 모델로 간다. `pane`은 폴더 칸이 보이는 전부다
   * (무시된 파일, git이 아닌 폴더). **필수다** — 선택이면 `@` 피커가 넓은 목록을 써도 조용히 컴파일된다
   */
  scope: 'mention' | 'pane'
}

/**
 * 코드 칸이 가리키는 파일 (docs/sdlc/code-editor/ spec §3-3). `path`는 repo 상대, `/` 구분이다 — **절대 경로를 받는
 * 통로는 없다**(`assets.readBody`·`reveal.ts`와 같은 원칙). core가 그 repo의 목록에 있는지 다시 본다.
 */
export interface FileRef {
  workspaceId: string
  repoId: string
  path: string
}

export interface FileTreeInput {
  workspaceId: string
  repoId: string
  /** 참이면 core의 10초 캐시를 건너뛰고 git을 새로 띄운다 — `파일 목록 새로고침`이 쓴다(FR-10) */
  fresh?: boolean
}

/** 트리의 재료 — git 목록에 무시된 파일을 더한 경로 전체. git이 아닌 폴더면 직접 훑은 것이다 (docs/sdlc/folder-view/) */
export type FileTreeResult =
  | {
    ok: true
    files: string[]
    /** `files` 중 git이 무시하는 것 — 읽기 전용이다 */
    ignored: string[]
    /** 폴더 전체가 읽기 전용인 이유(git 저장소가 아님 등). git 저장소면 null */
    readOnly: string | null
    truncated: boolean
  }
  | { ok: false; reason: string }

/** 디스크 파일의 줄바꿈. `mixed`(CRLF와 LF, 외톨이 CR)는 저장할 수 없다 — 읽기 전용이다(FR-16) */
export type FileEol = 'lf' | 'crlf' | 'mixed' | 'none'

/**
 * 연 파일. `text`는 `\n` 줄바꿈이고 BOM이 없다 — 렌더러는 이것만 다루고, 저장할 때 core가 디스크의 줄바꿈·BOM을
 * 되살린다(FR-18). `hash`는 디스크 바이트의 sha256이고 저장의 기대값이다(FR-19). 열 수 없는 이유는 던지지 않는다.
 */
export type FileOpenResult =
  | {
    ok: true
    text: string
    eol: FileEol
    bom: boolean
    hash: string
    bytes: number
    /** 고칠 수 없는 이유(git이 무시함·git 저장소가 아님). 섞인 줄바꿈은 여기가 아니라 `eol`이 말한다 */
    readOnly: string | null
  }
  | { ok: false; reason: string }

export interface FileSaveInput extends FileRef {
  /** `\n` 텍스트 */
  content: string
  /** 연 때(또는 마지막으로 저장한 때)의 디스크 해시 */
  expectedHash: string
}

/**
 * 저장 결과. 충돌(연 뒤 디스크가 바뀜·지워짐)과 쓰기 실패(권한·잠김·너무 큼)는 사람이 만날 수 있어 던지지 않는다.
 * 잘못된 호출(다른 workspace·목록에 없음·repo 밖·섞인 줄바꿈)은 던진다(spec §3-3).
 */
export type FileSaveResult =
  | { ok: true; hash: string }
  | { ok: false; conflict: { hash: string | null; deleted: boolean }; reason?: never }
  | { ok: false; reason: string; conflict?: never }

/** 바뀜 확인(FR-22) — 지금 디스크 해시. 지워졌거나 목록에서 빠졌으면 null */
export interface FileProbeResult {
  hash: string | null
}

/**
 * 코드 칸의 터미널 (`docs/sdlc/code-editor/terminal-spec.md`, 탭은 `docs/sdlc/terminal-tabs/`). repo마다 탭이 여럿이고 탭마다 셸
 * 하나다. 렌더러는 repo id·탭 id·셸 **키**만 넘긴다 — 작업 디렉토리·셸 경로·명령을 렌더러가 정하지 못한다(terminal-spec FR-18).
 */
export interface TerminalOpenInput {
  workspaceId: string
  repoId: string
  cols: number
  rows: number
}

/** 설정에는 테스트 터미널이 하나다. 실행 파일과 인자는 core에서 정한다. */
export const CLI_TEST_TAB = 'cli-test'
export interface CliTestInput {
  workspaceId: string | null
  repoId: string | null
  agent: AgentKind
  mode: 'interactive' | 'version'
  cols: number
  rows: number
}

export interface CliTestSession extends Pick<TerminalSession, 'generation' | 'snapshot' | 'exited'> {
  executable: string
  cwd: string
}

/** 렌더러가 넘길 수 있는 셸의 이름 — 경로가 아니다. `default`는 설정의 셸(비면 기본값) (terminal-tabs §2-1) */
export type TerminalShellKey = 'default' | 'pwsh' | 'powershell' | 'cmd' | 'git-bash' | 'login' | 'wsl'

export const TERMINAL_SHELL_KEYS: readonly TerminalShellKey[] = ['default', 'pwsh', 'powershell', 'cmd', 'git-bash', 'login', 'wsl']

/** IPC 경계에서 core가 쓰는 판정 (FR-12) */
export function isTerminalShellKey(value: unknown): value is TerminalShellKey {
  return typeof value === 'string' && (TERMINAL_SHELL_KEYS as readonly string[]).includes(value)
}

/** `셸 고르기` 메뉴의 한 줄 — core가 이 장비·이 repo에서 찾은 것만 */
export interface TerminalShellOption {
  key: Exclude<TerminalShellKey, 'default'>
  /** 메뉴의 이름(`명령 프롬프트`) */
  label: string
  /** 실행 파일의 전체 경로 — 메뉴 줄의 `title` */
  path: string
  /** 지금 `default`가 이 셸로 풀리는가 — 메뉴에 `기본` 표식 */
  isDefault: boolean
}

/** 탭 수 상한 — core의 거부와 렌더러의 버튼 잠금이 같은 값을 본다 (FR-3) */
export const TERMINAL_TABS_PER_REPO = 8

/** 탭 하나. 탭 id는 core가 만든다 — 렌더러는 받은 것만 되돌려 준다 */
export interface TerminalTab {
  tabId: string
  repoId: string
  /** 탭 줄의 이름(`pwsh 2`) */
  label: string
  /** 이 탭을 연 키 — 다시 시작이 같은 키로 다시 푼다 */
  shellKey: TerminalShellKey
  shellPath: string
  /** 셸이 이미 끝났으면 그 종료 코드 */
  exited: { exitCode: number } | null
}

/**
 * 칸이 탭에 붙을 때 받는 것. `generation`은 `셸 다시 시작`마다 오른다 — 옛 셸의 늦은 출력을 칸이 버린다.
 * `snapshot.end`는 지금까지 받은 글자 수다 — 칸은 그보다 앞의 조각을 버린다(같은 출력이 두 번 찍히지 않게).
 */
export interface TerminalSession extends TerminalTab {
  generation: number
  snapshot: { text: string; end: number }
}

export interface TerminalCreateInput extends TerminalOpenInput {
  shell: TerminalShellKey
}

export interface TerminalTabRef {
  workspaceId: string
  tabId: string
}

export interface TerminalTabInput extends TerminalTabRef {
  cols: number
  rows: number
}

/** 셸 출력 한 덩어리(16ms마다 모은 것). `start`는 이 덩어리의 누적 시작 위치다 */
export interface TerminalData {
  tabId: string
  generation: number
  start: number
  data: string
}

export interface TerminalExit {
  tabId: string
  generation: number
  exitCode: number
}

/** 설정 앱 탭의 `터미널 셸` (FR-11). `resolved`는 비었을 때 잡히는 기본값 — placeholder가 말한다 */
export interface TerminalShellSetting {
  path: string | null
  resolved: string
}

export interface Asset {
  id: string
  workspaceId: string
  kind: AssetKind
  source: AssetSource
  name: string
  description: string | null
  /** discovered일 때 발견된 repo */
  repoId: string | null
  /** discovered일 때 절대 경로 */
  filePath: string | null
  /** authored일 때만 본문이 여기 있다. discovered는 실행 시점에 디스크에서 읽는다 */
  content: string | null
  /** discovered일 때 마지막으로 파일을 본 시각. null이면 authored다 */
  lastSeenAt: number | null
  createdAt: number
  updatedAt: number
}

export interface CreateAuthoredAssetInput {
  workspaceId: string
  kind: AssetKind
  name: string
  description?: string | null
  content?: string
}

export interface GuardedUpdateAssetInput {
  id: string
  expectedUpdatedAt: number
  name?: string
  description?: string | null
  content?: string
}

export type AssetUpdateResult =
  | { ok: true; asset: Asset }
  | { ok: false; current: Asset }

export interface ListAssetQuery {
  workspaceId: string
  /** 주면 글로벌·그 repo·앱에서 작성한 것만 돌려준다 */
  repoId?: string | null
}

/** agent 종류별 글로벌 asset 경로. 설정 화면이 편집한다 */
export interface GlobalRoots {
  claude: string[]
  opencode: string[]
}

/**
 * agent 종류별 CLI 기본 경로 — 앱 전체에 걸린다. workspace의 `claudePath`·`opencodePath`가 있으면 그것이
 * 이기고(예외), 둘 다 없으면 PATH에서 찾는다. null이 "정하지 않음"이다 (`docs/sdlc/agent-path-default/`).
 */
export interface AgentPaths {
  claude: string | null
  opencode: string | null
}

/**
 * 피커에 뜨는 슬래시 커맨드 한 개. init이 준 이름에 디스크에서 찾은 설명을 붙인 것이다.
 *
 * 이름과 설명은 외부 파일에서 오는 **신뢰할 수 없는 입력**이다 — 화면은 평문으로 그리고
 * 프롬프트에는 이스케이프해서 싣는다(NFR-7).
 */
export interface CommandInfo {
  /** `/` 없이. 플러그인 것은 `<플러그인>:<이름>` */
  name: string
  description: string | null
  /** 인자 placeholder를 쓰는가. 설명 파일을 못 찾으면 false — 모른다는 뜻이 아니라 경고하지 않는다는 뜻이다 */
  usesArguments: boolean
}

/** 목록 조회 결과. 얻지 못해도 던지지 않는다 — 빈 목록과 사유가 함께 온다(NFR-2). */
export interface CommandListResult {
  commands: CommandInfo[]
  /** 목록을 얻지 못한 사유. 성공이면 null */
  error: string | null
}

/** workspace는 실행 파일 경로를 정하고, 캐시 키는 cwd 하나다. */
export interface CommandTarget {
  workspaceId: string
  cwd: string
}

/**
 * 기간 리포트의 요청 (`docs/sdlc/period-report/` FR-1). `[since, until)`, epoch ms.
 * 빈 `workspaceIds`는 빈 리포트다 — 전체를 뜻하지 않는다.
 */
export interface BuildReportInput {
  workspaceIds: string[]
  since: number
  until: number
}

/** 기간 안에 손댄 이슈 — 본문은 싣지 않는다 (FR-4) */
export interface ReportIssue {
  id: string
  title: string
  status: IssueStatus
  priority: IssuePriority | null
  createdAt: number
  startedAt: number | null
  closedAt: number | null
  updatedAt: number
}

export interface ReportMemo {
  id: string
  title: string
  createdAt: number
  updatedAt: number
}

/** 기간과 겹친 대화. 상태는 대표 턴이다(`representativeTurn` — 인박스·도크·MCP와 같다) */
export interface ReportConversation {
  id: string
  title: string
  status: RunStatus
  needsAnswer: boolean
  closed: boolean
  issueId: string | null
  /** 할당된 이슈의 지금 이름 — 그 이슈가 리포트 기간 밖이어도 곁글로 쓴다(FR-8). 지워졌으면 null */
  issueTitle: string | null
  /** 오래된 순. 기간 밖의 턴도 담는다 — 기간 안의 것을 고르는 것은 화면의 투영이다 */
  turns: Array<{ createdAt: number; startedAt: number | null; endedAt: number | null }>
  /** 대표 턴의 답 앞 300자 (MCP `list_conversations`와 같은 길이) */
  lastAnswer: string | null
}

export interface ReportWorkspace {
  id: string
  name: string
  issues: ReportIssue[]
  memos: ReportMemo[]
  conversations: ReportConversation[]
}

export interface ReportData {
  since: number
  until: number
  /** 요청한 순서. 없는 workspace는 빠진다 */
  workspaces: ReportWorkspace[]
}

// ---------------------------------------------------------------------------
// 홈 (`docs/sdlc/home/` spec §3). 읽기 전용 요약 — IPC에만 열리고 MCP에는 넘기지 않는다(FR-1).
// ---------------------------------------------------------------------------

/** 돌고 있는 턴 — 대화마다 하나(`conversation.active`와 같은 판정) */
export interface HomeRunning {
  workspaceId: string
  workspaceName: string
  /** 뿌리 cwd와 같은 등록 repo(`repoOfCwd`) — 없으면 null */
  repoId: string | null
  repoName: string | null
  conversationId: string
  runId: string
  title: string
  /** 이 대화의 턴 수(시작하지 못하고 취소된 턴 포함) */
  turns: number
  startedAt: number | null
  /** core 메모리의 스냅샷(§6-1) — 앱을 다시 켰으면 null */
  currentTool: string | null
  lastText: string | null
}

/** 오늘 할 일 한 줄 — 종류는 넷이고 순서는 FR-3 */
export type HomeTodo =
  | {
      kind: 'needs-answer' | 'failed' | 'interrupted'
      workspaceId: string
      workspaceName: string
      repoId: string | null
      repoName: string | null
      conversationId: string
      /** 대표 턴(인박스와 같은 턴) */
      runId: string
      title: string
      /** 답변 필요면 질문(resultText 앞 160자), 실패·중단이면 실패 이유. 없으면 null */
      detail: string | null
      /** 대표 턴이 끝난 때 */
      at: number | null
    }
  | {
      kind: 'untriaged' | 'stale'
      workspaceId: string
      workspaceName: string
      count: number
      /** 앞 세 제목 */
      titles: string[]
    }
  | {
      /**
       * 맡긴 이슈 (`docs/sdlc/delegated-issues/` FR-41) — 확인을 기다리거나(`review`), 시작하기 전에 막혔다(`delegation-blocked`).
       * 그 대화의 실패·답변 필요는 위의 대화 줄이 맡는다 — 같은 대화를 두 줄로 세지 않는다.
       */
      kind: 'review' | 'delegation-blocked'
      workspaceId: string
      workspaceName: string
      issueId: string
      /** 이슈 제목 */
      title: string
      /** 막힌 까닭의 앞부분. `review`면 null */
      detail: string | null
    }

export interface HomeTimelineBar {
  conversationId: string
  title: string
  /** 오늘로 클립한 `[from, to]` — `to`는 도는 중이면 `now` */
  from: number
  to: number
  status: RunStatus
  needsAnswer: boolean
}

export interface HomeTimelineRow {
  workspaceId: string
  name: string
  bars: HomeTimelineBar[]
}

/** repo 줄의 상태 — 그 repo의 대화 중 가장 급한 것 (FR-6) */
export type HomeRepoState = 'running' | 'needs-answer' | 'failed' | 'done' | 'none'

export interface HomeRepo {
  repoId: string
  name: string
  /** 새 대화 카드의 cwd와 WSL 규칙에 쓴다 (plan 개정 2) */
  path: string
  agentEnv: AgentEnv
  /** 이 repo에 태그된 열린(done 아님) 이슈 수 */
  open: number
  /** 끝내지 않은 대화 수 */
  conversations: number
  state: HomeRepoState
}

export interface HomeWorkspace {
  workspaceId: string
  name: string
  /** `open` 상태 이슈 */
  open: number
  /** `doing` 상태 이슈 */
  doing: number
  /** 오늘 done이 된 이슈 (`closedAt >= dayStart`) */
  doneToday: number
  untriaged: number
  repos: HomeRepo[]
}

export interface HomeDoneIssue {
  workspaceId: string
  workspaceName: string
  issueId: string
  title: string
  closedAt: number
}

/** 준비 단계 — core가 아는 셋. CLI 칸과 `done`은 렌더러가 합친다(plan 개정 8) */
export interface HomeSetup {
  workspace: boolean
  repo: boolean
  firstRun: boolean
}

export interface HomeSummary {
  running: HomeRunning[]
  /** pending 턴 수(예약 + 슬롯 대기) */
  queued: number
  slots: { used: number; limit: number }
  todos: HomeTodo[]
  timeline: HomeTimelineRow[]
  workspaces: HomeWorkspace[]
  doneToday: HomeDoneIssue[]
  setup: HomeSetup
  /** 맡긴 일의 수 — 전부 0이면 홈이 그 줄을 그리지 않는다 (delegated-issues FR-41) */
  delegations: HomeDelegations
}

export interface HomeDelegations {
  queued: number
  preparing: number
  running: number
  needsAnswer: number
  review: number
  blocked: number
  /** 기다리는 것이 있는데 돌지 않는 까닭 — workspace의 것은 이름이 앞에 붙는다 */
  notes: string[]
}

export interface HomeSummaryInput {
  now: number
  /** 이 장비의 로컬 자정 — 렌더러가 넘긴다. core는 시간대를 모른다(FR-5) */
  dayStart: number
}

// ---- 정기 실행 (`docs/sdlc/scheduled-runs/`) ----

/** 정기 실행이 대화를 어떻게 남기나 — 매번 새 대화 / 한 대화를 이어 감 (intent의 결정) */
export type ScheduleConversationMode = 'new' | 'continue'
/** 저절로 꺼진 이유. 사람이 끈 것이면 null (spec FR-1) */
export type ScheduleDisabledReason = 'failures' | 'repo_missing'
export type ScheduleFireCause = 'on_time' | 'missed' | 'manual'
export type ScheduleFireOutcome = 'started' | 'skipped' | 'error'
export type ScheduleSkipReason = 'busy' | 'needs_answer'

/**
 * 만들고 고칠 때 넘기는 정의 전부 (spec FR-4). **부분 갱신을 받지 않는다** — 무엇이 덮이는지 흐려지지 않게
 * (`updateDefaults`와 같은 이유). `trigger`는 `@shared/scheduleTrigger`의 모양이고 core가 검증한다.
 */
export interface ScheduleInput {
  workspaceId: string
  repoId: string
  name: string
  trigger: ScheduleTrigger
  /** IANA 이름 — 렌더러가 만들 때의 시간대. core는 장비의 시간대를 묻지 않는다 (FR-3·8) */
  timeZone: string
  conversationMode: ScheduleConversationMode
  agentKind: AgentKind
  model: string | null
  effort: string | null
  permission: Permission
  prompt: string
  /** `issue`·`memo`·`asset`만 (FR-4) */
  context: ContextItemRef[]
}

export interface Schedule extends Omit<ScheduleInput, 'repoId'> {
  id: string
  /** null이면 repo가 지워졌다 (FR-2·21) */
  repoId: string | null
  enabled: boolean
  disabledReason: ScheduleDisabledReason | null
  /** 이어 가는 대화의 뿌리 id. `continue`의 첫 실행 전과 `new`에서는 null */
  conversationId: string | null
  /** 이 시각까지의 회차는 이미 처리했다 (FR-10·12) */
  anchorAt: number
  consecutiveFailures: number
  createdAt: number
  updatedAt: number
}

export interface ScheduleFire {
  id: string
  scheduleId: string
  cause: ScheduleFireCause
  /** 그 회차의 정해진 시각. `manual`이면 null */
  slotAt: number | null
  firedAt: number
  outcome: ScheduleFireOutcome
  skipReason: ScheduleSkipReason | null
  /** `error`의 이유 */
  message: string | null
  /** `started`일 때 그 턴 */
  runId: string | null
  /** 지워져서 뺀 맥락 수 (FR-17) */
  droppedContext: number
}

/** 기록 + 그 run의 지금 상태 (FR-24·32). run이 없거나 못 찾으면 둘 다 null */
export interface ScheduleFireView extends ScheduleFire {
  runStatus: RunStatus | null
  needsAnswer: boolean
  /** 그 턴의 대화(뿌리) id — `대화 열기`가 연다 */
  conversationId: string | null
}

export interface ScheduleView extends Schedule {
  /** 다음 회차. 꺼져 있으면 null */
  nextAt: number | null
  lastFire: ScheduleFireView | null
  /** 화면이 그대로 보이는 이름 — 지금 repo 이름. 지워졌으면 null */
  repoName: string | null
}

export type SchedulePreview = { ok: true; next: number[] } | { ok: false; error: string }

// ---- 맡긴 이슈 (`docs/sdlc/delegated-issues/`) ----

/** 저장하는 단계 (spec FR-3). `started`에서 나가는 길은 행 삭제뿐이다 — 한 맡김은 한 번만 시작한다 */
export type DelegationStage = 'queued' | 'preparing' | 'started' | 'blocked'
/** 화면이 보는 단계 (spec FR-4) — `started`는 그 대화의 턴에서 파생한다(`shared/delegation.ts`의 `phaseOf`) */
export type DelegationPhase = 'queued' | 'preparing' | 'running' | 'needs-answer' | 'review' | 'blocked'
/** 시작하기 전에 막힌 까닭 — 맡길 수 없게 됐다 / worktree·준비 명령이 실패했다 */
export type DelegationBlockedKind = 'ineligible' | 'setup'
/** 맡긴 이슈의 턴이 받는 권한. **읽기 전용은 없다** — 고칠 수 없는 턴에 이슈를 맡길 수 없다 (spec FR-5) */
export type DelegationPermission = 'edit' | 'full'

/** 맡김 한 건의 행 (spec FR-1) */
export interface Delegation {
  id: string
  workspaceId: string
  issueId: string
  stage: DelegationStage
  /** 시작한 대화의 뿌리 id. `started`에서만 있다 */
  conversationId: string | null
  worktreeId: string | null
  blockedKind: DelegationBlockedKind | null
  /** 막힌 까닭. 준비 명령이면 출력의 끝부분 */
  message: string | null
  /** 첫 턴의 결과로 연속 실패를 판정한 때 — 한 맡김은 한 번만 센다 (spec FR-31) */
  judgedAt: number | null
  createdAt: number
  updatedAt: number
}

/** 맡긴 이슈의 git worktree (spec FR-2). 폴더를 치운 뒤에도 행은 남는다 — 그 대화의 `cwd`가 영영 이 경로다 */
export interface Worktree {
  id: string
  workspaceId: string
  repoId: string
  issueId: string
  path: string
  branch: string
  baseCommit: string
  createdAt: number
  /** 폴더를 치운 때. null이면 살아 있다 */
  removedAt: number | null
}

/** base 대비 worktree의 변경 (spec FR-17). 저장하지 않고 물을 때마다 센다 */
export interface WorktreeChanges {
  branch: string
  /** 바뀐 파일(새 파일 포함) */
  files: number
  /** 더한 줄. 바이너리는 세지 않는다 */
  added: number
  deleted: number
  binary: number
  /** base 뒤의 커밋 수 */
  commits: number
  /** 커밋 안 한 변경(추적 안 된 파일 포함)이 있다 */
  dirty: boolean
}

/** 화면이 보는 맡김 (spec FR-35) */
export interface DelegationView {
  issueId: string
  workspaceId: string
  phase: DelegationPhase
  conversationId: string | null
  worktree: { path: string; branch: string; repoId: string } | null
  /** `blocked`일 때만. `run`은 그 대화의 실패·중단이다 — 다시 시도가 아니라 대화로 간다 */
  blocked: { kind: DelegationBlockedKind | 'run'; message: string } | null
  /**
   * `queued`인데 **꺼내지지 않는 까닭** (spec FR-41·§5). 슬롯을 기다릴 뿐이면 null이다. `app`은 장비 전체의 까닭(자동 모델 없음 ·
   * 상한 1), `workspace`는 그 workspace의 자동 꺼내기가 꺼진 것이다. core가 정한다 — 띠와 홈이 같은 글을 보인다.
   */
  idle: { scope: 'app' | 'workspace'; reason: string } | null
  createdAt: number
}

/** workspace마다의 자동 꺼내기 (spec FR-5·FR-33) */
export interface DelegationPolicy {
  workspaceId: string
  enabled: boolean
  permission: DelegationPermission
  /** 연속 실패로 저절로 꺼졌으면 `failures`. 사람이 끈 것이면 null */
  disabledReason: 'failures' | null
}

export interface DelegationPolicyInput {
  enabled: boolean
  permission: DelegationPermission
}

/** 맡긴 이슈를 돌리는 모델 (spec FR-32). **모델은 비울 수 없다** — CLI의 기본 모델로 조용히 돌지 않게 */
export interface DelegationModel {
  agentKind: AgentKind
  model: string
  effort: string | null
}

/** 닫기(`complete: true`)와 거두기(`false`) — 커밋 안 한 변경을 어떻게 할지는 한 번 되묻는다 (spec FR-23) */
export interface EndDelegationInput {
  complete: boolean
  changes?: 'commit' | 'discard'
}

export type EndDelegationResult =
  | { ok: true; leftover: string | null }
  | { ok: false; reason: 'dirty'; changes: WorktreeChanges }
