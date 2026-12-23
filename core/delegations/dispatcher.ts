import type { DelegationRepository } from '../db/repositories/delegation'
import type { IssueRepository } from '../db/repositories/issue'
import type { RepoRepository } from '../db/repositories/repo'
import type { RunRepository } from '../db/repositories/run'
import type { WorktreeService } from '../worktrees/service'
import type { SetupHandle } from '../worktrees/setup'
import type { InternalRunOptions } from '../execution'
import type { ErrorSink } from '../errors'
import type { Delegation, DelegationModel, Issue, QueueSnapshot, Run, StartRunInput, Worktree } from '@shared/models'
import { checkEligible } from './eligibility'
import { hasRoom } from './room'
import { pickNext } from './order'
import { delegationPrompt } from './prompt'

/**
 * 맡긴 이슈를 꺼내 돌리는 코드 (`docs/sdlc/delegated-issues/` spec FR-24~31). 사람의 실행과 **같은 길**(`execution.start`)로 보낸다 —
 * 큐 상한 · 권한 · MCP 경계가 그대로다. agent가 아니라 평범한 코드다: 무엇을 꺼낼지는 순수 함수 둘(`hasRoom`·`pickNext`)이 정한다.
 */

/** 사람 없이 매달린 턴이 슬롯을 영영 쥐지 않게 (FR-27 — 정기 실행과 같은 60분) */
export const DELEGATION_TIMEOUT_MS = 60 * 60_000
/** 놓친 신호의 안전망 (FR-24) */
export const DISPATCH_TICK_MS = 30_000
/** 기록에 남기는 오류 글의 상한 */
const MESSAGE_MAX = 2_000

export interface DispatcherOptions {
  /** 알림을 내는 감싼 저장소 — 디스패처가 쓰는 단계도 화면에 닿아야 한다 */
  delegations: DelegationRepository
  /** 가드와 알림이 씌워진 저장소 — `doing`으로 바꾸는 쓰기가 화면에 닿는다 */
  issues: Pick<IssueRepository, 'get' | 'update'>
  repos: Pick<RepoRepository, 'list'>
  runs: Pick<RunRepository, 'get' | 'activeTurnIds'>
  git: Pick<WorktreeService, 'ensure' | 'isGit' | 'headOf'>
  /** 준비 명령을 띄운다 — 환경을 만드는 것은 core의 배선이다(`setupEnv`). 테스트는 가짜를 넣는다 */
  runSetup(command: string, target: { repoPath: string; worktreePath: string; issueId: string }): SetupHandle
  execution: { start(input: StartRunInput, internal?: InternalRunOptions): Promise<Run> }
  queue: { snapshot(): QueueSnapshot }
  /** 자동 모델 (FR-32). null이면 아무것도 꺼내지 않는다 */
  model(): DelegationModel | null
  now(): number
  platform: NodeJS.Platform
  tickMs?: number
  onError: ErrorSink
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, MESSAGE_MAX)

export function createDispatcher(opts: DispatcherOptions) {
  const tickMs = opts.tickMs ?? DISPATCH_TICK_MS
  let timer: ReturnType<typeof setInterval> | null = null
  let stopped = true
  let kicking = false
  let again = false
  /** 떠 있는 준비 명령 — 앱을 끌 때 동기로 끝낸다 */
  const setups = new Set<SetupHandle>()
  /** 떼어 놓은 준비들 — `settled()`가 기다린다 */
  const preparing = new Set<Promise<void>>()

  /** 지금 자동으로 도는 것 — 준비 중 + 도는 턴이 있는 시작한 맡김 (FR-26의 1) */
  function busyByWorkspace(all: readonly Delegation[]): Map<string, number> {
    const busy = new Map<string, number>()
    for (const d of all) {
      const active = d.stage === 'preparing'
        || (d.stage === 'started' && d.conversationId !== null && opts.runs.activeTurnIds(d.conversationId).length > 0)
      if (active) busy.set(d.workspaceId, (busy.get(d.workspaceId) ?? 0) + 1)
    }
    return busy
  }

  /** 막힘으로 적는다. 장비의 고장(`setup`)이면 연속 실패로 센다 — 맡길 수 없게 된 것은 고장이 아니다 (FR-31) */
  function block(d: Delegation, kind: 'ineligible' | 'setup', message: string): void {
    opts.delegations.setStage(d.id, { stage: 'blocked', blockedKind: kind, message: message.slice(0, 4_000) }, opts.now())
    if (kind === 'setup') opts.delegations.recordResult(d.workspaceId, 'failed', opts.now())
  }

  /** 아직 이 준비의 몫인가 — 기다리는 사이 앱이 꺼지는 중이거나 맡김이 사라졌으면(workspace 삭제) 손을 뗀다 */
  function stillMine(d: Delegation): boolean {
    return !stopped && opts.delegations.get(d.id)?.stage === 'preparing'
  }

  /**
   * 한 건의 처리 (FR-27) — 순서가 곧 규칙이다. `preparing`은 `kick`이 이미 찍었다.
   * **`kick`을 붙잡지 않는다** — 준비 명령은 몇 분이 걸리고 그동안 다른 workspace의 맡김이 기다리면 안 된다.
   */
  async function prepare(d: Delegation, model: DelegationModel): Promise<void> {
    // 2. 맡긴 뒤 이슈가 바뀌었을 수 있다 — 맡길 때와 같은 판정이다
    let issue: Issue
    try {
      issue = opts.issues.get(d.issueId)
    } catch {
      return
    }
    const eligible = await checkEligible(issue, opts.repos.list(d.workspaceId), opts.git, opts.platform)
    if (!stillMine(d)) return
    if (!eligible.ok) return block(d, 'ineligible', eligible.reason)
    const repo = eligible.repo

    // 3. worktree — 멱등이라 지난 실행이 반쯤 만든 것 위에서 다시 돌아도 된다
    let worktree: Worktree
    try {
      worktree = await opts.git.ensure(repo, d.issueId)
    } catch (err) {
      if (stillMine(d)) block(d, 'setup', messageOf(err))
      return
    }
    if (!stillMine(d)) return
    opts.delegations.setWorktree(d.id, worktree.id, opts.now())

    // 4. 준비 명령 — 맡김마다 한 번 (FR-16)
    if (repo.setupCommand !== null) {
      const handle = opts.runSetup(repo.setupCommand, { repoPath: repo.path, worktreePath: worktree.path, issueId: d.issueId })
      setups.add(handle)
      const result = await handle.result.finally(() => { setups.delete(handle) })
      // 앱을 끄느라 끊은 명령은 실패가 아니다 — 다음 부팅이 기다림으로 되돌린다
      if (!stillMine(d)) return
      if (!result.ok) return block(d, 'setup', [`준비 명령이 실패했습니다: ${result.reason}`, result.tail].filter(Boolean).join('\n'))
    }

    await launch(d, issue, worktree, model)
  }

  /** 5~8. 이슈를 진행 중으로 바꾸고 첫 턴을 보낸다 */
  async function launch(d: Delegation, issue: Issue, worktree: Worktree, model: DelegationModel): Promise<void> {
    const { permission } = opts.delegations.policy(d.workspaceId)
    let run: Run
    try {
      if (issue.status !== 'doing') opts.issues.update({ id: issue.id, status: 'doing' })
      run = await opts.execution.start({
        workspaceId: d.workspaceId,
        agentKind: model.agentKind,
        model: model.model,
        effort: model.effort,
        cwd: worktree.path,
        permission,
        userPrompt: delegationPrompt({ branch: worktree.branch, permission }),
        context: [{ type: 'issue', id: issue.id }],
        issueId: issue.id,
        timeoutMs: DELEGATION_TIMEOUT_MS
      }, { fromDelegation: true })
    } catch (err) {
      // 실행 파일이 없다 · 모델 이름이 틀렸다 — 장비의 고장이다
      if (opts.delegations.get(d.id)?.stage === 'preparing') block(d, 'setup', messageOf(err))
      return
    }
    // 7. 대화를 적는다. 여기서부터 이 맡김은 디스패처의 손을 떠난다 (FR-29)
    opts.delegations.setStage(d.id, { stage: 'started', conversationId: run.rootRunId ?? run.id }, opts.now())
    // 시작 전에 실패한 run은 start가 돌아오기 전에 끝난다 — 그때의 onRunFinished는 이 맡김을 못 찾았다
    const latest = opts.runs.get(run.id)
    if (latest.endedAt !== null) onRunFinished(latest)
  }

  /** 꺼낼 수 있는 만큼 꺼낸다 */
  function drain(): void {
    for (;;) {
      if (stopped) return
      const model = opts.model()
      if (model === null) return
      const all = opts.delegations.list(null)
      if (!hasRoom(opts.queue.snapshot(), all.filter((d) => d.stage === 'preparing').length)) return
      const enabled = new Set(opts.delegations.enabledWorkspaceIds())
      const candidates = all.flatMap((d) => {
        if (d.stage !== 'queued' || !enabled.has(d.workspaceId)) return []
        try {
          return [{ ...d, priority: opts.issues.get(d.issueId).priority }]
        } catch {
          // 이슈가 사라졌다 — cascade가 이 행도 곧 지운다
          return []
        }
      })
      const next = pickNext(candidates, busyByWorkspace(all))
      if (next === null) return

      // 1. 꺼냈다고 먼저 쓴다 — 이 수가 `hasRoom`의 자리를 차지한다
      const taken = opts.delegations.setStage(next.id, { stage: 'preparing' }, opts.now())
      const work: Promise<void> = prepare(taken, model)
        .catch((err: unknown) => {
          opts.onError(`맡긴 이슈를 시작하지 못했습니다 (${taken.issueId})`, err)
          try {
            if (opts.delegations.get(taken.id)?.stage === 'preparing') block(taken, 'setup', messageOf(err))
          } catch (inner) {
            opts.onError('맡김의 막힘을 적지 못했습니다', inner)
          }
        })
        .finally(() => {
          preparing.delete(work)
          // 준비가 끝났다 — 자리가 났을 수 있다
          kick()
        })
      preparing.add(work)
    }
  }

  /** 재진입하지 않는다 — 도는 중에 또 불리면 끝난 뒤 한 번 더 돈다 (FR-24) */
  function kick(): void {
    if (stopped) return
    if (kicking) { again = true; return }
    kicking = true
    try {
      do {
        again = false
        drain()
      } while (again && !stopped)
    } catch (err) {
      opts.onError('맡긴 이슈를 꺼내지 못했습니다', err)
    } finally {
      kicking = false
    }
  }

  /**
   * 끝난 run마다 core가 부른다 (FR-31). 맡김의 **첫 턴**이면 연속 실패를 판정한다 — failed는 +1, succeeded(답변 필요 포함)는 0,
   * 취소 · 중단은 그대로. **한 맡김은 한 번만 센다**(`markJudged`) — core는 확인함 · 보관 같은 후속 갱신에도 끝난 run으로 부른다.
   * 사람이 그 대화에 이어 보낸 턴은 세지 않는다.
   */
  function onRunFinished(run: Run): void {
    if (run.endedAt === null) return
    if (run.status !== 'failed' && run.status !== 'succeeded') return
    if ((run.rootRunId ?? run.id) !== run.id) return
    const d = opts.delegations.ofConversation(run.id)
    if (!d) return
    if (!opts.delegations.markJudged(d.id, opts.now())) return
    opts.delegations.recordResult(d.workspaceId, run.status === 'failed' ? 'failed' : 'ok', opts.now())
  }

  return {
    /** 타이머를 걸고 곧바로 한 번 본다 */
    start(): void {
      stopped = false
      timer = setInterval(kick, tickMs)
      timer.unref?.()
      kick()
    },

    /**
     * 종료 때 맨 먼저 (FR-30) — 새로 꺼내지 않고, 떠 있는 준비 명령을 **돌아오기 전에** 트리째 끝낸다. 준비 중이던 맡김은
     * `preparing`으로 남고 다음 부팅이 기다림으로 되돌린다.
     */
    stop(): void {
      stopped = true
      if (timer) clearInterval(timer)
      timer = null
      for (const handle of setups) handle.killSync()
    },

    kick,
    onRunFinished,

    /** 떼어 놓은 준비가 전부 끝날 때까지 — 테스트가 쓴다 */
    async settled(): Promise<void> {
      while (preparing.size > 0) await Promise.allSettled([...preparing])
    }
  }
}

export type Dispatcher = ReturnType<typeof createDispatcher>
