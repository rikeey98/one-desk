import type { IssueRepository } from '../db/repositories/issue'
import type { DelegationRepository } from '../db/repositories/delegation'
import type { WorktreeRepository } from '../db/repositories/worktree'
import type { IssueStatus } from '@shared/models'

/** 시작한 맡김의 이슈를 완료로 바꾸려 했다 — agent의 MCP `update_issue`와 상세의 상태 칸이 같은 문장을 받는다 */
export const DELEGATED_CLOSE_VIA_REVIEW = '맡긴 이슈는 확인하고 닫기로 닫습니다'
/** 치울 것(준비 중인 일·worktree)이 남은 맡김이다 */
export const DELEGATED_WITHDRAW_FIRST = '맡긴 이슈입니다 — 먼저 맡김을 거두세요'

/**
 * 맡긴 이슈를 완료로 바꾸거나 지우는 쓰기의 가드 (`docs/sdlc/delegated-issues/` spec FR-8·FR-21).
 *
 * **core가 이슈 저장소의 맨 바깥에 한 번 씌워 IPC 표면과 MCP `deps`가 같이 받는다** — 한쪽만 받으면 agent가 MCP로 `done`을 찍거나
 * (지시문의 "상태는 바꾸지 마세요"는 안내일 뿐이다) 사람이 worktree가 남은 이슈를 지운다.
 *
 * - 시작한 맡김의 이슈 → `done`으로의 쓰기를 거부한다. 닫는 길은 `확인하고 닫기` 하나이고 그 흐름은 **감싸지 않은** 저장소로 쓴다.
 * - 준비 중이거나 worktree가 남은 맡김 → 거부한다. 지나가게 두면 그 worktree의 주인이 사라진다.
 * - 아직 아무것도 만들지 않은 맡김 → 쓰기를 통과시키고 맡김을 지운다. 다른 대화에서 이미 처리한 경우다.
 *
 * `delegations`는 알림이 붙은 것을 넘긴다 — 지운 맡김을 화면이 알아야 한다.
 */
export function guardDelegated(
  issues: IssueRepository,
  deps: { delegations: Pick<DelegationRepository, 'ofIssue' | 'remove'>; worktrees: Pick<WorktreeRepository, 'liveOfIssue'> }
): IssueRepository {
  /** 치울 것이 없는 맡김이면 그 id를 돌려준다(쓰기 뒤에 지운다). 맡김이 없으면 null. 막아야 하면 던진다 */
  function disposable(issueId: string, onStarted: string): string | null {
    const found = deps.delegations.ofIssue(issueId)
    if (!found) return null
    if (found.stage === 'started') throw new Error(onStarted)
    if (found.stage === 'preparing' || deps.worktrees.liveOfIssue(issueId) !== null) throw new Error(DELEGATED_WITHDRAW_FIRST)
    return found.id
  }
  const closes = (status: IssueStatus | undefined): boolean => status === 'done'

  return {
    ...issues,
    update(input) {
      const drop = closes(input.status) ? disposable(input.id, DELEGATED_CLOSE_VIA_REVIEW) : null
      const updated = issues.update(input)
      if (drop !== null) deps.delegations.remove(drop)
      return updated
    },
    updateIfUnchanged(input) {
      // 충돌로 끝날 저장이어도 먼저 본다 — 거부는 "지금 값이 무엇이든 이 길로는 닫지 못한다"다
      const drop = closes(input.status) ? disposable(input.id, DELEGATED_CLOSE_VIA_REVIEW) : null
      const result = issues.updateIfUnchanged(input)
      if (result.ok && drop !== null) deps.delegations.remove(drop)
      return result
    },
    remove(id) {
      const drop = disposable(id, DELEGATED_WITHDRAW_FIRST)
      // 알림이 붙은 저장소로 먼저 지운다 — 이슈를 지우면 cascade가 맡김을 조용히 지워 화면이 모른다
      if (drop !== null) deps.delegations.remove(drop)
      issues.remove(id)
    }
  }
}
