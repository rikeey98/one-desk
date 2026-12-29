import { useEffect, type ReactNode } from 'react'
import { IconChevronLeft } from './icons'

/** 오른쪽 칸의 탭으로 서 있을 때 App이 내리는 것 (docs/sdlc/right-tabs/). 패널 창에는 없다 — 거기서는 패널이 늘 보인다 */
export interface PanelTab {
  /** 지금 보이는 탭인가 — 숨은 탭의 항목은 Esc가 건드리지 않는다 (FR-23) */
  active: boolean
  /** 탭의 개수 알약. 목록을 읽기 전에는 null이다 — 0으로 올리면 잠깐 알약이 사라졌다 선다 */
  onCount: (count: number | null) => void
  /** 상세에 충돌 배너나 오류가 서 있는가 — 다른 탭을 보는 동안에는 보이지 않아 탭이 대신 말한다 (FR-9) */
  onStuck: (stuck: boolean) => void
}

export function usePanelCount(tab: PanelTab | undefined, count: number | null) {
  useEffect(() => { tab?.onCount(count) }, [count])
}

/** 상세에 충돌이나 오류가 서 있음을 알린다. 상세가 사라지면 거둔다 */
export function useStuck(onStuck: ((stuck: boolean) => void) | undefined, stuck: boolean) {
  useEffect(() => {
    if (!stuck) return
    onStuck?.(true)
    return () => { onStuck?.(false) }
  }, [stuck])
}

export function Panel({ title, count, action, onBack = null, window: inWindow, children }: {
  title: string
  /** 패널 창의 머리에 서는 개수. 앱 창에서는 탭의 알약이 말한다 */
  count?: number
  action?: ReactNode
  /** 상세가 목록을 대신하고 있으면 목록으로 돌아가는 길 (right-tabs FR-7). 없으면 목록이 서 있는 것이다 */
  onBack?: (() => void) | null
  /** 패널 창의 유일한 패널이다 — 창을 다 쓰고 목록·상세가 나란하다 (docs/sdlc/item-windows/ FR-7) */
  window?: boolean
  children: ReactNode
}) {
  return (
    // aria-label이 있어야 section이 region 역할을 얻는다. 테스트가 패널을
    // 이름으로 집을 수 있고, 스크린 리더에도 이름이 생긴다.
    <section
      tabIndex={-1}
      className={['panel', onBack && 'panel-expanded', inWindow && 'panel-window'].filter(Boolean).join(' ')}
      aria-label={title}
    >
      <header className="panel-header">
        {onBack && (
          <button type="button" className="panel-back" aria-label="목록으로" title="목록으로 (Esc)" onClick={onBack}>
            <IconChevronLeft width="13" height="13" />
            목록
          </button>
        )}
        {inWindow && <span className="panel-title">{title}</span>}
        {inWindow && count !== undefined && <span className="panel-count">{count}</span>}
        <span className="panel-actions">{action}</span>
      </header>
      <div className="panel-body">{children}</div>
    </section>
  )
}
