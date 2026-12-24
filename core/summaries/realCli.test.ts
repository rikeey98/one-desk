import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentKind } from '@shared/models'
import { runCliIn } from '../agent/exec'
import { claudeCodeAdapter } from '../runner/adapters/claudeCode'
import { opencodeAdapter } from '../runner/adapters/opencode'
import { HOST_ENV } from '../wsl/env'
import { killGroup, killGroupSync } from '../wsl/kill'
import { createSummaryAsker } from './ask'
import { cleanSummary, summaryMaterial } from './prompt'
import type { SummaryTarget } from './target'

/**
 * 진짜 CLI로 요약 한 번 — `ONE_DESK_REAL_CLI=1 pnpm test core/summaries/realCli`. 모델을 실제로 부른다.
 * OpenCode는 `ONE_DESK_REAL_OPENCODE_MODEL`을 준 때만 돈다(바이너리는 `ONE_DESK_REAL_OPENCODE_PATH`, 없으면 PATH).
 */
const opencodeModel = process.env['ONE_DESK_REAL_OPENCODE_MODEL'] ?? null

const answer = `만료 검사가 \`<\`라서 경계에서 토큰이 살아남았습니다. \`src/auth.ts\`를 고치고 테스트를 붙였습니다. ${'세부 설명입니다. '.repeat(300)}`
const turns = Array.from({ length: 12 }, (_, i) => ({
  startedAt: 1, endedAt: 2, status: 'succeeded' as const, errorMessage: null,
  userPrompt: i === 0 ? '로그인이 한 시간 뒤에도 안 풀려. 고쳐줘' : `${i}번째 후속: @src/auth.ts 도 봐줘`,
  resultText: i === 11 ? '운영에 바로 배포할까요, 스테이징에서 하루 볼까요?' : answer
}))

async function summarize(agentKind: AgentKind): Promise<string> {
  const emptyDir = mkdtempSync(join(tmpdir(), 'one-desk-real-summary-'))
  const asker = createSummaryAsker({
    preflight: (kind) => kind === 'opencode'
      ? opencodeAdapter.preflight(process.env['ONE_DESK_REAL_OPENCODE_PATH'] ?? null)
      : claudeCodeAdapter.preflight(null),
    envOfCwd: () => HOST_ENV,
    runCliIn,
    opencode: opencodeAdapter,
    sessionDeps: { onError: console.error, killGroup, killGroupSync },
    emptyDir
  })
  const material = summaryMaterial(turns)
  const startedAt = Date.now()
  try {
    const target: SummaryTarget = agentKind === 'opencode'
      ? { agentKind, model: opencodeModel ?? null }
      : { agentKind, model: 'haiku' }
    const text = cleanSummary(await asker.ask({ target, workspaceId: 'w', cwd: emptyDir, material })) ?? ''
    console.log(`${agentKind}: 자료 ${material.length}자, ${((Date.now() - startedAt) / 1000).toFixed(1)}초\n${text}`)
    return text
  } finally {
    // OpenCode가 내려갈 때까지 Windows는 폴더를 지우지 못한다 — 지워지는 것이 곧 프로세스가 남지 않았다는 확인이다.
    // 동기로 지우면 세션의 종료 타이머가 돌지 못한다
    await rm(emptyDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
}

describe.skipIf(!process.env['ONE_DESK_REAL_CLI'])('진짜 CLI로 요약하기 (docs/sdlc/inbox-summary/)', () => {
  it('Claude Code', async () => {
    expect(await summarize('claude-code')).toMatch(/^한 일:[\s\S]*\n결과:[\s\S]*\n남은 일:[\s\S]*배포/)
  }, 130_000)

  it.skipIf(!opencodeModel)('OpenCode', async () => {
    expect(await summarize('opencode')).toMatch(/한 일:[\s\S]*남은 일:/)
  }, 140_000)
})
