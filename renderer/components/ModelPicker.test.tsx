import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from '../client/ClientProvider'
import { ModelPicker } from './ModelPicker'
import { closeModelPicker, modelPill, openModelPicker, pickEffort, pickModel, switchAgent } from './modelPill.testkit'
import type { OneDeskClient } from '@shared/client'
import type { AgentKind, AgentModelChoices } from '@shared/models'

const FIVE = ['low', 'medium', 'high', 'xhigh', 'max']
const CHOICES: AgentModelChoices = {
  'claude-code': {
    cliDefault: { description: 'Opus 5.5 · 기본', efforts: FIVE },
    models: [
      { value: 'opus', label: 'Opus 5.5', description: '어려운 일에', efforts: FIVE },
      { value: 'sonnet', label: 'Sonnet 5.5', description: '보통 일에', efforts: ['low', 'medium', 'high'] },
      { value: 'claude-haiku-4-5', label: 'Haiku 4.5', description: null, efforts: [] }
    ],
    error: null
  },
  opencode: {
    cliDefault: null,
    models: [
      { value: 'opencode/big-pickle', label: null, description: null, efforts: null },
      { value: 'anthropic/claude-sonnet-5', label: null, description: null, efforts: null }
    ],
    error: null
  }
}

function makeClient(modelChoices = vi.fn().mockResolvedValue(CHOICES)) {
  return { client: { workspaces: { modelChoices } } as unknown as OneDeskClient, modelChoices }
}

/** 입력부가 하는 일을 흉내낸다 — agent를 바꾸면 모델·effort가 그 agent의 기본값(여기서는 빈 값)으로 간다 */
function Harness({ client, initial = {}, locked = false, blocked = null, cwd = '/tmp/api', onEscapeOutside }: {
  client: OneDeskClient
  initial?: { agentKind?: AgentKind; model?: string; effort?: string }
  locked?: boolean
  blocked?: AgentKind | null
  cwd?: string
  onEscapeOutside?: () => void
}) {
  const [agentKind, setAgentKind] = useState<AgentKind>(initial.agentKind ?? 'claude-code')
  const [model, setModel] = useState(initial.model ?? '')
  const [effort, setEffort] = useState(initial.effort ?? '')
  return (
    <ClientProvider client={client}>
      {/* Esc가 풍선 밖으로 새는지 본다 — 도크의 최대화 풀기·App의 항목 닫기가 이 자리다 */}
      <div onKeyDown={(e) => { if (e.key === 'Escape') onEscapeOutside?.() }}>
        <ModelPicker
          workspaceId="w1"
          cwd={cwd}
          agentKind={agentKind}
          model={model}
          effort={effort}
          agentLocked={locked}
          blockedReasonOf={(kind) => kind === blocked ? 'WSL repo에서는 OpenCode를 아직 쓸 수 없습니다' : null}
          onSwitchAgent={(kind) => { setAgentKind(kind); setModel(''); setEffort('') }}
          onPickModel={(kind, value) => { setAgentKind(kind); setModel(value) }}
          onEffort={setEffort}
        />
      </div>
    </ClientProvider>
  )
}

const optionNames = (picker: HTMLElement): string[] =>
  within(picker).getAllByRole('option').map((o) => o.querySelector('.model-picker-row-name')?.textContent ?? '')

describe('ModelPicker — 알약', () => {
  it('agent · 모델 · effort를 알약 하나가 말한다 — 넘어가는 값은 data 속성이다', () => {
    render(<Harness client={makeClient().client} initial={{ model: 'sonnet', effort: 'high' }} />)
    const pill = modelPill()
    expect(pill).toHaveTextContent('sonnet')
    expect(pill).toHaveTextContent('high')
    expect(pill).toHaveAttribute('title', 'Claude Code · sonnet · effort high')
    expect(pill).toHaveAttribute('data-agent', 'claude-code')
    expect(pill).toHaveAttribute('data-model', 'sonnet')
    expect(pill).toHaveAttribute('data-effort', 'high')
  })

  it('모델을 비웠으면 기본 모델이라 말하고 effort 조각이 없다', () => {
    render(<Harness client={makeClient().client} />)
    expect(modelPill()).toHaveTextContent(/^기본 모델$/)
    expect(modelPill()).toHaveAttribute('title', 'Claude Code · 기본 모델')
  })

  it('열기 전에는 목록을 묻지 않는다 — claude는 물을 때마다 프로세스를 띄운다', async () => {
    const { client, modelChoices } = makeClient()
    render(<Harness client={client} cwd="/tmp/web" />)
    expect(modelChoices).not.toHaveBeenCalled()

    await openModelPicker()
    expect(modelChoices).toHaveBeenCalledTimes(1)
    expect(modelChoices).toHaveBeenCalledWith('w1', '/tmp/web')

    // 닫았다 다시 열어도 같은 대상이면 다시 묻지 않는다
    await closeModelPicker()
    await openModelPicker()
    expect(modelChoices).toHaveBeenCalledTimes(1)
  })

  it('목록을 읽은 뒤에는 알약이 CLI의 표시 이름을 쓴다', async () => {
    render(<Harness client={makeClient().client} initial={{ model: 'sonnet' }} />)
    await openModelPicker()
    await waitFor(() => expect(modelPill()).toHaveTextContent('Sonnet 5.5'))
    expect(modelPill()).toHaveAttribute('data-model', 'sonnet')
  })
})

describe('ModelPicker — 목록', () => {
  it('그 agent의 모델이 전부 보인다 — 값이 들어 있어도 거르지 않고, 고른 줄에 표시가 선다', async () => {
    render(<Harness client={makeClient().client} initial={{ model: 'sonnet' }} />)
    const picker = await openModelPicker()
    await waitFor(() => expect(optionNames(picker)).toEqual(['기본 모델', 'Opus 5.5', 'Sonnet 5.5', 'Haiku 4.5']))
    expect(within(picker).getByRole('option', { selected: true })).toHaveTextContent('Sonnet 5.5')
    // 기본 모델 줄은 CLI가 알려 준 설명을 단다
    expect(within(picker).getAllByRole('option')[0]).toHaveTextContent('Opus 5.5 · 기본')
  })

  it('읽는 동안 claude는 별칭 표를 보이고 불러오는 중이라고 말한다', async () => {
    const { client } = makeClient(vi.fn().mockReturnValue(new Promise(() => {})))
    render(<Harness client={client} />)
    const picker = await openModelPicker()
    expect(optionNames(picker)).toEqual(['기본 모델', 'fable', 'opus', 'sonnet', 'haiku'])
    expect(within(picker).getByRole('status')).toHaveTextContent('목록을 불러오는 중…')
  })

  it('못 얻었으면 까닭을 말하고 별칭 표로 남는다 — 조회가 던져도 같다', async () => {
    const { client } = makeClient(vi.fn().mockRejectedValue(new Error('IPC 끊김')))
    render(<Harness client={client} />)
    const picker = await openModelPicker()
    expect(await within(picker).findByText('IPC 끊김')).toBeInTheDocument()
    expect(optionNames(picker)).toEqual(['기본 모델', 'fable', 'opus', 'sonnet', 'haiku'])
  })

  it('줄을 누르면 그 모델이 되고 풍선이 닫힌다', async () => {
    render(<Harness client={makeClient().client} />)
    const picker = await openModelPicker()
    await userEvent.click(await within(picker).findByRole('option', { name: /^Opus 5\.5/ }))
    expect(modelPill()).toHaveAttribute('data-model', 'opus')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(modelPill()).toHaveFocus()
  })

  it('기본 모델 줄은 모델을 비운다', async () => {
    render(<Harness client={makeClient().client} initial={{ model: 'sonnet' }} />)
    const picker = await openModelPicker()
    await userEvent.click(within(picker).getByRole('option', { name: /기본 모델/ }))
    expect(modelPill()).toHaveAttribute('data-model', '')
  })

  it('목록에 없는 지금 값도 한 줄로 남는다', async () => {
    render(<Harness client={makeClient().client} initial={{ model: 'claude-next-9' }} />)
    const picker = await openModelPicker()
    await waitFor(() => expect(optionNames(picker)).toContain('Opus 5.5'))
    expect(optionNames(picker)[1]).toBe('claude-next-9')
    expect(within(picker).getByRole('option', { selected: true })).toHaveTextContent('목록에 없는 이름')
  })
})

describe('ModelPicker — 강조한 줄', () => {
  it('열면 지금 고른 모델의 줄이 강조돼 있다 — Enter가 다른 모델로 바꾸지 않는다', async () => {
    const { client } = makeClient()
    render(<Harness client={client} initial={{ model: 'sonnet' }} />)
    const picker = await openModelPicker()
    const selected = await within(picker).findByRole('option', { name: /^Sonnet 5\.5/ })
    const search = within(picker).getByRole('combobox', { name: '모델 검색' })
    await waitFor(() => expect(search).toHaveAttribute('aria-activedescendant', selected.id))
    expect(selected).toHaveClass('model-picker-row-active')

    await userEvent.keyboard('{Enter}')
    expect(modelPill()).toHaveAttribute('data-model', 'sonnet')
  })

  it('검색하면 첫 줄이 강조된다', async () => {
    const { client } = makeClient()
    render(<Harness client={client} initial={{ model: 'sonnet' }} />)
    const picker = await openModelPicker()
    await within(picker).findByRole('option', { name: /^Sonnet 5\.5/ })
    await userEvent.type(within(picker).getByRole('combobox', { name: '모델 검색' }), '5.5')
    const options = within(picker).getAllByRole('option')
    expect(options[0]).toHaveClass('model-picker-row-active')
    expect(options[0]).toHaveTextContent('Opus 5.5')
  })
})

describe('ModelPicker — agent 줄', () => {
  it('agent를 누르면 그 자리에서 바뀌고 목록이 그 agent의 것이 된다', async () => {
    render(<Harness client={makeClient().client} initial={{ model: 'sonnet' }} />)
    const picker = await openModelPicker()
    await userEvent.click(within(picker).getByRole('tab', { name: 'OpenCode' }))
    expect(modelPill()).toHaveAttribute('data-agent', 'opencode')
    await waitFor(() => expect(optionNames(picker)).toEqual(['기본 모델', 'opencode/big-pickle', 'anthropic/claude-sonnet-5']))
    expect(within(picker).getByRole('tab', { name: 'OpenCode' })).toHaveAttribute('aria-selected', 'true')
  })

  it('고를 수 없는 agent는 까닭을 말하고 눌러도 바뀌지 않는다', async () => {
    render(<Harness client={makeClient().client} blocked="opencode" />)
    const picker = await openModelPicker()
    const tab = within(picker).getByRole('tab', { name: 'OpenCode' })
    expect(tab).toHaveAttribute('aria-disabled', 'true')
    expect(tab).toHaveAttribute('title', 'WSL repo에서는 OpenCode를 아직 쓸 수 없습니다')
    await userEvent.click(tab)
    expect(modelPill()).toHaveAttribute('data-agent', 'claude-code')
  })
})

describe('ModelPicker — 검색', () => {
  it('모든 agent의 모델에서 찾고, 다른 agent의 줄을 고르면 agent도 함께 바뀐다', async () => {
    render(<Harness client={makeClient().client} />)
    const picker = await openModelPicker()
    await waitFor(() => expect(optionNames(picker)).toContain('Opus 5.5'))
    await userEvent.type(within(picker).getByRole('combobox', { name: '모델 검색' }), 'sonnet')
    expect(optionNames(picker)).toEqual(['Sonnet 5.5', 'anthropic/claude-sonnet-5'])

    await userEvent.click(within(picker).getByRole('option', { name: /anthropic\/claude-sonnet-5/ }))
    expect(modelPill()).toHaveAttribute('data-agent', 'opencode')
    expect(modelPill()).toHaveAttribute('data-model', 'anthropic/claude-sonnet-5')
  })

  it('↑↓로 옮기고 Enter로 고른다', async () => {
    render(<Harness client={makeClient().client} />)
    const picker = await openModelPicker()
    await waitFor(() => expect(optionNames(picker)).toContain('Opus 5.5'))
    // 기본 모델 → Opus → Sonnet
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(modelPill()).toHaveAttribute('data-model', 'sonnet')
  })

  it('목록에 없는 이름은 그대로 쓰는 줄로 고른다', async () => {
    render(<Harness client={makeClient().client} />)
    await pickModel('claude-next-9')
    expect(modelPill()).toHaveAttribute('data-model', 'claude-next-9')
    expect(modelPill()).toHaveAttribute('data-agent', 'claude-code')
  })

  it('이어 가는 대화에서는 다른 agent의 모델이 검색에 나오지 않는다', async () => {
    render(<Harness client={makeClient().client} locked />)
    const picker = await openModelPicker()
    await waitFor(() => expect(optionNames(picker)).toContain('Opus 5.5'))
    await userEvent.type(within(picker).getByRole('combobox', { name: '모델 검색' }), 'sonnet')
    expect(optionNames(picker)).toEqual(['Sonnet 5.5'])
    expect(within(picker).getByRole('tab', { name: 'OpenCode' })).toHaveAttribute('title', '이어 가는 대화는 agent를 바꿀 수 없습니다')
  })

  it('한글을 조합하는 중의 Enter는 고르지 않는다', async () => {
    render(<Harness client={makeClient().client} />)
    const picker = await openModelPicker()
    const input = within(picker).getByRole('combobox', { name: '모델 검색' })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(screen.getByRole('dialog', { name: 'agent와 모델' })).toBeInTheDocument()
  })
})

describe('ModelPicker — effort', () => {
  it('고른 모델이 받는 단계만 선다 — 맨 앞은 기본값이다', async () => {
    render(<Harness client={makeClient().client} initial={{ model: 'sonnet' }} />)
    const picker = await openModelPicker()
    const names = () => within(picker).getAllByRole('radio').map((r) => r.getAttribute('aria-label'))
    await waitFor(() => expect(names()).toEqual(['기본값', 'low', 'medium', 'high']))
    expect(within(picker).getByRole('radio', { name: '기본값' })).toBeChecked()
  })

  it('단계를 누르면 그 값이 되고 풍선은 열려 있다', async () => {
    render(<Harness client={makeClient().client} />)
    const picker = await openModelPicker()
    await userEvent.click(within(picker).getByRole('radio', { name: 'xhigh' }))
    expect(modelPill()).toHaveAttribute('data-effort', 'xhigh')
    expect(within(picker).getByRole('radio', { name: 'xhigh' })).toBeChecked()
    expect(screen.getByRole('dialog', { name: 'agent와 모델' })).toBeInTheDocument()
  })

  it('←→로 한 단계씩 옮긴다', async () => {
    render(<Harness client={makeClient().client} initial={{ effort: 'medium' }} />)
    const picker = await openModelPicker()
    within(picker).getByRole('radio', { name: 'medium' }).focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(modelPill()).toHaveAttribute('data-effort', 'high')
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}')
    expect(modelPill()).toHaveAttribute('data-effort', '')
  })

  it('effort를 받지 않는 모델에서는 단계 대신 안내가 선다', async () => {
    render(<Harness client={makeClient().client} initial={{ model: 'claude-haiku-4-5' }} />)
    const picker = await openModelPicker()
    expect(await within(picker).findByText('이 모델은 effort를 받지 않습니다')).toBeInTheDocument()
    expect(within(picker).queryByRole('radiogroup')).toBeNull()
  })

  it('OpenCode는 단계가 아니라 variant 자유 입력이다', async () => {
    render(<Harness client={makeClient().client} initial={{ agentKind: 'opencode' }} />)
    const picker = await openModelPicker()
    expect(within(picker).queryByRole('radiogroup')).toBeNull()
    await userEvent.type(within(picker).getByLabelText('variant'), 'minimal')
    expect(modelPill()).toHaveAttribute('data-effort', 'minimal')
    expect(modelPill()).toHaveAttribute('title', 'OpenCode · 기본 모델 · variant minimal')
  })
})

describe('ModelPicker — 닫기', () => {
  it('Esc는 풍선만 닫는다 — 바깥의 Esc 처리까지 가지 않는다', async () => {
    const outside = vi.fn()
    render(<Harness client={makeClient().client} onEscapeOutside={outside} />)
    await openModelPicker()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(outside).not.toHaveBeenCalled()
    expect(modelPill()).toHaveFocus()

    // 닫힌 뒤의 Esc는 막지 않는다 — 도크 최대화 풀기가 받아야 한다
    await userEvent.keyboard('{Escape}')
    expect(outside).toHaveBeenCalledTimes(1)
  })

  it('바깥을 누르면 닫히고, 알약을 다시 누르면 닫힌다', async () => {
    render(<div><Harness client={makeClient().client} /><button>바깥</button></div>)
    await openModelPicker()
    fireEvent.pointerDown(screen.getByRole('button', { name: '바깥' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await openModelPicker()
    await userEvent.click(modelPill())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('도우미가 쓰는 길 — agent 바꾸기·effort 고르기는 풍선을 닫고 끝난다', async () => {
    render(<Harness client={makeClient().client} />)
    await switchAgent('opencode')
    expect(modelPill()).toHaveAttribute('data-agent', 'opencode')
    await switchAgent('claude-code')
    await pickEffort('max')
    expect(modelPill()).toHaveAttribute('data-effort', 'max')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
