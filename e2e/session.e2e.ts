import { describe, it, expect } from 'vitest'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Locator, Page } from 'playwright-core'
import { launchApp, type AppSession } from './driver'
import { waitConvStatus } from './dock'

/**
 * 대화마다 떠 있는 agent 프로세스 (docs/sdlc/agent-sessions/ plan 8단계).
 *
 * 가짜 CLI는 `ONE_DESK_FAKE_PID=1`이면 답 끝에 제 pid를 적는다 — 두 턴이 같은 프로세스에서 돌았는지를 화면의 답으로 본다.
 * 프로세스가 살아 있는지는 그 pid로 OS에 묻는다(`process.kill(pid, 0)`). 단위 테스트는 풀·세션·manager를 따로 보므로,
 * "대화의 뿌리 id → 풀 → 세션 → 진짜 프로세스"와 설정·대화 끝내기·앱 종료의 배선이 이어졌는지는 여기서만 드러난다.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const FAKE_OPENCODE = resolve(HERE, '../core/runner/fixtures/fake-opencode.mjs')

const isAlive = (pid: number) => { try { process.kill(pid, 0); return 'alive' } catch { return 'gone' } }

async function prepare(app: AppSession, workspace: string): Promise<void> {
  const { page } = app
  await page.getByPlaceholder('새 workspace 이름…').fill(workspace)
  await page.getByPlaceholder('새 workspace 이름…').press('Enter')
  const ws = page.getByRole('button', { name: workspace, exact: true })
  await ws.waitFor({ state: 'visible', timeout: 10_000 })
  await ws.click()
  await page.getByRole('button', { name: 'repo 등록' }).click()
  await page.getByPlaceholder('repo 이름').fill('샘플')
  await page.getByPlaceholder('/절대/경로').fill(app.repoDir)
  await page.getByRole('button', { name: '추가', exact: true }).click()
  await page.getByRole('button', { name: '샘플 맥락에 담기' }).waitFor({ state: 'visible', timeout: 10_000 })
}

function turnOf(page: Page, prompt: string): Locator {
  return page.locator('.turn').filter({ has: page.locator('.turn-user', { hasText: prompt }) })
}

/** 지시를 보내고 그 턴이 대화록에 설 때까지 기다린다 — 입력부가 갈아끼워진 뒤의 안정된 인스턴스를 보장한다 */
async function send(page: Page, prompt: string): Promise<void> {
  await page.getByRole('textbox', { name: '지시' }).fill(prompt)
  await page.getByRole('button', { name: '실행', exact: true }).click()
  await turnOf(page, prompt).waitFor({ state: 'visible', timeout: 10_000 })
}

/** 그 턴의 답에 가짜가 적은 수 — `pid:<n>`·`child:<n>`. 답이 올 때까지 기다린다 */
async function numberIn(page: Page, prompt: string, key: 'pid' | 'child'): Promise<number> {
  const answer = turnOf(page, prompt).locator('.turn-answer')
  const pattern = new RegExp(`${key}:(\\d+)`)
  await expect.poll(async () => pattern.test((await answer.textContent()) ?? ''), { timeout: 30_000 }).toBe(true)
  return Number(pattern.exec((await answer.textContent()) ?? '')![1])
}

/** 지시를 보내고 그 턴이 돈 프로세스의 pid를 돌려준다 */
async function turnPid(page: Page, prompt: string): Promise<number> {
  await send(page, prompt)
  return numberIn(page, prompt, 'pid')
}

/** 도는 턴을 입력부의 중지로 멈추고 취소로 끝날 때까지 기다린다 */
async function sendAndStop(page: Page, prompt: string): Promise<void> {
  await send(page, prompt)
  await page.getByRole('button', { name: '중지', exact: true }).click()
  await waitConvStatus(page, null, 'canceled', 20_000)
}

/** 에이전트 현황 패널의 `떠 있는 프로세스` 값. 줄이 없으면 null */
async function liveProcesses(page: Page): Promise<string | null> {
  await page.getByRole('button', { name: '에이전트 현황' }).click()
  const dialog = page.getByRole('dialog', { name: '에이전트 현황' })
  await dialog.waitFor({ state: 'visible', timeout: 5_000 })
  // 패널은 연 순간의 `app.info()`를 읽는다 — 실행 슬롯 줄이 서면 그 읽기가 끝난 것이다
  await dialog.getByText(/포트 \d+에서 받는 중/).waitFor({ state: 'visible', timeout: 5_000 })
  const value = dialog.locator('dt', { hasText: /^떠 있는 프로세스$/ }).locator('xpath=following-sibling::dd')
  const text = (await value.count()) === 0 ? null : await value.textContent()
  await dialog.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
  return text
}

describe('agent 프로세스', () => {
  it('같은 대화의 턴은 한 프로세스에서 돌고, 멈춰도 그 프로세스가 다음 턴을 받는다 — 권한을 바꾸면 새 프로세스가 대화를 잇는다', async () => {
    // 멈출 턴을 붙잡아 둘 만큼 늦춘다 — 중지를 누르기 전에 끝나 버리면 안 된다
    const app = await launchApp({ env: { ONE_DESK_FAKE_PID: '1', ONE_DESK_FAKE_DELAY_MS: '3000' } })
    const { page } = app
    await prepare(app, 'session-ws')

    const first = await turnPid(page, '첫 지시')
    expect(isAlive(first)).toBe('alive')
    // 턴이 끝나도 프로세스는 남고(FR-1), 다음 턴이 그것을 다시 쓴다
    expect(await turnPid(page, '둘째 지시')).toBe(first)

    // 멈추기는 프로세스를 끝내지 않는다 (FR-8)
    await sendAndStop(page, '멈출 지시')
    expect(isAlive(first)).toBe('alive')
    expect(await turnPid(page, '멈춘 뒤의 지시')).toBe(first)

    // 권한은 띄울 때 정해진다 — 바꾸면 내리고 새로 띄워 같은 대화를 잇는다 (spec §2-2)
    await page.getByLabel('권한').selectOption('read_only')
    const replaced = await turnPid(page, '권한을 바꾼 뒤의 지시')
    expect(replaced).not.toBe(first)
    await expect.poll(() => isAlive(first), { timeout: 15_000 }).toBe('gone')
    expect(await page.locator('.dock-conv').count()).toBe(1)
    expect(await page.locator('.turn').count()).toBe(5)
  })

  it('유지 시간을 0으로 저장하면 턴이 끝날 때마다 프로세스를 내린다 — 설정의 IPC 왕복', async () => {
    const app = await launchApp({ env: { ONE_DESK_FAKE_PID: '1' } })
    const { page } = app
    await prepare(app, 'idle-ws')
    const ws = page.getByRole('button', { name: 'idle-ws', exact: true })

    await page.getByRole('button', { name: '설정' }).click()
    await page.getByRole('tab', { name: '앱' }).click()
    const idle = page.getByLabel('유지 시간(분)')
    await idle.waitFor({ state: 'visible', timeout: 10_000 })
    expect(await idle.inputValue()).toBe('10')
    await idle.fill('0')
    const save = page.getByRole('button', { name: '유지 시간 저장', exact: true })
    await save.click()
    // 저장이 끝나면 바뀐 것이 없어 버튼이 잠긴다
    await expect.poll(() => save.isDisabled(), { timeout: 5_000 }).toBe(true)

    // 화면을 떠났다 돌아와 다시 읽은 값이다 — 쓰기와 읽기가 둘 다 IPC를 건넜다
    await ws.click()
    await page.getByRole('button', { name: '설정' }).click()
    await page.getByRole('tab', { name: '앱' }).click()
    await expect.poll(() => page.getByLabel('유지 시간(분)').inputValue(), { timeout: 10_000 }).toBe('0')
    await ws.click()

    const first = await turnPid(page, '첫 지시')
    await expect.poll(() => isAlive(first), { timeout: 15_000 }).toBe('gone')
    expect(await liveProcesses(page)).toBeNull()
    const second = await turnPid(page, '둘째 지시')
    expect(second).not.toBe(first)
    expect(await page.locator('.dock-conv').count()).toBe(1)
  })

  it('대화를 끝내면 그 프로세스가 내려간다 — 에이전트 현황의 수가 따라간다', async () => {
    const app = await launchApp({ env: { ONE_DESK_FAKE_PID: '1' } })
    const { page } = app
    await prepare(app, 'life-ws')

    const pid = await turnPid(page, '끝낼 대화')
    expect(isAlive(pid)).toBe('alive')
    expect(await liveProcesses(page)).toBe('1')

    await page.locator('.conv-header').getByRole('button', { name: '대화 메뉴' }).click()
    await page.getByRole('menuitem', { name: '대화 끝내기' }).click()
    await expect.poll(() => isAlive(pid), { timeout: 15_000 }).toBe('gone')
    expect(await liveProcesses(page)).toBeNull()
  })

  it('앱을 끄면 놀던 프로세스와 그것이 띄운 자식까지 남지 않는다', async () => {
    // **자식을 띄운 대화를 앱이 떠 있는 동안 정리해서 내리지 않는다**(대화 끝내기·유지 시간 0). 그렇게 내리면 가짜의 자식이
    // 고아로 남는데, 그 자식은 Electron의 출력 파이프(Playwright가 쥔 것)를 물려받아 `app.close()`가 끝나지 않는다(실측)
    const app = await launchApp({ env: { ONE_DESK_FAKE_PID: '1', ONE_DESK_FAKE_CHILD: '1' } })
    const { page } = app
    await prepare(app, 'quit-ws')

    const idle = await turnPid(page, '앱을 끌 때 놀고 있을 대화')
    const child = await numberIn(page, '앱을 끌 때 놀고 있을 대화', 'child')
    expect(isAlive(idle)).toBe('alive')
    expect(isAlive(child)).toBe('alive')

    try {
      await app.close()
      await expect.poll(() => isAlive(idle), { timeout: 15_000 }).toBe('gone')
      // 자식은 콘솔·job 밖(detached)이다 — 트리째 끝내야만 죽는다. posix의 앱 종료는 그룹 종료라 새 세션의 자식은 남는 것이
      // 규칙이다(터미널 탭의 닫기와 같다)
      if (process.platform === 'win32') await expect.poll(() => isAlive(child), { timeout: 15_000 }).toBe('gone')
    } finally {
      // 빨개져도 자식을 남기지 않는다
      if (isAlive(child) === 'alive') process.kill(child, 'SIGKILL')
    }
  })

  it('OpenCode — 두 턴이 한 프로세스에서 돌고, 멈춘 뒤에도 그 프로세스가 다음 턴을 받는다', async () => {
    const app = await launchApp({ agentPath: FAKE_OPENCODE, env: { ONE_DESK_FAKE_PID: '1' } })
    const { page } = app
    await prepare(app, 'oc-session-ws')
    // 입력부의 칸은 알약이고 이름은 aria-label이다 — '스킬 / 에이전트' 패널과 갈리게 exact로 잡는다
    await page.getByLabel('agent', { exact: true }).selectOption('opencode')

    const first = await turnPid(page, '첫 지시')
    expect(isAlive(first)).toBe('alive')
    expect(await turnPid(page, '둘째 지시')).toBe(first)

    // `[오래]`는 가짜가 30초를 쉬는 지시다 — `session/cancel`로 멈춘다
    await sendAndStop(page, '[오래] 멈출 지시')
    expect(isAlive(first)).toBe('alive')
    expect(await turnPid(page, '멈춘 뒤의 지시')).toBe(first)
    expect(await page.locator('.dock-conv').count()).toBe(1)
  })
})
