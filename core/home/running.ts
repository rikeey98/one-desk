import { conversationTitle } from '@shared/conversationTitle'
import { repoOfCwd } from '@shared/repoPath'
import type { HomeRunning, HomeSetup, Repo, Run, Workspace } from '@shared/models'
import { groupTurns } from '../period/conversations'
import type { LiveSnapshot } from './live'

/**
 * 워크스페이스를 넘어 읽는 두 가지 — 지금 돌고 있는 것(에이전트 현황 패널)과 준비 단계(홈). `reports`와 같은 규칙으로 MCP `deps`에는
 * 넘기지 않는다 — agent는 토큰의 워크스페이스만 본다(전체 설계 §8). 저장소를 직접 받지 않는다: 테스트가 평범한 배열로 세운다.
 */
export interface RunningSources {
  workspaces(): Workspace[]
  /**
   * 홈 대화의 숨은 workspace. `workspaces()`에 없으므로 따로 받는다 — 실행 슬롯이 그 턴도 센다. **필수다** — 선택이면 core의 한 줄을
   * 빠뜨려도 조용히 컴파일되고, 슬롯은 찼다는데 도는 것이 없다고 보인다.
   */
  home(): Workspace | null
  repos(workspaceId: string): Repo[]
  /** 최신순(`runs.list`) */
  runs(workspaceId: string): Run[]
  /** 돌고 있는 턴의 메모리 스냅샷(`live.ts`) — 앱을 다시 켰으면 null */
  live(runId: string): LiveSnapshot | null
}

/** 돌고 있는 턴 전부, 오래 돈 것부터. 대화당 도는 턴은 하나뿐이다(설계 §3-2) */
export function runningTurns(src: RunningSources): HomeRunning[] {
  const home = src.home()
  const out = [...src.workspaces(), ...(home ? [home] : [])].flatMap((workspace) => {
    const runs = src.runs(workspace.id)
    if (!runs.some((r) => r.status === 'running')) return []
    const repos = src.repos(workspace.id)
    return [...groupTurns(runs)].flatMap(([conversationId, turns]): HomeRunning[] => {
      const turn = turns.find((r) => r.status === 'running')
      if (!turn) return []
      const ordered = [...turns].reverse()
      // 뿌리는 id로 찾는다 — `run.title`은 뿌리 행에서만 뜻이 있다
      const root = ordered.find((t) => t.id === conversationId) ?? ordered[0]!
      const repo = repoOfCwd(root.cwd, repos)
      const live = src.live(turn.id)
      return [{
        workspaceId: workspace.id, workspaceName: workspace.name, repoId: repo?.id ?? null, repoName: repo?.name ?? null,
        conversationId, runId: turn.id, title: conversationTitle(root, ordered), turns: ordered.length,
        startedAt: turn.startedAt, currentTool: live?.currentTool ?? null, lastText: live?.lastText ?? null
      }]
    })
  })
  return out.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
}

/** 홈의 준비 단계 가운데 core가 아는 것. CLI 칸은 렌더러가 합친다 */
export function homeSetup(src: Pick<RunningSources, 'workspaces' | 'repos' | 'home' | 'runs'>): HomeSetup {
  const workspaces = src.workspaces()
  const home = src.home()
  return {
    workspace: workspaces.length > 0,
    repo: workspaces.some((w) => src.repos(w.id).length > 0),
    conversation: home !== null && src.runs(home.id).length > 0
  }
}
