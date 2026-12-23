import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeTestDb } from '../db/repositories/testing'
import { createWorkspaceRepository } from '../db/repositories/workspace'
import { createRepoRepository } from '../db/repositories/repo'
import { createWorktreeRepository } from '../db/repositories/worktree'
import { createWorktreeService, type WorktreeService } from './service'
import { WORKTREES_DIR } from './path'
import { HOST_ENV } from '../wsl/env'
import type { Database } from '../db/open'
import type { Repo } from '@shared/models'

const ISSUE = '1a2b3c4d-5e6f-7a8b-9c0d-112233445566'
const T0 = Date.parse('2026-12-23T00:00:00Z')

/** 테스트 프로세스의 동기 git은 괜찮다 — 앱 밖이다 */
function g(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

describe('WorktreeService — 진짜 git (delegated-issues FR-13·17~19·22)', () => {
  let root: string
  let db: Database
  let repos: ReturnType<typeof createRepoRepository>
  let worktrees: ReturnType<typeof createWorktreeRepository>
  let service: WorktreeService
  let workspaceId: string
  let repo: Repo
  let now: number
  const opened: string[] = []

  /**
   * repo는 **한 겹 안쪽**에 둔다 — worktree가 `<root>/.one-desk-worktrees` 아래에 생겨 root와 함께 지워진다. 임시 폴더 바로 아래에 두면
   * OS 임시 폴더의 뿌리에 생겨 테스트끼리 섞이고 남는다.
   */
  function makeGitRepo(name: string, commit = true): Repo {
    const path = join(root, name)
    mkdirSync(path, { recursive: true })
    g(path, 'init', '-q')
    // 러너에는 git 신원이 없다 — repo에 로컬로 준다(worktree가 같은 설정을 본다)
    g(path, 'config', 'user.name', 't')
    g(path, 'config', 'user.email', 't@t')
    g(path, 'config', 'core.autocrlf', 'false')
    if (commit) {
      writeFileSync(join(path, 'a.txt'), 'one\n')
      g(path, 'add', '.')
      g(path, 'commit', '-qm', 'init')
    }
    return repos.create({ workspaceId, name, path })
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'one-desk-wt-'))
    db = makeTestDb()
    workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    repos = createRepoRepository(db)
    worktrees = createWorktreeRepository(db)
    now = T0
    opened.length = 0
    service = createWorktreeService({ worktrees, now: () => now, onOpened: (ws) => opened.push(ws) })
    repo = makeGitRepo('repo')
  })

  afterEach(() => {
    db.$client.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  describe('ensure', () => {
    it('repo 옆에 worktree와 브랜치를 만들고 그 순간의 HEAD를 base로 적는다', async () => {
      const head = g(repo.path, 'rev-parse', 'HEAD')

      const wt = await service.ensure(repo, ISSUE)

      expect(wt.path).toBe(join(root, WORKTREES_DIR, 'repo', '1a2b3c4d'))
      expect(wt).toMatchObject({ branch: 'one-desk/1a2b3c4d', baseCommit: head, repoId: repo.id, issueId: ISSUE, workspaceId, removedAt: null })
      expect(readFileSync(join(wt.path, 'a.txt'), 'utf8')).toBe('one\n')
      expect(g(wt.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('one-desk/1a2b3c4d')
      expect(opened).toEqual([workspaceId])
      // repo 저장소가 그 경로를 이 repo의 것으로 붙인다
      expect(repos.get(repo.id).worktreePaths).toEqual([wt.path])
    })

    it('repo의 작업 트리와 현재 브랜치를 건드리지 않고, 커밋 안 한 변경은 worktree에 실리지 않는다', async () => {
      writeFileSync(join(repo.path, 'a.txt'), 'dirty\n')
      writeFileSync(join(repo.path, 'untracked.txt'), 'u\n')
      const branch = g(repo.path, 'rev-parse', '--abbrev-ref', 'HEAD')
      const status = g(repo.path, 'status', '--porcelain')

      const wt = await service.ensure(repo, ISSUE)

      expect(g(repo.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch)
      expect(g(repo.path, 'status', '--porcelain')).toBe(status)
      expect(readFileSync(join(repo.path, 'a.txt'), 'utf8')).toBe('dirty\n')
      expect(readFileSync(join(wt.path, 'a.txt'), 'utf8')).toBe('one\n')
      expect(existsSync(join(wt.path, 'untracked.txt'))).toBe(false)
    })

    it('멱등이다 — 두 번 불러도 같은 기록이고 등록이 늘지 않는다', async () => {
      const first = await service.ensure(repo, ISSUE)
      now = T0 + 1000
      const second = await service.ensure(repo, ISSUE)

      expect(second).toEqual(first)
      expect(g(repo.path, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length).toBe(2)
    })

    it('폴더가 손으로 지워졌으면 그 등록을 지우고 다시 만든다 — 브랜치의 커밋은 그대로다', async () => {
      const first = await service.ensure(repo, ISSUE)
      writeFileSync(join(first.path, 'work.txt'), 'w\n')
      g(first.path, 'add', '.')
      g(first.path, 'commit', '-qm', 'work')
      const tip = g(first.path, 'rev-parse', 'HEAD')
      rmSync(first.path, { recursive: true, force: true })

      const again = await service.ensure(repo, ISSUE)

      expect(again.path).toBe(first.path)
      expect(g(again.path, 'rev-parse', 'HEAD')).toBe(tip)
      expect(existsSync(join(again.path, 'work.txt'))).toBe(true)
      // base는 처음 가른 자리다 — 그래야 변경 요약이 그 커밋을 센다
      expect(again.baseCommit).toBe(first.baseCommit)
    })

    it('치운 뒤 다시 맡기면 남은 브랜치를 그대로 체크아웃하고 처음의 base를 잇는다', async () => {
      const first = await service.ensure(repo, ISSUE)
      writeFileSync(join(first.path, 'work.txt'), 'w\n')
      g(first.path, 'add', '.')
      g(first.path, 'commit', '-qm', 'work')
      await service.remove(repo, first)
      worktrees.markRemoved(first.id, T0 + 1)
      // 그 사이 repo는 앞으로 갔다
      writeFileSync(join(repo.path, 'b.txt'), 'b\n')
      g(repo.path, 'add', '.')
      g(repo.path, 'commit', '-qm', 'main moves')

      const again = await service.ensure(repo, ISSUE)

      expect(again.id).toBe(first.id)
      expect(again.removedAt).toBeNull()
      expect(existsSync(join(again.path, 'work.txt'))).toBe(true)
      expect(again.baseCommit).toBe(first.baseCommit)
    })

    it('기록이 없는데 브랜치가 남아 있으면 갈라진 자리를 base로 삼는다', async () => {
      const head = g(repo.path, 'rev-parse', 'HEAD')
      g(repo.path, 'branch', 'one-desk/1a2b3c4d')
      const side = join(root, 'side')
      g(repo.path, 'worktree', 'add', '-q', side, 'one-desk/1a2b3c4d')
      writeFileSync(join(side, 'work.txt'), 'w\n')
      g(side, 'add', '.')
      g(side, 'commit', '-qm', 'work')
      g(repo.path, 'worktree', 'remove', '--force', side)
      writeFileSync(join(repo.path, 'b.txt'), 'b\n')
      g(repo.path, 'add', '.')
      g(repo.path, 'commit', '-qm', 'main moves')

      const wt = await service.ensure(repo, ISSUE)

      expect(wt.baseCommit).toBe(head)
    })

    it('그 자리에 앱이 만들지 않은 폴더가 있으면 덮지 않고 던진다', async () => {
      const path = join(root, WORKTREES_DIR, 'repo', '1a2b3c4d')
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'mine.txt'), 'x')

      await expect(service.ensure(repo, ISSUE)).rejects.toThrow('이미 다른 폴더가 있습니다')
      expect(readFileSync(join(path, 'mine.txt'), 'utf8')).toBe('x')
    })

    it('빈 폴더만 남아 있으면(잠긴 채 지우다 남은 것) 그 자리에 만든다', async () => {
      mkdirSync(join(root, WORKTREES_DIR, 'repo', '1a2b3c4d'), { recursive: true })

      const wt = await service.ensure(repo, ISSUE)

      expect(existsSync(join(wt.path, 'a.txt'))).toBe(true)
    })

    it('커밋이 하나도 없는 repo는 던진다 — orphan 브랜치로 넘어가지 않는다', async () => {
      const empty = makeGitRepo('empty', false)

      await expect(service.ensure(empty, ISSUE)).rejects.toThrow('커밋이 하나도 없는 repo입니다: empty')
      expect(existsSync(join(root, WORKTREES_DIR, 'empty'))).toBe(false)
    })

    it('한글과 공백이 든 repo 이름에서도 만든다', async () => {
      const named = makeGitRepo('내 repo 폴더')

      const wt = await service.ensure(named, ISSUE)

      expect(wt.path).toBe(join(root, WORKTREES_DIR, '내 repo 폴더', '1a2b3c4d'))
      expect(existsSync(join(wt.path, 'a.txt'))).toBe(true)
    })

    it('같은 repo에서 앞 8자리가 같은 다른 이슈는 12자리를 쓴다 — 남의 브랜치에 붙지 않는다', async () => {
      const first = await service.ensure(repo, ISSUE)
      const twin = '1a2b3c4d-ffff-0000-0000-000000000000'

      const second = await service.ensure(repo, twin)

      expect(second.branch).toBe('one-desk/1a2b3c4d-fff')
      expect(second.path).not.toBe(first.path)
      expect(existsSync(join(second.path, 'a.txt'))).toBe(true)
    })

    it('같은 repo의 이슈 둘은 서로의 파일을 보지 못한다', async () => {
      const one = await service.ensure(repo, ISSUE)
      const two = await service.ensure(repo, '99887766-0000-0000-0000-000000000000')
      writeFileSync(join(one.path, 'only-one.txt'), '1')

      expect(existsSync(join(two.path, 'only-one.txt'))).toBe(false)
      expect(existsSync(join(repo.path, 'only-one.txt'))).toBe(false)
    })
  })

  describe('isGit · headOf', () => {
    it('git이 아닌 폴더는 거짓이다', async () => {
      const plain = join(root, 'plain')
      mkdirSync(plain)
      const notGit = repos.create({ workspaceId, name: 'plain', path: plain })

      expect(await service.isGit(notGit)).toBe(false)
      expect(await service.isGit(repo)).toBe(true)
    })

    it('커밋이 없으면 HEAD가 null이다', async () => {
      expect(await service.headOf(makeGitRepo('empty', false))).toBeNull()
      expect(await service.headOf(repo)).toBe(g(repo.path, 'rev-parse', 'HEAD'))
    })
  })

  describe('changes', () => {
    it('방금 만든 worktree는 바뀐 것이 없다', async () => {
      const wt = await service.ensure(repo, ISSUE)

      expect(await service.changes(wt, HOST_ENV)).toEqual({
        branch: 'one-desk/1a2b3c4d', files: 0, added: 0, deleted: 0, binary: 0, commits: 0, dirty: false
      })
    })

    it('커밋한 것과 안 한 것을 함께, 추적 안 된 새 파일까지 센다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      // 커밋한 변경: a.txt 한 줄 → 두 줄 (+2 −1)
      writeFileSync(join(wt.path, 'a.txt'), 'uno\ndos\n')
      g(wt.path, 'add', '.')
      g(wt.path, 'commit', '-qm', 'edit')
      // 커밋 안 한 추적 파일의 변경은 없고, 새 파일 하나(+3)
      writeFileSync(join(wt.path, 'new.txt'), '1\n2\n3\n')

      expect(await service.changes(wt, HOST_ENV)).toEqual({
        branch: 'one-desk/1a2b3c4d', files: 2, added: 5, deleted: 1, binary: 0, commits: 1, dirty: true
      })
    })

    it('진짜 색인을 건드리지 않는다 — 새 파일은 세고 난 뒤에도 추적 안 된 채다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      writeFileSync(join(wt.path, 'new.txt'), 'n\n')
      const before = g(wt.path, 'status', '--porcelain')

      await service.changes(wt, HOST_ENV)

      expect(before).toBe('?? new.txt')
      expect(g(wt.path, 'status', '--porcelain')).toBe('?? new.txt')
      expect(g(wt.path, 'diff', '--cached', '--name-only')).toBe('')
    })

    it('바이너리 파일은 줄을 세지 않고 따로 센다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      writeFileSync(join(wt.path, 'img.bin'), Buffer.from([0, 1, 2, 0, 255, 0, 3]))

      expect(await service.changes(wt, HOST_ENV)).toMatchObject({ files: 1, added: 0, deleted: 0, binary: 1, dirty: true })
    })

    it('폴더가 없으면 null이다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      rmSync(wt.path, { recursive: true, force: true })

      expect(await service.changes(wt, HOST_ENV)).toBeNull()
    })
  })

  describe('commitAll', () => {
    it('추적 안 된 파일까지 그 브랜치에 커밋한다 — repo의 브랜치는 그대로다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      const repoHead = g(repo.path, 'rev-parse', 'HEAD')
      writeFileSync(join(wt.path, 'a.txt'), 'changed\n')
      writeFileSync(join(wt.path, 'new.txt'), 'n\n')

      await service.commitAll(wt, HOST_ENV, '고칠 것 (one-desk 1a2b3c4d)')

      expect(g(wt.path, 'status', '--porcelain')).toBe('')
      expect(g(wt.path, 'log', '-1', '--format=%s')).toBe('고칠 것 (one-desk 1a2b3c4d)')
      expect(g(repo.path, 'rev-parse', 'HEAD')).toBe(repoHead)
      expect(await service.changes(wt, HOST_ENV)).toMatchObject({ commits: 1, dirty: false, files: 2 })
    })

    it('커밋할 것이 없으면 아무것도 하지 않는다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      const tip = g(wt.path, 'rev-parse', 'HEAD')

      await service.commitAll(wt, HOST_ENV, 'x')

      expect(g(wt.path, 'rev-parse', 'HEAD')).toBe(tip)
    })

    it('repo의 훅이 거절하면 던지고 변경은 그대로 남는다 — --no-verify를 붙이지 않는다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      const hook = join(repo.path, '.git', 'hooks', 'pre-commit')
      mkdirSync(join(repo.path, '.git', 'hooks'), { recursive: true })
      writeFileSync(hook, '#!/bin/sh\necho "훅이 막았다" >&2\nexit 1\n')
      chmodSync(hook, 0o755)
      writeFileSync(join(wt.path, 'new.txt'), 'n\n')
      const tip = g(wt.path, 'rev-parse', 'HEAD')

      await expect(service.commitAll(wt, HOST_ENV, 'x')).rejects.toThrow('커밋하지 못했습니다')

      expect(g(wt.path, 'rev-parse', 'HEAD')).toBe(tip)
      expect(existsSync(join(wt.path, 'new.txt'))).toBe(true)
    })
  })

  describe('remove', () => {
    it('커밋 안 한 변경이 있어도 폴더와 등록을 치우고 브랜치는 남긴다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      writeFileSync(join(wt.path, 'new.txt'), 'n\n')

      const result = await service.remove(repo, wt)

      expect(result).toEqual({ leftover: null })
      expect(existsSync(wt.path)).toBe(false)
      expect(g(repo.path, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length).toBe(1)
      expect(g(repo.path, 'branch', '--list', 'one-desk/1a2b3c4d')).toContain('one-desk/1a2b3c4d')
    })

    it('폴더가 이미 손으로 지워져 있어도 등록을 치우고 끝낸다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      rmSync(wt.path, { recursive: true, force: true })

      expect(await service.remove(repo, wt)).toEqual({ leftover: null })
      expect(g(repo.path, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length).toBe(1)
    })

    it('등록이 남으면 던진다 — 치웠다고 적지 않는다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      // remove는 아무것도 못 하고 목록은 그 경로를 여전히 말하는 git
      const stubborn = createWorktreeService({
        worktrees, now: () => now,
        git: async (target, args, opts) => {
          const { runGit } = await import('../git/run')
          if (args[0] === 'worktree' && args[1] === 'remove') return { code: 1, stdout: '', stderr: 'locked', failure: null }
          return runGit(target, args, opts)
        }
      })

      await expect(stubborn.remove(repo, wt)).rejects.toThrow('worktree를 치우지 못했습니다')
      expect(existsSync(wt.path)).toBe(true)
    })
  })

  describe('repair', () => {
    it('repo 폴더를 옮기면 worktree의 git이 깨지고, 옮긴 repo에서 고치면 돌아온다', async () => {
      const wt = await service.ensure(repo, ISSUE)
      const moved = join(root, 'repo-moved')
      renameSync(repo.path, moved)
      const after = repos.update(repo.id, { path: moved })
      expect(() => g(wt.path, 'status', '--porcelain')).toThrow()

      expect(await service.repair(after)).toBe(true)

      expect(g(wt.path, 'status', '--porcelain')).toBe('')
      // 폴더는 만든 자리에 그대로다 — 기록의 경로도 그대로다
      expect(repos.get(repo.id).worktreePaths).toEqual([wt.path])
    })
  })

  it('git이 실패하면 까닭을 실어 던진다', async () => {
    const broken = createWorktreeService({
      worktrees, now: () => now,
      git: vi.fn(async () => ({ code: null, stdout: '', stderr: '', failure: { kind: 'not-found' as const } }))
    })

    await expect(broken.ensure(repo, ISSUE)).rejects.toThrow('커밋이 하나도 없는 repo입니다')
    expect(await broken.isGit(repo)).toBe(false)
  })
})
