import type { Page } from 'playwright-core'

/**
 * workspace를 만들거나 옮기는 도우미 (docs/sdlc/sidebar-switcher/). 앱을 막 켰을 때는 사이드바에 전체 목록과 새 이름 칸이 서지만, 하나를
 * 고른 뒤에는 카드에 그것만 남고 나머지는 `워크스페이스 바꾸기`의 풍선에 있다. **둘째 workspace부터는 이 도우미를 쓴다.**
 */
const switcher = (page: Page) => page.getByRole('button', { name: '워크스페이스 바꾸기' })

/** 처리할 것이 있으면 workspace의 이름 뒤에 배지의 수가 붙는다(`회사 2`) */
const named = (name: string) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*\\d+)?$`)
const cardOf = (page: Page, name: string) => page.getByRole('button', { name: named(name) })

/** 만들고 그 workspace를 연다 */
export async function createWorkspace(page: Page, name: string): Promise<void> {
  const input = page.getByPlaceholder('새 workspace 이름…')
  const picked = await switcher(page).count() > 0
  if (picked) await switcher(page).click()
  await input.fill(name)
  await input.press('Enter')
  const card = cardOf(page, name)
  await card.waitFor({ state: 'visible', timeout: 10_000 })
  // 풍선에서 만들면 스스로 그리로 옮긴다
  if (!picked) await card.click()
}

/** 이미 있는 workspace를 연다. 다른 화면에 있어도 된다 */
export async function openWorkspace(page: Page, name: string): Promise<void> {
  const card = cardOf(page, name)
  if (await switcher(page).count() > 0 && await card.count() === 0) {
    await switcher(page).click()
    await page.getByRole('listbox', { name: '워크스페이스 목록' }).getByRole('option', { name: named(name) }).click()
    await card.waitFor({ state: 'visible', timeout: 10_000 })
  } else await card.click()
}
