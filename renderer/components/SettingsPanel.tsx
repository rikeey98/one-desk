import { useCallback, useEffect, useRef, useState } from 'react'
import { useClient } from '../client/ClientProvider'
import { ConfirmButton } from './ConfirmButton'
import { PERMISSION_LABELS } from '../permission'
import { AGENT_KINDS, AGENT_LABELS } from '../agents'
import { RepoTab, type RepoDraft } from './settings/RepoTab'
import { DelegationPolicySection, ModelSettingSection } from './settings/DelegationSettings'
import { useDelegationPolicySetting, useModelSetting } from '../hooks/useDelegationSettings'
import { AgentStatusList } from './AgentStatusList'
import { ModelField } from './ModelField'
import { EFFORT_OPTIONS, effortFieldOf } from '../effort'
import { InfoTab } from './settings/InfoTab'
import { WslTab } from './settings/WslTab'
import { CliTestTab } from './settings/CliTestTab'
import { IntegrationTestTab } from './settings/IntegrationTestTab'
import { useIntegrationTest } from './settings/useIntegrationTest'
import {
  SESSION_IDLE_MAX_MINUTES,
  type AgentKind, type AgentPaths, type AgentProbes, type AgentStatuses, type AppInfo, type GlobalRoots, type McpStatus, type Permission,
  type QueueSnapshot, type Repo, type RevealTarget, type TerminalShellSetting, type Workspace, type WslDistros
} from '@shared/models'

/**
 * 탭은 **값의 범위**로 가른다 (spec FR-2). 실행·repo는 지금 고른 workspace 하나에,
 * 앱은 장비 전체에 걸린다. 정보는 읽기 전용이다. intent가 꼽은 "어디서 바꾸는지
 * 모르겠다"에 대한 답이 탭 이름이 아니라 이 구분이다.
 *
 * **WSL 탭은 그 규칙의 예외다** (docs/sdlc/wsl-repo-setup/ FR-7) — WSL은 이 장비 안의 또 하나의 장비라 값이 거의 전부 장비
 * 범위이고, 흩어져 있던 WSL 설정을 한곳에 모은다. workspace에 걸린 절은 제목이 그 workspace를 말한다. WSL을 쓸 수 있을 때만 선다.
 */
type SettingsTab = 'run' | 'app' | 'repo' | 'wsl' | 'test' | 'integration' | 'info'
const TABS: ReadonlyArray<readonly [SettingsTab, string]> = [
  ['app', '앱'],
  ['run', '실행'],
  ['repo', 'repo'],
  ['wsl', 'WSL'],
  ['test', 'CLI 테스트'],
  ['integration', '연동 테스트'],
  ['info', '정보']
]

/** 줄바꿈 텍스트를 경로 목록으로. 빈 줄과 앞뒤 공백은 버린다 */
function toList(text: string): string[] {
  return text.split('\n').map((l) => l.trim()).filter(Boolean)
}

function defaultsOf(workspace: Workspace | null) {
  return {
    defaultAgentKind: workspace?.defaultAgentKind ?? 'claude-code',
    defaultModelClaude: workspace?.defaultModelClaude ?? '',
    defaultModelOpencode: workspace?.defaultModelOpencode ?? '',
    defaultEffortClaude: workspace?.defaultEffortClaude ?? '',
    defaultVariantOpencode: workspace?.defaultVariantOpencode ?? '',
    defaultPermission: workspace?.defaultPermission ?? 'edit'
  }
}

function pathsOf(workspace: Workspace | null) {
  return { claudePath: workspace?.claudePath ?? '', opencodePath: workspace?.opencodePath ?? '' }
}

interface WorkspaceEdits {
  defaults?: Partial<ReturnType<typeof defaultsOf>>
  paths?: Partial<ReturnType<typeof pathsOf>>
}

function draftOf(r: Repo): RepoDraft {
  return { name: r.name, path: r.path, description: r.description ?? '', agentEnv: r.agentEnv, setupCommand: r.setupCommand ?? '' }
}

export function SettingsPanel({
  workspaces, workspaceId, onSelectWorkspace, onWorkspaceSaved, queue, onChangeLimit,
  repos, reposLoaded = true, reposError, refreshRepos, mcpStatus
}: {
  /** App이 useWorkspaces()로 한 번만 조회해 내려준다 — 여기서 따로 조회하면
   *  사이드바에서 만든 workspace를 이 화면이 모르는 상태가 생긴다(App.tsx의 주석). */
  workspaces: Workspace[]
  /** 설정 화면에서 고른 workspace. */
  workspaceId: string | null
  onSelectWorkspace: (id: string | null) => void
  /** 저장이 끝나면 부른다. App이 목록을 다시 읽어야 RunPanel이 새 기본값을 쓴다. */
  onWorkspaceSaved: () => void
  /**
   * 전역 실행 슬롯 스냅샷. App이 useQueue()로 한 번만 받아 도크와 여기에 같이
   * 내려준다 — 상한은 도크의 슬롯 표시기에도 있고(spec FR-7), 둘이 같은 스냅샷을
   * 봐야 한쪽에서 바꾼 값이 다른 쪽에 곧바로 보인다. 아직 못 받았으면 null.
   */
  queue: QueueSnapshot | null
  /** 상한을 바꾼다. 실패는 던진다 — 이 화면은 그 이유를 칸 옆에 보여준다(FR-12). */
  onChangeLimit: (n: number) => Promise<void>
  /** 설정에서 고른 workspace의 repo. */
  repos: Repo[]
  reposLoaded?: boolean
  reposError?: string | null
  /** 저장 뒤 부른다 — RepoStrip과 실행 패널의 cwd 목록이 새 경로를 봐야 한다. */
  refreshRepos: () => Promise<void>
  /** MCP 서버 상태. 사이드바 하단 줄과 같은 인스턴스(App의 useMcpStatus)를 본다. */
  mcpStatus: McpStatus
}) {
  const client = useClient()
  const [tab, setTab] = useState<SettingsTab>('app')
  const [testAppPaths, setTestAppPaths] = useState(false)
  const integration = useIntegrationTest()

  const [claude, setClaude] = useState('')
  const [opencode, setOpencode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const workspace = workspaces.find((w) => w.id === workspaceId) ?? null
  const activeWorkspaceId = useRef(workspace?.id)
  activeWorkspaceId.current = workspace?.id
  const [workspaceEdits, setWorkspaceEdits] = useState<Record<string, WorkspaceEdits>>({})
  // 저장 응답을 바로 보여준다. App이 목록을 갱신하면 새 목록이 기준이 된다.
  const [lastSave, setLastSave] = useState<{ source: Workspace; updated: Workspace } | null>(null)
  const savedWorkspace = lastSave && lastSave.source === workspace ? lastSave.updated : workspace
  const edits = workspace ? workspaceEdits[workspace.id] : undefined
  const defaults = { ...defaultsOf(savedWorkspace), ...edits?.defaults }
  const { defaultAgentKind: agentKind, defaultModelClaude: modelClaude, defaultModelOpencode: modelOpencode,
    defaultEffortClaude: effortClaude, defaultVariantOpencode: variantOpencode, defaultPermission: permission } = defaults
  const paths = { ...pathsOf(savedWorkspace), ...edits?.paths }
  const { claudePath, opencodePath } = paths
  const [defaultsError, setDefaultsError] = useState<string | null>(null)
  const [defaultsBusy, setDefaultsBusy] = useState(false)
  const [pathsError, setPathsError] = useState<string | null>(null)
  const [pathsBusy, setPathsBusy] = useState(false)

  function editWorkspace<K extends keyof WorkspaceEdits>(section: K, patch: WorkspaceEdits[K]) {
    if (!workspace) return
    const { id } = workspace
    setWorkspaceEdits((prev) => ({
      ...prev, [id]: { ...prev[id], [section]: { ...prev[id]?.[section], ...patch } }
    }))
  }

  function workspaceSaved(source: Workspace, updated: Workspace, section: keyof WorkspaceEdits) {
    setLastSave({ source, updated })
    setWorkspaceEdits((prev) => {
      if (prev[source.id]?.[section] !== edits?.[section]) return prev
      return { ...prev, [source.id]: { ...prev[source.id], [section]: undefined } }
    })
    onWorkspaceSaved()
  }

  // 앱 탭의 CLI 기본 경로 (docs/sdlc/agent-path-default/). 저장된 값은 실행 탭의 빈 칸이 "지금 무엇을
  // 따르는지" 말하는 데도 쓴다 — 초안이 아니라 저장된 값이어야 한다(아직 저장하지 않은 글자를 따르는 게 아니다).
  const [appPaths, setAppPaths] = useState<AgentPaths | null>(null)
  const [appClaudePath, setAppClaudePath] = useState('')
  const [appOpencodePath, setAppOpencodePath] = useState('')
  const [appPathsError, setAppPathsError] = useState<string | null>(null)
  const [appPathsBusy, setAppPathsBusy] = useState(false)
  // 앱 탭의 터미널 셸 (docs/sdlc/code-editor/terminal-spec.md FR-11). 저장된 값의 `resolved`가 빈 칸의 placeholder다.
  const [terminalShell, setTerminalShell] = useState<TerminalShellSetting | null>(null)
  const [terminalShellDraft, setTerminalShellDraft] = useState('')
  const [terminalShellError, setTerminalShellError] = useState<string | null>(null)
  const [terminalShellBusy, setTerminalShellBusy] = useState(false)
  // 처음 읽기는 기본 셸을 찾느라 PATH를 훑어 느리다 — 그 사이 사람이 칸을 고쳤거나 저장했으면 늦게 온 응답이 덮지 않는다
  const terminalShellTouched = useRef(false)
  // WSL (docs/sdlc/wsl-support/). 배포판 목록은 마운트 때 한 번 — `supported`가 false면 repo 탭의 라디오와 WSL 탭을 그리지
  // 않는다(FR-4). WSL 탭의 두 칸(wsl-repo-setup FR-8)의 초안도 다른 절과 같이 여기 있다(FR-11).
  const [wsl, setWsl] = useState<WslDistros | null>(null)
  const [wslListing, setWslListing] = useState(false)
  const [wslClaudePathDraft, setWslClaudePathDraft] = useState('')
  const [savedWslPath, setSavedWslPath] = useState('')
  const [wslClaudePathError, setWslClaudePathError] = useState<string | null>(null)
  const [wslClaudePathBusy, setWslClaudePathBusy] = useState(false)
  const [wslRootsDraft, setWslRootsDraft] = useState('')
  const [wslRootsError, setWslRootsError] = useState<string | null>(null)
  const [wslRootsBusy, setWslRootsBusy] = useState(false)
  // WSL 탭의 `repo 탭에서 열기`가 고른 repo (wsl-repo-setup FR-9) — repo 탭이 그 덩어리에 포커스를 준 뒤 치운다
  const [focusRepoId, setFocusRepoId] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    client.wsl.listDistros()
      .then((next) => { if (alive) setWsl(next) })
      .catch(() => { if (alive) setWsl({ supported: false, distros: [], defaultDistro: null, reason: '목록을 얻지 못했습니다' }) })
    client.settings.wslClaudePath()
      .then((path) => {
        if (!alive) return
        setSavedWslPath(path ?? '')
        setWslClaudePathDraft(path ?? '')
      })
      .catch((err: unknown) => { if (alive) setWslClaudePathError(err instanceof Error ? err.message : String(err)) })
    client.settings.wslGlobalRoots()
      .then((roots) => { if (alive) setWslRootsDraft(roots.join('\n')) })
      .catch((err: unknown) => { if (alive) setWslRootsError(err instanceof Error ? err.message : String(err)) })
    return () => { alive = false }
  }, [client])

  async function saveWslClaudePath(): Promise<void> {
    setWslClaudePathBusy(true)
    setWslClaudePathError(null)
    try {
      const saved = (await client.settings.setWslClaudePath(wslClaudePathDraft)) ?? ''
      setSavedWslPath(saved)
      setWslClaudePathDraft(saved)
      const id = activeWorkspaceId.current
      if (id) await refreshProbes(id)
    } catch (err) {
      setWslClaudePathError(err instanceof Error ? err.message : String(err))
    } finally {
      setWslClaudePathBusy(false)
    }
  }

  async function saveWslRoots(): Promise<void> {
    setWslRootsBusy(true)
    setWslRootsError(null)
    try {
      setWslRootsDraft((await client.settings.setWslGlobalRoots(toList(wslRootsDraft))).join('\n'))
    } catch (err) {
      setWslRootsError(err instanceof Error ? err.message : String(err))
    } finally {
      setWslRootsBusy(false)
    }
  }

  /**
   * WSL 탭의 `다시 확인` (wsl-repo-setup FR-8) — 배포판 목록과 CLI 상태를 다시 묻는다. 배포판을 깐 뒤 앱을 다시 켜지 않아도 되게.
   * 목록을 못 얻으면 지금 목록을 지우지 않고 이유만 바꾼다 — `supported`가 false로 떨어지면 보고 있던 탭이 사라진다.
   */
  async function refreshWsl(): Promise<void> {
    setWslListing(true)
    try {
      const listed = client.wsl.listDistros()
        .then((next) => setWsl(next))
        .catch((err: unknown) => setWsl((prev) => prev && { ...prev, reason: err instanceof Error ? err.message : String(err) }))
      await Promise.all([listed, workspace ? refreshProbes(workspace.id) : Promise.resolve()])
    } finally {
      setWslListing(false)
    }
  }

  /** WSL 탭의 `repo 탭에서 열기` (FR-9) */
  function openRepoInTab(repoId: string): void {
    setFocusRepoId(repoId)
    setTab('repo')
  }

  const [agents, setAgents] = useState<AgentStatuses | null>(null)
  // 느린 칸은 따로 담는다 — 빠른 칸이 그것을 기다리면 workspace를 고를 때마다
  // 실행 파일 줄까지 1초씩 비어 있게 된다 (docs/sdlc/agent-setup/ FR-7).
  const [probes, setProbes] = useState<AgentProbes | null>(null)
  const [probing, setProbing] = useState(false)

  // repo 탭의 초안. 탭 컴포넌트가 아니라 여기 있어야 탭을 옮겨도 남는다(FR-11).
  const [repoDrafts, setRepoDrafts] = useState<Record<string, RepoDraft>>({})
  const [repoErrors, setRepoErrors] = useState<Record<string, string>>({})
  const [repoBusyId, setRepoBusyId] = useState<string | null>(null)
  // 마지막으로 초안을 만들 때 본 행. 행이 바뀐 repo만 초안을 다시 세운다 — 목록을
  // 다시 읽을 때마다 전부 세우면 다른 줄에서 고치던 값이 지워진다.
  const seededRef = useRef<Record<string, Repo>>({})
  useEffect(() => {
    const changed: Record<string, RepoDraft> = {}
    for (const repo of repos) {
      const seen = seededRef.current[repo.id]
      if (!seen || seen.name !== repo.name || seen.path !== repo.path || seen.description !== repo.description
        || seen.agentEnv !== repo.agentEnv || seen.setupCommand !== repo.setupCommand) {
        changed[repo.id] = draftOf(repo)
      }
      seededRef.current[repo.id] = repo
    }
    setRepoDrafts((prev) => ({ ...prev, ...changed }))
  }, [repos])

  function changeRepoDraft(id: string, patch: Partial<RepoDraft>) {
    setRepoDrafts((prev) => ({ ...prev, [id]: { ...prev[id]!, ...patch } }))
  }

  async function saveRepo(id: string): Promise<void> {
    const draft = repoDrafts[id]
    const before = repos.find((r) => r.id === id)
    if (!draft || !before || repoBusyId !== null) return
    setRepoBusyId(id)
    setRepoErrors((prev) => { const next = { ...prev }; delete next[id]; return next })
    try {
      // 다섯을 전부 보낸다 — 바뀐 것만 고르면 "무엇이 덮이는지"가 흐려진다(updateDefaults와 같은 규칙).
      const updated = await client.repos.update({
        id, name: draft.name, path: draft.path, description: draft.description.trim() || null, agentEnv: draft.agentEnv,
        setupCommand: draft.setupCommand.trim() || null
      })
      await refreshRepos()
      // 실행 환경이나 경로가 바뀌면 실행 탭의 CLI 상태가 다른 claude·다른 cwd를 봐야 한다 — core는 캐시를 비웠지만(wsl-support
      // FR-3) 화면은 workspace를 고를 때만 다시 묻는다. 그대로 두면 방금 WSL로 바꾼 repo의 WSL 줄이 무엇이 다시 묻게 할 때까지
      // "확인 중"이다(2026-10-12 실측: 27초·62초·90초 넘게).
      if (workspace && (updated.agentEnv !== before.agentEnv || updated.path !== before.path)) {
        void check(workspace.id)
        void probe(workspace.id)
      }
    } catch (err) {
      // 입력은 지우지 않는다(FR-12). 없는 경로를 넣었다면 그 문장이 그대로 보인다.
      setRepoErrors((prev) => ({ ...prev, [id]: err instanceof Error ? err.message : String(err) }))
    } finally {
      setRepoBusyId(null)
    }
  }

  // 정보 탭. 마운트 때 한 번 읽는다 — 글로벌 경로와 같은 이유다.
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [infoError, setInfoError] = useState<string | null>(null)
  const [revealError, setRevealError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    client.app.info()
      .then((next) => { if (alive) setInfo(next) })
      .catch((err: unknown) => {
        if (alive) setInfoError(err instanceof Error ? err.message : String(err))
      })
    return () => { alive = false }
  }, [client])

  async function reveal(target: RevealTarget): Promise<void> {
    setRevealError(null)
    try {
      await client.app.reveal(target)
    } catch (err) {
      // 조용히 아무 일도 안 일어나면 탐색기가 없는 것인지 버튼이 죽은 것인지 모른다.
      setRevealError(err instanceof Error ? err.message : String(err))
    }
  }

  const [limitDraft, setLimitDraft] = useState('')
  const [limitError, setLimitError] = useState<string | null>(null)
  const [limitBusy, setLimitBusy] = useState(false)
  // 성공한 저장은 event:queueUpdate로 돌아와 queue prop을 바꾼다 — 도크에서 바꾼
  // 값도 같은 길로 온다. 그래서 칸은 자기 결과가 아니라 스냅샷을 따른다.
  const limit = queue?.limit
  useEffect(() => {
    if (limit !== undefined) setLimitDraft(String(limit))
  }, [limit])

  // 노는 agent 프로세스의 유지 시간 (docs/sdlc/agent-sessions/ FR-27). 저장된 값(`idle`)과 고치는 글(`idleDraft`)을 따로 쥔다
  const [idle, setIdle] = useState<number | null>(null)
  const [idleDraft, setIdleDraft] = useState('')
  const [idleError, setIdleError] = useState<string | null>(null)
  const [idleBusy, setIdleBusy] = useState(false)
  // 읽기가 돌아오기 전에 사람이 손댔으면 그 글을 덮지 않는다 (터미널 셸 칸과 같은 규칙)
  const idleTouched = useRef(false)

  const applyIdle = useCallback((minutes: number) => {
    setIdle(minutes)
    setIdleDraft(String(minutes))
  }, [])

  useEffect(() => {
    let alive = true
    client.settings.sessionIdleMinutes()
      .then((minutes) => { if (alive && !idleTouched.current) applyIdle(minutes) })
      .catch((err: unknown) => {
        if (alive) setIdleError(err instanceof Error ? err.message : String(err))
      })
    return () => { alive = false }
  }, [client, applyIdle])

  // 인박스의 AI 요약을 쓰는 Claude 모델 (docs/sdlc/inbox-summary/ FR-12)
  const [summaryModel, setSummaryModel] = useState<string | null>(null)
  const [summaryModelDraft, setSummaryModelDraft] = useState('')
  const [summaryModelError, setSummaryModelError] = useState<string | null>(null)
  const [summaryModelBusy, setSummaryModelBusy] = useState(false)

  useEffect(() => {
    let alive = true
    client.settings.summaryModel()
      .then((model) => { if (alive) { setSummaryModel(model); setSummaryModelDraft(model) } })
      .catch((err: unknown) => { if (alive) setSummaryModelError(err instanceof Error ? err.message : String(err)) })
    return () => { alive = false }
  }, [client])

  // 맡긴 이슈의 두 절 (docs/sdlc/delegated-issues/ FR-32·33) — 초안은 여기서 쥔다(탭을 옮겨도 남는다, FR-11). 절 컴포넌트는 그리기만 한다.
  const delegationModel = useModelSetting('delegation')
  const homeModel = useModelSetting('home')
  const delegationPolicy = useDelegationPolicySetting(workspace?.id ?? null)

  async function saveSummaryModel(): Promise<void> {
    setSummaryModelError(null)
    setSummaryModelBusy(true)
    try {
      const saved = await client.settings.setSummaryModel(summaryModelDraft)
      setSummaryModel(saved)
      setSummaryModelDraft(saved)
    } catch (err) {
      setSummaryModelError(err instanceof Error ? err.message : String(err))
    } finally {
      setSummaryModelBusy(false)
    }
  }

  async function saveIdle(): Promise<void> {
    const text = idleDraft.trim()
    const n = Number(text)
    setIdleError(null)
    // 빈 칸은 0이 아니다 — Number('')가 0이라 그대로 두면 칸을 비운 사람이 "곧바로 내림"을 저장한다
    if (text === '' || !Number.isInteger(n) || n < 0 || n > SESSION_IDLE_MAX_MINUTES) {
      setIdleError(`유지 시간은 0~${SESSION_IDLE_MAX_MINUTES}분의 정수여야 합니다`)
      return
    }
    setIdleBusy(true)
    try {
      idleTouched.current = false
      applyIdle(await client.settings.setSessionIdleMinutes(n))
    } catch (err) {
      // 입력은 지우지 않는다 — 다른 절과 같은 규칙이다
      setIdleError(err instanceof Error ? err.message : String(err))
    } finally {
      setIdleBusy(false)
    }
  }

  /**
   * 마지막으로 보낸 조회만 화면에 반영한다. workspace를 빠르게 옮기면 앞선
   * 조회가 늦게 도착해 다른 workspace의 결과를 덮어쓴다 — 없는 경로를 고쳤는데
   * 계속 빨간 줄이 남아 있는 것처럼 보인다.
   */
  const checkSeq = useRef(0)
  const check = useCallback(async (id: string) => {
    if (id !== activeWorkspaceId.current) return
    const seq = ++checkSeq.current
    try {
      const next = await client.workspaces.checkAgents(id)
      if (seq === checkSeq.current && id === activeWorkspaceId.current) setAgents(next)
    } catch (err) {
      // 조회 실패는 저장 오류와 같은 자리에 둔다 — 둘 다 "CLI 경로" 절의 일이다.
      if (seq === checkSeq.current && id === activeWorkspaceId.current) {
        setAgents(null)
        setPathsError(err instanceof Error ? err.message : String(err))
      }
    }
  }, [client])

  /**
   * 느린 칸 — 인증과 모델. `check`와 **따로** 돈다.
   *
   * 늦게 온 결과가 최신을 덮지 않도록 순번을 따로 쥔다(`check`와 같은 가드).
   * workspace를 빠르게 옮기면 앞선 조회가 1초 뒤에 도착해 다른 workspace의
   * 상태를 덮어쓴다.
   *
   * **실패해도 화면을 비우지 않는다** — 빠른 칸은 이미 그려져 있고, 이 칸만
   * "확인할 수 없음"으로 남는다(FR-6).
   */
  const probeSeq = useRef(0)
  const probe = useCallback(async (id: string, refresh = false) => {
    if (id !== activeWorkspaceId.current) return
    const seq = ++probeSeq.current
    setProbing(true)
    try {
      const next = await client.workspaces.probeAgents(id, refresh)
      if (seq === probeSeq.current && id === activeWorkspaceId.current) setProbes(next)
    } catch {
      // core가 이미 어떤 실패도 unknown으로 돌려주므로 여기 오는 것은 IPC 자체가
      // 끊긴 경우다. 그때는 아무 말도 지어내지 않고 비워 둔다 — 화면은 "확인 중"
      // 대신 "아직 확인하지 않았습니다"로 돌아간다.
      if (seq === probeSeq.current && id === activeWorkspaceId.current) setProbes(null)
    } finally {
      if (seq === probeSeq.current && id === activeWorkspaceId.current) setProbing(false)
    }
  }, [client])

  /** `다시 확인` — 캐시를 버리고 빠른 칸까지 전부 다시 본다 */
  const refreshProbes = useCallback(async (id: string) => {
    await Promise.all([check(id), probe(id, true)])
  }, [check, probe])

  // workspace가 바뀌면 앞 workspace의 진단과 오류를 비운다. 입력은 workspace별로 보관한다.
  const selectedWorkspaceId = workspace?.id
  useEffect(() => {
    setAgents(null)
    setProbes(null)
    setProbing(false)
    setDefaultsError(null)
    setPathsError(null)
    setFocusRepoId(null)
  }, [selectedWorkspaceId])

  useEffect(() => {
    if (!workspace) return
    // 저장하기 전에도 지금 무엇이 잡히는지 보여야 한다 — 이 절에 오는 사람은
    // 대개 실행이 "찾을 수 없습니다"로 막혀서 온 사람이다 (설계 §595).
    void check(workspace.id)
    // 느린 칸도 자동으로 돈다. 사용자가 버튼을 눌러야만 보인다면 "대화 전에
    // 무엇이 붙는지 안다"는 약속이 성립하지 않는다 — 누르는 것을 잊는다.
    void probe(workspace.id)
  }, [workspace, check, probe])

  const [savedRoots, setSavedRoots] = useState<{ claude: string; opencode: string } | null>(null)
  const apply = useCallback((roots: GlobalRoots) => {
    setClaude(roots.claude.join('\n'))
    setOpencode(roots.opencode.join('\n'))
    setSavedRoots({ claude: roots.claude.join('\n'), opencode: roots.opencode.join('\n') })
  }, [])

  // 어느 탭이 열려 있든 마운트 때 한 번 읽는다 — 앱 탭을 열었을 때 이미 채워져 있고,
  // 탭을 오가도 다시 읽지 않는다(읽으면 고치던 값이 덮인다).
  useEffect(() => {
    let alive = true
    client.settings.globalRoots()
      .then((roots) => { if (alive) apply(roots) })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err))
      })
    return () => { alive = false }
  }, [client, apply])

  const applyAppPaths = useCallback((paths: AgentPaths) => {
    setAppPaths(paths)
    setAppClaudePath(paths.claude ?? '')
    setAppOpencodePath(paths.opencode ?? '')
  }, [])

  // 글로벌 경로와 같은 이유로 마운트 때 한 번 읽는다 — 실행 탭이 먼저 열려도 안내에 써야 한다.
  useEffect(() => {
    let alive = true
    client.settings.agentPaths()
      .then((paths) => { if (alive) applyAppPaths(paths) })
      .catch((err: unknown) => {
        if (alive) setAppPathsError(err instanceof Error ? err.message : String(err))
      })
    return () => { alive = false }
  }, [client, applyAppPaths])

  const applyTerminalShell = useCallback((setting: TerminalShellSetting) => {
    setTerminalShell(setting)
    setTerminalShellDraft(setting.path ?? '')
  }, [])

  useEffect(() => {
    let alive = true
    client.settings.terminalShell()
      .then((setting) => { if (alive && !terminalShellTouched.current) applyTerminalShell(setting) })
      .catch((err: unknown) => {
        if (alive) setTerminalShellError(err instanceof Error ? err.message : String(err))
      })
    return () => { alive = false }
  }, [client, applyTerminalShell])

  async function saveTerminalShell(): Promise<void> {
    terminalShellTouched.current = true
    setTerminalShellBusy(true)
    setTerminalShellError(null)
    try {
      applyTerminalShell(await client.settings.setTerminalShell(terminalShellDraft))
    } catch (err) {
      // 입력은 지우지 않는다 — 다른 절과 같은 규칙이다
      setTerminalShellError(err instanceof Error ? err.message : String(err))
    } finally {
      setTerminalShellBusy(false)
    }
  }

  async function saveAppPaths(): Promise<void> {
    setAppPathsBusy(true)
    setAppPathsError(null)
    try {
      // 둘을 함께 보낸다 — 부분 갱신을 받지 않는다(updatePaths와 같은 규칙).
      applyAppPaths(await client.settings.setAgentPaths({ claude: appClaudePath, opencode: appOpencodePath }))
      // 예외를 두지 않은 workspace는 잡히는 실행 파일이 바뀐다 — 실행 탭의 상태를 다시 본다.
      const id = activeWorkspaceId.current
      if (id) await refreshProbes(id)
    } catch (err) {
      // 입력은 지우지 않는다 — 다른 절과 같은 규칙이다.
      setAppPathsError(err instanceof Error ? err.message : String(err))
    } finally {
      setAppPathsBusy(false)
    }
  }

  /** 실행 탭 빈 칸의 안내 — 비워 두면 무엇을 따르는지 말한다 */
  function inheritedHint(path: string | null | undefined): string {
    return path ? `앱 기본값: ${path}` : '앱 기본값 따름 (PATH에서 찾기)'
  }

  async function save(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      // 돌려받은 값으로 다시 채운다 — core가 빈 목록을 기본값으로 되돌리므로
      // 저장 결과가 입력과 다를 수 있다.
      apply(await client.settings.setGlobalRoots({
        claude: toList(claude), opencode: toList(opencode)
      }))
    } catch (err) {
      // 입력은 지우지 않는다. 실패했는데 지우면 다시 타이핑해야 한다.
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function saveDefaults(): Promise<void> {
    if (!workspace || defaultsBusy || pathsBusy) return
    setDefaultsBusy(true)
    setDefaultsError(null)
    try {
      // 돌려받은 값으로 다시 채운다 — core가 공백을 다듬고 빈 칸을 null로 돌리므로
      // 저장 결과가 입력과 다를 수 있다. 글로벌 경로 쪽과 같은 이유다.
      const updated = await client.workspaces.updateDefaults({ id: workspace.id, ...defaults })
      workspaceSaved(workspace, updated, 'defaults')
    } catch (err) {
      // 입력은 지우지 않는다. 실패했는데 지우면 다시 타이핑해야 한다.
      setDefaultsError(err instanceof Error ? err.message : String(err))
    } finally {
      setDefaultsBusy(false)
    }
  }

  /**
   * 전체 허용으로 **올리는** 중인가. 이미 전체 허용인 workspace를 다시 저장하는
   * 것은 바꾸는 것이 아니다 (전체 설계 §403).
   */
  const raisingToFull = permission === 'full' && savedWorkspace?.defaultPermission !== 'full'

  // 절마다 "바뀐 것이 있는가" (docs/sdlc/ux-polish/ FR-11). 저장은 절마다 따로인 채다 — 버튼이 활성인 절만 저장할 것이 있다.
  // 비교 상대는 **저장된 값**이다(초안이 아니라) — 돌려받은 값으로 칸을 다시 채우는 규칙 그대로다.
  const defaultsDirty = workspace !== null && (
    agentKind !== savedWorkspace?.defaultAgentKind
    || modelClaude !== (savedWorkspace?.defaultModelClaude ?? '')
    || modelOpencode !== (savedWorkspace?.defaultModelOpencode ?? '')
    || effortClaude !== (savedWorkspace?.defaultEffortClaude ?? '')
    || variantOpencode !== (savedWorkspace?.defaultVariantOpencode ?? '')
    || permission !== savedWorkspace?.defaultPermission
  )
  const pathsDirty = workspace !== null && (
    claudePath !== (savedWorkspace?.claudePath ?? '') || opencodePath !== (savedWorkspace?.opencodePath ?? '')
  )
  const appPathsDirty = appPaths !== null && (
    appClaudePath !== (appPaths.claude ?? '') || appOpencodePath !== (appPaths.opencode ?? '')
  )
  const terminalShellDirty = terminalShell !== null && terminalShellDraft !== (terminalShell.path ?? '')
  const rootsDirty = savedRoots !== null && (claude !== savedRoots.claude || opencode !== savedRoots.opencode)
  const limitDirty = queue !== null && limitDraft !== String(queue.limit)
  const idleDirty = idle !== null && idleDraft.trim() !== String(idle)

  async function savePaths(): Promise<void> {
    if (!workspace || defaultsBusy || pathsBusy) return
    setPathsBusy(true)
    setPathsError(null)
    try {
      const updated = await client.workspaces.updatePaths({ id: workspace.id, ...paths })
      workspaceSaved(workspace, updated, 'paths')
      // 저장 자체는 경로가 쓸 만한지 보지 않는다(저장소 주석) — 판정은 실행을
      // 막는 것과 같은 preflight의 몫이고, 그 결과를 바로 여기에 보여준다.
      await check(workspace.id)
    } catch (err) {
      setPathsError(err instanceof Error ? err.message : String(err))
    } finally {
      setPathsBusy(false)
    }
  }

  async function saveLimit(): Promise<void> {
    const n = Number(limitDraft)
    setLimitError(null)
    // 저장소도 같은 검사를 하지만(setting.ts의 isValidLimit) IPC를 타기 전에 막는다 —
    // 숫자 칸에 0을 넣고 저장을 눌렀는데 아무 일도 없는 것처럼 보이면 안 된다.
    if (!Number.isInteger(n) || n < 1) {
      setLimitError('상한은 1 이상의 정수여야 합니다')
      return
    }
    setLimitBusy(true)
    try {
      await onChangeLimit(n)
    } catch (err) {
      // 입력은 지우지 않는다 — 글로벌 경로·기본값 저장과 같은 규칙이다.
      setLimitError(err instanceof Error ? err.message : String(err))
    } finally {
      setLimitBusy(false)
    }
  }

  const testing = tab === 'test' || tab === 'integration'
  const workspaceTab = tab === 'run' || tab === 'repo' || tab === 'wsl' || testing
  const testWorkspace = testAppPaths ? null : workspace
  const scopedWorkspace = testing ? testWorkspace : workspace
  const workspaceSaving = defaultsBusy || pathsBusy

  function showTab(next: SettingsTab) {
    if ((next === 'test' || next === 'integration') && !testing) setTestAppPaths(next === 'test' && tab === 'app')
    setTab(next)
  }

  return (
    <div className="settings">
      <h2>설정</h2>

      <div className="settings-toolbar">
        <div className="settings-tabs" role="tablist" aria-label="설정 탭">
          {TABS.filter(([id]) => id !== 'wsl' || wsl?.supported).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`settings-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`settings-panel-${id}`}
              className={tab === id ? 'settings-tab settings-tab-selected' : 'settings-tab'}
              onClick={() => showTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="settings-field settings-workspace">
          워크스페이스
          <select
            value={workspaceTab ? scopedWorkspace?.id ?? '' : ''}
            disabled={workspaces.length === 0 || workspaceSaving || repoBusyId !== null || (tab === 'integration' && integration.busy)}
            onChange={(e) => {
              if (testing) {
                setTestAppPaths(!e.target.value)
                if (e.target.value) onSelectWorkspace(e.target.value)
                return
              }
              onSelectWorkspace(e.target.value || null)
              if (!workspaceTab) setTab('run')
            }}
          >
            <option value="">{tab === 'integration' ? '홈 대화' : tab === 'test' ? '앱 기본값' : workspaces.length > 0 ? '워크스페이스 선택' : '등록된 워크스페이스 없음'}</option>
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
      </div>

      {/* 열린 탭의 내용만 그린다. state는 위에 있으므로 그리지 않는 탭의 입력도 살아
          있다 — 감추는 대신 언마운트하는 이유는 화면에 없는 입력이 getByLabelText
          같은 조회에 잡혀 같은 라벨끼리 부딪히지 않게 하려는 것이다. */}
      <div
        role="tabpanel"
        id={`settings-panel-${tab}`}
        aria-labelledby={`settings-tab-${tab}`}
        className="settings-tabpanel"
      >
        {tab === 'run' && (
          <>
            {defaultsError && <div role="alert" className="form-error">{defaultsError}</div>}
            {!workspace ? (
              <p className="settings-hint">위에서 워크스페이스를 선택하면 실행 기본값을 정할 수 있습니다.</p>
            ) : (
              <>
                <p className="settings-scope">
                  <strong>{workspace.name}</strong> — 이 workspace에만 적용됩니다.
                </p>

                <h3>실행 기본값</h3>
                <p className="settings-hint">
                  새 실행이 이 값으로 시작합니다. 실행 패널에서 바꾼 것은 그 실행에만 적용됩니다.
                  모델을 비우면 CLI 자신의 기본값을 씁니다.
                </p>

                <label className="settings-field">
                  기본 agent
                  <select
                    aria-label="기본 agent"
                    value={agentKind}
                    onChange={(e) => editWorkspace('defaults', { defaultAgentKind: e.target.value as AgentKind })}
                  >
                    {/* 실행 패널과 같은 표다 (docs/sdlc/conversation-timeline/ spec FR-46). */}
                    {AGENT_KINDS.map((kind) => (
                      <option key={kind} value={kind}>{AGENT_LABELS[kind]}</option>
                    ))}
                  </select>
                </label>

                {/* 모델 칸이 둘인 것은 두 CLI의 지정 형식이 다르기 때문이다 — 하나로 합치면
                    agent를 바꾼 순간 상대가 모르는 이름이 넘어간다 (전체 설계 §199).
                    effort/variant가 둘인 것도 **같은 이유다.** */}
                <div className="settings-grid">
                <ModelField
                  agentKind="claude-code"
                  label="Claude Code 기본 모델"
                  value={modelClaude}
                  onChange={(value) => editWorkspace('defaults', { defaultModelClaude: value })}
                  probed={probes?.['claude-code'].models}
                  resolved={probes?.['claude-code'].model ?? null}
                />

                <ModelField
                  agentKind="opencode"
                  label="OpenCode 기본 모델"
                  value={modelOpencode}
                  onChange={(value) => editWorkspace('defaults', { defaultModelOpencode: value })}
                  probed={probes?.opencode.models}
                  resolved={probes?.opencode.model ?? null}
                />
                </div>

                <div className="settings-grid">
                {/* claude는 다섯 단계가 정해져 있다(`--help`가 열거한다). */}
                <label className="settings-field">
                  Claude Code 기본 effort
                  <select
                    aria-label="Claude Code 기본 effort"
                    value={effortClaude}
                    onChange={(e) => editWorkspace('defaults', { defaultEffortClaude: e.target.value })}
                  >
                    {/* 목록에 없는 값(DB를 손으로 고친 경우)을 잃지 않는다 — select에
                        없는 값을 주면 브라우저가 ''로 정규화해 문제가 화면에서 사라진다.
                        작업 디렉토리 칸이 없는 경로를 보여주는 것과 같은 규칙이다. */}
                    {effortClaude && !EFFORT_OPTIONS.some((o) => o.value === effortClaude) && (
                      <option value={effortClaude}>{effortClaude} (표에 없는 값)</option>
                    )}
                    {EFFORT_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </label>

                {/* opencode의 variant는 provider마다 값이 달라 표로 묶을 수 없다 —
                    묶으면 그 표가 거짓말이 된다(FR-13). */}
                <label className="settings-field">
                  OpenCode 기본 variant
                  <input
                    aria-label="OpenCode 기본 variant"
                    value={variantOpencode}
                    placeholder={effortFieldOf('opencode').hint}
                    onChange={(e) => editWorkspace('defaults', { defaultVariantOpencode: e.target.value })}
                  />
                </label>
                </div>

                <label className="settings-field">
                  기본 권한
                  <select
                    aria-label="기본 권한"
                    value={permission}
                    onChange={(e) => editWorkspace('defaults', { defaultPermission: e.target.value as Permission })}
                  >
                    {(Object.keys(PERMISSION_LABELS) as Permission[]).map((value) => (
                      <option key={value} value={value}>{PERMISSION_LABELS[value]}</option>
                    ))}
                  </select>
                </label>

                {/* 전체 설계 §403: workspace 기본값을 전체 허용으로 바꾸는 것은 **별도
                    확인 절차**를 거친다. run 하나를 전체 허용으로 돌리는 것(실행 패널의
                    드롭다운)과 달리, 이 값은 앞으로의 모든 새 실행에 걸리기 때문이다.

                    이미 전체 허용인 workspace에서 모델만 고칠 때는 묻지 않는다 — §403이
                    말하는 것은 "바꾸는" 순간이고, 무관한 저장마다 확인을 요구하면
                    사람이 확인 자체를 읽지 않게 된다. */}
                {raisingToFull && !workspaceSaving ? (
                  <>
                    <p className="settings-warning">
                      전체 허용은 셸 명령까지 묻지 않고 승인합니다.
                      이 workspace의 <strong>앞으로의 모든 새 실행</strong>이 그렇게 시작합니다.
                    </p>
                    <ConfirmButton
                      key={workspace.id}
                      label="기본값 저장"
                      confirmLabel="전체 허용으로 저장합니다 — 한 번 더"
                      onConfirm={() => void saveDefaults()}
                    />
                  </>
                ) : (
                  <button type="button" disabled={workspaceSaving || !defaultsDirty} onClick={() => void saveDefaults()}>
                    기본값 저장
                  </button>
                )}

                <h3>CLI 경로 — 이 workspace만</h3>
                {pathsError && <div role="alert" className="form-error">{pathsError}</div>}
                <p className="settings-hint">
                  비워두면 앱 탭의 CLI 기본 경로를 따르고, 그것도 비었으면 PATH에서 찾습니다.
                  이 workspace만 다른 실행 파일을 쓸 때 절대 경로를 넣으세요.
                  {wsl?.supported && ' WSL repo에는 적용되지 않습니다 — 그쪽은 WSL 탭의 claude 경로입니다.'}
                </p>

                <div className="settings-grid">
                <label className="settings-field">
                  Claude Code 실행 파일
                  <input
                    aria-label="Claude Code 실행 파일"
                    value={claudePath}
                    placeholder={inheritedHint(appPaths?.claude)}
                    onChange={(e) => editWorkspace('paths', { claudePath: e.target.value })}
                  />
                </label>

                <label className="settings-field">
                  OpenCode 실행 파일
                  <input
                    aria-label="OpenCode 실행 파일"
                    value={opencodePath}
                    placeholder={inheritedHint(appPaths?.opencode)}
                    onChange={(e) => editWorkspace('paths', { opencodePath: e.target.value })}
                  />
                </label>
                </div>

                <button type="button" disabled={workspaceSaving || !pathsDirty} onClick={() => void savePaths()}>
                  CLI 경로 저장
                </button>
                <button type="button" className="settings-secondary cli-test-link" onClick={() => showTab('test')}>
                  터미널에서 테스트
                </button>

                {/* 실행 파일 칸은 실행을 막는 것과 **같은 판정**이다 — 따로 구현하면
                    여기는 초록인데 실행 버튼은 막히는 상태가 생긴다. 인증·모델은
                    그 뒤에 붙는 느린 칸이고 따로 조회한다(FR-1·FR-7). */}
                <AgentStatusList
                  statuses={agents}
                  probes={probes}
                  busy={probing}
                  onRefresh={() => { if (workspace) void refreshProbes(workspace.id) }}
                />

                <DelegationPolicySection
                  workspaceId={workspace.id}
                  policy={delegationPolicy.policy}
                  draft={delegationPolicy.draft}
                  dirty={delegationPolicy.dirty}
                  busy={delegationPolicy.busy}
                  error={delegationPolicy.error}
                  queueLimit={queue?.limit ?? null}
                  onEdit={delegationPolicy.edit}
                  onSave={() => void delegationPolicy.save()}
                />
              </>
            )}
          </>
        )}

        {tab === 'app' && (
          <>
            {error && <div role="alert" className="form-error">{error}</div>}
            <p className="settings-scope">이 장비 전체에 적용됩니다 — workspace와 무관합니다.</p>

            <h3>CLI 기본 경로</h3>
            {appPathsError && <div role="alert" className="form-error">{appPathsError}</div>}
            <p className="settings-hint">
              모든 workspace가 쓰는 실행 파일. 비워두면 PATH에서 찾습니다. 특정 workspace만 다르게 쓰려면
              실행 탭의 &quot;CLI 경로 — 이 workspace만&quot;에 넣으세요 — 그쪽이 이깁니다.
              {/* WSL 설정은 WSL 탭으로 옮겼다 (wsl-repo-setup FR-10) — 여기 찾으러 온 사람에게 길을 남긴다 */}
              {wsl?.supported && ' WSL repo의 claude는 WSL 탭에서 정합니다.'}
            </p>

            <div className="settings-grid">
            <label className="settings-field">
              Claude Code 기본 실행 파일
              <input
                aria-label="Claude Code 기본 실행 파일"
                value={appClaudePath}
                placeholder="PATH에서 찾기"
                onChange={(e) => setAppClaudePath(e.target.value)}
              />
            </label>

            <label className="settings-field">
              OpenCode 기본 실행 파일
              <input
                aria-label="OpenCode 기본 실행 파일"
                value={appOpencodePath}
                placeholder="PATH에서 찾기"
                onChange={(e) => setAppOpencodePath(e.target.value)}
              />
            </label>
            </div>

            <button type="button" disabled={appPathsBusy || !appPathsDirty} onClick={() => void saveAppPaths()}>
              CLI 기본 경로 저장
            </button>
            <button type="button" className="settings-secondary cli-test-link" onClick={() => showTab('test')}>
              터미널에서 테스트
            </button>

            <h3>터미널 셸</h3>
            {terminalShellError && <div role="alert" className="form-error">{terminalShellError}</div>}
            <p className="settings-hint">
              코드 칸의 터미널이 처음 열 때와 +로 띄울 셸. 비워두면 PowerShell 7(없으면 Windows PowerShell)이고, macOS·Linux는 로그인
              셸입니다. 바꾸면 다음에 뜨는 셸부터 적용됩니다 — 도는 셸은 터미널 칸의 &quot;셸 다시 시작&quot;으로 바꿉니다. 다른 셸은 터미널
              칸의 ▾에서 고릅니다.
            </p>
            <label className="settings-field">
              터미널 셸 실행 파일
              <input
                aria-label="터미널 셸 실행 파일"
                className="path-input"
                value={terminalShellDraft}
                // 저장된 경로가 없을 때만 resolved가 기본값이다 — 있으면 resolved는 그 경로 자체다
                placeholder={terminalShell && terminalShell.path === null ? `기본값: ${terminalShell.resolved}` : '비워두면 기본 셸'}
                onChange={(e) => { terminalShellTouched.current = true; setTerminalShellDraft(e.target.value) }}
              />
            </label>
            <button type="button" disabled={terminalShellBusy || !terminalShellDirty} onClick={() => void saveTerminalShell()}>
              터미널 셸 저장
            </button>

            <h3>글로벌 asset 경로</h3>
            <p className="settings-hint">
              한 줄에 경로 하나. 여기에 있는 skill과 agent가 목록에 함께 보입니다.
              비워두면 기본값으로 돌아갑니다.
              {wsl?.supported && ' WSL 안의 skill 경로는 WSL 탭에 있습니다.'}
            </p>

            <div className="settings-grid">
            <label className="settings-field">
              Claude Code 글로벌 경로
              <textarea
                aria-label="Claude Code 글로벌 경로"
                value={claude}
                rows={4}
                onChange={(e) => setClaude(e.target.value)}
              />
            </label>

            <label className="settings-field">
              OpenCode 글로벌 경로
              <textarea
                aria-label="OpenCode 글로벌 경로"
                value={opencode}
                rows={3}
                onChange={(e) => setOpencode(e.target.value)}
              />
            </label>
            </div>

            <button type="button" disabled={busy || !rootsDirty} onClick={() => void save()}>저장</button>

            {/* 스냅샷이 아직 없으면 칸을 열지 않는다 — 빈 칸에 저장을 누르게 두면
                무엇을 덮는지 모른 채 쓰게 된다. 도크의 슬롯 표시기도 같은 조건으로 숨는다. */}
            {queue && (
              <>
                <h3>동시 실행 상한</h3>
                {limitError && <div role="alert" className="form-error">{limitError}</div>}
                <p className="settings-hint">
                  한 번에 도는 실행의 수. 초과분은 슬롯이 나면 순서대로 시작합니다.
                  도크의 슬롯 표시기에서도 같은 값을 바꿀 수 있습니다.
                </p>
                <label className="settings-field">
                  동시 실행 상한
                  <input
                    aria-label="동시 실행 상한"
                    type="number"
                    min={1}
                    value={limitDraft}
                    onChange={(e) => setLimitDraft(e.target.value)}
                  />
                </label>
                <button type="button" disabled={limitBusy || !limitDirty} onClick={() => void saveLimit()}>
                  상한 저장
                </button>
              </>
            )}

            {/* 읽기 전에는 칸을 열지 않는다 — 빈 칸에 저장을 누르게 두지 않는다(동시 실행 상한과 같은 규칙) */}
            {(idle !== null || idleError) && (
              <>
                <h3>agent 프로세스</h3>
                {idleError && <div role="alert" className="form-error">{idleError}</div>}
                <p className="settings-hint">
                  대화마다 agent 프로세스가 턴 사이에 남아 다음 지시를 곧바로 받습니다. 이 시간 동안 지시가 없으면 내리고,
                  0이면 턴이 끝나는 대로 내립니다. 떠 있는 동안에는 그 작업 폴더를 옮기거나 지울 수 없습니다 — 대화를 끝내면
                  곧바로 내려갑니다. 바꾼 값은 다음에 끝나는 턴부터 따릅니다.
                </p>
                {idle !== null && (
                  <>
                    <label className="settings-field">
                      유지 시간(분)
                      <input
                        aria-label="유지 시간(분)"
                        type="number"
                        min={0}
                        max={SESSION_IDLE_MAX_MINUTES}
                        value={idleDraft}
                        onChange={(e) => { idleTouched.current = true; setIdleDraft(e.target.value) }}
                      />
                    </label>
                    <button type="button" disabled={idleBusy || !idleDirty} onClick={() => void saveIdle()}>
                      유지 시간 저장
                    </button>
                  </>
                )}
              </>
            )}

            {(summaryModel !== null || summaryModelError) && (
              <>
                <h3>인박스 AI 요약</h3>
                {summaryModelError && <div role="alert" className="form-error">{summaryModelError}</div>}
                <p className="settings-hint">
                  Claude Code로 요약할 때 쓰는 모델입니다. 비우면 haiku를 씁니다. OpenCode 대화는 그 워크스페이스의
                  OpenCode 기본 모델로 요약합니다. 요약은 인박스에서 버튼을 누를 때만 씁니다. 모든 대화를 한 agent로
                  요약하려면 인박스의 AI 요약 보기에서 요약 agent를 고르세요.
                </p>
                {summaryModel !== null && (
                  <>
                    <ModelField agentKind="claude-code" label="요약 모델" value={summaryModelDraft} onChange={setSummaryModelDraft} />
                    <button
                      type="button"
                      disabled={summaryModelBusy || summaryModelDraft.trim() === summaryModel}
                      onClick={() => void saveSummaryModel()}
                    >
                      요약 모델 저장
                    </button>
                  </>
                )}
              </>
            )}

            {([['delegation', delegationModel], ['home', homeModel]] as const).map(([kind, setting]) => (
              <ModelSettingSection
                key={kind}
                kind={kind}
                loaded={setting.loaded}
                hasSaved={setting.saved !== null}
                draft={setting.draft}
                dirty={setting.dirty}
                busy={setting.busy}
                error={setting.error}
                probed={probes?.opencode.models}
                onEdit={setting.edit}
                onSave={() => void setting.save()}
              />
            ))}
          </>
        )}

        {tab === 'repo' && (
          !workspace ? (
            <p className="settings-hint">위에서 워크스페이스를 선택하면 해당 repo를 관리할 수 있습니다.</p>
          ) : (
            <>
              <p className="settings-scope">
                <strong>{workspace.name}</strong> — 이 workspace에만 적용됩니다.
              </p>
              {reposError && <div role="alert" className="form-error">{reposError}</div>}
              {!reposLoaded && !reposError && <p role="status" className="settings-hint">repo 목록을 불러오는 중…</p>}
              {reposLoaded && <RepoTab
                repos={repos}
                drafts={repoDrafts}
                errors={repoErrors}
                busyId={repoBusyId}
                wsl={wsl}
                onChange={changeRepoDraft}
                onSave={(id) => void saveRepo(id)}
                focusRepoId={focusRepoId}
                onFocused={() => setFocusRepoId(null)}
              />}
            </>
          )
        )}

        {/* WSL (docs/sdlc/wsl-repo-setup/ FR-7·8) — 탭 컴포넌트는 그리기만 한다. 두 칸의 초안·저장은 여기 있다(FR-10). */}
        {tab === 'wsl' && wsl?.supported && (
          <WslTab
            wsl={wsl}
            workspace={workspace}
            repos={repos}
            statuses={agents}
            probes={probes}
            checking={wslListing || probing}
            onRefresh={() => void refreshWsl()}
            claudePath={{
              draft: wslClaudePathDraft, error: wslClaudePathError, busy: wslClaudePathBusy,
              onChange: setWslClaudePathDraft, onSave: () => void saveWslClaudePath()
            }}
            roots={{
              draft: wslRootsDraft, error: wslRootsError, busy: wslRootsBusy,
              onChange: setWslRootsDraft, onSave: () => void saveWslRoots()
            }}
            onOpenRepo={openRepoInTab}
          />
        )}

        {tab === 'test' && (
          <CliTestTab
            key={testWorkspace?.id ?? 'app'}
            workspace={testWorkspace}
            repos={testWorkspace ? repos : []}
            reposError={testWorkspace ? reposError : null}
            appVersion={info?.version}
            saving={appPathsBusy || pathsBusy || wslClaudePathBusy}
            dirty={appPathsDirty || (testWorkspace !== null && (pathsDirty || savedWslPath !== wslClaudePathDraft))}
          />
        )}

        {tab === 'integration' && (
          <IntegrationTestTab
            key={testWorkspace?.id ?? 'home'}
            test={integration}
            agents={testWorkspace ? agents : null}
            workspace={testWorkspace ? savedWorkspace : null}
            repos={testWorkspace ? repos : []}
            reposError={testWorkspace ? reposError : null}
            appVersion={info?.version}
            saving={appPathsBusy || workspaceSaving || wslClaudePathBusy || (!!testWorkspace && !reposLoaded)}
            dirty={appPathsDirty || (!!testWorkspace && (defaultsDirty || pathsDirty || savedWslPath !== wslClaudePathDraft))}
          />
        )}

        {tab === 'info' && (
          <>
            <p className="settings-scope">읽기 전용입니다.</p>
            <InfoTab
              info={info}
              infoError={infoError}
              revealError={revealError}
              mcpStatus={mcpStatus}
              onReveal={(target) => void reveal(target)}
            />
          </>
        )}
      </div>
    </div>
  )
}
