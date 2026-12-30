import { describe, it, expect } from 'vitest'
import { launchApp } from './driver'

/**
 * 첫 화면은 홈이고, 워크스페이스 · 폴더 · CLI가 갖춰지기 전에는 준비 단계다. 갖춰지면 그 자리에 입력칸이 선다. 입력칸에서 벌어지는 일은
 * `home-dispatch.e2e.ts`가 본다. 가짜 CLI는 `ONE_DESK_FAKE_AUTH=ok`일 때만 로그인된 것으로 답한다.
 */

describe('홈의 준비 단계 (docs/sdlc/home/ FR-14, home-dispatch dispatch FR-9a)', () => {
  it('아무것도 없으면 준비 단계이고, 단계마다 사이드바의 그 폼으로 보내며, 끝난 단계는 접힌다', async () => {
    const app = await launchApp({ env: { ONE_DESK_FAKE_AUTH: 'ok' } })
    const page = app.page

    // 첫 화면 — 홈의 준비 단계 (FR-14·FR-17)
    await page.getByRole('heading', { name: '시작하기' }).waitFor({ state: 'visible', timeout: 10_000 })
    expect(await page.title()).toBe('홈 — one-desk')

    // ① 사이드바의 workspace 입력칸으로 (FR-16)
    await page.getByRole('button', { name: '워크스페이스 만들기' }).click()
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("placeholder")')).toBe('새 workspace 이름…')
    await page.keyboard.type('홈-첫')
    await page.keyboard.press('Enter')
    // 홈에 남은 채로 ①이 접힌다 — 이름이 그 줄에 선다
    await page.locator('.home-step-done').filter({ hasText: '홈-첫' }).waitFor({ state: 'visible', timeout: 10_000 })

    // ② 사이드바의 repo 등록 폼을 펼쳐 포커스 — 폼을 둘 두지 않는다
    await page.getByRole('button', { name: '폴더 연결하기' }).click()
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("placeholder")')).toBe('repo 이름')
    await page.keyboard.type('샘플')
    await page.getByPlaceholder('/절대/경로').fill(app.repoDir)
    await page.getByRole('button', { name: '추가' }).click()

    // CLI가 로그인돼 있으므로 준비 단계가 사라지고 그 자리에 입력칸이 선다. 첫 대화를 따로 시키지 않는다
    await page.getByRole('textbox', { name: '무엇을 할까요?' }).waitFor({ state: 'visible', timeout: 20_000 })
    expect(await page.getByRole('heading', { name: '시작하기' }).count()).toBe(0)
  })
})
