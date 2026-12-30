import { useRef } from 'react'
import { Transcript } from './Transcript'
import { RunPanel } from './RunPanel'
import type { Conversation } from '../conversation'
import type { ContextChip } from '../context'
import { issueToCarry } from '@shared/conversationIssue'
import { composerStateOf } from './ComposerNotices'
import { useResend } from '../hooks/useResend'
import { IssueProposalBanner } from './IssueProposalBanner'
import type { IssueBanner } from '../proposal'
import type { AcceptIssueProposal, Repo, Run, Workspace } from '@shared/models'
import type { PendingIssue } from '../cwdRule'

/**
 * 대화 하나. 위는 대화록, 아래는 입력이다 (설계 §4-1).
 *
 * 새 대화는 conversation이 null일 뿐 같은 컴포넌트다 — 대화록이 비어 있고
 * 입력부가 작업 디렉토리를 고르게 한다.
 *
 * 헤더(제목·메뉴·링)와 "이 대화에 담긴 것" 줄은 여기 없다 — Dock이 그리는 `ConversationHeader`로
 * 옮겨 갔다(`docs/sdlc/conversation-timeline/` spec FR-33, plan 다듬은 것 5). 대화록만 스크롤하고
 * 입력부는 바닥에 고정된다(FR-41).
 */
export function ConversationPanel({
  conversation, workspaceId, workspaces, repos, reposError, chips, onRemoveChip,
  onStarted, onCancel, draftPrompt, draftCwd, selectedRepoId, onCwdChange, pendingIssue = null, proposal, onAcceptProposal, onDeclineProposal
}: {
  conversation: Conversation | null
  /** 새 대화 칸에 걸린 할당 예정 이슈 (conversation-issue FR-20). 대화가 있으면 쓰지 않는다 */
  pendingIssue?: PendingIssue | null
  workspaceId: string
  workspaces: Workspace[]
  repos: Repo[]
  reposError: string | null
  chips: ContextChip[]
  onRemoveChip: (chip: ContextChip) => void
  onStarted: (run: Run) => void
  onCancel: (runId: string) => void
  draftPrompt: string
  draftCwd: string | null
  selectedRepoId: string | null
  /** 입력부의 작업 디렉토리 — 새 대화 칸의 코드 칸이 따른다 (`docs/sdlc/code-editor/` FR-6). 그대로 흘려 보낸다 */
  onCwdChange: (cwd: string) => void
  /**
   * 이 대화의 `이 대화를 이슈로 만들까요?` (`docs/sdlc/agent-proposals/` FR-21·24) — 도크가 `bannerOf`로 골라 내린다. **필수다** —
   * 선택이면 도크의 한 줄을 지워도 조용히 컴파일되고 배너가 영영 서지 않는다
   */
  proposal: IssueBanner | null
  /** 실패하면 던진다 — 배너가 이유를 보인다 */
  onAcceptProposal: (proposalId: string, choice: AcceptIssueProposal) => Promise<void>
  onDeclineProposal: (proposalId: string) => Promise<void>
}) {
  const { error: resendError, resend } = useResend(conversation?.id ?? null, onStarted)
  // 입력칸 — 대화록의 답하기(FR-44)가 여기에 포커스를 준다. 입력부와 대화록이 둘 다 이 칸의
  // 자식이라 여기서 잇는다.
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const { reserved, running, reservation, waitingFirst } = composerStateOf(conversation)
  // 다음 턴에 함께 실릴 할당 이슈 (conversation-issue FR-9·FR-12). 새 대화면 할당 예정이 첫 턴에 실리고, 이어 가는
  // 대화면 아직 실린 적 없는 할당만 실린다 — 규칙은 core가 실제로 싣는 것과 같은 함수다(FR-10).
  const carriedIssue = conversation
    ? (conversation.issue && issueToCarry(conversation.issue.id, conversation.runs) ? conversation.issue : null)
    : pendingIssue

  return (
    <div className="conversation-panel">
      {/* 답하기(FR-44)는 입력칸에 포커스를 준다 — 보낼 대상은 이미 이 대화다. */}
      {conversation
        ? (
          <Transcript
            conversation={conversation}
            onCancel={onCancel}
            onResend={resend}
            onAnswer={() => inputRef.current?.focus()}
            extras={null}
          />
        )
        : <div className="panel-empty">지시를 입력하면 대화가 시작됩니다</div>}
      {resendError && <div role="alert" className="form-error">{resendError}</div>}
      {/* 대화록과 입력부 사이 (FR-21) — 제안은 턴의 끝에 오고 사람은 그때 마지막 답과 입력칸을 본다. key가 제안 id라 새 제안이
          오면 그 제목으로 다시 시작한다(FR-4) */}
      {proposal && (
        <IssueProposalBanner
          key={proposal.proposal.id}
          banner={proposal}
          repos={repos}
          onAccept={(choice) => onAcceptProposal(proposal.proposal.id, choice)}
          onDecline={() => onDeclineProposal(proposal.proposal.id)}
        />
      )}
      <RunPanel
        conversation={conversation}
        workspaceId={workspaceId}
        workspaces={workspaces}
        repos={repos}
        reposError={reposError}
        chips={chips}
        onRemoveChip={onRemoveChip}
        onStarted={onStarted}
        draftPrompt={draftPrompt}
        draftCwd={draftCwd}
        selectedRepoId={selectedRepoId}
        reserved={reserved}
        running={running}
        reservation={reservation}
        waitingFirst={waitingFirst}
        onCancel={onCancel}
        inputRef={inputRef}
        carriedIssue={carriedIssue}
        pendingIssue={pendingIssue}
        onCwdChange={onCwdChange}
      />
    </div>
  )
}
