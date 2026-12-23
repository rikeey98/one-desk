import { describe, it, expect } from 'vitest'
import { hasRoom } from './room'

describe('hasRoom (delegated-issues FR-25)', () => {
  it('꺼낸 뒤에도 슬롯 하나가 비어야 꺼낸다 — 상한 3이면 자동 턴은 둘까지다', () => {
    expect(hasRoom({ limit: 3, running: 0, waiting: 0 }, 0)).toBe(true)
    expect(hasRoom({ limit: 3, running: 1, waiting: 0 }, 0)).toBe(true)
    expect(hasRoom({ limit: 3, running: 2, waiting: 0 }, 0)).toBe(false)
  })

  it('준비 중인 맡김도 자리를 차지한다 — 아직 큐에 없지만 곧 슬롯을 쓴다', () => {
    expect(hasRoom({ limit: 3, running: 0, waiting: 0 }, 1)).toBe(true)
    expect(hasRoom({ limit: 3, running: 0, waiting: 0 }, 2)).toBe(false)
    expect(hasRoom({ limit: 3, running: 1, waiting: 0 }, 1)).toBe(false)
  })

  it('기다리는 턴이 있으면 그만큼 뺀다 — 사람이 줄 서 있는데 끼어들지 않는다', () => {
    expect(hasRoom({ limit: 3, running: 1, waiting: 1 }, 0)).toBe(false)
    expect(hasRoom({ limit: 5, running: 1, waiting: 1 }, 1)).toBe(true)
  })

  it('상한이 1이면 자동 턴은 돌지 않는다', () => {
    expect(hasRoom({ limit: 1, running: 0, waiting: 0 }, 0)).toBe(false)
  })

  it('상한을 낮춰 도는 것이 더 많아도 거짓일 뿐이다', () => {
    expect(hasRoom({ limit: 2, running: 3, waiting: 0 }, 0)).toBe(false)
  })
})
