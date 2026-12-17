import type { InstanceContext, McpHost, PreparedMcp } from './host'

/**
 * 테스트용 — 토큰을 만들고 **턴을 연다**. 토큰은 죽은 채로 태어나 `beginTurn`이 열어야 받는다
 * (`docs/sdlc/agent-sessions/` spec FR-16). 도구를 부르는 테스트는 거의 전부 "턴이 도는 중"을 전제하므로 그 두 걸음을 묶었다 —
 * `runId` 하나가 프로세스의 id이자 열린 턴의 id가 된다. 턴 밖의 토큰을 보는 테스트는 `host.prepare`를 직접 부른다.
 */
export async function prepareInTurn(
  host: Pick<McpHost, 'prepare' | 'beginTurn'>,
  ctx: Omit<InstanceContext, 'instanceId'> & { runId: string }
): Promise<PreparedMcp> {
  const { runId, ...rest } = ctx
  const prepared = await host.prepare({ instanceId: runId, ...rest })
  host.beginTurn(runId, runId)
  return prepared
}
