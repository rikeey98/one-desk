import { clampPaneWidth, MIN_MAIN_PX, MIN_PANE_PX, type PaneKind } from './code/layout'

/**
 * 오른쪽 칸의 탭과 폭 (docs/sdlc/right-tabs/). 화면 기하값이라 core가 아니라 이 장비의 localStorage에 둔다. 경계값을 렌더링 없이
 * 고정하려고 순수 함수로 뗀다 — jsdom은 폭을 재지 못한다.
 */
export type ItemTab = 'issue' | 'memo' | 'asset'
export type RightTab = ItemTab | PaneKind

/** 순서와 화면 이름은 여기 하나다 (FR-1) */
export const RIGHT_TABS: readonly { id: RightTab; label: string }[] = [
  { id: 'issue', label: '이슈' },
  { id: 'memo', label: '메모' },
  { id: 'asset', label: '스킬' },
  { id: 'terminal', label: '터미널' },
  { id: 'files', label: '폴더' },
  { id: 'drawing', label: '그림판' }
]

export const isItemTab = (tab: RightTab): tab is ItemTab => tab === 'issue' || tab === 'memo' || tab === 'asset'

/** 탭 줄 — 칸을 닫아도 남는다. CSS `.right-tabs`와 같은 값이다 */
export const TAB_STRIP_PX = 58
/** 폭 경계 9px + 창 오른쪽 여백 12px. CSS `.right-resizer`·`.right-bar`와 같은 값이다 */
export const RIGHT_BAR_CHROME_PX = 21
export const DEFAULT_ITEM_PX = 380
/** 뜬 칸 옆으로 남기는 대화 — 눌러서 칸을 닫을 자리다 */
const OVERLAY_PEEK_PX = 120
const MIN_OVERLAY_PX = 200

/**
 * 칸의 폭과, 대화를 미는 대신 그 위에 뜨는지 (FR-19·20). `availablePx`는 본문과 오른쪽 칸이 나눠 쓰는 폭이고 null이면 아직 모르는
 * 것이다 — 그때는 넓은 창으로 본다(jsdom은 늘 0을 준다. 좁은 창으로 읽으면 테스트가 전부 닫힌 칸에서 시작한다).
 */
export function rightBarLayout({ availablePx, tab, itemWidth, codeWidth }: {
  availablePx: number | null
  tab: RightTab
  itemWidth: number | null
  codeWidth: number | null
}): { widthPx: number | null; overlay: boolean } {
  if (availablePx === null) return { widthPx: null, overlay: false }
  const room = availablePx - TAB_STRIP_PX - RIGHT_BAR_CHROME_PX
  const width = clampPaneWidth(isItemTab(tab) ? itemWidth ?? DEFAULT_ITEM_PX : codeWidth, room)
  if (room - MIN_PANE_PX >= MIN_MAIN_PX) return { widthPx: width, overlay: false }
  const wanted = isItemTab(tab) ? itemWidth ?? DEFAULT_ITEM_PX : codeWidth ?? width
  return { widthPx: Math.min(Math.max(MIN_PANE_PX, wanted), Math.max(MIN_OVERLAY_PX, room - OVERLAY_PEEK_PX)), overlay: true }
}

const BAR_KEY = 'one-desk.rightBar'
const ITEM_WIDTH_KEY = 'one-desk.rightBar.itemWidth'

export interface RightBarState {
  open: boolean
  tab: RightTab
}

/** 저장된 것이 없거나 모르는 값(다른 버전이 남긴 것)이면 이슈 탭이 열린 채다 (FR-5) */
export function readRightBar(): RightBarState {
  try {
    const raw = JSON.parse(localStorage.getItem(BAR_KEY) ?? 'null') as Partial<RightBarState> | null
    const tab = RIGHT_TABS.find((t) => t.id === raw?.tab)
    if (tab && typeof raw?.open === 'boolean') return { open: raw.open, tab: tab.id }
  } catch { /* 깨진 값이거나 저장소가 막혔다 */ }
  return { open: true, tab: 'issue' }
}

export function writeRightBar(state: RightBarState): void {
  try { localStorage.setItem(BAR_KEY, JSON.stringify(state)) } catch { /* 기억만 못 할 뿐이다 */ }
}

export function readItemWidth(): number | null {
  try {
    const raw = localStorage.getItem(ITEM_WIDTH_KEY)
    const parsed = raw === null ? Number.NaN : Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  } catch { return null }
}

export function writeItemWidth(px: number): void {
  try { localStorage.setItem(ITEM_WIDTH_KEY, String(Math.round(px))) } catch { /* 기억만 못 할 뿐이다 */ }
}

export function resetItemWidth(): void {
  try { localStorage.removeItem(ITEM_WIDTH_KEY) } catch { /* 기억만 못 할 뿐이다 */ }
}
