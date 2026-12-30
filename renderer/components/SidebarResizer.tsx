import { useEffect, useRef, type KeyboardEvent } from 'react'
import { clampSidebarWidth, DEFAULT_SIDEBAR_PX, MAX_SIDEBAR_PX, MIN_SIDEBAR_PX, SIDEBAR_STEP_PX } from '../sidebarWidth'

/**
 * 사이드바와 본문 사이의 경계 (docs/sdlc/sidebar-switcher/ FR-8). 끌거나 ←→로 폭을 바꾸고, 두 번 누르면 기본값이다. 자리를 차지하지
 * 않고 경계선 위에 겹친다.
 */
export function SidebarResizer({ width, shownWidth, onResize, onSave, onReset }: {
  /** 정한 폭. null이면 기본값이다 */
  width: number | null
  /** 지금 보이는 폭 — 좁은 창에서는 정한 폭보다 작다. 끌기는 여기서 시작해야 손과 경계가 어긋나지 않는다 */
  shownWidth: () => number
  onResize: (px: number) => void
  /** 끌기를 마쳤다 — 지금 폭을 기억한다 */
  onSave: () => void
  onReset: () => void
}) {
  const drag = useRef<{ startX: number; startWidth: number } | null>(null)
  const latest = useRef({ onResize, onSave })
  latest.current = { onResize, onSave }

  // 경계 밖으로 끌어도 따라오게 window에 건다
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (drag.current) latest.current.onResize(clampSidebarWidth(drag.current.startWidth + e.clientX - drag.current.startX, window.innerWidth))
    }
    const onUp = () => {
      if (!drag.current) return
      drag.current = null
      latest.current.onSave()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [])

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    onResize(clampSidebarWidth(shownWidth() + (e.key === 'ArrowRight' ? SIDEBAR_STEP_PX : -SIDEBAR_STEP_PX), window.innerWidth))
  }

  return (
    <div
      role="separator"
      aria-label="사이드바 폭 조절"
      aria-orientation="vertical"
      aria-valuenow={width ?? DEFAULT_SIDEBAR_PX}
      aria-valuemin={MIN_SIDEBAR_PX}
      aria-valuemax={MAX_SIDEBAR_PX}
      tabIndex={0}
      className="sidebar-resizer"
      onPointerDown={(e) => { drag.current = { startX: e.clientX, startWidth: shownWidth() } }}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      onKeyUp={onSave}
    />
  )
}
