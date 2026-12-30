import { useEffect, useMemo, useState } from 'react'
import { Sidebar } from './components/Sidebar'
import { RepoStrip } from './components/RepoStrip'
import { IssuePanel } from './components/IssuePanel'
import { MemoPanel } from './components/MemoPanel'
import { AssetPanel } from './components/AssetPanel'
import { RightBar } from './components/RightBar'
import { SettingsPanel } from './components/SettingsPanel'
import { AgentActivityPanel } from './components/AgentActivityPanel'
import { Dock } from './components/Dock'
import { InboxPanel } from './components/InboxPanel'
import { useRuns } from './hooks/useRuns'
import { useRepos } from './hooks/useRepos'
import { useQueue } from './hooks/useQueue'
import { useInbox } from './hooks/useInbox'
import { useSummarySettings } from './hooks/useSummarySettings'
import { useInboxRepos } from './hooks/useInboxRepos'
import { delegationsByConversation, useDelegations } from './hooks/useDelegations'
import { useMcpStatus } from './hooks/useMcpStatus'
import { useAgentAvailability } from './hooks/useAgentAvailability'
import { usePlanUsage } from './hooks/usePlanUsage'
import { useWorkspaces } from './hooks/useWorkspaces'
import { useClient } from './client/ClientProvider'
import { chipKey, type ContextChip } from './context'
import { conversationIdOf, groupConversations, type IssueConversations } from './conversation'
import { confirmSeen } from './conversationSeen'
import type { Run } from '@shared/models'
import type { PendingIssue } from './cwdRule'
import { useHomeWorkspace } from './hooks/useHomeWorkspace'
import { ReportPanel, initialReportQuery, type ReportQuery } from './components/ReportPanel'
import { SchedulePanel } from './components/SchedulePanel'
import { CloseConfirm } from './components/code/CloseConfirm'
import { CodePaneSlotContext } from './components/code/CodePaneContext'
import { IconSidebar } from './components/icons'
import { useSidebarCollapse } from './hooks/useSidebarCollapse'
import { useRightBar } from './hooks/useRightBar'
import { isItemTab, type ItemTab } from './rightBar'
import { isEditableTarget, matchShortcut, withShortcut } from './shortcut'
import { HomeScreen, type HomeRequest } from './components/home/HomeScreen'
import { HomeSetup } from './components/home/HomeSetup'
import { useHomeSetup } from './hooks/useHomeSetup'
import { useCliReadiness } from './hooks/useCliReadiness'
import { cliReadinessOf, needsSetup } from './home/setup'
import { useDraftStore } from './store/DraftContext'
import { draftKeyOf } from './store/drafts'
import { ShortcutHelp } from './components/ShortcutHelp'

/** 탭마다 열린 항목 (docs/sdlc/right-tabs/ FR-8) — 이슈를 연 채 메모 탭에 다녀와도 그 이슈가 열려 있다. 기억은 앱이 떠 있는 동안이다 */
type OpenItems = Record<ItemTab, string | null>
const NO_OPEN_ITEMS: OpenItems = { issue: null, memo: null, asset: null }

export default function App() {
  const [workspaceId, setWorkspaceId] = useState<string | null>(null)
  const [repoId, setRepoId] = useState<string | null>(null)
  const [chips, setChips] = useState<ContextChip[]>([])
  // 앱을 열면 홈이다 (docs/sdlc/home/ spec §0·FR-17) — 마지막 화면을 기억하지 않는다
  const [view, setView] = useState<'home' | 'workspace' | 'inbox' | 'report' | 'schedules' | 'settings'>('home')
  const [settingsWorkspaceId, setSettingsWorkspaceId] = useState<string | null>(null)
  // 리포트의 조건 (docs/sdlc/period-report/ FR-19) — 리포트에서 이슈를 열러 갔다 돌아와도 그대로다
  const [reportQuery, setReportQuery] = useState<ReportQuery>(() => initialReportQuery(Date.now()))
  // 인박스의 "대화 열기"·"다시 실행"이 세운다. Dock은 화면 전환 때 다시 마운트돼
  // 내부 상태가 초기화되므로, 어느 대화를 열지 여기서 지정해야 한다.
  // Dock에는 run이 아니라 그 run이 속한 대화 id로 직접 내려간다 — 변환이 필요 없다.
  const [focusConversationId, setFocusConversationId] = useState<string | null>(null)
  const [draftPrompt, setDraftPrompt] = useState('')
  // "다시 실행"이 요구하는 작업 디렉토리. 프롬프트만 옮기면 RunPanel의 cwd가 첫 repo로
  // 초기화돼 있어 원본과 다른 저장소에서 agent가 돈다.
  const [draftCwd, setDraftCwd] = useState<string | null>(null)
  // 이슈 상세의 `대화 시작`이 세운다 (docs/sdlc/conversation-issue/ FR-15·FR-20) — 새 대화 칸의 할당 예정 이슈와
  // "새 대화 칸으로 옮겨라"는 일회성 지시. 예정은 담기 칩과 같은 수명이다: 첫 턴을 보내거나, 떼거나, workspace를
  // 바꾸면 사라진다.
  const [draftIssue, setDraftIssue] = useState<PendingIssue | null>(null)
  const [focusNew, setFocusNew] = useState(false)
  const [openItems, setOpenItems] = useState(NO_OPEN_ITEMS)
  // 오른쪽 칸 — 열림 · 탭 · 폭의 임자는 여기 하나다 (docs/sdlc/right-tabs/ §3)
  const rightBar = useRightBar()
  const [counts, setCounts] = useState<Record<ItemTab, number | null>>({ issue: null, memo: null, asset: null })
  /** 상세에 충돌이나 오류가 선 탭 — 그 탭을 보지 않는 동안 탭이 말한다 (right-tabs FR-9) */
  const [stuck, setStuck] = useState<Record<ItemTab, boolean>>({ issue: false, memo: false, asset: false })
  // `?` 단축키 목록 (docs/sdlc/ux-polish/ FR-8)
  const [helpOpen, setHelpOpen] = useState(false)
  // 에이전트 현황 패널 (docs/sdlc/agent-status/ FR-3) — 사이드바 하단 줄이 열고 닫는다
  const [activityOpen, setActivityOpen] = useState(false)
  // 단축키의 일회성 지시 — 받는 쪽이 치운다 (`focusConversationId`와 같은 모양)
  const [addFocus, setAddFocus] = useState<'issue' | 'memo' | null>(null)
  // 준비 단계의 일회성 지시 (docs/sdlc/home/ FR-16) — 받는 쪽이 치운다
  const [wsAddFocus, setWsAddFocus] = useState(false)
  const [repoFormOpen, setRepoFormOpen] = useState(false)
  // 홈에 주는 일회성 지시 (docs/sdlc/home-dispatch/) — 도크의 `focusConversationId`와 나누지 않는다: 홈이 준비 화면인 동안 남은
  // 지시가 workspace 도크로 샌다
  const [homeRequest, setHomeRequest] = useState<HomeRequest | null>(null)
  const { runs, error: runsError } = useRuns(workspaceId)
  // RepoStrip과 RunPanel(Dock 아래)이 각자 useRepos를 부르면 서로의 상태를 모른다 —
  // repo를 등록해도 RunPanel의 작업 디렉토리 select가 영원히 비는 실제 결함이었다.
  // useRuns와 같은 패턴으로 여기서 한 번만 불러 양쪽에 내려준다.
  const { repos, error: reposError, refresh: refreshRepos, loaded: reposLoaded } = useRepos(workspaceId)
  // 훅을 공통 부모에 둔다. RepoStrip과 RunPanel이 각자 useRepos 인스턴스를 갖는 바람에
  // repo를 등록해도 한쪽만 갱신된 사고가 있었다(커밋 fbcd0e6).
  const { snapshot: queue, error: queueError } = useQueue()
  // 상한 변경 실패도 큐 오류와 같은 자리에 뜬다. 방금 누른 것이 더 급하므로 앞에 온다.
  const [limitError, setLimitError] = useState<string | null>(null)
  // 목록은 인박스가 열려 있을 때만 다시 읽는다 — 배지는 push된 건수로 세운다.
  const { items: inboxItems, blocked: inboxBlocked, digests: inboxDigests, counts: inboxCounts, error: inboxError } = useInbox(view === 'inbox')
  const summary = useSummarySettings(view === 'inbox')
  const mcpStatus = useMcpStatus()
  const planUsage = usePlanUsage()
  // Sidebar와 RunPanel이 각자 useWorkspaces()를 부르면 서로의 상태를 모른다 — Sidebar에서
  // workspace를 만들어도 App 쪽 인스턴스(→ InboxPanel)는 그 사실을 몰라, 인박스가 방금
  // 만든 workspace를 "(사라진 workspace)"로 그리는 실제 결함이었다(2026-08-12, task 9
  // e2e에서 발견 — 단위 테스트는 컴포넌트를 하나씩 렌더링해 인스턴스가 항상 하나뿐이라
  // 잡지 못했다). useRepos와 같은 패턴으로(커밋 fbcd0e6) 여기서 한 번만 불러
  // Sidebar·RunPanel·InboxPanel 모두에 내려준다.
  const { workspaces, loading: workspacesLoading, error: workspacesError, refresh: refreshWorkspaces } = useWorkspaces()
  const editingWorkspaceId = workspaces.some((w) => w.id === settingsWorkspaceId) ? settingsWorkspaceId : null
  const settingsUseCurrentRepos = editingWorkspaceId === workspaceId
  const settingsRepos = useRepos(view === 'settings' && !settingsUseCurrentRepos ? editingWorkspaceId : null)
  // 인박스의 묶음과 소속에 쓰는 repo — 인박스는 workspace를 넘는 목록이라 위의 useRepos(고른 workspace 하나)로는 모자라
  // workspace마다 읽는다. 인박스가 열려 있을 때만 읽는다 (docs/sdlc/inbox-views/ FR-16).
  const { repos: inboxRepos, error: inboxReposError } = useInboxRepos(workspaces, view === 'inbox')
  // 맡긴 이슈의 대화 카드에 설 띠 — 인박스는 workspace를 넘는 목록이라 전부 읽는다 (delegated-issues FR-42)
  const { delegations: allDelegations } = useDelegations(null, view === 'inbox')
  const inboxDelegations = useMemo(() => delegationsByConversation(allDelegations), [allDelegations])
  // 사이드바 하단의 "쓸 수 있는 agent" (docs/sdlc/agent-status/ FR-1 개정) — 고른 workspace, 없으면 첫 workspace로 판정한다
  // (에이전트 현황 패널과 같은 대상). 설정 화면에 있는 동안은 묻지 않고, 나오면 다시 묻는다 — 앱 탭의 CLI 기본 경로는 바뀜
  // 알림이 없다.
  const sidebarAgents = useAgentAvailability(workspaceId ?? workspaces[0]?.id ?? null, view !== 'settings')
  // 준비 화면은 앞의 셋(워크스페이스 · 폴더 · CLI)이 끝나기 전에만 선다 (docs/sdlc/home-dispatch/ FR-9a)
  const { setup: homeSetup, error: homeSetupError } = useHomeSetup(view === 'home')
  const firstWorkspaceId = workspaces[0]?.id ?? null
  // 홈 대화의 숨은 workspace와 그 폴더 (docs/sdlc/home-conversation/) — 한 번 읽는다
  const { place: homePlace, error: homePlaceError } = useHomeWorkspace()
  const homeId = homePlace?.workspace.id ?? null
  // 홈의 대화가 도는 조건(앱 기본 경로 · Windows)으로 묻는다 — 첫 workspace로 물으면 그 예외 경로나 WSL이 홈을 막거나 연다.
  const [cliWanted, setCliWanted] = useState(false)
  const cli = useCliReadiness(homeId, cliWanted)
  const cliState = cliReadinessOf(cli.statuses, cli.probes)
  // ①·②가 끝난 뒤에만 묻는다 — workspace를 만든 직후 홈에서 probe가 뜨면, 그 사이 workspace 화면으로 들어가 돌린 run의 가짜 CLI
  // 캡처 파일(`ONE_DESK_*_CAPTURE`)을 늦게 끝난 probe가 덮어 e2e 셋이 깨졌다(plan 위험 2 실측). repo까지 등록해야 ③이다.
  const setupReachedCli = (homeSetup?.workspace ?? false) && (homeSetup?.repo ?? false)
  useEffect(() => {
    setCliWanted(view === 'home' && setupReachedCli && cliState !== 'ready')
  }, [view, setupReachedCli, cliState])
  const drafts = useDraftStore()

  /** 홈으로 간다. 지시가 없으면 늘 빈 첫 화면이다 (FR-4) */
  function goHome(request: HomeRequest = { kind: 'new' }) {
    setHomeRequest(request)
    setView('home')
  }

  /** 홈의 새 대화 칸에 글을 덧붙이고 그리로 간다. 보내지 않는다 — 쓰던 글은 앞에 남는다 (FR-8) */
  function draftAtHome(text: string) {
    if (homeId === null) return
    drafts.append(draftKeyOf(null, homeId), text)
    goHome()
  }

  // 인박스 행동(확인함/보관/이슈 연동) 실패도 조용히 삼키지 않는다 — inboxError와
  // 같은 자리에 뜨되, 방금 누른 행동의 오류가 더 급하므로 앞에 온다.
  const [inboxActionError, setInboxActionError] = useState<string | null>(null)
  const client = useClient()
  // 터미널 · 폴더 · 그림판이 그려질 자리. 내용은 도크가 포털로 그린다(대상 repo를 아는 것이 도크다). ref 콜백으로 받아야 자리가 생기고
  // 없어질 때 도크가 다시 그려진다.
  const [toolSlot, setToolSlot] = useState<HTMLElement | null>(null)
  // 사이드바의 대화 목록 자리 — 도크가 포털로 그린다. 사이드바가 접혀 있으면 없다 (docs/sdlc/sidebar-conversations/ FR-4·6)
  const [listSlot, setListSlot] = useState<HTMLElement | null>(null)
  // 사이드바를 아이콘 줄로 접었는가 — 토글이 제목 줄에 있어 여기서 쥔다. 좁은 창에서는 저절로 접힌다
  const sidebar = useSidebarCollapse()

  const chipKeys = useMemo(() => new Set(chips.map(chipKey)), [chips])

  // 이슈 상세의 대화 단추 (conversation-issue FR-13~19). 이미 가진 run 목록에서 묶는다 — 새 조회가 없다(FR-19).
  const conversations = useMemo(() => groupConversations(runs), [runs])
  const issueConversations = useMemo<IssueConversations>(() => ({
    of: (issueId) => conversations.filter((c) => c.issue?.id === issueId),
    open: (conversation) => {
      setFocusConversationId(conversation.id)
      // 골라 누른 것이라 도크 목록에서 누른 것처럼 확인한다(FR-17). 실패해도 대화는 열린다.
      void confirmSeen(client, conversation).catch(() => {})
    },
    start: (issue) => {
      setDraftIssue({ id: issue.id, title: issue.title, repoIds: issue.repoIds })
      setFocusConversationId(null)
      setFocusNew(true)
    }
  }), [conversations, client])

  /**
   * 지운 workspace가 지금 고른 것이면 선택을 푼다.
   *
   * 풀지 않으면 사라진 workspace의 화면이 그대로 남아, 이슈·메모 패널이 없는
   * id로 조회하며 빈 목록을 그린다 — 사용자에게는 "지웠는데 아직 있다"로 보인다.
   * 맥락 칩과 열린 항목도 그 workspace의 것이므로 함께 비운다.
   */
  function forgetWorkspace(id: string) {
    if (id !== workspaceId) return
    setWorkspaceId(null)
    setRepoId(null)
    setChips([])
    setOpenItems(NO_OPEN_ITEMS)
    setDraftIssue(null)
  }

  /** 지운 repo로 걸러 두었으면 필터를 푼다 — 아니면 빈 목록만 남는다. */
  function forgetRepo(id: string) {
    if (id !== repoId) return
    setRepoId(null)
  }

  function openSettings() {
    if (view === 'settings') return
    setSettingsWorkspaceId(workspaceId)
    setView('settings')
  }

  /** workspace 화면으로 간다. 다른 workspace면 열린 항목은 셋 다 그쪽 것이 아니므로 닫는다 — 탭은 그대로다 (right-tabs FR-8) */
  function goToWorkspace(id: string) {
    if (id !== workspaceId) setOpenItems(NO_OPEN_ITEMS)
    setWorkspaceId(id)
    setView('workspace')
    setRepoId(null)   // workspace가 바뀌면 이전 repo 필터는 무의미하다
    setChips([])      // 맥락도 마찬가지다. 다른 workspace의 항목은 실행 시 거부된다
  }

  function selectWorkspace(id: string) {
    goToWorkspace(id)
    setDraftIssue(null) // 할당 예정도 그 workspace의 이슈다
  }

  // 패널의 담기 토글. 패널 창에는 넘기지 않는다 (docs/sdlc/item-windows/ FR-8).
  const contextPicker = useMemo(() => ({ keys: chipKeys, onToggle: toggleChip }), [chipKeys])

  function toggleChip(chip: ContextChip) {
    setChips((prev) => prev.some((c) => chipKey(c) === chipKey(chip))
      ? prev.filter((c) => chipKey(c) !== chipKey(chip))
      : [...prev, chip])
  }

  /** 목록에서 누른 것 — 같은 항목을 다시 누르면 닫는다 */
  function openIn(tab: ItemTab, id: string) {
    setOpenItems((prev) => ({ ...prev, [tab]: prev[tab] === id ? null : id }))
  }

  /** 다른 자리에서 온 것 — 칸이 닫혀 있거나 다른 탭이어도 그 탭을 열어 보인다. 이미 열려 있어도 닫지 않는다 (right-tabs FR-16) */
  function showItem(tab: ItemTab, id: string) {
    setOpenItems((prev) => ({ ...prev, [tab]: id }))
    rightBar.show(tab)
  }

  /** 대화 헤더의 이슈 — 사이드바에서 고른 repo의 목록에 없는 이슈면 거름을 푼다. 그대로 두면 패널이 "목록에 없다"며 곧바로 접는다 */
  async function showIssue(id: string) {
    if (repoId !== null && workspaceId !== null) {
      const listed = await client.issues.list({ workspaceId, repoId }).catch(() => null)
      if (listed && !listed.some((issue) => issue.id === id)) setRepoId(null)
    }
    showItem('issue', id)
  }

  /** 패널마다 — 지금 보이는 탭인가와, 탭에 세울 개수를 받는 자리 */
  const panelTab = (tab: ItemTab) => ({
    active: rightBar.open && rightBar.tab === tab,
    onCount: (count: number | null) => { setCounts((prev) => ({ ...prev, [tab]: count })) },
    onStuck: (value: boolean) => { setStuck((prev) => ({ ...prev, [tab]: value })) }
  })

  const rightBarShown = view === 'workspace' && workspaceId !== null

  /**
   * 전역 단축키 (docs/sdlc/ux-polish/ FR-8). 표는 `renderer/shortcut.ts` 하나이고 여기서는 동작만 잇는다 — 받는 쪽(도크·패널)에
   * 일회성 prop으로 내리고 DOM을 짚지 않는다. 입력칸·CodeMirror·xterm 안에서는 수정키 없는 키(`?`)를 먹지 않는다.
   * 새 이슈·메모는 그 탭을 열고, 상세가 서 있으면 패널이 먼저 닫는다(right-tabs FR-17). 의존성 배열이 없다 — 칸의 열림과 폭을 읽으므로
   * 매 렌더 새로 건다.
   */
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const action = matchShortcut(e, isEditableTarget(e.target))
      if (!action) return
      e.preventDefault()
      switch (action) {
        case 'help': setHelpOpen((v) => !v); break
        case 'inbox': setView('inbox'); break
        case 'home': goHome(); break
        case 'new-conversation':
          // 홈의 목록에도 `새 대화`가 있다 — 홈에서는 홈의 새 대화다
          if (view === 'home') { goHome(); break }
          setView('workspace'); setFocusConversationId(null); setFocusNew(true); break
        case 'new-issue':
        case 'new-memo':
          setView('workspace'); rightBar.show(action === 'new-issue' ? 'issue' : 'memo'); setAddFocus(action === 'new-issue' ? 'issue' : 'memo'); break
        case 'toggle-right-bar':
          // 칸은 workspace 화면에만 있다 — 다른 화면에서 바꾸면 돌아오는 순간 뜻밖에 닫혀 있다
          if (rightBarShown) rightBar.toggle()
          break
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  })

  // 제목 줄 가운데의 범위 — 지금 보는 workspace · repo, 다른 화면이면 그 이름 (docs/sdlc/ux-polish/ FR-6). 작업 표시줄도 같은 이름이다.
  const scopeLabel = view === 'home' ? '홈'
    : view === 'inbox' ? '인박스'
    : view === 'report' ? '리포트'
    : view === 'schedules' ? '정기 실행'
    : view === 'settings' ? '설정'
    : (() => {
        const ws = workspaces.find((w) => w.id === workspaceId)
        const repo = repos.find((r) => r.id === repoId)
        return ws ? (repo ? `${ws.name} · ${repo.name}` : ws.name) : ''
      })()
  useEffect(() => {
    document.title = scopeLabel ? `${scopeLabel} — one-desk` : 'one-desk'
  }, [scopeLabel])

  // 성공한 스냅샷은 event:queueUpdate로도 오므로 여기서 따로 쓰지 않는다.
  // 설정 화면과 도크가 **같은 IPC**를 탄다 — 통로가 둘이면 한쪽의 저장이 다른
  // 쪽에 안 돌아오는 상태가 생긴다(spec FR-7).
  async function changeLimitAsync(n: number): Promise<void> {
    await client.runs.setConcurrencyLimit(n)
  }

  function changeLimit(n: number) {
    // 실패는 삼키지 않는다 — 삼키면 표시기가 그냥 안 움직이고 사용자는 이유를
    // 알 길이 없다. Dock이 queueError를 그리는 기존 배너로 흘려 보낸다.
    // (설정 화면은 같은 실패를 자기 칸 옆에 보여주므로 배너를 쓰지 않는다.)
    setLimitError(null)
    changeLimitAsync(n).catch((err: unknown) => {
      setLimitError(err instanceof Error ? err.message : String(err))
    })
  }

  function review(runId: string, kind: 'confirmed' | 'archived') {
    setInboxActionError(null)
    client.runs.markReviewed(runId, kind).catch((err: unknown) => {
      setInboxActionError(err instanceof Error ? err.message : String(err))
    })
  }

  /**
   * 인박스가 부르는 확인 표시. 인박스 항목은 대화의 대표 턴(`shared/inbox.ts`의
   * `representativeTurn` — 마지막 턴이 아닐 수 있다)이므로, 그 id를 그대로
   * 찍으면 대화가 인박스에서 내려가지 않는다(Task 5의 판정은 root run의 reviewedAt
   * 기준). 뿌리로 변환해 review에 넘긴다.
   */
  function reviewConversation(run: Run, kind: 'confirmed' | 'archived') {
    review(conversationIdOf(run), kind)
  }

  /** 인박스의 AI 요약을 맡긴다. 진행과 결과는 인박스 알림이 목록을 다시 읽게 하며 온다 (docs/sdlc/inbox-summary/ FR-15) */
  function summarizeConversations(conversationIds: string[]) {
    setInboxActionError(null)
    client.runs.summarize(conversationIds).catch((err: unknown) => {
      setInboxActionError(err instanceof Error ? err.message : String(err))
    })
  }

  /**
   * 인박스 항목을 그 대화로 데려간다.
   *
   * 항목은 대화의 대표 턴이므로 여는 것은 그 뿌리다. 대화창이 대화록과
   * 입력을 함께 주므로 "로그 보기"와 "이어서 실행"이 하나로 합쳐졌다 (설계 §5).
   *
   * RunPanel의 draftPrompt effect는 대화가 있으면(!conversation이 아니면) 반영하지
   * 않지만(설계 §7), 그것만 믿고 여기서 draft를 안 지우면 두 컴포넌트에 걸친
   * 타이밍 계약이 생긴다: Dock이 마운트 첫 렌더부터 focusConversationId로 그
   * 대화를 미리 찾아 두지 못하면(예: 다른 workspace의 run을 열어 그 workspace의
   * runs가 아직 안 왔을 때) conversation이 잠깐 비어 있고, 그 찰나에 낡은
   * draftPrompt가 새어 들어간다(실측: "다시 실행" 뒤 인박스로 돌아가 다른 대화를
   * 열면 이전 draft가 그 대화 입력에 채워짐). 여기서 미리 비워 두면 그 값 자체가
   * 없으니 새어 들어갈 것도 없다 — RunPanel의 가드와 함께 두 겹의 방어가 된다.
   */
  function openConversation(run: Run) {
    if (run.workspaceId === homeId) {
      goHome({ kind: 'open', conversationId: conversationIdOf(run) })
      return
    }
    goToWorkspace(run.workspaceId)
    setDraftPrompt('')
    setDraftCwd(null)
    setFocusConversationId(conversationIdOf(run))
  }

  /**
   * 리포트의 줄에서 그 항목으로 (period-report FR-19). workspace를 고르는 것(맥락·열린 항목을 비운다)이 먼저고,
   * 여는 것은 토글이 아니라 연다 — 같은 항목이 열려 있던 workspace로 돌아가도 닫히지 않는다.
   */
  function openFromReport(panel: 'issue' | 'memo') {
    return (targetWorkspaceId: string, id: string) => {
      selectWorkspace(targetWorkspaceId)
      showItem(panel, id)
    }
  }

  /** 인박스의 "대화 열기"와 같은 길이다 — run 대신 (workspace, 대화 id)를 받는다 */
  function openReportConversation(targetWorkspaceId: string, conversationId: string) {
    if (targetWorkspaceId === homeId) {
      goHome({ kind: 'open', conversationId })
      return
    }
    selectWorkspace(targetWorkspaceId)
    setDraftPrompt('')
    setDraftCwd(null)
    setFocusConversationId(conversationId)
  }

  /** 준비 단계 ① — 사이드바의 workspace 입력칸. 접혀 있으면 펼친다(접힌 줄에는 폼이 없다) */
  function focusWorkspaceAddFromHome() {
    sidebar.expand()
    setWsAddFocus(true)
  }

  /** 준비 단계 ② — 사이드바의 repo 등록 폼을 펼쳐 포커스. 폼은 고른 workspace 아래에만 있으므로 첫 workspace를 고른다(홈에 남는다) */
  function openRepoFormFromHome() {
    sidebar.expand()
    if (!workspaceId && firstWorkspaceId) setWorkspaceId(firstWorkspaceId)
    setRepoFormOpen(true)
  }

  function restart(run: Run) {
    if (run.workspaceId === homeId) {
      draftAtHome(run.userPrompt)
      return
    }
    goToWorkspace(run.workspaceId)
    setDraftPrompt(run.userPrompt)
    // 원본이 돌던 디렉토리까지 함께 옮긴다. 이것이 빠지면 RunPanel이 첫 repo로
    // 실행해 엉뚱한 저장소가 편집된다 (권한 기본값이 edit이다).
    setDraftCwd(run.cwd)
    // focusConversationId를 비워야 Dock이 새 대화 탭(draftPrompt/draftCwd가 채워진)을
    // 연다 — 남아 있으면 "다시 실행"이 겨눈 대화가 대신 열린다.
    setFocusConversationId(null)
    // "다시 실행"은 할당을 따라가지 않는다(conversation-issue §1) — 전에 걸어 둔 예정이 섞이지 않게 비운다.
    setDraftIssue(null)
  }

  /**
   * 이슈만 닫고 run은 인박스에 남긴다.
   *
   * 설계 §5의 reviewedKind 표에 이 행동이 없고, 같은 절이 "이슈가 여럿이면 각각
   * 보인다"고 적었다. 여기서 run까지 확인 처리하면 첫 이슈를 닫는 순간 항목이
   * 사라져 나머지를 닫을 수 없다. 확인은 사용자의 "확인함"에 맡긴다.
   */
  function closeIssue(_run: Run, issueId: string) {
    setInboxActionError(null)
    client.issues.update({ id: issueId, status: 'done' })
      .catch((err: unknown) => {
        setInboxActionError(err instanceof Error ? err.message : String(err))
      })
  }

  function makeIssue(run: Run) {
    setInboxActionError(null)
    // 실패는 대개 나중에 다뤄야 할 일인데, 인박스에서 사라지면 그대로 잊힌다.
    const title = run.userPrompt.trim().split('\n')[0] || '실패한 실행'
    client.issues.create({
      workspaceId: run.workspaceId,
      title,
      body: run.errorMessage ?? ''
    })
      .then(() => { review(conversationIdOf(run), 'archived') })
      .catch((err: unknown) => {
        setInboxActionError(err instanceof Error ? err.message : String(err))
      })
  }

  return (
    <div className={sidebar.narrow ? 'app-frame app-narrow' : 'app-frame'}>
      {/* 앱 창의 제목 줄 — OS 제목 표시줄 대신이다(electron/windows.ts). 빈 곳을 끌면 창이 움직이고, 오른쪽 끝은 OS가
          최소화·최대화·닫기를 겹쳐 그린다(CSS가 그 자리를 비운다). 그 바로 왼쪽에 오른쪽 칸의 토글이 선다. */}
      <header className="titlebar">
        {/* 왼쪽 열(사이드바)의 토글은 왼쪽 끝, 오른쪽 칸의 토글은 오른쪽 끝이다. 이름에 "접기"·"펼치기"를 넣지
            않는다 — 턴의 `접기`와 부분 일치로 부딪힌다(CLAUDE.md의 새 이름 항목). */}
        <div className="titlebar-actions titlebar-start">
          <button
            type="button"
            className="titlebar-button"
            aria-label={sidebar.collapsed ? '사이드바 복원' : '사이드바 최소화'}
            title={sidebar.collapsed ? '사이드바 복원' : '사이드바 최소화'}
            onClick={sidebar.toggle}
          >
            <IconSidebar width="15" height="15" />
          </button>
        </div>
        {scopeLabel && <div className="titlebar-title" aria-hidden="true">{scopeLabel}</div>}
        <div className="titlebar-actions">
          {/* 탭을 다시 눌러도 닫히지만 그것은 보고 알 수 없다 — 눈에 보이는 단추가 하나 있어야 한다 (right-tabs FR-3) */}
          {rightBarShown && (
            <button
              type="button"
              className="titlebar-button titlebar-right-toggle"
              aria-label={rightBar.open ? '오른쪽 칸 숨기기' : '오른쪽 칸 보이기'}
              title={withShortcut(rightBar.open ? '오른쪽 칸 숨기기' : '오른쪽 칸 보이기', 'toggle-right-bar', navigator.platform)}
              onClick={rightBar.toggle}
            >
              <IconSidebar width="15" height="15" />
            </button>
          )}
        </div>
      </header>
      {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}
      {/* 에이전트 현황 (docs/sdlc/agent-status/ FR-3) — 사이드바 하단 줄이 연다. 최상위 레이어 popover라 DOM 자리는 상관없다 */}
      {activityOpen && (
        <AgentActivityPanel
          // 사이드바·설정과 같은 인스턴스들이다 — 패널이 다른 말을 하면 어느 쪽을 믿을지 모른다
          workspaces={workspaces}
          workspaceId={workspaceId}
          mcpStatus={mcpStatus}
          queue={queue}
          planUsage={planUsage}
          onOpenConversation={openReportConversation}
          onOpenSettings={openSettings}
          onClose={() => setActivityOpen(false)}
        />
      )}
      <div className="app" ref={rightBar.frameRef}>
        <Sidebar
          workspaces={workspaces}
          loading={workspacesLoading}
          error={workspacesError}
          refresh={refreshWorkspaces}
          selectedId={workspaceId}
          onSelect={selectWorkspace}
          view={view}
          onSelectHome={() => goHome()}
          focusWorkspaceAdd={wsAddFocus}
          onFocusWorkspaceAddConsumed={() => setWsAddFocus(false)}
          onSelectInbox={() => setView('inbox')}
          onSelectReport={() => setView('report')}
          onSelectSchedules={() => setView('schedules')}
          onSelectSettings={openSettings}
          counts={inboxCounts}
          countsError={inboxError}
          mcpStatus={mcpStatus}
          planUsage={planUsage}
          // 하단 줄의 실행 현황 — 도크·설정과 같은 스냅샷이다(docs/sdlc/agent-status/ FR-1)
          queue={queue}
          agents={sidebarAgents}
          activityOpen={activityOpen}
          onToggleActivity={() => setActivityOpen((open) => !open)}
          onDeleted={forgetWorkspace}
          collapsed={sidebar.collapsed}
          conversationSlotRef={setListSlot}
          // repo 목록은 사이드바의 고른 workspace 아래에 붙는다 (2026-09-22). 본문 상단에
          // 있던 것을 옮겼다 — 같은 useRepos 인스턴스를 RunPanel과 나눠 쓰는 것은 그대로다.
          repoTree={workspaceId ? (
            <RepoStrip
              workspaceId={workspaceId}
              repos={repos}
              error={reposError}
              refresh={refreshRepos}
              selectedRepoId={repoId}
              onSelect={setRepoId}
              chipKeys={chipKeys}
              onToggleContext={toggleChip}
              onDeleted={forgetRepo}
              openRequested={repoFormOpen}
              onOpenConsumed={() => setRepoFormOpen(false)}
            />
          ) : null}
        />
        <main className="main">
          {view === 'home' && (
            <>
              {(homePlaceError ?? homeSetupError) && <div role="alert" className="form-error">{homePlaceError ?? homeSetupError}</div>}
              {homeSetup && homePlace && (needsSetup(homeSetup, cliState)
                ? (
                  <HomeSetup
                    setup={homeSetup}
                    cli={cliState}
                    workspaces={workspaces}
                    statuses={cli.statuses}
                    probes={cli.probes}
                    probing={cli.probing}
                    onFocusWorkspaceAdd={focusWorkspaceAddFromHome}
                    onOpenRepoForm={openRepoFormFromHome}
                    onRefreshCli={cli.refresh}
                    onOpenSettings={openSettings}
                  />
                )
                : (
                  <HomeScreen
                    place={homePlace}
                    request={homeRequest}
                    onRequestConsumed={() => setHomeRequest(null)}
                    listSlot={listSlot}
                    // 인박스 배지와 같은 수다 (FR-3)
                    reviewCount={inboxCounts.total}
                    onOpenInbox={() => setView('inbox')}
                    onOpenIssue={openFromReport('issue')}
                    onOpenSettings={openSettings}
                  />
                ))}
            </>
          )}
          {view === 'settings' && (
            <SettingsPanel
              // Sidebar·RunPanel과 같은 인스턴스를 본다 — 여기서 useWorkspaces()를
              // 따로 부르면 저장한 기본값이 실행 패널에 닿지 않는다.
              workspaces={workspaces}
              workspaceId={editingWorkspaceId}
              onSelectWorkspace={setSettingsWorkspaceId}
              // 저장 뒤 목록을 다시 읽어야 RunPanel이 새 기본값을 집는다.
              onWorkspaceSaved={refreshWorkspaces}
              // 도크와 같은 스냅샷·같은 IPC를 본다. 여기서 useQueue()를 따로 부르면
              // 설정에서 바꾼 상한이 도크에 안 보이는 상태가 생긴다(FR-7).
              queue={queue}
              onChangeLimit={changeLimitAsync}
              repos={settingsUseCurrentRepos ? repos : settingsRepos.repos}
              reposLoaded={settingsUseCurrentRepos ? reposLoaded : settingsRepos.loaded}
              reposError={settingsUseCurrentRepos ? reposError : settingsRepos.error}
              refreshRepos={settingsUseCurrentRepos ? refreshRepos : settingsRepos.refresh}
              // 사이드바 하단 줄과 같은 인스턴스다 — 정보 탭이 다른 말을 하면 안 된다.
              mcpStatus={mcpStatus}
            />
          )}
          {view === 'report' && (
            <ReportPanel
              // 사이드바·인박스와 같은 useWorkspaces 인스턴스다 — 새로 만든 workspace가 곧바로 든다
              workspaces={workspaces}
              query={reportQuery}
              onQueryChange={setReportQuery}
              targetWorkspaceId={workspaceId}
              onOpenIssue={openFromReport('issue')}
              onOpenConversation={openReportConversation}
              onOpenMemo={openFromReport('memo')}
              onPolish={draftAtHome}
              // 초안을 채울 홈을 못 열면 잠긴다
              canPolish={homePlace !== null}
            />
          )}
          {view === 'schedules' && (
            <SchedulePanel
              // 사이드바·리포트와 같은 useWorkspaces 인스턴스다
              workspaces={workspaces}
              // 기록의 "대화 열기" — 리포트의 줄과 같은 길(workspace 화면으로 가서 그 대화를 연다)
              onOpenConversation={openReportConversation}
            />
          )}
          {view === 'inbox' && (
            <InboxPanel
              items={inboxItems}
              blocked={inboxBlocked}
              onOpenIssue={openFromReport('issue')}
              workspaces={workspaces}
              digests={inboxDigests}
              onSummarize={summarizeConversations}
              summarySettings={summary.settings}
              onSummarySettings={summary.save}
              reposByWorkspace={inboxRepos}
              delegations={inboxDelegations}
              homeWorkspaceId={homeId}
              // 방금 누른 행동의 오류 → 목록을 못 읽음 → repo를 못 읽음(묶음이 `기타`로 가는 이유) 순이다
              error={inboxActionError ?? summary.error ?? inboxError ?? inboxReposError}
              onReview={reviewConversation}
              onOpenConversation={openConversation}
              onRestart={restart}
              onCloseIssue={closeIssue}
              onMakeIssue={makeIssue}
            />
          )}
          {view === 'workspace' && !workspaceId && (
            <div className="blank">왼쪽에서 workspace를 선택하세요</div>
          )}
          {view === 'workspace' && workspaceId && (
            <CodePaneSlotContext.Provider value={toolSlot}>
              <Dock
                pane={rightBar.open && !isItemTab(rightBar.tab) ? rightBar.tab : null}
                onOpenPane={rightBar.show}
                onReveal={rightBar.uncover}
                listSlot={listSlot}
                runs={runs}
                error={runsError}
                workspaceId={workspaceId}
                workspaces={workspaces}
                repos={repos}
                reposError={reposError}
                queue={queue}
                queueError={limitError ?? queueError}
                onChangeLimit={changeLimit}
                chips={chips}
                onRemoveChip={toggleChip}
                draftPrompt={draftPrompt}
                draftCwd={draftCwd}
                selectedRepoId={repoId}
                // 도크 목록의 거름 줄 — 앱의 repo 거름은 하나라 사이드바 선택을 푼다 (dock-repo-sections FR-8·11)
                onClearRepoFilter={() => setRepoId(null)}
                focusConversationId={focusConversationId}
                // 일회성 지시다 — Dock이 열고 나면 치운다. 남아 있으면 설정에 갔다 오는 것만으로
                // (Dock 재마운트) 그 대화가 되살아난다 (docs/sdlc/conversation-fixes/ spec FR-22).
                onFocusConsumed={() => { setFocusConversationId(null); setFocusNew(false) }}
                // 담은 맥락은 그 턴에만 적용된다. 다음 실행은 빈 상태에서 시작한다. 할당 예정도 첫 턴에 할당이 됐다.
                onRunStarted={() => { setChips([]); setDraftPrompt(''); setDraftCwd(null); setDraftIssue(null) }}
                draftIssue={draftIssue}
                onClearDraftIssue={() => setDraftIssue(null)}
                focusNew={focusNew}
                // 헤더의 `할당된 이슈 열기` — 토글(openIn)이 아니라 연다. 이미 열려 있어도 닫지 않는다(FR-21).
                onOpenIssue={(issueId) => void showIssue(issueId)}
              />
            </CodePaneSlotContext.Provider>
          )}
        </main>
        {rightBarShown && (
          <RightBar
            bar={rightBar}
            counts={counts}
            stuck={stuck}
            toolSlotRef={setToolSlot}
            panels={{
              issue: (
                <IssuePanel
                  workspaceId={workspaceId}
                  repoId={repoId}
                  repos={repos}
                  context={contextPicker}
                  conversations={issueConversations}
                  tab={panelTab('issue')}
                  openId={openItems.issue}
                  onOpen={(id) => openIn('issue', id)}
                  focusAdd={addFocus === 'issue'}
                  onFocusAddConsumed={() => setAddFocus(null)}
                />
              ),
              memo: (
                <MemoPanel
                  workspaceId={workspaceId}
                  repoId={repoId}
                  repos={repos}
                  context={contextPicker}
                  tab={panelTab('memo')}
                  openId={openItems.memo}
                  onOpen={(id) => openIn('memo', id)}
                  focusAdd={addFocus === 'memo'}
                  onFocusAddConsumed={() => setAddFocus(null)}
                />
              ),
              asset: (
                <AssetPanel
                  workspaceId={workspaceId}
                  repos={repos}
                  repoId={repoId}
                  context={contextPicker}
                  tab={panelTab('asset')}
                  openId={openItems.asset}
                  onOpen={(id) => openIn('asset', id)}
                />
              )
            }}
          />
        )}
        {/* 저장하지 않은 코드 칸 고침이 있는데 창을 닫을 때 (docs/sdlc/code-editor/ FR-21). 도크 밖에 둔다 — 칸이
            접혀 있거나 인박스·설정에 있어도 보여야 한다. */}
        <CloseConfirm />
      </div>
    </div>
  )
}
