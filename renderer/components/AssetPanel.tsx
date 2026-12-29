import { useEffect, useState } from 'react'
import { Panel, usePanelCount, type PanelTab } from './Panel'
import { AddForm } from './AddForm'
import { AssetDetail } from './AssetDetail'
import { useAssets } from '../hooks/useAssets'
import { useDetailClose } from '../hooks/useDetailClose'
import { useClient } from '../client/ClientProvider'
import type { ContextPicker } from '../context'
import { ContextPick } from './ContextPick'
import { OpenWindowButton } from './OpenWindowButton'
import { ListToggleButton, WindowSplit } from './WindowSplit'
import { IconChevronDown, IconChevronRight, IconRefresh } from './icons'
import type { Asset, AssetKind, Repo } from '@shared/models'

/**
 * "없음" 판정. 그 workspace에서 가장 최근에 본 시각보다 오래된 discovered asset이
 * 이번 스캔에 나타나지 않은 것이다 (설계 §3-4).
 *
 * **authored는 대상이 아니다** — `lastSeenAt`이 null이라 스캔과 무관하다. 그것까지
 * "없음"으로 칠하면 앱에서 쓴 asset이 전부 사라진 것처럼 보인다.
 */
export function isMissing(item: Asset, latestSeenAt: number): boolean {
  if (item.source !== 'discovered') return false
  return (item.lastSeenAt ?? 0) < latestSeenAt
}

/**
 * 줄에 보여줄 출처. 경로를 그대로 쓰면 길어서 읽히지 않는다 — 전체 경로는 title로 남긴다.
 *
 * `repo_id`가 없는 discovered가 곧 글로벌이다. 별도 컬럼을 두지 않고 기존 값에서
 * 파생한다(docs/sdlc/asset-scope/spec.md).
 */
function originOf(item: Asset, repos: Repo[]): string {
  if (item.source === 'authored') return '앱에서 작성'
  if (!item.repoId) return '글로벌'
  return repos.find((r) => r.id === item.repoId)?.name ?? '알 수 없는 repo'
}

/**
 * 지시 파일은 보기 전용이다 — CLI가 실행할 때 알아서 읽으므로 담으면 같은 본문이 두 번 들어간다.
 * 버튼을 숨기는 것이 아니라 렌더하지 않는다 (docs/sdlc/repo-instructions/ FR-8). core도 거부한다(FR-9).
 */
function isAttachable(item: Asset): boolean {
  return item.kind !== 'instructions'
}

export function AssetPanel({
  workspaceId, repos, repoId, context, layout = 'columns', tab, openId, onOpen
}: {
  workspaceId: string | null
  /** 지금 workspace의 repo들. 목록이 바뀌면 asset을 다시 읽고, 출처 이름을 여기서 찾는다 */
  repos: Repo[]
  /** 고른 repo. 주면 글로벌·그 repo·앱에서 작성한 것만 보인다 */
  repoId: string | null
  /** 담기 토글. 패널 창에는 없다 — 없으면 토글을 그리지 않는다 (docs/sdlc/item-windows/ FR-8) */
  context?: ContextPicker
  /**
   * `window`면 패널 창이다 — 목록과 상세가 나란히 서고(FR-7) "새 창으로 열기"가 없다. 기본은 앱 창의 탭이다.
   */
  layout?: 'columns' | 'window'
  /** 오른쪽 칸의 탭 — App만 넘긴다. 패널 창에는 없다 */
  tab?: PanelTab
  openId?: string | null
  onOpen?: (id: string) => void
}) {
  const client = useClient()
  const { assets, error, rescan, refresh, loaded } = useAssets(workspaceId, repos.map((r) => r.id).join(','), repoId)
  // 새로 만들 asset의 종류. 이름만 받는 AddForm과 짝을 이룬다.
  const [newKind, setNewKind] = useState<AssetKind>('skill')
  const [showMissing, setShowMissing] = useState(false)

  const { closeRef, listRef, requestClose } = useDetailClose(openId ?? null, (id) => { onOpen?.(id) }, tab?.active ?? true)
  const open = openId ? assets.find((a) => a.id === openId) ?? null : null

  // 열린 항목이 목록에서 사라졌으면(지워졌으면) 접는다. **목록을 읽은 뒤에만 판정한다** — 이슈·메모와 같은 이유다(period-report
  // FR-19): 다른 화면에 다녀와 막 마운트된 순간에는 목록이 비어 있어, 열어 둔 스킬이 곧바로 닫혔다.
  useEffect(() => {
    if (openId && loaded && !open && onOpen) onOpen(openId)
  }, [openId, open, onOpen, loaded])

  async function addAuthored(name: string) {
    if (!workspaceId) return
    await client.assets.createAuthored({ workspaceId, kind: newKind, name })
    await refresh()
  }

  // "없음"의 기준선. 그 workspace에서 가장 최근에 파일을 본 시각이다.
  const latestSeenAt = assets.reduce((max, a) => Math.max(max, a.lastSeenAt ?? 0), 0)

  const origin = (a: Asset): string => originOf(a, repos)

  // 사라진 파일의 행은 목록에서 뺀다 (docs/sdlc/asset-missing/). 스캔이 어떤 run에도 담긴 적 없는
  // 것은 이미 지웠으므로 여기 남은 것은 과거 run의 기록 때문에 남긴 행이다 — 접힌 토글 안에서만 보인다.
  // 섞어 두면 폴더 이름을 바꾼 skill이 옛 이름·새 이름 두 줄로 보인다.
  const missing = assets.filter((a) => isMissing(a, latestSeenAt))
  const present = assets.filter((a) => !isMissing(a, latestSeenAt))
  usePanelCount(tab, loaded ? present.length : null)

  const row = (a: Asset) => {
    return (
      <li key={a.id} className="item" aria-label={a.name}>
        {/* 이름·설명·경로는 평문이다. 외부 repo의 파일에서 왔으므로
            마크다운으로 그리지 않는다 (설계 §6-3). */}
        <button
          type="button"
          className={openId === a.id ? 'item-open item-open-active' : 'item-open'}
          data-item-id={a.id}
          onClick={() => onOpen?.(a.id)}
        >{a.name}</button>
        <span className="asset-desc">{a.description ?? ''}</span>
        <span className="item-meta">
          <span className="asset-origin" title={a.filePath ?? ''}>{origin(a)}</span>
          {isMissing(a, latestSeenAt) && <span className="chip-badge">없음</span>}
        </span>
        {context && isAttachable(a) && <ContextPick chip={{ type: 'asset', id: a.id, label: a.name }} picker={context} place="row" />}
      </li>
    )
  }

  const group = (kind: AssetKind, title: string) => {
    const items = present.filter((a) => a.kind === kind)
    return (
      <section className="asset-group">
        {/* 개수는 h3 밖에 둔다 — 제목의 접근성 이름이 "SKILLS 3"이 되면 안 된다. */}
        <div className="asset-group-head">
          <h3>{title}</h3>
          <span className="group-count">{items.length}</span>
        </div>
        {items.length === 0 && <div className="panel-empty">없습니다</div>}
        <ul className="item-list">{items.map(row)}</ul>
      </section>
    )
  }

  const list = (
    <>
      <div className="asset-add">
        <select
          aria-label="새 asset 종류"
          value={newKind}
          onChange={(e) => setNewKind(e.target.value as AssetKind)}
        >
          <option value="skill">skill</option>
          <option value="agent">agent</option>
        </select>
        <AddForm placeholder="새 asset 이름…" onSubmit={addAuthored} />
        {/* 이름은 aria-label이 준다 — 테스트와 스크린리더는 "새로고침"으로 잡는다. */}
        <button
          type="button"
          className="icon-button"
          aria-label="새로고침"
          title="새로고침"
          onClick={() => void rescan()}
        >
          <IconRefresh />
        </button>
      </div>

      {/* 추가 칸은 제자리에 있고 이 아래만 스크롤한다 */}
      <div className="panel-list-rows">
        {error && <div role="alert">{error}</div>}
        {group('skill', '스킬')}
        {group('agent', '에이전트')}
        {/* repo 루트의 CLAUDE.md·AGENTS.md. repo를 고르면 그 repo 것만 보인다 (FR-12). */}
        {group('instructions', '지시 파일')}
        {missing.length > 0 && (
          <section className="asset-group asset-missing">
            <button
              type="button"
              className="asset-missing-toggle"
              aria-expanded={showMissing}
              onClick={() => setShowMissing((v) => !v)}
            >
              {showMissing ? <IconChevronDown /> : <IconChevronRight />}
              사라진 파일 <span className="group-count">{missing.length}</span>
            </button>
            {showMissing && (
              <>
                <div className="panel-empty">지난 실행에 담았던 기록이 있어 남겨 둔 항목입니다</div>
                <ul className="item-list">{missing.map(row)}</ul>
              </>
            )}
          </section>
        )}
      </div>
    </>
  )

  const inWindow = layout === 'window'
  const detail = open && (
    <AssetDetail
      key={open.id}
      asset={open}
      onChanged={() => { void refresh() }}
      onDeleted={() => { onOpen?.(open.id); void refresh() }}
      onRequestClose={() => { onOpen?.(open.id) }}
      closeRef={closeRef}
      onStuck={tab?.onStuck}
    />
  )

  const expanded = !inWindow && open !== null
  return (
    <Panel
      title="스킬 / 에이전트"
      // 사라진 파일은 세지 않는다 — 목록에 보이는 것만 센다.
      count={present.length}
      onBack={expanded ? () => void requestClose() : null}
      window={inWindow}
      action={(
        <>
          {context && open && isAttachable(open) && (
            <ContextPick chip={{ type: 'asset', id: open.id, label: open.name }} picker={context} place="header" />
          )}
          {inWindow && <ListToggleButton />}
          {!inWindow && <OpenWindowButton kind="asset" workspaceId={workspaceId} repoId={repoId} />}
        </>
      )}
    >
      {inWindow
        // 패널 창: 목록과 상세가 나란하다(FR-7). 앱 창은 열면 상세가 목록을 대신한다.
        ? <WindowSplit list={list} detail={detail || <div className="panel-empty">목록에서 항목을 고르세요</div>} />
        : (
            // 목록은 언마운트하지 않고 숨긴다 — 스크롤 자리와 추가 칸에 쓰던 글이 남는다 (docs/sdlc/right-tabs/ FR-7)
            <div className="panel-split">
              <div ref={listRef} className="panel-list" hidden={expanded}>{list}</div>
              {expanded && <div className="panel-split-detail">{detail}</div>}
            </div>
          )}
    </Panel>
  )
}
