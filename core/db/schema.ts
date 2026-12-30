import type { AgentEnv, Proposal } from '@shared/models'
import { sqliteTable, text, integer, real, primaryKey, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'

const nowMs = () => sql`(unixepoch() * 1000)`

export const workspace = sqliteTable('workspace', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  defaultAgentKind: text('default_agent_kind', { enum: ['claude-code', 'opencode'] })
    .notNull().default('claude-code'),
  defaultModelClaude: text('default_model_claude'),
  defaultModelOpencode: text('default_model_opencode'),
  // claude의 --effort와 opencode의 --variant. **컬럼을 가른 이유는 모델과 같다**
  // (전체 설계 §199) — 두 값은 이름이 겹쳐도 가리키는 것이 다르다. 합치면 agent를
  // 바꾼 순간 claude의 'high'가 opencode의 --variant로 그대로 넘어간다.
  defaultEffortClaude: text('default_effort_claude'),
  defaultVariantOpencode: text('default_variant_opencode'),
  defaultPermission: text('default_permission', { enum: ['read_only', 'edit', 'full'] })
    .notNull().default('edit'),
  claudePath: text('claude_path'),
  opencodePath: text('opencode_path'),
  // 홈 대화가 사는 숨은 행 (docs/sdlc/home-conversation/ FR-2). 저장소의 list()는 normal만 준다 — 홈은 home()으로만 닿는다
  kind: text('kind', { enum: ['normal', 'home'] }).notNull().default('normal'),
  createdAt: integer('created_at').notNull().default(nowMs()),
  updatedAt: integer('updated_at').notNull().default(nowMs())
})

export const repo = sqliteTable('repo', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  path: text('path').notNull(),
  description: text('description'),
  sortOrder: integer('sort_order').notNull().default(0),
  /**
   * claude 실행 환경 (`docs/sdlc/wsl-support/` FR-1) — `host`(이 Windows) | `wsl`(경로의 `\\wsl$\<distro>` 안).
   * CHECK 제약은 두지 않는다(`asset.kind`와 같다). 기본값이 곧 지금 동작이라 백필이 없다.
   */
  agentEnv: text('agent_env').$type<AgentEnv>().notNull().default('host'),
  /**
   * 맡긴 이슈의 worktree를 만든 직후 그 폴더에서 돌리는 명령 한 줄 (`docs/sdlc/delegated-issues/` spec FR-6·FR-15). null이면 없다.
   * **사람이 repo 탭에서 친 값만 들어온다** — 사람 없이 실행되는 명령이다(NFR-4).
   */
  setupCommand: text('setup_command'),
  createdAt: integer('created_at').notNull().default(nowMs())
}, (t) => [index('repo_workspace_idx').on(t.workspaceId)])

export const issue = sqliteTable('issue', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  status: text('status', { enum: ['open', 'doing', 'done'] }).notNull().default('open'),
  createdAt: integer('created_at').notNull().default(nowMs()),
  updatedAt: integer('updated_at').notNull().default(nowMs()),
  closedAt: integer('closed_at'),
  // 분류 축 셋. 전부 nullable인 것이 핵심이다 — "아직 안 정해졌다"가 정상 상태다.
  source: text('source', { enum: ['customer', 'plan', 'meeting', 'dev'] }),
  kind: text('kind', { enum: ['bug', 'feature', 'refactor', 'docs', 'research'] }),
  // 순서가 있다. 나열 순서가 곧 급한 순서다.
  priority: text('priority', { enum: ['urgent', 'week', 'someday'] }),
  // 축 셋이 모두 채워지면 저장소가 찍는다. 호출자가 넘기지 않는다 (closedAt과 같은 모양).
  triagedAt: integer('triaged_at'),
  // 사람이 상세를 연 시각. updatedAt과 분리한다 — updatedAt은 agent도 MCP로 올리므로
  // 그것으로 방치를 판정하면 agent가 건드린 이슈일수록 조용해진다.
  seenAt: integer('seen_at'),
  // 마지막으로 doing이 된 시각 (docs/sdlc/timestamps/ FR-1). closedAt처럼 저장소가 상태에서
  // 파생하고, 되돌려도 지우지 않는다. 0009 이전 이슈는 null이다(지어내지 않는다).
  startedAt: integer('started_at')
}, (t) => [
  index('issue_workspace_status_idx').on(t.workspaceId, t.status),
  index('issue_triaged_idx').on(t.workspaceId, t.triagedAt)
])

export const memo = sqliteTable('memo', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  createdAt: integer('created_at').notNull().default(nowMs()),
  updatedAt: integer('updated_at').notNull().default(nowMs())
}, (t) => [index('memo_workspace_idx').on(t.workspaceId)])

export const issueRepo = sqliteTable('issue_repo', {
  issueId: text('issue_id').notNull().references(() => issue.id, { onDelete: 'cascade' }),
  repoId: text('repo_id').notNull().references(() => repo.id, { onDelete: 'cascade' })
}, (t) => [
  primaryKey({ columns: [t.issueId, t.repoId] }),
  index('issue_repo_repo_idx').on(t.repoId)
])

export const memoRepo = sqliteTable('memo_repo', {
  memoId: text('memo_id').notNull().references(() => memo.id, { onDelete: 'cascade' }),
  repoId: text('repo_id').notNull().references(() => repo.id, { onDelete: 'cascade' })
}, (t) => [
  primaryKey({ columns: [t.memoId, t.repoId] }),
  index('memo_repo_repo_idx').on(t.repoId)
])

export const appSetting = sqliteTable('app_setting', {
  key: text('key').primaryKey(),
  value: text('value').notNull()
})

export const run = sqliteTable('run', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  agentKind: text('agent_kind', { enum: ['claude-code', 'opencode'] }).notNull(),
  model: text('model'),
  // claude면 --effort, opencode면 --variant. 행이 agent_kind를 알고 있어 컬럼이
  // 하나로 족하다 (model과 같은 규칙). **관측본 컬럼을 두지 않는다** — actual_model이
  // 따로 있는 이유는 CLI가 모델을 되돌려 주기 때문이고, effort는 어느 CLI도
  // 되돌려 주지 않는다(docs/sdlc/run-info/ 실측). 여기 값이 기록의 전부다.
  effort: text('effort'),
  cwd: text('cwd').notNull(),
  permission: text('permission', { enum: ['read_only', 'edit', 'full'] }).notNull(),
  userPrompt: text('user_prompt').notNull(),
  assembledPrompt: text('assembled_prompt').notNull(),
  status: text('status', {
    enum: ['pending', 'running', 'succeeded', 'failed', 'canceled', 'interrupted']
  }).notNull().default('pending'),
  externalSessionId: text('external_session_id'),
  // 자기 참조 외래키를 붙이지 않는다. drizzle에서 타입 순환을 만들고,
  // 원본 run이 지워져도 이어서 실행한 run의 기록은 남아야 한다.
  parentRunId: text('parent_run_id'),
  // 대화의 뿌리. 부모가 없으면 자기 자신이다. **nullable인 것은 의도된 것이다**
  // (설계 §2) — NOT NULL로 만들려면 테이블을 다시 만들어야 하는데, 그 DROP TABLE이
  // run_context_item의 cascade를 건드려 모든 맥락 기록을 지운다. 마이그레이션의
  // PRAGMA foreign_keys=OFF는 트랜잭션 안이라 무시된다. 읽는 쪽이 `?? id`로 푼다.
  rootRunId: text('root_run_id'),
  // 대화의 이름과 끝. **뿌리 행에서만 의미가 있다** — 이어지는 턴의 행에서는 항상
  // null이고, 타입은 그것을 지켜주지 않는다(저장소의 `rename`이 뿌리를 검증하는 것이
  // 유일한 방어선이다). docs/sdlc/conversation-lifecycle/ spec FR-9.
  //
  // title이 null이면 화면이 파생한다(담긴 이슈·메모 > repo > 첫 지시).
  // closedAt이 null이면 진행 중이다 — 끝낸 대화는 도크 목록에서 내려가되 지워지지
  // 않는다(전체 설계 §232).
  title: text('title'),
  closedAt: integer('closed_at'),
  // 이 대화에 할당된 이슈 (docs/sdlc/conversation-issue/ spec FR-1). **뿌리 행에서만 의미가 있다.**
  // 외래키를 걸지 않는다 — run_context_item.item_id와 같은 판단이다: 이슈를 지워도 대화 기록에
  // 손대지 않고, 읽을 때 지워진 이슈를 걸러 공통 대화로 보인다(FR-3).
  issueId: text('issue_id'),
  resultText: text('result_text'),
  // 모델·토큰·컨텍스트 (docs/sdlc/run-info/). 전부 nullable이고 기본값이 없다 —
  // **모르는 것과 0은 다르다.** 0으로 채우면 화면이 "안 썼다"는 거짓말을 한다.
  //
  // actualModel은 위의 model과 **다른 컬럼이다.** model은 우리가 요청한 값(비어
  // 있을 수 있다 = CLI 기본값)이고 이것은 실제로 돈 모델이다. 뭉치면 "비워서
  // 돌렸는데 무엇이 돌았나"를 영영 알 수 없게 된다.
  actualModel: text('actual_model'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  cacheReadTokens: integer('cache_read_tokens'),
  cacheWriteTokens: integer('cache_write_tokens'),
  reasoningTokens: integer('reasoning_tokens'),
  /** 정가 기준 추정이다 — 청구액이 아니다 */
  costUsd: real('cost_usd'),
  /** 마지막 요청의 프롬프트 크기. 토큰 합계와 다른 수다 */
  contextTokens: integer('context_tokens'),
  contextWindow: integer('context_window'),
  needsAnswer: integer('needs_answer', { mode: 'boolean' }).notNull().default(false),
  timeoutMs: integer('timeout_ms'),
  exitCode: integer('exit_code'),
  errorMessage: text('error_message'),
  logPath: text('log_path').notNull(),
  reviewedAt: integer('reviewed_at'),
  reviewedKind: text('reviewed_kind', { enum: ['confirmed', 'archived'] }),
  startedAt: integer('started_at'),
  endedAt: integer('ended_at'),
  createdAt: integer('created_at').notNull().default(nowMs())
}, (t) => [
  index('run_workspace_created_idx').on(t.workspaceId, t.createdAt),
  index('run_status_idx').on(t.status),
  index('run_root_created_idx').on(t.rootRunId, t.createdAt),
  // 이슈를 지우거나 이름을 바꿀 때 그 이슈가 할당된 대화를 찾는다 (spec FR-26)
  index('run_issue_idx').on(t.issueId)
])

export const runContextItem = sqliteTable('run_context_item', {
  runId: text('run_id').notNull().references(() => run.id, { onDelete: 'cascade' }),
  itemType: text('item_type', { enum: ['repo', 'issue', 'memo', 'asset', 'file'] }).notNull(),
  // itemId가 nullable이고 외래키가 없는 것은 의도된 판단이다 (설계 §5).
  // cascade를 붙이면 이슈를 지웠을 때 그 이슈를 첨부했던 과거 run의 기록이
  // 조용히 사라진다. 무엇이 첨부됐었는지는 itemType과 assembledPrompt에 남는다.
  itemId: text('item_id')
}, (t) => [
  index('run_context_run_idx').on(t.runId)
])

export const asset = sqliteTable('asset', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  // instructions = repo 루트의 CLAUDE.md·AGENTS.md (docs/sdlc/repo-instructions/).
  // 이 enum은 타입에만 있다 — SQLite 컬럼은 `text NOT NULL`이고 CHECK가 없어
  // 값이 늘어도 마이그레이션이 생기지 않는다.
  kind: text('kind', { enum: ['skill', 'agent', 'instructions'] }).notNull(),
  source: text('source', { enum: ['discovered', 'authored'] }).notNull(),
  name: text('name').notNull(),
  description: text('description'),
  // discovered일 때만 채운다. repo를 지우면 그 repo에서 발견한 것도 함께 사라진다 —
  // 사용자가 repo를 뗀 것은 의도된 행동이고, 다시 등록하면 다시 스캔된다.
  // 과거 run이 무엇을 첨부했는지는 assembledPrompt에 남는다 (설계 §5).
  repoId: text('repo_id').references(() => repo.id, { onDelete: 'cascade' }),
  filePath: text('file_path'),
  /** authored일 때만. discovered의 본문은 실행 시점에 디스크에서 읽는다 (설계 §2-2) */
  content: text('content'),
  /** discovered일 때 마지막으로 파일을 본 시각. 이 값으로 "없음"을 판정한다 */
  lastSeenAt: integer('last_seen_at'),
  createdAt: integer('created_at').notNull().default(nowMs()),
  updatedAt: integer('updated_at').notNull().default(nowMs())
}, (t) => [
  index('asset_workspace_idx').on(t.workspaceId),
  // **동일성 키.** 없으면 스캔할 때마다 같은 파일이 새 행으로 쌓인다.
  //
  // repo_id를 키에서 뺀 이유: 글로벌 asset은 repo_id가 NULL이고 SQLite는 유니크
  // 인덱스에서 NULL을 서로 다른 값으로 취급한다 — 키에 남겨두면 글로벌이 스캔마다
  // 새 행이 된다. 파일 경로 자체가 유일하므로 repo_id는 애초에 필요 없었다.
  // authored는 file_path가 NULL이라 여전히 여러 개 만들 수 있다.
  // (docs/sdlc/asset-scope/spec.md — 2026-09-07 설계 §3-3을 대체함)
  uniqueIndex('asset_discovered_idx').on(t.workspaceId, t.filePath)
])

/**
 * agent의 제안 (`docs/sdlc/agent-proposals/` spec FR-1). 사람이 받기 전에는 이슈·대화 테이블에 한 줄도 쓰지 않는다 — 받으면 core가
 * 한 트랜잭션에서 이슈를 만들고 할당한 뒤 이 행을 `accepted`로 둔다.
 *
 * `kind`에 CHECK가 없는 것은 `asset.kind`와 같은 판단이다 — 둘째 사이클이 종류를 더해도 마이그레이션이 없다. `payload`는 종류별
 * JSON이고 쓰고 읽을 때 같은 zod로 검증한다(`core/proposals/payload.ts`). `run_id`는 기록일 뿐이라 외래키가 없다.
 */
export const proposal = sqliteTable('proposal', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  rootRunId: text('root_run_id').notNull()
    .references(() => run.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  kind: text('kind').$type<Proposal['kind']>().notNull(),
  payload: text('payload').notNull(),
  status: text('status').$type<'pending' | 'accepted' | 'declined'>().notNull().default('pending'),
  createdAt: integer('created_at').notNull(),
  decidedAt: integer('decided_at')
}, (t) => [
  index('proposal_workspace_status_idx').on(t.workspaceId, t.status),
  index('proposal_root_idx').on(t.rootRunId),
  // 대화당 기다리는 이슈화 제안은 하나다 (FR-4). `kind`를 조건에 넣는 것은 둘째 사이클의 정리 run이 한 대화에서 여러 제안을
  // 기다리게 하려는 것이다. **WHERE가 빠지면** 받거나 거절한 행 하나가 같은 대화의 다음 제안을 막는다.
  uniqueIndex('proposal_pending_issue_idx').on(t.rootRunId)
    .where(sql`status = 'pending' AND kind = 'conversation-issue'`)
])

/**
 * 대화의 AI 요약 (`docs/sdlc/inbox-summary/` FR-14). 뿌리 run마다 마지막 하나. `through_run_id`는 요약에 들어간 마지막 턴이다 —
 * 그 뒤에 끝난 턴이 있으면 화면이 낡았다고 말한다.
 */
export const conversationSummary = sqliteTable('conversation_summary', {
  rootRunId: text('root_run_id').primaryKey()
    .references(() => run.id, { onDelete: 'cascade' }),
  throughRunId: text('through_run_id').notNull(),
  text: text('text').notNull(),
  createdAt: integer('created_at').notNull()
})

/**
 * repo의 그림 (`docs/sdlc/drawings/` spec §2). **그림은 repo 하나에 속한다** — 이슈·메모의 태그와 달리 repo를 지우면 같이
 * 지워진다(사이드바의 삭제 확인이 개수를 말한다). `workspace_id`는 바뀜 알림과 소속 검증을 위해 둔다.
 * `scene`은 요소 배열만 싣는 JSON이고 지운 요소를 묘비로 남긴다(창 사이 합치기). `updated_at`은 낙관적 잠금의 버전이다.
 */
export const drawing = sqliteTable('drawing', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  repoId: text('repo_id').notNull()
    .references(() => repo.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  scene: text('scene').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
}, (t) => [index('drawing_repo_idx').on(t.repoId, t.createdAt)])

/**
 * 정기 실행 (`docs/sdlc/scheduled-runs/` spec FR-1). 정의 컬럼은 사람이 저장소의 `update`로, 상태 컬럼(`anchor_at`·
 * `consecutive_failures`·`conversation_id`·저절로 끄기)은 스케줄러가 따로 쓴다 — 서로의 컬럼을 덮지 않는다(FR-4).
 *
 * `repo_id`는 **set null**이다 — repo를 지우면 정기 실행을 지우지 않고 끈다(FR-21). `conversation_id`에 외래키가 없는 것은
 * `run.parent_run_id`와 같은 판단이다. `trigger`·`context`는 JSON이고 쓰고 읽을 때 같은 검증을 탄다.
 */
export const schedule = sqliteTable('schedule', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  repoId: text('repo_id').references(() => repo.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  disabledReason: text('disabled_reason').$type<'failures' | 'repo_missing'>(),
  trigger: text('trigger').notNull(),
  timeZone: text('time_zone').notNull(),
  conversationMode: text('conversation_mode').$type<'new' | 'continue'>().notNull(),
  conversationId: text('conversation_id'),
  agentKind: text('agent_kind', { enum: ['claude-code', 'opencode'] }).notNull(),
  model: text('model'),
  effort: text('effort'),
  permission: text('permission', { enum: ['read_only', 'edit', 'full'] }).notNull(),
  prompt: text('prompt').notNull(),
  context: text('context').notNull().default('[]'),
  /** 이 시각까지의 회차는 이미 처리했다 (FR-10·12) */
  anchorAt: integer('anchor_at').notNull(),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
}, (t) => [
  index('schedule_workspace_idx').on(t.workspaceId)
])

/** 정기 실행의 실행 기록 (FR-3). 정기 실행마다 최근 50줄만 남는다(FR-5). `run_id`는 기록일 뿐이라 외래키가 없다 */
export const scheduleFire = sqliteTable('schedule_fire', {
  id: text('id').primaryKey(),
  scheduleId: text('schedule_id').notNull()
    .references(() => schedule.id, { onDelete: 'cascade' }),
  cause: text('cause').$type<'on_time' | 'missed' | 'manual'>().notNull(),
  slotAt: integer('slot_at'),
  firedAt: integer('fired_at').notNull(),
  outcome: text('outcome').$type<'started' | 'skipped' | 'error'>().notNull(),
  skipReason: text('skip_reason').$type<'busy' | 'needs_answer'>(),
  message: text('message'),
  runId: text('run_id'),
  droppedContext: integer('dropped_context').notNull().default(0),
  /**
   * 그 run의 결과로 연속 실패를 판정한 때 (FR-20). **한 run은 한 번만 센다** — 확인함·보관 같은 후속 갱신도 끝난 run으로 오고,
   * 시작 전에 실패한 run은 기록보다 먼저 끝나 스케줄러가 기록 뒤에 다시 본다.
   */
  judgedAt: integer('judged_at')
}, (t) => [
  index('schedule_fire_schedule_idx').on(t.scheduleId, t.firedAt),
  // run이 끝날 때 그 run을 낸 기록을 찾는다 (FR-20)
  index('schedule_fire_run_idx').on(t.runId)
])

/**
 * 맡긴 이슈의 git worktree (`docs/sdlc/delegated-issues/` spec FR-2). **폴더를 치운 뒤에도 행은 남는다** — 그 대화의 `cwd`가 영영 이
 * 경로라, 남아야 닫은 뒤에도 도크·인박스가 그 대화를 그 repo로 부른다. `issue_id`에 외래키가 없는 것도 같은 이유다(이슈가 지워져도
 * 경로의 기록은 남는다). `path`는 만든 때의 것 그대로다.
 */
export const worktree = sqliteTable('worktree', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  repoId: text('repo_id').notNull()
    .references(() => repo.id, { onDelete: 'cascade' }),
  issueId: text('issue_id').notNull(),
  path: text('path').notNull(),
  branch: text('branch').notNull(),
  baseCommit: text('base_commit').notNull(),
  createdAt: integer('created_at').notNull(),
  /** 폴더를 치운 때. null이면 살아 있다 */
  removedAt: integer('removed_at')
}, (t) => [
  index('worktree_repo_idx').on(t.repoId),
  index('worktree_issue_idx').on(t.issueId),
  uniqueIndex('worktree_path_idx').on(t.path)
])

/**
 * 맡김 한 건 (spec FR-1·FR-3). 맡길 때 생기고 닫거나 거두면 지워진다. 한 이슈에 하나다. `conversation_id`는 기록일 뿐이라 외래키가
 * 없다(`schedule.conversation_id`와 같은 판단).
 */
export const delegation = sqliteTable('delegation', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  issueId: text('issue_id').notNull()
    .references(() => issue.id, { onDelete: 'cascade' }),
  stage: text('stage').$type<'queued' | 'preparing' | 'started' | 'blocked'>().notNull(),
  conversationId: text('conversation_id'),
  worktreeId: text('worktree_id').references(() => worktree.id, { onDelete: 'set null' }),
  blockedKind: text('blocked_kind').$type<'ineligible' | 'setup'>(),
  message: text('message'),
  /** 첫 턴의 결과로 연속 실패를 판정한 때 (FR-31). **한 맡김은 한 번만 센다** — 끝난 run의 후속 갱신도 끝난 run으로 온다 */
  judgedAt: integer('judged_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
}, (t) => [
  uniqueIndex('delegation_issue_idx').on(t.issueId),
  index('delegation_workspace_stage_idx').on(t.workspaceId, t.stage),
  index('delegation_conversation_idx').on(t.conversationId)
])

/**
 * workspace마다의 자동 꺼내기 (spec FR-5). 행이 없으면 꺼짐 + 편집 허용이다. **사람이 쓰는 칸(`enabled`·`permission`)과 디스패처가
 * 쓰는 칸(`disabled_reason`·`consecutive_failures`)은 서로를 덮지 않는다** — workspace 표의 컬럼으로 두지 않은 까닭이다.
 */
export const delegationPolicy = sqliteTable('delegation_policy', {
  workspaceId: text('workspace_id').primaryKey()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  permission: text('permission').$type<'edit' | 'full'>().notNull().default('edit'),
  disabledReason: text('disabled_reason').$type<'failures'>(),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  updatedAt: integer('updated_at').notNull()
})
