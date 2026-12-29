import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  DEFAULT_ITEM_PX, isItemTab, readItemWidth, readRightBar, resetItemWidth, RIGHT_BAR_CHROME_PX, RIGHT_TABS, rightBarLayout,
  TAB_STRIP_PX, writeItemWidth, writeRightBar
} from './rightBar'
import { MIN_MAIN_PX, MIN_PANE_PX } from './code/layout'

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

const FIXED = TAB_STRIP_PX + RIGHT_BAR_CHROME_PX
/** 칸 320px와 본문 560px가 딱 들어가는 폭 — 1px만 줄어도 칸이 뜬다 */
const EDGE = FIXED + MIN_PANE_PX + MIN_MAIN_PX
const layout = (availablePx: number | null, over: Partial<Parameters<typeof rightBarLayout>[0]> = {}) =>
  rightBarLayout({ availablePx, tab: 'issue', itemWidth: null, codeWidth: null, ...over })

describe('rightBarLayout (docs/sdlc/right-tabs/ FR-19·20)', () => {
  it('항목 탭은 380px, 도구 탭은 남는 폭의 40%에서 시작한다', () => {
    expect(DEFAULT_ITEM_PX).toBe(380)
    expect(layout(FIXED + 1200)).toEqual({ widthPx: 380, overlay: false })
    expect(layout(FIXED + 1200, { tab: 'terminal' })).toEqual({ widthPx: 480, overlay: false })
  })

  it('두 갈래의 폭을 따로 쓴다', () => {
    const widths = { itemWidth: 410, codeWidth: 600 }
    for (const tab of ['issue', 'memo', 'asset'] as const) expect(layout(FIXED + 1300, { ...widths, tab }).widthPx).toBe(410)
    for (const tab of ['terminal', 'files', 'drawing'] as const) expect(layout(FIXED + 1300, { ...widths, tab }).widthPx).toBe(600)
  })

  it('칸은 320px, 본문은 560px 아래로 가지 않는다', () => {
    expect(layout(FIXED + 1200, { itemWidth: 100 }).widthPx).toBe(MIN_PANE_PX)
    expect(layout(FIXED + 1200, { itemWidth: 2000 }).widthPx).toBe(1200 - MIN_MAIN_PX)
  })

  it('칸을 320px로 줄여도 본문이 560px에 못 미치면 뜬다 — 경계의 1px', () => {
    expect(layout(EDGE)).toEqual({ widthPx: MIN_PANE_PX, overlay: false })
    expect(layout(EDGE - 1).overlay).toBe(true)
    // 도구 탭도 같은 자리에서 뜬다 — 탭을 옮긴다고 떴다 가라앉지 않는다
    expect(layout(EDGE, { tab: 'files' }).overlay).toBe(false)
    expect(layout(EDGE - 1, { tab: 'files' }).overlay).toBe(true)
  })

  it('뜬 칸은 제 폭을 갖되 옆으로 대화를 120px 남긴다', () => {
    expect(layout(EDGE - 1)).toEqual({ widthPx: 380, overlay: true })
    expect(layout(FIXED + 450, { itemWidth: 600 })).toEqual({ widthPx: 330, overlay: true })
  })

  it('폭을 아직 모르면 넓은 창으로 본다', () => {
    expect(layout(null)).toEqual({ widthPx: null, overlay: false })
  })
})

describe('탭의 순서와 기억 (FR-1·FR-5)', () => {
  it('여섯 탭이 정한 순서로 선다', () => {
    expect(RIGHT_TABS.map((t) => t.label)).toEqual(['이슈', '메모', '스킬', '터미널', '폴더', '그림판'])
    expect(RIGHT_TABS.filter((t) => isItemTab(t.id)).map((t) => t.id)).toEqual(['issue', 'memo', 'asset'])
  })

  it('처음에는 이슈 탭이 열려 있고, 바꾼 것은 남는다', () => {
    expect(readRightBar()).toEqual({ open: true, tab: 'issue' })
    writeRightBar({ open: false, tab: 'files' })
    expect(readRightBar()).toEqual({ open: false, tab: 'files' })
  })

  it.each(['{', 'null', '[]', '"files"', '{"open":true,"tab":"browser"}', '{"open":"yes","tab":"memo"}'])('모르는 값 %s은 처음 상태다', (raw) => {
    localStorage.setItem('one-desk.rightBar', raw)
    expect(readRightBar()).toEqual({ open: true, tab: 'issue' })
  })

  it('항목 탭의 폭을 기억하고 지운다', () => {
    expect(readItemWidth()).toBeNull()
    writeItemWidth(411.6)
    expect(readItemWidth()).toBe(412)
    resetItemWidth()
    expect(readItemWidth()).toBeNull()
  })

  it('저장소가 막혀도 던지지 않는다', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked') })
    expect(readRightBar()).toEqual({ open: true, tab: 'issue' })
    expect(readItemWidth()).toBeNull()
    expect(() => { writeRightBar({ open: true, tab: 'memo' }); writeItemWidth(400); resetItemWidth() }).not.toThrow()
  })
})
