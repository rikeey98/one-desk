import { useState } from 'react'
import { BLOCKED_TEXT, handLabel, taskRow, type RowContext, type TaskRow } from '../../home/taskRows'
import type { TaskDesk } from '../../hooks/useTaskProposals'
import { RepoPick } from './RepoPick'
import type { DispatchTarget, TaskProposal } from '@shared/models'

/**
 * 한 턴이 낸 할 일 제안 — 줄마다 제목과 맡길 repo, 아래에 버튼 하나 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-16~19). 상자도 설명도
 * 없다. 말해야 할 것이 있을 때만 제목 아래에 한 줄이 더 선다.
 */
export function TaskRows({ proposals, desk, context, onOpenIssue, onOpenSettings, onFocusLost }: {
  proposals: readonly TaskProposal[]
  desk: Pick<TaskDesk, 'edits' | 'edit' | 'failures' | 'busy' | 'hand' | 'decline'>
  context: RowContext
  onOpenIssue: (workspaceId: string, issueId: string) => void
  onOpenSettings: () => void
  /** 누른 버튼이 줄과 함께 사라졌다 — 포커스를 받을 곳은 부모가 안다 */
  onFocusLost: () => void
}) {
  const [openId, setOpenId] = useState<string | null>(null)
  const rows = proposals.map((p) => taskRow(p, desk.edits[p.id] ?? {}, context))
  const { blocked, repos } = context.targets
  const button = handLabel(rows, blocked)
  // 버튼은 답과 함께 사라진다 — 무엇이 됐는지 화면 낭독기에 말한다. 거부된 줄은 제 까닭이 말한다
  const [said, setSaid] = useState(false)
  const results = rows.flatMap((r) => (r.status === 'pending' ? [] : [`${r.title} ${DONE_TEXT[r.status]}`])).join(', ')
  const settle = async (run: Promise<void>) => {
    setSaid(false)
    await run
    setSaid(true)
    // 줄이 다시 그려진 뒤에 본다
    requestAnimationFrame(() => { if (document.activeElement === document.body) onFocusLost() })
  }
  return (
    <div className="task-rows" role="group" aria-label="할 일 제안">
      <span role="status" className="sr-only">{said ? results : ''}</span>
      <ul>
        {rows.map((row) => (
          <Row
            key={row.proposal.id}
            row={row}
            repos={repos}
            open={openId === row.proposal.id}
            failure={desk.failures[row.proposal.id] ?? null}
            busy={desk.busy}
            onToggle={() => setOpenId((prev) => (prev === row.proposal.id ? null : row.proposal.id))}
            onEdit={(patch) => desk.edit(row.proposal.id, patch)}
            onMakeIssue={() => void settle(desk.hand([row], false))}
            onDecline={() => void settle(desk.decline(row))}
            onOpenIssue={onOpenIssue}
          />
        ))}
      </ul>
      {button && (
        <div className="task-hand">
          <button type="button" className="task-hand-button" disabled={button.disabled || desk.busy} onClick={() => void settle(desk.hand(rows.filter((r) => r.counts), true))}>
            {button.label}
          </button>
          {blocked && (
            <span className="task-note">{BLOCKED_TEXT[blocked]} <button type="button" className="task-link" onClick={onOpenSettings}>설정 열기</button></span>
          )}
        </div>
      )}
    </div>
  )
}

const DONE_TEXT: Record<Exclude<TaskRow['status'], 'pending'>, string> = {
  delegated: '맡겼습니다', 'issue-only': '이슈로 만들었습니다', declined: '그만뒀습니다'
}

function Row({ row, repos, open, failure, busy, onToggle, onEdit, onMakeIssue, onDecline, onOpenIssue }: {
  row: TaskRow
  repos: readonly DispatchTarget[]
  open: boolean
  failure: string | null
  busy: boolean
  onToggle: () => void
  onEdit: (patch: { title?: string; body?: string; repoId?: string; asNew?: boolean }) => void
  onMakeIssue: () => void
  onDecline: () => void
  onOpenIssue: (workspaceId: string, issueId: string) => void
}) {
  const { proposal, existing, target } = row
  if (row.status !== 'pending') {
    const made = proposal.madeIssue
    return (
      <li className="task-row task-row-done">
        <div className="task-line">
          {made
            ? <button type="button" className="task-title task-link" onClick={() => onOpenIssue(made.workspaceId, made.id)}>{made.title}</button>
            : <span className="task-title">{row.title}</span>}
          <span className="task-done">{DONE_TEXT[row.status]}</span>
        </div>
      </li>
    )
  }
  const reasons = proposal.payload.candidates.flatMap((c) => {
    const repo = repos.find((r) => r.repoId === c.repoId)
    return repo && c.reason ? [{ name: repo.name, reason: c.reason }] : []
  })
  const name = row.title || '제목 없음'
  return (
    <li className="task-row">
      <div className="task-line">
        <button type="button" className="task-title" aria-expanded={open} onClick={onToggle}>{name}</button>
        {row.repoFixed
          ? target && <span className="task-repo">{target.workspaceName} · {target.name}</span>
          : (
            <RepoPick
              repos={row.repoScope === null ? repos : repos.filter((r) => r.workspaceId === row.repoScope)}
              value={target}
              onPick={(repoId) => { if (repoId !== null) onEdit({ repoId }) }}
              label={`${name}의 repo`}
              auto={false}
              first={proposal.payload.candidates}
              emptyText="repo 고르기"
              disabled={busy}
            />
          )}
      </div>
      {row.note && <p className="task-note">{row.note}</p>}
      {failure && <p role="alert" className="task-note task-failure">{failure}</p>}
      {open && (
        <div className="task-detail">
          {!existing && (
            <>
              <input aria-label="할 일 제목" value={row.title} maxLength={200} disabled={busy} onChange={(e) => onEdit({ title: e.target.value })} />
              <textarea aria-label="할 일 내용" value={row.body} rows={4} disabled={busy} onChange={(e) => onEdit({ body: e.target.value })} />
            </>
          )}
          {reasons.length > 0 && (
            <dl className="task-reasons">
              {reasons.map((r) => <div key={r.name}><dt>{r.name}</dt><dd>{r.reason}</dd></div>)}
            </dl>
          )}
          <div className="task-actions">
            {existing
              ? <button type="button" disabled={busy} onClick={() => onEdit({ asNew: true })}>새 이슈로 만들기</button>
              : <button type="button" disabled={busy || !target || row.title.trim() === ''} onClick={onMakeIssue}>이슈로만 만들기</button>}
            <button type="button" disabled={busy} onClick={onDecline}>그만두기</button>
          </div>
        </div>
      )}
    </li>
  )
}
