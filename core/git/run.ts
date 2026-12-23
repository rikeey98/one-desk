import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { findExecutable } from '../runner/executable'
import { userProcessEnv } from '../runner/userEnv'
import type { ProcessEnvSpec } from '../wsl/env'
import { wrapForEnv } from '../wsl/launch'

/** 조회 하나의 기본 시간 상한. 파일 목록(`listRepoFiles`)은 제 값을 넘긴다 */
export const GIT_TIMEOUT_MS = 30_000

/** git이 답하기 전에 끊긴 까닭 — 종료 코드가 없다 */
export type GitFailure =
  | { kind: 'not-found' }
  | { kind: 'spawn'; message: string }
  | { kind: 'timeout'; timeoutMs: number }

export interface GitResult {
  /** 끝난 git의 종료 코드. `failure`가 있으면 null */
  code: number | null
  stdout: string
  stderr: string
  failure: GitFailure | null
}

export interface GitOptions {
  timeoutMs?: number
  /** git에 더 얹는 환경 변수 — 임시 색인(`GIT_INDEX_FILE`) 같은 것. host에서만 닿는다 */
  extraEnv?: Record<string, string>
  /** 테스트가 바꿔 끼운다 */
  findGit?: () => Promise<string | null>
  spawn?: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess
}

/**
 * git을 띄우는 **한 자리** (`docs/sdlc/delegated-issues/` spec FR-14). 파일 목록(`core/files/list.ts`)과 worktree 서비스가 같이 쓴다 —
 * 찾는 법·실행 환경(WSL repo면 그 distro의 git)·사용자 환경·시간 상한이 두 벌이 되지 않게.
 *
 * **비동기로 띄운다** — 메인 프로세스에 MCP 서버가 같이 있어 동기 실행은 그것을 멈춘다(CLAUDE.md의 `execFileSync` 함정).
 * **던지지 않는다** — 못 띄운 까닭은 `failure`로, git이 거절한 것은 `code`로 돌려준다. **git의 글을 읽어 판정하지 않는다**: 문구는 판과
 * 로캘을 탄다. 부르는 쪽은 종료 코드와 porcelain 출력만 본다.
 */
export async function runGit(
  target: { env: ProcessEnvSpec; cwd: string },
  args: readonly string[],
  opts: GitOptions = {}
): Promise<GitResult> {
  const failed = (failure: GitFailure): GitResult => ({ code: null, stdout: '', stderr: '', failure })
  // WSL repo는 그 distro 안의 `git`이다 — Windows PATH를 뒤지지 않는다(wsl-support FR-25). 런처·pidfile 없이 — 짧은 조회다
  const git = target.env.kind === 'wsl' ? 'git' : await (opts.findGit ?? (() => findExecutable('git')))()
  if (!git) return failed({ kind: 'not-found' })
  const spawn = opts.spawn ?? nodeSpawn
  const timeoutMs = opts.timeoutMs ?? GIT_TIMEOUT_MS
  let launch
  try {
    launch = wrapForEnv(target.env, git, [...args], { cwd: target.cwd })
  } catch (err) {
    return failed({ kind: 'spawn', message: messageOf(err) })
  }

  return new Promise<GitResult>((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(launch.cmd, launch.args, {
        cwd: launch.cwd,
        // 사용자가 띄운 git과 같은 환경 — 리눅스 패키지에서는 사용자의 LD_LIBRARY_PATH가 돌아온다(linux-launch-env)
        env: { ...userProcessEnv(process.env), ...opts.extraEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
    } catch (err) {
      resolve(failed({ kind: 'spawn', message: messageOf(err) }))
      return
    }

    const out: Buffer[] = []
    const err: Buffer[] = []
    let settled = false
    const settle = (result: GitResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      settle(failed({ kind: 'timeout', timeoutMs }))
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => { out.push(chunk) })
    child.stderr?.on('data', (chunk: Buffer) => { err.push(chunk) })
    child.on('error', (e) => settle(failed({ kind: 'spawn', message: e.message })))
    child.on('close', (code) => settle({
      code: code ?? 1,
      stdout: Buffer.concat(out).toString('utf8'),
      stderr: Buffer.concat(err).toString('utf8'),
      failure: null
    }))
  })
}

/** 끝까지 돌았고 git이 0으로 끝났다 */
export function gitOk(result: GitResult): boolean {
  return result.failure === null && result.code === 0
}

/** 사람에게 보일 한 줄 — 못 띄운 까닭, 아니면 stderr의 첫 줄(없으면 종료 코드) */
export function gitReason(result: GitResult): string {
  if (result.failure) {
    if (result.failure.kind === 'not-found') return 'git 실행 파일을 찾을 수 없습니다'
    if (result.failure.kind === 'timeout') return `git이 ${result.failure.timeoutMs}ms 안에 끝나지 않았습니다`
    return `git을 띄우지 못했습니다: ${result.failure.message}`
  }
  const first = result.stderr.trim().split('\n')[0]?.trim() ?? ''
  return first !== '' ? first : `git이 종료 코드 ${result.code}로 끝났습니다`
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
