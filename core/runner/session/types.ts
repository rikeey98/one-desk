import type { AgentKind, IntegrationProgress, Permission, PlanUsage, RunStatus } from '@shared/models'
import type { RunEventInit } from '@shared/events'
import type { McpRunConfig, OpencodeDialect } from '../types'
import type { ProcessEnvSpec } from '../../wsl/env'
import type { GroupKiller } from '../../wsl/kill'
import type { ErrorSink } from '../../errors'

/** WSL 런처 — `path`·`pidfile`은 Linux 경로, `pidfileHost`는 같은 pidfile의 Windows 경로 (wsl-support FR-10·18) */
export interface SessionLauncher { path: string; pidfile: string; pidfileHost: string }

/**
 * 세션 프로세스 하나를 띄우는 데 드는 것 (`docs/sdlc/agent-sessions/` spec §2). 서명이 같은 턴은 떠 있는 프로세스를 다시 쓴다 —
 * 여기 있는 값 가운데 무엇이 서명인지는 어댑터가 정한다(`sessionSignature`).
 */
export interface SessionSpec {
  /** 대화 — 뿌리 run id */
  conversationId: string
  /** 프로세스마다 새 값 — MCP 토큰·설정 파일·pidfile의 이름이 된다 (FR-16) */
  instanceId: string
  agentKind: AgentKind
  executable: string
  env: ProcessEnvSpec
  cwd: string
  permission: Permission
  dialect: OpencodeDialect | null
  /** claude는 띄울 때의 인자다. opencode는 턴마다 옵션으로 맞춘다(`TurnSpec`) */
  model: string | null
  effort: string | null
  /** 있으면 그 세션을 잇는다 (`--resume` / `session/load`) */
  resumeSessionId: string | null
  mcp: McpRunConfig | null
  launcher?: SessionLauncher
  /** 테스트에서 가짜 CLI를 주입하는 통로 */
  extraArgs?: string[]
}

/**
 * 서명의 재료 (spec §2-2) — 프로세스를 띄울 때 정해져 떠 있는 동안 바꿀 수 없는 것. 어댑터가 이 가운데 제 것을 골라 문자열로
 * 만든다(`sessionSignature`). 턴의 서명이 떠 있는 프로세스의 것과 다르면 내리고 새로 띄운다.
 */
export type SignatureInput = Pick<SessionSpec, 'executable' | 'env' | 'cwd' | 'permission' | 'dialect' | 'model' | 'effort'>

/** 턴 하나. 프로세스가 아니라 이 턴에 매이는 것만 */
export interface TurnSpec {
  runId: string
  prompt: string
  model: string | null
  effort: string | null
}

/**
 * 세션이 턴 동안 밖으로 내는 것. **seq·로그·사용량 합치기·실패 이유 고르기는 받는 쪽(manager)이 한다** — 세션은 줄을 읽어
 * 넘기기만 한다.
 */
export interface TurnSink {
  progress?(stage: IntegrationProgress['stage']): void
  /** agent가 보낸 줄, 파싱하기 전 그대로 — `raw.jsonl`에 간다 (conversation-events FR-1) */
  rawLine(line: string): void
  /** `failureReason`이 참인 error 이벤트는 실패한 턴의 이유가 된다 (conversation-fixes FR-13) */
  event(e: RunEventInit, failureReason: boolean): void
  planUsage(u: Omit<PlanUsage, 'observedAt'>): void
}

/**
 * 턴이 어떻게 끝났나 (spec FR-3·FR-4). **프로세스가 죽어도 reject하지 않는다** — 결과로 말한다.
 *
 * - `reported` — CLI가 턴이 끝났다고 말했다. `status`가 null이면 그 턴의 `result` 이벤트가 말한 값을 쓴다.
 *   `exitCode`는 그때 프로세스가 살아 있으면 null이다. `retire`면 프로세스는 살아 있지만 **다시 쓰면 안 된다** — 다음 턴과 섞일
 *   일이 남았다(멈춘 턴의 백그라운드 작업). 풀이 내리고 다음 턴은 새 프로세스가 잇는다.
 * - `died` — 턴 도중 프로세스가 끝났다. 무엇으로 끝났든 그 턴은 실패다.
 */
export type TurnEnd =
  | { kind: 'reported'; status: RunStatus | null; exitCode: number | null; stderr: string; retire?: true }
  | { kind: 'died'; exitCode: number | null; stderr: string }

/** 대화 하나의 떠 있는 프로세스. 어댑터가 만든다 */
export interface AgentSession {
  readonly pid: number | undefined
  /** 한 번에 하나만 — 겹쳐 부르지 않는 것은 풀이 지킨다 */
  runTurn(turn: TurnSpec, sink: TurnSink): Promise<TurnEnd>
  /** 도는 턴을 멈춰 달라고 한다. 프로세스는 남는다(남지 못하는 세션은 스스로 끝낸다) */
  interrupt(): void
  /**
   * 프로세스를 내린다. `graceful`은 입력을 닫고 기다린 뒤 남으면 끝낸다, `kill`은 곧바로 트리째, `kill-sync`는 앱 종료
   * 경로 — **돌아오기 전에** 손자까지 끝나 있어야 한다(conversation-fixes FR-18).
   */
  dispose(how: 'graceful' | 'kill' | 'kill-sync'): void
  /** 프로세스가 끝났을 때 한 번 — 턴 밖에서 죽은 것을 풀이 알아야 한다 (spec FR-11) */
  onExit(cb: () => void): void
}

/**
 * 세션 프로세스를 띄우기 전에 마련하고 내릴 때 치우는 것 (`docs/sdlc/agent-sessions/` spec FR-16·16a) — MCP 토큰과 설정 파일,
 * WSL 런처의 pidfile, 실행 직전 확인. **턴이 아니라 프로세스에 매인다**: 실행 서비스가 만들어 턴에 실어 보내고, manager가
 * 프로세스를 띄울 때·내릴 때·턴 앞뒤에 부른다.
 */
export interface Provision {
  /** 프로세스를 띄우기 직전. 던지면 그 턴은 실패한다(글이 실패 이유가 된다) */
  prepare(instanceId: string): Promise<{ mcp: McpRunConfig | null; launcher?: SessionLauncher }>
  /** 프로세스가 끝났다(또는 띄우지 못했다) — 토큰을 폐기한다. 준비한 적이 없어도 불릴 수 있다 */
  release(instanceId: string): void
  /** 턴이 도는 동안만 토큰이 산다 */
  beginTurn(instanceId: string, runId: string): void
  endTurn(instanceId: string): void
}

/** 세션이 프로세스를 끝낼 때 쓰는 것. manager가 넘긴다 */
export interface SessionDeps {
  onError: ErrorSink
  /** WSL 그룹 종료 — 비동기(취소)·동기(앱 종료). 테스트가 바꿔 끼운다 (wsl-support FR-18) */
  killGroup: GroupKiller
  killGroupSync: GroupKiller
}
