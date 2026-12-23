import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSetup, setupEnv, SETUP_TAIL_CHARS } from './setup'

const WIN = process.platform === 'win32'
const NODE = `"${process.execPath}"`
const dirs: string[] = []
const pids: number[] = []
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'one-desk-setup-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const pid of pids.splice(0)) { try { process.kill(pid) } catch { /* 이미 끝났다 */ } }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitUntil(pred: () => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) { if (pred()) return true; await sleep(25) }
  return pred()
}
const env = (): Record<string, string> => setupEnv(process.env, { repoPath: '/r', worktreePath: '/w', issueId: 'i1' })

/** 손자를 띄우고 그 pid를 파일에 적은 뒤 끝나지 않는 스크립트. Windows는 detached여야 옛 `child.kill()`로는 살아남는다 */
function parentScript(dir: string): { script: string; pidFile: string } {
  const pidFile = join(dir, 'grand.pid')
  const script = join(dir, 'parent.mjs')
  writeFileSync(script, [
    `import { spawn } from 'node:child_process'`,
    `import { writeFileSync } from 'node:fs'`,
    `const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: ${WIN} })`,
    `writeFileSync(${JSON.stringify(pidFile)}, String(g.pid))`,
    `setInterval(() => {}, 1000)`
  ].join('\n'))
  return { script, pidFile }
}

describe('runSetup (delegated-issues FR-15)', () => {
  it('0으로 끝나면 ok다', async () => {
    const result = await runSetup(`${NODE} -e "process.exit(0)"`, { cwd: makeDir(), env: env() }).result
    expect(result).toEqual({ ok: true })
  })

  it('실패하면 던지지 않고 종료 코드와 출력의 끝을 준다 — stdout과 stderr가 한 흐름이다', async () => {
    const result = await runSetup(
      `${NODE} -e "console.log('앞줄'); console.error('뒷줄'); process.exit(3)"`,
      { cwd: makeDir(), env: env() }
    ).result

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('준비 명령이 종료 코드 3로 끝났습니다')
    expect(result.tail).toContain('앞줄')
    expect(result.tail).toContain('뒷줄')
  })

  it(`출력은 끝 ${SETUP_TAIL_CHARS}자만 쥔다`, async () => {
    const result = await runSetup(
      `${NODE} -e "process.stdout.write('x'.repeat(90000) + 'END'); process.exit(1)"`,
      { cwd: makeDir(), env: env() }
    ).result

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.tail).toHaveLength(SETUP_TAIL_CHARS)
    expect(result.tail.endsWith('END')).toBe(true)
  })

  it('없는 명령도 던지지 않는다 — 셸이 실패로 끝낸다', async () => {
    const result = await runSetup('no-such-command-one-desk-xyz', { cwd: makeDir(), env: env() }).result
    expect(result.ok).toBe(false)
  })

  it('worktree에서 돌고 환경 변수 셋을 받는다', async () => {
    const dir = makeDir()
    const out = join(dir, 'out.json')
    writeFileSync(join(dir, 'probe.mjs'), [
      `import { writeFileSync } from 'node:fs'`,
      `writeFileSync(${JSON.stringify(out)}, JSON.stringify({ cwd: process.cwd(), repo: process.env.ONE_DESK_REPO_PATH, wt: process.env.ONE_DESK_WORKTREE_PATH, issue: process.env.ONE_DESK_ISSUE_ID }))`
    ].join('\n'))

    const result = await runSetup(`${NODE} probe.mjs`, {
      cwd: dir, env: setupEnv(process.env, { repoPath: '/repo 폴더', worktreePath: dir, issueId: 'issue-1' })
    }).result

    expect(result).toEqual({ ok: true })
    const seen = JSON.parse(readFileSync(out, 'utf8'))
    expect(seen).toMatchObject({ repo: '/repo 폴더', wt: dir, issue: 'issue-1' })
    expect(seen.cwd.toLowerCase()).toBe(dir.toLowerCase())
  })

  it('시간을 넘기면 트리째 끝낸다 — 명령이 띄운 손자까지', async () => {
    const dir = makeDir()
    const { script, pidFile } = parentScript(dir)

    const result = await runSetup(`${NODE} "${script}"`, { cwd: dir, env: env(), timeoutMs: 1500 }).result

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toContain('끝나지 않아 멈췄습니다')
    expect(existsSync(pidFile)).toBe(true)
    const grand = Number(readFileSync(pidFile, 'utf8'))
    pids.push(grand)
    expect(await waitUntil(() => !alive(grand), 5000)).toBe(true)
  }, 20_000)

  it('killSync는 도는 명령을 트리째 끝낸다 — 앱 종료 경로', async () => {
    const dir = makeDir()
    const { script, pidFile } = parentScript(dir)
    const handle = runSetup(`${NODE} "${script}"`, { cwd: dir, env: env() })
    expect(await waitUntil(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '', 10_000)).toBe(true)
    const grand = Number(readFileSync(pidFile, 'utf8'))
    pids.push(grand)

    handle.killSync()
    // Windows의 taskkill은 동기다 — 돌아온 순간 손자가 죽어 있어야 한다(앱이 곧바로 끝나도 남지 않는다). posix의 신호는 곧 닿는다
    if (WIN) expect(alive(grand)).toBe(false)
    else expect(await waitUntil(() => !alive(grand), 5000)).toBe(true)

    const result = await handle.result
    expect(result.ok).toBe(false)
  }, 20_000)

  it('끝난 명령의 killSync는 아무것도 하지 않는다', async () => {
    const handle = runSetup(`${NODE} -e "process.exit(0)"`, { cwd: makeDir(), env: env() })
    await handle.result
    expect(() => handle.killSync()).not.toThrow()
  })
})

describe('setupEnv', () => {
  it('앱의 변수를 걷고 셋을 더한다 — 사용자의 나머지 환경은 그대로다', () => {
    const made = setupEnv(
      { PATH: '/bin', ONE_DESK_AGENT_PATH: '/fake', ELECTRON_RUN_AS_NODE: '1', HOME: '/home/me' },
      { repoPath: '/r', worktreePath: '/w', issueId: 'i1' }
    )
    expect(made).toEqual({
      PATH: '/bin', HOME: '/home/me',
      ONE_DESK_REPO_PATH: '/r', ONE_DESK_WORKTREE_PATH: '/w', ONE_DESK_ISSUE_ID: 'i1'
    })
  })

  it('사용자의 TERM은 터미널용 값으로 덮이지 않는다', () => {
    expect(setupEnv({ TERM: 'dumb' }, { repoPath: '/r', worktreePath: '/w', issueId: 'i' })['TERM']).toBe('dumb')
  })
})
