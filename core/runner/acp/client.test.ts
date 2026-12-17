import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import {
  AcpClosedError, AcpRpcError, AcpTimeoutError, METHOD_NOT_FOUND, createAcpClient, type AcpClient
} from './client'

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures/opencode-acp')

function fixtureText(name: string): string {
  return readFileSync(resolve(FIXTURES, `${name}.jsonl`), 'utf8')
}

interface Wire {
  client: AcpClient
  /** 우리가 agent에게 쓴 메시지 */
  sent: Array<Record<string, unknown>>
  /** agent가 보낸 것처럼 한 줄을 넣는다 */
  receive(message: unknown): void
}

function wire(): Wire {
  const sent: Array<Record<string, unknown>> = []
  const client = createAcpClient((line) => {
    expect(line.endsWith('\n')).toBe(true)
    expect(line.indexOf('\n')).toBe(line.length - 1)
    sent.push(JSON.parse(line) as Record<string, unknown>)
  })
  return { client, sent, receive: (message) => client.feed(Buffer.from(`${JSON.stringify(message)}\n`)) }
}

/** 마이크로태스크를 비운다 — agent의 요청에 답하는 길이 비동기다 */
const settle = () => new Promise<void>((done) => setImmediate(done))

afterEach(() => { vi.useRealTimers() })

describe('요청과 응답', () => {
  it('요청은 한 줄 JSON-RPC이고, 같은 id의 응답이 그 요청을 푼다', async () => {
    const { client, sent, receive } = wire()
    const first = client.request('initialize', { protocolVersion: 1 })
    const second = client.request('session/new', { cwd: '/repo' })
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } },
      { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/repo' } }
    ])
    // 순서가 뒤바뀌어 와도 id로 짝짓는다
    receive({ jsonrpc: '2.0', id: 2, result: { sessionId: 'ses-1' } })
    receive({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await expect(second).resolves.toEqual({ sessionId: 'ses-1' })
    await expect(first).resolves.toEqual({ protocolVersion: 1 })
  })

  it('오류 응답은 코드와 글을 든 AcpRpcError다', async () => {
    const { client, receive } = wire()
    const load = client.request('session/load', { sessionId: 'nope' })
    receive({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Session not found', data: { id: 'nope' } } })
    const error = await load.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AcpRpcError)
    expect(error).toMatchObject({ code: -32602, message: 'Session not found', data: { id: 'nope' } })
  })

  it('글이 없는 오류도 거부한다 — 오류 객체를 그대로 글로 쓴다', async () => {
    const { client, receive } = wire()
    const request = client.request('x', {})
    receive({ jsonrpc: '2.0', id: 1, error: { reason: '이상한 모양' } })
    await expect(request).rejects.toMatchObject({ code: -32603, message: '{"reason":"이상한 모양"}' })
  })

  it('시간 안에 답이 없으면 AcpTimeoutError이고, 늦게 온 답은 버린다', async () => {
    vi.useFakeTimers()
    const { client, receive } = wire()
    const request = client.request('session/new', {}, 30_000)
    const caught = request.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(29_999)
    await vi.advanceTimersByTimeAsync(1)
    const error = await caught
    expect(error).toBeInstanceOf(AcpTimeoutError)
    expect((error as Error).message).toBe('session/new가 30초 안에 답하지 않았습니다')
    receive({ jsonrpc: '2.0', id: 1, result: {} })
    expect(client.brokenLines()).toBe(1)
  })

  it('답이 제때 오면 타이머가 남지 않는다', async () => {
    vi.useFakeTimers()
    const { client, receive } = wire()
    const request = client.request('session/new', {}, 30_000)
    receive({ jsonrpc: '2.0', id: 1, result: { ok: true } })
    await expect(request).resolves.toEqual({ ok: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('시간을 주지 않은 요청은 끝없이 기다린다 — 턴은 길다', async () => {
    vi.useFakeTimers()
    const { client, receive } = wire()
    const prompt = client.request('session/prompt', {})
    let done = false
    void prompt.then(() => { done = true })
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
    expect(done).toBe(false)
    receive({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } })
    await expect(prompt).resolves.toEqual({ stopReason: 'end_turn' })
  })

  it('쓰기가 던지면 그 요청이 거부된다', async () => {
    const client = createAcpClient(() => { throw new Error('EPIPE') })
    await expect(client.request('initialize', {})).rejects.toThrow('EPIPE')
  })
})

describe('연결의 끝', () => {
  it('끝나면 기다리던 요청이 전부 AcpClosedError로 풀린다', async () => {
    const { client } = wire()
    const a = client.request('session/prompt', {}).catch((e: unknown) => e)
    const b = client.request('session/set_config_option', {}, 30_000).catch((e: unknown) => e)
    client.close()
    for (const error of [await a, await b]) expect(error).toBeInstanceOf(AcpClosedError)
    expect((await a as Error).message).toBe('session/prompt의 답을 받기 전에 연결이 끝났습니다')
  })

  it('끝난 뒤의 요청은 쓰지 않고 곧바로 거부한다', async () => {
    const { client, sent } = wire()
    client.close()
    await expect(client.request('session/prompt', {})).rejects.toBeInstanceOf(AcpClosedError)
    expect(sent).toEqual([])
  })

  it('끝날 때 개행 없이 남은 마지막 줄을 마저 읽는다 — 그 응답은 제 요청을 푼다', async () => {
    const { client } = wire()
    const prompt = client.request('session/prompt', {})
    client.feed(Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"stopReason":"end_turn"}}'))
    client.close()
    await expect(prompt).resolves.toEqual({ stopReason: 'end_turn' })
  })

  it('두 번 끝내도 된다', () => {
    const { client } = wire()
    client.close()
    expect(() => client.close()).not.toThrow()
  })
})

describe('agent가 보내는 것', () => {
  it('알림은 method와 params로 받는다 — 진짜 줄', () => {
    const { client } = wire()
    const seen: string[] = []
    client.onNotification((method, params) => {
      seen.push(`${method}:${(params as { update: { sessionUpdate: string } }).update.sessionUpdate}`)
    })
    client.feed(Buffer.from(fixtureText('1.18.30-after-cancel')))
    expect(seen).toEqual([
      'session/update:agent_message_chunk', 'session/update:agent_message_chunk', 'session/update:usage_update'
    ])
    // 마지막 줄은 우리가 보낸 적 없는 id의 응답이다 — 버리고 센다
    expect(client.brokenLines()).toBe(1)
  })

  it('id가 0인 요청도 요청이다 — 권한 물음에 답이 간다', async () => {
    const { client, sent } = wire()
    const asked: Array<{ method: string; tool: unknown }> = []
    client.onRequest((method, params) => {
      asked.push({ method, tool: (params as { toolCall: { toolCallId: string } }).toolCall.toolCallId })
      return { outcome: { outcome: 'selected', optionId: 'reject' } }
    })
    const notified: string[] = []
    client.onNotification((method) => notified.push(method))
    const text = fixtureText('1.18.30-ask-reject')
    const requests = text.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((m) => m['method'] === 'session/request_permission')
    expect(requests.map((m) => m['id'])).toContain(0)
    client.feed(Buffer.from(text))
    await settle()
    expect(asked).toHaveLength(requests.length)
    expect(asked.every((a) => a.method === 'session/request_permission')).toBe(true)
    expect(sent).toEqual(requests.map((m) => ({
      jsonrpc: '2.0', id: m['id'], result: { outcome: { outcome: 'selected', optionId: 'reject' } }
    })))
    // 물음은 알림으로 새지 않는다
    expect(notified.every((method) => method === 'session/update')).toBe(true)
  })

  it('받는 쪽이 없는 요청에는 "그런 메서드는 없다"로 답한다 — 답하지 않으면 agent가 영영 기다린다', async () => {
    const { sent, receive } = wire()
    receive({ jsonrpc: '2.0', id: 7, method: 'fs/read_text_file', params: { path: 'a' } })
    await settle()
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 7, error: { code: METHOD_NOT_FOUND, message: 'Method not found: fs/read_text_file' } }])
  })

  it('받는 쪽이 던지면 오류로 답한다 — AcpRpcError는 그 코드 그대로', async () => {
    const { client, sent, receive } = wire()
    client.onRequest((method) => {
      if (method === 'a') throw new AcpRpcError(METHOD_NOT_FOUND, '모르는 메서드', { method })
      if (method === 'b') return Promise.reject(new Error('안에서 깨졌다'))
      return undefined
    })
    receive({ jsonrpc: '2.0', id: 'x-1', method: 'a' })
    receive({ jsonrpc: '2.0', id: 2, method: 'b' })
    receive({ jsonrpc: '2.0', id: 3, method: 'c' })
    await settle()
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 'x-1', error: { code: METHOD_NOT_FOUND, message: '모르는 메서드', data: { method: 'a' } } },
      { jsonrpc: '2.0', id: 2, error: { code: -32603, message: '안에서 깨졌다' } },
      // 돌려준 것이 없으면 null이다 — result 키가 빠지면 응답이 아니다
      { jsonrpc: '2.0', id: 3, result: null }
    ])
  })

  it('응답을 쓰지 못해도 던지지 않는다 — 죽은 프로세스의 파이프다', async () => {
    const client = createAcpClient(() => { throw new Error('EPIPE') })
    client.feed(Buffer.from('{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{}}\n'))
    await settle()
    expect(() => client.notify('session/cancel', { sessionId: 's' })).not.toThrow()
  })

  it('알림은 id 없는 한 줄이다', () => {
    const { client, sent } = wire()
    client.notify('session/cancel', { sessionId: 'ses-1' })
    expect(sent).toEqual([{ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'ses-1' } }])
  })
})

describe('줄', () => {
  it('덩어리 경계가 줄 가운데여도 — 여러 바이트 글자 가운데여도 — 온전히 읽는다', () => {
    const { client } = wire()
    const texts: string[] = []
    client.onNotification((_method, params) => { texts.push((params as { text: string }).text) })
    const bytes = Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', method: 'n', params: { text: '한글 줄 하나' } })}\r\n${JSON.stringify({ jsonrpc: '2.0', method: 'n', params: { text: '둘째' } })}\n`)
    for (let i = 0; i < bytes.length; i += 3) client.feed(bytes.subarray(i, i + 3))
    expect(texts).toEqual(['한글 줄 하나', '둘째'])
    expect(client.brokenLines()).toBe(0)
  })

  it('받은 줄은 파싱하기 전에 그대로 넘긴다 — 깨진 줄도. 빈 줄은 아니다', () => {
    const { client } = wire()
    const lines: string[] = []
    client.onLine((line) => lines.push(line))
    client.feed(Buffer.from('{"jsonrpc":"2.0","method":"n","params":{"a":1}}\n\n   \nnot json at all\n[1,2]\n"글자"\n{"no":"method"}\n'))
    expect(lines).toEqual(['{"jsonrpc":"2.0","method":"n","params":{"a":1}}', 'not json at all', '[1,2]', '"글자"', '{"no":"method"}'])
    // JSON이 아닌 것, 객체가 아닌 것 둘, 요청도 응답도 아닌 것
    expect(client.brokenLines()).toBe(4)
  })

  it('깨진 줄 뒤의 줄은 그대로 읽는다', async () => {
    const { client } = wire()
    const request = client.request('initialize', {})
    client.feed(Buffer.from('warning: something on stdout\n{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n'))
    await expect(request).resolves.toEqual({ ok: true })
    expect(client.brokenLines()).toBe(1)
  })
})
