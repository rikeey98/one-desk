import { describe, it, expect, onTestFinished } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchApp, type AppSession } from './driver'
import { waitConvStatus } from './dock'
import { closeModelPicker, modelPill, openModelPicker, pickEffort, pickModel, switchAgent } from './modelPicker'

/**
 * 모델 풍선 (docs/sdlc/model-picker/) — 알약 하나가 연 풍선에서 agent · 모델 · effort를 고른다.
 *
 * 단위 테스트는 가짜 클라이언트가 준 목록을 그린다. "풍선 → IPC → core → 진짜 프로세스(`initialize`만 받고 끝나는 CLI) →
 * 목록 → 고른 값이 run의 인자"가 이어졌는지, 그리고 풍선이 입력부의 `overflow: hidden`에 잘리지 않는지는 여기서만 드러난다.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const FAKE_OPENCODE = resolve(HERE, '../core/runner/fixtures/fake-opencode.mjs')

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

const rowNames = (picker: Awaited<ReturnType<typeof openModelPicker>>) =>
  picker.locator('.model-picker-row-name').allTextContents()

describe('모델 풍선', () => {
  it('CLI가 알려 준 모델이 전부 보이고, 고른 모델과 effort가 run의 인자까지 간다', async () => {
    const captureDir = mkdtempSync(join(tmpdir(), 'one-desk-picker-'))
    onTestFinished(() => rmSync(captureDir, { recursive: true, force: true }))
    const capture = join(captureDir, 'args.json')
    const app = await launchApp({ env: { ONE_DESK_ARGS_CAPTURE: capture } })
    const { page } = app
    await prepare(app, 'picker-ws')

    // 1. 알약은 하나다 — 옛 알약 셋(agent 드롭다운 · 모델 입력칸 · effort 드롭다운)은 없다
    await expect.poll(() => modelPill(page).getAttribute('data-agent'), { timeout: 10_000 }).toBe('claude-code')
    expect(await page.locator('.composer-controls').getByLabel('agent', { exact: true }).count()).toBe(0)
    expect(await page.locator('.composer-controls').getByLabel('effort', { exact: true }).count()).toBe(0)

    // 2. 풍선의 목록은 진짜 프로세스가 `initialize`에 답한 것이다 — 가짜 CLI의 모델 셋
    const picker = await openModelPicker(page)
    await expect.poll(() => rowNames(picker), { timeout: 20_000 }).toEqual(['기본 모델', 'Fake Opus', 'Fake Sonnet', 'Fake Haiku'])
    // 같은 응답의 계정 정보는 화면 어디에도 없다
    expect(await page.content()).not.toContain('FAKE-ACCOUNT-MUST-NOT-LEAK')

    // 3. 풍선은 창 안에 통째로 선다 — 입력부(overflow: hidden)에 잘리지 않고 알약 위로 열린다
    const box = (await picker.boundingBox())!
    const pill = (await modelPill(page).boundingBox())!
    // e2e는 DOM 타입 없이 검사된다 — 식을 글로 넘긴다
    const view = await page.evaluate('({ width: innerWidth, height: innerHeight })') as { width: number; height: number }
    expect(box.width).toBeGreaterThan(300)
    expect(box.height).toBeGreaterThan(150)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(view.width)
    expect(box.y + box.height).toBeLessThanOrEqual(pill.y + 1)
    // 맨 위 줄을 실제로 누를 수 있다 — 무엇에도 가려지지 않았다
    await picker.getByRole('option').first().click({ trial: true })

    // 4. 모델을 고르면 effort 단계가 그 모델의 것이 된다 (Fake Sonnet은 셋)
    await pickModel(page, 'Fake Sonnet')
    await expect.poll(() => modelPill(page).getAttribute('data-model')).toBe('sonnet')
    await expect.poll(() => modelPill(page).textContent()).toContain('Fake Sonnet')
    const reopened = await openModelPicker(page)
    await expect.poll(() => reopened.getByRole('radio').evaluateAll((radios) => radios.map((r) => r.getAttribute('aria-label'))))
      .toEqual(['기본값', 'low', 'medium', 'high'])
    await closeModelPicker(page)
    await pickEffort(page, 'high')

    // 5. 실행 — 고른 값이 CLI 인자다
    await page.getByRole('textbox', { name: '지시' }).fill('아무거나')
    await page.getByRole('button', { name: '실행', exact: true }).click()
    await waitConvStatus(page, null, 'succeeded', 30_000)
    const args = JSON.parse(readFileSync(capture, 'utf8')) as string[]
    expect(args[args.indexOf('--model') + 1]).toBe('sonnet')
    expect(args[args.indexOf('--effort') + 1]).toBe('high')

    // 6. 끝줄의 모델은 CLI가 알려 온 것이다
    await expect.poll(() => page.locator('.turn-meta').first().textContent(), { timeout: 10_000 }).toContain('claude-fake-5[1m]')

    // 7. 이어 가는 대화에서는 다른 agent가 잠긴다
    const locked = await openModelPicker(page)
    const other = locked.getByRole('tab', { name: 'OpenCode', exact: true })
    expect(await other.getAttribute('aria-disabled')).toBe('true')
    expect(await other.getAttribute('title')).toBe('이어 가는 대화는 agent를 바꿀 수 없습니다')
    await closeModelPicker(page)

    await app.close()
  })

  it('OpenCode의 목록도 CLI의 것이고, 목록에 없는 이름은 그대로 쓴다', async () => {
    const app = await launchApp({ agentPath: FAKE_OPENCODE })
    const { page } = app
    await prepare(app, 'picker-oc')
    await switchAgent(page, 'opencode')

    const picker = await openModelPicker(page)
    await expect.poll(() => rowNames(picker), { timeout: 20_000 }).toEqual(['기본 모델', 'opencode/big-pickle', 'opencode/beam-free'])
    // OpenCode의 variant는 단계가 아니라 자유 입력이다
    expect(await picker.getByRole('radiogroup').count()).toBe(0)
    await picker.getByLabel('variant').fill('high')
    await closeModelPicker(page)
    await expect.poll(() => modelPill(page).getAttribute('data-effort')).toBe('high')

    // 검색 칸에 친 이름이 목록에 없으면 그대로 쓰는 줄이 선다
    await pickModel(page, 'fake/not-listed')
    await expect.poll(() => modelPill(page).getAttribute('data-model')).toBe('fake/not-listed')

    // Esc는 풍선만 닫는다 — 옆 칸에 열어 둔 이슈가 닫히지 않는다
    await page.getByPlaceholder('새 이슈 (첫 줄이 제목)').fill('열어 둔 이슈')
    await page.getByPlaceholder('새 이슈 (첫 줄이 제목)').press('Enter')
    await page.getByRole('button', { name: '열어 둔 이슈', exact: true }).click()
    await page.getByRole('button', { name: '목록으로' }).waitFor()
    await openModelPicker(page)
    await page.keyboard.press('Escape')
    await expect.poll(() => page.getByRole('dialog', { name: 'agent와 모델', exact: true }).count()).toBe(0)
    expect(await page.getByRole('button', { name: '목록으로' }).isVisible()).toBe(true)

    await app.close()
  })
})
