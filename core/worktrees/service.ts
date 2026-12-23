import { randomUUID } from 'node:crypto'
import { copyFile, readdir, realpath, rm, rmdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { Repo, Worktree, WorktreeChanges } from '@shared/models'
import { pathKey } from '@shared/repoPath'
import type { WorktreeRepository } from '../db/repositories/worktree'
import { gitOk, gitReason, runGit, type GitOptions, type GitResult } from '../git/run'
import { envOfRepo } from '../wsl/env'
import { branchOf, shortIdOf, worktreePathOf } from './path'

const BRANCH_PREFIX = 'one-desk/'
/** 커밋(훅이 돈다)과 worktree 만들기(큰 repo의 체크아웃)는 조회보다 길게 둔다 */
const SLOW_GIT_MS = 10 * 60_000

export interface WorktreeServiceDeps {
  worktrees: WorktreeRepository
  now: () => number
  platform?: NodeJS.Platform
  /** worktree 기록이 생겼다 — 그 workspace의 repo 목록(`Repo.worktreePaths`)이 달라졌다 (spec FR-7) */
  onOpened?: (workspaceId: string) => void
  /** 테스트가 바꿔 끼운다 */
  git?: (target: { env: ReturnType<typeof envOfRepo>; cwd: string }, args: readonly string[], opts?: GitOptions) => Promise<GitResult>
}

/**
 * 맡긴 이슈의 git worktree (`docs/sdlc/delegated-issues/` spec FR-13·17~19·22).
 *
 * **repo의 작업 트리·현재 브랜치·색인을 건드리지 않는다.** 부르는 git 명령은 spec NFR-3의 목록뿐이고 원격에 닿는 것은 없다.
 * 판정은 종료 코드와 porcelain 출력으로만 한다 — git의 글은 읽지 않는다.
 */
export function createWorktreeService(deps: WorktreeServiceDeps) {
  const git = deps.git ?? runGit
  const platform = deps.platform ?? process.platform
  const inRepo = (repo: Repo, args: readonly string[], opts?: GitOptions) => git({ env: envOfRepo(repo), cwd: repo.path }, args, opts)

  /** 그 repo에 등록된 worktree 경로들 (정규형). 못 읽으면 던진다 */
  async function registered(repo: Repo): Promise<Set<string>> {
    const listed = await inRepo(repo, ['worktree', 'list', '--porcelain'])
    if (!gitOk(listed)) throw new Error(`worktree 목록을 읽지 못했습니다: ${gitReason(listed)}`)
    const paths = listed.stdout.split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => line.slice('worktree '.length).trim())
    return new Set(await Promise.all(paths.map(canonKey)))
  }

  async function headOf(repo: Repo): Promise<string | null> {
    const head = await inRepo(repo, ['rev-parse', '--verify', '-q', 'HEAD'])
    const commit = head.stdout.trim()
    return gitOk(head) && commit !== '' ? commit : null
  }

  /** 기록을 쓴다. base는 새 브랜치면 방금의 HEAD, 남아 있던 브랜치면 그것이 갈라진 자리다 */
  async function record(repo: Repo, issueId: string, path: string, branch: string, head: string): Promise<Worktree> {
    const past = deps.worktrees.lastOfIssue(issueId)
    let base = head
    const tip = await inRepo(repo, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])
    if (gitOk(tip) && tip.stdout.trim() !== head) {
      // 브랜치가 HEAD와 다른 곳에 있다 — 앞서 한 일이 있다. 그때의 base를 잇고, 기록이 없으면 갈라진 자리를 묻는다
      if (past && past.branch === branch && past.repoId === repo.id) base = past.baseCommit
      else {
        const fork = await inRepo(repo, ['merge-base', 'HEAD', branch])
        if (gitOk(fork) && fork.stdout.trim() !== '') base = fork.stdout.trim()
      }
    }
    const row = deps.worktrees.open({
      workspaceId: repo.workspaceId, repoId: repo.id, issueId, path, branch, baseCommit: base
    }, deps.now())
    deps.onOpened?.(repo.workspaceId)
    return row
  }

  return {
    /** git 작업 트리인가 (spec FR-6) */
    async isGit(repo: Repo): Promise<boolean> {
      const inside = await inRepo(repo, ['rev-parse', '--is-inside-work-tree'])
      return gitOk(inside) && inside.stdout.trim() === 'true'
    },

    /** 지금 HEAD의 커밋. 커밋이 하나도 없으면 null — `worktree add`가 조용히 `--orphan`으로 넘어가기 전에 본다 */
    headOf,

    /**
     * 그 이슈의 worktree를 만든다. **멱등이다** — 준비 도중 앱이 꺼져 다시 불려도 같은 끝 상태다 (spec FR-13).
     * 브랜치가 남아 있으면(거둔 뒤 다시 맡김) 그 브랜치를 그대로 체크아웃한다 — 앞의 커밋이 살아 있다.
     */
    async ensure(repo: Repo, issueId: string): Promise<Worktree> {
      const head = await headOf(repo)
      if (head === null) throw new Error(`커밋이 하나도 없는 repo입니다: ${repo.name}`)

      const live = deps.worktrees.liveOfIssue(issueId)
      let known = await registered(repo)
      if (live && live.repoId === repo.id && known.has(await canonKey(live.path)) && await isDir(live.path)) return live

      const taken = new Set(deps.worktrees.branchesOfOthers(repo.id, issueId)
        .filter((b) => b.startsWith(BRANCH_PREFIX)).map((b) => b.slice(BRANCH_PREFIX.length)))
      const short = shortIdOf(issueId, taken)
      const path = live && live.repoId === repo.id ? live.path : worktreePathOf(repo.path, short, platform)
      if (path === null) throw new Error('repo가 드라이브 뿌리에 있어 worktree를 둘 자리가 없습니다')
      const branch = live && live.repoId === repo.id ? live.branch : branchOf(short)

      const exists = await isDir(path)
      if (known.has(await canonKey(path)) && !exists) {
        // 폴더만 손으로 지워졌다 — 그 등록 하나만 지운다. 전체 prune은 부르지 않는다(사용자가 따로 쓰는 worktree의 등록을 건드리지 않는다)
        await inRepo(repo, ['worktree', 'remove', '--force', path])
        known = await registered(repo)
        if (known.has(await canonKey(path))) throw new Error(`지난 worktree의 등록을 지우지 못했습니다: ${path}`)
      } else if (!known.has(await canonKey(path)) && exists) {
        // 잠긴 채 지우다 남은 빈 폴더(spec FR-19)는 우리 것이다. 내용이 있으면 앱이 만든 것이 아니다 — 덮지 않는다
        if ((await readdir(path)).length > 0) throw new Error(`worktree 자리에 이미 다른 폴더가 있습니다: ${path}`)
        await rmdir(path)
      } else if (exists) {
        // 등록도 폴더도 있는데 기록만 없다(지난 실행이 add 직후 꺼졌다) — 아래에서 기록을 되살린다
        return record(repo, issueId, path, branch, head)
      }

      const hasBranch = gitOk(await inRepo(repo, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]))
      const added = hasBranch
        ? await inRepo(repo, ['worktree', 'add', path, branch], { timeoutMs: SLOW_GIT_MS })
        : await inRepo(repo, ['worktree', 'add', '-b', branch, path, head], { timeoutMs: SLOW_GIT_MS })
      if (!gitOk(added)) throw new Error(`worktree를 만들지 못했습니다: ${gitReason(added)}`)
      return record(repo, issueId, path, branch, head)
    },

    /**
     * base 대비 변경 (spec FR-17). 커밋한 것과 안 한 것을 함께, **추적 안 된 새 파일까지** 센다. 새 파일을 세려면 `git add -N`이
     * 필요한데 그것은 색인을 바꾼다 — 색인을 임시 파일로 복사해 거기에만 한다. **진짜 색인은 그대로다.** 폴더가 없으면 null.
     */
    async changes(worktree: Worktree, env: ReturnType<typeof envOfRepo>): Promise<WorktreeChanges | null> {
      if (!await isDir(worktree.path)) return null
      const at = { env, cwd: worktree.path }
      const must = async (args: readonly string[], opts?: GitOptions): Promise<string> => {
        const result = await git(at, args, opts)
        if (!gitOk(result)) throw new Error(`변경을 읽지 못했습니다: ${gitReason(result)}`)
        return result.stdout
      }

      const indexPath = (await must(['rev-parse', '--git-path', 'index'])).trim()
      const realIndex = isAbsolute(indexPath) ? indexPath : resolve(worktree.path, indexPath)
      const tempIndex = join(tmpdir(), `one-desk-index-${randomUUID()}`)
      let numstat: string
      try {
        await copyFile(realIndex, tempIndex)
        const extraEnv = { GIT_INDEX_FILE: tempIndex }
        await must(['add', '-N', '.'], { extraEnv })
        numstat = await must(['diff', '--numstat', worktree.baseCommit], { extraEnv })
      } finally {
        await rm(tempIndex, { force: true })
        // git이 색인을 쓸 때 옆에 두는 잠금 파일 — 끊겼을 때만 남는다
        await rm(`${tempIndex}.lock`, { force: true })
      }

      let files = 0
      let added = 0
      let deleted = 0
      let binary = 0
      for (const line of numstat.split('\n')) {
        const cols = line.split('\t')
        if (cols.length < 3) continue
        files++
        if (cols[0] === '-' && cols[1] === '-') { binary++; continue }
        added += Number(cols[0]) || 0
        deleted += Number(cols[1]) || 0
      }
      const commits = Number((await must(['rev-list', '--count', `${worktree.baseCommit}..HEAD`])).trim()) || 0
      // 조회가 색인의 잠금을 잡지 않게 — 도는 agent의 git과 부딪히지 않는다
      const dirty = (await must(['--no-optional-locks', 'status', '--porcelain'])).trim() !== ''
      return { branch: worktree.branch, files, added, deleted, binary, commits, dirty }
    },

    /**
     * 커밋 안 한 변경을 전부 그 브랜치에 커밋한다 (spec FR-18) — **사람이 `커밋하고 닫기`를 눌렀을 때만.** repo의 훅이 돌고
     * (`--no-verify`를 붙이지 않는다) 작성자는 사용자의 git 설정이다. 커밋할 것이 없으면 아무것도 하지 않는다.
     */
    async commitAll(worktree: Worktree, env: ReturnType<typeof envOfRepo>, message: string): Promise<void> {
      const at = { env, cwd: worktree.path }
      const status = await git(at, ['--no-optional-locks', 'status', '--porcelain'])
      if (!gitOk(status)) throw new Error(`커밋하지 못했습니다: ${gitReason(status)}`)
      if (status.stdout.trim() === '') return
      const staged = await git(at, ['add', '-A'], { timeoutMs: SLOW_GIT_MS })
      if (!gitOk(staged)) throw new Error(`커밋하지 못했습니다: ${gitReason(staged)}`)
      const committed = await git(at, ['commit', '-m', message], { timeoutMs: SLOW_GIT_MS })
      if (!gitOk(committed)) {
        // 훅의 출력은 stdout에도 온다 — 둘 다 보인다
        const said = [committed.stderr, committed.stdout].map((s) => s.trim()).filter(Boolean).join('\n')
        throw new Error(`커밋하지 못했습니다: ${committed.failure ? gitReason(committed) : (said || gitReason(committed))}`)
      }
    },

    /**
     * 폴더를 치운다 (spec FR-19). **그 폴더를 쥔 프로세스를 먼저 내려야 한다** — Windows에서는 잠긴 채 지우면 실패하면서도 내용이
     * 사라진다(spec 0-1). 끝난 뒤 git의 목록에 그 경로가 없으면 지운 것이다: 빈 폴더가 남았으면 한 번 더 지워 보고, 그래도 남으면
     * `leftover`로 알린다. 브랜치는 지우지 않는다.
     */
    async remove(repo: Repo, worktree: Worktree): Promise<{ leftover: string | null }> {
      await inRepo(repo, ['worktree', 'remove', '--force', worktree.path], { timeoutMs: SLOW_GIT_MS })
      if ((await registered(repo)).has(await canonKey(worktree.path))) {
        throw new Error(`worktree를 치우지 못했습니다: ${worktree.path}`)
      }
      if (!await isDir(worktree.path)) return { leftover: null }
      try {
        await rm(worktree.path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      } catch { /* 아래에서 남았는지 본다 */ }
      return { leftover: await isDir(worktree.path) ? worktree.path : null }
    },

    /** repo 폴더를 옮긴 뒤 worktree의 연결을 고친다 (spec FR-22). 고쳤으면 참 */
    async repair(repo: Repo): Promise<boolean> {
      return gitOk(await inRepo(repo, ['worktree', 'repair']))
    }
  }
}

export type WorktreeService = ReturnType<typeof createWorktreeService>

async function isDir(path: string): Promise<boolean> {
  try { return (await stat(path)).isDirectory() } catch { return false }
}

/**
 * 경로 비교용 — 있는 데까지 실제 경로로 풀고 정규형으로 접는다. git은 실제 경로를 말한다: Windows의 짧은 이름
 * (`RUNNER~1`)이나 심링크인 임시 폴더에서 글자 그대로 비교하면 같은 폴더를 다른 것으로 본다.
 */
async function canonKey(path: string): Promise<string> {
  let head = path
  const rest: string[] = []
  for (;;) {
    try {
      const real = await realpath(head)
      return pathKey(rest.length === 0 ? real : join(real, ...rest))
    } catch {
      const parent = dirname(head)
      if (parent === head) return pathKey(path)
      rest.unshift(basename(head))
      head = parent
    }
  }
}
