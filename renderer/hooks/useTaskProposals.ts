import { useCallback, useEffect, useRef, useState } from 'react'
import { useClient } from '../client/ClientProvider'
import { handInput, type RowEdit, type TaskRow } from '../home/taskRows'
import { useItemChanged } from './useItemChanged'
import type { TaskProposal } from '@shared/models'

/**
 * 보는 홈 대화의 할 일 제안과, 사람이 줄에서 고친 것 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-16~19). 고친 것은 줄이 아니라 여기서
 * 쥔다 — 대화록의 턴은 `자세히`를 누를 때마다 몸통을 갈아끼워 줄이 다시 마운트된다.
 */
export function useTaskProposals(homeWorkspaceId: string, conversationId: string | null) {
  const client = useClient()
  const [loaded, setLoaded] = useState<{ conversationId: string; proposals: TaskProposal[] } | null>(null)
  const [edits, setEdits] = useState<Record<string, RowEdit>>({})
  const [failures, setFailures] = useState<Record<string, string | null>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const latest = useRef(conversationId)
  latest.current = conversationId
  const refresh = useCallback(async () => {
    if (conversationId === null) return
    try {
      const proposals = await client.proposals.tasks(conversationId)
      // 대화를 바꾼 뒤에 온 옛 응답이 새 대화의 줄을 덮지 않는다
      if (latest.current !== conversationId) return
      setLoaded({ conversationId, proposals })
      setError(null)
    } catch (err) {
      if (latest.current === conversationId) setError(err instanceof Error ? err.message : String(err))
    }
  }, [client, conversationId])

  useEffect(() => { void refresh() }, [refresh])
  useItemChanged(homeWorkspaceId, 'proposal', refresh)

  async function act(rows: readonly TaskRow[], run: (row: TaskRow) => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    // 하나가 거부돼도 나머지는 간다 (FR-19)
    for (const row of rows) {
      let failure: string | null = null
      try {
        await run(row)
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err)
      }
      setFailures((prev) => ({ ...prev, [row.proposal.id]: failure }))
    }
    await refresh()
    setBusy(false)
  }

  return {
    // 대화를 바꾼 직후, 새 응답이 오기 전에는 비어 있다
    proposals: loaded !== null && loaded.conversationId === conversationId ? loaded.proposals : [],
    edits,
    edit: (id: string, patch: RowEdit) => {
      setEdits((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))
      // 고친 줄에 옛 까닭이 남지 않는다
      setFailures((prev) => ({ ...prev, [id]: null }))
    },
    failures, busy, error,
    /** 줄마다 하나씩 차례로 맡긴다. `delegate`가 거짓이면 이슈로만 만든다 */
    hand: (rows: readonly TaskRow[], delegate: boolean) => act(rows, async (row) => {
      const input = handInput(row, delegate)
      if (input) await client.proposals.acceptTask(row.proposal.id, input)
    }),
    decline: (row: TaskRow) => act([row], () => client.proposals.decline(row.proposal.id))
  }
}

export type TaskDesk = ReturnType<typeof useTaskProposals>
