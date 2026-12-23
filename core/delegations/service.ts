import type { Database } from '../db/open'
import type { DelegationRepository } from '../db/repositories/delegation'
import type { WorktreeRepository } from '../db/repositories/worktree'
import type { IssueRepository } from '../db/repositories/issue'
import type { RepoRepository } from '../db/repositories/repo'
import type { RunRepository } from '../db/repositories/run'
import type { WorktreeService } from '../worktrees/service'
import type { ProcessEnvSpec } from '../wsl/env'
import { checkEligible } from './eligibility'
import { phaseOf } from '@shared/delegation'
import { representativeTurn } from '@shared/inbox'
import type {
  Delegation, DelegationView, EndDelegationInput, EndDelegationResult, Issue, ItemChange, Repo, Run, Worktree, WorktreeChanges
} from '@shared/models'

export const NOT_DELEGATED = '맡긴 이슈가 아닙니다'
export const STILL_PREPARING = '준비 중입니다. 잠시 뒤에 다시 해 주세요'
export const STOP_TURN_FIRST = '도는 턴을 먼저 멈추세요'
export const ALREADY_ENDING = '이미 닫는 중입니다'

/** 기다리는 맡김이 꺼내지지 않는 까닭 — 띠와 홈이 같은 글을 보인다 (FR-41) */
export const IDLE_NO_MODEL = '자동 모델이 정해지지 않았습니다'
export const IDLE_LIMIT_ONE = '동시 실행 상한이 1이라 자동으로 돌지 않습니다'
export const IDLE_DISABLED = '자동 꺼내기가 꺼져 있습니다'
export const IDLE_FAILURES = '연속 실패로 자동 꺼내기가 꺼졌습니다'

/** 닫기·거두기가 끝난 뒤 core가 낼 것 — 뿌리의 run 갱신과 인박스 수 */
export interface EndedDelegation {
  workspaceId: string
  issueId: string
  /** 끝낸 대화의 뿌리 id. 시작한 적 없는 맡김이면 null */
  conversationId: string | null
}

export interface DelegationServiceDeps {
  db: Database
  /**
   * **전부 감싸지 않은 저장소다** (`docs/sdlc/delegated-issues/` spec FR-23) — 닫기의 트랜잭션 안에서 감싼 저장소가 알리면 되돌린
   * 쓰기를 화면이 다시 읽고, 이슈의 가드(`guardDelegated`)가 씌워진 저장소면 닫기 자신의 `done`이 막힌다. 알림은 서비스가 쓰기가
   * 끝난 뒤 `notify`로 한 번 낸다(제안 서비스와 같은 규칙).
   */
  delegations: DelegationRepository
  worktrees: WorktreeRepository
  issues: Pick<IssueRepository, 'get' | 'update'>
  repos: Pick<RepoRepository, 'get' | 'list'>
  runs: Pick<RunRepository, 'conversationsOf' | 'activeTurnIds' | 'close'>
  git: Pick<WorktreeService, 'isGit' | 'headOf' | 'changes' | 'commitAll' | 'remove'>
  envOfRepo(repo: Repo): ProcessEnvSpec
  /** 그 대화의 프로세스를 내리고 **끝난 뒤에** 풀린다 — `manager.retireAndWait` (FR-20) */
  retireAndWait(conversationId: string): Promise<void>
  /** 자동 모델이 정해졌는가 · 동시 실행 상한 — 기다리는 맡김이 꺼내지지 않는 까닭을 말하는 데 쓴다 (FR-41) */
  hasModel(): boolean
  queueLimit(): number
  notify(change: ItemChange): void
  onEnded(ended: EndedDelegation): void
  now(): number
  platform: NodeJS.Platform
}

/** 커밋 메시지 (FR-18) — 이슈 제목 + 어느 맡김의 것인지. 작성자는 사용자의 git 설정이다 */
export function commitMessageOf(issue: Pick<Issue, 'id' | 'title'>): string {
  return `${issue.title} (one-desk ${issue.id.slice(0, 8)})`
}

/**
 * 맡기기 · 닫기 · 거두기 · 다시 시도와 화면이 보는 목록 (`docs/sdlc/delegated-issues/` spec FR-23·FR-35).
 *
 * 꺼내서 돌리는 것은 디스패처의 일이고 이 서비스는 사람이 누른 것만 한다. **부른 뒤 디스패처를 깨우는 것은 core의 배선이다.**
 */
export function createDelegationService(deps: DelegationServiceDeps) {
  /** 닫는 중인 이슈 — 닫기는 여러 번 await하므로 두 번 누르면 같은 worktree를 둘이 지운다 */
  const ending = new Set<string>()

  function liveWorktree(d: Delegation): Worktree | null {
    if (d.worktreeId === null) return null
    const found = deps.worktrees.get(d.worktreeId)
    return found && found.removedAt === null ? found : null
  }

  /**
   * 기다리는데 꺼내지지 않는 까닭 — 디스패처가 보는 조건과 같은 순서다(모델 → 자리 → 정책). 슬롯을 기다릴 뿐이면 null.
   * 상한이 2 이상이면 자리는 언젠가 난다 — 까닭이 아니다.
   */
  function idleOf(d: Delegation): DelegationView['idle'] {
    if (d.stage !== 'queued') return null
    if (!deps.hasModel()) return { scope: 'app', reason: IDLE_NO_MODEL }
    if (deps.queueLimit() <= 1) return { scope: 'app', reason: IDLE_LIMIT_ONE }
    const policy = deps.delegations.policy(d.workspaceId)
    if (policy.enabled) return null
    return { scope: 'workspace', reason: policy.disabledReason === 'failures' ? IDLE_FAILURES : IDLE_DISABLED }
  }

  /** 그 대화의 턴(오래된 순)에서 화면의 단계와 막힌 까닭을 낸다 */
  function viewOf(d: Delegation, turns: readonly Run[]): DelegationView {
    const latestFirst = [...turns].reverse()
    const phase = phaseOf(d.stage, latestFirst)
    const worktree = liveWorktree(d)
    let blocked: DelegationView['blocked'] = null
    if (phase === 'blocked') {
      if (d.stage === 'blocked') {
        blocked = { kind: d.blockedKind ?? 'setup', message: d.message ?? '' }
      } else {
        const turn = representativeTurn(latestFirst)
        const message = !turn ? '대화를 찾을 수 없습니다'
          : turn.status === 'interrupted' ? '앱이 꺼져 중단됐습니다'
          : turn.errorMessage ?? '턴이 실패했습니다'
        blocked = { kind: 'run', message }
      }
    }
    return {
      issueId: d.issueId,
      workspaceId: d.workspaceId,
      phase,
      conversationId: d.stage === 'started' ? d.conversationId : null,
      worktree: worktree ? { path: worktree.path, branch: worktree.branch, repoId: worktree.repoId } : null,
      blocked,
      idle: idleOf(d),
      createdAt: d.createdAt
    }
  }

  function viewsOf(rows: readonly Delegation[]): DelegationView[] {
    const roots = rows.flatMap((d) => (d.stage === 'started' && d.conversationId ? [d.conversationId] : []))
    const turnsOf = deps.runs.conversationsOf(roots)
    return rows.map((d) => viewOf(d, d.conversationId ? turnsOf.get(d.conversationId) ?? [] : []))
  }

  function required(issueId: string): Delegation {
    const found = deps.delegations.ofIssue(issueId)
    if (!found) throw new Error(NOT_DELEGATED)
    return found
  }

  const changed = (workspaceId: string, ...kinds: ItemChange['kind'][]): void => {
    for (const kind of kinds) deps.notify({ workspaceId, kind })
  }

  return {
    /** workspace의 맡김(맡긴 순). null이면 전부 — 홈과 인박스가 쓴다 */
    list(workspaceId: string | null): DelegationView[] {
      return viewsOf(deps.delegations.list(workspaceId))
    },

    ofIssue(issueId: string): DelegationView | null {
      const found = deps.delegations.ofIssue(issueId)
      return found ? viewsOf([found])[0]! : null
    },

    /** 맡긴다 (FR-6). 맡길 수 없으면 까닭을 던진다 — 화면은 미리 막지 않고 이 까닭을 보인다 */
    async create(issueId: string): Promise<DelegationView> {
      const issue = deps.issues.get(issueId)
      const eligible = await checkEligible(issue, deps.repos.list(issue.workspaceId), deps.git, deps.platform)
      if (!eligible.ok) throw new Error(eligible.reason)
      const created = deps.delegations.create({ workspaceId: issue.workspaceId, issueId }, deps.now())
      changed(issue.workspaceId, 'delegation')
      return viewOf(created, [])
    },

    /**
     * 막힌 맡김을 기다림으로 되돌린다 (FR-3). **시작하기 전에 막힌 것만이다** — 시작한 뒤의 실패는 그 대화의 `다시 보내기`다
     * (한 맡김은 한 번만 시작한다, FR-29).
     */
    retry(issueId: string): DelegationView {
      const found = required(issueId)
      if (found.stage !== 'blocked') throw new Error('다시 시도할 수 있는 맡김이 아닙니다')
      const queued = deps.delegations.setStage(found.id, { stage: 'queued' }, deps.now())
      changed(found.workspaceId, 'delegation')
      return viewOf(queued, [])
    },

    /** base 대비 worktree의 변경. worktree가 없거나 폴더가 사라졌으면 null */
    async changes(issueId: string): Promise<WorktreeChanges | null> {
      const worktree = liveWorktree(required(issueId))
      if (!worktree) return null
      return deps.git.changes(worktree, deps.envOfRepo(deps.repos.get(worktree.repoId)))
    },

    /** 그 맡김의 살아 있는 worktree — 편집기로 여는 길이 쓴다(렌더러는 이슈 id만 넘긴다) */
    worktreeOf(issueId: string): Worktree | null {
      return liveWorktree(required(issueId))
    },

    /**
     * 닫기(`complete`)와 거두기 — 한 흐름이다 (FR-23). 순서가 곧 규칙이다:
     * 프로세스를 내리고 **끝난 뒤에** → 변경을 세고(커밋 안 한 것이 있으면 한 번 되묻는다) → worktree를 치우고 → 기록을 한
     * 트랜잭션으로 쓴다. 프로세스가 폴더를 쥔 채 지우면 Windows는 실패하면서도 내용을 지운다(spec 0-1).
     */
    async end(issueId: string, input: EndDelegationInput): Promise<EndDelegationResult> {
      const found = required(issueId)
      if (found.stage === 'preparing') throw new Error(STILL_PREPARING)
      if (ending.has(issueId)) throw new Error(ALREADY_ENDING)
      ending.add(issueId)
      try {
        const issue = deps.issues.get(issueId)
        const worktree = liveWorktree(found)
        const conversationId = found.stage === 'started' ? found.conversationId : null
        const assertIdle = () => {
          if (conversationId !== null && deps.runs.activeTurnIds(conversationId).length > 0) throw new Error(STOP_TURN_FIRST)
        }

        assertIdle()
        if (conversationId !== null) {
          await deps.retireAndWait(conversationId)
          // 기다리는 사이 사람이 그 대화에 턴을 보냈을 수 있다 — 그 턴이 새 프로세스를 그 폴더에 띄운다
          assertIdle()
        }

        let leftover: string | null = null
        if (worktree) {
          const repo = deps.repos.get(worktree.repoId)
          const env = deps.envOfRepo(repo)
          const counted = await deps.git.changes(worktree, env)
          if (counted?.dirty) {
            // 던지지 않는다 — IPC는 오류의 종류를 잃는다. 아무것도 쓰지 않았다
            if (input.changes === undefined) return { ok: false, reason: 'dirty', changes: counted }
            if (input.changes === 'commit') await deps.git.commitAll(worktree, env, commitMessageOf(issue))
          }
          // 등록이 남으면 던진다 — 그때 맡김은 그대로 남는다
          leftover = (await deps.git.remove(repo, worktree)).leftover
        }

        deps.db.transaction(() => {
          const now = deps.now()
          if (worktree) deps.worktrees.markRemoved(worktree.id, now)
          deps.delegations.remove(found.id)
          // 파생 필드(closedAt)는 저장소가 정한다. 이미 완료면 다시 찍지 않는다 — "언제 완료했나"가 거짓이 된다
          if (input.complete && issue.status !== 'done') deps.issues.update({ id: issueId, status: 'done' })
          // 그 대화의 작업 디렉토리가 사라졌다 — 끝낸다(확인을 겸한다)
          if (conversationId !== null) deps.runs.close(conversationId)
        })

        changed(found.workspaceId, 'delegation', ...(input.complete ? ['issue' as const] : []), ...(worktree ? ['repo' as const] : []))
        deps.onEnded({ workspaceId: found.workspaceId, issueId, conversationId })
        return { ok: true, leftover }
      } finally {
        ending.delete(issueId)
      }
    }
  }
}

export type DelegationService = ReturnType<typeof createDelegationService>
