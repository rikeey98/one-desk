import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import type { Database } from '../open'
import { delegation, delegationPolicy } from '../schema'
import type {
  Delegation, DelegationBlockedKind, DelegationPermission, DelegationPolicy, DelegationPolicyInput
} from '@shared/models'

/** 연속으로 이만큼 실패하면 그 workspace의 자동 꺼내기를 끈다 (`docs/sdlc/delegated-issues/` spec FR-31) */
export const DELEGATION_MAX_FAILURES = 3

/** 단계와 그 단계의 칸을 **한 번에** 쓴다 — 단계만 바뀌고 칸이 남으면 화면이 옛 까닭을 보인다 (spec FR-3) */
export type StagePatch =
  | { stage: 'queued' }
  | { stage: 'preparing' }
  | { stage: 'started'; conversationId: string }
  | { stage: 'blocked'; blockedKind: DelegationBlockedKind; message: string }

const PERMISSIONS: readonly DelegationPermission[] = ['edit', 'full']

/**
 * 맡김과 workspace마다의 정책 (spec FR-1·FR-5·FR-7).
 *
 * 사람이 쓰는 칸(`enabled`·`permission`)과 디스패처가 쓰는 칸(`disabled_reason`·`consecutive_failures`)이 한 행에 있다 —
 * **서로의 칸을 덮지 않는다**: `setPolicy`는 권한을 고치는 저장이 실패 횟수를 지우지 않고, `recordResult`는 권한을 건드리지 않는다.
 * 겹치는 자리는 둘이다 — 꺼져 있던 것을 사람이 켜면 실패 기록을 지우고, 연속 실패가 차면 디스패처가 끈다(정기 실행의
 * `setEnabled`·`disable`과 같은 모양).
 */
export function createDelegationRepository(db: Database) {
  function policyOf(workspaceId: string): DelegationPolicy {
    const row = db.select().from(delegationPolicy).where(eq(delegationPolicy.workspaceId, workspaceId)).get()
    // 행이 없으면 꺼짐 + 편집 허용이다
    if (!row) return { workspaceId, enabled: false, permission: 'edit', disabledReason: null }
    return { workspaceId, enabled: row.enabled, permission: row.permission, disabledReason: row.disabledReason }
  }

  return {
    /** 맡긴다. 한 이슈에 맡김은 하나다 */
    create(input: { workspaceId: string; issueId: string }, now: number): Delegation {
      return db.transaction((tx) => {
        const existing = tx.select({ id: delegation.id }).from(delegation).where(eq(delegation.issueId, input.issueId)).get()
        if (existing) throw new Error('이미 맡긴 이슈입니다')
        const [row] = tx.insert(delegation).values({
          id: randomUUID(), workspaceId: input.workspaceId, issueId: input.issueId, stage: 'queued',
          conversationId: null, worktreeId: null, blockedKind: null, message: null, judgedAt: null,
          createdAt: now, updatedAt: now
        }).returning().all()
        if (!row) throw new Error('맡김을 만들지 못했습니다')
        return row
      })
    },

    get(id: string): Delegation | null {
      return db.select().from(delegation).where(eq(delegation.id, id)).get() ?? null
    },

    ofIssue(issueId: string): Delegation | null {
      return db.select().from(delegation).where(eq(delegation.issueId, issueId)).get() ?? null
    },

    /** 그 대화(뿌리 run id)가 맡김의 대화인가 — 끝난 run의 판정과 인박스 카드가 묻는다 */
    ofConversation(rootRunId: string): Delegation | null {
      return db.select().from(delegation).where(eq(delegation.conversationId, rootRunId)).get() ?? null
    },

    /** 맡긴 순(오래된 것 먼저). `null`이면 모든 workspace */
    list(workspaceId: string | null): Delegation[] {
      const base = db.select().from(delegation)
      const rows = workspaceId === null ? base : base.where(eq(delegation.workspaceId, workspaceId))
      return rows.orderBy(asc(delegation.createdAt)).all()
    },

    setStage(id: string, patch: StagePatch, now: number): Delegation {
      const [row] = db.update(delegation).set({
        stage: patch.stage,
        // `started`의 대화는 그 뒤로 바뀌지 않는다. 다른 단계는 대화가 없다
        conversationId: patch.stage === 'started' ? patch.conversationId : null,
        blockedKind: patch.stage === 'blocked' ? patch.blockedKind : null,
        message: patch.stage === 'blocked' ? patch.message : null,
        updatedAt: now
      }).where(eq(delegation.id, id)).returning().all()
      if (!row) throw new Error(`맡김을 찾을 수 없습니다: ${id}`)
      return row
    },

    setWorktree(id: string, worktreeId: string, now: number): void {
      db.update(delegation).set({ worktreeId, updatedAt: now }).where(eq(delegation.id, id)).run()
    },

    remove(id: string): void {
      db.delete(delegation).where(eq(delegation.id, id)).run()
    },

    /**
     * 첫 턴의 결과를 이 맡김의 몫으로 센 적이 없으면 찍고 참을 돌려준다 (spec FR-31). **한 맡김은 한 번만 센다** — core는 끝난 run의
     * 후속 갱신(확인함·보관)에도 끝난 run으로 부른다. 조건이 UPDATE 안에 있어 두 번 불려도 한 번만 참이다.
     */
    markJudged(id: string, now: number): boolean {
      return db.update(delegation).set({ judgedAt: now })
        .where(and(eq(delegation.id, id), isNull(delegation.judgedAt))).run().changes > 0
    },

    /** 지난 실행이 준비 도중 꺼졌다 — 기다림으로 되돌린다 (spec FR-30). 되돌린 맡김들을 돌려준다 */
    requeuePreparing(now: number): Delegation[] {
      const stuck = db.select().from(delegation).where(eq(delegation.stage, 'preparing')).all()
      if (stuck.length === 0) return []
      db.update(delegation).set({ stage: 'queued', updatedAt: now })
        .where(inArray(delegation.id, stuck.map((d) => d.id))).run()
      return stuck.map((d) => ({ ...d, stage: 'queued' as const, updatedAt: now }))
    },

    policy: policyOf,

    /** 켜진 workspace들 */
    enabledWorkspaceIds(): string[] {
      return db.select({ id: delegationPolicy.workspaceId }).from(delegationPolicy)
        .where(eq(delegationPolicy.enabled, true)).all().map((r) => r.id)
    },

    /** 꺼진 까닭이 연속 실패인 workspace들 — 홈이 "왜 돌지 않나"를 말한다 */
    policies(): DelegationPolicy[] {
      return db.select().from(delegationPolicy).all().map((row) => ({
        workspaceId: row.workspaceId, enabled: row.enabled, permission: row.permission, disabledReason: row.disabledReason
      }))
    },

    /** 사람의 저장. **둘을 전부 받는다**(부분 갱신 없음). 꺼져 있던 것을 켜면 실패 기록을 지운다 */
    setPolicy(workspaceId: string, input: DelegationPolicyInput, now: number): DelegationPolicy {
      if (!PERMISSIONS.includes(input.permission)) throw new Error('맡긴 이슈의 권한은 편집 허용이나 전체 허용이어야 합니다')
      db.transaction((tx) => {
        const current = tx.select().from(delegationPolicy).where(eq(delegationPolicy.workspaceId, workspaceId)).get()
        if (!current) {
          tx.insert(delegationPolicy).values({
            workspaceId, enabled: input.enabled, permission: input.permission,
            disabledReason: null, consecutiveFailures: 0, updatedAt: now
          }).run()
          return
        }
        const turningOn = input.enabled && !current.enabled
        tx.update(delegationPolicy).set({
          enabled: input.enabled,
          permission: input.permission,
          ...(turningOn ? { disabledReason: null, consecutiveFailures: 0 } : {}),
          updatedAt: now
        }).where(eq(delegationPolicy.workspaceId, workspaceId)).run()
      })
      return policyOf(workspaceId)
    },

    /**
     * 디스패처의 기록 — 맡김 하나가 실패로 시작했다 / 성공으로 시작했다. 연속 실패가 차면 **끈다**. 권한은 건드리지 않는다.
     * 정책 행이 없으면(자동 꺼내기를 켠 적이 없다) 아무것도 하지 않는다.
     */
    recordResult(workspaceId: string, result: 'failed' | 'ok', now: number): { disabled: boolean } {
      return db.transaction((tx) => {
        const current = tx.select().from(delegationPolicy).where(eq(delegationPolicy.workspaceId, workspaceId)).get()
        if (!current) return { disabled: false }
        if (result === 'ok') {
          if (current.consecutiveFailures !== 0) {
            tx.update(delegationPolicy).set({ consecutiveFailures: 0, updatedAt: now })
              .where(eq(delegationPolicy.workspaceId, workspaceId)).run()
          }
          return { disabled: false }
        }
        const failures = current.consecutiveFailures + 1
        const disable = current.enabled && failures >= DELEGATION_MAX_FAILURES
        tx.update(delegationPolicy).set({
          consecutiveFailures: failures,
          ...(disable ? { enabled: false, disabledReason: 'failures' as const } : {}),
          updatedAt: now
        }).where(eq(delegationPolicy.workspaceId, workspaceId)).run()
        return { disabled: disable }
      })
    }
  }
}

export type DelegationRepository = ReturnType<typeof createDelegationRepository>
