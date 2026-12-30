import { ConfirmButton } from '../ConfirmButton'
import { ModelField } from '../ModelField'
import { AGENT_KINDS, AGENT_LABELS } from '../../agents'
import { EFFORT_OPTIONS, effortFieldOf } from '../../effort'
import { PERMISSION_LABELS } from '../../permission'
import { raisesDelegationToFull } from '../../delegationPhase'
import type { DelegationModelDraft, ModelSettingKind } from '../../hooks/useDelegationSettings'
import type { AgentKind, DelegationPermission, DelegationPolicy, DelegationPolicyInput } from '@shared/models'

const MODEL_WORDS: Record<ModelSettingKind, { title: string; name: string; hint: string; clearing: string }> = {
  delegation: {
    title: '맡긴 이슈 — 자동 모델',
    name: '자동',
    hint: '맡긴 이슈를 앱이 꺼내 돌릴 때 쓰는 모델입니다. 사람이 보내는 대화에는 쓰이지 않습니다. 정하지 않으면 맡긴 이슈는 기다리기만 하고 자동으로 돌지 않습니다.',
    clearing: '모델을 비우고 저장하면 맡긴 이슈가 더는 자동으로 돌지 않습니다.'
  },
  home: {
    title: '홈 대화 모델',
    name: '홈',
    hint: '홈에서 할 일을 적거나 물을 때 답하는 모델입니다. 정하지 않으면 맡긴 이슈의 자동 모델을 쓰고, 그것도 없으면 CLI의 기본 모델을 씁니다.',
    clearing: '모델을 비우고 저장하면 맡긴 이슈의 자동 모델을 따릅니다.'
  }
}

/**
 * 설정 앱 탭의 `맡긴 이슈 — 자동 모델`(`docs/sdlc/delegated-issues/` spec FR-32)과 `홈 대화 모델`(home-dispatch FR-9). **state가 없다** —
 * 초안은 `SettingsPanel`이 `useModelSetting`으로 쥔다(탭을 옮겨도 남는다).
 *
 * 모델은 자유 입력이다(agent-setup FR-8과 같은 규칙) — 사내 모델의 이름이 어떤 목록에도 없을 수 있다.
 */
export function ModelSettingSection({ kind, loaded, hasSaved, draft, dirty, busy, error, probed, onEdit, onSave }: {
  kind: ModelSettingKind
  loaded: boolean
  /** 저장된 모델이 있는가 — 있을 때만 비우면 어떻게 되는지 말한다 */
  hasSaved: boolean
  draft: DelegationModelDraft
  dirty: boolean
  busy: boolean
  error: string | null
  /** `opencode models`가 준 목록 — 있으면 제안으로 붙는다 */
  probed: readonly string[] | undefined
  onEdit: (patch: Partial<DelegationModelDraft>) => void
  onSave: () => void
}) {
  const clearing = hasSaved && draft.model.trim() === ''
  const words = MODEL_WORDS[kind]
  return (
    <>
      <h3>{words.title}</h3>
      {error && <div role="alert" className="form-error">{error}</div>}
      <p className="settings-hint">{words.hint}</p>
      {loaded && (
        <>
          <label className="settings-field">
            {words.name} agent
            <select
              aria-label={`${words.name} agent`}
              value={draft.agentKind}
              // agent를 바꾸면 effort·variant는 비운다 — 두 CLI의 값이 서로 뜻이 없다
              onChange={(e) => onEdit({ agentKind: e.target.value as AgentKind, effort: '' })}
            >
              {AGENT_KINDS.map((kind) => <option key={kind} value={kind}>{AGENT_LABELS[kind]}</option>)}
            </select>
          </label>
          <ModelField
            agentKind={draft.agentKind}
            label={`${words.name} 모델`}
            value={draft.model}
            onChange={(model) => onEdit({ model })}
            probed={draft.agentKind === 'opencode' ? probed : undefined}
          />
          {draft.agentKind === 'claude-code' ? (
            <label className="settings-field">
              {words.name} effort
              <select aria-label={`${words.name} effort`} value={draft.effort} onChange={(e) => onEdit({ effort: e.target.value })}>
                {draft.effort && !EFFORT_OPTIONS.some((o) => o.value === draft.effort) && (
                  <option value={draft.effort}>{draft.effort} (표에 없는 값)</option>
                )}
                {EFFORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
          ) : (
            <label className="settings-field">
              {words.name} variant
              <input
                aria-label={`${words.name} variant`}
                value={draft.effort}
                placeholder={effortFieldOf('opencode').hint}
                onChange={(e) => onEdit({ effort: e.target.value })}
              />
            </label>
          )}
          {clearing && <p className="settings-warning">{words.clearing}</p>}
          <button type="button" disabled={busy || !dirty} onClick={onSave}>{words.name} 모델 저장</button>
        </>
      )}
    </>
  )
}

const DELEGATION_PERMISSIONS: readonly DelegationPermission[] = ['edit', 'full']

/**
 * 설정 실행 탭의 `맡긴 이슈 — 이 workspace` (spec FR-33). 켜고 끄는 것과 권한 — 읽기 전용은 없다(맡긴 일은 파일을 고쳐야 한다).
 * 전체 허용으로 **올릴 때만** 경고하고 두 번 누르게 한다.
 */
export function DelegationPolicySection({ workspaceId, policy, draft, dirty, busy, error, queueLimit, onEdit, onSave }: {
  workspaceId: string
  /** 아직 못 읽었으면 null — 칸을 열지 않는다(빈 칸에 저장을 누르게 두지 않는다) */
  policy: DelegationPolicy | null
  draft: DelegationPolicyInput | null
  dirty: boolean
  busy: boolean
  error: string | null
  /** 동시 실행 상한 — 1이면 자동으로 돌지 않는다고 말한다. 아직 모르면 null */
  queueLimit: number | null
  onEdit: (patch: Partial<DelegationPolicyInput>) => void
  onSave: () => void
}) {
  const raising = policy !== null && draft !== null && raisesDelegationToFull(policy, draft)
  return (
    <>
      <h3>맡긴 이슈 — 이 workspace</h3>
      {error && <div role="alert" className="form-error">{error}</div>}
      <p className="settings-hint">
        켜 두면 이 workspace에서 맡긴 이슈를 앱이 차례로 꺼내, 이슈마다 따로 만든 worktree에서 돌립니다.
        사람이 쓸 실행 슬롯 하나는 늘 남깁니다.
      </p>
      {policy !== null && draft !== null && (
        <>
          {policy.disabledReason === 'failures' && !draft.enabled && (
            <p className="settings-warning">연속으로 실패해 자동 꺼내기가 꺼졌습니다. 까닭을 고친 뒤 다시 켜세요.</p>
          )}
          {queueLimit === 1 && (
            <p className="settings-warning">동시 실행 상한이 1이라 자동으로 돌지 않습니다. 앱 탭에서 2 이상으로 올리세요.</p>
          )}
          <label className="settings-check">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => onEdit({ enabled: e.target.checked })}
            />
            맡긴 이슈 자동으로 꺼내기
          </label>
          <label className="settings-field">
            맡긴 이슈 권한
            <select
              aria-label="맡긴 이슈 권한"
              value={draft.permission}
              onChange={(e) => onEdit({ permission: e.target.value as DelegationPermission })}
            >
              {DELEGATION_PERMISSIONS.map((value) => <option key={value} value={value}>{PERMISSION_LABELS[value]}</option>)}
            </select>
          </label>
          {draft.permission === 'full' && (
            <p className="settings-warning">
              worktree는 파일만 가릅니다. 셸 명령은 폴더 밖에도 닿습니다 — 전체 허용에서는 사람이 보지 않는 동안 그 명령이 돕니다.
            </p>
          )}
          {raising && !busy ? (
            <ConfirmButton
              key={workspaceId}
              label="맡긴 이슈 설정 저장"
              confirmLabel="전체 허용으로 맡깁니다 — 한 번 더"
              onConfirm={onSave}
            />
          ) : (
            <button type="button" disabled={busy || !dirty} onClick={onSave}>맡긴 이슈 설정 저장</button>
          )}
        </>
      )}
    </>
  )
}
