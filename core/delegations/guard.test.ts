import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { makeTestDb } from '../db/repositories/testing'
import { createWorkspaceRepository } from '../db/repositories/workspace'
import { createRepoRepository } from '../db/repositories/repo'
import { createIssueRepository } from '../db/repositories/issue'
import { createDelegationRepository } from '../db/repositories/delegation'
import { createWorktreeRepository } from '../db/repositories/worktree'
import { notifyingDelegations } from '../changes'
import { guardDelegated, DELEGATED_CLOSE_VIA_REVIEW, DELEGATED_WITHDRAW_FIRST } from './guard'
import type { Database } from '../db/open'
import type { ItemChange } from '@shared/models'

const T0 = Date.parse('2026-12-23T00:00:00Z')

describe('guardDelegated (delegated-issues FR-8·FR-21)', () => {
  let db: Database
  let workspaceId: string
  let repoId: string
  let issueId: string
  let raw: ReturnType<typeof createIssueRepository>
  let delegations: ReturnType<typeof createDelegationRepository>
  let worktrees: ReturnType<typeof createWorktreeRepository>
  let guarded: ReturnType<typeof createIssueRepository>
  let notify: ReturnType<typeof vi.fn<(change: ItemChange) => void>>

  beforeEach(() => {
    db = makeTestDb()
    workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    repoId = createRepoRepository(db).create({ workspaceId, name: 'api', path: '/work/api' }).id
    raw = createIssueRepository(db)
    issueId = raw.create({ workspaceId, title: '고칠 것', body: '본문', repoIds: [repoId] }).id
    notify = vi.fn<(change: ItemChange) => void>()
    delegations = notifyingDelegations(createDelegationRepository(db), notify)
    worktrees = createWorktreeRepository(db)
    guarded = guardDelegated(raw, { delegations, worktrees })
  })

  afterEach(() => { db.$client.close() })

  const delegate = () => delegations.create({ workspaceId, issueId }, T0)
  const openWorktree = () => worktrees.open({
    workspaceId, repoId, issueId, path: '/work/.one-desk-worktrees/api/x', branch: 'one-desk/x', baseCommit: 'abc'
  }, T0)
  const expected = () => raw.list({ workspaceId }).find((i) => i.id === issueId)!.updatedAt

  it('맡기지 않은 이슈는 그대로 지나간다', () => {
    expect(guarded.update({ id: issueId, status: 'done' }).status).toBe('done')
  })

  it('시작한 맡김의 이슈는 완료로 바꿀 수 없다 — update와 updateIfUnchanged 둘 다', () => {
    const d = delegate()
    delegations.setStage(d.id, { stage: 'started', conversationId: 'root-1' }, T0)

    expect(() => guarded.update({ id: issueId, status: 'done' })).toThrow(DELEGATED_CLOSE_VIA_REVIEW)
    expect(() => guarded.updateIfUnchanged({ id: issueId, status: 'done', expectedUpdatedAt: expected() })).toThrow(DELEGATED_CLOSE_VIA_REVIEW)
    expect(raw.list({ workspaceId })[0]!.status).toBe('open')
    expect(delegations.ofIssue(issueId)).not.toBeNull()
  })

  it('충돌로 끝날 저장이어도 완료면 던진다', () => {
    const d = delegate()
    delegations.setStage(d.id, { stage: 'started', conversationId: 'root-1' }, T0)

    expect(() => guarded.updateIfUnchanged({ id: issueId, status: 'done', expectedUpdatedAt: 1 })).toThrow(DELEGATED_CLOSE_VIA_REVIEW)
  })

  it('시작한 맡김의 이슈도 다른 저장은 지나간다 — 상태가 없거나 진행 중이면', () => {
    const d = delegate()
    delegations.setStage(d.id, { stage: 'started', conversationId: 'root-1' }, T0)

    expect(guarded.update({ id: issueId, body: '고친 본문' }).body).toBe('고친 본문')
    expect(guarded.update({ id: issueId, status: 'doing', body: '또' }).status).toBe('doing')
    const result = guarded.updateIfUnchanged({ id: issueId, status: 'doing', title: '새 제목', expectedUpdatedAt: expected() })
    expect(result.ok).toBe(true)
  })

  it('기다리는 맡김의 이슈를 완료로 바꾸면 쓰기는 지나가고 맡김이 사라진다 — 알림도 나간다', () => {
    delegate()
    notify.mockClear()

    expect(guarded.update({ id: issueId, status: 'done' }).status).toBe('done')

    expect(delegations.ofIssue(issueId)).toBeNull()
    expect(notify).toHaveBeenCalledWith({ workspaceId, kind: 'delegation' })
  })

  it('충돌로 끝난 저장은 맡김을 지우지 않는다', () => {
    delegate()

    const result = guarded.updateIfUnchanged({ id: issueId, status: 'done', expectedUpdatedAt: 1 })

    expect(result.ok).toBe(false)
    expect(delegations.ofIssue(issueId)).not.toBeNull()
  })

  it('맡길 수 없어 막힌 맡김(worktree 없음)도 완료하면 사라진다', () => {
    const d = delegate()
    delegations.setStage(d.id, { stage: 'blocked', blockedKind: 'ineligible', message: 'x' }, T0)

    guarded.update({ id: issueId, status: 'done' })

    expect(delegations.ofIssue(issueId)).toBeNull()
  })

  it('준비 중이거나 worktree가 남은 맡김의 이슈는 완료로 바꿀 수 없다 — 그 worktree의 주인이 사라진다', () => {
    const d = delegate()
    delegations.setStage(d.id, { stage: 'preparing' }, T0)
    expect(() => guarded.update({ id: issueId, status: 'done' })).toThrow(DELEGATED_WITHDRAW_FIRST)

    delegations.setStage(d.id, { stage: 'blocked', blockedKind: 'setup', message: '준비 명령 실패' }, T0)
    openWorktree()
    expect(() => guarded.update({ id: issueId, status: 'done' })).toThrow(DELEGATED_WITHDRAW_FIRST)
    expect(delegations.ofIssue(issueId)).not.toBeNull()
  })

  it('시작했거나 worktree가 남은 맡김의 이슈는 지울 수 없다', () => {
    const d = delegate()
    delegations.setStage(d.id, { stage: 'started', conversationId: 'root-1' }, T0)
    expect(() => guarded.remove(issueId)).toThrow(DELEGATED_WITHDRAW_FIRST)

    delegations.setStage(d.id, { stage: 'blocked', blockedKind: 'setup', message: 'x' }, T0)
    openWorktree()
    expect(() => guarded.remove(issueId)).toThrow(DELEGATED_WITHDRAW_FIRST)
    expect(raw.list({ workspaceId })).toHaveLength(1)
  })

  it('기다리는 맡김의 이슈는 지울 수 있고 맡김도 같이 사라진다 — 알림이 나간다', () => {
    delegate()
    notify.mockClear()

    guarded.remove(issueId)

    expect(raw.list({ workspaceId })).toHaveLength(0)
    expect(delegations.list(null)).toHaveLength(0)
    expect(notify).toHaveBeenCalledWith({ workspaceId, kind: 'delegation' })
  })

  it('치운 worktree만 남은 이슈는 막지 않는다 — 살아 있는 것만 본다', () => {
    const wt = openWorktree()
    worktrees.markRemoved(wt.id, T0 + 1)
    delegate()

    expect(guarded.update({ id: issueId, status: 'done' }).status).toBe('done')
  })
})
