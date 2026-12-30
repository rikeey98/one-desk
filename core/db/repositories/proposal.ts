import { randomUUID } from 'node:crypto'
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm'
import type { Database } from '../open'
import { issue, issueRepo, proposal, repo } from '../schema'
import { NotFoundError, type ErrorSink } from '../../errors'
import { parseIssuePayload, parseTaskPayload, writeTaskPayload } from '../../proposals/payload'
import type { ConversationIssuePayload, IssueProposal, Proposal, TaskPayload, TaskProposal, TaskResult } from '@shared/models'

type Row = typeof proposal.$inferSelect
type ParsedRow =
  | { row: Row; kind: 'conversation-issue'; payload: ConversationIssuePayload }
  | { row: Row; kind: 'task'; payload: TaskPayload }

export interface CreateIssueProposalInput {
  workspaceId: string
  rootRunId: string
  runId: string
  payload: ConversationIssuePayload
}

export interface CreateTaskProposalInput {
  workspaceId: string
  rootRunId: string
  runId: string
  payload: TaskPayload
}

/** 한 홈 대화에 기다리는 할 일 제안의 상한 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-14) */
export const MAX_PENDING_TASKS = 10

/** 만든 순서 — 한 턴이 한꺼번에 낸 제안은 밀리초가 같을 수 있어 쓴 순서로 가른다 */
const OLDEST_FIRST = [asc(proposal.createdAt), asc(sql`${proposal}.rowid`)]

/** 그 대화의 이슈화 제안이 기다리는가·거절됐는가 — 안내(`shouldProposeIssue`)와 도구가 본다. payload를 읽지 않는다 */
export function proposalStateOf(db: Database, rootRunId: string): { pending: boolean; declined: boolean } {
  const rows = db.select({ status: proposal.status }).from(proposal)
    .where(and(eq(proposal.rootRunId, rootRunId), eq(proposal.kind, 'conversation-issue'))).all()
  return {
    pending: rows.some((r) => r.status === 'pending'),
    declined: rows.some((r) => r.status === 'declined')
  }
}

/**
 * 제안 저장소 (`docs/sdlc/agent-proposals/` spec FR-1~4). 깨진 payload는 일어나면 결함이라 `onError`가 필수다 — 목록에서는 그 행을
 * 빼고 알린다(FR-2).
 */
export function createProposalRepository(db: Database, onError: ErrorSink) {
  /** 종류마다 다른 스키마로 읽는다. 깨진 행은 빼고 알린다 */
  function parse(row: Row): ParsedRow[] {
    if (row.kind === 'task') {
      const payload = parseTaskPayload(row.payload)
      if (payload) return [{ row, kind: 'task', payload }]
    } else {
      const payload = parseIssuePayload(row.payload)
      if (payload) return [{ row, kind: 'conversation-issue', payload }]
    }
    onError('제안 payload를 읽지 못했습니다', new Error(`proposal ${row.id}`))
    return []
  }

  /** 기존 이슈와 후보 repo를 `inArray` 한 번으로 붙인다(N+1 없음, NFR-7) */
  function hydrate(rows: Row[]): Proposal[] {
    const parsed = rows.flatMap(parse)
    const ids = [...new Set(parsed.flatMap((p) => [p.payload.existingIssueId, p.kind === 'task' ? p.payload.result?.issueId : null])
      .filter((id) => typeof id === 'string'))]
    const found = ids.length === 0 ? [] : db
      .select({ id: issue.id, title: issue.title, status: issue.status, workspaceId: issue.workspaceId })
      .from(issue).where(inArray(issue.id, ids)).all()
    const byId = new Map(found.map((i) => [i.id, i]))
    const candidates = [...new Set(parsed.flatMap((p) => (p.kind === 'task' ? p.payload.candidates.map((c) => c.repoId) : [])))]
    const living = new Set(candidates.length === 0 ? [] : db
      .select({ id: repo.id }).from(repo).where(inArray(repo.id, candidates)).all().map((r) => r.id))
    const tags = ids.length === 0 || candidates.length === 0 ? [] : db
      .select().from(issueRepo).where(inArray(issueRepo.issueId, ids)).all()

    return parsed.map((p): Proposal => {
      const { row } = p
      const base = {
        id: row.id, workspaceId: row.workspaceId, rootRunId: row.rootRunId, runId: row.runId,
        status: row.status, createdAt: row.createdAt, decidedAt: row.decidedAt
      }
      const hit = p.payload.existingIssueId ? byId.get(p.payload.existingIssueId) : undefined
      if (p.kind === 'task') {
        const [first] = p.payload.candidates
        const made = p.payload.result ? byId.get(p.payload.result.issueId) : undefined
        return {
          ...base,
          kind: 'task',
          payload: {
            ...p.payload,
            candidates: p.payload.candidates.filter((c) => living.has(c.repoId)),
            confident: p.payload.confident && first !== undefined && living.has(first.repoId)
          },
          existingIssue: hit ? { ...hit, repoIds: tags.filter((t) => t.issueId === hit.id).map((t) => t.repoId) } : null,
          madeIssue: made ? { id: made.id, title: made.title, workspaceId: made.workspaceId } : null
        } satisfies TaskProposal
      }
      return {
        ...base,
        kind: 'conversation-issue',
        payload: p.payload,
        // 같은 workspace의 살아 있는 이슈만
        existingIssue: hit && hit.workspaceId === row.workspaceId ? { id: hit.id, title: hit.title, status: hit.status } : null
      } satisfies IssueProposal
    })
  }

  function get(id: string): Proposal {
    const row = db.select().from(proposal).where(eq(proposal.id, id)).get()
    if (!row) throw new NotFoundError(`제안을 찾을 수 없습니다: ${id}`)
    const [one] = hydrate([row])
    if (!one) throw new Error(`제안 payload를 읽지 못했습니다: ${id}`)
    return one
  }

  return {
    /**
     * 같은 대화에 기다리는 이슈화 제안이 있으면 던지고 첫 것을 둔다 (FR-4, spec §8의 4 — 사람이 고치던 배너를 갈아끼우지 않는다). 부분
     * 유니크 인덱스도 같은 것을 막지만 그 오류는 agent에게 이유를 말하지 못한다.
     */
    createIssueProposal(input: CreateIssueProposalInput): Proposal {
      const id = randomUUID()
      const now = Date.now()
      db.transaction((tx) => {
        const waiting = tx.select({ id: proposal.id }).from(proposal)
          .where(and(
            eq(proposal.rootRunId, input.rootRunId),
            eq(proposal.kind, 'conversation-issue'),
            eq(proposal.status, 'pending')
          )).get()
        if (waiting) throw new Error('이 대화에는 이미 기다리는 이슈 제안이 있습니다 — 사람이 답할 때까지 다시 제안하지 마세요')
        tx.insert(proposal).values({
          id, workspaceId: input.workspaceId, rootRunId: input.rootRunId, runId: input.runId,
          kind: 'conversation-issue', payload: JSON.stringify(input.payload), status: 'pending', createdAt: now
        }).run()
      })
      return get(id)
    },

    /**
     * 할 일 제안 (home-dispatch FR-14). 이슈화 제안과 달리 한 대화에 여럿이고 열까지다 — 넘으면 던진다. repo와 이슈가 정말 있는지는
     * 도구가 이미 봤다.
     */
    createTaskProposal(input: CreateTaskProposalInput): Proposal {
      const id = randomUUID()
      db.transaction((tx) => {
        const waiting = tx.select({ n: count() }).from(proposal)
          .where(and(eq(proposal.rootRunId, input.rootRunId), eq(proposal.kind, 'task'), eq(proposal.status, 'pending'))).get()
        if ((waiting?.n ?? 0) >= MAX_PENDING_TASKS) {
          throw new Error(`이 대화에 기다리는 제안이 이미 ${MAX_PENDING_TASKS}개 있습니다 — 사람이 답할 때까지 더 제안하지 마세요`)
        }
        tx.insert(proposal).values({
          id, workspaceId: input.workspaceId, rootRunId: input.rootRunId, runId: input.runId,
          kind: 'task', payload: writeTaskPayload(input.payload), status: 'pending', createdAt: Date.now()
        }).run()
      })
      return get(id)
    },

    /** 그 대화의 할 일 제안 전부(받은 것·그만둔 것까지), 만든 순서 */
    tasksOf(rootRunId: string): TaskProposal[] {
      return hydrate(db.select().from(proposal)
        .where(and(eq(proposal.rootRunId, rootRunId), eq(proposal.kind, 'task')))
        .orderBy(...OLDEST_FIRST).all()).filter((p) => p.kind === 'task')
    },

    /** 할 일 제안을 받는다 — 어느 이슈가 됐는지를 같이 적는다 */
    acceptTask(id: string, result: TaskResult): Proposal {
      const current = get(id)
      if (current.kind !== 'task') throw new Error('할 일 제안이 아닙니다')
      if (current.status !== 'pending') throw new Error('이미 처리된 제안입니다')
      // 저장된 글 그대로에 더한다 — 읽을 때 빼 둔 지워진 후보까지 지우지 않는다
      const row = db.select({ payload: proposal.payload }).from(proposal).where(eq(proposal.id, id)).get()!
      db.update(proposal)
        .set({ status: 'accepted', decidedAt: Date.now(), payload: writeTaskPayload({ ...parseTaskPayload(row.payload)!, result }) })
        .where(eq(proposal.id, id)).run()
      return get(id)
    },

    get,

    /** 그 workspace의 기다리는 제안, 오래된 순 (FR-20) */
    pendingIn(workspaceId: string): Proposal[] {
      return hydrate(db.select().from(proposal)
        .where(and(eq(proposal.workspaceId, workspaceId), eq(proposal.status, 'pending')))
        .orderBy(...OLDEST_FIRST).all())
    },

    stateOf: (rootRunId: string) => proposalStateOf(db, rootRunId),

    /** 받거나 거절한다. `pending`이 아니면 던진다 — 두 번 눌러 둘째가 이슈를 하나 더 만들지 않게 (FR-17·19) */
    decide(id: string, status: 'accepted' | 'declined'): Proposal {
      const current = get(id)
      if (current.status !== 'pending') throw new Error('이미 처리된 제안입니다')
      db.update(proposal).set({ status, decidedAt: Date.now() }).where(eq(proposal.id, id)).run()
      return get(id)
    }
  }
}

export type ProposalRepository = ReturnType<typeof createProposalRepository>
