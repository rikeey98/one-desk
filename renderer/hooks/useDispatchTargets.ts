import { useCallback, useEffect, useRef, useState } from 'react'
import { useClient } from '../client/ClientProvider'
import { useItemChanged } from './useItemChanged'
import type { DispatchTargets } from '@shared/models'

/**
 * 맡길 수 있는 곳 전부와, 고른 repo마다 git이 답한 까닭 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-18, plan §0의 11). git은 프로세스를
 * 띄우므로 목록 전체가 아니라 `ask`한 repo만 묻는다. 묻는 동안에는 까닭이 없는 것으로 치고, core가 맡길 때 다시 본다.
 */
export function useDispatchTargets() {
  const client = useClient()
  const [targets, setTargets] = useState<DispatchTargets | null>(null)
  const [reasons, setReasons] = useState<Record<string, string | null>>({})
  const [error, setError] = useState<string | null>(null)
  const asked = useRef(new Set<string>())
  // repo가 바뀔 때마다 는다. `ask`가 새 함수가 되어, 지금 고른 repo를 보는 effect가 다시 묻는다
  const [generation, setGeneration] = useState(0)
  const latest = useRef(generation)
  latest.current = generation

  const refresh = useCallback(async () => {
    try {
      const next = await client.delegations.targets()
      setTargets(next)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [client])

  useEffect(() => { void refresh() }, [refresh])
  useItemChanged(null, 'workspace', refresh)
  useItemChanged(null, 'delegation', refresh)
  // repo의 경로가 바뀌면 까닭도 달라진다. 옛 까닭은 새 답이 올 때까지 둔다 — 지우면 그 사이 맡길 수 있는 줄로 센다
  useItemChanged(null, 'repo', () => { asked.current.clear(); setGeneration((n) => n + 1); return refresh() })

  const ask = useCallback((repoId: string) => {
    if (asked.current.has(repoId)) return
    asked.current.add(repoId)
    client.delegations.repoReason(repoId)
      .then((reason) => {
        if (latest.current !== generation) return
        setReasons((prev) => ({ ...prev, [repoId]: reason }))
        // 막힌 까닭은 앱 밖에서 풀린다(`git init`) — 다시 고르면 다시 묻는다
        if (reason !== null) asked.current.delete(repoId)
      })
      // 못 물었으면 다음에 다시 묻는다. 맡길 때 core가 까닭을 말한다
      .catch(() => { asked.current.delete(repoId) })
  }, [client, generation])

  return { targets, reasons, error, ask, refresh }
}
