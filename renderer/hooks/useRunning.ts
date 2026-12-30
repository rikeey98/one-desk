import { useCallback, useEffect, useRef, useState } from 'react'
import { useClient } from '../client/ClientProvider'
import type { HomeRunning } from '@shared/models'

/** 도는 턴이 있는 동안 다시 읽는 주기 — 지금 도는 도구와 글이 바뀐다. run 이벤트마다 긁지 않는다 */
export const RUNNING_REFRESH_MS = 2000

/**
 * 돌고 있는 턴 전부 — 에이전트 현황 패널의 `지금 동작` (`docs/sdlc/agent-status/` FR-4). 워크스페이스를 넘어 읽으므로 패널이 열린
 * 동안만 부른다. run이 바뀌거나 슬롯이 바뀌면, 그리고 도는 것이 있는 동안 2초마다 다시 읽는다.
 */
export function useRunning(): { running: HomeRunning[] | null; error: string | null } {
  const client = useClient()
  const [running, setRunning] = useState<HomeRunning[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 늦게 온 옛 응답이 새 것을 덮지 않게 — 타이머와 이벤트가 겹치면 요청이 교차한다
  const seq = useRef(0)

  const refresh = useCallback(async () => {
    const mine = ++seq.current
    try {
      const next = await client.home.running()
      if (mine !== seq.current) return
      setRunning(next)
      setError(null)
    } catch (err) {
      if (mine === seq.current) setError(err instanceof Error ? err.message : String(err))
    }
  }, [client])

  useEffect(() => {
    void refresh()
    const offs = [client.events.onRunUpdate(() => { void refresh() }), client.events.onQueueUpdate(() => { void refresh() })]
    return () => { for (const off of offs) off() }
  }, [client, refresh])

  const busy = (running?.length ?? 0) > 0
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => { void refresh() }, RUNNING_REFRESH_MS)
    return () => clearInterval(timer)
  }, [busy, refresh])

  return { running, error }
}
