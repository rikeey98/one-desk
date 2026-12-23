import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeTestDb } from '../db/repositories/testing'
import { createWorkspaceRepository } from '../db/repositories/workspace'
import { createRepoRepository } from '../db/repositories/repo'
import { createIssueRepository } from '../db/repositories/issue'
import { createRunRepository } from '../db/repositories/run'
import { createDelegationRepository } from '../db/repositories/delegation'
import { createWorktreeRepository } from '../db/repositories/worktree'
import { createWorktreeService } from '../worktrees/service'
import { envOfRepo } from '../wsl/env'
import {
  createDelegationService, commitMessageOf, ALREADY_ENDING, NOT_DELEGATED, STILL_PREPARING, STOP_TURN_FIRST,
  IDLE_DISABLED, IDLE_FAILURES, IDLE_LIMIT_ONE, IDLE_NO_MODEL,
  type DelegationService, type DelegationServiceDeps, type EndedDelegation
} from './service'
import type { Database } from '../db/open'
import type { ItemChange, Repo, Run, RunStatus, Worktree } from '@shared/models'

const T0 = Date.parse('2026-12-23T00:00:00Z')

function g(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

describe('DelegationService (delegated-issues FR-23·FR-35)', () => {
  let root: string
  let db: Database
  let workspaceId: string
  let repo: Repo
  let issueId: string
  let issues: ReturnType<typeof createIssueRepository>
  let runs: ReturnType<typeof createRunRepository>
  let delegations: ReturnType<typeof createDelegationRepository>
  let worktrees: ReturnType<typeof createWorktreeRepository>
  let git: ReturnType<typeof createWorktreeService>
  let service: DelegationService
  let notified: ItemChange[]
  let ended: EndedDelegation[]
  /** 일어난 순서 — 프로세스를 내린 뒤에 지우는지 본다 */
  let order: string[]
  let now: number
  let hasModel: boolean
  let queueLimit: number

  function build(over: Partial<DelegationServiceDeps> = {}): DelegationService {
    return createDelegationService({
      db, delegations, worktrees, issues, runs,
      repos: createRepoRepository(db),
      git: {
        isGit: git.isGit, headOf: git.headOf, changes: git.changes, commitAll: git.commitAll,
        remove: async (r, w) => { order.push('remove'); return git.remove(r, w) }
      },
      envOfRepo,
      retireAndWait: async (id) => { order.push(`retire:${id}`) },
      hasModel: () => hasModel,
      queueLimit: () => queueLimit,
      notify: (change) => { notified.push(change) },
      onEnded: (e) => { ended.push(e) },
      now: () => now,
      platform: process.platform,
      ...over
    })
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'one-desk-dlg-'))
    db = makeTestDb()
    workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    const path = join(root, 'repo')
    mkdirSync(path)
    g(path, 'init', '-q')
    g(path, 'config', 'user.name', 't')
    g(path, 'config', 'user.email', 't@t')
    g(path, 'config', 'core.autocrlf', 'false')
    writeFileSync(join(path, 'a.txt'), 'one\n')
    g(path, 'add', '.')
    g(path, 'commit', '-qm', 'init')
    repo = createRepoRepository(db).create({ workspaceId, name: 'repo', path })
    issues = createIssueRepository(db)
    issueId = issues.create({ workspaceId, title: '로그인 고치기', body: '할 일', repoIds: [repo.id] }).id
    runs = createRunRepository(db)
    delegations = createDelegationRepository(db)
    worktrees = createWorktreeRepository(db)
    now = T0
    hasModel = true
    queueLimit = 3
    git = createWorktreeService({ worktrees, now: () => now })
    notified = []
    ended = []
    order = []
    service = build()
  })

  afterEach(() => {
    db.$client.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  /** 디스패처가 하는 일을 손으로 — worktree를 만들고 대화를 시작한 맡김 */
  async function started(status: RunStatus = 'succeeded', extra: { needsAnswer?: boolean; errorMessage?: string } = {}) {
    const d = delegations.create({ workspaceId, issueId }, now)
    const worktree = await git.ensure(repo, issueId)
    delegations.setWorktree(d.id, worktree.id, now)
    const run = turn(worktree, status, extra)
    delegations.setStage(d.id, { stage: 'started', conversationId: run.id }, now)
    return { worktree, conversationId: run.id }
  }

  function turn(worktree: Worktree, status: RunStatus, extra: { needsAnswer?: boolean; errorMessage?: string; parentRunId?: string } = {}): Run {
    const run = runs.create({
      workspaceId, agentKind: 'claude-code', model: 'free', effort: null, cwd: worktree.path, permission: 'edit',
      userPrompt: 'x', assembledPrompt: 'x', logPath: 'x', context: [],
      ...(extra.parentRunId ? { parentRunId: extra.parentRunId } : { issueId })
    })
    if (status === 'pending') return run
    runs.markStarted(run.id)
    if (status === 'running') return runs.get(run.id)
    return runs.markFinished(run.id, {
      status, resultText: '끝', externalSessionId: null, needsAnswer: extra.needsAnswer ?? false, exitCode: null,
      errorMessage: extra.errorMessage ?? null, usage: null
    })
  }

  describe('create', () => {
    it('맡길 수 있는 이슈면 기다림으로 만들고 알린다', async () => {
      const view = await service.create(issueId)

      expect(view).toEqual({
        issueId, workspaceId, phase: 'queued', conversationId: null, worktree: null, blocked: null,
        idle: { scope: 'workspace', reason: IDLE_DISABLED }, createdAt: T0
      })
      expect(notified).toEqual([{ workspaceId, kind: 'delegation' }])
      expect(delegations.ofIssue(issueId)?.stage).toBe('queued')
    })

    it('맡길 수 없으면 까닭을 던지고 아무것도 만들지 않는다', async () => {
      issues.update({ id: issueId, body: '' })

      await expect(service.create(issueId)).rejects.toThrow('본문이 비어 있습니다 — 무엇을 할지 적어 주세요')
      expect(delegations.list(null)).toHaveLength(0)
      expect(notified).toEqual([])
    })

    it('이미 맡긴 이슈는 두 번 맡기지 못한다', async () => {
      await service.create(issueId)
      await expect(service.create(issueId)).rejects.toThrow('이미 맡긴 이슈입니다')
    })
  })

  describe('list — 화면의 단계', () => {
    it('도는 턴이 있으면 도는 중이고, worktree와 대화를 싣는다', async () => {
      const { worktree, conversationId } = await started('running')

      expect(service.list(workspaceId)).toEqual([{
        issueId, workspaceId, phase: 'running', conversationId,
        worktree: { path: worktree.path, branch: 'one-desk/' + issueId.slice(0, 8), repoId: repo.id },
        blocked: null, idle: null, createdAt: T0
      }])
    })

    it('끝난 턴이 성공이면 확인 대기, 답변 필요면 답변 필요다', async () => {
      await started('succeeded')
      expect(service.list(null)[0]!.phase).toBe('review')
    })

    it('답변 필요로 끝났으면 답변 필요다', async () => {
      await started('succeeded', { needsAnswer: true })
      expect(service.ofIssue(issueId)!.phase).toBe('needs-answer')
    })

    it('실패한 턴은 막힘이고 까닭은 그 턴의 오류다 — 다시 시도가 아니라 대화로 간다', async () => {
      await started('failed', { errorMessage: '모델 한도를 넘었습니다' })

      expect(service.ofIssue(issueId)).toMatchObject({ phase: 'blocked', blocked: { kind: 'run', message: '모델 한도를 넘었습니다' } })
    })

    it('사람이 이어 보낸 턴도 같은 판정을 탄다 — 되돌려 보내면 다시 도는 중', async () => {
      const { worktree, conversationId } = await started('succeeded')
      turn(worktree, 'running', { parentRunId: conversationId })

      expect(service.ofIssue(issueId)!.phase).toBe('running')
    })

    it('시작 전에 막힌 맡김은 저장한 까닭을 보인다', async () => {
      const d = delegations.create({ workspaceId, issueId }, now)
      delegations.setStage(d.id, { stage: 'blocked', blockedKind: 'setup', message: 'pnpm: command not found' }, now)

      expect(service.ofIssue(issueId)).toMatchObject({
        phase: 'blocked', conversationId: null, blocked: { kind: 'setup', message: 'pnpm: command not found' }
      })
    })

    it('workspace로 가르고, null이면 전부다', async () => {
      const other = createWorkspaceRepository(db).create({ name: 'other' }).id
      const otherIssue = issues.create({ workspaceId: other, title: 'b', body: 'b' }).id
      delegations.create({ workspaceId, issueId }, T0)
      delegations.create({ workspaceId: other, issueId: otherIssue }, T0 + 1)

      expect(service.list(workspaceId).map((v) => v.issueId)).toEqual([issueId])
      expect(service.list(null).map((v) => v.issueId)).toEqual([issueId, otherIssue])
    })

    it('맡기지 않은 이슈는 null이다', () => {
      expect(service.ofIssue(issueId)).toBeNull()
    })
  })

  describe('기다리는 맡김이 꺼내지지 않는 까닭 (FR-41)', () => {
    const idle = () => service.ofIssue(issueId)!.idle
    beforeEach(() => { delegations.create({ workspaceId, issueId }, now) })

    it('자동 꺼내기가 켜져 있고 모델과 자리가 있으면 까닭이 없다 — 슬롯을 기다릴 뿐이다', () => {
      delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, now)
      expect(idle()).toBeNull()
    })

    it('자동 모델이 없으면 그것이 먼저다 — 장비 전체의 까닭이다', () => {
      delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, now)
      hasModel = false
      expect(idle()).toEqual({ scope: 'app', reason: IDLE_NO_MODEL })
    })

    it('상한이 1이면 자동 턴은 돌지 않는다', () => {
      delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, now)
      queueLimit = 1
      expect(idle()).toEqual({ scope: 'app', reason: IDLE_LIMIT_ONE })
    })

    it('그 workspace의 자동 꺼내기가 꺼져 있으면 workspace의 까닭이다 — 연속 실패로 꺼졌으면 그렇게 말한다', () => {
      expect(idle()).toEqual({ scope: 'workspace', reason: IDLE_DISABLED })

      delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' }, now)
      for (let i = 0; i < 3; i++) delegations.recordResult(workspaceId, 'failed', now)
      expect(idle()).toEqual({ scope: 'workspace', reason: IDLE_FAILURES })
    })

    it('기다림이 아니면 까닭이 없다', () => {
      delegations.setStage(delegations.ofIssue(issueId)!.id, { stage: 'preparing' }, now)
      expect(idle()).toBeNull()
    })
  })

  describe('retry', () => {
    it('시작 전에 막힌 맡김을 기다림으로 되돌리고 까닭을 지운다', () => {
      const d = delegations.create({ workspaceId, issueId }, now)
      delegations.setStage(d.id, { stage: 'blocked', blockedKind: 'setup', message: 'x' }, now)
      notified.length = 0

      expect(service.retry(issueId)).toMatchObject({ phase: 'queued', blocked: null })
      expect(delegations.ofIssue(issueId)).toMatchObject({ stage: 'queued', blockedKind: null, message: null })
      expect(notified).toEqual([{ workspaceId, kind: 'delegation' }])
    })

    it('시작한 맡김은 다시 시도하지 못한다 — 한 맡김은 한 번만 시작한다', async () => {
      await started('failed')
      expect(() => service.retry(issueId)).toThrow('다시 시도할 수 있는 맡김이 아닙니다')
      expect(delegations.ofIssue(issueId)!.stage).toBe('started')
    })

    it('맡기지 않은 이슈면 던진다', () => {
      expect(() => service.retry(issueId)).toThrow(NOT_DELEGATED)
    })
  })

  describe('changes · worktreeOf', () => {
    it('살아 있는 worktree의 변경을 센다', async () => {
      const { worktree } = await started()
      writeFileSync(join(worktree.path, 'new.txt'), '1\n2\n')

      expect(await service.changes(issueId)).toMatchObject({ files: 1, added: 2, dirty: true, commits: 0 })
      expect(service.worktreeOf(issueId)?.path).toBe(worktree.path)
    })

    it('worktree가 아직 없으면 null이다', async () => {
      delegations.create({ workspaceId, issueId }, now)

      expect(await service.changes(issueId)).toBeNull()
      expect(service.worktreeOf(issueId)).toBeNull()
    })
  })

  describe('end — 시작하지 않은 맡김', () => {
    it('거두면 행만 지운다 — 프로세스도 git도 부르지 않고 이슈는 그대로다', async () => {
      delegations.create({ workspaceId, issueId }, now)
      notified.length = 0

      expect(await service.end(issueId, { complete: false })).toEqual({ ok: true, leftover: null })

      expect(delegations.list(null)).toHaveLength(0)
      expect(issues.get(issueId).status).toBe('open')
      expect(order).toEqual([])
      expect(notified).toEqual([{ workspaceId, kind: 'delegation' }])
      expect(ended).toEqual([{ workspaceId, issueId, conversationId: null }])
    })

    it('닫으면 이슈를 완료로 바꾼다', async () => {
      delegations.create({ workspaceId, issueId }, now)

      await service.end(issueId, { complete: true })

      expect(issues.get(issueId)).toMatchObject({ status: 'done' })
      expect(issues.get(issueId).closedAt).not.toBeNull()
    })

    it('준비 중이면 던진다', async () => {
      const d = delegations.create({ workspaceId, issueId }, now)
      delegations.setStage(d.id, { stage: 'preparing' }, now)

      await expect(service.end(issueId, { complete: false })).rejects.toThrow(STILL_PREPARING)
      expect(delegations.ofIssue(issueId)).not.toBeNull()
    })

    it('준비 명령이 실패해 막힌 맡김은 worktree를 치우고 지운다', async () => {
      const d = delegations.create({ workspaceId, issueId }, now)
      const worktree = await git.ensure(repo, issueId)
      delegations.setWorktree(d.id, worktree.id, now)
      delegations.setStage(d.id, { stage: 'blocked', blockedKind: 'setup', message: 'x' }, now)

      expect(await service.end(issueId, { complete: false })).toEqual({ ok: true, leftover: null })

      expect(existsSync(worktree.path)).toBe(false)
      expect(worktrees.get(worktree.id)!.removedAt).toBe(T0)
      expect(delegations.list(null)).toHaveLength(0)
    })

    it('맡기지 않은 이슈면 던진다', async () => {
      await expect(service.end(issueId, { complete: true })).rejects.toThrow(NOT_DELEGATED)
    })
  })

  describe('end — 시작한 맡김', () => {
    it('확인하고 닫으면: 프로세스를 내린 뒤에 지우고, 기록을 치우고, 이슈를 완료하고, 대화를 끝낸다', async () => {
      const { worktree, conversationId } = await started('succeeded')
      notified.length = 0
      now = T0 + 5_000

      const result = await service.end(issueId, { complete: true })

      expect(result).toEqual({ ok: true, leftover: null })
      // 순서가 규칙이다 — 프로세스가 폴더를 쥔 채 지우면 Windows는 실패하면서도 내용을 지운다
      expect(order).toEqual([`retire:${conversationId}`, 'remove'])
      expect(existsSync(worktree.path)).toBe(false)
      expect(worktrees.get(worktree.id)!.removedAt).toBe(T0 + 5_000)
      expect(delegations.list(null)).toHaveLength(0)
      expect(issues.get(issueId).status).toBe('done')
      expect(runs.get(conversationId).closedAt).not.toBeNull()
      expect(notified).toEqual([
        { workspaceId, kind: 'delegation' }, { workspaceId, kind: 'issue' }, { workspaceId, kind: 'repo' }
      ])
      expect(ended).toEqual([{ workspaceId, issueId, conversationId }])
      // 브랜치는 남는다 — 사람이 가져간다
      expect(g(repo.path, 'branch', '--list', 'one-desk/*')).toContain('one-desk/')
    })

    it('거두면 이슈의 상태는 그대로이고 대화는 끝난다', async () => {
      const { conversationId } = await started('succeeded')
      issues.update({ id: issueId, status: 'doing' })
      notified.length = 0

      await service.end(issueId, { complete: false })

      expect(issues.get(issueId).status).toBe('doing')
      expect(runs.get(conversationId).closedAt).not.toBeNull()
      expect(notified.map((n) => n.kind)).toEqual(['delegation', 'repo'])
    })

    it('도는 턴이 있으면 던지고 아무것도 건드리지 않는다 — 프로세스도 내리지 않는다', async () => {
      const { worktree } = await started('running')

      await expect(service.end(issueId, { complete: true })).rejects.toThrow(STOP_TURN_FIRST)

      expect(order).toEqual([])
      expect(existsSync(worktree.path)).toBe(true)
      expect(delegations.ofIssue(issueId)!.stage).toBe('started')
    })

    it('프로세스를 기다리는 사이 사람이 턴을 보냈으면 던지고 worktree를 지우지 않는다', async () => {
      const { worktree, conversationId } = await started('succeeded')
      service = build({
        retireAndWait: async () => { turn(worktree, 'pending', { parentRunId: conversationId }) }
      })

      await expect(service.end(issueId, { complete: true })).rejects.toThrow(STOP_TURN_FIRST)

      expect(order).toEqual([])
      expect(existsSync(worktree.path)).toBe(true)
    })

    it('커밋 안 한 변경이 있으면 쓰지 않고 되묻는다 — 던지지 않는다', async () => {
      const { worktree, conversationId } = await started('succeeded')
      writeFileSync(join(worktree.path, 'new.txt'), 'n\n')
      notified.length = 0

      const result = await service.end(issueId, { complete: true })

      expect(result).toMatchObject({ ok: false, reason: 'dirty', changes: { files: 1, dirty: true } })
      expect(existsSync(join(worktree.path, 'new.txt'))).toBe(true)
      expect(delegations.ofIssue(issueId)!.stage).toBe('started')
      expect(issues.get(issueId).status).toBe('open')
      expect(runs.get(conversationId).closedAt).toBeNull()
      expect(order).not.toContain('remove')
      expect(notified).toEqual([])
      expect(ended).toEqual([])
    })

    it('커밋하고 닫으면 변경이 그 브랜치의 커밋으로 남는다 — 메시지는 이슈 제목이다', async () => {
      const { worktree } = await started('succeeded')
      writeFileSync(join(worktree.path, 'new.txt'), 'n\n')

      const result = await service.end(issueId, { complete: true, changes: 'commit' })

      expect(result).toEqual({ ok: true, leftover: null })
      expect(existsSync(worktree.path)).toBe(false)
      expect(g(repo.path, 'log', '-1', '--format=%s', worktree.branch)).toBe(`로그인 고치기 (one-desk ${issueId.slice(0, 8)})`)
      expect(g(repo.path, 'show', '--stat', '--format=', worktree.branch)).toContain('new.txt')
    })

    it('버리고 닫으면 커밋 없이 치운다', async () => {
      const { worktree } = await started('succeeded')
      const base = g(worktree.path, 'rev-parse', 'HEAD')
      writeFileSync(join(worktree.path, 'new.txt'), 'n\n')

      expect(await service.end(issueId, { complete: false, changes: 'discard' })).toEqual({ ok: true, leftover: null })

      expect(existsSync(worktree.path)).toBe(false)
      expect(g(repo.path, 'rev-parse', worktree.branch)).toBe(base)
    })

    it('깨끗하면 changes 인자가 있어도 커밋하지 않는다', async () => {
      const { worktree } = await started('succeeded')
      const base = g(worktree.path, 'rev-parse', 'HEAD')

      await service.end(issueId, { complete: true, changes: 'commit' })

      expect(g(repo.path, 'rev-parse', worktree.branch)).toBe(base)
    })

    it('커밋이 실패하면 던지고 worktree와 맡김이 그대로다', async () => {
      const { worktree } = await started('succeeded')
      writeFileSync(join(worktree.path, 'new.txt'), 'n\n')
      service = build({ git: { ...git, commitAll: async () => { throw new Error('커밋하지 못했습니다: 훅이 막았다') } } })

      await expect(service.end(issueId, { complete: true, changes: 'commit' })).rejects.toThrow('커밋하지 못했습니다')

      expect(existsSync(join(worktree.path, 'new.txt'))).toBe(true)
      expect(delegations.ofIssue(issueId)).not.toBeNull()
      expect(worktrees.get(worktree.id)!.removedAt).toBeNull()
    })

    it('worktree를 못 치우면 던지고 맡김이 남는다 — 치웠다고 적지 않는다', async () => {
      const { worktree, conversationId } = await started('succeeded')
      service = build({ git: { ...git, remove: async () => { throw new Error('worktree를 치우지 못했습니다') } } })

      await expect(service.end(issueId, { complete: true })).rejects.toThrow('worktree를 치우지 못했습니다')

      expect(delegations.ofIssue(issueId)!.stage).toBe('started')
      expect(worktrees.get(worktree.id)!.removedAt).toBeNull()
      expect(issues.get(issueId).status).toBe('open')
      expect(runs.get(conversationId).closedAt).toBeNull()
      expect(ended).toEqual([])
    })

    it('빈 폴더가 남았으면 닫기는 성공이고 그 경로를 돌려준다', async () => {
      const { worktree } = await started('succeeded')
      service = build({ git: { ...git, remove: async () => ({ leftover: worktree.path }) } })

      expect(await service.end(issueId, { complete: true })).toEqual({ ok: true, leftover: worktree.path })
      expect(worktrees.get(worktree.id)!.removedAt).not.toBeNull()
      expect(delegations.list(null)).toHaveLength(0)
    })

    it('기록은 한 트랜잭션이다 — 대화를 끝내다 던지면 맡김도 worktree 기록도 이슈도 그대로다', async () => {
      const { worktree } = await started('succeeded')
      service = build({ runs: { ...runs, close: () => { throw new Error('대화를 끝내지 못했습니다') } } })

      await expect(service.end(issueId, { complete: true })).rejects.toThrow('대화를 끝내지 못했습니다')

      expect(delegations.ofIssue(issueId)!.stage).toBe('started')
      expect(worktrees.get(worktree.id)!.removedAt).toBeNull()
      expect(issues.get(issueId).status).toBe('open')
      expect(notified.filter((n) => n.kind !== 'repo')).toEqual([])
    })

    it('프로세스가 풀리기 전에는 git을 부르지 않는다 — 쥔 채 지우면 실패하면서 내용을 지운다 (spec 0-1)', async () => {
      const { worktree } = await started('succeeded')
      writeFileSync(join(worktree.path, 'fix.txt'), 'fixed\n')
      let release!: () => void
      const calls: string[] = []
      service = build({
        retireAndWait: () => new Promise<void>((resolve) => { release = resolve }),
        git: {
          isGit: git.isGit, headOf: git.headOf,
          changes: async (w, env) => { calls.push('changes'); return git.changes(w, env) },
          commitAll: async (w, env, message) => { calls.push('commit'); return git.commitAll(w, env, message) },
          remove: async (r, w) => { calls.push('remove'); return git.remove(r, w) }
        }
      })

      const closing = service.end(issueId, { complete: true, changes: 'commit' })
      // 내리기가 끝나지 않은 동안 — 세지도, 커밋하지도, 지우지도 않는다
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(calls).toEqual([])
      expect(existsSync(worktree.path)).toBe(true)

      release()
      expect(await closing).toEqual({ ok: true, leftover: null })
      expect(calls).toEqual(['changes', 'commit', 'remove'])
    })

    it('닫는 중에 또 누르면 둘째는 던진다 — 같은 worktree를 둘이 지우지 않는다', async () => {
      await started('succeeded')
      let release!: () => void
      service = build({ retireAndWait: () => new Promise<void>((resolve) => { release = resolve }) })

      const first = service.end(issueId, { complete: true })
      await expect(service.end(issueId, { complete: true })).rejects.toThrow(ALREADY_ENDING)
      release()

      expect(await first).toEqual({ ok: true, leftover: null })
      // 끝난 뒤에는 표식이 남지 않는다
      await expect(service.end(issueId, { complete: true })).rejects.toThrow(NOT_DELEGATED)
    })

    it('폴더가 손으로 지워졌어도 닫힌다 — 셀 것도 지울 것도 없다', async () => {
      const { worktree } = await started('succeeded')
      rmSync(worktree.path, { recursive: true, force: true })

      expect(await service.end(issueId, { complete: true })).toEqual({ ok: true, leftover: null })
      expect(delegations.list(null)).toHaveLength(0)
    })

    it('이미 완료인 이슈는 다시 찍지 않는다 — 완료한 때가 바뀌지 않는다', async () => {
      await started('succeeded')
      const closedAt = issues.update({ id: issueId, status: 'done' }).closedAt
      const update = vi.fn(issues.update)
      service = build({ issues: { get: issues.get, update } })

      await service.end(issueId, { complete: true })

      expect(update).not.toHaveBeenCalled()
      expect(issues.get(issueId).closedAt).toBe(closedAt)
    })
  })

  it('커밋 메시지는 이슈 제목과 id 앞 8자리다', () => {
    expect(commitMessageOf({ id: '1a2b3c4d-5e6f-7a8b-9c0d-112233445566', title: '로그인 고치기' }))
      .toBe('로그인 고치기 (one-desk 1a2b3c4d)')
  })
})
