import type { Delegation, DelegationView, InboxBlocked, InboxCounts, Issue, Run } from '@shared/models'
import type { RunRepository } from './db/repositories/run'

/**
 * 인박스 = 대화 + 맡김 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-7, `review-spec.md` FR-1·FR-2).
 *
 * 저장소의 `inbox`·`inboxCounts`는 run만 본다. 맡김은 둘을 더한다:
 * - **확인 대기**인 대화는 확인 표시와 무관하게 목록에 남고 배지에 센다 — 내리는 길은 닫기와 거두기뿐이다. 그 대화의 대표 턴은
 *   배지에 세지 않는 카테고리(완료·취소)뿐이라 두 번 세지 않는다(`phaseOf`의 `review`가 그렇다, `inbox.test`가 지킨다).
 * - **시작하기 전에 막힌** 맡김은 대화가 없어 따로 온다. 시작한 뒤의 실패는 그 대화가 이미 `실패`로 센다.
 */
export interface InboxReaderDeps {
  runs: Pick<RunRepository, 'inbox' | 'inboxCounts'>
  /** 모든 workspace의 맡김 */
  delegations(): DelegationView[]
  /** 단계가 `blocked`인 행 — 시작한 맡김은 들지 않는다 */
  blocked(): Delegation[]
  issueOf(id: string): Pick<Issue, 'title' | 'repoIds'> | null
}

export function createInboxReader(deps: InboxReaderDeps) {
  const reviewing = () => deps.delegations().filter((d) => d.phase === 'review' && d.conversationId !== null)

  return {
    list: (): Run[] => deps.runs.inbox(reviewing().map((d) => d.conversationId!)),

    /** 막힌 순서대로가 아니라 최근에 막힌 것부터 — 대화 목록과 같은 방향이다 */
    blocked(): InboxBlocked[] {
      return deps.blocked().map((d): InboxBlocked => {
        const issue = deps.issueOf(d.issueId)
        return {
          kind: 'delegation-blocked', id: `blocked:${d.issueId}`, issueId: d.issueId, workspaceId: d.workspaceId,
          repoId: issue?.repoIds.length === 1 ? issue.repoIds[0]! : null,
          title: issue?.title ?? '', reason: d.message ?? '', at: d.updatedAt
        }
      }).sort((a, b) => b.at - a.at)
    },

    /** 배지 — 이 수가 홈의 `확인할 일 N개`이기도 하다 (dispatch FR-3) */
    counts(): InboxCounts {
      const counts = deps.runs.inboxCounts()
      const byWorkspace = { ...counts.byWorkspace }
      let { total } = counts
      for (const { workspaceId } of [...reviewing(), ...deps.blocked()]) {
        byWorkspace[workspaceId] = (byWorkspace[workspaceId] ?? 0) + 1
        total += 1
      }
      return { total, byWorkspace }
    }
  }
}
