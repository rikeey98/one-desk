import { useId, type CSSProperties } from 'react'
import { IconCheck, IconChevronDown, IconSearch } from '../icons'
import { usePickerPopover, useRowInView } from '../../hooks/usePickerPopover'
import { pickRows, targetLabel } from '../../home/taskRows'
import type { DispatchTarget, TaskCandidate } from '@shared/models'

/**
 * 맡길 repo 고르기 — 홈 입력칸의 `알아서 고르기`와 제안 줄의 `회사 · api ▾`가 같은 부품이다 (`docs/sdlc/home-dispatch/dispatch-spec.md`
 * FR-17·20). 찾기 전에는 후보와 최근에 맡긴 것, 찾으면 전체다.
 */
export function RepoPick({ repos, value, onPick, label, auto, first = [], emptyText, disabled = false }: {
  repos: readonly DispatchTarget[]
  value: DispatchTarget | null
  /** null은 `알아서 고르기`다 — `auto`일 때만 온다 */
  onPick: (repoId: string | null) => void
  /** 접근성 이름 — 한 화면에 줄마다 하나씩 선다 */
  label: string
  /** `알아서 고르기`를 고를 수 있는가 — 입력칸만 그렇다 */
  auto: boolean
  /** 먼저 보일 후보 (제안의 것) */
  first?: readonly TaskCandidate[]
  /** 고르지 않았을 때의 글 */
  emptyText: string
  disabled?: boolean
}) {
  const picker = usePickerPopover()
  const { open, query, rowId, close } = picker
  // 풍선이 제 단추에 붙는다 — 한 화면에 여럿이라 이름이 서로 달라야 한다
  const anchor = `--repo-pick-${useId().replace(/[^a-zA-Z0-9]/g, '')}`

  const found = pickRows(repos, query, first.map((c) => c.repoId))
  const rows: (DispatchTarget | null)[] = auto && query.trim() === '' ? [null, ...found] : found
  const activeIndex = picker.activeIndex(rows.length, query.trim() === '' ? Math.max(0, rows.findIndex((r) => (r?.repoId ?? null) === (value?.repoId ?? null))) : 0)
  useRowInView(open, rowId(activeIndex))

  function pick(row: DispatchTarget | null) {
    close(true)
    onPick(row?.repoId ?? null)
  }

  const state = value ? 'repo-pick repo-pick-on' : auto ? 'repo-pick' : 'repo-pick repo-pick-ask'
  return (
    <>
      <button
        ref={picker.trigger}
        type="button"
        className={state}
        style={{ anchorName: anchor } as CSSProperties}
        aria-label={`${label}, ${value ? targetLabel(value) : emptyText}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={picker.toggle}
        onKeyDown={picker.onEscape}
      >
        <span>{value ? targetLabel(value) : emptyText}</span>
        <IconChevronDown width="12" height="12" />
      </button>
      {open && (
        <div
          ref={picker.box} popover="manual" role="dialog" aria-label="repo 고르기" className="repo-picker"
          style={{ positionAnchor: anchor } as CSSProperties} onKeyDown={picker.onEscape}
        >
          <div className="ws-picker-search">
            <IconSearch width="13" height="13" />
            <input
              ref={picker.search}
              role="combobox"
              aria-label="repo 찾기"
              aria-expanded="true"
              aria-controls={picker.listId}
              aria-activedescendant={rows.length > 0 ? rowId(activeIndex) : undefined}
              placeholder="repo 찾기"
              value={query}
              onChange={(e) => picker.setQuery(e.target.value)}
              onKeyDown={(e) => picker.onSearchKeyDown(e, rows.length, activeIndex, (index) => pick(rows[index]!))}
            />
          </div>
          <ul id={picker.listId} role="listbox" aria-label="repo 목록" className="ws-picker-list">
            {rows.map((row, index) => {
              const selected = (row?.repoId ?? null) === (value?.repoId ?? null)
              return (
                <li
                  key={row?.repoId ?? 'auto'}
                  id={rowId(index)}
                  role="option"
                  aria-label={row ? targetLabel(row) : emptyText}
                  aria-selected={selected}
                  title={first.find((c) => c.repoId === row?.repoId)?.reason}
                  className={index === activeIndex ? 'ws-picker-row ws-picker-row-active' : 'ws-picker-row'}
                  onPointerMove={() => { if (index !== activeIndex) picker.setActive(index) }}
                  onClick={() => pick(row)}
                >
                  <span className="ws-picker-name">{row?.name ?? emptyText}</span>
                  {row && <span className="repo-picker-ws">{row.workspaceName}</span>}
                  {selected && row && <IconCheck width="13" height="13" />}
                </li>
              )
            })}
          </ul>
          {rows.length === 0 && <p className="ws-picker-note" role="status">찾는 repo가 없습니다</p>}
        </div>
      )}
    </>
  )
}
