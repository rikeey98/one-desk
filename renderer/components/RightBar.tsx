import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { MIN_PANE_PX, PANE_STEP_PX } from '../code/layout'
import type { RightBarControl } from '../hooks/useRightBar'
import { isItemTab, RIGHT_TABS, type ItemTab, type RightTab } from '../rightBar'
import { IconCircle, IconDraw, IconFile, IconFolder, IconSparkle, IconTerminal } from './icons'

const ICONS: Record<RightTab, ReactNode> = {
  issue: <IconCircle width="15" height="15" />,
  memo: <IconFile width="15" height="15" />,
  asset: <IconSparkle width="15" height="15" />,
  terminal: <IconTerminal width="15" height="15" />,
  files: <IconFolder width="15" height="15" />,
  drawing: <IconDraw width="15" height="15" />
}
const FIRST_TOOL: RightTab = 'terminal'
const tabId = (tab: RightTab) => `right-tab-${tab}`
const panelId = (tab: RightTab) => `right-panel-${isItemTab(tab) ? tab : 'tool'}`

/**
 * 오른쪽 칸 (docs/sdlc/right-tabs/) — 세로 탭 줄과 그 왼쪽의 칸. 세 항목 패널은 늘 마운트해 두고 보이는 것 하나만 뺀 나머지를
 * 숨긴다(FR-9). 도구 셋은 도크가 `toolSlotRef` 자리에 포털로 그린다 — 대상 repo를 아는 것이 도크다.
 */
export function RightBar({ bar, counts, stuck, panels, toolSlotRef }: {
  bar: RightBarControl
  /** null이면 아직 읽지 않은 것이다 */
  counts: Record<ItemTab, number | null>
  /** 상세에 충돌이나 오류가 선 탭 */
  stuck: Record<ItemTab, boolean>
  panels: Record<ItemTab, ReactNode>
  toolSlotRef: (el: HTMLElement | null) => void
}) {
  const { open, tab, overlay } = bar
  const bodyRef = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ startX: number; startWidth: number } | null>(null)
  const barRef = useRef(bar)
  barRef.current = bar

  const currentTab = () => tabsRef.current?.querySelector<HTMLElement>(`#${tabId(tab)}`)

  // 칸과 함께 사라질 포커스를 탭에 남긴다. 숨긴 요소의 포커스는 다음 그리기 때 떨어지므로 지금은 아직 그 요소다.
  useLayoutEffect(() => {
    if (!open && bodyRef.current?.contains(document.activeElement)) currentTab()?.focus()
  }, [open])

  // 뜬 칸을 대화에서 열었으면(Ctrl+J, `코드 칸에서 열기`) 포커스를 칸 쪽으로 옮긴다 — 대화에 남겨 두면 다른 창에 다녀오는 것만으로
  // 포커스 이벤트가 다시 나 칸이 닫힌다 (FR-22).
  useEffect(() => {
    if (overlay && open && document.activeElement?.closest('main')) currentTab()?.focus()
  }, [overlay, open])

  // 칸 밖으로 끌어도 따라오게 window에 건다
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (drag.current) barRef.current.resize(drag.current.startWidth + (drag.current.startX - e.clientX))
    }
    const onUp = () => {
      if (!drag.current) return
      drag.current = null
      barRef.current.saveWidth()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [])

  const width = () => bar.widthPx ?? bodyRef.current?.getBoundingClientRect().width ?? 0

  /** ←는 칸을 넓히고 →는 좁힌다(경계를 그쪽으로 옮긴다) */
  function onResizerKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    bar.resize(width() + (e.key === 'ArrowLeft' ? PANE_STEP_PX : -PANE_STEP_PX))
  }

  /** 포커스만 옮긴다 (FR-4) — 곧바로 열면 터미널을 지나가기만 해도 셸이 뜬다 */
  function onTabsKey(e: KeyboardEvent) {
    const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')]
    const at = tabs.indexOf(e.target as HTMLElement)
    const to = e.key === 'ArrowDown' ? (at + 1) % tabs.length
      : e.key === 'ArrowUp' ? (at - 1 + tabs.length) % tabs.length
      : e.key === 'Home' ? 0
      : e.key === 'End' ? tabs.length - 1 : null
    if (to === null) return
    e.preventDefault()
    tabs[to]?.focus()
  }

  const panel = (id: ItemTab) => (
    <div key={id} id={panelId(id)} className="right-panel" role="tabpanel" aria-labelledby={tabId(id)} hidden={tab !== id}>
      {panels[id]}
    </div>
  )

  return (
    <div className={['right-bar', open && 'right-open', overlay && 'right-overlay'].filter(Boolean).join(' ')}>
      {open && !overlay && (
        <div
          role="separator"
          aria-label="오른쪽 칸 폭 조절"
          aria-orientation="vertical"
          aria-valuenow={bar.widthPx ?? undefined}
          aria-valuemin={MIN_PANE_PX}
          aria-valuemax={window.innerWidth}
          tabIndex={0}
          className="right-resizer"
          onPointerDown={(e) => { drag.current = { startX: e.clientX, startWidth: width() } }}
          onDoubleClick={bar.resetWidth}
          onKeyDown={onResizerKey}
          onKeyUp={bar.saveWidth}
        />
      )}
      <div className="right-box">
        <div ref={bodyRef} className="right-body" hidden={!open} style={bar.widthPx !== null ? { width: bar.widthPx } : undefined}>
          {panel('issue')}
          {panel('memo')}
          {panel('asset')}
          <div
            id={panelId('terminal')}
            ref={toolSlotRef}
            className="right-panel"
            role="tabpanel"
            aria-labelledby={isItemTab(tab) ? undefined : tabId(tab)}
            hidden={isItemTab(tab)}
          />
        </div>
        <div ref={tabsRef} role="tablist" aria-label="오른쪽 칸" aria-orientation="vertical" className="right-tabs" onKeyDown={onTabsKey}>
          {RIGHT_TABS.map(({ id, label }) => {
            const count = isItemTab(id) ? counts[id] : null
            // 보고 있는 탭이면 배너가 이미 말한다
            const alarm = isItemTab(id) && stuck[id] && !(open && id === tab)
            return (
              <button
                key={id}
                id={tabId(id)}
                type="button"
                role="tab"
                aria-label={label}
                aria-selected={open && id === tab}
                aria-controls={panelId(id)}
                aria-description={[count ? `${count}개` : null, alarm ? '저장하지 못한 것이 있습니다' : null].filter(Boolean).join(' · ') || undefined}
                title={alarm ? '저장하지 못한 것이 있습니다' : undefined}
                tabIndex={id === tab ? 0 : -1}
                className={id === FIRST_TOOL ? 'right-tab right-tab-first-tool' : 'right-tab'}
                onClick={() => bar.press(id)}
              >
                {ICONS[id]}
                <span>{label}</span>
                {alarm ? <span className="right-tab-stuck" /> : count ? <span className="right-tab-count">{count}</span> : null}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
