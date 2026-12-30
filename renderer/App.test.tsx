import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from './client/ClientProvider'
import { RunEventProvider } from './store/RunEventContext'
import { createRunEventStore, type RunEventStore } from './store/runEvents'
import { DraftProvider } from './store/DraftContext'
import { CodeBufferProvider } from './store/CodeBufferContext'
import { createCodeBufferStore, type CodeBufferStore } from './store/codeBuffers'
import { createCloseGuard } from './store/closeGuard'
import { createPendingSaves } from './store/pendingSaves'
import type { ReactNode } from 'react'
import { createDraftStore } from './store/drafts'
import { conversationIdOf } from './conversation'
import App from './App'
import { POLISH_PROMPT } from './components/ReportPanel'
import type { OneDeskClient } from '@shared/client'
import type { DelegationModel, DelegationView, ScheduleFireView, ScheduleView, SummarySettings } from '@shared/models'
import { WORKTREE, fakeDelegations, makeDelegation } from './components/delegation.testkit'
import type {
  CreateIssueInput, CreateMemoInput, CreateRepoInput, CreateWorkspaceInput,
  GuardedUpdateIssueInput, GuardedUpdateMemoInput, InboxCounts, Issue, IssueUpdateResult,
  McpStatus, Memo, MemoUpdateResult, Repo, Run, UpdateIssueInput, UpdateMemoInput, Workspace,
  UpdateWorkspaceDefaultsInput, UpdateWorkspacePathsInput, AgentStatuses, AgentProbes, Asset, UpdateRepoInput,
  HomeSummary, HomeTodo, ConfigFile, ItemChange
} from '@shared/models'

const HOME_ID = 'home'
const HOME_CWD = '/data/home-conversation'

const workspace: Workspace = {
  id: 'w1', name: 'ws1', description: null, defaultAgentKind: 'claude-code',
  defaultModelClaude: null, defaultModelOpencode: null, defaultEffortClaude: null, defaultVariantOpencode: null, defaultPermission: 'edit',
  claudePath: null, opencodePath: null, kind: 'normal', createdAt: 0, updatedAt: 0
}

function makeRepo(id: string, name: string, path: string, workspaceId = 'w1'): Repo {
  return { id, workspaceId, name, path, description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 }
}

function makeRun(over: Partial<Run> = {}): Run {
  return {
    id: 'run-1', workspaceId: 'w1', agentKind: 'claude-code', model: null, effort: null,
    cwd: '/tmp/api', permission: 'edit', userPrompt: '토큰 버그 고쳐줘', assembledPrompt: 'x',
    status: 'succeeded', externalSessionId: 'sess-1', parentRunId: null,
    // id만 넘기고 rootRunId를 따로 넘기지 않으면 그 id가 뿌리다 — 부모 없는
    // run의 기본 모양. 체인을 만드는 테스트는 rootRunId를 직접 넘긴다.
    rootRunId: over.id ?? 'run-1',
    // 대화의 이름과 끝. 뿌리 행에서만 의미가 있고 기본은 둘 다 null이다.
    title: null, closedAt: null,
    resultText: null, needsAnswer: false, timeoutMs: null, exitCode: 0,
    errorMessage: null, logPath: '/tmp/x', reviewedAt: null, reviewedKind: null,
    startedAt: 1, endedAt: 2, createdAt: 1, contextItems: [], issue: null, usage: null,
    ...over
  }
}

function makeIssue(over: Partial<Issue> = {}): Issue {
  return {
    id: 'i1', workspaceId: 'w1', title: '이슈', body: '', status: 'open',
    repoIds: [], createdAt: 0, updatedAt: 0, closedAt: null,
    source: null, kind: null, priority: null, triagedAt: null, seenAt: null, startedAt: null, ...over
  }
}

function makeMemo(over: Partial<Memo> = {}): Memo {
  return {
    id: 'm1', workspaceId: 'w1', title: '메모', body: '',
    repoIds: [], createdAt: 0, updatedAt: 0, ...over
  }
}

/** 가짜 백엔드의 초기 상태. 인박스 배선 테스트는 상태가 있어야 의미가 생긴다. */
interface Seed {
  /** 미확인 run들. 같은 목록이 runs.list에도 보인다. */
  inbox?: Run[]
  repos?: Repo[]
  workspaces?: Workspace[]
  issues?: Issue[]
  memos?: Memo[]
  assets?: Asset[]
  /** assets.list가 받은 repoId를 기록한다 */
  assetQueries?: (string | null)[]
  mcpStatus?: McpStatus
  /** 홈 요약의 할 일 — 나머지(workspace 카드·준비 단계)는 위 상태에서 만든다 (docs/sdlc/home/) */
  homeTodos?: HomeTodo[]
  /** 맡긴 이슈 (delegated-issues) — 이슈 패널의 표식·상세의 띠·인박스 카드의 띠가 읽는다 */
  delegations?: DelegationView[]
  homeRunning?: HomeSummary['running']
  /** CLI probe — 기본은 로그인된 claude. 실행 파일 칸(checkAgents)은 claudePath가 있거나 이것이 true일 때 초록이다 */
  cliReady?: boolean
  /** 정기 실행 (docs/sdlc/scheduled-runs/) — 목록과 그 기록. 배선만 본다 */
  schedules?: ScheduleView[]
  scheduleFires?: ScheduleFireView[]
  /** 준비 단계 ④ — 기본은 inbox 시드에 run이 있는가 */
  firstRun?: boolean
}

/**
 * repos.list()가 실제 백엔드처럼 "그 순간의 최신 목록"을 돌려주게 만든다.
 * 버그는 백엔드가 아니라 화면 쪽 상태 동기화에 있었으므로, mock은 항상 진실을
 * 돌려주되 각 컴포넌트가 그 진실을 다시 조회하는지를 테스트가 가려낸다.
 *
 * workspaces·인박스도 같은 이유로 상태를 들고 있다. markReviewed가 이후 inbox()·
 * inboxCounts()에 반영되고 core의 emitInbox처럼 push까지 흉내내야, 화면이 그
 * 진실을 다시 읽는지(=배선이 살아 있는지) 테스트가 가려낼 수 있다.
 */
function makeClient(runsOver: Record<string, unknown> = {}, seed: Seed = {}): OneDeskClient {
  let workspaces: Workspace[] = seed.workspaces ?? [workspace]
  let repos: Repo[] = seed.repos ?? []
  let inbox: Run[] = seed.inbox ?? []
  const started: Run[] = [...(seed.inbox ?? [])]
  const listeners: Array<(counts: InboxCounts) => void> = []
  // run 갱신 구독자. useIssues/useMemos가 run 완료로 목록을 다시 읽는지 보려면
  // 실제 백엔드처럼 push가 도착해야 한다.
  const runListeners: Array<(run: Run) => void> = []
  const mcpStatus: McpStatus = seed.mcpStatus ?? { state: 'listening', port: 12345 }
  let issues: Issue[] = seed.issues ?? []
  let memos: Memo[] = seed.memos ?? []
  const assets: Asset[] = seed.assets ?? []
  const assetQueries: (string | null)[] = seed.assetQueries ?? []
  // updatedAt은 단조 증가한다 (설계 §6). 저장소의 Math.max(Date.now(), 이전+1)에서
  // 잠금이 기대는 성질만 남긴 것이다.
  let clock = 1_000

  /**
   * 이슈·메모는 실제 저장소와 같은 규칙으로 흉내낸다 — **모든 쓰기가 updatedAt을
   * 올리고, 잠긴 쓰기는 기대값을 진짜로 비교한다.**
   *
   * 고정된 객체를 돌려주는 mock으로는 낙관적 잠금이 얽힌 결함이 영영 안 보인다:
   * 목록의 상태 버튼이 잠기지 않은 update로 updatedAt을 올려 열려 있는 상세의
   * 기대값만 낡게 만들고, 그다음 자동 저장이 사용자 자신의 클릭을 agent의 편집으로
   * 착각해 유령 충돌 배너를 띄우던 결함이 356개 테스트를 통과하고 있었다.
   */
  function writeIssue(input: UpdateIssueInput): Issue {
    const prev = issues.find((i) => i.id === input.id)
    if (!prev) throw new Error(`이슈를 찾을 수 없습니다: ${input.id}`)
    const updatedAt = ++clock
    const status = input.status ?? prev.status
    const next: Issue = {
      ...prev,
      title: input.title ?? prev.title,
      body: input.body ?? prev.body,
      status,
      // closedAt은 status에서 파생된다 — 화면이 따로 넘기지 않는다.
      closedAt: status === 'done' ? updatedAt : null,
      updatedAt
    }
    issues = issues.map((i) => (i.id === next.id ? next : i))
    return next
  }

  function writeMemo(input: UpdateMemoInput): Memo {
    const prev = memos.find((m) => m.id === input.id)
    if (!prev) throw new Error(`메모를 찾을 수 없습니다: ${input.id}`)
    const updatedAt = ++clock
    const next: Memo = {
      ...prev,
      title: input.title ?? prev.title,
      body: input.body ?? prev.body,
      updatedAt
    }
    memos = memos.map((m) => (m.id === next.id ? next : m))
    return next
  }

  function counts(): InboxCounts {
    const byWorkspace: Record<string, number> = {}
    for (const run of inbox) byWorkspace[run.workspaceId] = (byWorkspace[run.workspaceId] ?? 0) + 1
    return { total: inbox.length, byWorkspace }
  }

  function emitInbox(): void {
    for (const cb of listeners) cb(counts())
  }

  return {
    workspaces: {
      list: vi.fn(async () => workspaces),
      // 홈 대화의 숨은 workspace (home-conversation) — App이 마운트하며 한 번 읽는다
      home: vi.fn(async () => ({
        workspace: { ...workspace, id: HOME_ID, name: '홈', kind: 'home' as const, defaultPermission: 'read_only' as const },
        cwd: HOME_CWD
      })),
      create: vi.fn(async (input: CreateWorkspaceInput) => {
        const created: Workspace = { ...workspace, id: `w${workspaces.length + 1}`, name: input.name }
        workspaces = [...workspaces, created]
        return created
      }),
      // 저장한 값이 이후 list()에 보여야, 화면이 목록을 다시 읽는지(=배선이 살아
      // 있는지) 테스트가 가려낼 수 있다. 저장소처럼 빈 모델은 null로 돌린다.
      updateDefaults: vi.fn(async (input: UpdateWorkspaceDefaultsInput) => {
        const prev = workspaces.find((w) => w.id === input.id)
        if (!prev) throw new Error(`workspace를 찾을 수 없습니다: ${input.id}`)
        const next: Workspace = {
          ...prev,
          defaultAgentKind: input.defaultAgentKind,
          defaultModelClaude: (input.defaultModelClaude ?? '').trim() || null,
          defaultModelOpencode: (input.defaultModelOpencode ?? '').trim() || null,
          defaultEffortClaude: null, defaultVariantOpencode: null,
          defaultPermission: input.defaultPermission,
          updatedAt: ++clock
        }
        workspaces = workspaces.map((w) => (w.id === next.id ? next : w))
        return next
      }),
      updatePaths: vi.fn(async (input: UpdateWorkspacePathsInput) => {
        const prev = workspaces.find((w) => w.id === input.id)
        if (!prev) throw new Error(`workspace를 찾을 수 없습니다: ${input.id}`)
        const next: Workspace = {
          ...prev,
          claudePath: (input.claudePath ?? '').trim() || null,
          opencodePath: (input.opencodePath ?? '').trim() || null,
          updatedAt: ++clock
        }
        workspaces = workspaces.map((w) => (w.id === next.id ? next : w))
        return next
      }),
      // 설정한 경로를 그대로 되비춘다 — 실제 preflight는 파일시스템을 보지만,
      // 여기서 볼 것은 "화면이 저장한 뒤 다시 물어보는가"다.
      checkAgents: vi.fn(async (workspaceId: string): Promise<AgentStatuses> => {
        const ws = workspaces.find((w) => w.id === workspaceId)
        return {
          'claude-code': ws?.claudePath
            ? { ok: true, executable: ws.claudePath }
            : seed.cliReady === true
              ? { ok: true, executable: '/bin/claude' }
              : { ok: false, reason: 'PATH에서 claude 실행 파일을 찾을 수 없습니다.' },
          opencode: { ok: false, reason: 'PATH에서 opencode 실행 파일을 찾을 수 없습니다.' }
        }
      }),
      remove: vi.fn(),
      // 홈의 준비 단계가 묻는다 (docs/sdlc/home/ FR-15). 기본은 로그인된 claude — 준비가 끝난 홈을 보려면 이것이 초록이어야 한다
      probeAgents: vi.fn(async (): Promise<AgentProbes> => ({
        'claude-code': seed.cliReady === false
          ? { auth: { state: 'none', hint: 'claude login' }, model: { state: 'skipped', reason: '인증 없음' }, version: null, models: [], note: null }
          : { auth: { state: 'ok', method: null, plan: null }, model: { state: 'resolved', model: 'claude-sonnet-5' }, version: null, models: [], note: null },
        opencode: { auth: { state: 'unknown', reason: '실행 파일 없음' }, model: { state: 'skipped', reason: '없음' }, version: null, models: [], note: null }
      }))
    },
    repos: {
      // workspace로 거른다 — 인박스는 workspace마다 읽으므로, 거르지 않으면 "그 workspace의 repo만"을 못 본다
      // (docs/sdlc/inbox-views/ plan 위험 2)
      list: vi.fn(async (workspaceId: string) => repos.filter((r) => r.workspaceId === workspaceId)),
      create: vi.fn(async (input: CreateRepoInput) => {
        const created = makeRepo(`r${repos.length + 1}`, input.name, input.path, input.workspaceId)
        repos = [...repos, created]
        return created
      }),
      remove: vi.fn(),
      // 설정 화면의 repo 탭. 실제 core처럼 갱신된 행을 돌려주고 목록에도 반영한다.
      update: vi.fn(async (input: UpdateRepoInput) => {
        repos = repos.map((r) => r.id === input.id
          ? { ...r, name: input.name ?? r.name, path: input.path ?? r.path, description: input.description ?? r.description }
          : r)
        return repos.find((r) => r.id === input.id)!
      })
    },
    issues: {
      list: vi.fn(async () => issues),
      create: vi.fn(async (input: CreateIssueInput) => {
        const created = makeIssue({
          id: `i${issues.length + 1}`, workspaceId: input.workspaceId, title: input.title,
          body: input.body ?? '', createdAt: ++clock, updatedAt: clock
        })
        issues = [...issues, created]
        return created
      }),
      // 잠기지 않은 쓰기. agent(MCP)와 인박스의 이슈 닫기가 쓴다 (설계 §6).
      update: vi.fn(async (input: UpdateIssueInput) => writeIssue(input)),
      // Step 5b — 항목 전환이 옛 항목에 저장되는지 보는 회귀 테스트가 기록을 읽는다.
      updateIfUnchanged: vi.fn(async (input: GuardedUpdateIssueInput): Promise<IssueUpdateResult> => {
        const prev = issues.find((i) => i.id === input.id)
        if (!prev) throw new Error(`이슈를 찾을 수 없습니다: ${input.id}`)
        // 기대값을 진짜로 비교한다 — 이 한 줄이 없으면 유령 충돌도 진짜 충돌도 안 보인다.
        if (prev.updatedAt !== input.expectedUpdatedAt) return { ok: false, current: prev }
        return { ok: true, issue: writeIssue(input) }
      }),
      remove: vi.fn(async (id: string) => { issues = issues.filter((i) => i.id !== id) }),
      // IssueDetail이 마운트 때마다 부른다 (Task 8). 여기서는 열람 기록 자체를
      // 검증하지 않으므로 목만 채워 둔다.
      markSeen: vi.fn(async () => {})
    },
    schedules: {
      list: vi.fn(async () => seed.schedules ?? []),
      fires: vi.fn(async () => seed.scheduleFires ?? []),
      preview: vi.fn(async () => ({ ok: true, next: [Date.now() + 60_000, Date.now() + 120_000, Date.now() + 180_000] }))
    },
    // 기간 리포트 (docs/sdlc/period-report/) — 배선만 본다: 고른 workspace의 이슈를 기간과 무관하게 싣는다
    reports: {
      build: vi.fn(async (input: { workspaceIds: string[]; since: number; until: number }) => ({
        since: input.since,
        until: input.until,
        workspaces: input.workspaceIds.flatMap((id) => {
          const w = workspaces.find((x) => x.id === id)
          if (!w) return []
          return [{
            id, name: w.name,
            issues: issues.filter((i) => i.workspaceId === id).map((i) => ({
              id: i.id, title: i.title, status: i.status, priority: i.priority,
              createdAt: input.since, startedAt: null, closedAt: null, updatedAt: input.since
            })),
            memos: [],
            conversations: started.filter((r) => r.workspaceId === id && (r.rootRunId ?? r.id) === r.id).map((r) => ({
              id: r.id, title: r.userPrompt, status: r.status, needsAnswer: r.needsAnswer, closed: false,
              issueId: null, issueTitle: null, turns: [{ createdAt: input.since, startedAt: null, endedAt: null }],
              lastAnswer: null
            }))
          }]
        })
      }))
    },
    memos: {
      list: vi.fn(async () => memos),
      create: vi.fn(async (input: CreateMemoInput) => {
        const created = makeMemo({
          id: `m${memos.length + 1}`, workspaceId: input.workspaceId, title: input.title,
          body: input.body ?? '', createdAt: ++clock, updatedAt: clock
        })
        memos = [...memos, created]
        return created
      }),
      update: vi.fn(async (input: UpdateMemoInput) => writeMemo(input)),
      updateIfUnchanged: vi.fn(async (input: GuardedUpdateMemoInput): Promise<MemoUpdateResult> => {
        const prev = memos.find((m) => m.id === input.id)
        if (!prev) throw new Error(`메모를 찾을 수 없습니다: ${input.id}`)
        if (prev.updatedAt !== input.expectedUpdatedAt) return { ok: false, current: prev }
        return { ok: true, memo: writeMemo(input) }
      }),
      remove: vi.fn(async (id: string) => { memos = memos.filter((m) => m.id !== id) })
    },
    settings: {
      summaryModel: vi.fn(async () => 'haiku'),
      setSummaryModel: vi.fn(async (m: string) => m),
      // 인박스가 열리면 요약에 쓸 agent와 모델을 읽는다 (inbox-summary FR-17)
      summarySettings: vi.fn(async (): Promise<SummarySettings> => ({ agent: 'same', claudeModel: 'haiku', opencodeModel: '' })),
      setSummarySettings: vi.fn(async (value: SummarySettings) => value),
      // 설정 앱 탭이 맡긴 이슈의 자동 모델을 읽는다 (delegated-issues FR-32)
      delegationModel: vi.fn(async () => null),
      setDelegationModel: vi.fn(async (m: DelegationModel | null) => m),
      globalRoots: vi.fn(async () => ({ claude: ['/home/.claude/skills'], opencode: [] })),
      setGlobalRoots: vi.fn(async (r: unknown) => r),
      agentPaths: vi.fn(async () => ({ claude: null, opencode: null })),
      setAgentPaths: vi.fn(async (p: unknown) => p),
      sessionIdleMinutes: vi.fn(async () => 10),
      setSessionIdleMinutes: vi.fn(async (n: number) => n),
      terminalShell: vi.fn(async () => ({ path: null, resolved: '/bin/bash' })),
      setTerminalShell: vi.fn(async (p: string | null) => ({ path: p, resolved: p ?? '/bin/bash' })),
      wslClaudePath: vi.fn(async () => null),
      setWslClaudePath: vi.fn(async (p: string | null) => p),
      wslGlobalRoots: vi.fn(async () => ['~/.claude/skills']),
      setWslGlobalRoots: vi.fn(async (r: string[]) => r)
    },
    wsl: {
      listDistros: vi.fn(async () => ({ supported: false, distros: [], reason: 'WSL은 Windows에서만 쓸 수 있습니다' }))
    },
    assets: {
      list: vi.fn(async (q: { repoId?: string | null }) => {
        assetQueries.push(q.repoId ?? null)
        return assets
      }),
      createAuthored: vi.fn(),
      updateIfUnchanged: vi.fn(),
      remove: vi.fn(),
      rescan: vi.fn(async () => [])
    },
    commands: {
      list: vi.fn().mockResolvedValue({ commands: [], error: null }),
      refresh: vi.fn().mockResolvedValue({ commands: [], error: null })
    },
    runs: {
      list: vi.fn(async (workspaceId: string) => started.filter((r) => r.workspaceId === workspaceId)),
      start: vi.fn(async () => makeRun({ id: 'started' })),
      cancel: vi.fn(),
      readLog: vi.fn().mockResolvedValue([]),
      queueSnapshot: vi.fn().mockResolvedValue({ running: 0, limit: 3, waiting: 0 }),
      setConcurrencyLimit: vi.fn().mockResolvedValue({ running: 0, limit: 3, waiting: 0 }),
      inbox: vi.fn(async () => inbox),
      inboxCounts: vi.fn(async () => counts()),
      inboxDigests: vi.fn(async (ids: string[]) => ids.map((id) => ({
        conversationId: id, title: '정리된 제목', turns: 1, summarizable: true, summary: null, job: { state: 'idle' as const }
      }))),
      summarize: vi.fn(async () => {}),
      markReviewed: vi.fn(async (runId: string) => {
        // core의 판정은 root run 기준이다(Task 5) — 턴 id가 아니라 conversationIdOf로
        // 걸러야 페이크가 실제 규칙을 흉내낸다. r.id로 걸렀다면 뿌리로 찍어도 항목이
        // 안 사라져 "확인해도 대화가 안 내려간다"는 핵심 결함의 절반이 안 보였다.
        inbox = inbox.filter((r) => conversationIdOf(r) !== runId)
        emitInbox()
      }),
      resume: vi.fn(async () => makeRun({ id: 'resumed' })),
      ...runsOver
    },
    mcp: {
      status: vi.fn(async () => mcpStatus)
    },
    // 홈 (docs/sdlc/home/) — 할 일은 seed가 주고 나머지는 지금 상태에서 만든다. count는 todos.length(core와 같은 규칙).
    home: {
      summary: vi.fn(async (): Promise<HomeSummary> => ({
        running: seed.homeRunning ?? [],
        queued: 0,
        slots: { used: 0, limit: 3 },
        todos: seed.homeTodos ?? [],
        timeline: workspaces.map((w) => ({ workspaceId: w.id, name: w.name, bars: [] })),
        workspaces: workspaces.map((w) => ({
          workspaceId: w.id, name: w.name, open: issues.filter((i) => i.workspaceId === w.id && i.status === 'open').length, doing: 0,
          doneToday: 0, untriaged: issues.filter((i) => i.workspaceId === w.id && i.triagedAt === null).length,
          repos: repos.filter((r) => r.workspaceId === w.id).map((r) => ({
            repoId: r.id, name: r.name, path: r.path, agentEnv: r.agentEnv, open: 0, conversations: 0, state: 'none' as const
          }))
        })),
        doneToday: [],
        setup: { workspace: workspaces.length > 0, repo: repos.length > 0, firstRun: seed.firstRun ?? started.length > 0 },
        delegations: { queued: 0, preparing: 0, running: 0, needsAnswer: 0, review: 0, blocked: 0, notes: [] }
      })),
      count: vi.fn(async () => (seed.homeTodos ?? []).length)
    },
    account: {
      planUsage: vi.fn(async () => null)
    },
    // 이슈 패널·인박스·설정이 맡김을 읽는다 (delegated-issues FR-36·42) — seed가 주는 것을 workspace로 거른다
    delegations: fakeDelegations({
      list: vi.fn(async (workspaceId: string | null) => (seed.delegations ?? []).filter((d) => workspaceId === null || d.workspaceId === workspaceId))
    }),
    // 도크가 기다리는 제안을 읽는다 (agent-proposals FR-25)
    proposals: {
      pending: vi.fn(async () => []),
      accept: vi.fn(),
      decline: vi.fn()
    },
    app: {
      info: vi.fn(async () => ({ version: '0.0.0-test', dataDir: '/data', dbFile: '/data/one-desk.db', logDir: '/data/logs', liveAgentProcesses: 0 })),
      reveal: vi.fn(async () => {}),
      configFiles: vi.fn(async (): Promise<ConfigFile[]> => [
        { key: 'claude-settings', repoId: null, path: '/home/me/.claude/settings.json', exists: true }
      ]),
      openConfigFile: vi.fn(async () => {})
    },
    events: {
      onItemChanged: vi.fn(() => () => {}),
      onRunEvent: vi.fn(() => () => {}),
      onRunUpdate: vi.fn((cb: (run: Run) => void) => {
        runListeners.push(cb)
        return () => { runListeners.splice(runListeners.indexOf(cb), 1) }
      }),
      onQueueUpdate: vi.fn(() => () => {}),
      onInboxUpdate: vi.fn((cb: (next: InboxCounts) => void) => {
        listeners.push(cb)
        return () => {}
      }),
      onMcpStatus: vi.fn(() => () => {}),
      onPlanUsage: vi.fn(() => () => {})
    }
  } as unknown as OneDeskClient
}

/** 코드 칸의 버퍼 스토어와 닫기 가드 — main.tsx와 같은 한 겹이다 (docs/sdlc/code-editor/ FR-20·FR-21) */
function WithCodeBuffers({ children, store = createCodeBufferStore() }: { children: ReactNode; store?: CodeBufferStore }) {
  const guard = createCloseGuard({ saves: createPendingSaves(), buffers: store, close: () => {}, save: vi.fn() })
  return <CodeBufferProvider store={store} guard={guard}>{children}</CodeBufferProvider>
}

function renderApp(client: OneDeskClient, store: RunEventStore = createRunEventStore()) {
  render(
    <ClientProvider client={client}>
      <RunEventProvider store={store}>
        {/* 입력부의 초안은 스토어가 쥔다 (docs/sdlc/conversation-timeline/ spec FR-31) — main.tsx와
            같은 한 겹이다. App은 인박스·설정에 가면 도크를 언마운트하므로 그 왕복을 여기서 탄다. */}
        <DraftProvider store={createDraftStore()}>
          <WithCodeBuffers>
            <App />
          </WithCodeBuffers>
        </DraftProvider>
      </RunEventProvider>
    </ClientProvider>
  )
}

/** 사이드바의 인박스 링크. Dock 탭에도 같은 글자가 들어갈 수 있어 <nav>로 스코프한다. */
function inboxLink(): HTMLElement {
  return within(screen.getByRole('navigation')).getByRole('button', { name: /^인박스\s*[\d!]*$/ })
}

async function openInbox(): Promise<void> {
  await userEvent.click(inboxLink())
}

/** 사이드바에서 ws1을 골라 workspace 화면으로 들어간다. */
async function selectWorkspace(): Promise<void> {
  // 인박스에 볼 것이 있으면 이름 뒤에 배지의 수가 붙는다
  await userEvent.click(await screen.findByRole('button', { name: /^ws1( \d+)?$/ }))
}

/** 카드에는 고른 workspace만 남는다 — 다른 곳은 찾기 목록에서 고른다 (docs/sdlc/sidebar-switcher/ FR-1·3) */
async function switchWorkspace(name: string): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: '워크스페이스 바꾸기' }))
  await userEvent.click(screen.getByRole('option', { name }))
}

/** 오른쪽 칸의 탭을 누른다 — 열린 탭이면 닫힌다 */
async function openTab(name: '이슈' | '메모' | '스킬' | '터미널' | '폴더' | '그림판'): Promise<void> {
  await userEvent.click(screen.getByRole('tab', { name }))
}
const tabOf = (panelName: string) => (panelName === '스킬 / 에이전트' ? '스킬' : panelName) as '이슈' | '메모' | '스킬'

// 오른쪽 칸의 열림과 탭은 이 장비에 남는다 — 앞 테스트가 고른 탭이 새면 다음 테스트가 다른 탭에서 시작한다
beforeEach(() => { localStorage.clear() })

describe('App', () => {
  it('repo를 등록하면 실행 패널의 작업 디렉토리에도 바로 반영된다', async () => {
    // RepoStrip과 RunPanel이 각자 독립된 repo 목록 상태를 들고 있으면, RepoStrip에서
    // repo를 추가해도 RunPanel은 그 사실을 몰라 작업 디렉토리 select가 영원히 비고
    // 실행 버튼도 계속 비활성으로 남는다 — e2e에서 실제로 재현된 결함이다.
    render(
      <ClientProvider client={makeClient()}>
        <RunEventProvider store={createRunEventStore()}>
          <DraftProvider store={createDraftStore()}>
            <WithCodeBuffers>
              <App />
            </WithCodeBuffers>
          </DraftProvider>
        </RunEventProvider>
      </ClientProvider>
    )

    await userEvent.click(await screen.findByRole('button', { name: 'ws1' }))

    await userEvent.click(await screen.findByRole('button', { name: 'repo 등록' }))
    await userEvent.type(await screen.findByPlaceholderText('repo 이름'), 'api')
    await userEvent.type(screen.getByPlaceholderText('/절대/경로'), '/tmp/api')
    await userEvent.click(screen.getByRole('button', { name: '추가' }))
    await screen.findByRole('button', { name: 'api 맥락에 담기' })

    // RunPanel의 작업 디렉토리 select가 새 repo를 알아야 한다.
    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/api'))

    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '고쳐줘')
    expect(screen.getByRole('button', { name: '실행' })).toBeEnabled()
  })

  it('상한 변경이 거부되면 오류를 화면에 보여준다', async () => {
    // void로 던져두면 표시기가 그냥 안 움직이고 사용자는 아무것도 못 본다 —
    // 렌더러에는 unhandled rejection만 남는다. 새 UI 없이 기존 배너로 흘려야 한다.
    const client = makeClient({
      setConcurrencyLimit: vi.fn().mockRejectedValue(new Error('상한을 저장하지 못했습니다'))
    })
    render(
      <ClientProvider client={client}>
        <RunEventProvider store={createRunEventStore()}>
          <DraftProvider store={createDraftStore()}>
            <WithCodeBuffers>
              <App />
            </WithCodeBuffers>
          </DraftProvider>
        </RunEventProvider>
      </ClientProvider>
    )

    await userEvent.click(await screen.findByRole('button', { name: 'ws1' }))
    await userEvent.click(await screen.findByRole('button', { name: /실행 슬롯/ }))
    const input = screen.getByLabelText('동시 실행 상한')
    await userEvent.clear(input)
    await userEvent.type(input, '5{Enter}')

    expect(await screen.findByRole('alert')).toHaveTextContent('상한을 저장하지 못했습니다')
  })

  it('사이드바 배지로 미처리 건수를 알리고, 인박스에서 "확인함"을 누르면 사라진다', async () => {
    const client = makeClient({}, {
      inbox: [
        makeRun({ id: 'r-1', userPrompt: '첫 결과' }),
        makeRun({ id: 'r-2', userPrompt: '둘째 결과' })
      ]
    })
    renderApp(client)

    await waitFor(() => expect(inboxLink()).toHaveTextContent('2'))
    await openInbox()
    expect(await screen.findByText('첫 결과')).toBeInTheDocument()

    await userEvent.click(screen.getAllByRole('button', { name: '확인함' })[0]!)

    await waitFor(() => expect(client.runs.markReviewed).toHaveBeenCalledWith('r-1', 'confirmed'))
    // 확인한 run은 목록에서도 배지에서도 빠진다 — 목록은 스냅샷이지 진실이 아니다.
    await waitFor(() => expect(screen.queryByText('첫 결과')).toBeNull())
    expect(screen.getByText('둘째 결과')).toBeInTheDocument()
    expect(inboxLink()).toHaveTextContent('1')
  })

  it('인박스의 "대화 열기"가 그 대화를 도크에 연다', async () => {
    // 인박스 항목은 대화의 마지막 턴이다 — 도크가 열어야 하는 것은 그 뿌리다.
    const turns = [
      makeRun({ id: 'a2', rootRunId: 'a1', createdAt: 20, userPrompt: '2턴' }),
      makeRun({ id: 'a1', rootRunId: 'a1', createdAt: 10, userPrompt: '첫 지시' })
    ]
    const client = makeClient({ list: async () => turns }, { inbox: [turns[0]!] })
    renderApp(client)

    await userEvent.click(screen.getByRole('button', { name: /인박스/ }))
    await userEvent.click(screen.getByRole('button', { name: '대화 열기' }))

    // 도크가 그 대화를 열었다 — 첫 턴까지 대화록에 보인다. 도크 탭 라벨도 같은
    // 글자(대화 제목)를 담고 있어 대화록 말풍선(.turn-user)으로 스코프한다.
    expect(await screen.findByText('첫 지시', { selector: '.turn-user' })).toBeInTheDocument()
  })

  it('확인함은 마지막 턴이 아니라 대화의 뿌리에 기록한다', async () => {
    // markReviewed를 별도 vi.fn()으로 덮지 않는다 — 기본 페이크가 core처럼
    // conversationIdOf 기준으로 걸러야 "실제로 인박스에서 빠지는지"까지 볼 수 있다.
    const last = makeRun({ id: 'a2', rootRunId: 'a1', userPrompt: '2턴' })
    const client = makeClient({}, { inbox: [last] })
    renderApp(client)

    await userEvent.click(screen.getByRole('button', { name: /인박스/ }))
    expect(await screen.findByText('2턴')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '확인함' }))

    // 'a2'로 찍으면 대화가 인박스에서 내려가지 않는다 — Task 5의 판정은 뿌리 기준이다.
    await waitFor(() => expect(client.runs.markReviewed).toHaveBeenCalledWith('a1', 'confirmed'))
    // 호출 인자만으로는 부족하다 — 그 뿌리로 찍은 결과 대화가 실제로 인박스에서
    // 빠지는지까지 봐야 이 태스크가 고친 결함("확인해도 대화가 안 내려간다")이
    // 닫힌다.
    await waitFor(() => expect(screen.queryByText('2턴')).toBeNull())
  })

  it('"답변 필요" 항목의 "대화 열기"는 그 run의 세션을 이어 실행한다', async () => {
    const client = makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api')],
      inbox: [makeRun({
        id: 'r-ask', needsAnswer: true, userPrompt: '질문한 실행', externalSessionId: 'sess-1'
      })]
    })
    renderApp(client)

    await openInbox()
    await userEvent.click(await screen.findByRole('button', { name: '대화 열기' }))

    await userEvent.type(await screen.findByPlaceholderText(/무엇을 시킬지/), '이어서 해줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(client.runs.resume).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: 'r-ask',
      userPrompt: '이어서 해줘'
    })))
    expect(client.runs.start).not.toHaveBeenCalled()
  })

  it('"이슈로 만들기"는 이슈를 만들고 그 대화를 뿌리 기준으로 보관한다', async () => {
    // 실패는 대개 나중에 다뤄야 할 일인데, 인박스에서 사라지면 그대로 잊힌다.
    // root와 id가 같은 픽스처로는 makeIssue가 run.id를 넘기든 conversationIdOf(run)을
    // 넘기든 결과가 똑같아 구분이 안 된다 — 일부러 다르게 준다.
    const client = makeClient({}, {
      inbox: [makeRun({
        id: 'f2', rootRunId: 'f1', status: 'failed', userPrompt: '실패한 실행\n둘째 줄', errorMessage: '권한 거부'
      })]
    })
    renderApp(client)

    await openInbox()
    await userEvent.click(await screen.findByRole('button', { name: '이슈로 만들기' }))

    await waitFor(() => expect(client.issues.create).toHaveBeenCalledWith({
      workspaceId: 'w1', title: '실패한 실행', body: '권한 거부'
    }))
    await waitFor(() => expect(client.runs.markReviewed).toHaveBeenCalledWith('f1', 'archived'))
    await waitFor(() => expect(screen.queryByText(/실패한 실행/)).toBeNull())
  })

  it('사이드바에서 만든 workspace를 인박스도 안다', async () => {
    // useWorkspaces 인스턴스가 둘이면 Sidebar에서 만든 workspace를 App 인스턴스가
    // 영영 모른다 — 인박스가 그 run을 "(사라진 workspace)"로 그린 실제 결함이다.
    // useRepos 회귀 테스트와 같은 구조로, 가짜 client가 생성 후 새 목록을 돌려준다.
    const client = makeClient({}, {
      inbox: [makeRun({ id: 'r-new-ws', workspaceId: 'w2', userPrompt: '새 workspace의 실행' })]
    })
    renderApp(client)

    await userEvent.type(await screen.findByPlaceholderText('새 workspace 이름…'), 'ws2{Enter}')
    // 이름 바꾸기·삭제 버튼도 이름에 'ws2'를 담으므로 선택 버튼으로 좁힌다.
    await waitFor(() => {
      const names = [...document.querySelectorAll('.ws')].map((el) => el.textContent)
      expect(names.some((n) => n?.includes('ws2'))).toBe(true)
    })

    await openInbox()
    const item = await screen.findByText('새 workspace의 실행')
    const card = item.closest('.inbox-item')!
    expect(within(card as HTMLElement).getByText('ws2')).toBeInTheDocument()
    expect(within(card as HTMLElement).queryByText('(사라진 workspace)')).toBeNull()
  })

  it('인박스 항목은 그 workspace의 repo 이름까지 보인다 — 고른 workspace가 없어도 App이 workspace마다 읽어 내린다 (inbox-views FR-16)', async () => {
    const client = makeClient({}, {
      workspaces: [workspace, { ...workspace, id: 'w2', name: 'ws2' }],
      repos: [makeRepo('p1', 'api', '/tmp/api', 'w1'), makeRepo('p2', 'cli', '/tmp/cli', 'w2')],
      inbox: [
        makeRun({ id: 'i1', workspaceId: 'w1', cwd: '/tmp/api', userPrompt: '첫째 지시' }),
        makeRun({ id: 'i2', workspaceId: 'w2', cwd: '/tmp/cli', userPrompt: '둘째 지시' })
      ]
    })
    renderApp(client)
    await openInbox()

    const card = async (text: string) => (await screen.findByText(text)).closest('.inbox-item') as HTMLElement
    expect(await within(await card('첫째 지시')).findByText('ws1 · api')).toBeInTheDocument()
    expect(await within(await card('둘째 지시')).findByText('ws2 · cli')).toBeInTheDocument()
  })

  it('인박스 카드가 대화의 정리를 보이고, 요약하기는 대화 id를 맡기며, 실패는 인박스에 뜬다 (inbox-summary)', async () => {
    const client = makeClient({}, { inbox: [makeRun({ id: 'i1', userPrompt: '첫째 지시' })] })
    client.runs.summarize = vi.fn().mockRejectedValue(new Error('요약을 맡기지 못했습니다'))
    renderApp(client)
    await openInbox()
    expect(await screen.findByText('정리된 제목')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'AI 요약' }))
    await userEvent.click(screen.getByRole('button', { name: '요약하기' }))
    expect(client.runs.summarize).toHaveBeenCalledWith(['i1'])
    expect(await screen.findByRole('alert')).toHaveTextContent('요약을 맡기지 못했습니다')
  })

  it('인박스에서 요약 agent를 고르면 앱 설정에 저장하고, 저장이 실패하면 이유를 말하며 저장된 값으로 되돌린다 (inbox-summary FR-17)', async () => {
    const client = makeClient({}, { inbox: [makeRun({ id: 'i1', userPrompt: '첫째 지시' })] })
    renderApp(client)
    await openInbox()
    await userEvent.click(await screen.findByRole('button', { name: 'AI 요약' }))
    const agent = await screen.findByRole('combobox', { name: '요약 agent' })
    expect(agent).toHaveValue('same')

    await userEvent.selectOptions(agent, 'OpenCode')
    expect(client.settings.setSummarySettings).toHaveBeenCalledWith({ agent: 'opencode', claudeModel: 'haiku', opencodeModel: '' })
    expect(agent).toHaveValue('opencode')

    client.settings.setSummarySettings = vi.fn().mockRejectedValue(new Error('설정을 쓰지 못했습니다'))
    await userEvent.selectOptions(agent, 'Claude Code')
    expect(await screen.findByRole('alert')).toHaveTextContent('설정을 쓰지 못했습니다')
    await waitFor(() => expect(screen.getByRole('combobox', { name: '요약 agent' })).toHaveValue('same'))
  })

  it('인박스가 repo를 못 읽으면 그 이유가 인박스에 보인다 — 묶음이 전부 기타로 가는 까닭을 숨기지 않는다 (inbox-views FR-17)', async () => {
    const client = makeClient({}, { inbox: [makeRun({ id: 'i1', userPrompt: '첫째 지시' })] })
    client.repos.list = vi.fn().mockRejectedValue(new Error('디스크 오류'))
    renderApp(client)
    await openInbox()
    expect(await screen.findByRole('alert')).toHaveTextContent('repo 목록을 읽지 못했습니다: 디스크 오류')
  })

  it('인박스 조회에 실패하면 인박스를 열지 않아도 사이드바에서 드러난다', async () => {
    // 배지가 그냥 안 붙으면 "처리할 것이 없다"와 "못 읽었다"가 구별되지 않는다.
    // 3a의 useQueue가 정확히 그 실수를 했다 (설계 §9).
    const client = makeClient({
      inbox: vi.fn().mockRejectedValue(new Error('인박스를 불러오지 못했습니다')),
      inboxCounts: vi.fn().mockRejectedValue(new Error('인박스를 불러오지 못했습니다'))
    })
    renderApp(client)

    expect(await screen.findByTitle(/인박스를 불러오지 못했습니다/)).toBeInTheDocument()
    expect(inboxLink()).toHaveTextContent('!')
  })

  it('인박스 조회 실패는 인박스 화면에도 배너로 뜬다', async () => {
    const client = makeClient({
      inbox: vi.fn().mockRejectedValue(new Error('인박스를 불러오지 못했습니다')),
      inboxCounts: vi.fn().mockRejectedValue(new Error('인박스를 불러오지 못했습니다'))
    })
    renderApp(client)

    await openInbox()
    expect(await screen.findByRole('alert')).toHaveTextContent('인박스를 불러오지 못했습니다')
  })

  it('"관련 이슈 닫기"는 이슈만 닫고 run은 인박스에 남긴다', async () => {
    // 설계 §5의 reviewedKind 표에 이 행동이 없고, 같은 절이 "이슈가 여럿이면 각각
    // 보인다"고 적었다. run까지 확인 처리하면 첫 이슈를 닫는 순간 항목이 사라져
    // 나머지 이슈를 닫을 수 없다.
    const client = makeClient({}, {
      // 가짜 저장소가 실제처럼 상태를 들고 있으므로, 닫을 이슈가 실제로 있어야 한다.
      issues: [makeIssue({ id: 'i1' }), makeIssue({ id: 'i2' })],
      inbox: [makeRun({
        id: 'r-done', userPrompt: '두 이슈 붙은 실행',
        contextItems: [
          { type: 'issue', id: 'i1', label: '이슈 1' },
          { type: 'issue', id: 'i2', label: '이슈 2' }
        ]
      })]
    })
    renderApp(client)

    await openInbox()
    const buttons = await screen.findAllByRole('button', { name: '관련 이슈 닫기' })
    await userEvent.click(buttons[0]!)

    await waitFor(() => expect(client.issues.update).toHaveBeenCalledWith({ id: 'i1', status: 'done' }))
    expect(client.runs.markReviewed).not.toHaveBeenCalled()
    // 두 번째 이슈를 닫으려면 항목이 그대로 있어야 한다.
    expect(screen.getByText('두 이슈 붙은 실행')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '관련 이슈 닫기' })).toHaveLength(2)
  })

  it('인박스의 "대화 열기"가 그 run의 로그를 연다', async () => {
    // 화면이 인박스에서 workspace로 바뀌면 Dock이 다시 마운트되며 내부 view가
    // 'new'로 돌아간다 — 지정하지 않으면 사용자는 새 대화 탭만 보게 된다.
    const failed = makeRun({
      id: 'r-failed', status: 'failed', userPrompt: '빌드 고쳐줘', errorMessage: '빌드 실패'
    })
    const store = createRunEventStore()
    store.hydrate('r-failed', [{ type: 'text', runId: 'r-failed', seq: 0, at: 0, text: '로그 한 줄' }])
    renderApp(makeClient({}, { repos: [makeRepo('r1', 'api', '/tmp/api')], inbox: [failed] }), store)

    await openInbox()
    await userEvent.click(await screen.findByRole('button', { name: '대화 열기' }))

    // failed는 진행 중이 아니라 대화록의 마지막 턴이 접혀 있다 — 펼쳐야 로그가
    // 보인다(Task 7의 설계). 오류 메시지는 항상 보이므로 먼저 그것으로 도착을 확인한다.
    expect(await screen.findByText('빌드 실패')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '자세히' }))
    expect(await screen.findByText('로그 한 줄')).toBeInTheDocument()
  })

  it('"다시 실행"은 원본이 돌던 작업 디렉토리에서 실행한다', async () => {
    // 프롬프트만 옮기고 cwd를 두면 RunPanel의 cwd가 첫 repo로 초기화돼 있어
    // 두 번째 repo의 run이 첫 번째 repo에서 돈다. 권한 기본값이 edit이면
    // 엉뚱한 저장소가 편집된다.
    const start = vi.fn().mockResolvedValue(makeRun({ id: 'restarted' }))
    const client = makeClient({ start }, {
      repos: [makeRepo('r1', 'api', '/tmp/api'), makeRepo('r2', 'web', '/tmp/web')],
      inbox: [makeRun({
        id: 'r-failed', status: 'failed', cwd: '/tmp/web', userPrompt: '웹 빌드 고쳐줘',
        errorMessage: '빌드 실패', externalSessionId: null
      })]
    })
    renderApp(client)

    await openInbox()
    await userEvent.click(await screen.findByRole('button', { name: '다시 실행' }))

    // 프롬프트 이전은 별도 테스트가 본다 — 여기서는 cwd만 걸리게 지운 뒤 다시 적는다.
    const box = await screen.findByPlaceholderText(/무엇을 시킬지/)
    await userEvent.clear(box)
    await userEvent.type(box, '다시 해줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(start.mock.calls[0]![0].cwd).toBe('/tmp/web')
  })

  it('"다시 실행"이 원본 프롬프트를 실행 패널에 채운다', async () => {
    const client = makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api')],
      inbox: [makeRun({ id: 'r-int', status: 'interrupted', userPrompt: '원래 지시' })]
    })
    renderApp(client)

    await openInbox()
    await userEvent.click(await screen.findByRole('button', { name: '다시 실행' }))

    expect(await screen.findByPlaceholderText(/무엇을 시킬지/)).toHaveValue('원래 지시')
  })

  it('"다시 실행" 뒤에 resume으로 넘어가면 프롬프트가 비어 있다', async () => {
    // 설계 §7 — resume 모드의 프롬프트와 맥락 칩은 비어 있다. 실행하지 않고 돌아오면
    // "다시 실행"이 세운 draft가 남아 이어서 보낼 지시에 섞인다.
    const client = makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api')],
      inbox: [
        makeRun({ id: 'r-int', status: 'interrupted', userPrompt: '원래 지시' }),
        makeRun({ id: 'r-ask', needsAnswer: true, userPrompt: '질문한 실행', externalSessionId: 'sess-1' })
      ]
    })
    renderApp(client)

    await openInbox()
    await userEvent.click(await screen.findByRole('button', { name: '다시 실행' }))
    expect(await screen.findByPlaceholderText(/무엇을 시킬지/)).toHaveValue('원래 지시')

    await userEvent.click(inboxLink())
    // 두 항목 모두 "대화 열기"를 보여준다(중단됨·답변 필요 둘 다 dropped가 아니다) —
    // 이름만으로는 모호해 r-ask 카드로 스코프한다.
    const askItem = (await screen.findByText('질문한 실행')).closest('.inbox-item')!
    await userEvent.click(within(askItem as HTMLElement).getByRole('button', { name: '대화 열기' }))

    expect(await screen.findByPlaceholderText(/무엇을 시킬지/)).toHaveValue('')
  })

  it('쓰던 지시는 인박스에 다녀와도 남는다 — 도크가 언마운트되는 길을 탄다', async () => {
    // 초안은 main.tsx의 스토어가 쥔다 (docs/sdlc/conversation-timeline/ spec FR-31). App은
    // workspace 화면일 때만 도크를 그리므로 인박스에 가면 입력부까지 통째로 사라진다 — 입력부의
    // state였다면 여기서 지워진다.
    renderApp(makeClient({}, { repos: [makeRepo('r1', 'api', '/tmp/api')] }))
    await selectWorkspace()
    await userEvent.type(await screen.findByPlaceholderText(/무엇을 시킬지/), '아직 안 보낸 지시')

    await openInbox()
    expect(screen.queryByPlaceholderText(/무엇을 시킬지/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /^ws1( \d+)?$/ }))
    expect(await screen.findByPlaceholderText(/무엇을 시킬지/)).toHaveValue('아직 안 보낸 지시')
  })

  it('"대화 열기"는 한 번만 연다 — 다른 화면에 갔다 오면 그 대화로 되돌아가지 않는다', async () => {
    // `docs/sdlc/conversation-fixes/` spec FR-22. focusConversationId는 "이 대화를 열어라"는
    // 일회성 지시다. 소비한 뒤에도 남아 있으면 Dock이 다시 마운트될 때마다(설정에 갔다
    // 오기, 다른 workspace 고르기) 그 대화가 되살아난다 — 다른 workspace의 대화를
    // 가리킨 채로 입력부가 열릴 수도 있다.
    const a = makeRun({ id: 'a-done', userPrompt: 'A 대화 시작' })
    const client = makeClient({}, { repos: [makeRepo('r1', 'api', '/tmp/api')], inbox: [a] })
    renderApp(client)

    await openInbox()
    await userEvent.click(await screen.findByRole('button', { name: '대화 열기' }))
    expect(await screen.findByText('A 대화 시작', { selector: '.turn-user' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await screen.findByRole('heading', { name: '설정' })
    // 인박스에 항목이 있어 workspace 줄에 배지가 붙는다("ws1 1") — 앞부분으로 잡는다.
    await userEvent.click(screen.getByRole('button', { name: /^ws1( \d+)?$/ }))

    // 다시 마운트된 Dock은 기본대로 새 대화를 연다.
    expect(await screen.findByText('지시를 입력하면 대화가 시작됩니다')).toBeInTheDocument()
    expect(screen.queryByText('A 대화 시작', { selector: '.turn-user' })).toBeNull()
  })

  it('"다시 실행"은 이미 열어 둔 다른 대화가 아니라 새 대화 탭을 연다', async () => {
    // restart의 setFocusConversationId(null)이 지키는 계약이다. 먼저 대화 A를
    // "대화 열기"로 열어 focusConversationId가 A의 뿌리로 세워진 채로 인박스에
    // 돌아가면, 그 값이 남은 채로 B를 "다시 실행"했을 때 그 줄이 없으면 Dock이
    // 마운트 첫 렌더부터 다시 A를 연다 — RunPanel의 draftPrompt effect가
    // !conversation일 때만 반영하므로(설계 §7), A가 열리면 B의 draft는 조용히
    // 사라진다.
    const a = makeRun({ id: 'a-done', userPrompt: 'A 대화 시작' })
    const b = makeRun({ id: 'b-int', status: 'interrupted', userPrompt: 'B 원본 지시' })
    const client = makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api')],
      inbox: [a, b]
    })
    renderApp(client)

    await openInbox()
    const aItem = (await screen.findByText('A 대화 시작')).closest('.inbox-item')!
    await userEvent.click(within(aItem as HTMLElement).getByRole('button', { name: '대화 열기' }))
    // A가 실제로 열렸는지 먼저 확인한다.
    expect(await screen.findByText('A 대화 시작', { selector: '.turn-user' })).toBeInTheDocument()

    await userEvent.click(inboxLink())
    // done 카테고리인 A는 다시 실행을 보여주지 않는다 — B만 보여주므로 모호하지 않다.
    await userEvent.click(await screen.findByRole('button', { name: '다시 실행' }))

    // B의 원본 프롬프트가 새 대화의 입력창에 채워져야 한다. leftover
    // focusConversationId 때문에 A로 되돌아간 것이라면 대화가 있는 상태라
    // draftPrompt effect가 값을 반영하지 않아 입력창이 비어 있다.
    expect(await screen.findByPlaceholderText(/무엇을 시킬지/)).toHaveValue('B 원본 지시')
  })
})

describe('패널 확장', () => {
  it.each([
    ['이슈', '토큰 만료'],
    ['메모', '배포 메모'],
    ['스킬 / 에이전트', '알파 스킬']
  ])('%s의 목록으로 단추로 상세를 닫고 다시 열 수 있다', async (panelName, title) => {
    renderApp(makeClient({}, {
      issues: [makeIssue({ title: '토큰 만료' })],
      memos: [makeMemo({ title: '배포 메모' })],
      assets: [{
        id: 'a1', workspaceId: 'w1', kind: 'skill', source: 'authored',
        name: '알파 스킬', description: null, repoId: null, filePath: null,
        content: '스킬 본문', lastSeenAt: null, createdAt: 0, updatedAt: 0
      }]
    }))
    await selectWorkspace()
    if (panelName !== '이슈') await openTab(tabOf(panelName))
    const panel = screen.getByRole('region', { name: panelName })
    expect(within(panel).queryByRole('button', { name: '목록으로' })).not.toBeInTheDocument()

    await userEvent.click(await within(panel).findByRole('button', { name: title }))
    // 상세가 섰는가 — 본문이 있으면 읽기로 시작하므로(item-windows FR-21) 편집칸이 아니라 보기 전환으로 본다.
    expect(within(panel).getByRole('group', { name: '보기 방식' })).toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: '목록으로' }))

    await waitFor(() => expect(panel).not.toHaveClass('panel-expanded'))
    expect(within(panel).queryByRole('group', { name: '보기 방식' })).not.toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: '목록으로' })).not.toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: title }))
    expect(within(panel).getByRole('group', { name: '보기 방식' })).toBeInTheDocument()
  })

  it('이슈를 클릭하면 그 패널이 확장되고 상세가 뜬다', async () => {
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()

    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))

    expect(screen.getByRole('region', { name: '이슈' })).toHaveClass('panel-expanded')
    // App이 openId를 IssuePanel에 내려보내는지도 확인한다 — expanded만 확인하면
    // App.tsx가 <IssuePanel openId={…}> 한 줄을 빠뜨려도 이 테스트가 여전히
    // 초록이다. 클릭한 항목이 열린 상태(item-open)로 보이는지까지 봐야 한다.
    expect(screen.getByRole('button', { name: '토큰 만료', hidden: true })).toHaveClass('item-open')
  })

  it('탭마다 열린 항목을 따로 기억한다 — 다른 탭에 다녀와도 그대로 열려 있다 (docs/sdlc/right-tabs/ FR-8)', async () => {
    renderApp(makeClient({}, {
      issues: [makeIssue({ id: 'i1', title: '토큰 만료' })],
      memos: [makeMemo({ id: 'm1', title: '배포 메모' })]
    }))
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    await openTab('메모')
    await userEvent.click(await screen.findByRole('button', { name: '배포 메모' }))
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('배포 메모')

    await openTab('이슈')
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue('토큰 만료')
  })

  it('Esc는 보이는 탭의 항목만 닫는다 — 숨은 상세를 건드리지 않고 칸도 닫지 않는다 (docs/sdlc/right-tabs/ FR-23)', async () => {
    renderApp(makeClient({}, {
      issues: [makeIssue({ id: 'i1', title: '토큰 만료' })],
      memos: [makeMemo({ id: 'm1', title: '배포 메모' })]
    }))
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    await openTab('메모')
    await userEvent.keyboard('{Escape}')
    expect(screen.getByRole('tab', { name: '메모' })).toHaveAttribute('aria-selected', 'true')
    await openTab('이슈')
    expect(screen.getByLabelText('제목')).toHaveValue('토큰 만료')

    await openTab('이슈')
    await userEvent.keyboard('{Escape}')
    await openTab('이슈')
    expect(screen.getByLabelText('제목')).toHaveValue('토큰 만료')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByLabelText('제목')).toBeNull())
  })


  it.each([
    ['이슈', '제목'],
    ['메모', '제목'],
    ['스킬 / 에이전트', '이름']
  ])('%s의 `목록으로`에서 난 충돌은 배너로 남고 닫히지 않는다 — 다른 탭을 보면 탭이 말한다 (docs/sdlc/right-tabs/ FR-9·10)', async (panelName, field) => {
    const skill = {
        id: 'a1', workspaceId: 'w1', kind: 'skill' as const, source: 'authored' as const,
        name: '알파 스킬', description: null, repoId: null, filePath: null,
        content: '스킬 본문', lastSeenAt: null, createdAt: 0, updatedAt: 0
      }
    const client = makeClient({}, { issues: [makeIssue({ title: '보던 것' })], memos: [makeMemo({ title: '보던 것' })], assets: [{ ...skill, name: '보던 것' }] })
    client.issues.updateIfUnchanged = vi.fn(async () => ({ ok: false as const, current: makeIssue({ updatedAt: 300 }) }))
    client.memos.updateIfUnchanged = vi.fn(async () => ({ ok: false as const, current: makeMemo({ updatedAt: 300 }) }))
    client.assets.updateIfUnchanged = vi.fn(async () => ({ ok: false as const, current: { ...skill, updatedAt: 300 } }))
    renderApp(client)
    await selectWorkspace()
    if (panelName !== '이슈') await openTab(tabOf(panelName))
    const panel = screen.getByRole('region', { name: panelName })
    await userEvent.click(await within(panel).findByRole('button', { name: '보던 것' }))
    await userEvent.type(within(panel).getByLabelText(field), '!')
    await userEvent.click(within(panel).getByRole('button', { name: '목록으로' }))

    expect(await within(panel).findByText(/그 사이 바뀌었습니다/)).toBeInTheDocument()
    expect(panel).toHaveClass('panel-expanded')

    await openTab('폴더')
    expect(screen.getByRole('tab', { name: tabOf(panelName) }).getAttribute('aria-description')).toContain('저장하지 못한 것이 있습니다')
  })

  it.each([
    ['이슈', '토큰 만료'],
    ['메모', '배포 메모'],
    ['스킬 / 에이전트', '알파 스킬']
  ])('%s 상세를 닫으면 포커스가 보던 줄로 돌아간다 (docs/sdlc/right-tabs/ FR-7)', async (panelName, title) => {
    renderApp(makeClient({}, {
      issues: [makeIssue({ title: '토큰 만료' })],
      memos: [makeMemo({ title: '배포 메모' })],
      assets: [{
        id: 'a1', workspaceId: 'w1', kind: 'skill', source: 'authored',
        name: '알파 스킬', description: null, repoId: null, filePath: null,
        content: '스킬 본문', lastSeenAt: null, createdAt: 0, updatedAt: 0
      }]
    }))
    await selectWorkspace()
    if (panelName !== '이슈') await openTab(tabOf(panelName))
    const panel = screen.getByRole('region', { name: panelName })
    await userEvent.click(await within(panel).findByRole('button', { name: title }))
    await userEvent.click(within(panel).getByRole('button', { name: '목록으로' }))
    await waitFor(() => expect(within(panel).getByRole('button', { name: title })).toHaveFocus())
  })

  it('같은 항목을 다시 클릭하면 접힌다', async () => {
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()

    const title = await screen.findByRole('button', { name: '토큰 만료' })
    await userEvent.click(title)
    await userEvent.click(title)

    expect(screen.getByRole('region', { name: '이슈' })).not.toHaveClass('panel-expanded')
  })

  it('Esc로 접는다', async () => {
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()

    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    await userEvent.keyboard('{Escape}')

    expect(screen.getByRole('region', { name: '이슈' })).not.toHaveClass('panel-expanded')
  })

  it('workspace를 바꾸면 열린 항목이 접힌다', async () => {
    // App.tsx의 goToWorkspace가 열린 항목을 비우는 한 줄이 지키는 계약이다.
    // 다른 workspace로 넘어가면서 이전 workspace의 항목을 열어둔 채로 두면 안 된다.
    const ws2: Workspace = { ...workspace, id: 'w2', name: 'ws2' }
    renderApp(makeClient({}, {
      workspaces: [workspace, ws2],
      issues: [makeIssue({ id: 'i1', title: '토큰 만료' })]
    }))
    await selectWorkspace()

    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    expect(screen.getByRole('region', { name: '이슈' })).toHaveClass('panel-expanded')

    await switchWorkspace('ws2')

    expect(screen.getByRole('region', { name: '이슈' })).not.toHaveClass('panel-expanded')
  })

  it('항목 클릭은 맥락에 담지 않는다', async () => {
    // 본문이 생기면 "열어본다"가 주된 행동이 된다. 담기는 별도 토글로 옮겼다.
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()

    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))

    expect(screen.queryByRole('button', { name: /토큰 만료 맥락에서 빼기/ })).toBeNull()
  })

  it('담기 토글이 맥락 칩을 만든다', async () => {
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()

    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료 맥락에 담기' }))

    expect(screen.getByRole('button', { name: /토큰 만료 맥락에서 빼기/ })).toBeInTheDocument()
  })

  it('메모 항목 클릭은 맥락에 담지 않는다', async () => {
    // IssuePanel 쪽 짝과 같은 약속이다 (설계 §5). 메모 쪽은 배선이 통째로 무방비였다 —
    // App.tsx가 MemoPanel에 내려보내는 onToggleContext 한 줄을 지워도 356개가 초록이었다.
    renderApp(makeClient({}, { memos: [makeMemo({ id: 'm1', title: '배포 메모' })] }))
    await selectWorkspace()
    await openTab('메모')

    await userEvent.click(await screen.findByRole('button', { name: '배포 메모' }))

    expect(screen.queryByRole('button', { name: /배포 메모 맥락에서 빼기/ })).toBeNull()
  })

  it('메모의 담기 토글이 맥락 칩을 만든다', async () => {
    renderApp(makeClient({}, { memos: [makeMemo({ id: 'm1', title: '배포 메모' })] }))
    await selectWorkspace()
    await openTab('메모')

    await userEvent.click(await screen.findByRole('button', { name: '배포 메모 맥락에 담기' }))

    expect(screen.getByRole('button', { name: /배포 메모 맥락에서 빼기/ })).toBeInTheDocument()
  })

  it('담은 이슈에는 담김 표시가 남는다', async () => {
    // 변이표 10. 표시가 제목에서 ＋ 토글로 옮겨간 뒤로 아무 테스트도 보고 있지 않았다.
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()

    const pick = await screen.findByRole('button', { name: '토큰 만료 맥락에 담기' })
    expect(pick).not.toHaveClass('item-picked')
    expect(pick).toHaveAttribute('aria-pressed', 'false')

    await userEvent.click(pick)

    expect(pick).toHaveClass('item-picked')
    expect(pick).toHaveAttribute('aria-pressed', 'true')
  })

  it('담은 메모에는 담김 표시가 남는다', async () => {
    // 변이표 10의 메모 쪽 짝 (설계 §10의 24행 — memo 대칭).
    renderApp(makeClient({}, { memos: [makeMemo({ id: 'm1', title: '배포 메모' })] }))
    await selectWorkspace()
    await openTab('메모')

    const pick = await screen.findByRole('button', { name: '배포 메모 맥락에 담기' })
    expect(pick).not.toHaveClass('item-picked')
    expect(pick).toHaveAttribute('aria-pressed', 'false')

    await userEvent.click(pick)

    expect(pick).toHaveClass('item-picked')
    expect(pick).toHaveAttribute('aria-pressed', 'true')
  })

  it('목록의 상태는 읽기 전용 배지다', async () => {
    // 상태 편집은 상세로 옮겼다 (설계 §9). 목록에 쓰기 버튼이 다시 생기면 그 쓰기가
    // 잠기지 않은 update를 타고 열려 있는 상세의 기대값을 낡게 만든다 — 아래
    // "유령 충돌" 테스트가 막는 결함의 입구다.
    // 배지는 한국어 표(`renderer/issueStatus.ts`)이고 `열림`은 그리지 않는다 — 기본 상태에 배지를 달면 목록 전체가 같은 말을 반복한다.
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료', status: 'doing' }), makeIssue({ id: 'i2', title: '열린 것' })] }))
    await selectWorkspace()
    await screen.findByRole('button', { name: '토큰 만료' })

    expect(screen.queryByRole('button', { name: /진행 중/ })).toBeNull()
    expect(screen.getByText('진행 중')).toHaveClass('status')
    expect(screen.queryByText('열림')).not.toBeInTheDocument()
    expect(screen.queryByText('open')).not.toBeInTheDocument()
  })

  it('상세에서 상태를 바꾼 뒤 본문을 쳐도 유령 충돌이 나지 않는다', async () => {
    // 목록의 상태 버튼이 잠기지 않은 update로 쓰던 시절의 결함(이 브랜치의 Critical):
    // 상태 클릭이 updatedAt을 올려 열려 있는 상세의 기대값만 낡게 만들고, 600ms 뒤
    // 자동 저장이 사용자 자신의 클릭을 agent의 편집으로 착각해 "그 사이 바뀌었습니다"를
    // 띄웠다. 거기서 다시 불러오기를 누르면 그때까지 친 것이 통째로 사라진다.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = makeClient({}, {
      issues: [makeIssue({ id: 'i1', title: '토큰 만료', updatedAt: 100 })]
    })
    renderApp(client)
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))

    await userEvent.selectOptions(screen.getByLabelText('상태'), 'doing')
    await userEvent.type(screen.getByLabelText('본문'), '재현 절차')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })

    // 배너든 오류든 알림이 하나라도 뜨면 실패다 — 무엇이 떴는지 메시지에 남게 본다.
    expect(screen.queryAllByRole('alert').map((el) => el.textContent)).toEqual([])
    // 두 쓰기가 모두 남아 있어야 한다. 상태만 쓰이고 본문이 거부됐으면 결함 그대로다.
    const [saved] = await client.issues.list({ workspaceId: 'w1' })
    expect(saved).toMatchObject({ status: 'doing', body: '재현 절차' })
    vi.useRealTimers()
  })

  it('Esc로 접다가 난 충돌은 배너로 남고 패널이 접히지 않는다', async () => {
    // 언마운트 flush에 맡기면 setConflict가 이미 사라진 상세에 떨어져 React가 조용히
    // 버린다 — 배너도 오류도 없이, flush가 이미 소비한 텍스트만 사라진다 (설계 §7).
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = makeClient({}, {
      issues: [makeIssue({ id: 'i1', title: '토큰 만료', updatedAt: 100 })]
    })
    renderApp(client)
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    await userEvent.type(screen.getByLabelText('본문'), '사람이 친 것')

    // agent가 MCP로 같은 이슈를 고친 상황. agent는 잠기지 않은 update를 쓴다 (설계 §6).
    await act(async () => { await client.issues.update({ id: 'i1', body: 'agent가 쓴 것' }) })
    fireEvent.keyDown(screen.getByLabelText('본문'), { key: 'Escape' })

    expect(await screen.findByText(/그 사이 바뀌었습니다/)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '이슈' })).toHaveClass('panel-expanded')
    vi.useRealTimers()
  })

  it('메모도 Esc로 접다가 난 충돌은 배너로 남고 패널이 접히지 않는다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = makeClient({}, {
      memos: [makeMemo({ id: 'm1', title: '배포 메모', updatedAt: 100 })]
    })
    renderApp(client)
    await selectWorkspace()
    await openTab('메모')
    await userEvent.click(await screen.findByRole('button', { name: '배포 메모' }))
    await userEvent.type(screen.getByLabelText('본문'), '사람이 친 것')

    await act(async () => { await client.memos.update({ id: 'm1', body: 'agent가 쓴 것' }) })
    fireEvent.keyDown(screen.getByLabelText('본문'), { key: 'Escape' })

    expect(await screen.findByText(/그 사이 바뀌었습니다/)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '메모' })).toHaveClass('panel-expanded')
    vi.useRealTimers()
  })

  it('다른 이슈로 옮기면 대기 중이던 본문이 원래 이슈에 저장된다', async () => {
    // key가 없으면 React가 상세를 재사용하고, 정리 시점의 저장 콜백은 이미 새
    // 이슈를 붙잡고 있어 옛 내용이 엉뚱한 이슈에 저장된다.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = makeClient({}, {
      issues: [
        makeIssue({ id: 'i1', title: '첫째', updatedAt: 100 }),
        makeIssue({ id: 'i2', title: '둘째', updatedAt: 100 })
      ]
    })
    renderApp(client)
    await selectWorkspace()

    await userEvent.click(await screen.findByRole('button', { name: '첫째' }))
    await userEvent.type(screen.getByLabelText('본문'), '첫째의 메모')
    // userEvent.click은 실제 브라우저처럼 이전 포커스(본문)에 자연스러운 blur를
    // 먼저 흘려보낸다 — IssueDetail의 onBlur가 그 blur만으로 디바운스를 흘려보내
    // key 유무와 무관하게 저장이 성공해 버려 이 테스트가 무력화된다(실측 확인:
    // key를 지워도 초록이었다). fireEvent.click은 포커스 이동/blur를 흉내내지
    // 않으므로, 오직 key가 만드는 재마운트-정리 경로만으로 저장이 일어나는지를 본다.
    fireEvent.click(screen.getByRole('button', { name: '둘째', hidden: true }))

    // 버퍼가 새다면 화면에도 드러난다 — key가 없으면 컴포넌트가 재사용되어 '첫째'의
    // 본문 상태가 그대로 남는다. 이 확인은 타이머나 blur와 무관하게(전환 직후) 바로
    // 참이어야 한다.
    expect(screen.getByLabelText('본문')).toHaveValue('')

    await waitFor(() => expect(client.issues.updateIfUnchanged).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'i1', body: '첫째의 메모' })
    ))
    vi.useRealTimers()
  })

  it('본문 저장이 성공하면 목록을 다시 읽는다', async () => {
    // IssuePanel이 IssueDetail에 내려보내는 onChanged={() => { void refresh() }}
    // 한 줄이 지키는 배선이다 — 비우면(onChanged={() => {}}) 성공한 저장 뒤에도
    // 목록이 낡은 채로 남는다.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] })
    renderApp(client)
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))

    const before = vi.mocked(client.issues.list).mock.calls.length
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })

    expect(vi.mocked(client.issues.list).mock.calls.length).toBeGreaterThan(before)
    vi.useRealTimers()
  })

  it('메모 본문 저장이 성공하면 목록을 다시 읽는다', async () => {
    // MemoPanel이 MemoDetail에 내려보내는 onChanged={() => { void refresh() }}
    // 한 줄이 지키는 배선이다 — 비우면(onChanged={() => {}}) 성공한 저장 뒤에도
    // 목록이 낡은 채로 남는다. IssuePanel의 대칭 테스트와 짝이다.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = makeClient({}, { memos: [makeMemo({ id: 'm1', title: '배포 메모' })] })
    renderApp(client)
    await selectWorkspace()
    await openTab('메모')
    await userEvent.click(await screen.findByRole('button', { name: '배포 메모' }))

    const before = vi.mocked(client.memos.list).mock.calls.length
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })

    expect(vi.mocked(client.memos.list).mock.calls.length).toBeGreaterThan(before)
    vi.useRealTimers()
  })

  it('삭제하면 상세가 접힌다', async () => {
    // IssuePanel의 onDeleted={() => { onOpen(open.id); void refresh() }}에서
    // onOpen(open.id) 한 줄이 지키는 배선이다 — 빠지면 지워진 항목의 상세가 그대로
    // 열린 채 남는다.
    //
    // **이 테스트에서만 remove를 무력화한다.** 가짜 저장소가 실제처럼 행을 지우면
    // 이어지는 refresh가 빈 목록을 물어와 컬랩스 effect(설계 §8, 아래 필터 테스트)가
    // 우연히 대신 닫아준다 — 그러면 배선을 지워도 초록이라 아무것도 검증하지 못한다.
    // 목록을 그대로 둬서 오직 이 명시적 호출만으로 닫히는지를 본다.
    const client = makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] })
    vi.mocked(client.issues.remove).mockImplementation(async () => {})
    renderApp(client)
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    expect(screen.getByRole('region', { name: '이슈' })).toHaveClass('panel-expanded')

    await userEvent.click(screen.getByRole('button', { name: '삭제' }))
    await userEvent.click(screen.getByRole('button', { name: '정말 삭제?' }))

    expect(screen.getByRole('region', { name: '이슈' })).not.toHaveClass('panel-expanded')
  })

  it('메모를 삭제하면 상세가 접힌다', async () => {
    // MemoPanel의 onDeleted={() => { onOpen(open.id); void refresh() }}에서
    // onOpen(open.id) 한 줄이 지키는 배선이다 — 빠지면 지워진 항목의 상세가 그대로
    // 열린 채 남는다. IssuePanel의 대칭 테스트와 짝이고, remove를 무력화하는 이유도
    // 같다(그쪽 주석 참고).
    const client = makeClient({}, { memos: [makeMemo({ id: 'm1', title: '배포 메모' })] })
    vi.mocked(client.memos.remove).mockImplementation(async () => {})
    renderApp(client)
    await selectWorkspace()
    await openTab('메모')
    await userEvent.click(await screen.findByRole('button', { name: '배포 메모' }))
    expect(screen.getByRole('region', { name: '메모' })).toHaveClass('panel-expanded')

    await userEvent.click(screen.getByRole('button', { name: '삭제' }))
    await userEvent.click(screen.getByRole('button', { name: '정말 삭제?' }))

    expect(screen.getByRole('region', { name: '메모' })).not.toHaveClass('panel-expanded')
  })

  it('필터를 바꿔 열린 이슈가 목록에서 빠지면 상세가 접힌다', async () => {
    // Task 3 리뷰가 이월한 자리(설계 §8) — IssuePanel의 컬랩스 effect
    // (`if (openId && !open) onOpen(openId)`)가 지운다. repo 필터가 바뀌어 열려
    //있던 이슈가 새로 읽은 목록에서 사라지면 상세를 접어야, 더 이상 존재하지 않는
    // (또는 걸러진) 항목을 계속 그리지 않는다.
    const client = makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api')],
      issues: [makeIssue({ id: 'i1', title: '토큰 만료' })]
    })
    // 첫 조회(마운트)는 이슈를 보여주고, repo 필터로 바뀐 뒤의 조회는 걸러져 빈
    // 목록을 돌려준다 — 이 fake의 list()는 인자의 repoId를 실제로 걸러내지 않으므로
    // 여기서 순서로 흉내낸다.
    vi.mocked(client.issues.list)
      .mockResolvedValueOnce([makeIssue({ id: 'i1', title: '토큰 만료' })])
      .mockResolvedValue([])
    renderApp(client)
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    expect(screen.getByRole('region', { name: '이슈' })).toHaveClass('panel-expanded')

    // repo 카드 버튼에는 aria-label이 없어 접근성 이름이 이름+경로를 이어붙인 값이
    // 되고, 옆의 "api 맥락에 담기" 버튼과 접두어가 겹친다 — role 쿼리로 모호해지는
    // 것을 피해 DOM으로 직접 집는다.
    const repoCard = document.querySelector('.repo-card')
    if (!repoCard) throw new Error('repo-card 버튼을 찾지 못했습니다')
    fireEvent.click(repoCard)

    await waitFor(() => {
      expect(screen.getByRole('region', { name: '이슈' })).not.toHaveClass('panel-expanded')
    })
  })

  it('사이드바에서 repo를 고르면 새 대화의 작업 디렉토리가 따라간다', async () => {
    // App이 Dock에 넘기는 selectedRepoId 한 줄이 이 연동의 전부다 — 지우면 첫 repo에 머문다.
    const client = makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api'), makeRepo('r2', 'web', '/tmp/web')]
    })
    renderApp(client)
    await selectWorkspace()
    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/api'))

    const webCard = [...document.querySelectorAll('.repo-card')].find((el) => el.textContent?.includes('web'))
    if (!webCard) throw new Error('web repo-card를 찾지 못했습니다')
    fireEvent.click(webCard)

    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/web'))
  })

  it('필터를 바꿔 열린 메모가 목록에서 빠지면 상세가 접힌다', async () => {
    // Task 3 리뷰가 이월한 자리(설계 §8) — MemoPanel의 컬랩스 effect
    // (`if (openId && !open) onOpen(openId)`)가 지운다. repo 필터가 바뀌어 열려
    // 있던 메모가 새로 읽은 목록에서 사라지면 상세를 접어야, 더 이상 존재하지 않는
    // (또는 걸러진) 항목을 계속 그리지 않는다. IssuePanel의 대칭 테스트와 짝이다.
    const client = makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api')],
      memos: [makeMemo({ id: 'm1', title: '배포 메모' })]
    })
    // 첫 조회(마운트)는 메모를 보여주고, repo 필터로 바뀐 뒤의 조회는 걸러져 빈
    // 목록을 돌려준다 — 이 fake의 list()는 인자의 repoId를 실제로 걸러내지 않으므로
    // 여기서 순서로 흉내낸다.
    vi.mocked(client.memos.list)
      .mockResolvedValueOnce([makeMemo({ id: 'm1', title: '배포 메모' })])
      .mockResolvedValue([])
    renderApp(client)
    await selectWorkspace()
    await openTab('메모')
    await userEvent.click(await screen.findByRole('button', { name: '배포 메모' }))
    expect(screen.getByRole('region', { name: '메모' })).toHaveClass('panel-expanded')

    // repo 카드 버튼에는 aria-label이 없어 접근성 이름이 이름+경로를 이어붙인 값이
    // 되고, 옆의 "api 맥락에 담기" 버튼과 접두어가 겹친다 — role 쿼리로 모호해지는
    // 것을 피해 DOM으로 직접 집는다.
    const repoCard = document.querySelector('.repo-card')
    if (!repoCard) throw new Error('repo-card 버튼을 찾지 못했습니다')
    fireEvent.click(repoCard)

    await waitFor(() => {
      expect(screen.getByRole('region', { name: '메모' })).not.toHaveClass('panel-expanded')
    })
  })
})

describe('MCP 상태 배선', () => {
  it('App이 받은 상태를 Sidebar까지 내려보낸다', async () => {
    // App.tsx의 `mcpStatus={mcpStatus}` 한 줄을 지키는 테스트다. 그 줄을 지우면
    // 타입은 막아주지만, 엉뚱한 값(예: 고정된 starting)을 넘기는 변이는 못 막는다.
    // 그래서 기본값과 다른 포트를 준다.
    renderApp(makeClient({}, { mcpStatus: { state: 'listening', port: 61234 } }))
    // 포트는 하단 줄의 글자가 아니라 풍선에 있다 (docs/sdlc/agent-status/ FR-1 개정)
    const row = screen.getByRole('button', { name: '에이전트 현황' })
    await waitFor(() => expect(row).toHaveAttribute('title', expect.stringContaining('MCP :61234')))
  })

  it('구독으로 들어온 상태 변화가 화면에 반영된다', async () => {
    // 읽기만 배선하고 구독을 빠뜨리면 이 테스트가 빨개진다 — 부팅 기동이
    // 창보다 늦게 끝나는 경우가 정확히 이 경로다.
    const push: Array<(s: McpStatus) => void> = []
    const client = makeClient({}, { mcpStatus: { state: 'starting' } })
    client.events.onMcpStatus = vi.fn((cb: (s: McpStatus) => void) => {
      push.push(cb)
      return () => {}
    })
    render(
      <ClientProvider client={client}>
        <RunEventProvider store={createRunEventStore()}>
          <DraftProvider store={createDraftStore()}>
            <WithCodeBuffers>
              <App />
            </WithCodeBuffers>
          </DraftProvider>
        </RunEventProvider>
      </ClientProvider>
    )
    const row = screen.getByRole('button', { name: '에이전트 현황' })
    await waitFor(() => expect(row).toHaveAttribute('title', expect.stringContaining('MCP 시작 중')))

    act(() => { for (const cb of push) cb({ state: 'listening', port: 5555 }) })
    await waitFor(() => expect(row).toHaveAttribute('title', expect.stringContaining('MCP :5555')))
    expect(row).toHaveClass('mcp-status-listening')
  })
})

/** 요금제 사용률 (docs/sdlc/plan-usage/ FR-4) — App의 usePlanUsage → Sidebar 한 줄을 지킨다. */
describe('요금제 사용률 배선', () => {
  const soon = () => Date.now() + 3_600_000
  const usage = (fiveHour: number) => ({
    fiveHour: { utilization: fiveHour, resetsAt: soon() },
    sevenDay: { utilization: 0.02, resetsAt: soon() },
    limited: false,
    observedAt: Date.now()
  })

  it('창보다 먼저 받은 값을 읽어 사이드바에 보인다', async () => {
    const client = makeClient()
    client.account.planUsage = vi.fn(async () => usage(0.33))
    renderApp(client)
    expect(await screen.findByText('요금제 5h 33% · 7d 2%')).toBeInTheDocument()
  })

  it('구독으로 들어온 값이 사이드바에 반영된다', async () => {
    const push: Array<(u: ReturnType<typeof usage>) => void> = []
    const client = makeClient()
    client.events.onPlanUsage = vi.fn((cb: (u: ReturnType<typeof usage>) => void) => {
      push.push(cb)
      return () => {}
    })
    renderApp(client)
    // 앱이 떠 MCP 상태를 읽을 때까지 — 포트는 하단 줄의 풍선에 있다 (docs/sdlc/agent-status/ FR-1 개정)
    await waitFor(() => expect(screen.getByRole('button', { name: '에이전트 현황' })).toHaveAttribute('title', expect.stringContaining('MCP :')))
    expect(screen.queryByText(/요금제/)).toBeNull()

    act(() => { for (const cb of push) cb(usage(0.5)) })
    expect(await screen.findByText('요금제 5h 50% · 7d 2%')).toBeInTheDocument()
  })

  it('늦게 도착한 읽기가 그 사이 push된 새 값을 덮지 않는다', async () => {
    let resolveRead: (u: ReturnType<typeof usage>) => void = () => {}
    const push: Array<(u: ReturnType<typeof usage>) => void> = []
    const client = makeClient()
    client.account.planUsage = vi.fn(() => new Promise<ReturnType<typeof usage>>((r) => { resolveRead = r }))
    client.events.onPlanUsage = vi.fn((cb: (u: ReturnType<typeof usage>) => void) => {
      push.push(cb)
      return () => {}
    })
    renderApp(client)
    // 앱이 떠 MCP 상태를 읽을 때까지 — 포트는 하단 줄의 풍선에 있다 (docs/sdlc/agent-status/ FR-1 개정)
    await waitFor(() => expect(screen.getByRole('button', { name: '에이전트 현황' })).toHaveAttribute('title', expect.stringContaining('MCP :')))
    act(() => { for (const cb of push) cb(usage(0.7)) })
    await act(async () => { resolveRead(usage(0.1)) })
    expect(screen.getByText('요금제 5h 70% · 7d 2%')).toBeInTheDocument()
  })
})

describe('run 완료 시 목록 갱신', () => {
  /**
   * agent가 MCP로 만든 이슈·메모는 이 구독이 없으면 화면에 영영 안 뜬다.
   * 4단계가 "UI 변경 없음"으로 미뤄둔 경계였고, MCP가 실제로 돌기 시작하면서
   * 매번 걸리는 자리가 됐다.
   */
  function pushRun(client: OneDeskClient, run: Run) {
    const calls = (client.events.onRunUpdate as unknown as { mock: { calls: [(r: Run) => void][] } }).mock.calls
    act(() => { for (const [cb] of calls) cb(run) })
  }

  it('run이 끝나면 agent가 만든 이슈가 화면에 나타난다', async () => {
    const client = makeClient({}, { issues: [] })
    renderApp(client)
    await userEvent.click(await screen.findByRole('button', { name: 'ws1' }))
    expect(screen.queryByText('agent가 만든 이슈')).not.toBeInTheDocument()

    // agent가 MCP로 만든 것을 흉내낸다 — 백엔드에는 있는데 화면은 아직 모른다.
    await client.issues.create({ workspaceId: 'w1', title: 'agent가 만든 이슈' })
    pushRun(client, makeRun({ id: 'r-done', endedAt: 5 }))

    expect(await screen.findByText('agent가 만든 이슈')).toBeInTheDocument()
  })

  it('run이 끝나면 agent가 만든 메모도 나타난다', async () => {
    const client = makeClient({}, { memos: [] })
    renderApp(client)
    await userEvent.click(await screen.findByRole('button', { name: 'ws1' }))
    expect(screen.queryByText('agent가 만든 메모')).not.toBeInTheDocument()

    await client.memos.create({ workspaceId: 'w1', title: 'agent가 만든 메모' })
    pushRun(client, makeRun({ id: 'r-done', endedAt: 5 }))

    expect(await screen.findByText('agent가 만든 메모')).toBeInTheDocument()
  })

  it('아직 안 끝난 run으로는 다시 읽지 않는다', async () => {
    const client = makeClient({}, { issues: [] })
    renderApp(client)
    await userEvent.click(await screen.findByRole('button', { name: 'ws1' }))
    await waitFor(() => expect(client.issues.list).toHaveBeenCalled())
    const before = (client.issues.list as ReturnType<typeof vi.fn>).mock.calls.length

    pushRun(client, makeRun({ id: 'r-running', endedAt: null }))

    expect((client.issues.list as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before)
  })

  it('다른 workspace의 run은 무시한다', async () => {
    // MCP 토큰이 workspace 단위라 그쪽 run은 이 목록을 건드릴 수 없다.
    const client = makeClient({}, { issues: [] })
    renderApp(client)
    await userEvent.click(await screen.findByRole('button', { name: 'ws1' }))
    await waitFor(() => expect(client.issues.list).toHaveBeenCalled())
    const before = (client.issues.list as ReturnType<typeof vi.fn>).mock.calls.length

    pushRun(client, makeRun({ id: 'r-other', workspaceId: 'w-other', endedAt: 5 }))

    expect((client.issues.list as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before)
  })

  it('같은 run의 후속 갱신으로는 다시 읽지 않는다', async () => {
    // 끝난 run은 확인함/보관으로 또 RUN_UPDATE를 낸다. 그때마다 읽으면 낭비다.
    const client = makeClient({}, { issues: [] })
    renderApp(client)
    await userEvent.click(await screen.findByRole('button', { name: 'ws1' }))
    await waitFor(() => expect(client.issues.list).toHaveBeenCalled())

    pushRun(client, makeRun({ id: 'r-done', endedAt: 5 }))
    await waitFor(() => expect(client.issues.list).toHaveBeenCalled())
    const after = (client.issues.list as ReturnType<typeof vi.fn>).mock.calls.length

    pushRun(client, makeRun({ id: 'r-done', endedAt: 5, reviewedKind: 'confirmed' }))

    expect((client.issues.list as ReturnType<typeof vi.fn>).mock.calls.length).toBe(after)
  })
})

describe('맥락 담기 토글의 자리와 표시', () => {
  // IssuePanel↔MemoPanel은 의도된 중복 쌍이라 항상 대칭이어야 한다(CLAUDE.md).
  // 한쪽만 고쳐도 통과하지 않도록 둘을 같은 약속으로 묶어 검증한다.

  it('이슈 줄에서 토글이 맨 끝에 온다 — 왼쪽 끝의 체크는 이슈 완료로 읽힌다', async () => {
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()

    const pick = await screen.findByRole('button', { name: '토큰 만료 맥락에 담기' })
    expect(pick.closest('li')!.lastElementChild).toBe(pick)
  })

  it('메모 줄에서도 토글이 맨 끝에 온다', async () => {
    renderApp(makeClient({}, { memos: [makeMemo({ id: 'm1', title: '배포 메모' })] }))
    await selectWorkspace()
    await openTab('메모')

    const pick = await screen.findByRole('button', { name: '배포 메모 맥락에 담기' })
    expect(pick.closest('li')!.lastElementChild).toBe(pick)
  })

  it('이슈를 연 채로 담고 뺀다 — 목록으로 돌아가지 않아도 된다', async () => {
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))

    const pick = await screen.findByRole('button', { name: '대화에 담기' })
    await userEvent.click(pick)
    expect(screen.getByRole('button', { name: '토큰 만료 맥락에서 빼기' })).toBeInTheDocument()
    expect(screen.getByLabelText('제목')).toHaveValue('토큰 만료')

    await userEvent.click(pick)
    expect(screen.queryByRole('button', { name: '토큰 만료 맥락에서 빼기' })).toBeNull()
  })

  it('메모도 연 채로 담고 뺀다', async () => {
    renderApp(makeClient({}, { memos: [makeMemo({ id: 'm1', title: '배포 메모' })] }))
    await selectWorkspace()
    await openTab('메모')
    await userEvent.click(await screen.findByRole('button', { name: '배포 메모' }))

    const pick = await screen.findByRole('button', { name: '대화에 담기' })
    await userEvent.click(pick)
    expect(screen.getByRole('button', { name: '배포 메모 맥락에서 빼기' })).toBeInTheDocument()
    expect(screen.getByLabelText('제목')).toHaveValue('배포 메모')

    await userEvent.click(pick)
    expect(screen.queryByRole('button', { name: '배포 메모 맥락에서 빼기' })).toBeNull()
  })

  it('열지 않은 패널에는 글자를 단 담기 버튼이 없다 — 어느 항목을 담는지 모른다', async () => {
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()
    await screen.findByRole('button', { name: '토큰 만료 맥락에 담기' })

    expect(screen.queryByRole('button', { name: '대화에 담기' })).toBeNull()
  })
})

describe('이슈에서 대화 시작 (docs/sdlc/issue-flow/ FR-3)', () => {
  it('그 이슈의 repo에서 새 대화를 연다 — App이 repo 태그를 넘긴다', async () => {
    renderApp(makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api'), makeRepo('r2', 'web', '/tmp/web')],
      issues: [makeIssue({ id: 'i1', title: '토큰 만료', repoIds: ['r2'] })]
    }))
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))

    await userEvent.click(await screen.findByRole('button', { name: '이 이슈로 대화 시작' }))

    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/web'))
  })
})

describe('담은 이슈의 repo (docs/sdlc/issue-flow/ FR-1·3)', () => {
  const data = {
    repos: [makeRepo('r1', 'api', '/tmp/api'), makeRepo('r2', 'web', '/tmp/web')],
    issues: [makeIssue({ id: 'i1', title: '토큰 만료', repoIds: ['r2'] })]
  }

  it('목록에서 담으면 작업 디렉토리가 그 이슈의 repo로 옮겨 간다', async () => {
    renderApp(makeClient({}, data))
    await selectWorkspace()
    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/api'))

    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료 맥락에 담기' }))

    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/web'))
  })

  it('열린 이슈의 헤더에서 담아도 그 이슈의 repo로 옮겨 간다', async () => {
    renderApp(makeClient({}, data))
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/api'))

    await userEvent.click(await screen.findByRole('button', { name: '대화에 담기' }))

    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/web'))
  })
})

describe('삭제 후 선택 정리', () => {
  // CLAUDE.md: App이 자식에게 내려보내는 prop 한 줄은 그 자체로 되돌릴 수 있는
  // 변이다. 3a·3b가 두 번 다 이 자리에서 샜다 — 아래 둘은 그 배선을 겨눈다.

  it('고른 workspace를 지우면 선택이 풀린다 — 사라진 workspace의 화면이 남으면 안 된다', async () => {
    const client = makeClient({}, {})
    renderApp(client)
    await selectWorkspace()
    expect(screen.queryByText('왼쪽에서 workspace를 선택하세요')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: /삭제$/ }))
    const name = screen.getByRole('textbox', { name: /삭제하려면/ })
    await userEvent.type(name, workspace.name)
    await userEvent.click(screen.getByRole('button', { name: /삭제 확인$/ }))

    expect(await screen.findByText('왼쪽에서 workspace를 선택하세요')).toBeInTheDocument()
  })

  it('고른 repo를 지우면 필터가 풀린다 — 사라진 repo로 걸러진 빈 목록이 남는다', async () => {
    const client = makeClient({}, { repos: [makeRepo('r1', 'api', '/tmp/api')] })
    renderApp(client)
    await selectWorkspace()

    // repo 카드에는 이름 바꾸기·삭제 버튼이 함께 있어 이름이 겹친다 — 카드로 좁힌다.
    await waitFor(() => expect(document.querySelector('.repo-card')).toBeTruthy())
    await userEvent.click(document.querySelector('.repo-card') as HTMLElement)

    await userEvent.click(screen.getByRole('button', { name: 'api 삭제' }))
    await userEvent.click(screen.getByRole('button', { name: /정말/ }))

    // 필터가 풀렸으면 repo 카드가 다시 선택 해제 상태다.
    await waitFor(() => {
      expect(document.querySelector('.repo-card-selected')).toBeNull()
    })
  })
})

describe('App — AssetPanel 배선', () => {
  const skill: Asset = {
    id: 'a1', workspaceId: 'w1', kind: 'skill', source: 'discovered',
    name: '알파 스킬', description: '설명', repoId: 'r1',
    filePath: '/tmp/api/.claude/skills/알파/SKILL.md', content: null,
    lastSeenAt: 1000, createdAt: 0, updatedAt: 0
  }

  it('workspace의 asset이 패널에 뜬다', async () => {
    // App이 workspaceId를 안 내려보내면 패널이 목록을 부르지 못한다.
    renderApp(makeClient({}, { assets: [skill] }))
    await selectWorkspace()
    await openTab('스킬')
    expect(await screen.findByText('알파 스킬')).toBeInTheDocument()
  })

  it('asset을 담으면 실행 패널의 칩이 된다', async () => {
    // App이 onToggleContext를 안 내려보내면 담기가 아무 일도 하지 않는다.
    renderApp(makeClient({}, { assets: [skill] }))
    await selectWorkspace()
    await openTab('스킬')
    await screen.findByText('알파 스킬')

    await userEvent.click(screen.getByRole('button', { name: '알파 스킬 맥락에 담기' }))

    expect(await screen.findByRole('button', { name: '알파 스킬 맥락에서 빼기' })).toBeInTheDocument()
  })
})

describe('App — 설정 화면', () => {
  it('사이드바에서 설정을 누르면 본문이 설정으로 바뀐다', async () => {
    // 모달이 아니라 영역 전환이다 — 인박스와 같은 방식이다.
    renderApp(makeClient())
    await userEvent.click(screen.getByRole('button', { name: '설정' }))

    expect(await screen.findByRole('heading', { name: '설정' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '앱' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByLabelText('Claude Code 글로벌 경로')).toBeInTheDocument()
  })

  it('workspace를 다시 고르면 설정에서 빠져나온다', async () => {
    renderApp(makeClient())
    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await screen.findByRole('heading', { name: '설정' })

    await selectWorkspace()

    expect(screen.queryByRole('heading', { name: '설정' })).not.toBeInTheDocument()
  })

  it('고른 workspace의 실행 기본값을 설정 화면에 내려보낸다', async () => {
    // App이 workspaces·workspaceId를 안 내려보내면 설정 화면은 어느 workspace의
    // 기본값을 고치는지 알 수 없어 안내만 남는다.
    renderApp(makeClient({}, {
      workspaces: [{ ...workspace, defaultModelClaude: 'sonnet', defaultAgentKind: 'opencode' }]
    }))
    await selectWorkspace()
    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await userEvent.click(screen.getByRole('tab', { name: '실행' }))

    expect(await screen.findByLabelText('Claude Code 기본 모델')).toHaveValue('sonnet')
    expect(screen.getByLabelText('기본 agent')).toHaveValue('opencode')
  })

  it('통합 설정에서 고른 workspace에만 저장하고 다른 workspace의 초안을 보관한다', async () => {
    const client = makeClient({}, {
      workspaces: [workspace, { ...workspace, id: 'w2', name: 'ws2', defaultModelClaude: 'haiku' }],
      repos: [makeRepo('r1', 'api', '/tmp/api'), makeRepo('r2', 'web', '/tmp/web', 'w2')]
    })
    renderApp(client)
    await selectWorkspace()
    await userEvent.click(screen.getByRole('button', { name: '설정' }))

    const picker = screen.getByRole('combobox', { name: '워크스페이스' })
    await userEvent.selectOptions(picker, 'w1')
    await userEvent.type(screen.getByLabelText('Claude Code 기본 모델'), 'opus')
    await userEvent.selectOptions(picker, 'w2')
    expect(screen.getByLabelText('Claude Code 기본 모델')).toHaveValue('haiku')
    await userEvent.selectOptions(screen.getByLabelText('기본 권한'), 'read_only')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))
    expect(client.workspaces.updateDefaults).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: 'w2', defaultModelClaude: 'haiku', defaultPermission: 'read_only'
    }))

    await userEvent.click(screen.getByRole('tab', { name: 'repo' }))
    const webPath = await screen.findByLabelText('web 경로')
    expect(webPath).toHaveValue('/tmp/web')
    expect(screen.queryByLabelText('api 경로')).toBeNull()
    await userEvent.clear(webPath)
    await userEvent.type(webPath, '/srv/web')
    await userEvent.click(screen.getByRole('button', { name: 'web 저장' }))
    expect(client.repos.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'r2', path: '/srv/web' }))

    await waitFor(() => expect(picker).toBeEnabled())
    await userEvent.selectOptions(picker, 'w1')
    expect(await screen.findByLabelText('api 경로')).toHaveValue('/tmp/api')
    await userEvent.click(screen.getByRole('tab', { name: '실행' }))
    expect(screen.getByLabelText('Claude Code 기본 모델')).toHaveValue('opus')
    expect(screen.getByLabelText('기본 권한')).toHaveValue('edit')
  })

  it('전역 실행 슬롯 스냅샷을 설정 화면에 내려보낸다', async () => {
    // App이 queue를 안 내려보내면 앱 탭의 상한 칸이 아예 열리지 않는다. 설정 화면이
    // useQueue()를 따로 부르면 도크와 다른 인스턴스를 보게 되므로 prop이어야 한다(FR-7).
    renderApp(makeClient({
      queueSnapshot: vi.fn().mockResolvedValue({ running: 0, limit: 4, waiting: 0 })
    }))
    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await userEvent.click(await screen.findByRole('tab', { name: '앱' }))

    expect(await screen.findByLabelText('동시 실행 상한')).toHaveValue(4)
  })

  it('설정에서 상한을 저장하면 같은 IPC로 보낸다', async () => {
    // onChangeLimit이 안 내려가면 버튼이 아무것도 하지 않는다 — 도크와 같은
    // client.runs.setConcurrencyLimit을 타야 저장 결과가 도크의 표시기에도 돌아온다.
    const setConcurrencyLimit = vi.fn().mockResolvedValue({ running: 0, limit: 6, waiting: 0 })
    renderApp(makeClient({ setConcurrencyLimit }))
    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await userEvent.click(await screen.findByRole('tab', { name: '앱' }))
    const input = await screen.findByLabelText('동시 실행 상한')
    await userEvent.clear(input)
    await userEvent.type(input, '6')
    await userEvent.click(screen.getByRole('button', { name: '상한 저장' }))

    expect(setConcurrencyLimit).toHaveBeenCalledWith(6)
  })

  it('고른 workspace의 repo를 설정 화면의 repo 탭에 내려보낸다', async () => {
    // App이 repos를 안 내려보내면 repo 탭은 "등록된 repo가 없습니다"만 남는다. 설정
    // 화면이 useRepos()를 따로 부르면 RepoStrip과 다른 인스턴스가 된다(App.tsx 주석).
    renderApp(makeClient({}, { repos: [makeRepo('r1', 'api', '/tmp/api')] }))
    await selectWorkspace()
    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await userEvent.click(await screen.findByRole('tab', { name: 'repo' }))

    expect(await screen.findByLabelText('api 경로')).toHaveValue('/tmp/api')
  })

  it('repo 탭에서 저장하면 목록을 다시 읽어 실행 패널의 작업 디렉토리가 새 경로를 본다', async () => {
    // refreshRepos가 안 내려가면 저장은 됐는데 RunPanel의 cwd select는 옛 경로를 든다.
    const client = makeClient({}, { repos: [makeRepo('r1', 'api', '/tmp/api')] })
    renderApp(client)
    await selectWorkspace()
    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await userEvent.click(await screen.findByRole('tab', { name: 'repo' }))
    const path = await screen.findByLabelText('api 경로')
    await userEvent.clear(path)
    await userEvent.type(path, '/srv/api')
    await userEvent.click(screen.getByRole('button', { name: 'api 저장' }))
    await waitFor(() => expect(client.repos.update).toHaveBeenCalledWith(
      { id: 'r1', name: 'api', path: '/srv/api', agentEnv: 'host', description: null, setupCommand: null }))

    // 설정을 나가 실행 패널로 돌아오면 작업 디렉토리 목록이 새 경로다. 알약의 옵션 글자는
    // repo 이름뿐이고 경로는 값·title에 있다 (docs/sdlc/conversation-timeline/ spec FR-27).
    await selectWorkspace()
    await waitFor(() => {
      const option = within(screen.getByLabelText('작업 디렉토리')).getByRole('option', { name: 'api' })
      expect(option).toHaveValue('/srv/api')
      expect(option).toHaveAttribute('title', '/srv/api')
    })
  })

  it('MCP 상태를 설정 화면의 정보 탭에 내려보낸다', async () => {
    // App이 mcpStatus를 안 내려보내면 정보 탭이 사이드바와 다른 말을 한다. 설정 화면이
    // useMcpStatus()를 따로 부르면 인스턴스가 둘이 된다.
    renderApp(makeClient({}, { mcpStatus: { state: 'listening', port: 60123 } }))
    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await userEvent.click(await screen.findByRole('tab', { name: '정보' }))

    expect(await screen.findByRole('list', { name: '앱 정보' })).toHaveTextContent('MCP :60123')
  })

  it('workspace를 고르지 않았으면 실행 기본값 칸을 열지 않는다', async () => {
    // workspaceId를 그대로 내려보내야 이 구분이 생긴다 — 첫 workspace로 슬쩍
    // 떨어뜨리면 고르지도 않은 workspace의 기본값을 고치게 된다.
    renderApp(makeClient())
    await userEvent.click(screen.getByRole('button', { name: '설정' }))

    await userEvent.click(screen.getByRole('tab', { name: '실행' }))
    expect(screen.queryByLabelText('기본 agent')).toBeNull()
  })

  it('설정에서 저장한 기본 권한을 실행 패널이 곧바로 쓴다', async () => {
    // 권한 기본값은 RunPanel이 이미 읽고 있었지만 앱에서 **바꿀 자리가 없었다**.
    // 저장 → 목록 재조회 → 실행 패널까지가 한 줄로 이어져야 기능이 성립한다.
    renderApp(makeClient())
    await selectWorkspace()
    await waitFor(() => expect(screen.getByLabelText('권한')).toHaveValue('edit'))

    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await userEvent.click(screen.getByRole('tab', { name: '실행' }))
    await userEvent.selectOptions(await screen.findByLabelText('기본 권한'), 'read_only')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))
    await waitFor(() => expect(screen.getByLabelText('기본 권한')).toHaveValue('read_only'))

    await selectWorkspace()

    await waitFor(() => expect(screen.getByLabelText('권한')).toHaveValue('read_only'))
  })

  it('설정에서 CLI 경로를 저장하면 그 경로로 상태를 다시 읽는다', async () => {
    // 실행이 "찾을 수 없습니다"로 막혀서 온 사람이 고친 결과를 그 자리에서 본다 (설계 §595).
    renderApp(makeClient())
    await selectWorkspace()
    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await userEvent.click(screen.getByRole('tab', { name: '실행' }))

    const status = await screen.findByLabelText('CLI 상태')
    await waitFor(() => expect(status).toHaveTextContent('찾을 수 없습니다'))

    await userEvent.type(screen.getByLabelText('Claude Code 실행 파일'), '/opt/bin/claude')
    await userEvent.click(screen.getByRole('button', { name: 'CLI 경로 저장' }))

    await waitFor(() => expect(screen.getByLabelText('CLI 상태'))
      .toHaveTextContent('/opt/bin/claude'))
  })

  it('설정에서 저장한 기본 모델을 실행 패널이 곧바로 쓴다', async () => {
    // onWorkspaceSaved(=refreshWorkspaces)가 빠지면 저장은 됐는데 App의 workspaces가
    // 낡은 채로 남아, 실행 패널은 앱을 다시 켤 때까지 옛 값을 쓴다.
    renderApp(makeClient())
    await selectWorkspace()
    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    await userEvent.click(screen.getByRole('tab', { name: '실행' }))

    await userEvent.type(await screen.findByLabelText('Claude Code 기본 모델'), 'opus')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))
    await waitFor(() => expect(screen.getByLabelText('Claude Code 기본 모델')).toHaveValue('opus'))

    await selectWorkspace()

    await waitFor(() => expect(screen.getByRole('button', { name: '모델 고르기' })).toHaveAttribute('data-model', 'opus'))
  })
})

describe('App — asset repo 필터 배선', () => {
  it('고른 repo를 asset 조회에 실어 보낸다', async () => {
    // App이 repoId를 안 내려보내면 패널이 workspace 전체를 묻게 되어
    // 다른 repo의 skill이 섞여 보인다.
    const queries: (string | null)[] = []
    const repo: Repo = {
      id: 'r1', workspaceId: 'w1', name: 'api', path: '/tmp/api',
      description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0
    }
    renderApp(makeClient({}, { repos: [repo], assetQueries: queries }))
    await selectWorkspace()

    // repo 카드다 — 이름과 경로가 함께 접근성 이름이 된다.
    // "api 맥락에 담기" 버튼과 구별해야 한다.
    await userEvent.click(await screen.findByRole('button', { name: 'api repo' }))

    await waitFor(() => expect(queries).toContain('r1'))
  })
})

describe('App — 메모 repo 배선', () => {
  const REPO: Repo = {
    id: 'r1', workspaceId: 'w1', name: 'api', path: '/tmp/api',
    description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0
  }

  it('메모 상세에서 repo를 고를 수 있다', async () => {
    // **새 prop 사슬이다** — App → MemoPanel → MemoDetail. 어느 한 마디를 지워도
    // 이 단언이 빨개져야 한다. CLAUDE.md가 두 단계 연속으로 기록한 새는 자리가
    // 예외 없이 이 모양(App이 자식에게 내려보내는 prop 한 줄)이었다.
    //
    // 이슈 쪽은 App이 이미 repos를 내려보내고 있어 IssuePanel 테스트가 잡는다.
    renderApp(makeClient({}, {
      repos: [REPO], memos: [makeMemo({ id: 'm1', title: '배포 메모' })]
    }))
    await selectWorkspace()
    await openTab('메모')
    await userEvent.click(await screen.findByRole('button', { name: '배포 메모' }))

    // repo 카드("api repo")·담기 버튼("api 맥락에 담기")과 구별되는,
    // 이름만 가진 토글이다. getByRole의 name은 문자열이면 완전 일치라
    // 저 둘에는 걸리지 않는다.
    expect(await screen.findByRole('button', { name: 'api' }))
      .toHaveAttribute('aria-pressed', 'false')
  })

  it('메모의 repo 칩을 누르면 잠긴 경로로 저장한다', async () => {
    const client = makeClient({}, {
      repos: [REPO], memos: [makeMemo({ id: 'm1', title: '배포 메모' })]
    })
    renderApp(client)
    await selectWorkspace()
    await openTab('메모')
    await userEvent.click(await screen.findByRole('button', { name: '배포 메모' }))
    await userEvent.click(await screen.findByRole('button', { name: 'api' }))

    await waitFor(() => expect(client.memos.updateIfUnchanged).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'm1', repoIds: ['r1'] })
    ))
  })
})

describe('정기 실행 배선 (docs/sdlc/scheduled-runs/ FR-26·32)', () => {
  const SCHEDULE: ScheduleView = {
    id: 's1', workspaceId: 'w1', repoId: 'r1', name: '아침 훑기', trigger: { kind: 'weekdays', time: '09:00' },
    timeZone: 'Asia/Seoul', conversationMode: 'new', conversationId: null, agentKind: 'claude-code', model: null, effort: null,
    permission: 'read_only', prompt: '훑어 줘', context: [], enabled: true, disabledReason: null, anchorAt: 1,
    consecutiveFailures: 0, createdAt: 1, updatedAt: 1, nextAt: Date.now() + 3_600_000, repoName: 'api', lastFire: null
  }

  it('사이드바의 정기 실행이 그 화면을 열고 제목 줄이 그것을 말한다', async () => {
    renderApp(makeClient({}, { schedules: [SCHEDULE], repos: [makeRepo('r1', 'api', '/tmp/api')] }))
    await userEvent.click(screen.getByRole('button', { name: '정기 실행' }))
    expect(await screen.findByRole('region', { name: '정기 실행' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '아침 훑기 정기 실행 편집' })).toBeInTheDocument()
    expect(document.title).toBe('정기 실행 — one-desk')
  })

  it('실행 기록의 대화 열기가 그 workspace의 그 대화를 도크에 연다', async () => {
    const run = makeRun({ id: 'conv-s', userPrompt: '정기 실행이 낸 대화' })
    const fire: ScheduleFireView = {
      id: 'f1', scheduleId: 's1', cause: 'manual', slotAt: null, firedAt: Date.now(), outcome: 'started', skipReason: null,
      message: null, runId: run.id, droppedContext: 0, runStatus: 'succeeded', needsAnswer: false, conversationId: run.id
    }
    const client = makeClient({}, {
      schedules: [{ ...SCHEDULE, lastFire: fire }], scheduleFires: [fire], repos: [makeRepo('r1', 'api', '/tmp/api')], inbox: [run]
    })
    renderApp(client)
    await userEvent.click(screen.getByRole('button', { name: '정기 실행' }))
    await userEvent.click(await screen.findByRole('button', { name: '아침 훑기 정기 실행 편집' }))
    const fires = await screen.findByRole('region', { name: '실행 기록' })
    await userEvent.click(await within(fires).findByRole('button', { name: '대화 열기' }))
    expect(screen.queryByRole('region', { name: '정기 실행' })).toBeNull()
    expect(await screen.findByText('정기 실행이 낸 대화', { selector: '.turn-user' })).toBeInTheDocument()
  })
})

describe('기간 리포트 배선 (docs/sdlc/period-report/ FR-19·FR-24·FR-25)', () => {
  it('사이드바의 리포트가 리포트 화면을 열고, 이슈 줄을 누르면 그 workspace에서 그 이슈가 열린다', async () => {
    const client = makeClient({}, { issues: [makeIssue({ id: 'i1', title: '리포트의 이슈' })] })
    renderApp(client)
    await userEvent.click(screen.getByRole('button', { name: '리포트' }))
    const doc = await screen.findByRole('article', { name: '리포트 문서' })
    expect(client.reports.build).toHaveBeenCalledWith(expect.objectContaining({ workspaceIds: ['w1'] }))

    await userEvent.click(within(doc).getByRole('button', { name: /리포트의 이슈/ }))
    expect(screen.queryByRole('region', { name: '리포트' })).toBeNull()
    expect(await screen.findByRole('region', { name: '이슈' })).toHaveClass('panel-expanded')
    expect(screen.getByRole('button', { name: /^ws1( \d+)?$/ })).toHaveClass('ws-selected')
  })

  it('리포트에서 대화를 누르면 그 대화가 도크에 열린다', async () => {
    const run = makeRun({ id: 'conv-1', userPrompt: '리포트의 대화' })
    const client = makeClient({}, { repos: [makeRepo('r1', 'api', '/tmp/api')], inbox: [run] })
    renderApp(client)
    await userEvent.click(screen.getByRole('button', { name: '리포트' }))
    const doc = await screen.findByRole('article', { name: '리포트 문서' })
    await userEvent.click(within(doc).getByRole('button', { name: /리포트의 대화/ }))
    expect(await screen.findByText('리포트의 대화', { selector: '.turn-user' })).toBeInTheDocument()
  })

  it('조건은 이슈를 열러 갔다 돌아와도 남는다', async () => {
    const client = makeClient({}, { issues: [makeIssue({ id: 'i1', title: '리포트의 이슈' })] })
    renderApp(client)
    await userEvent.click(screen.getByRole('button', { name: '리포트' }))
    await screen.findByRole('article', { name: '리포트 문서' })
    await userEvent.click(screen.getByRole('button', { name: '지난 30일' }))
    await userEvent.click(within(screen.getByRole('article', { name: '리포트 문서' })).getByRole('button', { name: /리포트의 이슈/ }))
    await userEvent.click(screen.getByRole('button', { name: '리포트' }))
    expect(await screen.findByRole('button', { name: '지난 30일' })).toHaveAttribute('aria-pressed', 'true')
  })

  // 다듬기는 홈 대화로 간다 (docs/sdlc/home-conversation/ FR-15·FR-15a, 2026-11-03)
  it('리포트 바닥에 홈 도크가 서고, 다듬기는 메모 없이 그 새 대화 칸에 초안을 채운다 — 화면은 리포트에 남고 보내지 않는다', async () => {
    // 홈 대화가 이미 있다 — 도크를 그냥 펼치면 그 대화가 열린다. 다듬기는 새 대화 칸으로 옮겨야 한다(`focusNew`)
    const earlier = makeRun({ id: 'h-old', workspaceId: HOME_ID, cwd: HOME_CWD, permission: 'read_only', userPrompt: '지난 홈 대화' })
    const client = makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api')],
      issues: [makeIssue({ id: 'i1', title: '리포트의 이슈' })],
      inbox: [earlier]
    })
    renderApp(client)
    await userEvent.click(screen.getByRole('button', { name: '리포트' }))
    await screen.findByRole('article', { name: '리포트 문서' })
    expect(await screen.findByText('모든 workspace를 읽습니다')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: '지시' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'agent에게 다듬기' }))

    const prompt = await screen.findByRole('textbox', { name: '지시' })
    await waitFor(() => expect((prompt as HTMLTextAreaElement).value.startsWith(POLISH_PROMPT)).toBe(true))
    expect((prompt as HTMLTextAreaElement).value).toContain('리포트의 이슈')
    expect(screen.getByRole('textbox', { name: '권한' })).toHaveValue('읽기 전용')
    expect(screen.getByRole('article', { name: '리포트 문서' })).toBeInTheDocument()
    expect(client.memos.create).not.toHaveBeenCalled()
    expect(client.runs.start).not.toHaveBeenCalled()
  })

  it('보내지 않은 다듬기 초안은 workspace의 새 대화 칸으로 새지 않는다', async () => {
    renderApp(makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api')],
      issues: [makeIssue({ id: 'i1', title: '리포트의 이슈' })]
    }))
    await userEvent.click(screen.getByRole('button', { name: '리포트' }))
    await screen.findByRole('article', { name: '리포트 문서' })
    await userEvent.click(screen.getByRole('button', { name: 'agent에게 다듬기' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: '지시' })).not.toHaveValue(''))

    await userEvent.click(screen.getByRole('button', { name: 'ws1' }))
    await screen.findByPlaceholderText('새 이슈 (첫 줄이 제목)')
    await userEvent.click(screen.getByRole('button', { name: '새 대화' }))
    expect(screen.getByRole('textbox', { name: '지시' })).toHaveValue('')
  })

  it('홈 대화의 자리를 못 읽으면 다듬기가 잠긴다', async () => {
    const client = makeClient({}, { issues: [makeIssue({ id: 'i1', title: '리포트의 이슈' })] })
    client.workspaces.home = vi.fn(async () => { throw new Error('홈 행이 없다') })
    renderApp(client)
    await userEvent.click(screen.getByRole('button', { name: '리포트' }))
    await screen.findByRole('article', { name: '리포트 문서' })
    expect(screen.getByRole('button', { name: 'agent에게 다듬기' })).toBeDisabled()
  })
})

describe('도크의 repo 거름 배선 (docs/sdlc/dock-repo-sections/ FR-8·11)', () => {
  it('사이드바에서 repo를 고르면 도크가 그 repo의 대화만 보이고, 거름 풀기는 사이드바 선택을 푼다', async () => {
    const client = makeClient({}, {
      repos: [makeRepo('r1', 'api', '/tmp/api'), makeRepo('r2', 'web', '/tmp/web')],
      inbox: [
        makeRun({ id: 'c-api', cwd: '/tmp/api', userPrompt: 'api 대화', createdAt: 2 }),
        makeRun({ id: 'c-web', cwd: '/tmp/web', userPrompt: 'web 대화', createdAt: 1 })
      ]
    })
    renderApp(client)
    // 인박스 배지가 붙어 이름이 "ws1 2"다
    await userEvent.click(await screen.findByRole('button', { name: /^ws1( \d+)?$/ }))
    expect(await screen.findByRole('button', { name: 'api 대화 묶음' })).toBeInTheDocument()

    await userEvent.click(await screen.findByRole('button', { name: 'web repo' }))
    expect(await screen.findByRole('button', { name: 'repo 거름 풀기' })).toBeInTheDocument()
    expect(screen.queryByText('api 대화', { selector: '.dock-conv-title' })).toBeNull()
    expect(screen.getByText('web 대화', { selector: '.dock-conv-title' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'repo 거름 풀기' }))
    expect(screen.getByRole('button', { name: 'web repo' })).not.toHaveClass('repo-card-selected')
    expect(await screen.findByText('api 대화', { selector: '.dock-conv-title' })).toBeInTheDocument()
  })
})

describe('닫기 확인 (docs/sdlc/code-editor/ FR-21)', () => {
  it('저장하지 않은 고침이 있어 닫기가 멈추면 App이 확인을 그리고, 취소하면 내려간다', async () => {
    const buffers = createCodeBufferStore()
    render(
      <ClientProvider client={makeClient()}>
        <RunEventProvider store={createRunEventStore()}>
          <DraftProvider store={createDraftStore()}>
            <WithCodeBuffers store={buffers}>
              <App />
            </WithCodeBuffers>
          </DraftProvider>
        </RunEventProvider>
      </ClientProvider>
    )
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    const ref = { workspaceId: 'w1', repoId: 'r1', path: 'src/a.ts' }
    act(() => {
      buffers.load(ref, { text: 'a\n', hash: 'h', eol: 'lf', bom: false, readOnly: null })
      buffers.edit(ref, 'b\n')
      buffers.requestClose()
    })

    const dialog = await screen.findByRole('alertdialog', { name: '저장하지 않은 파일 1개가 있습니다' })
    expect(within(dialog).getByRole('button', { name: '모두 저장하고 닫기' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '저장하지 않고 닫기' })).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
})

describe('코드 칸의 자리 (docs/sdlc/code-editor/ FR-2, 안 B)', () => {
  // 칸 열림은 이 장비에 남는다 — 다음 테스트로 새면 files가 없는 가짜 클라이언트로 칸이 뜬다
  beforeEach(() => { localStorage.clear() })
  afterEach(() => { localStorage.clear() })

  function withFiles(client: OneDeskClient): OneDeskClient {
    Object.assign(client, {
      files: {
        search: vi.fn().mockResolvedValue({ ok: true, files: [], truncated: false }),
        tree: vi.fn().mockResolvedValue({ ok: true, files: ['src/a.ts'], ignored: [], readOnly: null, truncated: false }),
        open: vi.fn(),
        save: vi.fn(),
        probe: vi.fn(() => new Promise(() => {}))
      }
    })
    return client
  }

  it('폴더 탭의 칸은 도크가 아니라 오른쪽 칸에 서고, 인박스에 다녀와도 다시 선다', async () => {
    renderApp(withFiles(makeClient({}, { repos: [makeRepo('r1', 'api', '/tmp/api')] })))
    await selectWorkspace()

    await openTab('폴더')
    const region = await screen.findByRole('region', { name: '코드 칸' })
    expect(screen.getByRole('tabpanel', { name: '폴더' })).toContainElement(region)
    expect(region.closest('main')).toBeNull()

    // 인박스에는 오른쪽 칸이 없다
    await openInbox()
    expect(screen.queryByRole('region', { name: '코드 칸' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tablist', { name: '오른쪽 칸' })).toBeNull()
    await selectWorkspace()
    expect(await screen.findByRole('region', { name: '코드 칸' })).toBeInTheDocument()
  })

  it('대화록의 코드 칸에서 열기는 이슈를 보고 있어도 폴더 탭을 연다 (docs/sdlc/right-tabs/ FR-16)', async () => {
    const run = makeRun({ id: 'conv-1', cwd: '/tmp/api', userPrompt: '고쳐 줘' })
    const store = createRunEventStore()
    store.push({
      type: 'tool_use', runId: 'conv-1', seq: 0, at: 0, toolUseId: 't1', name: 'Edit', effect: 'write',
      targetPaths: ['/tmp/api/src/a.ts'], input: { file_path: '/tmp/api/src/a.ts', old_string: 'a', new_string: 'b' }
    })
    store.push({ type: 'tool_result', runId: 'conv-1', seq: 1, at: 0, toolUseId: 't1', ok: true, summary: 'ok' })
    const client = withFiles(makeClient({}, { repos: [makeRepo('r1', 'api', '/tmp/api')], inbox: [run] }))
    renderApp(client, store)
    await selectWorkspace()
    await userEvent.click(await screen.findByText('고쳐 줘', { selector: '.dock-conv-title' }))
    await userEvent.click(await screen.findByRole('button', { name: '자세히' }))
    await userEvent.click(await screen.findByRole('button', { name: '코드 칸에서 열기' }))
    expect(screen.getByRole('tab', { name: '폴더' })).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(client.files.open).toHaveBeenCalledWith({ workspaceId: 'w1', repoId: 'r1', path: 'src/a.ts' }))
  })
})

/** 사이드바 최소화 — 제목 줄의 토글 → Sidebar의 `collapsed` 한 줄을 지킨다 */
describe('사이드바 최소화 배선', () => {
  beforeEach(() => { localStorage.clear() })
  afterEach(() => { localStorage.clear() })

  it('제목 줄의 토글이 사이드바를 아이콘 줄로 접고 되돌린다', async () => {
    renderApp(makeClient())
    await screen.findByRole('button', { name: 'ws1' })

    const toggle = screen.getByRole('button', { name: '사이드바 최소화' })
    expect(toggle.closest('.titlebar')).not.toBeNull()
    await userEvent.click(toggle)

    expect(screen.getByRole('navigation')).toHaveClass('sidebar-collapsed')
    expect(screen.queryByRole('button', { name: 'ws1' })).not.toBeInTheDocument()
    // 접혀도 화면 이동은 그대로 닿는다
    expect(inboxLink()).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '사이드바 복원' }))
    expect(screen.getByRole('navigation')).not.toHaveClass('sidebar-collapsed')
    expect(screen.getByRole('button', { name: 'ws1' })).toBeInTheDocument()
  })

  it('대화 목록은 사이드바에 서고, 접으면 대화 칸으로 돌아온다 (docs/sdlc/sidebar-conversations/)', async () => {
    renderApp(makeClient())
    await selectWorkspace()
    const newConversation = () => screen.getByRole('button', { name: '새 대화' })
    expect(screen.getByRole('navigation')).toContainElement(newConversation())
    expect(screen.getByRole('main')).not.toContainElement(newConversation())

    await userEvent.click(screen.getByRole('button', { name: '사이드바 최소화' }))
    expect(screen.getByRole('main')).toContainElement(newConversation())
  })

  it('접은 상태를 이 장비에 기억한다', async () => {
    renderApp(makeClient())
    await userEvent.click(await screen.findByRole('button', { name: '사이드바 최소화' }))
    cleanup()

    renderApp(makeClient())
    expect(await screen.findByRole('button', { name: '사이드바 복원' })).toBeInTheDocument()
    expect(screen.getByRole('navigation')).toHaveClass('sidebar-collapsed')
  })

  describe('좁은 창', () => {
    /** 창 폭 질의만 바꿔 끼운다 — 테마 질의는 늘 라이트다 */
    function stubWindowWidth(narrow: boolean) {
      let matches = narrow
      const listeners = new Set<() => void>()
      vi.stubGlobal('matchMedia', (query: string) => (query.includes('max-width')
        ? { media: query, get matches() { return matches }, addEventListener: (_: string, cb: () => void) => listeners.add(cb), removeEventListener: (_: string, cb: () => void) => listeners.delete(cb) }
        : { media: query, matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
      return (next: boolean) => { matches = next; act(() => { listeners.forEach((cb) => cb()) }) }
    }
    afterEach(() => { vi.unstubAllGlobals() })

    it('창이 좁으면 기억한 값과 상관없이 접힌 채 그리고, 그동안 펼친 것은 기억하지 않는다', async () => {
      stubWindowWidth(true)
      renderApp(makeClient())

      expect(await screen.findByRole('button', { name: '사이드바 복원' })).toBeInTheDocument()
      expect(screen.getByRole('navigation')).toHaveClass('sidebar-collapsed')
      expect(document.querySelector('.app-frame')).toHaveClass('app-narrow')

      await userEvent.click(screen.getByRole('button', { name: '사이드바 복원' }))
      expect(screen.getByRole('navigation')).not.toHaveClass('sidebar-collapsed')
      expect(localStorage.getItem('one-desk.sidebar.collapsed')).toBeNull()
    })

    it('넓어지면 기억한 값으로 돌아가고, 다시 좁아지면 또 접힌다', async () => {
      localStorage.setItem('one-desk.sidebar.collapsed', '1')
      const setNarrow = stubWindowWidth(true)
      renderApp(makeClient())
      await userEvent.click(await screen.findByRole('button', { name: '사이드바 복원' }))
      expect(screen.getByRole('navigation')).not.toHaveClass('sidebar-collapsed')

      setNarrow(false)
      expect(screen.getByRole('navigation')).toHaveClass('sidebar-collapsed')
      expect(document.querySelector('.app-frame')).not.toHaveClass('app-narrow')

      await userEvent.click(screen.getByRole('button', { name: '사이드바 복원' }))
      expect(localStorage.getItem('one-desk.sidebar.collapsed')).toBeNull()

      setNarrow(true)
      expect(screen.getByRole('navigation')).toHaveClass('sidebar-collapsed')
    })
  })
})

// ── docs/sdlc/ux-polish/ ──

describe('전역 단축키 배선 (docs/sdlc/ux-polish/ FR-8)', () => {
  it('Ctrl+I는 새 이슈 입력칸에, Ctrl+M은 새 메모 입력칸에 포커스를 준다', async () => {
    renderApp(makeClient())
    await selectWorkspace()
    await userEvent.keyboard('{Control>}i{/Control}')
    expect(screen.getByPlaceholderText('새 이슈 (첫 줄이 제목)')).toHaveFocus()
    await userEvent.keyboard('{Control>}m{/Control}')
    expect(screen.getByPlaceholderText('새 메모 (첫 줄이 제목)')).toHaveFocus()
  })

  it('열린 상세가 있어도 Ctrl+I는 상세를 닫고 입력칸으로 간다 — 열린 패널의 추가 칸은 숨어 있다', async () => {
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    expect(screen.getByRole('region', { name: '이슈' })).toHaveClass('panel-expanded')
    await userEvent.keyboard('{Control>}i{/Control}')
    await waitFor(() => expect(screen.getByPlaceholderText('새 이슈 (첫 줄이 제목)')).toHaveFocus())
    expect(screen.getByRole('region', { name: '이슈' })).not.toHaveClass('panel-expanded')
  })

  it('상세에 충돌이 있으면 Ctrl+I는 상세에 머문다 — 단축키도 저장하지 못한 글을 버리지 않는다 (docs/sdlc/right-tabs/ FR-17)', async () => {
    const client = makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] })
    client.issues.updateIfUnchanged = vi.fn(async () => ({ ok: false as const, current: makeIssue({ id: 'i1', body: 'agent가 쓴 것', updatedAt: 300 }) }))
    renderApp(client)
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    await userEvent.type(screen.getByLabelText('제목'), '!')
    await userEvent.keyboard('{Control>}i{/Control}')
    expect(await screen.findByText(/그 사이 바뀌었습니다/)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '이슈' })).toHaveClass('panel-expanded')
    expect(screen.getByPlaceholderText('새 이슈 (첫 줄이 제목)')).not.toHaveFocus()
  })

  it('Ctrl+J와 제목 줄의 단추가 오른쪽 칸을 여닫는다 — 다른 화면에서는 듣지 않는다 (docs/sdlc/right-tabs/ FR-3·18)', async () => {
    renderApp(makeClient())
    await selectWorkspace()
    await openTab('메모')
    await userEvent.keyboard('{Control>}j{/Control}')
    expect(screen.queryByRole('tab', { selected: true })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '오른쪽 칸 보이기' }))
    expect(screen.getByRole('tab', { selected: true })).toHaveAccessibleName('메모')
    expect(screen.getByRole('button', { name: '오른쪽 칸 숨기기' })).toHaveAttribute('title', '오른쪽 칸 숨기기 (Ctrl+J)')

    await openInbox()
    expect(screen.queryByRole('button', { name: /오른쪽 칸/ })).toBeNull()
    await userEvent.keyboard('{Control>}j{/Control}')
    await selectWorkspace()
    expect(screen.getByRole('tab', { selected: true })).toHaveAccessibleName('메모')
  })

  it('?는 단축키 목록을 열고 Esc가 닫는다 — 입력칸 안의 ?는 글자다', async () => {
    renderApp(makeClient())
    await selectWorkspace()
    await userEvent.keyboard('?')
    expect(await screen.findByRole('dialog', { name: '단축키' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '단축키' })).not.toBeInTheDocument())

    const input = screen.getByPlaceholderText('새 이슈 (첫 줄이 제목)')
    await userEvent.type(input, '?')
    expect(input).toHaveValue('?')
    expect(screen.queryByRole('dialog', { name: '단축키' })).not.toBeInTheDocument()
  })

  it('Ctrl+Shift+I는 인박스로, Ctrl+N은 workspace 화면의 새 대화 칸으로 간다', async () => {
    renderApp(makeClient())
    await selectWorkspace()
    await userEvent.keyboard('{Control>}{Shift>}I{/Shift}{/Control}')
    expect(await screen.findByRole('button', { name: /^인박스/ })).toHaveAttribute('aria-current', 'page')
    expect(document.querySelector('.titlebar-title')).toHaveTextContent('인박스')
    await userEvent.keyboard('{Control>}n{/Control}')
    expect(await screen.findByLabelText('지시')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^인박스/ })).not.toHaveAttribute('aria-current', 'page')
  })
})

describe('제목 줄의 범위 (docs/sdlc/ux-polish/ FR-6)', () => {
  it('제목 줄 가운데가 지금 보는 workspace를 말하고 작업 표시줄 제목도 같다', async () => {
    renderApp(makeClient())
    await selectWorkspace()
    await waitFor(() => expect(document.querySelector('.titlebar-title')).toHaveTextContent('ws1'))
    expect(document.title).toBe('ws1 — one-desk')
  })

})

/**
 * 홈 배선 (docs/sdlc/home/ FR-17·FR-18). App이 HomePanel·Sidebar·IssuePanel·Dock에 내리는 한 줄씩이 변이 대상이다 —
 * plan의 변이 표가 이 describe의 테스트 이름으로 적혀 있다.
 */
describe('홈 배선 (docs/sdlc/home/)', () => {
  const api = makeRepo('r1', 'api', '/tmp/api')

  function needsAnswerTodo(run: Run): HomeTodo {
    return {
      kind: 'needs-answer', workspaceId: run.workspaceId, workspaceName: 'ws1', repoId: 'r1', repoName: 'api',
      conversationId: conversationIdOf(run), runId: run.id, title: run.userPrompt, detail: '어느 브랜치?', at: 2
    }
  }

  it('앱을 열면 홈이다 — 준비가 끝난 상태면 오늘 할 일이 보인다', async () => {
    renderApp(makeClient({}, { repos: [api], firstRun: true, cliReady: true }))
    expect(await screen.findByRole('heading', { name: '오늘 할 일' })).toBeInTheDocument()
    expect(document.title).toBe('홈 — one-desk')
  })

  it('아무것도 없으면 준비 단계이고, 워크스페이스 만들기가 사이드바 입력칸에 포커스한다', async () => {
    renderApp(makeClient({}, { workspaces: [] }))
    await userEvent.click(await screen.findByRole('button', { name: '워크스페이스 만들기' }))
    await waitFor(() => expect(screen.getByPlaceholderText('새 workspace 이름…')).toHaveFocus())
  })

  it('사이드바 홈을 누르면 홈이다', async () => {
    renderApp(makeClient({}, { repos: [api], firstRun: true, cliReady: true }))
    await selectWorkspace()
    expect(await screen.findByPlaceholderText('새 이슈 (첫 줄이 제목)')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^홈/ }))
    expect(await screen.findByRole('heading', { name: '오늘 할 일' })).toBeInTheDocument()
  })

  it('Ctrl+Shift+H는 홈으로 간다', async () => {
    renderApp(makeClient({}, { repos: [api], firstRun: true, cliReady: true }))
    await selectWorkspace()
    await screen.findByPlaceholderText('새 이슈 (첫 줄이 제목)')
    await userEvent.keyboard('{Control>}{Shift>}h{/Shift}{/Control}')
    expect(await screen.findByRole('heading', { name: '오늘 할 일' })).toBeInTheDocument()
  })

  it('홈 배지는 할 일 수다 — 인박스 배지와 다른 수', async () => {
    const run = makeRun({ id: 'q-1', needsAnswer: true })
    renderApp(makeClient({}, { repos: [api], inbox: [run], cliReady: true, homeTodos: [needsAnswerTodo(run), { kind: 'untriaged', workspaceId: 'w1', workspaceName: 'ws1', count: 2, titles: ['a', 'b'] }] }))
    const home = await screen.findByRole('button', { name: /^홈/ })
    await waitFor(() => expect(within(home).getByText('2')).toHaveClass('badge'))
  })

  it('홈의 답하기는 그 workspace의 도크를 그 대화로 열고 입력칸에 포커스한다', async () => {
    const run = makeRun({ id: 'q-1', needsAnswer: true, userPrompt: '답을 기다리는 대화' })
    renderApp(makeClient({}, { repos: [api], inbox: [run], cliReady: true, homeTodos: [needsAnswerTodo(run)] }))
    await userEvent.click(await screen.findByRole('button', { name: '답하기' }))
    expect(await screen.findByText('답을 기다리는 대화', { selector: '.turn-user' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('textbox', { name: '지시' })).toHaveFocus())
  })

  it('홈의 훑기는 이슈 패널의 훑기 카드를 띄운다', async () => {
    renderApp(makeClient({}, {
      repos: [api], firstRun: true, cliReady: true,
      issues: [makeIssue({ id: 'u1', title: '정리할 이슈', triagedAt: null })],
      homeTodos: [{ kind: 'untriaged', workspaceId: 'w1', workspaceName: 'ws1', count: 1, titles: ['정리할 이슈'] }]
    }))
    await userEvent.click(await screen.findByRole('button', { name: '훑기' }))
    expect(await screen.findByText('1건 중 1번째')).toBeInTheDocument()
  })

  it('홈의 확인하기는 그 workspace의 그 이슈 상세를 연다 — 맡김 띠가 거기 있다 (delegated-issues FR-41)', async () => {
    // App.tsx의 `onOpenIssue: openFromReport('issue')` 한 줄을 지킨다.
    renderApp(makeClient({}, {
      repos: [api], firstRun: true, cliReady: true,
      issues: [makeIssue({ id: 'd1', title: '맡긴 이슈', body: '고칠 것', status: 'doing' })],
      delegations: [makeDelegation({ issueId: 'd1', phase: 'review', conversationId: 'c-d1', worktree: WORKTREE })],
      homeTodos: [{ kind: 'review', workspaceId: 'w1', workspaceName: 'ws1', issueId: 'd1', title: '맡긴 이슈', detail: null }]
    }))
    await userEvent.click(await screen.findByRole('button', { name: '확인하기' }))
    expect(await screen.findByRole('textbox', { name: '제목' })).toHaveValue('맡긴 이슈')
    expect(await screen.findByRole('group', { name: '맡김' })).toHaveTextContent('확인 대기')
  })

})

describe('맡긴 이슈 배선 (docs/sdlc/delegated-issues/)', () => {
  const api = makeRepo('r1', 'api', '/tmp/api')

  it('인박스 카드에 그 대화의 맡김 띠가 선다 — App이 모든 workspace의 맡김을 대화 id로 내린다 (FR-42)', async () => {
    // App.tsx의 `delegations={inboxDelegations}` 한 줄을 지킨다.
    const run = makeRun({ id: 'c-d1', userPrompt: '맡긴 일의 첫 턴' })
    const client = makeClient({}, {
      repos: [api], inbox: [run],
      delegations: [makeDelegation({ issueId: 'd1', phase: 'review', conversationId: 'c-d1', worktree: WORKTREE })]
    })
    renderApp(client)
    await userEvent.click(await screen.findByRole('button', { name: /^인박스/ }))
    const strip = await screen.findByRole('group', { name: '맡김' })
    expect(strip.closest('li')).toHaveTextContent('맡긴 일의 첫 턴')
    expect(client.delegations.list).toHaveBeenCalledWith(null)
  })

  it('인박스를 열기 전에는 모든 workspace의 맡김을 읽지 않는다', async () => {
    const client = makeClient({}, { repos: [api], firstRun: true, cliReady: true })
    renderApp(client)
    await screen.findByRole('heading', { name: '오늘 할 일' })
    expect(client.delegations.list).not.toHaveBeenCalledWith(null)
  })

  it('이슈 패널이 그 workspace의 맡김을 읽어 목록 줄에 표식을 단다 (FR-38)', async () => {
    const client = makeClient({}, {
      repos: [api],
      issues: [makeIssue({ id: 'd1', title: '맡긴 이슈' })],
      delegations: [makeDelegation({ issueId: 'd1', phase: 'running', conversationId: 'c-d1', worktree: WORKTREE })]
    })
    renderApp(client)
    await selectWorkspace()
    const chip = await screen.findByText('맡김')
    expect(chip).toHaveAttribute('aria-description', '도는 중')
    expect(client.delegations.list).toHaveBeenCalledWith('w1')
  })
})

describe('에이전트 현황 배선 (docs/sdlc/agent-status/)', () => {
  it('하단 줄이 App의 실행 스냅샷을 보인다 — 도크와 같은 useQueue다', async () => {
    // App.tsx의 `queue={queue}` 한 줄을 지킨다. 기본값과 다른 수를 준다.
    renderApp(makeClient({ queueSnapshot: vi.fn().mockResolvedValue({ running: 2, limit: 5, waiting: 1 }) }))
    const row = screen.getByRole('button', { name: '에이전트 현황' })
    await waitFor(() => expect(row).toHaveAttribute('title', expect.stringContaining('실행 2/5 · 대기 1')))
    expect(row).toHaveClass('agent-activity-busy')
  })

  it('하단 줄이 쓸 수 있는 agent를 보인다 — 고른 workspace가 없으면 첫 workspace로 판정한다 (FR-1 개정)', async () => {
    // App.tsx의 `agents={sidebarAgents}` 한 줄과 대상 workspace를 지킨다. 홈에서 시작하므로 고른 workspace가 없다.
    const client = makeClient({}, { cliReady: true })
    renderApp(client)
    const row = screen.getByRole('button', { name: '에이전트 현황' })
    await waitFor(() => expect(row).toHaveTextContent(/^Claude CodeMCP$/))
    expect(client.workspaces.checkAgents).toHaveBeenCalledWith('w1')
  })

  it('실행 파일이 하나도 안 잡히면 "agent 없음"이다', async () => {
    renderApp(makeClient({}, { cliReady: false }))
    const row = screen.getByRole('button', { name: '에이전트 현황' })
    await waitFor(() => expect(row).toHaveTextContent(/^agent 없음MCP$/))
  })

  it('workspace의 CLI 경로가 바뀌면(바뀜 알림) 다시 판정한다', async () => {
    const listeners: Array<(c: ItemChange) => void> = []
    const client = makeClient({}, { cliReady: false })
    client.events.onItemChanged = vi.fn((cb: (c: ItemChange) => void) => { listeners.push(cb); return () => {} })
    renderApp(client)
    const row = screen.getByRole('button', { name: '에이전트 현황' })
    await waitFor(() => expect(row).toHaveTextContent(/^agent 없음MCP$/))
    vi.mocked(client.workspaces.checkAgents).mockResolvedValueOnce({
      'claude-code': { ok: true, executable: '/opt/claude' },
      opencode: { ok: false, reason: '없음' }
    })
    act(() => { for (const cb of listeners) cb({ workspaceId: 'w1', kind: 'workspace' }) })
    await waitFor(() => expect(row).toHaveTextContent(/^Claude CodeMCP$/))
  })

  it('설정 화면에서 나오면 다시 판정한다 — 앱 탭의 CLI 기본 경로는 바뀜 알림이 없다', async () => {
    const client = makeClient({}, { cliReady: false })
    renderApp(client)
    const row = screen.getByRole('button', { name: '에이전트 현황' })
    await waitFor(() => expect(row).toHaveTextContent(/^agent 없음MCP$/))
    await userEvent.click(screen.getByRole('button', { name: '설정' }))
    vi.mocked(client.workspaces.checkAgents).mockResolvedValue({
      'claude-code': { ok: false, reason: '없음' },
      opencode: { ok: true, executable: '/opt/opencode' }
    })
    await userEvent.click(screen.getByRole('button', { name: '홈' }))
    await waitFor(() => expect(row).toHaveTextContent(/^OpenCodeMCP$/))
  })

  it('하단 줄을 누르면 패널이 열리고, 다시 누르면 닫힌다', async () => {
    renderApp(makeClient())
    const row = screen.getByRole('button', { name: '에이전트 현황' })
    expect(screen.queryByRole('dialog', { name: '에이전트 현황' })).toBeNull()
    await userEvent.click(row)
    expect(await screen.findByRole('dialog', { name: '에이전트 현황' })).toBeInTheDocument()
    expect(row).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(row)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '에이전트 현황' })).toBeNull())
  })

  it('패널이 App의 MCP 상태·실행 스냅샷·workspace를 본다', async () => {
    renderApp(makeClient({ queueSnapshot: vi.fn().mockResolvedValue({ running: 2, limit: 5, waiting: 0 }) }, {
      mcpStatus: { state: 'listening', port: 61234 },
      workspaces: [{ ...workspace, defaultModelClaude: 'opus-배선' }]
    }))
    await userEvent.click(screen.getByRole('button', { name: '에이전트 현황' }))
    const dialog = await screen.findByRole('dialog', { name: '에이전트 현황' })
    expect(dialog).toHaveTextContent('포트 61234에서 받는 중')
    expect(dialog).toHaveTextContent('2/5 사용')
    expect(within(dialog).getByRole('region', { name: '실행 환경' })).toHaveTextContent('opus-배선')
  })

  it('`설정 열기`는 패널을 닫고 설정 화면으로 간다', async () => {
    renderApp(makeClient())
    await userEvent.click(screen.getByRole('button', { name: '에이전트 현황' }))
    await userEvent.click(await screen.findByRole('button', { name: '설정 열기' }))
    expect(await screen.findByRole('tab', { name: '실행' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '에이전트 현황' })).toBeNull()
  })

  it('도는 대화의 `열기`는 그 대화를 도크에 연다', async () => {
    const turns = [makeRun({ id: 'a1', rootRunId: 'a1', status: 'running', userPrompt: '도는 지시' })]
    renderApp(makeClient({ list: async () => turns }, {
      homeRunning: [{
        workspaceId: 'w1', workspaceName: 'ws1', repoId: null, repoName: null, conversationId: 'a1', runId: 'a1',
        title: '도는 대화', turns: 1, startedAt: 1, currentTool: null, lastText: null
      }]
    }))
    await userEvent.click(screen.getByRole('button', { name: '에이전트 현황' }))
    await userEvent.click(await screen.findByRole('button', { name: '도는 대화 대화로 가기' }))
    expect(await screen.findByText('도는 지시', { selector: '.turn-user' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '에이전트 현황' })).toBeNull()
  })

  it('설정 파일의 열기는 (종류, repo id)만 넘긴다', async () => {
    const client = makeClient()
    renderApp(client)
    await userEvent.click(screen.getByRole('button', { name: '에이전트 현황' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Claude Code 사용자 설정 파일 열기' }))
    expect(client.app.openConfigFile).toHaveBeenCalledWith({ key: 'claude-settings', repoId: null })
  })
})

describe('홈 대화 배선 (docs/sdlc/home-conversation/)', () => {
  const api = makeRepo('r1', 'api', '/tmp/api')
  beforeEach(() => { localStorage.clear() })
  afterEach(() => { localStorage.clear() })

  function homeRun(over: Partial<Run> = {}): Run {
    return makeRun({ id: 'h-1', workspaceId: HOME_ID, cwd: HOME_CWD, permission: 'read_only', userPrompt: '내가 뭐 하고 있었지', ...over })
  }

  it('홈 대화는 접힌 채 시작하고, 홈에서 보내는 칸은 그것 하나이며 입력부는 홈 폴더 · 읽기 전용으로 보낸다 (FR-12·13·13a)', async () => {
    const client = makeClient({}, { repos: [api], firstRun: true, cliReady: true })
    renderApp(client)
    await screen.findByRole('heading', { name: '오늘 할 일' })
    expect(await screen.findByText('모든 workspace를 읽습니다')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: '홈' })).queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: '지시' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '대화창 보이기' }))
    const permission = screen.getByRole('textbox', { name: '권한' })
    expect(permission).toHaveValue('읽기 전용')
    expect(permission).toHaveAttribute('readonly')
    expect(screen.queryByLabelText('작업 디렉토리')).not.toBeInTheDocument()
    // 홈에는 오른쪽 칸이 서지 않는다
    expect(screen.queryByRole('tablist', { name: '오른쪽 칸' })).not.toBeInTheDocument()

    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '내가 뭐 하고 있었지')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await waitFor(() => expect(client.runs.start).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: HOME_ID, cwd: HOME_CWD, permission: 'read_only' })
    ))
  })

  it('펼침은 이 장비에 남는다', async () => {
    renderApp(makeClient({}, { repos: [api], firstRun: true, cliReady: true }))
    await userEvent.click(await screen.findByRole('button', { name: '대화창 보이기' }))
    cleanup()
    renderApp(makeClient({}, { repos: [api], firstRun: true, cliReady: true }))
    expect(await screen.findByRole('button', { name: '대화창 숨기기' })).toBeInTheDocument()
  })

  it('인박스의 홈 대화는 홈으로 뜨고, 대화 열기는 홈 화면의 도크로 연다 (FR-14)', async () => {
    const run = homeRun({ needsAnswer: true })
    renderApp(makeClient({}, { repos: [api], inbox: [run], firstRun: true, cliReady: true }))
    await screen.findByRole('heading', { name: '오늘 할 일' })
    await openInbox()
    const item = (await screen.findByText('내가 뭐 하고 있었지')).closest('li')!
    expect(within(item).getByText('홈')).toBeInTheDocument()
    expect(within(item).queryByText('(사라진 workspace)')).not.toBeInTheDocument()
    await userEvent.click(within(item).getByRole('button', { name: '대화 열기' }))
    expect(await screen.findByRole('heading', { name: '오늘 할 일' })).toBeInTheDocument()
    expect(await screen.findByText('내가 뭐 하고 있었지', { selector: '.turn-user' })).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('새 이슈 (첫 줄이 제목)')).not.toBeInTheDocument()
  })

  it('홈 할 일의 답하기는 홈 도크로 열고 입력칸에 포커스한다', async () => {
    const run = homeRun({ needsAnswer: true })
    const todo: HomeTodo = {
      kind: 'needs-answer', workspaceId: HOME_ID, workspaceName: '홈', repoId: null, repoName: null,
      conversationId: run.id, runId: run.id, title: run.userPrompt, detail: '어느 쪽부터?', at: 2
    }
    renderApp(makeClient({}, { repos: [api], inbox: [run], cliReady: true, homeTodos: [todo] }))
    await userEvent.click(await screen.findByRole('button', { name: '답하기' }))
    expect(await screen.findByText('내가 뭐 하고 있었지', { selector: '.turn-user' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('textbox', { name: '지시' })).toHaveFocus())
    expect(screen.getByRole('heading', { name: '오늘 할 일' })).toBeInTheDocument()
  })

  it('인박스의 다시 실행은 홈 대화면 홈 도크의 새 대화 칸에 그 지시를 채운다', async () => {
    const run = homeRun({ status: 'failed', errorMessage: '시간 초과' })
    renderApp(makeClient({}, { repos: [api], inbox: [run], firstRun: true, cliReady: true }))
    await screen.findByRole('heading', { name: '오늘 할 일' })
    await openInbox()
    const item = (await screen.findByText('내가 뭐 하고 있었지')).closest('li')!
    await userEvent.click(within(item).getByRole('button', { name: '다시 실행' }))
    expect(await screen.findByRole('heading', { name: '오늘 할 일' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('textbox', { name: '지시' })).toHaveValue('내가 뭐 하고 있었지'))
  })
})

describe('오른쪽 칸 배선 (docs/sdlc/right-tabs/)', () => {
  const api = makeRepo('r1', 'api', '/tmp/api')
  const selected = () => screen.queryByRole('tab', { selected: true })?.getAttribute('aria-label') ?? null

  it('탭의 개수는 목록의 수이고 칸을 닫아도 남는다 (FR-2)', async () => {
    renderApp(makeClient({}, {
      issues: [makeIssue({ id: 'i1', title: '하나' }), makeIssue({ id: 'i2', title: '둘' })], memos: [makeMemo({ id: 'm1' })],
      assets: [{
        id: 'a1', workspaceId: 'w1', kind: 'skill' as const, source: 'authored' as const,
        name: '알파 스킬', description: null, repoId: null, filePath: null,
        content: '스킬 본문', lastSeenAt: null, createdAt: 0, updatedAt: 0
      }]
    }))
    await selectWorkspace()
    await waitFor(() => expect(screen.getByRole('tab', { name: '이슈' })).toHaveAttribute('aria-description', '2개'))
    expect(screen.getByRole('tab', { name: '메모' })).toHaveAttribute('aria-description', '1개')
    await waitFor(() => expect(screen.getByRole('tab', { name: '스킬' })).toHaveAttribute('aria-description', '1개'))
    await openTab('이슈')
    expect(selected()).toBeNull()
    expect(screen.getByRole('tab', { name: '이슈' })).toHaveAttribute('aria-description', '2개')
  })

  it('사이드바에서 workspace를 고르는 것은 탭을 바꾸지 않는다 (FR-8)', async () => {
    renderApp(makeClient({}, { workspaces: [workspace, { ...workspace, id: 'w2', name: 'ws2' }] }))
    await selectWorkspace()
    await openTab('메모')
    await switchWorkspace('ws2')
    expect(selected()).toBe('메모')
  })

  it('같은 workspace로 돌아오면 열어 둔 항목이 그대로다 — 인박스에 다녀와도 (FR-8)', async () => {
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    await openInbox()
    await selectWorkspace()
    expect(await screen.findByLabelText('제목')).toHaveValue('토큰 만료')
  })

  it('리포트의 이슈 줄은 칸이 닫혀 있어도 이슈 탭을 연다 (FR-16)', async () => {
    renderApp(makeClient({}, { issues: [makeIssue({ id: 'i1', title: '리포트의 이슈' })] }))
    await selectWorkspace()
    await openTab('메모')
    await openTab('메모')
    await userEvent.click(screen.getByRole('button', { name: '리포트' }))
    await userEvent.click(within(await screen.findByRole('article', { name: '리포트 문서' })).getByRole('button', { name: /리포트의 이슈/ }))
    expect(selected()).toBe('이슈')
    expect(await screen.findByLabelText('제목')).toHaveValue('리포트의 이슈')
  })

  it('대화 헤더의 이슈 링크는 다른 탭을 보고 있어도 그 이슈를 연다 (FR-16)', async () => {
    const run = makeRun({ id: 'conv-1', userPrompt: '할당된 대화', issue: { id: 'i1', title: '토큰 만료' } })
    renderApp(makeClient({}, { repos: [api], inbox: [run], issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
    await selectWorkspace()
    await openTab('메모')
    await userEvent.click(await screen.findByText('토큰 만료', { selector: '.dock-conv-title' }))
    await userEvent.click(await screen.findByRole('button', { name: /할당된 이슈 열기/ }))
    expect(selected()).toBe('이슈')
    expect(await screen.findByLabelText('제목')).toHaveValue('토큰 만료')
  })

  it('대화 헤더의 이슈가 고른 repo의 목록에 없으면 거름을 풀고 연다 (FR-16)', async () => {
    const run = makeRun({ id: 'conv-1', userPrompt: '할당된 대화', cwd: '/tmp/api', issue: { id: 'i1', title: '토큰 만료' } })
    const client = makeClient({}, { repos: [api], inbox: [run], issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] })
    const all = vi.mocked(client.issues.list).getMockImplementation()!
    vi.mocked(client.issues.list).mockImplementation(async (filter) => filter.repoId ? [] : all(filter))
    renderApp(client)
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: 'api repo' }))
    await userEvent.click(await screen.findByText('토큰 만료', { selector: '.dock-conv-title' }))
    await userEvent.click(await screen.findByRole('button', { name: /할당된 이슈 열기/ }))
    expect(await screen.findByLabelText('제목')).toHaveValue('토큰 만료')
  })

  it('인박스에 다녀와도 보고 있지 않은 이슈를 봤다고 적지 않는다 (FR-9)', async () => {
    const client = makeClient({}, { issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] })
    renderApp(client)
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '토큰 만료' }))
    expect(client.issues.markSeen).toHaveBeenCalledTimes(1)
    await openTab('메모')
    await openInbox()
    await selectWorkspace()
    await waitFor(() => expect(screen.getByLabelText('제목')).toBeInTheDocument())
    expect(client.issues.markSeen).toHaveBeenCalledTimes(1)
    await openTab('이슈')
    expect(client.issues.markSeen).toHaveBeenCalledTimes(2)
  })

  it('훑기 도중 목록으로 돌아가면 훑기가 끝난다 — 대화 헤더에서 연 이슈는 상세다', async () => {
    const run = makeRun({ id: 'conv-1', userPrompt: '할당된 대화', issue: { id: 'u1', title: '정리할 이슈' } })
    renderApp(makeClient({}, { inbox: [run], issues: [makeIssue({ id: 'u1', title: '정리할 이슈', triagedAt: null })] }))
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '훑기' }))
    expect(await screen.findByText('1건 중 1번째')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '목록으로' }))
    await userEvent.click(await screen.findByText('정리할 이슈', { selector: '.dock-conv-title' }))
    await userEvent.click(await screen.findByRole('button', { name: /할당된 이슈 열기/ }))
    expect(await screen.findByLabelText('제목')).toHaveValue('정리할 이슈')
  })

  it('홈의 훑기는 메모를 보고 있었어도 이슈 탭에서 훑기를 시작한다 — 보던 이슈가 열려 있어도 (FR-16)', async () => {
    renderApp(makeClient({}, {
      repos: [api], firstRun: true, cliReady: true,
      issues: [makeIssue({ id: 'u1', title: '정리할 이슈', triagedAt: null })],
      homeTodos: [{ kind: 'untriaged', workspaceId: 'w1', workspaceName: 'ws1', count: 1, titles: ['정리할 이슈'] }]
    }))
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '정리할 이슈' }))
    await openTab('메모')
    await userEvent.click(screen.getByRole('button', { name: /^홈/ }))
    await userEvent.click(await screen.findByRole('button', { name: '훑기' }))
    expect(selected()).toBe('이슈')
    expect(await screen.findByText('1건 중 1번째')).toBeInTheDocument()
  })

  it('홈의 방치 이슈 보기는 이슈 탭의 목록을 연다 (FR-16)', async () => {
    renderApp(makeClient({}, {
      repos: [api], firstRun: true, cliReady: true, issues: [makeIssue({ id: 's1', title: '오래된 이슈' })],
      homeTodos: [{ kind: 'stale', workspaceId: 'w1', workspaceName: 'ws1', count: 1, titles: ['오래된 이슈'] }]
    }))
    await selectWorkspace()
    await userEvent.click(await screen.findByRole('button', { name: '오래된 이슈' }))
    await openTab('메모')
    await userEvent.click(screen.getByRole('button', { name: /^홈/ }))
    await userEvent.click(await screen.findByRole('button', { name: '방치 이슈 보기' }))
    expect(selected()).toBe('이슈')
    expect(screen.queryByLabelText('제목')).toBeNull()
  })

  it('좁은 창에서 이슈의 대화 시작은 대화를 덮은 칸을 닫는다 (FR-22)', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.tagName === 'MAIN' ? 236 : 0
      return { left, right: 1100, width: 1100 - left, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON: () => ({}) }
    })
    try {
      renderApp(makeClient({}, { repos: [api], issues: [makeIssue({ id: 'i1', title: '토큰 만료' })] }))
      await selectWorkspace()
      expect(selected()).toBeNull()
      await openTab('이슈')
      await userEvent.click(await screen.findByRole('button', { name: '토큰 만료 맥락에 담기' }))
      expect(selected()).toBe('이슈')
      await userEvent.click(screen.getByRole('button', { name: '토큰 만료' }))
      await userEvent.click(await screen.findByRole('button', { name: '이 이슈로 대화 시작' }))
      expect(selected()).toBeNull()
    } finally {
      rect.mockRestore()
    }
  })
})
