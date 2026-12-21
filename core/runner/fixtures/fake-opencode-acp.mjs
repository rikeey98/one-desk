// 가짜 OpenCode의 `acp` 모드 (docs/sdlc/agent-sessions/ spec NFR-4, plan 5단계). 줄 단위 JSON-RPC를 말한다 — 모델을 부르지 않는다.
// 줄의 모양은 진짜 1.18.30·2.3.2가 낸 것 그대로다(`fixtures/opencode-acp/`).
//
// **진짜와 뜻이 다른 호출은 조용히 받아 주지 않고 exit 2로 끝난다** (가짜 wsl.exe가 `--`를 거부하는 것과 같은 이유) — 받아 주면
// 그 호출을 빼는 변이가 e2e에서 초록이다:
// - 2.x에서 `mode=build`를 받지 않은 세션에 프롬프트가 온다 → 진짜는 프로젝트의 default_agent로 돈다(우리 규칙이 없는 agent).
// - 2.x에 `OPENCODE_CONFIG_CONTENT`가 없다 / 1.x에 `OPENCODE_PERMISSION`이 없다 → 권한 없이 도는 세션이다.
// - `session/new`·`session/load`에 `mcpServers`를 준다 → 2.0.18에서 도구가 서지 않는다(MCP는 설정 파일로 간다).
// - 파일·터미널 능력을 켠 `initialize` → 진짜는 agent가 할 일을 우리에게 되묻는다.
//
// 환경변수(전부 선택):
// - ONE_DESK_FAKE_SCRIPT=events        도구·생각·거부가 든 시나리오(1.x 모양)
// - ONE_DESK_FAKE_DELAY_MS             답 글 앞에서 쉰다(멈추기를 볼 창). 지시문에 `[오래]`가 있으면 30초다
// - ONE_DESK_FAKE_STEP_MS              줄 사이(기본 0, events는 300)
// - ONE_DESK_FAKE_PID=1                답 끝에 ` pid:<n>` — 같은 프로세스가 도는지 본다
// - ONE_DESK_FAKE_ACP_CAPTURE=<파일>   받은 메시지를 한 줄씩 덧붙인다(환경의 권한 값은 첫 줄에)
// - ONE_DESK_FAKE_ACP_HANG=<메서드>    그 요청에 답하지 않는다
// - ONE_DESK_FAKE_ACP_OPEN_ERROR=<errorName>[:N] 세션 열기를 2.x의 뭉뚱그린 오류로 거부한다. N이면 처음 N번만(플러그인 준비가 늦은 2.3.2)
// - ONE_DESK_FAKE_ACP_STUCK=<configId> 그 옵션은 바뀌지 않는다
// - ONE_DESK_FAKE_ACP_ERROR=<글>       프롬프트를 JSON-RPC 오류로 끝낸다
// - ONE_DESK_FAKE_ACP_STOP=<stopReason> 프롬프트를 그 stopReason으로 끝낸다
// - ONE_DESK_FAKE_ACP_ASK=1            도구 앞에서 권한을 묻는다(id 0번 요청 — 진짜와 같다)
// - ONE_DESK_FAKE_ACP_ASK=abort        묻고, 거부당하면 실패 줄 없이 프롬프트를 오류로 끝낸다(진짜 2.0.18이 그렇다)
// - ONE_DESK_FAKE_ACP_ASK_FS=1         프롬프트 첫머리에 `fs/read_text_file`을 요청한다 — 클라이언트는 -32601로 답해야 한다
// - ONE_DESK_FAKE_ACP_STAY=1           stdin이 닫혀도 끝나지 않는다(정리해서 내리기의 유예를 본다)
// - ONE_DESK_FAKE_ACP_DIE=1            프롬프트 도중 exit 3
// - ONE_DESK_FAKE_IGNORE_INTERRUPT=1   `session/cancel`을 듣지 않는다
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

const SESSION_PREFIX = 'ses_fake'
const VARIANTS = ['low', 'medium', 'high']
const DENIED = 'The user rejected permission to use this specific tool call.'

export function runAcp(dialect, version) {
  const env = process.env
  const v2 = dialect === 'v2'
  const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
  const refuse = (message) => {
    process.stderr.write(`가짜 opencode acp: ${message}\n`)
    process.exit(2)
  }
  const capture = (entry) => {
    if (env.ONE_DESK_FAKE_ACP_CAPTURE) appendFileSync(env.ONE_DESK_FAKE_ACP_CAPTURE, `${JSON.stringify(entry)}\n`)
  }

  if (v2 && !env.OPENCODE_CONFIG_CONTENT) refuse('OPENCODE_CONFIG_CONTENT가 없다 — 권한 없이 도는 세션이다')
  if (!v2 && !env.OPENCODE_PERMISSION) refuse('OPENCODE_PERMISSION이 없다 — 권한 없이 도는 세션이다')
  capture({
    spawned: { pid: process.pid, cwd: process.cwd(), argv: process.argv.slice(2) },
    permission: v2 ? JSON.parse(env.OPENCODE_CONFIG_CONTENT) : JSON.parse(env.OPENCODE_PERMISSION),
    config: env.OPENCODE_CONFIG ?? null
  })

  let sessionId = null
  // 2.x는 프로젝트의 default_agent로 시작한다 — `build`를 받아야 우리 규칙이 든 agent다
  const options = { model: 'fake/default', effort: v2 ? 'default' : VARIANTS[0], mode: v2 ? 'plan' : 'build' }
  let modeFixed = false
  let opens = 0
  let turnNo = 0
  let cost = 0
  /** 지금 도는 프롬프트 */
  let active = null
  let nextRequestId = 0
  const waiting = new Map()

  // `*/plain`으로 끝나는 모델에는 variant가 없다 — 옵션 자체가 서지 않는다(진짜와 같다)
  const hasVariants = () => !options.model.endsWith('/plain')
  const configOptions = () => {
    const list = [{ id: 'model', name: 'Model', currentValue: options.model, options: [{ value: options.model, name: options.model }] }]
    if (hasVariants()) {
      const values = v2 ? ['default', ...VARIANTS] : VARIANTS
      list.push({ id: 'effort', name: 'Effort', currentValue: options.effort, options: values.map((value) => ({ value, name: value })) })
    }
    list.push({ id: 'mode', name: 'Mode', currentValue: options.mode, options: ['build', 'plan'].map((value) => ({ value, name: value })) })
    return list
  }

  const update = (body) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: body } })
  const text = (messageId, value) => update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: value } })
  const thought = (messageId, value) => update({ sessionUpdate: 'agent_thought_chunk', messageId, content: { type: 'text', text: value } })
  const sleep = (ms) => new Promise((done) => {
    const timer = setTimeout(done, ms)
    active?.timers.add(timer)
  })
  const stepMs = Number(env.ONE_DESK_FAKE_STEP_MS ?? (env.ONE_DESK_FAKE_SCRIPT === 'events' ? 300 : 0))
  const step = () => (stepMs > 0 ? sleep(stepMs) : Promise.resolve())

  /** agent → client 요청. 진짜의 권한 물음은 0번부터다 — 참·거짓으로 id를 가르는 클라이언트를 잡는다 */
  /** 시나리오를 멈추는 표식 — 턴이 이미 끝났다(오류로 끝낸 프롬프트, 취소) */
  const TURN_ENDED = Symbol('turn-ended')

  const ask = (method, params) => new Promise((resolve) => {
    const id = nextRequestId++
    waiting.set(id, resolve)
    out({ jsonrpc: '2.0', id, method, params })
  })

  /**
   * 도구 하나 — 진짜처럼 세 줄이다: `tool_call`(이름) → `in_progress`(입력) → `completed`|`failed`(결과).
   * 1.x의 `tool_call`에는 `name`이 없고 그때의 `title`이 도구 이름이다. 뒤의 title은 명령·파일 이름으로 바뀐다.
   */
  async function tool({ id, name, kind, title, input, output, metadata, error, diff, waitMs = 0 }) {
    // 끝난 턴의 시나리오는 더 가지 않는다 — 진짜 agent는 프롬프트에 답한 뒤 그 턴의 도구를 내지 않는다
    if (active === null) throw TURN_ENDED
    update({ sessionUpdate: 'tool_call', toolCallId: id, ...(v2 ? { name } : {}), title: name, kind, status: 'pending', locations: [], rawInput: {} })
    update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress', title, kind, locations: [], rawInput: input })
    let failure = error ?? null
    const asking = env.ONE_DESK_FAKE_ACP_ASK
    if ((asking === '1' || asking === 'abort') && kind !== 'read') {
      const answer = await ask('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: id, title, kind, status: 'pending', rawInput: input },
        options: [
          { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
          { optionId: 'reject', kind: 'reject_once', name: 'Reject' }
        ]
      })
      if (answer?.outcome?.optionId !== 'once' && answer?.outcome?.optionId !== 'always') {
        // 2.0.18: 도구가 실패로 끝나는 줄이 없다 — 프롬프트가 곧바로 오류로 끝난다
        // 시나리오도 여기서 멈춘다. 계속 가면 남은 도구(와 그 권한 물음)가 오류 응답 뒤에 나가고, 클라이언트가 그 줄들을 응답과 한
        // 덩어리로 받는 날에는 끝난 턴에 공지가 하나 더 선다 — v0.36.0 릴리스 빌드의 리눅스에서만 그랬다
        if (asking === 'abort') { active?.finish({ error: { code: -32603, message: DENIED } }); throw TURN_ENDED }
        failure = DENIED
      }
    }
    if (waitMs > 0) await sleep(waitMs)
    if (failure !== null) {
      update({
        sessionUpdate: 'tool_call_update', toolCallId: id, status: 'failed', title, kind,
        content: [{ type: 'content', content: { type: 'text', text: failure } }],
        rawOutput: { error: failure, ...(metadata ? { metadata } : {}) }
      })
    } else {
      update({
        sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', title, kind,
        content: [{ type: 'content', content: { type: 'text', text: output } }, ...(diff ? [{ type: 'diff', ...diff }] : [])],
        // 1.x는 출력을 rawOutput에도 싣는다. 2.x는 content에만 있다
        rawOutput: { ...(v2 ? {} : { output }), metadata: metadata ?? {} }
      })
    }
    await step()
  }

  /** 답 앞에서 쉬는 시간. 지시문의 `[오래]`는 30초다 — 같은 프로세스의 턴마다 다르게 주려면 환경변수로는 못 한다 */
  const delayOf = (prompt) => (prompt.includes('[오래]') ? 30_000 : Number(env.ONE_DESK_FAKE_DELAY_MS ?? 0))

  const answerText = (prompt, label) => {
    const pid = env.ONE_DESK_FAKE_PID === '1' ? ` pid:${process.pid}` : ''
    return `${label}: ${prompt.trim().slice(0, 40)}${pid}`
  }

  const PATCH = (file) => [
    `Index: ${file}`, '===================================================================',
    `--- ${file}`, `+++ ${file}`, '@@ -41,3 +41,3 @@',
    ' export function isExpired(token) {', '-  return now > token.expiresAt', '+  return now >= token.expiresAt', ' }', ''
  ].join('\n')

  /** 기본 시나리오 — 1.x. 예전 `run`의 기본 시나리오와 같은 도구·같은 답이다 */
  async function scenarioV1(prompt) {
    await tool({
      id: 'call-fake-1', name: 'read', kind: 'read', title: 'notes.txt',
      input: { filePath: `${process.cwd()}/notes.txt` }, output: '가짜 읽기 결과'
    })
    await sleep(delayOf(prompt))
    const answer = answerText(prompt, '가짜 OpenCode가 처리했습니다')
    // 조각 둘로 — 이어 붙이는 쪽을 지나게 한다
    text('msg_fake_answer', answer.slice(0, 8))
    text('msg_fake_answer', answer.slice(8))
  }

  /** 기본 시나리오 — 2.x. 경로가 `path`, 세부가 `files[]`, 편집의 oldText가 파일 전체다. 셸은 0이 아닌 종료 코드도 completed다 */
  async function scenarioV2(prompt) {
    thought('msg_fake_v2:reasoning:0', '2.x의 생각 줄이다.')
    await step()
    await tool({
      id: 'call-v2-shell', name: 'shell', kind: 'execute', title: 'npm test',
      input: { command: 'npm test' }, output: ' FAIL  src/auth.test.ts\n', metadata: { status: 'completed', truncated: false, exit: 3 }
    })
    await tool({
      id: 'call-v2-read', name: 'read', kind: 'read', title: 'src/auth.ts',
      input: { path: 'src/auth.ts' }, output: 'Read file src/auth.ts, lines 1-3', metadata: { truncated: false }
    })
    await tool({
      id: 'call-v2-edit', name: 'edit', kind: 'edit', title: 'src/auth.ts',
      input: { path: 'src/auth.ts', oldString: 'now > token', newString: 'now >= token' },
      output: 'Edited src/auth.ts (1 replacement)',
      metadata: { files: [{ file: 'src/auth.ts', patch: PATCH('src/auth.ts'), status: 'modified', additions: 1, deletions: 1 }], truncated: false },
      diff: {
        path: join(process.cwd(), 'src', 'auth.ts'),
        oldText: 'export function isExpired(token) {\n  return now > token.expiresAt\n}\n',
        newText: 'export function isExpired(token) {\n  return now >= token.expiresAt\n}\n'
      }
    })
    await sleep(delayOf(prompt))
    text('msg_fake_v2', answerText(prompt, '가짜 OpenCode 2.x가 처리했습니다'))
  }

  /**
   * 어댑터가 싣는 세부를 흉내 내는 시나리오 (conversation-events의 e2e) — 1.x 모양. 생각은 조각 둘이 2초 간격이다:
   * ACP는 생각의 시각을 주지 않아 우리가 첫·마지막 조각으로 잰다. 하위 에이전트는 시작에서 끝까지 1.2초다(같은 이유).
   */
  async function scenarioEvents(prompt) {
    const file = join(process.cwd(), 'src', 'auth.ts')
    thought('msg_fake_1', '만료 경계가 의심스럽다. ')
    await sleep(2100)
    thought('msg_fake_1', '**테스트부터** 돌려 본다.')
    await step()
    await tool({
      id: 'call-fake-bash', name: 'bash', kind: 'execute', title: 'pnpm test',
      input: { command: 'pnpm test', description: '테스트 실행' },
      output: ' FAIL  src/auth.test.ts\n  expected true, got false\nTests  1 failed | 11 passed (12)\n',
      metadata: { output: ' FAIL  src/auth.test.ts', exit: 1, description: '테스트 실행', truncated: false }
    })
    await tool({
      id: 'call-fake-grep', name: 'grep', kind: 'search', title: 'expiresAt',
      input: { pattern: 'expiresAt', path: process.cwd() },
      output: `Found 12 matches\n${file}:\n  Line 41: return now > token.expiresAt`, metadata: { matches: 12, truncated: false }
    })
    await tool({
      id: 'call-fake-edit', name: 'edit', kind: 'edit', title: 'src/auth.ts',
      input: { filePath: file, oldString: 'return now > token.expiresAt', newString: 'return now >= token.expiresAt' },
      output: 'Edit applied successfully.',
      metadata: { diagnostics: {}, diff: PATCH(file), filediff: { file, patch: PATCH(file), additions: 1, deletions: 1 } },
      // 1.x의 oldText는 바꾼 글자뿐이다
      diff: { path: file, oldText: 'return now > token.expiresAt', newText: 'return now >= token.expiresAt' }
    })
    await tool({
      id: 'call-fake-task', name: 'task', kind: 'other', title: '로그인 흐름 조사',
      input: { description: '로그인 흐름 조사', prompt: 'login이 세션을 어떻게 쓰는지 보고해라', subagent_type: 'general' },
      output: 'login은 세션 쿠키를 쓴다.',
      metadata: { parentSessionId: sessionId, sessionId: 'ses_fakechild00000000000000', model: { modelID: 'claude-fake-5', providerID: 'anthropic' } },
      waitMs: 1200
    })
    await tool({
      id: 'call-fake-denied', name: 'bash', kind: 'execute', title: 'rm -rf build',
      input: { command: 'rm -rf build', description: '빌드 지우기' }, error: DENIED
    })
    text('msg_fake_6', answerText(prompt, '가짜 OpenCode가 처리했습니다'))
  }

  async function prompt(id, params) {
    if (v2 && !modeFixed) refuse('mode=build를 받지 않은 세션에 프롬프트가 왔다 — 진짜는 프로젝트의 default_agent로 돈다')
    const block = Array.isArray(params.prompt) ? params.prompt.find((p) => p.type === 'text') : null
    const promptText = block?.text ?? ''
    const turn = { id, timers: new Set(), canceled: false }
    active = turn
    turnNo += 1
    const finish = (message) => {
      if (active !== turn) return
      active = null
      for (const timer of turn.timers) clearTimeout(timer)
      out({ jsonrpc: '2.0', id, ...message })
    }
    turn.finish = finish

    // 진짜 1.18.30은 `/`로 시작하는 프롬프트를 커맨드로 돌리고, 모르는 커맨드면 모델을 부르지 않고 끝낸다 — 지시가 사라진다
    if (promptText.startsWith('/')) {
      finish({ result: { stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } } })
      return
    }
    if (env.ONE_DESK_FAKE_ACP_DIE === '1') {
      text('msg_fake_die', '죽기 전의 글')
      process.stdout.write('', () => process.exit(3))
      return
    }

    // 답은 캡처 파일에 남는다(오류든 결과든) — 기다렸다가 이어 간다
    if (env.ONE_DESK_FAKE_ACP_ASK_FS === '1') await ask('fs/read_text_file', { sessionId, path: 'notes.txt' })

    try {
      if (env.ONE_DESK_FAKE_SCRIPT === 'events') await scenarioEvents(promptText)
      else if (v2) await scenarioV2(promptText)
      else await scenarioV1(promptText)
    } catch (err) {
      if (err !== TURN_ENDED) throw err
      return
    }
    if (active !== turn) return

    if (env.ONE_DESK_FAKE_ACP_ERROR) {
      finish({ error: { code: -32603, message: env.ONE_DESK_FAKE_ACP_ERROR } })
      return
    }
    // 비용은 세션의 누적이다 — 턴마다 0.01달러
    cost += 0.01
    update({ sessionUpdate: 'usage_update', used: 3877, size: 200000, cost: { amount: Number(cost.toFixed(2)), currency: 'USD' } })
    finish({
      result: {
        stopReason: env.ONE_DESK_FAKE_ACP_STOP ?? 'end_turn',
        usage: { inputTokens: 3815, outputTokens: 31, totalTokens: 3877, thoughtTokens: 31, cachedReadTokens: 0 },
        _meta: { turn: turnNo }
      }
    })
  }

  function onRequest(id, method, params) {
    if (env.ONE_DESK_FAKE_ACP_HANG === method) return
    const result = (value) => out({ jsonrpc: '2.0', id, result: value })
    const error = (code, message) => out({ jsonrpc: '2.0', id, error: { code, message } })
    switch (method) {
      case 'initialize': {
        const caps = params?.clientCapabilities
        if (caps?.terminal || caps?.fs?.readTextFile || caps?.fs?.writeTextFile) refuse('파일·터미널 능력을 켠 initialize다 — 진짜는 agent가 할 일을 되묻는다')
        return result({ protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'OpenCode', version } })
      }
      case 'session/new':
      case 'session/load': {
        if (Array.isArray(params?.mcpServers) && params.mcpServers.length > 0) refuse('mcpServers를 줬다 — MCP는 OPENCODE_CONFIG 파일로 간다')
        const [errorName, times] = (env.ONE_DESK_FAKE_ACP_OPEN_ERROR ?? '').split(':')
        if (errorName && ++opens <= Number(times ?? Infinity)) {
          return out({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error: Internal service failure', data: { errorName } } })
        }
        if (method === 'session/new') {
          sessionId = `${SESSION_PREFIX}000000000000000000000`
          return result({ sessionId, configOptions: configOptions() })
        }
        if (typeof params?.sessionId !== 'string' || !params.sessionId.startsWith(SESSION_PREFIX)) {
          return error(-32602, `Session not found: ${params?.sessionId}`)
        }
        sessionId = params.sessionId
        // 진짜는 지난 대화를 되풀이한다 — 이 줄들은 새 턴의 것이 아니다
        update({ sessionUpdate: 'user_message_chunk', messageId: 'msg_fake_old_user', content: { type: 'text', text: '지난 지시' } })
        update({ sessionUpdate: 'agent_message_chunk', messageId: 'msg_fake_old', content: { type: 'text', text: '지난 답' } })
        return result({ configOptions: configOptions() })
      }
      case 'session/set_config_option': {
        if (params?.sessionId !== sessionId) return error(-32602, `Session not found: ${params?.sessionId}`)
        const { configId, value } = params
        if (!(configId in options)) return error(-32602, `Unknown config option: ${configId}`)
        if (configId === 'model' && String(value).startsWith('missing/')) return error(-32602, `Model not found: ${value}`)
        if (env.ONE_DESK_FAKE_ACP_STUCK !== configId) {
          options[configId] = value
          if (configId === 'mode' && value === 'build') modeFixed = true
        }
        return result({ configOptions: configOptions() })
      }
      case 'session/prompt':
        if (params?.sessionId !== sessionId) return error(-32602, `Session not found: ${params?.sessionId}`)
        void prompt(id, params)
        return undefined
      default:
        return error(-32601, `Method not found: ${method}`)
    }
  }

  function onLine(line) {
    if (line.trim() === '') return
    let message
    try { message = JSON.parse(line) } catch { return }
    capture(message)
    if (typeof message.method === 'string') {
      if ('id' in message) { onRequest(message.id, message.method, message.params); return }
      if (message.method === 'session/cancel' && active && env.ONE_DESK_FAKE_IGNORE_INTERRUPT !== '1') {
        // 진짜처럼: 도는 도구가 있든 없든 응답이 `cancelled`로 온다
        active.finish({ result: { stopReason: 'cancelled', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } } })
      }
      return
    }
    // 우리 요청(권한 물음)의 답
    const resolve = waiting.get(message.id)
    if (resolve) {
      waiting.delete(message.id)
      resolve(message.result ?? null)
    }
  }

  let buffer = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      onLine(line)
    }
  })
  // stdin이 닫히면 스스로 끝난다 — 진짜와 같다(종료 코드 0)
  process.stdin.on('end', () => {
    if (env.ONE_DESK_FAKE_ACP_STAY === '1') { setInterval(() => {}, 1000); return }
    process.exit(0)
  })
}
