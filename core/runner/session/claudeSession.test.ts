import { describe, it, expect, vi, afterEach } from 'vitest'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { claudeCodeAdapter, claudeSessionCommand } from '../adapters/claudeCode'
import { HOST_ENV } from '../../wsl/env'
import type { RunEventInit } from '@shared/events'
import { createClaudeSession, type ClaudeCodec, type ClaudeSessionTiming } from './claudeSession'
import type { AgentSession, SessionSpec, TurnSink } from './types'

const HERE = dirname(fileURLToPath(import.meta.url))
const FAKE = resolve(HERE, '../fixtures/fake-claude.mjs')

const CODEC: ClaudeCodec = {
  command: claudeSessionCommand,
  parseLine: (line, runId) => claudeCodeAdapter.parseLine(line, runId),
  parsePlanUsage: (line) => claudeCodeAdapter.parsePlanUsage(line)
}

const open: AgentSession[] = []
const dirs: string[] = []
const savedEnv = new Map<string, string | undefined>()

function setEnv(vars: Record<string, string>): void {
  for (const [key, value] of Object.entries(vars)) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
    process.env[key] = value
  }
}

afterEach(async () => {
  // 테스트가 빨개져도 프로세스를 남기지 않는다
  await Promise.all(open.splice(0).map((session) => new Promise<void>((done) => {
    session.onExit(done)
    session.dispose('kill')
  })))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnv.clear()
})

function sessionSpec(extraArgs: string[]): SessionSpec {
  return {
    conversationId: 'c-1', instanceId: 'i-1', agentKind: 'claude-code', executable: process.execPath, env: HOST_ENV,
    cwd: process.cwd(), permission: 'edit', dialect: null, model: null, effort: null, resumeSessionId: null, mcp: null,
    extraArgs
  }
}

function start(extraArgs: string[], timing: ClaudeSessionTiming = {}) {
  const errors: string[] = []
  const session = createClaudeSession(CODEC, sessionSpec(extraArgs), {
    onError: (message) => { errors.push(message) },
    killGroup: () => {},
    killGroupSync: () => {}
  }, timing)
  open.push(session)
  return { session, errors }
}

function fake(scenario: string, timing: ClaudeSessionTiming = {}) {
  return start([FAKE, '--scenario', scenario], timing)
}

/** 그 자리에서 쓴 가짜 CLI — 가짜 claude가 흉내내지 않는 순서를 본다 */
function script(body: string, timing: ClaudeSessionTiming = {}) {
  const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-claude-session-'))
  dirs.push(dir)
  const path = resolve(dir, 'cli.mjs')
  writeFileSync(path, [
    "const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
    "const init = () => emit({ type: 'system', subtype: 'init', session_id: 's', model: 'm' })",
    "const text = (t) => emit({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } })",
    "const result = (t, extra = {}) => emit({ type: 'result', subtype: 'success', is_error: false, result: t, session_id: 's', ...extra })",
    "const bg = (n) => emit({ type: 'system', subtype: 'background_tasks_changed', tasks: Array.from({ length: n }, (_, i) => ({ task_id: 't' + i })) })",
    'let turns = 0',
    "let buffer = ''",
    'process.stdin.resume()',
    "process.stdin.on('data', (chunk) => {",
    '  buffer += chunk',
    "  const parts = buffer.split('\\n')",
    '  buffer = parts.pop()',
    '  for (const part of parts) { if (part.trim()) onLine(JSON.parse(part)) }',
    '})',
    body
  ].join('\n'))
  return start([path], timing)
}

function collector() {
  const events: RunEventInit[] = []
  const raw: string[] = []
  const reasons: boolean[] = []
  const sink: TurnSink = {
    rawLine: (line) => { raw.push(line) },
    event: (event, failureReason) => { events.push(event); reasons.push(failureReason) },
    planUsage: () => {}
  }
  const texts = () => events.flatMap((e) => (e.type === 'text' ? [e.text] : []))
  const results = () => events.flatMap((e) => (e.type === 'result' ? [e.resultText] : []))
  return { sink, events, raw, reasons, texts, results }
}

const turn = (runId: string, prompt = '지시') => ({ runId, prompt, model: null, effort: null })
const exited = (session: AgentSession) => new Promise<void>((done) => session.onExit(done))
const pidOf = (text: string | undefined) => /pid:(\d+)/.exec(text ?? '')?.[1]

describe('claude 세션 — 대화 하나에 프로세스 하나 (agent-sessions FR-3)', () => {
  it('두 턴이 한 프로세스에서 돈다 — 턴은 result 줄에서 끝나고 프로세스는 남는다', async () => {
    setEnv({ ONE_DESK_FAKE_PID: '1' })
    const { session } = fake('success')
    const first = collector()
    const second = collector()

    const a = await session.runTurn(turn('r-1'), first.sink)
    const b = await session.runTurn(turn('r-2'), second.sink)

    expect(a).toEqual({ kind: 'reported', status: null, exitCode: null, stderr: '' })
    expect(b.kind).toBe('reported')
    // 같은 프로세스다
    expect(pidOf(first.results()[0])).toBe(String(session.pid))
    expect(pidOf(second.results()[0])).toBe(String(session.pid))
    // 턴마다 제 줄만 받는다 — 이벤트의 runId도 그 턴의 것이다
    expect(first.events.every((e) => e.runId === 'r-1')).toBe(true)
    expect(second.events.every((e) => e.runId === 'r-2')).toBe(true)
    expect(second.texts()).toEqual(['작업 중'])
  })

  it('조립한 지시가 사용자 메시지의 글 그대로 간다 (FR-18)', async () => {
    const { session } = script(`
      function onLine(message) {
        init()
        result(JSON.stringify(message))
      }`)
    const got = collector()
    await session.runTurn(turn('r-1', '첫 줄\n둘째 줄 "따옴표"'), got.sink)
    expect(JSON.parse(got.results()[0]!)).toEqual({
      type: 'user', message: { role: 'user', content: '첫 줄\n둘째 줄 "따옴표"' }, parent_tool_use_id: null, session_id: ''
    })
  })

  it('원본 줄은 파싱 전에 받은 그대로 넘긴다 — 어댑터가 버리는 줄도', async () => {
    const { session } = script(`
      function onLine() {
        init()
        emit({ type: 'stream_event', nothing: true })
        result('끝')
      }`)
    const got = collector()
    await session.runTurn(turn('r-1'), got.sink)
    expect(got.raw.map((line) => (JSON.parse(line) as { type: string }).type)).toEqual(['system', 'stream_event', 'result'])
  })

  it('CLI가 실패를 보고해도 턴만 끝난다 — 다음 턴이 같은 프로세스에서 돈다', async () => {
    const { session } = fake('fail')
    const first = collector()
    const end = await session.runTurn(turn('r-1'), first.sink)
    expect(end.kind).toBe('reported')
    expect(first.events.find((e) => e.type === 'result')).toMatchObject({ status: 'failed' })
    const second = await session.runTurn(turn('r-2'), collector().sink)
    expect(second.kind).toBe('reported')
  })
})

describe('claude 세션 — 멈추기 (FR-8)', () => {
  it('interrupt는 도는 턴만 끝낸다 — 프로세스는 남아 다음 턴을 받는다', async () => {
    setEnv({ ONE_DESK_FAKE_PID: '1' })
    const { session } = fake('hang')
    const first = collector()
    const running = session.runTurn(turn('r-1'), first.sink)
    await vi.waitFor(() => expect(first.events.some((e) => e.type === 'session')).toBe(true))

    session.interrupt()
    const end = await running

    expect(end).toEqual({ kind: 'reported', status: null, exitCode: null, stderr: '' })
    // CLI는 멈춘 턴을 실패로 보고한다 — 취소로 읽는 것은 manager다
    expect(first.events.find((e) => e.type === 'result')).toMatchObject({ status: 'failed' })

    // 같은 프로세스가 다음 턴을 받는다 (가짜의 hang은 다시 매달린다 — 받았다는 것은 init으로 안다)
    const second = collector()
    const next = session.runTurn(turn('r-2'), second.sink)
    await vi.waitFor(() => expect(second.events.some((e) => e.type === 'session')).toBe(true))
    session.interrupt()
    await next
  })

  it('턴이 없으면 interrupt는 아무것도 하지 않는다', async () => {
    const { session } = fake('success')
    session.interrupt()
    const end = await session.runTurn(turn('r-1'), collector().sink)
    expect(end.kind).toBe('reported')
  })

  it('멈춘 턴에 백그라운드 작업이 남았으면 그 프로세스를 다시 쓰지 말라고 알린다', async () => {
    // 남은 작업이 끝나면 CLI가 시키지 않은 턴을 돈다 — 다음 턴의 줄과 섞인다
    const { session } = script(`
      function onLine(message) {
        if (message.type === 'control_request') { emit({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 's' }); return }
        init()
        bg(1)
      }`)
    const got = collector()
    const running = session.runTurn(turn('r-1'), got.sink)
    await vi.waitFor(() => expect(got.events.some((e) => e.type === 'notice')).toBe(true))
    session.interrupt()
    expect(await running).toMatchObject({ kind: 'reported', retire: true })
  })
})

describe('claude 세션 — 백그라운드 작업을 기다리는 턴 (FR-3, background-wait)', () => {
  it('result가 와도 작업이 남았으면 열어 두고, 뒤따른 턴의 result에서 끝낸다', async () => {
    setEnv({ ONE_DESK_FAKE_SCRIPT: 'background', ONE_DESK_FAKE_BG_MS: '400' })
    const { session } = fake('success')
    const got = collector()
    let done = false
    const running = session.runTurn(turn('r-1'), got.sink).then((end) => { done = true; return end })

    await vi.waitFor(() => expect(got.results()).toEqual(['dev 서버를 띄웠습니다.']))
    // 답은 왔지만 턴은 끝나지 않았다
    await new Promise((r) => setTimeout(r, 100))
    expect(done).toBe(false)

    const end = await running
    expect(end.kind).toBe('reported')
    expect(got.results()).toEqual(['dev 서버를 띄웠습니다.', 'dev 서버가 종료 코드 0으로 끝났습니다.'])
    // 둘째 result까지 한 턴이다 — 다음 턴은 깨끗하게 시작한다
    setEnv({ ONE_DESK_FAKE_SCRIPT: '' })
  })

  it('작업이 다 끝났는데 뒤따르는 턴이 오지 않으면 기다리다 끝낸다', async () => {
    const { session } = script(`
      function onLine() {
        init(); bg(1); result('띄웠습니다')
        setTimeout(() => bg(0), 100)
      }`, { backgroundFallbackMs: 200 })
    const got = collector()
    const started = Date.now()
    const end = await session.runTurn(turn('r-1'), got.sink)
    expect(end.kind).toBe('reported')
    // 작업이 끝난 뒤(100ms) 유예(200ms)를 채웠다
    expect(Date.now() - started).toBeGreaterThanOrEqual(280)
    expect(got.results()).toEqual(['띄웠습니다'])
  })

  it('뒤따르는 턴이 시작하면 유예로 끊지 않고 그 result를 기다린다', async () => {
    const { session } = script(`
      function onLine() {
        init(); bg(1); result('띄웠습니다')
        setTimeout(() => { bg(0); init(); text('끝났네요') }, 50)
        setTimeout(() => result('끝났습니다'), 400)
      }`, { backgroundFallbackMs: 100 })
    const got = collector()
    await session.runTurn(turn('r-1'), got.sink)
    expect(got.results()).toEqual(['띄웠습니다', '끝났습니다'])
  })
})

describe('claude 세션 — 턴 밖의 줄 (FR-7)', () => {
  it('턴 밖에서 온 result는 어느 턴에도 넘기지 않고 onError로 알린다', async () => {
    const { session, errors } = script(`
      function onLine() {
        turns += 1
        init(); result('답 ' + turns)
        if (turns === 1) setTimeout(() => { init(); text('혼잣말'); result('시키지 않은 답') }, 50)
      }`)
    const first = collector()
    await session.runTurn(turn('r-1'), first.sink)
    await vi.waitFor(() => expect(errors).toHaveLength(1))
    expect(errors[0]).toContain('턴 밖에서 result가 왔습니다')

    const second = collector()
    await session.runTurn(turn('r-2'), second.sink)
    expect(first.results()).toEqual(['답 1'])
    expect(second.results()).toEqual(['답 2'])
    expect(second.texts()).toEqual([])
  })

  it('CLI가 시키지 않은 턴을 도는 중에 보낸 지시는 그 턴이 끝난 뒤의 줄부터 받는다', async () => {
    // 진짜 CLI는 도는 중에 온 메시지를 줄 세웠다가 앞 턴의 result 뒤에 돈다 (2.1.330 실측)
    const { session, errors } = script(`
      let stray = false
      let queued = false
      function answer() { init(); result('내 답') }
      function onLine() {
        turns += 1
        if (turns === 1) {
          init(); result('첫 답')
          setTimeout(() => { stray = true; init(); text('혼잣말') }, 30)
          setTimeout(() => { result('시키지 않은 답'); stray = false; if (queued) answer() }, 300)
          return
        }
        if (stray) queued = true
        else answer()
      }`)
    await session.runTurn(turn('r-1'), collector().sink)
    // 시키지 않은 턴이 시작하기를 기다렸다가 보낸다
    await new Promise((r) => setTimeout(r, 120))
    const second = collector()
    await session.runTurn(turn('r-2'), second.sink)
    expect(second.results()).toEqual(['내 답'])
    expect(second.texts()).toEqual([])
    expect(errors.some((message) => message.includes('턴 밖에서 result'))).toBe(true)
  })
})

describe('claude 세션 — 프로세스의 끝 (FR-4·9)', () => {
  it('턴 도중에 죽으면 died로 끝난다 — 종료 코드와 함께', async () => {
    const { session } = fake('die')
    const got = collector()
    const end = await session.runTurn(turn('r-1'), got.sink)
    expect(end).toMatchObject({ kind: 'died', exitCode: 3 })
    expect(got.texts()).toEqual(['작업 중'])
    await exited(session)
    // 죽은 프로세스에 턴을 보내면 곧바로 died다 — 매달리지 않는다
    expect(await session.runTurn(turn('r-2'), collector().sink)).toMatchObject({ kind: 'died', exitCode: 3 })
  })

  it('실패를 보고한 턴은 닫기 전에 stderr를 잠깐 기다린다 — 실패 이유가 거기 있다', async () => {
    // result(stdout)와 stderr는 다른 파이프라 순서가 없다. 곧바로 닫으면 이유 없는 실패가 된다
    const { session } = script(`
      function onLine() {
        init()
        emit({ type: 'result', subtype: 'error', is_error: true, result: '실패', session_id: 's' })
        setTimeout(() => process.stderr.write('게이트웨이가 403을 돌려줬다'), 30)
      }`)
    const end = await session.runTurn(turn('r-1'), collector().sink)
    expect(end).toEqual({ kind: 'reported', status: null, exitCode: null, stderr: '게이트웨이가 403을 돌려줬다' })
  })

  it('성공한 턴은 기다리지 않고 닫는다', async () => {
    const { session } = script(`
      function onLine() { init(); result('끝') }`, { stderrSettleMs: 60_000 })
    expect((await session.runTurn(turn('r-1'), collector().sink)).kind).toBe('reported')
  })

  it('정리해서 내리면(graceful) stdin을 닫는 것으로 끝난다', async () => {
    const { session } = fake('success')
    await session.runTurn(turn('r-1'), collector().sink)
    const gone = exited(session)
    session.dispose('graceful')
    await gone
  })

  it('stdin을 닫아도 끝나지 않으면 유예 뒤에 끝낸다', async () => {
    const { session } = script(`
      setInterval(() => {}, 1000)
      function onLine() { init(); result('끝') }`, { disposeGraceMs: 150 })
    await session.runTurn(turn('r-1'), collector().sink)
    const gone = exited(session)
    const started = Date.now()
    session.dispose('graceful')
    await gone
    expect(Date.now() - started).toBeGreaterThanOrEqual(140)
  })

  it('띄우지 못하면 첫 턴이 그 이유를 실패 이유로 내고 died로 끝난다', async () => {
    const errors: string[] = []
    const session = createClaudeSession(CODEC, { ...sessionSpec([]), executable: resolve(tmpdir(), 'one-desk-no-such-cli.exe') }, {
      onError: (message) => { errors.push(message) }, killGroup: () => {}, killGroupSync: () => {}
    })
    open.push(session)
    const got = collector()
    const end = await session.runTurn(turn('r-1'), got.sink)
    expect(end.kind).toBe('died')
    const index = got.events.findIndex((e) => e.type === 'error')
    expect(index).toBeGreaterThanOrEqual(0)
    // spawn 오류는 어댑터와 무관하게 실패 이유다
    expect(got.reasons[index]).toBe(true)
  })
})

describe('claude 세션 — 턴마다의 비용 (FR-26a)', () => {
  const costs = (events: RunEventInit[]) => events.flatMap((e) => (e.type === 'usage' && e.usage.costUsd !== null ? [e.usage.costUsd] : []))

  it('턴마다의 필드가 있으면 그것을 읽는다 — 누적 total_cost_usd가 아니다', async () => {
    const { session } = script(`
      function onLine() {
        turns += 1
        init()
        result('답', {
          usage: { input_tokens: 1, output_tokens: 1 },
          total_cost_usd: turns * 10,
          modelUsage: { m: { costUSD: turns * 10, contextWindow: 200000 } },
          model_usage_since_last_result: { m: { costUSD: turns === 1 ? 0.25 : 0.5, contextWindow: 200000 }, h: { costUSD: 0.125, contextWindow: 200000 } }
        })
      }`)
    const first = collector()
    const second = collector()
    await session.runTurn(turn('r-1'), first.sink)
    await session.runTurn(turn('r-2'), second.sink)
    expect(costs(first.events)).toEqual([0.375])
    expect(costs(second.events)).toEqual([0.625])
  })

  it('그 필드가 없는 판이면 누적의 차를 낸다', async () => {
    const { session } = script(`
      function onLine() {
        turns += 1
        init()
        result('답', { usage: { input_tokens: 1, output_tokens: 1 }, total_cost_usd: turns === 1 ? 0.5 : 1.25 })
      }`)
    const first = collector()
    const second = collector()
    await session.runTurn(turn('r-1'), first.sink)
    await session.runTurn(turn('r-2'), second.sink)
    expect(costs(first.events)).toEqual([0.5])
    expect(costs(second.events)).toEqual([0.75])
  })
})

describe('claude 세션의 명령 (FR-25)', () => {
  it('지금 인자에 --input-format stream-json 하나만 는다', () => {
    const spec: SessionSpec = {
      ...sessionSpec([]), executable: '/bin/claude', permission: 'read_only', model: 'opus', effort: 'high', resumeSessionId: 'sess-1',
      mcp: { serverName: 'onedesk', configFile: '/tmp/i.json', token: 't', url: 'http://127.0.0.1:1/mcp' }
    }
    const oneShot = claudeCodeAdapter.buildCommand({
      runId: 'r', prompt: 'p', executable: spec.executable, cwd: spec.cwd, permission: spec.permission,
      dialect: spec.dialect, model: spec.model, effort: spec.effort, resumeSessionId: spec.resumeSessionId, mcp: spec.mcp
    })
    const session = claudeSessionCommand(spec)
    const added = session.args.filter((arg) => !oneShot.args.includes(arg))
    expect(added).toEqual(['--input-format'])
    expect(session.args.slice(session.args.indexOf('--input-format'), session.args.indexOf('--input-format') + 2)).toEqual(['--input-format', 'stream-json'])
    // 나머지는 순서까지 같다
    expect(session.args.filter((_, i) => i !== session.args.indexOf('--input-format') && i !== session.args.indexOf('--input-format') + 1)).toEqual(oneShot.args)
    expect(session.cmd).toBe(oneShot.cmd)
    expect(session.cwd).toBe(oneShot.cwd)
  })

  it('권한을 묻는 통로를 붙이지 않는다 — 헤드리스에서 물으면 답할 사람이 없다', () => {
    for (const permission of ['read_only', 'edit', 'full'] as const) {
      const { args } = claudeSessionCommand({ ...sessionSpec([]), permission })
      expect(args).not.toContain('--permission-prompt-tool')
    }
  })

  it('서명은 띄울 때 정해지는 것이 하나라도 다르면 달라진다', () => {
    const base = { executable: '/bin/claude', env: HOST_ENV, cwd: '/repo', permission: 'edit' as const, dialect: null, model: 'opus', effort: 'high' }
    const sign = claudeCodeAdapter.sessionSignature
    expect(sign(base)).toBe(sign({ ...base }))
    const changes = [
      { executable: '/other/claude' }, { env: { kind: 'wsl' as const, distro: 'Ubuntu' } }, { cwd: '/other' },
      { permission: 'full' as const }, { model: 'sonnet' }, { model: null }, { effort: 'low' }, { effort: null }
    ]
    for (const change of changes) expect(sign({ ...base, ...change }), JSON.stringify(change)).not.toBe(sign(base))
  })
})
