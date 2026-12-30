import { useState, type ReactNode } from 'react'
import { inboxCategory, isOngoing, CATEGORY_LABELS, type InboxCategory } from '@shared/inbox'
import { titleOf } from '@shared/conversationTitle'
import type { DelegationView, InboxBlocked, InboxDigest, Run, SummarySettings, Workspace } from '@shared/models'
import { conversationIdOf } from '../conversation'
import { splitBlocked } from '../delegationPhase'
import { previewOf } from '../itemPreview'
import {
  groupByStatus, groupByWorkspace, isBlockedEntry, isOngoingRun, readInboxCollapsed, readInboxView, sortInbox, sourceLabel, stampOf,
  STATUS_LABELS, summaryLines, wantsSummary,
  writeInboxCollapsed, writeInboxView,
  type InboxContent, type InboxDigests, type InboxEntry, type InboxMode, type InboxOrder, type InboxView, type ReposByWorkspace
} from '../inboxView'
import { Markdown } from './Markdown'
import { DelegationStrip } from './DelegationStrip'
import { SummaryPicker } from './SummaryPicker'
import { useDelegationEnd } from '../hooks/useDelegations'
import { IconArrowDown, IconChevronRight } from './icons'

/** 지시의 첫 줄만. 목록에서는 그것으로 충분하다. */
function label(run: Run): string {
  const text = run.userPrompt.trim().split('\n')[0] ?? ''
  return text.length > 60 ? `${text.slice(0, 60)}…` : text || '(빈 지시)'
}

function when(ms: number | null): string {
  return ms === null ? '' : new Date(ms).toLocaleString('ko-KR')
}

/** 카드 머리의 시각 — 끝나지 않은 턴은 `… 시작`·`… 보냄` (`stampOf`) */
function stamp(run: InboxEntry): string {
  const { at, suffix } = stampOf(run)
  return suffix === null ? when(at) : `${when(at)} ${suffix}`
}

/**
 * 카테고리마다 다음 수를 미리 제시한다 (설계 §5).
 *
 * **도는 대화에는 `대화 열기`뿐이다** (`docs/sdlc/inbox-views/` spec §6 FR-24). 확인함·보관은 뿌리에 확인 표시를 찍는데, 그
 * 표시는 새 턴을 만들 때만 지워진다 — 도는 중에 찍으면 그 턴의 결과가 인박스에 오지 않는다.
 */
function shows(
  category: InboxCategory, action: 'open' | 'restart' | 'confirm' | 'archive' | 'makeIssue' | 'closeIssue', reviewing: boolean
): boolean {
  if (isOngoing(category)) return action === 'open'
  // 확인 대기인 맡김은 확인 표시로 내려가지 않는다 — 눌러도 남는 단추를 두지 않는다 (home-dispatch review-spec FR-3)
  if (reviewing && (action === 'confirm' || action === 'archive')) return false
  switch (action) {
    // 대화창이 로그와 이어서 실행을 함께 주므로 "대화 열기" 하나로 충분하다
    // (설계 §5 — 옛 "로그 보기"·"이어서 실행" 두 조건의 합집합). dropped라고
    // 예외로 숨기지 않는다 — 항목은 run이 아니라 대화이고, 대표 턴이 시작
    // 전에 취소됐어도(모든 턴이 그랬을 때만 그렇다 — representativeTurn) 대화록이 있다. 1턴짜리 대화가 시작도 못
    // 하고 dropped됐다면 열었을 때 Transcript의 pending 이른 반환은 걸리지
    // 않는다 — 그건 status === 'pending'에만 걸리고 취소된 턴은 이미
    // 'canceled'다. 대신 사용자 프롬프트와 "canceled" 상태 칩이 그려진다
    // (빈 대화록이 아니다). 그래도 열 수 있게 하는 편이 아예 못 여는 것보다
    // 낫다 (리뷰 I-3).
    case 'open': return true
    case 'restart': return category === 'failed' || category === 'interrupted' || category === 'dropped'
    case 'confirm': return category === 'done'
    case 'archive': return category !== 'done'
    case 'makeIssue': return category === 'failed'
    // 이슈가 붙으면 끝난 대화 어디서나 닫을 수 있다 — 도는 대화만 뺀다(일이 끝나지 않았다)
    case 'closeIssue': return true
  }
}

const MODE_LABELS: ReadonlyArray<[InboxMode, string]> = [['time', '시간순'], ['workspace', 'workspace별'], ['status', '상태별']]
const CONTENT_LABELS: ReadonlyArray<[InboxContent, string]> = [['original', '원문'], ['ai', 'AI 요약']]
const ORDER_LABELS: Record<InboxOrder, string> = { desc: '최신 먼저', asc: '오래된 먼저' }

interface ItemActions {
  onReview: (run: Run, kind: 'confirmed' | 'archived') => void
  onOpenConversation: (run: Run) => void
  onRestart: (run: Run) => void
  onCloseIssue: (run: Run, issueId: string) => void
  onMakeIssue: (run: Run) => void
  /** 막힌 맡김의 `이슈 열기` — 그 workspace의 그 이슈 상세다. 거기 띠에 까닭 전부와 `맡김 다시 시도`가 있다 */
  onOpenIssue: (workspaceId: string, issueId: string) => void
  /** AI 요약을 맡긴다 — 대화 id. 진행과 결과는 `digests`로 돌아온다 */
  onSummarize: (conversationIds: string[]) => void
}

/** agent의 마지막 답 (`docs/sdlc/inbox-summary/` FR-3). 펼치는 것은 읽기일 뿐이라 확인 표시를 찍지 않는다 */
function LastAnswer({ run, text }: { run: Run; text: string }) {
  const [open, setOpen] = useState(false)
  const preview = previewOf(text) ?? text.trim().slice(0, 200)
  return (
    <div className="inbox-answer">
      <span className="inbox-answer-label">{inboxCategory(run) === 'needs-answer' ? '질문' : '답'}</span>
      <div className="inbox-answer-body">
        {open ? <Markdown text={text} /> : preview}
        {preview !== text.trim() && (
          <button type="button" className="inbox-more" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? '줄이기' : '더 보기'}
          </button>
        )}
      </div>
    </div>
  )
}

/** AI 요약 (FR-4·5). 모델이 쓴 글이라 평문으로 그린다 */
function Summary({ digest: { summary, job } }: { digest: InboxDigest }) {
  return (
    <>
      {summary && (
        <dl className="inbox-summary">
          {summaryLines(summary.text).map((line, i) => (
            <div key={i}>
              {line.label && <dt>{line.label}</dt>}
              <dd>{line.text}</dd>
            </div>
          ))}
        </dl>
      )}
      {job.state === 'failed' && <div role="alert" className="inbox-error">요약하지 못했습니다: {job.error}</div>}
      {summary && (summary.newerTurns > 0
        ? <div className="inbox-summary-note inbox-stale">이후 {summary.newerTurns}턴이 더 있음</div>
        : <div className="inbox-summary-note">{when(summary.createdAt)}에 요약</div>)}
    </>
  )
}

/** 도는 동안에도 같은 버튼이 남는다 — 바꿔 끼우면 방금 누른 사람의 포커스가 사라진다 */
function SummarizeButton({ digest: { summary, job }, onSummarize }: { digest: InboxDigest; onSummarize: () => void }) {
  const running = job.state === 'running'
  return (
    <button type="button" aria-disabled={running} onClick={() => { if (!running) onSummarize() }}>
      {running ? '요약하는 중…' : summary ? '다시 요약' : '요약하기'}
    </button>
  )
}

/**
 * 항목 카드 하나. 머리에 무엇을 보일지는 보기가 정한다 (`docs/sdlc/inbox-views/` FR-9·11) — 묶음 머리가 이미 말하는 것은
 * 뺀다. 몸통과 행동은 보기와 무관하다(FR-18).
 */
/**
 * 인박스 카드의 맡김 띠 (`docs/sdlc/delegated-issues/` FR-42) — 확인 대기면 여기서 바로 닫는다. 닫기의 흐름(되묻기 포함)은 카드마다
 * 따로다. 닫으면 core가 그 대화를 끝내고 인박스를 다시 알리므로 여기서는 아무것도 지우지 않는다.
 */
function InboxDelegation({ view }: { view: DelegationView }) {
  const ender = useDelegationEnd(view.issueId, NOTHING)
  return <DelegationStrip view={view} ender={ender} />
}
const NOTHING = () => {}

function InboxItem({ run, digest, content, showCategory, source, delegation, actions }: {
  /** 이 대화가 맡긴 이슈의 것이면 그 맡김 */
  delegation: DelegationView | undefined
  run: Run
  /** 아직 못 읽었으면 undefined — 지시와 답은 `run`에 있어 카드는 그대로 선다 */
  digest: InboxDigest | undefined
  content: InboxContent
  showCategory: boolean
  /** 소속(`workspace · repo`). null이면 머리에서 뺀다 */
  source: string | null
  actions: ItemActions
}) {
  const category = inboxCategory(run)
  const reviewing = delegation?.phase === 'review'
  const original = content === 'original' || !digest?.summary
  // 맡긴 이슈는 띠의 `확인하고 닫기`로만 닫는다 — worktree를 치우는 길이 그것뿐이고, 그냥 닫으면 core의 가드가 막는다
  const issueIds = run.contextItems
    .filter((c) => c.type === 'issue' && c.id !== delegation?.issueId)
    .map((c) => c.id)
  return (
    <li className="inbox-item">
      <div className="inbox-head">
        {showCategory && (
          <span className={`status status-${run.status}`}>{reviewing ? STATUS_LABELS['delegation-review'] : CATEGORY_LABELS[category]}</span>
        )}
        {/* 전역 목록이라 어느 workspace 것인지가 없으면 맥락이 사라진다. */}
        {source !== null && <span className="inbox-ws">{source}</span>}
        {digest && digest.turns > 1 && <span className="inbox-turns">{digest.turns}턴</span>}
        <span className="inbox-when">{stamp(run)}</span>
      </div>
      {/* 제목이 이 지시에서 온 것이면 바로 아래 줄과 같은 글이다. 요약은 지시를 대신하므로 그때는 늘 제목이 선다 (FR-2) */}
      {digest && (!original || digest.title !== titleOf(run)) && <div className="inbox-title">{digest.title}</div>}
      {original && (
        <>
          <div className="inbox-prompt">{label(run)}</div>
          {run.resultText && run.resultText !== run.errorMessage && <LastAnswer run={run} text={run.resultText} />}
        </>
      )}
      {run.errorMessage && <div className="inbox-error">{run.errorMessage}</div>}
      {content === 'ai' && digest && <Summary digest={digest} />}
      {delegation && <InboxDelegation view={delegation} />}
      <div className="inbox-actions">
        {shows(category, 'open', reviewing) && (
          <button type="button" onClick={() => actions.onOpenConversation(run)}>
            대화 열기
          </button>
        )}
        {shows(category, 'restart', reviewing) && (
          <button type="button" onClick={() => actions.onRestart(run)}>다시 실행</button>
        )}
        {shows(category, 'makeIssue', reviewing) && (
          <button type="button" onClick={() => actions.onMakeIssue(run)}>이슈로 만들기</button>
        )}
        {shows(category, 'closeIssue', reviewing) && issueIds.map((id) => (
          <button key={id} type="button" onClick={() => actions.onCloseIssue(run, id)}>
            관련 이슈 닫기
          </button>
        ))}
        {shows(category, 'confirm', reviewing) && (
          <button type="button" onClick={() => actions.onReview(run, 'confirmed')}>확인함</button>
        )}
        {shows(category, 'archive', reviewing) && (
          <button type="button" onClick={() => actions.onReview(run, 'archived')}>보관</button>
        )}
        {content === 'ai' && digest?.summarizable && (
          <SummarizeButton digest={digest} onSummarize={() => actions.onSummarize([digest.conversationId])} />
        )}
      </div>
    </li>
  )
}

/**
 * 시작하기 전에 막힌 맡김 (home-dispatch FR-7) — 이슈 제목 · 까닭 한 줄 · `이슈 열기`. 대화가 없어 답도 요약도 없고, 고치는 일(준비
 * 명령 · 다시 시도 · 거두기)은 이슈 상세의 띠가 한다.
 */
function BlockedItem({ item, showCategory, source, onOpenIssue }: {
  item: InboxBlocked
  showCategory: boolean
  source: string | null
  onOpenIssue: ItemActions['onOpenIssue']
}) {
  return (
    <li className="inbox-item">
      <div className="inbox-head">
        {showCategory && <span className="status status-failed">{STATUS_LABELS['delegation-blocked']}</span>}
        {source !== null && <span className="inbox-ws">{source}</span>}
        <span className="inbox-when">{stamp(item)}</span>
      </div>
      <div className="inbox-title">{item.title}</div>
      <div className="inbox-error">{splitBlocked(item.reason).head}</div>
      <div className="inbox-actions">
        <button type="button" onClick={() => onOpenIssue(item.workspaceId, item.issueId)}>이슈 열기</button>
      </div>
    </li>
  )
}

/**
 * 묶음 하나 — 머리와, 펼쳐 있으면 그 안 (FR-12·13). 머리를 누르면 접고 편다 — 항목을 열지 않는다. 이름은 `<이름> 묶음`
 * — "접기/펼치기"를 이름에 넣지 않는다(턴의 `접기`와 부분 일치로 부딪힌다, CLAUDE.md). 도크의 repo 구획 머리와 같은 규칙이다.
 */
function InboxGroup({ groupKey, label, name, title, count, needsAnswer, level, collapsed, onToggle, children }: {
  groupKey: string
  label: string
  /** 접근성 이름 — `<이름> 묶음` */
  name: string
  title?: string
  count: number
  /** 접혔을 때 `답변 필요` 표식을 보일지 */
  needsAnswer: boolean
  level: 'top' | 'sub'
  collapsed: ReadonlySet<string>
  onToggle: (key: string) => void
  children: ReactNode
}) {
  const isCollapsed = collapsed.has(groupKey)
  return (
    <li className={`inbox-group inbox-group-${level}`}>
      <button
        type="button"
        className="inbox-group-head"
        aria-expanded={!isCollapsed}
        aria-label={name}
        aria-description={`${count}건`}
        title={title}
        onClick={() => onToggle(groupKey)}
      >
        <IconChevronRight className="inbox-group-chevron" width="11" height="11" />
        <span className="inbox-group-name">{label}</span>
        <span className="group-count">{count}</span>
        {isCollapsed && needsAnswer && <span className="needs-answer">답변 필요</span>}
      </button>
      {!isCollapsed && children}
    </li>
  )
}

export function InboxPanel({
  items, blocked, digests, workspaces, reposByWorkspace, homeWorkspaceId, delegations, error,
  onReview, onOpenConversation, onRestart, onCloseIssue, onMakeIssue, onOpenIssue, onSummarize, summarySettings, onSummarySettings
}: {
  items: Run[]
  /**
   * 시작하기 전에 막힌 맡김 (home-dispatch FR-7). **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일되고, 배지는 세는데 목록에는
   * 없는 줄이 된다.
   */
  blocked: InboxBlocked[]
  digests: InboxDigests
  workspaces: Workspace[]
  /**
   * workspace id → 그 workspace의 repo (FR-16). App이 인박스가 열려 있을 때 workspace마다 읽어 내린다 — **필수다**:
   * 선택이면 App의 한 줄을 지워도 조용히 컴파일되고 모든 항목이 `기타`로 간다.
   */
  reposByWorkspace: ReposByWorkspace
  /**
   * 홈 대화의 workspace (`docs/sdlc/home-conversation/` FR-14) — 그 대화는 소속이 `홈`이고 workspace별 보기에서 맨 아래 `홈 묶음`이다.
   * **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일되고 홈 대화가 `(사라진 workspace)`로 보인다.
   */
  homeWorkspaceId: string | null
  /**
   * 대화 id → 맡김 (`docs/sdlc/delegated-issues/` FR-42). 맡긴 이슈의 대화 카드에 띠가 선다. **필수다** — 선택이면 App의 한 줄을
   * 지워도 조용히 컴파일되고, 확인 대기인 맡김이 인박스에서 보통 완료 카드로만 보인다.
   */
  delegations: Record<string, DelegationView>
  /**
   * 요약을 누가 어느 모델로 쓰나 (`docs/sdlc/inbox-summary/` FR-17). 읽기 전에는 null이고 그동안 칸을 그리지 않는다.
   * **둘 다 필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일되고 고르는 칸이 사라지거나 골라도 저장되지 않는다.
   */
  summarySettings: SummarySettings | null
  onSummarySettings: (next: SummarySettings) => void
  error: string | null
} & ItemActions) {
  // 보기·정렬·접힘은 보기 취향이라 이 장비에 남는다 (FR-3·14). 인박스는 화면을 옮길 때마다 다시 마운트되므로 저장소에서 연다.
  const [view, setView] = useState<InboxView>(readInboxView)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(readInboxCollapsed)
  const actions: ItemActions = { onReview, onOpenConversation, onRestart, onCloseIssue, onMakeIssue, onOpenIssue, onSummarize }
  const entries: InboxEntry[] = [...items, ...blocked]
  const reviewing = new Set(Object.values(delegations).filter((d) => d.phase === 'review').map((d) => d.conversationId ?? ''))
  // 도는 대화는 뺀다 — 곧 턴이 늘어 방금 쓴 요약이 낡는다. 카드의 `요약하기`로는 맡길 수 있다 (spec §6 FR-25)
  const pendingSummaries = items
    .filter((run) => !isOngoingRun(run))
    .map((run) => digests.get(conversationIdOf(run)))
    .filter((d) => d !== undefined && wantsSummary(d))
    .map((d) => d!.conversationId)

  function changeView(next: InboxView) {
    setView(next)
    writeInboxView(next)
  }

  function toggle(key: string) {
    const next = new Set(collapsed)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setCollapsed(next)
    writeInboxCollapsed(next)
  }

  const source = (run: InboxEntry) => sourceLabel(run, workspaces, reposByWorkspace, homeWorkspaceId)

  function list(shown: readonly InboxEntry[], show: { category: boolean; source: boolean }) {
    return (
      <ul className="inbox-list">
        {shown.map((run) => isBlockedEntry(run) ? (
          <BlockedItem key={run.id} item={run} showCategory={show.category} source={show.source ? source(run) : null} onOpenIssue={onOpenIssue} />
        ) : (
          <InboxItem
            key={run.id}
            run={run}
            digest={digests.get(conversationIdOf(run))}
            delegation={delegations[conversationIdOf(run)]}
            content={view.content}
            showCategory={show.category}
            source={show.source ? source(run) : null}
            actions={actions}
          />
        ))}
      </ul>
    )
  }

  function body() {
    if (view.mode === 'time') return list(sortInbox(entries, view.order), { category: true, source: true })
    if (view.mode === 'workspace') {
      return (
        <ul className="inbox-groups">
          {groupByWorkspace(entries, view.order, workspaces, reposByWorkspace, homeWorkspaceId).map((ws) => (
            <InboxGroup
              key={ws.key} groupKey={ws.key} label={ws.label} name={`${ws.label} 묶음`} count={ws.count}
              needsAnswer={ws.needsAnswer} level="top" collapsed={collapsed} onToggle={toggle}
            >
              <ul className="inbox-groups">
                {ws.repos.map((r) => (
                  <InboxGroup
                    key={r.key} groupKey={r.key} label={r.label} name={`${ws.label} · ${r.label} 묶음`}
                    title={r.repo?.path ?? '등록하지 않은 경로에서 나눈 대화'} count={r.items.length}
                    needsAnswer={r.needsAnswer} level="sub" collapsed={collapsed} onToggle={toggle}
                  >
                    {list(r.items, { category: true, source: false })}
                  </InboxGroup>
                ))}
              </ul>
            </InboxGroup>
          ))}
        </ul>
      )
    }
    return (
      <ul className="inbox-groups">
        {groupByStatus(entries, view.order, reviewing).map((g) => (
          <InboxGroup
            key={g.key} groupKey={g.key} label={g.label} name={`${g.label} 묶음`} count={g.items.length}
            // 답변 필요 묶음은 이름이 곧 그것이고, 다른 카테고리 묶음에는 답변 필요가 들 수 없다
            needsAnswer={false} level="top" collapsed={collapsed} onToggle={toggle}
          >
            {list(g.items, { category: false, source: true })}
          </InboxGroup>
        ))}
      </ul>
    )
  }

  return (
    <section className="inbox">
      {error && <div role="alert" className="form-error">{error}</div>}
      {entries.length === 0 && !error && (
        <div className="panel-empty">처리할 결과가 없습니다</div>
      )}
      {entries.length > 0 && (
        <div className="inbox-toolbar">
          <div className="inbox-mode" role="group" aria-label="인박스 보기">
            {MODE_LABELS.map(([mode, text]) => (
              <button
                key={mode}
                type="button"
                className="inbox-mode-button"
                aria-pressed={view.mode === mode}
                onClick={() => changeView({ ...view, mode })}
              >
                {text}
              </button>
            ))}
          </div>
          <div className="inbox-mode" role="group" aria-label="카드 내용">
            {CONTENT_LABELS.map(([content, text]) => (
              <button
                key={content}
                type="button"
                className="inbox-mode-button"
                aria-pressed={view.content === content}
                onClick={() => changeView({ ...view, content })}
              >
                {text}
              </button>
            ))}
          </div>
          {view.content === 'ai' && summarySettings && <SummaryPicker settings={summarySettings} onChange={onSummarySettings} />}
          {view.content === 'ai' && pendingSummaries.length > 0 && (
            <button
              type="button"
              className="inbox-summarize-all"
              title="요약이 없거나 그 뒤로 턴이 더 있는 대화를 요약합니다 — 대화마다 모델을 한 번 부릅니다"
              onClick={() => onSummarize(pendingSummaries)}
            >
              모두 요약 ({pendingSummaries.length}건)
            </button>
          )}
          <button
            type="button"
            className="inbox-order"
            data-order={view.order}
            aria-label={`정렬: ${ORDER_LABELS[view.order]}`}
            title="누르면 순서를 뒤집습니다 — 기준은 대화가 끝난 시각이고, 도는 대화는 가장 최신으로 칩니다"
            onClick={() => changeView({ ...view, order: view.order === 'desc' ? 'asc' : 'desc' })}
          >
            <IconArrowDown width="12" height="12" />
            {ORDER_LABELS[view.order]}
          </button>
        </div>
      )}
      {entries.length > 0 && body()}
    </section>
  )
}
