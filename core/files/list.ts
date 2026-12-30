import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { HOST_ENV, type ProcessEnvSpec } from '../wsl/env'
import { runGit } from '../git/run'

/** 목록 상한. 넘으면 앞의 이만큼에서만 찾는다 (docs/sdlc/input-triggers/ §5-1) */
export const MAX_LISTED_FILES = 200_000
const DEFAULT_TIMEOUT_MS = 5_000

export type RepoFileList =
  | { ok: true; files: string[]; truncated: boolean }
  /** `notRepo`는 git이 "저장소가 아니다"라고 답했을 때만이다 — git이 없거나 시간 초과면 알 수 없다 */
  | { ok: false; reason: string; notRepo?: true }

export interface ListDeps {
  /** 어디서 띄우나 (wsl-support FR-25) — WSL repo면 그 distro의 git이고 Windows의 git은 찾지 않는다. 기본 host */
  env?: ProcessEnvSpec
  findGit?: () => Promise<string | null>
  spawn?: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess
  timeoutMs?: number
}

/**
 * repo의 파일 목록 — `git ls-files -co --exclude-standard -z` (FR-5).
 *
 * 추적 중이거나, 추적하지 않았지만 무시되지 않은 파일이다. **피커와 멘션 해석이 같은 이 함수를
 * 쓴다** — 둘이 다르면 피커에 없는 `.env`가 손으로 치면 실린다(spec §7의 3). `-z`는 한글 파일명이
 * `"\354…"`로 인용되지 않게 한다. **비동기로 띄운다** — 메인 프로세스의 MCP 서버를 멈추지 않게
 * (CLAUDE.md의 동기 실행 함정, NFR-3). **던지지 않는다** — 이유를 `ok: false`로 돌려준다.
 */
export async function listRepoFiles(root: string, deps: ListDeps = {}): Promise<RepoFileList> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  // git을 띄우는 자리는 `core/git/run.ts` 하나다 (delegated-issues FR-14) — 찾기·실행 환경·사용자 환경이 거기 있다
  const result = await runGit({ env: deps.env ?? HOST_ENV, cwd: root }, ['ls-files', '-co', '--exclude-standard', '-z'], {
    timeoutMs,
    ...(deps.findGit ? { findGit: deps.findGit } : {}),
    ...(deps.spawn ? { spawn: deps.spawn } : {})
  })
  if (result.failure) {
    if (result.failure.kind === 'not-found') return { ok: false, reason: 'git 실행 파일을 찾을 수 없습니다' }
    if (result.failure.kind === 'timeout') return { ok: false, reason: `git이 ${timeoutMs}ms 안에 파일 목록을 주지 않았습니다` }
    return { ok: false, reason: `git을 띄우지 못했습니다: ${result.failure.message}` }
  }
  if (result.code !== 0) {
    if (/not a git repository/i.test(result.stderr)) {
      return { ok: false, reason: 'git 저장소가 아니라 파일 목록을 만들 수 없습니다', notRepo: true }
    }
    const first = result.stderr.trim().split('\n')[0] ?? ''
    return { ok: false, reason: `git이 파일 목록을 주지 못했습니다${first ? `: ${first}` : ''}` }
  }
  const all = result.stdout.split('\0').filter(Boolean)
  return {
    ok: true,
    files: all.length > MAX_LISTED_FILES ? all.slice(0, MAX_LISTED_FILES) : all,
    truncated: all.length > MAX_LISTED_FILES
  }
}

/**
 * git이 무시하는 것 — 폴더 칸만 쓴다 (docs/sdlc/folder-view/ FR-2). 폴더째 무시되면 `--directory`가 안을 훑지 않고 `node_modules/`처럼
 * 끝에 `/`를 붙여 이름만 준다. 못 얻으면 빈 목록이다 — 트리는 추적 중인 파일로 선다.
 */
export async function listIgnored(root: string, deps: ListDeps = {}): Promise<string[]> {
  const result = await runGit(
    { env: deps.env ?? HOST_ENV, cwd: root },
    ['ls-files', '-oi', '--exclude-standard', '--directory', '-z'],
    {
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      ...(deps.findGit ? { findGit: deps.findGit } : {}),
      ...(deps.spawn ? { spawn: deps.spawn } : {})
    }
  )
  if (result.failure || result.code !== 0) return []
  return result.stdout.split('\0').filter(Boolean).slice(0, MAX_LISTED_FILES)
}
