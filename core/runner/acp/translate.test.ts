import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import type { RunEventInit } from '@shared/events'
import { opencodeAdapter } from '../adapters/opencode'
import { BEFORE_MAX_CHARS } from '../adapters/common'
import type { OpencodeDialect } from '../types'
import { createAcpTranslator, stopReasonMessage, type AcpTranslatorOptions } from './translate'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = resolve(HERE, '../fixtures/opencode-acp')
const RUN_FIXTURES = resolve(HERE, '../fixtures/opencode-v2')

type Message = Record<string, unknown> & { params?: { update?: Record<string, unknown> }; result?: Record<string, unknown> }

function load(name: string): Message[] {
  return readFileSync(resolve(FIXTURES, `${name}.jsonl`), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Message)
}

const dialectOf = (name: string): OpencodeDialect => (name.startsWith('1.') ? 'v1' : 'v2')

/** 픽스처 하나를 받은 순서대로 번역한다. `patch`로 줄을 고쳐 넣을 수 있다 */
function translate(
  name: string,
  extra: Partial<AcpTranslatorOptions> = {},
  patch: (message: Message) => Message = (m) => m
): RunEventInit[] {
  let tick = 1000
  const translator = createAcpTranslator({ runId: 'r-1', dialect: dialectOf(name), costBefore: 0, now: () => tick++, ...extra })
  const events: RunEventInit[] = []
  for (const original of load(name)) {
    const message = patch(original)
    if (message.params?.update) events.push(...translator.update(message.params.update))
    else if (message.result && 'stopReason' in message.result) events.push(...translator.finish(message.result, turnOf(message.result)))
    else if ('error' in message) events.push(...translator.abort())
  }
  return events
}

/** 응답을 받은 턴 — 멈춘 턴의 픽스처는 우리가 `session/cancel`을 보낸 것이다 */
const turnOf = (result: Record<string, unknown>) => ({ sessionId: 'ses-1', interrupted: result['stopReason'] === 'cancelled' })
/** 멈추지 않은 턴의 끝 */
const DONE = { sessionId: 's', interrupted: false }

const of = <T extends RunEventInit['type']>(events: RunEventInit[], type: T) =>
  events.filter((e): e is Extract<RunEventInit, { type: T }> => e.type === type)

/** 조각 하나짜리 update */
const chunk = (kind: 'agent_message_chunk' | 'agent_thought_chunk', text: string, messageId = 'm-1') =>
  ({ sessionUpdate: kind, messageId, content: { type: 'text', text } })

function fresh(extra: Partial<AcpTranslatorOptions> = {}) {
  let tick = 1000
  return createAcpTranslator({ runId: 'r-1', dialect: 'v2', costBefore: 0, now: () => tick++, ...extra })
}

describe('글과 생각 — 조각을 이어 붙인다 (FR-20)', () => {
  it('같은 메시지의 글 조각은 글 하나가 되고, 그것이 답이다', () => {
    const events = translate('1.18.30-after-cancel')
    expect(of(events, 'text').map((e) => e.text)).toEqual(['AFTER'])
    expect(of(events, 'text')[0]).toMatchObject({ runId: 'r-1', messageId: 'msg_27dc58720001hZDKN2cwNisv88' })
    expect(events.at(-1)).toMatchObject({ type: 'result', status: 'succeeded', resultText: 'AFTER', sessionId: 'ses-1', needsAnswer: false })
  })

  it('생각 조각 수십 개가 생각 하나가 된다 — 시작·끝 시각은 첫·마지막 조각이다', () => {
    const chunks = load('1.18.30-shell-cancel').filter((m) => m.params?.update?.['sessionUpdate'] === 'agent_thought_chunk')
    expect(chunks.length).toBeGreaterThan(50)
    const reasoning = of(translate('1.18.30-shell-cancel'), 'reasoning')
    expect(reasoning).toHaveLength(1)
    expect(reasoning[0]!.text.startsWith('**Running the ping command**')).toBe(true)
    // 시계는 줄마다 1씩 간다 — 첫 줄이 첫 생각 조각이다
    expect(reasoning[0]!.startedAt).toBe(1000)
    expect(reasoning[0]!.endedAt).toBe(1000 + chunks.length - 1)
  })

  it('종류가 바뀌면 앞의 것을 낸다 — 순서가 대화록의 순서다', () => {
    const t = fresh()
    expect(t.update(chunk('agent_thought_chunk', '생각 '))).toEqual([])
    expect(t.update(chunk('agent_thought_chunk', '중'))).toEqual([])
    expect(t.update(chunk('agent_message_chunk', '답'))).toMatchObject([{ type: 'reasoning', text: '생각 중' }])
    expect(t.update({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'read', title: 'read', status: 'pending', rawInput: {} })).toEqual([])
    // 도구가 시작하면 그 앞의 글이 먼저 나온다
    expect(t.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress', rawInput: { path: 'a.ts' } }))
      .toMatchObject([{ type: 'text', text: '답' }, { type: 'tool_use', name: 'read', targetPaths: ['a.ts'] }])
  })

  it('메시지가 바뀌면 같은 종류여도 따로 낸다', () => {
    const t = fresh()
    t.update(chunk('agent_message_chunk', '하나', 'm-1'))
    expect(t.update(chunk('agent_message_chunk', '둘', 'm-2'))).toMatchObject([{ type: 'text', text: '하나', messageId: 'm-1' }])
    expect(of(t.finish({ stopReason: 'end_turn' }, DONE), 'text')).toMatchObject([{ text: '둘', messageId: 'm-2' }])
  })

  it('공백뿐인 생각과 빈 글은 내지 않는다', () => {
    const t = fresh()
    const events = [
      ...t.update(chunk('agent_thought_chunk', '  \n')),
      ...t.update(chunk('agent_message_chunk', '', 'm-2')),
      ...t.update(chunk('agent_thought_chunk', '\t', 'm-3')),
      ...t.finish({ stopReason: 'end_turn' }, DONE)
    ]
    expect(events.map((e) => e.type)).toEqual(['result'])
  })

  it('답의 [NEEDS_ANSWER] 표식을 떼고 답변 필요로 알린다', () => {
    const t = fresh()
    t.update(chunk('agent_message_chunk', '[NEEDS_ANSWER] 어느 브랜치'))
    t.update(chunk('agent_message_chunk', '에 둘까요?'))
    const events = t.finish({ stopReason: 'end_turn' }, DONE)
    expect(of(events, 'text')[0]!.text).toBe('어느 브랜치에 둘까요?')
    expect(events.at(-1)).toMatchObject({ type: 'result', resultText: '어느 브랜치에 둘까요?', needsAnswer: true })
  })

  it('글이 아닌 조각(이미지)과 모르는 update는 버린다 — 던지지 않는다', () => {
    const t = fresh()
    for (const bad of [null, 3, 'x', [], {}, { sessionUpdate: 'nope' }, { sessionUpdate: 'agent_message_chunk', content: { type: 'image' } },
      { sessionUpdate: 'user_message_chunk', messageId: 'u', content: { type: 'text', text: '지난 지시' } },
      { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'init' }] },
      { sessionUpdate: 'tool_call_update', status: 'completed' }]) {
      expect(t.update(bad)).toEqual([])
    }
    expect(t.finish({ stopReason: 'end_turn' }, DONE).map((e) => e.type)).toEqual(['result'])
  })
})

describe('도구 — 세 줄이 두 이벤트가 된다 (FR-20)', () => {
  it('이름은 첫 tool_call에서 읽는다 — 2.x는 name, 1.x는 그때의 title이다', () => {
    // 1.x의 title은 뒤에 명령·파일 이름으로 바뀐다("ping -n 60 …", "big.txt")
    expect(of(translate('1.18.30-shell-cancel'), 'tool_use').map((e) => e.name)).toEqual(['bash', 'bash'])
    expect(of(translate('1.18.30-edit'), 'tool_use').map((e) => e.name)).toEqual(['read', 'edit'])
    expect(of(translate('2.3.2-edit'), 'tool_use').map((e) => e.name)).toEqual(['read', 'edit'])
    expect(of(translate('2.3.2-shell-cancel'), 'tool_use').map((e) => e.name)).toEqual(['shell'])
  })

  it('입력은 in_progress의 것이다 — 경로와 효과가 붙는다', () => {
    const [read, edit] = of(translate('2.3.2-edit'), 'tool_use')
    expect(read).toMatchObject({ toolUseId: 'call_fake29', effect: 'read', targetPaths: ['big.txt'], input: { path: 'big.txt' } })
    expect(edit).toMatchObject({ effect: 'write', targetPaths: ['big.txt'], input: { oldString: 'UNIQUE-ALPHA-LINE', newString: 'UNIQUE-BETA-LINE' } })
    // 1.x는 filePath다
    expect(of(translate('1.18.30-edit'), 'tool_use')[1]!.targetPaths).toEqual(['<작업 폴더>\\big.txt'])
  })

  it('in_progress가 여러 번 와도(흐르는 출력) tool_use는 한 번이다', () => {
    const updates = load('1.18.30-shell-cancel').filter((m) => m.params?.update?.['status'] === 'in_progress')
    expect(updates.length).toBeGreaterThan(10)
    const events = translate('1.18.30-shell-cancel')
    expect(of(events, 'tool_use')).toHaveLength(2)
    expect(of(events, 'tool_result')).toHaveLength(2)
  })

  it('읽기의 원문은 싣지 않는다 — 요약만 남는다', () => {
    for (const name of ['1.18.30-edit', '2.3.2-edit']) {
      const read = of(translate(name), 'tool_result')[0]!
      expect(read.ok).toBe(true)
      expect(read.summary.length).toBeGreaterThan(0)
      expect('output' in read).toBe(false)
    }
  })

  it('편집의 줄 번호 hunk와 추가·삭제 수를 싣는다 — 두 버전 모두', () => {
    for (const name of ['1.18.30-edit', '2.3.2-edit']) {
      const detail = of(translate(name), 'tool_result')[1]!.detail
      if (detail?.kind !== 'edit') throw new Error(`${name}: 편집 세부가 없다`)
      expect(detail.files).toHaveLength(1)
      expect(detail.files[0]).toMatchObject({ operation: 'edit', added: 1, removed: 1, hunksTruncated: 0 })
      expect(detail.files[0]!.hunks[0]).toMatchObject({ oldStart: 2997, newStart: 2997 })
      expect(detail.files[0]!.hunks[0]!.lines).toContain('-UNIQUE-ALPHA-LINE')
      expect(detail.files[0]!.hunks[0]!.lines).toContain('+UNIQUE-BETA-LINE')
    }
  })

  it('1.x의 oldText는 바꾼 글자뿐이라 이전 내용이 아니다', () => {
    const detail = of(translate('1.18.30-edit'), 'tool_result')[1]!.detail
    if (detail?.kind !== 'edit') throw new Error('편집 세부가 없다')
    expect(detail.files[0]).toMatchObject({ before: null, beforeMissing: 'unavailable' })
  })

  /** 2.x 편집 줄의 oldText를 갈아 끼운다 */
  const withOldText = (oldText: string) => (message: Message): Message => {
    const content = message.params?.update?.['content']
    if (!Array.isArray(content) || !content.some((c: { type?: string }) => c.type === 'diff')) return message
    return {
      ...message,
      params: { ...message.params, update: { ...message.params!.update, content: content.map((c: { type?: string }) => (c.type === 'diff' ? { ...c, oldText } : c)) } }
    }
  }

  it('2.x의 oldText는 파일 전체다 — 이전 내용으로 싣는다', () => {
    const detail = of(translate('2.3.2-edit', {}, withOldText('line 0\nUNIQUE-ALPHA-LINE\n')), 'tool_result')[1]!.detail
    if (detail?.kind !== 'edit') throw new Error('편집 세부가 없다')
    expect(detail.files[0]).toMatchObject({ before: 'line 0\nUNIQUE-ALPHA-LINE\n', beforeMissing: null })
  })

  it('상한을 넘는 이전 내용은 싣지 않는다 — 잘린 원본은 원본이 아니다', () => {
    const at = (length: number) => {
      const detail = of(translate('2.3.2-edit', {}, withOldText('x'.repeat(length))), 'tool_result')[1]!.detail
      if (detail?.kind !== 'edit') throw new Error('편집 세부가 없다')
      return detail.files[0]!
    }
    expect(at(BEFORE_MAX_CHARS).before).toHaveLength(BEFORE_MAX_CHARS)
    expect(at(BEFORE_MAX_CHARS + 1)).toMatchObject({ before: null, beforeMissing: 'too_large' })
    // hunk와 수는 그대로 남는다
    expect(at(BEFORE_MAX_CHARS + 1)).toMatchObject({ added: 1, removed: 1 })
  })

  it('방언이 1.x면 같은 줄에서도 이전 내용을 싣지 않는다', () => {
    const detail = of(translate('2.3.2-edit', { dialect: 'v1' }, withOldText('전체')), 'tool_result')[1]!.detail
    if (detail?.kind !== 'edit') throw new Error('편집 세부가 없다')
    expect(detail.files[0]!.before).toBeNull()
  })

  it('멈춘 셸 — 2.x는 실패 + 중단 세부, 1.x는 끝난 것으로 오고 종료 코드가 없다', () => {
    const v2 = of(translate('2.3.2-shell-cancel'), 'tool_result')[0]!
    expect(v2).toMatchObject({ ok: false, detail: { kind: 'shell', exitCode: null, interrupted: true } })
    expect(v2.output).toContain('Ping 127.0.0.1')
    const v1 = of(translate('1.18.30-shell-cancel'), 'tool_result')
    expect(v1.map((e) => e.ok)).toEqual([true, true])
    expect(v1[0]!.detail).toMatchObject({ kind: 'shell', exitCode: null, interrupted: false })
  })

  it('검색 수를 싣는다', () => {
    const globs = of(translate('1.18.30-tools'), 'tool_result').filter((e) => e.detail?.kind === 'search')
    expect(globs.length).toBeGreaterThan(0)
    expect(globs[0]!.detail).toEqual({ kind: 'search', count: 0, unit: 'files', truncated: false })
  })

  it('MCP 도구는 <서버>_<도구> 이름 그대로이고 출력이 실린다', () => {
    for (const name of ['1.18.30-mcp', '2.3.2-mcp']) {
      const events = translate(name)
      expect(of(events, 'tool_use')[0]).toMatchObject({ name: 'onedesk_probe_echo', effect: 'other' })
      expect(of(events, 'tool_result')[0]).toMatchObject({ ok: true, summary: 'MCP-ECHO-5561', output: 'MCP-ECHO-5561' })
    }
  })

  it('1.x의 하위 에이전트는 세션·모델·걸린 시간이 실린 카드다', () => {
    const events = translate('1.18.30-subagent')
    expect(of(events, 'tool_use')[0]).toMatchObject({ name: 'task', input: { description: 'probe child' } })
    expect(of(events, 'tool_result')[0]!.detail).toEqual({
      kind: 'subagent', sessionId: 'ses_d820b2ad4ffeksv67lpKksvDhQ', model: 'scripted', toolCount: null,
      // in_progress(1001)에서 completed(1003)까지 — 우리 시계로 잰다
      durationMs: 2
    })
  })

  it('2.x 하위 세션의 조각은 부모의 답에 섞지 않는다', () => {
    // 자식의 글이 부모 세션의 이름으로 온다 — 표식은 _meta뿐이다
    const child = load('2.3.2-subagent').filter((m) => (m.params?.update?.['_meta'] as Record<string, unknown> | undefined)?.['opencode/child-session'])
    expect(child).toHaveLength(1)
    const events = translate('2.3.2-subagent')
    expect(of(events, 'text').map((e) => e.text)).toEqual(['DONE', 'DONE'])
    expect(events.at(-1)).toMatchObject({ type: 'result', resultText: 'DONE' })
  })

  it('실패한 도구는 오류 글이 요약과 출력이다', () => {
    const [result] = of(translate('2.3.2-question'), 'tool_result')
    expect(result!.ok).toBe(false)
    expect(result!.summary.startsWith("The question couldn't be shown to the user")).toBe(true)
    expect(result!.output).toBe(of(translate('2.3.2-question'), 'tool_result')[0]!.output)
    // 권한 거부가 아니다 — 공지가 없다
    expect(of(translate('2.3.2-question'), 'notice')).toEqual([])
  })

  it('권한 거부는 그 도구의 실패 바로 뒤에 공지를 낸다', () => {
    const events = translate('1.18.30-ask-reject')
    expect(of(events, 'tool_use').map((e) => e.name)).toEqual(['bash', 'bash', 'write', 'edit'])
    expect(of(events, 'notice').map((e) => e.text)).toEqual([
      '권한 때문에 막힘: bash (묻는 권한은 헤드리스에서 자동으로 거부됩니다)',
      '권한 때문에 막힘: bash (묻는 권한은 헤드리스에서 자동으로 거부됩니다)',
      '권한 때문에 막힘: write (묻는 권한은 헤드리스에서 자동으로 거부됩니다)',
      '권한 때문에 막힘: edit (묻는 권한은 헤드리스에서 자동으로 거부됩니다)'
    ])
    for (const notice of of(events, 'notice')) {
      const before = events[events.indexOf(notice) - 1]!
      expect(before).toMatchObject({ type: 'tool_result', ok: false, toolUseId: notice.toolUseId })
    }
  })

  it('in_progress 없이 끝난 도구도 tool_use를 먼저 낸다', () => {
    const t = fresh()
    t.update({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'shell', title: 'shell', status: 'pending', rawInput: {} })
    const events = t.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed', rawInput: { command: 'ls' }, rawOutput: { error: '없는 명령' } })
    expect(events).toMatchObject([
      { type: 'tool_use', toolUseId: 't1', name: 'shell', input: { command: 'ls' } },
      { type: 'tool_result', toolUseId: 't1', ok: false, summary: '없는 명령' }
    ])
  })

  it('응답 없이 끝난 턴은 모으던 글만 낸다 — 결과가 없다', () => {
    // 2.0.18은 권한 물음을 거부하면 프롬프트가 오류로 끝난다
    const events = translate('2.0.18-ask-reject')
    expect(of(events, 'tool_use').map((e) => e.name)).toEqual(['shell', 'shell', 'write', 'edit'])
    expect(of(events, 'result')).toEqual([])
    const t = fresh()
    t.update(chunk('agent_message_chunk', '중간까지'))
    expect(t.abort()).toMatchObject([{ type: 'text', text: '중간까지' }])
    expect(t.abort()).toEqual([])
  })
})

describe('사용량과 결과 (FR-20)', () => {
  it('usage_update는 점유와 창 크기만, 응답은 토큰을 낸다 — 더하는 값이 겹치지 않는다', () => {
    const usage = of(translate('1.18.30-after-cancel'), 'usage').map((e) => e.usage)
    expect(usage).toHaveLength(2)
    expect(usage[0]).toMatchObject({ contextTokens: 14127, contextWindow: 200000, inputTokens: null, outputTokens: null, costUsd: null })
    expect(usage[1]).toMatchObject({
      inputTokens: 815, outputTokens: 13, cacheReadTokens: 13312, reasoningTokens: 14, contextTokens: null, contextWindow: null
    })
  })

  it('비용은 세션 누적의 차다', () => {
    const t = fresh({ costBefore: 1 })
    t.update({ sessionUpdate: 'usage_update', used: 10, size: 100, cost: { amount: 1.1, currency: 'USD' } })
    t.update({ sessionUpdate: 'usage_update', used: 20, size: 100, cost: { amount: 1.25, currency: 'USD' } })
    const usage = of(t.finish({ stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 1 } }, DONE), 'usage')
    expect(usage[0]!.usage.costUsd).toBeCloseTo(0.25)
    // 다음 턴의 기준이다
    expect(t.cost()).toBe(1.25)
  })

  it('턴 앞의 누적을 모르면 그 턴의 비용도 모른다 — 0이라고 하지 않는다', () => {
    const t = fresh({ costBefore: null })
    t.update({ sessionUpdate: 'usage_update', used: 10, size: 100, cost: { amount: 3, currency: 'USD' } })
    const usage = of(t.finish({ stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 1 } }, DONE), 'usage')
    expect(usage[0]!.usage.costUsd).toBeNull()
    expect(t.cost()).toBe(3)
  })

  it('비용을 한 번도 못 봤으면 앞의 누적을 그대로 넘긴다', () => {
    expect(fresh({ costBefore: 2 }).cost()).toBe(2)
    expect(fresh({ costBefore: null }).cost()).toBeNull()
  })

  it('멈춘 턴은 canceled다', () => {
    for (const name of ['1.18.30-shell-cancel', '2.0.18-shell-cancel', '2.3.2-shell-cancel']) {
      expect(translate(name).at(-1), name).toMatchObject({ type: 'result', status: 'canceled', needsAnswer: false })
    }
  })

  it('끝까지 돌지 못한 stopReason은 실패이고 이유를 말한다', () => {
    // 시키지 않은 cancelled는 멈춘 것이 아니다 (FR-4)
    for (const stopReason of ['max_tokens', 'max_turn_requests', 'refusal', 'cancelled', '어떤 새 이유']) {
      const events = fresh().finish({ stopReason }, DONE)
      expect(events).toMatchObject([
        { type: 'error', message: stopReasonMessage(stopReason) },
        { type: 'result', status: 'failed' }
      ])
    }
    expect(fresh().finish({}, DONE)).toMatchObject([{ type: 'error' }, { type: 'result', status: 'failed' }])
  })

  it('턴의 시작에 세션 id를 알린다', () => {
    expect(fresh().begin('ses-9')).toEqual([{ type: 'session', runId: 'r-1', at: 1000, sessionId: 'ses-9' }])
  })

  it('끝난 압축만 공지한다', () => {
    const info = (status: string, reason = 'manual') => ({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status, reason } } })
    const t = fresh()
    expect(t.update(info('started'))).toEqual([])
    expect(t.update(info('failed'))).toEqual([])
    expect(t.update(info('completed'))).toMatchObject([{ type: 'notice', kind: 'compact', text: '대화가 압축됨 · 수동' }])
    expect(t.update(info('completed', 'auto'))).toMatchObject([{ text: '대화가 압축됨 · 자동' }])
  })
})

/**
 * 화면과 로그의 모양은 `opencode run`을 읽던 때와 같아야 한다 (FR-20). 같은 도구를 `run`의 진짜 줄(opencode-v2의 픽스처)로 읽은
 * 이벤트와 나란히 놓고 **필드가 같은지** 본다. 값은 시나리오가 달라 다르다.
 */
describe('run을 읽던 때와 같은 모양이다', () => {
  const runEvents = readFileSync(resolve(RUN_FIXTURES, 'shapes-2.3.2.jsonl'), 'utf8').trim().split('\n')
    .flatMap((line) => opencodeAdapter.parseLine(line, 'r-1'))
  const acpEvents = [...translate('2.3.2-edit'), ...translate('2.3.2-shell-cancel'), ...translate('2.3.2-mcp')]

  /** 값이 있을 때만 싣는 필드 — 시나리오에 따라 있고 없다 */
  const OPTIONAL = new Set(['messageId', 'output', 'outputTruncated', 'detail'])
  const keys = (event: object) => Object.keys(event).filter((k) => !OPTIONAL.has(k)).sort()
  const byTool = (events: RunEventInit[], name: string) => {
    const use = of(events, 'tool_use').find((e) => e.name === name)
    const result = use ? of(events, 'tool_result').find((e) => e.toolUseId === use.toolUseId) : undefined
    return { use, result }
  }

  it.each(['read', 'edit', 'shell'])('%s — tool_use·tool_result의 필드가 같다', (name) => {
    const run = byTool(runEvents, name)
    const acp = byTool(acpEvents, name)
    if (!run.use || !run.result || !acp.use || !acp.result) throw new Error(`${name}: 두 픽스처에 다 있어야 한다`)
    expect(keys(acp.use)).toEqual(keys(run.use))
    expect(keys(acp.result)).toEqual(keys(run.result))
    expect(acp.use.effect).toBe(run.use.effect)
    expect(typeof acp.use.input).toBe(typeof run.use.input)
  })

  it('편집 세부의 필드가 같다', () => {
    const run = byTool(runEvents, 'edit').result?.detail
    const acp = byTool(acpEvents, 'edit').result?.detail
    if (run?.kind !== 'edit' || acp?.kind !== 'edit') throw new Error('편집 세부가 두 쪽에 다 있어야 한다')
    expect(Object.keys(acp.files[0]!).sort()).toEqual(Object.keys(run.files[0]!).sort())
    expect(Object.keys(acp.files[0]!.hunks[0]!).sort()).toEqual(Object.keys(run.files[0]!.hunks[0]!).sort())
  })

  it('글·사용량·결과의 필드가 같다', () => {
    for (const type of ['text', 'usage', 'result'] as const) {
      const run = runEvents.find((e) => e.type === type)
      const acp = acpEvents.find((e) => e.type === type)
      if (!run || !acp) throw new Error(`${type}: 두 쪽에 다 있어야 한다`)
      expect(keys(acp), type).toEqual(keys(run))
    }
    const usageKeys = (events: RunEventInit[]) => Object.keys(of(events, 'usage')[0]!.usage).sort()
    expect(usageKeys(acpEvents)).toEqual(usageKeys(runEvents))
  })
})

describe('실측에 없는 모양 — 규칙으로 고정한다', () => {
  const PATCH = (file: string) => `Index: ${file}\n--- ${file}\n+++ ${file}\n@@ -1,1 +1,1 @@\n-old\n+new\n`

  /** 2.x 편집의 끝 줄 — 진짜 줄(2.3.2-edit)과 같은 자리에 같은 이름의 필드다 */
  function editDone(files: Array<{ file: string; status: string }>, diffs: Array<{ path: string; oldText: string }>) {
    return {
      sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed',
      content: [
        { type: 'content', content: { type: 'text', text: 'Edited' } },
        ...diffs.map((d) => ({ type: 'diff', path: d.path, oldText: d.oldText, newText: 'new\n' }))
      ],
      rawOutput: { metadata: { files: files.map((f) => ({ file: f.file, patch: PATCH(f.file), status: f.status, additions: 1, deletions: 1 })), truncated: false } }
    }
  }

  function editFiles(files: Array<{ file: string; status: string }>, diffs: Array<{ path: string; oldText: string }>) {
    const t = fresh()
    t.update({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'edit', title: 'edit', status: 'pending', rawInput: {} })
    t.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress', rawInput: { path: files[0]!.file } })
    const detail = of(t.update(editDone(files, diffs)), 'tool_result')[0]!.detail
    if (detail?.kind !== 'edit') throw new Error('편집 세부가 없다')
    return detail.files
  }

  it('파일이 여럿이면 이전 내용을 경로의 끝으로 짝짓는다 — 순서가 아니다', () => {
    const files = editFiles(
      [{ file: 'src/a.ts', status: 'modified' }, { file: 'src/b.ts', status: 'modified' }, { file: 'a.ts', status: 'modified' }],
      [{ path: 'C:\\repo\\src\\b.ts', oldText: 'B 전체' }, { path: 'C:\\repo\\src\\a.ts', oldText: 'A 전체' }]
    )
    expect(files.map((f) => [f.path, f.before])).toEqual([['src/a.ts', 'A 전체'], ['src/b.ts', 'B 전체'], ['a.ts', 'A 전체']])
    // 이름의 끝만 같은 파일(xa.ts)은 같은 파일이 아니다
    const other = editFiles([{ file: 'a.ts', status: 'modified' }, { file: 'c.ts', status: 'modified' }], [{ path: '/repo/xa.ts', oldText: 'X' }, { path: '/repo/c.ts', oldText: 'C' }])
    expect(other.map((f) => [f.before, f.beforeMissing])).toEqual([[null, 'unavailable'], ['C', null]])
  })

  it('새로 만든 파일에는 이전 내용이 없다 — 빈 글자를 원본이라 하지 않는다', () => {
    const [file] = editFiles([{ file: 'new.ts', status: 'added' }], [{ path: '/repo/new.ts', oldText: '' }])
    expect(file).toMatchObject({ operation: 'create', before: null, beforeMissing: null })
  })

  it('tool_call 없이 온 update는 그때의 title을 이름으로 쓰지 않는다', () => {
    // 뒤의 title은 명령·파일 이름이다("ping -n 60 …") — 도구 이름 자리에 서면 안 된다
    const events = fresh().update({ sessionUpdate: 'tool_call_update', toolCallId: 't9', status: 'in_progress', title: 'ping -n 60 127.0.0.1', rawInput: { command: 'ping' } })
    expect(events).toMatchObject([{ type: 'tool_use', toolUseId: 't9', name: '', input: { command: 'ping' } }])
  })

  it('멈춘 턴은 답에 표식이 있어도 답변 필요가 아니다', () => {
    const t = fresh()
    t.update(chunk('agent_message_chunk', '[NEEDS_ANSWER] 계속할까요?'))
    expect(t.finish({ stopReason: 'cancelled' }, { sessionId: 's', interrupted: true }).at(-1)).toMatchObject({ type: 'result', status: 'canceled', needsAnswer: false })
  })

  it('실패한 읽기의 오류 글은 싣는다 — 파일 내용이 아니다', () => {
    const t = fresh()
    t.update({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'read', title: 'read', status: 'pending', rawInput: {} })
    const events = t.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed', rawInput: { path: 'none.ts' }, rawOutput: { error: 'File not found: none.ts' } })
    expect(of(events, 'tool_result')[0]).toMatchObject({ ok: false, summary: 'File not found: none.ts', output: 'File not found: none.ts' })
  })
})

describe('권한 물음을 거부한 도구 (FR-15)', () => {
  const pending = (id: string, name: string) => ({ sessionUpdate: 'tool_call', toolCallId: id, name, title: name, status: 'pending', rawInput: {} })

  it('오류 글이 거부 문구가 아니어도 그 도구가 실패하면 공지가 선다 — 한 번', () => {
    const t = fresh()
    t.update(pending('t1', 'shell'))
    t.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress', rawInput: { command: 'ls' } })
    t.asked('t1')
    const events = t.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed', rawOutput: { error: '다른 글' } })
    expect(of(events, 'notice')).toMatchObject([
      { kind: 'permission_denied', toolUseId: 't1', text: '권한 때문에 막힘: shell (묻는 권한은 헤드리스에서 자동으로 거부됩니다)' }
    ])
    // 턴의 끝에 다시 서지 않는다
    expect(of(t.finish({ stopReason: 'end_turn' }, DONE), 'notice')).toEqual([])
  })

  it('거부 문구로 알아본 실패에 공지를 하나 더 얹지 않는다 — 진짜 줄', () => {
    let tick = 0
    const t = createAcpTranslator({ runId: 'r-1', dialect: 'v1', costBefore: 0, now: () => tick++ })
    const events: RunEventInit[] = []
    for (const message of load('1.18.30-ask-reject')) {
      const params = message.params as { toolCall?: { toolCallId: string } } | undefined
      if (message['method'] === 'session/request_permission') t.asked(params!.toolCall!.toolCallId)
      else if (message.params?.update) events.push(...t.update(message.params.update))
      else if (message.result) events.push(...t.finish(message.result, DONE))
    }
    expect(of(events, 'notice')).toHaveLength(4)
    expect(new Set(of(events, 'notice').map((e) => e.toolUseId)).size).toBe(4)
  })

  it('끝을 알리지 않은 도구의 공지는 턴이 끝날 때 선다 — 2.0.18은 거부하면 프롬프트가 오류로 끝난다', () => {
    let tick = 0
    const t = createAcpTranslator({ runId: 'r-1', dialect: 'v2', costBefore: 0, now: () => tick++ })
    const events: RunEventInit[] = []
    const asked: string[] = []
    for (const message of load('2.0.18-ask-reject')) {
      const params = message.params as { toolCall?: { toolCallId: string } } | undefined
      if (message['method'] === 'session/request_permission') { asked.push(params!.toolCall!.toolCallId); t.asked(params!.toolCall!.toolCallId) }
      else if (message.params?.update) events.push(...t.update(message.params.update))
      else if ('error' in message) events.push(...t.abort())
    }
    expect(asked.length).toBeGreaterThan(0)
    expect(of(events, 'notice').map((e) => e.toolUseId)).toEqual(asked)
    // 2.0.18이 물은 것은 파일을 쓰는 둘이다(셸 둘은 묻지 않고 끝나지도 않았다)
    expect(of(events, 'notice').map((e) => e.text)).toEqual([
      '권한 때문에 막힘: write (묻는 권한은 헤드리스에서 자동으로 거부됩니다)',
      '권한 때문에 막힘: edit (묻는 권한은 헤드리스에서 자동으로 거부됩니다)'
    ])
    // 묻지 않은 도구에는 서지 않고, 다시 닫아도 또 서지 않는다
    expect(t.abort()).toEqual([])
  })

  it('모르는 도구의 물음도 버리지 않는다', () => {
    const t = fresh()
    t.asked('t-unknown')
    expect(t.abort()).toMatchObject([{ type: 'notice', toolUseId: 't-unknown', text: '권한 때문에 막힘: 도구 (묻는 권한은 헤드리스에서 자동으로 거부됩니다)' }])
  })
})
