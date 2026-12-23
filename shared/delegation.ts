import { representativeTurn } from './inbox'
import type { DelegationPhase, DelegationStage, RunStatus } from './models'

/**
 * 화면이 보는 맡김의 단계 (`docs/sdlc/delegated-issues/` spec FR-4).
 *
 * 시작하기 전(`queued`·`preparing`·`blocked`)은 저장한 단계 그대로이고, 시작한 뒤는 **그 대화의 턴에서 파생한다** —
 * 답변 필요와 실패를 따로 저장하면 인박스·배지가 보는 턴(`representativeTurn`)과 갈린다. 사람이 그 대화에 이어 보낸 턴도
 * 같은 판정을 탄다(되돌려 보내면 다시 `running`, 끝나면 `review`).
 *
 * **입력은 최신순이다**(`representativeTurn`과 같다). core의 홈 요약과 렌더러가 이 한 함수를 쓴다.
 */
export function phaseOf(
  stage: DelegationStage,
  turnsLatestFirst: ReadonlyArray<{ status: RunStatus; needsAnswer: boolean; startedAt: number | null }>
): DelegationPhase {
  if (stage !== 'started') return stage
  if (turnsLatestFirst.some((t) => t.status === 'running' || t.status === 'pending')) return 'running'
  const turn = representativeTurn(turnsLatestFirst)
  // 시작했다는데 턴이 없다 — 대화의 행이 사라졌다. 확인할 것이 없으니 막힘이다
  if (!turn) return 'blocked'
  if (turn.needsAnswer) return 'needs-answer'
  if (turn.status === 'failed' || turn.status === 'interrupted') return 'blocked'
  return 'review'
}
