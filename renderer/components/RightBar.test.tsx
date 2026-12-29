import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createPortal } from 'react-dom'
import { useState } from 'react'
import { RightBar } from './RightBar'
import { useRightBar, type RightBarControl } from '../hooks/useRightBar'
import type { ItemTab } from '../rightBar'

let bar: RightBarControl
const COUNTS: Record<ItemTab, number | null> = { issue: 3, memo: 0, asset: null }

const CALM: Record<ItemTab, boolean> = { issue: false, memo: false, asset: false }

/** App이 두는 자리 그대로다 — `.app` 줄 안에 사이드바 · 본문 · 오른쪽 칸 */
function Frame({ counts = COUNTS, stuck = CALM }: { counts?: typeof COUNTS; stuck?: typeof CALM }) {
  bar = useRightBar()
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  return (
    <div ref={bar.frameRef} data-testid="frame">
      <nav />
      <main>
        <input aria-label="지시" />
        {slot && createPortal(<button type="button">도구 안</button>, slot)}
      </main>
      <RightBar
        bar={bar}
        counts={counts}
        stuck={stuck}
        toolSlotRef={setSlot}
        panels={{ issue: <input aria-label="새 이슈" />, memo: <input aria-label="새 메모" />, asset: <p>스킬 목록</p> }}
      />
    </div>
  )
}

const tab = (name: string) => screen.getByRole('tab', { name })
const opened = () => screen.queryAllByRole('tab', { selected: true }).map((t) => t.getAttribute('aria-label'))

/** 본문과 칸이 나눠 쓰는 폭을 정한다 — jsdom은 늘 0이다 */
function withWidth(px: number) {
  return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const left = this.tagName === 'MAIN' ? 236 : 0
    return { left, right: 236 + px, width: 236 + px - left, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON: () => ({}) }
  })
}

beforeEach(() => { localStorage.clear(); vi.restoreAllMocks() })

describe('탭 줄', () => {
  it('여섯 탭이 정한 순서로 서고 이슈가 열려 있다 (FR-1·5)', () => {
    render(<Frame />)
    const list = screen.getByRole('tablist', { name: '오른쪽 칸' })
    expect(list).toHaveAttribute('aria-orientation', 'vertical')
    expect(within(list).getAllByRole('tab').map((t) => t.getAttribute('aria-label'))).toEqual(['이슈', '메모', '스킬', '터미널', '폴더', '그림판'])
    expect(opened()).toEqual(['이슈'])
    expect(screen.getByLabelText('새 이슈')).toBeVisible()
    expect(screen.getByLabelText('새 메모')).not.toBeVisible()
  })

  it('개수는 이름이 아니라 설명으로 준다 — 0이거나 아직 모르면 알약이 없다 (FR-2·4)', () => {
    render(<Frame />)
    expect(tab('이슈')).toHaveAttribute('aria-description', '3개')
    expect(tab('이슈')).toHaveTextContent('이슈3')
    expect(tab('메모')).toHaveTextContent(/^메모$/)
    expect(tab('메모')).not.toHaveAttribute('aria-description')
    expect(tab('스킬')).toHaveTextContent(/^스킬$/)
  })

  it('상세에 충돌이나 오류가 선 탭은 다른 탭을 보는 동안 표시한다 (FR-9)', async () => {
    render(<Frame stuck={{ ...CALM, issue: true }} />)
    expect(tab('이슈')).toHaveAttribute('aria-description', '3개')
    await userEvent.click(tab('메모'))
    expect(tab('이슈')).toHaveAttribute('aria-description', '3개 · 저장하지 못한 것이 있습니다')
    expect(tab('이슈').querySelector('.right-tab-stuck')).not.toBeNull()
    expect(tab('메모')).not.toHaveAttribute('aria-description')
  })

  it('다시 누르면 닫히고 탭 줄은 남는다. 다시 열면 보던 탭이다 (FR-3)', async () => {
    render(<Frame />)
    await userEvent.click(tab('메모'))
    expect(opened()).toEqual(['메모'])
    await userEvent.click(tab('메모'))
    expect(opened()).toEqual([])
    expect(screen.getByLabelText('새 메모')).not.toBeVisible()
    act(() => { bar.toggle() })
    expect(opened()).toEqual(['메모'])
  })

  it('화살표와 Home · End는 포커스만 옮기고 Enter가 연다 (FR-4)', async () => {
    render(<Frame />)
    tab('이슈').focus()
    await userEvent.keyboard('{ArrowUp}')
    expect(tab('그림판')).toHaveFocus()
    await userEvent.keyboard('{Home}{ArrowDown}')
    expect(tab('메모')).toHaveFocus()
    await userEvent.keyboard('{End}{ArrowDown}{ArrowDown}')
    expect(tab('메모')).toHaveFocus()
    expect(opened()).toEqual(['이슈'])
    await userEvent.keyboard('{Enter}')
    expect(opened()).toEqual(['메모'])
  })

  it('탭을 옮기거나 닫아도 쓰던 글이 남는다 (FR-9)', async () => {
    render(<Frame />)
    await userEvent.type(screen.getByLabelText('새 이슈'), '쓰던 글')
    await userEvent.click(tab('폴더'))
    expect(screen.getByRole('button', { name: '도구 안' })).toBeVisible()
    await userEvent.click(tab('폴더'))
    await userEvent.click(tab('이슈'))
    expect(screen.getByLabelText('새 이슈')).toHaveValue('쓰던 글')
  })

  it('열림과 탭은 이 장비에 남는다 (FR-5)', async () => {
    const { unmount } = render(<Frame />)
    await userEvent.click(tab('터미널'))
    await userEvent.click(tab('터미널'))
    unmount()
    render(<Frame />)
    expect(opened()).toEqual([])
    act(() => { bar.toggle() })
    expect(opened()).toEqual(['터미널'])
  })

  it('칸 안에 포커스를 둔 채 닫으면 포커스는 그 탭으로 간다', async () => {
    render(<Frame />)
    screen.getByLabelText('새 이슈').focus()
    act(() => { bar.toggle() })
    expect(tab('이슈')).toHaveFocus()
  })
})

describe('폭 (FR-19)', () => {
  const resizer = () => screen.getByRole('separator', { name: '오른쪽 칸 폭 조절' })

  it('끌면 넓어지고 놓을 때 기억한다 — 항목 탭과 도구 탭이 따로다', async () => {
    withWidth(1200)
    const { unmount } = render(<Frame />)
    expect(bar.widthPx).toBe(380)
    fireEvent(resizer(), new MouseEvent('pointerdown', { clientX: 800, bubbles: true }))
    fireEvent(window, new MouseEvent('pointermove', { clientX: 760 }))
    expect(bar.widthPx).toBe(420)
    expect(localStorage.getItem('one-desk.rightBar.itemWidth')).toBeNull()
    fireEvent.pointerUp(window)
    expect(localStorage.getItem('one-desk.rightBar.itemWidth')).toBe('420')
    await userEvent.click(tab('폴더'))
    expect(bar.widthPx).toBeCloseTo((1200 - 58 - 21) * 0.4)
    unmount()
    render(<Frame />)
    await userEvent.click(tab('이슈'))
    expect(bar.widthPx).toBe(420)
  })

  it('키보드로도 옮기고 더블클릭이 기본으로 되돌린다', () => {
    withWidth(1200)
    render(<Frame />)
    fireEvent.keyDown(resizer(), { key: 'ArrowLeft' })
    fireEvent.keyUp(resizer(), { key: 'ArrowLeft' })
    expect(bar.widthPx).toBe(396)
    expect(localStorage.getItem('one-desk.rightBar.itemWidth')).toBe('396')
    fireEvent.doubleClick(resizer())
    expect(bar.widthPx).toBe(380)
    expect(localStorage.getItem('one-desk.rightBar.itemWidth')).toBeNull()
  })

  it('닫혀 있으면 경계도 없다', async () => {
    render(<Frame />)
    await userEvent.click(tab('이슈'))
    expect(screen.queryByRole('separator')).toBeNull()
  })
})

describe('좁은 창 (FR-20~22)', () => {
  beforeEach(() => { withWidth(864) })

  it('닫힌 채 시작하고, 열면 대화 위에 뜬다. 여닫은 것은 기억하지 않는다', async () => {
    render(<Frame />)
    expect(opened()).toEqual([])
    await userEvent.click(tab('메모'))
    expect(opened()).toEqual(['메모'])
    expect(document.querySelector('.right-bar')).toHaveClass('right-overlay')
    expect(screen.queryByRole('separator')).toBeNull()
    expect(JSON.parse(localStorage.getItem('one-desk.rightBar')!)).toEqual({ open: true, tab: 'memo' })
  })

  it('넓은 창에서 닫아 둔 것은 좁은 동안 열어도 닫힌 채 기억된다', async () => {
    localStorage.setItem('one-desk.rightBar', JSON.stringify({ open: false, tab: 'issue' }))
    render(<Frame />)
    await userEvent.click(tab('메모'))
    expect(opened()).toEqual(['메모'])
    expect(JSON.parse(localStorage.getItem('one-desk.rightBar')!)).toEqual({ open: false, tab: 'memo' })
  })

  it('대화를 누르거나 포커스가 대화로 가면 닫힌다', async () => {
    render(<Frame />)
    await userEvent.click(tab('이슈'))
    fireEvent.pointerDown(screen.getByRole('main'))
    expect(opened()).toEqual([])
    await userEvent.click(tab('이슈'))
    act(() => { screen.getByLabelText('지시').focus() })
    expect(opened()).toEqual([])
  })

  it('칸 안을 누르는 것은 대화를 누른 것이 아니다 — 도구 칸은 도크가 포털로 그린다', async () => {
    render(<Frame />)
    await userEvent.click(tab('폴더'))
    await userEvent.click(screen.getByRole('button', { name: '도구 안' }))
    expect(opened()).toEqual(['폴더'])
  })

  it('대화에 포커스를 둔 채 열면 포커스가 탭으로 온다 — 남아 있으면 창에 돌아올 때 닫힌다', () => {
    render(<Frame />)
    screen.getByLabelText('지시').focus()
    act(() => { bar.toggle() })
    expect(tab('이슈')).toHaveFocus()
    expect(opened()).toEqual(['이슈'])
  })

  it('넓은 창에서는 대화를 눌러도 닫히지 않고 대화를 보이라는 말에도 남는다', async () => {
    withWidth(1200)
    render(<Frame />)
    await userEvent.click(screen.getByLabelText('지시'))
    act(() => { bar.uncover() })
    expect(opened()).toEqual(['이슈'])
  })
})
