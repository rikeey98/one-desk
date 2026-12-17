import type { Locator, Page } from 'playwright-core'

/**
 * 입력 카드의 모델 알약과 그 풍선 (docs/sdlc/model-picker/). agent · 모델 · effort를 알약 하나가 연 풍선에서 고른다 —
 * 예전의 `getByLabel('agent')`·`getByLabel('모델')`·`getByLabel('effort')`는 없다.
 *
 * 알약은 **보이는 이름**을 그리므로(`Sonnet 5.5`) 값은 `data-agent`·`data-model`·`data-effort`로 읽는다.
 */
const AGENT_LABELS = { 'claude-code': 'Claude Code', opencode: 'OpenCode' } as const
type AgentKind = keyof typeof AGENT_LABELS

export const modelPill = (page: Page): Locator => page.getByRole('button', { name: '모델 고르기', exact: true })
export const modelPicker = (page: Page): Locator => page.getByRole('dialog', { name: 'agent와 모델', exact: true })

export async function openModelPicker(page: Page): Promise<Locator> {
  const picker = modelPicker(page)
  if (!(await picker.isVisible())) await modelPill(page).click()
  await picker.waitFor({ state: 'visible', timeout: 10_000 })
  return picker
}

export async function closeModelPicker(page: Page): Promise<void> {
  const picker = modelPicker(page)
  if (await picker.isVisible()) await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'hidden', timeout: 10_000 })
}

/** agent 줄에서 고른다. 모델·effort는 입력부가 그 agent의 workspace 기본값으로 세운다 */
export async function switchAgent(page: Page, kind: AgentKind): Promise<void> {
  const picker = await openModelPicker(page)
  await picker.getByRole('tab', { name: AGENT_LABELS[kind], exact: true }).click()
  await closeModelPicker(page)
  await modelPill(page).and(page.locator(`[data-agent="${kind}"]`)).waitFor({ state: 'visible', timeout: 10_000 })
}

/** 검색 칸에 이름을 치고 그 값의 줄을 누른다 — 목록에 없으면 "그대로 쓰기" 줄이다 */
export async function pickModel(page: Page, value: string): Promise<void> {
  const picker = await openModelPicker(page)
  await picker.getByRole('combobox', { name: '모델 검색' }).fill(value)
  await picker.getByRole('option').filter({ hasText: value }).first().click()
  await picker.waitFor({ state: 'hidden', timeout: 10_000 })
}

/** claude의 effort 단계. 빈 문자열은 기본값이다 */
export async function pickEffort(page: Page, value: string): Promise<void> {
  const picker = await openModelPicker(page)
  await picker.getByRole('radio', { name: value === '' ? '기본값' : value, exact: true }).click()
  await closeModelPicker(page)
}
