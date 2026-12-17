import type { EditFileDetail, RunEventInit, ToolDetail } from '@shared/events'
import type { RunStatus } from '@shared/models'
import type { OpencodeDialect } from '../types'
import {
  BEFORE_MAX_CHARS, emptyUsage, reasoningText, stripNeedsAnswer, summarize, toolResultText
} from '../adapters/common'
import {
  opencodeDeniedNotice, opencodeInputPath, opencodeToolDetail, opencodeToolEffect
} from '../adapters/opencode.detail'

/**
 * ACP의 `session/update`를 one-desk의 `RunEvent`로 옮긴다 (`docs/sdlc/agent-sessions/` spec FR-20, plan 4단계).
 * **화면과 로그의 모양은 `opencode run`을 읽던 때와 같다** — 도구 이름·경로·detail·답이 같은 필드에 선다.
 *
 * 순수하다: 줄을 받아 이벤트를 돌려줄 뿐 프로세스도 시계(주입한다)도 모른다. 턴 하나에 하나를 만든다.
 *
 * `run`과 달리 ACP는 **조각**을 보낸다. 글과 생각은 같은 메시지의 조각을 이어 붙여 다음 종류가 오거나 턴이 끝날 때 하나로
 * 낸다(`run`의 part 하나와 같은 굵기). 도구는 `tool_call`(이름) → `in_progress`(입력) → `completed`/`failed`(결과) 세 줄이
 * `tool_use`·`tool_result` 두 이벤트가 된다.
 */

export interface AcpTranslatorOptions {
  runId: string
  /** 편집의 `oldText`가 무엇인지가 갈린다 — 2.x는 파일 전체, 1.x는 바꾼 글자뿐이다 (spec §0-4) */
  dialect: OpencodeDialect
  /**
   * 이 턴이 시작하기 전까지의 세션 누적 비용. `usage_update`의 `cost`는 세션의 누적이라 턴의 몫은 차다. 새 세션의 첫 턴은 0이다.
   * **모르면 null이고 그 턴의 비용도 모른다(null)** — 이어받은 세션의 첫 턴이 그렇다. 처음 본 값을 기준으로 삼으면 그 값이 이미
   * 이 턴의 몫을 품고 있어 0이 되고, 0은 "안 썼다"는 거짓말이다.
   */
  costBefore: number | null
  now?: () => number
}

export interface AcpTranslator {
  /**
   * 턴의 시작 — 세션 id를 알린다(도는 중에 저장해야 앱이 꺼져도 이을 수 있다). `model`은 세션이 지금 쓰는 모델이다
   * (`configOptions`의 `model.currentValue` — docs/sdlc/model-picker/ FR-14): 있으면 사용량 이벤트로 함께 알려, 모델을 비우고
   * 보낸 턴도 무엇으로 도는지 화면이 안다. 예전 `run` 방식에서는 알 길이 없던 값이다.
   */
  begin(sessionId: string, model?: string | null): RunEventInit[]
  /** `session/update`의 `update` 하나 */
  update(update: unknown): RunEventInit[]
  /**
   * agent가 이 도구의 권한을 물었고 우리가 거부했다 (FR-15). 그 도구가 실패로 끝나는 자리에 — 끝나지 않으면 턴의 끝에 — 공지가
   * **한 번** 선다. 묻지 않게 띄우므로(FR-12) 올 일이 없어야 한다.
   */
  asked(toolCallId: string): void
  /**
   * `session/prompt`의 응답 — 모으던 것을 내고, 토큰과 결과를 낸다. `interrupted`는 우리가 멈추라고 했는가다: 시키지 않은
   * `cancelled`는 멈춘 것이 아니라 실패다 (FR-4).
   */
  finish(response: unknown, turn: { sessionId: string; interrupted: boolean }): RunEventInit[]
  /** 응답 없이 턴이 끝났다(오류·죽음) — 모으던 글만 낸다. 결과는 없다 */
  abort(): RunEventInit[]
  /** 마지막으로 본 세션 누적 비용 — 다음 턴의 `costBefore`다 */
  cost(): number | null
}

/** 턴을 끝까지 돌지 못한 `stopReason`의 글. 실패 이유가 된다 */
export function stopReasonMessage(stopReason: string): string {
  return `OpenCode가 턴을 끝까지 돌지 못했습니다 (${stopReason})`
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** `content` 블록 하나의 글. 글이 아니면(이미지 등) null */
function blockText(content: unknown): string | null {
  const block = record(content)
  return block && block['type'] === 'text' && typeof block['text'] === 'string' ? block['text'] : null
}

/** 도구의 `content[]`에서 글만 모은다 — `{type: 'content', content: {type: 'text', text}}` */
function contentText(content: unknown): string | null {
  if (!Array.isArray(content)) return null
  const parts: string[] = []
  for (const item of content) {
    const entry = record(item)
    if (entry?.['type'] !== 'content') continue
    const text = blockText(entry['content'])
    if (text !== null) parts.push(text)
  }
  return parts.length > 0 ? parts.join('\n') : null
}

/** 경로의 끝이 같은가 — diff의 `path`는 절대 경로이고 세부의 `file`은 대개 작업 디렉토리 기준이다 */
function samePathTail(full: string, tail: string): boolean {
  const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const a = norm(full)
  const b = norm(tail)
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`)
}

/**
 * 2.x 편집의 이전 내용을 얹는다 (FR-20). 2.x의 `diff.oldText`는 **파일 전체**다 — 상한을 넘으면 싣지 않는다(잘린 원본은 원본이
 * 아니다). 1.x의 `oldText`는 바꾼 글자뿐이라 부르지 않는다. 새로 만든 파일에는 이전 내용이 없다.
 */
function withBefore(detail: ToolDetail, content: unknown): ToolDetail {
  if (detail.kind !== 'edit' || !Array.isArray(content)) return detail
  const diffs = content.map(record).filter((item): item is Record<string, unknown> =>
    item !== null && item['type'] === 'diff' && typeof item['oldText'] === 'string')
  if (diffs.length === 0) return detail
  const files = detail.files.map((file): EditFileDetail => {
    if (file.operation === 'create') return file
    const diff = diffs.length === 1 && detail.files.length === 1
      ? diffs[0]!
      : diffs.find((d) => typeof d['path'] === 'string' && samePathTail(d['path'], file.path))
    if (!diff) return file
    const oldText = diff['oldText'] as string
    return oldText.length > BEFORE_MAX_CHARS
      ? { ...file, before: null, beforeMissing: 'too_large' }
      : { ...file, before: oldText, beforeMissing: null }
  })
  return { ...detail, files }
}

interface Chunks {
  kind: 'text' | 'thought'
  messageId: string | null
  text: string
  startedAt: number
  endedAt: number
}

interface Tool {
  name: string
  /** `tool_use`를 냈는가 */
  used: boolean
  input: unknown
  startedAt: number | null
  /** 권한을 물어 와 거부했다 */
  asked: boolean
}

export function createAcpTranslator(opts: AcpTranslatorOptions): AcpTranslator {
  const { runId } = opts
  const now = opts.now ?? Date.now
  const tools = new Map<string, Tool>()
  let chunks: Chunks | null = null
  /** 이 턴의 마지막 글 — 답이다 */
  let lastText: { text: string; marked: boolean } | null = null
  const costBefore = opts.costBefore
  let lastCost: number | null = opts.costBefore
  /** 이 턴에 비용을 본 적이 있는가 — 못 봤으면 이 턴의 비용은 모른다(0이 아니다) */
  let sawCost = false

  /** 모으던 조각을 이벤트 하나로 낸다 */
  function flush(): RunEventInit[] {
    const pending = chunks
    chunks = null
    if (!pending) return []
    const origin = pending.messageId ? { messageId: pending.messageId } : {}
    if (pending.kind === 'thought') {
      // 공백뿐인 생각은 내지 않는다 — 펼칠 것 없는 줄이 턴마다 선다 (conversation-events FR-22)
      if (pending.text.trim() === '') return []
      return [{
        type: 'reasoning', runId, at: pending.endedAt,
        ...reasoningText(pending.text), startedAt: pending.startedAt, endedAt: pending.endedAt, ...origin
      }]
    }
    if (pending.text === '') return []
    const { text, marked } = stripNeedsAnswer(pending.text)
    lastText = { text, marked }
    return [{ type: 'text', runId, at: pending.endedAt, text, ...origin }]
  }

  function chunk(kind: Chunks['kind'], update: Record<string, unknown>): RunEventInit[] {
    const text = blockText(update['content'])
    if (text === null) return []
    const messageId = str(update['messageId'])
    const at = now()
    if (chunks && chunks.kind === kind && chunks.messageId === messageId) {
      chunks.text += text
      chunks.endedAt = at
      return []
    }
    const events = flush()
    chunks = { kind, messageId, text, startedAt: at, endedAt: at }
    return events
  }

  function toolUse(id: string, tool: Tool, update: Record<string, unknown>, at: number): RunEventInit {
    const rawInput = update['rawInput']
    // 입력은 `in_progress`에 채워져 온다(`tool_call`의 것은 비었거나 cwd뿐이다)
    if (rawInput !== undefined) tool.input = rawInput
    tool.used = true
    tool.startedAt = at
    const path = opencodeInputPath(tool.input)
    return {
      type: 'tool_use', runId, at, toolUseId: id, name: tool.name,
      effect: opencodeToolEffect(tool.name),
      targetPaths: path === null ? [] : [path],
      input: tool.input
    }
  }

  function toolUpdate(update: Record<string, unknown>, first: boolean): RunEventInit[] {
    const id = str(update['toolCallId'])
    if (id === null) return []
    const at = now()
    let tool = tools.get(id)
    if (!tool) {
      // 이름은 첫 `tool_call`에만 있다 — 2.x는 `name`, 1.x는 그때의 `title`이 도구 이름이다(뒤의 title은 명령·파일 이름으로 바뀐다)
      tool = { name: (first ? str(update['name']) ?? str(update['title']) : null) ?? '', used: false, input: update['rawInput'] ?? {}, startedAt: null, asked: false }
      tools.set(id, tool)
    }
    const status = update['status']
    if (status !== 'in_progress' && status !== 'completed' && status !== 'failed') return []

    // 글·생각 사이에 도구가 끼면 앞의 것을 먼저 낸다 — 순서가 곧 대화록의 순서다
    const events = tool.used ? [] : [...flush(), toolUse(id, tool, update, at)]
    if (status === 'in_progress') return events

    const reported = status === 'failed'
    const rawOutput = record(update['rawOutput']) ?? {}
    const text = contentText(update['content'])
    const output = typeof rawOutput['output'] === 'string' ? rawOutput['output'] : text
    const reportedError = reported ? (typeof rawOutput['error'] === 'string' ? rawOutput['error'] : text) : null
    // `run`이 내던 `part.state`와 같은 모양으로 만들어 세부의 판정(`opencode.detail`)을 그대로 탄다 — 두 벌로 적지 않는다
    const state: Record<string, unknown> = {
      status: reported ? 'error' : 'completed',
      input: tool.input,
      output,
      ...(reported ? { error: reportedError } : {}),
      metadata: rawOutput['metadata'],
      time: { start: tool.startedAt, end: at }
    }
    const failed = reported || executeFailedInside(tool.name, rawOutput)
    // 모델이 본 오류 글
    const errorText = reported ? reportedError : failed ? output : null
    const base = opencodeToolDetail(tool.name, state)
    const detail = base && opts.dialect === 'v2' ? withBefore(base, update['content']) : base
    // 읽기의 원문은 싣지 않는다 — 실패한 읽기의 오류 글은 파일 내용이 아니라 싣는다 (conversation-events §7-A)
    const shown = failed ? errorText : tool.name === 'read' ? null : output
    events.push({
      type: 'tool_result', runId, at, toolUseId: id,
      ok: !failed,
      summary: summarize(failed ? errorText ?? '' : output ?? ''),
      ...toolResultText(shown),
      ...(detail ? { detail } : {})
    })
    // 오류 글로 알아본 거부가 먼저다(문구가 더 정확하다). 글이 달라도 우리가 거부한 물음이면 거부다
    const denied = failed ? opencodeDeniedNotice(tool.name, errorText, id) ?? (tool.asked ? askedNotice(tool, id) : null) : null
    if (denied) events.push({ type: 'notice', runId, at, ...denied })
    tools.delete(id)
    return events
  }

  /**
   * 2.x의 `execute`는 안쪽 도구가 막히거나 코드가 던져도 끝난 것으로 온다 — 세부의 `error`만 참이다 (opencode-v2 FR-20).
   * 우리 MCP 서버는 codemode를 꺼 그 도구로 불리지 않지만 사용자의 다른 MCP 서버는 그럴 수 있다.
   *
   * **이 모양은 ACP에서 재지 않았다.** `run`의 줄에서는 `state.metadata.metadata.error`였고, ACP의 `rawOutput.metadata`는 다른
   * 도구에서 그 안쪽 겹만 온다(2.3.2 셸 실측) — 그래서 두 겹을 다 본다. 틀려도 `execute`에만 걸린다.
   */
  function executeFailedInside(name: string, rawOutput: Record<string, unknown>): boolean {
    if (name !== 'execute') return false
    const outer = record(rawOutput['metadata'])
    return outer?.['error'] === true || record(outer?.['metadata'])?.['error'] === true
  }

  function askedNotice(tool: Tool, id: string): { kind: 'permission_denied'; text: string; toolUseId: string } {
    return { kind: 'permission_denied', text: `권한 때문에 막힘: ${tool.name || '도구'} (묻는 권한은 헤드리스에서 자동으로 거부됩니다)`, toolUseId: id }
  }

  /** 턴의 끝 — 모으던 글, 그리고 거부했는데 끝을 알리지 않은 도구의 공지(2.0.18은 거부하면 프롬프트가 오류로 끝난다) */
  function close(): RunEventInit[] {
    const events = flush()
    const at = now()
    for (const [id, tool] of tools) {
      if (tool.asked) events.push({ type: 'notice', runId, at, ...askedNotice(tool, id) })
    }
    tools.clear()
    return events
  }

  function usageUpdate(update: Record<string, unknown>): RunEventInit[] {
    const cost = num(record(update['cost'])?.['amount'])
    if (cost !== null) {
      lastCost = cost
      sawCost = true
    }
    const used = num(update['used'])
    const size = num(update['size'])
    if (used === null && size === null) return []
    // 점유와 창 크기만이다 — 토큰과 비용은 턴이 끝날 때 한 번 낸다(manager가 더하는 값이라 여기서 내면 겹친다)
    return [{ type: 'usage', runId, at: now(), usage: emptyUsage({ contextTokens: used, contextWindow: size }) }]
  }

  function compaction(update: Record<string, unknown>): RunEventInit[] {
    const info = record(record(update['_meta'])?.['opencode/compaction'])
    // 끝난 것만 알린다 — 시작·실패는 대화록에 남길 것이 없다(실패하면 대화는 그대로다)
    if (info?.['status'] !== 'completed') return []
    const reason = info['reason'] === 'manual' ? '수동' : info['reason'] === 'auto' ? '자동' : null
    return [...flush(), { type: 'notice', runId, at: now(), kind: 'compact', text: reason ? `대화가 압축됨 · ${reason}` : '대화가 압축됨' }]
  }

  return {
    begin(sessionId, model = null) {
      const events: RunEventInit[] = [{ type: 'session', runId, at: now(), sessionId }]
      if (model) events.push({ type: 'usage', runId, at: now(), usage: emptyUsage({ model }) })
      return events
    },

    update(raw) {
      const update = record(raw)
      if (!update) return []
      // 2.x는 하위 세션의 조각을 부모 세션의 이름으로 보낸다(표식은 `_meta`의 `opencode/child-session`). 섞이면 자식의 말이
      // 부모의 답이 된다 — 버린다. 하위 에이전트는 규칙으로 꺼 두므로(FR-7a) 올 일이 없어야 한다
      if (record(update['_meta'])?.['opencode/child-session'] !== undefined) return []
      switch (update['sessionUpdate']) {
        case 'agent_message_chunk': return chunk('text', update)
        case 'agent_thought_chunk': return chunk('thought', update)
        case 'tool_call': return toolUpdate(update, true)
        case 'tool_call_update': return toolUpdate(update, false)
        case 'usage_update': return usageUpdate(update)
        case 'session_info_update': return compaction(update)
        // 사용자 글의 되울림(`user_message_chunk` — 이어받을 때 지난 턴을 다시 보낸다)과 커맨드 목록은 대화록에 없다
        default: return []
      }
    },

    asked(toolCallId) {
      const tool = tools.get(toolCallId)
      if (tool) tool.asked = true
      else tools.set(toolCallId, { name: '', used: false, input: {}, startedAt: null, asked: true })
    },

    finish(raw, { sessionId, interrupted }) {
      const events = close()
      const at = now()
      const response = record(raw) ?? {}
      const usage = record(response['usage'])
      const cost = sawCost && lastCost !== null && costBefore !== null ? Math.max(0, lastCost - costBefore) : null
      if (usage || cost !== null) {
        events.push({
          type: 'usage', runId, at,
          usage: emptyUsage({
            inputTokens: num(usage?.['inputTokens']),
            outputTokens: num(usage?.['outputTokens']),
            cacheReadTokens: num(usage?.['cachedReadTokens']),
            cacheWriteTokens: num(usage?.['cachedWriteTokens']),
            reasoningTokens: num(usage?.['thoughtTokens']),
            costUsd: cost
          })
        })
      }
      const stopReason = typeof response['stopReason'] === 'string' ? response['stopReason'] : ''
      let status: RunStatus
      if (stopReason === 'end_turn') status = 'succeeded'
      else if (stopReason === 'cancelled' && interrupted) status = 'canceled'
      else {
        status = 'failed'
        events.push({ type: 'error', runId, at, message: stopReasonMessage(stopReason || '이유 없음') })
      }
      const answer: { text: string; marked: boolean } | null = lastText
      events.push({
        type: 'result', runId, at, status,
        resultText: answer?.text ?? '',
        sessionId,
        needsAnswer: status === 'succeeded' && (answer?.marked ?? false)
      })
      return events
    },

    abort: () => close(),
    cost: () => lastCost
  }
}
