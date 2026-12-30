import { useEffect, useMemo, useState, type ComponentProps } from 'react'
import { useClient } from '../client/ClientProvider'
import type { ConversationList } from '../components/ConversationList'
import {
  conversationIdOf, filterByRepo, groupConversations, repoOfConversation, searchConversations, sectionByRepo, type Conversation
} from '../conversation'
import { confirmSeen as confirmConversationSeen } from '../conversationSeen'
import { readCollapsedSections, writeCollapsedSections } from '../dockSections'
import type { Repo, Run } from '@shared/models'

export interface ConversationDeskInput {
  workspaceId: string
  /** 최신순 평평한 목록 (`useRuns`) */
  runs: Run[]
  repos: Repo[]
  selectedRepoId: string | null
  /** 이 대화를 연다. 일회성 지시다 — 열면 `onFocusConsumed`로 치운다 */
  focusConversationId: string | null
  /** 새 대화 칸을 연다. 역시 일회성이다 */
  focusNew: boolean
  onFocusConsumed: () => void
  /** 대화를 고르거나 시작했다 — 부른 쪽이 그것을 보이게 만든다 */
  onReveal: () => void
  onStarted: (run: Run) => void
}

/**
 * 대화 고르기 — 고른 대화 · 새 대화 칸 · 이름 바꾸기 · 끝내기 · 찾기 · 자동 확인과 목록 (`docs/sdlc/home-dispatch/dispatch-plan.md` §1).
 * workspace의 도크와 홈 화면이 같이 쓴다. 그리는 것은 부른 쪽이고, 여기에는 화면이 없다.
 */
export function useConversationDesk({
  workspaceId, runs, repos, selectedRepoId, focusConversationId, focusNew, onFocusConsumed, onReveal, onStarted
}: ConversationDeskInput) {
  const client = useClient()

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
    onReveal()
    onFocusConsumed()
  }, [focusConversationId])

  // 이슈 상세의 `대화 시작` (conversation-issue FR-15) — 새 대화 칸으로 옮겨 펼친다. 위와 같은 일회성 지시다.
  useEffect(() => {
    if (!focusNew) return
    setPickedId(null)
    setView('new')
    onReveal()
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
    onReveal()
    onStarted(run)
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
    onReveal()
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

  /** 대화의 할당 이슈를 바꾸거나 뗀다 (conversation-issue FR-21). 뿌리 id에 찍는다 */
  async function assignIssue(conv: Conversation, issueId: string | null) {
    setActionError(null)
    try {
      await client.runs.assignIssue(conv.id, issueId)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  const shown = view === 'new' ? null : selected
  /** 목록에 그대로 넘긴다. 거름 풀기와 repo 이름을 보일지는 부른 쪽이 정한다 */
  const list: Omit<ComponentProps<typeof ConversationList>, 'onClearFilter' | 'repoNames' | 'proposalCounts'> = {
    open: visibleOpen,
    closed: visibleClosed,
    sections,
    collapsedSections,
    onToggleSection: toggleSection,
    filterRepo,
    query: conversations.length > 0 ? query : null,
    onQuery: setQuery,
    hits,
    selectedId: selected?.id ?? null,
    isNew: view === 'new',
    repos,
    showClosed,
    renamingId: renaming?.where === 'list' ? renaming.id : null,
    expandedIssues,
    onToggleIssue: toggleIssue,
    onPickNew: () => { setView('new'); setPickedId(null); onReveal() },
    onPick: pick,
    onRename: (conv, title) => void renameConversation(conv, title),
    onClose: (conv) => void closeConversation(conv),
    onToggleClosed: () => setShowClosed(!showClosed),
    onStartRename: (id) => setRenaming({ id, where: 'list' }),
    onCancelRename: () => setRenaming(null)
  }

  return {
    /** 보는 대화. 새 대화 칸이면 null */
    shown,
    isNew: view === 'new',
    openConversations,
    list,
    actionError,
    setActionError,
    cancel,
    started,
    closeConversation,
    assignIssue,
    /** 대화 헤더의 이름 바꾸기 — 목록 줄과 한 state를 나눠 쓴다 */
    headerRename: {
      renaming: shown !== null && renaming?.where === 'header' && renaming.id === shown.id,
      onStartRename: () => { if (shown) setRenaming({ id: shown.id, where: 'header' }) },
      onRename: (title: string) => { if (shown) void renameConversation(shown, title) },
      onCancelRename: () => setRenaming(null)
    }
  }
}
