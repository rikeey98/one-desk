import { describe, it, expect } from 'vitest'
import { pickNext, type DispatchCandidate } from './order'

const c = (id: string, over: Partial<DispatchCandidate> = {}): DispatchCandidate => ({
  id, workspaceId: 'w1', priority: null, createdAt: 0, ...over
})

describe('pickNext (delegated-issues FR-26)', () => {
  it('후보가 없으면 null이다', () => {
    expect(pickNext([], new Map())).toBeNull()
  })

  it('맡긴 순이다 — 다른 것이 같으면', () => {
    expect(pickNext([c('b', { createdAt: 2 }), c('a', { createdAt: 1 })], new Map())?.id).toBe('a')
  })

  it('급한 이슈가 먼저다 — 긴급 → 이번 주 → 언젠가 → 정하지 않음', () => {
    const all = [
      c('none', { createdAt: 1 }), c('someday', { priority: 'someday', createdAt: 2 }),
      c('week', { priority: 'week', createdAt: 3 }), c('urgent', { priority: 'urgent', createdAt: 4 })
    ]
    const order: string[] = []
    let rest = all
    while (rest.length > 0) {
      const next = pickNext(rest, new Map())!
      order.push(next.id)
      rest = rest.filter((x) => x.id !== next.id)
    }
    expect(order).toEqual(['urgent', 'week', 'someday', 'none'])
  })

  it('지금 자동으로 도는 것이 적은 workspace가 급함보다 먼저다 — 한 workspace가 다른 workspace를 굶기지 않는다', () => {
    const busy = new Map([['w1', 1]])
    const picked = pickNext([
      c('w1-urgent', { workspaceId: 'w1', priority: 'urgent', createdAt: 1 }),
      c('w2-someday', { workspaceId: 'w2', priority: 'someday', createdAt: 9 })
    ], busy)
    expect(picked?.id).toBe('w2-someday')
  })

  it('바쁜 정도가 같으면 급함으로 가른다', () => {
    const busy = new Map([['w1', 1], ['w2', 1]])
    expect(pickNext([
      c('w1-week', { workspaceId: 'w1', priority: 'week', createdAt: 1 }),
      c('w2-urgent', { workspaceId: 'w2', priority: 'urgent', createdAt: 9 })
    ], busy)?.id).toBe('w2-urgent')
  })

  it('받은 후보를 그대로 돌려준다 — 덧붙인 칸이 남는다', () => {
    const picked = pickNext([{ ...c('a'), issueId: 'i1' }], new Map())
    expect(picked?.issueId).toBe('i1')
  })
})
