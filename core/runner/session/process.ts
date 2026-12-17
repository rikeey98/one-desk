import { existsSync, rmSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { taskkillTreeSync, terminate, readPgid } from '../terminate'
import type { SessionDeps, SessionSpec } from './types'

/** 실패 이유로 남기는 stderr 앞부분의 글자 수 */
export const STDERR_KEEP_CHARS = 2000

/** stderr의 앞부분만 쥔다 — 끝없이 쓰는 agent의 stderr를 전부 쥐지 않는다 */
export function collectStderr(child: ChildProcess): () => string {
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stderr.length < STDERR_KEEP_CHARS) stderr = (stderr + chunk.toString('utf8')).slice(0, STDERR_KEEP_CHARS)
  })
  return () => stderr
}

/**
 * spawn 오류의 글. cwd가 없어도 Node는 실행 파일 이름을 단 ENOENT를 낸다 — 멀쩡한 CLI를 탓하지 않게 진짜 원인을 말한다.
 */
export function spawnErrorMessage(err: Error, spec: Pick<SessionSpec, 'env' | 'cwd'>): string {
  const missingCwd = (err as NodeJS.ErrnoException).code === 'ENOENT' && spec.env.kind === 'host' && !existsSync(spec.cwd)
  return missingCwd ? `작업 디렉토리가 없습니다: ${spec.cwd}. 설정의 repo 탭에서 경로를 고치세요.` : err.message
}

/**
 * 세션 프로세스를 끝내는 두 길 — 취소·시간 초과의 비동기 트리 종료와 앱 종료의 동기 트리 종료.
 *
 * WSL에서 wsl.exe만 죽이면 안의 agent가 남는다 — 런처가 적은 그룹을 안에서 먼저 끝낸다 (wsl-support FR-18).
 * 앱 종료 경로는 전부 동기다: 돌아오기 전에 끝나 있어야 한다(conversation-fixes FR-18, `taskkillTreeSync`의 주석).
 */
export function createStopper(child: ChildProcess, spec: Pick<SessionSpec, 'env' | 'launcher'>, deps: SessionDeps) {
  const wsl = spec.env.kind === 'wsl' && spec.launcher
    ? { distro: spec.env.distro, pidfileHost: spec.launcher.pidfileHost }
    : null
  return {
    stop(): void {
      terminate(child, wsl ? { wsl: { ...wsl, killGroup: deps.killGroup } } : {})
    },
    stopSync(): void {
      if (wsl) {
        const pgid = readPgid(wsl.pidfileHost)
        if (pgid !== null) deps.killGroupSync(wsl.distro, pgid, 'KILL', () => {})
      }
      terminate(child, { killTree: taskkillTreeSync })
    },
    /** 런처가 적은 그룹 id는 프로세스와 함께 끝난다 (wsl-support FR-19). 부팅 때 디렉토리째 치우는 것이 그 짝이다 */
    cleanup(): void {
      if (spec.launcher) rmSync(spec.launcher.pidfileHost, { force: true })
    }
  }
}
