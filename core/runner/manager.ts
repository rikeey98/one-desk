import { join } from 'node:path'
import type { AgentKind, Permission, PlanUsage, RunStatus } from '@shared/models'
import type { RunEvent, RunEventInit, RunUsage } from '@shared/events'
import type { AgentAdapter, OpencodeDialect } from './types'
import { createLogWriter, createRawLogWriter, RAW_LOG_MAX_BYTES } from './logWriter'
import { killGroup as killGroupAsync, killGroupSync as killGroupSyncDefault, type GroupKiller } from '../wsl/kill'
import { rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createSessionPool, DEFAULT_MAX_IDLE, type Lease } from './session/pool'
import { createOneShotSession } from './session/oneShot'
import type { AgentSession, Provision, SessionDeps, TurnEnd, TurnSink } from './session/types'
import type { ErrorSink } from '../errors'
import type { ProcessEnvSpec } from '../wsl/env'

export interface RunManagerOptions {
  adapters: Record<AgentKind, AgentAdapter>
  /**
   * 로그 루트. run마다 `<logDir>/<runId>/`에 둘이 놓인다 — 정규화 이벤트 `stream.jsonl`과
   * CLI의 stdout 줄 그대로인 `raw.jsonl`(`docs/sdlc/conversation-events/` spec FR-1).
   */
  logDir: string
  onEvent: (event: RunEvent) => void
  /**
   * 로그 파일을 열지 못했을 때처럼, 삼킬 수밖에 없는 오류가 나가는 곳.
   *
   * **선택 인자가 아닌 이유:** 기본값을 두면 core/index.ts가 이 값을 넘기는
   * 배선 한 줄을 지워도 조용히 컴파일된다. 오류가 앱의 sink 대신 stderr로
   * 새는데 어떤 테스트도 빨개지지 않는다. 필수로 두면 typecheck가 막는다.
   */
  onError: ErrorSink
  /**
   * 계정의 요금제 사용률을 받은 순간 부른다 (`docs/sdlc/plan-usage/` FR-3). **저장하지 않는 값이라
   * 이벤트가 아니다** — 이벤트면 `stream.jsonl`에 쓰이고 run 이벤트로 흐른다.
   *
   * 필수인 이유는 `onError`와 같다 — core/index.ts의 배선 한 줄을 지우면 컴파일이 깨져야 한다.
   */
  onPlanUsage: (usage: PlanUsage) => void
  /**
   * 노는 세션 프로세스를 얼마나 둘 것인가(ms) (`docs/sdlc/agent-sessions/` spec FR-9·27). 놀기 시작할 때마다 읽는다 — 0이면 턴이
   * 끝나는 대로 내린다. **필수다** — 선택이면 core의 한 줄을 빠뜨려도 조용히 컴파일되고 대화마다 프로세스를 턴마다 새로 띄운다.
   */
  sessionIdleMs: () => number
  /** 멈춰 달라고 한 뒤 끝나기를 기다리는 시간. 테스트가 줄인다 — 기본은 `INTERRUPT_GRACE_MS` */
  interruptGraceMs?: number
  /**
   * `raw.jsonl`의 run당 상한(바이트). **테스트가 작게 주는 통로다** — 실제 실행은 비워
   * 두고 `RAW_LOG_MAX_BYTES`(32 MiB)를 쓴다(spec FR-3).
   */
  rawLogMaxBytes?: number
  /** WSL 그룹 종료 — 비동기(취소)·동기(앱 종료). 테스트가 바꿔 끼운다 (wsl-support FR-18) */
  killGroup?: GroupKiller
  killGroupSync?: GroupKiller
}

export interface StartSpec {
  runId: string
  /**
   * 이 턴의 대화 — 뿌리 run id (`docs/sdlc/agent-sessions/` spec FR-1). 턴은 그 대화의 세션 프로세스에서 돈다. **필수다** —
   * 선택이면 한 자리를 빠뜨려도 컴파일되고 그 길만 턴마다 새로 띄운다.
   */
  conversationId: string
  agentKind: AgentKind
  cwd: string
  model: string | null
  /** claude면 --effort, opencode면 --variant. **나르기만 한다 — 판단은 없다** */
  effort: string | null
  permission: Permission
  prompt: string
  resumeSessionId: string | null
  executable: string
  /** opencode의 방언 — 실행 서비스가 preflight 결과에서 옮긴다 (opencode-v2 FR-3). **나르기만 한다.** 필수다 */
  dialect: OpencodeDialect | null
  /**
   * 프로세스를 어디서 띄우나 (`docs/sdlc/wsl-support/` spec FR-8). **필수다** — 선택이면 실행 서비스가
   * 빠뜨려도 조용히 컴파일되고 WSL repo의 run이 Windows에서 돈다. 실행 서비스가 cwd의 repo에서 만든다.
   */
  env: ProcessEnvSpec
  /**
   * 세션 프로세스를 띄우기 전에 마련할 것 — MCP 토큰·설정 파일, WSL 런처, 실행 직전 확인 (agent-sessions FR-16a). **필수다** —
   * 빠지면 MCP가 통째로 꺼지는데 각 계층의 단위 테스트는 전부 초록이다.
   */
  provision: Provision
  timeoutMs?: number | null
  /** 테스트에서 가짜 CLI를 주입하는 통로. 실제 실행에서는 비어 있다. */
  extraArgs?: string[]
  /**
   * 프로세스를 띄우기 전에 먼저 흘려보낼 이벤트. 실행 전에 이미 알고 있는
   * 문제(예: 맥락에 담은 파일이 사라졌다)를 사용자에게 보이게 하는 통로다.
   * 조용히 넘기면 사용자는 agent가 읽고도 무시했다고 오해한다.
   */
  preEvents?: RunEventInit[]
  /**
   * 세션 id를 **알게 되는 즉시** 부른다 (`docs/sdlc/conversation-fixes/` spec FR-16).
   * 같은 id를 거듭 받으면 다시 부르지 않는다.
   *
   * 종료 때의 `RunOutcome.externalSessionId`만으로는 늦다 — 첫 턴이 도는 중 앱이 꺼지면
   * 행은 interrupted가 되는데 세션 id가 없어 그 대화를 이을 수 없다. 저장은 부르는
   * 쪽(실행 서비스)이 한다. manager는 DB를 모른다.
   *
   * **run마다 넘긴다 — manager 옵션이 아니다.** manager는 실행 서비스보다 먼저 만들어지고,
   * 저장할 run을 아는 것은 run을 띄우는 쪽이다.
   */
  onSession?: (runId: string, sessionId: string) => void
  /**
   * 이 턴이 끝나면 프로세스를 내린다 — 정기 실행이 낸 턴이다(다음 회차는 몇 시간 뒤다, agent-sessions FR-9의 5). **필수다** —
   * 선택이면 실행 서비스가 빠뜨려도 조용히 컴파일되고 정기 실행마다 프로세스가 유지 시간만큼 남는다.
   */
  retireAfterTurn: boolean
}

/**
 * 두 사용량을 겹친다 (`docs/sdlc/run-info/spec.md` §3-3).
 *
 * **필드마다 규칙이 다르다.** 토큰과 비용은 더하고(opencode는 스텝마다, claude는 턴에
 * 한 번 온다 — 하나를 더하면 그 하나가 되므로 한 규칙이 둘을 모두 맞춘다), 모델과
 * 컨텍스트 둘은 마지막 non-null이 이긴다(합이 아니라 상태다 — 컨텍스트를 더하면
 * 도구를 쓴 턴에서 창을 넘는다).
 *
 * null은 어느 쪽도 덮지 않는다. 모르는 값이 아는 값을 지우면 안 된다.
 */
export function mergeUsage(prev: RunUsage | null, next: RunUsage | null): RunUsage | null {
  if (!prev) return next
  if (!next) return prev

  const add = (a: number | null, b: number | null): number | null =>
    a === null ? b : b === null ? a : a + b
  const latest = <T>(a: T | null, b: T | null): T | null => (b === null ? a : b)

  return {
    model: latest(prev.model, next.model),
    inputTokens: add(prev.inputTokens, next.inputTokens),
    outputTokens: add(prev.outputTokens, next.outputTokens),
    cacheReadTokens: add(prev.cacheReadTokens, next.cacheReadTokens),
    cacheWriteTokens: add(prev.cacheWriteTokens, next.cacheWriteTokens),
    reasoningTokens: add(prev.reasoningTokens, next.reasoningTokens),
    costUsd: add(prev.costUsd, next.costUsd),
    contextTokens: latest(prev.contextTokens, next.contextTokens),
    contextWindow: latest(prev.contextWindow, next.contextWindow)
  }
}

/** 멈춰 달라고 말한 뒤 턴이 끝나기를 기다리는 시간. 넘으면 프로세스를 트리째 끝낸다 (spec FR-8) */
export const INTERRUPT_GRACE_MS = 5000

/**
 * 턴의 최종 상태 (`docs/sdlc/conversation-fixes/` spec FR-12, `docs/sdlc/agent-sessions/` spec FR-4). **순서가 곧 규칙이다** —
 * 취소 → 타임아웃 → 턴 도중 프로세스가 죽음 → CLI의 보고.
 *
 * **CLI가 보고한 succeeded는 죽은 프로세스를 이기지 못한다.** 턴이 끝났다는 말(`reported`) 없이 프로세스가 끝났으면
 * 그 앞에 무엇을 보고했든 실패다 — 중간 텍스트를 내고 죽은 턴이 성공으로 기록되면 안 된다. 턴마다 끝나는 세션은 종료
 * 코드 0만 "끝났다는 말"로 친다(그 밖의 종료 코드와 신호·spawn 실패는 `died`다).
 *
 * 반대 방향은 보고가 이긴다: claude는 `is_error: true`를 낸 뒤에도 프로세스가 멀쩡하다.
 *
 * **타임아웃은 failed다 — 사용자가 누른 취소가 아니다** (conversation-fixes FR-10). canceled로 끝내면 인박스에서
 * "대기 중 취소됨"과 섞이고 배지에서도 빠진다. 둘이 겹치면(시간이 다 된 뒤 사용자가 눌렀다) 사용자의 취소가 이긴다.
 */
export function judgeStatus(input: {
  canceled: boolean
  timedOut: boolean
  end: TurnEnd
  /** 그 턴의 `result` 이벤트가 말한 값. 세션이 직접 말한 값(`end.status`)이 있으면 그것이 먼저다 */
  reportedStatus: RunStatus | null
}): RunStatus {
  if (input.canceled) return 'canceled'
  if (input.timedOut) return 'failed'
  if (input.end.kind === 'died') return 'failed'
  return input.end.status ?? input.reportedStatus ?? 'succeeded'
}

export interface RunOutcome {
  status: RunStatus
  resultText: string | null
  /** 모델·토큰·컨텍스트. 스트림이 알려주지 않았으면 null이다 */
  usage: RunUsage | null
  externalSessionId: string | null
  needsAnswer: boolean
  exitCode: number | null
  errorMessage: string | null
  logPath: string
}

export function createRunManager(opts: RunManagerOptions) {
  /** 도는 턴 → 멈추기. 인자가 참이면 앱 종료 경로다 — 표시만 하고, 끝내는 것은 풀이 전부 동기로 한다 */
  const active = new Map<string, (shutdown: boolean) => void>()

  /**
   * 세션 풀 — 대화마다 프로세스 하나 (`docs/sdlc/agent-sessions/` spec §2-3). 세션을 내는 어댑터(`openSession`)의 프로세스는
   * 턴이 끝나도 남아 다음 턴이 다시 쓴다. 아직 옛 길인 어댑터는 턴마다 끝나는 세션이라 놀 것이 없다.
   */
  const pool = createSessionPool<{ cwd: string }>({ idleMs: opts.sessionIdleMs, maxIdle: DEFAULT_MAX_IDLE, onError: opts.onError })

  /** 떠 있는 세션 → 그것을 마련한 것. 턴 앞뒤로 토큰을 열고 닫을 때 쓴다 */
  const instances = new WeakMap<AgentSession, { instanceId: string; provision: Provision }>()

  /** 토큰 폐기는 던지지 않는다 — 프로세스가 끝나는 콜백 안에서 불린다 */
  function releaseProvision(provision: Provision, instanceId: string): void {
    try {
      provision.release(instanceId)
    } catch (err) {
      opts.onError(`[manager] 세션 프로세스의 준비물을 치우지 못했습니다 (instanceId=${instanceId})`, err)
    }
  }

  const sessionDeps: SessionDeps = {
    onError: opts.onError,
    killGroup: opts.killGroup ?? killGroupAsync,
    killGroupSync: opts.killGroupSync ?? killGroupSyncDefault
  }

  /**
   * run의 로그 파일 경로. 이 함수가 경로의 단일 출처다.
   * 호출자(실행 서비스)가 같은 계산을 따로 하면 DB의 log_path와 실제 파일이
   * 어긋나 재시작 후 로그 재현이 조용히 깨진다.
   */
  function logPathFor(runId: string): string {
    return join(opts.logDir, runId, 'stream.jsonl')
  }

  /**
   * run의 원본 줄 로그 경로 (spec FR-2). logPathFor와 같은 원칙이다 — 경로 계산은 이
   * 함수 한 자리뿐이다. DB에 컬럼이 없다: 정규화 로그와 같은 디렉토리라 유도된다.
   *
   * **읽는 코드는 없다**(FR-6) — `readLog`는 정규화 로그만 읽고, 이 파일은 화면에도
   * IPC에도 나가지 않는다. 파서가 좋아졌을 때 지난 대화에 다시 쓸 재료다.
   */
  function rawLogPathFor(runId: string): string {
    return join(opts.logDir, runId, 'raw.jsonl')
  }

  /**
   * run의 로그 폴더를 지운다. MCP 서버가 같은 프로세스에 있어 메인을 막지 않게 비동기로 지운다.
   * **run 행을 지운 뒤에 부른다** — 행은 되돌릴 수 없으므로 못 지워도 던지지 않는다.
   */
  async function removeLogs(runIds: readonly string[]): Promise<void> {
    for (const runId of runIds) {
      try {
        await rm(join(opts.logDir, runId), { recursive: true, force: true })
      } catch (err) {
        opts.onError(`로그를 지우지 못했습니다: ${runId}`, err)
      }
    }
  }

  function isRunning(runId: string): boolean {
    return active.has(runId)
  }

  async function start(spec: StartSpec): Promise<RunOutcome> {
    // 동시 실행 상한은 RunQueue가 본다. 여기 남은 것은 같은 run을 두 번 띄우지
    // 않는다는 방어선뿐이다 — 두 번 띄우면 로그 파일 하나에 두 턴이 쓴다.
    if (active.has(spec.runId)) {
      throw new Error(`이미 실행 중인 run입니다: ${spec.runId}`)
    }

    const adapter = opts.adapters[spec.agentKind]

    const logPath = logPathFor(spec.runId)
    const log = createLogWriter(logPath, opts.onError)
    // 두 로그는 서로 독립이다 — 원본 로그를 못 열어도 던지지 않고 onError로 한 번
    // 알린 뒤 쓰기를 건너뛴다. 정규화 로그와 run은 그대로 간다(spec FR-4).
    const rawLog = createRawLogWriter(
      rawLogPathFor(spec.runId), opts.rawLogMaxBytes ?? RAW_LOG_MAX_BYTES, opts.onError
    )

    let seq = 0
    let sessionId: string | null = null
    let resultText: string | null = null
    let usage: RunUsage | null = null
    let needsAnswer = false
    let reportedStatus: RunStatus | null = null
    let canceled = false
    let timedOut = false
    /** 프로세스가 낸 마지막 오류. 실패했을 때 stderr보다 먼저 실패 이유가 된다 (FR-13) */
    let lastError: string | null = null

    /**
     * 세션 id를 기억하고, 새 값이면 곧바로 알린다 (spec FR-16).
     *
     * **알림 실패를 삼킨다.** 스트림의 data 핸들러 안에서 불리므로 새면 처리되지 않은
     * 예외가 되어 메인 프로세스가 통째로 내려간다. 저장에 실패해도 이 run은 끝까지
     * 돌고, 종료 기록(`externalSessionId`)이 한 번 더 남긴다 — 잃는 것은 "도는 중에
     * 앱이 꺼졌을 때 이어가기"뿐이다.
     */
    function learnSession(next: string | null) {
      // claude 어댑터는 session_id가 없으면 빈 문자열을 싣는다 — 세션이 아니다.
      if (!next || next === sessionId) return
      sessionId = next
      if (!spec.onSession) return
      try {
        spec.onSession(spec.runId, next)
      } catch (err) {
        opts.onError(`[manager] 세션 id를 저장하지 못했습니다 — 도는 중에 끊기면 이어갈 수 없다 (runId=${spec.runId})`, err)
      }
    }

    function emit(raw: RunEventInit) {
      const event = { ...raw, seq: seq++ } as RunEvent
      log.write(event)
      opts.onEvent(event)

      if (event.type === 'session') learnSession(event.sessionId)
      if (event.type === 'usage') usage = mergeUsage(usage, event.usage)
      if (event.type === 'result') {
        reportedStatus = event.status
        resultText = event.resultText
        needsAnswer = event.needsAnswer
        learnSession(event.sessionId)
      }
    }

    /**
     * 세션이 턴 동안 내는 것을 받는다. **실패 이유는 여기서만 집는다** — `preEvents`의 error는 run을 실패시키지 않는
     * 실행 전 알림이라(맥락 파일을 못 읽었다), 그것이 실패 이유 자리를 차지하면 진짜 원인이 가려진다.
     *
     * 스트림 줄의 error는 **어댑터가 실패 이유라고 한 것만** 집는다(`errorEventsAreFailureReasons` — 세션이 그 값을 싣는다).
     * claude의 error는 MCP 연결 경고라, 집으면 사내 프록시 환경에서 실패한 run이 전부 "MCP에 연결하지 못했습니다"로
     * 기록된다. spawn 오류는 늘 실패 이유다.
     */
    const sink: TurnSink = {
      // stderr와 preEvents는 쓰지 않는다(FR-5) — agent가 보낸 줄만이다. 예외 하나(`rate_limit_event`, spec §7-A)는
      // writer가 뺀다(`RAW_LOG_EXCLUDED_TYPES`).
      rawLine: (line) => rawLog.write(line),
      event(raw, failureReason) {
        emit(raw)
        if (failureReason && raw.type === 'error' && raw.message) lastError = raw.message
      },
      /**
       * 요금제 사용률을 넘긴다 (plan-usage FR-3). **실패를 삼킨다** — `learnSession`과 같은 이유로, 스트림 data 핸들러
       * 안이라 새면 메인 프로세스가 내려간다. 잃는 것은 사이드바 한 줄뿐이다.
       */
      planUsage(plan) {
        try {
          opts.onPlanUsage({ ...plan, observedAt: Date.now() })
        } catch (err) {
          opts.onError(`[manager] 요금제 사용량을 넘기지 못했습니다 (runId=${spec.runId})`, err)
        }
      }
    }

    // 프로세스보다 먼저 흘린다. seq가 0부터라 로그의 맨 앞에 온다.
    for (const raw of spec.preEvents ?? []) emit(raw)

    let lease: Lease | null = null
    let turnEnded = false
    /** 턴을 프로세스에 보냈다. 보내기 전에 멈춘 프로세스는 멀쩡하다 — 다음 턴이 쓴다 */
    let turnStarted = false
    let graceTimer: NodeJS.Timeout | null = null
    /** 말로 멈추지 못해 프로세스를 끝냈다 — 그 프로세스는 다시 쓰지 않는다 */
    let killed = false

    /**
     * 도는 턴을 멈춘다 — 취소와 시간 초과가 같이 쓴다 (spec FR-8). **먼저 말로**(`interrupt`) 하고, 유예 안에 턴이
     * 끝나지 않으면 프로세스를 트리째 끝낸다. 세션을 아직 받지 못했으면(띄우는 중) 받은 뒤에 `canceled`·`timedOut`을 본다.
     */
    function requestStop(): void {
      const session = lease?.session
      if (!session || turnEnded) return
      session.interrupt()
      if (graceTimer) return
      graceTimer = setTimeout(() => {
        if (turnEnded) return
        killed = true
        session.dispose('kill')
      }, opts.interruptGraceMs ?? INTERRUPT_GRACE_MS)
      graceTimer.unref()
    }

    // 등록은 첫 await보다 앞이어야 한다 — 실행 서비스의 취소가 `isRunning`으로 이 run을 찾는다.
    active.set(spec.runId, (shutdown) => {
      canceled = true
      // 앱 종료 경로는 풀이 도는 것·노는 것을 한꺼번에 동기로 끝낸다(`cancelAll`)
      if (!shutdown) requestStop()
    })

    let timer: NodeJS.Timeout | null = null
    if (spec.timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true
        requestStop()
      }, spec.timeoutMs)
    }

    let end: TurnEnd | null = null
    try {
      // 서명 — 띄울 때 정해져 바꿀 수 없는 것. 떠 있는 프로세스의 것과 다르면 풀이 내리고 새로 띄운다 (spec FR-2)
      const openSession = adapter.openSession?.bind(adapter)
      const signature = openSession && adapter.sessionSignature
        ? adapter.sessionSignature({
          executable: spec.executable, env: spec.env, cwd: spec.cwd, permission: spec.permission,
          dialect: spec.dialect, model: spec.model, effort: spec.effort
        })
        : `one-shot:${spec.runId}`
      const opened = pool.acquire(spec.conversationId, signature, { cwd: spec.cwd }, async () => {
        // 프로세스마다 새 값이다 — 토큰·설정 파일·pidfile의 이름이 된다 (FR-16)
        const instanceId = randomUUID()
        const provision = spec.provision
        let session: AgentSession
        try {
          const prepared = await provision.prepare(instanceId)
          const sessionSpec = {
            conversationId: spec.conversationId,
            instanceId,
            agentKind: spec.agentKind,
            executable: spec.executable,
            env: spec.env,
            cwd: spec.cwd,
            permission: spec.permission,
            dialect: spec.dialect,
            model: spec.model,
            effort: spec.effort,
            resumeSessionId: spec.resumeSessionId,
            mcp: prepared.mcp,
            ...(prepared.launcher ? { launcher: prepared.launcher } : {}),
            ...(spec.extraArgs ? { extraArgs: spec.extraArgs } : {})
          }
          session = openSession && adapter.sessionSignature
            ? await openSession(sessionSpec, sessionDeps)
            : createOneShotSession(adapter, sessionSpec, sessionDeps)
        } catch (err) {
          // 준비가 토큰을 등록한 뒤에 실패했을 수 있다 — 등록된 적이 없으면 아무 일도 하지 않는다
          releaseProvision(provision, instanceId)
          throw err
        }
        instances.set(session, { instanceId, provision })
        // 토큰은 프로세스와 함께 죽는다 — 내리는 자리가 어디든 여기 한 곳이다
        session.onExit(() => releaseProvision(provision, instanceId))
        return session
      })
      try {
        lease = await opened
      } catch (err) {
        // 프로세스를 띄우지 못했다. **멈추라는 말이 먼저 왔으면 실패가 아니다** (conversation-fixes FR-7) — 사용자가 멈춘 턴이
        // 읽을 필요 없는 오류 문구로 인박스·배지에 오르면 안 된다. 그 밖에는 던진다: 그 글이 실패 이유가 된다.
        if (!canceled && !timedOut) throw err
      }

      if (lease === null || canceled || timedOut) {
        // 세션을 받는 사이에 멈추라는 말이 왔다 — 턴을 보내지 않는다
        end = { kind: 'died', exitCode: null, stderr: '' }
      } else {
        // 토큰은 턴이 도는 동안만 받는다 (FR-16). **턴이 어떻게 끝나든 닫는다.**
        const instance = instances.get(lease.session)
        instance?.provision.beginTurn(instance.instanceId, spec.runId)
        turnStarted = true
        try {
          end = await lease.session.runTurn(
            { runId: spec.runId, prompt: spec.prompt, model: spec.model, effort: spec.effort }, sink
          )
        } finally {
          instance?.provision.endTurn(instance.instanceId)
        }
      }
    } finally {
      turnEnded = true
      if (timer) clearTimeout(timer)
      if (graceTimer) clearTimeout(graceTimer)
      // 등록을 지우지 않으면 이미 끝난 run의 클로저가 계속 쌓인다.
      active.delete(spec.runId)
      // 둘 다 닫은 뒤에 돌려준다. 닫지 않으면 run마다 파일 핸들이 하나씩 새고, 기다리지
      // 않으면 돌려받은 쪽이 아직 쓰는 중인 파일을 본다. close는 실패한 writer에서도
      // 매달리지 않는다(매달리면 동시 실행 슬롯이 영영 점유된다).
      await Promise.all([log.close(), rawLog.close()])
      // 턴이 끝났다고 말한 프로세스만 놀게 둔다. 죽었거나 죽인 것, 턴을 끝내지 못한 것은 풀에서 뺀다.
      if (lease) {
        const alive = !killed && (turnStarted ? end !== null && end.kind === 'reported' : true)
        // 살아 있지만 다시 쓰면 안 되는 프로세스는 정리해서 내린다 — 다음 턴은 새 프로세스가 잇는다
        if (alive && (spec.retireAfterTurn || (end?.kind === 'reported' && end.retire))) lease.discard('graceful')
        else if (alive) lease.release()
        else lease.discard('kill')
      }
    }

    // 여기까지 왔으면 턴의 끝이 있다 — 세션을 얻지 못했으면 위에서 던졌다
    if (end === null) throw new Error(`턴의 끝을 받지 못했습니다: ${spec.runId}`)

    const status = judgeStatus({ canceled, timedOut, end, reportedStatus })

    // 실패 이유는 **마지막 error 이벤트 → stderr** 순이다 (spec FR-13). json 모드의
    // opencode는 오류를 stderr에 쓰지 않고 stdout의 error 줄로만 낸다 — stderr만 보면
    // 이유 없는 실패가 된다. error 이벤트는 실패 이유로 인정된 것만 모인다
    // (sink.event) — claude의 MCP 연결 경고는 실패한 run에서도 싣지 않는다.
    const errorMessage =
      canceled ? null
      : timedOut ? '실행 시간이 초과되어 중단했습니다.'
      : status !== 'failed' ? null
      : lastError ?? (end.stderr || null)

    return {
      status, resultText, usage,
      externalSessionId: sessionId, needsAnswer, exitCode: end.exitCode, errorMessage, logPath
    }
  }

  function cancel(runId: string): void {
    active.get(runId)?.(false)
  }

  /**
   * 세션 프로세스를 전부 끝낸다 — 도는 것과 노는 것 모두. **앱 종료 경로 전용이다**(`core.shutdown`, will-quit).
   *
   * 트리 종료를 **기다린다**(`kill-sync`). Windows의 비동기 taskkill은 메인 프로세스가 끝나며 함께 죽어, agent가 띄운
   * 손자 프로세스가 주인 없이 남는다(`docs/sdlc/conversation-fixes/` spec FR-18). 돌아온 순간 손자까지 없어야 한다
   * (`docs/sdlc/agent-sessions/` spec FR-10).
   */
  function cancelAll(): void {
    for (const fn of active.values()) fn(true)
    pool.disposeAll('kill-sync')
  }

  /**
   * 그 대화의 프로세스를 내린다 — 놀고 있으면 지금(stdin을 닫고 유예 뒤 트리 종료), 턴을 도는 중이면 그 턴이 끝날 때
   * (agent-sessions FR-9의 4). 대화를 끝냈거나 그 workspace를 지웠을 때 부른다. 없는 대화면 아무 일도 없다.
   */
  function retire(conversationId: string): void {
    pool.retire(conversationId)
  }

  /** 작업 디렉토리가 조건에 맞는 프로세스를 내린다 — 그 repo를 지웠거나 경로·실행 환경을 바꿨다 (FR-9의 4) */
  function retireCwd(matches: (cwd: string) => boolean): void {
    pool.retireWhere((info) => matches(info.meta.cwd))
  }

  /** 지금 떠 있는 세션 프로세스의 수 — 턴을 도는 것(busy)과 다음 턴을 기다리는 것(idle) (spec NFR-4) */
  function liveSessions(): { busy: number; idle: number } {
    return pool.count()
  }

  return { start, cancel, cancelAll, retire, retireCwd, isRunning, liveSessions, logPathFor, rawLogPathFor, removeLogs }
}

export type RunManager = ReturnType<typeof createRunManager>
