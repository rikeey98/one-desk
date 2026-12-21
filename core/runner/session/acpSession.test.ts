import { describe, it, expect, afterEach } from 'vitest'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { HOST_ENV } from '../../wsl/env'
import type { RunEventInit } from '@shared/events'
import type { OpencodeDialect } from '../types'
import { stopReasonMessage } from '../acp/translate'
import { acpPromptText, createAcpSession, type AcpCodec, type AcpSessionTiming } from './acpSession'
import type { AgentSession, SessionSpec, TurnEnd, TurnSink } from './types'

const HERE = dirname(fileURLToPath(import.meta.url))
const FAKE = resolve(HERE, '../fixtures/fake-opencode.mjs')

/** 받은 메시지 안의 값 — 모양을 모르는 JSON을 따라 내려간다 */
const at = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((node, key) => (node as Record<string, unknown> | null | undefined)?.[key], value)

const open: AgentSession[] = []
const dirs: string[] = []

afterEach(async () => {
  // 테스트가 빨개져도 프로세스를 남기지 않는다
  await Promise.all(open.splice(0).map((session) => new Promise<void>((done) => {
    session.onExit(done)
    session.dispose('kill')
  })))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

interface StartOptions {
  dialect?: OpencodeDialect
  /** 가짜에게 주는 환경 */
  env?: Record<string, string>
  resumeSessionId?: string
  timing?: AcpSessionTiming
  /** 가짜가 아닌 것을 띄운다 */
  command?: AcpCodec['command']
}

function start(options: StartOptions = {}) {
  const dialect = options.dialect ?? 'v1'
  const dir = mkdtempSync(join(tmpdir(), 'one-desk-acp-session-'))
  dirs.push(dir)
  const capturePath = join(dir, 'capture.jsonl')
  const codec: AcpCodec = {
    command: options.command ?? ((spec) => ({
      cmd: spec.executable,
      args: ['acp'],
      cwd: spec.cwd,
      env: {
        ...process.env as Record<string, string>,
        // 가짜는 권한 없는 세션을 거부한다 — 진짜 값은 어댑터의 테스트가 본다
        ...(dialect === 'v2'
          ? { ONE_DESK_FAKE_OPENCODE_VERSION: '2.3.2', OPENCODE_CONFIG_CONTENT: '{"permissions":[]}' }
          : { OPENCODE_PERMISSION: '{"*":"deny"}' }),
        ONE_DESK_FAKE_ACP_CAPTURE: capturePath,
        ...options.env
      }
    }))
  }
  const spec: SessionSpec = {
    conversationId: 'c-1', instanceId: 'i-1', agentKind: 'opencode', executable: process.execPath, env: HOST_ENV,
    cwd: dir, permission: 'edit', dialect, model: null, effort: null,
    resumeSessionId: options.resumeSessionId ?? null, mcp: null, extraArgs: [FAKE]
  }
  const errors: string[] = []
  const session = createAcpSession(codec, spec, {
    onError: (message) => { errors.push(message) },
    killGroup: () => {},
    killGroupSync: () => {}
  }, options.timing)
  open.push(session)
  /** 가짜가 받은 메시지 — 첫 줄은 띄운 환경이다 */
  const captured = (): Array<Record<string, unknown>> => readFileSync(capturePath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const received = (method: string) => captured().filter((m) => m['method'] === method)
  return { session, errors, dir, captured, received }
}

interface Recorded {
  events: RunEventInit[]
  /** 실패 이유로 넘어온 error 이벤트의 글 */
  reasons: string[]
  raw: string[]
  sink: TurnSink
}

function recorder(): Recorded {
  const events: RunEventInit[] = []
  const reasons: string[] = []
  const raw: string[] = []
  return {
    events, reasons, raw,
    sink: {
      rawLine: (line) => { raw.push(line) },
      event: (e, failureReason) => {
        events.push(e)
        if (failureReason && e.type === 'error') reasons.push(e.message)
      },
      planUsage: () => {}
    }
  }
}

async function turn(
  session: AgentSession, prompt: string, extra: { model?: string | null; effort?: string | null; runId?: string } = {}
): Promise<Recorded & { end: TurnEnd }> {
  const rec = recorder()
  const end = await session.runTurn({ runId: extra.runId ?? 'r-1', prompt, model: extra.model ?? null, effort: extra.effort ?? null }, rec.sink)
  return { ...rec, end }
}

const of = <T extends RunEventInit['type']>(events: RunEventInit[], type: T) =>
  events.filter((e): e is Extract<RunEventInit, { type: T }> => e.type === type)
const resultOf = (events: RunEventInit[]) => of(events, 'result')[0]
const exitOf = (session: AgentSession) => new Promise<void>((done) => session.onExit(done))
const pidIn = (text: string | undefined) => /pid:(\d+)/.exec(text ?? '')?.[1]

describe('세션이 아는 모델을 턴마다 알린다 (docs/sdlc/model-picker/ FR-14)', () => {
  const modelsOf = (events: RunEventInit[]) => of(events, 'usage').map((e) => e.usage.model).filter((m) => m !== null)

  it('모델을 비우고 보낸 턴은 세션의 기본 모델을, 고른 턴은 그 모델을 알린다', async () => {
    const { session } = start()
    const first = await turn(session, '첫 지시', { runId: 'r-1' })
    expect(modelsOf(first.events)).toEqual(['fake/default'])
    // 세션 id 바로 뒤다 — 답이 오기 전에 화면이 안다
    expect(first.events.findIndex((e) => e.type === 'usage' && e.usage.model !== null))
      .toBe(first.events.findIndex((e) => e.type === 'session') + 1)

    const second = await turn(session, '둘째 지시', { runId: 'r-2', model: 'fake/other' })
    expect(modelsOf(second.events)).toEqual(['fake/other'])
  })
})

describe('대화 하나에 프로세스 하나', () => {
  it('두 턴이 같은 프로세스에서 돈다 — 준비는 한 번이다', async () => {
    const { session, received } = start({ env: { ONE_DESK_FAKE_PID: '1' } })
    const first = await turn(session, '첫 지시', { runId: 'r-1' })
    const second = await turn(session, '둘째 지시', { runId: 'r-2' })

    expect(first.end).toEqual({ kind: 'reported', status: null, exitCode: null, stderr: '' })
    expect(resultOf(first.events)).toMatchObject({ status: 'succeeded', sessionId: 'ses_fake000000000000000000000' })
    expect(resultOf(first.events)!.resultText).toContain('가짜 OpenCode가 처리했습니다: 첫 지시')
    expect(resultOf(second.events)!.resultText).toContain('둘째 지시')
    expect(pidIn(resultOf(first.events)!.resultText)).toBe(String(session.pid))
    expect(pidIn(resultOf(second.events)!.resultText)).toBe(pidIn(resultOf(first.events)!.resultText))
    expect(second.events.every((e) => e.runId === 'r-2')).toBe(true)

    expect(received('initialize')).toHaveLength(1)
    expect(received('session/new')).toHaveLength(1)
    expect(received('session/prompt')).toHaveLength(2)
  })

  it('능력은 전부 끄고, MCP는 프로토콜로 주지 않는다', async () => {
    const { session, received, dir } = start()
    await turn(session, '지시')
    expect(received('initialize')[0]!['params']).toMatchObject({
      protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
    })
    expect(received('session/new')[0]!['params']).toEqual({ cwd: dir, mcpServers: [] })
  })

  it('세션 id를 프롬프트보다 먼저 알린다 — 도구와 글이 그 뒤다', async () => {
    const { session } = start()
    const { events } = await turn(session, '지시')
    // 세션 id 바로 뒤의 usage는 세션이 지금 쓰는 모델이다 (model-picker FR-14)
    expect(events.map((e) => e.type)).toEqual(['session', 'usage', 'tool_use', 'tool_result', 'usage', 'text', 'usage', 'result'])
    expect(of(events, 'session')[0]!.sessionId).toBe('ses_fake000000000000000000000')
    // 조각 둘이 글 하나다
    expect(of(events, 'text')).toHaveLength(1)
    expect(of(events, 'tool_use')[0]).toMatchObject({ name: 'read', effect: 'read' })
  })

  it('비용은 그 턴의 몫이다 — 세션의 누적을 그대로 적지 않는다', async () => {
    const { session } = start()
    const costOf = (events: RunEventInit[]) => of(events, 'usage').map((e) => e.usage.costUsd).filter((c) => c !== null)
    expect(costOf((await turn(session, '하나')).events)).toEqual([0.01])
    // 가짜의 누적은 0.02다
    const second = costOf((await turn(session, '둘')).events)
    expect(second).toHaveLength(1)
    expect(second[0]).toBeCloseTo(0.01)
  })

  it('받은 줄을 그대로 원본 로그로 넘긴다 — 준비의 응답도', async () => {
    const { session } = start()
    const { raw } = await turn(session, '지시')
    const messages = raw.map((line) => JSON.parse(line) as Record<string, unknown>)
    // initialize · session/new · 프롬프트의 응답
    expect(messages.filter((m) => 'result' in m)).toHaveLength(3)
    expect(messages.filter((m) => m['method'] === 'session/update').length).toBeGreaterThan(3)
    expect(messages.at(-1)!['result']).toMatchObject({ stopReason: 'end_turn' })
  })
})

/**
 * 가짜의 `ONE_DESK_FAKE_SCRIPT=events` — `e2e/events.e2e.ts`가 화면에서 보는 것의 재료가 실제로 세션을 통과해 나오는지 여기서 먼저
 * 본다. e2e가 빨개졌을 때 픽스처 탓인지 화면 탓인지 가를 수 있다.
 */
describe('events 시나리오', () => {
  it('생각·셸·검색·편집·하위 에이전트·권한 거부가 모두 나온다', async () => {
    const { session } = start({ env: { ONE_DESK_FAKE_SCRIPT: 'events', ONE_DESK_FAKE_STEP_MS: '0' } })
    const { events, end } = await turn(session, '로그인 흐름을 봐 줘')

    expect(end).toMatchObject({ kind: 'reported', status: null })
    expect(of(events, 'reasoning')[0]).toMatchObject({ text: expect.stringContaining('만료') })

    const details = of(events, 'tool_result').flatMap((e) => (e.detail ? [e.detail] : []))
    expect(details).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'shell', exitCode: 1 }),
      expect.objectContaining({ kind: 'search', count: 12, unit: 'matches' }),
      expect.objectContaining({ kind: 'subagent' })
    ]))
    expect(details.find((d) => d.kind === 'edit')).toMatchObject({ files: [{ operation: 'edit', hunks: [{ oldStart: 41, newStart: 41 }] }] })

    expect(of(events, 'notice')).toEqual([
      expect.objectContaining({ kind: 'permission_denied', text: expect.stringContaining('권한 때문에 막힘: bash') })
    ])
    expect(resultOf(events)).toMatchObject({ status: 'succeeded' })
    expect(events.some((e) => e.type === 'raw')).toBe(false)
  })
})

describe('이어받기 (session/load)', () => {
  it('세션을 이어받고, 되풀이하는 지난 대화는 새 턴의 것이 아니다', async () => {
    const { session, received } = start({ resumeSessionId: 'ses_fake_earlier' })
    const { events, raw } = await turn(session, '이어서')
    expect(received('session/new')).toEqual([])
    expect(received('session/load')[0]!['params']).toMatchObject({ sessionId: 'ses_fake_earlier', mcpServers: [] })
    expect(at(received('session/prompt')[0], 'params', 'sessionId')).toBe('ses_fake_earlier')
    expect(of(events, 'session')[0]!.sessionId).toBe('ses_fake_earlier')
    expect(of(events, 'text').map((e) => e.text).join('')).not.toContain('지난 답')
    expect(raw.join('\n')).not.toContain('지난 답')
    expect(resultOf(events)!.resultText).toContain('이어서')
  })

  it('이어받은 세션의 첫 턴은 비용을 모른다 — 누적의 기준이 없다', async () => {
    const { session } = start({ resumeSessionId: 'ses_fake_earlier' })
    const first = await turn(session, '하나')
    expect(of(first.events, 'usage').every((e) => e.usage.costUsd === null)).toBe(true)
    const second = await turn(session, '둘')
    expect(of(second.events, 'usage').map((e) => e.usage.costUsd).filter((c) => c !== null)).toHaveLength(1)
  })

  it('없는 세션이면 그 턴은 실패하고 프로세스는 다시 쓰지 않는다', async () => {
    const { session, received } = start({ resumeSessionId: 'gone-session' })
    const { end, reasons, events } = await turn(session, '이어서')
    expect(end).toMatchObject({ kind: 'reported', status: 'failed', retire: true })
    expect(reasons).toEqual(['OpenCode가 세션 이어받기에 거부했습니다: Session not found: gone-session'])
    expect(resultOf(events)).toBeUndefined()
    expect(received('session/prompt')).toEqual([])
  })
})

describe('2.x — agent를 못박는다 (FR-13)', () => {
  it('세션을 연 뒤 mode=build를 보내고 나서야 프롬프트를 보낸다', async () => {
    const { session, captured } = start({ dialect: 'v2' })
    const { events } = await turn(session, '지시')
    expect(resultOf(events)).toMatchObject({ status: 'succeeded' })
    expect(resultOf(events)!.resultText).toContain('가짜 OpenCode 2.x가 처리했습니다')
    const order = captured().map((m) => m['method']).filter(Boolean)
    expect(order).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/prompt'])
    expect(captured().find((m) => m['method'] === 'session/set_config_option')!['params'])
      .toEqual({ sessionId: 'ses_fake000000000000000000000', configId: 'mode', value: 'build' })
  })

  it('이어받은 세션에도 보낸다', async () => {
    const { session, captured } = start({ dialect: 'v2', resumeSessionId: 'ses_fake_earlier' })
    await turn(session, '지시')
    expect(captured().map((m) => m['method']).filter(Boolean))
      .toEqual(['initialize', 'session/load', 'session/set_config_option', 'session/prompt'])
  })

  it('1.x에는 보내지 않는다', async () => {
    const { session, received } = start()
    await turn(session, '지시')
    expect(received('session/set_config_option')).toEqual([])
  })

  it('agent가 build로 바뀌지 않으면 턴을 시작하지 않는다', async () => {
    const { session, received } = start({ dialect: 'v2', env: { ONE_DESK_FAKE_ACP_STUCK: 'mode' } })
    const { end, reasons } = await turn(session, '지시')
    expect(end).toMatchObject({ kind: 'reported', status: 'failed', retire: true })
    expect(reasons).toEqual(['OpenCode의 agent을(를) build(으)로 맞추지 못했습니다 — 지금 값은 plan입니다.'])
    expect(received('session/prompt')).toEqual([])
  })

  it('편집의 이전 내용이 실린다 — 2.x의 oldText는 파일 전체다', async () => {
    const { session } = start({ dialect: 'v2' })
    const { events } = await turn(session, '지시')
    const edit = of(events, 'tool_result').find((e) => e.detail?.kind === 'edit')?.detail
    if (edit?.kind !== 'edit') throw new Error('편집 세부가 없다')
    expect(edit.files[0]).toMatchObject({ path: 'src/auth.ts', before: 'export function isExpired(token) {\n  return now > token.expiresAt\n}\n', beforeMissing: null })
  })
})

describe('모델과 variant (FR-22)', () => {
  const configs = (received: (method: string) => Array<Record<string, unknown>>) =>
    received('session/set_config_option').map((m) => [at(m, 'params', 'configId'), at(m, 'params', 'value')])

  it('지정하지 않으면 건드리지 않는다', async () => {
    const { session, received } = start()
    await turn(session, '지시')
    expect(configs(received)).toEqual([])
  })

  it('턴의 모델과 variant를 프롬프트 앞에 맞추고, 같은 값이면 다시 보내지 않는다', async () => {
    const { session, received, captured } = start()
    await turn(session, '하나', { model: 'opencode/big-pickle', effort: 'high' })
    expect(configs(received)).toEqual([['model', 'opencode/big-pickle'], ['effort', 'high']])
    const order = captured().map((m) => m['method']).filter(Boolean)
    expect(order.indexOf('session/prompt')).toBeGreaterThan(order.lastIndexOf('session/set_config_option'))

    await turn(session, '둘', { model: 'opencode/big-pickle', effort: 'high' })
    expect(configs(received)).toHaveLength(2)
    // 바뀐 것만 보낸다
    await turn(session, '셋', { model: 'opencode/big-pickle', effort: 'medium' })
    expect(configs(received).slice(2)).toEqual([['effort', 'medium']])
  })

  it('모델이 바뀌지 않았으면 그 턴은 실패한다 — 다른 모델로 조용히 돌지 않는다', async () => {
    const { session, received } = start({ env: { ONE_DESK_FAKE_ACP_STUCK: 'model' } })
    const { end, reasons } = await turn(session, '지시', { model: 'opencode/big-pickle' })
    expect(end).toMatchObject({ kind: 'reported', status: 'failed' })
    expect(reasons).toEqual(['OpenCode의 모델을(를) opencode/big-pickle(으)로 맞추지 못했습니다 — 지금 값은 fake/default입니다.'])
    expect(received('session/prompt')).toEqual([])
    // 프로세스는 멀쩡하다 — 다음 턴이 쓴다
    expect('retire' in end).toBe(false)
    expect(resultOf((await turn(session, '모델 없이')).events)).toMatchObject({ status: 'succeeded' })
  })

  it('agent가 모르는 모델이면 그 글이 실패 이유다', async () => {
    const { session } = start()
    const { reasons } = await turn(session, '지시', { model: 'missing/model' })
    expect(reasons).toEqual(['OpenCode가 모델 설정을 거부했습니다: Model not found: missing/model'])
  })

  it('variant가 없는 모델에 variant를 지정하면 이유를 말하며 실패한다', async () => {
    const { session, received } = start()
    const { end, reasons } = await turn(session, '지시', { model: 'fake/plain', effort: 'high' })
    expect(end).toMatchObject({ status: 'failed' })
    expect(reasons).toEqual(['이 모델에는 variant가 없습니다 — high을(를) 쓸 수 없습니다. variant를 비우고 실행하세요.'])
    expect(received('session/prompt')).toEqual([])
  })

  it('그 모델에 없는 variant면 있는 값을 말하며 실패한다', async () => {
    const { session } = start()
    const { reasons } = await turn(session, '지시', { effort: 'ultra' })
    expect(reasons).toEqual(['이 모델의 variant는 low · medium · high입니다 — ultra은(는) 없습니다.'])
  })

  it('2.x — variant를 지정하지 않은 턴은 앞 턴이 고른 값을 default로 되돌린다', async () => {
    const { session, received } = start({ dialect: 'v2' })
    await turn(session, '하나', { effort: 'high' })
    await turn(session, '둘')
    expect(configs(received)).toEqual([['mode', 'build'], ['effort', 'high'], ['effort', 'default']])
    // 이미 default면 보내지 않는다
    await turn(session, '셋')
    expect(configs(received)).toHaveLength(3)
  })

  it('1.x — default가 없어 되돌릴 값이 없다. 앞 턴의 값이 남는다', async () => {
    const { session, received } = start()
    await turn(session, '하나', { effort: 'high' })
    await turn(session, '둘')
    expect(configs(received)).toEqual([['effort', 'high']])
  })
})

describe('프롬프트 (FR-19)', () => {
  it('/로 시작하는 프롬프트 앞에 폭 없는 공백을 붙인다', () => {
    expect(acpPromptText('/init')).toBe('​/init')
    expect(acpPromptText('  \n/init 해줘')).toBe('​  \n/init 해줘')
    expect(acpPromptText('<task>\n/init\n</task>')).toBe('<task>\n/init\n</task>')
    expect(acpPromptText('고쳐줘 /tmp')).toBe('고쳐줘 /tmp')
    expect(acpPromptText('')).toBe('')
  })

  it('그래서 /로 시작하는 지시가 조용히 사라지지 않는다', async () => {
    const { session, received } = start()
    const { events } = await turn(session, '/모르는커맨드 해줘')
    // 가짜는 진짜 1.18.30처럼 `/`로 시작하는 프롬프트를 모델 없이 끝낸다 — 답이 비면 지시가 사라진 것이다
    expect(at(received('session/prompt')[0], 'params', 'prompt')).toEqual([{ type: 'text', text: '​/모르는커맨드 해줘' }])
    expect(resultOf(events)!.resultText).toContain('모르는커맨드')
  })
})

describe('멈추기 (FR-8)', () => {
  it('session/cancel로 멈춘다 — 프로세스는 남고 다음 턴이 그 프로세스에서 돈다', async () => {
    const { session, received } = start({ env: { ONE_DESK_FAKE_DELAY_MS: '30000', ONE_DESK_FAKE_PID: '1' } })
    const rec = recorder()
    const running = session.runTurn({ runId: 'r-1', prompt: '오래 걸리는 일', model: null, effort: null }, rec.sink)
    await expect.poll(() => of(rec.events, 'tool_result').length, { timeout: 10_000 }).toBe(1)
    session.interrupt()
    const end = await running
    expect(end).toEqual({ kind: 'reported', status: null, exitCode: null, stderr: '' })
    expect(resultOf(rec.events)).toMatchObject({ status: 'canceled' })
    // 멈춘 턴에 오류 카드가 서지 않는다
    expect(of(rec.events, 'error')).toEqual([])
    expect(received('session/cancel')[0]!['params']).toEqual({ sessionId: 'ses_fake000000000000000000000' })
    expect(session.pid).toBeDefined()
  })

  it('준비 중에 멈추면 프로세스를 끝낸다 — 멈춰 달라고 말할 세션이 아직 없다', async () => {
    const { session, received } = start({ env: { ONE_DESK_FAKE_ACP_HANG: 'session/new' } })
    const rec = recorder()
    const running = session.runTurn({ runId: 'r-1', prompt: '지시', model: null, effort: null }, rec.sink)
    await expect.poll(() => rec.raw.length, { timeout: 10_000 }).toBe(1)
    session.interrupt()
    expect(await running).toMatchObject({ kind: 'died' })
    expect(received('session/cancel')).toEqual([])
    expect(received('session/prompt')).toEqual([])
  })

  it('시키지 않은 cancelled는 멈춘 것이 아니라 실패다', async () => {
    const { session } = start({ env: { ONE_DESK_FAKE_ACP_STOP: 'cancelled' } })
    const { events, reasons } = await turn(session, '지시')
    expect(resultOf(events)).toMatchObject({ status: 'failed' })
    expect(reasons).toEqual([stopReasonMessage('cancelled')])
  })
})

describe('턴의 실패 (FR-4)', () => {
  it('agent가 프롬프트를 오류로 끝내면 그 글이 실패 이유다 — 프로세스는 남는다', async () => {
    const { session } = start({ env: { ONE_DESK_FAKE_ACP_ERROR: 'Free usage exceeded, subscribe to Go' } })
    const first = await turn(session, '지시')
    expect(first.end).toEqual({ kind: 'reported', status: 'failed', exitCode: null, stderr: '' })
    expect(first.reasons).toEqual(['Free usage exceeded, subscribe to Go'])
    // 그때까지의 글은 남는다
    expect(of(first.events, 'text')).toHaveLength(1)
    expect(resultOf(first.events)).toBeUndefined()
    // 같은 프로세스가 다음 턴을 받는다
    expect((await turn(session, '다시')).reasons).toEqual(['Free usage exceeded, subscribe to Go'])
  })

  it('끝까지 돌지 못한 stopReason은 실패다', async () => {
    const { session } = start({ env: { ONE_DESK_FAKE_ACP_STOP: 'max_tokens' } })
    const { events, reasons } = await turn(session, '지시')
    expect(resultOf(events)).toMatchObject({ status: 'failed' })
    expect(reasons).toEqual([stopReasonMessage('max_tokens')])
  })

  it('턴 도중 프로세스가 죽으면 died다 — 그때까지의 글은 남고 다음 턴은 곧바로 died다', async () => {
    const { session } = start({ env: { ONE_DESK_FAKE_ACP_DIE: '1' } })
    const { end, events } = await turn(session, '지시')
    expect(end).toMatchObject({ kind: 'died', exitCode: 3 })
    expect(of(events, 'text').map((e) => e.text)).toEqual(['죽기 전의 글'])
    expect(resultOf(events)).toBeUndefined()
    expect(await turn(session, '또')).toMatchObject({ end: { kind: 'died', exitCode: 3 }, events: [] })
  })

  it('준비가 시간 안에 답하지 않으면 실패이고 프로세스는 다시 쓰지 않는다 (FR-24)', async () => {
    for (const [method, what] of [['initialize', '시작 요청에'], ['session/new', '세션 만들기에']] as const) {
      const { session, received } = start({ env: { ONE_DESK_FAKE_ACP_HANG: method }, timing: { prepareTimeoutMs: 300 } })
      const { end, reasons } = await turn(session, '지시')
      expect(end, method).toMatchObject({ kind: 'reported', status: 'failed', retire: true })
      expect(reasons, method).toEqual([`OpenCode가 ${what} 0초 안에 답하지 않았습니다.`])
      expect(received('session/prompt')).toEqual([])
    }
  })

  // 진짜 2.3.2의 모양: 플러그인 준비가 5초를 넘으면 세션 열기를 거부하고, 준비가 끝난 뒤 다시 물으면 연다
  it.each([['session/new', undefined], ['session/load', 'ses_fake_earlier']] as const)(
    '플러그인을 준비하는 동안의 거부는 같은 프로세스에 다시 묻는다 — %s', async (method, resumeSessionId) => {
      const { session, received } = start({
        dialect: 'v2', env: { ONE_DESK_FAKE_ACP_OPEN_ERROR: 'ServiceUnavailableError:2' },
        timing: { openRetryDelayMs: 10 }, ...(resumeSessionId ? { resumeSessionId } : {})
      })
      const { events, reasons } = await turn(session, '지시')
      expect(reasons).toEqual([])
      expect(resultOf(events)).toMatchObject({ status: 'succeeded' })
      expect(received(method)).toHaveLength(3)
      expect(received('initialize')).toHaveLength(1)
    })

  it('플러그인 준비가 끝내 안 되면 무엇을 볼지 말하며 실패한다', async () => {
    const { session, received } = start({
      dialect: 'v2', env: { ONE_DESK_FAKE_ACP_OPEN_ERROR: 'ServiceUnavailableError' },
      timing: { openRetryDelayMs: 10, openRetryForMs: 100 }
    })
    const { end, reasons } = await turn(session, '지시')
    expect(end).toMatchObject({ kind: 'reported', status: 'failed', retire: true })
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain('플러그인 준비')
    expect(received('session/new').length).toBeGreaterThan(1)
    expect(received('session/prompt')).toEqual([])
  })

  it('그 밖의 뭉뚱그린 실패는 다시 묻지 않고 진짜 이유의 이름을 보인다', async () => {
    const missing = start({ dialect: 'v2', env: { ONE_DESK_FAKE_ACP_OPEN_ERROR: 'LocationNotFoundError' } })
    expect((await turn(missing.session, '지시')).reasons)
      .toEqual([`OpenCode가 작업 디렉토리를 찾지 못했습니다: ${missing.dir}`])
    expect(missing.received('session/new')).toHaveLength(1)

    const other = start({ dialect: 'v2', env: { ONE_DESK_FAKE_ACP_OPEN_ERROR: 'SomeError' } })
    const { reasons } = await turn(other.session, '지시')
    expect(reasons[0]).toContain('OpenCode가 세션 만들기에 거부했습니다: Internal error: Internal service failure (SomeError)')
    expect(other.received('session/new')).toHaveLength(1)
  })

  it('실행 파일을 띄우지 못하면 그 글이 실패 이유다', async () => {
    const { session } = start({ command: (spec) => ({ cmd: join(spec.cwd, 'no-such-opencode'), args: ['acp'], env: {}, cwd: spec.cwd }) })
    session.onExit(() => {})
    const rec = recorder()
    const end = await session.runTurn({ runId: 'r-1', prompt: '지시', model: null, effort: null }, rec.sink)
    expect(end).toMatchObject({ kind: 'died', exitCode: null })
    // 띄우는 중에 왔든 끝난 뒤에 왔든 이유는 한 번 남는다
    expect(rec.reasons).toHaveLength(1)
    expect(rec.reasons[0]).toMatch(/ENOENT/)
  })
})

describe('권한 물음 (FR-15)', () => {
  it('거부로 답하고 그 도구 자리에 공지가 한 번 선다', async () => {
    const { session, captured } = start({ dialect: 'v2', env: { ONE_DESK_FAKE_ACP_ASK: '1' } })
    const { events } = await turn(session, '지시')
    // 가짜의 물음은 0번부터다 — id를 참·거짓으로 가르면 답이 가지 않아 턴이 끝나지 않는다
    const answers = captured().filter((m) => 'result' in m)
    expect(answers.map((m) => m['id'])).toEqual([0, 1])
    expect(answers.every((m) => at(m, 'result', 'outcome', 'optionId') === 'reject')).toBe(true)

    const failed = of(events, 'tool_result').filter((e) => !e.ok)
    expect(failed.map((e) => e.toolUseId)).toEqual(['call-v2-shell', 'call-v2-edit'])
    expect(of(events, 'notice').map((e) => [e.toolUseId, e.text])).toEqual([
      ['call-v2-shell', '권한 때문에 막힘: shell (묻는 권한은 헤드리스에서 자동으로 거부됩니다)'],
      ['call-v2-edit', '권한 때문에 막힘: edit (묻는 권한은 헤드리스에서 자동으로 거부됩니다)']
    ])
    // 묻지 않은 읽기는 그대로 돈다
    expect(of(events, 'tool_result').find((e) => e.toolUseId === 'call-v2-read')).toMatchObject({ ok: true })
    expect(resultOf(events)).toMatchObject({ status: 'succeeded' })
  })

  it('거부하면 실패 줄 없이 프롬프트가 오류로 끝나는 agent(2.0.18)에서도 그 도구의 공지가 선다', async () => {
    // 오류 문구로 알아볼 실패 줄이 없다 — 물음을 받은 것을 번역기에 알려야 턴의 끝에 공지가 선다
    const { session, captured } = start({ dialect: 'v2', env: { ONE_DESK_FAKE_ACP_ASK: 'abort' } })
    const { events, end, reasons } = await turn(session, '지시')
    expect(of(events, 'notice').map((e) => [e.toolUseId, e.text])).toEqual([
      ['call-v2-shell', '권한 때문에 막힘: shell (묻는 권한은 헤드리스에서 자동으로 거부됩니다)']
    ])
    expect(end).toMatchObject({ kind: 'reported', status: 'failed' })
    expect(reasons).toEqual(['The user rejected permission to use this specific tool call.'])

    // 가짜는 오류로 끝낸 턴의 남은 도구를 내지 않는다(진짜 2.0.18처럼) — 물음은 턴마다 하나다. 계속 내면 그 줄들이 오류 응답과 한
    // 덩어리로 온 날에만 끝난 턴에 공지가 하나 더 서서, 이 테스트가 장비를 타며 흔들린다(v0.36.0 릴리스 빌드의 리눅스가 그랬다).
    // 둘째 턴까지 돌려 물음의 번호로 본다 — 앞 턴이 흘린 물음이 있으면 번호가 하나 밀린다
    await turn(session, '다시', { runId: 'r-2' })
    expect(captured().filter((m) => 'result' in m).map((m) => m['id'])).toEqual([0, 1])
  })

  it('그 밖의 요청(fs·terminal)에는 그런 메서드가 없다고 답한다 — 대신 해 주지 않는다', async () => {
    const { session, captured } = start({ env: { ONE_DESK_FAKE_ACP_ASK_FS: '1' } })
    const { events } = await turn(session, '지시')
    const answer = captured().find((m) => m['id'] === 0 && !('method' in m))
    expect(at(answer, 'error', 'code')).toBe(-32601)
    expect(answer && 'result' in answer).toBe(false)
    // 답을 받은 agent는 이어서 돈다
    expect(resultOf(events)).toMatchObject({ status: 'succeeded' })
  })
})

describe('프로세스의 끝', () => {
  it('정리해서 내리면 stdin을 닫고, 스스로 끝난다', async () => {
    const { session } = start()
    await turn(session, '지시')
    const exited = exitOf(session)
    const startedAt = Date.now()
    session.dispose('graceful')
    await exited
    // 유예(5초)를 기다린 것이 아니다
    expect(Date.now() - startedAt).toBeLessThan(4000)
    expect(await turn(session, '끝난 뒤')).toMatchObject({ end: { kind: 'died', exitCode: 0 } })
  })

  it('stdin을 닫아도 남는 프로세스는 유예 뒤에 끝낸다', async () => {
    const { session } = start({ env: { ONE_DESK_FAKE_ACP_STAY: '1' }, timing: { disposeGraceMs: 200 } })
    await turn(session, '지시')
    const exited = exitOf(session)
    session.dispose('graceful')
    await exited
    expect(await turn(session, '끝난 뒤')).toMatchObject({ end: { kind: 'died' } })
  }, 15_000)

  it('턴 밖에 온 줄은 어느 턴에도 넘기지 않는다', async () => {
    const { session } = start({ env: { ONE_DESK_FAKE_DELAY_MS: '300' } })
    const first = recorder()
    const running = session.runTurn({ runId: 'r-1', prompt: '하나', model: null, effort: null }, first.sink)
    await expect.poll(() => of(first.events, 'tool_result').length, { timeout: 10_000 }).toBe(1)
    // 멈추라는 말을 듣고 응답은 왔지만, 가짜가 낸 뒤늦은 줄은 없다 — 다음 턴의 기록이 제 것뿐인지 본다
    session.interrupt()
    await running
    const second = await turn(session, '둘', { runId: 'r-2' })
    expect(second.events.every((e) => e.runId === 'r-2')).toBe(true)
    expect(of(second.events, 'tool_use')).toHaveLength(1)
    expect(resultOf(second.events)!.resultText).toContain('둘')
  })
})
