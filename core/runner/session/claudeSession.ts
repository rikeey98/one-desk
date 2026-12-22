import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { PlanUsage } from '@shared/models'
import type { RunEventInit } from '@shared/events'
import type { SpawnSpec } from '../types'
import { createLineSplitter } from '../stream'
import { agentCommand } from '../executable'
import { collectStderr, createStopper, spawnErrorMessage } from './process'
import type { AgentSession, SessionDeps, SessionSpec, TurnEnd, TurnSink, TurnSpec } from './types'

/** stdin을 닫은 뒤 프로세스가 스스로 끝나기를 기다리는 시간. 넘으면 트리째 끝낸다 (spec FR-9) */
export const DISPOSE_GRACE_MS = 5000

/**
 * 백그라운드 작업이 다 끝났는데 뒤따르는 턴(`init`)이 오지 않을 때 기다리는 시간 (spec FR-3). 재지 않은 가정의 안전망이다 —
 * 실측에서는 작업이 끝나는 순간 시키지 않은 턴이 시작했다(0.2~2.8초 뒤에 `result`).
 */
export const BACKGROUND_FALLBACK_MS = 5000

/** 세션이 어댑터에서 빌리는 것 — 명령과 줄 읽기. 세션은 claude의 방언을 모른다 */
export interface ClaudeCodec {
  /** 띄울 명령 — 지금 인자에 `--input-format stream-json`을 더한 것 (spec FR-25) */
  command(spec: SessionSpec): SpawnSpec
  parseLine(line: string, runId: string): RunEventInit[]
  parsePlanUsage(line: string): Omit<PlanUsage, 'observedAt'> | null
}

/**
 * 실패를 보고한 턴을 닫기 전에 stderr를 기다리는 시간. 실패 이유는 stderr인데(claude의 error 이벤트는 실패 이유가 아니다)
 * stdout의 `result`와 stderr는 다른 파이프라 순서가 없다 — 곧바로 닫으면 이유가 비기도 한다. 그 사이 프로세스가 끝나면
 * 그것이 끝이다(종료 코드가 남는다).
 */
export const STDERR_SETTLE_MS = 100

export interface ClaudeSessionTiming {
  disposeGraceMs?: number
  backgroundFallbackMs?: number
  stderrSettleMs?: number
}

interface ActiveTurn {
  spec: TurnSpec
  sink: TurnSink
  resolve: (end: TurnEnd) => void
  /** `result`를 받았지만 백그라운드 작업이 남아 열어 둔 턴 */
  sawResult: boolean
  /** 답 뒤에 시키지 않은 턴이 시작했다 — 그 `result`가 끝이다. 유예로 끊지 않는다 */
  followUp: boolean
  /** 닫기로 정했고 stderr를 기다리는 중이다 */
  settling: NodeJS.Timeout | null
  /** 멈춰 달라고 말했다 — 다음 `result`가 끝이다 */
  interrupted: boolean
  fallback: NodeJS.Timeout | null
  /**
   * 보내는 순간 CLI가 시키지 않은 턴을 돌고 있었다 — CLI는 우리 메시지를 줄 세웠다가 그 턴이 끝난 뒤에 돈다(2.1.330 실측).
   * 그 턴의 `result`까지는 이 턴의 줄이 아니다.
   */
  skippingStray: boolean
}

/**
 * 대화 하나의 claude 프로세스 (`docs/sdlc/agent-sessions/` spec FR-3·8·25·26·26a). `-p --input-format stream-json
 * --output-format stream-json`으로 띄워 stdin을 열어 두고, 턴마다 사용자 메시지 한 줄을 쓴다.
 *
 * **턴의 끝은 `result` 줄이다 — 프로세스 종료가 아니다.** 단, 백그라운드 작업이 남아 있으면 그 턴을 열어 둔다: 작업이 끝나면
 * 시키지 않은 턴이 한 번 더 돌고, 그 `result`까지가 이 턴이다(`docs/sdlc/background-wait/`).
 *
 * 줄을 읽어 넘기기만 한다 — seq·로그·사용량 합치기·실패 이유는 manager의 일이다.
 */
export function createClaudeSession(
  codec: ClaudeCodec, spec: SessionSpec, deps: SessionDeps, timing: ClaudeSessionTiming = {}
): AgentSession {
  const built = codec.command(spec)
  // extraArgs가 있으면 그것을 앞에 붙인다 (테스트에서 가짜 CLI 주입)
  const args = spec.extraArgs ? [...spec.extraArgs, ...built.args] : built.args
  // Windows는 셔뱅을 모른다 — 가짜 CLI(.mjs)는 런처를 거쳐야 뜬다. WSL이면 wsl.exe 아래 로그인 셸이다
  const launch = agentCommand(spec.env, built.cmd, args, { cwd: built.cwd, launcher: spec.launcher })
  const child = spawn(launch.cmd, launch.args, { cwd: launch.cwd, env: built.env, stdio: ['pipe', 'pipe', 'pipe'] })
  const stopper = createStopper(child, spec, deps)
  const stderr = collectStderr(child)

  let exited = false
  let exitCode: number | null = null
  /** 띄우지 못했다 — 첫 턴이 그 글을 실패 이유로 낸다 */
  let spawnError: string | null = null
  let turn: ActiveTurn | null = null
  /** 지금 도는 백그라운드 작업의 수. 프로세스의 것이다 — 턴을 넘어 남는다 */
  let pendingBackground = 0
  /** 턴 밖에서 CLI가 스스로 턴을 돌고 있다 (백그라운드 작업이 끝난 뒤의 시키지 않은 턴) */
  let strayActive = false
  /** `total_cost_usd`의 직전 값 — 턴마다의 비용 필드가 없는 판에서 차를 낸다 (FR-26a) */
  let lastTotalCost = 0
  let disposeTimer: NodeJS.Timeout | null = null
  const exitListeners: Array<() => void> = []

  // 죽은 프로세스의 stdin에 쓰면 EPIPE가 스트림 오류로 온다 — 리스너가 없으면 메인 프로세스가 죽는다.
  // 죽음은 close가 말한다.
  child.stdin?.on('error', () => {})

  function endTurn(end: TurnEnd): void {
    const active = turn
    if (!active) return
    turn = null
    if (active.fallback) clearTimeout(active.fallback)
    if (active.settling) clearTimeout(active.settling)
    active.resolve(end)
  }

  /** CLI의 보고로 턴을 닫는다. 실패를 보고했으면 이유(stderr)가 올 틈을 준다 */
  function closeReported(active: ActiveTurn, failed: boolean): void {
    const close = (): void => {
      if (turn === active) endTurn({ kind: 'reported', status: null, exitCode: null, stderr: stderr() })
    }
    if (!failed) { close(); return }
    if (active.settling) return
    active.settling = setTimeout(close, timing.stderrSettleMs ?? STDERR_SETTLE_MS)
  }

  /**
   * 그 턴의 비용만 남긴다 (FR-26a). `total_cost_usd`는 프로세스가 뜬 뒤의 누적이다 — 어댑터는 턴마다의 필드
   * (`model_usage_since_last_result`)가 있으면 그것을 읽고, 없는 판이면 누적을 그대로 준다. 그때는 여기서 직전 값과의 차를 낸다.
   */
  function turnCost(line: string, events: RunEventInit[]): void {
    const perTurn = line.includes('"model_usage_since_last_result"')
    for (const event of events) {
      if (event.type !== 'usage' || event.usage.costUsd === null) continue
      if (perTurn) continue
      const total = event.usage.costUsd
      event.usage = { ...event.usage, costUsd: Math.max(0, total - lastTotalCost) }
      lastTotalCost = total
    }
  }

  /**
   * 턴 밖에 온 줄 — 어느 run의 로그에도 쓰지 않는다 (FR-7). 프로세스의 상태만 따라간다. 그 가운데 `result`는 누군가의 답이
   * 버려졌다는 뜻이라 알린다.
   */
  function onStrayLine(line: string): boolean {
    let sawResult = false
    for (const event of codec.parseLine(line, '')) {
      if (event.type === 'notice' && event.kind === 'background' && typeof event.pending === 'number') {
        pendingBackground = event.pending
      } else if (event.type === 'session') {
        strayActive = true
      } else if (event.type === 'result') {
        strayActive = false
        sawResult = true
      }
    }
    if (sawResult) deps.onError(`[claude-session] 턴 밖에서 result가 왔습니다 — 버립니다 (대화 ${spec.conversationId})`, null)
    return sawResult
  }

  function onLine(line: string): void {
    const active = turn
    if (!active) {
      onStrayLine(line)
      return
    }
    if (active.skippingStray) {
      // 줄 세워진 우리 메시지 앞에서 도는 남의 턴이다. 그 result 뒤부터가 이 턴이다
      if (onStrayLine(line)) active.skippingStray = false
      return
    }

    // **파싱하기 전에** 넘긴다 (conversation-events FR-1) — 어댑터가 버리는 줄·깨진 줄도 원본 로그에 남아야 한다.
    active.sink.rawLine(line)
    try {
      const plan = codec.parsePlanUsage(line)
      if (plan) active.sink.planUsage(plan)
    } catch (err) {
      // 스트림 data 핸들러 안이라 새면 메인 프로세스가 내려간다. 잃는 것은 사이드바 한 줄뿐이다.
      deps.onError(`[claude-session] 요금제 사용량을 읽지 못했습니다 (runId=${active.spec.runId})`, err)
    }

    const events = codec.parseLine(line, active.spec.runId)
    turnCost(line, events)
    let result = false
    let failed = false
    for (const event of events) {
      // claude의 error 이벤트는 MCP 연결 경고다 — 실패 이유가 아니다 (conversation-fixes FR-13)
      active.sink.event(event, false)
      if (event.type === 'notice' && event.kind === 'background' && typeof event.pending === 'number') {
        pendingBackground = event.pending
      } else if (event.type === 'session' && active.sawResult) {
        // 시키지 않은 턴이 시작했다 — 그 result가 끝이다
        active.followUp = true
        if (active.fallback) clearTimeout(active.fallback)
        active.fallback = null
      } else if (event.type === 'result') {
        result = true
        failed = event.status === 'failed'
      }
    }
    // 이벤트를 넘기다 턴이 끝났을 수는 없다(끝내는 자리는 아래뿐이다) — 그래도 다시 본다
    if (turn !== active) return

    if (result) {
      if (active.interrupted) {
        // 멈춘 턴은 이 result가 끝이다. 백그라운드 작업이 남았으면 이 프로세스는 곧 시키지 않은 턴을 돈다 —
        // 다음 턴과 섞이지 않게 내린다(다음 턴은 새 프로세스가 --resume으로 잇는다)
        endTurn({ kind: 'reported', status: null, exitCode: null, stderr: stderr(), ...(pendingBackground > 0 ? { retire: true } : {}) })
        return
      }
      if (pendingBackground >= 1) {
        // 작업이 또 남았다 — 그것이 끝나면 턴이 한 번 더 돈다
        active.sawResult = true
        active.followUp = false
        return
      }
      closeReported(active, failed)
      return
    }

    // 답은 이미 왔고 백그라운드 작업이 방금 다 끝났다. 뒤따르는 턴이 오지 않으면 여기서 닫는다
    if (active.sawResult && !active.followUp && pendingBackground === 0 && !active.fallback) {
      active.fallback = setTimeout(() => {
        active.fallback = null
        if (turn === active) endTurn({ kind: 'reported', status: null, exitCode: null, stderr: stderr() })
      }, timing.backgroundFallbackMs ?? BACKGROUND_FALLBACK_MS)
      active.fallback.unref()
    }
  }

  const splitter = createLineSplitter(onLine)
  child.stdout?.on('data', (chunk: Buffer) => splitter(chunk))

  function markExited(code: number | null): void {
    if (exited) return
    exited = true
    exitCode = code
    splitter.flush()
    if (disposeTimer) { clearTimeout(disposeTimer); disposeTimer = null }
    stopper.cleanup()
    // 턴 도중에 죽었다 — 무엇으로 끝났든 그 턴은 실패다 (FR-4)
    endTurn({ kind: 'died', exitCode: code, stderr: stderr() })
    for (const cb of exitListeners) cb()
  }

  child.on('close', (code) => markExited(code))
  child.on('error', (err) => {
    spawnError = spawnErrorMessage(err, spec)
    if (turn) turn.sink.event({ type: 'error', runId: turn.spec.runId, at: Date.now(), message: spawnError }, true)
    markExited(null)
  })

  function send(message: unknown): boolean {
    if (exited || !child.stdin || child.stdin.destroyed) return false
    child.stdin.write(`${JSON.stringify(message)}\n`)
    return true
  }

  function runTurn(turnSpec: TurnSpec, sink: TurnSink): Promise<TurnEnd> {
    if (exited) {
      if (spawnError) sink.event({ type: 'error', runId: turnSpec.runId, at: Date.now(), message: spawnError }, true)
      return Promise.resolve({ kind: 'died', exitCode, stderr: stderr() })
    }
    return new Promise<TurnEnd>((resolve) => {
      turn = { spec: turnSpec, sink, resolve, sawResult: false, followUp: false, settling: null, interrupted: false, fallback: null, skippingStray: strayActive }
      // 조립한 글 그대로가 사용자 메시지의 content다 (FR-18)
      // Claude는 모델 인자를 프로세스 시작 때 받고, 세션 id는 메시지를 보낸 뒤에 알려 준다.
      if (child.pid) sink.progress?.('send')
      const sent = send({ type: 'user', message: { role: 'user', content: turnSpec.prompt }, parent_tool_use_id: null, session_id: '' })
      if (sent && child.pid) sink.progress?.('response')
    })
  }

  return {
    get pid() { return child.pid },
    runTurn,
    /** 도는 턴을 멈춰 달라고 한다 — 프로세스는 남는다 (FR-8). 30~40ms 안에 `result`가 온다(2.1.330 실측) */
    interrupt() {
      if (!turn || exited) return
      turn.interrupted = true
      // 말을 전할 길이 없으면 끝낸다 — 멈추라는 말은 반드시 닿아야 한다
      if (!send({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } })) stopper.stop()
    },
    dispose(how) {
      if (exited) return
      if (how === 'kill-sync') { stopper.stopSync(); return }
      if (how === 'kill') { stopper.stop(); return }
      // stdin을 닫으면 스스로 끝난다(0.14~0.9초, 종료 코드 0 — 실측). 남으면 트리째 끝낸다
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
