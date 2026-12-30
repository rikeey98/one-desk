import type { Database } from '../db/open'
import type { DelegationRepository } from '../db/repositories/delegation'
import type { IssueRepository } from '../db/repositories/issue'
import type { ProposalRepository } from '../db/repositories/proposal'
import type { RepoRepository } from '../db/repositories/repo'
import type { WorkspaceRepository } from '../db/repositories/workspace'
import type { WorktreeRepository } from '../db/repositories/worktree'
import { checkEligible, repoReasonOf, staticReasonOf, type EligibilityProbe } from '../delegations/eligibility'
import { IDLE_LIMIT_ONE, IDLE_NO_MODEL } from '../delegations/service'
import type { DispatchTargets, HandInput, HandResult, Issue, ItemChange, Repo } from '@shared/models'

export interface TaskServiceDeps {
  db: Database
  /**
   * **전부 감싸지 않은 저장소다** (`docs/sdlc/home-dispatch/dispatch-plan.md` §1, agent-proposals FR-18과 같은 규칙) — 트랜잭션 안에서
   * 감싼 저장소가 알리면 되돌린 쓰기를 화면이 다시 읽는다. 알림은 쓰기가 끝난 뒤 한 번씩 낸다.
   */
  issues: Pick<IssueRepository, 'get' | 'create' | 'update'>
  repos: Pick<RepoRepository, 'get' | 'list'>
  workspaces: Pick<WorkspaceRepository, 'list'>
  delegations: Pick<DelegationRepository, 'create' | 'ofIssue' | 'policy' | 'setPolicy'>
  proposals: Pick<ProposalRepository, 'get' | 'acceptTask'>
  worktrees: Pick<WorktreeRepository, 'lastOpenedByRepo'>
  git: EligibilityProbe
  hasModel(): boolean
  queueLimit(): number
  notify(change: ItemChange): void
  now(): number
  platform: NodeJS.Platform
}

export const NEEDS_POLICY = '이 워크스페이스의 자동 실행이 꺼져 있습니다'

function titleOf(raw: string): string {
  const title = raw.trim()
  if (title === '') throw new Error('제목이 비었습니다')
  if (title.includes('\n')) throw new Error('제목은 한 줄이어야 합니다')
  if (title.length > 200) throw new Error('제목은 200자를 넘을 수 없습니다')
  return title
}

/**
 * 할 일을 이슈로 만들어 맡긴다 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-19·20). agent의 제안을 받는 길과 repo를 미리 골라 보내는 길이
 * 이 함수 하나를 쓴다 — 두 길이면 한쪽에서 되던 일이 다른 쪽에서 다른 까닭으로 막힌다.
 */
export function createTaskService(deps: TaskServiceDeps) {
  /** 맡겨도 기다리기만 할 까닭 가운데 앱 전체에 걸린 것 — 디스패처가 보는 순서와 같다 */
  function appBlock(): DispatchTargets['blocked'] {
    if (!deps.hasModel()) return 'model'
    return deps.queueLimit() <= 1 ? 'limit' : null
  }

  /** 맡길 이슈와 그 repo. 기존 이슈는 비어 있는 칸만 채운다 — 사람이 적은 글을 agent의 글로 덮지 않는다 */
  function planOf(input: HandInput): { repo: Repo; existing: Issue | null; body: string } {
    const body = input.body.trim() || titleOf(input.title)
    if (input.existingIssueId === null) return { repo: deps.repos.get(input.repoId), existing: null, body }
    const existing = deps.issues.get(input.existingIssueId)
    if (existing.status === 'done') throw new Error('이미 완료한 이슈입니다')
    if (deps.delegations.ofIssue(existing.id)) throw new Error('이미 맡긴 이슈입니다')
    if (existing.repoIds.length > 1) throw new Error(`repo 태그가 ${existing.repoIds.length}개인 이슈입니다 — 새 이슈로 만들어 주세요`)
    const repo = deps.repos.get(existing.repoIds[0] ?? input.repoId)
    if (repo.id !== input.repoId) throw new Error(`이 이슈의 repo는 ${repo.name}입니다`)
    if (repo.workspaceId !== existing.workspaceId) throw new Error('이슈와 다른 워크스페이스의 repo입니다')
    return { repo, existing, body: existing.body.trim() === '' ? body : existing.body }
  }

  return {
    /**
     * 순서가 곧 규칙이다: 맡길 수 있는지 먼저 묻고(git을 기다린다, 아무것도 쓰지 않는다) → 한 트랜잭션에서 이슈를 **다시 읽고** 이슈 · 자동 실행 ·
     * 맡김 · 제안을 쓴다 → 알린다. 기다리는 사이 사람이 고친 본문 · 완료 · repo를 옛 값으로 덮지 않고, 다른 누름이 먼저 받았으면
     * (`acceptTask`가 던진다) 트랜잭션이 통째로 되돌아간다.
     */
    async hand(input: HandInput, proposalId: string | null): Promise<HandResult> {
      const title = titleOf(input.title)
      const { repo, body } = planOf(input)
      if (input.delegate) {
        const eligible = await checkEligible({ status: 'open', body, repoIds: [repo.id] }, [repo], deps.git, deps.platform)
        if (!eligible.ok) throw new Error(eligible.reason)
        const blocked = appBlock()
        if (blocked) throw new Error(blocked === 'model' ? IDLE_NO_MODEL : IDLE_LIMIT_ONE)
      }

      const { issue, homeId } = deps.db.transaction(() => {
        const now = deps.now()
        const proposal = proposalId === null ? null : deps.proposals.get(proposalId)
        // repo는 git에 물은 그대로다 — planOf는 이슈의 repo가 입력과 다르면 던진다
        const { existing, body } = planOf(input)

        const issue = existing === null
          ? deps.issues.create({ workspaceId: repo.workspaceId, title, body, repoIds: [repo.id] })
          // 채울 칸이 없으면 쓰지 않는다 — 열려 있는 이슈 상세의 다음 저장이 충돌한다
          : body === existing.body && existing.repoIds.length === 1 ? existing
            : deps.issues.update({ id: existing.id, body, repoIds: [repo.id] })
        if (input.delegate) {
          const policy = deps.delegations.policy(repo.workspaceId)
          if (!policy.enabled) {
            if (!input.enableWorkspace) throw new Error(NEEDS_POLICY)
            // 권한은 사람이 설정에서 정한 그대로다
            deps.delegations.setPolicy(repo.workspaceId, { enabled: true, permission: policy.permission }, now)
          }
          deps.delegations.create({ workspaceId: repo.workspaceId, issueId: issue.id }, now)
        }
        if (proposal) deps.proposals.acceptTask(proposal.id, { issueId: issue.id, delegated: input.delegate })
        return { issue, homeId: proposal?.workspaceId ?? null }
      })

      deps.notify({ workspaceId: repo.workspaceId, kind: 'issue' })
      if (input.delegate) deps.notify({ workspaceId: repo.workspaceId, kind: 'delegation' })
      if (homeId !== null) deps.notify({ workspaceId: homeId, kind: 'proposal' })
      return { issueId: issue.id, workspaceId: repo.workspaceId, delegated: input.delegate }
    },

    /** 맡길 수 있는 곳 전부 (§0의 11) — 값만 봐도 아는 까닭까지 싣는다. git은 고른 repo만 묻는다(`repoReason`) */
    targets(): DispatchTargets {
      const last = deps.worktrees.lastOpenedByRepo()
      return {
        blocked: appBlock(),
        repos: deps.workspaces.list().flatMap((w) => {
          const policy = deps.delegations.policy(w.id)
          const auto = policy.enabled ? 'on' as const : policy.disabledReason === 'failures' ? 'stopped' as const : 'off' as const
          return deps.repos.list(w.id).map((r) => ({
            repoId: r.id, name: r.name, workspaceId: w.id, workspaceName: w.name, auto,
            reason: staticReasonOf(r, deps.platform), lastDelegatedAt: last.get(r.id) ?? null
          }))
        })
      }
    },

    repoReason: (repoId: string): Promise<string | null> => repoReasonOf(deps.repos.get(repoId), deps.git, deps.platform)
  }
}

export type TaskService = ReturnType<typeof createTaskService>
