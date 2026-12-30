import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AddForm } from './AddForm'
import { IconCheck, IconChevronDown, IconSearch } from './icons'
import type { Workspace } from '@shared/models'

/**
 * 고른 워크스페이스의 이름 줄 끝에 서는 바꾸기 단추와 찾기 풍선 (docs/sdlc/sidebar-switcher/ FR-2~5).
 *
 * 카드에는 고른 것만 남으므로 다른 워크스페이스로 가는 길과 새로 만드는 길이 여기 하나다. 줄은 버튼이 아니라 `option`이다 — 카드의 이름
 * 버튼과 이름이 같은 버튼이 둘 서지 않는다. 풍선은 `popover`(최상위 레이어)라 사이드바의 스크롤에 잘리지 않는다.
 */
export function WorkspaceSwitcher({ workspaces, selectedId, inboxOf, onPick, onCreate }: {
  workspaces: Workspace[]
  selectedId: string
  /** 그 워크스페이스의 인박스 건수 */
  inboxOf: (workspaceId: string) => number
  onPick: (workspaceId: string) => void
  /** 만들고 그리로 옮긴다. 던지면 이름 칸이 이유를 보이고 풍선은 열린 채다 */
  onCreate: (name: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // 강조한 줄. null은 아직 움직이지 않은 것이다 — 찾는 중이면 첫 줄, 아니면 지금 고른 줄이다
  const [active, setActive] = useState<number | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const baseId = useId()
  const listId = `${baseId}-list`
  const rowId = (index: number) => `${baseId}-row-${index}`

  const others = workspaces.filter((w) => w.id !== selectedId)
  const waiting = others.reduce((sum, w) => sum + inboxOf(w.id), 0)
  const needle = query.trim().toLowerCase()
  const rows = needle === '' ? workspaces : workspaces.filter((w) => w.name.toLowerCase().includes(needle))
  const start = needle === '' ? Math.max(0, rows.findIndex((w) => w.id === selectedId)) : 0
  const activeIndex = Math.min(active ?? start, Math.max(0, rows.length - 1))

  // 포커스는 띄운 뒤에 준다 — `autoFocus`는 풍선이 아직 숨어 있을 때 불려 아무 일도 하지 않는다
  useLayoutEffect(() => {
    if (!open) return
    box.current?.togglePopover?.(true)
    search.current?.focus()
  }, [open])

  function close(refocus: boolean) {
    setOpen(false)
    setQuery('')
    setActive(null)
    if (refocus) trigger.current?.focus()
  }
  const latestClose = useRef(close)
  latestClose.current = close

  // 바깥을 누르면 닫는다 — 단추 자신은 토글이 맡는다
  useEffect(() => {
    if (!open) return
    function onPointerDown(e: Event) {
      const target = e.target as Node | null
      if (target && (box.current?.contains(target) || trigger.current?.contains(target))) return
      latestClose.current(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => { document.removeEventListener('pointerdown', onPointerDown) }
  }, [open])

  // 고른 줄이 스크롤 밖이면 보이게 한다(jsdom에는 scrollIntoView가 없다)
  useEffect(() => {
    if (open) document.getElementById(`${baseId}-row-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [open, baseId, activeIndex])

  function pick(id: string) {
    close(true)
    onPick(id)
  }

  function onSearchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (rows.length > 0) setActive((activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const row = rows[activeIndex]
      if (row) pick(row.id)
    }
  }

  // Esc는 안쪽부터 푼다 — 풍선만 닫고 열린 이슈까지 닫지 않는다
  function onEscape(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== 'Escape' || !open) return
    e.preventDefault()
    e.stopPropagation()
    close(true)
  }

  const summary = [
    others.length > 0 ? `다른 워크스페이스 ${others.length}개` : null,
    waiting > 0 ? `인박스 ${waiting}건` : null
  ].filter((part) => part !== null).join(' · ')

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="ws-switch"
        aria-label="워크스페이스 바꾸기"
        aria-description={summary || undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={summary || '새 워크스페이스 만들기'}
        onClick={() => { if (open) close(false); else setOpen(true) }}
        onKeyDown={onEscape}
      >
        {waiting > 0 && <span className="badge">{waiting}</span>}
        <span>{others.length > 0 ? `다른 곳 ${others.length}` : '새로 만들기'}</span>
        <IconChevronDown width="12" height="12" />
      </button>
      {open && (
        <div ref={box} popover="manual" role="dialog" aria-label="워크스페이스 고르기" className="ws-picker" onKeyDown={onEscape}>
          <div className="ws-picker-search">
            <IconSearch width="13" height="13" />
            <input
              ref={search}
              role="combobox"
              aria-label="워크스페이스 찾기"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={rows.length > 0 ? rowId(activeIndex) : undefined}
              placeholder="워크스페이스 찾기"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setActive(null) }}
              onKeyDown={onSearchKeyDown}
            />
          </div>
          <ul id={listId} role="listbox" aria-label="워크스페이스 목록" className="ws-picker-list">
            {rows.map((w, index) => (
              <li
                key={w.id}
                id={rowId(index)}
                role="option"
                aria-label={w.name}
                aria-description={inboxOf(w.id) > 0 ? `인박스 ${inboxOf(w.id)}건` : undefined}
                aria-selected={w.id === selectedId}
                title={w.name}
                className={index === activeIndex ? 'ws-picker-row ws-picker-row-active' : 'ws-picker-row'}
                onPointerMove={() => { if (index !== activeIndex) setActive(index) }}
                onClick={() => pick(w.id)}
              >
                <span className="ws-picker-name">{w.name}</span>
                {inboxOf(w.id) > 0 && <span className="badge">{inboxOf(w.id)}</span>}
                {w.id === selectedId && <IconCheck width="13" height="13" />}
              </li>
            ))}
          </ul>
          {rows.length === 0 && <p className="ws-picker-note" role="status">찾는 이름이 없습니다</p>}
          <AddForm
            placeholder="새 workspace 이름…"
            onSubmit={async (name) => {
              await onCreate(name)
              close(true)
            }}
          />
        </div>
      )}
    </>
  )
}
