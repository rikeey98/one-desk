import { randomUUID } from 'node:crypto'
import { asc, eq, inArray } from 'drizzle-orm'
import type { Database } from '../open'
import { repo, worktree } from '../schema'
import { NotFoundError } from '../../errors'
import { moveAssetPathPrefix } from './asset'
import type { Repo, CreateRepoInput, UpdateRepoInput } from '@shared/models'

type RepoRow = typeof repo.$inferSelect

/** 준비 명령의 상한 (`docs/sdlc/delegated-issues/` spec FR-34) */
export const SETUP_COMMAND_MAX = 1_000

export function createRepoRepository(db: Database) {
  /**
   * 행에 그 repo의 worktree 경로를 붙인다 (spec FR-6·FR-9) — 치운 것도. 목록은 repo id로 **한 번** 읽어 묶는다(repo마다 읽지 않는다).
   */
  function hydrate(rows: RepoRow[]): Repo[] {
    if (rows.length === 0) return []
    const paths = new Map<string, string[]>()
    const found = db.select({ repoId: worktree.repoId, path: worktree.path }).from(worktree)
      .where(inArray(worktree.repoId, rows.map((r) => r.id)))
      .orderBy(asc(worktree.createdAt))
      .all()
    for (const w of found) paths.set(w.repoId, [...(paths.get(w.repoId) ?? []), w.path])
    return rows.map((r) => ({ ...r, worktreePaths: paths.get(r.id) ?? [] }))
  }
  const one = (row: RepoRow): Repo => hydrate([row])[0]!

  return {
    list(workspaceId: string): Repo[] {
      return hydrate(db.select().from(repo)
        .where(eq(repo.workspaceId, workspaceId))
        .orderBy(asc(repo.sortOrder), asc(repo.name))
        .all())
    },

    /** 메인 프로세스가 id만 들고 경로를 찾을 때 쓴다 (VS Code로 열기). */
    get(id: string): Repo {
      const row = db.select().from(repo).where(eq(repo.id, id)).get()
      if (!row) throw new NotFoundError(`repo를 찾을 수 없습니다: ${id}`)
      return one(row)
    },

    create(input: CreateRepoInput): Repo {
      const [row] = db.insert(repo).values({
        id: randomUUID(),
        workspaceId: input.workspaceId,
        name: input.name,
        path: input.path,
        description: input.description ?? null,
        agentEnv: input.agentEnv ?? 'host',
        createdAt: Date.now()
      }).returning().all()
      if (!row) throw new Error('repo 생성에 실패했습니다')
      return one(row)
    },

    /**
     * 이름만 바꾼다. workspace 쪽 `rename`과 같은 약속이다 — `path`는 실행이
     * 돌아가는 실제 디렉토리라 이름과 함께 바뀌면 안 되고, 옮기는 것은 지우고
     * 다시 등록하는 일이다.
     */
    rename(id: string, name: string): Repo {
      const trimmed = name.trim()
      if (trimmed === '') throw new Error('이름은 비울 수 없습니다.')

      const [row] = db.update(repo)
        .set({ name: trimmed })
        .where(eq(repo.id, id))
        .returning()
        .all()
      if (!row) throw new NotFoundError(`repo를 찾을 수 없습니다: ${id}`)
      return one(row)
    },

    /**
     * 넘어온 필드만 고친다. `rename`이 "path는 건드리지 않는다"고 못 박은 자리를
     * 설정 화면의 repo 탭이 여는 것이다 (settings-screen spec FR-8).
     *
     * 경로가 바뀌면 그 아래 asset의 `file_path`를 **같은 트랜잭션에서** 옮긴다(FR-9).
     * 따로 커밋되면 절반만 반영돼 목록이 두 벌이 된다. 경로가 실제로 존재하는지는
     * 여기서 보지 않는다 — 파일시스템은 core 표면의 몫이다.
     */
    update(id: string, patch: Omit<UpdateRepoInput, 'id'>): Repo {
      const set: Partial<Pick<Repo, 'name' | 'path' | 'description' | 'agentEnv' | 'setupCommand'>> = {}
      if (patch.name !== undefined) {
        const trimmed = patch.name.trim()
        if (trimmed === '') throw new Error('이름은 비울 수 없습니다.')
        set.name = trimmed
      }
      if (patch.path !== undefined) {
        const trimmed = patch.path.trim()
        if (trimmed === '') throw new Error('경로는 비울 수 없습니다.')
        set.path = trimmed
      }
      if (patch.description !== undefined) set.description = patch.description
      // 경로 모양·플랫폼 검증은 core 표면(`repos.update`)의 몫이다 — 저장소는 파일시스템도 OS도 모른다.
      if (patch.agentEnv !== undefined) set.agentEnv = patch.agentEnv
      if (patch.setupCommand !== undefined) {
        const command = (patch.setupCommand ?? '').trim()
        // 한 줄이다 — 셸에 그대로 넘기는 값이라 줄바꿈은 둘째 명령이 된다
        if (/[\r\n]/.test(command)) throw new Error('준비 명령은 한 줄이어야 합니다.')
        if (command.length > SETUP_COMMAND_MAX) throw new Error(`준비 명령은 ${SETUP_COMMAND_MAX}자까지입니다.`)
        set.setupCommand = command === '' ? null : command
      }

      return one(db.transaction((tx) => {
        const current = tx.select().from(repo).where(eq(repo.id, id)).get()
        if (!current) throw new NotFoundError(`repo를 찾을 수 없습니다: ${id}`)

        if (set.path !== undefined && set.path !== current.path) {
          moveAssetPathPrefix(tx, {
            workspaceId: current.workspaceId, repoId: id, from: current.path, to: set.path
          })
        }
        if (Object.keys(set).length === 0) return current

        const [row] = tx.update(repo).set(set).where(eq(repo.id, id)).returning().all()
        if (!row) throw new NotFoundError(`repo를 찾을 수 없습니다: ${id}`)
        return row
      }))
    },

    remove(id: string): void {
      db.delete(repo).where(eq(repo.id, id)).run()
    },

    /**
     * repo가 하나라도 있는 workspace의 id들. 부팅 스캔이 쓴다.
     *
     * workspace 저장소를 끌어들이지 않는 이유: 필요한 것은 "훑을 것이 있는
     * workspace"뿐이고, repo가 없는 workspace는 스캔할 대상이 없다.
     */
    workspaceIds(): string[] {
      return db.selectDistinct({ id: repo.workspaceId }).from(repo).all().map((r) => r.id)
    }
  }
}

export type RepoRepository = ReturnType<typeof createRepoRepository>
