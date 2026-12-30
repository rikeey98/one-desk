import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'

/**
 * 찾기 칸이 있는 고르기 풍선의 여닫기와 키보드 — 워크스페이스 바꾸기(docs/sdlc/sidebar-switcher/)와 홈의 repo 고르기가 같이 쓴다.
 * 무엇을 고르는지는 부른 쪽이 정하고, 여기에는 여닫기 · 강조한 줄 · 바깥 누름 · Esc만 있다.
 */
export function usePickerPopover() {
  const [open, setOpen] = useState(false)
  const [query, setQueryText] = useState('')
  // 강조한 줄. null은 아직 움직이지 않은 것이다 — 처음 강조할 줄은 부른 쪽이 정한다
  const [active, setActive] = useState<number | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const baseId = useId()

  // 포커스는 띄운 뒤에 준다 — `autoFocus`는 풍선이 아직 숨어 있을 때 불려 아무 일도 하지 않는다
  useLayoutEffect(() => {
    if (!open) return
    box.current?.togglePopover?.(true)
    search.current?.focus()
  }, [open])

  function close(refocus: boolean) {
    setOpen(false)
    setQueryText('')
    setActive(null)
    if (refocus) trigger.current?.focus()
  }
  const latestClose = useRef(close)
  latestClose.current = close

  // 바깥을 누르면 닫는다 — 단추 자신은 토글이 맡는다
  useEffect(() => {
    if (!open) return
    function onPointerDown(e: Event) {
      const target = e.target as Node | null
      if (target && (box.current?.contains(target) || trigger.current?.contains(target))) return
      latestClose.current(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => { document.removeEventListener('pointerdown', onPointerDown) }
  }, [open])

  const rowId = (index: number) => `${baseId}-row-${index}`

  return {
    open, query, trigger, box, search, close, rowId,
    listId: `${baseId}-list`,
    setQuery(text: string) { setQueryText(text); setActive(null) },
    toggle() { if (open) close(false); else setOpen(true) },
    setActive,
    activeIndex: (count: number, start: number) => Math.min(active ?? start, Math.max(0, count - 1)),

    /** 찾기 칸의 ↑↓와 Enter */
    onSearchKeyDown(e: KeyboardEvent, count: number, activeIndex: number, pick: (index: number) => void) {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        if (count > 0) setActive((activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + count) % count)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        if (count > 0) pick(activeIndex)
      }
    },

    /** Esc는 안쪽부터 푼다 — 풍선만 닫고 열린 이슈까지 닫지 않는다 */
    onEscape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || !open) return
      e.preventDefault()
      e.stopPropagation()
      close(true)
    }
  }
}

/** 고른 줄이 스크롤 밖이면 보이게 한다(jsdom에는 scrollIntoView가 없다) */
export function useRowInView(open: boolean, rowId: string) {
  useEffect(() => {
    if (open) document.getElementById(rowId)?.scrollIntoView?.({ block: 'nearest' })
  }, [open, rowId])
}
