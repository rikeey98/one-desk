import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Page } from 'playwright-core'
import { launchApp, type AppSession } from './driver'
import { lowerWindow } from './dock'

/** 있으면 화면을 남긴다 — 사람이 눈으로 볼 캡처다 */
const OUT = process.env['ONE_DESK_CAPTURE_DIR']

let app: AppSession | null = null
afterEach(async () => { await app?.close(); app = null })

const NAMES = ['개인', '결제팀', '인프라', '모바일 앱', '데이터 플랫폼', '사내 도구', '디자인 시스템', '고객 지원', '보안 점검', '정산', '실험실', '외주 관리']
const REPOS = ['api', 'web', 'batch', 'admin-console']
const TITLES = [
  '로그인 세션이 만료 직후 튕기는 원인 찾기', '결제 재시도 큐의 중복 처리 막기', '환불 API 응답 시간 줄이기', '날짜가 UTC로 보이는 화면 고치기',
  '정산 배치 로그 정리와 보존 기간', '영수증 메일 제목에 주문 번호 넣기', '토스트가 겹쳐 보이는 문제', '모바일에서 버튼이 잘리는 화면',
  '배포 스크립트의 롤백 단계 점검', '느린 테스트 묶음 나누기', '에러 코드 표를 문서로 옮기기', '웹훅 서명 검증 실패 원인'
]

const width = async (page: Page) => Math.round((await page.locator('.sidebar').boundingBox())!.width)
const shownConversations = (page: Page) => page.evaluate<number>(`(() => {
  const side = document.querySelector('.dock-side').getBoundingClientRect()
  return [...document.querySelectorAll('.dock-conv-row')].filter((row) => { const r = row.getBoundingClientRect(); return r.top >= side.top - 1 && r.bottom <= side.bottom + 1 }).length
})()`)

/**
 * 워크스페이스와 대화가 많을 때의 사이드바 (docs/sdlc/sidebar-switcher/). 자리 · 스크롤 · 끌기 · 최상위 레이어의 풍선은 jsdom이 못 재므로
 * 여기서만 본다. 대화는 화면으로 하나씩 만들면 느려 IPC로 만든다 — 진짜 run이다.
 */
it('워크스페이스가 많아도 고른 것만 남고, 찾기 목록으로 옮기며, 폭과 대화 찾기가 산다', async () => {
  app = await launchApp({ env: { ONE_DESK_FAKE_DELAY_MS: '10' } })
  const { page, repoDir } = app
  const capture = async (name: string) => {
    if (!OUT) return
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(OUT, `switcher-${name}.png`) })
  }
  await app.electron.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900) })
  for (const repo of REPOS) mkdirSync(join(repoDir, repo))
  const lastId = await page.evaluate<string>(`(async () => {
    const c = window.oneDesk
    const made = []
    for (const name of ${JSON.stringify(NAMES)}) made.push(await c.workspaces.create({ name }))
    const ws = made.find((w) => w.name === '정산')
    const repos = []
    for (const [name, path] of ${JSON.stringify(REPOS.map((r) => [r, join(repoDir, r)]))}) repos.push(await c.repos.create({ workspaceId: ws.id, name, path }))
    let last
    for (const [i, title] of ${JSON.stringify([...TITLES, ...TITLES.map((t) => `${t} 2차`)])}.entries()) {
      last = await c.runs.start({ workspaceId: ws.id, agentKind: 'claude-code', cwd: repos[i % 4].path, permission: 'edit', userPrompt: title, context: [] })
    }
    return last.id
  })()`)
  await page.reload()

  // 1. 아직 고르지 않았으면 전체 목록이다. 고르면 그것만 남고, 맨 뒤의 이름도 카드 안에 보인다
  const block = page.locator('.ws-block')
  await expect.poll(() => block.locator('.ws').count()).toBe(NAMES.length)
  await capture('home')
  await page.getByRole('button', { name: '정산', exact: true }).click()
  await expect.poll(() => block.locator('.ws').count()).toBe(1)
  await page.locator('.dock-conv').first().waitFor()
  await expect.poll(() => page.locator('.dock-conv .status-succeeded').count(), { timeout: 30_000 }).toBe(TITLES.length * 2)
  expect(await page.getByRole('button', { name: 'admin-console repo', exact: true }).isVisible()).toBe(true)
  // v0.42.0의 같은 조건(창 1440×900 · 워크스페이스 12개 · repo 4개)에서는 3개였다
  expect(await shownConversations(page)).toBeGreaterThanOrEqual(6)
  await page.locator('.dock-conv').first().click()
  await capture('picked')

  // 2. 찾기 목록 — 앱 창 안에 뜨고, 찾아서 옮긴다. Esc는 풍선만 닫는다
  const swap = page.getByRole('button', { name: '워크스페이스 바꾸기' })
  const picker = page.getByRole('dialog', { name: '워크스페이스 고르기' })
  await swap.click()
  expect(await picker.getByRole('option').count()).toBe(NAMES.length)
  const box = (await picker.boundingBox())!
  const card = (await block.boundingBox())!
  expect(Math.abs(box.x - card.x)).toBeLessThanOrEqual(1)
  expect(box.y).toBeGreaterThan(card.y)
  await capture('open')
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached' })
  await swap.click()
  await page.keyboard.type('도구')
  await expect.poll(() => picker.getByRole('option').count()).toBe(1)
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: '사내 도구', exact: true }).waitFor()
  await expect.poll(() => page.locator('.dock-conv').count()).toBe(0)
  await swap.click()
  await picker.getByRole('option', { name: '정산', exact: true }).click()
  await page.locator('.dock-conv').first().waitFor()

  // 3. 대화 찾기 — 접힌 구획과 끝낸 대화까지 한 목록이다
  await page.evaluate(`window.oneDesk.runs.close('${lastId}')`)
  const find = page.getByRole('searchbox', { name: '대화 찾기' })
  await find.fill('웹훅 2차')
  await expect.poll(() => page.locator('.dock-conv').count()).toBe(1)
  await page.locator('.dock-conv', { hasText: '끝낸 대화' }).waitFor()
  await find.fill('화면')
  await expect.poll(() => page.locator('.dock-conv').count()).toBe(4)
  await capture('find')
  await find.press('Escape')
  await expect.poll(() => page.locator('.dock-section').count()).toBe(REPOS.length)

  // 4. 폭 — 끌면 바뀌고, 다시 열어도 남고, 창 폭의 33%와 480px을 넘지 않는다
  const grip = page.getByRole('separator', { name: '사이드바 폭 조절' })
  expect(await width(page)).toBe(300)
  const g = (await grip.boundingBox())!
  const from = { x: g.x + g.width / 2, y: g.y + g.height / 2 }
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 80, from.y, { steps: 5 })
  await page.mouse.up()
  await expect.poll(() => width(page)).toBe(380)
  await capture('wide')
  await page.reload()
  await page.getByRole('button', { name: '정산', exact: true }).click()
  expect(await width(page)).toBe(380)
  await app.electron.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 700) })
  await expect.poll(() => page.evaluate<number>('window.innerWidth')).toBeLessThan(1100)
  expect(await width(page)).toBeLessThanOrEqual(Math.ceil(await page.evaluate<number>('window.innerWidth') * 0.33))
  await grip.dblclick()

  // 5. 낮은 창 — 풍선이 창 밖으로 나가지 않고 새 이름 칸까지 닿는다
  await lowerWindow(app)
  await expect.poll(() => width(page)).toBe(300)
  await swap.click()
  const low = (await picker.boundingBox())!
  expect(low.y + low.height).toBeLessThanOrEqual(await page.evaluate<number>('window.innerHeight'))
  await capture('low')
  await picker.getByPlaceholder('새 workspace 이름…').fill('새로 만든 곳')
  await picker.getByPlaceholder('새 workspace 이름…').press('Enter')
  await page.getByRole('button', { name: '새로 만든 곳', exact: true }).waitFor()
  await picker.waitFor({ state: 'detached' })

  if (OUT) {
    await app.electron.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900) })
    await page.emulateMedia({ colorScheme: 'dark' })
    await swap.click()
    await capture('dark')
  }
}, 90_000)
