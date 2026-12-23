import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { makeTestDb } from './testing'
import { createWorkspaceRepository } from './workspace'
import { createRepoRepository } from './repo'
import { createWorktreeRepository, type OpenWorktreeInput } from './worktree'
import type { Database } from '../open'

const T0 = Date.parse('2026-12-23T00:00:00Z')

describe('WorktreeRepository (delegated-issues FR-2)', () => {
  let db: Database
  let workspaceId: string
  let repoId: string
  let worktrees: ReturnType<typeof createWorktreeRepository>
  let input: OpenWorktreeInput

  beforeEach(() => {
    db = makeTestDb()
    workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    repoId = createRepoRepository(db).create({ workspaceId, name: 'api', path: '/work/api' }).id
    worktrees = createWorktreeRepository(db)
    input = {
      workspaceId, repoId, issueId: 'issue-1', path: '/work/.one-desk-worktrees/api/issue-1',
      branch: 'one-desk/issue-1', baseCommit: 'abc'
    }
  })

  afterEach(() => { db.$client.close() })

  it('열면 살아 있는 worktree로 선다', () => {
    const made = worktrees.open(input, T0)

    expect(made).toMatchObject({ ...input, createdAt: T0, removedAt: null })
    expect(worktrees.get(made.id)).toEqual(made)
    expect(worktrees.liveOfIssue('issue-1')).toEqual(made)
    expect(worktrees.liveCountOfRepo(repoId)).toBe(1)
    expect(worktrees.liveCountOfWorkspace(workspaceId)).toBe(1)
  })

  it('치워도 행은 남는다 — 살아 있는 것에서만 빠진다', () => {
    const made = worktrees.open(input, T0)
    worktrees.markRemoved(made.id, T0 + 5)

    expect(worktrees.get(made.id)).toMatchObject({ removedAt: T0 + 5 })
    expect(worktrees.liveOfIssue('issue-1')).toBeNull()
    expect(worktrees.liveOfRepo(repoId)).toEqual([])
    expect(worktrees.liveCountOfRepo(repoId)).toBe(0)
    expect(worktrees.liveCountOfWorkspace(workspaceId)).toBe(0)
    expect(worktrees.lastOfIssue('issue-1')?.id).toBe(made.id)
  })

  it('치운 자리에 다시 열면 그 행을 되살린다 — 경로는 유니크다', () => {
    const first = worktrees.open(input, T0)
    worktrees.markRemoved(first.id, T0 + 5)

    const again = worktrees.open({ ...input, baseCommit: 'def' }, T0 + 10)

    expect(again.id).toBe(first.id)
    expect(again).toMatchObject({ baseCommit: 'def', createdAt: T0 + 10, removedAt: null })
    expect(worktrees.liveCountOfRepo(repoId)).toBe(1)
  })

  it('repo의 worktree 경로는 repo 저장소가 붙여 준다 — 치운 것도', () => {
    const made = worktrees.open(input, T0)
    worktrees.open({ ...input, issueId: 'issue-2', path: '/work/.one-desk-worktrees/api/issue-2', branch: 'one-desk/issue-2' }, T0 + 1)
    worktrees.markRemoved(made.id, T0 + 2)

    const repos = createRepoRepository(db)
    expect(repos.get(repoId).worktreePaths).toEqual([input.path, '/work/.one-desk-worktrees/api/issue-2'])
    expect(repos.list(workspaceId)[0]!.worktreePaths).toHaveLength(2)
  })

  it('다른 repo의 경로는 섞이지 않는다', () => {
    const repos = createRepoRepository(db)
    const other = repos.create({ workspaceId, name: 'web', path: '/work/web' })
    worktrees.open(input, T0)

    expect(repos.get(other.id).worktreePaths).toEqual([])
    expect(repos.list(workspaceId).find((r) => r.id === other.id)!.worktreePaths).toEqual([])
  })

  it('branchesOfOthers는 같은 repo의 다른 이슈가 쓴 브랜치다 — 치운 것도 센다', () => {
    const made = worktrees.open(input, T0)
    worktrees.open({ ...input, issueId: 'issue-2', path: '/p2', branch: 'one-desk/issue-2' }, T0)
    worktrees.markRemoved(made.id, T0 + 1)

    expect(worktrees.branchesOfOthers(repoId, 'issue-2')).toEqual(['one-desk/issue-1'])
    expect(worktrees.branchesOfOthers(repoId, 'issue-1')).toEqual(['one-desk/issue-2'])
  })

  it('repo를 지우면 그 worktree 기록도 지워진다', () => {
    const made = worktrees.open(input, T0)
    createRepoRepository(db).remove(repoId)

    expect(worktrees.get(made.id)).toBeNull()
  })
})
