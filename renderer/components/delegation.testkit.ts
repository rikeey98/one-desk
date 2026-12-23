import { vi } from 'vitest'
import type { OneDeskClient } from '@shared/client'
import type { DelegationPolicy, DelegationView, WorktreeChanges } from '@shared/models'

/** 맡김 뷰 — 기본은 기다리는 맡김이다 */
export function makeDelegation(over: Partial<DelegationView> = {}): DelegationView {
  return {
    issueId: 'i1', workspaceId: 'w1', phase: 'queued', conversationId: null, worktree: null, blocked: null, idle: null, createdAt: 1,
    ...over
  }
}

export const WORKTREE = { path: 'D:/w/.one-desk-worktrees/api/1a2b3c4d', branch: 'one-desk/1a2b3c4d', repoId: 'r1' }

export function makeChanges(over: Partial<WorktreeChanges> = {}): WorktreeChanges {
  return { branch: 'one-desk/1a2b3c4d', files: 3, added: 42, deleted: 7, binary: 0, commits: 1, dirty: false, ...over }
}

export function makePolicy(over: Partial<DelegationPolicy> = {}): DelegationPolicy {
  return { workspaceId: 'w1', enabled: true, permission: 'edit', disabledReason: null, ...over }
}

/** `client.delegations`의 가짜 — 기본은 아무 맡김도 없고 모든 쓰기가 성공한다 */
export function fakeDelegations(over: Partial<OneDeskClient['delegations']> = {}): OneDeskClient['delegations'] {
  return {
    list: vi.fn(async () => []),
    create: vi.fn(async (issueId: string) => makeDelegation({ issueId })),
    end: vi.fn(async () => ({ ok: true as const, leftover: null })),
    retry: vi.fn(async (issueId: string) => makeDelegation({ issueId })),
    changes: vi.fn(async () => makeChanges()),
    openInEditor: vi.fn(async () => {}),
    policy: vi.fn(async (workspaceId: string) => makePolicy({ workspaceId })),
    setPolicy: vi.fn(async (workspaceId: string, input) => makePolicy({ workspaceId, ...input })),
    ...over
  } as OneDeskClient['delegations']
}
