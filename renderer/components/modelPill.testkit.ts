import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AGENT_LABELS } from '../agents'
import type { AgentKind } from '@shared/models'

/**
 * 모델 알약과 그 풍선을 모는 테스트 도우미 (docs/sdlc/model-picker/). 알약은 **보이는 이름**(`Sonnet 5.5`)을 그리므로
 * 값은 `data-agent`·`data-model`·`data-effort`로 읽는다 — CLI에 넘어가는 것이 그 값이다.
 */
export const modelPill = (): HTMLElement => screen.getByRole('button', { name: '모델 고르기' })
export const findModelPill = (): Promise<HTMLElement> => screen.findByRole('button', { name: '모델 고르기' })

/** 열려 있는 풍선. jsdom에는 popover API가 없어 보통 요소로 보인다 */
export const modelPicker = (): HTMLElement => screen.getByRole('dialog', { name: 'agent와 모델' })

export async function openModelPicker(): Promise<HTMLElement> {
  if (!screen.queryByRole('dialog', { name: 'agent와 모델' })) await userEvent.click(modelPill())
  return modelPicker()
}

export async function closeModelPicker(): Promise<void> {
  if (screen.queryByRole('dialog', { name: 'agent와 모델' })) await userEvent.keyboard('{Escape}')
}

/** agent 줄에서 고른다 — 풍선은 닫는다 */
export async function switchAgent(kind: AgentKind): Promise<void> {
  const picker = await openModelPicker()
  await userEvent.click(within(picker).getByRole('tab', { name: AGENT_LABELS[kind] }))
  await closeModelPicker()
}

/** 검색 칸에 이름을 치고 Enter — 목록에 있으면 그 줄, 없으면 "그대로 쓰기" 줄이 골라진다 */
export async function pickModel(name: string): Promise<void> {
  const picker = await openModelPicker()
  await userEvent.type(within(picker).getByRole('combobox', { name: '모델 검색' }), `${name}{Enter}`)
}

/** claude의 effort 단계를 고른다. 빈 문자열은 기본값이다 */
export async function pickEffort(value: string): Promise<void> {
  const picker = await openModelPicker()
  await userEvent.click(within(picker).getByRole('radio', { name: value === '' ? '기본값' : value }))
  await closeModelPicker()
}
