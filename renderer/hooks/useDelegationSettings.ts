import { useCallback, useEffect, useState } from 'react'
import { useClient } from '../client/ClientProvider'
import type { AgentKind, DelegationModel, DelegationPolicy, DelegationPolicyInput } from '@shared/models'

/** 어느 모델 절인가 — 맡긴 이슈의 자동 모델과 홈 대화의 모델이 같은 모양이다 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-9) */
export type ModelSettingKind = 'delegation' | 'home'

/** 모델 절의 초안 — 빈 모델은 "정하지 않는다"이다. 맡긴 이슈면 자동으로 돌지 않고, 홈 대화면 자동 모델을 따른다 */
export interface DelegationModelDraft {
  agentKind: AgentKind
  model: string
  effort: string
}

const draftOf = (saved: DelegationModel | null): DelegationModelDraft => ({
  agentKind: saved?.agentKind ?? 'claude-code', model: saved?.model ?? '', effort: saved?.effort ?? ''
})

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * 설정 앱 탭의 `맡긴 이슈 — 자동 모델` (`docs/sdlc/delegated-issues/` spec FR-32)과 `홈 대화 모델`.
 *
 * **`SettingsPanel`이 부른다 — 절 컴포넌트가 아니다.** 탭을 옮기면 절은 언마운트되고, 초안이 거기 있으면 고치던 값이 사라진다
 * (settings-screen FR-11). 훅의 state는 부른 컴포넌트의 것이라 여기 두면 패널이 쥔다.
 */
export function useModelSetting(kind: ModelSettingKind) {
  const client = useClient()
  const [loaded, setLoaded] = useState(false)
  const [saved, setSaved] = useState<DelegationModel | null>(null)
  const [draft, setDraft] = useState<DelegationModelDraft>(draftOf(null))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const load = kind === 'home' ? client.settings.homeModel().then((s) => s.saved) : client.settings.delegationModel()
    load.then((model) => { if (alive) { setSaved(model); setDraft(draftOf(model)); setLoaded(true) } })
      .catch((err: unknown) => { if (alive) setError(messageOf(err)) })
    return () => { alive = false }
  }, [client, kind])

  const edit = useCallback((patch: Partial<DelegationModelDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }))
  }, [])

  const base = draftOf(saved)
  const dirty = draft.agentKind !== base.agentKind || draft.model.trim() !== base.model || draft.effort.trim() !== base.effort

  async function save(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const model = draft.model.trim()
      // 모델을 비우고 저장하면 지운다 — 자동으로 도는 것을 통째로 멈추는 스위치다. core는 빈 모델을 받지 않는다(FR-32).
      const value = model === '' ? null : { agentKind: draft.agentKind, model, effort: draft.effort.trim() || null }
      const next = kind === 'home'
        ? (await client.settings.setHomeModel(value)).saved
        : await client.settings.setDelegationModel(value)
      setSaved(next)
      setDraft(draftOf(next))
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return { loaded, saved, draft, edit, dirty, busy, error, save }
}

/**
 * 설정 실행 탭의 `맡긴 이슈 — 이 workspace` (spec FR-33). 초안은 workspace마다 따로 쥔다 — 설정이 보는 workspace를 바꿔도
 * 다른 workspace에서 고치던 값이 섞이지 않는다.
 */
export function useDelegationPolicySetting(workspaceId: string | null) {
  const client = useClient()
  const [saved, setSaved] = useState<Record<string, DelegationPolicy>>({})
  const [drafts, setDrafts] = useState<Record<string, DelegationPolicyInput>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (workspaceId === null) return
    let alive = true
    setError(null)
    client.delegations.policy(workspaceId)
      .then((policy) => { if (alive) setSaved((prev) => ({ ...prev, [workspaceId]: policy })) })
      .catch((err: unknown) => { if (alive) setError(messageOf(err)) })
    return () => { alive = false }
  }, [client, workspaceId])

  const policy = workspaceId === null ? null : saved[workspaceId] ?? null
  const draft: DelegationPolicyInput | null = policy === null
    ? null
    : { enabled: policy.enabled, permission: policy.permission, ...(workspaceId === null ? {} : drafts[workspaceId]) }
  const dirty = policy !== null && draft !== null && (draft.enabled !== policy.enabled || draft.permission !== policy.permission)

  function edit(patch: Partial<DelegationPolicyInput>) {
    if (workspaceId === null || draft === null) return
    setDrafts((prev) => ({ ...prev, [workspaceId]: { ...draft, ...patch } }))
  }

  async function save(): Promise<void> {
    if (workspaceId === null || draft === null) return
    setBusy(true)
    setError(null)
    try {
      const next = await client.delegations.setPolicy(workspaceId, draft)
      setSaved((prev) => ({ ...prev, [workspaceId]: next }))
      setDrafts((prev) => { const rest = { ...prev }; delete rest[workspaceId]; return rest })
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return { policy, draft, edit, dirty, busy, error, save }
}
