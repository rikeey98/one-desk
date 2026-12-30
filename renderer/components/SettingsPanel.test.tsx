import { describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from '../client/ClientProvider'
import { SettingsPanel } from './SettingsPanel'
import type { OneDeskClient } from '@shared/client'
import { fakeDelegations, makePolicy } from './delegation.testkit'
import type {
  AgentPaths, AgentProbes,
  AgentStatuses, AppInfo, DelegationModel, GlobalRoots, McpStatus, QueueSnapshot, Repo, UpdateRepoInput,
  UpdateWorkspaceDefaultsInput, UpdateWorkspacePathsInput, Workspace, WslDistros
} from '@shared/models'

const AGENTS_OK: AgentStatuses = {
  'claude-code': { ok: true, executable: '/usr/local/bin/claude' },
  opencode: { ok: true, executable: '/usr/local/bin/opencode' }
}

const DEFAULTS: GlobalRoots = {
  claude: ['/home/me/.claude/skills', '/home/me/.claude/agents'],
  opencode: ['/home/me/.config/opencode/agent']
}

function makeWorkspace(over: Partial<Workspace> = {}): Workspace {
  return {
    id: 'w1', name: 'ws1', description: null, defaultAgentKind: 'claude-code',
    defaultModelClaude: null, defaultModelOpencode: null, defaultEffortClaude: null, defaultVariantOpencode: null, defaultPermission: 'edit',
    claudePath: null, opencodePath: null, kind: 'normal', createdAt: 0, updatedAt: 0, ...over
  }
}

function makeRepo(over: Partial<Repo> = {}): Repo {
  return {
    id: 'r1', workspaceId: 'w1', name: 'api', path: '/tmp/api', description: null,
    sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0, ...over
  }
}

const INFO: AppInfo = {
  version: '0.9.1', dataDir: 'C:\data', dbFile: 'C:\data\one-desk.db', logDir: 'C:\data\logs', liveAgentProcesses: 0
}

const WSL_OK: WslDistros = { supported: true, distros: ['Ubuntu', 'Debian'], defaultDistro: 'Ubuntu', reason: null }
const WSL_NONE: WslDistros = { supported: false, distros: [], defaultDistro: null, reason: 'WSL은 Windows에서만 쓸 수 있습니다' }

function makeClient(
  over: Record<string, unknown> = {},
  workspacesOver: Record<string, unknown> = {},
  reposOver: Record<string, unknown> = {},
  appOver: Record<string, unknown> = {},
  wslOver: Record<string, unknown> = {},
  delegationsOver: Partial<OneDeskClient['delegations']> = {}
): OneDeskClient {
  return {
    app: {
      info: vi.fn(async () => INFO),
      reveal: vi.fn(async () => {}),
      ...appOver
    },
    repos: {
      // 실제 core처럼 넘어온 값으로 갱신된 행을 돌려준다.
      update: vi.fn(async (input: UpdateRepoInput) => makeRepo({
        id: input.id,
        name: input.name ?? 'api',
        path: input.path ?? '/tmp/api',
        description: input.description ?? null
      })),
      ...reposOver
    },
    settings: {
      globalRoots: vi.fn().mockResolvedValue(DEFAULTS),
      setGlobalRoots: vi.fn().mockResolvedValue(DEFAULTS),
      agentPaths: vi.fn(async () => ({ claude: null, opencode: null })),
      // 실제 저장소처럼 다듬고 빈 칸을 null로 돌려준다.
      setAgentPaths: vi.fn(async (p: AgentPaths) => ({
        claude: (p.claude ?? '').trim() || null, opencode: (p.opencode ?? '').trim() || null
      })),
      // 실제 core처럼 비면 기본값(resolved)을 돌려준다
      terminalShell: vi.fn(async () => ({ path: null, resolved: '/opt/pwsh/pwsh' })),
      setTerminalShell: vi.fn(async (p: string | null) => {
        const path = (p ?? '').trim() || null
        return { path, resolved: path ?? '/opt/pwsh/pwsh' }
      }),
      summaryModel: vi.fn(async () => 'haiku'),
      setSummaryModel: vi.fn(async (model: string) => model.trim() || 'haiku'),
      // 맡긴 이슈의 자동 모델 (delegated-issues FR-32) — 기본은 정하지 않은 상태
      homeModel: vi.fn(async () => ({ saved: null, effective: null })),
      setHomeModel: vi.fn(async (m: DelegationModel | null) => ({ saved: m, effective: m })),
      delegationModel: vi.fn(async () => null),
      setDelegationModel: vi.fn(async (m: DelegationModel | null) => m),
      sessionIdleMinutes: vi.fn(async () => 10),
      setSessionIdleMinutes: vi.fn(async (n: number) => n),
      // WSL (docs/sdlc/wsl-support/) — 실제 저장소처럼 다듬고, 비우면 null·기본값
      wslClaudePath: vi.fn(async () => null),
      setWslClaudePath: vi.fn(async (p: string | null) => (p ?? '').trim() || null),
      wslGlobalRoots: vi.fn(async () => ['~/.claude/skills']),
      setWslGlobalRoots: vi.fn(async (roots: string[]) => roots.length > 0 ? roots : ['~/.claude/skills']),
      ...over
    },
    wsl: {
      listDistros: vi.fn(async () => WSL_OK),
      ...wslOver
    },
    delegations: fakeDelegations(delegationsOver),
    workspaces: {
      list: vi.fn().mockResolvedValue([]),
      // 실제 저장소처럼 빈 칸을 null로 돌려준다 — 그래야 "돌려받은 값으로 다시
      // 채운다"가 고정된다.
      updateDefaults: vi.fn(async (input: UpdateWorkspaceDefaultsInput) => makeWorkspace({
        defaultAgentKind: input.defaultAgentKind,
        defaultModelClaude: (input.defaultModelClaude ?? '').trim() || null,
        defaultModelOpencode: (input.defaultModelOpencode ?? '').trim() || null,
        defaultEffortClaude: (input.defaultEffortClaude ?? '').trim() || null,
        defaultVariantOpencode: (input.defaultVariantOpencode ?? '').trim() || null,
        defaultPermission: input.defaultPermission
      })),
      updatePaths: vi.fn(async (input: UpdateWorkspacePathsInput) => makeWorkspace({
        claudePath: (input.claudePath ?? '').trim() || null,
        opencodePath: (input.opencodePath ?? '').trim() || null
      })),
      checkAgents: vi.fn(async () => AGENTS_OK),
      probeAgents: vi.fn(async () => PROBES_OK),
      ...workspacesOver
    }
  } as unknown as OneDeskClient
}

/** 느린 칸의 기본 스텁 — 둘 다 로그인돼 있고 모델까지 확인된 상태 */
const PROBES_OK: AgentProbes = {
  'claude-code': {
    auth: { state: 'ok', method: 'claude.ai', plan: 'max' },
    model: { state: 'resolved', model: 'claude-opus-5[1m]' },
    version: '2.1.278',
    models: [],
    note: null
  },
  opencode: {
    auth: { state: 'ok', method: null, plan: null },
    model: { state: 'skipped', reason: 'OpenCode는 실제로 쓰인 모델을 알려주지 않습니다.' },
    version: null,
    models: ['openrouter/anthropic/claude-sonnet-4.5'],
    note: null
  }
}

function renderPanel(
  client: OneDeskClient,
  opts: {
    workspaces?: Workspace[]; workspaceId?: string | null; onWorkspaceSaved?: () => void
    queue?: QueueSnapshot | null; onChangeLimit?: (n: number) => Promise<void>
    repos?: Repo[]; refreshRepos?: () => Promise<void>
    mcpStatus?: McpStatus
    startInApp?: boolean
  } = {}
) {
  render(
    <ClientProvider client={client}>
      <SettingsPanel
        workspaces={opts.workspaces ?? [makeWorkspace()]}
        workspaceId={opts.workspaceId === undefined ? 'w1' : opts.workspaceId}
        onSelectWorkspace={vi.fn()}
        onWorkspaceSaved={opts.onWorkspaceSaved ?? vi.fn()}
        queue={opts.queue === undefined ? { running: 1, limit: 3, waiting: 0 } : opts.queue}
        onChangeLimit={opts.onChangeLimit ?? vi.fn(async () => {})}
        repos={opts.repos ?? [makeRepo()]}
        refreshRepos={opts.refreshRepos ?? vi.fn(async () => {})}
        mcpStatus={opts.mcpStatus ?? { state: 'listening', port: 53021 }}
      />
    </ClientProvider>
  )
  if (!opts.startInApp) fireEvent.click(screen.getByRole('tab', { name: '실행' }))
  return client
}

describe('SettingsPanel', () => {
  it('저장된 경로를 줄바꿈으로 보여준다', async () => {
    renderPanel(makeClient())
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    await waitFor(() => {
      expect(screen.getByLabelText('Claude Code 글로벌 경로'))
        .toHaveValue('/home/me/.claude/skills\n/home/me/.claude/agents')
    })
    expect(screen.getByLabelText('OpenCode 글로벌 경로'))
      .toHaveValue('/home/me/.config/opencode/agent')
  })

  it('고쳐서 저장하면 줄 단위로 나눠 보낸다', async () => {
    const setGlobalRoots = vi.fn().mockResolvedValue(DEFAULTS)
    renderPanel(makeClient({ setGlobalRoots }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    const box = await screen.findByLabelText('Claude Code 글로벌 경로')

    await userEvent.clear(box)
    await userEvent.type(box, '/a{Enter}/b')
    await userEvent.click(screen.getByRole('button', { name: '저장' }))

    expect(setGlobalRoots).toHaveBeenCalledWith({
      claude: ['/a', '/b'],
      opencode: ['/home/me/.config/opencode/agent']
    })
  })

  it('저장에 실패하면 알리고 입력을 지우지 않는다', async () => {
    // 자동 저장이 아니라 사용자가 결과를 보는 자리다. 조용히 넘기지 않는다.
    const setGlobalRoots = vi.fn().mockRejectedValue(new Error('디스크가 가득 찼습니다'))
    renderPanel(makeClient({ setGlobalRoots }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    const box = await screen.findByLabelText('Claude Code 글로벌 경로')

    await userEvent.clear(box)
    await userEvent.type(box, '/a')
    await userEvent.click(screen.getByRole('button', { name: '저장' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('디스크가 가득 찼습니다')
    expect(box).toHaveValue('/a')
  })

  it('저장하면 돌아온 값으로 다시 채운다', async () => {
    // core가 빈 목록을 기본값으로 되돌리므로, 화면이 그 결과를 반영해야 한다.
    const setGlobalRoots = vi.fn().mockResolvedValue({ claude: ['/정리됨'], opencode: [] })
    renderPanel(makeClient({ setGlobalRoots }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    const box = await screen.findByLabelText('Claude Code 글로벌 경로')

    await userEvent.clear(box)
    await userEvent.click(screen.getByRole('button', { name: '저장' }))

    await waitFor(() => expect(box).toHaveValue('/정리됨'))
  })

  it('조회에 실패하면 알린다', async () => {
    renderPanel(makeClient({ globalRoots: vi.fn().mockRejectedValue(new Error('못 읽음')) }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('못 읽음')
  })
})

describe('SettingsPanel — 실행 기본값', () => {
  it('고른 workspace의 기본값을 보여준다', async () => {
    renderPanel(makeClient(), {
      workspaces: [makeWorkspace({
        defaultAgentKind: 'opencode',
        defaultModelClaude: 'sonnet',
        defaultModelOpencode: 'openai/gpt-5'
      })]
    })

    expect(await screen.findByLabelText('기본 agent')).toHaveValue('opencode')
    expect(screen.getByLabelText('Claude Code 기본 모델')).toHaveValue('sonnet')
    expect(screen.getByLabelText('OpenCode 기본 모델')).toHaveValue('openai/gpt-5')
  })

  it('null 기본 모델은 빈 칸으로 보여준다', async () => {
    // 빈 칸이 "CLI 자신의 기본값에 맡긴다"이다. 저장할 때 다시 null이 된다.
    renderPanel(makeClient())
    expect(await screen.findByLabelText('Claude Code 기본 모델')).toHaveValue('')
  })

  it('고쳐서 저장하면 전부 한 번에 보낸다', async () => {
    // 부분 갱신이 아니다 — 무엇이 덮이는지 흐려지지 않게 값을 전부 보낸다.
    // 빈 칸은 ''로 나가고 저장소가 null로 바꾼다("CLI 자신의 기본값").
    const updateDefaults = vi.fn(async () => makeWorkspace())
    renderPanel(makeClient({}, { updateDefaults }))

    await userEvent.selectOptions(await screen.findByLabelText('기본 agent'), 'opencode')
    await userEvent.type(screen.getByLabelText('Claude Code 기본 모델'), 'sonnet')
    await userEvent.type(screen.getByLabelText('OpenCode 기본 모델'), 'openai/gpt-5')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))

    expect(updateDefaults).toHaveBeenCalledWith({
      id: 'w1',
      defaultAgentKind: 'opencode',
      defaultModelClaude: 'sonnet',
      defaultModelOpencode: 'openai/gpt-5',
      defaultEffortClaude: '',
      defaultVariantOpencode: '',
      defaultPermission: 'edit'
    })
  })

  it('effort와 variant를 서로 다른 칸으로 보낸다', async () => {
    // 한 칸에 담으면 agent를 바꾼 순간 claude의 high가 opencode의 --variant로
    // 넘어간다 — 두 값이 가리키는 것이 다르다(설계 §199와 같은 이유).
    const updateDefaults = vi.fn(async () => makeWorkspace())
    renderPanel(makeClient({}, { updateDefaults }))

    await userEvent.selectOptions(
      await screen.findByLabelText('Claude Code 기본 effort'), 'high'
    )
    await userEvent.type(screen.getByLabelText('OpenCode 기본 variant'), 'minimal')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))

    expect(updateDefaults).toHaveBeenCalledWith(expect.objectContaining({
      defaultEffortClaude: 'high',
      defaultVariantOpencode: 'minimal'
    }))
  })

  it('effort 드롭다운의 첫 항목이 기본값(빈 값)이다', async () => {
    // 빈 항목이 없으면 한 번 고른 뒤에는 "CLI 자신의 기본값"으로 못 돌아간다.
    renderPanel(makeClient())
    const select = await screen.findByLabelText('Claude Code 기본 effort')
    expect((select as HTMLSelectElement).value).toBe('')
    expect(screen.getByRole('option', { name: 'effort 기본값' })).toBeInTheDocument()
  })

  it('표에 없는 effort 값이 저장돼 있어도 잃지 않는다', async () => {
    // select에 없는 값을 주면 브라우저가 ''로 정규화해 문제가 화면에서 사라진다.
    // CLI도 값을 검증하지 않으므로(`--effort bogus`도 통과) 이런 행이 있을 수 있다.
    renderPanel(makeClient(), {
      workspaces: [makeWorkspace({ defaultEffortClaude: 'ultra' })]
    })
    const select = await screen.findByLabelText('Claude Code 기본 effort')
    expect((select as HTMLSelectElement).value).toBe('ultra')
  })

  it('저장하면 돌아온 값으로 다시 채운다', async () => {
    // core가 공백을 다듬고 빈 칸을 null로 돌리므로 결과가 입력과 다를 수 있다.
    renderPanel(makeClient())
    const box = await screen.findByLabelText('Claude Code 기본 모델')

    await userEvent.type(box, '  sonnet  ')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))

    await waitFor(() => expect(box).toHaveValue('sonnet'))
  })

  it('느린 칸을 기다리지 않고 실행 파일 줄을 먼저 그린다 (FR-7)', async () => {
    // 합쳐 기다리면 workspace를 고를 때마다 이 블록이 통째로 1초씩 비어 있다.
    let releaseProbe: (probes: AgentProbes) => void = () => {}
    const probeAgents = vi.fn(() => new Promise<AgentProbes>((r) => { releaseProbe = r }))
    renderPanel(makeClient({}, { probeAgents }))

    // 느린 칸이 아직 안 왔는데도 빠른 칸은 이미 보인다.
    const status = await screen.findByLabelText('CLI 상태')
    await waitFor(() => expect(status).toHaveTextContent('/usr/local/bin/claude'))
    expect(status).not.toHaveTextContent('claude-opus-5[1m]')

    releaseProbe(PROBES_OK)

    await waitFor(() => expect(status).toHaveTextContent('claude-opus-5[1m]'))
  })

  it('로그인 안 된 agent를 초록으로 두지 않는다', async () => {
    // **이 작업이 고치려던 증상이다.** 실행 파일은 있는데 자격 증명이 없어
    // 아무것도 못 도는 상태가 지금은 초록으로 지나간다.
    const probeAgents = vi.fn(async (): Promise<AgentProbes> => ({
      ...PROBES_OK,
      opencode: {
        auth: { state: 'none', hint: '`opencode auth login`으로 provider에 로그인하세요.' },
        model: { state: 'skipped', reason: 'OpenCode는 실제로 쓰인 모델을 알려주지 않습니다.' },
        version: null,
        models: [],
        note: null
      }
    }))
    renderPanel(makeClient({}, { probeAgents }))

    const status = await screen.findByLabelText('CLI 상태')
    await waitFor(() => expect(status).toHaveTextContent('opencode auth login'))
    const row = within(status).getAllByRole('listitem').find((li) => li.textContent?.includes('OpenCode'))!
    expect(row.className).not.toContain('settings-status-ok')
  })

  it('다시 확인은 캐시를 버리고 두 칸을 함께 다시 읽는다', async () => {
    // 버리지 않으면 로그인을 마치고 눌러도 옛 답이 그대로 온다.
    const checkAgents = vi.fn(async () => AGENTS_OK)
    const probeAgents = vi.fn(async () => PROBES_OK)
    renderPanel(makeClient({}, { checkAgents, probeAgents }))
    await screen.findByLabelText('CLI 상태')
    await waitFor(() => expect(probeAgents).toHaveBeenCalledTimes(1))

    await userEvent.click(screen.getByRole('button', { name: '다시 확인' }))

    await waitFor(() => expect(checkAgents).toHaveBeenCalledTimes(2))
    expect(probeAgents).toHaveBeenLastCalledWith('w1', true)
  })

  it('느린 칸이 실패해도 빠른 칸은 남는다 (FR-6)', async () => {
    const probeAgents = vi.fn().mockRejectedValue(new Error('IPC 끊김'))
    renderPanel(makeClient({}, { probeAgents }))

    const status = await screen.findByLabelText('CLI 상태')
    await waitFor(() => expect(status).toHaveTextContent('/usr/local/bin/claude'))
  })

  it('저장이 끝나면 목록을 다시 읽으라고 알린다', async () => {
    // 이 호출이 빠지면 저장은 됐는데 실행 패널은 앱을 다시 켤 때까지 옛 값을 쓴다.
    const onWorkspaceSaved = vi.fn()
    renderPanel(makeClient(), { onWorkspaceSaved })

    await userEvent.type(await screen.findByLabelText('Claude Code 기본 모델'), 'opus')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))

    await waitFor(() => expect(onWorkspaceSaved).toHaveBeenCalled())
  })

  it('저장에 실패하면 알리고 입력을 지우지 않는다', async () => {
    const updateDefaults = vi.fn().mockRejectedValue(new Error('workspace를 찾을 수 없습니다'))
    renderPanel(makeClient({}, { updateDefaults }))
    const box = await screen.findByLabelText('Claude Code 기본 모델')

    await userEvent.type(box, 'opus')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('workspace를 찾을 수 없습니다')
    expect(box).toHaveValue('opus')
  })

  it('실패해도 onWorkspaceSaved를 부르지 않는다', async () => {
    const updateDefaults = vi.fn().mockRejectedValue(new Error('못 씀'))
    const onWorkspaceSaved = vi.fn()
    renderPanel(makeClient({}, { updateDefaults }), { onWorkspaceSaved })

    await userEvent.type(await screen.findByLabelText('Claude Code 기본 모델'), 'opus')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))

    await screen.findByRole('alert')
    expect(onWorkspaceSaved).not.toHaveBeenCalled()
  })

  it('workspace를 고르지 않았으면 안내만 남기고 칸을 열지 않는다', async () => {
    renderPanel(makeClient(), { workspaceId: null })

    expect(await screen.findByText(/위에서 워크스페이스를 선택하면/)).toBeInTheDocument()
    expect(screen.queryByLabelText('기본 agent')).toBeNull()
    expect(screen.queryByRole('button', { name: '기본값 저장' })).toBeNull()
  })

  it('고른 workspace가 바뀌면 칸을 그 workspace의 값으로 다시 채운다', async () => {
    // 앞 workspace의 값이 남아 있으면 저장 버튼 한 번에 엉뚱한 workspace로 넘어간다.
    const client = makeClient()
    const workspaces = [
      makeWorkspace({ id: 'w1', defaultModelClaude: 'sonnet' }),
      makeWorkspace({ id: 'w2', defaultModelClaude: 'opus', defaultAgentKind: 'opencode' })
    ]
    const { rerender } = render(
      <ClientProvider client={client}>
        <SettingsPanel workspaces={workspaces} workspaceId="w1" onSelectWorkspace={vi.fn()} onWorkspaceSaved={vi.fn()} queue={null} onChangeLimit={vi.fn(async () => {})} repos={[]} refreshRepos={vi.fn(async () => {})} mcpStatus={{ state: 'starting' }} />
      </ClientProvider>
    )
    await userEvent.click(screen.getByRole('tab', { name: '실행' }))
    await waitFor(() => expect(screen.getByLabelText('Claude Code 기본 모델')).toHaveValue('sonnet'))

    rerender(
      <ClientProvider client={client}>
        <SettingsPanel workspaces={workspaces} workspaceId="w2" onSelectWorkspace={vi.fn()} onWorkspaceSaved={vi.fn()} queue={null} onChangeLimit={vi.fn(async () => {})} repos={[]} refreshRepos={vi.fn(async () => {})} mcpStatus={{ state: 'starting' }} />
      </ClientProvider>
    )

    await waitFor(() => expect(screen.getByLabelText('Claude Code 기본 모델')).toHaveValue('opus'))
    expect(screen.getByLabelText('기본 agent')).toHaveValue('opencode')
  })

  it('실행 기본값을 저장해도 글로벌 경로는 건드리지 않는다', async () => {
    // 한 화면의 두 절은 범위가 다르다 — 위는 앱 전역, 아래는 workspace 하나다.
    const setGlobalRoots = vi.fn().mockResolvedValue(DEFAULTS)
    renderPanel(makeClient({ setGlobalRoots }))

    await userEvent.type(await screen.findByLabelText('Claude Code 기본 모델'), 'opus')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))

    await waitFor(() => expect(screen.getByLabelText('Claude Code 기본 모델')).toHaveValue('opus'))
    expect(setGlobalRoots).not.toHaveBeenCalled()
  })
})

describe('SettingsPanel — 기본 권한', () => {
  it('고른 workspace의 기본 권한을 보여준다', async () => {
    renderPanel(makeClient(), { workspaces: [makeWorkspace({ defaultPermission: 'read_only' })] })
    expect(await screen.findByLabelText('기본 권한')).toHaveValue('read_only')
  })

  it('낮추거나 같은 단계로 옮기는 것은 바로 저장한다', async () => {
    // 확인 절차는 전체 허용으로 **올릴 때**만이다 (설계 §403).
    const updateDefaults = vi.fn(async () => makeWorkspace())
    renderPanel(makeClient({}, { updateDefaults }), {
      workspaces: [makeWorkspace({ defaultPermission: 'edit' })]
    })

    await userEvent.selectOptions(await screen.findByLabelText('기본 권한'), 'read_only')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))

    await waitFor(() => expect(updateDefaults).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPermission: 'read_only' })))
  })

  it('전체 허용으로 올리면 경고하고 한 번 더 눌러야 저장한다', async () => {
    // 전체 설계 §403: workspace 기본값을 전체 허용으로 바꾸려면 별도 확인 절차를 거친다.
    const updateDefaults = vi.fn(async () => makeWorkspace({ defaultPermission: 'full' }))
    renderPanel(makeClient({}, { updateDefaults }), {
      workspaces: [makeWorkspace({ defaultPermission: 'edit' })]
    })

    await userEvent.selectOptions(await screen.findByLabelText('기본 권한'), 'full')
    expect(screen.getByText(/앞으로의 모든 새 실행/)).toBeInTheDocument()

    // 한 번 누르면 아직 저장되지 않는다.
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))
    expect(updateDefaults).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: /한 번 더/ }))
    await waitFor(() => expect(updateDefaults).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPermission: 'full' })))
  })

  it('이미 전체 허용이면 다시 묻지 않는다', async () => {
    // §403이 말하는 것은 "바꾸는" 순간이다. 무관한 저장마다 확인을 요구하면
    // 사람이 확인 자체를 읽지 않게 된다.
    const updateDefaults = vi.fn(async () => makeWorkspace({ defaultPermission: 'full' }))
    renderPanel(makeClient({}, { updateDefaults }), {
      workspaces: [makeWorkspace({ defaultPermission: 'full' })]
    })

    await waitFor(() => expect(screen.getByLabelText('기본 권한')).toHaveValue('full'))
    expect(screen.queryByText(/앞으로의 모든 새 실행/)).toBeNull()

    await userEvent.type(screen.getByLabelText('Claude Code 기본 모델'), 'opus')
    await userEvent.click(screen.getByRole('button', { name: '기본값 저장' }))

    await waitFor(() => expect(updateDefaults).toHaveBeenCalled())
  })

  it('전체 허용을 골랐다가 되돌리면 경고가 사라진다', async () => {
    renderPanel(makeClient(), { workspaces: [makeWorkspace({ defaultPermission: 'edit' })] })
    const box = await screen.findByLabelText('기본 권한')

    await userEvent.selectOptions(box, 'full')
    expect(screen.getByText(/앞으로의 모든 새 실행/)).toBeInTheDocument()

    await userEvent.selectOptions(box, 'edit')
    expect(screen.queryByText(/앞으로의 모든 새 실행/)).toBeNull()
  })
})

describe('SettingsPanel — CLI 기본 경로 (agent-path-default)', () => {
  it('앱 탭이 저장된 기본 경로를 보여준다', async () => {
    renderPanel(makeClient({ agentPaths: vi.fn(async () => ({ claude: null, opencode: '/npm/opencode.cmd' })) }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))

    expect(await screen.findByLabelText('OpenCode 기본 실행 파일')).toHaveValue('/npm/opencode.cmd')
    expect(screen.getByLabelText('Claude Code 기본 실행 파일')).toHaveValue('')
  })

  it('저장하면 둘을 함께 보내고, 고른 workspace의 CLI 상태를 다시 확인한다', async () => {
    // 예외를 두지 않은 workspace는 잡히는 실행 파일이 바뀐다 — 실행 탭의 상태가 낡으면 안 된다.
    const setAgentPaths = vi.fn(async (p: AgentPaths) => p)
    const checkAgents = vi.fn(async () => AGENTS_OK)
    renderPanel(makeClient({ setAgentPaths }, { checkAgents }))
    await waitFor(() => expect(checkAgents).toHaveBeenCalledTimes(1))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))

    await userEvent.type(await screen.findByLabelText('OpenCode 기본 실행 파일'), '/opt/opencode')
    await userEvent.click(screen.getByRole('button', { name: 'CLI 기본 경로 저장' }))

    expect(setAgentPaths).toHaveBeenCalledWith({ claude: '', opencode: '/opt/opencode' })
    await waitFor(() => expect(checkAgents).toHaveBeenCalledTimes(2))
  })

  it('저장이 실패하면 이유를 보이고 입력은 남긴다', async () => {
    const setAgentPaths = vi.fn().mockRejectedValue(new Error('저장 실패'))
    renderPanel(makeClient({ setAgentPaths }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))

    await userEvent.type(await screen.findByLabelText('OpenCode 기본 실행 파일'), '/opt/opencode')
    await userEvent.click(screen.getByRole('button', { name: 'CLI 기본 경로 저장' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('저장 실패')
    expect(screen.getByLabelText('OpenCode 기본 실행 파일')).toHaveValue('/opt/opencode')
  })

  it('실행 탭의 빈 칸은 지금 따르는 앱 기본값을 말한다', async () => {
    renderPanel(makeClient({ agentPaths: vi.fn(async () => ({ claude: null, opencode: '/opt/opencode' })) }))

    await waitFor(() => expect(screen.getByLabelText('OpenCode 실행 파일'))
      .toHaveAttribute('placeholder', '앱 기본값: /opt/opencode'))
    expect(screen.getByLabelText('Claude Code 실행 파일'))
      .toHaveAttribute('placeholder', '앱 기본값 따름 (PATH에서 찾기)')
    expect(screen.getByRole('heading', { name: 'CLI 경로 — 이 workspace만' })).toBeInTheDocument()
  })

  it('앱 탭에서 저장한 기본값이 실행 탭의 안내에 곧바로 보인다', async () => {
    renderPanel(makeClient())
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    await userEvent.type(await screen.findByLabelText('Claude Code 기본 실행 파일'), '/opt/claude')
    await userEvent.click(screen.getByRole('button', { name: 'CLI 기본 경로 저장' }))

    await userEvent.click(screen.getByRole('tab', { name: '실행' }))
    await waitFor(() => expect(screen.getByLabelText('Claude Code 실행 파일'))
      .toHaveAttribute('placeholder', '앱 기본값: /opt/claude'))
  })
})

describe('SettingsPanel — CLI 경로', () => {
  it('저장된 경로를 보여주고, 없으면 빈 칸이다', async () => {
    renderPanel(makeClient(), {
      workspaces: [makeWorkspace({ claudePath: '/opt/bin/claude', opencodePath: null })]
    })

    expect(await screen.findByLabelText('Claude Code 실행 파일')).toHaveValue('/opt/bin/claude')
    expect(screen.getByLabelText('OpenCode 실행 파일')).toHaveValue('')
  })

  it('고쳐서 저장하면 두 경로를 한 번에 보낸다', async () => {
    const updatePaths = vi.fn(async () => makeWorkspace())
    renderPanel(makeClient({}, { updatePaths }))

    await userEvent.type(await screen.findByLabelText('Claude Code 실행 파일'), '/opt/bin/claude')
    await userEvent.type(screen.getByLabelText('OpenCode 실행 파일'), '/opt/bin/opencode')
    await userEvent.click(screen.getByRole('button', { name: 'CLI 경로 저장' }))

    expect(updatePaths).toHaveBeenCalledWith({
      id: 'w1', claudePath: '/opt/bin/claude', opencodePath: '/opt/bin/opencode'
    })
  })

  it('경로를 저장해도 실행 기본값은 보내지 않는다', async () => {
    // 경로를 고치러 온 사람이 모델 기본값까지 덮으면 안 된다.
    const updateDefaults = vi.fn(async () => makeWorkspace())
    renderPanel(makeClient({}, { updateDefaults }))

    await userEvent.type(await screen.findByLabelText('Claude Code 실행 파일'), '/a')
    await userEvent.click(screen.getByRole('button', { name: 'CLI 경로 저장' }))

    await waitFor(() => expect(screen.getByLabelText('Claude Code 실행 파일')).toHaveValue('/a'))
    expect(updateDefaults).not.toHaveBeenCalled()
  })

  it('지금 무엇이 잡히는지 열자마자 보여준다', async () => {
    // 이 절에 오는 사람은 대개 실행이 "찾을 수 없습니다"로 막혀서 온 사람이다.
    renderPanel(makeClient())
    const status = await screen.findByLabelText('CLI 상태')
    expect(status).toHaveTextContent('/usr/local/bin/claude')
    expect(status).toHaveTextContent('/usr/local/bin/opencode')
  })

  it('찾지 못하면 그 이유를 그대로 보여준다', async () => {
    const checkAgents = vi.fn(async (): Promise<AgentStatuses> => ({
      'claude-code': { ok: false, reason: 'PATH에서 claude 실행 파일을 찾을 수 없습니다.' },
      opencode: { ok: true, executable: '/usr/local/bin/opencode' }
    }))
    renderPanel(makeClient({}, { checkAgents }))

    expect(await screen.findByLabelText('CLI 상태'))
      .toHaveTextContent('PATH에서 claude 실행 파일을 찾을 수 없습니다.')
  })

  it('저장하면 상태를 다시 읽는다', async () => {
    // 다시 읽지 않으면 방금 고친 경로가 맞는지 알 수 없어, 실행을 해봐야만 안다.
    const checkAgents = vi.fn(async () => AGENTS_OK)
    renderPanel(makeClient({}, { checkAgents }))
    await screen.findByLabelText('CLI 상태')
    expect(checkAgents).toHaveBeenCalledTimes(1)

    await userEvent.type(screen.getByLabelText('Claude Code 실행 파일'), '/a')
    await userEvent.click(screen.getByRole('button', { name: 'CLI 경로 저장' }))

    await waitFor(() => expect(checkAgents).toHaveBeenCalledTimes(2))
  })

  it('저장이 끝나면 목록을 다시 읽으라고 알린다', async () => {
    const onWorkspaceSaved = vi.fn()
    renderPanel(makeClient(), { onWorkspaceSaved })

    await userEvent.type(await screen.findByLabelText('Claude Code 실행 파일'), '/a')
    await userEvent.click(screen.getByRole('button', { name: 'CLI 경로 저장' }))

    await waitFor(() => expect(onWorkspaceSaved).toHaveBeenCalled())
  })

  it('저장에 실패하면 알리고 입력을 지우지 않는다', async () => {
    const updatePaths = vi.fn().mockRejectedValue(new Error('workspace를 찾을 수 없습니다'))
    renderPanel(makeClient({}, { updatePaths }))
    const box = await screen.findByLabelText('Claude Code 실행 파일')

    await userEvent.type(box, '/a')
    await userEvent.click(screen.getByRole('button', { name: 'CLI 경로 저장' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('workspace를 찾을 수 없습니다')
    expect(box).toHaveValue('/a')
  })

  it('상태 조회가 실패해도 화면이 남는다', async () => {
    const checkAgents = vi.fn().mockRejectedValue(new Error('못 읽음'))
    renderPanel(makeClient({}, { checkAgents }))

    expect(await screen.findByRole('alert')).toHaveTextContent('못 읽음')
    expect(screen.getByLabelText('Claude Code 실행 파일')).toBeInTheDocument()
  })

  it('workspace를 바꾸면 그 workspace의 경로와 상태를 다시 읽는다', async () => {
    const client = makeClient()
    const workspaces = [
      makeWorkspace({ id: 'w1', claudePath: '/a/claude' }),
      makeWorkspace({ id: 'w2', claudePath: '/b/claude' })
    ]
    const { rerender } = render(
      <ClientProvider client={client}>
        <SettingsPanel workspaces={workspaces} workspaceId="w1" onSelectWorkspace={vi.fn()} onWorkspaceSaved={vi.fn()} queue={null} onChangeLimit={vi.fn(async () => {})} repos={[]} refreshRepos={vi.fn(async () => {})} mcpStatus={{ state: 'starting' }} />
      </ClientProvider>
    )
    await userEvent.click(screen.getByRole('tab', { name: '실행' }))
    await waitFor(() => expect(screen.getByLabelText('Claude Code 실행 파일')).toHaveValue('/a/claude'))

    rerender(
      <ClientProvider client={client}>
        <SettingsPanel workspaces={workspaces} workspaceId="w2" onSelectWorkspace={vi.fn()} onWorkspaceSaved={vi.fn()} queue={null} onChangeLimit={vi.fn(async () => {})} repos={[]} refreshRepos={vi.fn(async () => {})} mcpStatus={{ state: 'starting' }} />
      </ClientProvider>
    )

    await waitFor(() => expect(screen.getByLabelText('Claude Code 실행 파일')).toHaveValue('/b/claude'))
    expect(client.workspaces.checkAgents).toHaveBeenCalledWith('w2')
  })

  it('workspace를 고르지 않았으면 CLI 경로 칸도 열지 않는다', async () => {
    renderPanel(makeClient(), { workspaceId: null })

    await screen.findByText(/위에서 워크스페이스를 선택하면/)
    expect(screen.queryByLabelText('Claude Code 실행 파일')).toBeNull()
    expect(screen.queryByRole('button', { name: 'CLI 경로 저장' })).toBeNull()
  })
})

describe('SettingsPanel — 탭', () => {
  it('CLI 테스트 탭이 있고 앱 탭이 먼저 열린다', async () => {
    renderPanel(makeClient(), { startInApp: true })
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['앱', '실행', 'repo', 'CLI 테스트', '연동 테스트', '정보'])
    expect(screen.getByRole('tab', { name: '앱' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByLabelText('Claude Code 글로벌 경로')).toBeInTheDocument()
    expect(screen.queryByLabelText('기본 agent')).toBeNull()
  })

  it('탭을 누르면 그 탭의 내용으로 바뀐다', async () => {
    renderPanel(makeClient())
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    expect(screen.getByRole('tab', { name: '앱' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByLabelText('Claude Code 글로벌 경로')).toBeInTheDocument()
    expect(screen.queryByLabelText('기본 agent')).toBeNull()
  })

  it('각 탭이 자기 범위를 밝힌다', async () => {
    // FR-2: 실행·repo는 workspace 하나, 앱은 장비 전체. 이 문장이 "어디서 바꾸는지
    // 모르겠다"(intent)에 대한 답이다.
    renderPanel(makeClient())
    expect(await screen.findByText(/이 workspace에만/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    expect(await screen.findByText(/이 장비 전체에/)).toBeInTheDocument()
  })

  it('탭을 옮겼다 돌아와도 고치던 입력이 그대로다', async () => {
    // FR-11이 지키는 약속은 "저장 버튼이 없다"가 아니라 이것이다 — 초안 state가
    // 탭이 아니라 SettingsPanel에 있어야 성립한다. state를 탭 컴포넌트로 내리면
    // 언마운트와 함께 사라져 이 테스트가 실패한다.
    renderPanel(makeClient())
    const model = await screen.findByLabelText('Claude Code 기본 모델')
    await userEvent.type(model, 'opus')
    expect(model).toHaveValue('opus')

    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    const box = await screen.findByLabelText('Claude Code 글로벌 경로')
    await userEvent.clear(box)
    await userEvent.type(box, '/임시')

    await userEvent.click(screen.getByRole('tab', { name: '실행' }))
    expect(await screen.findByLabelText('Claude Code 기본 모델')).toHaveValue('opus')

    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    expect(await screen.findByLabelText('Claude Code 글로벌 경로')).toHaveValue('/임시')
  })
})

describe('SettingsPanel — 동시 실행 상한', () => {
  // spec FR-7: 상한은 앱 탭과 도크 양쪽에 있다. 둘은 같은 스냅샷을 보므로 여기서
  // 바꾼 값이 곧 도크의 숫자다 — 이 컴포넌트가 자기 인스턴스를 만들면 그 약속이 깨진다.
  it('지금 상한을 보여준다', async () => {
    renderPanel(makeClient(), { queue: { running: 2, limit: 5, waiting: 1 } })
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    expect(await screen.findByLabelText('동시 실행 상한')).toHaveValue(5)
  })

  it('스냅샷이 아직 없으면 칸을 열지 않는다', async () => {
    renderPanel(makeClient(), { queue: null })
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    await screen.findByLabelText('Claude Code 글로벌 경로')
    expect(screen.queryByLabelText('동시 실행 상한')).toBeNull()
  })

  it('고쳐서 저장하면 새 상한을 보낸다', async () => {
    const onChangeLimit = vi.fn(async () => {})
    renderPanel(makeClient(), { onChangeLimit })
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    const box = await screen.findByLabelText('동시 실행 상한')
    await userEvent.clear(box)
    await userEvent.type(box, '4')
    await userEvent.click(screen.getByRole('button', { name: '상한 저장' }))
    expect(onChangeLimit).toHaveBeenCalledWith(4)
  })

  it('1 미만이나 정수가 아닌 값은 보내지 않고 알린다', async () => {
    const onChangeLimit = vi.fn(async () => {})
    renderPanel(makeClient(), { onChangeLimit })
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    const box = await screen.findByLabelText('동시 실행 상한')
    await userEvent.clear(box)
    await userEvent.type(box, '0')
    await userEvent.click(screen.getByRole('button', { name: '상한 저장' }))
    expect(onChangeLimit).not.toHaveBeenCalled()
    expect(await screen.findByRole('alert')).toHaveTextContent(/1 이상/)
  })

  it('저장에 실패하면 알리고 입력을 지우지 않는다', async () => {
    const onChangeLimit = vi.fn(async () => { throw new Error('상한은 1 이상이어야 합니다') })
    renderPanel(makeClient(), { onChangeLimit })
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    const box = await screen.findByLabelText('동시 실행 상한')
    await userEvent.clear(box)
    await userEvent.type(box, '9')
    await userEvent.click(screen.getByRole('button', { name: '상한 저장' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('상한은 1 이상이어야 합니다')
    expect(box).toHaveValue(9)
  })

  it('스냅샷이 바뀌면 칸이 따라온다 — 도크에서 바꾼 값이다', async () => {
    // 저장 성공은 event:queueUpdate로 돌아온다. 앱 탭은 그 push를 prop으로 받는다.
    const client = makeClient()
    const { rerender } = render(
      <ClientProvider client={client}>
        <SettingsPanel workspaces={[makeWorkspace()]} workspaceId="w1" onSelectWorkspace={vi.fn()} onWorkspaceSaved={vi.fn()}
          queue={{ running: 0, limit: 3, waiting: 0 }} onChangeLimit={vi.fn(async () => {})} repos={[]} refreshRepos={vi.fn(async () => {})} mcpStatus={{ state: 'starting' }} />
      </ClientProvider>
    )
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    expect(await screen.findByLabelText('동시 실행 상한')).toHaveValue(3)
    rerender(
      <ClientProvider client={client}>
        <SettingsPanel workspaces={[makeWorkspace()]} workspaceId="w1" onSelectWorkspace={vi.fn()} onWorkspaceSaved={vi.fn()}
          queue={{ running: 0, limit: 7, waiting: 0 }} onChangeLimit={vi.fn(async () => {})} repos={[]} refreshRepos={vi.fn(async () => {})} mcpStatus={{ state: 'starting' }} />
      </ClientProvider>
    )
    await waitFor(() => expect(screen.getByLabelText('동시 실행 상한')).toHaveValue(7))
  })
})

describe('SettingsPanel — repo 탭', () => {
  async function openRepoTab() {
    await userEvent.click(screen.getByRole('tab', { name: 'repo' }))
  }

  it('등록된 repo의 이름·경로·설명을 칸에 보여준다', async () => {
    renderPanel(makeClient(), { repos: [makeRepo({ description: '백엔드' })] })
    await openRepoTab()
    expect(await screen.findByLabelText('api 이름')).toHaveValue('api')
    expect(screen.getByLabelText('api 경로')).toHaveValue('/tmp/api')
    expect(screen.getByLabelText('api 설명')).toHaveValue('백엔드')
  })

  it('고쳐서 저장하면 다섯(실행 환경·준비 명령 포함)을 보내고 목록을 다시 읽는다', async () => {
    // spec FR-8. 저장 뒤 refreshRepos가 불려야 RepoStrip·실행 패널의 cwd 목록이 새 경로를 본다.
    const update = vi.fn(async (input: UpdateRepoInput) => makeRepo({ ...input } as Partial<Repo>))
    const refreshRepos = vi.fn(async () => {})
    renderPanel(makeClient({}, {}, { update }), { refreshRepos })
    await openRepoTab()
    const path = await screen.findByLabelText('api 경로')
    await userEvent.clear(path)
    await userEvent.type(path, '/srv/api')
    await userEvent.click(screen.getByRole('button', { name: 'api 저장' }))

    expect(update).toHaveBeenCalledWith({ id: 'r1', name: 'api', path: '/srv/api', description: null, agentEnv: 'host', setupCommand: null })
    await waitFor(() => expect(refreshRepos).toHaveBeenCalled())
  })

  it('경로를 바꾸는 중이면 옛 대화 경고를 보여준다', async () => {
    // spec 확인 필요 항목: 경로가 바뀌면 그 repo로 이어가던 옛 대화의 --resume이 다른
    // 디렉토리를 가리킨다. 저장 전에 알려야 한다.
    renderPanel(makeClient())
    await openRepoTab()
    const path = await screen.findByLabelText('api 경로')
    expect(screen.queryByText(/이어가던 대화/)).toBeNull()
    await userEvent.clear(path)
    await userEvent.type(path, '/srv/api')
    expect(screen.getByText(/이어가던 대화/)).toBeInTheDocument()
  })

  it('저장에 실패하면 이유를 보여주고 입력을 지우지 않는다', async () => {
    // FR-12. 존재하지 않는 경로는 core가 거부한다 — 그 문장이 그대로 칸 옆에 보인다.
    const update = vi.fn(async () => { throw new Error('존재하지 않는 경로입니다: /없음') })
    const refreshRepos = vi.fn(async () => {})
    renderPanel(makeClient({}, {}, { update }), { refreshRepos })
    await openRepoTab()
    const path = await screen.findByLabelText('api 경로')
    await userEvent.clear(path)
    await userEvent.type(path, '/없음')
    await userEvent.click(screen.getByRole('button', { name: 'api 저장' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('존재하지 않는 경로입니다: /없음')
    expect(path).toHaveValue('/없음')
    expect(refreshRepos).not.toHaveBeenCalled()
  })

  it('탭을 옮겼다 돌아와도 고치던 경로가 그대로다', async () => {
    renderPanel(makeClient())
    await openRepoTab()
    const path = await screen.findByLabelText('api 경로')
    await userEvent.clear(path)
    await userEvent.type(path, '/srv/api')
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    await openRepoTab()
    expect(await screen.findByLabelText('api 경로')).toHaveValue('/srv/api')
  })

  it('workspace를 고르지 않았으면 안내만 남긴다', async () => {
    renderPanel(makeClient(), { workspaceId: null, repos: [] })
    await openRepoTab()
    expect(await screen.findByText(/위에서 워크스페이스를 선택하면/)).toBeInTheDocument()
    expect(screen.queryByLabelText('api 경로')).toBeNull()
  })

  it('repo가 없으면 그렇다고 말한다', async () => {
    renderPanel(makeClient(), { repos: [] })
    await openRepoTab()
    expect(await screen.findByText(/등록된 repo가 없습니다/)).toBeInTheDocument()
  })
})

describe('SettingsPanel — repo 탭의 claude 실행 환경 (docs/sdlc/wsl-support/ FR-5·6)', () => {
  const WSL_PATH = '\\\\wsl$\\Ubuntu\\home\\me\\api'
  async function openRepoTab() {
    await userEvent.click(screen.getByRole('tab', { name: 'repo' }))
  }

  it('Windows · WSL 라디오가 있고 저장 payload에 agentEnv가 실린다', async () => {
    const update = vi.fn(async (input: UpdateRepoInput) => makeRepo({ ...input } as Partial<Repo>))
    renderPanel(makeClient({}, {}, { update }), { repos: [makeRepo({ path: WSL_PATH })] })
    await openRepoTab()
    const group = await screen.findByRole('radiogroup', { name: 'api claude 실행 환경' })
    expect(within(group).getByRole('radio', { name: 'Windows' })).toBeChecked()
    await userEvent.click(within(group).getByRole('radio', { name: 'WSL' }))
    await userEvent.click(screen.getByRole('button', { name: 'api 저장' }))
    expect(update).toHaveBeenCalledWith({ id: 'r1', name: 'api', path: WSL_PATH, description: null, agentEnv: 'wsl', setupCommand: null })
  })

  // 판정은 workspace를 고를 때만 돌았다 — 방금 WSL로 바꾼 repo의 WSL 줄이 1분 넘게 "확인 중"이었다(2026-10-12 실측)
  it('실행 환경을 바꿔 저장하면 CLI 상태를 다시 판정한다', async () => {
    const update = vi.fn(async (input: UpdateRepoInput) => makeRepo({ ...input } as Partial<Repo>))
    const checkAgents = vi.fn(async () => AGENTS_OK)
    const probeAgents = vi.fn(async () => PROBES_OK)
    renderPanel(makeClient({}, { checkAgents, probeAgents }, { update }), { repos: [makeRepo({ path: WSL_PATH })] })
    await waitFor(() => expect(probeAgents).toHaveBeenCalledTimes(1))
    expect(checkAgents).toHaveBeenCalledTimes(1)
    await openRepoTab()
    const group = await screen.findByRole('radiogroup', { name: 'api claude 실행 환경' })
    await userEvent.click(within(group).getByRole('radio', { name: 'WSL' }))
    await userEvent.click(screen.getByRole('button', { name: 'api 저장' }))
    await waitFor(() => expect(probeAgents).toHaveBeenCalledTimes(2))
    expect(checkAgents).toHaveBeenCalledTimes(2)
    expect(probeAgents).toHaveBeenLastCalledWith('w1', false)
  })

  // 첫 repo의 경로는 host 줄 모델 probe의 cwd이고, WSL repo의 경로는 배포판·cwd를 정한다
  it('경로만 바꿔 저장해도 CLI 상태를 다시 판정한다', async () => {
    const update = vi.fn(async (input: UpdateRepoInput) => makeRepo({ ...input } as Partial<Repo>))
    const checkAgents = vi.fn(async () => AGENTS_OK)
    const probeAgents = vi.fn(async () => PROBES_OK)
    renderPanel(makeClient({}, { checkAgents, probeAgents }, { update }), { repos: [makeRepo()] })
    await waitFor(() => expect(probeAgents).toHaveBeenCalledTimes(1))
    await openRepoTab()
    const path = await screen.findByLabelText('api 경로')
    await userEvent.clear(path)
    await userEvent.type(path, '/srv/api2')
    await userEvent.click(screen.getByRole('button', { name: 'api 저장' }))
    await waitFor(() => expect(probeAgents).toHaveBeenCalledTimes(2))
    expect(checkAgents).toHaveBeenCalledTimes(2)
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ path: '/srv/api2', agentEnv: 'host' }))
  })

  it('이름만 고쳐 저장하면 다시 판정하지 않는다 — CLI를 띄우는 조회다', async () => {
    const update = vi.fn(async (input: UpdateRepoInput) => makeRepo({ ...input } as Partial<Repo>))
    const probeAgents = vi.fn(async () => PROBES_OK)
    renderPanel(makeClient({}, { probeAgents }, { update }), { repos: [makeRepo({ path: WSL_PATH })] })
    await waitFor(() => expect(probeAgents).toHaveBeenCalledTimes(1))
    await openRepoTab()
    const name = await screen.findByLabelText('api 이름')
    await userEvent.type(name, '2')
    await userEvent.click(screen.getByRole('button', { name: 'api 저장' }))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(probeAgents).toHaveBeenCalledTimes(1)
  })

  it('WSL을 고르면 경로의 배포판과 Linux 경로를 보여주고, 모양이 아니면 거부 문구다', async () => {
    renderPanel(makeClient(), { repos: [makeRepo({ path: WSL_PATH })] })
    await openRepoTab()
    const group = await screen.findByRole('radiogroup', { name: 'api claude 실행 환경' })
    await userEvent.click(within(group).getByRole('radio', { name: 'WSL' }))
    expect(screen.getByText('배포판 Ubuntu · /home/me/api')).toBeInTheDocument()
    const path = screen.getByLabelText('api 경로')
    await userEvent.clear(path)
    await userEvent.type(path, 'C:\\work\\api')
    expect(screen.getByText(/WSL repo의 경로는/)).toBeInTheDocument()
    expect(screen.queryByText(/배포판 /)).toBeNull()
  })

  it('목록에 없는 배포판이면 경고하되 저장은 막지 않는다', async () => {
    const update = vi.fn(async (input: UpdateRepoInput) => makeRepo({ ...input } as Partial<Repo>))
    renderPanel(makeClient({}, {}, { update }), { repos: [makeRepo({ path: '\\\\wsl$\\Arch\\home\\me', agentEnv: 'wsl' })] })
    await openRepoTab()
    expect(await screen.findByText(/이 배포판이 wsl --list에 없습니다/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'api 저장' }))
    expect(update).toHaveBeenCalled()
  })

  it('host인데 경로가 WSL 폴더면 Windows의 claude가 돈다고 안내한다', async () => {
    renderPanel(makeClient(), { repos: [makeRepo({ path: WSL_PATH })] })
    await openRepoTab()
    expect(await screen.findByText(/WSL 폴더입니다/)).toBeInTheDocument()
  })

  it('Windows가 아니면 라디오를 그리지 않는다 (FR-4)', async () => {
    renderPanel(makeClient({}, {}, {}, {}, { listDistros: vi.fn(async () => WSL_NONE) }))
    await openRepoTab()
    await screen.findByLabelText('api 경로')
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })
})

describe('SettingsPanel — WSL 탭 (docs/sdlc/wsl-repo-setup/ FR-7~10)', () => {
  const WSL_PATH = '\\\\wsl$\\Ubuntu\\home\\me\\api'
  const WSL_STATUS: AgentStatuses = {
    ...AGENTS_OK, wsl: { ok: true, executable: '/home/me/.local/bin/claude', distro: 'Ubuntu' }
  }
  const WSL_PROBES: AgentProbes = {
    ...PROBES_OK,
    wsl: {
      auth: { state: 'ok', method: 'claude.ai', plan: 'max' },
      model: { state: 'resolved', model: 'claude-opus-5-5' },
      version: '2.1.299',
      models: [],
      note: null,
      distro: 'Ubuntu'
    }
  }
  async function openWslTab() {
    await userEvent.click(await screen.findByRole('tab', { name: 'WSL' }))
  }

  it('Windows에서는 WSL 탭이 CLI 테스트 앞에 있다', async () => {
    renderPanel(makeClient())
    await screen.findByRole('tab', { name: 'WSL' })
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['앱', '실행', 'repo', 'WSL', 'CLI 테스트', '연동 테스트', '정보'])
  })

  it('Windows가 아니면 WSL 탭이 없고, 앱 탭에도 WSL 칸이 없다 (FR-7·10)', async () => {
    const listDistros = vi.fn(async () => WSL_NONE)
    renderPanel(makeClient({}, {}, {}, {}, { listDistros }))
    await waitFor(() => expect(listDistros).toHaveBeenCalled())
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    await screen.findByLabelText('터미널 셸 실행 파일')
    expect(screen.queryByRole('tab', { name: 'WSL' })).toBeNull()
    expect(screen.queryByLabelText('WSL claude 경로')).toBeNull()
    expect(screen.queryByText(/WSL 탭/)).toBeNull()
  })

  it('WSL 두 칸은 앱 탭에서 WSL 탭으로 옮겼다 — 앱 탭의 안내가 WSL 탭을 가리킨다 (FR-10)', async () => {
    renderPanel(makeClient())
    await screen.findByRole('tab', { name: 'WSL' })
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    await screen.findByLabelText('터미널 셸 실행 파일')
    expect(screen.queryByLabelText('WSL claude 경로')).toBeNull()
    expect(screen.queryByLabelText('WSL 글로벌 skill 경로')).toBeNull()
    expect(screen.getByText(/WSL repo의 claude는 WSL 탭에서 정합니다/)).toBeInTheDocument()
    expect(screen.getByText(/WSL 안의 skill 경로는 WSL 탭에 있습니다/)).toBeInTheDocument()
  })

  it('배포판을 알약으로 보이고 기본 배포판에 표식을 단다 (FR-8의 1)', async () => {
    renderPanel(makeClient())
    await openWslTab()
    const list = await screen.findByRole('list', { name: 'WSL 배포판' })
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Ubuntu기본', 'Debian'])
  })

  it('배포판이 없으면 설치 명령을 가르치는 빈 상태다 (FR-8의 1)', async () => {
    renderPanel(makeClient({}, {}, {}, {}, {
      listDistros: vi.fn(async () => ({ supported: true, distros: [], defaultDistro: null, reason: null }))
    }))
    await openWslTab()
    expect(await screen.findByText('이 PC에 WSL 배포판이 없습니다')).toBeInTheDocument()
    expect(screen.getByText('wsl --install')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'WSL 배포판' })).toBeNull()
  })

  it('목록을 못 얻었으면 그 이유를 말한다', async () => {
    renderPanel(makeClient({}, {}, {}, {}, {
      listDistros: vi.fn(async () => ({ supported: true, distros: [], defaultDistro: null, reason: 'wsl.exe가 5000ms 안에 목록을 주지 않았습니다' }))
    }))
    await openWslTab()
    expect(await screen.findByText('배포판 목록을 얻지 못했습니다')).toBeInTheDocument()
    expect(screen.getByText(/5000ms 안에/)).toBeInTheDocument()
  })

  it('WSL repo가 있으면 실행 탭과 같은 데이터로 WSL claude 줄을 그린다 (FR-8의 2)', async () => {
    renderPanel(
      makeClient({}, { checkAgents: vi.fn(async () => WSL_STATUS), probeAgents: vi.fn(async () => WSL_PROBES) }),
      { repos: [makeRepo({ path: WSL_PATH, agentEnv: 'wsl' })] }
    )
    await openWslTab()
    const list = await screen.findByRole('list', { name: 'WSL claude 상태' })
    await waitFor(() => expect(list).toHaveTextContent('claude-opus-5-5'))
    expect(list).toHaveTextContent('Claude Code (WSL · Ubuntu)')
    expect(list).toHaveTextContent('/home/me/.local/bin/claude · v2.1.299')
    expect(list).toHaveTextContent('로그인됨 (claude.ai · max)')
    expect(within(list).getByRole('listitem')).toHaveClass('settings-status-ok')
  })

  it('WSL repo가 없으면 상태 줄 대신 다음 행동을 말한다 — WSL VM을 깨우지 않는다 (FR-8의 2, §5의 1)', async () => {
    renderPanel(makeClient())
    await openWslTab()
    expect(await screen.findByText(/ws1에 WSL repo가 없어 아직 확인하지 않았습니다/)).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'WSL claude 상태' })).toBeNull()
  })

  it('WSL claude 경로는 자기 저장 버튼으로 저장하고 돌려받은 값으로 채운다', async () => {
    const setWslClaudePath = vi.fn(async (p: string | null) => (p ?? '').trim() || null)
    renderPanel(makeClient({ setWslClaudePath }))
    await openWslTab()
    const field = await screen.findByLabelText('WSL claude 경로')
    await userEvent.type(field, '  /home/me/.local/bin/claude ')
    await userEvent.click(screen.getByRole('button', { name: 'WSL claude 경로 저장' }))
    expect(setWslClaudePath).toHaveBeenCalledWith('  /home/me/.local/bin/claude ')
    await waitFor(() => expect(field).toHaveValue('/home/me/.local/bin/claude'))
  })

  it('WSL 글로벌 skill 경로는 여러 줄이고 자기 저장 버튼으로 저장한다', async () => {
    const setWslGlobalRoots = vi.fn(async (roots: string[]) => roots)
    renderPanel(makeClient({ setWslGlobalRoots }))
    await openWslTab()
    const field = await screen.findByLabelText('WSL 글로벌 skill 경로')
    expect(field).toHaveValue('~/.claude/skills')
    await userEvent.clear(field)
    await userEvent.type(field, '/opt/skills{enter}~/.claude/skills')
    await userEvent.click(screen.getByRole('button', { name: 'WSL 글로벌 skill 경로 저장' }))
    expect(setWslGlobalRoots).toHaveBeenCalledWith(['/opt/skills', '~/.claude/skills'])
  })

  it('탭을 옮겼다 돌아와도 고치던 WSL 경로가 그대로다 (settings-screen FR-11)', async () => {
    renderPanel(makeClient())
    await openWslTab()
    const field = await screen.findByLabelText('WSL claude 경로')
    await userEvent.type(field, '/x')
    await userEvent.click(screen.getByRole('tab', { name: '실행' }))
    await openWslTab()
    expect(await screen.findByLabelText('WSL claude 경로')).toHaveValue('/x')
  })

  it('WSL repo 목록 — WSL claude 줄과, WSL 폴더인데 Windows claude인 줄을 가른다 (FR-8의 3)', async () => {
    renderPanel(makeClient(), {
      repos: [
        makeRepo({ id: 'r1', name: 'api', path: WSL_PATH, agentEnv: 'wsl' }),
        makeRepo({ id: 'r2', name: 'web', path: '/tmp/web' }),
        makeRepo({ id: 'r3', name: 'legacy', path: '\\\\wsl$\\Debian\\srv\\old' })
      ]
    })
    await openWslTab()
    const list = await screen.findByRole('list', { name: 'WSL repo' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('api')
    expect(rows[0]).toHaveTextContent('WSL claude')
    expect(rows[0]).toHaveTextContent('Ubuntu · /home/me/api')
    expect(rows[1]).toHaveTextContent('Windows claude')
    expect(rows[1]).toHaveTextContent('Debian · /srv/old')
    expect(rows[1]).toHaveTextContent(/Windows의 claude가 돕니다/)
    expect(screen.getByRole('heading', { name: 'WSL repo — ws1' })).toBeInTheDocument()
  })

  it('WSL repo가 없으면 등록 폼의 WSL 버튼을 가르친다 (FR-8의 3)', async () => {
    renderPanel(makeClient())
    await openWslTab()
    expect(await screen.findByText('이 workspace에는 WSL repo가 없습니다')).toBeInTheDocument()
  })

  it('workspace를 고르지 않았어도 장비 범위의 두 칸은 고칠 수 있다', async () => {
    renderPanel(makeClient(), { workspaceId: null })
    await openWslTab()
    expect(await screen.findByLabelText('WSL claude 경로')).toBeInTheDocument()
    expect(screen.getByLabelText('WSL 글로벌 skill 경로')).toBeInTheDocument()
    expect(screen.getByText(/워크스페이스를 선택하면 해당 WSL repo가 보입니다/)).toBeInTheDocument()
  })

  it('`repo 탭에서 열기`는 repo 탭으로 옮겨 그 repo의 실행 환경에 포커스를 준다 (FR-9)', async () => {
    renderPanel(makeClient(), {
      repos: [makeRepo({ id: 'r1', name: 'web', path: '/tmp/web' }), makeRepo({ id: 'r2', name: 'api', path: WSL_PATH, agentEnv: 'wsl' })]
    })
    await openWslTab()
    await userEvent.click(await screen.findByRole('button', { name: 'api: repo 탭에서 열기' }))
    expect(screen.getByRole('tab', { name: 'repo' })).toHaveAttribute('aria-selected', 'true')
    const group = screen.getByRole('radiogroup', { name: 'api claude 실행 환경' })
    await waitFor(() => expect(within(group).getByRole('radio', { name: 'WSL' })).toHaveFocus())
  })

  it('`다시 확인`은 배포판 목록과 CLI 상태를 다시 묻는다 — 캐시를 버리고 (FR-8)', async () => {
    const listDistros = vi.fn(async () => WSL_OK)
    const probeAgents = vi.fn(async () => PROBES_OK)
    renderPanel(makeClient({}, { probeAgents }, {}, {}, { listDistros }))
    await openWslTab()
    await waitFor(() => expect(probeAgents).toHaveBeenCalledTimes(1))
    await userEvent.click(screen.getByRole('button', { name: '다시 확인' }))
    await waitFor(() => expect(listDistros).toHaveBeenCalledTimes(2))
    expect(probeAgents).toHaveBeenLastCalledWith('w1', true)
  })

  it('다시 확인에서 목록을 못 얻어도 탭은 남고 이유만 바뀐다', async () => {
    const listDistros = vi.fn()
      .mockResolvedValueOnce(WSL_OK)
      .mockRejectedValueOnce(new Error('IPC 끊김'))
    renderPanel(makeClient({}, {}, {}, {}, { listDistros }))
    await openWslTab()
    await userEvent.click(screen.getByRole('button', { name: '다시 확인' }))
    await waitFor(() => expect(listDistros).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('tab', { name: 'WSL' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('list', { name: 'WSL 배포판' })).toBeInTheDocument()
  })
})

describe('SettingsPanel — 정보 탭', () => {
  async function openInfoTab() {
    await userEvent.click(screen.getByRole('tab', { name: '정보' }))
  }

  it('MCP 포트·DB 경로·로그 경로·버전을 보여준다', async () => {
    // spec FR-10. 경로는 core가 실제로 여는 값 그대로다 — 문자열 조립이 아니다.
    renderPanel(makeClient())
    await openInfoTab()
    const list = await screen.findByRole('list', { name: '앱 정보' })
    expect(list).toHaveTextContent('MCP :53021')
    expect(list).toHaveTextContent('C:\data\one-desk.db')
    expect(list).toHaveTextContent('C:\data\logs')
    expect(list).toHaveTextContent('0.9.1')
  })

  it('MCP가 죽어 있으면 그 이유를 그대로 보여준다', async () => {
    renderPanel(makeClient(), { mcpStatus: { state: 'failed', message: 'EADDRINUSE: 포트 사용 중' } })
    await openInfoTab()
    expect(await screen.findByRole('list', { name: '앱 정보' })).toHaveTextContent('EADDRINUSE: 포트 사용 중')
  })

  it('열기 버튼 둘이 각각 data·logs로 부른다', async () => {
    // NFR-3: 경로가 아니라 이름을 넘긴다. 렌더러가 임의의 경로를 열 수 없다.
    const reveal = vi.fn(async () => {})
    renderPanel(makeClient({}, {}, {}, { reveal }))
    await openInfoTab()
    await userEvent.click(await screen.findByRole('button', { name: '데이터 폴더 열기' }))
    await userEvent.click(screen.getByRole('button', { name: '로그 폴더 열기' }))
    expect(reveal.mock.calls).toEqual([['data'], ['logs']])
  })

  it('열기에 실패하면 알린다', async () => {
    const reveal = vi.fn(async () => { throw new Error('탐색기를 열 수 없습니다') })
    renderPanel(makeClient({}, {}, {}, { reveal }))
    await openInfoTab()
    await userEvent.click(await screen.findByRole('button', { name: '로그 폴더 열기' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('탐색기를 열 수 없습니다')
  })

  it('정보 조회에 실패하면 알린다', async () => {
    const info = vi.fn(async () => { throw new Error('못 읽음') })
    renderPanel(makeClient({}, {}, {}, { info }))
    await openInfoTab()
    expect(await screen.findByRole('alert')).toHaveTextContent('못 읽음')
  })
})

describe('SettingsPanel — agent 프로세스의 유지 시간 (docs/sdlc/agent-sessions/ FR-27)', () => {
  const openApp = async () => {
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    return screen.findByLabelText('유지 시간(분)')
  }

  it('인박스 요약 모델 — 고치면 저장이 열리고, 비우면 기본값으로 돌아온다 (docs/sdlc/inbox-summary/ FR-12)', async () => {
    const setSummaryModel = vi.fn(async (m: string) => m.trim() || 'haiku')
    renderPanel(makeClient({ summaryModel: vi.fn(async () => 'sonnet'), setSummaryModel }))
    await openApp()
    const input = screen.getByLabelText('요약 모델')
    const save = screen.getByRole('button', { name: '요약 모델 저장' })
    expect(input).toHaveValue('sonnet')
    expect(save).toBeDisabled()
    await userEvent.clear(input)
    await userEvent.click(save)
    expect(setSummaryModel).toHaveBeenCalledWith('')
    await waitFor(() => expect(input).toHaveValue('haiku'))
    expect(save).toBeDisabled()
  })

  it('앱 탭의 절이 저장된 값을 보이고, 고치기 전에는 저장이 잠겨 있다', async () => {
    renderPanel(makeClient({ sessionIdleMinutes: vi.fn(async () => 25) }))
    const input = await openApp()
    expect(screen.getByRole('heading', { name: 'agent 프로세스' })).toBeInTheDocument()
    expect(input).toHaveValue(25)
    expect(screen.getByRole('button', { name: '유지 시간 저장' })).toBeDisabled()
  })

  it('저장하면 그 수를 보내고 돌려받은 값으로 다시 채운다 — 0도 값이다', async () => {
    const setSessionIdleMinutes = vi.fn(async (n: number) => n)
    renderPanel(makeClient({ setSessionIdleMinutes }))
    const input = await openApp()
    await userEvent.clear(input)
    await userEvent.type(input, '0')
    await userEvent.click(screen.getByRole('button', { name: '유지 시간 저장' }))

    expect(setSessionIdleMinutes).toHaveBeenCalledWith(0)
    await waitFor(() => expect(screen.getByRole('button', { name: '유지 시간 저장' })).toBeDisabled())
    expect(screen.getByLabelText('유지 시간(분)')).toHaveValue(0)
  })

  it.each(['', '121', '-1', '1.5'])('범위 밖의 값("%s")은 보내지 않고 이유를 말한다 — 빈 칸은 0이 아니다', async (bad) => {
    const setSessionIdleMinutes = vi.fn(async (n: number) => n)
    renderPanel(makeClient({ setSessionIdleMinutes }))
    const input = await openApp()
    await userEvent.clear(input)
    if (bad !== '') await userEvent.type(input, bad)
    await userEvent.click(screen.getByRole('button', { name: '유지 시간 저장' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('유지 시간은 0~120분의 정수여야 합니다')
    expect(setSessionIdleMinutes).not.toHaveBeenCalled()
  })

  it('저장이 실패하면 그 절에 이유를 보이고 입력은 남긴다', async () => {
    const setSessionIdleMinutes = vi.fn().mockRejectedValue(new Error('디스크가 가득 찼습니다'))
    renderPanel(makeClient({ setSessionIdleMinutes }))
    const input = await openApp()
    await userEvent.clear(input)
    await userEvent.type(input, '30')
    await userEvent.click(screen.getByRole('button', { name: '유지 시간 저장' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('디스크가 가득 찼습니다')
    expect(screen.getByLabelText('유지 시간(분)')).toHaveValue(30)
  })

  it('탭을 옮겼다 돌아와도 고치던 값이 그대로다 (settings-screen FR-11)', async () => {
    renderPanel(makeClient())
    const input = await openApp()
    await userEvent.clear(input)
    await userEvent.type(input, '45')
    await userEvent.click(screen.getByRole('tab', { name: '정보' }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    expect(screen.getByLabelText('유지 시간(분)')).toHaveValue(45)
  })

  it('처음 읽기가 늦게 와도 고치던 칸을 덮지 않는다', async () => {
    let resolveLoad: (n: number) => void = () => {}
    const sessionIdleMinutes = vi.fn(() => new Promise<number>((r) => { resolveLoad = r }))
    renderPanel(makeClient({ sessionIdleMinutes }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    // 읽기 전에는 칸이 없다 — 빈 칸에 저장을 누르게 두지 않는다
    expect(screen.queryByLabelText('유지 시간(분)')).not.toBeInTheDocument()
    await act(async () => { resolveLoad(10) })
    const input = screen.getByLabelText('유지 시간(분)')
    expect(input).toHaveValue(10)
  })

  it('읽지 못하면 그 절에 이유를 보인다', async () => {
    renderPanel(makeClient({ sessionIdleMinutes: vi.fn().mockRejectedValue(new Error('설정을 읽지 못했습니다')) }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    expect(await screen.findByText('설정을 읽지 못했습니다')).toBeInTheDocument()
    expect(screen.queryByLabelText('유지 시간(분)')).not.toBeInTheDocument()
  })
})

describe('SettingsPanel — 터미널 셸 (docs/sdlc/code-editor/terminal-spec.md FR-11)', () => {
  it('앱 탭의 칸은 저장된 경로를 보이고, 비었으면 지금 잡히는 기본값을 placeholder로 말한다', async () => {
    renderPanel(makeClient())
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    expect(screen.getByRole('heading', { name: '터미널 셸' })).toBeInTheDocument()
    const input = await screen.findByLabelText('터미널 셸 실행 파일')
    await waitFor(() => expect(input).toHaveAttribute('placeholder', '기본값: /opt/pwsh/pwsh'))
    expect(input).toHaveValue('')
  })

  it('저장하면 그 경로를 보내고 돌려받은 값으로 다시 채운다', async () => {
    const setTerminalShell = vi.fn(async (p: string | null) => ({ path: (p ?? '').trim() || null, resolved: (p ?? '').trim() }))
    renderPanel(makeClient({ setTerminalShell }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    await userEvent.type(await screen.findByLabelText('터미널 셸 실행 파일'), '  /usr/bin/bash ')
    await userEvent.click(screen.getByRole('button', { name: '터미널 셸 저장' }))

    expect(setTerminalShell).toHaveBeenCalledWith('  /usr/bin/bash ')
    await waitFor(() => expect(screen.getByLabelText('터미널 셸 실행 파일')).toHaveValue('/usr/bin/bash'))
  })

  it('처음 읽기가 저장보다 늦게 와도 고친·저장한 칸을 덮지 않는다 — 기본 셸을 찾느라 PATH를 훑어 느리다', async () => {
    let resolveLoad: (s: { path: string | null; resolved: string }) => void = () => {}
    const terminalShell = vi.fn(() => new Promise<{ path: string | null; resolved: string }>((r) => { resolveLoad = r }))
    renderPanel(makeClient({ terminalShell }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    await userEvent.type(screen.getByLabelText('터미널 셸 실행 파일'), '/usr/bin/bash')
    await userEvent.click(screen.getByRole('button', { name: '터미널 셸 저장' }))
    await waitFor(() => expect(screen.getByLabelText('터미널 셸 실행 파일')).toHaveValue('/usr/bin/bash'))

    await act(async () => { resolveLoad({ path: null, resolved: '/opt/pwsh/pwsh' }) })
    expect(screen.getByLabelText('터미널 셸 실행 파일')).toHaveValue('/usr/bin/bash')
  })

  it('없는 파일이면 그 절에 이유를 보이고 입력은 남긴다', async () => {
    const setTerminalShell = vi.fn().mockRejectedValue(new Error('셸 파일이 없습니다: /없음/셸'))
    renderPanel(makeClient({ setTerminalShell }))
    await userEvent.click(screen.getByRole('tab', { name: '앱' }))
    await userEvent.type(await screen.findByLabelText('터미널 셸 실행 파일'), '/없음/셸')
    await userEvent.click(screen.getByRole('button', { name: '터미널 셸 저장' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('셸 파일이 없습니다')
    expect(screen.getByLabelText('터미널 셸 실행 파일')).toHaveValue('/없음/셸')
  })
})

// ── docs/sdlc/ux-polish/ ──

describe('저장 버튼은 바뀐 것이 있을 때만 산다 (docs/sdlc/ux-polish/ FR-10)', () => {
  it('실행 기본값 절 — 고치기 전에는 잠기고 고치면 풀리며 되돌리면 다시 잠긴다', async () => {
    renderPanel(makeClient())
    const save = await screen.findByRole('button', { name: '기본값 저장' })
    expect(save).toBeDisabled()
    const effort = screen.getByLabelText('Claude Code 기본 effort')
    await userEvent.selectOptions(effort, 'high')
    expect(save).toBeEnabled()
    await userEvent.selectOptions(effort, '')
    expect(save).toBeDisabled()
  })

  it('절마다 따로다 — 기본값을 고쳐도 CLI 경로 저장은 잠겨 있다', async () => {
    renderPanel(makeClient())
    await screen.findByRole('button', { name: '기본값 저장' })
    await userEvent.selectOptions(screen.getByLabelText('Claude Code 기본 effort'), 'high')
    expect(screen.getByRole('button', { name: 'CLI 경로 저장' })).toBeDisabled()
  })
})

describe('SettingsPanel — 맡긴 이슈 (docs/sdlc/delegated-issues/ FR-32~34)', () => {
  describe('앱 탭의 자동 모델', () => {
    async function openApp(client: OneDeskClient) {
      renderPanel(client, { startInApp: true })
      return within(await screen.findByRole('heading', { name: '맡긴 이슈 — 자동 모델' }).then((h) => h.parentElement!))
    }

    it('정하지 않았으면 칸이 비어 있고 저장은 잠겨 있다', async () => {
      await openApp(makeClient())
      expect(await screen.findByLabelText('자동 모델')).toHaveValue('')
      expect(screen.getByLabelText('자동 agent')).toHaveValue('claude-code')
      expect(screen.getByRole('button', { name: '자동 모델 저장' })).toBeDisabled()
    })

    it('저장된 자동 모델을 칸에 보인다', async () => {
      await openApp(makeClient({ delegationModel: vi.fn(async () => ({ agentKind: 'opencode', model: 'corp/free', effort: 'high' })) }))
      expect(await screen.findByLabelText('자동 모델')).toHaveValue('corp/free')
      expect(screen.getByLabelText('자동 agent')).toHaveValue('opencode')
      expect(screen.getByLabelText('자동 variant')).toHaveValue('high')
      expect(screen.queryByLabelText('자동 effort')).toBeNull()
    })

    it('agent · 모델 · effort를 한 번에 저장한다 — 목록에 없는 모델 이름도 그대로', async () => {
      const setDelegationModel = vi.fn(async (m: DelegationModel | null) => m)
      await openApp(makeClient({ setDelegationModel }))
      await userEvent.type(await screen.findByLabelText('자동 모델'), '  corp-free-1  ')
      await userEvent.selectOptions(screen.getByLabelText('자동 effort'), 'low')
      await userEvent.click(screen.getByRole('button', { name: '자동 모델 저장' }))
      expect(setDelegationModel).toHaveBeenCalledWith({ agentKind: 'claude-code', model: 'corp-free-1', effort: 'low' })
      await waitFor(() => expect(screen.getByLabelText('자동 모델')).toHaveValue('corp-free-1'))
      expect(screen.getByRole('button', { name: '자동 모델 저장' })).toBeDisabled()
    })

    it('agent를 바꾸면 effort는 비운다 — 두 CLI의 값이 서로 뜻이 없다', async () => {
      const setDelegationModel = vi.fn(async (m: DelegationModel | null) => m)
      await openApp(makeClient({ delegationModel: vi.fn(async () => ({ agentKind: 'claude-code', model: 'haiku', effort: 'low' })), setDelegationModel }))
      await userEvent.selectOptions(await screen.findByLabelText('자동 agent'), 'opencode')
      expect(screen.getByLabelText('자동 variant')).toHaveValue('')
      await userEvent.click(screen.getByRole('button', { name: '자동 모델 저장' }))
      expect(setDelegationModel).toHaveBeenCalledWith({ agentKind: 'opencode', model: 'haiku', effort: null })
    })

    it('모델을 비우고 저장하면 지운다 — 그 전에 자동으로 돌지 않게 된다고 말한다', async () => {
      const setDelegationModel = vi.fn(async (m: DelegationModel | null) => m)
      await openApp(makeClient({ delegationModel: vi.fn(async () => ({ agentKind: 'claude-code', model: 'haiku', effort: null })), setDelegationModel }))
      await userEvent.clear(await screen.findByLabelText('자동 모델'))
      expect(screen.getByText('모델을 비우고 저장하면 맡긴 이슈가 더는 자동으로 돌지 않습니다.')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: '자동 모델 저장' }))
      expect(setDelegationModel).toHaveBeenCalledWith(null)
    })

    it('홈 대화 모델은 제 칸에서 읽고 저장한다 — 자동 모델을 건드리지 않는다 (home-dispatch FR-9)', async () => {
      const setHomeModel = vi.fn(async (m: DelegationModel | null) => ({ saved: m, effective: m }))
      const setDelegationModel = vi.fn(async (m: DelegationModel | null) => m)
      const free: DelegationModel = { agentKind: 'opencode', model: 'corp/free', effort: null }
      await openApp(makeClient({
        homeModel: vi.fn(async () => ({ saved: null, effective: free })), delegationModel: vi.fn(async () => free), setHomeModel, setDelegationModel
      }))
      // 따르고 있는 자동 모델을 칸에 채우지 않는다 — 저장하면 그 값에 굳는다
      expect(await screen.findByLabelText('홈 모델')).toHaveValue('')
      await userEvent.type(screen.getByLabelText('홈 모델'), 'sonnet')
      await userEvent.click(screen.getByRole('tab', { name: '정보' }))
      await userEvent.click(screen.getByRole('tab', { name: '앱' }))
      await userEvent.click(screen.getByRole('button', { name: '홈 모델 저장' }))
      expect(setHomeModel).toHaveBeenCalledWith({ agentKind: 'claude-code', model: 'sonnet', effort: null })
      expect(setDelegationModel).not.toHaveBeenCalled()
      await userEvent.clear(screen.getByLabelText('홈 모델'))
      expect(screen.getByText('모델을 비우고 저장하면 맡긴 이슈의 자동 모델을 따릅니다.')).toBeInTheDocument()
    })

    it('저장이 실패하면 까닭을 보이고 고치던 값이 남는다', async () => {
      await openApp(makeClient({ setDelegationModel: vi.fn(async () => { throw new Error('알 수 없는 agent입니다') }) }))
      await userEvent.type(await screen.findByLabelText('자동 모델'), 'x')
      await userEvent.click(screen.getByRole('button', { name: '자동 모델 저장' }))
      expect(await screen.findByText('알 수 없는 agent입니다')).toBeInTheDocument()
      expect(screen.getByLabelText('자동 모델')).toHaveValue('x')
    })

    it('탭을 옮겼다 돌아와도 고치던 자동 모델이 남는다 (settings-screen FR-11)', async () => {
      await openApp(makeClient())
      await userEvent.type(await screen.findByLabelText('자동 모델'), 'corp-free')
      await userEvent.click(screen.getByRole('tab', { name: '정보' }))
      await userEvent.click(screen.getByRole('tab', { name: '앱' }))
      expect(screen.getByLabelText('자동 모델')).toHaveValue('corp-free')
    })
  })

  describe('실행 탭의 workspace 정책', () => {
    const policyOf = (over = {}) => ({ policy: vi.fn(async (workspaceId: string) => makePolicy({ workspaceId, ...over })) })

    it('그 workspace의 정책을 읽어 보인다 — 저장은 바꾼 것이 있을 때만 열린다', async () => {
      const client = makeClient({}, {}, {}, {}, {}, policyOf({ enabled: false }))
      renderPanel(client)
      const check = await screen.findByRole('checkbox', { name: '맡긴 이슈 자동으로 꺼내기' })
      expect(client.delegations.policy).toHaveBeenCalledWith('w1')
      expect(check).not.toBeChecked()
      expect(screen.getByLabelText('맡긴 이슈 권한')).toHaveValue('edit')
      expect(screen.getByRole('button', { name: '맡긴 이슈 설정 저장' })).toBeDisabled()
    })

    it('권한은 편집 허용과 전체 허용뿐이다 — 읽기 전용으로는 맡길 수 없다', async () => {
      renderPanel(makeClient())
      const select = await screen.findByLabelText('맡긴 이슈 권한')
      expect(within(select).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual(['edit', 'full'])
    })

    it('둘을 전부 보낸다 — 부분 갱신이 아니다', async () => {
      const setPolicy = vi.fn(async (workspaceId: string, input) => makePolicy({ workspaceId, ...input }))
      const client = makeClient({}, {}, {}, {}, {}, { ...policyOf({ enabled: false }), setPolicy })
      renderPanel(client)
      await userEvent.click(await screen.findByRole('checkbox', { name: '맡긴 이슈 자동으로 꺼내기' }))
      await userEvent.click(screen.getByRole('button', { name: '맡긴 이슈 설정 저장' }))
      expect(setPolicy).toHaveBeenCalledWith('w1', { enabled: true, permission: 'edit' })
      await waitFor(() => expect(screen.getByRole('button', { name: '맡긴 이슈 설정 저장' })).toBeDisabled())
      expect(screen.getByRole('checkbox', { name: '맡긴 이슈 자동으로 꺼내기' })).toBeChecked()
    })

    it('전체 허용으로 올릴 때는 경고하고 두 번 누르게 한다', async () => {
      const setPolicy = vi.fn(async (workspaceId: string, input) => makePolicy({ workspaceId, ...input }))
      renderPanel(makeClient({}, {}, {}, {}, {}, { setPolicy }))
      await userEvent.selectOptions(await screen.findByLabelText('맡긴 이슈 권한'), 'full')
      expect(screen.getByText(/worktree는 파일만 가릅니다/)).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: '맡긴 이슈 설정 저장' }))
      expect(setPolicy).not.toHaveBeenCalled()
      await userEvent.click(screen.getByRole('button', { name: '전체 허용으로 맡깁니다 — 한 번 더' }))
      expect(setPolicy).toHaveBeenCalledWith('w1', { enabled: true, permission: 'full' })
    })

    it('이미 전체 허용이면 켜고 끄는 데 확인을 묻지 않는다', async () => {
      const setPolicy = vi.fn(async (workspaceId: string, input) => makePolicy({ workspaceId, ...input }))
      renderPanel(makeClient({}, {}, {}, {}, {}, { ...policyOf({ permission: 'full' }), setPolicy }))
      await userEvent.click(await screen.findByRole('checkbox', { name: '맡긴 이슈 자동으로 꺼내기' }))
      await userEvent.click(screen.getByRole('button', { name: '맡긴 이슈 설정 저장' }))
      expect(setPolicy).toHaveBeenCalledWith('w1', { enabled: false, permission: 'full' })
    })

    it('연속 실패로 꺼졌으면 그렇게 말한다', async () => {
      renderPanel(makeClient({}, {}, {}, {}, {}, policyOf({ enabled: false, disabledReason: 'failures' })))
      expect(await screen.findByText(/연속으로 실패해 자동 꺼내기가 꺼졌습니다/)).toBeInTheDocument()
    })

    it('동시 실행 상한이 1이면 자동으로 돌지 않는다고 말한다', async () => {
      renderPanel(makeClient(), { queue: { running: 0, limit: 1, waiting: 0 } })
      expect(await screen.findByText(/동시 실행 상한이 1이라 자동으로 돌지 않습니다/)).toBeInTheDocument()
    })

    it('상한이 2 이상이면 그 말이 없다', async () => {
      renderPanel(makeClient())
      await screen.findByRole('checkbox', { name: '맡긴 이슈 자동으로 꺼내기' })
      expect(screen.queryByText(/동시 실행 상한이 1이라/)).toBeNull()
    })
  })

  describe('repo 탭의 worktree 준비 명령', () => {
    it('저장된 명령을 보이고, 고치면 저장에 실린다', async () => {
      const update = vi.fn(async (input: UpdateRepoInput) => makeRepo({ ...input } as Partial<Repo>))
      renderPanel(makeClient({}, {}, { update }), { repos: [makeRepo({ setupCommand: 'pnpm install' })] })
      await userEvent.click(screen.getByRole('tab', { name: 'repo' }))
      const field = await screen.findByLabelText('api worktree 준비 명령')
      expect(field).toHaveValue('pnpm install')
      await userEvent.clear(field)
      await userEvent.type(field, '  npm ci  ')
      await userEvent.click(screen.getByRole('button', { name: 'api 저장' }))
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1', setupCommand: 'npm ci' }))
    })

    it('비우면 null로 보낸다', async () => {
      const update = vi.fn(async (input: UpdateRepoInput) => makeRepo({ ...input } as Partial<Repo>))
      renderPanel(makeClient({}, {}, { update }), { repos: [makeRepo({ setupCommand: 'pnpm install' })] })
      await userEvent.click(screen.getByRole('tab', { name: 'repo' }))
      await userEvent.clear(await screen.findByLabelText('api worktree 준비 명령'))
      await userEvent.click(screen.getByRole('button', { name: 'api 저장' }))
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ setupCommand: null }))
    })

    it('WSL repo에는 칸이 없다 — 맡길 수 없는 repo다', async () => {
      renderPanel(makeClient(), {
        repos: [makeRepo({ id: 'r1', name: 'web' }), makeRepo({ id: 'r2', name: 'api', path: '\\\\wsl$\\Ubuntu\\home\\me\\api', agentEnv: 'wsl' })]
      })
      await userEvent.click(screen.getByRole('tab', { name: 'repo' }))
      expect(await screen.findByLabelText('web worktree 준비 명령')).toBeInTheDocument()
      expect(screen.queryByLabelText('api worktree 준비 명령')).toBeNull()
    })

    it('환경 변수 셋을 안내한다', async () => {
      renderPanel(makeClient())
      await userEvent.click(screen.getByRole('tab', { name: 'repo' }))
      await screen.findByLabelText('api worktree 준비 명령')
      for (const name of ['ONE_DESK_REPO_PATH', 'ONE_DESK_WORKTREE_PATH', 'ONE_DESK_ISSUE_ID']) {
        expect(screen.getByText(name)).toBeInTheDocument()
      }
    })
  })
})
