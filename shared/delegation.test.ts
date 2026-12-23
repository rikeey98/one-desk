import { describe, it, expect } from 'vitest'
import { phaseOf } from './delegation'
import type { RunStatus } from './models'

const turn = (status: RunStatus, extra: { needsAnswer?: boolean; startedAt?: number | null } = {}) => ({
  status, needsAnswer: extra.needsAnswer ?? false, startedAt: extra.startedAt === undefined ? 1 : extra.startedAt
})

describe('phaseOf (spec FR-4)', () => {
  it('시작하기 전의 단계는 저장한 그대로다 — 턴이 있어도 보지 않는다', () => {
    expect(phaseOf('queued', [])).toBe('queued')
    expect(phaseOf('preparing', [])).toBe('preparing')
    expect(phaseOf('blocked', [turn('succeeded')])).toBe('blocked')
  })

  it('도는 턴이 있으면 도는 중이다', () => {
    expect(phaseOf('started', [turn('running')])).toBe('running')
  })

  it('슬롯을 기다리는 턴도 도는 중이다', () => {
    expect(phaseOf('started', [turn('pending', { startedAt: null })])).toBe('running')
  })

  it('끝난 턴 뒤에 사람이 이어 보낸 턴이 돌면 다시 도는 중이다', () => {
    expect(phaseOf('started', [turn('running'), turn('succeeded')])).toBe('running')
    expect(phaseOf('started', [turn('pending', { startedAt: null }), turn('running'), turn('succeeded')])).toBe('running')
  })

  it('성공으로 끝났으면 확인 대기다', () => {
    expect(phaseOf('started', [turn('succeeded')])).toBe('review')
  })

  it('질문하고 멈췄으면 답변 필요다 — succeeded여도', () => {
    expect(phaseOf('started', [turn('succeeded', { needsAnswer: true })])).toBe('needs-answer')
  })

  it('실패·중단은 막힘이다', () => {
    expect(phaseOf('started', [turn('failed')])).toBe('blocked')
    expect(phaseOf('started', [turn('interrupted')])).toBe('blocked')
  })

  it('사람이 멈춘 턴은 확인 대기다', () => {
    expect(phaseOf('started', [turn('canceled')])).toBe('review')
  })

  it('시작하지 못하고 취소된 예약은 건너뛰고 그 앞 턴을 본다 — 인박스와 같은 턴이다', () => {
    expect(phaseOf('started', [turn('canceled', { startedAt: null }), turn('failed')])).toBe('blocked')
    expect(phaseOf('started', [turn('canceled', { startedAt: null }), turn('succeeded', { needsAnswer: true })])).toBe('needs-answer')
  })

  it('되돌려 보낸 턴이 끝나면 다시 확인 대기다 — 앞 턴의 실패가 남지 않는다', () => {
    expect(phaseOf('started', [turn('succeeded'), turn('failed')])).toBe('review')
  })

  it('시작했다는데 턴이 없으면 막힘이다', () => {
    expect(phaseOf('started', [])).toBe('blocked')
  })
})
