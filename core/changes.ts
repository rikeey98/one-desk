import type { ItemChange, Run } from '@shared/models'
import type { IssueRepository } from './db/repositories/issue'
import type { RunRepository } from './db/repositories/run'
import type { MemoRepository } from './db/repositories/memo'
import type { AssetRepository } from './db/repositories/asset'
import type { RepoRepository } from './db/repositories/repo'
import type { WorkspaceRepository } from './db/repositories/workspace'
import type { ProposalRepository } from './db/repositories/proposal'
import type { DrawingRepository } from './db/repositories/drawing'
import type { ScheduleRepository } from './db/repositories/schedule'
import type { DelegationRepository } from './db/repositories/delegation'

/**
 * 쓰기마다 바뀜 알림을 내는 저장소 래퍼 (docs/sdlc/item-windows/ spec FR-17).
 *
 * **core가 한 번 만들어 IPC 표면과 MCP `deps`에 같이 넘긴다.** MCP 도구는 저장소를 직접 쓰므로, IPC 쪽에만
 * 알림을 붙이면 agent가 고친 것이 열려 있는 패널 창에 보이지 않는다. 읽기(`get`·`list`)와 `markSeen`은 내지
 * 않는다 — 열람 기록으로 목록을 다시 읽으면 방금 연 항목이 눈앞에서 맨 아래로 도망간다(IssueDetail 참고).
 *
 * 충돌로 끝난 `updateIfUnchanged`도 내지 않는다 — 아무것도 바뀌지 않았다.
 *
 * 이슈와 메모 래퍼가 거의 같은 것은 의도다(CLAUDE.md "의도된 중복") — 대칭으로 둔다.
 */
export type Notify = (change: ItemChange) => void

/** 지울 행의 workspace를 먼저 읽는다. 없는 id면 저장소의 remove처럼 조용히 아무것도 하지 않는다. */
function workspaceOrNull(read: () => { workspaceId: string }): string | null {
  try { return read().workspaceId } catch { return null }
}

export function notifyingIssues(repo: IssueRepository, notify: Notify): IssueRepository {
  return {
    ...repo,
    create(input) {
      const made = repo.create(input)
      notify({ workspaceId: made.workspaceId, kind: 'issue' })
      return made
    },
    update(input) {
      const updated = repo.update(input)
      notify({ workspaceId: updated.workspaceId, kind: 'issue' })
      return updated
    },
    updateIfUnchanged(input) {
      const result = repo.updateIfUnchanged(input)
      if (result.ok) notify({ workspaceId: result.issue.workspaceId, kind: 'issue' })
      return result
    },
    remove(id) {
      const ws = workspaceOrNull(() => repo.get(id))
      repo.remove(id)
      if (ws !== null) notify({ workspaceId: ws, kind: 'issue' })
    }
  }
}

/**
 * 이슈를 지우거나 제목을 바꾸면 **그 이슈가 할당된 대화의 뿌리**를 다시 알린다
 * (`docs/sdlc/conversation-issue/` spec FR-26). run 테이블에는 쓰지 않는다 — 다시 읽어 알릴 뿐이고, 다시 읽으면
 * 지운 이슈는 `issue: null`, 바꾼 제목은 새 이름이다. 이것이 없으면 지운 이슈의 링크가 헤더에 남는다.
 *
 * 제목이 든 쓰기에만 돈다 — 본문 자동 저장(600ms 디바운스)마다 run을 다시 읽을 이유가 없다.
 * `notifyingIssues`를 감싼 위에 얹는다(IPC와 MCP가 같은 감싼 저장소를 받는다).
 */
export function announcingAssignedConversations(
  repo: IssueRepository,
  runs: Pick<RunRepository, 'rootsAssignedTo' | 'get'>,
  announce: (run: Run) => void
): IssueRepository {
  const announceRoots = (rootIds: string[]) => { for (const id of rootIds) announce(runs.get(id)) }
  return {
    ...repo,
    update(input) {
      const updated = repo.update(input)
      if (input.title !== undefined) announceRoots(runs.rootsAssignedTo(input.id))
      return updated
    },
    updateIfUnchanged(input) {
      const result = repo.updateIfUnchanged(input)
      if (result.ok && input.title !== undefined) announceRoots(runs.rootsAssignedTo(input.id))
      return result
    },
    remove(id) {
      // 지우기 전에 찾는다 — 지운 뒤에도 run 행의 issue_id는 남지만(외래키가 없다), 순서를 기대지 않는다.
      const roots = runs.rootsAssignedTo(id)
      repo.remove(id)
      announceRoots(roots)
    }
  }
}

export function notifyingMemos(repo: MemoRepository, notify: Notify): MemoRepository {
  return {
    ...repo,
    create(input) {
      const made = repo.create(input)
      notify({ workspaceId: made.workspaceId, kind: 'memo' })
      return made
    },
    update(input) {
      const updated = repo.update(input)
      notify({ workspaceId: updated.workspaceId, kind: 'memo' })
      return updated
    },
    updateIfUnchanged(input) {
      const result = repo.updateIfUnchanged(input)
      if (result.ok) notify({ workspaceId: result.memo.workspaceId, kind: 'memo' })
      return result
    },
    remove(id) {
      const ws = workspaceOrNull(() => repo.get(id))
      repo.remove(id)
      if (ws !== null) notify({ workspaceId: ws, kind: 'memo' })
    }
  }
}

/**
 * repo의 그림 (`docs/sdlc/drawings/` spec FR-4). 코드 칸과 별도 창이 같은 그림을 열고 있으면 서로의 저장을 이것으로 안다 — 받는 쪽이
 * 그 그림을 다시 읽어 합친다(FR-21). 충돌로 끝난 저장은 아무것도 바꾸지 않아 알리지 않는다.
 */
export function notifyingDrawings(repo: DrawingRepository, notify: Notify): DrawingRepository {
  return {
    ...repo,
    create(input) {
      const made = repo.create(input)
      notify({ workspaceId: made.workspaceId, kind: 'drawing' })
      return made
    },
    rename(id, title) {
      const renamed = repo.rename(id, title)
      notify({ workspaceId: renamed.workspaceId, kind: 'drawing' })
      return renamed
    },
    saveScene(input) {
      const result = repo.saveScene(input)
      if (result.ok) notify({ workspaceId: result.drawing.workspaceId, kind: 'drawing' })
      return result
    },
    remove(id) {
      const ws = workspaceOrNull(() => repo.get(id))
      repo.remove(id)
      if (ws !== null) notify({ workspaceId: ws, kind: 'drawing' })
    }
  }
}

/** 앱에서 쓰는 asset만 감싼다. 스캔이 쓰는 것(upsert·prune·move)은 스캔이 끝날 때 한 번 낸다(core). */
export function notifyingAssets(repo: AssetRepository, notify: Notify): AssetRepository {
  return {
    ...repo,
    createAuthored(input) {
      const made = repo.createAuthored(input)
      notify({ workspaceId: made.workspaceId, kind: 'asset' })
      return made
    },
    updateIfUnchanged(input) {
      const result = repo.updateIfUnchanged(input)
      if (result.ok) notify({ workspaceId: result.asset.workspaceId, kind: 'asset' })
      return result
    },
    remove(id) {
      const ws = workspaceOrNull(() => repo.get(id))
      repo.remove(id)
      if (ws !== null) notify({ workspaceId: ws, kind: 'asset' })
    }
  }
}

/** repo의 이름은 패널 창의 제목이고, 지워지면 창이 그것을 말한다 (FR-4·FR-10). */
export function notifyingRepos(repo: RepoRepository, notify: Notify): RepoRepository {
  return {
    ...repo,
    create(input) {
      const made = repo.create(input)
      notify({ workspaceId: made.workspaceId, kind: 'repo' })
      return made
    },
    rename(id, name) {
      const renamed = repo.rename(id, name)
      notify({ workspaceId: renamed.workspaceId, kind: 'repo' })
      return renamed
    },
    update(id, patch) {
      const updated = repo.update(id, patch)
      notify({ workspaceId: updated.workspaceId, kind: 'repo' })
      return updated
    },
    remove(id) {
      const ws = workspaceOrNull(() => repo.get(id))
      repo.remove(id)
      if (ws !== null) notify({ workspaceId: ws, kind: 'repo' })
    }
  }
}

export function notifyingWorkspaces(repo: WorkspaceRepository, notify: Notify): WorkspaceRepository {
  return {
    ...repo,
    // 만들기도 알린다 — 홈의 준비 단계 ①이 사이드바 폼으로 만든 workspace를 홈에 남은 채 알아야 한다(docs/sdlc/home/ FR-16). repo의 create와 같다
    create(input) {
      const created = repo.create(input)
      notify({ workspaceId: created.id, kind: 'workspace' })
      return created
    },
    rename(id, name) {
      const renamed = repo.rename(id, name)
      notify({ workspaceId: id, kind: 'workspace' })
      return renamed
    },
    remove(id) {
      repo.remove(id)
      notify({ workspaceId: id, kind: 'workspace' })
    }
  }
}

/**
 * agent의 제안 (`docs/sdlc/agent-proposals/` spec FR-12). MCP `propose_issue`의 저장과 사람의 거절이 알린다 — 도크가 그 workspace의
 * 기다리는 제안을 다시 읽는다. 받기는 여기를 지나지 않는다: core가 트랜잭션이 끝난 뒤 한 번 알린다(FR-18, 되돌린 쓰기를 알리지 않게).
 */
export function notifyingProposals(repo: ProposalRepository, notify: Notify): ProposalRepository {
  return {
    ...repo,
    createIssueProposal(input) {
      const made = repo.createIssueProposal(input)
      notify({ workspaceId: made.workspaceId, kind: 'proposal' })
      return made
    },
    createTaskProposal(input) {
      const made = repo.createTaskProposal(input)
      notify({ workspaceId: made.workspaceId, kind: 'proposal' })
      return made
    },
    acceptTask(id, result) {
      const accepted = repo.acceptTask(id, result)
      notify({ workspaceId: accepted.workspaceId, kind: 'proposal' })
      return accepted
    },
    decide(id, status) {
      const decided = repo.decide(id, status)
      notify({ workspaceId: decided.workspaceId, kind: 'proposal' })
      return decided
    }
  }
}

/**
 * 정기 실행 (`docs/sdlc/scheduled-runs/` spec FR-24). 사람의 쓰기(만들기·고치기·켜고 끄기·지우기)와 스케줄러의 쓰기 중 화면이 보는 것
 * (기록 한 줄·저절로 끄기·이어 가는 대화)가 알린다. `markHandled`·`setFailures`는 늘 기록이나 끄기와 함께 오므로 따로 알리지 않는다.
 */
export function notifyingSchedules(repo: ScheduleRepository, notify: Notify): ScheduleRepository {
  const of = (scheduleId: string) => workspaceOrNull(() => repo.get(scheduleId))
  const announce = (workspaceId: string | null) => {
    if (workspaceId !== null) notify({ workspaceId, kind: 'schedule' })
  }
  return {
    ...repo,
    create(input, now) {
      const made = repo.create(input, now)
      announce(made.workspaceId)
      return made
    },
    update(id, input, now) {
      const updated = repo.update(id, input, now)
      announce(updated.workspaceId)
      return updated
    },
    setEnabled(id, enabled, now) {
      const changed = repo.setEnabled(id, enabled, now)
      announce(changed.workspaceId)
      return changed
    },
    remove(id) {
      const workspaceId = of(id)
      repo.remove(id)
      announce(workspaceId)
    },
    setConversation(id, rootRunId) {
      repo.setConversation(id, rootRunId)
      announce(of(id))
    },
    disable(id, reason) {
      repo.disable(id, reason)
      announce(of(id))
    },
    disableMissingRepo(workspaceId) {
      const ids = repo.disableMissingRepo(workspaceId)
      if (ids.length > 0) announce(workspaceId)
      return ids
    },
    recordFire(fire) {
      const recorded = repo.recordFire(fire)
      announce(of(fire.scheduleId))
      return recorded
    }
  }
}

/**
 * 맡긴 이슈 (`docs/sdlc/delegated-issues/` spec FR-7). 맡김의 단계·정책이 바뀌면 알린다 — 이슈 상세의 띠, 목록 줄의 표식, 홈의 맡긴 일,
 * 인박스 카드의 띠가 다시 읽는다. `markJudged`·`setWorktree`는 늘 단계 쓰기와 함께 오므로 따로 알리지 않는다.
 */
export function notifyingDelegations(repo: DelegationRepository, notify: Notify): DelegationRepository {
  const announce = (workspaceId: string | null | undefined) => {
    if (workspaceId) notify({ workspaceId, kind: 'delegation' })
  }
  return {
    ...repo,
    create(input, now) {
      const made = repo.create(input, now)
      announce(made.workspaceId)
      return made
    },
    setStage(id, patch, now) {
      const changed = repo.setStage(id, patch, now)
      announce(changed.workspaceId)
      return changed
    },
    remove(id) {
      const workspaceId = repo.get(id)?.workspaceId
      repo.remove(id)
      announce(workspaceId)
    },
    requeuePreparing(now) {
      const moved = repo.requeuePreparing(now)
      for (const workspaceId of new Set(moved.map((d) => d.workspaceId))) announce(workspaceId)
      return moved
    },
    setPolicy(workspaceId, input, now) {
      const saved = repo.setPolicy(workspaceId, input, now)
      announce(workspaceId)
      return saved
    },
    recordResult(workspaceId, result, now) {
      const out = repo.recordResult(workspaceId, result, now)
      // 횟수만 바뀐 것은 화면에 없다 — 저절로 꺼진 것만 알린다
      if (out.disabled) announce(workspaceId)
      return out
    }
  }
}
