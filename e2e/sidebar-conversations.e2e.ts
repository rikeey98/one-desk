import { afterEach, expect, it } from 'vitest'
import { launchApp, type AppSession } from './driver'
import { convRow, lowerWindow } from './dock'

let app: AppSession | null = null
afterEach(async () => { await app?.close(); app = null })

/** 대화 목록이 사이드바의 워크스페이스 카드 아래에 선다 (docs/sdlc/sidebar-conversations/). 자리와 스크롤은 jsdom이 못 잰다 */
it('대화 목록은 워크스페이스 카드와 설정 사이에 서고 따로 스크롤하며, 사이드바를 접으면 대화 칸으로 돌아온다', async () => {
  app = await launchApp()
  const { page, repoDir } = app
  await page.getByPlaceholder('새 workspace 이름…').fill('e2e-ws')
  await page.getByPlaceholder('새 workspace 이름…').press('Enter')
  await page.getByRole('button', { name: 'e2e-ws', exact: true }).click()
  await page.getByRole('button', { name: 'repo 등록' }).click()
  await page.getByPlaceholder('repo 이름').fill('sample')
  await page.getByPlaceholder('/절대/경로').fill(repoDir)
  await page.getByRole('button', { name: '추가', exact: true }).click()
  await page.getByRole('button', { name: 'sample repo', exact: true }).waitFor()

  const newConversation = page.getByRole('button', { name: '새 대화', exact: true })
  for (const n of [1, 2, 3]) {
    await newConversation.click()
    await page.locator('.dock-new-selected').waitFor()
    await page.getByRole('textbox', { name: '지시' }).fill(`${n}번째 지시`)
    await page.getByRole('button', { name: '실행', exact: true }).click()
    await page.locator('.turn-user', { hasText: `${n}번째 지시` }).waitFor()
  }
  await expect.poll(() => convRow(page).count(), { timeout: 10_000 }).toBe(3)

  type Box = { top: number; bottom: number; left: number; right: number }
  const layout = async () => await page.evaluate(`(() => {
    const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right } }
    const side = document.querySelector('.dock-side')
    return { sidebar: box('.sidebar'), block: box('.ws-block'), side: box('.dock-side'), settings: box('.settings-link'), dock: box('.dock'),
      sideScrolls: side.scrollHeight > side.clientHeight + 1 }
  })()`) as { sidebar: Box; block: Box; side: Box; settings: Box; dock: Box; sideScrolls: boolean }

  const wide = await layout()
  expect(wide.side.top).toBeGreaterThanOrEqual(wide.block.bottom)
  expect(wide.side.bottom).toBeLessThanOrEqual(wide.settings.top)
  expect(wide.side.right).toBeLessThanOrEqual(wide.dock.left)
  // 설정은 바닥에 있다 — 아래에 남는 것은 에이전트 줄(과 요금제 줄)뿐이다
  expect(wide.sidebar.bottom - wide.settings.bottom).toBeLessThan(80)
  expect(wide.sideScrolls).toBe(false)

  await convRow(page, '1번째 지시').click()
  await page.locator('.turn-user', { hasText: '1번째 지시' }).waitFor()

  // 낮은 창 — 카드와 목록이 겹치지 않고, 목록은 제 칸 안에서 스크롤하며 새 대화는 남는다
  await lowerWindow(app)
  await expect.poll(async () => (await layout()).sideScrolls, { timeout: 5_000 }).toBe(true)
  const low = await layout()
  expect(low.side.top).toBeGreaterThanOrEqual(low.block.bottom)
  await page.locator('.dock-side').evaluate((el) => { el.scrollTop = el.scrollHeight })
  const pinned = await layout()
  expect((await newConversation.boundingBox())!.y).toBeLessThan(pinned.side.top + 6)

  // 접으면 목록이 대화 칸으로 돌아온다 — 다른 대화로 가는 길이 남는다
  await page.getByRole('button', { name: '사이드바 최소화' }).click()
  await page.locator('.dock .dock-side').waitFor()
  await convRow(page, '3번째 지시').click()
  await page.locator('.turn-user', { hasText: '3번째 지시' }).waitFor()
}, 60_000)
