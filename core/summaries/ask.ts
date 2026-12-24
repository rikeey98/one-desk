import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import type { AgentKind } from '@shared/models'
import { wslUncOf } from '@shared/wslPath'
import type { RunCli } from '../agent/types'
import type { AgentAdapter, PreflightResult } from '../runner/types'
import type { AgentSession, SessionDeps, TurnSink } from '../runner/session/types'
import { HOST_ENV, type ProcessEnvSpec } from '../wsl/env'
import { SUMMARY_RULES } from './prompt'
import type { SummaryTarget } from './target'

const TIMEOUT_MS = 120_000

export interface SummaryRequest {
  /** 누가 어느 모델로 쓰나 — 대화를 한 agent가 아닐 수 있다 (FR-19, `summaryTargetOf`) */
  target: SummaryTarget
  /** 그 대화의 workspace — 실행 파일을 여기 기준으로 찾는다(workspace 예외 → 앱 기본값 → PATH) */
  workspaceId: string
  /** 대화의 작업 디렉토리 — claude의 실행 환경(WSL)을 정할 때만 쓴다. 요약은 거기서 돌지 않는다(FR-10) */
  cwd: string
  material: string
}

/** 요약 한 번. 실패하면 사람이 읽을 이유로 던진다 */
export interface SummaryAsker {
  ask(request: SummaryRequest): Promise<string>
  /** 앱 종료 경로 — 돌아오기 전에 OpenCode 프로세스가 끝나 있다 */
  stop(): void
}

export interface SummaryAskerDeps {
  preflight: (kind: AgentKind, workspaceId: string, cwd: string) => Promise<PreflightResult>
  envOfCwd: (workspaceId: string, cwd: string) => ProcessEnvSpec
  runCliIn: (env: ProcessEnvSpec) => RunCli
  opencode: Pick<AgentAdapter, 'openSession'>
  sessionDeps: SessionDeps
  /** 요약이 도는 빈 폴더 */
  emptyDir: string
}

function claudeArgs(model: string): string[] {
  return [
    '-p', '--output-format', 'json',
    '--tools', '', '--strict-mcp-config', '--no-session-persistence',
    '--model', model, '--system-prompt', SUMMARY_RULES
  ]
}

/** 출력에서 `result` 객체를 뒤에서부터 찾는다 — WSL의 로그인 셸이 프로필에서 찍은 글자가 앞에 붙을 수 있다(wsl-support §4-C) */
export function parseClaudeResult(stdout: string): { text: string; isError: boolean } | null {
  for (const line of stdout.split('\n').reverse()) {
    for (let at = line.indexOf('{'); at !== -1; at = line.indexOf('{', at + 1)) {
      let value: unknown
      try { value = JSON.parse(line.slice(at)) } catch { continue }
      const record = value as Record<string, unknown> | null
      if (record?.['type'] === 'result' && typeof record['result'] === 'string') {
        return { text: record['result'], isError: record['is_error'] === true }
      }
      break
    }
  }
  return null
}

export function createSummaryAsker(deps: SummaryAskerDeps): SummaryAsker {
  const live = new Set<AgentSession>()
  let stopped = false

  async function askClaude(executable: string, env: ProcessEnvSpec, model: string, material: string): Promise<string> {
    const out = await deps.runCliIn(env)({
      executable,
      args: claudeArgs(model),
      stdin: material,
      cwd: env.kind === 'wsl' ? wslUncOf(env.distro, '/tmp') : deps.emptyDir,
      timeoutMs: TIMEOUT_MS
    })
    const result = parseClaudeResult(out.stdout)
    if (result && !result.isError) return result.text
    throw new Error(
      result?.text || out.failure || out.stderr.trim().slice(0, 500) || `Claude Code가 답 없이 끝났습니다 (종료 코드 ${out.code ?? '없음'})`
    )
  }

  async function askOpencode(executable: string, pre: PreflightResult, model: string | null, material: string): Promise<string> {
    const id = randomUUID()
    const session = await deps.opencode.openSession({
      conversationId: `summary-${id}`, instanceId: id, agentKind: 'opencode', executable,
      env: HOST_ENV, cwd: deps.emptyDir, permission: 'read_only', dialect: pre.dialect ?? null,
      model, effort: null, resumeSessionId: null, mcp: null
    }, deps.sessionDeps)
    live.add(session)
    session.onExit(() => live.delete(session))
    if (stopped) { session.dispose('kill-sync'); throw new Error('앱이 종료되는 중입니다') }

    let text: string | null = null
    let failure: string | null = null
    let failed = false
    const sink: TurnSink = {
      rawLine() {},
      planUsage() {},
      event(event, failureReason) {
        if (event.type === 'result') {
          text = event.resultText
          failed = event.status === 'failed'
        }
        if (failureReason && event.type === 'error') failure = event.message
      }
    }
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; session.dispose('kill') }, TIMEOUT_MS)
    try {
      const end = await session.runTurn(
        { runId: id, prompt: `${SUMMARY_RULES}\n\n${material}`, model, effort: null }, sink
      )
      if (timedOut) throw new Error(`${TIMEOUT_MS / 1000}초 안에 끝나지 않았습니다`)
      if (end.kind === 'died' || end.status === 'failed' || failed || text === null) {
        throw new Error(failure ?? (end.stderr.trim().slice(0, 500) || 'OpenCode가 답 없이 끝났습니다'))
      }
      return text
    } finally {
      clearTimeout(timer)
      session.dispose('graceful')
    }
  }

  return {
    async ask(request) {
      const { target } = request
      // OpenCode의 요약은 늘 Windows의 빈 폴더에서 돈다 — 대화의 작업 디렉토리로 물으면 WSL repo의 대화가
      // "WSL repo에서는 OpenCode를 아직 쓸 수 없습니다"에 막힌다. 요약은 repo에서 돌지 않는다 (FR-20)
      const place = target.agentKind === 'opencode' ? deps.emptyDir : request.cwd
      const pre = await deps.preflight(target.agentKind, request.workspaceId, place)
      if (!pre.ok || !pre.executable) throw new Error(pre.reason ?? '실행 파일을 찾을 수 없습니다')
      mkdirSync(deps.emptyDir, { recursive: true })
      return target.agentKind === 'opencode'
        ? askOpencode(pre.executable, pre, target.model, request.material)
        : askClaude(pre.executable, deps.envOfCwd(request.workspaceId, request.cwd), target.model, request.material)
    },
    stop() {
      stopped = true
      for (const session of live) session.dispose('kill-sync')
    }
  }
}
