import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from '../../client/ClientProvider'
import { DraftProvider } from '../../store/DraftContext'
import { createDraftStore, draftKeyOf } from '../../store/drafts'
import { RunEventProvider } from '../../store/RunEventContext'
import { createRunEventStore } from '../../store/runEvents'
import { makeTarget, makeTask } from '../../home/taskRows.testkit'
import { HomeScreen, type HomeRequest } from './HomeScreen'
import type { OneDeskClient } from '@shared/client'
import type { DelegationModel, DispatchTargets, HandInput, HomeConversationPlace, ItemChange, Run, TaskProposal, Workspace } from '@shared/models'

const HOME: Workspace = {
  id: 'home', name: '홈', description: null, kind: 'home', updatedAt: 0, defaultAgentKind: 'claude-code', defaultModelClaude: null, defaultModelOpencode: null,
  defaultEffortClaude: null, defaultVariantOpencode: null, defaultPermission: 'read_only', claudePath: null, opencodePath: null, createdAt: 0
}
const PLACE: HomeConversationPlace = { workspace: HOME, cwd: '/data/home-conversation' }

function makeRun(over: Partial<Run> & { id: string }): Run {
  return {
    workspaceId: 'home', agentKind: 'claude-code', model: null, effort: null, cwd: PLACE.cwd, permission: 'read_only', userPrompt: '배치 고쳐줘',
    assembledPrompt: '', status: 'succeeded', externalSessionId: 's', parentRunId: null, rootRunId: over.id, resultText: '제안했습니다.', needsAnswer: false,
    timeoutMs: null, exitCode: null, errorMessage: null, logPath: '', reviewedAt: null, reviewedKind: null, startedAt: 1, endedAt: 2, title: null,
    closedAt: null, createdAt: 1, contextItems: [], issue: null, usage: null, ...over
  }
}

const TARGETS: DispatchTargets = {
  blocked: null,
  repos: [
    makeTarget({ repoId: 'api', workspaceId: 'w1', workspaceName: '회사' }), makeTarget({ repoId: 'web', workspaceId: 'w1', workspaceName: '회사' }),
    makeTarget({ repoId: 'blog', workspaceId: 'w2', workspaceName: '개인', auto: 'off' })
  ]
}

function setup(over: {
  runs?: Run[]; tasks?: TaskProposal[]; targets?: DispatchTargets; request?: HomeRequest | null; model?: DelegationModel | null; review?: number
  handNew?: (input: HandInput) => Promise<unknown>; acceptTask?: (id: string, input: HandInput) => Promise<unknown>; reason?: string | null
} = {}) {
  const state = { runs: over.runs ?? [], tasks: over.tasks ?? [], targets: over.targets ?? TARGETS }
  const itemListeners = new Set<(change: ItemChange) => void>()
  const runListeners = new Set<(run: Run) => void>()
  const accept = vi.fn(over.acceptTask ?? (async (id: string, input: HandInput) => {
    state.tasks = state.tasks.map((t) => (t.id === id
      ? { ...t, status: 'accepted', payload: { ...t.payload, result: { issueId: `issue-${id}`, delegated: input.delegate } }, madeIssue: { id: `issue-${id}`, title: input.title, workspaceId: 'w1' } }
      : t))
  }))
  const start = vi.fn(async () => {
    const run = makeRun({ id: 'new', status: 'running', resultText: null, endedAt: null, createdAt: 9 })
    state.runs = [run, ...state.runs]
    for (const fn of runListeners) fn(run)
    return run
  })
  const resume = vi.fn(async () => makeRun({ id: 't2', rootRunId: 'c1', parentRunId: 'c1', status: 'running', createdAt: 5 }))
  const handNew = vi.fn(over.handNew ?? (async (input: HandInput) => ({ issueId: 'made', workspaceId: 'w1', delegated: input.delegate })))
  const decline = vi.fn(async (id: string) => { state.tasks = state.tasks.map((t) => (t.id === id ? { ...t, status: 'declined' } : t)) })
  const cancel = vi.fn(async () => {})
  const client = {
    runs: { list: vi.fn(async () => state.runs), start, resume, cancel, readLog: vi.fn(async () => []), markReviewed: vi.fn(async () => {}), close: vi.fn(), rename: vi.fn() },
    settings: { homeModel: vi.fn(async () => ({ saved: over.model ?? null, effective: over.model ?? null })) },
    delegations: {
      list: vi.fn(async () => []), targets: vi.fn(async () => state.targets), repoReason: vi.fn(async () => over.reason ?? null), handNew
    },
    proposals: {
      pending: vi.fn(async () => state.tasks.filter((t) => t.status === 'pending')),
      tasks: vi.fn(async (root: string) => state.tasks.filter((t) => t.rootRunId === root)), acceptTask: accept, decline
    },
    events: {
      onRunEvent: () => () => {}, onQueueUpdate: () => () => {}, onInboxUpdate: () => () => {},
      onRunUpdate: (fn: (run: Run) => void) => { runListeners.add(fn); return () => runListeners.delete(fn) },
      onItemChanged: (fn: (change: ItemChange) => void) => { itemListeners.add(fn); return () => itemListeners.delete(fn) }
    }
  } as unknown as OneDeskClient
  const drafts = createDraftStore()
  const slot = document.createElement('div')
  document.body.append(slot)
  const props = { onOpenInbox: vi.fn(), onOpenIssue: vi.fn(), onOpenSettings: vi.fn(), onRequestConsumed: vi.fn() }
  const ui = (request: HomeRequest | null) => (
    <ClientProvider client={client}>
      <RunEventProvider store={createRunEventStore()}>
        <DraftProvider store={drafts}>
          <HomeScreen place={PLACE} request={request} listSlot={slot} reviewCount={over.review ?? 0} {...props} />
        </DraftProvider>
      </RunEventProvider>
    </ClientProvider>
  )
  const view = render(ui(over.request ?? null))
  return {
    ...props, state, drafts, slot, start, resume, handNew, accept, decline, cancel, client,
    request: (r: HomeRequest | null) => view.rerender(ui(r)),
    remount: () => { view.rerender(<></>); view.rerender(ui(null)) },
    changed: (kind: ItemChange['kind'], workspaceId = 'home') => act(async () => { for (const fn of itemListeners) fn({ workspaceId, kind }) })
  }
}

const input = () => screen.getByRole('textbox', { name: '무엇을 할까요?' })
const openC1: HomeRequest = { kind: 'open', conversationId: 'c1' }
const c1 = makeRun({ id: 'c1' })
const task = (id: string, over: Parameters<typeof makeTask>[0] = {}) => makeTask({ id, title: `할 일 ${id}`, ...over })
const button = (name: string) => screen.getByRole('button', { name })
async function pickRepo(opener: RegExp, option: string) {
  await userEvent.click(await screen.findByRole('button', { name: opener }))
  await userEvent.click(screen.getByRole('option', { name: option }))
}

describe('첫 화면 (dispatch-spec FR-1~4)', () => {
  it('입력칸 하나와 확인할 일만 있고 포커스가 입력칸에 있다', async () => {
    const s = setup({ review: 2 })
    expect(input()).toHaveFocus()
    expect(screen.getByRole('region', { name: '홈' }).querySelector('.transcript')).toBeNull()
    await userEvent.click(button('확인할 일 2개'))
    expect(s.onOpenInbox).toHaveBeenCalledOnce()
  })

  it('확인할 일이 없으면 줄도 없다', () => {
    setup()
    expect(screen.queryByText(/확인할 일/)).toBeNull()
  })

  it('보내면 읽기 전용 홈 대화가 되고 입력칸은 비며 포커스가 따라간다', async () => {
    const s = setup({ model: { agentKind: 'claude-code', model: 'sonnet', effort: 'low' } })
    await waitFor(() => expect(s.client.settings.homeModel).toHaveBeenCalled())
    await userEvent.type(input(), '배치 고쳐줘')
    await userEvent.keyboard('{Control>}{Enter}{/Control}')
    expect(s.start).toHaveBeenCalledWith({
      workspaceId: 'home', cwd: PLACE.cwd, agentKind: 'claude-code', model: 'sonnet', effort: 'low', permission: 'read_only', userPrompt: '배치 고쳐줘', context: []
    })
    expect(await screen.findByText('배치 고쳐줘', { selector: '.turn-user' })).toBeInTheDocument()
    expect(input()).toHaveValue('')
    await waitFor(() => expect(input()).toHaveFocus())
    expect(s.drafts.get(draftKeyOf(null, 'home'))).toBe('')
  })

  it('모델 설정을 읽기 전에는 보내지 않는다 — 대화가 다른 CLI에 매인다', async () => {
    const s = setup()
    let answer: (v: { saved: DelegationModel | null; effective: DelegationModel | null }) => void = () => {}
    vi.mocked(s.client.settings.homeModel).mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    s.remount()
    await userEvent.type(input(), '질문')
    expect(button('보내기')).toBeDisabled()
    await act(async () => { answer({ saved: null, effective: { agentKind: 'opencode', model: 'x', effort: null } }) })
    await userEvent.click(button('보내기'))
    expect(s.start).toHaveBeenCalledWith(expect.objectContaining({ agentKind: 'opencode' }))
  })

  it('방금 만든 대화가 목록에 오기 전에는 또 보낼 수 없다 — 대화가 둘이 된다', async () => {
    const s = setup()
    vi.mocked(s.client.runs.list).mockImplementation(() => new Promise(() => {}))
    s.start.mockResolvedValueOnce(makeRun({ id: 'new', status: 'running' }))
    await userEvent.type(input(), '첫째')
    await userEvent.click(button('보내기'))
    await userEvent.type(input(), '둘째')
    expect(button('보내기')).toBeDisabled()
  })

  it('모델을 정하지 않았으면 CLI의 기본 모델이다', async () => {
    const s = setup()
    await userEvent.type(input(), '질문')
    await userEvent.click(button('보내기'))
    expect(s.start).toHaveBeenCalledWith(expect.objectContaining({ agentKind: 'claude-code', model: null, effort: null }))
  })

  it('홈을 다시 누르면 빈 첫 화면으로 돌아가고 포커스가 입력칸이다', async () => {
    const s = setup({ runs: [c1], request: openC1 })
    await screen.findByText('배치 고쳐줘', { selector: '.turn-user' })
    s.request({ kind: 'new' })
    await waitFor(() => expect(document.querySelector('.transcript')).toBeNull())
    expect(input()).toHaveFocus()
    expect(s.onRequestConsumed).toHaveBeenCalled()
  })
})

describe('이어 가는 홈 대화', () => {
  it.each<[string, DelegationModel, object]>([
    ['설정과 같은 CLI면 설정의 모델로', { agentKind: 'claude-code', model: 'sonnet', effort: null }, { model: 'sonnet', effort: null }],
    ['다른 CLI면 그 대화의 마지막 모델로', { agentKind: 'opencode', model: 'corp/free', effort: 'high' }, { model: 'haiku', effort: 'low' }]
  ])('%s 잇는다 (plan §0의 16)', async (_name, model, want) => {
    const s = setup({ runs: [makeRun({ id: 'c1', model: 'haiku', effort: 'low' })], request: openC1, model })
    await screen.findByText('배치 고쳐줘', { selector: '.turn-user' })
    await userEvent.type(input(), '더')
    await userEvent.click(button('보내기'))
    expect(s.resume).toHaveBeenCalledWith({ conversationId: 'c1', ...want, permission: 'read_only', userPrompt: '더', context: [] })
  })

  it('도는 동안 빈 입력칸의 전송은 중지다', async () => {
    const s = setup({ runs: [makeRun({ id: 'c1', status: 'running', resultText: null, endedAt: null })], request: openC1 })
    await userEvent.click(await screen.findByRole('button', { name: '중지' }))
    expect(s.cancel).toHaveBeenCalledWith('c1')
  })

  it('목록에서 고를 때는 포커스를 뺏지 않는다', async () => {
    const s = setup({ runs: [c1] })
    await userEvent.click(await within(s.slot).findByText('배치 고쳐줘'))
    await screen.findByText('배치 고쳐줘', { selector: '.turn-user' })
    expect(input()).not.toHaveFocus()
  })

  it('답하지 않은 제안의 수가 목록 줄에 선다 (FR-19a)', async () => {
    const s = setup({ runs: [c1], tasks: [task('a'), task('b'), task('c', { status: 'declined' })] })
    expect(await within(s.slot).findByText('제안 2')).toBeInTheDocument()
  })
})

describe('제안 줄 (FR-16~19)', () => {
  const open = (tasks: TaskProposal[], over: Parameters<typeof setup>[0] = {}) => setup({ runs: [c1], request: openC1, tasks, ...over })

  it('제안만 한 답은 그리지 않고 줄과 버튼 하나가 선다. 누르면 차례로 맡긴다', async () => {
    const s = open([task('a'), task('b', { candidates: ['web'] })])
    await userEvent.click(await screen.findByRole('button', { name: '2개 맡기기' }))
    expect(screen.queryByText('제안했습니다.')).toBeNull()
    expect(s.accept.mock.calls).toEqual([
      ['a', { title: '할 일 a', body: '내용', repoId: 'api', existingIssueId: null, delegate: true, enableWorkspace: false }],
      ['b', { title: '할 일 b', body: '내용', repoId: 'web', existingIssueId: null, delegate: true, enableWorkspace: false }]
    ])
    expect(await screen.findAllByText('맡겼습니다')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /맡기기$/ })).toBeNull()
    // 누른 버튼이 사라졌다 — 무엇이 됐는지 말하고 포커스는 입력칸이 받는다
    expect(screen.getAllByRole('status').map((e) => e.textContent)).toContain('할 일 a 맡겼습니다, 할 일 b 맡겼습니다')
    await waitFor(() => expect(input()).toHaveFocus())
    await userEvent.click(button('할 일 b'))
    expect(s.onOpenIssue).toHaveBeenCalledWith('w1', 'issue-b')
  })

  it('하나가 거부되면 그 줄에 까닭이 남고 나머지는 간다', async () => {
    const real = { a: 0 }
    const s = open([task('a'), task('b')], {
      acceptTask: async (id) => {
        if (id === 'a' && real.a++ === 0) throw new Error('git 저장소가 아닙니다')
        s.state.tasks = s.state.tasks.map((t) => (t.id === id ? { ...t, status: 'accepted', payload: { ...t.payload, result: { issueId: id, delegated: true } } } : t))
      }
    })
    await userEvent.click(await screen.findByRole('button', { name: '2개 맡기기' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('git 저장소가 아닙니다')
    expect(screen.getByText('맡겼습니다')).toBeInTheDocument()
    await userEvent.click(button('맡기기'))
    await waitFor(() => expect(screen.getAllByText('맡겼습니다')).toHaveLength(2))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('근거가 없는 줄은 고르기 전에는 잠겨 있고, 꺼진 곳을 고르면 켜고 맡긴다', async () => {
    const s = open([task('a', { confident: false, candidates: ['api', 'blog'] })])
    expect(await screen.findByRole('button', { name: '맡기기' })).toBeDisabled()
    await pickRepo(/할 일 a의 repo, repo 고르기/, '개인 · blog')
    expect(screen.getByText('개인의 자동 실행이 꺼져 있습니다')).toBeInTheDocument()
    await userEvent.click(button('켜고 맡기기'))
    expect(s.accept).toHaveBeenCalledWith('a', expect.objectContaining({ repoId: 'blog', enableWorkspace: true }))
  })

  it('고친 제목과 내용으로 이슈만 만들 수 있고, 그만둘 수 있다', async () => {
    const s = open([task('a'), task('b')])
    await userEvent.click(await screen.findByRole('button', { name: '할 일 a' }))
    expect(screen.getByText('api인 까닭')).toBeInTheDocument()
    await userEvent.clear(screen.getByLabelText('할 일 제목'))
    await userEvent.type(screen.getByLabelText('할 일 제목'), '고친 제목')
    await userEvent.click(button('이슈로만 만들기'))
    expect(s.accept).toHaveBeenCalledWith('a', expect.objectContaining({ title: '고친 제목', delegate: false }))
    expect(await screen.findByText('이슈로 만들었습니다')).toBeInTheDocument()
    await userEvent.click(button('할 일 b'))
    await userEvent.click(button('그만두기'))
    expect(await screen.findByText('그만뒀습니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '맡기기' })).toBeNull()
  })

  it('턴을 자세히 펼쳐도 고친 것이 남는다', async () => {
    open([task('a')])
    await pickRepo(/할 일 a의 repo/, '회사 · web')
    await userEvent.click(button('자세히'))
    expect(await screen.findByRole('button', { name: '할 일 a의 repo, 회사 · web' })).toBeInTheDocument()
  })

  it('이미 있는 이슈는 그것을 맡기고, 새 이슈로 바꿀 수 있다', async () => {
    const s = open([task('a', { existingIssue: { id: 'i9', title: '있던 이슈', workspaceId: 'w1', repoIds: ['web'], status: 'open' } })])
    expect(await screen.findByText('이미 있는 이슈')).toBeInTheDocument()
    await userEvent.click(button('있던 이슈'))
    await userEvent.click(button('새 이슈로 만들기'))
    await userEvent.click(button('맡기기'))
    expect(s.accept).toHaveBeenCalledWith('a', expect.objectContaining({ title: '할 일 a', existingIssueId: null, repoId: 'api' }))
  })

  it('자동 모델이 없으면 버튼이 잠기고 설정으로 간다', async () => {
    const s = open([task('a')], { targets: { ...TARGETS, blocked: 'model' } })
    expect(await screen.findByRole('button', { name: '맡기기' })).toBeDisabled()
    await userEvent.click(button('설정 열기'))
    expect(s.onOpenSettings).toHaveBeenCalledOnce()
  })

  it('git이 맡길 수 없다고 답한 repo는 까닭이 서고 세지 않는다', async () => {
    open([task('a')], { reason: 'git 저장소가 아닙니다' })
    expect(await screen.findByText('git 저장소가 아닙니다')).toBeInTheDocument()
    expect(button('맡기기')).toBeDisabled()
  })

  it('repo가 바뀌면 까닭을 다시 묻고, 새 답이 올 때까지 옛 까닭을 지우지 않는다', async () => {
    const s = open([task('a')], { reason: 'git 저장소가 아닙니다' })
    await screen.findByText('git 저장소가 아닙니다')
    let answer: (reason: string | null) => void = () => {}
    vi.mocked(s.client.delegations.repoReason).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    await s.changed('repo', 'w1')
    expect(s.client.delegations.repoReason).toHaveBeenCalledTimes(2)
    expect(button('맡기기')).toBeDisabled()
    await act(async () => { answer(null) })
    expect(button('맡기기')).toBeEnabled()
  })

  it('막힌 repo를 다시 고르면 다시 묻고, 고친 줄에는 거부된 까닭이 남지 않는다', async () => {
    const s = open([task('a')], { reason: 'git 저장소가 아닙니다', acceptTask: async () => { throw new Error('거부') } })
    await screen.findByText('git 저장소가 아닙니다')
    vi.mocked(s.client.delegations.repoReason).mockResolvedValue(null)
    await pickRepo(/할 일 a의 repo/, '회사 · web')
    await pickRepo(/할 일 a의 repo/, '회사 · api')
    await waitFor(() => expect(button('맡기기')).toBeEnabled())
    await userEvent.click(button('맡기기'))
    expect(await screen.findByRole('alert')).toHaveTextContent('거부')
    await pickRepo(/할 일 a의 repo/, '회사 · web')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('도는 중에 온 제안이 바뀜 알림으로 선다', async () => {
    const s = open([])
    await screen.findByText('배치 고쳐줘', { selector: '.turn-user' })
    s.state.tasks = [task('a')]
    await s.changed('proposal')
    expect(await screen.findByRole('button', { name: '맡기기' })).toBeInTheDocument()
  })
})

describe('repo를 미리 고르기 (FR-20·21)', () => {
  it('git을 기다리는 사이 이어 친 글은 남는다', async () => {
    let done: (v: unknown) => void = () => {}
    setup({ handNew: () => new Promise((resolve) => { done = resolve }) })
    await userEvent.type(input(), '로그인 30분')
    await pickRepo(/맡길 곳, 알아서 고르기/, '회사 · api')
    await userEvent.click(button('이 repo에 맡기기'))
    await userEvent.type(input(), '{Enter}다음 일')
    await act(async () => { done({ issueId: 'made', workspaceId: 'w1', delegated: true }) })
    expect(input()).toHaveValue('다음 일')
  })

  it('고르고 보내면 대화 없이 맡기고, 고르기가 되돌아오며 이슈로 가는 줄이 선다', async () => {
    const s = setup({ review: 1 })
    await userEvent.type(input(), '로그인 30분\n세션도')
    await pickRepo(/맡길 곳, 알아서 고르기/, '회사 · api')
    await userEvent.click(button('이 repo에 맡기기'))
    expect(s.handNew).toHaveBeenCalledWith({ title: '로그인 30분', body: '세션도', repoId: 'api', existingIssueId: null, delegate: true, enableWorkspace: false })
    expect(s.start).not.toHaveBeenCalled()
    await userEvent.click(await screen.findByRole('button', { name: '맡겼습니다 · 회사 · api' }))
    expect(s.onOpenIssue).toHaveBeenCalledWith('w1', 'made')
    expect(input()).toHaveValue('')
    expect(button('맡길 곳, 알아서 고르기')).toBeInTheDocument()
    expect(screen.queryByText(/확인할 일/)).toBeNull()
  })

  it('거부되면 글과 고른 곳이 남고 까닭이 선다', async () => {
    setup({ handNew: async () => { throw new Error('커밋이 하나도 없습니다') } })
    await userEvent.type(input(), '할 일')
    await pickRepo(/맡길 곳/, '회사 · api')
    await userEvent.click(button('이 repo에 맡기기'))
    expect(await screen.findByRole('alert')).toHaveTextContent('커밋이 하나도 없습니다')
    expect(input()).toHaveValue('할 일')
    expect(button('맡길 곳, 회사 · api')).toBeInTheDocument()
  })

  it('자동 실행이 꺼진 곳이면 켜고 맡기기만 된다', async () => {
    const s = setup()
    await userEvent.type(input(), '할 일')
    await pickRepo(/맡길 곳/, '개인 · blog')
    expect(button('이 repo에 맡기기')).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(button('켜고 맡기기'))
    expect(s.handNew).toHaveBeenCalledWith(expect.objectContaining({ repoId: 'blog', enableWorkspace: true }))
  })

  it('맡길 수 없는 repo면 까닭이 서고 이슈로만 만들 수 있다', async () => {
    const s = setup({ reason: 'git 저장소가 아닙니다' })
    await userEvent.type(input(), '할 일')
    await pickRepo(/맡길 곳/, '회사 · api')
    expect(await screen.findByText('git 저장소가 아닙니다')).toBeInTheDocument()
    await userEvent.click(button('이슈로만 만들기'))
    expect(s.handNew).toHaveBeenCalledWith(expect.objectContaining({ delegate: false }))
    expect(await screen.findByRole('button', { name: '이슈로 만들었습니다 · 회사 · api' })).toBeInTheDocument()
  })

  it('찾기 칸에서 키보드로 고른다. Esc는 풍선만 닫는다', async () => {
    setup()
    await userEvent.click(await screen.findByRole('button', { name: /맡길 곳/ }))
    expect(screen.getByRole('combobox', { name: 'repo 찾기' })).toHaveFocus()
    await userEvent.keyboard('개인{Enter}')
    expect(button('맡길 곳, 개인 · blog')).toHaveFocus()
    await userEvent.click(button('맡길 곳, 개인 · blog'))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'repo 고르기' })).toBeNull()
  })
})
