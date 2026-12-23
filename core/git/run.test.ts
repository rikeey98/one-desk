import { describe, it, expect, afterEach } from 'vitest'
import { spawn as nodeSpawn, execFileSync, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitOk, gitReason, runGit } from './run'
import { HOST_ENV } from '../wsl/env'

const dirs: string[] = []
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'one-desk-git-'))
  dirs.push(dir)
  return dir
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

describe('runGit (delegated-issues FR-14)', () => {
  it('끝난 git의 종료 코드와 출력을 돌려준다', async () => {
    const dir = makeDir()
    execFileSync('git', ['init', '-q'], { cwd: dir })

    const result = await runGit({ env: HOST_ENV, cwd: dir }, ['rev-parse', '--is-inside-work-tree'])

    expect(result.failure).toBeNull()
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe('true')
    expect(gitOk(result)).toBe(true)
  })

  it('git이 거절하면 던지지 않고 0이 아닌 코드를 준다', async () => {
    // 커밋이 없는 repo의 HEAD — 종료 코드로만 판정한다(문구를 읽지 않는다)
    const dir = makeDir()
    execFileSync('git', ['init', '-q'], { cwd: dir })

    const result = await runGit({ env: HOST_ENV, cwd: dir }, ['rev-parse', '--verify', '-q', 'HEAD'])

    expect(result.failure).toBeNull()
    expect(result.code).not.toBe(0)
    expect(gitOk(result)).toBe(false)
  })

  it('git을 못 찾으면 not-found다', async () => {
    const result = await runGit({ env: HOST_ENV, cwd: makeDir() }, ['status'], { findGit: async () => null })

    expect(result).toEqual({ code: null, stdout: '', stderr: '', failure: { kind: 'not-found' } })
    expect(gitReason(result)).toBe('git 실행 파일을 찾을 수 없습니다')
  })

  it('시간 안에 끝나지 않으면 프로세스를 죽이고 timeout이다', async () => {
    let killed = false
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: new EventEmitter(),
      kill: () => { killed = true; return true }
    })

    const result = await runGit({ env: HOST_ENV, cwd: makeDir() }, ['status'], {
      findGit: async () => 'git', spawn: () => child as unknown as ChildProcess, timeoutMs: 40
    })

    expect(result.failure).toEqual({ kind: 'timeout', timeoutMs: 40 })
    expect(killed).toBe(true)
    expect(gitReason(result)).toContain('40ms')
  })

  it('spawn이 던져도 던지지 않는다', async () => {
    const result = await runGit({ env: HOST_ENV, cwd: makeDir() }, ['status'], {
      findGit: async () => 'git', spawn: () => { throw new Error('EPERM') }
    })

    expect(result.failure).toEqual({ kind: 'spawn', message: 'EPERM' })
  })

  it('extraEnv는 사용자 환경 위에 얹힌다 — 임시 색인을 넘기는 길이다', async () => {
    let seen: SpawnOptions | null = null
    const result = await runGit({ env: HOST_ENV, cwd: makeDir() }, ['--version'], {
      extraEnv: { GIT_INDEX_FILE: '/tmp/idx' },
      spawn: (cmd, args, opts) => { seen = opts; return nodeSpawn(cmd, args, opts) }
    })

    expect(gitOk(result)).toBe(true)
    const env = (seen as SpawnOptions | null)?.env ?? {}
    expect(env['GIT_INDEX_FILE']).toBe('/tmp/idx')
    // 사용자 환경이 통째로 바뀌지 않았다
    expect(env['PATH'] ?? env['Path']).toBeTruthy()
  })

  it('gitReason은 stderr의 첫 줄을, 없으면 종료 코드를 말한다', () => {
    expect(gitReason({ code: 128, stdout: '', stderr: 'fatal: 첫 줄\n둘째 줄\n', failure: null })).toBe('fatal: 첫 줄')
    expect(gitReason({ code: 3, stdout: '', stderr: '', failure: null })).toBe('git이 종료 코드 3로 끝났습니다')
  })
})
