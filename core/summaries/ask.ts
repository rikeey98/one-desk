import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import type { AgentKind } from '@shared/models'
import { wslUncOf } from '@shared/wslPath'
import type { RunCli } from '../agent/types'
import type { AgentAdapter, PreflightResult } from '../runner/types'
import type { AgentSession, SessionDeps, TurnSink } from '../runner/session/types'
import { HOST_ENV, type ProcessEnvSpec } from '../wsl/env'
import { SUMMARY_RULES } from './prompt'

const TIMEOUT_MS = 120_000

export interface SummaryRequest {
  agentKind: AgentKind
  workspaceId: string
  /** 대화의 작업 디렉토리 — 실행 파일과 실행 환경을 정할 때만 쓴다. 요약은 거기서 돌지 않는다(FR-10) */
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
  claudeModel: () => string
  opencodeModel: (workspaceId: string) => string | null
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

  async function askClaude(executable: string, env: ProcessEnvSpec, material: string): Promise<string> {
    const out = await deps.runCliIn(env)({
      executable,
      args: claudeArgs(deps.claudeModel()),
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

  async function askOpencode(executable: string, pre: PreflightResult, request: SummaryRequest): Promise<string> {
    const model = deps.opencodeModel(request.workspaceId)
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
        { runId: id, prompt: `${SUMMARY_RULES}\n\n${request.material}`, model, effort: null }, sink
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
      const pre = await deps.preflight(request.agentKind, request.workspaceId, request.cwd)
      if (!pre.ok || !pre.executable) throw new Error(pre.reason ?? '실행 파일을 찾을 수 없습니다')
      mkdirSync(deps.emptyDir, { recursive: true })
      return request.agentKind === 'opencode'
        ? askOpencode(pre.executable, pre, request)
        : askClaude(pre.executable, deps.envOfCwd(request.workspaceId, request.cwd), request.material)
    },
    stop() {
      stopped = true
      for (const session of live) session.dispose('kill-sync')
    }
  }
}
