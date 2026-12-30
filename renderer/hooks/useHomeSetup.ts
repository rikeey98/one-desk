import { useCallback, useEffect, useState } from 'react'
import { useClient } from '../client/ClientProvider'
import { useItemChanged } from './useItemChanged'
import type { HomeSetup } from '@shared/models'

/**
 * 홈이 준비 화면을 세울지 정하는 값 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-9a). 홈이 보일 때만 읽고, 사이드바의 폼으로 워크스페이스나
 * repo를 등록하면 바뀜 알림으로 다시 읽는다 — 홈에 남은 채 등록한다.
 */
export function useHomeSetup(active: boolean): { setup: HomeSetup | null; error: string | null } {
  const client = useClient()
  const [setup, setSetup] = useState<HomeSetup | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setSetup(await client.home.setup())
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [client])

  useEffect(() => { if (active) void refresh() }, [active, refresh])
  useItemChanged(active ? null : undefined, 'workspace', refresh)
  useItemChanged(active ? null : undefined, 'repo', refresh)
  return { setup, error }
}
