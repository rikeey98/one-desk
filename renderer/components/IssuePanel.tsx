import { ISSUE_STATUS_LABELS, showsStatusBadge } from '../issueStatus'
import { useEffect, useMemo, useState } from 'react'
import { Panel, usePanelCount, type PanelTab } from './Panel'
import { AddForm } from './AddForm'
import { IssueDetail } from './IssueDetail'
import { useDelegations } from '../hooks/useDelegations'
import { chipDescription } from '../delegationPhase'
import { TriageCard, type TriagePick } from './TriageCard'
import { useIssues } from '../hooks/useIssues'
import { useDetailClose } from '../hooks/useDetailClose'
import { useClient } from '../client/ClientProvider'
import type { ContextPicker } from '../context'
import { ContextPick } from './ContextPick'
import { OpenWindowButton } from './OpenWindowButton'
import { ListToggleButton, WindowSplit } from './WindowSplit'
import { groupIssues, nextInQueue, triageQueue } from '../issueGroups'
import { isStale } from '@shared/issueRules'
import { AXIS_LABELS, SOURCE_LABELS, KIND_LABELS, type GroupAxis } from '../issueAxes'
import { ConfirmButton } from './ConfirmButton'
import { IconChevronRight, IconIssueState, IconTrash } from './icons'
import { repoNamesOf } from '../itemPreview'
import type { IssueConversations } from '../conversation'
import { splitTitleBody } from '../titleBody'
import type { Issue, Repo } from '@shared/models'

const AXES: GroupAxis[] = ['priority', 'source', 'kind', 'repo']

/** 이슈 한 줄에 붙는 축 칩. 표시 전용이다 — 목록에서는 못 고친다 (설계 §5). */
function AxisChips({ issue }: { issue: Issue }) {
  return (
    <>
      {issue.kind && <span className="axis-chip">{KIND_LABELS[issue.kind]}</span>}
      {issue.source && <span className="axis-chip">{SOURCE_LABELS[issue.source]}</span>}
    </>
  )
}

export function IssuePanel({
  workspaceId, repoId, repos, context, conversations, layout = 'columns', tab, openId, onOpen,
  focusAdd = false, onFocusAddConsumed = () => {}, startTriage = false, onStartTriageConsumed = () => {}
}: {
  workspaceId: string
  repoId: string | null
  repos: Repo[]
  /** 담기 토글. 패널 창에는 없다 — 없으면 토글을 그리지 않는다 (docs/sdlc/item-windows/ FR-8) */
  context?: ContextPicker
  /** 이슈의 대화 단추. 패널 창에는 없다 — 창에는 도크가 없다 (docs/sdlc/conversation-issue/ FR-18) */
  conversations?: IssueConversations
  /**
   * `window`면 패널 창이다 — 목록과 상세가 나란히 서고(FR-7) "새 창으로 열기"가 없다. 기본은 앱 창의 탭이다.
   */
  layout?: 'columns' | 'window'
  /** 오른쪽 칸의 탭 — App만 넘긴다. 패널 창에는 없다 */
  tab?: PanelTab
  openId: string | null
  onOpen: (id: string) => void
  /** 단축키 Ctrl+I — App만 넘긴다(패널 창에는 단축키가 없다). 추가 칸에 포커스를 주고 치운다 (docs/sdlc/ux-polish/ FR-8) */
  focusAdd?: boolean
  onFocusAddConsumed?: () => void
  /**
   * 홈의 `훑기`가 세운다 — 훑기를 시작한 상태로 들어온다(docs/sdlc/home/ FR-9). `focusAdd`와 같은 일회성 지시다: 큐가 비었으면
   * 아무것도 하지 않고 치운다. 패널 창에는 없다.
   */
  startTriage?: boolean
  onStartTriageConsumed?: () => void
}) {
  const client = useClient()
  const { issues, error: listError, refresh, loaded } = useIssues(workspaceId, repoId)
  // 이 workspace의 맡김 — 목록 줄의 표식과 상세의 띠가 같은 것을 본다 (delegated-issues FR-36·FR-38)
  const { byIssue: delegations } = useDelegations(workspaceId)
  const [axis, setAxis] = useState<GroupAxis>('priority')
  // 접힌 그룹의 키. **완료만 기본으로 접는다** — 나머지를 접으면 앱이 스스로 묻는 셈이
  // 되어 이 기능의 목적과 반대로 간다. 접는 것은 사용자가 한다.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(['done']))

  const { closeRef, listRef, requestClose } = useDetailClose(openId, onOpen, tab?.active ?? true)
  const open = openId ? issues.find((i) => i.id === openId) ?? null : null

  // 열린 항목이 목록에서 사라졌으면(지워졌거나 필터가 바뀌었으면) 접는다.
  // 존재하지 않는 항목의 상세를 그리지 않는다 (설계 §8). **목록을 읽은 뒤에만 판정한다** — 막 마운트돼 목록이
  // 비어 있는 순간에 접으면 다른 workspace에서 건너와 연 항목이 곧바로 닫힌다 (period-report FR-19).
  useEffect(() => {
    if (openId && loaded && !open) onOpen(openId)
  }, [openId, open, onOpen, loaded])
  usePanelCount(tab, loaded ? issues.length : null)

  // 단축키는 목록의 추가 칸으로 간다 — 상세가 서 있으면 `목록으로`와 같은 길로 닫는다. 닫지 못했으면(저장 실패 · 충돌) 상세에
  // 머물고 지시를 치운다 (docs/sdlc/right-tabs/ FR-17).
  useEffect(() => {
    if (!focusAdd || openId === null) return
    void requestClose().then((closed) => { if (!closed) onFocusAddConsumed() })
  }, [focusAdd])

  // 훑기 상태는 IssuePanel이 갖는다 — App.tsx에 올리지 않는다.
  // 다른 컴포넌트가 이 상태를 쓰지 않으므로 App의 openItem 계약이 그대로 남고,
  // 부수적으로 "App이 내려보내는 prop 한 줄"이라는 변이 취약점이 늘지 않는다.
  const [triaging, setTriaging] = useState(false)
  const [triageError, setTriageError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  /** 훑기 대기열. 저장소가 준 순서를 그대로 쓴다 — 술어는 issueGroups의 triageQueue 하나뿐이다. */
  const queue = useMemo(() => triageQueue(issues), [issues])

  function beginTriage() {
    const first = queue[0]
    if (!first) return
    setTriaging(true)
    if (openId !== first.id) onOpen(first.id)
  }

  // 상세를 닫으면 훑기도 끝이다 — 남겨 두면 다음에 연 이슈가 상세가 아니라 훑기 카드로 뜬다. 아래 `startTriage`보다 **앞**이어야
  // 한다: 홈의 `훑기`는 열린 이슈를 닫으면서 시작하므로, 뒤에 두면 방금 시작한 훑기를 끝낸다.
  useEffect(() => { if (openId === null) endTriage() }, [openId])

  // 홈의 `훑기` (home FR-9) — 목록을 읽은 뒤에만 판단한다(`loaded`). 읽기 전에는 큐가 비어 보여 요청이 그냥 치워진다.
  useEffect(() => {
    if (!startTriage || !loaded) return
    beginTriage()
    onStartTriageConsumed()
  }, [startTriage, loaded])

  /** 훑기를 끝낸다 — 화면 전환과 함께 남아 있던 오류 배너도 걷는다. */
  function endTriage() {
    setTriaging(false)
    setTriageError(null)
  }

  /**
   * 다음 대기 항목으로. 없으면 훑기를 끝낸다.
   *
   * **`queue`에서 `fromId`를 뺀 첫 항목을 고르지 않는다.** 그러면 건너뛴 항목이
   * 계속 큐에 남아 있어 "다음"이 매번 그 앞 항목으로 되돌아간다 — 위치 기반의
   * `nextInQueue`로 걸어야 건너뛰기를 반복해도 앞으로 나아간다.
   */
  function advance(fromId: string) {
    const next = nextInQueue(queue, fromId)
    if (!next) {
      endTriage()
      if (openId) onOpen(openId)   // 같은 id로 부르면 App의 토글이 접는다
      return
    }
    onOpen(next.id)
  }

  async function saveTriage(id: string, pick: TriagePick) {
    // 잠기지 않은 update를 쓴다. 훑기는 본문을 건드리지 않으므로 사람과 agent가
    // 같은 글자를 다툴 일이 없고, 여기서 잠그면 agent가 방금 본문을 채운 이슈를
    // 분류조차 못 한다.
    await client.issues.update({ id, ...pick })
    await refresh()
  }

  const now = Date.now()
  const groups = useMemo(() => groupIssues(issues, axis, repos), [issues, axis, repos])
  // 배너 개수는 큐에서 뽑는다 — queue 자체가 triageQueue를 쓰므로 배너 숫자와
  // 걸음의 분모(queue.length)가 항상 같은 술어에서 나온다.
  const untriaged = queue.length

  function toggleGroup(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  async function addIssue(text: string) {
    // **던질 땐 쓴 것만이다.** 축을 요구하는 순간 회의 중에 못 던진다. 제목을 먼저 짓는 것도 같은 마찰이라
    // 첫 줄이 제목, 나머지가 본문이다 (renderer/titleBody.ts, 2026-10-03). 메모의 추가 칸과 대칭이다.
    const { title, body } = splitTitleBody(text)
    await client.issues.create({
      workspaceId,
      title,
      ...(body ? { body } : {}),
      repoIds: repoId ? [repoId] : []
    })
    await refresh()
  }

  /**
   * 목록 줄에서 바로 지운다. 상세의 삭제와 같은 저장소 호출이지만, 이쪽에는 취소할
   * 자동 저장 버퍼가 없다 — 상세가 열려 있다면 그쪽이 사라지며 자기 타이머를 접는다.
   */
  async function removeIssue(id: string) {
    setDeleteError(null)
    try {
      await client.issues.remove(id)
      // 다시 읽지 않으면 방금 지운 줄이 화면에 그대로 남는다. 열려 있던 이슈였다면
      // 목록에서 사라지는 것을 위 effect가 보고 상세를 접는다.
      await refresh()
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err))
    }
  }

  const list = (
    <>
      <AddForm placeholder="새 이슈 (첫 줄이 제목)" onSubmit={addIssue} multiline focusRequested={focusAdd && openId === null} onFocusConsumed={onFocusAddConsumed} />

      {/* 추가 칸은 제자리에 있고 이 아래만 스크롤한다 */}
      <div className="panel-list-rows">
        {untriaged > 0 && (
          // 0건일 때는 그리지 않는다 — 상주하는 잔소리가 된다 (설계 §4).
          <div className="triage-banner">
            <span>⚠ 정리 안 됨 <span className="group-count">{untriaged}</span></span>
            <button type="button" onClick={beginTriage}>훑기</button>
          </div>
        )}

        <label className="group-axis">
          묶기
          <select
            aria-label="묶기"
            value={axis}
            onChange={(e) => setAxis(e.target.value as GroupAxis)}
          >
            {AXES.map((a) => <option key={a} value={a}>{AXIS_LABELS[a]}</option>)}
          </select>
        </label>

        {!listError && issues.length === 0 && (
          <div className="panel-empty">
            이슈가 없습니다
            <span className="panel-empty-hint">제목만 적어 던져 두세요. 분류는 나중에 훑기로 몰아서 합니다</span>
          </div>
        )}

        {groups.map((group) => {
          const isCollapsed = collapsed.has(group.key)
          return (
            <div key={group.key} className="issue-group">
              <button
                type="button"
                className="group-header"
                aria-expanded={!isCollapsed}
                onClick={() => toggleGroup(group.key)}
              >
                {/* 화살표는 aria-expanded가 이미 말하는 것이라 장식이다 — CSS가 돌린다. */}
                <IconChevronRight className="group-chevron" />
                <span className="group-label">{group.label}</span>
                {/* 개수는 접혀도 남는다. 안 보여도 있다는 것은 알아야 한다. */}
                <span className="group-count">{group.issues.length}</span>
              </button>
              {!isCollapsed && (
                <ul className="item-list">
                  {group.issues.map((i) => {
                    return (
                      <li key={i.id} className={openId === i.id ? 'item item-active' : 'item'}>
                        <IconIssueState status={i.status} someday={i.priority === 'someday'} />
                        {/* 두 줄이다 — 제목이 한 줄을 다 쓰고, 표식은 그 아래 흐린 줄에 선다 (docs/sdlc/item-look/ FR-1). */}
                        <div className="item-main">
                          <button
                            type="button"
                            className={openId === i.id ? 'item-title item-open' : 'item-title'}
                            data-item-id={i.id}
                            onClick={() => { endTriage(); onOpen(i.id) }}
                          >
                            {i.title}
                          </button>
                          <span className="item-meta">
                            {/* 목록의 상태와 축은 읽기 전용이다. 편집은 상세가 맡는다.
                                여기서 잠기지 않은 update로 쓰면 그 쓰기가 updatedAt을 올려
                                열려 있는 상세의 기대값만 낡게 만들고, 다음 자동 저장이
                                사용자 자신의 클릭을 agent의 편집으로 착각한다. */}
                            {showsStatusBadge(i.status) && (
                              <span className={`status status-${i.status}`}>{ISSUE_STATUS_LABELS[i.status]}</span>
                            )}
                            <AxisChips issue={i} />
                            {repoId === null && repoNamesOf(i.repoIds, repos) && (
                              <span className="item-repo">{repoNamesOf(i.repoIds, repos)}</span>
                            )}
                            {delegations.has(i.id) && (
                              // 이름은 `맡김`뿐이다 — 단계는 설명으로 간다(수와 단계를 이름에 넣으면 그것을 잡는 셀렉터가 단계마다 깨진다)
                              <span
                                className="axis-chip axis-chip-delegated"
                                title={chipDescription(delegations.get(i.id)!)}
                                aria-description={chipDescription(delegations.get(i.id)!)}
                              >
                                맡김
                              </span>
                            )}
                            {isStale(i, now) && (
                              <span className="axis-chip axis-chip-stale" aria-label="오래 방치됨">⚠</span>
                            )}
                          </span>
                        </div>
                        {/* 평소엔 폭 0으로 접혀 있다가 hover·포커스에 펼쳐진다 (repo 줄과 같은
                            패턴). DOM에는 항상 있어야 키보드로도 닿는다. */}
                        <span className="item-actions">
                          <ConfirmButton
                            label={<IconTrash />}
                            className="row-action row-action-danger"
                            confirmLabel="정말 삭제?"
                            ariaLabel={`${i.title} 삭제`}
                            onConfirm={() => void removeIssue(i.id)}
                          />
                        </span>
                        {/* 맨 끝이다 — 삭제가 hover에 펼쳐져도 이 버튼은 움직이지 않는다. */}
                        {context && <ContextPick chip={{ type: 'issue', id: i.id, label: i.title, repoIds: i.repoIds }} picker={context} place="row" />}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )
        })}
      </div>
    </>
  )

  const inWindow = layout === 'window'
  const detail = (
    <>
      {!open && <div className="panel-empty">목록에서 이슈를 고르세요</div>}
      {open && triaging && (
        <TriageCard
          key={open.id}
          issue={open}
          repos={repos}
          // 열려 있는 이슈가 큐에 없을 수 있다 — 카드가 떠 있는 동안 agent가
          // MCP로 같은 이슈를 분류해 refresh 후 큐에서 빠지는 경우다. findIndex는
          // 그때 -1을 주므로 1로 바닥을 깔아 "0번째"를 보여주지 않는다.
          position={Math.max(1, queue.findIndex((i) => i.id === open.id) + 1)}
          total={queue.length}
          onDone={(pick, { delegate }) => {
            // 시도를 새로 시작할 때마다 지난 오류를 지운다 — 안 지우면 재시도가
            // 성공해도 빨간 배너가 세션 내내 남아, 이미 안 막혀 있는데 막혀
            // 있다고 계속 말하게 된다.
            setTriageError(null)
            void (async () => {
              try {
                await saveTriage(open.id, pick)
                // 맡길 수 없으면 여기서 던져 이 카드에 까닭이 서고 넘어가지 않는다 — 축은 위에서 이미 저장됐다 (delegated-issues FR-40)
                if (delegate) await client.delegations.create(open.id)
                advance(open.id)
              } catch (err) {
                // 충돌하면 그 한 건에서 멈춘다. 자동으로 넘어가면 사용자가
                // 방금 찍은 축이 어디로 갔는지 모른 채 대기열만 줄어든다.
                setTriageError(err instanceof Error ? err.message : String(err))
              }
            })()
          }}
          onSkip={() => {
            // 지난 카드의 실패 배너를 지운다 — 안 지우면 이 카드(다음 이슈)
            // 위에 앞 이슈의 실패 메시지가 그대로 남아, 방금 연 이슈가 막힌
            // 것처럼 보인다.
            setTriageError(null)
            advance(open.id)
          }}
        />
      )}
      {open && !triaging && (
        <IssueDetail
          // key가 핵심이다. 다른 이슈로 옮기면 상세를 통째로 다시 마운트해,
          // 옛 컴포넌트가 자기 클로저를 들고 언마운트되며 대기 중인 저장을
          // 올바른 이슈에 흘려보낸다 (IssueDetail 내부 설명 참고).
          key={open.id}
          issue={open}
          repos={repos}
          onChanged={() => { void refresh() }}
          onDeleted={() => { onOpen(open.id); void refresh() }}
          // 같은 id로 onOpen을 부르면 App의 토글이 접는다. 상세가 대기 중인
          // 저장을 먼저 끝낸 뒤에만 부르므로, 접히면서 쓰기를 잃지 않는다.
          onRequestClose={() => { onOpen(open.id) }}
          closeRef={closeRef}
          onStuck={tab?.onStuck}
          visible={tab?.active ?? true}
          delegation={delegations.get(open.id) ?? null}
          onOpenDelegated={conversations
            ? (conversationId) => {
                const found = conversations.of(open.id).find((c) => c.id === conversationId)
                if (found) conversations.open(found)
              }
            : undefined}
          conversations={conversations
            ? { list: conversations.of(open.id), open: conversations.open, start: () => conversations.start(open) }
            : undefined}
        />
      )}
    </>
  )

  const expanded = !inWindow && openId !== null
  return (
    <Panel
      title="이슈"
      count={issues.length}
      onBack={expanded ? () => void requestClose() : null}
      window={inWindow}
      action={(
        <>
          {context && open && <ContextPick chip={{ type: 'issue', id: open.id, label: open.title, repoIds: open.repoIds }} picker={context} place="header" />}
          {inWindow && <ListToggleButton />}
          {!inWindow && <OpenWindowButton kind="issue" workspaceId={workspaceId} repoId={repoId} />}
        </>
      )}
    >
      {listError && <div role="alert" className="form-error">{listError}</div>}
      {triageError && <div role="alert" className="form-error">{triageError}</div>}
      {deleteError && <div role="alert" className="form-error">{deleteError}</div>}
      {/* 감싸는 div의 엘리먼트 타입을 확장 여부와 무관하게 항상 유지한다.
          expanded에 따라 div ↔ Fragment로 타입이 바뀌면 React가 이 자리를
          통째로 언마운트-재마운트해 item-title 버튼의 DOM 정체성이 사라진다 —
          "같은 항목을 다시 클릭하면 접힌다" 테스트에서 실측한 결함이다:
          첫 클릭으로 확장되며 버튼이 새 DOM 노드로 교체되고, 테스트가 들고 있던
          예전 참조로 두 번째 클릭을 해도 이벤트가 루트까지 버블링하지 못해
          무시됐다. */}
      {inWindow
        // 패널 창: 목록 | 경계 | 상세 — 목록을 숨기고 폭을 끌어 바꾼다 (item-windows FR-26·27).
        ? <WindowSplit list={list} detail={detail} />
        : (
            <div className="panel-split">
              <div ref={listRef} className="panel-list panel-list-beside">{list}</div>
              {expanded && <div className="panel-split-detail">{detail}</div>}
            </div>
          )}
    </Panel>
  )
}
