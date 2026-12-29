import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Panel } from './Panel'

describe('Panel (docs/sdlc/right-tabs/ FR-6·7)', () => {
  it('앱 창에서는 제목과 개수를 탭이 말한다 — 이름은 region에만 남는다', () => {
    render(<Panel title="메모" count={4}><p>목록</p></Panel>)
    const panel = screen.getByRole('region', { name: '메모' })
    expect(panel).not.toHaveTextContent('메모')
    expect(panel).not.toHaveTextContent('4')
    expect(panel).not.toHaveClass('panel-expanded')
    expect(screen.queryByRole('button', { name: '목록으로' })).toBeNull()
  })

  it('상세가 서 있으면 목록으로 돌아가는 단추가 있다', async () => {
    const onBack = vi.fn()
    render(<Panel title="메모" onBack={onBack}><p>상세</p></Panel>)
    expect(screen.getByRole('region', { name: '메모' })).toHaveClass('panel-expanded')
    const back = screen.getByRole('button', { name: '목록으로' })
    expect(back).toHaveTextContent('목록')
    await userEvent.click(back)
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('패널 창은 탭이 없으므로 제목과 개수를 그대로 보인다 (item-windows)', () => {
    render(<Panel title="메모" count={4} window><p>목록</p></Panel>)
    expect(screen.getByRole('region', { name: '메모' })).toHaveTextContent('메모4목록')
  })
})
