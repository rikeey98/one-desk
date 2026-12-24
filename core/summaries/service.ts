import type { InboxDigest, Run } from '@shared/models'
import { conversationTitle } from '@shared/conversationTitle'
import type { SummaryRepository } from '../db/repositories/summary'
import type { ErrorSink } from '../errors'
import type { SummaryAsker } from './ask'
import { cleanSummary, isSummarizable, summaryMaterial } from './prompt'
import type { SummaryTarget } from './target'

const CONCURRENCY = 2

export interface SummaryServiceDeps {
  rows: SummaryRepository
  /** 뿌리 id → 턴(오래된 순). 없는 대화는 키가 없다 */
  conversations: (rootRunIds: readonly string[]) => Map<string, Run[]>
  asker: SummaryAsker
  /** 그 대화를 누가 어느 모델로 요약하나 — 띄우는 순간의 설정으로 정한다 (FR-19·21) */
  target: (turn: Pick<Run, 'agentKind' | 'workspaceId'>) => SummaryTarget
  /** 도는 중·끝·실패가 바뀌었다 */
  onChange: () => void
  onError: ErrorSink
}

/** 인박스의 대화 정리 (`docs/sdlc/inbox-summary/`). 요약은 사람이 누를 때만 돈다(FR-7) */
export function createSummaryService(deps: SummaryServiceDeps) {
  /** 저장하지 않는 상태 — 앱을 다시 켜면 `idle`이다(FR-14) */
  const jobs = new Map<string, Exclude<InboxDigest['job'], { state: 'idle' }>>()
  const waiting: string[] = []
  let running = 0
  let stopped = false

  async function summarize(rootRunId: string): Promise<void> {
    const turns = (deps.conversations([rootRunId]).get(rootRunId) ?? []).filter(isSummarizable)
    const last = turns.at(-1)
    if (!last) throw new Error('요약할 턴이 없습니다')
    const answer = await deps.asker.ask({
      target: deps.target(last), workspaceId: last.workspaceId, cwd: last.cwd, material: summaryMaterial(turns)
    })
    if (stopped) return
    const text = cleanSummary(answer)
    if (text === null) throw new Error('빈 요약이 왔습니다')
    // 도는 사이 workspace를 지웠으면 매달 행이 없다
    if (!deps.conversations([rootRunId]).has(rootRunId)) return
    deps.rows.save({ rootRunId, throughRunId: last.id, text, createdAt: Date.now() })
  }

  function pump(): void {
    while (!stopped && running < CONCURRENCY) {
      const id = waiting.shift()
      if (id === undefined) return
      running += 1
      void summarize(id)
        .then(() => { jobs.delete(id) })
        .catch((err: unknown) => {
          deps.onError(`대화 요약 실패 (${id})`, err)
          jobs.set(id, { state: 'failed', error: err instanceof Error ? err.message : String(err) })
        })
        .finally(() => {
          running -= 1
          if (stopped) return
          deps.onChange()
          pump()
        })
    }
  }

  return {
    digests(rootRunIds: readonly string[]): InboxDigest[] {
      const saved = deps.rows.byRoots(rootRunIds)
      return [...deps.conversations(rootRunIds)].map(([conversationId, turns]) => {
        const done = turns.filter(isSummarizable)
        const row = saved.get(conversationId)
        const root = turns.find((t) => t.id === conversationId) ?? turns[0]!
        return {
          conversationId,
          title: conversationTitle(root, turns),
          turns: turns.length,
          summarizable: done.length > 0,
          summary: row
            ? { text: row.text, createdAt: row.createdAt, newerTurns: done.length - 1 - done.findIndex((t) => t.id === row.throughRunId) }
            : null,
          job: jobs.get(conversationId) ?? { state: 'idle' }
        }
      })
    },

    /** 기다리거나 도는 대화는 다시 넣지 않는다. 결과는 `onChange` 뒤의 `digests`가 말한다 */
    request(rootRunIds: readonly string[]): void {
      const known = deps.conversations(rootRunIds)
      let added = false
      for (const id of new Set(rootRunIds)) {
        if (!known.has(id) || jobs.get(id)?.state === 'running') continue
        jobs.set(id, { state: 'running' })
        waiting.push(id)
        added = true
      }
      if (!added) return
      deps.onChange()
      pump()
    },

    stop(): void {
      stopped = true
      waiting.length = 0
      deps.asker.stop()
    }
  }
}
