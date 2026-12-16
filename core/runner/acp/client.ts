import { createLineSplitter } from '../stream'

/**
 * ACP(Agent Client Protocol)의 전송 — 줄 단위 JSON-RPC 2.0 (`docs/sdlc/agent-sessions/` spec FR-20, plan 4단계).
 *
 * **프로세스를 모른다.** 쓰는 함수 하나를 받고, 받은 바이트는 `feed`로 넣는다 — 그래서 진짜 줄 픽스처로 프로세스 없이 본다.
 * 메시지는 셋이다: 우리 요청의 응답(`id`가 우리 것이고 `method`가 없다), agent의 알림(`method`가 있고 `id`가 없다),
 * agent의 요청(`method`와 `id`가 둘 다 있다 — **id는 0일 수 있다**: opencode의 권한 물음이 0번이다).
 */

/** agent가 요청에 오류로 답했다 — JSON-RPC의 `error` 그대로 */
export class AcpRpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message)
    this.name = 'AcpRpcError'
  }
}

/** 답을 기다리다 시간이 다 됐다 */
export class AcpTimeoutError extends Error {
  constructor(readonly method: string, readonly timeoutMs: number) {
    super(`${method}가 ${Math.round(timeoutMs / 1000)}초 안에 답하지 않았습니다`)
    this.name = 'AcpTimeoutError'
  }
}

/** 답이 오기 전에 연결이 끝났다 (프로세스가 죽었다) */
export class AcpClosedError extends Error {
  constructor(readonly method: string) {
    super(`${method}의 답을 받기 전에 연결이 끝났습니다`)
    this.name = 'AcpClosedError'
  }
}

/** JSON-RPC의 "그런 메서드는 없다" */
export const METHOD_NOT_FOUND = -32601

export type AcpRequestHandler = (method: string, params: unknown) => unknown | Promise<unknown>

export interface AcpClient {
  /** agent가 보낸 바이트. 줄이 완성될 때마다 처리한다 */
  feed(chunk: Buffer): void
  /** 연결이 끝났다 — 남은 조각을 마저 읽고, 기다리던 요청을 전부 `AcpClosedError`로 푼다. 그 뒤의 요청은 곧바로 거부된다 */
  close(): void
  /** 요청을 보내고 답을 기다린다. `timeoutMs`가 없으면 끝없이 기다린다(턴은 몇십 분을 돌 수 있다) */
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>
  /** 답을 기다리지 않는 알림 */
  notify(method: string, params: unknown): void
  /** agent의 알림을 받는다 (`session/update`) */
  onNotification(cb: (method: string, params: unknown) => void): void
  /**
   * agent의 요청에 답한다. 돌려준 값이 `result`가 되고, `AcpRpcError`를 던지면 그 오류가, 다른 것을 던지면 `-32603`이 간다.
   * 받는 쪽이 없으면 모든 요청에 `-32601`로 답한다 — 답하지 않으면 agent가 영영 기다린다.
   */
  onRequest(handler: AcpRequestHandler): void
  /** 받은 줄 그대로 — 파싱하기 전이다. 원본 줄 로그의 재료다 (FR-21) */
  onLine(cb: (line: string) => void): void
  /** JSON이 아니거나 JSON-RPC가 아니라서 버린 줄의 수 */
  brokenLines(): number
}

interface Pending {
  method: string
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout | null
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/**
 * @param write 한 줄(개행 포함)을 agent에게 쓴다. 던져도 된다 — 요청이면 그 요청이 거부되고, 알림·응답이면 버린다.
 */
export function createAcpClient(write: (line: string) => void): AcpClient {
  const pending = new Map<number, Pending>()
  const notificationListeners: Array<(method: string, params: unknown) => void> = []
  const lineListeners: Array<(line: string) => void> = []
  let handler: AcpRequestHandler | null = null
  let nextId = 1
  let broken = 0
  let closed = false

  function send(message: unknown): void {
    write(`${JSON.stringify(message)}\n`)
  }

  /** 응답·알림은 못 보내도 흐름을 끊지 않는다 — 죽은 프로세스의 파이프다. 죽음은 close가 말한다 */
  function sendQuietly(message: unknown): void {
    try { send(message) } catch { /* 연결이 끝났다 */ }
  }

  function settle(id: number): Pending | null {
    const entry = pending.get(id)
    if (!entry) return null
    pending.delete(id)
    if (entry.timer) clearTimeout(entry.timer)
    return entry
  }

  async function answer(id: unknown, method: string, params: unknown): Promise<void> {
    if (!handler) {
      sendQuietly({ jsonrpc: '2.0', id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` } })
      return
    }
    try {
      const result = await handler(method, params)
      sendQuietly({ jsonrpc: '2.0', id, result: result ?? null })
    } catch (err) {
      const error = err instanceof AcpRpcError
        ? { code: err.code, message: err.message, ...(err.data === undefined ? {} : { data: err.data }) }
        : { code: -32603, message: err instanceof Error ? err.message : String(err) }
      sendQuietly({ jsonrpc: '2.0', id, error })
    }
  }

  function onLine(line: string): void {
    for (const cb of lineListeners) cb(line)
    let parsed: unknown
    try { parsed = JSON.parse(line) } catch { broken += 1; return }
    const message = record(parsed)
    if (!message) { broken += 1; return }

    const method = message['method']
    if (typeof method === 'string') {
      // id가 있으면 agent의 요청이다. **0도 id다** — 참·거짓으로 가르면 권한 물음(0번)이 알림이 되어 답이 가지 않는다
      if ('id' in message && message['id'] !== null) void answer(message['id'], method, message['params'])
      else for (const cb of notificationListeners) cb(method, message['params'])
      return
    }

    const id = message['id']
    const entry = typeof id === 'number' ? settle(id) : null
    if (!entry) { broken += 1; return }
    const error = record(message['error'])
    if (error) {
      const code = typeof error['code'] === 'number' ? error['code'] : -32603
      const text = typeof error['message'] === 'string' && error['message'] !== '' ? error['message'] : JSON.stringify(error)
      entry.reject(new AcpRpcError(code, text, error['data']))
    } else {
      entry.resolve(message['result'])
    }
  }

  const splitter = createLineSplitter(onLine)

  return {
    feed(chunk) { splitter(chunk) },
    close() {
      if (closed) return
      splitter.flush()
      closed = true
      for (const id of [...pending.keys()]) {
        const entry = settle(id)
        entry?.reject(new AcpClosedError(entry.method))
      }
    },
    request(method, params, timeoutMs) {
      if (closed) return Promise.reject(new AcpClosedError(method))
      const id = nextId++
      return new Promise<unknown>((resolve, reject) => {
        const timer = timeoutMs === undefined
          ? null
          : setTimeout(() => { if (settle(id)) reject(new AcpTimeoutError(method, timeoutMs)) }, timeoutMs)
        pending.set(id, { method, resolve, reject, timer })
        try {
          send({ jsonrpc: '2.0', id, method, params })
        } catch (err) {
          if (settle(id)) reject(err instanceof Error ? err : new Error(String(err)))
        }
      })
    },
    notify(method, params) { sendQuietly({ jsonrpc: '2.0', method, params }) },
    onNotification(cb) { notificationListeners.push(cb) },
    onRequest(next) { handler = next },
    onLine(cb) { lineListeners.push(cb) },
    brokenLines: () => broken
  }
}
