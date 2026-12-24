import { describe, expect, it } from 'vitest'
import type { SummarySettings } from '@shared/models'
import { summaryTargetOf } from './target'

const settings = (patch: Partial<SummarySettings> = {}): SummarySettings => ({
  agent: 'same', claudeModel: 'haiku', opencodeModel: '', ...patch
})

describe('summaryTargetOf — 무엇으로 요약하나 (inbox-summary FR-19)', () => {
  it('"대화의 agent"면 그 대화의 agent다 — claude는 요약 모델, OpenCode는 workspace 기본 모델', () => {
    expect(summaryTargetOf(settings(), 'claude-code', 'inhouse/free')).toEqual({ agentKind: 'claude-code', model: 'haiku' })
    expect(summaryTargetOf(settings(), 'opencode', 'inhouse/free')).toEqual({ agentKind: 'opencode', model: 'inhouse/free' })
    expect(summaryTargetOf(settings(), 'opencode', null)).toEqual({ agentKind: 'opencode', model: null })
  })

  it('"대화의 agent"에서는 OpenCode 요약 모델을 쓰지 않는다 — 칸이 보이지 않는 동안 결과를 바꾸면 안 된다', () => {
    expect(summaryTargetOf(settings({ opencodeModel: 'inhouse/summary' }), 'opencode', 'inhouse/free'))
      .toEqual({ agentKind: 'opencode', model: 'inhouse/free' })
  })

  it('하나로 고르면 대화의 agent와 무관하게 그 agent다', () => {
    expect(summaryTargetOf(settings({ agent: 'opencode', opencodeModel: 'inhouse/summary' }), 'claude-code', 'inhouse/free'))
      .toEqual({ agentKind: 'opencode', model: 'inhouse/summary' })
    expect(summaryTargetOf(settings({ agent: 'claude-code', claudeModel: 'sonnet' }), 'opencode', 'inhouse/free'))
      .toEqual({ agentKind: 'claude-code', model: 'sonnet' })
  })

  it('OpenCode로 골랐는데 모델이 비었으면 workspace 기본 모델, 그것도 없으면 CLI의 기본 모델(null)이다', () => {
    expect(summaryTargetOf(settings({ agent: 'opencode', opencodeModel: '  ' }), 'claude-code', 'inhouse/free'))
      .toEqual({ agentKind: 'opencode', model: 'inhouse/free' })
    expect(summaryTargetOf(settings({ agent: 'opencode' }), 'claude-code', null)).toEqual({ agentKind: 'opencode', model: null })
  })
})
