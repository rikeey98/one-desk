/**
 * 펼친 사이드바의 폭 (docs/sdlc/sidebar-switcher/ FR-8·9). 화면 기하값이라 core가 아니라 이 장비의 localStorage에 둔다. 경계값을 렌더링
 * 없이 고정하려고 순수 함수로 뗀다. 하한 · 기본값 · 창 비율은 CSS `.sidebar`와 같은 값이다 — 창을 줄일 때는 CSS가 보이는 폭만 줄인다.
 */
export const MIN_SIDEBAR_PX = 220
export const MAX_SIDEBAR_PX = 480
export const DEFAULT_SIDEBAR_PX = 300
export const SIDEBAR_STEP_PX = 16
const MAX_WINDOW_RATIO = 0.33

export function clampSidebarWidth(px: number, windowPx: number): number {
  return Math.round(Math.max(MIN_SIDEBAR_PX, Math.min(MAX_SIDEBAR_PX, windowPx * MAX_WINDOW_RATIO, px)))
}

const KEY = 'one-desk.sidebar.width'

/** 기억한 폭. 없거나 깨진 값이면 null이고 그때는 기본값이다 */
export function readSidebarWidth(): number | null {
  try {
    const raw = localStorage.getItem(KEY)
    const parsed = raw === null ? Number.NaN : Number(raw)
    return Number.isFinite(parsed) ? Math.max(MIN_SIDEBAR_PX, Math.min(MAX_SIDEBAR_PX, parsed)) : null
  } catch { return null }
}

export function writeSidebarWidth(px: number | null): void {
  try {
    if (px === null) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, String(px))
  } catch { /* 기억만 못 할 뿐이다 */ }
}
