import { describe, it, expect } from 'vitest'
import { launchApp } from './driver'
import { openTab } from './dock'

describe('오른쪽 칸의 상세와 목록', () => {
  it('이슈·메모·스킬의 상세에서 목록으로 돌아갔다 다시 열어도 작성한 본문이 유지된다', async () => {
    const { page } = await launchApp()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))

    await page.getByPlaceholder('새 workspace 이름…').fill('목록 왕복 확인')
    await page.getByPlaceholder('새 workspace 이름…').press('Enter')
    await page.getByRole('button', { name: '목록 왕복 확인', exact: true }).click()

    const cases = [
      { tab: '이슈', panel: '이슈', placeholder: '새 이슈 (첫 줄이 제목)', title: '왕복 확인 이슈' },
      { tab: '메모', panel: '메모', placeholder: '새 메모 (첫 줄이 제목)', title: '왕복 확인 메모' },
      { tab: '스킬', panel: '스킬 / 에이전트', placeholder: '새 asset 이름…', title: '왕복 확인 스킬' }
    ] as const

    for (const item of cases) {
      await openTab(page, item.tab)
      const panel = page.getByRole('region', { name: item.panel, exact: true })
      const back = panel.getByRole('button', { name: '목록으로', exact: true })
      await panel.getByPlaceholder(item.placeholder).fill(item.title)
      await panel.getByPlaceholder(item.placeholder).press('Enter')
      const title = panel.getByRole('button', { name: item.title, exact: true })
      await title.click()
      const body = panel.getByRole('textbox', { name: '본문', exact: true })
      await body.fill(`${item.title} 본문 보존 확인`)
      await back.click()
      await body.waitFor({ state: 'detached' })
      expect(await back.count()).toBe(0)
      await title.click()
      // 본문이 생겼으니 다시 열면 읽기(마크다운)로 시작한다 (docs/sdlc/item-windows/ FR-21).
      await panel.getByRole('button', { name: '원문 편집', exact: true }).click()
      await expect.poll(() => body.inputValue()).toBe(`${item.title} 본문 보존 확인`)
      await back.click()
      await body.waitFor({ state: 'detached' })
    }
    expect(errors).toEqual([])
  })
})
