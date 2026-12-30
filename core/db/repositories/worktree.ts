import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, isNull, max, ne } from 'drizzle-orm'
import type { Database } from '../open'
import { worktree } from '../schema'
import type { Worktree } from '@shared/models'

export interface OpenWorktreeInput {
  workspaceId: string
  repoId: string
  issueId: string
  path: string
  branch: string
  baseCommit: string
}

/**
 * 맡긴 이슈의 worktree 기록 (`docs/sdlc/delegated-issues/` spec FR-2). **행은 지우지 않는다** — 폴더를 치우면 `removed_at`만 찍는다.
 * 그 경로를 작업 디렉토리로 돈 대화가 남아 있어, 행이 있어야 그 대화를 그 repo로 부른다(`Repo.worktreePaths`).
 */
export function createWorktreeRepository(db: Database) {
  return {
    /**
     * worktree를 연다. **같은 경로의 지난 행이 있으면 되살린다** — 거둔 이슈를 다시 맡기면 같은 자리(같은 repo·같은 이슈 id)에
     * 다시 생기고, 경로는 유니크다. 새 행을 넣으면 인덱스에 걸린다.
     */
    open(input: OpenWorktreeInput, now: number): Worktree {
      return db.transaction((tx) => {
        const past = tx.select().from(worktree).where(eq(worktree.path, input.path)).get()
        if (past) {
          const [row] = tx.update(worktree)
            .set({ ...input, createdAt: now, removedAt: null })
            .where(eq(worktree.id, past.id))
            .returning().all()
          if (!row) throw new Error('worktree 기록을 되살리지 못했습니다')
          return row
        }
        const [row] = tx.insert(worktree)
          .values({ id: randomUUID(), ...input, createdAt: now, removedAt: null })
          .returning().all()
        if (!row) throw new Error('worktree 기록을 만들지 못했습니다')
        return row
      })
    },

    /** repo마다 마지막으로 맡긴 때 — 행을 지우지 않으므로 끝낸 맡김까지 센다. `최근에 맡긴 repo`의 순서다 */
    lastOpenedByRepo(): Map<string, number> {
      return new Map(db.select({ repoId: worktree.repoId, at: max(worktree.createdAt) }).from(worktree)
        .groupBy(worktree.repoId).all().map((r) => [r.repoId, r.at ?? 0]))
    },

    get(id: string): Worktree | null {
      return db.select().from(worktree).where(eq(worktree.id, id)).get() ?? null
    },

    /** 그 이슈의 살아 있는 worktree. 한 이슈에 하나다 */
    liveOfIssue(issueId: string): Worktree | null {
      return db.select().from(worktree)
        .where(and(eq(worktree.issueId, issueId), isNull(worktree.removedAt)))
        .orderBy(desc(worktree.createdAt)).get() ?? null
    },

    /** 치운 것까지 — 다시 맡길 때 브랜치가 남아 있으면 이 행의 `baseCommit`이 그 브랜치의 base다 (spec FR-13) */
    lastOfIssue(issueId: string): Worktree | null {
      return db.select().from(worktree)
        .where(eq(worktree.issueId, issueId))
        .orderBy(desc(worktree.createdAt)).get() ?? null
    },

    liveOfRepo(repoId: string): Worktree[] {
      return db.select().from(worktree)
        .where(and(eq(worktree.repoId, repoId), isNull(worktree.removedAt))).all()
    },

    liveCountOfRepo(repoId: string): number {
      return db.select({ n: count() }).from(worktree)
        .where(and(eq(worktree.repoId, repoId), isNull(worktree.removedAt))).get()?.n ?? 0
    },

    liveCountOfWorkspace(workspaceId: string): number {
      return db.select({ n: count() }).from(worktree)
        .where(and(eq(worktree.workspaceId, workspaceId), isNull(worktree.removedAt))).get()?.n ?? 0
    },

    /** 그 repo에서 **다른** 이슈가 쓴 브랜치들 — 짧은 id가 겹치는지 본다 (spec FR-12). 치운 것도 센다: 브랜치는 남는다 */
    branchesOfOthers(repoId: string, issueId: string): string[] {
      return db.select({ branch: worktree.branch }).from(worktree)
        .where(and(eq(worktree.repoId, repoId), ne(worktree.issueId, issueId)))
        .all().map((r) => r.branch)
    },

    markRemoved(id: string, now: number): void {
      db.update(worktree).set({ removedAt: now }).where(eq(worktree.id, id)).run()
    }
  }
}

export type WorktreeRepository = ReturnType<typeof createWorktreeRepository>
