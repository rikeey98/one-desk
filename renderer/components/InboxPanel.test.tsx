import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { InboxPanel } from './InboxPanel'
import type { DelegationView, InboxBlocked, InboxDigest, Repo, Run, SummarySettings, Workspace } from '@shared/models'
import type { OneDeskClient } from '@shared/client'
import { ClientProvider } from '../client/ClientProvider'
import { WORKTREE, fakeDelegations, makeDelegation } from './delegation.testkit'
import type { ReposByWorkspace } from '../inboxView'

// 보기·정렬·접힘은 이 장비에 남는다 — 다음 테스트로 새면 기본 보기가 아니다
afterEach(() => { localStorage.clear() })

const workspaces: Workspace[] = [
  {
    id: 'w1', name: '앱', description: null, defaultAgentKind: 'claude-code',
    defaultModelClaude: null, defaultModelOpencode: null, defaultEffortClaude: null, defaultVariantOpencode: null, defaultPermission: 'edit',
    claudePath: null, opencodePath: null, kind: 'normal', createdAt: 0, updatedAt: 0
  }
]

function run(over: Partial<Run>): Run {
  return {
    id: 'r1', workspaceId: 'w1', agentKind: 'claude-code', model: null, effort: null,
    cwd: '/tmp', permission: 'edit', userPrompt: '토큰 만료 고쳐줘', assembledPrompt: 'x',
    status: 'succeeded', externalSessionId: 'sess-1', parentRunId: null,
    // over.id가 있으면 그것을 뿌리로 본다 — 하드코딩하면 id가 다른 두 run을
    // 넘겨도 조용히 한 대화로 접힌다(Dock.test.tsx에서 실제로 터진 결함, T2).
    rootRunId: over.id ?? 'r1',
    // 대화의 이름과 끝. 뿌리 행에서만 의미가 있고 기본은 둘 다 null이다.
    title: null, closedAt: null,
    resultText: null, needsAnswer: false, timeoutMs: null, exitCode: 0,
    errorMessage: null, logPath: '/tmp/x', reviewedAt: null, reviewedKind: null,
    startedAt: 1, endedAt: 2, createdAt: 0, contextItems: [], issue: null, usage: null,
    ...over
  }
}

function renderPanelProps(items: Run[], over: Partial<Parameters<typeof InboxPanel>[0]> = {}) {
  return {
    items,
    blocked: [] as InboxBlocked[],
    onOpenIssue: vi.fn(),
    workspaces,
    reposByWorkspace: {} as ReposByWorkspace,
    homeWorkspaceId: null,
    delegations: {},
    digests: new Map(),
    onSummarize: vi.fn(),
    summarySettings: null as SummarySettings | null,
    onSummarySettings: vi.fn(),
    error: null,
    onReview: vi.fn(),
    onOpenConversation: vi.fn(),
    onRestart: vi.fn(),
    onCloseIssue: vi.fn(),
    onMakeIssue: vi.fn(),
    ...over
  }
}

function renderPanel(items: Run[], over: Partial<Parameters<typeof InboxPanel>[0]> = {}) {
  const props = renderPanelProps(items, over)
  render(<InboxPanel {...props} />)
  return props
}

describe('맡김 (docs/sdlc/home-dispatch/ dispatch FR-7 · review FR-3)', () => {
  const stuck: InboxBlocked = {
    kind: 'delegation-blocked', id: 'blocked:i9', issueId: 'i9', workspaceId: 'w1', repoId: null, title: '로그인 고치기',
    reason: '준비 명령이 실패했습니다 (종료 코드 1)\n긴 출력', at: 9
  }

  it('시작 전에 막힌 맡김은 제목 · 까닭 첫 줄 · 이슈 열기로 선다 — 대화가 하나도 없어도', async () => {
    const props = renderPanel([], { blocked: [stuck] })
    expect(screen.queryByText('처리할 결과가 없습니다')).toBeNull()
    const card = screen.getByRole('listitem')
    expect(card).toHaveTextContent('맡김 막힘')
    expect(card).toHaveTextContent('로그인 고치기')
    expect(card).toHaveTextContent('준비 명령이 실패했습니다 (종료 코드 1)')
    expect(card).not.toHaveTextContent('긴 출력')
    expect(within(card).getAllByRole('button')).toHaveLength(1)
    await userEvent.click(within(card).getByRole('button', { name: '이슈 열기' }))
    expect(props.onOpenIssue).toHaveBeenCalledWith('w1', 'i9')
  })

  it('확인 대기인 대화는 이름이 확인 대기이고 확인함 · 보관이 없다', () => {
    const delegation = makeDelegation({ phase: 'review', conversationId: 'r1', worktree: WORKTREE })
    render(
      <ClientProvider client={{ delegations: fakeDelegations() } as unknown as OneDeskClient}>
        <InboxPanel {...renderPanelProps([run({})], { delegations: { r1: delegation } })} />
      </ClientProvider>
    )
    const card = screen.getByRole('listitem')
    expect(within(card).getByText('확인 대기', { selector: '.status' })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: '확인함' })).toBeNull()
    expect(within(card).queryByRole('button', { name: '보관' })).toBeNull()
    expect(within(card).getByRole('button', { name: '확인하고 닫기' })).toBeInTheDocument()
  })
})

describe('InboxPanel', () => {
  it('비어 있으면 그렇게 말한다', () => {
    renderPanel([])
    expect(screen.getByText('처리할 결과가 없습니다')).toBeInTheDocument()
  })

  it('어느 workspace 것인지 보여준다', () => {
    // 전역 목록이라 workspace 이름이 없으면 같은 지시를 두 곳에서 돌렸을 때 구별할 수 없다.
    renderPanel([run({})])
    expect(screen.getByText('앱')).toBeInTheDocument()
  })

  it('카테고리 라벨을 보여준다', () => {
    renderPanel([run({ needsAnswer: true })])
    expect(screen.getByText('답변 필요')).toBeInTheDocument()
  })

  it('세션이 없어도 대화 열기는 보인다 — 이어받을 세션은 core가 대화 전체에서 찾는다', () => {
    // "로그 보기"와 "이어서 실행"이 하나로 합쳐지기 전에는 마지막 턴에 세션이
    // 없으면 이어서 실행 버튼 자체를 숨겼다. resume 대상 선택이 core로 넘어가
    // 마지막 턴에 세션이 없어도 앞선 턴에서 이어받을 수 있으므로(설계 §5·§6),
    // 화면에서 미리 막을 이유가 없다.
    renderPanel([run({ externalSessionId: null })])
    expect(screen.getByRole('button', { name: '대화 열기' })).toBeInTheDocument()
  })

  it('대기 중 취소됨에도 대화 열기를 보여준다', () => {
    // 항목은 run이 아니라 대화다 — 마지막 턴이 시작 전에 취소됐어도 앞의
    // 턴들에는 대화록이 있을 수 있다(리뷰 I-3). 1턴짜리 대화가 dropped됐다면
    // Transcript의 pending 이른 반환(status === 'pending'에만 걸림)은 타지
    // 않는다 — 취소된 턴은 'canceled'라 사용자 프롬프트와 상태 칩이 그려진다.
    // 그래도 아예 못 여는 것보다 낫다.
    renderPanel([run({ status: 'canceled', externalSessionId: null })])
    expect(screen.getByRole('button', { name: '대화 열기' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '다시 실행' })).toBeInTheDocument()
  })

  it('실패한 run은 이슈로 만들 수 있다', () => {
    renderPanel([run({ status: 'failed', errorMessage: '권한 거부' })])
    expect(screen.getByRole('button', { name: '이슈로 만들기' })).toBeInTheDocument()
    expect(screen.getByText('권한 거부')).toBeInTheDocument()
  })

  it('첨부된 이슈가 없으면 관련 이슈 닫기를 보여주지 않는다', () => {
    renderPanel([run({ contextItems: [] })])
    expect(screen.queryByRole('button', { name: '관련 이슈 닫기' })).toBeNull()
  })

  it('첨부된 이슈마다 관련 이슈 닫기를 보여주고 그 id로 알린다', () => {
    const item = run({ contextItems: [
      { type: 'issue', id: 'i1', label: '버그' }, { type: 'issue', id: 'i2', label: '오타' }
    ] })
    const { onCloseIssue } = renderPanel([item])
    const buttons = screen.getAllByRole('button', { name: '관련 이슈 닫기' })
    expect(buttons).toHaveLength(2)
    buttons[0]!.click()
    expect(onCloseIssue).toHaveBeenCalledWith(item, 'i1')
  })

  it('repo 맥락은 관련 이슈 닫기를 만들지 않는다', () => {
    // contextItems에는 repo·memo도 섞여 온다. 이슈만 골라야 한다.
    renderPanel([run({ contextItems: [{ type: 'repo', id: 'p1', label: 'api' }] })])
    expect(screen.queryByRole('button', { name: '관련 이슈 닫기' })).toBeNull()
  })

  it('확인함을 누르면 그 run과 함께 confirmed로 알린다', async () => {
    const item = run({})
    const { onReview } = renderPanel([item])
    await userEvent.click(screen.getByRole('button', { name: '확인함' }))
    // App.tsx가 뿌리를 계산할 수 있도록 run 전체를 넘긴다 — id만 넘기면 계산할
    // 방법이 없다(Task 9).
    expect(onReview).toHaveBeenCalledWith(item, 'confirmed')
  })

  it('보관을 누르면 그 run과 함께 archived로 알린다', async () => {
    const item = run({ status: 'failed' })
    const { onReview } = renderPanel([item])
    await userEvent.click(screen.getByRole('button', { name: '보관' }))
    expect(onReview).toHaveBeenCalledWith(item, 'archived')
  })

  // 개별 긍정 케이스만으로는 shows()의 분기 하나가 틀어져도 잡히지 않는다
  // (참고: 나머지 테스트 훑기에서 6개의 변이가 살아남았다). 카테고리마다
  // "보여야 할 행동 집합 전체"를 표(설계 §5)와 통째로 비교해 구멍을 없앤다.
  // "변경 보기"는 5단계라 표에서 뺀다. 대부분의 행은 첨부 이슈가 없는 픽스처를
  // 쓰므로 "관련 이슈 닫기"가 나오지 않는다. 그것과 별개로, 이슈가 붙으면
  // 카테고리와 무관하게 나온다는 것(완료·미확인이 아닌 "실패"에서도)을 아래
  // "실패 (이슈 첨부)" 행으로 같은 방식으로 확인한다.
  it('카테고리마다 보이는 행동 버튼 집합이 현재 후속 행동 규칙과 정확히 같다', () => {
    // "로그 보기"·"이어서 실행"(·"답하고 이어서")이 "대화 열기" 하나로 합쳐졌다
    // (설계 §5, Task 9) — dropped를 포함해 모든 카테고리에서 나온다(리뷰 I-3).
    // 3b 설계(§5)의 후속 행동표는 항목 단위가 run이던 시절 것이라 "대기 중
    // 취소됨"에 "대화 열기"가 없다 — 대화 단위로 바뀌며 뒤집혔다(3b 문서의
    // (†) 참고). 그래서 이 테스트는 그 표가 아니라 아래에 직접 적은, 지금
    // 실제로 맞아야 하는 집합과 비교한다.
    const table: Array<{ category: string; over: Partial<Run>; expected: string[] }> = [
      { category: '답변 필요', over: { needsAnswer: true, externalSessionId: 'sess-1' }, expected: ['대화 열기', '보관'] },
      { category: '완료 · 미확인', over: { externalSessionId: 'sess-1' }, expected: ['대화 열기', '확인함'] },
      { category: '실패', over: { status: 'failed', errorMessage: '오류' }, expected: ['대화 열기', '다시 실행', '이슈로 만들기', '보관'] },
      {
        category: '실패 (이슈 첨부)',
        over: { status: 'failed', errorMessage: '오류', contextItems: [{ type: 'issue', id: 'i1', label: '버그' }] },
        expected: ['대화 열기', '다시 실행', '이슈로 만들기', '보관', '관련 이슈 닫기']
      },
      { category: '중단됨', over: { status: 'interrupted' }, expected: ['대화 열기', '다시 실행', '보관'] },
      { category: '대기 중 취소됨', over: { status: 'canceled', externalSessionId: null }, expected: ['대화 열기', '다시 실행', '보관'] },
      // 도는 대화에는 내리는 버튼이 없다 (inbox-views spec §6 FR-24) — 확인함·보관은 뿌리에 확인 표시를 찍어 그 턴의 결과가
      // 인박스에 오지 않게 한다. 이슈를 닫는 것도 일이 끝난 뒤의 일이다.
      { category: '실행 중', over: { status: 'running', endedAt: null, exitCode: null }, expected: ['대화 열기'] },
      { category: '대기 중', over: { status: 'pending', startedAt: null, endedAt: null, exitCode: null }, expected: ['대화 열기'] },
      {
        category: '실행 중 (이슈 첨부)',
        over: { status: 'running', endedAt: null, exitCode: null, contextItems: [{ type: 'issue', id: 'i1', label: '버그' }] },
        expected: ['대화 열기']
      }
    ]

    // 첫 실패에서 멈추면 나머지 카테고리의 상태를 못 본다 — 전부 모아서 한 번에 단언한다.
    const mismatches: Array<{ category: string; expected: string[]; actual: string[] }> = []
    for (const { category, over, expected } of table) {
      const { unmount } = render(
        <InboxPanel
          blocked={[]}
          onOpenIssue={vi.fn()}
          items={[run(over)]}
          workspaces={workspaces}
          digests={new Map()} onSummarize={vi.fn()} summarySettings={null} onSummarySettings={vi.fn()} reposByWorkspace={{}} homeWorkspaceId={null} delegations={{}}
          error={null}
          onReview={vi.fn()}
          onOpenConversation={vi.fn()}
          onRestart={vi.fn()}
          onCloseIssue={vi.fn()}
          onMakeIssue={vi.fn()}
        />
      )
      // 항목 카드 안의 버튼만 센다 — 도구 줄(보기·정렬)은 행동이 아니다 (inbox-views plan 위험 1)
      const card = document.querySelector<HTMLElement>('li.inbox-item')!
      const actual = within(card).getAllByRole('button').map((b) => b.textContent ?? '').sort()
      const sortedExpected = [...expected].sort()
      if (JSON.stringify(actual) !== JSON.stringify(sortedExpected)) {
        mismatches.push({ category, expected: sortedExpected, actual })
      }
      unmount()
    }

    expect(mismatches).toEqual([])
  })
})

describe('도는 대화 (docs/sdlc/inbox-views/ spec §6)', () => {
  const live = run({ id: 'live', status: 'running', userPrompt: '도는 지시', startedAt: Date.UTC(2026, 11, 24, 3, 0), endedAt: null, exitCode: null })
  const waiting = run({ id: 'wait', status: 'pending', userPrompt: '기다리는 지시', startedAt: null, endedAt: null, exitCode: null, createdAt: Date.UTC(2026, 11, 24, 4, 0) })
  const done = run({ id: 'done', userPrompt: '끝난 지시', endedAt: Date.UTC(2026, 11, 24, 2, 0) })
  const card = (text: string) => screen.getByText(text).closest<HTMLElement>('li.inbox-item')!

  it('칩이 실행 중·대기 중이고 색은 그 상태의 것이다', () => {
    renderPanel([live, waiting])
    expect(within(card('도는 지시')).getByText('실행 중')).toHaveClass('status', 'status-running')
    expect(within(card('기다리는 지시')).getByText('대기 중')).toHaveClass('status', 'status-pending')
  })

  it('머리의 시각은 시작한 때·보낸 때이고 무엇인지 말한다 — 끝난 대화는 예전 그대로다', () => {
    renderPanel([live, waiting, done])
    const stamp = (text: string) => card(text).querySelector('.inbox-when')!.textContent
    expect(stamp('도는 지시')).toBe(`${new Date(live.startedAt!).toLocaleString('ko-KR')} 시작`)
    expect(stamp('기다리는 지시')).toBe(`${new Date(waiting.createdAt).toLocaleString('ko-KR')} 보냄`)
    expect(stamp('끝난 지시')).toBe(new Date(done.endedAt!).toLocaleString('ko-KR'))
  })

  it('대화 열기는 그 턴을 넘긴다', async () => {
    const { onOpenConversation } = renderPanel([live])
    await userEvent.click(screen.getByRole('button', { name: '대화 열기' }))
    expect(onOpenConversation).toHaveBeenCalledWith(live)
  })

  it('상태별에서는 중단됨과 완료 사이에 실행 중 · 대기 중 묶음이 선다', async () => {
    renderPanel([done, waiting, live, run({ id: 'cut', status: 'interrupted' })])
    await userEvent.click(screen.getByRole('button', { name: '상태별' }))
    expect([...document.querySelectorAll('.inbox-group-head')].map((b) => b.getAttribute('aria-label')))
      .toEqual(['중단됨 묶음', '실행 중 묶음', '대기 중 묶음', '완료 · 미확인 묶음'])
  })

  it('모두 요약은 도는 대화를 빼고 센다 — 곧 턴이 늘어 요약이 낡는다. 카드의 요약하기는 남는다', async () => {
    const digestOf = (conversationId: string): InboxDigest =>
      ({ conversationId, title: conversationId, turns: 2, summarizable: true, summary: null, job: { state: 'idle' } })
    const { onSummarize } = renderPanel([live, done], { digests: new Map([['live', digestOf('live')], ['done', digestOf('done')]]) })
    await userEvent.click(screen.getByRole('button', { name: 'AI 요약' }))
    await userEvent.click(screen.getByRole('button', { name: '모두 요약 (1건)' }))
    expect(onSummarize).toHaveBeenCalledWith(['done'])
    expect(within(card('도는 지시')).getByRole('button', { name: '요약하기' })).toBeInTheDocument()
  })
})

describe('카드 내용 (docs/sdlc/inbox-summary/)', () => {
  const digest = (over: Partial<InboxDigest> = {}): InboxDigest => ({
    conversationId: 'r1', title: '로그인 만료', turns: 3, summarizable: true, summary: null, job: { state: 'idle' }, ...over
  })
  const digests = (...list: InboxDigest[]) => new Map(list.map((d) => [d.conversationId, d]))
  const SUMMARY = { text: '한 일: 고쳤다\n결과: 통과\n남은 일: 배포', createdAt: 1, newerTurns: 0 }
  const toAi = () => userEvent.click(screen.getByRole('button', { name: 'AI 요약' }))

  it('원문이 기본이다 — 제목·턴 수·지시·답이 보이고 요약 버튼은 없다', () => {
    renderPanel([run({ resultText: '만료 검사를 고쳤습니다' })], { digests: digests(digest()) })
    expect(screen.getByRole('button', { name: '원문' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('로그인 만료')).toBeInTheDocument()
    expect(screen.getByText('3턴')).toBeInTheDocument()
    expect(screen.getByText('토큰 만료 고쳐줘')).toBeInTheDocument()
    expect(screen.getByText('답')).toBeInTheDocument()
    expect(screen.getByText('만료 검사를 고쳤습니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /요약하기|모두 요약|더 보기/ })).toBeNull()
  })

  it('제목이 그 지시에서 온 것이면 같은 글을 두 번 그리지 않는다', () => {
    renderPanel([run({})], { digests: digests(digest({ title: '토큰 만료 고쳐줘', turns: 1 })) })
    expect(screen.getAllByText('토큰 만료 고쳐줘')).toHaveLength(1)
    expect(screen.queryByText('1턴')).toBeNull()
  })

  it('요약이 지시를 대신하면 지시에서 온 제목이라도 선다 — 무슨 대화인지는 남는다', async () => {
    renderPanel([run({})], { digests: digests(digest({ title: '토큰 만료 고쳐줘', summary: SUMMARY })) })
    await toAi()
    expect(document.querySelector('.inbox-title')).toHaveTextContent('토큰 만료 고쳐줘')
    expect(document.querySelector('.inbox-prompt')).toBeNull()
  })

  it('답변 필요의 답은 `질문`이고, 더 보기로 카드 안에서 펴도 확인 표시를 찍지 않는다', async () => {
    const { onReview, onOpenConversation } = renderPanel([run({ needsAnswer: true, resultText: `# 물음\n\n${'가'.repeat(300)}끝` })])
    expect(screen.getByText('질문')).toBeInTheDocument()
    expect(screen.queryByText(/가끝/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '더 보기' }))
    expect(screen.getByText(/가끝/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '물음' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '줄이기' }))
    expect(screen.queryByText(/가끝/)).toBeNull()
    expect(onReview).not.toHaveBeenCalled()
    expect(onOpenConversation).not.toHaveBeenCalled()
  })

  it('요약이 없으면 원문 그대로에 요약하기가 선다 — 누르기 전에는 아무것도 맡기지 않는다', async () => {
    const { onSummarize } = renderPanel([run({ resultText: '짧은 답' })], { digests: digests(digest()) })
    await toAi()
    expect(screen.getByText('짧은 답')).toBeInTheDocument()
    expect(onSummarize).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: '요약하기' }))
    expect(onSummarize).toHaveBeenCalledWith(['r1'])
  })

  it('요약이 있으면 지시와 답 대신 세 칸이고, 낡았으면 몇 턴이 더 있는지 말한다', async () => {
    renderPanel([run({ resultText: '긴 답' })], { digests: digests(digest({ summary: { ...SUMMARY, newerTurns: 2 } })) })
    await toAi()
    expect(screen.getAllByRole('term').map((e) => e.textContent)).toEqual(['한 일', '결과', '남은 일'])
    expect(screen.queryByText('긴 답')).toBeNull()
    expect(screen.getByText('이후 2턴이 더 있음')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '다시 요약' })).toBeInTheDocument()
  })

  it('실패하면 이유와 원문이 남고, 도는 중에는 다시 맡기지 않는다', async () => {
    const { onSummarize } = renderPanel([run({ resultText: '답글' }), run({ id: 'r2' })], {
      digests: digests(digest({ job: { state: 'failed', error: 'Not logged in' } }), digest({ conversationId: 'r2', job: { state: 'running' } }))
    })
    await toAi()
    expect(screen.getByRole('alert')).toHaveTextContent('Not logged in')
    expect(screen.getByText('답글')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '요약하는 중…' }))
    expect(onSummarize).not.toHaveBeenCalled()
  })

  it('모두 요약은 없거나 낡은 것만 맡긴다 — 도는 것·새 요약·요약할 것 없는 대화는 뺀다', async () => {
    const ids = ['none', 'stale', 'fresh', 'running', 'never']
    const { onSummarize } = renderPanel(ids.map((id) => run({ id })), {
      digests: digests(
        digest({ conversationId: 'none' }),
        digest({ conversationId: 'stale', summary: { ...SUMMARY, newerTurns: 1 } }),
        digest({ conversationId: 'fresh', summary: SUMMARY }),
        digest({ conversationId: 'running', job: { state: 'running' } }),
        digest({ conversationId: 'never', summarizable: false })
      )
    })
    await toAi()
    await userEvent.click(screen.getByRole('button', { name: '모두 요약 (2건)' }))
    expect(onSummarize).toHaveBeenCalledWith(['none', 'stale'])
  })

  it('고른 내용은 다시 마운트해도 남는다', async () => {
    renderPanel([run({})])
    await toAi()
    cleanup()
    renderPanel([run({})])
    expect(screen.getByRole('button', { name: 'AI 요약' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('보기와 정렬 (docs/sdlc/inbox-views/)', () => {
  const api: Repo = { id: 'p-api', workspaceId: 'w1', name: 'api', path: '/work/api', description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 }
  const repos: ReposByWorkspace = { w1: [api] }
  // core가 주는 순서(끝난 시각 최신순)
  const items = [
    run({ id: 'new', endedAt: 30, cwd: '/work/api', userPrompt: '최근 지시' }),
    run({ id: 'mid', endedAt: 20, cwd: '/elsewhere', status: 'failed', userPrompt: '중간 지시' }),
    run({ id: 'old', endedAt: 10, cwd: '/work/api', needsAnswer: true, userPrompt: '오래된 지시' })
  ]
  const prompts = () => [...document.querySelectorAll('.inbox-prompt')].map((e) => e.textContent)
  const groupNames = () => screen.queryAllByRole('button', { name: / 묶음$/ }).map((b) => b.getAttribute('aria-label'))

  it('기본은 시간순 · 최신 먼저이고, 항목 머리의 소속은 workspace · repo다 (FR-1·3·5)', () => {
    renderPanel(items, { reposByWorkspace: repos })
    const modes = screen.getByRole('group', { name: '인박스 보기' })
    expect(within(modes).getByRole('button', { name: '시간순' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(modes).getByRole('button', { name: 'workspace별' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: '정렬: 최신 먼저' })).toBeInTheDocument()
    expect(prompts()).toEqual(['최근 지시', '중간 지시', '오래된 지시'])
    expect(screen.getAllByText('앱 · api')).toHaveLength(2)
    expect(screen.getByText('앱')).toBeInTheDocument()
    expect(groupNames()).toEqual([])
  })

  it('항목이 없으면 도구 줄이 없다 (FR-4)', () => {
    renderPanel([], { reposByWorkspace: repos })
    expect(screen.queryByRole('group', { name: '인박스 보기' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^정렬/ })).toBeNull()
  })

  it('정렬 버튼은 순서를 뒤집고 지금 순서를 이름으로 말한다 (FR-1·2)', async () => {
    renderPanel(items, { reposByWorkspace: repos })
    await userEvent.click(screen.getByRole('button', { name: '정렬: 최신 먼저' }))
    expect(prompts()).toEqual(['오래된 지시', '중간 지시', '최근 지시'])
    expect(screen.getByRole('button', { name: '정렬: 오래된 먼저' })).toBeInTheDocument()
  })

  it('workspace별은 workspace → repo로 묶고, 묶음 안 항목 머리에서 소속을 뺀다 (FR-6·8·9·12)', async () => {
    renderPanel(items, { reposByWorkspace: repos })
    await userEvent.click(screen.getByRole('button', { name: 'workspace별' }))
    expect(screen.getByRole('button', { name: 'workspace별' })).toHaveAttribute('aria-pressed', 'true')
    // repo 묶음이 하나여도 머리가 선다(FR-8) — 여기서는 api와 기타 둘, 기타는 맨 아래
    expect(groupNames()).toEqual(['앱 묶음', '앱 · api 묶음', '앱 · 기타 묶음'])
    expect(screen.getByRole('button', { name: '앱 묶음' })).toHaveAccessibleDescription('3건')
    expect(screen.getByRole('button', { name: '앱 묶음' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: '앱 묶음' })).toHaveTextContent('3')
    expect(screen.getByRole('button', { name: '앱 · api 묶음' })).toHaveTextContent('2')
    expect(prompts()).toEqual(['최근 지시', '오래된 지시', '중간 지시'])
    expect(document.querySelectorAll('.inbox-ws')).toHaveLength(0)
    // 카테고리 칩은 남는다
    expect(document.querySelectorAll('.inbox-head .status')).toHaveLength(3)
  })

  it('머리를 누르면 접히고, 접힌 머리는 그 안의 답변 필요를 보인다 — workspace를 접으면 repo 묶음째 숨는다 (FR-12~14)', async () => {
    renderPanel(items, { reposByWorkspace: repos })
    await userEvent.click(screen.getByRole('button', { name: 'workspace별' }))
    const apiHead = screen.getByRole('button', { name: '앱 · api 묶음' })
    expect(apiHead.querySelector('.needs-answer')).toBeNull()
    await userEvent.click(apiHead)
    expect(apiHead).toHaveAttribute('aria-expanded', 'false')
    expect(prompts()).toEqual(['중간 지시'])
    expect(within(apiHead).getByText('답변 필요')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '앱 묶음' }))
    expect(prompts()).toEqual([])
    expect(groupNames()).toEqual(['앱 묶음'])
    expect(within(screen.getByRole('button', { name: '앱 묶음' })).getByText('답변 필요')).toBeInTheDocument()
  })

  it('상태별은 카테고리의 고정 순서로 묶고, 항목 머리에서 칩을 빼고 소속은 남긴다 (FR-10·11·13)', async () => {
    renderPanel(items, { reposByWorkspace: repos })
    await userEvent.click(screen.getByRole('button', { name: '상태별' }))
    expect(groupNames()).toEqual(['답변 필요 묶음', '실패 묶음', '완료 · 미확인 묶음'])
    expect(prompts()).toEqual(['오래된 지시', '중간 지시', '최근 지시'])
    expect(document.querySelectorAll('.inbox-head .status')).toHaveLength(0)
    expect(document.querySelectorAll('.inbox-ws')).toHaveLength(3)
    // 답변 필요 묶음은 이름이 곧 그것이라 접혀도 표식이 따로 없다
    const ask = screen.getByRole('button', { name: '답변 필요 묶음' })
    await userEvent.click(ask)
    expect(ask.querySelector('.needs-answer')).toBeNull()
  })

  it('다시 마운트해도 보기·정렬·접힘이 남는다 (FR-3·14)', async () => {
    const { unmount } = render(
      <InboxPanel
        blocked={[]}
        onOpenIssue={vi.fn()}
        items={items} digests={new Map()} onSummarize={vi.fn()} summarySettings={null} onSummarySettings={vi.fn()} workspaces={workspaces} reposByWorkspace={repos} homeWorkspaceId={null} delegations={{}} error={null}
        onReview={vi.fn()} onOpenConversation={vi.fn()} onRestart={vi.fn()} onCloseIssue={vi.fn()} onMakeIssue={vi.fn()}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'workspace별' }))
    await userEvent.click(screen.getByRole('button', { name: '정렬: 최신 먼저' }))
    await userEvent.click(screen.getByRole('button', { name: '앱 · api 묶음' }))
    unmount()

    renderPanel(items, { reposByWorkspace: repos })
    expect(screen.getByRole('button', { name: 'workspace별' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '정렬: 오래된 먼저' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '앱 · api 묶음' })).toHaveAttribute('aria-expanded', 'false')
    expect(prompts()).toEqual(['중간 지시'])
  })
})

describe('InboxPanel — 맡긴 이슈의 띠 (docs/sdlc/delegated-issues/ FR-42)', () => {
  const REVIEW = makeDelegation({ phase: 'review', conversationId: 'c1', worktree: WORKTREE })

  function renderWithClient(items: Run[], delegations: Record<string, DelegationView>, over: Partial<OneDeskClient['delegations']> = {}) {
    const fake = fakeDelegations(over)
    render(
      <ClientProvider client={{ delegations: fake } as unknown as OneDeskClient}>
        <InboxPanel
          blocked={[]}
          onOpenIssue={vi.fn()}
          items={items} workspaces={workspaces} reposByWorkspace={{}} homeWorkspaceId={null} delegations={delegations}
          digests={new Map()} onSummarize={vi.fn()} summarySettings={null} onSummarySettings={vi.fn()} error={null}
          onReview={vi.fn()} onOpenConversation={vi.fn()} onRestart={vi.fn()} onCloseIssue={vi.fn()} onMakeIssue={vi.fn()}
        />
      </ClientProvider>
    )
    return fake
  }

  it('맡긴 대화의 카드에만 띠가 선다 — 대화 id로 찾는다', async () => {
    renderWithClient([run({ id: 'c1', userPrompt: '맡긴 것' }), run({ id: 'c2', userPrompt: '보통 대화' })], { c1: REVIEW })
    const strips = await screen.findAllByRole('group', { name: '맡김' })
    expect(strips).toHaveLength(1)
    expect(strips[0]!.closest('li')).toHaveTextContent('맡긴 것')
    expect(strips[0]).toHaveTextContent('확인 대기')
  })

  it('이어 간 턴이 대표여도 뿌리의 맡김을 찾는다', async () => {
    renderWithClient([run({ id: 't2', rootRunId: 'c1', parentRunId: 'c1' })], { c1: REVIEW })
    expect(await screen.findByRole('group', { name: '맡김' })).toBeInTheDocument()
  })

  it('카드에서 바로 닫는다 — 띠에 대화로 가는 단추는 없다(카드의 대화 열기가 그 일을 한다)', async () => {
    const fake = renderWithClient([run({ id: 'c1' })], { c1: REVIEW })
    const strip = within(await screen.findByRole('group', { name: '맡김' }))
    expect(strip.queryByRole('button', { name: '맡긴 대화 보기' })).toBeNull()
    await userEvent.click(strip.getByRole('button', { name: '확인하고 닫기' }))
    expect(fake.end).toHaveBeenCalledWith('i1', { complete: true })
  })

  it('맡긴 이슈에는 "관련 이슈 닫기"가 없다 — 닫는 길은 띠 하나다. 같이 담긴 다른 이슈의 것은 남는다', async () => {
    const onCloseIssue = vi.fn()
    render(
      <ClientProvider client={{ delegations: fakeDelegations() } as unknown as OneDeskClient}>
        <InboxPanel
          blocked={[]}
          onOpenIssue={vi.fn()}
          items={[run({ id: 'c1', contextItems: [{ type: 'issue', id: 'i1', label: '맡긴 것' }, { type: 'issue', id: 'i9', label: '곁다리' }] })]}
          workspaces={workspaces} reposByWorkspace={{}} homeWorkspaceId={null} delegations={{ c1: REVIEW }}
          digests={new Map()} onSummarize={vi.fn()} summarySettings={null} onSummarySettings={vi.fn()} error={null}
          onReview={vi.fn()} onOpenConversation={vi.fn()} onRestart={vi.fn()} onCloseIssue={onCloseIssue} onMakeIssue={vi.fn()}
        />
      </ClientProvider>
    )
    await screen.findByRole('group', { name: '맡김' })
    const close = screen.getAllByRole('button', { name: '관련 이슈 닫기' })
    expect(close).toHaveLength(1)
    await userEvent.click(close[0]!)
    expect(onCloseIssue).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1' }), 'i9')
  })

  it('맡김이 없으면 카드는 예전 그대로다', () => {
    renderPanel([run({ id: 'c1' })])
    expect(screen.queryByRole('group', { name: '맡김' })).toBeNull()
  })
})

describe('요약에 쓸 agent와 모델 (docs/sdlc/inbox-summary/ FR-17·18)', () => {
  const SAME: SummarySettings = { agent: 'same', claudeModel: 'haiku', opencodeModel: '' }
  const toAi = () => userEvent.click(screen.getByRole('button', { name: 'AI 요약' }))

  it('원문 보기에는 없고, AI 요약일 때만 선다 — 설정을 읽기 전에도 없다', async () => {
    const { rerender, props } = (() => {
      const props = renderPanelProps([run({})], { summarySettings: SAME })
      return { ...render(<InboxPanel {...props} />), props }
    })()
    expect(screen.queryByRole('combobox', { name: '요약 agent' })).toBeNull()
    await toAi()
    expect(screen.getByRole('combobox', { name: '요약 agent' })).toHaveValue('same')

    rerender(<InboxPanel {...props} summarySettings={null} />)
    expect(screen.queryByRole('combobox', { name: '요약 agent' })).toBeNull()
  })

  it('고르면 지금 설정에 그 값만 바꿔 App에 넘긴다', async () => {
    const props = renderPanelProps([run({})], { summarySettings: SAME })
    render(<InboxPanel {...props} />)
    await toAi()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '요약 agent' }), 'OpenCode')
    expect(props.onSummarySettings).toHaveBeenCalledWith({ agent: 'opencode', claudeModel: 'haiku', opencodeModel: '' })
  })
})
