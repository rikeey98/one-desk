import { describe, it, expect } from 'vitest'
import { createInboxReader } from './inbox'
import { INBOX_RULES, inboxCategory, inboxTurn } from '@shared/inbox'
import { phaseOf } from '@shared/delegation'
import type { Delegation, DelegationView, Run, RunStatus } from '@shared/models'

function view(over: Partial<DelegationView>): DelegationView {
  return {
    issueId: 'i1', workspaceId: 'w1', phase: 'review', conversationId: 'c1', worktree: null, blocked: null, idle: null, createdAt: 1, ...over
  }
}
function row(over: Partial<Delegation>): Delegation {
  return {
    id: 'd1', workspaceId: 'w1', issueId: 'i1', stage: 'blocked', conversationId: null, worktreeId: null, blockedKind: 'setup',
    message: '준비 명령이 실패했습니다', judgedAt: null, createdAt: 1, updatedAt: 5, ...over
  }
}

function reader(over: { views?: DelegationView[]; blocked?: Delegation[]; badge?: Record<string, number> }) {
  const kept: string[][] = []
  const badge = over.badge ?? {}
  return {
    kept,
    inbox: createInboxReader({
      runs: {
        inbox: (keep: readonly string[] = []) => { kept.push([...keep]); return [] as Run[] },
        inboxCounts: () => ({ total: Object.values(badge).reduce((n, v) => n + v, 0), byWorkspace: badge })
      },
      delegations: () => over.views ?? [],
      blocked: () => over.blocked ?? [],
      issueOf: (id) => (id === 'gone' ? null : { title: `제목 ${id}`, repoIds: id === 'two' ? ['r1', 'r2'] : ['r1'] })
    })
  }
}

describe('인박스 = 대화 + 맡김 (docs/sdlc/home-dispatch/ dispatch FR-7 · review FR-1·2)', () => {
  it('확인 대기인 대화만 확인 표시와 무관하게 남긴다', () => {
    const { inbox, kept } = reader({
      views: [view({}), view({ issueId: 'i2', phase: 'running', conversationId: 'c2' }), view({ issueId: 'i3', phase: 'queued', conversationId: null })]
    })
    inbox.list()
    expect(kept).toEqual([['c1']])
  })

  it('배지는 확인 대기와 막힌 맡김을 workspace마다 더한다 — run의 배지를 고치지 않는다', () => {
    const badge = { w1: 2 }
    const { inbox } = reader({ badge, views: [view({}), view({ issueId: 'i2', workspaceId: 'w2', conversationId: 'c2' })], blocked: [row({ issueId: 'i3' })] })
    expect(inbox.counts()).toEqual({ total: 5, byWorkspace: { w1: 4, w2: 1 } })
    expect(badge).toEqual({ w1: 2 })
  })

  it('막힌 맡김은 최근에 막힌 것부터이고, repo 태그가 하나가 아니면 repo가 없다. 지워진 이슈도 줄은 남는다', () => {
    const { inbox } = reader({ blocked: [row({ issueId: 'two', updatedAt: 3 }), row({ issueId: 'i4', updatedAt: 9, message: null }), row({ issueId: 'gone', updatedAt: 1 })] })
    expect(inbox.blocked()).toEqual([
      { kind: 'delegation-blocked', id: 'blocked:i4', issueId: 'i4', workspaceId: 'w1', repoId: 'r1', title: '제목 i4', reason: '', at: 9 },
      { kind: 'delegation-blocked', id: 'blocked:two', issueId: 'two', workspaceId: 'w1', repoId: null, title: '제목 two', reason: '준비 명령이 실패했습니다', at: 3 },
      { kind: 'delegation-blocked', id: 'blocked:gone', issueId: 'gone', workspaceId: 'w1', repoId: null, title: '', reason: '준비 명령이 실패했습니다', at: 1 }
    ])
  })

  it('확인 대기인 대화는 run의 배지가 세지 않는 카테고리뿐이다 — 한 대화를 두 번 세지 않는다', () => {
    const statuses: RunStatus[] = ['pending', 'running', 'succeeded', 'failed', 'canceled', 'interrupted']
    const turns = statuses.flatMap((status) => [true, false].flatMap((needsAnswer) => [1, null].map((startedAt) => ({ status, needsAnswer, startedAt }))))
    let reviews = 0
    for (const last of turns) for (const before of [null, ...turns]) {
      const latestFirst = before ? [last, before] : [last]
      if (phaseOf('started', latestFirst) !== 'review') continue
      reviews += 1
      expect(INBOX_RULES[inboxCategory(inboxTurn(latestFirst)!)].badge).toBe(false)
    }
    expect(reviews).toBeGreaterThan(0)
  })
})
