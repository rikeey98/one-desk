/**
 * 진짜 claude가 대화 동안 떠 있는 프로세스로 도는지 본다 (docs/sdlc/agent-sessions/ spec FR-3·FR-8). **기본적으로 건너뛴다.**
 *
 * `ONE_DESK_REAL_CLI=1 pnpm test realCli`로 돌린다 — claude 설치와 로그인이 필요하고 모델을 네 번 부른다(haiku).
 *
 * **이 파일이 있는 이유:** 가짜 CLI는 우리가 읽은 대로만 말한다. "한 프로세스가 두 턴을 받고 앞 턴을 기억한다"와 "멈추라는 말에
 * 프로세스는 남고 그 턴만 끝난다"는 진짜 CLI의 약속이고, 판이 오르면 조용히 바뀔 수 있다(9월의 claude는 `result` 뒤에
 * 백그라운드 작업을 죽였고 11월의 claude는 기다린다 — background-wait). 실측 스크립트가 아니라 **앱의 세션 코드**를 통과시킨다.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RunEventInit } from '@shared/events'
import { claudeCodeAdapter } from '../adapters/claudeCode'
import { HOST_ENV } from '../../wsl/env'
import type { AgentSession, SessionSpec, TurnEnd } from './types'

const ENABLED = process.env['ONE_DESK_REAL_CLI'] === '1'
const WORD = 'HERON-7731'

const open: AgentSession[] = []
const dirs: string[] = []

afterEach(async () => {
  // 빨개져도 프로세스를 남기지 않는다 — 살려 두면 임시 폴더를 못 지운다(Windows)
  await Promise.all(open.splice(0).map((session) => new Promise<void>((done) => {
    session.onExit(done)
    session.dispose('kill')
  })))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const isAlive = (pid: number | undefined): boolean => {
  if (pid === undefined) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

interface Turned { end: TurnEnd; events: RunEventInit[]; answer: string | null }

/** 한 턴을 돌린다. `stopAfterMs`가 있으면 그만큼 뒤에 멈추라고 한다 */
async function turn(session: AgentSession, runId: string, prompt: string, stopAfterMs?: number): Promise<Turned> {
  const events: RunEventInit[] = []
  const timer = stopAfterMs === undefined ? null : setTimeout(() => session.interrupt(), stopAfterMs)
  const end = await session.runTurn({ runId, prompt, model: 'haiku', effort: null }, {
    rawLine: () => {},
    event: (e) => { events.push(e) },
    planUsage: () => {}
  })
  if (timer) clearTimeout(timer)
  const result = events.findLast((e) => e.type === 'result')
  return { end, events, answer: result?.type === 'result' ? result.resultText : null }
}

describe.skipIf(!ENABLED)('진짜 claude — 대화 동안 떠 있는 프로세스', () => {
  it('두 턴이 한 프로세스에서 돌고 둘째 턴이 첫 턴을 기억한다 — 멈춘 뒤에도 그 프로세스가 다음 턴을 받는다', async () => {
    const pre = await claudeCodeAdapter.preflight(null)
    if (!pre.ok || !pre.executable) throw new Error(`claude를 쓸 수 없습니다: ${pre.reason}`)
    const dir = mkdtempSync(join(tmpdir(), 'one-desk-realsession-'))
    dirs.push(dir)
    const spec: SessionSpec = {
      conversationId: 'c-real', instanceId: 'i-real', agentKind: 'claude-code', executable: pre.executable, env: HOST_ENV,
      cwd: dir, permission: 'read_only', dialect: null, model: 'haiku', effort: null, resumeSessionId: null, mcp: null
    }
    const errors: string[] = []
    const session = await claudeCodeAdapter.openSession(spec, {
      onError: (message) => { errors.push(message) }, killGroup: () => {}, killGroupSync: () => {}
    })
    open.push(session)

    const first = await turn(session, 'r-1', `Remember this code word: ${WORD}. Reply with only OK.`)
    expect(first.end).toMatchObject({ kind: 'reported', exitCode: null })
    const pid = session.pid
    expect(isAlive(pid)).toBe(true)

    // 새 프로세스였다면 앞 턴을 모른다 — `--resume`도 주지 않았다
    const second = await turn(session, 'r-2', 'What was the code word? Reply with only the code word.')
    expect(second.answer).toContain(WORD)
    expect(session.pid).toBe(pid)
    expect(second.events.every((e) => e.runId === 'r-2')).toBe(true)

    // 긴 답을 쓰는 도중에 멈춘다 — 턴만 끝나고 프로세스는 남는다 (FR-8)
    const started = Date.now()
    const stopped = await turn(session, 'r-3', 'Write a 3000-word essay about herons. Do not use any tools.', 3000)
    expect(stopped.end.kind).toBe('reported')
    // 멈추지 않았다면 3000단어를 다 쓴다 — haiku로도 20초를 넘는다
    expect(Date.now() - started).toBeLessThan(15_000)
    expect(isAlive(pid)).toBe(true)

    const fourth = await turn(session, 'r-4', 'Reply with only the code word again.')
    expect(fourth.answer).toContain(WORD)
    expect(session.pid).toBe(pid)
    expect(errors).toEqual([])
  }, 240_000)
})
