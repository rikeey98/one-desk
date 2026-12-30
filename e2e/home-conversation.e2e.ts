import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { Page } from 'playwright-core'
import { launchApp, type AppSession } from './driver'
import { waitConvStatus } from './dock'
import { createWorkspace } from './workspace'

/**
 * 홈 대화 (`docs/sdlc/home-conversation/` spec §4) — 홈의 입력칸에서 보낸 대화가 홈 폴더 · 읽기 전용으로 돌고, 가짜 MCP CLI가
 * 브리지를 거쳐 진짜로 부른 `list_conversations`가 **두 workspace의 대화를** 돌려준다. 그 대화는 사이드바에 없고 인박스에 `홈`으로 뜨며,
 * 인박스의 `대화 열기`가 홈에서 연다.
 */
const FAKE_MCP = resolve(process.cwd(), 'core/runner/fixtures/fake-claude-mcp.mjs')

interface Capture {
  cwd: string
  argv: string[]
  result: string
}

async function addWorkspace(app: AppSession, ws: string, repoName: string): Promise<void> {
  const page = app.page
  await createWorkspace(page, ws)
  await page.getByRole('button', { name: 'repo 등록' }).click()
  await page.getByPlaceholder('repo 이름').fill(repoName)
  await page.getByPlaceholder('/절대/경로').fill(app.repoDir)
  await page.getByRole('button', { name: '추가' }).click()
  await page.getByRole('button', { name: `${repoName} 맥락에 담기` }).waitFor({ state: 'visible', timeout: 10_000 })
}

/** 지금 보이는 도크에서 새 대화를 보내고 그 턴이 끝나기를 기다린다 */
async function send(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: '지시' }).fill(text)
  await page.getByRole('button', { name: '실행', exact: true }).click()
  await page.locator('.turn-user').filter({ hasText: text }).waitFor({ state: 'visible', timeout: 10_000 })
  await waitConvStatus(page, null, 'succeeded', 30_000)
}

describe('홈 대화', () => {
  it('홈에서 보낸 대화가 홈 폴더 · 읽기 전용으로 돌며 두 workspace의 대화를 읽고, 인박스에서 홈으로 돌아온다', async () => {
    const captureFile = join(mkdtempSync(join(tmpdir(), 'one-desk-home-conv-')), 'capture.json')
    const app = await launchApp({
      agentPath: FAKE_MCP,
      env: {
        ONE_DESK_FAKE_MCP_CALL: JSON.stringify({ name: 'list_conversations', arguments: {} }),
        ONE_DESK_FAKE_MCP_CAPTURE: captureFile
      }
    })
    const page = app.page
    try {
      await addWorkspace(app, 'e2e-회사', 'api')
      await page.getByLabel('권한').selectOption('read_only')
      await send(page, '회사 쪽 대화')
      await addWorkspace(app, 'e2e-개인', 'blog')
      await page.getByLabel('권한').selectOption('read_only')
      await send(page, '개인 쪽 대화')

      // 홈 — 입력칸에서 보내면 그 자리가 대화가 된다. 보던 workspace의 대화 목록은 홈의 목록으로 바뀐다
      await page.locator('button.home-link').click()
      const input = page.getByRole('textbox', { name: '무엇을 할까요?' })
      await input.fill('내가 뭐 하고 있었지')
      await page.getByRole('button', { name: '보내기' }).click()
      await page.locator('.turn-user').filter({ hasText: '내가 뭐 하고 있었지' }).waitFor({ state: 'visible', timeout: 10_000 })
      await waitConvStatus(page, null, 'succeeded', 30_000)
      expect(await page.locator('.dock-conv').count()).toBe(1)

      const got = JSON.parse(readFileSync(captureFile, 'utf8')) as Capture
      expect(basename(got.cwd)).toBe('home-conversation')
      expect(got.argv).toContain('--tools')
      expect(got.argv[got.argv.indexOf('--disallowedTools') + 1]).toContain('Edit')
      const rows = JSON.parse(got.result) as Array<{ workspaceName: string; title: string }>
      expect(rows.map((r) => r.workspaceName).sort()).toEqual(['e2e-개인', 'e2e-회사'])

      // 사이드바에는 두 workspace뿐이다
      await page.getByRole('button', { name: '워크스페이스 바꾸기' }).click()
      expect(await page.getByRole('dialog', { name: '워크스페이스 고르기' }).getByRole('option').count()).toBe(2)
      await page.keyboard.press('Escape')

      // 인박스에 홈으로 뜨고, 대화 열기가 홈에서 연다
      await page.getByRole('button', { name: /^인박스\s*[\d!]*$/ }).click()
      const item = page.locator('.inbox-item').filter({ hasText: '내가 뭐 하고 있었지' })
      await item.waitFor({ state: 'visible', timeout: 10_000 })
      expect(await item.locator('.inbox-ws').innerText()).toBe('홈')
      await item.getByRole('button', { name: '대화 열기' }).click()
      await page.getByRole('region', { name: '홈' }).waitFor({ state: 'visible', timeout: 10_000 })
      await page.locator('.turn-user').filter({ hasText: '내가 뭐 하고 있었지' }).waitFor({ state: 'visible', timeout: 10_000 })
    } finally {
      await app.close()
    }
  })
})
