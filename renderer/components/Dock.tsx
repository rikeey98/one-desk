import { useMemo, useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useClient } from '../client/ClientProvider'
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
import { useConversationDesk } from '../hooks/useConversationDesk'
import type { ContextChip } from '../context'
import type { AcceptIssueProposal, QueueSnapshot, Repo, Run, Workspace } from '@shared/models'
import type { PendingIssue } from '../cwdRule'

export function Dock({
  pane, onOpenPane, onReveal, listSlot, runs, error, workspaceId, workspaces, repos, reposError, queue, queueError, onChangeLimit, chips, onRemoveChip,
  onRunStarted, draftPrompt, draftCwd, selectedRepoId, onClearRepoFilter, focusConversationId, onFocusConsumed,
  // 개발 버전: 선택 prop이다 — plan에서 필수로 올리고 App 배선 테스트를 붙인다 (conversation-issue spec §7).
  draftIssue = null, onClearDraftIssue = () => {}, focusNew = false, onOpenIssue = () => {}
}: {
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
  const openPane = useRef(onOpenPane)
  openPane.current = onOpenPane
  // 새 대화 칸의 작업 디렉토리 — 입력부가 알린다(FR-6). 이어 가는 대화는 뿌리 cwd를 쓴다
  const [newCwd, setNewCwd] = useState('')
  // 대화록의 `코드 칸에서 열기` (FR-23)
  const [openRequest, setOpenRequest] = useState<OpenRequest | null>(null)
  const openNonce = useRef(0)
  // 칸이 그려질 자리 — 오른쪽 칸의 도구 자리다. 내용은 여기서 그려 포털로 보낸다
  const paneSlot = useCodePaneSlot()

  const desk = useConversationDesk({
    workspaceId, runs, repos, selectedRepoId, focusConversationId, focusNew, onFocusConsumed,
    onReveal, onStarted: onRunStarted
  })
  const { shown: shownConversation, isNew, actionError, setActionError, cancel } = desk
  // 큐 조회가 실패하면 표시기가 그냥 안 보인다 — 이 기능이 메우려던 "왜 안 보이지"라는
  // 공백이 오류 상황에서 되살아난다. 새 배너를 만들지 않고 기존 경로로 흘려 보인다.
  const shown = actionError ?? error ?? queueError

  // 기다리는 제안 (agent-proposals FR-24) — 도크가 쥐고 보는 대화의 배너만 내린다. App을 거치지 않는다(assignIssue와 같다)
  const { proposals } = useProposals(workspaceId)
  async function acceptProposal(proposalId: string, choice: AcceptIssueProposal) {
    await client.proposals.accept(proposalId, choice)
  }
  async function declineProposal(proposalId: string) {
    await client.proposals.decline(proposalId)
  }

  // 보는 대화의 입력칸에 보낼 것이 있는가 — 대화 헤더의 `멈추기`는 그때만 선다(spec §8의 3, 결정
  // 2026-09-27). 입력칸이 비면 같은 자리의 전송 버튼이 이미 중지다. 키는 입력부의 초안 키와 같다.
  const hasDraft = useDraftFilled(draftKeyOf(shownConversation?.id ?? null, workspaceId))

  /**
   * 터미널의 `대화에 붙이기` — 고른 글을 코드 블록으로 지금 보는 대화의 입력칸 끝에 붙인다. 터미널의 repo가 곧 이 대화의
   * repo라(아래 `paneTarget`) 대상이 갈리지 않는다. 보내지는 않는다.
   */
  function sendToConversation(text: string) {
    const block = terminalSelectionBlock(text)
    if (!block) return
    drafts.append(draftKeyOf(shownConversation?.id ?? null, workspaceId), block)
    onReveal()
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
        openPane.current('files')
        setOpenRequest({ path, line, nonce: ++openNonce.current })
      }
    }
    : null), [targetRepo, inWorktree])
  const list = (
    <ConversationList {...desk.list} onClearFilter={onClearRepoFilter} repoNames proposalCounts={null} />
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
              {...desk.headerRename}
              onClose={() => { if (shownConversation) void desk.closeConversation(shownConversation) }}
              onCancel={cancel}
              hasDraft={hasDraft}
              workspaceId={workspaceId}
              pendingIssue={isNew ? draftIssue : null}
              onClearPendingIssue={onClearDraftIssue}
              onOpenIssue={onOpenIssue}
              onAssignIssue={(issueId) => {
                if (shownConversation) void desk.assignIssue(shownConversation, issueId)
              }}
            />
            <ConversationPanel
              key={draftKeyOf(shownConversation?.id ?? null, workspaceId)}
              conversation={shownConversation}
              pendingIssue={isNew ? draftIssue : null}
              workspaceId={workspaceId}
              workspaces={workspaces}
              repos={repos}
              reposError={reposError}
              chips={chips}
              onRemoveChip={onRemoveChip}
              onStarted={desk.started}
              onCancel={cancel}
              draftPrompt={draftPrompt}
              draftCwd={draftCwd}
              selectedRepoId={selectedRepoId}
              onCwdChange={setNewCwd}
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
      {/* 대화는 가운데의 높이를 다 쓴다 (docs/sdlc/right-tabs/ FR-14). 넓히는 길은 오른쪽 칸을 닫는 것이다 */}
      <section className="dock dock-open dock-fill">
        <header className="dock-header">
          <span className="dock-label">대화</span>
          <SlotIndicator snapshot={queue} onChangeLimit={onChangeLimit} />
        </header>
        {body}
      </section>
      {/* 터미널 · 폴더 · 그림판 — 오른쪽 칸의 도구 자리에 그린다. 대상은 도크가 보는 대화의 repo다 */}
      {pane !== null && paneSlot && createPortal(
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
            {targetRepo && pane === 'files' && (
              <FilePane
                workspaceId={workspaceId}
                repo={targetRepo}
                openRequest={openRequest}
                onOpenRequestConsumed={() => setOpenRequest(null)}
              />
            )}
            {/* repo가 바뀌면 그 repo의 셸에 새로 붙는다 — 앞 셸은 core에서 계속 돈다(terminal-spec FR-6) */}
            {targetRepo && pane === 'terminal' && (
              <TerminalPane
                key={targetRepo.id}
                workspaceId={workspaceId}
                repo={targetRepo}
                onSendSelection={sendToConversation}
              />
            )}
            {/* repo가 바뀌면 그 repo의 그림으로 새로 시작한다 — 앞 그림의 대기 중인 저장은 언마운트가 흘려보낸다 (FR-18) */}
            {targetRepo && pane === 'drawing' && (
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
