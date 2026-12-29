import { describe, it, expect } from 'vitest'
import { launchApp } from './driver'
import { dragDockToMin } from './dock'

// **jsdom은 레이아웃을 계산하지 않는다.** 단위 테스트는 클램프와 상태 변화까지만 답할 수 있고, "그래서 홈 도크가 실제로
// 커지는가"는 진짜 브라우저 레이아웃에서만 드러난다 — `.dock-open`의 flex-basis가 되살아나면 인라인 height가 무시돼 드래그가
// 아무 효과도 내지 않는데, 그 회귀를 잡는 것은 이 파일뿐이다. workspace의 대화에는 손잡이가 없다 (docs/sdlc/right-tabs/ FR-14).
describe('홈 도크의 틀 (실측)', () => {
  it('펼치고, 끌면 커지고, 더블클릭하면 돌아오고, 최대화하면 홈이 숨었다가 Esc로 돌아온다', async () => {
    const app = await launchApp()
    const page = app.page

    const dock = page.locator('.dock')
    const height = async () => (await dock.boundingBox())!.height
    await page.getByRole('button', { name: '대화창 보이기' }).click()
    const handle = page.getByRole('separator', { name: '대화창 크기 조절' })
    await handle.waitFor({ state: 'visible', timeout: 10_000 })
    const before = await height()

    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y - 200, { steps: 10 })
    await page.mouse.up()
    expect(await height()).toBeGreaterThan(before + 150)

    // 위 화면이 완전히 사라지지 않았는가 (상한이 하는 일)
    const home = page.locator('.home')
    expect((await home.boundingBox())!.height).toBeGreaterThan(0)

    await handle.dblclick()
    expect(Math.abs(await height() - before)).toBeLessThan(2)
    await dragDockToMin(page)

    await page.getByRole('button', { name: '대화창 최대화' }).click()
    await expect.poll(() => home.isVisible(), { timeout: 5_000 }).toBe(false)
    expect(await home.count()).toBe(1)
    await page.keyboard.press('Escape')
    await expect.poll(() => home.isVisible(), { timeout: 5_000 }).toBe(true)

    await page.getByRole('button', { name: '대화창 숨기기' }).click()
    await handle.waitFor({ state: 'detached' })
  })
})
