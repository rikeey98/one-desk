import { useEffect, useMemo, useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { clock } from '../home/timeline'
import { useClient } from '../client/ClientProvider'
import { DockFrame } from './DockFrame'
import { ConversationPanel } from './ConversationPanel'
import { useProposals } from '../hooks/useProposals'
import { bannerOf } from '../proposal'
import { ConversationHeader } from './ConversationHeader'
import { ConversationList } from './ConversationList'
import { draftKeyOf } from '../store/drafts'
import { useDraftFilled, useDraftStore } from '../store/DraftContext'
import { terminalSelectionBlock } from '../code/terminalSelection'
import { SlotIndicator } from './SlotIndicator'
import { FilePane, type OpenRequest } from './code/FilePane'
import { TerminalPane } from './code/TerminalPane'
import { DrawingPane } from './drawing/DrawingPane'
import { CodePaneContext, useCodePaneSlot, type CodePaneOpener } from './code/CodePaneContext'
import { paneTarget, worktreeNoteOf } from '../code/target'
import type { PaneKind } from '../code/layout'
import { conversationIdOf, filterByRepo, groupConversations, repoOfConversation, searchConversations, sectionByRepo, type Conversation } from '../conversation'
import { readCollapsedSections, writeCollapsedSections } from '../dockSections'
import { confirmSeen as confirmConversationSeen } from '../conversationSeen'
import type { ContextChip } from '../context'
import type { AcceptIssueProposal, QueueSnapshot, Repo, Run, Workspace } from '@shared/models'
import type { PendingIssue } from '../cwdRule'

/**
 * 어느 도크인가 (`docs/sdlc/home-conversation/` FR-12·FR-13a). 홈 갈래는 홈 화면 바닥의 도크다 — 펼침을 App이 쥐고(새 대화 카드가 같은
 * 값을 보고 숨는다, FR-13) 접힌 채 시작하며, 입력부는 홈 폴더·읽기 전용에 고정되고 대화 헤더에 이슈 할당이 없다.
 */
export type DockVariant =
  | {
    kind: 'workspace'
    /** 오른쪽 칸에 열린 도구 탭 — 임자는 App이고 도크는 그 내용만 포털로 그린다 (docs/sdlc/right-tabs/ §3) */
    pane: PaneKind | null
    onOpenPane: (kind: PaneKind) => void
    /** 대화가 보여야 한다 — 좁은 창에서 대화를 덮은 칸을 닫는다 (FR-22) */
    onReveal: () => void
    /**
     * 대화 목록을 그릴 자리 — 사이드바의 워크스페이스 아래다 (docs/sdlc/sidebar-conversations/ FR-2·6). null이면(사이드바가 접혔다)
     * 대화 칸의 왼쪽 열에 그린다. **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일되고 목록이 옛 자리로 돌아간다.
     */
    listSlot: HTMLElement | null
  }
  | { kind: 'home'; cwd: string; open: boolean; onOpenChange: (open: boolean) => void }

export function Dock({
  variant, runs, error, workspaceId, workspaces, repos, reposError, queue, queueError, onChangeLimit, chips, onRemoveChip,
  onRunStarted, draftPrompt, draftCwd, selectedRepoId, onClearRepoFilter, focusConversationId, onFocusConsumed, focusReply,
  // 개발 버전: 선택 prop이다 — plan에서 필수로 올리고 App 배선 테스트를 붙인다 (conversation-issue spec §7).
  draftIssue = null, onClearDraftIssue = () => {}, focusNew = false, onOpenIssue = () => {}
}: {
  /**
   * 어느 도크인가 (home-conversation FR-12). **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일되고 홈 도크가 펼친 채
   * 시작하며 권한을 고를 수 있는 일반 도크가 된다.
   */
  variant: DockVariant
  runs: Run[]
  error: string | null
  workspaceId: string
  /** ConversationPanel까지 그대로 흘려 보낸다 — App이 useWorkspaces()로 한 번만 조회한 것이다. */
  workspaces: Workspace[]
  repos: Repo[]
  reposError: string | null
  queue: QueueSnapshot | null
  queueError: string | null
  onChangeLimit: (n: number) => void
  chips: ContextChip[]
  onRemoveChip: (chip: ContextChip) => void
  onRunStarted: (run: Run) => void
  draftPrompt: string
  /** ConversationPanel까지 그대로 흘려 보낸다 — "다시 실행"이 요구하는 작업 디렉토리다. */
  draftCwd: string | null
  /** ConversationPanel까지 그대로 흘려 보낸다 — 사이드바에서 고른 repo, 새 대화의 작업 디렉토리다. */
  selectedRepoId: string | null
  /**
   * 목록의 거름 줄에서 사이드바의 repo 선택을 푼다 (`docs/sdlc/dock-repo-sections/` FR-8·11). 앱의 repo 거름은 하나라 이슈·메모
   * 패널의 거름도 같이 풀린다. **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일된다.
   */
  onClearRepoFilter: () => void
  /** 인박스의 "대화 열기"가 지정한 대화. null이면 기본대로 새 대화 탭이 열린다. */
  focusConversationId: string | null
  /**
   * `focusConversationId`로 대화를 열었다고 알린다 — App이 그 값을 치운다
   * (`docs/sdlc/conversation-fixes/` spec FR-22). 일회성 지시라, 남아 있으면 Dock이 다시
   * 마운트될 때마다(설정에 갔다 오기) 그 대화가 되살아난다. **필수다** — 선택 인자면
   * App의 배선 한 줄을 지워도 조용히 컴파일된다.
   */
  onFocusConsumed: () => void
  /**
   * 홈의 `답하기`(docs/sdlc/home/ FR-9) — `focusConversationId`와 함께 서고 같은 `onFocusConsumed`로 치워진다. 연 대화의
   * 입력칸에 포커스를 준다(대화록의 답하기 FR-44와 같은 칸). **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일된다.
   */
  focusReply: boolean
  /** 새 대화 칸에 걸린 할당 예정 이슈 (`docs/sdlc/conversation-issue/` FR-20). 새 대화 칸에서만 쓴다 */
  draftIssue?: PendingIssue | null
  /** 할당 예정을 뗀다(새 대화 칸의 `이슈 할당 해제`) */
  onClearDraftIssue?: () => void
  /** 이슈 상세의 `대화 시작`이 세운다 — 도크를 펼치고 새 대화 칸으로 옮긴다(FR-15). 쓰면 `onFocusConsumed`로 치운다 */
  focusNew?: boolean
  /** 대화 헤더의 `할당된 이슈 열기` — 그 이슈 상세를 연다(FR-21) */
  onOpenIssue?: (issueId: string) => void
}) {
  const client = useClient()
  const drafts = useDraftStore()
  /** 대화를 보인다 — 홈 도크는 펼치고(펼침은 App이 쥔다), workspace는 대화를 덮은 칸을 치운다 */
  const reveal = () => {
    if (variant.kind === 'home') variant.onOpenChange(true)
    else variant.onReveal()
  }
  const variantRef = useRef(variant)
  variantRef.current = variant
  const homeCwd = variant.kind === 'home' ? variant.cwd : null
  const listSlot = variant.kind === 'workspace' ? variant.listSlot : null
  const paneKind = variant.kind === 'workspace' ? variant.pane : null
  // 새 대화 칸의 작업 디렉토리 — 입력부가 알린다(FR-6). 이어 가는 대화는 뿌리 cwd를 쓴다
  const [newCwd, setNewCwd] = useState('')
  // 대화록의 `코드 칸에서 열기` (FR-23)
  const [openRequest, setOpenRequest] = useState<OpenRequest | null>(null)
  const openNonce = useRef(0)
  // 칸이 그려질 자리 — 오른쪽 칸의 도구 자리다. 내용은 여기서 그려 포털로 보낸다
  const paneSlot = useCodePaneSlot()

  // 실행 패널은 모달이 아니라 도크가 확장된 형태다 —
  // 모달이 뜨면 뒤의 issue/memo를 클릭해 맥락을 담을 수 없다 (설계 §9).
  //
  // focusConversationId가 있으면 마운트 첫 렌더부터 그 대화를 연 상태로 시작한다.
  // 'new'로 시작했다가 아래 effect가 나중에 고치면, 그 사이의 첫 렌더에서
  // ConversationPanel이 conversation=null을 받는 순간이 생긴다 — RunPanel의
  // draftPrompt 가드(!conversation)가 그 찰나에 걸려 "다시 실행"이 남긴 draft를
  // 새 대화가 아니라 지금 이어받는 대화의 입력에 반영해 버린다("다시 실행" 뒤에
  // 인박스로 돌아가 다른 대화를 "대화 열기"로 열면 그 draft가 새는 결함으로 실측됨).
  const [view, setView] = useState<'conversation' | 'new'>(focusConversationId ? 'conversation' : 'new')
  const [pickedId, setPickedId] = useState<string | null>(focusConversationId)
  // 홈의 답하기 — 지시는 App이 치우므로 여기서 한 번 받아 두었다가 그 대화의 입력부가 마운트되면 넘긴다
  const [replyRequested, setReplyRequested] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  // 목록의 펼침·편집 state는 여기서 쥔다 — ConversationList에 내리면 도크를 접었다
  // 펴는 것만으로 편집하던 이름이 사라진다.
  const [showClosed, setShowClosed] = useState(false)
  // 펼친 이슈 줄 (conversation-issue FR-28). 끝낸 대화 펼침처럼 보기 취향이라 workspace를 바꿔도 두고 간다
  // (이슈 id는 workspace마다 다르니 섞이지 않는다).
  const [expandedIssues, setExpandedIssues] = useState<ReadonlySet<string>>(() => new Set())
  // 접은 repo 구획 (dock-repo-sections FR-7). 보기 취향이라 이 장비에 기억한다 — 기본은 전부 펼침
  const [collapsedSections, setCollapsedSections] = useState<ReadonlySet<string>>(readCollapsedSections)
  // 이름 편집은 목록 줄과 대화 헤더가 **한 state**를 나눠 쓴다 (spec FR-34) — 두 자리에서 같은
  // 대화를 동시에 고치는 상태가 생기지 않는다. `where`가 어느 자리의 입력칸인지를 가른다.
  const [renaming, setRenaming] = useState<{ id: string; where: 'list' | 'header' } | null>(null)

  // 대화 찾기의 글 (docs/sdlc/sidebar-switcher/ FR-10~12)
  const [query, setQuery] = useState('')

  // workspace가 바뀌면 고른 대화·보기·이름 편집을 처음으로 돌린다 (spec FR-22). App은
  // Dock에 key를 주지 않아 workspace를 바꿔도 다시 마운트되지 않는다 — 남겨 두면 새
  // workspace의 목록 위에 옛 선택이 걸리고, useRuns가 새 목록을 받기 전의 찰나에는 옛
  // 대화가 그대로 열린 채 입력부가 그 대화를 겨눈다. 옛 대화에서 난 오류 배너도 함께
  // 치운다 — 새 workspace의 도크 위에 남으면 지금 보는 곳에서 무엇이 실패했는지 찾게 된다.
  //
  // **effect가 아니라 렌더 중에 맞춘다**(React의 "prop이 바뀌면 state 조정" 패턴). effect면
  // 옛 선택과 새 workspaceId가 함께 그려지는 한 프레임이 생긴다. 아래 포커스 effect는
  // 커밋 뒤에 도므로, 둘이 같이 바뀌어도 포커스가 이긴다. 끝낸 대화 펼침(`showClosed`)과
  // 최대화(`maximized`)는 선택이 아니라 보기 취향이라 두고 간다.
  const [shownWorkspaceId, setShownWorkspaceId] = useState(workspaceId)
  if (shownWorkspaceId !== workspaceId) {
    setShownWorkspaceId(workspaceId)
    setView('new')
    setPickedId(null)
    setRenaming(null)
    setActionError(null)
    setQuery('')
  }

  // useRuns는 최신순 평평한 목록을 준다. 목록은 run이 아니라 대화 단위다.
  const conversations = useMemo(() => groupConversations(runs), [runs])
  // 끝낸 대화는 기본 목록에서 내려간다 (spec FR-18·FR-20). 지우는 것이 아니라
  // 접는 것이라, 아래 토글로 언제든 다시 열 수 있다.
  const openConversations = useMemo(
    () => conversations.filter((c) => c.closedAt === null), [conversations]
  )
  const closedConversations = useMemo(
    () => conversations.filter((c) => c.closedAt !== null), [conversations]
  )

  // 사이드바 거름과 repo 구획 (`docs/sdlc/dock-repo-sections/` FR-3~10). 거름은 **보기만** 바꾼다 — 고른 대화(`selected`)는
  // 거름 밖이어도 그대로다(FR-9). 지운 repo를 고른 채면 거름이 없는 것과 같다.
  const filterRepo = selectedRepoId ? repos.find((r) => r.id === selectedRepoId) ?? null : null
  const visibleOpen = useMemo(
    () => (filterRepo ? filterByRepo(openConversations, repos, filterRepo.id) : openConversations),
    [openConversations, repos, filterRepo]
  )
  const visibleClosed = useMemo(
    () => (filterRepo ? filterByRepo(closedConversations, repos, filterRepo.id) : closedConversations),
    [closedConversations, repos, filterRepo]
  )
  // 찾는 동안에는 끝낸 대화까지 최신순 한 목록이다. 거름은 그대로 걸린다
  const hits = useMemo(
    () => searchConversations(filterRepo ? filterByRepo(conversations, repos, filterRepo.id) : conversations, repos, query),
    [conversations, repos, filterRepo, query]
  )
  // 구획이 하나뿐이면 머리 없이 지금 목록 그대로다 (FR-5)
  const sections = useMemo(() => {
    if (filterRepo) return null
    const all = sectionByRepo(openConversations, repos)
    return all.length > 1 ? all : null
  }, [openConversations, repos, filterRepo])

  // 위 초기값은 "마운트 시점"만 잡는다 — Dock이 마운트된 채로 focusConversationId가
  // 나중에 바뀌는 경우(지금 배선에서는 일어나지 않지만)도 대비해 effect로도 맞춘다.
  //
  // 연 뒤에는 소비했다고 알린다 (FR-22) — App이 값을 치워 null이 되면 이 effect는
  // 아무것도 하지 않으므로 연 대화는 그대로다. onFocusConsumed는 의존성에 넣지 않는다:
  // App이 매 렌더 새 함수를 넘기므로, 넣으면 지시가 치워지기 전 렌더마다 다시 연다.
  useEffect(() => {
    if (!focusConversationId) return
    // 이슈 줄 안에 접혀 있으면 펼친다 — 이슈 상세의 `대화 열기`로 온 대화가 목록에서 보여야 한다 (FR-28).
    revealIssueOf(focusConversationId)
    setPickedId(focusConversationId)
    setView('conversation')
    // 찾던 글에 가려 방금 연 대화가 목록에 없으면 안 된다
    setQuery('')
    reveal()
    if (focusReply) setReplyRequested(true)
    onFocusConsumed()
  }, [focusConversationId])

  // 이슈 상세의 `대화 시작` (conversation-issue FR-15) — 새 대화 칸으로 옮겨 펼친다. 위와 같은 일회성 지시다.
  useEffect(() => {
    if (!focusNew) return
    setPickedId(null)
    setView('new')
    reveal()
    onFocusConsumed()
  }, [focusNew])

  // 폴백은 "고른 적이 없을 때"(pickedId===null)에만 적용한다. pickedId가 있는데
  // 그 대화가 지금 conversations에 없다고 조용히 다른 대화로 떨어지면 안 된다 —
  // selected는 이제 로그 뷰의 대상만이 아니라 입력부의 전송 대상이기도 하다
  // (ConversationPanel→RunPanel이 conversation.id로 resume을 부른다). focusConversationId로
  // 막 마운트됐는데 runs가 아직 그 workspace 것으로 안 갈렸거나(useRuns는 workspaceId가
  // 바뀔 때 목록을 즉시 비우지 않는다), 방금 시작한 run이 아직 목록에 없는(started()가
  // pickedId를 먼저 세운다) 그 찰나에 폴백이 다른 대화를 골라 버리면, 화면과 입력부가
  // 다른 대화를 가리키는 채로 Ctrl/⌘+Enter를 누르는 순간 턴이 엉뚱한 대화로 나간다.
  // 폴백은 끝나지 않은 대화 중에서 고른다 — 끝낸 대화가 기본으로 열리면 방금 내린
  // 것이 되돌아온 것처럼 보인다.
  const selected = pickedId
    ? conversations.find((c) => c.id === pickedId) ?? null
    : visibleOpen[0] ?? null
  // 큐 조회가 실패하면 표시기가 그냥 안 보인다 — 이 기능이 메우려던 "왜 안 보이지"라는
  // 공백이 오류 상황에서 되살아난다. 새 배너를 만들지 않고 기존 경로로 흘려 보인다.
  const shown = actionError ?? error ?? queueError

  async function cancel(runId: string) {
    setActionError(null)
    try {
      await client.runs.cancel(runId)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 그 대화가 이슈 줄 안에 있으면 그 줄을 펼친다. 대화가 아직 목록에 없으면(방금 시작한 첫 턴) 아무것도 하지 않는다 */
  function revealIssueOf(conversationId: string) {
    const conv = conversations.find((c) => c.id === conversationId)
    // 접힌 repo 구획 안이면 그 구획도 편다 (dock-repo-sections FR-7) — 기억한 접힘에서도 뺀다
    if (conv) {
      const repo = repoOfConversation(conv, repos)
      const key = repo ? `repo:${repo.id}` : 'other'
      setCollapsedSections((prev) => {
        if (!prev.has(key)) return prev
        const next = new Set(prev)
        next.delete(key)
        writeCollapsedSections(next)
        return next
      })
    }
    const issueId = conv?.issue?.id
    if (!issueId) return
    setExpandedIssues((prev) => prev.has(issueId) ? prev : new Set(prev).add(issueId))
  }

  function toggleSection(key: string) {
    setCollapsedSections((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      writeCollapsedSections(next)
      return next
    })
  }

  function toggleIssue(issueId: string) {
    setExpandedIssues((prev) => {
      const next = new Set(prev)
      if (next.has(issueId)) next.delete(issueId)
      else next.add(issueId)
      return next
    })
  }

  // 방금 시작한 대화는 아직 목록에 없다 — 들어오면 그때 이슈 줄을 펼친다 (FR-28). 같은 이슈로 두 번째 대화를
  // 시작하는 순간 목록이 이슈 줄로 접히는데, 펼치지 않으면 지금 보고 있는 대화가 목록에서 사라진다.
  const [revealPending, setRevealPending] = useState<string | null>(null)
  useEffect(() => {
    if (!revealPending || !conversations.some((c) => c.id === revealPending)) return
    revealIssueOf(revealPending)
    setRevealPending(null)
  }, [revealPending, conversations])

  function started(run: Run) {
    setRevealPending(conversationIdOf(run))
    setPickedId(conversationIdOf(run))
    setView('conversation')
    if (view === 'new') setQuery('')
    reveal()
    onRunStarted(run)
  }

  /**
   * 목록에서 대화를 **명시적으로** 골랐다.
   *
   * **자동 확인은 이 경로에만 걸린다** (FR-5·FR-6). `selected`나 마운트 effect에
   * 걸면 `pickedId`가 null일 때의 폴백(`openConversations[0]`)까지 타서, 도크를
   * 열기만 해도 최근 대화가 조용히 인박스에서 내려간다 — 사용자는 그 대화를 본
   * 적이 없다.
   */
  function pick(conv: Conversation) {
    setPickedId(conv.id)
    setView('conversation')
    reveal()
    void confirmSeen(conv)
  }

  /**
   * 본 대화를 인박스에서 내린다 (FR-5). 판정은 `renderer/conversationSeen.ts` 한 함수다 — 이슈 상세의
   * `대화 열기`도 같은 것을 쓴다(`docs/sdlc/conversation-issue/` FR-17).
   */
  async function confirmSeen(conv: Conversation) {
    try {
      await confirmConversationSeen(client, conv)
    } catch (err) {
      // 인박스 정리가 안 됐다고 대화를 못 보게 할 이유가 없다 (FR-8).
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  async function closeConversation(conv: Conversation) {
    setActionError(null)
    try {
      await client.runs.close(conv.id)
      // 지금 보고 있던 대화를 끝냈으면 새 대화로 돌아간다 (FR-23) — 사라진 대화를
      // 가리킨 채로 남으면 입력부가 어디로 보낼지 모르는 상태가 된다.
      if (pickedId === conv.id) {
        setPickedId(null)
        setView('new')
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  async function renameConversation(conv: Conversation, title: string) {
    setRenaming(null)
    setActionError(null)
    try {
      await client.runs.rename(conv.id, title)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  // 기다리는 제안 (agent-proposals FR-24) — 도크가 쥐고 보는 대화의 배너만 내린다. App을 거치지 않는다(assignIssue와 같다)
  const { proposals } = useProposals(workspaceId)
  async function acceptProposal(proposalId: string, choice: AcceptIssueProposal) {
    await client.proposals.accept(proposalId, choice)
  }
  async function declineProposal(proposalId: string) {
    await client.proposals.decline(proposalId)
  }

  /** 대화의 할당 이슈를 바꾸거나 뗀다 (conversation-issue FR-21). 뿌리 id에 찍는다 */
  async function assignIssue(conv: Conversation, issueId: string | null) {
    setActionError(null)
    try {
      await client.runs.assignIssue(conv.id, issueId)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  const shownConversation = view === 'new' ? null : selected
  // 보는 대화의 입력칸에 보낼 것이 있는가 — 대화 헤더의 `멈추기`는 그때만 선다(spec §8의 3, 결정
  // 2026-09-27). 입력칸이 비면 같은 자리의 전송 버튼이 이미 중지다. 키는 입력부의 초안 키와 같다.
  const hasDraft = useDraftFilled(draftKeyOf(shownConversation?.id ?? null, workspaceId))

  /**
   * 터미널의 `대화에 붙이기` — 고른 글을 코드 블록으로 지금 보는 대화의 입력칸 끝에 붙인다. 터미널의 repo가 곧 이 대화의
   * repo라(아래 `paneTarget`) 대상이 갈리지 않는다. 보내지는 않는다. 접힌 도크는 펼친다 — 입력부가 마운트하며 초안을 읽는다.
   */
  function sendToConversation(text: string) {
    const block = terminalSelectionBlock(text)
    if (!block) return
    drafts.append(draftKeyOf(shownConversation?.id ?? null, workspaceId), block)
    reveal()
  }

  // 코드 칸의 대상 repo (FR-6) — 보는 대화의 뿌리 cwd, 새 대화면 입력부의 작업 디렉토리
  const target = paneTarget(shownConversation, newCwd, repos)
  const targetRepo = target.repo
  // 이 대화가 그 repo의 worktree에서 도는가 (delegated-issues FR-43) — 칸은 repo 폴더를 보이므로 그렇다고 말하고,
  // 대화록의 `코드 칸에서 열기`는 숨긴다(agent가 고친 것은 worktree의 파일이라 칸이 여는 것은 다른 파일이다).
  const worktreeNote = worktreeNoteOf(shownConversation, targetRepo)
  const inWorktree = worktreeNote !== null
  const opener = useMemo<CodePaneOpener | null>(() => (targetRepo && !inWorktree
    ? {
      repoPath: targetRepo.path,
      open: (path, line) => {
        if (variantRef.current.kind === 'workspace') variantRef.current.onOpenPane('files')
        setOpenRequest({ path, line, nonce: ++openNonce.current })
      }
    }
    : null), [targetRepo, inWorktree])
  const slots = <SlotIndicator snapshot={queue} onChangeLimit={onChangeLimit} />
  const list = (
    <ConversationList
      open={visibleOpen}
      closed={visibleClosed}
      sections={sections}
      collapsedSections={collapsedSections}
      onToggleSection={toggleSection}
      filterRepo={filterRepo}
      onClearFilter={onClearRepoFilter}
      query={conversations.length > 0 ? query : null}
      onQuery={setQuery}
      hits={hits}
      selectedId={selected?.id ?? null}
      isNew={view === 'new'}
      repos={repos}
      repoNames={variant.kind === 'workspace'}
      showClosed={showClosed}
      renamingId={renaming?.where === 'list' ? renaming.id : null}
      expandedIssues={expandedIssues}
      onToggleIssue={toggleIssue}
      onPickNew={() => { setView('new'); setPickedId(null); reveal() }}
      onPick={pick}
      onRename={(conv, title) => void renameConversation(conv, title)}
      onClose={(conv) => void closeConversation(conv)}
      onToggleClosed={() => setShowClosed(!showClosed)}
      onStartRename={(id) => setRenaming({ id, where: 'list' })}
      onCancelRename={() => setRenaming(null)}
    />
  )
  const body = (
    <div className="dock-body">
      {shown && <div role="alert" className="form-error">{shown}</div>}
      <div className="dock-split">
        {listSlot ? createPortal(list, listSlot) : list}
        {/* key로 대화가 바뀔 때마다 언마운트→재마운트시킨다. key가 없으면 목록에서
            다른 대화를 골라도 RunPanel 인스턴스가 그대로 남아 입력 중이던
            프롬프트·모델이 다른 대화로 따라간다 — 예전에는 로그 뷰로 가면 RunPanel
            자체가 안 그려져 저절로 초기화됐지만, 지금은 대화마다 같은 RunPanel이
            계속 떠 있어 그 안전장치가 사라졌다.

            **key는 초안의 키와 같다** — 대화 id, 새 대화면 `new:<workspaceId>`
            (`docs/sdlc/conversation-timeline/` spec FR-31). 늘 'new'면 새 대화 칸이
            workspace를 넘어 같은 인스턴스로 남아 옛 workspace의 오류·고른 값을 들고 간다.
            쓰던 지시는 인스턴스가 아니라 초안 스토어가 쥐므로 다시 마운트돼도 남는다.

            **대화 칸은 헤더 · 대화록 · 입력부이고 스크롤은 대화록만 한다** (FR-41) —
            `.dock-main`은 넘치지 않는다. 헤더는 여기서 그린다(plan 다듬은 것 5): 필요한 것
            (대화·이름 바꾸기·끝내기·멈추기)이 전부 여기 있어 prop을 한 겹 덜 내린다. */}
        <CodePaneContext.Provider value={opener}>
          <div className="dock-main">
            <ConversationHeader
              conversation={shownConversation}
              repos={repos}
              renaming={shownConversation !== null
                && renaming?.where === 'header' && renaming.id === shownConversation.id}
              onStartRename={() => {
                if (shownConversation) setRenaming({ id: shownConversation.id, where: 'header' })
              }}
              onRename={(title) => {
                if (shownConversation) void renameConversation(shownConversation, title)
              }}
              onCancelRename={() => setRenaming(null)}
              onClose={() => { if (shownConversation) void closeConversation(shownConversation) }}
              onCancel={cancel}
              hasDraft={hasDraft}
              workspaceId={workspaceId}
              pendingIssue={view === 'new' ? draftIssue : null}
              onClearPendingIssue={onClearDraftIssue}
              onOpenIssue={onOpenIssue}
              onAssignIssue={(issueId) => {
                if (shownConversation) void assignIssue(shownConversation, issueId)
              }}
              // 홈 workspace에는 이슈가 없다 (home-conversation plan §0-11)
              canAssignIssue={variant.kind === 'workspace'}
              showRepo={variant.kind === 'workspace'}
            />
            <ConversationPanel
              key={draftKeyOf(shownConversation?.id ?? null, workspaceId)}
              conversation={shownConversation}
              pendingIssue={view === 'new' ? draftIssue : null}
              workspaceId={workspaceId}
              workspaces={workspaces}
              repos={repos}
              reposError={reposError}
              chips={chips}
              onRemoveChip={onRemoveChip}
              onStarted={started}
              onCancel={cancel}
              draftPrompt={draftPrompt}
              draftCwd={draftCwd}
              selectedRepoId={selectedRepoId}
              onCwdChange={setNewCwd}
              homeCwd={homeCwd}
              // 그 대화가 실제로 열린 뒤에만 넘긴다 — runs가 아직 오기 전에는 새 대화 칸이 서 있어 거기에 포커스가 가 버린다
              focusInput={replyRequested && shownConversation !== null}
              onFocusInputConsumed={() => setReplyRequested(false)}
              proposal={bannerOf(proposals, shownConversation)}
              onAcceptProposal={acceptProposal}
              onDeclineProposal={declineProposal}
            />
          </div>
        </CodePaneContext.Provider>
      </div>
    </div>
  )

  return (
    <>
      {variant.kind === 'home'
        ? (
            <DockFrame
              open={variant.open}
              onOpenChange={variant.onOpenChange}
              title="홈 대화"
              header={(
                <>
                  {/* 홈 도크의 안내 (FR-12·FR-13a) — 버튼이 아니라 글자다. 접혀 있으면 대화 수와 마지막 활동을 같이 보인다 */}
                  <span className="dock-home-note">
                    <span>모든 workspace를 읽습니다</span>
                    <span className="dock-home-badge">읽기 전용</span>
                    {!variant.open && openConversations.length > 0 && (
                      <span className="dock-home-count">
                        대화 {openConversations.length} · {clock(openConversations[0]!.last.endedAt ?? openConversations[0]!.last.createdAt)}
                      </span>
                    )}
                  </span>
                  {slots}
                </>
              )}
            >
              {body}
            </DockFrame>
          )
        : (
            // workspace의 대화는 가운데의 높이를 다 쓴다 (docs/sdlc/right-tabs/ FR-14). 넓히는 길은 오른쪽 칸을 닫는 것이다
            <section className="dock dock-open dock-fill">
              <header className="dock-header">
                <span className="dock-label">대화</span>
                {slots}
              </header>
              {body}
            </section>
          )}
      {/* 터미널 · 폴더 · 그림판 — 오른쪽 칸의 도구 자리에 그린다. 대상은 도크가 보는 대화의 repo다 */}
      {paneKind !== null && paneSlot && createPortal(
          <div className="code-box">
            {worktreeNote && (
              <div className="code-worktree-note" role="note">
                <span>이 대화는 worktree에서 돕니다. 칸은 repo 폴더를 보입니다.</span>
                {worktreeNote.issueId !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      client.delegations.openInEditor(worktreeNote.issueId!).catch((err: unknown) => {
                        setActionError(err instanceof Error ? err.message : String(err))
                      })
                    }}
                  >
                    worktree 열기
                  </button>
                )}
              </div>
            )}
            {targetRepo && paneKind === 'files' && (
              <FilePane
                workspaceId={workspaceId}
                repo={targetRepo}
                openRequest={openRequest}
                onOpenRequestConsumed={() => setOpenRequest(null)}
              />
            )}
            {/* repo가 바뀌면 그 repo의 셸에 새로 붙는다 — 앞 셸은 core에서 계속 돈다(terminal-spec FR-6) */}
            {targetRepo && paneKind === 'terminal' && (
              <TerminalPane
                key={targetRepo.id}
                workspaceId={workspaceId}
                repo={targetRepo}
                onSendSelection={sendToConversation}
              />
            )}
            {/* repo가 바뀌면 그 repo의 그림으로 새로 시작한다 — 앞 그림의 대기 중인 저장은 언마운트가 흘려보낸다 (FR-18) */}
            {targetRepo && paneKind === 'drawing' && (
              <DrawingPane
                key={targetRepo.id}
                workspaceId={workspaceId}
                repo={targetRepo}
              />
            )}
            {!targetRepo && (
              <section className="code-pane code-pane-empty" aria-label="코드 칸">
                <p className="code-pane-hint">{target.reason}</p>
              </section>
            )}
          </div>,
        paneSlot
      )}
    </>
  )
}
