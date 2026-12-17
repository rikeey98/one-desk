import { describe, expect, it } from 'vitest'
import { effortLabelOf, effortStopsOf, modelLabelOf, rowsOf, searchRows } from './modelPicker'
import type { AgentModelChoices, ModelChoices } from '@shared/models'

const claude: ModelChoices = {
  cliDefault: { description: 'Opus 5.5 · 기본', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  models: [
    { value: 'opus', label: 'Opus 5.5', description: '어려운 일에', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'sonnet', label: 'Sonnet 5.5', description: null, efforts: ['low', 'medium', 'high'] },
    { value: 'claude-haiku-4-5', label: 'Haiku 4.5', description: null, efforts: [] },
    { value: 'mystery', label: null, description: null, efforts: null }
  ],
  error: null
}
const opencode: ModelChoices = {
  cliDefault: null,
  models: [
    { value: 'opencode/big-pickle', label: null, description: null, efforts: null },
    { value: 'anthropic/claude-sonnet-5', label: null, description: null, efforts: null }
  ],
  error: null
}
const both: AgentModelChoices = { 'claude-code': claude, opencode }

describe('rowsOf', () => {
  it('맨 위는 기본 모델이고 CLI가 알려 준 설명을 단다', () => {
    const rows = rowsOf('claude-code', claude, '')
    expect(rows[0]).toEqual({ kind: 'claude-code', value: '', label: '기본 모델', description: 'Opus 5.5 · 기본', custom: false })
    expect(rows.slice(1).map((r) => r.label)).toEqual(['Opus 5.5', 'Sonnet 5.5', 'Haiku 4.5', 'mystery'])
  })

  it('지금 값이 목록에 없으면 기본 모델 바로 다음에 선다', () => {
    const rows = rowsOf('claude-code', claude, 'claude-next-9')
    expect(rows[1]).toEqual({ kind: 'claude-code', value: 'claude-next-9', label: 'claude-next-9', description: '목록에 없는 이름', custom: true })
    expect(rowsOf('claude-code', claude, 'opus').filter((r) => r.custom)).toEqual([])
  })

  it('목록을 못 얻은 claude는 별칭 표로 돌아가고 opencode는 기본 모델뿐이다', () => {
    expect(rowsOf('claude-code', null, '').map((r) => r.value)).toEqual(['', 'fable', 'opus', 'sonnet', 'haiku'])
    expect(rowsOf('claude-code', { models: [], cliDefault: null, error: '못 얻음' }, '').map((r) => r.value)).toEqual(['', 'fable', 'opus', 'sonnet', 'haiku'])
    expect(rowsOf('opencode', null, '').map((r) => r.value)).toEqual([''])
  })
})

describe('searchRows', () => {
  const kinds = ['claude-code', 'opencode'] as const

  it('빈 검색어는 결과가 없다 — 그때는 agent별 목록을 보인다', () => {
    expect(searchRows('  ', both, kinds, 'claude-code')).toEqual([])
  })

  it('모든 agent의 모델에서 이름과 값 어느 쪽으로도 찾는다', () => {
    const rows = searchRows('SONNET', both, kinds, 'claude-code')
    expect(rows.filter((r) => !r.custom).map((r) => [r.kind, r.value])).toEqual([
      ['claude-code', 'sonnet'],
      ['opencode', 'anthropic/claude-sonnet-5']
    ])
    // 표시 이름으로도 걸린다 — 값은 `opus`이고 이름이 `Opus 5.5`다
    expect(searchRows('5.5', both, kinds, 'claude-code').filter((r) => !r.custom).map((r) => r.value)).toEqual(['opus', 'sonnet'])
  })

  it('고를 수 없는 agent의 모델은 나오지 않는다', () => {
    const rows = searchRows('sonnet', both, ['claude-code'], 'claude-code')
    expect(rows.filter((r) => !r.custom).map((r) => r.kind)).toEqual(['claude-code'])
  })

  it('정확히 같은 값이 없으면 지금 agent로 그대로 쓰는 줄이 끝에 선다', () => {
    const rows = searchRows(' claude-next-9 ', both, kinds, 'opencode')
    expect(rows).toEqual([{ kind: 'opencode', value: 'claude-next-9', label: 'claude-next-9', description: '이 이름 그대로 쓰기', custom: true }])
    // 있는 값을 그대로 치면 그 줄이 필요 없다
    expect(searchRows('sonnet', both, kinds, 'claude-code').some((r) => r.custom)).toBe(false)
    // 다른 agent에만 있는 값이면 지금 agent로 쓰는 줄이 남는다
    expect(searchRows('sonnet', both, kinds, 'opencode').filter((r) => r.custom).map((r) => r.kind)).toEqual(['opencode'])
  })
})

describe('modelLabelOf', () => {
  it('목록이 아는 값은 표시 이름, 모르는 값은 그대로, 빈 값은 기본 모델이다', () => {
    expect(modelLabelOf('claude-code', 'sonnet', both)).toBe('Sonnet 5.5')
    expect(modelLabelOf('claude-code', 'sonnet', null)).toBe('sonnet')
    expect(modelLabelOf('opencode', 'opencode/big-pickle', both)).toBe('opencode/big-pickle')
    expect(modelLabelOf('claude-code', '', both)).toBe('기본 모델')
  })
})

describe('effortStopsOf', () => {
  it('고른 모델이 받는 단계만 선다 — 맨 앞은 늘 기본값이다', () => {
    expect(effortStopsOf(claude, 'sonnet', '')).toEqual(['', 'low', 'medium', 'high'])
    expect(effortStopsOf(claude, 'opus', '')).toEqual(['', 'low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('모델을 비웠으면 CLI 기본 모델의 단계다', () => {
    expect(effortStopsOf(claude, '', '')).toEqual(['', 'low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('effort를 받지 않는 모델은 기본값 하나뿐이다', () => {
    expect(effortStopsOf(claude, 'claude-haiku-4-5', '')).toEqual([''])
  })

  it('목록이 모르는 모델과 못 얻은 목록은 앱의 표로 돌아간다', () => {
    const table = ['', 'low', 'medium', 'high', 'xhigh', 'max']
    expect(effortStopsOf(claude, 'mystery', '')).toEqual(table)
    expect(effortStopsOf(claude, 'not-listed', '')).toEqual(table)
    expect(effortStopsOf(null, 'opus', '')).toEqual(table)
  })

  it('지금 값이 단계에 없으면 끝에 남긴다', () => {
    expect(effortStopsOf(claude, 'sonnet', 'max')).toEqual(['', 'low', 'medium', 'high', 'max'])
    expect(effortStopsOf(claude, 'claude-haiku-4-5', 'ultra')).toEqual(['', 'ultra'])
  })
})

describe('effortLabelOf', () => {
  it('빈 값은 기본값, 표의 값은 표의 이름, 모르는 값은 그대로다', () => {
    expect(effortLabelOf('')).toBe('기본값')
    expect(effortLabelOf('xhigh')).toBe('xhigh')
    expect(effortLabelOf('ultra')).toBe('ultra')
  })
})
