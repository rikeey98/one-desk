import { inArray } from 'drizzle-orm'
import type { Database } from '../open'
import { conversationSummary } from '../schema'

export type SummaryRow = typeof conversationSummary.$inferSelect

/** 대화의 AI 요약 — 대화마다 마지막 하나 (`docs/sdlc/inbox-summary/` FR-14) */
export function createSummaryRepository(db: Database) {
  return {
    byRoots(rootRunIds: readonly string[]): Map<string, SummaryRow> {
      if (rootRunIds.length === 0) return new Map()
      const rows = db.select().from(conversationSummary)
        .where(inArray(conversationSummary.rootRunId, [...rootRunIds])).all()
      return new Map(rows.map((r) => [r.rootRunId, r]))
    },

    save(row: SummaryRow): void {
      db.insert(conversationSummary).values(row)
        .onConflictDoUpdate({ target: conversationSummary.rootRunId, set: row }).run()
    }
  }
}

export type SummaryRepository = ReturnType<typeof createSummaryRepository>
