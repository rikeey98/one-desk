import { useEffect, useState } from 'react'
import { Panel, usePanelCount, type PanelTab } from './Panel'
import { AddForm } from './AddForm'
import { MemoDetail } from './MemoDetail'
import { useMemos } from '../hooks/useMemos'
import { useDetailClose } from '../hooks/useDetailClose'
import { useClient } from '../client/ClientProvider'
import type { ContextPicker } from '../context'
import { ContextPick } from './ContextPick'
import { splitTitleBody } from '../titleBody'
import { OpenWindowButton } from './OpenWindowButton'
import { ListToggleButton, WindowSplit } from './WindowSplit'
import { ConfirmButton } from './ConfirmButton'
import { IconTrash } from './icons'
import { previewOf, repoNamesOf } from '../itemPreview'
import { dayLabel } from '../times'
import type { Repo } from '@shared/models'

export function MemoPanel({
  workspaceId, repoId, repos, context, layout = 'columns', tab, openId, onOpen,
  focusAdd = false, onFocusAddConsumed = () => {}
}: {
  workspaceId: string
  repoId: string | null
  /** 이 workspace의 repo 전부. 상세에서 붙일 후보다 (IssuePanel과 대칭). */
  repos: Repo[]
  /** 담기 토글. 패널 창에는 없다 — 없으면 토글을 그리지 않는다 (docs/sdlc/item-windows/ FR-8) */
  context?: ContextPicker
  /**
   * `window`면 패널 창이다 — 목록과 상세가 나란히 서고(FR-7) "새 창으로 열기"가 없다. 기본은 앱 창의 탭이다.
   */
  layout?: 'columns' | 'window'
  /** 오른쪽 칸의 탭 — App만 넘긴다. 패널 창에는 없다 */
  tab?: PanelTab
  openId: string | null
  onOpen: (id: string) => void
  /** 단축키 Ctrl+M — App만 넘긴다(패널 창에는 단축키가 없다). 추가 칸에 포커스를 주고 치운다 (docs/sdlc/ux-polish/ FR-8) */
  focusAdd?: boolean
  onFocusAddConsumed?: () => void
}) {
  const client = useClient()
  const { memos, error: listError, refresh, loaded } = useMemos(workspaceId, repoId)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const { closeRef, listRef, requestClose } = useDetailClose(openId, onOpen, tab?.active ?? true)
  const open = openId ? memos.find((m) => m.id === openId) ?? null : null

  // 열린 항목이 목록에서 사라졌으면(지워졌거나 필터가 바뀌었으면) 접는다.
  // 존재하지 않는 항목의 상세를 그리지 않는다 (설계 §8). **목록을 읽은 뒤에만 판정한다** — 막 마운트돼 목록이
  // 비어 있는 순간에 접으면 다른 workspace에서 건너와 연 항목이 곧바로 닫힌다 (period-report FR-19).
  useEffect(() => {
    if (openId && loaded && !open) onOpen(openId)
  }, [openId, open, onOpen, loaded])
  usePanelCount(tab, loaded ? memos.length : null)

  // 단축키는 목록의 추가 칸으로 간다 — 상세가 서 있으면 `목록으로`와 같은 길로 닫는다. 닫지 못했으면(저장 실패 · 충돌) 상세에
  // 머물고 지시를 치운다 (docs/sdlc/right-tabs/ FR-17).
  useEffect(() => {
    if (!focusAdd || openId === null) return
    void requestClose().then((closed) => { if (!closed) onFocusAddConsumed() })
  }, [focusAdd])

  async function addMemo(text: string) {
    // 첫 줄이 제목, 나머지가 본문이다 (renderer/titleBody.ts) — 이슈의 추가 칸과 대칭이다.
    const { title, body } = splitTitleBody(text)
    await client.memos.create({
      workspaceId,
      title,
      ...(body ? { body } : {}),
      repoIds: repoId ? [repoId] : []
    })
    await refresh()
  }

  /**
   * 목록 줄에서 바로 지운다 (IssuePanel과 대칭 — 이유는 그쪽 주석 참고).
   */
  async function removeMemo(id: string) {
    setDeleteError(null)
    try {
      await client.memos.remove(id)
      await refresh()
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err))
    }
  }

  const now = Date.now()
  const list = (
    <>
      <AddForm placeholder="새 메모 (첫 줄이 제목)" onSubmit={addMemo} multiline focusRequested={focusAdd && openId === null} onFocusConsumed={onFocusAddConsumed} />

      {/* 추가 칸은 제자리에 있고 이 아래만 스크롤한다 */}
      <div className="panel-list-rows">
        {!listError && memos.length === 0 && (
          <div className="panel-empty">
            메모가 없습니다
            <span className="panel-empty-hint">위 칸에 제목을 적고 Enter를 누르면 생깁니다</span>
          </div>
        )}
        <ul className="item-list">
          {memos.map((m) => {
            return (
              <li key={m.id} className={openId === m.id ? 'item item-active' : 'item'}>
                {/* 제목 아래에 본문 첫머리와 repo·날짜가 선다 — 제목만으로는 메모끼리 갈리지 않는다 (docs/sdlc/item-look/ FR-3).
                    클릭은 "열어본다"이고 맥락에 담는 것은 줄 끝의 담기 버튼이 맡는다 (설계 §5). */}
                <div className="item-main">
                  <button
                    type="button"
                    className={openId === m.id ? 'item-title item-open' : 'item-title'}
                    data-item-id={m.id}
                    onClick={() => onOpen(m.id)}
                  >
                    {m.title}
                  </button>
                  {previewOf(m.body) && <span className="item-preview">{previewOf(m.body)}</span>}
                  <span className="item-meta">
                    {repoId === null && repoNamesOf(m.repoIds, repos) && (
                      <span className="item-repo">{repoNamesOf(m.repoIds, repos)}</span>
                    )}
                    <span>{dayLabel(m.updatedAt, now)}</span>
                  </span>
                </div>
                {/* 평소엔 폭 0으로 접혀 있다가 hover·포커스에 펼쳐진다 (IssuePanel과 대칭). */}
                <span className="item-actions">
                  <ConfirmButton
                    label={<IconTrash />}
                    className="row-action row-action-danger"
                    confirmLabel="정말 삭제?"
                    ariaLabel={`${m.title} 삭제`}
                    onConfirm={() => void removeMemo(m.id)}
                  />
                </span>
                {/* 맨 끝이다 — 삭제가 hover에 펼쳐져도 이 버튼은 움직이지 않는다. */}
                {context && <ContextPick chip={{ type: 'memo', id: m.id, label: m.title }} picker={context} place="row" />}
              </li>
            )
          })}
        </ul>
      </div>
    </>
  )

  const inWindow = layout === 'window'
  const detail = (
    <>
      {!open && <div className="panel-empty">목록에서 메모를 고르세요</div>}
      {open && (
        <MemoDetail
          // key가 핵심이다. 다른 메모로 옮기면 상세를 통째로 다시 마운트해,
          // 옛 컴포넌트가 자기 클로저를 들고 언마운트되며 대기 중인 저장을
          // 올바른 메모에 흘려보낸다 (MemoDetail 내부 설명 참고).
          key={open.id}
          memo={open}
          repos={repos}
          onChanged={() => { void refresh() }}
          onDeleted={() => { onOpen(open.id); void refresh() }}
          // 같은 id로 onOpen을 부르면 App의 토글이 접는다. 상세가 대기 중인
          // 저장을 먼저 끝낸 뒤에만 부르므로, 접히면서 쓰기를 잃지 않는다.
          onRequestClose={() => { onOpen(open.id) }}
          closeRef={closeRef}
          onStuck={tab?.onStuck}
        />
      )}
    </>
  )

  const expanded = !inWindow && openId !== null
  return (
    <Panel
      title="메모"
      count={memos.length}
      onBack={expanded ? () => void requestClose() : null}
      window={inWindow}
      action={(
        <>
          {context && open && <ContextPick chip={{ type: 'memo', id: open.id, label: open.title }} picker={context} place="header" />}
          {inWindow && <ListToggleButton />}
          {!inWindow && <OpenWindowButton kind="memo" workspaceId={workspaceId} repoId={repoId} />}
        </>
      )}
    >
      {listError && <div role="alert" className="form-error">{listError}</div>}
      {deleteError && <div role="alert" className="form-error">{deleteError}</div>}
      {/* 감싸는 div의 엘리먼트 타입을 확장 여부와 무관하게 항상 유지한다.
          IssuePanel과 대칭 — 이유는 그쪽 주석 참고. */}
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
