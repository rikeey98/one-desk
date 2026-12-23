import { useEffect, useState } from 'react'
import { useClient } from '../client/ClientProvider'
import { ConfirmButton } from './ConfirmButton'
import { DELEGATION_PHASE_LABELS, changesText, splitBlocked } from '../delegationPhase'
import type { DelegationEnder } from '../hooks/useDelegations'
import type { DelegationView, WorktreeChanges } from '@shared/models'

export const OPEN_DELEGATED_CONVERSATION = '맡긴 대화 보기'

type Counted = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; changes: WorktreeChanges | null }

/**
 * 맡김 띠 (`docs/sdlc/delegated-issues/` spec FR-37·§5) — 단계마다 한 줄. 이슈 상세의 제목 아래와 인박스 카드의 단추 줄 위에 선다.
 *
 * 그리는 것과 누른 것을 core에 넘기는 것뿐이다: 단계는 core가 준 `view.phase`이고, 닫기의 순서(프로세스를 내리고 → 세고 → 치운다)도
 * core의 것이다. **렌더러가 넘기는 것은 이슈 id뿐이다.**
 *
 * `ender`는 닫기·거두기의 한 흐름이다 — 상세에서는 `맡김 거두기` 단추가 같은 것을 쥔다(되묻기가 한 자리에 서야 한다).
 */
export function DelegationStrip({ view, ender, onOpenConversation }: {
  view: DelegationView
  ender: DelegationEnder
  /** 이슈 상세에서만 — 인박스 카드에는 같은 일을 하는 단추가 이미 있다. 패널 창에는 도크가 없어 넘기지 않는다 */
  onOpenConversation?: () => void
}) {
  const client = useClient()
  const [counted, setCounted] = useState<Counted>({ state: 'loading' })
  const [actionError, setActionError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const reviewing = view.phase === 'review'

  // 변경 요약 — 띠가 확인 대기로 설 때마다 다시 센다(되돌려 보낸 턴이 끝나면 단계가 다시 여기로 온다)
  useEffect(() => {
    if (!reviewing) return
    let stale = false
    setCounted({ state: 'loading' })
    client.delegations.changes(view.issueId).then(
      (changes) => { if (!stale) setCounted({ state: 'ready', changes }) },
      () => { if (!stale) setCounted({ state: 'failed' }) }
    )
    return () => { stale = true }
  }, [client, view.issueId, reviewing])

  async function act(run: () => Promise<unknown>) {
    setActionError(null)
    try { await run() } catch (err) { setActionError(err instanceof Error ? err.message : String(err)) }
  }

  const blocked = view.phase === 'blocked' && view.blocked ? splitBlocked(view.blocked.message) : null
  const openConversation = onOpenConversation && view.conversationId !== null && (
    <button type="button" className="strip-action" onClick={onOpenConversation}>{OPEN_DELEGATED_CONVERSATION}</button>
  )
  const { pending } = ender
  const error = ender.error ?? actionError

  return (
    <div className={`delegation-strip delegation-${view.phase}`} role="group" aria-label="맡김">
      <div className="delegation-line">
        <span className="delegation-label">맡김</span>
        <span className="delegation-phase">{DELEGATION_PHASE_LABELS[view.phase]}</span>
        {view.phase === 'queued' && view.idle && <span className="delegation-note">{view.idle.reason}</span>}
        {view.phase === 'preparing' && <span className="delegation-note">worktree를 만들고 준비 명령을 돌립니다</span>}
        {reviewing && counted.state === 'loading' && <span role="status" className="delegation-note">변경을 세는 중…</span>}
        {reviewing && counted.state === 'failed' && <span role="status" className="delegation-note">변경을 읽지 못했습니다</span>}
        {reviewing && counted.state === 'ready' && (
          <span className="delegation-changes">
            {counted.changes ? changesText(counted.changes) : view.worktree?.branch ?? 'worktree가 없습니다'}
          </span>
        )}
        {blocked && <span className="delegation-reason">{blocked.head}</span>}
        {/* 닫기·거두기는 길게 열린다 — 프로세스를 내리고 기다리고, 커밋의 훅, 큰 폴더의 삭제 (spec §6의 13) */}
        {ender.busy && <span role="status" className="delegation-note">worktree를 정리하는 중…</span>}

        <span className="delegation-actions">
          {reviewing && !pending && (
            <>
              <button type="button" className="strip-action strip-primary" disabled={ender.busy} onClick={() => void ender.end(true)}>
                확인하고 닫기
              </button>
              {view.worktree && (
                <>
                  <button type="button" className="strip-action" onClick={() => void act(() => client.delegations.openInEditor(view.issueId))}>
                    worktree 열기
                  </button>
                  <button
                    type="button"
                    className="strip-action"
                    onClick={() => void act(async () => {
                      await navigator.clipboard.writeText(view.worktree!.branch)
                      setCopied(true)
                    })}
                  >
                    브랜치 이름 복사
                  </button>
                  {copied && <span role="status" className="delegation-note">복사했습니다</span>}
                </>
              )}
            </>
          )}
          {view.phase === 'blocked' && view.blocked?.kind !== 'run' && (
            <button type="button" className="strip-action" onClick={() => void act(() => client.delegations.retry(view.issueId))}>
              맡김 다시 시도
            </button>
          )}
          {(view.phase === 'running' || view.phase === 'needs-answer' || reviewing || view.blocked?.kind === 'run') && openConversation}
        </span>
      </div>

      {/* 커밋 안 한 변경이 있어 core가 쓰지 않고 되물었다 — 닫기든 거두기든 같은 두 갈래다 */}
      {pending && (
        <div className="delegation-pending" role="group" aria-label="커밋 안 한 변경">
          <span className="delegation-warning">
            커밋하지 않은 변경 {pending.changes.files}개 파일이 있습니다. 버리면 사라집니다.
          </span>
          <button type="button" className="strip-action strip-primary" disabled={ender.busy} onClick={() => void ender.end(pending.complete, 'commit')}>
            {pending.complete ? '커밋하고 닫기' : '커밋하고 거두기'}
          </button>
          <ConfirmButton
            className="strip-action strip-danger"
            label={pending.complete ? '변경 버리고 닫기' : '변경 버리고 거두기'}
            confirmLabel="정말 버리기"
            onConfirm={() => { void ender.end(pending.complete, 'discard') }}
          />
          <button type="button" className="strip-action" disabled={ender.busy} onClick={ender.cancel}>그만두기</button>
        </div>
      )}

      {blocked?.rest && (
        <details className="delegation-output">
          <summary>막힌 까닭 전부 보기</summary>
          <pre>{blocked.rest}</pre>
        </details>
      )}
      {error && <div role="alert" className="form-error">{error}</div>}
    </div>
  )
}
