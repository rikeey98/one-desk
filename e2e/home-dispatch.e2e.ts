import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Page } from 'playwright-core'
import { launchApp, type AppSession } from './driver'
import { convRow, waitConvStatus } from './dock'
import { makeRepo, query } from './fixtures'

/**
 * 홈에서 바로 맡기기 (`docs/sdlc/home-dispatch/dispatch-plan.md` §5) — 할 일을 적으면 agent가 어느 repo의 일인지 제안하고, 한 번 눌러 이슈가
 * 만들어져 worktree에서 돈다. 가짜 MCP CLI가 진짜 브리지로 `propose_task`를 부른다. repo는 진짜 git 저장소다(worktree는 git이 만든다).
 */
const FAKE_MCP = resolve(process.cwd(), 'core/runner/fixtures/fake-claude-mcp.mjs')
const WAIT = { timeout: 45_000 }

const task = (when: string, title: string, candidates: string[], confident = true) => ({
  when, name: 'propose_task',
  arguments: { title, body: `${title}. 화면에서 확인한다.`, confident, candidates: candidates.map((repo) => ({ repo, reason: `${repo}의 일이다` })) }
})
/** 지시문은 조립된 전체라 repo 목록도 들어 있다 — 부를 때를 가르는 글은 이슈 제목과 겹치지 않아야 한다 */
const CALLS = [
  task('한꺼번에 셋', '정렬 버튼 추가', ['web']),
  task('한꺼번에 셋', '응답 시간 줄이기', ['web', 'api'], false),
  task('한꺼번에 셋', 'RSS 고치기', ['web', 'blog']),
  task('하나만 부탁', '로그인 유지 시간 늘리기', ['api'])
]

const input = (page: Page) => page.getByRole('textbox', { name: '무엇을 할까요?' })
const goHome = (page: Page) => page.locator('button.home-link').click()
const inboxBadge = async (page: Page) => (await page.getByRole('button', { name: /^인박스\s*[\d!]*$/ }).textContent())?.replace(/\D/g, '')

/** 회사(api · web, 자동 실행 켬)와 개인(blog, 끔 · notes, git이 아님). 화면으로 만드는 길은 다른 e2e가 본다 */
async function seed(app: AppSession, setupCommand: string | null = null): Promise<Record<string, string>> {
  const dirs: Record<string, string> = Object.fromEntries(['api', 'web', 'blog'].map((n) => [n, makeRepo(app.repoDir, n)]))
  dirs['notes'] = join(app.repoDir, 'notes')
  mkdirSync(dirs['notes'])
  await app.page.evaluate(`(async () => {
    const c = window.oneDesk, dirs = ${JSON.stringify(dirs)}
    const company = (await c.workspaces.create({ name: '회사' })).id, personal = (await c.workspaces.create({ name: '개인' })).id
    for (const n of ['api', 'web']) await c.repos.create({ workspaceId: company, name: n, path: dirs[n] })
    for (const n of ['blog', 'notes']) await c.repos.create({ workspaceId: personal, name: n, path: dirs[n] })
    const setup = ${JSON.stringify(setupCommand)}
    if (setup) for (const r of await c.repos.list(company)) await c.repos.update({ id: r.id, setupCommand: setup })
    await c.settings.setDelegationModel({ agentKind: 'claude-code', model: 'fake-auto', effort: null })
    await c.delegations.setPolicy(company, { enabled: true, permission: 'edit' })
  })()`)
  await app.page.reload()
  await input(app.page).waitFor({ state: 'visible', timeout: 20_000 })
  return dirs
}

const launch = (env: Record<string, string> = {}) => launchApp({ agentPath: FAKE_MCP, env: { ONE_DESK_FAKE_MCP_CALL: JSON.stringify(CALLS), ...env } })

/** 홈에서 보내고 그 턴이 끝나기를 기다린다 */
async function ask(page: Page, text: string): Promise<void> {
  await input(page).fill(text)
  await page.getByRole('button', { name: '보내기' }).click()
  await page.locator('.turn-user').filter({ hasText: text }).waitFor({ state: 'visible', timeout: 10_000 })
  await waitConvStatus(page, text, 'succeeded', 45_000)
}

async function pick(page: Page, opener: RegExp, option: string): Promise<void> {
  await page.getByRole('button', { name: opener }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

describe('홈에서 바로 맡기기', () => {
  it('제안 셋을 고쳐 한 번에 맡기면 worktree에서 돌고, 확인할 때까지 인박스에 남는다', async () => {
    const app = await launch()
    const { page } = app
    await seed(app)
    await ask(page, '한꺼번에 셋')

    // 줄마다 제목과 repo, 단추 하나. 확신이 없는 줄은 repo를 고르라고 한다
    const rows = page.locator('.task-row')
    expect(await rows.count()).toBe(3)
    expect(await rows.nth(0).textContent()).toContain('회사 · web')
    expect(await rows.nth(1).textContent()).toContain('repo 고르기')
    expect(await page.locator('.turn-answer').count()).toBe(0)
    await page.getByRole('button', { name: '2개 맡기기', exact: true }).waitFor()
    await pick(page, /^응답 시간 줄이기의 repo/, '회사 · api')
    // 다른 워크스페이스의 repo로 바꾸면 그 워크스페이스의 자동 실행이 꺼져 있다고 말하고, 단추가 켠다
    await pick(page, /^RSS 고치기의 repo/, '개인 · blog')
    expect(await rows.nth(2).textContent()).toContain('개인의 자동 실행이 꺼져 있습니다')
    await page.getByRole('button', { name: '켜고 3개 맡기기', exact: true }).click()

    await expect.poll(() => page.locator('.task-row-done').filter({ hasText: '맡겼습니다' }).count(), WAIT).toBe(3)
    expect(await page.locator('.task-hand-button').count()).toBe(0)
    const issues = await query<{ title: string; ws: string; repo: string }>(app, `
      SELECT i.title AS title, w.name AS ws, r.name AS repo FROM issue i JOIN workspace w ON w.id = i.workspace_id
      JOIN issue_repo ir ON ir.issue_id = i.id JOIN repo r ON r.id = ir.repo_id ORDER BY i.title`)
    expect(issues).toEqual([
      { title: 'RSS 고치기', ws: '개인', repo: 'blog' }, { title: '응답 시간 줄이기', ws: '회사', repo: 'api' }, { title: '정렬 버튼 추가', ws: '회사', repo: 'web' }
    ])

    // 셋 다 repo 폴더가 아니라 worktree에서 돌았고, 인박스에 확인 대기로 온다. 제안을 다 처리한 홈 대화는 오지 않는다
    await expect.poll(() => inboxBadge(page), WAIT).toBe('3')
    const paths = await query<{ path: string }>(app, 'SELECT path FROM worktree')
    expect(paths.filter((w) => existsSync(w.path))).toHaveLength(3)
    await page.getByRole('button', { name: /^인박스\s*[\d!]*$/ }).click()
    const items = page.locator('.inbox-item')
    await expect.poll(() => items.filter({ hasText: '확인 대기' }).count(), WAIT).toBe(3)
    expect(await items.count()).toBe(3)

    // 열어 보고 와도 남아 있다 — 확인하고 닫을 때까지다
    await items.filter({ hasText: '정렬 버튼 추가' }).getByRole('button', { name: '대화 열기' }).click()
    await page.locator('.turn-user').first().waitFor({ state: 'visible', timeout: 10_000 })
    await page.waitForTimeout(500)
    expect(await inboxBadge(page)).toBe('3')

    // 맡긴 줄의 제목은 그 이슈로 가는 길이고, 앱을 다시 켜도 남는다
    await app.relaunch()
    const again = app.page
    await input(again).waitFor({ state: 'visible', timeout: 20_000 })
    expect(await again.getByRole('button', { name: '확인할 일 3개' }).count()).toBe(1)
    await convRow(again, '한꺼번에 셋').click()
    await again.getByRole('button', { name: 'RSS 고치기', exact: true }).click()
    await expect.poll(() => again.getByRole('textbox', { name: '제목', exact: true }).inputValue(), WAIT).toBe('RSS 고치기')
    expect(await again.title()).toBe('개인 — one-desk')
  }, 240_000)

  it('repo를 미리 고르면 AI를 거치지 않고 그 자리에서 맡긴다 — 맡길 수 없는 곳이면 글을 두고 까닭을 말한다', async () => {
    const app = await launch()
    const { page } = app
    await seed(app)

    await pick(page, /^맡길 곳/, '개인 · notes')
    await input(page).fill('메모 정리')
    await page.getByText('git repo가 아닙니다: notes').waitFor({ state: 'visible', timeout: 10_000 })
    expect(await page.getByRole('button', { name: '이 repo에 맡기기' }).isDisabled()).toBe(true)
    expect(await input(page).inputValue()).toBe('메모 정리')

    // 찾아서 고르고 키보드로 보낸다
    await page.getByRole('button', { name: /^맡길 곳/ }).click()
    await page.getByRole('combobox', { name: 'repo 찾기' }).fill('api')
    await page.keyboard.press('Enter')
    await input(page).fill('로그인 유지 시간 늘리기\n30분으로 한다')
    await input(page).press('Control+Enter')
    await page.getByRole('button', { name: '맡겼습니다 · 회사 · api' }).waitFor({ state: 'visible', timeout: 10_000 })
    // 화면은 그대로다 — 대화가 생기지 않고, 글과 고른 repo가 비었다
    expect(await input(page).inputValue()).toBe('')
    expect(await page.getByRole('button', { name: '맡길 곳, 알아서 고르기' }).count()).toBe(1)
    expect(await page.locator('.turn-user').count()).toBe(0)
    expect(await page.locator('.dock-conv').count()).toBe(0)
    expect(await query(app, 'SELECT title, body FROM issue')).toEqual([{ title: '로그인 유지 시간 늘리기', body: '30분으로 한다' }])
    await expect.poll(() => inboxBadge(page), WAIT).toBe('1')
  }, 180_000)

  it('시작 전에 막힌 맡김은 인박스에 까닭과 함께 한 줄로 서고, 배지와 확인할 일이 같은 수다', async () => {
    const app = await launch()
    const { page } = app
    await seed(app, 'exit 3')
    await ask(page, '하나만 부탁')
    await page.getByRole('button', { name: '맡기기', exact: true }).click()
    await expect.poll(() => inboxBadge(page), WAIT).toBe('1')
    await goHome(page)
    await page.getByRole('button', { name: '확인할 일 1개' }).click()
    const line = page.locator('.inbox-list > li').filter({ hasText: '로그인 유지 시간 늘리기' })
    await line.waitFor({ state: 'visible', timeout: 10_000 })
    expect(await line.textContent()).toContain('막힘')
    await line.getByRole('button', { name: '이슈 열기' }).click()
    await expect.poll(() => page.getByRole('textbox', { name: '제목', exact: true }).inputValue(), WAIT).toBe('로그인 유지 시간 늘리기')
  }, 180_000)

  it('이어 말하고, 홈을 누르면 빈 첫 화면이며, 지난 대화는 사이드바에서 다시 연다 — 치던 글은 대화마다 남는다', async () => {
    const app = await launch()
    const { page } = app
    await seed(app)
    await ask(page, '이번 주에 뭘 했지')
    await input(page).fill('그럼 어제는')
    await input(page).press('Control+Enter')
    await expect.poll(() => page.locator('.turn-user').count(), WAIT).toBe(2)
    await waitConvStatus(page, '이번 주에 뭘 했지', 'succeeded', 30_000)
    await input(page).fill('치다 만 글')

    await goHome(page)
    await expect.poll(() => page.locator('.turn-user').count()).toBe(0)
    expect(await input(page).inputValue()).toBe('')
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('무엇을 할까요?')
    await convRow(page, '이번 주에 뭘 했지').click()
    await expect.poll(() => page.locator('.turn-user').count()).toBe(2)
    expect(await input(page).inputValue()).toBe('치다 만 글')
  }, 120_000)

  it('낮은 창과 200% 확대에서도 입력칸과 단추가 잘리지 않고 문서가 스크롤되지 않는다', async () => {
    const app = await launch()
    const { page } = app
    await seed(app)
    await ask(page, '한꺼번에 셋')
    /** 입력칸 · 전송 · repo 고르기가 창 안에 있고 문서는 창보다 크지 않다 */
    const fits = () => page.evaluate<string[]>(`(() => {
      const out = []
      for (const s of ['.home-input', '.home-input .run-start', '.home-input .repo-pick']) {
        const r = document.querySelector(s).getBoundingClientRect()
        if (r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) out.push(s + ' ' + JSON.stringify(r))
      }
      const doc = document.documentElement
      if (doc.scrollHeight > innerHeight || doc.scrollWidth > innerWidth) out.push('문서 ' + doc.scrollWidth + '×' + doc.scrollHeight + ' > ' + innerWidth + '×' + innerHeight)
      return out
    })()`)
    const resize = async (zoom: number, width: number, height: number) => {
      const before = await page.evaluate<string>('innerWidth + "x" + innerHeight')
      await app.electron.evaluate(({ BrowserWindow }, s) => {
        const win = BrowserWindow.getAllWindows()[0]!
        win.webContents.setZoomFactor(s.zoom)
        win.setContentSize(s.width, s.height)
      }, { zoom, width, height })
      await expect.poll(() => page.evaluate<string>('innerWidth + "x" + innerHeight'), { timeout: 10_000 }).not.toBe(before)
      await page.waitForTimeout(300)
    }

    await resize(1, 1100, 520)
    expect(await fits()).toEqual([])
    await resize(2, 1440, 900)
    expect(await fits()).toEqual([])
    // 접힌 사이드바에는 목록이 없다 — 대화 칸으로 돌아오지도 않는다 (FR-6)
    expect(await page.locator('.dock-conv').count()).toBe(0)
    await goHome(page)
    expect(await fits()).toEqual([])
  }, 120_000)
})
