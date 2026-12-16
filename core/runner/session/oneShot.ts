import { spawn, type ChildProcess } from 'node:child_process'
import type { AgentAdapter } from '../types'
import { createLineSplitter } from '../stream'
import { agentCommand } from '../executable'
import { collectStderr, createStopper, spawnErrorMessage } from './process'
import type { AgentSession, SessionDeps, SessionSpec, TurnEnd, TurnSink, TurnSpec } from './types'

/**
 * **임시** — 턴 하나를 돌면 끝나는 세션 (`docs/sdlc/agent-sessions/` plan 1단계). 예전 `manager.start`가 하던 일(명령 조립 →
 * spawn → 프롬프트를 stdin에 쓰고 닫기 → 종료 기다리기)을 `AgentSession`의 모양으로 옮긴 것이다. 프로세스는 `runTurn`에서
 * 뜨고 그 턴과 함께 끝난다 — 풀이 다시 쓰는 일이 없다.
 *
 * 어댑터가 `openSession`을 내기 전까지의 다리다. 7단계에서 지운다.
 */
export function createOneShotSession(adapter: AgentAdapter, spec: SessionSpec, deps: SessionDeps): AgentSession {
  let child: ChildProcess | null = null
  let stopper: ReturnType<typeof createStopper> | null = null
  let exited = false
  const exitListeners: Array<() => void> = []

  function markExited(): void {
    if (exited) return
    exited = true
    stopper?.cleanup()
    for (const cb of exitListeners) cb()
  }

  function runTurn(turn: TurnSpec, sink: TurnSink): Promise<TurnEnd> {
    const built = adapter.buildCommand({
      runId: turn.runId,
      cwd: spec.cwd,
      model: turn.model,
      // model과 같은 성격이다 — 빠뜨려도 타입이 막아주지 않는 자리였다면
      // effort가 화면에는 남고 CLI에는 안 가는 상태가 조용히 생긴다.
      effort: turn.effort,
      permission: spec.permission,
      prompt: turn.prompt,
      resumeSessionId: spec.resumeSessionId,
      executable: spec.executable,
      // 이 한 줄이 빠지면 MCP가 통째로 꺼진다. 각 계층의 단위 테스트는 전부 초록이다.
      mcp: spec.mcp,
      dialect: spec.dialect
    })
    // extraArgs가 있으면 그것을 앞에 붙인다 (테스트에서 가짜 CLI 주입)
    const args = spec.extraArgs ? [...spec.extraArgs, ...built.args] : built.args
    // Windows는 셔뱅을 모른다 — 가짜 CLI(.mjs)는 런처를 거쳐야 뜬다.
    const launch = agentCommand(spec.env, built.cmd, args, { cwd: built.cwd, launcher: spec.launcher })
    const proc = spawn(launch.cmd, launch.args, { cwd: launch.cwd, env: built.env, stdio: ['pipe', 'pipe', 'pipe'] })
    child = proc
    stopper = createStopper(proc, spec, deps)

    // 프롬프트는 stdin으로 넘긴다 (인자 길이 제한 회피).
    // 닫지 않으면 Claude Code가 3초를 기다린 뒤에야 진행한다.
    proc.stdin?.write(turn.prompt)
    proc.stdin?.end()

    const splitter = createLineSplitter((line) => {
      // **파싱하기 전에** 넘긴다 (conversation-events FR-1) — 어댑터가 버리는 줄·깨진 줄도 원본 로그에 남아야 한다.
      sink.rawLine(line)
      try {
        const plan = adapter.parsePlanUsage?.(line)
        if (plan) sink.planUsage(plan)
      } catch (err) {
        // 스트림 data 핸들러 안이라 새면 메인 프로세스가 내려간다. 잃는 것은 사이드바 한 줄뿐이다.
        deps.onError(`[manager] 요금제 사용량을 넘기지 못했습니다 (runId=${turn.runId})`, err)
      }
      for (const raw of adapter.parseLine(line, turn.runId)) {
        sink.event(raw, adapter.errorEventsAreFailureReasons === true)
      }
    })
    proc.stdout?.on('data', (chunk: Buffer) => splitter(chunk))
    const stderr = collectStderr(proc)

    return new Promise<TurnEnd>((resolve) => {
      let settled = false
      const done = (exitCode: number | null) => {
        // spawn 오류 뒤에 close가 또 올 수 있다
        if (settled) return
        settled = true
        splitter.flush()
        markExited()
        // 이 세션은 프로세스의 끝이 곧 턴의 끝이다 — 0으로 끝났으면 CLI가 턴을 끝낸 것으로 읽는다
        resolve(exitCode === 0
          ? { kind: 'reported', status: null, exitCode, stderr: stderr() }
          : { kind: 'died', exitCode, stderr: stderr() })
      }
      proc.on('close', (code) => done(code))
      proc.on('error', (err) => {
        sink.event({ type: 'error', runId: turn.runId, at: Date.now(), message: spawnErrorMessage(err, spec) }, true)
        done(null)
      })
    })
  }

  return {
    get pid() { return child?.pid },
    runTurn,
    interrupt() {
      if (!exited) stopper?.stop()
    },
    dispose(how) {
      // 아직 띄운 적이 없으면 끝낼 것이 없다 — 풀이 기다리지 않게 끝났다고 알린다
      if (!child) { markExited(); return }
      if (exited) return
      if (how === 'kill-sync') stopper?.stopSync()
      else stopper?.stop()
    },
    onExit(cb) {
      if (exited) cb()
      else exitListeners.push(cb)
    }
  }
}
