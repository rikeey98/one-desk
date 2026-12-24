import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { SummaryPicker } from './SummaryPicker'
import type { SummarySettings } from '@shared/models'

const SAME: SummarySettings = { agent: 'same', claudeModel: 'haiku', opencodeModel: '' }

/** App이 하는 일을 흉내낸다 — 고르면 곧바로 설정이 바뀌어 내려온다. `saved`는 저장소가 다듬어 돌려준 값이다 */
function Host({ initial, onChange, saved = (s) => s }: {
  initial: SummarySettings; onChange: (next: SummarySettings) => void; saved?: (next: SummarySettings) => SummarySettings
}) {
  const [settings, setSettings] = useState(initial)
  return <SummaryPicker settings={settings} onChange={(next) => { onChange(next); setSettings(saved(next)) }} />
}

describe('SummaryPicker (docs/sdlc/inbox-summary/ FR-17·18·22)', () => {
  it('"대화의 agent"가 기본이고 그때는 모델 칸도 경고도 없다', () => {
    render(<SummaryPicker settings={SAME} onChange={vi.fn()} />)
    const agent = screen.getByRole('combobox', { name: '요약 agent' })
    expect(agent).toHaveValue('same')
    expect([...agent.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['대화의 agent', 'Claude Code', 'OpenCode'])
    expect(screen.queryByLabelText('요약 모델')).toBeNull()
    expect(screen.queryByText(/보냅니다/)).toBeNull()
  })

  it('agent를 하나로 고르면 그 agent의 모델 칸이 서고, 모든 대화가 그쪽으로 간다고 말한다', async () => {
    const onChange = vi.fn()
    render(<Host initial={{ ...SAME, opencodeModel: 'inhouse/free' }} onChange={onChange} />)
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '요약 agent' }), 'OpenCode')
    expect(onChange).toHaveBeenLastCalledWith({ agent: 'opencode', claudeModel: 'haiku', opencodeModel: 'inhouse/free' })
    expect(screen.getByLabelText('요약 모델')).toHaveValue('inhouse/free')
    expect(screen.getByText('모든 대화의 지시와 답을 OpenCode에 보냅니다')).toBeInTheDocument()

    await userEvent.selectOptions(screen.getByRole('combobox', { name: '요약 agent' }), 'Claude Code')
    expect(screen.getByLabelText('요약 모델')).toHaveValue('haiku')
    expect(screen.getByText('모든 대화의 지시와 답을 Claude Code에 보냅니다')).toBeInTheDocument()
  })

  it('모델은 치는 동안 저장하지 않고 Enter에 저장한다 — 그 agent의 값만 바뀐다', async () => {
    const onChange = vi.fn()
    render(<Host initial={{ ...SAME, agent: 'opencode' }} onChange={onChange} />)
    const model = screen.getByLabelText('요약 모델')
    await userEvent.type(model, ' inhouse/summary ')
    expect(onChange).not.toHaveBeenCalled()
    await userEvent.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({ agent: 'opencode', claudeModel: 'haiku', opencodeModel: 'inhouse/summary' })
  })

  it('포커스가 떠날 때도 저장하고, 고친 것이 없으면 저장하지 않는다', async () => {
    const onChange = vi.fn()
    render(<Host initial={{ ...SAME, agent: 'claude-code' }} onChange={onChange} />)
    const model = screen.getByLabelText('요약 모델')
    await userEvent.click(model)
    await userEvent.tab()
    expect(onChange).not.toHaveBeenCalled()

    await userEvent.clear(model)
    await userEvent.type(model, 'sonnet')
    await userEvent.tab()
    expect(onChange).toHaveBeenCalledWith({ agent: 'claude-code', claudeModel: 'sonnet', opencodeModel: '' })
  })

  it('비우고 저장하면 저장소가 돌려준 기본값이 칸에 선다', async () => {
    const onChange = vi.fn()
    render(
      <Host
        initial={{ ...SAME, agent: 'claude-code', claudeModel: 'sonnet' }} onChange={onChange}
        saved={(next) => ({ ...next, claudeModel: next.claudeModel || 'haiku' })}
      />
    )
    const model = screen.getByLabelText('요약 모델')
    await userEvent.clear(model)
    await userEvent.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith({ agent: 'claude-code', claudeModel: '', opencodeModel: '' })
    expect(model).toHaveValue('haiku')
  })
})
