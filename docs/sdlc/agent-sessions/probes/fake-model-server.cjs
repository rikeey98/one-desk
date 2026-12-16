// 실측용 가짜 모델 서버 — 로그인도 한도도 없이 진짜 CLI를 돌린다.
//
//   node fake-model-server.cjs <포트> <요청 로그.jsonl>
//
// OpenAI chat completions(`/v1/chat/completions`)와 Anthropic messages(`/v1/messages`)를 둘 다 말한다. opencode는 설정의
// 로컬 provider로, claude는 `ANTHROPIC_BASE_URL`로 여기에 붙인다. **받은 요청을 전부 적는다** — CLI가 모델에게 실제로
// 무엇을 보내는지(펼친 파일, 커맨드 본문, 도구 목록, effort)가 이 로그에서 보인다.
//
// 답은 마지막 사용자 글의 지시문이 정한다:
//   PROBE_TOOL <이름|다른 이름> <JSON 인자>   그 도구를 부른다(줄마다 하나, 결과가 올 때마다 다음 줄). 요청에 그 도구가 없으면 NOTOOL
//   PROBE_SLOW <ms>                          그 시간 동안 숫자를 한 줄씩 천천히 낸다
//   (없음)                                   ECHO[<사용자 글 앞 300자>]
'use strict'
const http = require('node:http')
const fs = require('node:fs')

const [portArg, logPath] = process.argv.slice(2)
if (!portArg || !logPath) { console.error('usage: node fake-model-server.cjs <port> <log.jsonl>'); process.exit(2) }
const started = Date.now()
let seq = 0
const log = (entry) => fs.appendFileSync(logPath, JSON.stringify({ n: seq++, t: Date.now() - started, ...entry }) + '\n')
const cut = (s, n = 6000) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n)}…(+${s.length - n})` : s)

/** 메시지 하나의 글 — OpenAI(문자열·블록)와 Anthropic(블록)을 같이 읽는다 */
function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b) => (b?.type === 'text' || b?.type === 'input_text') && typeof b.text === 'string' ? b.text : '').join('\n')
}
/** 메시지의 마지막 글 블록 — claude는 사용자 글 앞에 system-reminder 블록을 붙인다 */
function lastText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const texts = content.filter((b) => b?.type === 'text' && typeof b.text === 'string')
  return texts.at(-1)?.text ?? ''
}
const isToolResult = (m) => m.role === 'tool' || (Array.isArray(m.content) && m.content.some((b) => b?.type === 'tool_result'))

/** 무엇으로 답할까 — 마지막 지시문이 있는 사용자 메시지와 그 뒤에 온 도구 결과의 수로 정한다 */
function decide(messages, toolNames) {
  let at = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && /PROBE_(TOOL|SLOW)/.test(textOf(messages[i].content))) { at = i; break }
  }
  if (at < 0) {
    const last = [...messages].reverse().find((m) => m.role === 'user' && textOf(m.content).trim() !== '')
    return { kind: 'text', text: `ECHO[${lastText(last?.content ?? '').slice(0, 300)}]` }
  }
  const text = textOf(messages[at].content)
  const directives = [...text.matchAll(/PROBE_TOOL (\S+) (\{.*\})/g)].map((m) => ({ names: m[1].split('|'), args: m[2] }))
  // 도구 지시문이 먼저다 — 하위 에이전트에게 넘길 글 안의 PROBE_SLOW가 부모를 느리게 하면 안 된다
  const slow = /PROBE_SLOW (\d+)/.exec(text)
  if (directives.length === 0 && slow) return { kind: 'slow', ms: Number(slow[1]) }
  const done = messages.slice(at + 1).filter(isToolResult).length
  if (done >= directives.length) return { kind: 'text', text: 'DONE' }
  const d = directives[done]
  const name = d.names.find((n) => toolNames.includes(n))
  if (!name) return { kind: 'text', text: `NOTOOL[${d.names.join('|')}]` }
  return { kind: 'tool', name, args: d.args }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function openai(body, res) {
  const tools = (body.tools ?? []).map((t) => t.function?.name ?? t.name).filter(Boolean)
  const plan = decide(body.messages ?? [], tools)
  const id = `chatcmpl-fake${seq}`
  const chunk = (delta, finish = null) => ({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })
  const usage = { prompt_tokens: 1200, completion_tokens: 12, total_tokens: 1212 }
  if (!body.stream) {
    const message = plan.kind === 'tool'
      ? { role: 'assistant', content: null, tool_calls: [{ id: `call_fake${seq}`, type: 'function', function: { name: plan.name, arguments: plan.args } }] }
      : { role: 'assistant', content: plan.kind === 'slow' ? 'SLOW' : plan.text }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id, object: 'chat.completion', model: body.model, choices: [{ index: 0, message, finish_reason: plan.kind === 'tool' ? 'tool_calls' : 'stop' }], usage }))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  send(chunk({ role: 'assistant', content: '' }))
  if (plan.kind === 'tool') {
    send(chunk({ tool_calls: [{ index: 0, id: `call_fake${seq}`, type: 'function', function: { name: plan.name, arguments: plan.args } }] }))
    send(chunk({}, 'tool_calls'))
  } else if (plan.kind === 'slow') {
    for (let i = 1; i * 200 <= plan.ms && !res.destroyed; i++) { send(chunk({ content: `${i}\n` })); await sleep(200) }
    send(chunk({ content: 'SLOW-DONE' }))
    send(chunk({}, 'stop'))
  } else {
    send(chunk({ content: plan.text }))
    send(chunk({}, 'stop'))
  }
  send({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: body.model, choices: [], usage })
  res.write('data: [DONE]\n\n')
  res.end()
}

async function anthropic(body, res) {
  const tools = (body.tools ?? []).map((t) => t.name).filter(Boolean)
  const plan = decide(body.messages ?? [], tools)
  const id = `msg_fake${seq}`
  const usage = { input_tokens: 1200, output_tokens: 12, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  const block = plan.kind === 'tool'
    ? { type: 'tool_use', id: `toolu_fake${seq}`, name: plan.name, input: JSON.parse(plan.args) }
    : { type: 'text', text: plan.kind === 'slow' ? 'SLOW' : plan.text }
  const stop = plan.kind === 'tool' ? 'tool_use' : 'end_turn'
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model: body.model, content: [block], stop_reason: stop, stop_sequence: null, usage }))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  send('message_start', { message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } })
  if (plan.kind === 'tool') {
    send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } })
    send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: plan.args } })
  } else {
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    if (plan.kind === 'slow') {
      for (let i = 1; i * 200 <= plan.ms && !res.destroyed; i++) { send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `${i}\n` } }); await sleep(200) }
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'SLOW-DONE' } })
    } else {
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: plan.text } })
    }
  }
  send('content_block_stop', { index: 0 })
  send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 12 } })
  send('message_stop', {})
  res.end()
}

/** 로그에 남길 요청의 뼈대 — 글은 길이를 줄이고, 도구는 이름만 */
function summarize(body) {
  const messages = (body.messages ?? []).map((m) => ({
    role: m.role,
    text: cut(textOf(m.content)),
    blocks: Array.isArray(m.content) ? m.content.map((b) => b?.type).filter((t) => t && t !== 'text') : undefined,
    toolCalls: m.tool_calls?.map((c) => c.function?.name)
  }))
  const system = typeof body.system === 'string' ? body.system : Array.isArray(body.system) ? body.system.map((b) => b.text ?? '').join('\n') : undefined
  const { messages: _m, tools: _t, system: _s, ...params } = body
  return {
    model: body.model, stream: body.stream === true,
    tools: (body.tools ?? []).map((t) => t.function?.name ?? t.name),
    // 사람에게 묻거나 하위 에이전트를 띄우는 도구는 인자 모양까지 남긴다 — 지시문을 그 모양으로 써야 한다
    schemas: Object.fromEntries((body.tools ?? []).filter((t) => /question|task|subagent/.test(t.function?.name ?? t.name ?? ''))
      .map((t) => [t.function?.name ?? t.name, cut(JSON.stringify(t.function?.parameters ?? t.input_schema ?? null), 1800)])),
    params: Object.fromEntries(Object.entries(params).filter(([, v]) => typeof v !== 'object' || v === null || JSON.stringify(v).length < 300)),
    systemChars: system?.length, messages
  }
}

const server = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const path = (req.url ?? '').split('?')[0]
    let body = null
    try { body = raw ? JSON.parse(raw) : null } catch { /* JSON이 아니다 */ }
    const chat = path.endsWith('/chat/completions')
    const messages = path.endsWith('/messages')
    // 요청 어디에든(시스템 글 포함) 표식이 있는가 — 떠 있는 프로세스가 설정을 다시 읽는지 볼 때 쓴다
    const marker = raw.includes('CONFIG-REREAD-MARKER-5512')
    log({ method: req.method, path, marker, ...(body && (chat || messages) ? summarize(body) : { bodyChars: raw.length }) })
    const run = chat ? openai(body, res) : messages ? anthropic(body, res)
      : path.endsWith('/count_tokens') ? Promise.resolve(res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ input_tokens: 1200 })))
        : Promise.resolve(res.writeHead(200, { 'content-type': 'application/json' }).end('{}'))
    run.catch((err) => { log({ error: String(err) }); try { res.end() } catch { /* 이미 닫혔다 */ } })
  })
})
server.listen(Number(portArg), '127.0.0.1', () => { console.log(`fake-model-server ${server.address().port}`) })
