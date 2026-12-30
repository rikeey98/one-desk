import { DELEGATION_PHASE_LABELS } from '../delegationPhase'
import { splitTitleBody } from '../titleBody'
import type { DelegationView, DispatchTarget, DispatchTargets, HandInput, TaskProposal } from '@shared/models'

/** 사람이 줄에서 고친 것 — 없는 칸은 agent가 적은 그대로다 */
export interface RowEdit {
  title?: string
  body?: string
  repoId?: string
  /** 이미 있는 이슈를 맡기지 않고 새 이슈로 만든다 */
  asNew?: boolean
}

export interface RowContext {
  targets: DispatchTargets
  /** 이슈 id → 맡김. 이미 맡긴 이슈인지와 그 단계를 말한다 */
  delegated: ReadonlyMap<string, Pick<DelegationView, 'phase'>>
  /** repo id → git에 물어야 아는, 맡길 수 없는 까닭. 아직 묻는 중이면 키가 없다 */
  repoReasons: Readonly<Record<string, string | null>>
}

/** 제안 하나를 그릴 줄 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-16~19) */
export interface TaskRow {
  proposal: TaskProposal
  status: 'pending' | 'delegated' | 'issue-only' | 'declined'
  title: string
  body: string
  /** 고른 repo. null이면 사람이 골라야 한다 */
  target: DispatchTarget | null
  /** repo를 바꿀 수 있는 workspace. 이미 있는 이슈의 repo는 그 이슈의 workspace 안에서만 고른다. null이면 어디든 */
  repoScope: string | null
  /** 이슈에 이미 repo가 붙어 있어 바꿀 수 없다 */
  repoFixed: boolean
  /** 새로 만들지 않고 맡길 이슈 */
  existing: NonNullable<TaskProposal['existingIssue']> | null
  /** 제목 아래의 한 줄 */
  note: string | null
  /** `맡기기`가 이 줄을 센다 */
  counts: boolean
  /** 맡기려면 그 workspace의 자동 실행을 켜야 한다 */
  enables: boolean
}

/** 그 workspace의 자동 실행이 꺼져 있다는 글. 켜져 있으면 null */
export function autoOffNote(target: DispatchTarget): string | null {
  if (target.auto === 'on') return null
  return target.auto === 'off'
    ? `${target.workspaceName}의 자동 실행이 꺼져 있습니다`
    : `${target.workspaceName}의 자동 실행이 연속 실패로 멈췄습니다`
}

export const BLOCKED_TEXT: Record<NonNullable<DispatchTargets['blocked']>, string> = {
  model: '자동 모델을 정해야 합니다',
  limit: '동시 실행 상한이 1이라 맡긴 일이 돌지 않습니다'
}

export const targetLabel = (target: DispatchTarget): string => `${target.workspaceName} · ${target.name}`

/** 맡길 수 없는 까닭 — 값만 봐도 아는 것과 git이 답한 것 */
export function reasonOf(target: DispatchTarget, reasons: RowContext['repoReasons']): string | null {
  return target.reason ?? reasons[target.repoId] ?? null
}

export function taskRow(proposal: TaskProposal, edit: RowEdit, ctx: RowContext): TaskRow {
  const { payload } = proposal
  // 완료된 이슈에는 맡기지 않는다 — 지워진 것과 같이 새 이슈로 만든다 (agent-proposals §8의 7과 같은 규칙)
  const existing = !edit.asNew && proposal.existingIssue && proposal.existingIssue.status !== 'done' ? proposal.existingIssue : null
  const taggedRepo = existing && existing.repoIds.length === 1 ? existing.repoIds[0]! : null
  const wanted = taggedRepo ?? edit.repoId ?? (payload.confident ? payload.candidates[0]?.repoId : undefined)
  const found = ctx.targets.repos.find((r) => r.repoId === wanted) ?? null
  const crowded = existing !== null && existing.repoIds.length > 1
  const target = crowded || (found && existing && found.workspaceId !== existing.workspaceId) ? null : found

  const row = {
    proposal,
    title: existing?.title ?? edit.title ?? payload.title,
    body: edit.body ?? payload.body,
    target, existing,
    repoScope: existing?.workspaceId ?? null,
    repoFixed: existing !== null && existing.repoIds.length > 0
  }
  const settled = (status: TaskRow['status']): TaskRow => ({ ...row, status, note: null, counts: false, enables: false })
  if (proposal.status === 'accepted') return settled(payload.result?.delegated === false ? 'issue-only' : 'delegated')
  if (proposal.status === 'declined') return settled('declined')

  const uncounted = (note: string | null): TaskRow => ({ ...row, status: 'pending', note, counts: false, enables: false })
  const delegation = existing ? ctx.delegated.get(existing.id) : undefined
  if (delegation) return uncounted(`이미 맡긴 이슈 · ${DELEGATION_PHASE_LABELS[delegation.phase]}`)
  if (crowded) return uncounted(`이미 있는 이슈 · repo 태그가 ${existing.repoIds.length}개라 맡길 수 없습니다`)
  if (!target) return uncounted(existing ? '이미 있는 이슈' : null)
  const reason = reasonOf(target, ctx.repoReasons)
  if (reason !== null) return uncounted(reason)
  const note = [existing ? '이미 있는 이슈' : null, autoOffNote(target)].filter((part) => part !== null).join(' · ')
  return { ...row, status: 'pending', note: note || null, counts: row.title.trim() !== '', enables: target.auto !== 'on' }
}

/** 줄들 아래의 버튼. 기다리는 줄이 없으면 버튼도 없다 */
export function handLabel(rows: readonly TaskRow[], blocked: DispatchTargets['blocked']): { label: string; disabled: boolean } | null {
  if (!rows.some((r) => r.status === 'pending')) return null
  const counted = rows.filter((r) => r.counts)
  const base = counted.length > 1 ? `${counted.length}개 맡기기` : '맡기기'
  return { label: counted.some((r) => r.enables) ? `켜고 ${base}` : base, disabled: counted.length === 0 || blocked !== null }
}

/** 줄 하나를 core에 넘길 모양. repo를 고르지 않았으면 null */
export function handInput(row: TaskRow, delegate: boolean): HandInput | null {
  if (!row.target) return null
  return {
    title: row.title, body: row.body, repoId: row.target.repoId, existingIssueId: row.existing?.id ?? null,
    delegate, enableWorkspace: delegate && row.enables
  }
}

/** 제안만 한 턴의 답은 그리지 않는다 — 줄이 답이다. 다른 말이 섞였으면 그린다 (FR-16) */
export function hidesAnswer(answer: string, proposals: number): boolean {
  return proposals > 0 && /^제안했습니다\.?$/.test(answer.trim())
}

/** 고르기 목록이 찾기 전에 보이는 수 */
export const PICK_RECENT = 5

/**
 * repo 고르기의 줄. 찾지 않으면 `first`(제안의 후보)와 최근에 맡긴 것, 모자라면 이름순으로 채운다. 찾으면 전체에서 이름 · 워크스페이스가
 * 맞는 것이다 — 낱말이 여럿이면 전부 맞아야 한다(`회사 api`).
 */
export function pickRows(repos: readonly DispatchTarget[], query: string, first: readonly string[] = []): DispatchTarget[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter((w) => w !== '')
  if (words.length > 0) {
    return repos.filter((r) => {
      const text = `${r.workspaceName} ${r.name}`.toLowerCase()
      return words.every((w) => text.includes(w))
    })
  }
  const head = first.flatMap((id) => repos.find((r) => r.repoId === id) ?? [])
  const rest = repos.filter((r) => !head.includes(r))
    .sort((a, b) => (b.lastDelegatedAt ?? 0) - (a.lastDelegatedAt ?? 0) || a.name.localeCompare(b.name))
  return [...head, ...rest.slice(0, PICK_RECENT)]
}

/** 제목으로 쓸 수 있는 길이 — core의 상한과 같다 */
const TITLE_MAX = 200

/**
 * 미리 고른 repo로 보내는 글 → 제목과 본문 (FR-20). 첫 줄이 제목이고, 첫 줄이 너무 길면 앞부분만 제목으로 쓰고 글 전체를 본문에 둔다 —
 * 거절하면 사람이 줄바꿈을 넣어야 한다.
 */
export function splitTask(text: string): { title: string; body: string } {
  const { title, body } = splitTitleBody(text)
  return title.length > TITLE_MAX ? { title: title.slice(0, TITLE_MAX).trimEnd(), body: text.trim() } : { title, body }
}
