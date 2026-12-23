import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { makeTestDb } from '../db/repositories/testing'
import { createWorkspaceRepository } from '../db/repositories/workspace'
import { createRepoRepository } from '../db/repositories/repo'
import { createIssueRepository } from '../db/repositories/issue'
import { createRunRepository } from '../db/repositories/run'
import { createDelegationRepository, DELEGATION_MAX_FAILURES } from '../db/repositories/delegation'
import { createWorktreeRepository } from '../db/repositories/worktree'
import { createDispatcher, DELEGATION_TIMEOUT_MS, type Dispatcher, type DispatcherOptions } from './dispatcher'
import { delegationPrompt } from './prompt'
import type { SetupHandle, SetupResult } from '../worktrees/setup'
import type { InternalRunOptions } from '../execution'
import type { Database } from '../db/open'
import type { DelegationModel, IssuePriority, QueueSnapshot, Repo, Run, RunStatus, StartRunInput } from '@shared/models'

const T0 = Date.parse('2026-12-23T00:00:00Z')
const MODEL: DelegationModel = { agentKind: 'opencode', model: 'inhouse/free', effort: 'high' }

describe('Dispatcher (delegated-issues FR-24~31)', () => {
  let db: Database
  let workspaces: ReturnType<typeof createWorkspaceRepository>
  let repos: ReturnType<typeof createRepoRepository>
  let issues: ReturnType<typeof createIssueRepository>
  let runs: ReturnType<typeof createRunRepository>
  let delegations: ReturnType<typeof createDelegationRepository>
  let worktrees: ReturnType<typeof createWorktreeRepository>
  let dispatcher: Dispatcher
  let wsA: string
  let repoA: Repo
  let now: number
  let model: DelegationModel | null
  let queue: QueueSnapshot
  /** execution.start가 받은 것 */
  let starts: Array<{ input: StartRunInput; internal: InternalRunOptions | undefined }>
  /** 다음 start가 만드는 run의 끝 — 기본은 도는 채로 둔다 */
  let startOutcome: { status: RunStatus; errorMessage?: string } | 'throw' | 'running'
  let ensureCalls: string[]
  let ensureError: Error | null
  /** 띄운 준비 명령 */
  let setups: Array<{ command: string; target: { repoPath: string; worktreePath: string; issueId: string }; finish(result: SetupResult): void; killed: boolean }>
  let errors: string[]

  function finishRun(id: string, status: RunStatus, extra: { needsAnswer?: boolean; errorMessage?: string } = {}): Run {
    return runs.markFinished(id, {
      status, resultText: null, externalSessionId: null, needsAnswer: extra.needsAnswer ?? false, exitCode: null,
      errorMessage: extra.errorMessage ?? null, usage: null
    })
  }

  function build(over: Partial<DispatcherOptions> = {}): Dispatcher {
    return createDispatcher({
      delegations, issues, repos, runs,
      git: {
        isGit: async () => true,
        headOf: async () => 'abc',
        ensure: async (repo, issueId) => {
          ensureCalls.push(issueId)
          if (ensureError) throw ensureError
          return worktrees.liveOfIssue(issueId) ?? worktrees.open({
            workspaceId: repo.workspaceId, repoId: repo.id, issueId,
            path: `/work/.one-desk-worktrees/${repo.name}/${issueId.slice(0, 8)}`, branch: `one-desk/${issueId.slice(0, 8)}`, baseCommit: 'abc'
          }, now)
        }
      },
      runSetup: (command, target) => {
        let finish!: (result: SetupResult) => void
        const result = new Promise<SetupResult>((resolve) => { finish = resolve })
        const entry = { command, target, finish, killed: false }
        setups.push(entry)
        const handle: SetupHandle = {
          result,
          killSync: () => { entry.killed = true; finish({ ok: false, reason: '끊김', tail: '' }) }
        }
        return handle
      },
      execution: {
        start: async (input, internal) => {
          starts.push({ input, internal })
          if (startOutcome === 'throw') throw new Error('실행 파일을 찾을 수 없습니다: opencode')
          const run = runs.create({
            workspaceId: input.workspaceId, agentKind: input.agentKind, model: input.model ?? null, effort: input.effort ?? null,
            cwd: input.cwd, permission: input.permission, userPrompt: input.userPrompt, assembledPrompt: input.userPrompt,
            logPath: 'x', context: input.context, issueId: input.issueId ?? null, timeoutMs: input.timeoutMs ?? null
          })
          queue = { ...queue, running: queue.running + 1 }
          if (startOutcome === 'running') return runs.markStarted(run.id)
          // 시작 전에 실패한 run — start가 돌아오기 전에 이미 끝났다
          queue = { ...queue, running: queue.running - 1 }
          return finishRun(run.id, startOutcome.status, { errorMessage: startOutcome.errorMessage })
        }
      },
      queue: { snapshot: () => queue },
      model: () => model,
      now: () => now,
      platform: 'linux',
      onError: (message) => { errors.push(message) },
      ...over
    })
  }

  function delegate(workspaceId: string, repo: Repo, title: string, extra: { priority?: IssuePriority; at?: number } = {}): string {
    const issueId = issues.create({
      workspaceId, title, body: '할 일', repoIds: [repo.id], ...(extra.priority ? { priority: extra.priority } : {})
    }).id
    delegations.create({ workspaceId, issueId }, extra.at ?? now)
    return issueId
  }
  const enable = (workspaceId: string, permission: 'edit' | 'full' = 'edit') =>
    delegations.setPolicy(workspaceId, { enabled: true, permission }, now)
  const stageOf = (issueId: string) => delegations.ofIssue(issueId)?.stage
  const kickAndSettle = async () => { dispatcher.kick(); await dispatcher.settled() }

  beforeEach(() => {
    db = makeTestDb()
    workspaces = createWorkspaceRepository(db)
    repos = createRepoRepository(db)
    issues = createIssueRepository(db)
    runs = createRunRepository(db)
    delegations = createDelegationRepository(db)
    worktrees = createWorktreeRepository(db)
    wsA = workspaces.create({ name: 'A' }).id
    repoA = repos.create({ workspaceId: wsA, name: 'api', path: '/work/api' })
    now = T0
    model = MODEL
    queue = { limit: 3, running: 0, waiting: 0 }
    starts = []
    startOutcome = 'running'
    ensureCalls = []
    ensureError = null
    setups = []
    errors = []
    dispatcher = build({ tickMs: 60 * 60_000 })
    dispatcher.start()
  })

  afterEach(() => {
    dispatcher.stop()
    db.$client.close()
  })

  describe('한 건의 처리 (FR-27)', () => {
    it('기다리는 맡김을 꺼내 worktree를 만들고, 이슈를 진행 중으로 바꾸고, 자동 모델로 첫 턴을 보낸다', async () => {
      enable(wsA)
      const issueId = delegate(wsA, repoA, '로그인 고치기')

      await kickAndSettle()

      const worktree = worktrees.liveOfIssue(issueId)!
      expect(starts).toHaveLength(1)
      expect(starts[0]!.input).toEqual({
        workspaceId: wsA, agentKind: 'opencode', model: 'inhouse/free', effort: 'high',
        cwd: worktree.path, permission: 'edit',
        userPrompt: delegationPrompt({ branch: worktree.branch, permission: 'edit' }),
        context: [{ type: 'issue', id: issueId }], issueId, timeoutMs: DELEGATION_TIMEOUT_MS
      })
      // 끝나면 프로세스를 내린다 — 이 인자가 그것을 정한다
      expect(starts[0]!.internal).toEqual({ fromDelegation: true })
      const d = delegations.ofIssue(issueId)!
      expect(d).toMatchObject({ stage: 'started', worktreeId: worktree.id, conversationId: runs.list(wsA)[0]!.id })
      expect(issues.get(issueId).status).toBe('doing')
      expect(errors).toEqual([])
    })

    it('권한은 그 workspace의 정책이다 — 전체 허용이면 커밋하라는 지시가 간다', async () => {
      enable(wsA, 'full')
      delegate(wsA, repoA, 'a')

      await kickAndSettle()

      expect(starts[0]!.input.permission).toBe('full')
      expect(starts[0]!.input.userPrompt).toContain('이 브랜치에 커밋하세요')
    })

    it('맡긴 뒤 맡길 수 없게 됐으면 막힘(ineligible)이고 worktree를 만들지 않는다 — 연속 실패로 세지 않는다', async () => {
      enable(wsA)
      const issueId = delegate(wsA, repoA, 'a')
      issues.update({ id: issueId, body: '' })

      await kickAndSettle()

      expect(delegations.ofIssue(issueId)).toMatchObject({
        stage: 'blocked', blockedKind: 'ineligible', message: '본문이 비어 있습니다 — 무엇을 할지 적어 주세요'
      })
      expect(ensureCalls).toEqual([])
      expect(starts).toEqual([])
      // 장비의 고장이 아니다
      delegations.setStage(delegations.ofIssue(issueId)!.id, { stage: 'queued' }, now)
      await kickAndSettle()
      await kickAndSettle()
      expect(delegations.policy(wsA).enabled).toBe(true)
    })

    it('worktree를 못 만들면 막힘(setup)이고 까닭을 적는다', async () => {
      enable(wsA)
      const issueId = delegate(wsA, repoA, 'a')
      ensureError = new Error('worktree 자리에 이미 다른 폴더가 있습니다')

      await kickAndSettle()

      expect(delegations.ofIssue(issueId)).toMatchObject({
        stage: 'blocked', blockedKind: 'setup', message: 'worktree 자리에 이미 다른 폴더가 있습니다'
      })
      expect(starts).toEqual([])
      expect(issues.get(issueId).status).toBe('open')
    })

    it('start가 던지면 막힘(setup)이고 그 글을 적는다 — worktree는 남는다', async () => {
      enable(wsA)
      const issueId = delegate(wsA, repoA, 'a')
      startOutcome = 'throw'

      await kickAndSettle()

      expect(delegations.ofIssue(issueId)).toMatchObject({
        stage: 'blocked', blockedKind: 'setup', message: '실행 파일을 찾을 수 없습니다: opencode', conversationId: null
      })
      expect(worktrees.liveOfIssue(issueId)).not.toBeNull()
    })

    it('한 맡김은 한 번만 시작한다 — 시작한 맡김은 턴이 끝나도 다시 꺼내지 않는다 (FR-29)', async () => {
      enable(wsA)
      const issueId = delegate(wsA, repoA, 'a')
      await kickAndSettle()
      const run = runs.list(wsA)[0]!
      queue = { ...queue, running: 0 }
      dispatcher.onRunFinished(finishRun(run.id, 'failed', { errorMessage: 'x' }))

      await kickAndSettle()
      await kickAndSettle()

      expect(starts).toHaveLength(1)
      expect(stageOf(issueId)).toBe('started')
    })

    it('이미 진행 중인 이슈는 다시 쓰지 않는다', async () => {
      enable(wsA)
      const issueId = delegate(wsA, repoA, 'a')
      issues.update({ id: issueId, status: 'doing' })
      const update = vi.fn(issues.update)
      dispatcher.stop()
      dispatcher = build({ issues: { get: issues.get, update } })
      dispatcher.start()

      await dispatcher.settled()

      expect(starts).toHaveLength(1)
      expect(update).not.toHaveBeenCalled()
    })
  })

  describe('준비 명령 (FR-15·16)', () => {
    let issueId: string

    beforeEach(() => {
      repos.update(repoA.id, { setupCommand: 'pnpm install --frozen-lockfile' })
      enable(wsA)
      issueId = delegate(wsA, repoA, 'a')
    })

    it('worktree를 만든 직후에 그 폴더에서 돌리고, 끝나야 첫 턴을 보낸다', async () => {
      dispatcher.kick()
      await vi.waitFor(() => expect(setups).toHaveLength(1))

      const worktree = worktrees.liveOfIssue(issueId)!
      expect(setups[0]).toMatchObject({
        command: 'pnpm install --frozen-lockfile',
        target: { repoPath: '/work/api', worktreePath: worktree.path, issueId }
      })
      expect(starts).toEqual([])
      expect(stageOf(issueId)).toBe('preparing')

      setups[0]!.finish({ ok: true })
      await dispatcher.settled()
      expect(starts).toHaveLength(1)
      expect(stageOf(issueId)).toBe('started')
    })

    it('실패하면 막힘(setup)이고 출력의 끝을 적는다 — 턴을 보내지 않는다', async () => {
      dispatcher.kick()
      await vi.waitFor(() => expect(setups).toHaveLength(1))
      setups[0]!.finish({ ok: false, reason: '종료 코드 1', tail: 'ERR_PNPM_OUTDATED_LOCKFILE' })
      await dispatcher.settled()

      expect(delegations.ofIssue(issueId)).toMatchObject({
        stage: 'blocked', blockedKind: 'setup', message: '준비 명령이 실패했습니다: 종료 코드 1\nERR_PNPM_OUTDATED_LOCKFILE'
      })
      expect(starts).toEqual([])
    })

    it('준비 명령이 도는 동안 kick을 붙잡지 않는다 — 다른 맡김이 꺼내진다', async () => {
      const wsB = workspaces.create({ name: 'B' }).id
      const repoB = repos.create({ workspaceId: wsB, name: 'web', path: '/work/web' })
      enable(wsB)
      queue = { limit: 5, running: 0, waiting: 0 }
      const other = delegate(wsB, repoB, 'b')

      dispatcher.kick()
      await vi.waitFor(() => expect(stageOf(other)).toBe('started'))

      expect(stageOf(issueId)).toBe('preparing')
      setups[0]!.finish({ ok: true })
      await dispatcher.settled()
    })

    it('다시 시도하면 준비 명령이 다시 돈다 — 맡김마다 한 번이지 worktree마다가 아니다', async () => {
      dispatcher.kick()
      await vi.waitFor(() => expect(setups).toHaveLength(1))
      setups[0]!.finish({ ok: false, reason: '종료 코드 1', tail: '' })
      await dispatcher.settled()

      delegations.setStage(delegations.ofIssue(issueId)!.id, { stage: 'queued' }, now)
      dispatcher.kick()
      await vi.waitFor(() => expect(setups).toHaveLength(2))
      setups[1]!.finish({ ok: true })
      await dispatcher.settled()

      expect(stageOf(issueId)).toBe('started')
    })

    it('앱을 끄면 떠 있는 준비 명령을 돌아오기 전에 끝내고, 그 맡김은 준비 중으로 남는다 — 막힘으로 적지 않는다', async () => {
      dispatcher.kick()
      await vi.waitFor(() => expect(setups).toHaveLength(1))

      dispatcher.stop()
      expect(setups[0]!.killed).toBe(true)
      await dispatcher.settled()

      expect(delegations.ofIssue(issueId)).toMatchObject({ stage: 'preparing', blockedKind: null })
      expect(starts).toEqual([])
      // 다음 부팅이 기다림으로 되돌린다 — 연속 실패로도 세지 않았다
      expect(delegations.requeuePreparing(now).map((d) => d.issueId)).toEqual([issueId])
    })
  })

  describe('무엇을 언제 꺼내나 (FR-24~26)', () => {
    it('자동 모델이 없으면 아무것도 꺼내지 않는다', async () => {
      enable(wsA)
      const issueId = delegate(wsA, repoA, 'a')
      model = null

      await kickAndSettle()

      expect(stageOf(issueId)).toBe('queued')
      expect(starts).toEqual([])
    })

    it('자동 꺼내기가 꺼진 workspace의 맡김은 기다린다', async () => {
      const issueId = delegate(wsA, repoA, 'a')

      await kickAndSettle()

      expect(stageOf(issueId)).toBe('queued')
    })

    it('슬롯 하나는 사람의 몫으로 남긴다 — 상한 3이면 한 번에 둘까지 돈다', async () => {
      enable(wsA)
      const ids = ['a', 'b', 'c'].map((t, i) => delegate(wsA, repoA, t, { at: T0 + i }))

      await kickAndSettle()

      expect(ids.map(stageOf)).toEqual(['started', 'started', 'queued'])
      expect(starts).toHaveLength(2)
    })

    it('사람의 턴이 슬롯을 쓰고 있으면 그만큼 덜 꺼낸다', async () => {
      enable(wsA)
      const ids = ['a', 'b'].map((t, i) => delegate(wsA, repoA, t, { at: T0 + i }))
      queue = { limit: 3, running: 1, waiting: 0 }

      await kickAndSettle()

      expect(ids.map(stageOf)).toEqual(['started', 'queued'])
    })

    it('슬롯이 비면 기다리던 것이 이어서 나간다', async () => {
      enable(wsA)
      const ids = ['a', 'b', 'c'].map((t, i) => delegate(wsA, repoA, t, { at: T0 + i }))
      await kickAndSettle()

      const first = runs.list(wsA).find((r) => r.issue?.id === ids[0])!
      finishRun(first.id, 'succeeded')
      queue = { ...queue, running: queue.running - 1 }
      await kickAndSettle()

      expect(ids.map(stageOf)).toEqual(['started', 'started', 'started'])
    })

    it('급한 이슈가 먼저 나간다', async () => {
      enable(wsA)
      queue = { limit: 2, running: 0, waiting: 0 }
      const someday = delegate(wsA, repoA, 'later', { priority: 'someday', at: T0 })
      const urgent = delegate(wsA, repoA, 'now', { priority: 'urgent', at: T0 + 1 })

      await kickAndSettle()

      expect(stageOf(urgent)).toBe('started')
      expect(stageOf(someday)).toBe('queued')
    })

    it('workspace를 번갈아 꺼낸다 — 먼저 많이 맡긴 workspace가 슬롯을 다 쓰지 않는다', async () => {
      const wsB = workspaces.create({ name: 'B' }).id
      const repoB = repos.create({ workspaceId: wsB, name: 'web', path: '/work/web' })
      enable(wsA)
      enable(wsB)
      const a1 = delegate(wsA, repoA, 'a1', { at: T0 })
      const a2 = delegate(wsA, repoA, 'a2', { at: T0 + 1 })
      const b1 = delegate(wsB, repoB, 'b1', { at: T0 + 2 })

      await kickAndSettle()

      expect([a1, a2, b1].map(stageOf)).toEqual(['started', 'queued', 'started'])
    })

    it('도는 중에 또 불려도 같은 맡김을 두 번 꺼내지 않는다', async () => {
      enable(wsA)
      const issueId = delegate(wsA, repoA, 'a')

      dispatcher.kick()
      dispatcher.kick()
      dispatcher.kick()
      await dispatcher.settled()

      expect(starts).toHaveLength(1)
      expect(ensureCalls).toEqual([issueId])
    })

    it('멈춘 뒤에는 꺼내지 않는다', async () => {
      enable(wsA)
      const issueId = delegate(wsA, repoA, 'a')
      dispatcher.stop()

      await kickAndSettle()

      expect(stageOf(issueId)).toBe('queued')
    })

    it('start가 곧바로 한 번 본다 — 부팅 때 기다리던 맡김이 나간다', async () => {
      dispatcher.stop()
      enable(wsA)
      const issueId = delegate(wsA, repoA, 'a')
      dispatcher = build()

      dispatcher.start()
      await dispatcher.settled()

      expect(stageOf(issueId)).toBe('started')
    })

    it('준비하는 사이 workspace가 지워져 맡김이 사라졌으면 손을 뗀다 — 턴을 보내지 않는다', async () => {
      repos.update(repoA.id, { setupCommand: 'sleep' })
      enable(wsA)
      delegate(wsA, repoA, 'a')
      dispatcher.kick()
      await vi.waitFor(() => expect(setups).toHaveLength(1))

      workspaces.remove(wsA)
      setups[0]!.finish({ ok: true })
      await dispatcher.settled()

      expect(starts).toEqual([])
      expect(errors).toEqual([])
    })
  })

  describe('연속 실패 (FR-31)', () => {
    async function startOne(title: string): Promise<Run> {
      const issueId = delegate(wsA, repoA, title, { at: now++ })
      await kickAndSettle()
      const run = runs.list(wsA).find((r) => r.issue?.id === issueId)!
      return run
    }
    const end = (run: Run, status: RunStatus, extra: { needsAnswer?: boolean } = {}) => {
      queue = { ...queue, running: Math.max(0, queue.running - 1) }
      dispatcher.onRunFinished(finishRun(run.id, status, extra))
    }

    beforeEach(() => { enable(wsA) })

    it(`첫 턴이 ${DELEGATION_MAX_FAILURES}번 연속 실패하면 그 workspace의 자동 꺼내기를 끈다`, async () => {
      for (let i = 0; i < DELEGATION_MAX_FAILURES - 1; i++) end(await startOne(`f${i}`), 'failed')
      expect(delegations.policy(wsA)).toMatchObject({ enabled: true, disabledReason: null })

      end(await startOne('last'), 'failed')

      expect(delegations.policy(wsA)).toMatchObject({ enabled: false, disabledReason: 'failures' })
      // 꺼진 뒤에는 꺼내지 않는다
      const waiting = delegate(wsA, repoA, 'after')
      await kickAndSettle()
      expect(stageOf(waiting)).toBe('queued')
    })

    it('성공하면(답변 필요 포함) 0으로 돌아간다', async () => {
      end(await startOne('f1'), 'failed')
      end(await startOne('f2'), 'failed')
      end(await startOne('ok'), 'succeeded', { needsAnswer: true })
      end(await startOne('f3'), 'failed')
      end(await startOne('f4'), 'failed')

      expect(delegations.policy(wsA).enabled).toBe(true)
    })

    it('취소·중단은 세지 않는다 — 사람이 멈췄거나 앱이 꺼졌다', async () => {
      end(await startOne('f1'), 'failed')
      end(await startOne('f2'), 'failed')
      end(await startOne('c'), 'canceled')
      end(await startOne('i'), 'interrupted')

      expect(delegations.policy(wsA).enabled).toBe(true)
      end(await startOne('f3'), 'failed')
      expect(delegations.policy(wsA).enabled).toBe(false)
    })

    it('한 run은 한 번만 센다 — 끝난 run의 후속 갱신(확인함·보관)으로 또 불려도', async () => {
      const run = await startOne('f1')
      end(run, 'failed')

      for (let i = 0; i < 5; i++) dispatcher.onRunFinished(runs.get(run.id))

      expect(delegations.policy(wsA).enabled).toBe(true)
    })

    it('사람이 그 대화에 이어 보낸 턴의 실패는 세지 않는다', async () => {
      const run = await startOne('ok')
      end(run, 'succeeded')
      for (let i = 0; i < DELEGATION_MAX_FAILURES; i++) {
        const next = runs.create({
          workspaceId: wsA, agentKind: 'opencode', model: null, effort: null, cwd: run.cwd, permission: 'edit',
          userPrompt: '다시', assembledPrompt: '다시', logPath: 'x', context: [], parentRunId: run.id
        })
        runs.markStarted(next.id)
        dispatcher.onRunFinished(finishRun(next.id, 'failed'))
      }

      expect(delegations.policy(wsA).enabled).toBe(true)
    })

    it('시작 전에 실패한 run도 센다 — start가 돌아오기 전에 끝났다', async () => {
      startOutcome = { status: 'failed', errorMessage: '모델을 찾을 수 없습니다' }
      for (let i = 0; i < DELEGATION_MAX_FAILURES; i++) await startOne(`f${i}`)

      expect(delegations.policy(wsA)).toMatchObject({ enabled: false, disabledReason: 'failures' })
    })

    it('worktree·준비 명령·시작의 실패(setup 막힘)도 센다', async () => {
      startOutcome = 'throw'
      for (let i = 0; i < DELEGATION_MAX_FAILURES; i++) {
        delegate(wsA, repoA, `t${i}`, { at: now++ })
        await kickAndSettle()
      }

      expect(delegations.policy(wsA)).toMatchObject({ enabled: false, disabledReason: 'failures' })
    })

    it('맡김이 아닌 run은 건드리지 않는다', () => {
      const run = runs.create({
        workspaceId: wsA, agentKind: 'claude-code', model: null, effort: null, cwd: '/work/api', permission: 'edit',
        userPrompt: 'x', assembledPrompt: 'x', logPath: 'x', context: []
      })
      runs.markStarted(run.id)

      for (let i = 0; i < 5; i++) dispatcher.onRunFinished(finishRun(run.id, 'failed'))

      expect(delegations.policy(wsA).enabled).toBe(true)
    })
  })

  it('타이머가 놓친 신호를 줍는다', async () => {
    dispatcher.stop()
    vi.useFakeTimers()
    try {
      dispatcher = build({ tickMs: 30_000 })
      dispatcher.start()
      enable(wsA)
      const issueId = delegate(wsA, repoA, 'a')
      expect(stageOf(issueId)).toBe('queued')

      vi.advanceTimersByTime(30_000)

      expect(stageOf(issueId)).toBe('preparing')
    } finally {
      vi.useRealTimers()
    }
    await dispatcher.settled()
  })
})
