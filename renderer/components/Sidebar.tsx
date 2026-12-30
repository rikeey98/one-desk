import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AddForm } from './AddForm'
import { planUsageView } from '../planUsage'
import { activityView, AGENT_ACTIVITY_TRIGGER_ID } from '../agentActivity'
import { RenameField } from './RenameField'
import { DeleteByName } from './DeleteByName'
import { SidebarResizer } from './SidebarResizer'
import { WorkspaceSwitcher } from './WorkspaceSwitcher'
import { readSidebarWidth, writeSidebarWidth } from '../sidebarWidth'
import { useClient } from '../client/ClientProvider'
import { IconChart, IconClock, IconInbox, IconPencil, IconSettings, IconTrash, IconHome } from './icons'
import type { AgentStatuses, InboxCounts, McpStatus, PlanUsage, QueueSnapshot, Workspace } from '@shared/models'

/** workspace 목록은 App이 useWorkspaces()로 한 번만 조회해 내려준다 — 이 컴포넌트가
 * 자기 인스턴스를 따로 가지면 다른 인스턴스(App→InboxPanel 등)가 새 workspace를
 * 모르게 된다(App.tsx의 주석 참고). */
export function Sidebar({
  workspaces, loading, error, refresh, selectedId, onSelect, view, onSelectHome, homeCount, onSelectInbox, onSelectReport, onSelectSchedules, onSelectSettings, counts, countsError, mcpStatus, planUsage, onDeleted, repoTree, conversationSlotRef,
  queue, agents, activityOpen, onToggleActivity, collapsed, focusWorkspaceAdd, onFocusWorkspaceAddConsumed
}: {
  workspaces: Workspace[]
  /** 아이콘 줄로 접혔는가 — 제목 줄의 `사이드바 최소화`가 App에서 세운다. 접히면 화면 이동·설정·MCP 점만 남고
   *  workspace 목록과 요금제 줄은 그리지 않는다. 글자는 화면에서만 숨겨 버튼 이름은 그대로다. */
  collapsed: boolean
  /** 고른 workspace 아래에 들여쓰기로 붙는 repo 목록(App이 RepoStrip을 넘긴다).
   *  본문 상단에 있던 것을 여기로 옮겼다 — 세 패널이 그만큼 높아진다. */
  repoTree?: ReactNode
  /**
   * 워크스페이스 카드 아래의 대화 목록 자리 — 내용은 도크가 포털로 그린다 (docs/sdlc/sidebar-conversations/ FR-6). 워크스페이스 화면에서,
   * 접히지 않았을 때만 선다. **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일되고 목록이 옛 자리로 돌아간다
   */
  conversationSlotRef: (el: HTMLElement | null) => void
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
  selectedId: string | null
  onSelect: (id: string) => void
  view: 'home' | 'workspace' | 'inbox' | 'report' | 'schedules' | 'settings'
  /** 홈 (docs/sdlc/home/ FR-12·FR-17). 인박스 위. **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일된다 */
  onSelectHome: () => void
  /** 홈 배지 — 오늘 할 일의 수(FR-4). 인박스 배지와 다른 수다 */
  homeCount: number
  /** 준비 단계 ①이 세운다 — 새 workspace 입력칸에 포커스(FR-16). AddForm이 치운다 */
  focusWorkspaceAdd: boolean
  onFocusWorkspaceAddConsumed: () => void
  onSelectInbox: () => void
  /** 기간 리포트 (`docs/sdlc/period-report/` FR-13). **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일된다 */
  onSelectReport: () => void
  /** 정기 실행 (`docs/sdlc/scheduled-runs/` FR-26). 리포트 아래. **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일된다 */
  onSelectSchedules: () => void
  onSelectSettings: () => void
  /** 삭제한 workspace를 App이 알아야 고른 상태를 풀 수 있다. */
  onDeleted: (id: string) => void
  counts: InboxCounts
  /** 인박스 조회 실패. 배지 자리에 표식으로 드러낸다 (설계 §9). */
  countsError: string | null
  /** MCP 서버의 기동 상태. 하단 줄이 이걸 보여준다. */
  mcpStatus: McpStatus
  /**
   * 전역 실행 슬롯 — 하단 줄의 `실행 1/3` (`docs/sdlc/agent-status/` FR-1). 도크·설정과 같은 App의 `useQueue` 스냅샷이다(따로
   * 부르면 셋이 다른 수를 말한다). 아직 못 받았으면 null
   */
  queue: QueueSnapshot | null
  /**
   * 쓸 수 있는 agent의 판정(`checkAgents` — 빠른 칸) — 하단 줄이 `● Claude Code ● MCP`로 보인다(FR-1 개정). App의
   * `useAgentAvailability` 하나다. 아직 판정 전이면 null. **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일된다
   */
  agents: AgentStatuses | null
  /** 에이전트 현황 패널이 열려 있는가 — 패널은 App이 그린다(FR-3). **필수다** — 선택이면 App의 한 줄을 지워도 조용히 컴파일된다 */
  activityOpen: boolean
  onToggleActivity: () => void
  /** Claude 요금제 사용률. 없으면(null) 줄이 없다 — App의 usePlanUsage 하나를 받는다 */
  planUsage: PlanUsage | null
}) {
  const client = useClient()

  const [editing, setEditing] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  // 펼친 폭 — 여기서만 쓰므로 App에 두지 않는다 (docs/sdlc/sidebar-switcher/ FR-8)
  const navRef = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(readSidebarWidth)
  // 손을 뗀 순간 state는 마지막 이동을 아직 모를 수 있다
  const unsavedWidth = useRef<number | null>(null)

  // 고른 것만 남긴다. 아직 고르지 않았거나 목록에 없으면 전부 펼친다 (FR-1·6)
  const picked = workspaces.find((w) => w.id === selectedId) ?? null
  const inboxOf = (id: string) => counts.byWorkspace[id] ?? 0

  async function addWorkspace(name: string) {
    await client.workspaces.create({ name })
    await refresh()
  }

  /** 풍선에서 고른 곳으로 옮긴다. 떠나는 곳에 열려 있던 이름 바꾸기·삭제 확인은 남기지 않는다 */
  function switchTo(id: string) {
    setEditing(null)
    setDeleting(null)
    onSelect(id)
  }

  async function createAndOpen(name: string) {
    const created = await client.workspaces.create({ name })
    await refresh()
    switchTo(created.id)
  }

  async function renameWorkspace(id: string, name: string) {
    setEditing(null)
    await client.workspaces.rename(id, name)
    await refresh()
  }

  async function removeWorkspace(id: string) {
    setDeleting(null)
    await client.workspaces.remove(id)
    // 목록을 다시 읽기 전에 알린다 — App이 고른 상태를 풀어야 사라진 workspace의
    // 화면이 잠깐이라도 남지 않는다.
    onDeleted(id)
    await refresh()
  }

  return (
    <>
    <nav
      ref={navRef}
      className={collapsed ? 'sidebar sidebar-collapsed' : 'sidebar'}
      style={!collapsed && width !== null ? { '--sidebar-width': `${width}px` } as CSSProperties : undefined}
    >
      {/* workspace를 가로지르는 화면 둘. 아이콘 타일이 있어야 제목이 아니라 누르는 줄로 읽힌다(2026-10-07 —
          굵은 글자만 있던 "인박스"는 구획 제목처럼 보였다). 설정도 같은 모양이다. */}
      <div className="sidebar-nav">
      {/* 홈 — 인박스 위(docs/sdlc/home/ FR-12). 배지는 오늘 할 일의 수이고 색만 다르다(spec §4). */}
      <button
        type="button"
        className={view === 'home' ? 'home-link inbox-link nav-item nav-item-selected inbox-link-selected' : 'home-link inbox-link nav-item'}
        aria-current={view === 'home' ? 'page' : undefined}
        onClick={onSelectHome}
        title={collapsed ? '홈' : undefined}
      >
        <span className="nav-icon"><IconHome /></span>
        <span className="nav-label">홈</span>
        {homeCount > 0 && <span className="badge">{homeCount}</span>}
      </button>
      <button
        type="button"
        className={view === 'inbox' ? 'inbox-link nav-item nav-item-selected inbox-link-selected' : 'inbox-link nav-item'}
        aria-current={view === 'inbox' ? 'page' : undefined}
        onClick={onSelectInbox}
        title={collapsed ? '인박스' : undefined}
      >
        <span className="nav-icon"><IconInbox /></span>
        <span className="nav-label">인박스</span>
        {/* 조용히 배지를 숨기면 "처리할 것이 없다"와 "못 읽었다"가 구별되지 않는다.
            인박스를 열지 않아도 실패한 사실이 보여야 한다 (설계 §9). */}
        {countsError
          ? <span className="badge badge-error" title={`인박스를 읽지 못했습니다: ${countsError}`}>!</span>
          : counts.total > 0 && <span className="badge">{counts.total}</span>}
      </button>
      {/* 인박스와 같은 줄 모양이다 — 둘 다 workspace를 가로지르는 화면이다. 배지는 없다 */}
      <button
        type="button"
        className={view === 'report' ? 'inbox-link nav-item nav-item-selected inbox-link-selected' : 'inbox-link nav-item'}
        aria-current={view === 'report' ? 'page' : undefined}
        onClick={onSelectReport}
        title={collapsed ? '리포트' : undefined}
      >
        <span className="nav-icon"><IconChart /></span>
        <span className="nav-label">리포트</span>
      </button>
      {/* 리포트와 같은 줄 모양이다 — workspace를 가로지르는 화면이다. 배지는 없다(spec §8의 8) */}
      <button
        type="button"
        className={view === 'schedules' ? 'inbox-link nav-item nav-item-selected inbox-link-selected' : 'inbox-link nav-item'}
        aria-current={view === 'schedules' ? 'page' : undefined}
        onClick={onSelectSchedules}
        title={collapsed ? '정기 실행' : undefined}
      >
        <span className="nav-icon"><IconClock /></span>
        <span className="nav-label">정기 실행</span>
      </button>
      </div>
      {/* 접힌 줄의 workspace 타일 (docs/sdlc/ux-polish/ FR-7) — 이니셜 한 글자, 고른 것은 채움, 전체 이름은 title. 둘 이상일 때만 그린다.
          펼친 목록을 그리지 않는 동안만 서므로 접근성 이름(workspace 이름)이 부딪히지 않는다. */}
      {collapsed && workspaces.length > 1 && (
        <ul className="ws-tiles" aria-label="워크스페이스">
          {workspaces.map((w) => (
            <li key={w.id}>
              <button
                type="button"
                className={w.id === selectedId && view === 'workspace' ? 'ws-tile ws-tile-selected' : 'ws-tile'}
                aria-label={w.name}
                aria-description={(counts.byWorkspace[w.id] ?? 0) > 0 ? `인박스 ${counts.byWorkspace[w.id]}건` : undefined}
                title={w.name}
                aria-current={w.id === selectedId && view === 'workspace' ? 'true' : undefined}
                onClick={() => onSelect(w.id)}
              >
                {initialOf(w.name)}
                {(counts.byWorkspace[w.id] ?? 0) > 0 && (
                  <span className="badge">{counts.byWorkspace[w.id]}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!collapsed && <>
      <div className={picked ? 'ws-block ws-block-picked' : 'ws-block'}>
      {!picked && (
        <>
          <div className="sidebar-label">워크스페이스</div>
          <AddForm placeholder="새 workspace 이름…" onSubmit={addWorkspace} focusRequested={focusWorkspaceAdd} onFocusConsumed={onFocusWorkspaceAddConsumed} />
        </>
      )}
      {error && <div role="alert" className="form-error">{error}</div>}
      {loading && !error && <div className="sidebar-empty">불러오는 중…</div>}
      {!loading && !error && workspaces.length === 0 && (
        <div className="sidebar-empty">workspace가 없습니다</div>
      )}
      <ul>
        {(picked ? [picked] : workspaces).map((w) => (
          <li key={w.id} className="ws-row">
            <div className="ws-line">
            {editing === w.id ? (
              <RenameField
                initial={w.name}
                label={`${w.name} 새 이름`}
                onSubmit={(name) => void renameWorkspace(w.id, name)}
                onCancel={() => setEditing(null)}
              />
            ) : (
              <>
                <button
                  type="button"
                  className={w.id === selectedId && view === 'workspace' ? 'ws ws-selected' : 'ws'}
                  aria-current={w.id === selectedId && view === 'workspace' ? 'true' : undefined}
                  title={w.name}
                  onClick={() => onSelect(w.id)}
                >
                  <span className="ws-name">{w.name}</span>
                  {(counts.byWorkspace[w.id] ?? 0) > 0 && (
                    <span className="badge">{counts.byWorkspace[w.id]}</span>
                  )}
                </button>
                {/* 평소엔 CSS로 감춰 두고 호버·포커스에서 드러낸다. DOM에는 항상
                    있어야 키보드로도 닿는다 — 호버로만 만들면 마우스가 없으면 못 쓴다. */}
                <span className="ws-actions">
                  <button
                    type="button"
                    className="row-action"
                    aria-label={`${w.name} 이름 바꾸기`}
                    onClick={() => { setEditing(w.id); setDeleting(null) }}
                  >
                    <IconPencil />
                  </button>
                  <button
                    type="button"
                    className="row-action row-action-danger"
                    aria-label={`${w.name} 삭제`}
                    onClick={() => { setDeleting(w.id); setEditing(null) }}
                  >
                    <IconTrash />
                  </button>
                </span>
              </>
            )}
            {picked && (
              <WorkspaceSwitcher workspaces={workspaces} selectedId={picked.id} inboxOf={inboxOf} onPick={switchTo} onCreate={createAndOpen} />
            )}
            </div>
            {deleting === w.id && (
              /* workspace 삭제는 이슈·메모·실행 기록까지 cascade로 지운다.
                 repo 쪽의 두 번 누르기로는 무게가 맞지 않아 이름을 받는다. */
              <DeleteByName
                name={w.name}
                onConfirm={() => void removeWorkspace(w.id)}
                onCancel={() => setDeleting(null)}
              />
            )}
            {/* repo는 고른 workspace 아래에만 펼친다 — App이 그 workspace의 repo만 읽는다. */}
            {/* 홈에서도 선다 — 준비 단계 ②가 이 폼을 펼쳐 쓴다(docs/sdlc/home/ FR-16, 폼을 둘 두지 않는다) */}
            {w.id === selectedId && (view === 'workspace' || view === 'home') && repoTree}
          </li>
        ))}
      </ul>
      </div>
      {view === 'workspace' && selectedId !== null && <div className="sidebar-conversations" ref={conversationSlotRef} />}
      </>}

      <button
        type="button"
        className={view === 'settings' ? 'settings-link nav-item nav-item-selected settings-link-selected' : 'settings-link nav-item'}
        aria-current={view === 'settings' ? 'page' : undefined}
        onClick={onSelectSettings}
        title={collapsed ? '설정' : undefined}
      >
        <span className="nav-icon"><IconSettings /></span>
        <span className="nav-label">설정</span>
      </button>
      <ActivityButton status={mcpStatus} queue={queue} agents={agents} open={activityOpen} onToggle={onToggleActivity} />
      {planUsage && !collapsed && <PlanUsageRow usage={planUsage} />}
    </nav>
    {!collapsed && (
      <SidebarResizer
        width={width}
        shownWidth={() => navRef.current?.getBoundingClientRect().width ?? 0}
        onResize={(px) => { unsavedWidth.current = px; setWidth(px) }}
        onSave={() => {
          if (unsavedWidth.current === null) return
          writeSidebarWidth(unsavedWidth.current)
          unsavedWidth.current = null
        }}
        onReset={() => { unsavedWidth.current = null; setWidth(null); writeSidebarWidth(null) }}
      />
    )}
    </>
  )
}

/**
 * 사이드바 하단의 요금제 사용률 줄 (`docs/sdlc/plan-usage/` FR-5). 계정의 것이라 MCP 줄 곁이다.
 *
 * 1분마다 다시 그린다 — 리셋 시각이 지난 창을 `—`로, "마지막 확인 N분 전"을 맞게 보이려면
 * 새 값이 없어도 시계가 흘러야 한다.
 */
function PlanUsageRow({ usage }: { usage: PlanUsage }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [usage])
  const view = planUsageView(usage, now)
  return (
    <div className={view.warn ? 'plan-usage plan-usage-warn' : 'plan-usage'} title={view.title}>
      {view.label}
    </div>
  )
}

/**
 * 사이드바 하단의 에이전트 줄 (`docs/sdlc/agent-status/` FR-1·FR-2, 2026-11-03 개정) — `● Claude Code  ● OpenCode  ● MCP`.
 * 쓸 수 있는 agent와 MCP만 간략히 보이고, 포트·실행 수·대기는 풍선과 패널이 말한다. 도는 agent가 있으면 MCP 점이 숨쉰다.
 * 누르면 에이전트 현황 패널을 연다 — 패널은 App이 그린다(사이드바 안에 두면 사이드바의 overflow에 잘린다. 최상위 레이어 popover다).
 *
 * **버튼 이름은 `에이전트 현황` 하나로 고정이다.** 이름에 바뀌는 글자가 들면 매번 다른 버튼이 되고, `상태`·`설정`·`agent`·
 * `실행 슬롯`을 품으면 e2e의 부분 일치 셀렉터(`getByLabel('상태')`·`{ name: '설정' }` …)에 걸린다. 지금 값은 `aria-describedby`가
 * 가리키는 글자가 말하고, 그 글자가 `aria-live`다.
 */
function ActivityButton({ status, queue, agents, open, onToggle }: {
  status: McpStatus
  queue: QueueSnapshot | null
  agents: AgentStatuses | null
  open: boolean
  onToggle: () => void
}) {
  const view = activityView(status, queue, agents)
  const classes = ['mcp-status', `mcp-status-${status.state}`, 'agent-activity-button']
  if (view.busy) classes.push('agent-activity-busy')
  if (open) classes.push('agent-activity-open')
  return (
    <button
      id={AGENT_ACTIVITY_TRIGGER_ID}
      type="button"
      className={classes.join(' ')}
      aria-label="에이전트 현황"
      aria-describedby="agent-activity-text"
      aria-expanded={open}
      aria-haspopup="dialog"
      title={view.title}
      onClick={onToggle}
    >
      <span id="agent-activity-text" className="activity-chips" aria-live="polite">
        {/* 접힌 사이드바에서는 MCP 점만 남는다 — agent 칩은 숨기고 글자는 화면에서만 숨긴다 */}
        {view.agents?.map((agent) => (
          <span key={agent.key} className="activity-chip activity-chip-agent">
            <span className="activity-dot" aria-hidden="true" />
            <span className="activity-chip-label">{agent.label}</span>
          </span>
        ))}
        {view.agents?.length === 0 && (
          <span className="activity-chip activity-chip-agent activity-chip-none">
            <span className="activity-dot" aria-hidden="true" />
            <span className="activity-chip-label">agent 없음</span>
          </span>
        )}
        <span className="activity-chip activity-chip-mcp">
          <span className="mcp-dot" aria-hidden="true" />
          <span className="activity-chip-label">MCP</span>
        </span>
      </span>
    </button>
  )
}

/** 타일의 글자 — 이름의 첫 글자(서로게이트 쌍도 한 글자) */
function initialOf(name: string): string {
  return Array.from(name.trim())[0] ?? '?'
}
