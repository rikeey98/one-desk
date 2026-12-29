import { useEffect, useRef, type RefObject } from 'react'

/** 상세를 닫는다 — 대기 중인 저장을 흘려보내고, 실패나 충돌이면 닫지 않는다. 닫혔으면 true */
export type CloseDetail = () => Promise<boolean>

/**
 * 닫는 중에 또 부르면 같은 닫기를 돌려준다. App의 여닫기는 같은 id에 토글이라, 느린 저장을 기다리는 동안 Esc를 두 번 누르면
 * 닫혔다가 곧바로 다시 열린다.
 */
export function useSingleClose(close: CloseDetail): CloseDetail {
  const running = useRef<Promise<boolean> | null>(null)
  return () => running.current ??= close().finally(() => { running.current = null })
}

/**
 * 패널에서 상세를 닫는 길 하나 (docs/sdlc/right-tabs/ FR-7·FR-10). `목록으로`·Esc·단축키가 전부 이것을 부른다 — 곧바로 `onOpen`으로
 * 접으면 상세가 언마운트되며 낸 충돌이 사라진 컴포넌트에 떨어져 말없이 버려진다.
 *
 * 상세 밖에서 누른 Esc도 여기서 듣는다(상세 안의 것은 상세가 먼저 받아 전파를 막는다). 보이는 패널(`active`)만 듣는다 — 숨은 탭의
 * 항목이 닫히면 돌아왔을 때 사라져 있다 (FR-23).
 *
 * 닫힌 뒤 포커스가 갈 곳을 잃었으면(누른 단추나 편집칸이 사라졌으면) 보던 줄로 돌려준다. 다른 곳에 있던 포커스는 건드리지 않는다.
 */
export function useDetailClose(openId: string | null, onOpen: (id: string) => void, active: boolean) {
  /** 저장할 것이 있는 상세가 올린다. 비어 있으면(훑기 카드) 곧바로 닫는다 */
  const closeRef = useRef<CloseDetail | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const lastOpen = useRef<string | null>(openId)

  useEffect(() => {
    const closed = lastOpen.current
    lastOpen.current = openId
    if (openId !== null || closed === null) return
    if (document.activeElement !== null && document.activeElement !== document.body) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(closed)}"]`)
    const target = row ?? listRef.current?.closest<HTMLElement>('section') ?? null
    target?.focus({ preventScroll: true })
  }, [openId])

  async function requestClose(): Promise<boolean> {
    if (openId === null) return true
    if (closeRef.current) return closeRef.current()
    onOpen(openId)
    return true
  }

  const latestClose = useRef(requestClose)
  latestClose.current = requestClose
  const listening = active && openId !== null
  useEffect(() => {
    if (!listening) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) void latestClose.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [listening])

  return { closeRef: closeRef as RefObject<CloseDetail | null>, listRef, requestClose }
}
