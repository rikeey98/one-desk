import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useClient } from '../client/ClientProvider'
import { AGENT_KINDS, AGENT_LABELS } from '../agents'
import { effortFieldOf } from '../effort'
import { effortLabelOf, effortStopsOf, modelLabelOf, rowsOf, searchRows, type PickerRow } from '../modelPicker'
import { IconAgentClaude, IconAgentOpencode, IconCheck, IconChevronDown, IconSearch } from './icons'
import type { AgentKind, AgentModelChoices } from '@shared/models'

function AgentIcon({ kind }: { kind: AgentKind }) {
  return kind === 'opencode' ? <IconAgentOpencode /> : <IconAgentClaude />
}

/** 목록의 option id — 검색 칸의 `aria-activedescendant`가 가리킨다 */
function rowId(base: string, index: number): string {
  return `${base}-row-${index}`
}

/**
 * agent · 모델 · effort를 한 자리에서 고른다 (docs/sdlc/model-picker/).
 *
 * 입력 카드의 알약 하나가 풍선을 연다 — 위에 검색, 왼쪽에 agent 줄, 가운데에 그 agent의 모델 전부, 아래에 effort다.
 * 예전에는 알약 셋(agent 드롭다운 · 모델 입력칸 · effort 드롭다운)이었고 모델 목록은 값이 들어 있으면 보이지 않았다.
 *
 * - **목록은 열 때 읽는다**(`workspaces.modelChoices`). claude는 프로세스를 한 번 띄우므로 늘 떠 있는 입력 카드가 그릴 때마다
 *   부르지 않는다. 읽는 동안·못 읽었을 때 claude는 별칭 표로 보인다.
 * - **목록에 없는 이름도 쓴다** — 검색 칸에 친 글이 그대로 한 줄이 된다(agent-setup FR-8의 원칙).
 * - **agent 줄을 누르면 그 자리에서 agent가 바뀐다.** 모델·effort는 입력부가 그 agent의 workspace 기본값으로 세운다(예전
 *   드롭다운과 같은 규칙). 이어 가는 대화에서는 다른 agent가 잠긴다.
 * - 풍선은 `popover`(최상위 레이어)다 — 입력부의 `overflow: hidden`에 잘리지 않는다. **Esc는 여기서 멈춘다**(안쪽부터 푼다).
 *
 * 규칙(목록·검색·effort 단계)은 `renderer/modelPicker.ts`의 순수 함수다. 여기는 그리기와 키보드뿐이다.
 */
export function ModelPicker({
  workspaceId, cwd, agentKind, model, effort, agentLocked, blockedReasonOf, onSwitchAgent, onPickModel, onEffort
}: {
  workspaceId: string | null
  /** 입력부의 작업 디렉토리 — WSL repo면 WSL 안의 claude가 목록을 준다 */
  cwd: string
  agentKind: AgentKind
  model: string
  effort: string
  /** 이어 가는 대화 — 세션은 특정 CLI의 것이라 다른 agent로 바꿀 수 없다 */
  agentLocked: boolean
  /** 이 작업 디렉토리에서 그 agent를 고를 수 없는 까닭. 고를 수 있으면 null */
  blockedReasonOf: (kind: AgentKind) => string | null
  onSwitchAgent: (kind: AgentKind) => void
  /** 다른 agent의 모델을 고르면(검색) agent도 함께 바뀐다 */
  onPickModel: (kind: AgentKind, value: string) => void
  onEffort: (value: string) => void
}) {
  const client = useClient()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // 강조한 줄. null은 "아직 움직이지 않았다" — 그때는 지금 고른 모델의 줄이다(검색 중이면 첫 줄)
  const [active, setActive] = useState<number | null>(null)
  const [choices, setChoices] = useState<AgentModelChoices | null>(null)
  /** 지금 쥔 목록이 어느 (workspace, 작업 디렉토리)의 것인가 — 달라지면 다시 읽는다 */
  const loadedKey = useRef<string | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const baseId = useId()
  const listId = `${baseId}-list`

  const lockReason = (kind: AgentKind): string | null => {
    if (kind === agentKind) return null
    if (agentLocked) return '이어 가는 대화는 agent를 바꿀 수 없습니다'
    return blockedReasonOf(kind)
  }
  const pickable = AGENT_KINDS.filter((kind) => lockReason(kind) === null)

  const key = `${workspaceId ?? ''}|${cwd}`
  useEffect(() => {
    if (!open || workspaceId === null || loadedKey.current === key) return
    let alive = true
    let settled = false
    loadedKey.current = key
    setChoices(null)
    client.workspaces.modelChoices(workspaceId, cwd)
      .then((next) => {
        settled = true
        if (alive) setChoices(next)
      })
      .catch((err: unknown) => {
        settled = true
        if (!alive) return
        const error = err instanceof Error ? err.message : String(err)
        setChoices({
          'claude-code': { models: [], cliDefault: null, error },
          opencode: { models: [], cliDefault: null, error }
        })
      })
    return () => {
      // 응답 전에 닫히거나 대상이 바뀌면 그 응답을 버리고 다음에 열 때 다시 묻는다. 이미 받은 목록은 닫아도 쥐고 있다
      if (settled) return
      alive = false
      loadedKey.current = null
    }
  }, [client, open, workspaceId, cwd, key])

  useLayoutEffect(() => {
    if (open) box.current?.togglePopover?.(true)
  }, [open])

  const close = (refocus: boolean): void => {
    setOpen(false)
    setQuery('')
    setActive(null)
    if (refocus) trigger.current?.focus()
  }
  const latestClose = useRef(close)
  latestClose.current = close

  // 바깥을 누르면 닫는다 — 알약 자신은 토글이 맡는다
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

  const mine = choices?.[agentKind] ?? null
  const searching = query.trim() !== ''
  // 규칙은 순수 함수가 정한다 — 수백 줄을 거르는 값싼 일이라 기억해 두지 않는다
  const rows: PickerRow[] = searching ? searchRows(query, choices, pickable, agentKind) : rowsOf(agentKind, mine, model)
  const selectedIndex = searching ? -1 : rows.findIndex((row) => row.kind === agentKind && row.value === model)
  const activeIndex = Math.min(active ?? Math.max(0, selectedIndex), Math.max(0, rows.length - 1))

  const pick = (row: PickerRow): void => {
    onPickModel(row.kind, row.value)
    close(true)
  }

  function onSearchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (rows.length === 0) return
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((activeIndex + step + rows.length) % rows.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const row = rows[activeIndex]
      if (row) pick(row)
    }
  }

  // Esc는 안쪽부터 푼다 — 풍선만 닫고 도크 최대화·열린 항목까지 풀지 않는다
  function onEscape(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== 'Escape' || !open) return
    e.preventDefault()
    e.stopPropagation()
    close(true)
  }

  // 고른 줄이 스크롤 밖이면 보이게 한다(jsdom에는 scrollIntoView가 없다)
  useEffect(() => {
    if (!open) return
    document.getElementById(rowId(baseId, activeIndex))?.scrollIntoView?.({ block: 'nearest' })
  }, [open, baseId, activeIndex])

  const modelLabel = modelLabelOf(agentKind, model, choices)
  const summary = [AGENT_LABELS[agentKind], modelLabel, effort ? `${effortFieldOf(agentKind).label} ${effortLabelOf(effort)}` : null]
    .filter((piece): piece is string => piece !== null)
    .join(' · ')

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="pill model-pill"
        aria-label="모델 고르기"
        aria-description={summary}
        aria-haspopup="dialog"
        aria-expanded={open}
        // 보이는 글자는 표시 이름이라, 넘어가는 값은 여기 적는다 — 테스트와 e2e가 읽는다(상태 점의 `.status-<enum>`과 같은 자리)
        data-agent={agentKind}
        data-model={model}
        data-effort={effort}
        title={summary}
        onClick={() => { if (open) close(false); else setOpen(true) }}
        onKeyDown={onEscape}
      >
        <AgentIcon kind={agentKind} />
        <span className="model-pill-name">{modelLabel}</span>
        {effort && <span className="model-pill-effort">{effortLabelOf(effort)}</span>}
        <IconChevronDown />
      </button>
      {open && (
        <div ref={box} popover="manual" role="dialog" aria-label="agent와 모델" className="model-picker" onKeyDown={onEscape}>
          <div className="model-picker-search">
            <IconSearch />
            <input
              ref={search}
              role="combobox"
              aria-label="모델 검색"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={rows.length > 0 ? rowId(baseId, activeIndex) : undefined}
              placeholder="모든 모델 및 agent 검색…"
              autoFocus
              value={query}
              onChange={(e) => { setQuery(e.target.value); setActive(null) }}
              onKeyDown={onSearchKeyDown}
            />
          </div>
          <div className="model-picker-body">
            <div role="tablist" aria-label="agent 고르기" aria-orientation="vertical" className="model-picker-rail">
              {AGENT_KINDS.map((kind) => {
                const reason = lockReason(kind)
                return (
                  <button
                    key={kind}
                    type="button"
                    role="tab"
                    aria-selected={kind === agentKind}
                    aria-label={AGENT_LABELS[kind]}
                    // disabled면 풍선 글(title)이 뜨지 않아 까닭이 보이지 않는다 — 누를 수 있게 두고 누름을 버린다
                    aria-disabled={reason !== null}
                    title={reason ?? AGENT_LABELS[kind]}
                    className="model-picker-agent"
                    onClick={() => {
                      if (reason !== null || kind === agentKind) return
                      setQuery('')
                      setActive(null)
                      onSwitchAgent(kind)
                      search.current?.focus()
                    }}
                  >
                    <AgentIcon kind={kind} />
                  </button>
                )
              })}
            </div>
            <div className="model-picker-main">
              <ul role="listbox" id={listId} aria-label="모델 목록" className="model-picker-list">
                {rows.map((row, index) => {
                  const selected = row.kind === agentKind && row.value === model
                  return (
                    <li
                      key={`${row.kind}:${row.custom ? 'custom:' : ''}${row.value}`}
                      id={rowId(baseId, index)}
                      role="option"
                      aria-selected={selected}
                      className={index === activeIndex ? 'model-picker-row model-picker-row-active' : 'model-picker-row'}
                      onPointerMove={() => { if (index !== activeIndex) setActive(index) }}
                      onClick={() => pick(row)}
                    >
                      {searching && <AgentIcon kind={row.kind} />}
                      <span className="model-picker-row-text">
                        <span className="model-picker-row-name">{row.label}</span>
                        {row.description && <span className="model-picker-row-desc">{row.description}</span>}
                      </span>
                      {selected && <IconCheck />}
                    </li>
                  )
                })}
              </ul>
              {choices === null && workspaceId !== null && <div className="model-picker-note" role="status">목록을 불러오는 중…</div>}
              {!searching && mine?.error && <div className="model-picker-note">{mine.error}</div>}
            </div>
          </div>
          <EffortBar agentKind={agentKind} stops={effortStopsOf(mine, model, effort)} effort={effort} onEffort={onEffort} />
        </div>
      )}
    </>
  )
}

/**
 * 풍선 아래의 effort (FR-7). claude는 **고른 모델이 받는 단계**를 점으로 늘어놓고(맨 앞이 기본값), OpenCode의 variant는
 * provider마다 값이 달라 자유 입력이다(agent-setup FR-13 그대로).
 */
function EffortBar({ agentKind, stops, effort, onEffort }: {
  agentKind: AgentKind
  stops: string[]
  effort: string
  onEffort: (value: string) => void
}) {
  if (agentKind === 'opencode') {
    return (
      <label className="model-picker-effort">
        <span className="model-picker-effort-name">variant</span>
        <input
          className="model-picker-variant"
          aria-label="variant"
          value={effort}
          placeholder="기본값 (provider마다 값이 다릅니다)"
          onChange={(e) => onEffort(e.target.value)}
        />
      </label>
    )
  }

  const at = Math.max(0, stops.indexOf(effort))
  const move = (e: KeyboardEvent<HTMLDivElement>): void => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
    if (step === 0) return
    e.preventDefault()
    const next = stops[Math.min(stops.length - 1, Math.max(0, at + step))]
    if (next !== undefined && next !== effort) onEffort(next)
  }

  return (
    <div className="model-picker-effort">
      <span className="model-picker-effort-name">{effortLabelOf(effort)}</span>
      {stops.length === 1 ? (
        <span className="model-picker-note">이 모델은 effort를 받지 않습니다</span>
      ) : (
        <div role="radiogroup" aria-label="effort" className="effort-track" onKeyDown={move}>
          {stops.map((stop, index) => (
            <button
              key={stop}
              type="button"
              role="radio"
              aria-checked={stop === effort}
              aria-label={effortLabelOf(stop)}
              title={effortLabelOf(stop)}
              tabIndex={index === at ? 0 : -1}
              className={
                at > 0 && index < at ? 'effort-stop effort-stop-before'
                  : at > 0 && index === at ? 'effort-stop effort-stop-at'
                    : 'effort-stop'
              }
              onClick={() => onEffort(stop)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
