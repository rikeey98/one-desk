import type { DelegationPhase, DelegationPolicy, DelegationPolicyInput, DelegationView, WorktreeChanges } from '@shared/models'

/**
 * 맡김의 단계 이름 (`docs/sdlc/delegated-issues/` spec NFR-9). 띠 · 목록 줄 · 홈이 이 한 표를 쓴다 — 따로 적으면 같은 단계를 화면마다
 * 다른 말로 부른다(`runStatus.ts`·`permission.ts`와 같은 이유).
 */
export const DELEGATION_PHASE_LABELS: Record<DelegationPhase, string> = {
  queued: '기다림',
  preparing: '준비 중',
  running: '도는 중',
  'needs-answer': '답변 필요',
  review: '확인 대기',
  blocked: '막힘'
}

/** 홈의 `맡긴 일` 줄이 보이는 순서 */
export const DELEGATION_PHASE_ORDER: readonly DelegationPhase[] = ['queued', 'preparing', 'running', 'needs-answer', 'review', 'blocked']

/** 변경 요약 한 줄 — `one-desk/1a2b3c4d · 파일 3 · +42 −7 · 커밋 1` (spec §5). 바이너리와 커밋 안 한 변경은 있을 때만 붙는다 */
export function changesText(changes: WorktreeChanges): string {
  const parts = [changes.branch, `파일 ${changes.files}`, `+${changes.added} −${changes.deleted}`]
  if (changes.binary > 0) parts.push(`바이너리 ${changes.binary}`)
  parts.push(`커밋 ${changes.commits}`)
  if (changes.dirty) parts.push('커밋 안 한 변경 있음')
  return parts.join(' · ')
}

/**
 * 막힌 까닭을 띠의 한 줄과 접어 둘 나머지로 가른다 — 준비 명령의 출력 끝은 수천 자다 (spec FR-37).
 * 첫 줄이 길면 그것도 자른다(띠는 한 줄이다).
 */
export const BLOCKED_HEAD_CHARS = 120
export function splitBlocked(message: string): { head: string; rest: string | null } {
  const trimmed = message.trim()
  const newline = trimmed.indexOf('\n')
  const first = newline < 0 ? trimmed : trimmed.slice(0, newline)
  if (first.length > BLOCKED_HEAD_CHARS) return { head: `${first.slice(0, BLOCKED_HEAD_CHARS)}…`, rest: trimmed }
  const rest = newline < 0 ? '' : trimmed.slice(newline + 1).trim()
  return { head: first, rest: rest === '' ? null : rest }
}

/** 목록 줄의 `맡김` 표식이 `title`·`aria-description`으로 말하는 것 — 단계와, 돌지 않는 까닭 */
export function chipDescription(view: Pick<DelegationView, 'phase' | 'idle'>): string {
  const phase = DELEGATION_PHASE_LABELS[view.phase]
  return view.idle ? `${phase} · ${view.idle.reason}` : phase
}

/**
 * 전체 허용으로 **올리는** 저장인가 — 그때만 경고하고 두 번 누르게 한다 (spec FR-33). 이미 전체 허용인 workspace에서 켜고 끄는
 * 것까지 물으면 사람이 확인 자체를 읽지 않게 된다(실행 기본값 절과 같은 규칙).
 */
export function raisesDelegationToFull(saved: Pick<DelegationPolicy, 'permission'>, draft: DelegationPolicyInput): boolean {
  return draft.permission === 'full' && saved.permission !== 'full'
}
