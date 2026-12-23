import { useCallback, useEffect, useMemo, useState } from 'react'
import { useClient } from '../client/ClientProvider'
import { useItemChanged } from './useItemChanged'
import type { DelegationView, EndDelegationResult, WorktreeChanges } from '@shared/models'

/**
 * 맡긴 이슈 (`docs/sdlc/delegated-issues/` spec FR-36·FR-42). `workspaceId`가 null이면 모든 workspace의 것이다(인박스 — 그 화면이
 * 열려 있을 때만 `active`로 켠다).
 *
 * **바뀜 알림 `delegation`에 다시 읽는다** — 맡기기·거두기뿐 아니라 그 대화의 턴이 바뀔 때도 core가 이 알림을 낸다(단계는 턴에서
 * 파생한다). run push는 앱 창에만 가므로 패널 창의 상세는 이 알림으로만 따라간다.
 */
export function useDelegations(workspaceId: string | null, active = true) {
  const client = useClient()
  const [delegations, setDelegations] = useState<DelegationView[]>([])
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const next = await client.delegations.list(workspaceId)
      setDelegations(next)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [client, workspaceId])

  // `active`가 거짓이면 읽지도 듣지도 않는다 — 인박스가 닫혀 있는 동안 App이 모든 workspace의 맡김을 붙들고 있을 까닭이 없다
  useEffect(() => { if (active) void refresh() }, [active, refresh])
  useItemChanged(active ? workspaceId : undefined, 'delegation', refresh)

  /** 이슈 id → 맡김 */
  const byIssue = useMemo(() => new Map(delegations.map((d) => [d.issueId, d])), [delegations])
  return { delegations, byIssue, error, refresh }
}

/** 대화 id → 맡김 — 인박스 카드가 그 대화의 맡김을 찾는다 (FR-42) */
export function delegationsByConversation(delegations: readonly DelegationView[]): Record<string, DelegationView> {
  const out: Record<string, DelegationView> = {}
  for (const d of delegations) if (d.conversationId !== null) out[d.conversationId] = d
  return out
}

/** 닫기·거두기가 커밋 안 한 변경에 걸려 되물어야 하는 상태 */
export interface PendingEnd {
  complete: boolean
  changes: WorktreeChanges
}

export interface DelegationEnder {
  /** 요청이 날아가는 중 — 단추를 잠근다 */
  busy: boolean
  /** 커밋 안 한 변경이 있어 되묻는 중. 사람이 `커밋하고`·`변경 버리고` 가운데 하나를 고른다 */
  pending: PendingEnd | null
  error: string | null
  end(complete: boolean, changes?: 'commit' | 'discard'): Promise<void>
  /** 되묻기를 접는다 */
  cancel(): void
}

/**
 * 닫기(`complete`)와 거두기의 한 흐름 (FR-23·FR-37). 커밋 안 한 변경이 있으면 core가 쓰지 않고 `dirty`를 돌려준다 — 그것을
 * 쥐고 있다가 사람이 고른 쪽으로 다시 부른다. 상세에서는 `맡김 거두기` 단추와 띠가 **같은 것을 쥐어야** 되묻기가 한 자리에 선다.
 */
export function useDelegationEnd(issueId: string, onEnded: (result: Extract<EndDelegationResult, { ok: true }>, complete: boolean) => void): DelegationEnder {
  const client = useClient()
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<PendingEnd | null>(null)
  const [error, setError] = useState<string | null>(null)

  const end = useCallback(async (complete: boolean, changes?: 'commit' | 'discard') => {
    setBusy(true)
    setError(null)
    try {
      const result = await client.delegations.end(issueId, { complete, ...(changes ? { changes } : {}) })
      if (!result.ok) {
        setPending({ complete, changes: result.changes })
        return
      }
      setPending(null)
      onEnded(result, complete)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }, [client, issueId, onEnded])

  const cancel = useCallback(() => { setPending(null) }, [])
  return { busy, pending, error, end, cancel }
}
