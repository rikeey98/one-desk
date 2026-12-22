import { spawn } from 'node:child_process'
import type { RunEventInit } from '@shared/events'
import type { OpencodeDialect, SpawnSpec } from '../types'
import { agentCommand } from '../executable'
import { AcpClosedError, AcpRpcError, AcpTimeoutError, createAcpClient } from '../acp/client'
import { createAcpTranslator, type AcpTranslator } from '../acp/translate'
import { collectStderr, createStopper, spawnErrorMessage } from './process'
import type { AgentSession, SessionDeps, SessionSpec, TurnEnd, TurnSink, TurnSpec } from './types'

/** `initialize`·`session/new`·`session/load`·옵션 맞추기가 답하기를 기다리는 시간 (spec FR-24) */
export const PREPARE_TIMEOUT_MS = 30_000

/**
 * 플러그인을 준비하는 중이라는 거부에 다시 묻는 시간 (spec FR-24a). OpenCode 2.x는 세션을 열 때 플러그인 준비를 5초만 기다리고
 * 거부하는데, 준비는 그 프로세스 안에서 계속된다 — 같은 프로세스에 다시 물어야 풀린다(새로 띄우면 처음부터다).
 */
export const OPEN_RETRY_FOR_MS = 60_000
export const OPEN_RETRY_DELAY_MS = 500

/** 2.x가 `Internal service failure`로 뭉뚱그린 실패의 진짜 이름 — `error.data.errorName`에만 있다 (2.3.2 실측) */
const PLUGINS_NOT_READY = 'ServiceUnavailableError'
const LOCATION_NOT_FOUND = 'LocationNotFoundError'

/** stdin을 닫은 뒤 프로세스가 스스로 끝나기를 기다리는 시간. 넘으면 트리째 끝낸다 (spec FR-9) */
export const DISPOSE_GRACE_MS = 5000

/** 2.x가 늘 서야 하는 agent — 우리 규칙이 든 자리다 (spec FR-13, opencode-v2 FR-6) */
export const ACP_MODE = 'build'

/** 세션이 어댑터에서 빌리는 것 — 띄울 명령과 환경. 세션은 권한 규칙을 모른다 */
export interface AcpCodec {
  command(spec: SessionSpec): SpawnSpec
}

export interface AcpSessionTiming {
  prepareTimeoutMs?: number
  openRetryForMs?: number
  openRetryDelayMs?: number
  disposeGraceMs?: number
}

/**
 * opencode에 가는 프롬프트는 `/`로 시작하지 않는다 (spec FR-19). acp는 그것을 커맨드로 돌리고, 1.18.30은 모르는 커맨드를 모델
 * 호출 없이 `end_turn`으로 끝내 지시가 조용히 사라진다. 폭 없는 공백(U+200B) 하나를 앞에 두면 두 버전에서 글자 그대로 모델에 간다.
 */
export function acpPromptText(prompt: string): string {
  return prompt.trimStart().startsWith('/') ? `​${prompt}` : prompt
}

interface ConfigOption { current: string | null; values: string[] }

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** 응답의 `configOptions` → id별 지금 값과 고를 수 있는 값. 없으면 null(그 응답은 옵션을 말하지 않았다) */
function readOptions(result: unknown): Map<string, ConfigOption> | null {
  const list = record(result)?.['configOptions']
  if (!Array.isArray(list)) return null
  const options = new Map<string, ConfigOption>()
  for (const item of list) {
    const option = record(item)
    const id = option?.['id']
    if (!option || typeof id !== 'string') continue
    const values = Array.isArray(option['options'])
      ? option['options'].map((o) => record(o)?.['value']).filter((v): v is string => typeof v === 'string')
      : []
    options.set(id, { current: typeof option['currentValue'] === 'string' ? option['currentValue'] : null, values })
  }
  return options
}

/** 준비에서 난 실패 — 글이 그대로 실패 이유다. `retire`면 그 프로세스는 다시 쓰지 않는다 */
class PrepareError extends Error {
  constructor(message: string, readonly retire: boolean) {
    super(message)
    this.name = 'PrepareError'
  }
}

function errorNameOf(err: unknown): string | null {
  const name = err instanceof AcpRpcError ? record(err.data)?.['errorName'] : null
  return typeof name === 'string' && name !== '' ? name : null
}

interface Ready {
  sessionId: string
  options: Map<string, ConfigOption>
  /** 세션의 누적 비용 — 다음 턴의 기준이다. 이어받은 세션은 모른다(null) */
  cost: number | null
}

interface ActiveTurn {
  spec: TurnSpec
  sink: TurnSink
  resolve: (end: TurnEnd) => void
  translator: AcpTranslator | null
  /** 프롬프트를 보냈다 — 그 앞의 줄(`session/load`가 되풀이하는 지난 대화)은 이 턴의 것이 아니다 */
  prompting: boolean
  interrupted: boolean
}

/**
 * 대화 하나의 opencode 프로세스 (`docs/sdlc/agent-sessions/` spec FR-4·13·15·19·22·24). `opencode acp`를 띄워 stdin을 열어 두고
 * JSON-RPC로 말한다. **턴의 끝은 `session/prompt`의 응답이다.**
 *
 * **준비(`initialize` → `session/new`|`session/load` → 2.x의 agent 고정)는 첫 턴 안에서 한다** — 띄우자마자가 아니다. opencode는
 * 세션을 열 때 MCP 서버에 붙는데 토큰은 턴이 도는 동안에만 산다(FR-16). 준비가 턴 안이라 그 줄들도 그 턴의 원본 로그에 남고,
 * 준비 실패는 그 턴의 실패 이유가 된다.
 *
 * 줄을 읽어 넘기기만 한다 — seq·로그·사용량 합치기·실패 이유 고르기는 manager의 일이다.
 */
export function createAcpSession(
  codec: AcpCodec, spec: SessionSpec, deps: SessionDeps, timing: AcpSessionTiming = {}
): AgentSession {
  const dialect: OpencodeDialect = spec.dialect ?? 'v1'
  const prepareTimeoutMs = timing.prepareTimeoutMs ?? PREPARE_TIMEOUT_MS
  const built = codec.command(spec)
  const args = spec.extraArgs ? [...spec.extraArgs, ...built.args] : built.args
  const launch = agentCommand(spec.env, built.cmd, args, { cwd: built.cwd, launcher: spec.launcher })
  const child = spawn(launch.cmd, launch.args, { cwd: launch.cwd, env: built.env, stdio: ['pipe', 'pipe', 'pipe'] })
  const stopper = createStopper(child, spec, deps)
  const stderr = collectStderr(child)

  let exited = false
  let exitCode: number | null = null
  let spawnError: string | null = null
  let turn: ActiveTurn | null = null
  let ready: Promise<Ready> | null = null
  let disposeTimer: NodeJS.Timeout | null = null
  const exitListeners: Array<() => void> = []

  // 죽은 프로세스의 stdin에 쓰면 EPIPE가 스트림 오류로 온다 — 리스너가 없으면 메인 프로세스가 죽는다
  child.stdin?.on('error', () => {})

  const client = createAcpClient((line) => {
    if (exited || !child.stdin || child.stdin.destroyed) throw new Error('OpenCode 프로세스가 끝났습니다')
    child.stdin.write(line)
  })

  function emit(active: ActiveTurn, events: RunEventInit[]): void {
    // opencode의 error 이벤트는 실패 이유다 (conversation-fixes FR-13)
    for (const event of events) active.sink.event(event, event.type === 'error')
  }

  function endTurn(end: TurnEnd): void {
    const active = turn
    if (!active) return
    turn = null
    active.resolve(end)
  }

  // 받은 줄 그대로 — 파싱 전이다 (FR-21). 턴 밖의 줄은 어느 run의 로그에도 쓰지 않는다 (FR-7).
  // 이어받을 때 agent가 되풀이하는 지난 대화(`session/update`)는 이 턴의 줄이 아니다 — 이을 때마다 대화 전체가 로그에 다시 쌓인다.
  client.onLine((line) => {
    const active = turn
    if (!active) return
    if (!active.prompting && line.includes('"session/update"')) return
    active.sink.rawLine(line)
  })

  client.onNotification((method, params) => {
    const active = turn
    // 번역기는 프롬프트를 보낼 때 선다 — 이어받을 때 되풀이되는 지난 대화(그 전의 update)는 이 턴의 이벤트가 아니다
    if (!active?.translator || method !== 'session/update') return
    emit(active, active.translator.update(record(params)?.['update']))
  })

  // agent → client 요청 (FR-15). 권한 물음은 오지 않아야 한다(묻지 않게 띄운다) — 그래도 오면 거부한다. 답하지 않으면
  // agent가 영영 기다린다. 그 밖의 요청(`fs/*`·`terminal/*`)에는 클라이언트가 "그런 메서드는 없다"로 답한다.
  client.onRequest((method, params) => {
    if (method !== 'session/request_permission') throw new AcpRpcError(-32601, `Method not found: ${method}`)
    const request = record(params)
    const toolCallId = record(request?.['toolCall'])?.['toolCallId']
    if (typeof toolCallId === 'string') turn?.translator?.asked(toolCallId)
    const options = Array.isArray(request?.['options']) ? request['options'].map(record) : []
    const reject = options.find((o) => o?.['kind'] === 'reject_once') ?? options.find((o) => o?.['kind'] === 'reject_always')
    const optionId = reject?.['optionId']
    return typeof optionId === 'string'
      ? { outcome: { outcome: 'selected', optionId } }
      : { outcome: { outcome: 'cancelled' } }
  })

  child.stdout?.on('data', (chunk: Buffer) => client.feed(chunk))

  function markExited(code: number | null): void {
    if (exited) return
    // 개행 없이 남은 조각까지 읽고 닫는다 — 기다리던 요청은 `AcpClosedError`로 풀리고, 턴의 끝은 아래가 말한다
    client.close()
    exited = true
    exitCode = code
    if (disposeTimer) { clearTimeout(disposeTimer); disposeTimer = null }
    stopper.cleanup()
    // 턴 도중에 죽었다 — 무엇으로 끝났든 그 턴은 실패다 (FR-4). 모으던 글은 남긴다
    const active = turn
    if (active?.translator) emit(active, active.translator.abort())
    endTurn({ kind: 'died', exitCode: code, stderr: stderr() })
    for (const cb of exitListeners) cb()
  }

  child.on('close', (code) => markExited(code))
  child.on('error', (err) => {
    spawnError = spawnErrorMessage(err, spec)
    if (turn) turn.sink.event({ type: 'error', runId: turn.spec.runId, at: Date.now(), message: spawnError }, true)
    markExited(null)
  })

  /** 세션을 연다. 플러그인 준비 중이라는 거부만 다시 묻는다 — 나머지는 다시 물어도 같다 (FR-24a) */
  async function openSession(method: string, params: unknown): Promise<unknown> {
    const retryForMs = timing.openRetryForMs ?? OPEN_RETRY_FOR_MS
    const deadline = Date.now() + retryForMs
    for (;;) {
      try {
        return await client.request(method, params, prepareTimeoutMs)
      } catch (err) {
        const name = errorNameOf(err)
        if (name === LOCATION_NOT_FOUND) throw new PrepareError(`OpenCode가 작업 디렉토리를 찾지 못했습니다: ${spec.cwd}`, true)
        if (name !== PLUGINS_NOT_READY) throw err
        if (Date.now() >= deadline) {
          throw new PrepareError(
            `OpenCode의 플러그인 준비가 ${Math.round(retryForMs / 1000)}초 안에 끝나지 않아 세션을 열지 못했습니다. ` +
            'opencode 설정(전역 ~/.config/opencode, repo의 opencode.json·.opencode)의 플러그인을 내려받을 수 있는지 — 네트워크·프록시·npm 레지스트리 — ' +
            '확인하거나, 쓰지 않는 플러그인을 지우세요. 자세한 내용은 ~/.local/share/opencode/log/opencode.log 에 있습니다.', true)
        }
        await new Promise((done) => setTimeout(done, timing.openRetryDelayMs ?? OPEN_RETRY_DELAY_MS))
      }
    }
  }

  /** 준비의 요청 하나 — 시간이 다 되거나 agent가 거부하면 그 글이 실패 이유다 */
  async function ask(
    method: string, params: unknown, what: string, retire: boolean,
    send: (method: string, params: unknown) => Promise<unknown> = (m, p) => client.request(m, p, prepareTimeoutMs)
  ): Promise<unknown> {
    try {
      return await send(method, params)
    } catch (err) {
      if (err instanceof AcpClosedError || err instanceof PrepareError) throw err
      // 답하지 않는 프로세스는 다시 쓰지 않는다 (FR-24)
      if (err instanceof AcpTimeoutError) throw new PrepareError(`OpenCode가 ${what} ${Math.round(prepareTimeoutMs / 1000)}초 안에 답하지 않았습니다.`, true)
      const detail = err instanceof Error ? err.message : String(err)
      const name = errorNameOf(err)
      throw new PrepareError(`OpenCode가 ${what} 거부했습니다: ${detail}${name ? ` (${name}) — 자세한 내용은 ~/.local/share/opencode/log/opencode.log 에 있습니다.` : ''}`, retire)
    }
  }

  /** 옵션 하나를 맞춘다. 응답의 지금 값이 요청과 다르면 실패다 — 조용히 다른 값으로 돌지 않는다 (FR-13·22) */
  async function setOption(session: Ready, id: string, value: string, label: string, retire: boolean): Promise<void> {
    const result = await ask('session/set_config_option', { sessionId: session.sessionId, configId: id, value }, `${label} 설정을`, retire)
    const options = readOptions(result)
    if (options) session.options = options
    const now = session.options.get(id)?.current ?? null
    if (now !== value) {
      throw new PrepareError(`OpenCode의 ${label}을(를) ${value}(으)로 맞추지 못했습니다 — 지금 값은 ${now ?? '없음'}입니다.`, retire)
    }
  }

  async function handshake(): Promise<Ready> {
    await ask('initialize', {
      protocolVersion: 1,
      // 파일·터미널을 대신 해 주지 않는다 — agent가 스스로 한다. 권한은 규칙이 정한다 (FR-15)
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'one-desk', version: '1' }
    }, '시작 요청에', true)

    // MCP는 `OPENCODE_CONFIG` 파일로 간다 — 여기 주면 2.0.18에서 도구가 서지 않는다 (FR-17)
    const resume = spec.resumeSessionId
    const opened = resume
      ? await ask('session/load', { sessionId: resume, cwd: spec.cwd, mcpServers: [] }, '세션 이어받기에', true, openSession)
      : await ask('session/new', { cwd: spec.cwd, mcpServers: [] }, '세션 만들기에', true, openSession)
    const sessionId = resume ?? record(opened)?.['sessionId']
    if (typeof sessionId !== 'string' || sessionId === '') throw new PrepareError('OpenCode가 세션 id를 주지 않았습니다.', true)

    const session: Ready = { sessionId, options: readOptions(opened) ?? new Map(), cost: resume ? null : 0 }
    // 2.x는 **늘** agent를 못박는다 — 빼면 프로젝트의 `default_agent`가 우리 규칙이 없는 agent로 돌린다 (FR-13)
    if (dialect === 'v2') await setOption(session, 'mode', ACP_MODE, 'agent', true)
    return session
  }

  /** 턴의 모델·variant를 맞춘다 (FR-22). 지금 값과 같으면 보내지 않는다 */
  async function configure(session: Ready, turnSpec: TurnSpec): Promise<void> {
    if (turnSpec.model !== null && session.options.get('model')?.current !== turnSpec.model) {
      await setOption(session, 'model', turnSpec.model, '모델', false)
    }
    const effort = session.options.get('effort')
    if (turnSpec.effort === null) {
      // 앞 턴이 고른 variant가 남지 않게 되돌린다. 1.18.30에는 `default`가 없다 — 되돌릴 값이 없어 그대로 둔다(spec §6의 9)
      if (effort && effort.current !== 'default' && effort.values.includes('default')) {
        await setOption(session, 'effort', 'default', 'variant', false)
      }
      return
    }
    // 옵션은 variant가 있는 모델을 골랐을 때만 선다 — 없는데 지정한 턴을 조용히 돌리지 않는다
    if (!effort) throw new PrepareError(`이 모델에는 variant가 없습니다 — ${turnSpec.effort}을(를) 쓸 수 없습니다. variant를 비우고 실행하세요.`, false)
    if (!effort.values.includes(turnSpec.effort)) {
      throw new PrepareError(`이 모델의 variant는 ${effort.values.join(' · ')}입니다 — ${turnSpec.effort}은(는) 없습니다.`, false)
    }
    if (effort.current !== turnSpec.effort) await setOption(session, 'effort', turnSpec.effort, 'variant', false)
  }

  async function drive(active: ActiveTurn): Promise<void> {
    const failed = (message: string, retire: boolean): void => {
      if (turn !== active) return
      if (active.translator) emit(active, active.translator.abort())
      active.sink.event({ type: 'error', runId: active.spec.runId, at: Date.now(), message }, true)
      endTurn({ kind: 'reported', status: 'failed', exitCode: null, stderr: stderr(), ...(retire ? { retire: true as const } : {}) })
    }

    let session: Ready
    try {
      ready ??= handshake()
      session = await ready
      if (turn !== active) return
      active.sink.progress?.('model')
      await configure(session, active.spec)
    } catch (err) {
      // 프로세스가 끝났다 — 끝은 markExited가 말한다
      if (err instanceof AcpClosedError) return
      if (err instanceof PrepareError) failed(err.message, err.retire)
      else failed(err instanceof Error ? err.message : String(err), true)
      return
    }
    if (turn !== active) return

    const translator = createAcpTranslator({ runId: active.spec.runId, dialect, costBefore: session.cost })
    active.translator = translator
    active.prompting = true
    // 세션 id는 프롬프트를 보내기 전에 안다 — 도는 중에 저장된다 (FR-5)
    // 모델도 여기서 안다 — `configure`가 맞춘 뒤의 값이다. 비우고 보낸 턴이면 세션의 기본 모델이다 (model-picker FR-14)
    emit(active, translator.begin(session.sessionId, session.options.get('model')?.current ?? null))
    try {
      active.sink.progress?.('send')
      const pending = client.request('session/prompt', {
        sessionId: session.sessionId,
        prompt: [{ type: 'text', text: acpPromptText(active.spec.prompt) }]
      })
      active.sink.progress?.('response')
      const response = await pending
      if (turn !== active) return
      session.cost = translator.cost()
      emit(active, translator.finish(response, { sessionId: session.sessionId, interrupted: active.interrupted }))
      endTurn({ kind: 'reported', status: null, exitCode: null, stderr: stderr() })
    } catch (err) {
      if (err instanceof AcpClosedError) return
      session.cost = translator.cost()
      // agent가 프롬프트를 오류로 끝냈다 — 그 글이 실패 이유다(무료 한도 등, FR-4). 프로세스는 멀쩡하다
      failed(err instanceof Error ? err.message : String(err), false)
    }
  }

  function runTurn(turnSpec: TurnSpec, sink: TurnSink): Promise<TurnEnd> {
    if (exited) {
      if (spawnError) sink.event({ type: 'error', runId: turnSpec.runId, at: Date.now(), message: spawnError }, true)
      return Promise.resolve({ kind: 'died', exitCode, stderr: stderr() })
    }
    return new Promise<TurnEnd>((resolve) => {
      const active: ActiveTurn = { spec: turnSpec, sink, resolve, translator: null, prompting: false, interrupted: false }
      turn = active
      void drive(active)
    })
  }

  return {
    get pid() { return child.pid },
    runTurn,
    /** 도는 턴을 멈춰 달라고 한다 (FR-8). 응답이 `cancelled`로 온다 — 프로세스는 남는다 */
    interrupt() {
      const active = turn
      if (!active || exited) return
      active.interrupted = true
      // 준비 중이면 멈춰 달라고 말할 세션이 아직 없다 — 프로세스를 끝낸다(다음 턴은 새 프로세스가 잇는다)
      if (!active.prompting || !ready) { stopper.stop(); return }
      void ready.then((session) => client.notify('session/cancel', { sessionId: session.sessionId }), () => {})
    },
    dispose(how) {
      if (exited) return
      if (how === 'kill-sync') { stopper.stopSync(); return }
      if (how === 'kill') { stopper.stop(); return }
      // stdin을 닫으면 스스로 끝난다(세 버전 실측 — 0.4초 안, 종료 코드 0). 남으면 트리째 끝낸다
      child.stdin?.end()
      if (disposeTimer) return
      disposeTimer = setTimeout(() => {
        disposeTimer = null
        if (!exited) stopper.stop()
      }, timing.disposeGraceMs ?? DISPOSE_GRACE_MS)
      disposeTimer.unref()
    },
    onExit(cb) {
      if (exited) cb()
      else exitListeners.push(cb)
    }
  }
}
