import { describe, it, expect } from 'vitest'
import type { DelegationView, Issue, Repo, Run, Workspace } from '@shared/models'
import { STALE_MS } from '@shared/issueRules'
import { representativeTurn } from '@shared/inbox'
import { buildHomeSummary, homeCount, type HomeSources } from './summary'
import type { LiveSnapshot } from './live'

const DAY = 24 * 60 * 60 * 1000
const DAY_START = 1_800_000_000_000
const NOW = DAY_START + 10 * 60 * 60 * 1000 // 오전 10시

function ws(id: string, name = id): Workspace {
  return {
    id, name, description: null, defaultAgentKind: 'claude-code', defaultModelClaude: null, defaultModelOpencode: null,
    defaultEffortClaude: null, defaultVariantOpencode: null, defaultPermission: 'edit', claudePath: null, opencodePath: null, kind: 'normal',
    createdAt: 1, updatedAt: 1
  }
}
function repo(id: string, workspaceId: string, path: string): Repo {
  return { id, workspaceId, name: id, path, description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 1 }
}
function issue(id: string, workspaceId: string, over: Partial<Issue> = {}): Issue {
  return {
    id, workspaceId, title: `이슈 ${id}`, body: '', status: 'open', repoIds: [], createdAt: NOW, updatedAt: NOW, closedAt: null,
    source: null, kind: null, priority: null, triagedAt: NOW, seenAt: NOW, startedAt: null, ...over
  }
}
function run(id: string, workspaceId: string, over: Partial<Run> = {}): Run {
  return {
    id, workspaceId, agentKind: 'claude-code', model: null, effort: null, cwd: '/w/api', permission: 'edit',
    userPrompt: `지시 ${id}`, assembledPrompt: '', status: 'succeeded', externalSessionId: null, parentRunId: null,
    rootRunId: null, title: null, closedAt: null, issue: null, resultText: '끝', needsAnswer: false, timeoutMs: null,
    exitCode: 0, errorMessage: null, logPath: '', reviewedAt: null, reviewedKind: null,
    startedAt: NOW - 60_000, endedAt: NOW - 30_000, createdAt: NOW - 61_000, contextItems: [], usage: null, ...over
  }
}

interface Seed {
  workspaces?: Workspace[]
  /** 홈 대화의 숨은 workspace (home-conversation) */
  home?: Workspace
  repos?: Repo[]
  issues?: Issue[]
  /** workspace마다 최신순으로 넣는다 */
  runs?: Run[]
  live?: Record<string, LiveSnapshot>
  queue?: { running: number; limit: number; waiting: number }
  delegations?: DelegationView[]
}

function delegation(issueId: string, workspaceId: string, over: Partial<DelegationView> = {}): DelegationView {
  return { issueId, workspaceId, phase: 'queued', conversationId: null, worktree: null, blocked: null, idle: null, createdAt: NOW, ...over }
}

/** 인박스는 저장소처럼 "미확인 뿌리의 대표 턴, 끝난 시각 최신 먼저"를 흉내낸다 */
function sources(seed: Seed): HomeSources {
  const runs = seed.runs ?? []
  const byRoot = new Map<string, Run[]>()
  for (const r of runs) {
    const key = r.rootRunId ?? r.id
    byRoot.set(key, [...(byRoot.get(key) ?? []), r])
  }
  const inbox: Run[] = []
  for (const [rootId, turns] of byRoot) {
    const root = turns.find((t) => t.id === rootId)!
    if (root.reviewedAt !== null) continue
    const latestFirst = [...turns].sort((a, b) => b.createdAt - a.createdAt)
    inbox.push(representativeTurn(latestFirst)!)
  }
  inbox.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
  return {
    workspaces: () => seed.workspaces ?? [],
    home: () => seed.home ?? null,
    repos: (id) => (seed.repos ?? []).filter((r) => r.workspaceId === id),
    issues: (id) => (seed.issues ?? []).filter((i) => i.workspaceId === id),
    runs: (id) => runs.filter((r) => r.workspaceId === id).sort((a, b) => b.createdAt - a.createdAt),
    inbox: () => inbox,
    live: (id) => seed.live?.[id] ?? null,
    queue: () => seed.queue ?? { running: 0, limit: 2, waiting: 0 },
    delegations: () => seed.delegations ?? []
  }
}

const input = { now: NOW, dayStart: DAY_START }

describe('buildHomeSummary — 할 일 (FR-3)', () => {
  it('네 종류가 답변 필요 → 실패·중단 → 정리 안 됨 → 오래 안 본 순이고, 1·2는 인박스 순(끝난 시각 최신 먼저)이다', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a'), ws('b')],
      runs: [
        run('f1', 'a', { status: 'failed', errorMessage: 'exit 1', endedAt: NOW - 5_000 }),
        run('q1', 'a', { needsAnswer: true, resultText: '어느 브랜치?', endedAt: NOW - 9_000 }),
        run('q2', 'b', { needsAnswer: true, resultText: '토큰?', endedAt: NOW - 1_000 }),
        run('i1', 'b', { status: 'interrupted', endedAt: NOW - 7_000 })
      ],
      issues: [
        issue('u1', 'b', { triagedAt: null }),
        issue('s1', 'a', { seenAt: NOW - STALE_MS - 1 })
      ]
    }), input)
    expect(s.todos.map((t) => 'runId' in t ? `${t.kind}:${t.runId}` : `${t.kind}:${t.workspaceId}`))
      .toEqual(['needs-answer:q2', 'needs-answer:q1', 'failed:f1', 'interrupted:i1', 'untriaged:b', 'stale:a'])
  })

  it('답변 필요 줄의 detail은 질문 앞 160자, 실패 줄은 실패 이유다', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a')],
      runs: [
        run('q', 'a', { needsAnswer: true, resultText: '가'.repeat(200) }),
        run('f', 'a', { status: 'failed', errorMessage: 'ENOENT' })
      ]
    }), input)
    expect(s.todos[0]).toMatchObject({ kind: 'needs-answer', detail: `${'가'.repeat(160)}…`, title: '지시 q', workspaceName: 'a' })
    expect(s.todos[1]).toMatchObject({ kind: 'failed', detail: 'ENOENT' })
  })

  it('인박스에서 내려간 대화는 할 일이 아니다 — reviewedAt이 찍힌 뿌리', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a')],
      runs: [run('q', 'a', { needsAnswer: true, reviewedAt: NOW, reviewedKind: 'confirmed' })]
    }), input)
    expect(s.todos).toEqual([])
  })

  it('완료·미확인 대화는 배지에 세지 않으므로 할 일도 아니다 (INBOX_RULES.badge)', () => {
    const s = buildHomeSummary(sources({ workspaces: [ws('a')], runs: [run('d', 'a')] }), input)
    expect(s.todos).toEqual([])
  })

  // 인박스 목록에는 도는 대화도 온다 (inbox-views spec §6) — 홈의 할 일과 배지는 그것을 세지 않는다
  it('도는 대화와 기다리는 대화는 인박스 목록에 있어도 할 일이 아니다', () => {
    const src = sources({
      workspaces: [ws('a')],
      runs: [
        run('live', 'a', { status: 'running', endedAt: null, resultText: null }),
        run('wait', 'a', { status: 'pending', startedAt: null, endedAt: null, resultText: null })
      ]
    })
    expect(src.inbox().map((r) => r.id).sort()).toEqual(['live', 'wait'])
    expect(buildHomeSummary(src, input).todos).toEqual([])
    expect(homeCount(src, { now: NOW })).toBe(0)
  })

  it('정리 안 됨·오래 안 본은 workspace마다 한 줄이고 앞 세 제목을 싣는다 — 0이면 줄이 없다', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a'), ws('b')],
      issues: [
        issue('1', 'a', { triagedAt: null }), issue('2', 'a', { triagedAt: null }),
        issue('3', 'a', { triagedAt: null }), issue('4', 'a', { triagedAt: null })
      ]
    }), input)
    expect(s.todos).toEqual([{ kind: 'untriaged', workspaceId: 'a', workspaceName: 'a', count: 4, titles: ['이슈 1', '이슈 2', '이슈 3'] }])
  })

  it('done 이슈는 오래 안 본 것이 아니고, seenAt이 없으면 createdAt으로 잰다', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a')],
      issues: [
        issue('done', 'a', { status: 'done', closedAt: NOW - 20 * DAY, seenAt: NOW - STALE_MS - 1 }),
        issue('never', 'a', { seenAt: null, createdAt: NOW - STALE_MS - 1 }),
        issue('fresh', 'a', { seenAt: null, createdAt: NOW - 1 })
      ]
    }), input)
    expect(s.todos).toEqual([{ kind: 'stale', workspaceId: 'a', workspaceName: 'a', count: 1, titles: ['이슈 never'] }])
  })

  it('지워진 workspace의 인박스 항목은 세지 않는다', () => {
    const s = buildHomeSummary(sources({ workspaces: [ws('a')], runs: [run('q', 'gone', { needsAnswer: true })] }), input)
    expect(s.todos).toEqual([])
  })
})

describe('homeCount (FR-4·FR-17)', () => {
  it('count는 summary.todos.length다 — 한 함수에서 나온다', () => {
    const src = sources({
      workspaces: [ws('a'), ws('b')],
      runs: [
        run('q', 'a', { needsAnswer: true }), run('f', 'b', { status: 'failed' }),
        run('d', 'a'), run('r', 'a', { needsAnswer: true, reviewedAt: NOW }), run('x', 'gone', { needsAnswer: true })
      ],
      issues: [issue('u', 'a', { triagedAt: null }), issue('s', 'b', { seenAt: NOW - STALE_MS - 1 }), issue('ok', 'b')]
    })
    const s = buildHomeSummary(src, input)
    expect(s.todos).toHaveLength(4)
    expect(homeCount(src, { now: NOW })).toBe(4)
  })
})

describe('buildHomeSummary — 돌고 있는 것 (FR-10)', () => {
  it('대화마다 running 턴 하나, 스냅샷은 live에서, 예약·대기는 queued로 센다', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a')],
      repos: [repo('api', 'a', '/w/api')],
      runs: [
        run('c1', 'a', { status: 'succeeded', createdAt: NOW - 100_000, endedAt: NOW - 90_000, cwd: '/w/api/' }),
        run('c1-2', 'a', { rootRunId: 'c1', parentRunId: 'c1', status: 'running', startedAt: NOW - 20_000, endedAt: null, createdAt: NOW - 21_000 }),
        run('c1-3', 'a', { rootRunId: 'c1', parentRunId: 'c1-2', status: 'pending', startedAt: null, endedAt: null, createdAt: NOW - 1_000 }),
        run('n', 'a', { status: 'pending', startedAt: null, endedAt: null })
      ],
      live: { 'c1-2': { currentTool: 'Edit', lastText: '파일을 고치는 중' } },
      queue: { running: 1, limit: 2, waiting: 1 }
    }), input)
    expect(s.running).toEqual([{
      workspaceId: 'a', workspaceName: 'a', repoId: 'api', repoName: 'api', conversationId: 'c1', runId: 'c1-2',
      title: '지시 c1', turns: 3, startedAt: NOW - 20_000, currentTool: 'Edit', lastText: '파일을 고치는 중'
    }])
    expect(s.queued).toBe(2)
    expect(s.slots).toEqual({ used: 1, limit: 2 })
  })

  it('앱을 다시 켜 스냅샷이 없으면 도구·텍스트가 null이다', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a')], runs: [run('r', 'a', { status: 'running', endedAt: null })]
    }), input)
    expect(s.running[0]).toMatchObject({ currentTool: null, lastText: null })
  })
})

describe('buildHomeSummary — 오늘 타임라인 (FR-5)', () => {
  it('어제 시작해 오늘 끝난 대화의 막대는 자정에서 시작하고, 오늘 시작해 도는 대화는 지금까지다', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a')],
      runs: [
        run('old', 'a', { createdAt: DAY_START - 2 * 60 * 60 * 1000, startedAt: DAY_START - 60 * 60 * 1000, endedAt: DAY_START + 60 * 60 * 1000 }),
        run('live', 'a', { createdAt: DAY_START + 2 * 60 * 60 * 1000, startedAt: DAY_START + 2 * 60 * 60 * 1000 + 1, endedAt: null, status: 'running' }),
        run('yesterday', 'a', { createdAt: DAY_START - 3 * DAY, startedAt: DAY_START - 3 * DAY, endedAt: DAY_START - 2 * DAY })
      ]
    }), input)
    expect(s.timeline).toEqual([{
      workspaceId: 'a', name: 'a',
      bars: [
        { conversationId: 'old', title: '지시 old', from: DAY_START, to: DAY_START + 60 * 60 * 1000, status: 'succeeded', needsAnswer: false },
        { conversationId: 'live', title: '지시 live', from: DAY_START + 2 * 60 * 60 * 1000, to: NOW, status: 'running', needsAnswer: false }
      ]
    }])
  })

  it('어제 시작해 아직 도는 대화도 오늘 줄에 있다 — 마지막 활동이 아니라 지금이 끝이다', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a')],
      runs: [run('r', 'a', { createdAt: DAY_START - DAY, startedAt: DAY_START - DAY, endedAt: null, status: 'running' })]
    }), input)
    expect(s.timeline[0]?.bars).toEqual([expect.objectContaining({ conversationId: 'r', from: DAY_START, to: NOW, status: 'running' })])
  })
})

describe('buildHomeSummary — workspace 카드 (FR-6)', () => {
  it('열림·진행 중·오늘 완료·정리 안 됨과 repo별 열린 이슈·대화 수를 센다', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a', '회사')],
      repos: [repo('api', 'a', '/w/api'), repo('web', 'a', '/w/web')],
      issues: [
        issue('1', 'a', { status: 'open', repoIds: ['api'] }),
        issue('2', 'a', { status: 'doing', repoIds: ['api', 'web'] }),
        issue('3', 'a', { status: 'done', closedAt: NOW - 1000 }),
        issue('4', 'a', { status: 'done', closedAt: DAY_START - 1 }),
        issue('5', 'a', { status: 'open', triagedAt: null })
      ],
      runs: [
        run('c1', 'a', { cwd: '/w/api' }),
        run('c2', 'a', { cwd: '/w/api', closedAt: NOW }),
        run('c3', 'a', { cwd: '/elsewhere' })
      ]
    }), input)
    expect(s.workspaces).toEqual([{
      workspaceId: 'a', name: '회사', open: 2, doing: 1, doneToday: 1, untriaged: 1,
      repos: [
        { repoId: 'api', name: 'api', path: '/w/api', agentEnv: 'host', open: 2, conversations: 1, state: 'done' },
        { repoId: 'web', name: 'web', path: '/w/web', agentEnv: 'host', open: 1, conversations: 0, state: 'none' }
      ]
    }])
    expect(s.doneToday).toEqual([{ workspaceId: 'a', workspaceName: '회사', issueId: '3', title: '이슈 3', closedAt: NOW - 1000 }])
  })

  it('repo 상태는 running > needs-answer > failed·interrupted > done > none이다', () => {
    const state = (runs: Run[]) => buildHomeSummary(sources({
      workspaces: [ws('a')], repos: [repo('api', 'a', '/w/api')], runs
    }), input).workspaces[0]!.repos[0]!.state
    expect(state([run('d', 'a')])).toBe('done')
    expect(state([run('d', 'a'), run('f', 'a', { status: 'interrupted' })])).toBe('failed')
    expect(state([run('f', 'a', { status: 'failed' }), run('q', 'a', { needsAnswer: true })])).toBe('needs-answer')
    expect(state([run('q', 'a', { needsAnswer: true }), run('r', 'a', { status: 'running', endedAt: null })])).toBe('running')
    expect(state([])).toBe('none')
  })
})

describe('buildHomeSummary — 준비 단계 (FR-14)', () => {
  it('workspace · repo · 첫 대화의 세 조건이다', () => {
    expect(buildHomeSummary(sources({}), input).setup).toEqual({ workspace: false, repo: false, firstRun: false })
    expect(buildHomeSummary(sources({ workspaces: [ws('a')] }), input).setup).toEqual({ workspace: true, repo: false, firstRun: false })
    expect(buildHomeSummary(sources({ workspaces: [ws('a')], repos: [repo('r', 'a', '/w')] }), input).setup)
      .toEqual({ workspace: true, repo: true, firstRun: false })
    expect(buildHomeSummary(sources({ workspaces: [ws('a')], repos: [repo('r', 'a', '/w')], runs: [run('x', 'a')] }), input).setup)
      .toEqual({ workspace: true, repo: true, firstRun: true })
  })
})

describe('NFR-1', () => {
  it('workspace 3 · 이슈 300 · run 2,000에서 요약 한 번이 빠르다', () => {
    const workspaces = [ws('a'), ws('b'), ws('c')]
    const repos = workspaces.map((w) => repo(`${w.id}-repo`, w.id, `/w/${w.id}`))
    const issues: Issue[] = []
    const runs: Run[] = []
    for (const w of workspaces) {
      for (let i = 0; i < 100; i++) issues.push(issue(`${w.id}-i${i}`, w.id, { triagedAt: i % 7 === 0 ? null : NOW, seenAt: i % 5 === 0 ? NOW - STALE_MS - 1 : NOW }))
      for (let i = 0; i < 666; i++) {
        const root = i % 3 === 0 ? null : `${w.id}-r${i - (i % 3)}`
        runs.push(run(`${w.id}-r${i}`, w.id, {
          rootRunId: root, cwd: `/w/${w.id}`, createdAt: NOW - i * 60_000, endedAt: NOW - i * 60_000 + 30_000,
          needsAnswer: i % 11 === 0, status: i % 13 === 0 ? 'failed' : 'succeeded'
        }))
      }
    }
    const src = sources({ workspaces, repos, issues, runs })
    buildHomeSummary(src, input) // 워밍업(JIT)
    const t0 = performance.now()
    const s = buildHomeSummary(src, input)
    const summaryMs = performance.now() - t0
    const t1 = performance.now()
    homeCount(src, { now: NOW })
    const countMs = performance.now() - t1
    expect(s.workspaces).toHaveLength(3)
    // spec은 50ms다. CI 러너의 흔들림을 감안해 상한은 넉넉히 두고, 실측값은 plan의 완료 증명에 적는다.
    expect(summaryMs).toBeLessThan(150)
    expect(countMs).toBeLessThan(75)
  })
})

describe('홈 대화 (docs/sdlc/home-conversation/ FR-14, plan §0-1·§0-9)', () => {
  const home: Workspace = { ...ws('h', '홈'), kind: 'home' }

  it('홈 대화의 답변 필요·실패는 할 일에 홈으로 뜨고 배지에 세며, 카드·타임라인에는 없다', () => {
    const src = sources({
      workspaces: [ws('a', '회사')], home,
      runs: [
        run('hq', 'h', { needsAnswer: true, resultText: '어느 쪽부터 볼까요?' }),
        run('hf', 'h', { status: 'failed', errorMessage: '시간 초과' }),
        run('aq', 'a', { needsAnswer: true })
      ]
    })
    const s = buildHomeSummary(src, input)
    const homeTodos = s.todos.filter((t) => t.workspaceId === 'h')
    expect(homeTodos.map((t) => [t.kind, t.workspaceName])).toEqual([['needs-answer', '홈'], ['failed', '홈']])
    expect(homeTodos[0]).toMatchObject({ conversationId: 'hq', title: '지시 hq', repoName: null })
    expect(homeCount(src, { now: NOW })).toBe(s.todos.length)
    expect(s.todos).toHaveLength(3)
    expect(s.workspaces.map((w) => w.workspaceId)).toEqual(['a'])
    expect(s.timeline.map((r) => r.workspaceId)).toEqual(['a'])
  })

  it('도는 홈 턴은 지금 돌고 있는 것에 홈으로 있다 — 실행 슬롯이 그것을 센다', () => {
    const s = buildHomeSummary(sources({
      workspaces: [ws('a', '회사')], home,
      runs: [
        run('hr', 'h', { status: 'running', startedAt: NOW - 5_000, endedAt: null }),
        run('hr-2', 'h', { rootRunId: 'hr', parentRunId: 'hr', status: 'pending', startedAt: null, endedAt: null, createdAt: NOW })
      ],
      queue: { running: 1, limit: 2, waiting: 0 }
    }), input)
    expect(s.running).toEqual([expect.objectContaining({
      workspaceId: 'h', workspaceName: '홈', repoId: null, repoName: null, conversationId: 'hr', runId: 'hr', turns: 2
    })])
    expect(s.queued).toBe(1)
  })

  it('홈이 없으면(테스트 소스) 지금과 같다', () => {
    const s = buildHomeSummary(sources({ workspaces: [ws('a')], runs: [run('q', 'h', { needsAnswer: true })] }), input)
    expect(s.todos).toEqual([])
  })
})

describe('맡긴 이슈 (docs/sdlc/delegated-issues/ FR-41)', () => {
  const A = ws('a', '회사')
  const B = ws('b', '개인')

  it('맡긴 것이 없으면 수가 전부 0이고 까닭도 없다', () => {
    expect(buildHomeSummary(sources({ workspaces: [A] }), input).delegations)
      .toEqual({ queued: 0, preparing: 0, running: 0, needsAnswer: 0, review: 0, blocked: 0, notes: [] })
  })

  it('단계마다 센다 — workspace를 넘어서', () => {
    const s = buildHomeSummary(sources({
      workspaces: [A, B],
      delegations: [
        delegation('i1', 'a'), delegation('i2', 'b'), delegation('i3', 'a', { phase: 'preparing' }),
        delegation('i4', 'a', { phase: 'running' }), delegation('i5', 'b', { phase: 'needs-answer' }),
        delegation('i6', 'a', { phase: 'review' }), delegation('i7', 'a', { phase: 'review' }),
        delegation('i8', 'b', { phase: 'blocked', blocked: { kind: 'run', message: 'x' } })
      ]
    }), input)
    expect(s.delegations).toMatchObject({ queued: 2, preparing: 1, running: 1, needsAnswer: 1, review: 2, blocked: 1 })
  })

  it('확인 대기와 시작 전에 막힌 것이 할 일이다 — 이슈 제목과 막힌 까닭을 싣고, 대화 줄 뒤 · 이슈 줄 앞에 선다', () => {
    const src = sources({
      workspaces: [A],
      issues: [
        issue('i1', 'a', { title: '로그인 고치기' }), issue('i2', 'a', { title: '의존성 올리기' }),
        issue('u', 'a', { triagedAt: null })
      ],
      runs: [run('q', 'a', { needsAnswer: true, resultText: '어느 쪽?' })],
      delegations: [
        delegation('i2', 'a', { phase: 'blocked', blocked: { kind: 'setup', message: '준비 명령이 실패했습니다: 종료 코드 1' } }),
        delegation('i1', 'a', { phase: 'review', conversationId: 'c1' })
      ]
    })
    const s = buildHomeSummary(src, input)

    expect(s.todos.map((t) => t.kind)).toEqual(['needs-answer', 'review', 'delegation-blocked', 'untriaged'])
    expect(s.todos[1]).toEqual({
      kind: 'review', workspaceId: 'a', workspaceName: '회사', issueId: 'i1', title: '로그인 고치기', detail: null
    })
    expect(s.todos[2]).toEqual({
      kind: 'delegation-blocked', workspaceId: 'a', workspaceName: '회사', issueId: 'i2', title: '의존성 올리기',
      detail: '준비 명령이 실패했습니다: 종료 코드 1'
    })
    // 배지 = 할 일 줄 수
    expect(homeCount(src, { now: NOW })).toBe(s.todos.length)
  })

  it('그 대화의 실패(run)와 답변 필요는 할 일로 또 세지 않는다 — 대화 줄이 이미 맡는다', () => {
    const src = sources({
      workspaces: [A],
      issues: [issue('i1', 'a'), issue('i2', 'a'), issue('i3', 'a'), issue('i4', 'a'), issue('i5', 'a')],
      delegations: [
        delegation('i1', 'a', { phase: 'blocked', blocked: { kind: 'run', message: '모델 한도' } }),
        delegation('i2', 'a', { phase: 'needs-answer' }),
        delegation('i3', 'a', { phase: 'running' }),
        delegation('i4', 'a'),
        delegation('i5', 'a', { phase: 'preparing' })
      ]
    })

    expect(buildHomeSummary(src, input).todos).toEqual([])
    expect(homeCount(src, { now: NOW })).toBe(0)
  })

  it('맡길 수 없게 돼 막힌 것도 할 일이다', () => {
    const src = sources({
      workspaces: [A], issues: [issue('i1', 'a')],
      delegations: [delegation('i1', 'a', { phase: 'blocked', blocked: { kind: 'ineligible', message: '본문이 비어 있습니다' } })]
    })
    expect(buildHomeSummary(src, input).todos.map((t) => t.kind)).toEqual(['delegation-blocked'])
    expect(homeCount(src, { now: NOW })).toBe(1)
  })

  it('긴 까닭은 앞부분만 싣는다', () => {
    const src = sources({
      workspaces: [A], issues: [issue('i1', 'a')],
      delegations: [delegation('i1', 'a', { phase: 'blocked', blocked: { kind: 'setup', message: 'x'.repeat(500) } })]
    })
    const todo = buildHomeSummary(src, input).todos[0]!
    expect(todo.kind === 'delegation-blocked' && todo.detail).toBe(`${'x'.repeat(160)}…`)
  })

  it('돌지 않는 까닭을 모은다 — 장비의 것은 한 번, workspace의 것은 이름을 붙여', () => {
    const s = buildHomeSummary(sources({
      workspaces: [A, B],
      delegations: [
        delegation('i1', 'a', { idle: { scope: 'workspace', reason: '자동 꺼내기가 꺼져 있습니다' } }),
        delegation('i2', 'a', { idle: { scope: 'workspace', reason: '자동 꺼내기가 꺼져 있습니다' } }),
        delegation('i3', 'b', { idle: { scope: 'workspace', reason: '연속 실패로 자동 꺼내기가 꺼졌습니다' } }),
        delegation('i4', 'b', { phase: 'review' })
      ]
    }), input)
    expect(s.delegations.notes).toEqual(['회사: 자동 꺼내기가 꺼져 있습니다', '개인: 연속 실패로 자동 꺼내기가 꺼졌습니다'])

    const app = buildHomeSummary(sources({
      workspaces: [A, B],
      delegations: [
        delegation('i1', 'a', { idle: { scope: 'app', reason: '자동 모델이 정해지지 않았습니다' } }),
        delegation('i2', 'b', { idle: { scope: 'app', reason: '자동 모델이 정해지지 않았습니다' } })
      ]
    }), input)
    expect(app.delegations.notes).toEqual(['자동 모델이 정해지지 않았습니다'])
  })

  it('목록에 없는 workspace(홈·지워진 것)의 맡김은 세지 않는다 — 요약과 배지가 같은 집합이다', () => {
    const src = sources({ workspaces: [A], delegations: [delegation('i1', '사라진-ws', { phase: 'review' })] })

    const s = buildHomeSummary(src, input)
    expect(s.todos).toEqual([])
    expect(s.delegations.review).toBe(0)
    expect(homeCount(src, { now: NOW })).toBe(0)
  })
})
