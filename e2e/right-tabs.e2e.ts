import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { launchApp, type AppSession } from './driver'
import { openTab, waitConvStatus, waitNarrow } from './dock'

/** 오른쪽 탭 칸 (docs/sdlc/right-tabs/ plan §5) — 폭 · 스크롤 · 포커스 · 겹침은 실제 창에서만 드러난다 */

const TABS = ['이슈', '메모', '스킬', '터미널', '폴더', '그림판'] as const

async function prepare(app: AppSession, script = ''): Promise<Page> {
  const { page, repoDir } = app
  page.setDefaultTimeout(15_000)
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  writeFileSync(join(repoDir, 'src', 'auth.ts'), Array.from({ length: 60 }, (_, i) => `const line${i + 1} = ${i + 1}`).join('\n') + '\n')
  writeFileSync(join(repoDir, 'other.ts'), 'export const other = 1\n')
  execFileSync('git', ['init', '-q'], { cwd: repoDir })
  await page.getByPlaceholder('새 workspace 이름…').fill('탭')
  await page.getByPlaceholder('새 workspace 이름…').press('Enter')
  const ws = page.getByRole('button', { name: '탭', exact: true })
  await ws.waitFor()
  await page.evaluate(`(async () => {
    const c = window.oneDesk
    const ws = (await c.workspaces.list())[0]
    await c.repos.create({ workspaceId: ws.id, name: 'api', path: ${JSON.stringify(repoDir)} })
    ${script}
  })()`)
  await page.reload()
  await ws.click()
  await page.getByRole('textbox', { name: '지시' }).waitFor()
  return page
}

async function resize(app: AppSession, width: number, height: number): Promise<void> {
  await app.electron.evaluate(({ BrowserWindow }, s) => { BrowserWindow.getAllWindows()[0]!.setContentSize(s.width, s.height) }, { width, height })
  await expect.poll(() => app.page.evaluate<number>('window.innerWidth')).toBeLessThan(width + 40)
  await expect.poll(() => app.page.evaluate<number>('window.innerWidth')).toBeGreaterThan(width - 40)
}

const selectedTab = (page: Page) => page.evaluate<string | null>(
  `document.querySelector('.right-tabs [aria-selected="true"]')?.getAttribute('aria-label') ?? null`
)
const left = async (page: Page, selector: string) => Math.round((await page.locator(selector).boundingBox())!.x)
const width = async (page: Page, selector: string) => Math.round((await page.locator(selector).boundingBox())!.width)
const noDocumentScroll = (page: Page) => page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth')

describe('오른쪽 탭 칸', () => {
  it('탭 여섯이 제 칸을 열고, 칸 폭이 바뀌어도 탭 줄은 제자리다', async () => {
    const app = await launchApp()
    const page = await prepare(app, `await c.memos.create({ workspaceId: ws.id, title: '메모 하나' })`)
    const content = {
      이슈: page.getByPlaceholder('새 이슈 (첫 줄이 제목)'),
      메모: page.getByRole('button', { name: '메모 하나', exact: true }),
      스킬: page.getByPlaceholder('새 asset 이름…'),
      터미널: page.getByRole('region', { name: '터미널 칸' }),
      폴더: page.getByRole('region', { name: '코드 칸' }),
      그림판: page.getByRole('region', { name: '그림 칸' })
    }
    const at = await left(page, '.right-tabs')
    const widths = new Set<number>()
    for (const name of TABS) {
      await openTab(page, name)
      await content[name].waitFor({ state: 'visible' })
      for (const other of TABS) if (other !== name) expect(await content[other].isVisible()).toBe(false)
      expect(await left(page, '.right-tabs')).toBe(at)
      expect(await noDocumentScroll(page)).toBe(true)
      widths.add(await width(page, '.right-body'))
    }
    expect(widths.size).toBe(2)

    // 경계를 끌면 그 묶음의 폭만 바뀌고 앱을 다시 켜도 남는다. 더블클릭이 기본값이다 (FR-19)
    await openTab(page, '이슈')
    const before = await width(page, '.right-body')
    const box = (await page.getByRole('separator', { name: '오른쪽 칸 폭 조절' }).boundingBox())!
    await page.mouse.move(box.x + 4, box.y + 200)
    await page.mouse.down()
    await page.mouse.move(box.x + 4 - 60, box.y + 200, { steps: 5 })
    await page.mouse.up()
    expect(Math.abs(await width(page, '.right-body') - before - 60)).toBeLessThanOrEqual(1)
    await page.reload()
    await page.getByRole('button', { name: '탭', exact: true }).click()
    await expect.poll(() => width(page, '.right-body')).toBeGreaterThan(before + 50)
    await page.getByRole('separator', { name: '오른쪽 칸 폭 조절' }).dblclick()
    await expect.poll(() => width(page, '.right-body')).toBe(before)

    // 열린 탭을 다시 누르면 칸이 닫히고 대화가 그만큼 넓어진다
    const dock = await width(page, '.dock')
    await page.getByRole('tab', { name: '이슈', exact: true }).click()
    expect(await selectedTab(page)).toBeNull()
    expect(await left(page, '.right-tabs')).toBe(at)
    expect(await width(page, '.dock')).toBeGreaterThanOrEqual(dock + before - 2)
  }, 90_000)

  it('상세와 목록의 스크롤 자리, 포커스, 마지막 탭을 기억한다', async () => {
    const app = await launchApp()
    const page = await prepare(app, `for (let i = 1; i <= 40; i++) await c.issues.create({ workspaceId: ws.id, title: '이슈 ' + i, priority: 'week' })`)
    const row = page.getByRole('button', { name: '이슈 30', exact: true })
    await row.scrollIntoViewIfNeeded()
    const scrollTop = () => page.evaluate<number>(`document.querySelector('#right-panel-issue .panel-list-rows').scrollTop`)
    const at = await scrollTop()
    expect(at).toBeGreaterThan(100)
    await row.click()
    const title = page.getByRole('textbox', { name: '제목', exact: true })
    await title.waitFor()

    await openTab(page, '메모')
    await title.waitFor({ state: 'hidden' })
    await openTab(page, '이슈')
    expect(await title.inputValue()).toBe('이슈 30')

    await page.getByRole('button', { name: '목록으로', exact: true }).click()
    await title.waitFor({ state: 'detached' })
    expect(await page.evaluate('document.activeElement?.textContent')).toBe('이슈 30')
    expect(await scrollTop()).toBe(at)

    await openTab(page, '메모')
    await app.relaunch()
    const again = app.page
    await again.getByRole('button', { name: '탭', exact: true }).click()
    await expect.poll(() => selectedTab(again)).toBe('메모')
  }, 60_000)

  it('칸을 760px보다 넓히면 이슈의 목록과 상세가 나란하고, 좁히면 상세가 목록을 대신한다 (FR-7)', async () => {
    const app = await launchApp()
    const page = await prepare(app, `for (const title of ['가', '나']) await c.issues.create({ workspaceId: ws.id, title })`)
    await resize(app, 1600, 900)
    // 대화의 최소 폭(560px)을 남겨야 하므로 사이드바까지 접어야 760px을 넘는다
    await page.getByRole('button', { name: '사이드바 최소화' }).click()
    await expect.poll(() => width(page, '.sidebar')).toBeLessThan(100)
    await page.getByRole('button', { name: '가', exact: true }).click()
    const title = page.getByRole('textbox', { name: '제목', exact: true })
    const other = page.getByRole('button', { name: '나', exact: true })
    await title.waitFor()
    expect(await other.isVisible()).toBe(false)

    const edge = (await page.locator('.right-resizer').boundingBox())!
    await page.mouse.move(edge.x + 2, 400)
    await page.mouse.down()
    await page.mouse.move(edge.x - 480, 400, { steps: 8 })
    await page.mouse.up()
    await other.waitFor({ state: 'visible' })
    expect(await width(page, '.right-body')).toBeGreaterThan(760)
    expect((await other.boundingBox())!.x).toBeLessThan((await title.boundingBox())!.x)
    if (process.env.PROTO_OUT) await page.screenshot({ path: join(process.env.PROTO_OUT, 'new-16-beside.png') })
    await other.click()
    await expect.poll(() => title.inputValue()).toBe('나')
    await page.getByRole('button', { name: '목록으로', exact: true }).click()
    await title.waitFor({ state: 'detached' })
    await page.locator('.right-resizer').dblclick()
    await other.click()
    await title.waitFor()
    expect(await other.isVisible()).toBe(false)
  })

  it('좁은 창에서는 닫힌 채 시작해 대화 위에 뜨고, 담는 동안은 떠 있다가 입력칸을 누르면 닫힌다', async () => {
    const app = await launchApp()
    const page = await prepare(app, `for (const title of ['가', '나']) await c.issues.create({ workspaceId: ws.id, title })`)
    await resize(app, 1100, 720)
    await waitNarrow(page)
    const dock = await width(page, '.dock')

    await openTab(page, '이슈')
    await page.getByRole('button', { name: '가 맥락에 담기' }).click()
    await page.getByRole('button', { name: '나 맥락에 담기' }).click()
    expect(await selectedTab(page)).toBe('이슈')
    expect(await width(page, '.dock')).toBe(dock)
    expect(await left(page, '.right-body')).toBeLessThan(await left(page, '.dock') + dock)

    await page.getByRole('textbox', { name: '지시' }).click({ position: { x: 10, y: 10 } })
    await expect.poll(() => selectedTab(page)).toBeNull()
    await page.getByRole('button', { name: '가 맥락에서 빼기' }).waitFor()
    await page.getByRole('button', { name: '나 맥락에서 빼기' }).waitFor()

    // 도구 칸은 도크가 포털로 그린다 — 칸 안을 누른 것이 대화를 누른 것으로 읽히면 안 된다
    await openTab(page, '폴더')
    await page.getByRole('region', { name: '코드 칸' }).getByRole('button', { name: 'other.ts', exact: true }).click()
    await page.locator('.cm-content').click()
    expect(await selectedTab(page)).toBe('폴더')

    await resize(app, 1440, 900)
    await expect.poll(() => selectedTab(page)).toBe('폴더')
    await page.getByRole('separator', { name: '오른쪽 칸 폭 조절' }).waitFor()
  }, 60_000)

  it('760×500과 200% 확대에서도 탭 여섯에 닿고 입력 카드가 잘리지 않는다', async () => {
    const app = await launchApp()
    const page = await prepare(app)
    const reachable = async () => {
      for (const name of TABS) {
        const tab = page.getByRole('tab', { name, exact: true })
        await tab.scrollIntoViewIfNeeded()
        const box = (await tab.boundingBox())!
        const size = await page.evaluate<{ w: number; h: number }>('({ w: window.innerWidth, h: window.innerHeight })')
        expect(box.x + box.width).toBeLessThanOrEqual(size.w)
        expect(box.y + box.height).toBeLessThanOrEqual(size.h)
      }
      await page.locator('.run-start').scrollIntoViewIfNeeded()
      const card = (await page.locator('.composer-card').boundingBox())!
      const dock = (await page.locator('.dock').boundingBox())!
      expect(card.x + card.width).toBeLessThanOrEqual(dock.x + dock.width)
      expect(card.y + card.height).toBeLessThanOrEqual(dock.y + dock.height)
      expect(await noDocumentScroll(page)).toBe(true)
    }
    await resize(app, 760, 500)
    await reachable()
    await resize(app, 1440, 900)
    await app.electron.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2) })
    await expect.poll(() => page.evaluate<number>('window.innerWidth')).toBeLessThan(900)
    await reachable()
    await app.electron.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1) })
  }, 60_000)

  it('칸을 닫아 두어도 대화록의 코드 칸에서 열기가 폴더 탭을 열고, 그 뒤에 연 파일은 탭을 다녀와도 남는다', async () => {
    const app = await launchApp({ env: { ONE_DESK_FAKE_SCRIPT: 'events', ONE_DESK_FAKE_STEP_MS: '30' } })
    const page = await prepare(app)
    await page.getByRole('textbox', { name: '지시' }).fill('고쳐줘')
    await page.getByRole('button', { name: '실행', exact: true }).click()
    await waitConvStatus(page, null, 'succeeded', 30_000)
    await page.getByRole('button', { name: '오른쪽 칸 숨기기' }).click()

    await page.locator('.turn').getByRole('button', { name: '자세히' }).click()
    await page.locator('.tl-file-row').filter({ hasText: 'auth.ts' }).getByRole('button', { name: '코드 칸에서 열기', exact: true }).click()
    expect(await selectedTab(page)).toBe('폴더')
    const path = page.locator('.code-pane-path')
    await expect.poll(() => path.innerText()).toBe('src/auth.ts')

    await page.getByRole('region', { name: '코드 칸' }).getByRole('button', { name: 'other.ts', exact: true }).click()
    await expect.poll(() => path.innerText()).toBe('other.ts')
    await openTab(page, '이슈')
    await openTab(page, '폴더')
    await expect.poll(() => path.innerText()).toBe('other.ts')
  }, 60_000)
})
