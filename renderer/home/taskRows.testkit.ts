import type { DispatchTarget, TaskProposal } from '@shared/models'

/** 제안 줄 테스트의 재료 — 순수 함수와 화면 테스트가 같이 쓴다 */
export function makeTarget(over: Partial<DispatchTarget> & { repoId: string }): DispatchTarget {
  return { name: over.repoId, workspaceId: 'w1', workspaceName: '회사', auto: 'on', reason: null, lastDelegatedAt: null, ...over }
}

export function makeTask({ candidates = ['api'], confident = true, title = '할 일', body = '내용', result = null, ...over }: Partial<Omit<TaskProposal, 'payload' | 'kind'>> & {
  candidates?: string[]; confident?: boolean; title?: string; body?: string; result?: TaskProposal['payload']['result']
} = {}): TaskProposal {
  return {
    id: 'p1', workspaceId: 'home', rootRunId: 'c1', runId: 'c1', status: 'pending', createdAt: 0, decidedAt: null, existingIssue: null, madeIssue: null, ...over,
    kind: 'task',
    payload: { title, body, confident, result, existingIssueId: over.existingIssue?.id ?? null, candidates: candidates.map((repoId) => ({ repoId, reason: `${repoId}인 까닭` })) }
  }
}
