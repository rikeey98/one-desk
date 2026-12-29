import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { clampPaneWidth, readPaneWidth, resetPaneWidth, writePaneWidth } from '../code/layout'
import {
  isItemTab, readItemWidth, readRightBar, resetItemWidth, RIGHT_BAR_CHROME_PX, rightBarLayout, TAB_STRIP_PX, writeItemWidth,
  writeRightBar, type RightTab
} from '../rightBar'

export interface RightBarControl {
  open: boolean
  tab: RightTab
  /** 좁은 창이라 대화를 밀지 않고 그 위에 뜬다 (FR-20) */
  overlay: boolean
  /** 탭 줄을 뺀 칸의 폭. null이면 아직 모른다 */
  widthPx: number | null
  /** 사이드바 · 본문 · 오른쪽 칸을 담은 줄(`.app`) */
  frameRef: (el: HTMLElement | null) => void
  show: (tab: RightTab) => void
  /** 탭을 누른다 — 열린 탭을 다시 누르면 닫힌다 (FR-3) */
  press: (tab: RightTab) => void
  toggle: () => void
  /** 대화가 보여야 한다 — 뜬 칸만 닫는다 (FR-22). 대화를 밀고 선 칸은 가리는 것이 없다 */
  uncover: () => void
  resize: (px: number) => void
  /** 끌기를 마쳤다 — 지금 폭을 기억한다 */
  saveWidth: () => void
  resetWidth: () => void
}

/**
 * 오른쪽 칸의 열림 · 탭 · 폭 (docs/sdlc/right-tabs/ §3). 임자는 App 하나다. 넓은 창에서는 사람이 정한 값(이 장비에 기억)이고, 좁은
 * 창에서는 닫힌 채 시작하며 좁은 동안 여닫은 것은 기억하지 않는다 (FR-21, `useSidebarCollapse`와 같은 규칙).
 */
export function useRightBar(): RightBarControl {
  const [stored, setStored] = useState(readRightBar)
  const [narrowOpen, setNarrowOpen] = useState(false)
  const [itemWidth, setItemWidth] = useState(readItemWidth)
  const [codeWidth, setCodeWidth] = useState(readPaneWidth)
  // 마지막 끌기의 폭 — state로 읽으면 손을 뗀 순간 아직 그려지지 않은 마지막 이동을 놓친다
  const unsaved = useRef<{ items: boolean; px: number } | null>(null)
  const [frame, frameRef] = useState<HTMLElement | null>(null)
  const [availablePx, setAvailablePx] = useState<number | null>(null)

  useLayoutEffect(() => {
    if (!frame) return
    const measure = () => {
      const main = frame.querySelector(':scope > main')
      const px = main ? frame.getBoundingClientRect().right - main.getBoundingClientRect().left : 0
      setAvailablePx(px > 0 ? px : null)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    // 사이드바를 접고 펴도 본문의 왼쪽 끝이 움직인다
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    if (frame.firstElementChild) observer.observe(frame.firstElementChild)
    return () => { observer.disconnect() }
  }, [frame])

  const tab = stored.tab
  const { widthPx, overlay } = rightBarLayout({ availablePx, tab, itemWidth, codeWidth })
  const [seenOverlay, setSeenOverlay] = useState(overlay)
  if (seenOverlay !== overlay) {
    setSeenOverlay(overlay)
    setNarrowOpen(false)
  }
  const open = overlay ? narrowOpen : stored.open

  const set = (next: { open: boolean; tab: RightTab }) => {
    const remembered = { open: overlay ? stored.open : next.open, tab: next.tab }
    if (overlay) setNarrowOpen(next.open)
    setStored(remembered)
    writeRightBar(remembered)
  }

  // **DOM에 묻는다.** 코드 칸은 도크가 포털로 그려 React의 부모가 본문이다 — `<main>`의 onPointerDown으로 두면 칸 안을 눌러도 닫힌다.
  const covering = overlay && open
  useEffect(() => {
    const main = frame?.querySelector(':scope > main')
    if (!covering || !main) return
    const onReach = (e: Event) => { if (main.contains(e.target as Node)) setNarrowOpen(false) }
    document.addEventListener('pointerdown', onReach)
    document.addEventListener('focusin', onReach)
    return () => {
      document.removeEventListener('pointerdown', onReach)
      document.removeEventListener('focusin', onReach)
    }
  }, [covering, frame])

  const items = isItemTab(tab)
  return {
    open, tab, overlay, widthPx, frameRef,
    show: (next) => { set({ open: true, tab: next }) },
    press: (next) => { set({ open: !(open && next === tab), tab: next }) },
    toggle: () => { set({ open: !open, tab }) },
    uncover: () => { setNarrowOpen(false) },
    resize: (px) => {
      const next = clampPaneWidth(px, (availablePx ?? window.innerWidth) - TAB_STRIP_PX - RIGHT_BAR_CHROME_PX)
      unsaved.current = { items, px: next }
      if (items) setItemWidth(next)
      else setCodeWidth(next)
    },
    saveWidth: () => {
      if (!unsaved.current) return
      if (unsaved.current.items) writeItemWidth(unsaved.current.px)
      else writePaneWidth(unsaved.current.px)
      unsaved.current = null
    },
    resetWidth: () => {
      if (items) { setItemWidth(null); resetItemWidth() } else { setCodeWidth(null); resetPaneWidth() }
    }
  }
}
