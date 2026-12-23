import { mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { launchApp } from './driver'
import { waitConvStatus } from './dock'

const OUT = process.env['ONE_DESK_CAPTURE_DIR']

/**
 * 인박스의 원문 · AI 요약 (`docs/sdlc/inbox-summary/`). 단위 테스트가 못 보는 것 — 버튼에서 실제 CLI 프로세스까지의 왕복과,
 * 요약이 대화·run에 아무것도 남기지 않고 DB에 남는 것.
 */
describe('인박스 요약', () => {
  it('원문은 답을 보이고, 요약은 누를 때만 따로 띄운 CLI가 쓰며, 다시 켜도 남는다', async () => {
    const capture = resolve(import.meta.dirname, 'artifacts', `summary-capture-${process.pid}.json`)
    mkdirSync(resolve(capture, '..'), { recursive: true })
    const app = await launchApp({ env: { ONE_DESK_SUMMARY_CAPTURE: capture, ONE_DESK_FAKE_DELAY_MS: '300', ONE_DESK_FAKE_SUMMARY_MS: '700' } })
    const setUp = async () => {
      const { page } = app
      await page.getByPlaceholder('새 workspace 이름…').fill('sum-ws')
      await page.getByPlaceholder('새 workspace 이름…').press('Enter')
      await page.getByRole('button', { name: 'sum-ws', exact: true }).click()
      await page.getByRole('button', { name: 'repo 등록' }).click()
      await page.getByPlaceholder('repo 이름').fill('샘플')
      await page.getByPlaceholder('/절대/경로').fill(app.repoDir)
      await page.getByRole('button', { name: '추가' }).click()
      await page.getByRole('button', { name: '샘플 맥락에 담기' }).waitFor({ state: 'visible' })
      await page.getByPlaceholder(/무엇을 시킬지/).fill('만료 검사를 고쳐줘')
      await page.getByRole('button', { name: '실행', exact: true }).click()
      await waitConvStatus(page, '만료 검사를 고쳐줘', 'succeeded')
    }
    const openInbox = () => app.page.getByRole('navigation').getByRole('button', { name: /인박스/ }).click()
    const shot = async (name: string) => {
      if (!OUT) return
      for (const colorScheme of ['light', 'dark'] as const) {
        await app.page.emulateMedia({ colorScheme })
        await app.page.waitForTimeout(250)
        await app.page.screenshot({ path: join(OUT, `${name}-${colorScheme}.png`) })
      }
      await app.page.emulateMedia({ colorScheme: 'light' })
    }

    await setUp()
    await openInbox()
    const card = () => app.page.locator('.inbox-item').filter({ hasText: 'sum-ws' })
    await card().locator('.inbox-answer').getByText('끝남').waitFor({ state: 'visible' })
    await shot('inbox-original')

    await app.page.getByRole('button', { name: 'AI 요약', exact: true }).click()
    await app.page.getByRole('button', { name: '모두 요약 (1건)' }).waitFor({ state: 'visible' })
    await shot('inbox-ai-empty')
    await card().getByRole('button', { name: '요약하기' }).click()
    await card().getByRole('button', { name: '요약하는 중…' }).waitFor({ state: 'visible' })
    await card().getByText('만료 검사를 고쳤다.').waitFor({ state: 'visible' })
    expect(await card().locator('dt').allTextContents()).toEqual(['한 일', '결과', '남은 일'])
    expect(await app.page.getByRole('button', { name: /모두 요약/ }).count()).toBe(0)
    await shot('inbox-ai')

    const sent = JSON.parse(readFileSync(capture, 'utf8')) as { args: string[]; cwd: string; stdin: string }
    expect(sent.stdin).toContain('만료 검사를 고쳐줘')
    expect(sent.args[sent.args.indexOf('--tools') + 1]).toBe('')
    expect(sent.cwd.toLowerCase()).not.toContain(app.repoDir.toLowerCase())

    // 대화에는 턴이 늘지 않았고, 앱을 다시 켜도 요약과 고른 보기가 남는다
    await app.relaunch()
    await openInbox()
    await card().getByText('만료 검사를 고쳤다.').waitFor({ state: 'visible' })
    expect(await card().getByText(/\d턴/).count()).toBe(0)
  })

  it('요약이 실패하면 이유를 말하고 원문이 남는다', async () => {
    const app = await launchApp({ env: { ONE_DESK_FAKE_DELAY_MS: '300', ONE_DESK_FAKE_SUMMARY: 'fail' } })
    const { page } = app
    await page.getByPlaceholder('새 workspace 이름…').fill('fail-ws')
    await page.getByPlaceholder('새 workspace 이름…').press('Enter')
    await page.getByRole('button', { name: 'fail-ws', exact: true }).click()
    await page.getByRole('button', { name: 'repo 등록' }).click()
    await page.getByPlaceholder('repo 이름').fill('샘플')
    await page.getByPlaceholder('/절대/경로').fill(app.repoDir)
    await page.getByRole('button', { name: '추가' }).click()
    await page.getByRole('button', { name: '샘플 맥락에 담기' }).waitFor({ state: 'visible' })
    await page.getByPlaceholder(/무엇을 시킬지/).fill('요약이 실패할 대화')
    await page.getByRole('button', { name: '실행', exact: true }).click()
    await waitConvStatus(page, '요약이 실패할 대화', 'succeeded')
    await page.getByRole('navigation').getByRole('button', { name: /인박스/ }).click()
    await page.getByRole('button', { name: 'AI 요약', exact: true }).click()
    await page.getByRole('button', { name: '요약하기' }).click()
    await page.getByText('요약하지 못했습니다: Not logged in · Please run /login').waitFor({ state: 'visible' })
    await page.locator('.inbox-answer').getByText('끝남').waitFor({ state: 'visible' })
  })
})
