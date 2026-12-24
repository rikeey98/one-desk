import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestDb } from '../db/repositories/testing'
import { createRunRepository } from '../db/repositories/run'
import { createSummaryRepository } from '../db/repositories/summary'
import { createWorkspaceRepository } from '../db/repositories/workspace'
import type { Database } from '../db/open'
import type { SummaryRequest } from './ask'
import { createSummaryService } from './service'
import type { SummaryTarget } from './target'

describe('대화 요약 서비스 (docs/sdlc/inbox-summary/)', () => {
  let db: Database
  let ws: string
  let runs: ReturnType<typeof createRunRepository>
  let asked: Array<SummaryRequest & { resolve: (text: string) => void; reject: (err: Error) => void }>
  let service: ReturnType<typeof createSummaryService>
  const onChange = vi.fn()
  let targetOf: (turn: { agentKind: string; workspaceId: string }) => SummaryTarget

  beforeEach(() => {
    db = makeTestDb()
    ws = createWorkspaceRepository(db).create({ name: 'ws' }).id
    runs = createRunRepository(db)
    asked = []
    targetOf = () => ({ agentKind: 'claude-code', model: 'haiku' })
    onChange.mockClear()
    service = createSummaryService({
      rows: createSummaryRepository(db),
      conversations: (ids) => runs.conversationsOf(ids),
      asker: {
        ask: (request) => new Promise((resolve, reject) => { asked.push({ ...request, resolve, reject }) }),
        stop: vi.fn()
      },
      target: (turn) => targetOf(turn),
      onChange,
      onError: () => {}
    })
  })
  afterEach(() => { db.$client.close() })

  function turn(prompt: string, answer: string | null, parentRunId?: string): string {
    const id = runs.create({
      workspaceId: ws, agentKind: 'claude-code', model: null, effort: null, cwd: '/repo', permission: 'read_only',
      userPrompt: prompt, assembledPrompt: prompt, logPath: '/tmp/x', context: [], ...(parentRunId ? { parentRunId } : {})
    }).id
    if (answer !== null) {
      runs.markStarted(id)
      runs.markFinished(id, { status: 'succeeded', exitCode: 0, resultText: answer, errorMessage: null, needsAnswer: false, externalSessionId: null, usage: null })
    }
    return id
  }
  const digest = (id: string) => service.digests([id])[0]!
  const settle = () => new Promise((r) => setTimeout(r, 0))

  it('맡기면 도는 중이고, 끝나면 요약이 남으며, 시작과 끝을 알린다', async () => {
    const root = turn('만료 버그', '고쳤습니다')
    turn('테스트도', '붙였습니다', root)
    expect(digest(root)).toMatchObject({ title: '만료 버그', turns: 2, summarizable: true, summary: null, job: { state: 'idle' } })

    service.request([root])
    expect(digest(root).job).toEqual({ state: 'running' })
    expect(onChange).toHaveBeenCalledTimes(1)
    // 오래된 순이다
    expect(asked[0]!.material.indexOf('만료 버그')).toBeLessThan(asked[0]!.material.indexOf('테스트도'))

    asked[0]!.resolve('- **한 일:** 고쳤다')
    await settle()
    expect(digest(root)).toMatchObject({ summary: { text: '한 일: 고쳤다', newerTurns: 0 }, job: { state: 'idle' } })
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('띄우는 순간의 설정으로 누가 쓸지 정한다 — 마지막 턴의 agent와 workspace를 넘긴다 (FR-19·21)', async () => {
    const root = turn('첫 지시', '답')
    const seen: Array<{ agentKind: string; workspaceId: string }> = []
    targetOf = (t) => { seen.push({ agentKind: t.agentKind, workspaceId: t.workspaceId }); return { agentKind: 'opencode', model: 'inhouse/free' } }

    service.request([root])
    expect(asked[0]).toMatchObject({ target: { agentKind: 'opencode', model: 'inhouse/free' }, workspaceId: ws, cwd: '/repo' })
    expect(seen).toEqual([{ agentKind: 'claude-code', workspaceId: ws }])

    // 도는 중에 설정이 바뀌어도 이미 띄운 요약은 그대로다
    targetOf = () => ({ agentKind: 'claude-code', model: 'sonnet' })
    asked[0]!.resolve('한 일: 가')
    await settle()
    service.request([root])
    expect(asked[1]!.target).toEqual({ agentKind: 'claude-code', model: 'sonnet' })
  })

  it('요약한 뒤 끝난 턴만 센다 — 도는 턴은 아직 할 말이 없다. 다시 요약하면 0이 된다', async () => {
    const root = turn('첫 지시', '답')
    service.request([root])
    // 요약이 도는 사이에 끝난 턴도 요약에 없다
    turn('둘째', '답2', root)
    asked[0]!.resolve('한 일: 하나')
    await settle()
    turn('셋째', null, root)
    expect(digest(root).summary?.newerTurns).toBe(1)
    service.request([root])
    asked[1]!.resolve('한 일: 둘')
    await settle()
    expect(digest(root).summary).toMatchObject({ text: '한 일: 둘', newerTurns: 0 })
  })

  it('실패하면 이유가 남고 앞의 요약은 지워지지 않는다. 다시 맡길 수 있다', async () => {
    const root = turn('지시', '답')
    service.request([root])
    asked[0]!.resolve('한 일: 하나')
    await settle()
    service.request([root])
    asked[1]!.reject(new Error('Not logged in'))
    await settle()
    expect(digest(root)).toMatchObject({ summary: { text: '한 일: 하나' }, job: { state: 'failed', error: 'Not logged in' } })
    service.request([root])
    expect(asked).toHaveLength(3)
  })

  it('동시에 둘까지 돌고, 도는 대화는 다시 넣지 않으며, 모르는 id는 무시한다', async () => {
    const ids = [turn('a', '1'), turn('b', '2'), turn('c', '3')]
    service.request([...ids, '없는-id'])
    service.request(ids)
    expect(asked).toHaveLength(2)
    expect(digest(ids[2]!).job.state).toBe('running')
    asked[0]!.resolve('한 일: a')
    await settle()
    expect(asked).toHaveLength(3)
  })

  it('시작하지 못한 대화는 요약할 것이 없다', () => {
    const root = turn('대기 중', null)
    runs.markFinished(root, { status: 'canceled', exitCode: null, resultText: null, errorMessage: null, needsAnswer: false, externalSessionId: null, usage: null })
    expect(digest(root).summarizable).toBe(false)
  })

  it('앱을 끄면 기다리던 것은 뜨지 않고, 늦게 온 답은 쓰지 않는다', async () => {
    const ids = [turn('a', '1'), turn('b', '2'), turn('c', '3')]
    service.request(ids)
    service.stop()
    asked[0]!.resolve('한 일: a')
    await settle()
    expect(asked).toHaveLength(2)
    expect(createSummaryRepository(db).byRoots(ids).size).toBe(0)
  })

  it('대화를 지우면 요약도 지워지고, 도는 사이 지워진 대화의 답은 버린다', async () => {
    const root = turn('a', '1')
    const other = turn('b', '2')
    service.request([root])
    asked[0]!.resolve('한 일: a')
    await settle()
    service.request([other])
    createWorkspaceRepository(db).remove(ws)
    asked[1]!.resolve('한 일: b')
    await settle()
    expect(createSummaryRepository(db).byRoots([root, other]).size).toBe(0)
    expect(service.digests([root, other])).toEqual([])
  })
})
