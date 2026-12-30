import { z } from 'zod'
import { ISSUE_SOURCE, ISSUE_KIND, ISSUE_PRIORITY } from '../issueAxes'
import type { ConversationIssuePayload, TaskPayload } from '@shared/models'

/**
 * `propose_issue`의 입력과 DB의 payload가 **같은 스키마**다 (`docs/sdlc/agent-proposals/` spec FR-2·FR-7) — 따로 두면 도구가 받은
 * 값을 목록 읽기가 버린다. MCP의 `inputSchema`는 이 모양(`shape`)을 그대로 받는다.
 */
export const ISSUE_PROPOSAL_SHAPE = {
  title: z.string().trim().min(1).max(200).regex(/^[^\n]+$/, '제목은 한 줄이어야 합니다')
    .describe('한 줄, 무엇을 해야 하는지가 드러나게'),
  body: z.string().max(4000).default('').describe('한두 줄'),
  repoIds: z.array(z.string()).default([]).describe('관련 repo. 같은 workspace여야 한다'),
  source: ISSUE_SOURCE.nullish().describe('어디서 온 일인가'),
  kind: ISSUE_KIND.nullish().describe('무슨 성격의 일인가'),
  priority: ISSUE_PRIORITY.nullish().describe('얼마나 급한가'),
  existingIssueId: z.string().nullish().describe('같은 일을 하는 열린 이슈의 id. 있으면 새 이슈 대신 그것을 권한다')
}

export const conversationIssuePayload = z.object(ISSUE_PROPOSAL_SHAPE).transform((v): ConversationIssuePayload => ({
  title: v.title,
  body: v.body,
  repoIds: v.repoIds,
  source: v.source ?? null,
  kind: v.kind ?? null,
  priority: v.priority ?? null,
  existingIssueId: v.existingIssueId ?? null
}))

/** `propose_task`의 입력 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-14). DB의 payload와 같은 스키마다 — 위와 같은 이유 */
export const TASK_PROPOSAL_SHAPE = {
  title: z.string().trim().min(1).max(200).regex(/^[^\n]+$/, '제목은 한 줄이어야 합니다')
    .describe('한 줄, 무엇을 해야 하는지가 드러나게'),
  body: z.string().trim().min(1).max(4000)
    .describe('맡은 agent가 이것만 읽고 일할 수 있게. 사람이 말하지 않은 요구사항을 지어내지 말 것'),
  candidates: z.array(z.object({
    repoId: z.string(),
    reason: z.string().trim().max(80).describe('왜 이 repo인가, 한 구절')
  })).min(1).max(3).describe('가장 맞을 것부터'),
  confident: z.boolean().describe('첫 후보에 근거(repo 이름·설명·이슈)가 있으면 true, 짐작이면 false'),
  existingIssueId: z.string().nullish().describe('같은 일을 하는 열린 이슈의 id')
}

export const taskPayload = z.object(TASK_PROPOSAL_SHAPE).transform((v): TaskPayload => ({
  title: v.title,
  body: v.body,
  candidates: v.candidates,
  confident: v.confident,
  existingIssueId: v.existingIssueId ?? null,
  result: null
}))

const TASK_RESULT = z.object({ issueId: z.string(), delegated: z.boolean() }).nullable()

/**
 * 할 일 제안은 `{ task: … }`로 한 겹 싸서 쓴다 (dispatch-plan §0의 9) — 예전 버전의 읽기는 종류를 보지 않고 이슈 스키마로 파싱하는데, 펼쳐
 * 쓰면 `title`·`body`가 맞아 이슈화 제안으로 읽힌다. 싸 두면 예전 버전에서는 읽지 못한 행으로 빠진다.
 */
export function writeTaskPayload(payload: TaskPayload): string {
  return JSON.stringify({ task: payload })
}

export function parseTaskPayload(json: string): TaskPayload | null {
  let raw: unknown
  try { raw = JSON.parse(json) } catch { return null }
  const task = (raw as { task?: unknown } | null)?.task
  const parsed = taskPayload.safeParse(task)
  if (!parsed.success) return null
  const result = TASK_RESULT.safeParse((task as { result?: unknown }).result ?? null)
  return { ...parsed.data, result: result.success ? result.data : null }
}

/** DB의 payload 열. 깨졌거나 스키마에 맞지 않으면 null — 앱이 쓴 값만 들어가므로 일어나면 결함이다(읽는 쪽이 알린다) */
export function parseIssuePayload(json: string): ConversationIssuePayload | null {
  let raw: unknown
  try { raw = JSON.parse(json) } catch { return null }
  const parsed = conversationIssuePayload.safeParse(raw)
  return parsed.success ? parsed.data : null
}
