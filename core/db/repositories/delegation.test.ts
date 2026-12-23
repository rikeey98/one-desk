import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { makeTestDb } from './testing'
import { createWorkspaceRepository } from './workspace'
import { createRepoRepository } from './repo'
import { createIssueRepository } from './issue'
import { createWorktreeRepository } from './worktree'
import { createDelegationRepository, DELEGATION_MAX_FAILURES } from './delegation'
import { delegationPolicy } from '../schema'
import type { Database } from '../open'

const T0 = Date.parse('2026-12-23T00:00:00Z')

describe('DelegationRepository — 맡김 (delegated-issues FR-1·FR-3)', () => {
  let db: Database
  let workspaceId: string
  let issueId: string
  let delegations: ReturnType<typeof createDelegationRepository>

  beforeEach(() => {
    db = makeTestDb()
    workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    issueId = createIssueRepository(db).create({ workspaceId, title: '고칠 것' }).id
    delegations = createDelegationRepository(db)
  })

  afterEach(() => { db.$client.close() })

  it('맡기면 기다림으로 선다', () => {
    const made = delegations.create({ workspaceId, issueId }, T0)

    expect(made).toMatchObject({
      workspaceId, issueId, stage: 'queued', conversationId: null, worktreeId: null, blockedKind: null, message: null,
      judgedAt: null, createdAt: T0, updatedAt: T0
    })
    expect(delegations.ofIssue(issueId)).toEqual(made)
    expect(delegations.get(made.id)).toEqual(made)
    expect(delegations.list(workspaceId)).toEqual([made])
    expect(delegations.list(null)).toEqual([made])
  })

  it('한 이슈에 맡김은 하나다', () => {
    delegations.create({ workspaceId, issueId }, T0)
    expect(() => delegations.create({ workspaceId, issueId }, T0 + 1)).toThrow('이미 맡긴 이슈입니다')
  })

  it('목록은 맡긴 순이고 workspace로 갈린다', () => {
    const issues = createIssueRepository(db)
    const other = createWorkspaceRepository(db).create({ name: 'other' }).id
    const second = issues.create({ workspaceId, title: '둘째' }).id
    const far = issues.create({ workspaceId: other, title: '남의 것' }).id
    delegations.create({ workspaceId, issueId: second }, T0 + 2)
    delegations.create({ workspaceId, issueId }, T0 + 1)
    delegations.create({ workspaceId: other, issueId: far }, T0)

    expect(delegations.list(workspaceId).map((d) => d.issueId)).toEqual([issueId, second])
    expect(delegations.list(null).map((d) => d.issueId)).toEqual([far, issueId, second])
  })

  it('단계와 그 단계의 칸을 한 번에 쓴다 — 막힘의 까닭이 다음 단계에 남지 않는다', () => {
    const made = delegations.create({ workspaceId, issueId }, T0)

    const blocked = delegations.setStage(made.id, { stage: 'blocked', blockedKind: 'setup', message: '실패' }, T0 + 1)
    expect(blocked).toMatchObject({ stage: 'blocked', blockedKind: 'setup', message: '실패', updatedAt: T0 + 1 })

    const queued = delegations.setStage(made.id, { stage: 'queued' }, T0 + 2)
    expect(queued).toMatchObject({ stage: 'queued', blockedKind: null, message: null })

    const started = delegations.setStage(made.id, { stage: 'started', conversationId: 'root-1' }, T0 + 3)
    expect(started).toMatchObject({ stage: 'started', conversationId: 'root-1' })
    expect(delegations.ofConversation('root-1')?.id).toBe(made.id)
    expect(delegations.ofConversation('없는 대화')).toBeNull()
  })

  it('없는 맡김의 단계를 쓰면 던진다', () => {
    expect(() => delegations.setStage('없는-id', { stage: 'queued' }, T0)).toThrow('맡김을 찾을 수 없습니다')
  })

  it('markJudged는 한 번만 참이다 — 끝난 run의 후속 갱신에 다시 세지 않는다', () => {
    const made = delegations.create({ workspaceId, issueId }, T0)

    expect(delegations.markJudged(made.id, T0 + 1)).toBe(true)
    expect(delegations.markJudged(made.id, T0 + 2)).toBe(false)
    expect(delegations.get(made.id)?.judgedAt).toBe(T0 + 1)
  })

  it('requeuePreparing은 준비 중이던 것만 기다림으로 되돌린다', () => {
    const issues = createIssueRepository(db)
    const a = delegations.create({ workspaceId, issueId }, T0)
    const b = delegations.create({ workspaceId, issueId: issues.create({ workspaceId, title: 'b' }).id }, T0)
    const c = delegations.create({ workspaceId, issueId: issues.create({ workspaceId, title: 'c' }).id }, T0)
    delegations.setStage(a.id, { stage: 'preparing' }, T0)
    delegations.setStage(b.id, { stage: 'started', conversationId: 'r' }, T0)
    delegations.setStage(c.id, { stage: 'blocked', blockedKind: 'ineligible', message: 'x' }, T0)

    const moved = delegations.requeuePreparing(T0 + 9)

    expect(moved.map((d) => d.id)).toEqual([a.id])
    expect(delegations.get(a.id)).toMatchObject({ stage: 'queued', updatedAt: T0 + 9 })
    expect(delegations.get(b.id)?.stage).toBe('started')
    expect(delegations.get(c.id)?.stage).toBe('blocked')
    expect(delegations.requeuePreparing(T0 + 10)).toEqual([])
  })

  it('이슈를 지우면 그 맡김도 지워진다', () => {
    const made = delegations.create({ workspaceId, issueId }, T0)
    createIssueRepository(db).remove(issueId)

    expect(delegations.get(made.id)).toBeNull()
  })

  it('worktree 기록이 지워지면 맡김의 worktree 칸만 빈다', () => {
    const repoId = createRepoRepository(db).create({ workspaceId, name: 'api', path: '/work/api' }).id
    const wt = createWorktreeRepository(db).open({
      workspaceId, repoId, issueId, path: '/work/.one-desk-worktrees/api/x', branch: 'one-desk/x', baseCommit: 'abc'
    }, T0)
    const made = delegations.create({ workspaceId, issueId }, T0)
    delegations.setWorktree(made.id, wt.id, T0 + 1)
    expect(delegations.get(made.id)?.worktreeId).toBe(wt.id)

    createRepoRepository(db).remove(repoId)

    expect(delegations.get(made.id)).toMatchObject({ worktreeId: null, stage: 'queued' })
  })
})

describe('DelegationRepository — 정책 (delegated-issues FR-5·FR-31·FR-33)', () => {
  let db: Database
  let workspaceId: string
  let delegations: ReturnType<typeof createDelegationRepository>
  const raw = () => db.select().from(delegationPolicy).where(eq(delegationPolicy.workspaceId, workspaceId)).get()

  beforeEach(() => {
    db = makeTestDb()
    workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    delegations = createDelegationRepository(db)
  })

  afterEach(() => { db.$client.close() })

  it('행이 없으면 꺼짐 + 편집 허용이다', () => {
    expect(delegations.policy(workspaceId)).toEqual({ workspaceId, enabled: false, permission: 'edit', disabledReason: null })
    expect(delegations.enabledWorkspaceIds()).toEqual([])
  })

  it('저장하면 그대로 읽힌다', () => {
    const saved = delegations.setPolicy(workspaceId, { enabled: true, permission: 'full' }, T0)

    expect(saved).toEqual({ workspaceId, enabled: true, permission: 'full', disabledReason: null })
    expect(delegations.policy(workspaceId)).toEqual(saved)
    expect(delegations.enabledWorkspaceIds()).toEqual([workspaceId])
  })

  it('읽기 전용은 받지 않는다 — 고칠 수 없는 턴에 이슈를 맡길 수 없다', () => {
    expect(() => delegations.setPolicy(workspaceId, { enabled: true, permission: 'read_only' as never }, T0)).toThrow('권한')
  })

  it(`연속 ${DELEGATION_MAX_FAILURES}번 실패하면 끄고 까닭을 남긴다`, () => {
    delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, T0)

    expect(delegations.recordResult(workspaceId, 'failed', T0 + 1)).toEqual({ disabled: false })
    expect(delegations.recordResult(workspaceId, 'failed', T0 + 2)).toEqual({ disabled: false })
    expect(delegations.policy(workspaceId).enabled).toBe(true)
    expect(delegations.recordResult(workspaceId, 'failed', T0 + 3)).toEqual({ disabled: true })

    expect(delegations.policy(workspaceId)).toMatchObject({ enabled: false, disabledReason: 'failures' })
  })

  it('성공이 끼면 다시 0부터 센다', () => {
    delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, T0)
    delegations.recordResult(workspaceId, 'failed', T0)
    delegations.recordResult(workspaceId, 'failed', T0)
    delegations.recordResult(workspaceId, 'ok', T0)
    delegations.recordResult(workspaceId, 'failed', T0)
    delegations.recordResult(workspaceId, 'failed', T0)

    expect(delegations.policy(workspaceId).enabled).toBe(true)
    expect(raw()?.consecutiveFailures).toBe(2)
  })

  it('서로의 칸을 덮지 않는다 — 권한만 고치는 저장은 실패 횟수를 지우지 않는다', () => {
    delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, T0)
    delegations.recordResult(workspaceId, 'failed', T0)
    delegations.recordResult(workspaceId, 'failed', T0)

    delegations.setPolicy(workspaceId, { enabled: true, permission: 'full' }, T0 + 1)

    expect(raw()).toMatchObject({ permission: 'full', consecutiveFailures: 2, enabled: true })
  })

  it('서로의 칸을 덮지 않는다 — 실패 기록은 권한을 건드리지 않는다', () => {
    delegations.setPolicy(workspaceId, { enabled: true, permission: 'full' }, T0)
    for (let i = 0; i < DELEGATION_MAX_FAILURES; i++) delegations.recordResult(workspaceId, 'failed', T0)

    expect(raw()).toMatchObject({ permission: 'full', enabled: false, disabledReason: 'failures' })
  })

  it('꺼져 있던 것을 사람이 켜면 실패 기록과 까닭을 지운다', () => {
    delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, T0)
    for (let i = 0; i < DELEGATION_MAX_FAILURES; i++) delegations.recordResult(workspaceId, 'failed', T0)

    const again = delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, T0 + 5)

    expect(again).toMatchObject({ enabled: true, disabledReason: null })
    expect(raw()?.consecutiveFailures).toBe(0)
  })

  it('꺼진 채 권한만 고치면 저절로 꺼진 까닭이 남는다', () => {
    delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, T0)
    for (let i = 0; i < DELEGATION_MAX_FAILURES; i++) delegations.recordResult(workspaceId, 'failed', T0)

    const saved = delegations.setPolicy(workspaceId, { enabled: false, permission: 'full' }, T0 + 5)

    expect(saved).toMatchObject({ enabled: false, permission: 'full', disabledReason: 'failures' })
  })

  it('정책이 없는 workspace의 결과 기록은 아무것도 하지 않는다', () => {
    expect(delegations.recordResult(workspaceId, 'failed', T0)).toEqual({ disabled: false })
    expect(raw()).toBeUndefined()
  })

  it('workspace를 지우면 정책도 지워진다', () => {
    delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, T0)
    createWorkspaceRepository(db).remove(workspaceId)

    expect(delegations.policies()).toEqual([])
  })
})
