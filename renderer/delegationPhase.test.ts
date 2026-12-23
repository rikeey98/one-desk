import { describe, it, expect } from 'vitest'
import {
  BLOCKED_HEAD_CHARS, DELEGATION_PHASE_LABELS, DELEGATION_PHASE_ORDER, changesText, chipDescription, raisesDelegationToFull, splitBlocked
} from './delegationPhase'
import type { WorktreeChanges } from '@shared/models'

const changes = (over: Partial<WorktreeChanges> = {}): WorktreeChanges => ({
  branch: 'one-desk/1a2b3c4d', files: 3, added: 42, deleted: 7, binary: 0, commits: 1, dirty: false, ...over
})

describe('맡김의 단계 이름 (delegated-issues NFR-9)', () => {
  it('여섯 단계가 한국어 이름을 갖고, 순서 표가 그 전부를 한 번씩 담는다', () => {
    expect(DELEGATION_PHASE_LABELS).toEqual({
      queued: '기다림', preparing: '준비 중', running: '도는 중', 'needs-answer': '답변 필요', review: '확인 대기', blocked: '막힘'
    })
    expect([...DELEGATION_PHASE_ORDER].sort()).toEqual(Object.keys(DELEGATION_PHASE_LABELS).sort())
  })
})

describe('changesText (§5)', () => {
  it('브랜치 · 파일 수 · 더한 줄과 뺀 줄 · 커밋 수다', () => {
    expect(changesText(changes())).toBe('one-desk/1a2b3c4d · 파일 3 · +42 −7 · 커밋 1')
  })

  it('커밋 안 한 변경이 있으면 끝에 말한다', () => {
    expect(changesText(changes({ dirty: true, commits: 0 }))).toBe('one-desk/1a2b3c4d · 파일 3 · +42 −7 · 커밋 0 · 커밋 안 한 변경 있음')
  })

  it('바이너리는 있을 때만 센다', () => {
    expect(changesText(changes({ binary: 2 }))).toBe('one-desk/1a2b3c4d · 파일 3 · +42 −7 · 바이너리 2 · 커밋 1')
  })
})

describe('splitBlocked (FR-37)', () => {
  it('한 줄이면 그대로이고 접을 것이 없다', () => {
    expect(splitBlocked('본문이 비어 있습니다')).toEqual({ head: '본문이 비어 있습니다', rest: null })
  })

  it('여러 줄이면 첫 줄이 띠에 서고 나머지는 접는다', () => {
    expect(splitBlocked('준비 명령이 실패했습니다: 종료 코드 1\nERR_PNPM\n  at x\n'))
      .toEqual({ head: '준비 명령이 실패했습니다: 종료 코드 1', rest: 'ERR_PNPM\n  at x' })
  })

  it('첫 줄이 길면 자르고 전체를 접어 둔다 — 잘린 글이 전부처럼 보이지 않게', () => {
    const long = 'x'.repeat(BLOCKED_HEAD_CHARS + 30)
    expect(splitBlocked(long)).toEqual({ head: `${'x'.repeat(BLOCKED_HEAD_CHARS)}…`, rest: long })
  })
})

describe('chipDescription (FR-38)', () => {
  it('단계를 말하고, 돌지 않는 까닭이 있으면 붙인다', () => {
    expect(chipDescription({ phase: 'review', idle: null })).toBe('확인 대기')
    expect(chipDescription({ phase: 'queued', idle: { scope: 'workspace', reason: '자동 꺼내기가 꺼져 있습니다' } }))
      .toBe('기다림 · 자동 꺼내기가 꺼져 있습니다')
  })
})

describe('raisesDelegationToFull (FR-33)', () => {
  it('전체 허용으로 올릴 때만 참이다', () => {
    expect(raisesDelegationToFull({ permission: 'edit' }, { enabled: true, permission: 'full' })).toBe(true)
    expect(raisesDelegationToFull({ permission: 'full' }, { enabled: false, permission: 'full' })).toBe(false)
    expect(raisesDelegationToFull({ permission: 'full' }, { enabled: true, permission: 'edit' })).toBe(false)
    expect(raisesDelegationToFull({ permission: 'edit' }, { enabled: true, permission: 'edit' })).toBe(false)
  })
})
