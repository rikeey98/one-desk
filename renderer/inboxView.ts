import { CATEGORY_LABELS, inboxCategory, isOngoing, type InboxCategory } from '@shared/inbox'
import type { InboxBlocked, InboxDigest, Repo, Run, Workspace } from '@shared/models'
import { repoOfCwd } from '@shared/repoPath'
import { conversationIdOf } from './conversation'

/**
 * 인박스의 보기 · 정렬 · 묶기 (`docs/sdlc/inbox-views/`). 판정은 전부 여기 있고 `InboxPanel`은 그리기만 한다(NFR-1) —
 * 경계값을 렌더링 없이 고정하려는 것이다.
 */

export type InboxMode = 'time' | 'workspace' | 'status'
export type InboxOrder = 'desc' | 'asc'
/** 카드의 내용 — 지시와 답 그대로 | AI가 쓴 요약 (`docs/sdlc/inbox-summary/` FR-1) */
export type InboxContent = 'original' | 'ai'
export interface InboxView { mode: InboxMode; order: InboxOrder; content: InboxContent }

const MODES: readonly InboxMode[] = ['time', 'workspace', 'status']
const ORDERS: readonly InboxOrder[] = ['desc', 'asc']
const CONTENTS: readonly InboxContent[] = ['original', 'ai']

/** 인박스의 한 줄 — 대화이거나, 시작하기 전에 막혀 대화가 없는 맡김이다 (`docs/sdlc/home-dispatch/` FR-7) */
export type InboxEntry = Run | InboxBlocked

export function isBlockedEntry(entry: InboxEntry): entry is InboxBlocked {
  return 'kind' in entry
}

/** 지금 화면 그대로 (FR-3) */
export const DEFAULT_INBOX_VIEW: InboxView = { mode: 'time', order: 'desc', content: 'original' }

/** workspace id → 그 workspace의 repo. 인박스는 workspace를 넘는 목록이라 App이 workspace마다 읽어 내린다(FR-16) */
export type ReposByWorkspace = Readonly<Record<string, readonly Repo[]>>

export const MISSING_WORKSPACE = '(사라진 workspace)'
export const OTHER_REPO = '기타'

/** 끝나지 않은 턴인가 — 돌거나 기다린다 (spec §6). 막힌 맡김은 끝난 것과 같이 다룬다 */
export function isOngoingRun(entry: InboxEntry): boolean {
  return !isBlockedEntry(entry) && isOngoing(inboxCategory(entry))
}

/** 정렬의 기준 시각 — 끝난 때, 막힌 맡김은 막힌 때 */
function endOf(entry: InboxEntry): number {
  return (isBlockedEntry(entry) ? entry.at : entry.endedAt) ?? 0
}

/**
 * 끝난 시각으로 정렬한다 (FR-2). 최신 먼저는 안정 정렬이라 같은 시각은 core가 준 순서 그대로이고, 오래된 먼저는 그 결과를
 * **정확히 뒤집는다** — 같은 시각끼리의 순서까지 뒤집혀 정렬 버튼을 두 번 누르면 제자리다.
 *
 * **도는 대화는 가장 최신으로 친다** (spec §6 FR-21) — 끝난 시각이 없다고 0으로 치면 지금 벌어지는 일이 가장 오래된 일
 * 밑에 깔린다. 그들끼리는 core가 준 순서(도는 것 → 기다리는 것) 그대로다.
 */
export function sortInbox<T extends InboxEntry>(items: readonly T[], order: InboxOrder): T[] {
  const ended = items.filter((r) => !isOngoingRun(r)).sort((a, b) => endOf(b) - endOf(a))
  const latestFirst = [...items.filter(isOngoingRun), ...ended]
  return order === 'desc' ? latestFirst : latestFirst.reverse()
}

/**
 * 카드 머리의 시각 (spec §6 FR-23). 끝난 턴은 끝난 시각 그대로이고, 끝나지 않은 턴은 무엇의 시각인지 말을 붙인다 —
 * 말이 없으면 도는 턴의 시작 시각이 끝난 시각으로 읽힌다.
 */
export function stampOf(run: InboxEntry): { at: number | null; suffix: '시작' | '보냄' | null } {
  if (isBlockedEntry(run)) return { at: run.at, suffix: null }
  if (run.status === 'running') return { at: run.startedAt, suffix: '시작' }
  if (run.status === 'pending') return { at: run.createdAt, suffix: '보냄' }
  return { at: run.endedAt, suffix: null }
}

/**
 * 항목의 repo (FR-6) — 대표 턴의 `cwd`와 경로가 같은 **그 workspace의** 등록 repo. 이어 가는 대화는 작업 디렉토리가 잠기므로
 * 대표 턴의 `cwd`가 곧 뿌리의 `cwd`다. 다른 workspace의 같은 경로 repo를 잡으면 workspace 묶음과 repo 묶음이 어긋난다.
 */
export function repoOfItem(run: InboxEntry, repos: ReposByWorkspace): Repo | null {
  const known = repos[run.workspaceId] ?? []
  // 막힌 맡김에는 작업 디렉토리가 없다 — 이슈에 태그한 repo다
  return isBlockedEntry(run) ? known.find((r) => r.id === run.repoId) ?? null : repoOfCwd(run.cwd, known)
}

/**
 * 홈 대화의 소속·묶음 이름 (`docs/sdlc/home-conversation/` FR-14). 홈 workspace는 사이드바 목록(`workspaces`)에 없으므로 id로 따로
 * 받는다 — 없으면 홈 대화가 `(사라진 workspace)`로 보인다.
 */
export const HOME_LABEL = '홈'

function workspaceName(workspaceId: string, workspaces: readonly Workspace[], homeWorkspaceId: string | null): string {
  if (workspaceId === homeWorkspaceId) return HOME_LABEL
  return workspaces.find((w) => w.id === workspaceId)?.name ?? MISSING_WORKSPACE
}

/** 항목 머리의 소속 (FR-5) — `workspace · repo`, repo를 모르면 workspace만. 홈 대화는 `홈`이다 */
export function sourceLabel(
  run: InboxEntry, workspaces: readonly Workspace[], repos: ReposByWorkspace, homeWorkspaceId: string | null
): string {
  const ws = workspaceName(run.workspaceId, workspaces, homeWorkspaceId)
  const repo = repoOfItem(run, repos)
  return repo ? `${ws} · ${repo.name}` : ws
}

function hasNeedsAnswer(items: readonly InboxEntry[]): boolean {
  return items.some((r) => !isBlockedEntry(r) && inboxCategory(r) === 'needs-answer')
}

export interface RepoGroup {
  /** `repo:<id>` 또는 `other:<workspaceId>` — 접힘을 기억하는 키(FR-14) */
  key: string
  /** null이면 `기타` */
  repo: Repo | null
  label: string
  items: InboxEntry[]
  needsAnswer: boolean
}

export interface WorkspaceGroup {
  /** `ws:<id>` */
  key: string
  /** null이면 목록에 없는 workspace(지워지는 중) */
  workspace: Workspace | null
  label: string
  repos: RepoGroup[]
  count: number
  needsAnswer: boolean
}

/**
 * workspace → repo 두 단으로 묶는다 (FR-6·7). 묶음 순서는 **정렬한 목록에서 첫 항목이 나온 순**이라 정렬을 따른다 —
 * 최신 먼저면 가장 최근에 끝난 대화가 있는 묶음이, 오래된 먼저면 가장 오래 기다린 대화가 있는 묶음이 위다. `기타`는 그
 * workspace 안에서, 사라진 workspace는 그 아래, 홈 대화의 `홈` 묶음은 전체에서 늘 맨 아래다(home-conversation FR-14). 묶음 안은
 * 정렬 그대로다.
 */
export function groupByWorkspace(
  items: readonly InboxEntry[], order: InboxOrder, workspaces: readonly Workspace[], repos: ReposByWorkspace,
  homeWorkspaceId: string | null
): WorkspaceGroup[] {
  const groups: Array<{ workspace: Workspace | null; workspaceId: string; repos: RepoGroup[] }> = []
  const byWorkspace = new Map<string, (typeof groups)[number]>()
  for (const run of sortInbox(items, order)) {
    let group = byWorkspace.get(run.workspaceId)
    if (!group) {
      group = { workspace: workspaces.find((w) => w.id === run.workspaceId) ?? null, workspaceId: run.workspaceId, repos: [] }
      byWorkspace.set(run.workspaceId, group)
      groups.push(group)
    }
    const repo = repoOfItem(run, repos)
    const key = repo ? `repo:${repo.id}` : `other:${run.workspaceId}`
    let repoGroup = group.repos.find((r) => r.key === key)
    if (!repoGroup) {
      repoGroup = { key, repo, label: repo?.name ?? OTHER_REPO, items: [], needsAnswer: false }
      group.repos.push(repoGroup)
    }
    repoGroup.items.push(run)
  }
  const done = groups.map((g): WorkspaceGroup => {
    const sorted = [...g.repos.filter((r) => r.repo !== null), ...g.repos.filter((r) => r.repo === null)]
      .map((r) => ({ ...r, needsAnswer: hasNeedsAnswer(r.items) }))
    return {
      key: `ws:${g.workspaceId}`,
      workspace: g.workspace,
      label: workspaceName(g.workspaceId, workspaces, homeWorkspaceId),
      repos: sorted,
      count: sorted.reduce((n, r) => n + r.items.length, 0),
      needsAnswer: sorted.some((r) => r.needsAnswer)
    }
  })
  const isHome = (g: WorkspaceGroup) => g.key === `ws:${homeWorkspaceId}`
  return [
    ...done.filter((g) => g.workspace !== null),
    ...done.filter((g) => g.workspace === null && !isHome(g)),
    ...done.filter(isHome)
  ]
}

/**
 * 상태별 보기의 묶음 — 카테고리에 맡김의 둘을 더한 것이다 (`docs/sdlc/home-dispatch/dispatch-plan.md` §0의 15). 확인 대기를
 * `완료 · 미확인`에 두면 배지에 세면서 맨 아래에 숨는다.
 */
export type StatusKey = InboxCategory | 'delegation-blocked' | 'delegation-review'

export const STATUS_LABELS: Record<StatusKey, string> = {
  ...CATEGORY_LABELS,
  'delegation-blocked': '맡김 막힘',
  'delegation-review': '확인 대기'
}

/** `reviewing`은 확인 대기인 맡김의 대화 id들이다 */
export function statusKeyOf(entry: InboxEntry, reviewing: ReadonlySet<string>): StatusKey {
  if (isBlockedEntry(entry)) return 'delegation-blocked'
  return reviewing.has(conversationIdOf(entry)) ? 'delegation-review' : inboxCategory(entry)
}

/**
 * 상태별 묶음의 순서 (FR-10) — 손이 필요한 것이 위다. 배지가 세는 것(답변 필요·맡김 막힘·확인 대기·실패·중단됨)이 먼저 오고, 그다음이 지금
 * 도는 것(spec §6 FR-22), 그 아래가 읽기만 하면 되는 것이다. 정렬과 무관하게
 * 고정이다. **모든 카테고리를 담아야 한다** — 빠진 카테고리의 대화는 상태별 보기에서 사라진다(`inboxView.test`가 지킨다).
 */
export const STATUS_ORDER: readonly StatusKey[] = [
  'needs-answer', 'delegation-blocked', 'delegation-review', 'failed', 'interrupted', 'running', 'queued', 'done', 'dropped'
]

export interface StatusGroup {
  /** `status:<묶음>` */
  key: string
  category: StatusKey
  label: string
  items: InboxEntry[]
  needsAnswer: boolean
}

/** 인박스 카테고리로 묶는다 (FR-10). 항목이 없는 카테고리는 묶음이 없고, 묶음 안은 정렬 그대로다. */
export function groupByStatus(items: readonly InboxEntry[], order: InboxOrder, reviewing: ReadonlySet<string>): StatusGroup[] {
  const sorted = sortInbox(items, order)
  return STATUS_ORDER
    .map((category): StatusGroup => {
      const inGroup = sorted.filter((r) => statusKeyOf(r, reviewing) === category)
      return {
        key: `status:${category}`, category, label: STATUS_LABELS[category], items: inGroup, needsAnswer: hasNeedsAnswer(inGroup)
      }
    })
    .filter((g) => g.items.length > 0)
}

/** 대화 id → 정리. 아직 못 읽은 대화는 키가 없다 */
export type InboxDigests = ReadonlyMap<string, InboxDigest>

/**
 * `모두 요약`이 맡길 대화인가 — 요약이 없거나 낡았고, 지금 쓰는 중이 아니다 (inbox-summary FR-6). 도는 대화를 빼는 것은
 * 부르는 쪽이 한다(`InboxPanel` — 여기는 정리만 본다).
 */
export function wantsSummary(digest: InboxDigest): boolean {
  return digest.summarizable && digest.job.state !== 'running' && (digest.summary === null || digest.summary.newerTurns > 0)
}

export interface SummaryLine { label: string | null; text: string }

/** 요약 글을 `한 일 · 결과 · 남은 일`로 가른다. 모델이 모양을 어기면 그 글이 이름 없는 줄로 남는다 — 버리지 않는다 */
export function summaryLines(text: string): SummaryLine[] {
  const lines: SummaryLine[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const found = /^(한 일|결과|남은 일)\s*[::]\s*(.*)$/.exec(line)
    const last = lines.at(-1)
    if (found) lines.push({ label: found[1]!, text: found[2]! })
    else if (last) last.text = last.text ? `${last.text}\n${line}` : line
    else lines.push({ label: null, text: line })
  }
  return lines
}

// ── 기억 (FR-3·14) — 보기 취향이라 core가 아니라 이 장비의 localStorage에 둔다(`dockSections.ts`와 같은 방식) ──

const VIEW_KEY = 'one-desk.inbox.view'
const COLLAPSED_KEY = 'one-desk.inbox.collapsed'

/** 저장소 접근은 막힐 수 있다(사이트 데이터 차단 등) — 그때는 기본값으로 돈다. */
function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? null : JSON.parse(raw)
  } catch {
    return null
  }
}

function writeJson(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* 기억만 못 할 뿐이다 */ }
}

/** 고른 보기와 정렬. 모르는 값(다른 버전이 남긴 것)은 그 칸만 기본이다 */
export function readInboxView(): InboxView {
  const raw = readJson(VIEW_KEY)
  const obj = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  return {
    mode: MODES.find((m) => m === obj.mode) ?? DEFAULT_INBOX_VIEW.mode,
    order: ORDERS.find((o) => o === obj.order) ?? DEFAULT_INBOX_VIEW.order,
    content: CONTENTS.find((c) => c === obj.content) ?? DEFAULT_INBOX_VIEW.content
  }
}

export function writeInboxView(view: InboxView): void {
  writeJson(VIEW_KEY, view)
}

/** 접은 묶음의 키 (`ws:<id>` · `repo:<id>` · `other:<workspaceId>` · `status:<카테고리>`) */
export function readInboxCollapsed(): Set<string> {
  const raw = readJson(COLLAPSED_KEY)
  return new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : [])
}

export function writeInboxCollapsed(keys: ReadonlySet<string>): void {
  writeJson(COLLAPSED_KEY, [...keys])
}
