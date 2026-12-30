import { reservationOf } from './Transcript'
import type { Conversation } from '../conversation'
import type { Run } from '@shared/models'

/** 입력부가 보는 대화의 지금 (`docs/sdlc/conversation-timeline/` spec FR-28·FR-30) */
export interface ComposerState {
  /** 대화당 예약은 하나다 — 이미 있으면 전송을 잠근다 (설계 §3-2) */
  reserved: boolean
  /** 도는 턴. 대화의 활성 턴 중 running이다(`docs/sdlc/conversation-fixes/` FR-3 — 예약이 있어도 도는 턴이 먼저다) */
  running: Run | null
  /** 예약 — 뿌리가 아닌 pending 턴 */
  reservation: Run | null
  /** 첫 지시(뿌리 턴)가 슬롯을 기다리는 중이다 */
  waitingFirst: boolean
}

export function composerStateOf(conversation: Conversation | null): ComposerState {
  if (!conversation) return { reserved: false, running: null, reservation: null, waitingFirst: false }
  return {
    reserved: conversation.runs.some((r) => r.status === 'pending'),
    running: conversation.active?.status === 'running' ? conversation.active : null,
    reservation: reservationOf(conversation),
    waitingFirst: conversation.runs.some((r) => r.id === conversation.id && r.status === 'pending')
  }
}

/** 예약 칩에 보일 지시 — 첫 줄만. 전체는 칩의 title로 읽는다 (spec FR-30). */
function firstLineOf(text: string): string {
  return text.trim().split('\n')[0] ?? ''
}

/** 입력칸 위의 안내 셋 — 예약 · 기다리는 첫 지시 · 끝낸 대화. workspace의 입력부와 홈의 입력칸이 같이 쓴다 */
export function ComposerNotices({ state, closed, onCancel }: {
  state: Pick<ComposerState, 'running' | 'reservation' | 'waitingFirst'>
  closed: boolean
  onCancel: (runId: string) => void
}) {
  const { running, reservation, waitingFirst } = state
  return (
    <>
      {reservation && (
        // 예약은 대화록이 아니라 여기다 (FR-30, intent D3) — 시작된 뒤에야 대화록에 나타난다.
        // live region이다: 전송이 잠긴 이유를 입력부만 보는 사람도 읽어야 한다. 그래서 이 줄은
        // 상태가 바뀔 때만 바뀐다 — 흐르는 시간 같은 것을 넣지 않는다(NFR-4).
        <div role="status" className="composer-queue">
          {/* e2e가 `getByText('대기 중')`으로 잡는다 — 단독 span이어야 이것 하나에만 걸린다. */}
          <span className="composer-queue-label">대기 중</span>
          <span className="composer-queue-prompt" title={reservation.userPrompt}>
            {firstLineOf(reservation.userPrompt)}
          </span>
          <span className="composer-queue-reason">
            {running ? '앞 턴이 끝나면 보냅니다' : '실행 슬롯이 비면 보냅니다'}
          </span>
          <button type="button" onClick={() => onCancel(reservation.id)}>예약 취소</button>
        </div>
      )}
      {waitingFirst && (
        // 첫 지시는 대화록에 남는다(§6 우려 1) — 대화록이 비면 무엇이 걸려 있는지 보이지 않는다.
        // 여기서는 왜 보낼 수 없는지만 말한다.
        <div role="status" className="composer-note">
          첫 지시가 실행을 기다리는 중입니다 — 시작된 뒤에 다음 지시를 보낼 수 있습니다
        </div>
      )}
      {closed && (
        // 끝낸 대화에 보내면 종료가 풀린다(lifecycle FR-13) — 그 사실을 헤더 부제의 "끝낸 대화"만 말하던 것을 입력부도
        // 말한다(conversation-issue spec §8의 1). 막지는 않는다: 보내는 것이 곧 다시 여는 것이다.
        <div role="note" className="composer-note">
          끝낸 대화입니다 — 보내면 다시 열립니다
        </div>
      )}
    </>
  )
}
