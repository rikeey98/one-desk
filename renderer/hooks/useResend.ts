import { useState } from 'react'
import { useClient } from '../client/ClientProvider'
import { resendInput } from '../resend'
import type { Run } from '@shared/models'

/**
 * 다시 보내기 (`docs/sdlc/conversation-timeline/` spec FR-43) — 그 턴의 지시·맥락·조건
 * **그대로** 이 대화에 새 턴을 잇는다. 인박스의 "다시 실행"은 새 대화를 열어 조건을 잃는다
 * — 하는 일이 달라 이름도 다르다. 보내는 입력은 `renderer/resend.ts`다(파일 맥락을 거르는 규칙이 거기 있다).
 *
 * 나갔으면 true다. 실패하면 이유를 보이고 false를 돌려준다 — 대화록의 버튼이 다시 풀린다.
 */
export function useResend(conversationId: string | null, onStarted: (run: Run) => void) {
  const client = useClient()
  const [error, setError] = useState<string | null>(null)

  async function resend(run: Run): Promise<boolean> {
    if (conversationId === null) return false
    setError(null)
    try {
      onStarted(await client.runs.resume(resendInput(conversationId, run)))
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    }
  }
  return { error, resend }
}
