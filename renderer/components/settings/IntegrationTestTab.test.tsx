import { afterEach, describe, it, expect, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from '../../client/ClientProvider'
import { IntegrationTestTab } from './IntegrationTestTab'
import { TEST_PROMPT, useIntegrationTest } from './useIntegrationTest'
import { modelPill, pickEffort, pickModel, switchAgent } from '../modelPill.testkit'
import type { OneDeskClient } from '@shared/client'
import type { IntegrationProgress, Repo, Run, StartRunInput, Workspace } from '@shared/models'
import type { RunEvent } from '@shared/events'

const WORKSPACE: Workspace = {
  id: 'w1', name: 'ws1', description: null, defaultAgentKind: 'claude-code',
  defaultModelClaude: 'sonnet', defaultModelOpencode: null, defaultEffortClaude: null, defaultVariantOpencode: null,
  defaultPermission: 'edit', claudePath: null, opencodePath: null, kind: 'normal', createdAt: 0, updatedAt: 0
}
const REPO: Repo = {
  id: 'r1', workspaceId: 'w1', name: 'api', path: '/tmp/api', description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0
}

const AGENTS = {
  'claude-code': { ok: true, executable: '/usr/local/bin/claude' },
  opencode: { ok: true, executable: '/usr/local/bin/opencode' }
}

/** 테스트가 main인 척 단계 알림·run 갱신·이벤트를 밀어 넣는 가짜 클라이언트 */
function setup(startImpl?: () => Promise<Run>) {
  const listeners = {
    progress: new Set<(e: IntegrationProgress) => void>(),
    run: new Set<(r: Run) => void>(),
    event: new Set<(e: RunEvent) => void>()
  }
  const sub = <T,>(set: Set<(v: T) => void>) => (cb: (v: T) => void) => {
    set.add(cb)
    return () => { set.delete(cb) }
  }
  // 진짜 start는 턴이 도는 동안 돌아오지 않을 수 있다 — 기본은 끝까지 매달아 둔다
  const start = vi.fn<(input: StartRunInput) => Promise<Run>>(() => startImpl ? startImpl() : new Promise<Run>(() => {}))
  const cancel = vi.fn(async () => {})
  const pickFile = vi.fn<() => Promise<string | null>>(async () => null)
  const client = {
    app: { pickFile },
    workspaces: {
      // 풍선이 열 때 읽는다 — 못 얻으면 claude는 별칭 표, 그 밖의 이름은 검색 칸에 친 글 그대로다
      modelChoices: vi.fn().mockResolvedValue({
        'claude-code': { models: [], cliDefault: null, error: '목록 없음' },
        opencode: { models: [], cliDefault: null, error: '목록 없음' }
      }),
      home: vi.fn(async () => ({ workspace: { ...WORKSPACE, id: 'home', kind: 'home' }, cwd: '/data/home-conversation' }))
    },
    runs: { start, cancel },
    events: {
      onIntegrationProgress: sub(listeners.progress),
      onRunUpdate: sub(listeners.run),
      onRunEvent: sub(listeners.event)
    }
  } as unknown as OneDeskClient

  function Harness() {
    const test = useIntegrationTest()
    return <IntegrationTestTab test={test} workspace={WORKSPACE} repos={[REPO]} appVersion="1.2.3" agents={AGENTS} saving={false} dirty={false} />
  }
  render(<ClientProvider client={client}><Harness /></ClientProvider>)

  const testId = () => start.mock.calls[0]![0].integrationTest!.id
  const progress = (stage: IntegrationProgress['stage'], at: number, detail?: string) =>
    act(() => listeners.progress.forEach((cb) => cb({ testId: testId(), runId: 'run-1', at, stage, detail })))
  const update = (over: Partial<Run>) =>
    act(() => listeners.run.forEach((cb) => cb({
      id: 'run-1', status: 'succeeded', endedAt: null, exitCode: null, resultText: null, errorMessage: null, usage: null, ...over
    } as Run)))
  const event = (e: Record<string, unknown>) =>
    act(() => listeners.event.forEach((cb) => cb({ runId: 'run-1', seq: 0, at: 0, ...e } as RunEvent)))
  const stateOf = (label: string) => screen.getByText(label).closest('li')!.getAttribute('data-state')
  return { start, cancel, pickFile, listeners, progress, update, event, stateOf }
}

async function begin() {
  await userEvent.click(screen.getByRole('button', { name: '연동 테스트 시작' }))
}

describe('IntegrationTestTab', () => {
  // 클립보드 spy가 다음 테스트로 넘어가면 호출 기록이 섞인다
  afterEach(() => vi.restoreAllMocks())

  it('실제 대화와 같은 runs.start로, 저장된 workspace 기본값과 고른 repo로 보낸다', async () => {
    const { start } = setup()
    await begin()
    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'w1', agentKind: 'claude-code', model: 'sonnet', permission: 'edit', cwd: '/tmp/api',
      context: [], userPrompt: TEST_PROMPT, integrationTest: { id: expect.any(String), agentPath: null }
    }))
  })

  it('풍선에서 고른 모델·effort와 권한·실행 파일은 이 테스트에만 실려 간다', async () => {
    const { start, progress, update } = setup()
    const user = userEvent.setup()
    // 고치기 전에는 저장된 기본값이 보인다
    expect(modelPill().dataset['model']).toBe('sonnet')
    await pickModel('opus')
    await pickEffort('high')
    await user.selectOptions(screen.getByLabelText('테스트 권한'), 'read_only')
    await user.type(screen.getByLabelText('테스트 CLI 실행 파일'), '/opt/claude-next')
    await begin()

    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      model: 'opus', effort: 'high', permission: 'read_only',
      integrationTest: { id: expect.any(String), agentPath: '/opt/claude-next' }
    }))
    progress('preflight', 1000)
    update({ status: 'failed', endedAt: 1100, errorMessage: '없음' })
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    await user.click(screen.getByRole('button', { name: '진단 로그 복사' }))
    expect(writeText.mock.calls[0]![0]).toContain('지정한 실행 파일  /opt/claude-next')
    expect(writeText.mock.calls[0]![0]).toContain('요청 모델  opus · effort/variant  high')

    // 되돌리면 저장된 설정 그대로 다시 보낸다
    await user.click(screen.getByRole('button', { name: '저장된 설정으로 되돌리기' }))
    expect(modelPill().dataset['model']).toBe('sonnet')
    await begin()
    expect(start).toHaveBeenLastCalledWith(expect.objectContaining({
      model: 'sonnet', effort: null, permission: 'edit', integrationTest: { id: expect.any(String), agentPath: null }
    }))
  })

  it('agent를 바꾸면 그 agent의 값이다 — claude에서 고른 모델이 OpenCode로 넘어가지 않는다', async () => {
    const { start } = setup()
    await pickModel('opus')
    await switchAgent('opencode')
    expect(modelPill().dataset).toMatchObject({ agent: 'opencode', model: '' })
    await switchAgent('claude-code')
    expect(modelPill().dataset['model']).toBe('opus')

    await switchAgent('opencode')
    await begin()
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ agentKind: 'opencode', model: null }))
    // 도는 동안에는 조건을 못 바꾼다
    expect(modelPill()).toBeDisabled()
  })

  it('실행 파일은 치지 않고 넣는다 — 찾아보기로 고르거나, 지금 잡히는 경로를 눌러서', async () => {
    const { start, pickFile } = setup()
    const user = userEvent.setup()
    const path = screen.getByLabelText('테스트 CLI 실행 파일')
    // 저장된 설정으로 잡히는 파일을 보여 주고, 누르면 칸에 들어간다
    await user.click(screen.getByRole('button', { name: '/usr/local/bin/claude' }))
    expect(path).toHaveValue('/usr/local/bin/claude')

    pickFile.mockResolvedValueOnce('C:\\tools\\claude-next.exe')
    await user.click(screen.getByRole('button', { name: '실행 파일 찾아보기' }))
    await waitFor(() => expect(path).toHaveValue('C:\\tools\\claude-next.exe'))
    // 대화상자를 취소하면 칸은 그대로다
    await user.click(screen.getByRole('button', { name: '실행 파일 찾아보기' }))
    expect(path).toHaveValue('C:\\tools\\claude-next.exe')

    await begin()
    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      integrationTest: { id: expect.any(String), agentPath: 'C:\\tools\\claude-next.exe' }
    }))
  })

  it('단계 알림이 올 때마다 지난 단계는 완료, 지금 단계는 진행 중, 아직인 단계는 대기다', async () => {
    const { progress, stateOf } = setup()
    await begin()
    progress('preflight', 1000)
    progress('queue', 1250, '/usr/bin/claude')
    progress('prepare', 1300)

    expect(stateOf('실행 파일 확인')).toBe('완료')
    expect(stateOf('MCP 및 실행 환경 준비')).toBe('진행 중')
    expect(stateOf('메시지 전송')).toBe('대기')
    expect(screen.getByRole('status')).toHaveTextContent('MCP 및 실행 환경 준비 중')
    // 지난 단계에는 걸린 시간이 붙는다 — 어디서 오래 걸리는지 보인다
    expect(screen.getByText('실행 파일 확인').closest('li')).toHaveTextContent('완료 · 250ms')
    // claude에는 모델 설정 단계가 따로 없다(모델은 실행 인자다)
    expect(screen.queryByText('모델 및 옵션 설정')).toBeNull()
  })

  it('실패하면 멈춘 단계와 이유를 짚고, 뒤 단계는 대기로 남는다', async () => {
    const { progress, update, stateOf } = setup()
    await begin()
    progress('preflight', 1000)
    progress('queue', 1100)
    progress('prepare', 1200)
    update({ status: 'failed', endedAt: 3700, errorMessage: 'MCP 설정 파일을 쓰지 못했습니다' })

    expect(screen.getByRole('status')).toHaveTextContent('연동 실패 · MCP 및 실행 환경 준비')
    expect(stateOf('MCP 및 실행 환경 준비')).toBe('실패')
    expect(screen.getByText('MCP 및 실행 환경 준비').closest('li')).toHaveTextContent('실패 · 2.5초')
    expect(stateOf('메시지 전송')).toBe('대기')
    expect(screen.getByText('MCP 설정 파일을 쓰지 못했습니다')).toBeInTheDocument()
    // 끝났으면 다시 시작할 수 있다
    expect(screen.getByRole('button', { name: '연동 테스트 시작' })).toBeEnabled()
  })

  it('남의 테스트·남의 run의 알림은 내 진단에 섞이지 않는다', async () => {
    const { listeners, update, stateOf } = setup()
    await begin()
    act(() => listeners.progress.forEach((cb) => cb({ testId: '남의-테스트', runId: 'run-9', at: 1, stage: 'response' })))
    update({ id: 'run-9', status: 'failed', endedAt: 2, errorMessage: '남의 오류' })

    expect(stateOf('응답 수신 및 처리')).toBe('대기')
    expect(screen.queryByText('남의 오류')).toBeNull()
  })

  it('턴이 성공해도 도중의 오류(MCP 연결 실패)는 경고로 남는다', async () => {
    const { progress, update, event } = setup()
    await begin()
    progress('preflight', 1000)
    progress('response', 1500)
    event({ type: 'error', message: "MCP 서버 'onedesk'에 연결하지 못했습니다 (상태: failed)." })
    update({ status: 'succeeded', endedAt: 2000, resultText: 'OK' })

    expect(screen.getByRole('status')).toHaveTextContent('연동 성공 · 경고 1건')
    expect(screen.getByText(/경고 · MCP 서버 'onedesk'에 연결하지 못했습니다/)).toBeInTheDocument()
    expect(screen.getByText('OK')).toBeInTheDocument()
  })

  it('진단 로그 복사는 환경·단계·오류를 시간순 한 덩어리로 주고 토큰은 가린다', async () => {
    const { progress, update, event } = setup()
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    await user.click(screen.getByRole('button', { name: '연동 테스트 시작' }))
    progress('preflight', 1000)
    progress('queue', 1100, '/usr/bin/claude')
    progress('prepare', 1200)
    progress('session', 1300)
    progress('send', 1400)
    progress('response', 1500)
    event({ type: 'error', at: 1600, message: 'request failed: Authorization: Bearer sk-secret-123' })
    update({ status: 'failed', endedAt: 1700, exitCode: 1, errorMessage: 'Not logged in · Please run /login' })

    await user.click(screen.getByRole('button', { name: '진단 로그 복사' }))
    const log = writeText.mock.calls[0]![0]
    expect(log).toContain('One Desk 연동 테스트 1.2.3')
    expect(log).toContain('ws1 · Claude Code')
    expect(log).toContain('작업 폴더  /tmp/api')
    expect(log).toContain('요청 모델  sonnet')
    expect(log).toContain('Run ID  run-1')
    expect(log).toContain('실행 파일  /usr/bin/claude')
    expect(log).toContain('[완료] 메시지 전송 (100ms)')
    expect(log).toContain('[실패] 응답 수신 및 처리 (200ms)')
    expect(log).toContain('종료 코드  1')
    expect(log).toContain('Not logged in')
    expect(log).toContain('Bearer [숨김]')
    expect(log).not.toContain('sk-secret-123')
    // 단계는 지나간 순서대로다
    expect(log.indexOf('실행 파일 확인')).toBeLessThan(log.indexOf('메시지 전송'))

    await user.click(screen.getByRole('button', { name: '오류 복사' }))
    expect(writeText.mock.calls[1]![0]).toBe('Not logged in · Please run /login')
  })

  it('start가 던지면(행을 만들기 전의 거부) 그 말을 실패 이유로 보인다', async () => {
    setup(() => Promise.reject(new Error('홈 대화는 읽기 전용으로만 실행합니다')))
    await begin()
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('연동 실패 · 새 대화 생성'))
    expect(screen.getByText('홈 대화는 읽기 전용으로만 실행합니다')).toBeInTheDocument()
  })

  it('중지는 그 run을 취소하고, 취소로 끝나면 실패가 아니라 중지됨이다', async () => {
    const { progress, update, cancel, stateOf } = setup()
    await begin()
    progress('preflight', 1000)
    progress('response', 1500)
    await userEvent.click(screen.getByRole('button', { name: '중지' }))
    expect(cancel).toHaveBeenCalledWith('run-1')
    update({ status: 'canceled', endedAt: 1800 })

    expect(screen.getByRole('status')).toHaveTextContent('중지됨')
    expect(stateOf('응답 수신 및 처리')).toBe('중지')
  })
})
