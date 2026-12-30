import { inboxCategory, inboxTurn } from '@shared/inbox'
import type { Run, TaskProposal } from '@shared/models'

/**
 * 제안에 다 답한 홈 대화는 확인한 것으로 친다 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-19) — 안 그러면 할 일을 적을 때마다 인박스에
 * `완료 · 미확인`이 하나씩 쌓인다.
 *
 * 마지막 턴이 **제안을 낸 턴**일 때만이다: 그 뒤에 물은 것의 답까지 읽었다고 볼 근거는 없다. 받기 · 그만두기 · 턴의 끝이 이 한 함수를
 * 부른다 — 제안은 턴이 끝나기 전에 오므로 어느 쪽이 마지막이 될지 모른다.
 */
export function homeConversationSettled(turnsOldestFirst: readonly Run[], tasks: readonly TaskProposal[]): boolean {
  const latestFirst = [...turnsOldestFirst].reverse()
  const turn = inboxTurn(latestFirst)
  if (!turn || inboxCategory(turn) !== 'done') return false
  return tasks.some((t) => t.runId === turn.id) && tasks.every((t) => t.status !== 'pending')
}
