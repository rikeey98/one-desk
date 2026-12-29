import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { clampDockHeight, DOCK_STEP_PX, MIN_DOCK_PX } from '../dockHeight'
import { IconChevronDown, IconCollapse, IconMaximize } from './icons'

/** 홈 도크의 틀 — 접기 · 최대화 · 높이 (docs/sdlc/right-tabs/ FR-15). workspace의 대화에는 없다 — 높이를 다 쓴다 */
export function DockFrame({ open, onOpenChange, title, header, children }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  header: ReactNode
  children: ReactNode
}) {
  // 최대화 (`docs/sdlc/conversation-timeline/` spec FR-38) — 도크가 본문 전체 높이를 쓰고 위 화면은 CSS로
  // **숨는다**(언마운트하지 않는다). 보기 방식이라 저장하지 않는다.
  const [maximized, setMaximized] = useState(false)
  // 하한에서 시작한다 — 위의 할 일을 밀어내지 않는다(home-conversation spec §5의 6). 창이 줄면 보이는 높이만 줄이고 끌어 둔 값은 둔다.
  const [height, setHeight] = useState(MIN_DOCK_PX)
  const [viewportHeight, setViewportHeight] = useState(window.innerHeight)
  useEffect(() => {
    const onResize = () => { setViewportHeight(window.innerHeight) }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize) }
  }, [])
  const drag = useRef<{ startY: number; startHeight: number } | null>(null)

  // 포인터를 도크 밖으로 끌어도 따라와야 하므로 window에 건다. 드래그 중에만
  // 붙였다 떼는 이유는 그것 말고는 매 렌더 리스너가 살아 있을 이유가 없어서다.
  useEffect(() => {
    function onMove(e: PointerEvent) {
      const d = drag.current
      if (!d) return
      // 위로 끌면(clientY 감소) 대화창이 커진다.
      setHeight(clampDockHeight(d.startHeight + (d.startY - e.clientY), window.innerHeight))
    }
    function onUp() { drag.current = null }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [])

  /** 높이 경계의 키보드 — ↑는 도크를 키우고 ↓는 줄인다. */
  function onDockResizerKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    const next = clampDockHeight(shownHeight + (e.key === 'ArrowUp' ? DOCK_STEP_PX : -DOCK_STEP_PX), viewportHeight)
    setHeight(next)
  }

  function toggleOpen() {
    // 접으면 최대화도 푼다 — 접힌 도크가 최대화로 남으면 위 화면이 숨은 채 도크 헤더만 남는다.
    if (open) setMaximized(false)
    onOpenChange(!open)
  }

  function toggleMaximized() {
    if (open && maximized) {
      setMaximized(false)
      return
    }
    // 접힌 도크에서 누르면 펼치면서 최대화한다 (FR-38).
    onOpenChange(true)
    setMaximized(true)
  }

  /**
   * Esc로 최대화를 푼다 (spec FR-39). **안쪽부터 푼다** — 피커·이름 편집·메뉴가 먼저 Esc를
   * 삼키므로(`stopPropagation`이면 여기까지 오지 않고, `preventDefault`만 했으면 아래에서
   * 거른다) 그쪽이 열려 있으면 최대화는 그대로다. 푼 Esc는 여기서 멈춘다 — React의
   * `stopPropagation`은 document까지 닿지 않으므로 App의 "열린 항목 닫기"가 같은 Esc에 같이
   * 돌지 않는다(RenameField가 기대는 것과 같은 성질). 최대화가 아니면 아무것도 삼키지 않는다.
   */
  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== 'Escape' || e.defaultPrevented || !(open && maximized)) return
    e.preventDefault()
    e.stopPropagation()
    setMaximized(false)
  }

  const isMax = open && maximized
  const shownHeight = clampDockHeight(height, viewportHeight)

  return (
    <section
      className={['dock', open && 'dock-open', isMax && 'dock-max'].filter(Boolean).join(' ')}
      // 최대화하면 인라인 높이를 쓰지 않는다 — 본문 전체를 CSS(`.dock-max`)가 준다.
      {...(open && !isMax ? { style: { height: shownHeight } } : {})}
      onKeyDown={onKeyDown}
    >
      {/* 접힌 도크는 헤더뿐이라, 최대화한 도크는 본문 전체라 조절할 것이 없다. */}
      {open && !isMax && (
        <div
          role="separator"
          aria-label="대화창 크기 조절"
          aria-orientation="horizontal"
          aria-valuenow={Math.round(shownHeight)}
          aria-valuemin={Math.round(clampDockHeight(0, viewportHeight))}
          aria-valuemax={Math.round(clampDockHeight(viewportHeight, viewportHeight))}
          tabIndex={0}
          className="dock-resizer"
          onPointerDown={(e) => {
            // preventDefault를 부르지 않는다 — 부르면 뒤따르는 click/dblclick이
            // 억제돼 더블클릭 초기화가 죽는다. 드래그 중 텍스트가 선택되는 것은
            // .dock-resizer의 user-select: none이 막는다.
            drag.current = { startY: e.clientY, startHeight: shownHeight }
          }}
          onDoubleClick={() => { setHeight(MIN_DOCK_PX) }}
          onKeyDown={onDockResizerKey}
        />
      )}
      {/* 헤더는 토글 · 슬롯 표시기 · 최대화다 (`docs/sdlc/conversation-timeline/` spec FR-37).
          대화 목록이 세로로 내려가면서 "대화가 늘면 슬롯 표시기가 화면 밖으로 밀려난다"는
          문제(3b 스펙 §7이 탭 스트립 밖에 표시기를 둔 이유)가 구조적으로 사라졌다.

          **취소는 여기 없다** (FR-29). 도는 턴은 대화 헤더의 `멈추기`, 입력부의 `중지`, 대화록 상태
          줄의 `실행 중인 턴 멈추기`가, 예약은 입력칸 위 칩의 `예약 취소`가, 슬롯을 기다리는 첫
          지시는 상태 줄의 `대기 취소`가 멈춘다 — 전부 아래 `cancel`을 탄다. lifecycle FR-24가 여기
          취소를 남긴 이유("대화록의 턴별 취소는 pending에만 있다")는 fixes FR-11로 사라졌다. */}
      <header className="dock-header">
        {/* 토글의 이름에 "실행"·"접기"를 넣지 않는다 (FR-37). 아이콘이 aria-hidden이라 글자가
            "실행"이면 이름이 정확히 "실행"이 되어 전송 버튼의 `{ name: '실행', exact: true }`와
            부딪히고, "접기"는 턴의 `접기`와 부분 일치로 부딪힌다. */}
        <button
          type="button"
          className="dock-toggle"
          aria-label={open ? '대화창 숨기기' : '대화창 보이기'}
          title={open ? '대화창 숨기기' : '대화창 보이기'}
          aria-expanded={open}
          onClick={toggleOpen}
        >
          <IconChevronDown className="dock-toggle-icon" width="12" height="12" />
          {title}
        </button>
        {header}
        {/* 한 단추가 번갈아 선다 — 누른 뒤에도 포커스가 같은 자리에 남아 Esc가 도크에 닿는다 */}
        <button
          type="button"
          className="row-action dock-max-toggle"
          aria-label={isMax ? '대화창 원래 크기로' : '대화창 최대화'}
          title={isMax ? '대화창 원래 크기로 (Esc)' : '대화창 최대화'}
          onClick={toggleMaximized}
        >
          {isMax ? <IconCollapse /> : <IconMaximize />}
        </button>
      </header>

      {open && children}
    </section>
  )
}
