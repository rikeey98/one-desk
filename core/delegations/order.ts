import type { IssuePriority } from '@shared/models'

export interface DispatchCandidate {
  id: string
  workspaceId: string
  /** 그 이슈의 급함. 정하지 않았으면 null */
  priority: IssuePriority | null
  /** 맡긴 때 */
  createdAt: number
}

/** 급한 것부터. 정하지 않은 것이 맨 뒤다 */
const PRIORITY_RANK: Record<IssuePriority, number> = { urgent: 0, week: 1, someday: 2 }
const UNSET_RANK = 3

/**
 * 다음에 꺼낼 맡김 (`docs/sdlc/delegated-issues/` spec FR-26). 후보는 부르는 쪽이 거른다(기다림이고 그 workspace가 켜져 있다).
 *
 * 1. **지금 자동으로 도는 것이 적은 workspace 먼저** — 한 workspace가 이슈를 스무 개 맡겨도 다른 workspace가 굶지 않는다.
 * 2. 이슈의 급함.
 * 3. 맡긴 순.
 */
export function pickNext<C extends DispatchCandidate>(candidates: readonly C[], busyByWorkspace: ReadonlyMap<string, number>): C | null {
  let best: C | null = null
  let bestKey: [number, number, number] | null = null
  for (const candidate of candidates) {
    const key: [number, number, number] = [
      busyByWorkspace.get(candidate.workspaceId) ?? 0,
      candidate.priority === null ? UNSET_RANK : PRIORITY_RANK[candidate.priority],
      candidate.createdAt
    ]
    if (bestKey === null || key[0] < bestKey[0] || (key[0] === bestKey[0] && (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] < bestKey[2])))) {
      best = candidate
      bestKey = key
    }
  }
  return best
}
