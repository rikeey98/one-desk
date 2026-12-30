import { describe, expect, it } from 'vitest'
import type { Repo, Run, Workspace } from '@shared/models'
import { homeSetup, runningTurns, type RunningSources } from './running'

const ws = (id: string, name = id, kind: Workspace['kind'] = 'normal'): Workspace => ({
  id, name, description: null, defaultAgentKind: 'claude-code', defaultModelClaude: null, defaultModelOpencode: null, defaultEffortClaude: null,
  defaultVariantOpencode: null, defaultPermission: 'edit', claudePath: null, opencodePath: null, kind, createdAt: 1, updatedAt: 1
})
const repo = (id: string, workspaceId: string, path: string): Repo => ({
  id, workspaceId, name: id, path, description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 1
})
const run = (id: string, workspaceId: string, over: Partial<Run> = {}): Run => ({
  id, workspaceId, agentKind: 'claude-code', model: null, effort: null, cwd: '/w/api', permission: 'edit', userPrompt: `지시 ${id}`, assembledPrompt: '',
  status: 'running', externalSessionId: null, parentRunId: null, rootRunId: null, title: null, closedAt: null, issue: null, resultText: null,
  needsAnswer: false, timeoutMs: null, exitCode: null, errorMessage: null, logPath: '', reviewedAt: null, reviewedKind: null, startedAt: 100,
  endedAt: null, createdAt: 90, contextItems: [], usage: null, ...over
})
/** 실제 저장소처럼 최신순으로 준다 */
const sources = (seed: { workspaces?: Workspace[]; home?: Workspace; repos?: Repo[]; runs?: Run[]; live?: ReturnType<RunningSources['live']> }): RunningSources => ({
  workspaces: () => seed.workspaces ?? [], home: () => seed.home ?? null,
  repos: (id) => (seed.repos ?? []).filter((r) => r.workspaceId === id),
  runs: (id) => (seed.runs ?? []).filter((r) => r.workspaceId === id).sort((a, b) => b.createdAt - a.createdAt),
  live: () => seed.live ?? null
})

describe('runningTurns (docs/sdlc/agent-status/ FR-4)', () => {
  it('대화마다 도는 턴 하나 — 제목은 뿌리의 것, 도구와 글은 스냅샷에서 온다', () => {
    const got = runningTurns(sources({
      workspaces: [ws('a', '회사')], repos: [repo('api', 'a', '/w/api')], live: { currentTool: 'Bash', lastText: '고치는 중' },
      runs: [
        run('c1', 'a', { status: 'succeeded', title: '배치 고치기', createdAt: 10 }),
        run('c1-2', 'a', { rootRunId: 'c1', createdAt: 20, startedAt: 25 }),
        run('c1-3', 'a', { rootRunId: 'c1', status: 'pending', createdAt: 30, startedAt: null }),
        run('done', 'a', { status: 'succeeded' })
      ]
    }))
    expect(got).toEqual([{
      workspaceId: 'a', workspaceName: '회사', repoId: 'api', repoName: 'api', conversationId: 'c1', runId: 'c1-2', title: '배치 고치기', turns: 3,
      startedAt: 25, currentTool: 'Bash', lastText: '고치는 중'
    }])
  })

  it('워크스페이스를 넘어 오래 돈 것부터이고, 홈 대화의 턴도 있다 — 실행 슬롯이 그것을 센다', () => {
    const got = runningTurns(sources({
      workspaces: [ws('a'), ws('b')], home: ws('h', '홈', 'home'),
      runs: [run('late', 'a', { startedAt: 300 }), run('home', 'h', { startedAt: 200, cwd: '/data/home' }), run('early', 'b', { startedAt: 100 })]
    }))
    expect(got.map((r) => [r.runId, r.workspaceName, r.repoName, r.currentTool])).toEqual([
      ['early', 'b', null, null], ['home', '홈', null, null], ['late', 'a', null, null]
    ])
  })
})

describe('homeSetup (docs/sdlc/home-dispatch/ dispatch FR-9a)', () => {
  it.each([
    [{}, { workspace: false, repo: false, conversation: false }],
    [{ workspaces: [ws('a')] }, { workspace: true, repo: false, conversation: false }],
    [{ workspaces: [ws('a'), ws('b')], repos: [repo('r', 'b', '/r')] }, { workspace: true, repo: true, conversation: false }],
    [{ home: ws('h', '홈', 'home'), runs: [run('x', 'h')] }, { workspace: false, repo: false, conversation: true }]
  ])('%#', (seed, want) => expect(homeSetup(sources(seed))).toEqual(want))
})
