import type { QueueSnapshot } from '@shared/models'

/** 자동 턴을 꺼낸 뒤에도 사람의 몫으로 남길 슬롯 */
export const SLOTS_KEPT_FOR_PEOPLE = 1

/**
 * 지금 맡긴 이슈를 하나 더 꺼낼 수 있는가 (`docs/sdlc/delegated-issues/` spec FR-25).
 *
 * 빈 자리 = 상한 − 도는 것 − 기다리는 것 − 준비 중인 맡김. **꺼낸 뒤에도 하나가 비어야 한다** — 그때 사람이 보낸 턴이 곧바로
 * 시작한다. 큐는 턴의 출처를 모르고 이 규칙은 그것을 알 필요가 없다. 준비 중인 맡김은 아직 큐에 없지만 곧 슬롯을 쓴다.
 * 상한이 1이면 자동 턴은 돌지 않는다.
 */
export function hasRoom(snapshot: Pick<QueueSnapshot, 'running' | 'limit' | 'waiting'>, preparing: number): boolean {
  return snapshot.limit - snapshot.running - snapshot.waiting - preparing > SLOTS_KEPT_FOR_PEOPLE
}
