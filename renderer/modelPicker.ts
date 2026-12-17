import { AGENT_KINDS } from './agents'
import { EFFORT_OPTIONS } from './effort'
import { CLAUDE_MODEL_SUGGESTIONS } from './models'
import type { AgentKind, AgentModelChoices, ModelChoices, ModelOption } from '@shared/models'

/**
 * 모델 피커의 규칙 (docs/sdlc/model-picker/). 컴포넌트는 그리기만 한다 — 목록·검색·effort 단계가 전부 여기서 나온다.
 */

/** 피커의 한 줄. `value`가 빈 문자열이면 "모델을 정하지 않는다"(CLI의 기본값)이다 */
export interface PickerRow {
  kind: AgentKind
  value: string
  /** 보이는 이름 */
  label: string
  description: string | null
  /** 목록에 없는 이름을 그대로 쓰는 줄 (FR-6) */
  custom: boolean
}

/** 모델을 비웠을 때의 줄 이름. 알약과 목록이 같은 말을 쓴다 */
export const DEFAULT_MODEL_LABEL = '기본 모델'

/** 목록을 아직 못 얻었거나 얻지 못한 agent의 모델 — claude는 별칭 표로 돌아가고 opencode는 빈다 */
function optionsOf(kind: AgentKind, choices: ModelChoices | null): ModelOption[] {
  if (choices && choices.models.length > 0) return choices.models
  if (kind === 'opencode') return []
  return CLAUDE_MODEL_SUGGESTIONS.map((value) => ({ value, label: null, description: null, efforts: null }))
}

function rowOf(kind: AgentKind, option: ModelOption): PickerRow {
  return { kind, value: option.value, label: option.label ?? option.value, description: option.description, custom: false }
}

/**
 * 한 agent의 목록 (FR-4). 맨 위는 늘 기본 모델이고, 지금 값이 목록에 없으면(직접 넣은 이름·설정의 기본값) 그 다음에 선다 —
 * 고른 것이 목록에서 사라져 보이면 안 된다.
 */
export function rowsOf(kind: AgentKind, choices: ModelChoices | null, current: string): PickerRow[] {
  const options = optionsOf(kind, choices)
  const rows: PickerRow[] = [{
    kind, value: '', label: DEFAULT_MODEL_LABEL,
    description: choices?.cliDefault?.description ?? 'CLI가 정한 모델로 돕니다', custom: false
  }]
  if (current !== '' && !options.some((o) => o.value === current)) {
    rows.push({ kind, value: current, label: current, description: '목록에 없는 이름', custom: true })
  }
  return [...rows, ...options.map((o) => rowOf(kind, o))]
}

/**
 * 검색 (FR-5) — 고를 수 있는 모든 agent의 모델을 한 목록으로. 이름과 값 어느 쪽에 걸려도 맞는다. 정확히 같은 값이 없으면
 * 마지막에 "그대로 쓰기" 줄이 선다: 목록이 낡아도 새 모델을 쓸 수 있어야 한다(agent-setup FR-8의 원칙 그대로).
 *
 * `kinds`는 고를 수 있는 agent다(이어 가는 대화면 하나, WSL repo면 OpenCode가 빠진다). 직접 입력 줄은 `current`의 것이다.
 */
export function searchRows(
  query: string, choices: AgentModelChoices | null, kinds: readonly AgentKind[], current: AgentKind
): PickerRow[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return []
  const rows: PickerRow[] = []
  for (const kind of AGENT_KINDS) {
    if (!kinds.includes(kind)) continue
    for (const option of optionsOf(kind, choices?.[kind] ?? null)) {
      const row = rowOf(kind, option)
      if (row.label.toLowerCase().includes(needle) || row.value.toLowerCase().includes(needle)) rows.push(row)
    }
  }
  const typed = query.trim()
  if (!rows.some((row) => row.kind === current && row.value === typed)) {
    rows.push({ kind: current, value: typed, label: typed, description: '이 이름 그대로 쓰기', custom: true })
  }
  return rows
}

/** 알약에 보이는 모델 이름 (FR-1) — 목록이 아는 이름이면 그 표시 이름, 모르면 값 그대로, 비었으면 기본 모델 */
export function modelLabelOf(kind: AgentKind, value: string, choices: AgentModelChoices | null): string {
  if (value === '') return DEFAULT_MODEL_LABEL
  return choices?.[kind].models.find((m) => m.value === value)?.label ?? value
}

/** 표가 아는 claude의 effort 단계 — 첫 항목(빈 값)을 뺀 것 */
const TABLE_EFFORTS = EFFORT_OPTIONS.map((o) => o.value).filter((value) => value !== '')

/**
 * claude의 effort 단계 (FR-7). 맨 앞은 늘 빈 값(기본값 — `--effort`를 붙이지 않는다)이다.
 *
 * 단계는 **고른 모델이 받는 것**이다(`supportedEffortLevels`). 모델을 비웠으면 CLI 기본 모델의 것, 목록이 모르는 모델이면
 * 앱의 표다. effort를 받지 않는 모델이면 기본값 하나뿐이다. 지금 값이 단계에 없으면(설정에 손으로 넣은 것·모델을 바꾼 뒤
 * 남은 것) 끝에 붙인다 — 값이 화면에서 사라지면 무엇이 넘어가는지 모른다.
 */
export function effortStopsOf(choices: ModelChoices | null, model: string, current: string): string[] {
  const known = model === ''
    ? choices?.cliDefault?.efforts
    : choices?.models.find((m) => m.value === model)?.efforts
  const levels = known ?? TABLE_EFFORTS
  const stops = ['', ...levels]
  return current !== '' && !stops.includes(current) ? [...stops, current] : stops
}

/** effort 단계의 화면 이름 — 표(`EFFORT_OPTIONS`)의 것이고, 빈 값은 `기본값`, 표에 없는 값은 값 그대로다 */
export function effortLabelOf(value: string): string {
  if (value === '') return '기본값'
  return EFFORT_OPTIONS.find((o) => o.value === value)?.label ?? value
}
