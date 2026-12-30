import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { closeModelPicker, findModelPill, modelPill, openModelPicker, pickEffort, pickModel, switchAgent } from './modelPill.testkit'
import userEvent from '@testing-library/user-event'
import { createRef, useState, type RefObject } from 'react'
import { ClientProvider } from '../client/ClientProvider'
import { DraftProvider } from '../store/DraftContext'
import { createDraftStore, type DraftStore } from '../store/drafts'
import { RunPanel } from './RunPanel'
import { groupConversations } from '../conversation'
import type { OneDeskClient } from '@shared/client'
import type { AgentKind, Permission, Repo, Run, Workspace } from '@shared/models'
import type { Conversation } from '../conversation'
import type { ContextChip } from '../context'
import type { PendingIssue } from '../cwdRule'

const repos: Repo[] = [
  { id: 'r1', workspaceId: 'w1', name: 'api', path: '/tmp/api', description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 }
]

function makeWorkspace(
  defaultPermission: Permission,
  defaultAgentKind: AgentKind = 'claude-code',
  models: { claude?: string | null; opencode?: string | null } = {},
  efforts: { claude?: string | null; opencode?: string | null } = {}
): Workspace {
  return {
    id: 'w1', name: 'ws', description: null, defaultAgentKind,
    defaultModelClaude: models.claude ?? null,
    defaultModelOpencode: models.opencode ?? null,
    defaultEffortClaude: efforts.claude ?? null,
    defaultVariantOpencode: efforts.opencode ?? null,
    defaultPermission,
    claudePath: null, opencodePath: null, kind: 'normal', createdAt: 0, updatedAt: 0
  }
}

function makeClient(opts: {
  start?: ReturnType<typeof vi.fn>
  resume?: ReturnType<typeof vi.fn>
  commands?: OneDeskClient['commands']
  files?: Pick<OneDeskClient['files'], 'search'>
  modelChoices?: ReturnType<typeof vi.fn>
} = {}): OneDeskClient {
  return {
    files: opts.files ?? { search: vi.fn().mockResolvedValue({ ok: true, files: [], truncated: false }) },
    // workspaces도 repos와 같은 이유로 이제 App이 useWorkspaces()로 조회해 prop으로
    // 내려준다(App.tsx의 주석 참고) — RunPanel은 더 이상 client.workspaces.list를
    // 직접 부르지 않는다. 그래서 여기 list()는 항상 빈 배열이고, 실제 workspace는
    // 아래 panel()/renderPanel()의 workspaces 인자로 넘긴다.
    workspaces: {
      list: vi.fn(), create: vi.fn(), remove: vi.fn(),
      // 모델 풍선이 열 때 읽는다. 기본은 "못 얻었다" — claude는 별칭 표로, opencode는 직접 입력으로 돌아간다
      modelChoices: opts.modelChoices ?? vi.fn().mockResolvedValue({
        'claude-code': { models: [], cliDefault: null, error: '목록 없음' },
        opencode: { models: [], cliDefault: null, error: '목록 없음' }
      })
    },
    // repos는 이제 App이 useRepos로 조회해 prop으로 내려준다 (RepoStrip과 상태를
    // 공유하기 위해서다). RunPanel은 더 이상 client.repos를 직접 부르지 않는다.
    repos: { list: vi.fn(), create: vi.fn(), remove: vi.fn() },
    commands: opts.commands ?? {
      list: vi.fn().mockResolvedValue({ commands: [], error: null }),
      refresh: vi.fn().mockResolvedValue({ commands: [], error: null })
    },
    runs: {
      list: vi.fn().mockResolvedValue([]),
      start: opts.start ?? vi.fn().mockResolvedValue({ id: 'run-1' } as Run),
      resume: opts.resume ?? vi.fn().mockResolvedValue({ id: 'run-2' } as Run),
      cancel: vi.fn(), readLog: vi.fn()
    },
    events: {
      onRunEvent: vi.fn(() => () => {}),
      onRunUpdate: vi.fn(() => () => {}),
      onQueueUpdate: vi.fn(() => () => {}),
      onInboxUpdate: vi.fn(() => () => {})
    }
  } as unknown as OneDeskClient
}

/** 대화의 한 턴. 입력부가 보는 것은 상태·지시·id 정도라 나머지는 평범한 값이다. */
function makeRun(over: Partial<Run> & { id: string }): Run {
  return {
    workspaceId: 'w1', agentKind: 'claude-code', model: null, effort: null,
    cwd: '/tmp/api', permission: 'edit', userPrompt: '지시', assembledPrompt: 'x',
    status: 'succeeded', externalSessionId: 'sess-1', parentRunId: null, rootRunId: over.id,
    resultText: null, needsAnswer: false, timeoutMs: null, exitCode: null,
    errorMessage: null, logPath: '/tmp/x', reviewedAt: null, reviewedKind: null,
    title: null, closedAt: null,
    startedAt: null, endedAt: null, createdAt: 0, contextItems: [], issue: null, usage: null,
    ...over
  }
}

/** 인박스가 세우는 props(대화 이어가기와 "다시 실행"의 초기값)와 대화의 지금 상태(도는 턴·
 *  예약)만 선택적으로 넘긴다. 나머지 호출부는 그대로다. */
interface ResumeOpts {
  conversation?: Conversation | null
  draftPrompt?: string
  draftCwd?: string | null
  selectedRepoId?: string | null
  pendingIssue?: PendingIssue | null
  reserved?: boolean
  running?: Run | null
  reservation?: Run | null
  waitingFirst?: boolean
  onCancel?: (runId: string) => void
  inputRef?: RefObject<HTMLTextAreaElement | null>
  onCwdChange?: (cwd: string) => void
  /** 초안 스토어 — 다시 마운트해도 같은 것을 넘기면 쓰던 지시가 남는다 (FR-31) */
  drafts?: DraftStore
}

// 테스트마다 새 스토어다 — 앞 테스트의 초안이 새지 않는다. 다시 마운트를 흉내 내는
// 테스트는 같은 스토어를 명시적으로 넘긴다.
let drafts: DraftStore = createDraftStore()
beforeEach(() => { drafts = createDraftStore() })

// workspace를 바꾸는 테스트는 rerender로 같은 엘리먼트를 다시 그려야 하므로
// 엘리먼트 생성과 render를 나눠 둔다.
function panel(
  client: OneDeskClient,
  panelRepos: Repo[],
  chips: ContextChip[],
  onStarted: (run: Run) => void,
  workspaceId = 'w1',
  resumeOpts: ResumeOpts = {},
  workspaces: Workspace[] = [makeWorkspace('edit')]
) {
  return (
    <ClientProvider client={client}>
      <DraftProvider store={resumeOpts.drafts ?? drafts}>
        <RunPanel
          homeCwd={null}
          workspaceId={workspaceId}
          workspaces={workspaces}
          repos={panelRepos}
          reposError={null}
          chips={chips}
          onRemoveChip={vi.fn()}
          onStarted={onStarted}
          conversation={resumeOpts.conversation ?? null}
          draftPrompt={resumeOpts.draftPrompt ?? ''}
          draftCwd={resumeOpts.draftCwd ?? null}
          selectedRepoId={resumeOpts.selectedRepoId ?? null}
          pendingIssue={resumeOpts.pendingIssue ?? null}
          reserved={resumeOpts.reserved ?? false}
          running={resumeOpts.running ?? null}
          reservation={resumeOpts.reservation ?? null}
          waitingFirst={resumeOpts.waitingFirst ?? false}
          onCancel={resumeOpts.onCancel ?? vi.fn()}
          inputRef={resumeOpts.inputRef ?? createRef<HTMLTextAreaElement>()}
          onCwdChange={resumeOpts.onCwdChange ?? vi.fn()}
        />
      </DraftProvider>
    </ClientProvider>
  )
}

function renderPanel(
  client: OneDeskClient,
  panelRepos: Repo[] = repos,
  chips: ContextChip[] = [],
  onStarted = vi.fn(),
  resumeOpts: ResumeOpts = {},
  workspaces: Workspace[] = [makeWorkspace('edit')]
) {
  render(panel(client, panelRepos, chips, onStarted, 'w1', resumeOpts, workspaces))
  return onStarted
}

describe('RunPanel', () => {

  it('권한 기본값은 workspace의 defaultPermission이다', async () => {
    renderPanel(makeClient(), repos, [], vi.fn(), {}, [makeWorkspace('read_only')])
    await waitFor(() => expect(screen.getByLabelText('권한')).toHaveValue('read_only'))
  })

  it('맥락과 권한을 담아 실행을 요청한다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' } as Run)
    const onStarted = renderPanel(
      makeClient({ start }),
      repos,
      [{ type: 'issue', id: 'i1', label: '토큰 버그', repoIds: [] }],
      vi.fn(),
      {},
      [makeWorkspace('read_only')]
    )

    await waitFor(() => expect(screen.getByLabelText('권한')).toHaveValue('read_only'))
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '고쳐줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(start).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1',
      agentKind: 'claude-code',
      cwd: '/tmp/api',
      permission: 'read_only',
      userPrompt: '고쳐줘',
      context: [{ type: 'issue', id: 'i1' }]
    })))
    expect(onStarted).toHaveBeenCalled()
  })

  it('⌘↵로도 실행된다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' } as Run)
    renderPanel(makeClient({ start }))

    const box = await screen.findByPlaceholderText(/무엇을 시킬지/)
    await userEvent.type(box, '고쳐줘')
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
    await waitFor(() => expect(start).toHaveBeenCalled())
  })

  it('지시가 비어 있으면 실행할 수 없다', async () => {
    renderPanel(makeClient())
    expect(await screen.findByRole('button', { name: '실행' })).toBeDisabled()
  })

  it('repo가 없으면 안내하고 실행을 막는다', async () => {
    renderPanel(makeClient(), [])
    expect(await screen.findByText(/repo를 먼저 등록/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '실행' })).toBeDisabled()
  })

  // RunPanel은 workspace가 바뀌어도 다시 마운트되지 않는다(App이 key를 주지 않는다).
  // cwd를 그대로 두면 다른 workspace의 디렉토리에서 agent가 실행된다 —
  // core/execution.ts는 맥락 항목의 소속만 검증하고 cwd는 보지 않는다.
  //
  // 작업 디렉토리 select의 DOM value로는 이 결함을 잡을 수 없다: cwd가 option에 없으면
  // 브라우저가 select.value를 ''로 정규화해 버려서, 고장난 상태에서도 단언이 통과한다.
  // 그래서 실제로 넘어가는 인자(client.runs.start의 cwd)로 확인한다.
  it('workspace가 바뀌면 이전 workspace의 작업 디렉토리로 실행하지 않는다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' } as Run)
    const client = makeClient({ start })
    const other: Repo[] = [
      { id: 'r2', workspaceId: 'w2', name: 'web', path: '/tmp/web', description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 }
    ]

    const { rerender } = render(panel(client, repos, [], vi.fn()))
    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/api'))

    rerender(panel(client, other, [], vi.fn(), 'w2'))
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '고쳐줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(start.mock.calls[0]![0].cwd).toBe('/tmp/web')
  })

  it('workspace가 바뀌어 repo가 없어지면 실행을 막는다', async () => {
    const client = makeClient()
    const { rerender } = render(panel(client, repos, [], vi.fn()))
    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/api'))

    rerender(panel(client, [], [], vi.fn(), 'w2'))
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '고쳐줘')
    await waitFor(() => expect(screen.getByRole('button', { name: '실행' })).toBeDisabled())
  })

  it('"다시 실행"이 요구한 작업 디렉토리로 실행한다', async () => {
    // 첫 repo로 떨어지면 원본과 다른 저장소에서 agent가 돈다 — 권한이 edit이면
    // 엉뚱한 저장소가 편집된다. select의 DOM value가 아니라 실제로 넘어가는 인자로 본다.
    const start = vi.fn().mockResolvedValue({ id: 'run-1' } as Run)
    const two: Repo[] = [
      ...repos,
      { id: 'r2', workspaceId: 'w1', name: 'web', path: '/tmp/web', description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 }
    ]
    renderPanel(makeClient({ start }), two, [], vi.fn(), { draftCwd: '/tmp/web' })

    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '다시 해줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(start.mock.calls[0]![0].cwd).toBe('/tmp/web')
  })

  describe('사이드바에서 고른 repo', () => {
    const two: Repo[] = [
      ...repos,
      { id: 'r2', workspaceId: 'w1', name: 'web', path: '/tmp/web', description: null, sortOrder: 1, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 }
    ]

    it('새 대화의 작업 디렉토리가 된다 — 첫 repo가 아니라', async () => {
      const start = vi.fn().mockResolvedValue({ id: 'run-1' } as Run)
      renderPanel(makeClient({ start }), two, [], vi.fn(), { selectedRepoId: 'r2' })

      await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/web'))
      await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '해줘')
      await userEvent.click(screen.getByRole('button', { name: '실행' }))
      await waitFor(() => expect(start).toHaveBeenCalled())
      expect(start.mock.calls[0]![0].cwd).toBe('/tmp/web')
    })

    it('사이드바에서 다른 repo를 고르면 따라간다', async () => {
      const client = makeClient()
      const { rerender } = render(panel(client, two, [], vi.fn(), 'w1', { selectedRepoId: 'r1' }))
      await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/api'))

      rerender(panel(client, two, [], vi.fn(), 'w1', { selectedRepoId: 'r2' }))
      await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/web'))
    })

    it('입력부에서 직접 바꾼 값은 같은 선택이 남아 있는 동안 되돌리지 않는다', async () => {
      // 사이드바 선택은 "바뀔 때" 반영한다 — 매 렌더 덮으면 알약을 바꿀 길이 없다.
      renderPanel(makeClient(), two, [], vi.fn(), { selectedRepoId: 'r2' })
      await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/web'))

      await userEvent.selectOptions(screen.getByLabelText('작업 디렉토리'), '/tmp/api')
      expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/api')
    })

    it('"다시 실행"이 요구한 경로가 사이드바 선택을 이긴다', async () => {
      renderPanel(makeClient(), two, [], vi.fn(), { selectedRepoId: 'r1', draftCwd: '/tmp/web' })
      await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/web'))
    })
  })

  it('"다시 실행"이 요구한 경로가 repo 목록에 없으면 알리고 실행을 막는다', async () => {
    // repo가 지워졌거나 다른 workspace의 run일 수 있다. 조용히 첫 repo로 떨어지는 것보다
    // 멈춰 세우고 보이는 편이 낫다.
    const start = vi.fn()
    renderPanel(makeClient({ start }), repos, [], vi.fn(), { draftCwd: '/tmp/gone' })

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('/tmp/gone')
    // 경로는 모노로 그린다 — 한국어 Windows의 UI 글꼴은 `\`를 `₩`로 그린다(spec §8의 7). 문장은
    // UI 글꼴 그대로이고 경로만이다. 알약도 이때만 경로를 보이므로 같다.
    expect(within(alert).getByText('/tmp/gone')).toHaveClass('path-text')
    expect(screen.getByLabelText('작업 디렉토리')).toHaveClass('path-text')
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '다시 해줘')
    expect(screen.getByRole('button', { name: '실행' })).toBeDisabled()
    expect(start).not.toHaveBeenCalled()
  })

  it('실행이 거부되면 오류를 보여준다', async () => {
    const start = vi.fn().mockRejectedValue(new Error('claude를 찾을 수 없습니다'))
    renderPanel(makeClient({ start }))

    await userEvent.type(await screen.findByPlaceholderText(/무엇을 시킬지/), 'x')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('claude를 찾을 수 없습니다')
  })

  const parent: Run = {
    id: 'p1', workspaceId: 'w1', agentKind: 'claude-code', model: null, effort: null,
    cwd: '/tmp/api', permission: 'read_only', userPrompt: '원래 지시', assembledPrompt: 'x',
    status: 'succeeded', externalSessionId: 'sess-1', parentRunId: null, rootRunId: 'p1',
    resultText: null, needsAnswer: true, timeoutMs: null, exitCode: 0,
    errorMessage: null, logPath: '/tmp/x', reviewedAt: null, reviewedKind: null,
    title: null, closedAt: null,
    startedAt: 1, endedAt: 2, createdAt: 0, contextItems: [], issue: null, usage: null,
  }
  const conversation = groupConversations([parent])[0]!

  // Important 1의 되돌아가는 방향(같은 대화 → 유지) 테스트와 짝을 이룬다 — id가
  // 실제로 다른 대화이고, 마지막 턴 권한도 다르다('edit'는 parent의 'read_only'·
  // 사용자가 고를 'full' 어느 쪽과도 겹치지 않는다).
  const otherParent: Run = {
    id: 'p2', workspaceId: 'w1', agentKind: 'claude-code', model: null, effort: null,
    cwd: '/tmp/web', permission: 'edit', userPrompt: '다른 지시', assembledPrompt: 'y',
    status: 'succeeded', externalSessionId: 'sess-2', parentRunId: null, rootRunId: 'p2',
    resultText: null, needsAnswer: false, timeoutMs: null, exitCode: 0,
    errorMessage: null, logPath: '/tmp/y', reviewedAt: null, reviewedKind: null,
    title: null, closedAt: null,
    startedAt: 1, endedAt: 2, createdAt: 0, contextItems: [], issue: null, usage: null,
  }
  const otherConversation = groupConversations([otherParent])[0]!

  it('대화의 cwd로 커맨드를 얻으며 첫 repo의 목록으로 대체하지 않는다', async () => {
    const commandsApi = {
      list: vi.fn().mockImplementation(async ({ cwd }) => ({
        commands: [{ name: cwd === '/tmp/web' ? 'conversation-only' : 'wrong-repo', description: null, usesArguments: false }], error: null
      })),
      refresh: vi.fn()
    }
    renderPanel(makeClient({ commands: commandsApi }), repos, [], vi.fn(), { conversation: otherConversation })
    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '/')
    expect(await screen.findByRole('option', { name: '/conversation-only' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '/wrong-repo' })).not.toBeInTheDocument()
  })

  it('대화를 이어갈 때는 작업 디렉토리가 잠기고 그 대화의 repo 이름을 보여준다 — 경로는 title로', () => {
    // 세션은 특정 CLI가 특정 디렉토리에서 만든 것이라 다른 조합으로 이어받을 수 없다.
    //
    // 칸을 없애지 않고 **잠근다** (2026-09-23). 예전에는 "대화 이어가기" 배지 +
    // agentKind + 경로를 칸 없이 늘어놓았는데, 어느 대화인지는 도크 목록과 대화록이
    // 이미 말하고 agent는 옆 칸이 비활성으로 보여줘 둘 다 중복이었다.
    //
    // 알약의 글자는 **repo 이름**이다 (spec §8의 1, 결정 2026-09-27 — 안 (다)). 경로를 값으로 두면
    // 좁은 알약이 끝을 말줄임해 `C:\Users\<이름>\App…`만 보이고 구별되는 repo 폴더가 잘렸다.
    renderPanel(makeClient(), repos, [], vi.fn(), { conversation })
    const field = screen.getByLabelText('작업 디렉토리')
    expect(field).toHaveValue('api')
    expect(field).toHaveAttribute('title', '/tmp/api')
    // disabled가 아니라 readOnly다 — 잠겼어도 포커스가 가고 title을 읽을 수 있다.
    expect(field).toHaveAttribute('readonly')
    // 고를 수 있는 칸이 아니다. select로 남아 있으면 다른 repo로 바꿔 보낼 수 있다.
    expect(field.tagName).toBe('INPUT')
    // agentKind를 되풀이하지 않는다 — 옆의 agent 칸이 이미 보여준다.
    expect(screen.queryByText('claude-code')).toBeNull()
    expect(screen.queryByText('대화 이어가기')).toBeNull()
    // "새 실행으로" 버튼은 지워졌다 — 대화를 벗어나는 것은 이제 도크의 대화 목록이 한다.
    expect(screen.queryByRole('button', { name: '새 실행으로' })).toBeNull()
  })

  describe('작업 디렉토리 경로 복사 (spec §8의 1)', () => {
    let writeText: ReturnType<typeof vi.fn>

    beforeEach(() => {
      // jsdom에는 navigator.clipboard가 없다 — 테스트가 세운다(Markdown.test와 같다).
      writeText = vi.fn(() => Promise.resolve())
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    })

    afterEach(() => {
      Reflect.deleteProperty(navigator, 'clipboard')
    })

    it('잠긴 알약 곁의 버튼이 전체 경로를 복사한다 — 알약이 이름을 보여도 경로를 잃지 않는다', async () => {
      // 2026-09-23 결정("경로를 눌러 복사할 수 있어야 한다")이 값을 경로로 둔 이유였다. 이름 알약으로
      // 바꾸면서 그 일은 곁의 복사 버튼이 맡는다.
      renderPanel(makeClient(), repos, [], vi.fn(), { conversation })
      await userEvent.click(screen.getByRole('button', { name: '작업 디렉토리 경로 복사' }))
      expect(writeText).toHaveBeenCalledWith('/tmp/api')
    })

    it('등록되지 않은 디렉토리는 경로의 마지막 폴더 이름이다 — 대화 목록 줄과 같은 이름이다', async () => {
      renderPanel(makeClient(), repos, [], vi.fn(), { conversation: otherConversation })
      const field = screen.getByLabelText('작업 디렉토리')
      expect(field).toHaveValue('web')
      expect(field).toHaveAttribute('title', '/tmp/web')
      await userEvent.click(screen.getByRole('button', { name: '작업 디렉토리 경로 복사' }))
      expect(writeText).toHaveBeenCalledWith('/tmp/web')
    })

    it('새 대화에는 복사 버튼이 없다 — 고르는 드롭다운의 옵션 글자가 이미 repo 이름이다', () => {
      renderPanel(makeClient())
      expect(screen.queryByRole('button', { name: '작업 디렉토리 경로 복사' })).toBeNull()
    })
  })

  it('대화를 이어갈 때의 권한 기본값은 마지막 턴의 권한이다', () => {
    // 기본값이 낮아지면 조용히 권한이 깎이고, 높아지면 의도보다 넓어진다.
    renderPanel(makeClient(), repos, [], vi.fn(), { conversation })
    expect(screen.getByLabelText('권한')).toHaveValue('read_only')
  })

  it('같은 대화의 새 객체로 다시 렌더돼도 사용자가 고른 권한이 유지된다', async () => {
    // Dock의 groupConversations(runs)는 runs 배열이 바뀔 때마다(useRuns가
    // onRunUpdate로 새 배열을 세울 때마다) 새 Conversation 객체를 만든다 — 같은
    // 대화라도, 심지어 그 workspace의 무관한 다른 run이 상태를 바꾸기만 해도
    // 참조가 달라진다. 권한 초기화 effect가 [conversation] 객체 참조에 기대면
    // 그때마다 되돌아, 사용자가 막 고른 권한이 곧바로 마지막 턴 값으로 조용히
    // 되감긴다(설계 §7 위반) — 차단된 도구를 보고 권한을 올렸다가 다음 턴이
    // 낮아진 권한 그대로 나가는 사고로 이어진다.
    const client = makeClient()
    const { rerender } = render(panel(client, repos, [], vi.fn(), 'w1', { conversation }))
    await waitFor(() => expect(screen.getByLabelText('권한')).toHaveValue('read_only'))

    await userEvent.selectOptions(screen.getByLabelText('권한'), 'full')
    expect(screen.getByLabelText('권한')).toHaveValue('full')

    // id는 같고 참조만 다른 새 객체 — groupConversations가 다시 도는 것을 흉내낸다.
    const sameConversationNewObject: Conversation = { ...conversation, runs: [...conversation.runs] }
    rerender(panel(client, repos, [], vi.fn(), 'w1', { conversation: sameConversationNewObject }))

    expect(screen.getByLabelText('권한')).toHaveValue('full')
  })

  it('대화가 실제로 바뀌면 권한이 그 대화의 마지막 턴 값으로 초기화된다', async () => {
    // 위 테스트의 반대 방향이다 — [conversation]을 conversation?.id로 좁히면서
    // "다른 대화로 진짜 전환할 때는 초기화된다"는 동작까지 죽이지 않았는지 확인한다.
    // 이게 없으면 effect를 통째로 지워도("권한 유지" 테스트만 초록으로 남기고)
    // 아무도 못 잡는다 — 그 테스트는 "안 바뀐다"만 보고 "바뀐다"는 보지 않는다.
    const client = makeClient()
    const { rerender } = render(panel(client, repos, [], vi.fn(), 'w1', { conversation }))
    await waitFor(() => expect(screen.getByLabelText('권한')).toHaveValue('read_only'))

    await userEvent.selectOptions(screen.getByLabelText('권한'), 'full')
    expect(screen.getByLabelText('권한')).toHaveValue('full')

    // id가 다른 대화로 실제 전환한다 — 마지막 턴 권한('edit')이 이전 기본값
    // ('read_only')·사용자가 고른 값('full') 어느 쪽과도 다르다.
    rerender(panel(client, repos, [], vi.fn(), 'w1', { conversation: otherConversation }))

    await waitFor(() => expect(screen.getByLabelText('권한')).toHaveValue('edit'))
  })

  it('대화가 있으면 draftPrompt를 반영하지 않는다', () => {
    // "다시 실행"이 세운 draft가 App에 남아 있어도, 대화를 이어가는 입력은
    // 항상 빈 프롬프트에서 시작해야 한다 (설계 §7).
    renderPanel(makeClient(), repos, [], vi.fn(), { conversation, draftPrompt: '남은 초안' })
    expect(screen.getByPlaceholderText(/무엇을 시킬지/)).toHaveValue('')
  })

  it('이어가는 턴도 고른 effort를 싣는다', async () => {
    // 이 턴에 고른 값이 나가지 않으면 화면은 high인데 CLI는 기본값으로 돈다 —
    // 어느 CLI도 effort를 되돌려 주지 않아 그 어긋남이 영영 드러나지 않는다.
    const client = makeClient()
    renderPanel(client, repos, [], vi.fn(), { conversation })

    await pickEffort('xhigh')
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '이어서 해줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    expect(client.runs.resume).toHaveBeenCalledWith(
      expect.objectContaining({ effort: 'xhigh' })
    )
  })

  it('이어가는 턴은 effort를 이어받지 않고 기본값에서 시작한다', async () => {
    // agentKind·cwd와 다르다 — 그 둘은 세션에 묶여 잠기지만 effort는 매 턴 고르는
    // 값이다. 어느 CLI도 되돌려 주지 않아 "지난 턴이 무엇이었나"를 화면이
    // 단정할 수 없다(spec FR-14).
    renderPanel(makeClient(), repos, [], vi.fn(), { conversation })
    expect(modelPill()).toHaveAttribute('data-effort', '')
  })

  it('대화를 이어가며 실행하면 resume을 부른다', async () => {
    const client = makeClient()
    renderPanel(client, repos, [], vi.fn(), { conversation })
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '이어서 해줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    expect(client.runs.resume).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: 'p1',
      permission: 'read_only',
      userPrompt: '이어서 해줘',
      context: []
    }))
    expect(client.runs.start).not.toHaveBeenCalled()
  })

  it('대화가 없으면 start를 부른다', async () => {
    const client = makeClient()
    renderPanel(client)
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '새로 해줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    expect(client.runs.start).toHaveBeenCalled()
    expect(client.runs.resume).not.toHaveBeenCalled()
  })

  it('예약된 턴이 있으면 reserved가 전송을 잠근다', async () => {
    // 대화당 예약은 하나다 (설계 §3-2). RunPanel 자신은 그 규칙을 계산하지 않고
    // 상위(ConversationPanel)가 넘긴 reserved를 그대로 반영한다.
    renderPanel(makeClient(), repos, [], vi.fn(), { reserved: true })
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '또 하나')
    expect(screen.getByRole('button', { name: '실행' })).toBeDisabled()
  })
})

describe('RunPanel — 접근성', () => {
  it('실행 단축키 안내는 플랫폼의 키 이름을 쓴다', () => {
    // jsdom의 navigator.platform은 빈 문자열이라 macOS가 아닌 쪽으로 떨어진다.
    renderPanel(makeClient())
    expect(screen.getByRole('textbox', { name: '지시' }))
      .toHaveAttribute('placeholder', expect.stringContaining('Ctrl+Enter'))
  })

  it('칩은 "맥락에서 빼기"라는 이름의 버튼이다', async () => {
    const chips: ContextChip[] = [{ type: 'issue', id: 'i1', label: '토큰 만료', repoIds: [] }]
    const onRemoveChip = vi.fn()
    render(
      <ClientProvider client={makeClient()}>
        <DraftProvider store={drafts}>
          <RunPanel homeCwd={null} workspaceId="w1" workspaces={[makeWorkspace('edit')]} repos={repos} reposError={null}
            chips={chips} onRemoveChip={onRemoveChip} onStarted={vi.fn()}
            conversation={null} draftPrompt="" draftCwd={null} selectedRepoId={null} pendingIssue={null} reserved={false}
            running={null} reservation={null} waitingFirst={false} onCancel={vi.fn()}
            inputRef={createRef<HTMLTextAreaElement>()} onCwdChange={vi.fn()} />
        </DraftProvider>
      </ClientProvider>
    )
    // 보이는 글자는 이름만이고, 동작(빼기)은 접근성 이름이 말한다 — 글리프 "✕"는 이름에 들어가지 않는다.
    const chip = screen.getByRole('button', { name: '토큰 만료 맥락에서 빼기' })
    expect(chip).toHaveTextContent('토큰 만료')
    await userEvent.click(chip)
    expect(onRemoveChip).toHaveBeenCalledWith(chips[0])
  })

  it('예약으로 잠겼을 때 그 이유를 입력칸 위 칩으로 보여준다', () => {
    // 전송 버튼만 조용히 꺼지면 왜 막혔는지 알 수 없다. 대화록에는 예약이 없으므로(FR-30)
    // 입력부만 보는 사람에게도 칩이 이유를 말해야 한다 — 그래서 live region이다.
    renderPanel(makeClient(), repos, [], vi.fn(), {
      reserved: true, reservation: makeRun({ id: 'b2', rootRunId: 'b1', status: 'pending' })
    })
    expect(screen.getByRole('status')).toHaveTextContent(/대기 중/)
  })

  it('피커가 열리면 입력창이 목록과 고른 항목을 ARIA로 가리킨다', async () => {
    const commands = [
      { name: 'review', description: '코드 검사', usesArguments: false },
      { name: 'prepare', description: '준비', usesArguments: false }
    ]
    renderPanel(makeClient({ commands: {
      list: vi.fn().mockResolvedValue({ commands, error: null }), refresh: vi.fn()
    } }))
    const box = screen.getByRole('textbox', { name: '지시' })
    expect(box).not.toHaveAttribute('aria-controls')
    await userEvent.type(box, '/')
    const listbox = await screen.findByRole('listbox')
    expect(box).toHaveAttribute('aria-autocomplete', 'list')
    expect(box).toHaveAttribute('aria-controls', listbox.id)
    const [first, second] = within(listbox).getAllByRole('option')
    expect(box).toHaveAttribute('aria-activedescendant', first!.id)
    await userEvent.keyboard('{ArrowDown}')
    expect(box).toHaveAttribute('aria-activedescendant', second!.id)
    await userEvent.keyboard('{Escape}')
    expect(box).not.toHaveAttribute('aria-controls')
    expect(box).not.toHaveAttribute('aria-activedescendant')
  })
})

describe('RunPanel — 접근성', () => {
  it('실행 단축키 안내는 플랫폼의 키 이름을 쓴다', () => {
    // jsdom의 navigator.platform은 빈 문자열이라 macOS가 아닌 쪽으로 떨어진다.
    renderPanel(makeClient())
    expect(screen.getByRole('textbox', { name: '지시' }))
      .toHaveAttribute('placeholder', expect.stringContaining('Ctrl+Enter'))
  })

  it('칩은 "맥락에서 빼기"라는 이름의 버튼이다', async () => {
    const chips: ContextChip[] = [{ type: 'issue', id: 'i1', label: '토큰 만료', repoIds: [] }]
    const onRemoveChip = vi.fn()
    render(
      <ClientProvider client={makeClient()}>
        <DraftProvider store={drafts}>
          <RunPanel homeCwd={null} workspaceId="w1" workspaces={[makeWorkspace('edit')]} repos={repos} reposError={null}
            chips={chips} onRemoveChip={onRemoveChip} onStarted={vi.fn()}
            conversation={null} draftPrompt="" draftCwd={null} selectedRepoId={null} pendingIssue={null} reserved={false}
            running={null} reservation={null} waitingFirst={false} onCancel={vi.fn()}
            inputRef={createRef<HTMLTextAreaElement>()} onCwdChange={vi.fn()} />
        </DraftProvider>
      </ClientProvider>
    )
    // 보이는 글자는 이름만이고, 동작(빼기)은 접근성 이름이 말한다 — 글리프는 이름에 들어가지 않는다.
    const chip = screen.getByRole('button', { name: '토큰 만료 맥락에서 빼기' })
    expect(chip).toHaveTextContent('토큰 만료')
    await userEvent.click(chip)
    expect(onRemoveChip).toHaveBeenCalledWith(chips[0])
  })

  it('예약으로 잠겼을 때 그 이유를 입력칸 위 칩으로 보여준다', () => {
    // 전송 버튼만 조용히 꺼지면 왜 막혔는지 알 수 없다. 대화록에는 예약이 없으므로(FR-30)
    // 입력부만 보는 사람에게도 칩이 이유를 말해야 한다 — 그래서 live region이다.
    renderPanel(makeClient(), repos, [], vi.fn(), {
      reserved: true, reservation: makeRun({ id: 'b2', rootRunId: 'b1', status: 'pending' })
    })
    expect(screen.getByRole('status')).toHaveTextContent(/대기 중/)
  })

  it('피커가 열리면 입력창이 목록과 고른 항목을 ARIA로 가리킨다', async () => {
    const commands = [
      { name: 'review', description: '코드 검사', usesArguments: false },
      { name: 'prepare', description: '준비', usesArguments: false }
    ]
    renderPanel(makeClient({ commands: {
      list: vi.fn().mockResolvedValue({ commands, error: null }), refresh: vi.fn()
    } }))
    const box = screen.getByRole('textbox', { name: '지시' })
    expect(box).not.toHaveAttribute('aria-controls')
    await userEvent.type(box, '/')
    const listbox = await screen.findByRole('listbox')
    expect(box).toHaveAttribute('aria-autocomplete', 'list')
    expect(box).toHaveAttribute('aria-controls', listbox.id)
    const [first, second] = within(listbox).getAllByRole('option')
    expect(box).toHaveAttribute('aria-activedescendant', first!.id)
    await userEvent.keyboard('{ArrowDown}')
    expect(box).toHaveAttribute('aria-activedescendant', second!.id)
    await userEvent.keyboard('{Escape}')
    expect(box).not.toHaveAttribute('aria-controls')
    expect(box).not.toHaveAttribute('aria-activedescendant')
  })
})

describe('RunPanel — agent 선택', () => {
  it('workspace 기본값을 agent로 쓴다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' })
    const client = makeClient({ start })
    renderPanel(client, repos, [], vi.fn(), {}, [makeWorkspace('edit', 'opencode')])

    await userEvent.type(await screen.findByPlaceholderText(/무엇을 시킬지/), '뭐든')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    expect(start).toHaveBeenCalledWith(expect.objectContaining({ agentKind: 'opencode' }))
  })

  it('agent를 바꾸면 그 run에만 적용된다', async () => {
    // 권한과 같은 규칙이다 — 선택은 그 run에만 적용된다 (전체 설계 §386).
    const start = vi.fn().mockResolvedValue({ id: 'run-1' })
    const client = makeClient({ start })
    renderPanel(client, repos, [], vi.fn(), {}, [makeWorkspace('edit', 'claude-code')])

    await switchAgent('opencode')
    await userEvent.type(await screen.findByPlaceholderText(/무엇을 시킬지/), '뭐든')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    expect(start).toHaveBeenCalledWith(expect.objectContaining({ agentKind: 'opencode' }))
  })

  it('대화를 이어갈 때는 원본의 agent로 잠긴다', async () => {
    // 세션은 특정 CLI가 특정 디렉토리에서 만든 것이라 다른 조합으로 이어받을 수
    // 없다 (전체 설계 §362).
    const opencodeParent: Run = {
      id: 'p9', workspaceId: 'w1', agentKind: 'opencode', model: null, effort: null,
      cwd: '/tmp/api', permission: 'edit', userPrompt: '원래 지시', assembledPrompt: 'x',
      status: 'succeeded', externalSessionId: 'ses_1', parentRunId: null, rootRunId: 'p9',
      resultText: null, needsAnswer: false, timeoutMs: null, exitCode: 0,
      errorMessage: null, logPath: '/tmp/x', reviewedAt: null, reviewedKind: null,
      title: null, closedAt: null,
      startedAt: 1, endedAt: 2, createdAt: 0, contextItems: [], issue: null, usage: null,
    }
    const opencodeConversation = groupConversations([opencodeParent])[0]!

    renderPanel(makeClient(), repos, [], vi.fn(), { conversation: opencodeConversation },
      [makeWorkspace('edit', 'claude-code')])

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-agent', 'opencode'))
    // 풍선의 agent 줄에서 다른 agent는 잠겨 있고 까닭을 말한다 — 눌러도 바뀌지 않는다
    const picker = await openModelPicker()
    const claudeTab = within(picker).getByRole('tab', { name: 'Claude Code' })
    expect(claudeTab).toHaveAttribute('aria-disabled', 'true')
    expect(claudeTab).toHaveAttribute('title', '이어 가는 대화는 agent를 바꿀 수 없습니다')
    await userEvent.click(claudeTab)
    expect(modelPill()).toHaveAttribute('data-agent', 'opencode')
  })
})


describe('RunPanel — 모델 풍선 (docs/sdlc/model-picker/)', () => {
  const listed = {
    'claude-code': { models: [{ value: 'sonnet', label: 'Sonnet 5.5', description: null, efforts: ['low', 'high'] }], cliDefault: null, error: null },
    opencode: { models: [{ value: 'opencode/big-pickle', label: null, description: null, efforts: null }], cliDefault: null, error: null }
  }

  it('검색으로 다른 agent의 모델을 고르면 그 이름이 나간다 — 그 agent의 기본 모델로 덮이지 않는다', async () => {
    // agent가 바뀌면 "그 agent의 workspace 기본값"을 세우는 effect가 돈다. 방금 고른 이름까지 덮으면 화면은 big-pickle을
    // 골랐는데 실행은 gpt-5로 나간다.
    const start = vi.fn().mockResolvedValue({ id: 'run-1' })
    renderPanel(makeClient({ start, modelChoices: vi.fn().mockResolvedValue(listed) }), repos, [], vi.fn(), {},
      [makeWorkspace('edit', 'claude-code', { claude: 'sonnet', opencode: 'openai/gpt-5' })])
    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'sonnet'))

    const picker = await openModelPicker()
    await userEvent.type(within(picker).getByRole('combobox', { name: '모델 검색' }), 'pickle')
    await userEvent.click(await within(picker).findByRole('option', { name: /opencode\/big-pickle/ }))

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-agent', 'opencode'))
    expect(modelPill()).toHaveAttribute('data-model', 'opencode/big-pickle')

    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '뭐든')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await waitFor(() => expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ agentKind: 'opencode', model: 'opencode/big-pickle' })))
  })

  it('agent 줄로 바꾸면 여전히 그 agent의 workspace 기본 모델이다', async () => {
    renderPanel(makeClient({ modelChoices: vi.fn().mockResolvedValue(listed) }), repos, [], vi.fn(), {},
      [makeWorkspace('edit', 'claude-code', { claude: 'sonnet', opencode: 'openai/gpt-5' })])
    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'sonnet'))
    await switchAgent('opencode')
    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'openai/gpt-5'))
  })

  it('목록은 입력부의 작업 디렉토리로 묻는다 — WSL repo면 WSL 안의 claude가 답해야 한다', async () => {
    const modelChoices = vi.fn().mockResolvedValue(listed)
    renderPanel(makeClient({ modelChoices }))
    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/api'))
    expect(modelChoices).not.toHaveBeenCalled()
    await openModelPicker()
    expect(modelChoices).toHaveBeenCalledWith('w1', '/tmp/api')
  })

  it('이어 가는 대화는 그 대화의 작업 디렉토리로 묻는다', async () => {
    const modelChoices = vi.fn().mockResolvedValue(listed)
    const elsewhere = groupConversations([makeRun({ id: 'e1', cwd: '/tmp/elsewhere' })])[0]!
    renderPanel(makeClient({ modelChoices }), repos, [], vi.fn(), { conversation: elsewhere })
    await openModelPicker()
    expect(modelChoices).toHaveBeenCalledWith('w1', '/tmp/elsewhere')
  })
})

describe('RunPanel — 모델 기본값', () => {
  it('workspace의 claude 기본 모델로 시작한다', async () => {
    renderPanel(makeClient(), repos, [], vi.fn(), {},
      [makeWorkspace('edit', 'claude-code', { claude: 'sonnet', opencode: 'openai/gpt-5' })])

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'sonnet'))
  })

  it('기본 agent가 opencode면 opencode 쪽 칸에서 가져온다', async () => {
    // 컬럼이 나뉜 이유가 이것이다 — claude 별칭을 opencode에 넘기면 그 CLI가
    // 모르는 이름이 된다 (전체 설계 §199).
    renderPanel(makeClient(), repos, [], vi.fn(), {},
      [makeWorkspace('edit', 'opencode', { claude: 'sonnet', opencode: 'openai/gpt-5' })])

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'openai/gpt-5'))
  })

  it('agent를 바꾸면 모델 칸도 그 agent의 기본값으로 바뀐다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' })
    renderPanel(makeClient({ start }), repos, [], vi.fn(), {},
      [makeWorkspace('edit', 'claude-code', { claude: 'sonnet', opencode: 'openai/gpt-5' })])

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'sonnet'))
    await switchAgent('opencode')
    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'openai/gpt-5'))

    // 화면만이 아니라 실제로 넘어가는 인자로도 확인한다.
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '뭐든')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await waitFor(() => expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ agentKind: 'opencode', model: 'openai/gpt-5' })))
  })

  it('effort를 담아 실행을 요청한다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' })
    renderPanel(makeClient({ start }), repos, [], vi.fn(), {},
      [makeWorkspace('edit', 'claude-code', {}, { claude: 'high' })])

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-effort', 'high'))
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '뭐든')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ effort: 'high' })))
  })

  it('effort가 비어 있으면 null로 나간다', async () => {
    // 빈 칸은 "CLI 자신의 기본값"이다 — 어댑터가 --effort를 붙이지 않는다.
    const start = vi.fn().mockResolvedValue({ id: 'run-1' })
    renderPanel(makeClient({ start }), repos, [], vi.fn(), {}, [makeWorkspace('edit')])

    await userEvent.type(await screen.findByPlaceholderText(/무엇을 시킬지/), '뭐든')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ effort: null })))
  })

  it('agent를 바꾸면 claude의 effort가 opencode로 새지 않는다', async () => {
    // **수용 기준 7.** claude의 `high`와 opencode의 `high`는 다른 것을 가리킨다 —
    // 한 칸을 공유하면 agent를 바꾼 순간 상대가 모르는 값이 넘어간다(설계 §199).
    const start = vi.fn().mockResolvedValue({ id: 'run-1' })
    renderPanel(makeClient({ start }), repos, [], vi.fn(), {},
      [makeWorkspace('edit', 'claude-code', {}, { claude: 'high' })])

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-effort', 'high'))
    await switchAgent('opencode')

    // 단계 고르기가 사라지고 자유 입력 칸이 나오며, claude의 값이 따라오지 않는다.
    await waitFor(() => expect(modelPill()).toHaveAttribute('data-effort', ''))
    const picker = await openModelPicker()
    expect(within(picker).getByLabelText('variant')).toHaveValue('')
    expect(within(picker).queryByRole('radiogroup', { name: 'effort' })).toBeNull()
    await closeModelPicker()

    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '뭐든')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await waitFor(() => expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ agentKind: 'opencode', effort: null })))
  })

  it('agent를 되돌리면 claude의 effort가 그대로 돌아온다', async () => {
    renderPanel(makeClient(), repos, [], vi.fn(), {},
      [makeWorkspace('edit', 'claude-code', {}, { claude: 'max', opencode: 'minimal' })])

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-effort', 'max'))
    await switchAgent('opencode')
    await waitFor(() => expect(modelPill()).toHaveAttribute('data-effort', 'minimal'))
    await switchAgent('claude-code')
    await waitFor(() => expect(modelPill()).toHaveAttribute('data-effort', 'max'))
  })

  it('기본 모델을 담아 실행을 요청한다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' })
    renderPanel(makeClient({ start }), repos, [], vi.fn(), {},
      [makeWorkspace('edit', 'claude-code', { claude: 'sonnet' })])

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'sonnet'))
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '뭐든')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'sonnet' })))
  })

  it('기본 모델이 없으면 빈 칸이고 model은 null로 나간다', async () => {
    // 빈 칸은 "CLI 자신의 기본값에 맡긴다"이다 — 어댑터가 -m을 붙이지 않는다.
    const start = vi.fn().mockResolvedValue({ id: 'run-1' })
    renderPanel(makeClient({ start }), repos, [], vi.fn(), {}, [makeWorkspace('edit')])

    expect(await findModelPill()).toHaveAttribute('data-model', '')
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '뭐든')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ model: null })))
  })

  it('고쳐 쓴 모델은 그 run에만 적용된다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' })
    renderPanel(makeClient({ start }), repos, [], vi.fn(), {},
      [makeWorkspace('edit', 'claude-code', { claude: 'sonnet' })])

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'sonnet'))
    await pickModel('opus')
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '뭐든')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'opus' })))
  })

  it('대화를 이어갈 때는 마지막 턴의 모델에서 출발한다', async () => {
    // workspace 기본값으로 출발하면 1턴이 CLI 기본값으로 돌았는데 2턴만 조용히
    // 다른 모델이 된다. 권한과 같은 규칙이다.
    const modelParent: Run = {
      id: 'p3', workspaceId: 'w1', agentKind: 'claude-code', model: 'haiku', effort: null,
      cwd: '/tmp/api', permission: 'edit', userPrompt: '원래 지시', assembledPrompt: 'x',
      status: 'succeeded', externalSessionId: 'sess-3', parentRunId: null, rootRunId: 'p3',
      resultText: null, needsAnswer: false, timeoutMs: null, exitCode: 0,
      errorMessage: null, logPath: '/tmp/x', reviewedAt: null, reviewedKind: null,
      title: null, closedAt: null,
      startedAt: 1, endedAt: 2, createdAt: 0, contextItems: [], issue: null, usage: null,
    }
    const resume = vi.fn().mockResolvedValue({ id: 'run-2' })

    renderPanel(makeClient({ resume }), repos, [], vi.fn(),
      { conversation: groupConversations([modelParent])[0]! },
      [makeWorkspace('edit', 'claude-code', { claude: 'sonnet' })])

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'haiku'))
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '이어서')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))

    await waitFor(() => expect(resume).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'haiku' })))
  })

  it('같은 대화의 새 객체로 다시 렌더돼도 사용자가 고친 모델이 유지된다', async () => {
    // 권한과 같은 함정이다 — Dock의 groupConversations는 runs가 바뀔 때마다 새
    // Conversation 객체를 만든다. [conversation] 참조에 기대면 그때마다 마지막 턴
    // 값으로 되감긴다.
    const stableParent: Run = {
      id: 'p4', workspaceId: 'w1', agentKind: 'claude-code', model: 'haiku', effort: null,
      cwd: '/tmp/api', permission: 'edit', userPrompt: '원래 지시', assembledPrompt: 'x',
      status: 'succeeded', externalSessionId: 'sess-4', parentRunId: null, rootRunId: 'p4',
      resultText: null, needsAnswer: false, timeoutMs: null, exitCode: 0,
      errorMessage: null, logPath: '/tmp/x', reviewedAt: null, reviewedKind: null,
      title: null, closedAt: null,
      startedAt: 1, endedAt: 2, createdAt: 0, contextItems: [], issue: null, usage: null,
    }
    const client = makeClient()
    const { rerender } = render(panel(client, repos, [], vi.fn(), 'w1',
      { conversation: groupConversations([stableParent])[0]! }))

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'haiku'))
    await pickModel('opus')

    // 같은 대화, 새 객체 — 실제로 useRuns가 onRunUpdate를 받을 때마다 일어난다.
    rerender(panel(client, repos, [], vi.fn(), 'w1',
      { conversation: groupConversations([stableParent])[0]! }))

    await waitFor(() => expect(modelPill()).toHaveAttribute('data-model', 'opus'))
  })
})

describe('RunPanel 슬래시 커맨드', () => {
  const commands = [
    { name: 'review', description: '코드 검사', usesArguments: false },
    { name: 'args', description: '인자 전달', usesArguments: true }
  ]
  const api = () => ({
    list: vi.fn().mockResolvedValue({ commands, error: null }),
    refresh: vi.fn().mockResolvedValue({ commands, error: null })
  })

  it('이름·설명 필터, 키 이동, Enter/Tab 삽입, Esc 닫기를 제공한다', async () => {
    const start = vi.fn()
    renderPanel(makeClient({ start, commands: api() }))
    const box = screen.getByRole('textbox', { name: '지시' })
    await userEvent.type(box, '/검사')
    expect(await screen.findByRole('option', { name: '/review 코드 검사' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /args/ })).not.toBeInTheDocument()
    await userEvent.keyboard('{Enter}')
    expect(box).toHaveValue('/review ')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(start).not.toHaveBeenCalled()
    await userEvent.type(box, '/')
    await userEvent.keyboard('{ArrowDown}{Tab}')
    expect(box).toHaveValue('/review /args ')
    expect(screen.getByText(/담은 맥락이 인자로 전달됩니다/)).toBeInTheDocument()
    await userEvent.type(box, '/')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(start).not.toHaveBeenCalled()
  })

  it('cwd가 바뀌면 피커도 새 디렉토리의 목록으로 바뀐다', async () => {
    const commandsApi = api()
    commandsApi.list.mockImplementation(async ({ cwd }) => ({
      commands: [{ name: cwd === '/tmp/api' ? 'api-only' : 'web-only', description: null, usesArguments: false }],
      error: null
    }))
    renderPanel(makeClient({ commands: commandsApi }), [
      ...repos, { ...repos[0]!, id: 'r2', name: 'web', path: '/tmp/web' }
    ])
    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '/')
    expect(await screen.findByRole('option', { name: '/api-only' })).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('작업 디렉토리'), '/tmp/web')
    expect(await screen.findByRole('option', { name: '/web-only' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '/api-only' })).not.toBeInTheDocument()
  })

  it('OpenCode에서는 조회와 피커를 비활성화한다', async () => {
    const commandsApi = api()
    renderPanel(makeClient({ commands: commandsApi }), repos, [], vi.fn(), {}, [makeWorkspace('edit', 'opencode')])
    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '/')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(commandsApi.list).not.toHaveBeenCalled()
  })

  it('로딩 중이거나 결과가 없어도 피커의 Enter는 실행하지 않는다', async () => {
    const start = vi.fn()
    const commandsApi = api()
    commandsApi.list.mockReturnValue(new Promise(() => {}))
    renderPanel(makeClient({ start, commands: commandsApi }))
    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '/')
    expect(screen.getByRole('status')).toHaveTextContent('불러오는 중')
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
    expect(start).not.toHaveBeenCalled()
  })
  it('조회 도중 OpenCode로 전환하면 늦은 응답도 피커를 열지 않는다', async () => {
    let reply!: (value: { commands: typeof commands; error: null }) => void
    const commandsApi = api()
    commandsApi.list.mockReturnValue(new Promise((resolve) => { reply = resolve }))
    renderPanel(makeClient({ commands: commandsApi }))
    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '/')
    await switchAgent('opencode')
    await act(async () => { reply({ commands, error: null }) })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(commandsApi.list).toHaveBeenCalledTimes(1)
  })

  it('앞글자 일치를 중간 일치보다 위에 세운다', async () => {
    // 배선 검증이다 — 순위 규칙 자체는 slash.test.ts가 맡는다. 여기서는 피커가
    // 단순 includes 필터로 되돌아가면 잡혀야 한다.
    const ranked = [
      { name: 'prepare', description: '준비', usesArguments: false },
      { name: 'review', description: '코드 검사', usesArguments: false }
    ]
    renderPanel(makeClient({ commands: {
      list: vi.fn().mockResolvedValue({ commands: ranked, error: null }), refresh: vi.fn()
    } }))
    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '/re')
    // agent·권한 <select>의 <option>도 같은 role이라 피커 안으로 좁힌다.
    const options = within(await screen.findByRole('listbox')).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['/review코드 검사', '/prepare준비'])
  })

  it('오타가 한 글자 있어도 찾는다', async () => {
    renderPanel(makeClient({ commands: api() }))
    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '/reveiw')
    expect(await screen.findByRole('option', { name: '/review 코드 검사' })).toBeInTheDocument()
  })

  it('Tab은 후보들의 공통 앞부분까지 채우고, 더 채울 게 없으면 고른 것을 넣는다', async () => {
    const shared = [
      { name: 'review-pr', description: null, usesArguments: false },
      { name: 'review-all', description: null, usesArguments: false }
    ]
    renderPanel(makeClient({ commands: {
      list: vi.fn().mockResolvedValue({ commands: shared, error: null }), refresh: vi.fn()
    } }))
    const box = screen.getByRole('textbox', { name: '지시' })
    await userEvent.type(box, '/rev')
    await screen.findAllByRole('option')
    await userEvent.keyboard('{Tab}')
    // 셸처럼 — 공백 없이 공통 부분까지만 늘어나고 피커는 열린 채다.
    expect(box).toHaveValue('/review-')
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    await userEvent.keyboard('{Tab}')
    expect(box).toHaveValue('/review-pr ')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('빈 검색 결과의 Enter/Tab은 실행하지 않는다', async () => {
    const start = vi.fn()
    renderPanel(makeClient({ start, commands: api() }))
    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '/no-match')
    expect(await screen.findByText('일치하는 커맨드가 없습니다')).toBeInTheDocument()
    await userEvent.keyboard('{Enter}{Tab}')
    expect(start).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: '지시' })).toHaveValue('/no-match')
  })

  it('새로고침 버튼을 누른 뒤에도 입력창에서 키보드로 고를 수 있다', async () => {
    renderPanel(makeClient({ commands: api() }))
    const box = screen.getByRole('textbox', { name: '지시' })
    await userEvent.type(box, '/')
    await userEvent.click(screen.getByRole('button', { name: '커맨드 새로고침' }))
    expect(box).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    expect(box).toHaveValue('/review ')
  })

})

/**
 * 입력 카드 (`docs/sdlc/conversation-timeline/` spec FR-27~31·44) — 카드 하나, 알약 다섯,
 * 전송/중지, 입력칸 위 예약 칩, 대화마다 남는 초안.
 */
describe('RunPanel — 입력 카드', () => {
  const doing = makeRun({ id: 'c1', status: 'running', startedAt: 1, userPrompt: '도는 지시' })
  const conv = groupConversations([doing])[0]!
  const other = groupConversations([makeRun({ id: 'd1', userPrompt: '다른 대화' })])[0]!

  describe('모양 (FR-27)', () => {
    it('맥락 칩 · 입력칸 · 알약 셋과 전송 버튼이 카드 하나 안에 있다 — agent · 모델 · effort는 알약 하나다', () => {
      renderPanel(makeClient(), repos, [{ type: 'issue', id: 'i1', label: '토큰 만료', repoIds: [] }])
      const card = document.querySelector<HTMLElement>('.composer-card')!
      expect(card.firstElementChild).toHaveClass('run-chips')
      expect(within(card).getByRole('button', { name: '토큰 만료 맥락에서 빼기' })).toBeInTheDocument()
      expect(within(card).getByRole('textbox', { name: '지시' })).toBeInTheDocument()
      const controls = card.querySelector<HTMLElement>('.composer-controls')!
      // agent · 모델 · effort는 알약 하나가 연 풍선에서 고른다 (docs/sdlc/model-picker/ FR-1)
      expect(within(controls).getByRole('button', { name: '모델 고르기' })).toBeInTheDocument()
      for (const name of ['권한', '작업 디렉토리']) {
        expect(within(controls).getByLabelText(name)).toBeInTheDocument()
      }
      for (const name of ['agent', '모델', 'effort']) {
        expect(within(controls).queryByLabelText(name)).toBeNull()
      }
      expect(within(controls).getByRole('button', { name: '실행' })).toBeInTheDocument()
    })

    it('select를 <label>로 감싸지 않는다 — 감싸면 옵션 글자가 이름에 빨려 들어간다', () => {
      renderPanel(makeClient())
      for (const name of ['권한', '작업 디렉토리']) {
        const field = screen.getByLabelText(name)
        expect(field.tagName).toBe('SELECT')
        expect(field.closest('label')).toBeNull()
      }
    })

    it('작업 디렉토리 알약의 글자는 repo 이름뿐이고 경로는 title로 읽는다', () => {
      renderPanel(makeClient())
      const select = screen.getByLabelText('작업 디렉토리')
      const option = within(select).getByRole('option', { name: 'api' })
      expect(option).toHaveValue('/tmp/api')
      expect(option).toHaveAttribute('title', '/tmp/api')
      // 이름을 보이는 알약은 UI 글꼴이다 — 모노는 경로를 보일 때만이다(spec §8의 7).
      expect(select).not.toHaveClass('path-text')
    })

    it('맥락이 비었으면 칩 줄이 없다 — 안내 문장도 없다 (spec §8의 4)', () => {
      // 기본 도크에서 입력 카드가 대화록보다 컸다(결정 2026-09-27). 빈 칩 줄의 안내가 한 줄을 늘 먹었다 —
      // 담는 법은 항목 줄의 ＋ 버튼 이름(`맥락에 담기`)이 말한다.
      renderPanel(makeClient(), repos, [])
      const card = document.querySelector<HTMLElement>('.composer-card')!
      expect(card.querySelector('.run-chips')).toBeNull()
      expect(card.firstElementChild).toHaveClass('run-prompt')
      expect(screen.queryByText(/맥락을 담으세요/)).toBeNull()
    })

    it('오류와 예약 칩은 카드 밖, 위에 선다', async () => {
      const start = vi.fn().mockRejectedValue(new Error('거부됨'))
      renderPanel(makeClient({ start }), repos, [], vi.fn(), {
        reservation: makeRun({ id: 'c2', rootRunId: 'c1', status: 'pending' })
      })
      await userEvent.type(screen.getByRole('textbox', { name: '지시' }), 'x')
      await userEvent.click(screen.getByRole('button', { name: '실행' }))
      const alert = await screen.findByRole('alert')
      const chip = screen.getByRole('status')
      const card = document.querySelector<HTMLElement>('.composer-card')!
      for (const above of [alert, chip]) {
        expect(card.contains(above)).toBe(false)
        expect(above.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      }
    })
  })

  describe('중지 (FR-28)', () => {
    it('도는 턴이 있고 입력이 비었으면 전송 버튼이 중지다 — 누르면 그 턴을 멈춘다', async () => {
      const onCancel = vi.fn()
      renderPanel(makeClient(), repos, [], vi.fn(), { conversation: conv, running: doing, onCancel })
      expect(screen.queryByRole('button', { name: '실행' })).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: '중지' }))
      expect(onCancel).toHaveBeenCalledWith('c1')
    })

    it('치기 시작하면 실행으로 돌아간다 — 공백만으로는 아니다', async () => {
      renderPanel(makeClient(), repos, [], vi.fn(), { conversation: conv, running: doing })
      const box = screen.getByRole('textbox', { name: '지시' })
      await userEvent.type(box, '   ')
      expect(screen.getByRole('button', { name: '중지' })).toBeInTheDocument()
      await userEvent.type(box, '다음 말')
      expect(screen.queryByRole('button', { name: '중지' })).toBeNull()
      expect(screen.getByRole('button', { name: '실행' })).toBeEnabled()
    })

    it('중지는 예약을 건드리지 않는다 — 예약은 이어서 뜬다', async () => {
      const onCancel = vi.fn()
      renderPanel(makeClient(), repos, [], vi.fn(), {
        conversation: conv, running: doing, onCancel, reserved: true,
        reservation: makeRun({ id: 'c2', rootRunId: 'c1', status: 'pending' })
      })
      await userEvent.click(screen.getByRole('button', { name: '중지' }))
      expect(onCancel).toHaveBeenCalledTimes(1)
      expect(onCancel).toHaveBeenCalledWith('c1')
    })

    it('도는 턴이 없으면 빈 입력에서도 실행이다 — 비활성일 뿐이다', () => {
      renderPanel(makeClient(), repos, [], vi.fn(), { conversation: conv })
      expect(screen.queryByRole('button', { name: '중지' })).toBeNull()
      expect(screen.getByRole('button', { name: '실행' })).toBeDisabled()
    })

    it('단축키와 Esc는 멈추지 않는다 — 멈춤은 되돌릴 수 없다', async () => {
      const onCancel = vi.fn()
      renderPanel(makeClient(), repos, [], vi.fn(), { conversation: conv, running: doing, onCancel })
      screen.getByRole('textbox', { name: '지시' }).focus()
      await userEvent.keyboard('{Control>}{Enter}{/Control}{Meta>}{Enter}{/Meta}{Escape}')
      expect(onCancel).not.toHaveBeenCalled()
    })
  })

  describe('예약 칩 (FR-30)', () => {
    const reservation = makeRun({
      id: 'c2', rootRunId: 'c1', status: 'pending', userPrompt: '린트도 돌려줘\n그리고 커밋까지'
    })

    it('대기 중 · 지시 첫 줄 · 이유 · 예약 취소 — 앞 턴이 돌면 그것을 기다린다', async () => {
      const onCancel = vi.fn()
      renderPanel(makeClient(), repos, [], vi.fn(), {
        conversation: conv, running: doing, reservation, reserved: true, onCancel
      })
      const chip = screen.getByRole('status')
      expect(chip).toHaveClass('composer-queue')
      // e2e가 `getByText('대기 중')`으로 잡는다 — 단독 span이어야 그것 하나에만 걸린다.
      expect(within(chip).getByText('대기 중')).toHaveClass('composer-queue-label')
      expect(chip).toHaveTextContent('린트도 돌려줘')
      expect(chip).not.toHaveTextContent('그리고 커밋까지')
      expect(chip).toHaveTextContent('앞 턴이 끝나면 보냅니다')
      await userEvent.click(within(chip).getByRole('button', { name: '예약 취소' }))
      expect(onCancel).toHaveBeenCalledWith('c2')
    })

    it('도는 턴이 없으면 실행 슬롯을 기다린다', () => {
      renderPanel(makeClient(), repos, [], vi.fn(), { conversation: conv, reservation, reserved: true })
      expect(screen.getByRole('status')).toHaveTextContent('실행 슬롯이 비면 보냅니다')
    })

    it('지시 전체는 title로 읽는다', () => {
      renderPanel(makeClient(), repos, [], vi.fn(), { conversation: conv, reservation, reserved: true })
      expect(screen.getByText('린트도 돌려줘')).toHaveAttribute('title', '린트도 돌려줘\n그리고 커밋까지')
    })

    it('예약이 없으면 칩이 없다', () => {
      renderPanel(makeClient(), repos, [], vi.fn(), { conversation: conv, running: doing })
      expect(screen.queryByRole('status')).toBeNull()
      expect(screen.queryByRole('button', { name: '예약 취소' })).toBeNull()
    })

    it('첫 지시가 슬롯을 기다리면 칩이 아니라 안내다 — 그 턴은 대화록에 남는다', () => {
      const waiting = groupConversations([makeRun({ id: 'e1', status: 'pending' })])[0]!
      renderPanel(makeClient(), repos, [], vi.fn(), { conversation: waiting, reserved: true, waitingFirst: true })
      expect(screen.getByRole('status')).toHaveTextContent(
        '첫 지시가 실행을 기다리는 중입니다 — 시작된 뒤에 다음 지시를 보낼 수 있습니다'
      )
      expect(screen.queryByRole('button', { name: '예약 취소' })).toBeNull()
    })
  })

  describe('초안 (FR-31)', () => {
    const box = () => screen.getByRole('textbox', { name: '지시' })

    it('다시 마운트해도 쓰던 지시가 남는다', async () => {
      const store = createDraftStore()
      const first = render(panel(makeClient(), repos, [], vi.fn(), 'w1', { conversation: conv, drafts: store }))
      await userEvent.type(box(), '쓰다 만 지시')
      first.unmount()

      render(panel(makeClient(), repos, [], vi.fn(), 'w1', { conversation: conv, drafts: store }))
      expect(box()).toHaveValue('쓰다 만 지시')
    })

    it('다른 대화의 초안이 섞이지 않는다', async () => {
      const store = createDraftStore()
      const a = render(panel(makeClient(), repos, [], vi.fn(), 'w1', { conversation: conv, drafts: store }))
      await userEvent.type(box(), 'A에 쓰던 것')
      a.unmount()

      const b = render(panel(makeClient(), repos, [], vi.fn(), 'w1', { conversation: other, drafts: store }))
      expect(box()).toHaveValue('')
      await userEvent.type(box(), 'B에 쓰던 것')
      b.unmount()

      render(panel(makeClient(), repos, [], vi.fn(), 'w1', { conversation: conv, drafts: store }))
      expect(box()).toHaveValue('A에 쓰던 것')
    })

    it('새 대화의 초안은 workspace마다 따로다', async () => {
      const store = createDraftStore()
      const w1 = render(panel(makeClient(), repos, [], vi.fn(), 'w1', { drafts: store }))
      await userEvent.type(box(), 'w1에 쓰던 것')
      w1.unmount()

      const w2 = render(panel(makeClient(), repos, [], vi.fn(), 'w2', { drafts: store }))
      expect(box()).toHaveValue('')
      w2.unmount()

      render(panel(makeClient(), repos, [], vi.fn(), 'w1', { drafts: store }))
      expect(box()).toHaveValue('w1에 쓰던 것')
    })

    it('마운트된 채로 대화가 바뀌어도 그 대화의 초안을 읽는다 — 앞 대화의 글을 들고 가지 않는다', async () => {
      // 도크는 대화마다 key로 입력부를 다시 마운트하지만, 그 약속 하나에 기대지 않는다.
      const store = createDraftStore()
      store.set('d1', 'B에 쓰던 것')
      const client = makeClient()
      const { rerender } = render(panel(client, repos, [], vi.fn(), 'w1', { conversation: conv, drafts: store }))
      await userEvent.type(box(), 'A에 쓰던 것')

      rerender(panel(client, repos, [], vi.fn(), 'w1', { conversation: other, drafts: store }))
      expect(box()).toHaveValue('B에 쓰던 것')
      expect(store.get('c1')).toBe('A에 쓰던 것')
      expect(store.get('d1')).toBe('B에 쓰던 것')
    })

    it('전송이 성공하면 그 초안을 비운다', async () => {
      const store = createDraftStore()
      const client = makeClient()
      const first = render(panel(client, repos, [], vi.fn(), 'w1', { conversation: conv, drafts: store }))
      await userEvent.type(box(), '보낼 지시')
      await userEvent.click(screen.getByRole('button', { name: '실행' }))
      await waitFor(() => expect(client.runs.resume).toHaveBeenCalled())
      first.unmount()

      render(panel(client, repos, [], vi.fn(), 'w1', { conversation: conv, drafts: store }))
      expect(box()).toHaveValue('')
    })

    it('전송이 거부되면 초안을 남긴다 — 고쳐서 다시 보낼 것이다', async () => {
      const store = createDraftStore()
      const resume = vi.fn().mockRejectedValue(new Error('세션이 없습니다'))
      const first = render(panel(makeClient({ resume }), repos, [], vi.fn(), 'w1', { conversation: conv, drafts: store }))
      await userEvent.type(box(), '보낼 지시')
      await userEvent.click(screen.getByRole('button', { name: '실행' }))
      await screen.findByRole('alert')
      first.unmount()

      render(panel(makeClient(), repos, [], vi.fn(), 'w1', { conversation: conv, drafts: store }))
      expect(box()).toHaveValue('보낼 지시')
    })

    it('전송이 성공한 그 순간 입력부가 갈아끼워져도 초안이 비워진다', async () => {
      // 새 대화의 첫 턴이 나가면 도크가 그 대화로 넘어가며 입력부를 다시 마운트한다. 성공
      // 처리와 onStarted가 한 번에 그려지면 옛 인스턴스는 빈 입력을 그려 보지도 못하고 사라진다
      // — 비우는 일을 렌더 뒤(effect)에만 맡기면 방금 보낸 지시가 새 대화 칸에 되살아난다.
      const store = createDraftStore()
      const client = makeClient()
      function Host() {
        const [generation, setGeneration] = useState(0)
        return (
          <div key={generation}>
            {panel(client, repos, [], () => setGeneration((g) => g + 1), 'w1', { drafts: store })}
          </div>
        )
      }
      render(<Host />)
      await userEvent.type(box(), '첫 지시')
      await userEvent.click(screen.getByRole('button', { name: '실행' }))
      await waitFor(() => expect(client.runs.start).toHaveBeenCalled())
      await waitFor(() => expect(box()).toHaveValue(''))
      expect(store.get('new:w1')).toBe('')
    })

    it('"다시 실행"이 채운 지시는 그 키의 초안을 덮는다', () => {
      const store = createDraftStore()
      store.set('new:w1', '예전 초안')
      render(panel(makeClient(), repos, [], vi.fn(), 'w1', { draftPrompt: '원래 지시', drafts: store }))
      expect(box()).toHaveValue('원래 지시')
      expect(store.get('new:w1')).toBe('원래 지시')
    })
  })

  describe('입력칸 ref (FR-44)', () => {
    it('밖에서 받은 ref가 입력칸을 가리킨다 — 대화록의 답하기가 여기에 포커스를 준다', () => {
      const inputRef = createRef<HTMLTextAreaElement>()
      renderPanel(makeClient(), repos, [], vi.fn(), { inputRef })
      expect(inputRef.current).toBe(screen.getByRole('textbox', { name: '지시' }))
    })
  })
})

describe('RunPanel — ↑로 이전 지시 불러오기 (docs/sdlc/prompt-history/)', () => {
  /** 오래된 것부터 준 지시로 이어 가는 대화를 만든다(runs.list처럼 최신순으로 넘긴다). */
  function historyConversation(prompts: string[]): Conversation {
    const runs = prompts.map((userPrompt, i) => makeRun({
      id: `h${i}`, rootRunId: 'h0', parentRunId: i === 0 ? null : `h${i - 1}`,
      createdAt: (i + 1) * 10, userPrompt
    }))
    return groupConversations(runs.reverse())[0]!
  }

  it('빈 입력칸에서 ↑는 이 대화의 지시를 최근 것부터 불러오고, ↓로 빈 칸까지 돌아온다', async () => {
    renderPanel(makeClient(), repos, [], vi.fn(), { conversation: historyConversation(['첫 지시', '둘째 지시']) })
    const box = screen.getByRole('textbox', { name: '지시' })
    await userEvent.click(box)

    await userEvent.keyboard('{ArrowUp}')
    expect(box).toHaveValue('둘째 지시')
    await userEvent.keyboard('{ArrowUp}')
    expect(box).toHaveValue('첫 지시')
    await userEvent.keyboard('{ArrowDown}')
    expect(box).toHaveValue('둘째 지시')
    await userEvent.keyboard('{ArrowDown}')
    expect(box).toHaveValue('')
  })

  it('불러온 글의 끝에 캐럿을 둔다', async () => {
    renderPanel(makeClient(), repos, [], vi.fn(), { conversation: historyConversation(['첫 지시']) })
    const box = screen.getByRole('textbox', { name: '지시' }) as HTMLTextAreaElement
    await userEvent.click(box)

    await userEvent.keyboard('{ArrowUp}')

    expect(box.selectionStart).toBe('첫 지시'.length)
  })

  it('쓰던 글이 있으면 ↑가 입력칸을 바꾸지 않는다', async () => {
    renderPanel(makeClient(), repos, [], vi.fn(), { conversation: historyConversation(['첫 지시']) })
    const box = screen.getByRole('textbox', { name: '지시' })

    await userEvent.type(box, '쓰던 글')
    await userEvent.keyboard('{ArrowUp}')

    expect(box).toHaveValue('쓰던 글')
  })

  it('불러온 글을 고치면 그 뒤의 ↑는 history가 아니다', async () => {
    renderPanel(makeClient(), repos, [], vi.fn(), { conversation: historyConversation(['첫 지시', '둘째 지시']) })
    const box = screen.getByRole('textbox', { name: '지시' })
    await userEvent.click(box)

    await userEvent.keyboard('{ArrowUp}')
    await userEvent.type(box, '!')
    await userEvent.keyboard('{ArrowUp}')

    expect(box).toHaveValue('둘째 지시!')
  })

  it('불러온 글을 다 지우면 빈 입력칸이라 ↑가 다시 가장 최근 지시부터다', async () => {
    renderPanel(makeClient(), repos, [], vi.fn(), { conversation: historyConversation(['첫 지시', '둘째 지시']) })
    const box = screen.getByRole('textbox', { name: '지시' })
    await userEvent.click(box)

    await userEvent.keyboard('{ArrowUp}{ArrowUp}')
    await userEvent.clear(box)
    await userEvent.keyboard('{ArrowUp}')

    expect(box).toHaveValue('둘째 지시')
  })

  it('수식키와 함께 누른 ↑는 history가 아니다', async () => {
    renderPanel(makeClient(), repos, [], vi.fn(), { conversation: historyConversation(['첫 지시']) })
    const box = screen.getByRole('textbox', { name: '지시' })
    await userEvent.click(box)

    await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}')

    expect(box).toHaveValue('')
  })

  it('새 대화 칸에는 history가 없다', async () => {
    renderPanel(makeClient())
    const box = screen.getByRole('textbox', { name: '지시' })
    await userEvent.click(box)

    await userEvent.keyboard('{ArrowUp}')

    expect(box).toHaveValue('')
  })

  it('/로 시작하는 지시를 불러와도 피커가 열리지 않고 다음 ↑가 더 오래된 지시로 간다', async () => {
    const commands = {
      list: vi.fn().mockResolvedValue({ commands: [{ name: 'review', description: null, usesArguments: false }], error: null }),
      refresh: vi.fn()
    }
    renderPanel(makeClient({ commands }), repos, [], vi.fn(),
      { conversation: historyConversation(['첫 지시', '/review'] ) })
    const box = screen.getByRole('textbox', { name: '지시' })
    await userEvent.click(box)

    await userEvent.keyboard('{ArrowUp}')
    expect(box).toHaveValue('/review')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await userEvent.keyboard('{ArrowUp}')
    expect(box).toHaveValue('첫 지시')
  })

  it('피커가 열려 있으면 ↑는 피커가 갖고 입력칸은 그대로다', async () => {
    const commands = {
      list: vi.fn().mockResolvedValue({ commands: [
        { name: 'alpha', description: null, usesArguments: false },
        { name: 'beta', description: null, usesArguments: false }
      ], error: null }),
      refresh: vi.fn()
    }
    renderPanel(makeClient({ commands }), repos, [], vi.fn(), { conversation: historyConversation(['첫 지시']) })
    const box = screen.getByRole('textbox', { name: '지시' })

    await userEvent.type(box, '/')
    await screen.findByRole('option', { name: '/alpha' })
    await userEvent.keyboard('{ArrowUp}')

    expect(box).toHaveValue('/')
    expect(screen.getByRole('listbox')).toBeInTheDocument()
  })

  it('보내면 입력칸이 비고 다시 ↑하면 가장 최근 지시부터다', async () => {
    const client = makeClient()
    renderPanel(client, repos, [], vi.fn(), { conversation: historyConversation(['첫 지시', '둘째 지시']) })
    const box = screen.getByRole('textbox', { name: '지시' })
    await userEvent.click(box)

    await userEvent.keyboard('{ArrowUp}{ArrowUp}')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await waitFor(() => expect(box).toHaveValue(''))
    await userEvent.click(box)
    await userEvent.keyboard('{ArrowUp}')

    expect(client.runs.resume).toHaveBeenCalledWith(expect.objectContaining({ userPrompt: '첫 지시' }))
    expect(box).toHaveValue('둘째 지시')
  })
})

describe('RunPanel — @ 파일 참조 (docs/sdlc/input-triggers/)', () => {
  const twoRepos: Repo[] = [
    ...repos,
    { id: 'r2', workspaceId: 'w1', name: 'web', path: '/tmp/web', description: null, sortOrder: 1, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 }
  ]
  /** 작업 디렉토리가 둘째 repo인 opencode 대화 — 첫 repo로 떨어지면 잡히게 */
  function webConversation(prompts: string[] = ['첫 지시']): Conversation {
    const runs = prompts.map((userPrompt, i) => makeRun({
      id: `w${i}`, rootRunId: 'w0', parentRunId: i === 0 ? null : `w${i - 1}`, createdAt: (i + 1) * 10,
      userPrompt, agentKind: 'opencode', cwd: '/tmp/web'
    }))
    return groupConversations(runs.reverse())[0]!
  }
  const filesApi = () => ({
    search: vi.fn().mockResolvedValue({
      ok: true, files: [{ path: 'notes/a.txt' }, { path: 'notes/b.txt' }], truncated: false
    })
  })

  it('@를 치면 작업 디렉토리 repo의 id로 검색하고 `파일 참조` 목록을 보인다 — opencode여도', async () => {
    const files = filesApi()
    renderPanel(makeClient({ files }), twoRepos, [], vi.fn(), { conversation: webConversation() })

    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '봐 @no')

    expect(await screen.findByRole('option', { name: 'notes/a.txt' })).toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '파일 참조' })).toBeInTheDocument()
    expect(files.search).toHaveBeenLastCalledWith({ workspaceId: 'w1', repoId: 'r2', query: 'no', scope: 'mention' })
  })

  it('Enter·Tab은 `@경로 `를 넣고 실행하지 않는다', async () => {
    const client = makeClient({ files: filesApi() })
    renderPanel(client, twoRepos, [], vi.fn(), { conversation: webConversation() })
    const box = screen.getByRole('textbox', { name: '지시' })

    await userEvent.type(box, '@no')
    await screen.findByRole('option', { name: 'notes/a.txt' })
    await userEvent.keyboard('{Enter}')
    expect(box).toHaveValue('@notes/a.txt ')
    expect(screen.queryByRole('listbox', { name: '파일 참조' })).toBeNull()

    await userEvent.type(box, '@no')
    await screen.findByRole('option', { name: 'notes/b.txt' })
    await userEvent.keyboard('{ArrowDown}{Tab}')
    expect(box).toHaveValue('@notes/a.txt @notes/b.txt ')
    expect(client.runs.resume).not.toHaveBeenCalled()
  })

  it('피커가 열린 동안 ↑는 선택을 옮기고 history를 넘기지 않는다', async () => {
    renderPanel(makeClient({ files: filesApi() }), twoRepos, [], vi.fn(), { conversation: webConversation(['예전 지시']) })
    const box = screen.getByRole('textbox', { name: '지시' })

    await userEvent.type(box, '@')
    await screen.findByRole('option', { name: 'notes/a.txt' })
    await userEvent.keyboard('{ArrowUp}')

    expect(box).toHaveValue('@')
    expect(screen.getByRole('option', { name: 'notes/b.txt' })).toHaveAttribute('aria-selected', 'true')
  })

  it('Esc로 닫고, 다시 치면 열린다', async () => {
    renderPanel(makeClient({ files: filesApi() }), twoRepos, [], vi.fn(), { conversation: webConversation() })
    const box = screen.getByRole('textbox', { name: '지시' })

    await userEvent.type(box, '@n')
    await screen.findByRole('listbox', { name: '파일 참조' })
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: '파일 참조' })).toBeNull()
    await userEvent.type(box, 'o')
    expect(await screen.findByRole('listbox', { name: '파일 참조' })).toBeInTheDocument()
  })

  it('작업 디렉토리가 등록된 repo가 아니면 이유를 보이고 검색하지 않는다', async () => {
    const files = filesApi()
    const elsewhere = groupConversations([makeRun({ id: 'x0', cwd: '/tmp/gone' })])[0]!
    renderPanel(makeClient({ files }), twoRepos, [], vi.fn(), { conversation: elsewhere })

    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '@a')

    expect(await screen.findByText('작업 디렉토리가 등록된 repo가 아닙니다')).toHaveAttribute('role', 'alert')
    expect(files.search).not.toHaveBeenCalled()
  })

  it('글자에 붙은 @(이메일)에서는 열리지 않는다', async () => {
    const files = filesApi()
    renderPanel(makeClient({ files }), twoRepos, [], vi.fn(), { conversation: webConversation() })

    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), 'a@b')

    expect(screen.queryByRole('listbox', { name: '파일 참조' })).toBeNull()
  })
})

describe('작업 디렉토리 알리기 (docs/sdlc/code-editor/ FR-6)', () => {
  const two: Repo[] = [
    ...repos,
    { id: 'r2', workspaceId: 'w1', name: 'web', path: '/tmp/web', description: null, sortOrder: 1, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 }
  ]

  it('폴백 · 사이드바 선택 · 알약 변경 어느 길로 바뀌든 도크에 알린다', async () => {
    const onCwdChange = vi.fn()
    const client = makeClient()
    const { rerender } = render(panel(client, two, [], vi.fn(), 'w1', { onCwdChange }))
    // 폴백 — 첫 repo
    await waitFor(() => expect(onCwdChange).toHaveBeenLastCalledWith('/tmp/api'))

    rerender(panel(client, two, [], vi.fn(), 'w1', { onCwdChange, selectedRepoId: 'r2' }))
    await waitFor(() => expect(onCwdChange).toHaveBeenLastCalledWith('/tmp/web'))

    await userEvent.selectOptions(screen.getByLabelText('작업 디렉토리'), '/tmp/api')
    await waitFor(() => expect(onCwdChange).toHaveBeenLastCalledWith('/tmp/api'))
  })

  it('"다시 실행"이 요구한 경로가 목록에 없으면 빈 문자열이다 — 칸이 엉뚱한 repo를 열지 않는다', async () => {
    const onCwdChange = vi.fn()
    renderPanel(makeClient(), two, [], vi.fn(), { onCwdChange, draftCwd: '/tmp/gone' })
    await waitFor(() => expect(onCwdChange).toHaveBeenLastCalledWith(''))
  })
})

describe('RunPanel — 이슈를 따라가는 새 대화의 작업 디렉토리 (docs/sdlc/issue-flow/ FR-1·2·4)', () => {
  const two: Repo[] = [
    ...repos,
    { id: 'r2', workspaceId: 'w1', name: 'web', path: '/tmp/web', description: null, sortOrder: 1, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 }
  ]
  const WEB_ISSUE = { id: 'i1', title: '웹 버그', repoIds: ['r2'] }
  const WEB_CHIP: ContextChip = { type: 'issue', id: 'i1', label: '웹 버그', repoIds: ['r2'] }
  const pill = () => screen.getByLabelText('작업 디렉토리')

  it('첫 repo가 아니라 이슈의 repo에서 돈다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' } as Run)
    renderPanel(makeClient({ start }), two, [], vi.fn(), { pendingIssue: WEB_ISSUE })

    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '고쳐줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(start.mock.calls[0]![0].cwd).toBe('/tmp/web')
  })

  it('사이드바에서 다른 repo를 골라도 이슈의 repo가 남는다', async () => {
    const client = makeClient()
    const opts = { pendingIssue: WEB_ISSUE }
    const { rerender } = render(panel(client, two, [], vi.fn(), 'w1', opts))
    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))

    rerender(panel(client, two, [], vi.fn(), 'w1', { ...opts, selectedRepoId: 'r1' }))
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(pill()).toHaveValue('/tmp/web')
  })

  it('알약으로 고르면 그것이 이기고, 안내의 버튼으로 이슈의 repo에 돌아온다', async () => {
    renderPanel(makeClient(), two, [], vi.fn(), { pendingIssue: WEB_ISSUE })
    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))

    await userEvent.selectOptions(pill(), '/tmp/api')
    expect(pill()).toHaveValue('/tmp/api')
    expect(screen.getByRole('status')).toHaveTextContent('이 대화의 이슈는 web에 있습니다. 작업 디렉토리는 api입니다.')

    await userEvent.click(screen.getByRole('button', { name: 'web에서 시작' }))
    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('다른 이슈에서 대화 시작을 누르면 고른 값을 잊는다', async () => {
    const client = makeClient()
    const { rerender } = render(panel(client, two, [], vi.fn(), 'w1', { pendingIssue: WEB_ISSUE }))
    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))
    await userEvent.selectOptions(pill(), '/tmp/api')

    rerender(panel(client, two, [], vi.fn(), 'w1', { pendingIssue: { id: 'i2', title: '다른 웹 버그', repoIds: ['r2'] } }))
    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))
  })

  it('보내면 고른 값을 잊는다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' } as Run)
    renderPanel(makeClient({ start }), two, [], vi.fn(), { pendingIssue: WEB_ISSUE })
    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))
    await userEvent.selectOptions(pill(), '/tmp/api')

    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '고쳐줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(start.mock.calls[0]![0].cwd).toBe('/tmp/api')
    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))
  })

  it('이슈 하나를 담으면 그 이슈의 repo로 옮겨 가고 첫 턴도 거기서 돈다', async () => {
    const start = vi.fn().mockResolvedValue({ id: 'run-1' } as Run)
    const client = makeClient({ start })
    const { rerender } = render(panel(client, two, [], vi.fn(), 'w1'))
    await waitFor(() => expect(pill()).toHaveValue('/tmp/api'))

    rerender(panel(client, two, [WEB_CHIP], vi.fn(), 'w1'))
    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))

    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '고쳐줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await waitFor(() => expect(start).toHaveBeenCalled())
    expect(start.mock.calls[0]![0].cwd).toBe('/tmp/web')
  })

  it('담은 이슈의 repo가 사이드바를 이긴다', async () => {
    renderPanel(makeClient(), two, [WEB_CHIP], vi.fn(), { selectedRepoId: 'r1' })
    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))
  })

  it('이슈를 둘 담으면 따라가지 않는다', async () => {
    const other: ContextChip = { ...WEB_CHIP, id: 'i2', label: '다른 웹 버그' }
    renderPanel(makeClient(), two, [WEB_CHIP, other], vi.fn(), { selectedRepoId: 'r1' })
    await waitFor(() => expect(pill()).toHaveValue('/tmp/api'))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('알약으로 고른 값은 이슈를 담아도 남고, 안내가 담은 이슈를 말한다', async () => {
    const client = makeClient()
    const { rerender } = render(panel(client, two, [], vi.fn(), 'w1'))
    await waitFor(() => expect(pill()).toHaveValue('/tmp/api'))
    await userEvent.selectOptions(pill(), '/tmp/api')

    rerender(panel(client, two, [WEB_CHIP], vi.fn(), 'w1'))
    expect(await screen.findByRole('status')).toHaveTextContent('담은 이슈는 web에 있습니다. 작업 디렉토리는 api입니다.')
    expect(pill()).toHaveValue('/tmp/api')

    await userEvent.click(screen.getByRole('button', { name: 'web에서 시작' }))
    await waitFor(() => expect(pill()).toHaveValue('/tmp/web'))
  })

  it('할당 예정 이슈가 있으면 담은 이슈를 보지 않는다', async () => {
    renderPanel(makeClient(), two, [WEB_CHIP], vi.fn(), { pendingIssue: { id: 'i9', title: 'repo 없는 이슈', repoIds: [] } })
    await waitFor(() => expect(pill()).toHaveValue('/tmp/api'))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('이어 가는 대화에서는 담은 이슈가 안내를 세우지 않는다', async () => {
    const conversation = groupConversations([makeRun({ id: 'a1' })])[0]!
    renderPanel(makeClient(), two, [WEB_CHIP], vi.fn(), { conversation })
    expect(await screen.findByRole('textbox', { name: '지시' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'web에서 시작' })).toBeNull()
  })

  it('"다시 실행"이 정한 경로에서는 담은 이슈가 안내를 세우지 않는다 — 경로를 바꿀 수 없다', async () => {
    renderPanel(makeClient(), two, [WEB_CHIP], vi.fn(), { draftCwd: '/tmp/api' })
    await waitFor(() => expect(pill()).toHaveValue('/tmp/api'))
    expect(screen.queryByRole('button', { name: 'web에서 시작' })).toBeNull()
  })

  it('이슈의 repo가 둘이면 고르지 않고 후보마다 버튼을 세운다 — 전송은 막지 않는다', async () => {
    const docs: Repo = { ...two[1]!, id: 'r3', name: 'docs', path: '/tmp/docs' }
    renderPanel(makeClient(), [...two, docs], [], vi.fn(), { pendingIssue: { id: 'i1', title: '문서', repoIds: ['r2', 'r3'] } })

    await waitFor(() => expect(pill()).toHaveValue('/tmp/api'))
    expect(screen.getByRole('button', { name: 'web에서 시작' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'docs에서 시작' })).toBeInTheDocument()
    await userEvent.type(screen.getByPlaceholderText(/무엇을 시킬지/), '고쳐줘')
    expect(screen.getByRole('button', { name: '실행' })).toBeEnabled()
  })
})

describe('RunPanel — WSL repo에서는 OpenCode를 고를 수 없다 (docs/sdlc/wsl-support/ FR-7)', () => {
  const WSL_PATH = '\\\\wsl$\\Ubuntu\\home\\me\\api'
  const mixed: Repo[] = [
    ...repos,
    { id: 'r-wsl', workspaceId: 'w1', name: 'wsl', path: WSL_PATH, description: null, sortOrder: 1, agentEnv: 'wsl', setupCommand: null, worktreePaths: [], createdAt: 0 }
  ]

  it('작업 디렉토리가 WSL repo면 OpenCode 옵션이 비활성이고 이유가 title이다', async () => {
    renderPanel(makeClient(), mixed)
    await waitFor(() => expect(screen.getByLabelText('작업 디렉토리')).toHaveValue('/tmp/api'))
    const picker = await openModelPicker()
    const tab = () => within(picker).getByRole('tab', { name: 'OpenCode' })
    expect(tab()).toHaveAttribute('aria-disabled', 'false')
    await closeModelPicker()
    await userEvent.selectOptions(screen.getByLabelText('작업 디렉토리'), WSL_PATH)
    const reopened = await openModelPicker()
    const blocked = within(reopened).getByRole('tab', { name: 'OpenCode' })
    expect(blocked).toHaveAttribute('aria-disabled', 'true')
    expect(blocked).toHaveAttribute('title', expect.stringContaining('WSL repo'))
    // 눌러도 바뀌지 않는다
    await userEvent.click(blocked)
    expect(modelPill()).toHaveAttribute('data-agent', 'claude-code')
  })

  it('OpenCode를 고른 채 WSL repo로 옮기면 Claude Code로 떨어진다 — 저장하지 않는다', async () => {
    renderPanel(makeClient(), mixed, [], vi.fn(), {}, [makeWorkspace('edit', 'opencode')])
    await waitFor(() => expect(modelPill()).toHaveAttribute('data-agent', 'opencode'))
    await userEvent.selectOptions(screen.getByLabelText('작업 디렉토리'), WSL_PATH)
    await waitFor(() => expect(modelPill()).toHaveAttribute('data-agent', 'claude-code'))
    await userEvent.selectOptions(screen.getByLabelText('작업 디렉토리'), '/tmp/api')
    // 돌아와도 되살리지 않는다 — 사용자가 고른 값이 아니라 떨어진 값이다
    expect(modelPill()).toHaveAttribute('data-agent', 'claude-code')
  })
})

describe('홈 대화의 입력부 (docs/sdlc/home-conversation/ FR-5·FR-6·FR-12)', () => {
  it('repo가 없어도 홈 폴더 · 읽기 전용으로 보내고, repo 등록 안내와 작업 디렉토리 알약이 없다', async () => {
    const start = vi.fn(async () => ({ id: 'r1' }) as Run)
    render(
      <ClientProvider client={makeClient({ start })}>
        <DraftProvider store={createDraftStore()}>
          <RunPanel homeCwd="/data/home-conversation" workspaceId="w1" workspaces={[makeWorkspace('edit')]} repos={[]} reposError={null}
            chips={[]} onRemoveChip={vi.fn()} onStarted={vi.fn()}
            conversation={null} draftPrompt="" draftCwd={null} selectedRepoId={null} pendingIssue={null} reserved={false}
            running={null} reservation={null} waitingFirst={false} onCancel={vi.fn()}
            inputRef={createRef<HTMLTextAreaElement>()} onCwdChange={vi.fn()} />
        </DraftProvider>
      </ClientProvider>
    )
    expect(screen.queryByText('작업 디렉토리로 쓸 repo를 먼저 등록하세요')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('작업 디렉토리')).not.toBeInTheDocument()
    // workspace 기본값이 편집 허용이어도 잠긴 알약은 읽기 전용이다
    expect(screen.getByRole('textbox', { name: '권한' })).toHaveValue('읽기 전용')
    await userEvent.type(screen.getByRole('textbox', { name: '지시' }), '정리해줘')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/data/home-conversation', permission: 'read_only' }))
  })
})
