import { useCallback, useEffect, useRef, useState } from 'react'
import { useClient } from '../client/ClientProvider'
import type { SummarySettings } from '@shared/models'

/**
 * 인박스 요약을 누가 어느 모델로 쓰나 (docs/sdlc/inbox-summary/ FR-17·18). 앱 전체에 하나라 앱 설정에서 읽고 쓴다.
 *
 * 인박스를 열 때마다 다시 읽는다 — 그 사이 설정 앱 탭에서 `요약 모델`을 고쳤을 수 있다(claude 모델은 같은 값이다).
 * 고르면 화면에 먼저 반영하고 저장한다. 저장이 실패하면 이유를 말하고 저장된 값으로 되돌린다.
 *
 * @param open 인박스 화면이 떠 있는지
 */
export function useSummarySettings(open: boolean) {
  const client = useClient()
  const [settings, setSettings] = useState<SummarySettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 저장이 잇달아 나가면 먼저 떠난 응답이 늦게 돌아와 새 값을 덮지 않게 한다
  const latest = useRef(0)

  const read = useCallback(async (keepError: boolean) => {
    const turn = ++latest.current
    try {
      const saved = await client.settings.summarySettings()
      if (turn !== latest.current) return
      setSettings(saved)
      if (!keepError) setError(null)
    } catch (err) {
      if (turn === latest.current) setError(err instanceof Error ? err.message : String(err))
    }
  }, [client])

  useEffect(() => {
    if (open) void read(false)
  }, [open, read])

  const save = useCallback((next: SummarySettings) => {
    const turn = ++latest.current
    setError(null)
    setSettings(next)
    client.settings.setSummarySettings(next)
      .then((saved) => { if (turn === latest.current) setSettings(saved) })
      .catch((err: unknown) => {
        if (turn !== latest.current) return
        setError(err instanceof Error ? err.message : String(err))
        void read(true)
      })
  }, [client, read])

  return { settings, save, error }
}
