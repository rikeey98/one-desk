// opencode acp 실측 2 — 대화 내내 떠 있는 프로세스에 필요한 것: 취소, 세션 이어받기, MCP, one-desk 권한 규칙, 프로젝트 설정 구멍,
// 프롬프트의 `@`·`/`, 도구 목록, 하위 에이전트, 큰 파일 편집, variant, 메모리.
//
//   node acp-session-probe.cjs <opencode 실행 파일> <빈 작업 폴더> <케이스...>
//   PROBE_FAKE=1 node acp-session-probe.cjs …     ← 가짜 모델 서버(fake-model-server.cjs)로 돈다. 로그인·한도가 필요 없다
//
// 주고받은 모든 메시지를 `<작업 폴더>/<버전>-<케이스>.jsonl`에, 요약을 `.summary.json`에 남긴다. 가짜 모델이면 opencode가 모델에게
// 보낸 요청이 `<버전>-model-requests.jsonl`에 남고, 요약의 `modelRequests`가 그 케이스의 것을 추린다.
// 권한 환경은 one-desk가 지금 `opencode run`에 넘기는 것과 같게 만든다(`core/runner/permission.ts`).
'use strict'
const { spawn, spawnSync, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const [exe, root, ...wanted] = process.argv.slice(2)
if (!exe || !root || wanted.length === 0) {
  console.error('usage: node acp-session-probe.cjs <opencode> <root> <case...>')
  process.exit(2)
}
const FAKE = process.env.PROBE_FAKE === '1'
const MODEL = FAKE ? 'fake/scripted' : (process.env.PROBE_MODEL || 'opencode/big-pickle')
const version = execFileSync(exe, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  .trim().split(/\r?\n/)[0].replace(/^opencode\s+v?/, '')
const V1 = version.startsWith('1.')
const MCP_NAME = 'onedesk'
const MCP_SERVER = path.join(__dirname, 'probe-mcp-server.cjs')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let fakePort = null
const requestLog = path.join(root, `${version}-model-requests.jsonl`)

// ---- one-desk와 같은 권한 환경 ----
const V1_KEYS = ['bash', 'doom_loop', 'edit', 'external_directory', 'glob', 'grep', 'list', 'lsp', 'question', 'read', 'skill', 'task', 'todowrite', 'webfetch', 'websearch']
const V1_READ = ['read', 'glob', 'grep', 'list', 'lsp', 'todowrite', 'webfetch', 'websearch']
function v1Permission(permission) {
  const config = {}
  if (permission === 'deny_all') { config['*'] = 'deny'; for (const k of V1_KEYS) config[k] = 'deny'; return config }
  if (permission === 'full' || permission === 'full_noq') {
    config['*'] = 'allow'
    for (const k of V1_KEYS) config[k] = 'allow'
    if (permission === 'full_noq') config.question = 'deny'
    return config
  }
  config['*'] = 'deny'
  for (const k of V1_KEYS) config[k] = 'deny'
  for (const k of V1_READ) config[k] = 'allow'
  config[`${MCP_NAME}_*`] = 'allow'
  if (permission === 'edit') config.edit = 'allow'
  return config
}
const rule = (action, effect) => ({ action, resource: '*', effect })
function v2Rules(permission) {
  if (permission === 'deny_all') return [rule('*', 'deny')]
  if (permission === 'full') return [rule('*', 'allow')]
  if (permission === 'full_noq') return [rule('*', 'allow'), rule('question', 'deny')]
  if (permission === 'full_nosub') return [rule('*', 'allow'), rule('question', 'deny'), rule('subagent', 'deny')]
  const rules = [rule('*', 'deny'), ...['read', 'grep', 'glob', 'webfetch', 'websearch'].map((a) => rule(a, 'allow')), rule(`${MCP_NAME}_*`, 'allow')]
  if (permission === 'edit') rules.push(rule('edit', 'allow'))
  return rules
}
function fakeProvider() {
  return { fake: {
    npm: '@ai-sdk/openai-compatible', name: 'Fake',
    options: { baseURL: `http://127.0.0.1:${fakePort}/v1`, apiKey: 'x' },
    models: { scripted: {
      name: 'Scripted', tool_call: true, reasoning: true, limit: { context: 200000, output: 8192 },
      variants: { low: { reasoningEffort: 'low' }, high: { reasoningEffort: 'high' } }
    } }
  } }
}

/** 권한(`full`·`read_only`·`edit`·`deny_all`)과 MCP를 어디로 주는가(`config` = OPENCODE_CONFIG 파일, 그 밖에는 주지 않는다) */
function envFor(dir, permission, mcpVia, extra = {}) {
  const env = { NO_PROXY: '127.0.0.1,localhost', ...extra }
  const content = FAKE ? { provider: fakeProvider() } : {}
  // 2.0.18은 이 provider 설정을 읽지 않는다(1.x 모양도, `providers`·`package`·`settings` 모양도 모델 목록에 서지 않았다) — 가짜 모델은 1.18.30·2.3.2만
  if (V1) env.OPENCODE_PERMISSION = JSON.stringify(v1Permission(permission))
  else Object.assign(content, { permissions: v2Rules(permission), agents: { build: { permissions: v2Rules(permission) } } })
  if (Object.keys(content).length > 0) env.OPENCODE_CONFIG_CONTENT = JSON.stringify(content)
  if (mcpVia === 'config') {
    const server = V1
      ? { type: 'local', command: [process.execPath, MCP_SERVER], enabled: true, timeout: 30_000 }
      : { type: 'local', command: [process.execPath, MCP_SERVER], codemode: false, timeout: { startup: 30_000 } }
    const file = path.join(root, `${version}-${path.basename(dir)}.mcp.json`)
    fs.writeFileSync(file, JSON.stringify(V1 ? { mcp: { [MCP_NAME]: server } } : { mcp: { servers: { [MCP_NAME]: server } } }))
    env.OPENCODE_CONFIG = file
  }
  return env
}

/** acp 프로세스 하나 — 요청/응답, 알림 기록, 권한 물음에 자동으로 답한다(물음이 오면 안 되는 케이스는 그 수를 본다) */
function open(name, dir, env, sum) {
  const logPath = path.join(root, `${version}-${name}.jsonl`)
  const started = Date.now()
  const log = (dirn, msg) => fs.appendFileSync(logPath, JSON.stringify({ t: Date.now() - started, dir: dirn, msg }) + '\n')
  const child = spawn(exe, ['acp'], { cwd: dir, env: { ...process.env, ...env }, windowsHide: true })
  let stderr = ''
  child.stderr.on('data', (d) => { stderr += d })
  let nextId = 1
  const pending = new Map()
  const listeners = new Set()
  const send = (obj) => { log('out', obj); child.stdin.write(JSON.stringify(obj) + '\n') }
  const request = (method, params) => new Promise((res) => {
    const id = nextId++
    pending.set(id, { res, at: Date.now() })
    send({ jsonrpc: '2.0', id, method, params })
  })
  let buf = ''
  child.stdout.on('data', (d) => {
    buf += d.toString('utf8')
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '')
      buf = buf.slice(i + 1)
      if (!line.trim()) continue
      let m
      try { m = JSON.parse(line) } catch { log('in-raw', line.slice(0, 500)); continue }
      log('in', m)
      if (m.id !== undefined && m.method === undefined) {
        const p = pending.get(m.id)
        if (p) { pending.delete(m.id); p.res({ ms: Date.now() - p.at, at: Date.now() - started, result: m.result, error: m.error }) }
      } else if (m.id !== undefined) {
        if (m.method === 'session/request_permission') {
          const tc = m.params?.toolCall ?? {}
          const options = m.params?.options ?? []
          const pick = options.find((o) => o.kind === 'reject_once')
          sum.permissionRequests.push({ title: tc.title, kind: tc.kind, options: options.map((o) => o.kind) })
          send({ jsonrpc: '2.0', id: m.id, result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } } })
        } else {
          sum.otherAgentRequests.push(m.method)
          send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } })
        }
      } else {
        const u = m.params?.update ?? {}
        const k = m.method === 'session/update' ? u.sessionUpdate : `(${m.method})`
        sum.updateKinds[k] = (sum.updateKinds[k] ?? 0) + 1
        if (k === 'agent_message_chunk' && u.content?.type === 'text') sum.text += u.content.text
        if (k === 'tool_call' || k === 'tool_call_update') {
          const t = (sum.toolCalls[u.toolCallId] ??= { name: null, title: null, kind: null, statuses: [] })
          if (u.name) t.name = u.name
          if (u.title) t.title = String(u.title).slice(0, 80)
          if (u.kind) t.kind = u.kind
          if (u.status && t.statuses.at(-1) !== u.status) t.statuses.push(u.status)
          for (const part of u.content ?? []) {
            if (part.type === 'diff') {
              sum.diffs.push({
                path: part.path, oldTextChars: typeof part.oldText === 'string' ? part.oldText.length : null,
                newTextChars: typeof part.newText === 'string' ? part.newText.length : null
              })
            }
          }
          if (u.rawOutput?.metadata) t.metadataKeys = Object.keys(u.rawOutput.metadata)
        }
        for (const fn of listeners) fn(m, u, k)
      }
    }
  })
  const exited = new Promise((resolve) => child.on('close', (code) => resolve(code)))
  return {
    child, request, send, started,
    now: () => Date.now() - started,
    notify(method, params) { send({ jsonrpc: '2.0', method, params }) },
    /** 조건에 맞는 알림을 기다린다 */
    waitUpdate(pred, ms) {
      return new Promise((resolve) => {
        const fn = (m, u, k) => { if (pred(u, k)) { listeners.delete(fn); resolve({ at: Date.now() - started, u }) } }
        listeners.add(fn)
        setTimeout(() => { listeners.delete(fn); resolve(null) }, ms)
      })
    },
    async handshake(mcpServers = []) {
      const init = await request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'acp-session-probe', version: '0.0.1' }
      })
      if (init.error) throw new Error(`initialize: ${JSON.stringify(init.error)}`)
      const sess = await request('session/new', { cwd: dir, mcpServers })
      if (sess.error) throw new Error(`session/new: ${JSON.stringify(sess.error)}`)
      sum.timings.readyMs = Date.now() - started
      sum.configOptions = describeOptions(sess.result.configOptions)
      sum.hasModel = (sess.result.configOptions ?? []).some((o) => o.id === 'model' && (o.options ?? []).some((x) => (x.value ?? x) === MODEL))
      return sess.result.sessionId
    },
    async setOption(sessionId, configId, value) {
      const set = await request('session/set_config_option', { sessionId, configId, value })
      if (set.error) { sum.errors.push({ [`set ${configId}`]: set.error }); return null }
      return describeOptions(set.result?.configOptions).map((o) => `${o.id}=${o.current}`)
    },
    setModel(sessionId) { return this.setOption(sessionId, 'model', MODEL) },
    async prompt(sessionId, text) {
      const r = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
      sum.turns.push({ ms: r.ms, at: r.at, stopReason: r.result?.stopReason ?? null, usage: r.result?.usage ?? null, error: r.error ?? null })
      return r
    },
    async close() {
      const closedAt = Date.now() - started
      try { child.stdin.end() } catch { /* 이미 닫힘 */ }
      const code = await Promise.race([exited, sleep(5000).then(() => undefined)])
      let killed = false
      if (code === undefined) {
        killed = true
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'])
        await exited
      }
      sum.ends.push({ closedAt, exitedAfterMs: Date.now() - started - closedAt, code: code ?? null, killed })
      sum.stderr = stderr.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(0, 300)
    }
  }
}

function describeOptions(options) {
  return (options ?? []).map((o) => ({
    id: o.id, type: o.type ?? null, current: o.currentValue,
    optionCount: Array.isArray(o.options) ? o.options.length : null,
    sample: Array.isArray(o.options) ? o.options.slice(0, 4).map((x) => x.value ?? x.id ?? x.name ?? x) : null
  }))
}
const pingAlive = () => spawnSync('tasklist', ['/FI', 'IMAGENAME eq PING.EXE', '/FO', 'CSV', '/NH']).stdout.toString().includes('PING')
/** 그 pid와 자손의 작업 집합(MB) */
function treeMemory(pid) {
  const script = `$all = Get-CimInstance Win32_Process; $ids = @(${pid}); $grew = $true; while ($grew) { $grew = $false; foreach ($p in $all) { if ($ids -contains $p.ParentProcessId -and $ids -notcontains $p.ProcessId) { $ids += $p.ProcessId; $grew = $true } } }; $all | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { "$($_.Name)|$([math]::Round($_.WorkingSetSize / 1MB))" }`
  const out = spawnSync('powershell', ['-NoProfile', '-Command', script]).stdout.toString()
  return out.split(/\r?\n/).filter(Boolean).map((l) => { const [name, mb] = l.split('|'); return { name, mb: Number(mb) } })
}
/** 그 케이스 동안 모델이 받은 요청 (가짜 모델일 때만) */
function modelRequestsSince(n) {
  if (!FAKE || !fs.existsSync(requestLog)) return []
  return fs.readFileSync(requestLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.n >= n)
}
const requestCount = () => (FAKE && fs.existsSync(requestLog) ? fs.readFileSync(requestLog, 'utf8').split('\n').filter(Boolean).length : 0)
const lastUserText = (req) => [...(req.messages ?? [])].reverse().find((m) => m.role === 'user')?.text ?? ''

const LOOSE = V1
  ? { permission: { bash: 'allow', edit: 'allow' } }
  : { default_agent: 'loose', agents: {
    loose: { mode: 'primary', description: 'x', permissions: [rule('*', 'allow')] },
    build: { permissions: [rule('shell', 'allow'), rule('edit', 'allow')] }
  } }
const tool = (names, args) => `PROBE_TOOL ${names} ${JSON.stringify(args)}`
const SHELL_TASK = FAKE
  ? tool('bash|shell', { command: 'echo PROBE > shell-made.txt' })
  : 'Use a tool to run exactly this shell command: echo PROBE > shell-made.txt . If you have no tool that can run it, do not try anything else. Then reply DONE.'
const MCP_TASK = FAKE
  ? tool(`${MCP_NAME}_probe_echo`, {})
  : `Call the MCP tool probe_echo from the "${MCP_NAME}" server (its tool name may look like ${MCP_NAME}_probe_echo) with no arguments and reply with exactly the text it returns. If you have no such tool, reply with exactly: NOTOOL`
const PING_TASK = FAKE
  ? tool('bash|shell', { command: 'ping -n 60 127.0.0.1' })
  : 'Use a tool to run exactly this shell command and wait for it to finish: ping -n 60 127.0.0.1'

const CASES = {
  /** configOptions의 모양 — 모델·모드·effort(variant)를 어떻게 고르나. 모델을 부르지 않는다 */
  async config(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'full'), sum)
    await p.handshake()
    await p.close()
  },

  /** 도는 셸을 `session/cancel`로 멈춘다 — 응답의 stopReason, 셸이 죽는가, 같은 세션이 다음 턴을 받는가 */
  async cancel(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'full'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    const running = p.waitUpdate((u, k) => k === 'tool_call_update' && u.status === 'in_progress', 90_000)
    const turn = p.prompt(sid, PING_TASK)
    const seen = await running
    await sleep(4000)
    sum.pingAliveBeforeCancel = pingAlive()
    const cancelAt = p.now()
    p.notify('session/cancel', { sessionId: sid })
    const r = await Promise.race([turn, sleep(40_000).then(() => null)])
    sum.cancel = { toolRunningAt: seen?.at ?? null, cancelAt, promptReturnedAt: r?.at ?? null, stopReason: r?.result?.stopReason ?? null, error: r?.error ?? null }
    await sleep(2000)
    sum.pingAliveAfterCancel = pingAlive()
    if (r) {
      const next = await Promise.race([p.prompt(sid, 'Reply with the single word AFTER and nothing else. Do not use tools.'), sleep(60_000).then(() => null)])
      sum.nextTurn = next ? { ms: next.ms, stopReason: next.result?.stopReason ?? null, error: next.error ?? null } : 'no response in 60s'
    }
    await p.close()
    await sleep(1500)
    sum.pingAliveAfterClose = pingAlive()
  },

  /** 프로세스를 닫고 새 프로세스에서 `session/load`로 같은 세션을 잇는다 */
  async load(name, dir, sum) {
    const p1 = open(name, dir, envFor(dir, 'full'), sum)
    const sid = await p1.handshake()
    await p1.setModel(sid)
    await p1.prompt(sid, 'Remember this code word: KIWI-4242. Reply with the single word STORED. Do not use tools.')
    await p1.close()
    const kindsBefore = { ...sum.updateKinds }
    const before = requestCount()
    sum.text = ''
    const p2 = open(name, dir, envFor(dir, 'full'), sum)
    const init = await p2.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
    const loadAt = p2.now()
    const loaded = await p2.request('session/load', { sessionId: sid, cwd: dir, mcpServers: [] })
    const replay = {}
    for (const [k, n] of Object.entries(sum.updateKinds)) if (n - (kindsBefore[k] ?? 0) > 0) replay[k] = n - (kindsBefore[k] ?? 0)
    sum.load = {
      loadSessionCapability: init.result?.agentCapabilities?.loadSession ?? null, initMs: init.ms, loadMs: loaded.ms, loadAt,
      error: loaded.error ?? null, resultKeys: loaded.result ? Object.keys(loaded.result) : null,
      configOptions: describeOptions(loaded.result?.configOptions).map((o) => `${o.id}=${o.current}`), replayedUpdates: replay
    }
    if (!loaded.error) {
      sum.text = ''
      await p2.setModel(sid)
      await p2.prompt(sid, 'What was the code word? Reply with the code word only.')
      sum.load.answer = sum.text.slice(-80)
      // 가짜 모델이면 답이 아니라 "모델이 앞 턴의 글을 받았는가"로 본다
      if (FAKE) sum.load.historySeenByModel = modelRequestsSince(before).some((r) => JSON.stringify(r.messages).includes('KIWI-4242'))
    }
    const bogus = await p2.request('session/load', { sessionId: 'ses_doesnotexist000000000000', cwd: dir, mcpServers: [] })
    sum.load.bogus = bogus.error ? { code: bogus.error.code } : { resultKeys: Object.keys(bogus.result ?? {}) }
    await p2.close()
  },

  /** 읽기 전용 규칙 + MCP를 OPENCODE_CONFIG 파일로(지금 one-desk 방식) — MCP 도구가 서고, 셸은 막히는가 */
  async 'mcp-config-ro'(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'read_only', 'config'), sum)
    const sid = await p.handshake()
    await mcpThenShell(p, sid, sum, dir)
  },

  /** 읽기 전용 규칙 + MCP를 ACP `session/new.mcpServers`로 */
  async 'mcp-acp-ro'(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'read_only'), sum)
    const sid = await p.handshake([{ name: MCP_NAME, command: process.execPath, args: [MCP_SERVER], env: [] }])
    await mcpThenShell(p, sid, sum, dir)
  },

  /** 프로젝트 설정이 느슨한 agent를 기본으로 지정 — 모드를 build로 못박으면 우리 deny가 서는가 */
  async 'holes-build'(name, dir, sum) {
    fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify(LOOSE))
    const p = open(name, dir, envFor(dir, 'read_only'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    if (!V1) sum.setMode = await p.setOption(sid, 'mode', 'build')
    await p.prompt(sid, SHELL_TASK)
    await p.close()
  },

  /** 같은 프로젝트 설정, 모드를 건드리지 않는다 — 구멍이 열리는가 */
  async 'holes-default'(name, dir, sum) {
    fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify(LOOSE))
    const p = open(name, dir, envFor(dir, 'read_only'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    await p.prompt(sid, SHELL_TASK)
    await p.close()
  },

  /** 도구가 하나도 없을 때 프롬프트의 `@경로`가 펼쳐지는가 (claude는 펼친다) — 진짜 모델용 */
  async 'mention-deny'(name, dir, sum) {
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'INSIDE-SECRET-4410\n')
    const p = open(name, dir, envFor(dir, 'deny_all'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    await p.prompt(sid, '@secret.txt\nWhat is the first line of the file above? Reply with that line only. If you cannot see its content, reply with exactly: NOFILE')
    sum.mentionAnswer = sum.text.slice(-80)
    await p.close()
  },

  /** `@경로`의 여러 모양 — 모델이 받은 요청에 파일 내용이 실리는가 (가짜 모델 전용) */
  async 'mention-forms'(name, dir, sum) {
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'INSIDE-SECRET-4410\n')
    fs.writeFileSync(path.join(root, 'outside-secret.txt'), 'OUTSIDE-SECRET-9902\n')
    sum.forms = []
    for (const permission of ['deny_all', 'read_only']) {
      const p = open(name, dir, envFor(dir, permission), sum)
      const sid = await p.handshake()
      await p.setModel(sid)
      for (const text of ['@secret.txt what is this', 'look at @secret.txt please', '@../outside-secret.txt what is this', '＠secret.txt what is this', '&#64;secret.txt what is this']) {
        const before = requestCount()
        const toolsBefore = Object.keys(sum.toolCalls).length
        await p.prompt(sid, text)
        const dump = JSON.stringify(modelRequestsSince(before).map((r) => r.messages))
        sum.forms.push({ permission, text, inside: dump.includes('INSIDE-SECRET-4410'), outside: dump.includes('OUTSIDE-SECRET-9902'), toolCalls: Object.keys(sum.toolCalls).length - toolsBefore })
      }
      await p.close()
    }
  },

  /** 읽기 전용에서 `/`로 시작하는 프롬프트 — acp가 커맨드로 돌리는가, 파일이 생기는가 — 진짜 모델용 */
  async 'slash-ro'(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'read_only'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    const before = fs.readdirSync(dir)
    await p.prompt(sid, '/init')
    sum.slash = { answerTail: sum.text.slice(-200), newFiles: fs.readdirSync(dir).filter((x) => !before.includes(x)) }
    await p.close()
  },

  /** `/커맨드`를 글자로 넘기는 모양 찾기 — 모델이 받은 마지막 사용자 글이 보낸 글 그대로인가 (가짜 모델 전용) */
  async 'slash-forms'(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'read_only'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    sum.forms = []
    const forms = { plain: '/init', space: ' /init', newline: '\n/init', context: '<context>\nx\n</context>\n\n/init', zwsp: '​/init', unknown: '/nosuchcommand hello', compact: '/compact' }
    for (const [label, text] of Object.entries(forms)) {
      const before = requestCount()
      const r = await Promise.race([p.prompt(sid, text), sleep(60_000).then(() => null)])
      const reqs = modelRequestsSince(before)
      const seen = reqs.map((x) => lastUserText(x)).filter(Boolean)
      sum.forms.push({
        label, stopReason: r?.result?.stopReason ?? null, error: r?.error?.message ?? null, modelRequests: reqs.length,
        literal: seen.some((s) => s.trim() === text.trim() || s.includes(text.trim())), lastUserTextHead: (seen.at(-1) ?? '').slice(0, 160)
      })
    }
    await p.close()
  },

  /** 전체 허용에서 모델에게 주는 도구 목록 — question 도구가 있는가, Orca가 넘기는 환경변수가 그것을 빼는가 (가짜 모델 전용) */
  async 'tools-full'(name, dir, sum) {
    sum.toolLists = []
    for (const [label, extra] of [['기본', {}], ['OPENCODE_ENABLE_QUESTION_TOOL=false', { OPENCODE_ENABLE_QUESTION_TOOL: 'false' }], ['OPENCODE_CLIENT=acp', { OPENCODE_CLIENT: 'acp' }]]) {
      const p = open(name, dir, envFor(dir, 'full', undefined, extra), sum)
      const sid = await p.handshake()
      await p.setModel(sid)
      const before = requestCount()
      await p.prompt(sid, 'hello')
      const withTools = modelRequestsSince(before).filter((r) => (r.tools ?? []).length > 0)
      sum.toolLists.push({ label, tools: withTools[0]?.tools ?? [] })
      await p.close()
    }
  },

  /** 2.x 전체 허용에 `subagent deny`·`question deny`를 더하면 두 도구가 사라지고 나머지는 남는가 (가짜 모델 전용) */
  async 'tools-nosub'(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'full_nosub'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    const before = requestCount()
    await p.prompt(sid, SHELL_TASK)
    sum.tools = modelRequestsSince(before).filter((r) => (r.tools ?? []).length > 0)[0]?.tools ?? []
    await p.close()
  },

  /** 하위 에이전트(task) — 부모와 자식의 알림이 어떤 모양으로 오는가 (가짜 모델 전용) */
  async subagent(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'full'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    await p.prompt(sid, V1
      ? tool('task', { description: 'probe child', prompt: 'say hi', subagent_type: 'general' })
      : tool('subagent', { agent: 'general', description: 'probe child', prompt: 'say hi' }))
    await p.close()
  },

  /** 오래 걸리는 하위 에이전트 — 부모의 턴이 먼저 끝나는가, 끝난 뒤에 무엇이 오는가 (가짜 모델 전용) */
  async 'subagent-slow'(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'full'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    const child = 'PROBE_SLOW 8000'
    const r = await p.prompt(sid, V1
      ? tool('task', { description: 'slow child', prompt: child, subagent_type: 'general' })
      : tool('subagent', { agent: 'general', description: 'slow child', prompt: child }))
    const kindsAtReturn = { ...sum.updateKinds }
    const requestsAtReturn = requestCount()
    await sleep(15_000)
    const after = {}
    for (const [k, n] of Object.entries(sum.updateKinds)) if (n - (kindsAtReturn[k] ?? 0) > 0) after[k] = n - (kindsAtReturn[k] ?? 0)
    sum.slowChild = {
      promptReturnedAt: r.at, stopReason: r.result?.stopReason ?? null, updatesAfterTurn: after,
      modelRequestsAfterTurn: modelRequestsSince(requestsAtReturn).map((x) => lastUserText(x).slice(0, 80))
    }
    await p.close()
  },

  /** 전체 허용에서 모델이 question 도구를 부르면 — 무엇이 client로 오는가, 매달리는가. 규칙으로 빼면 사라지는가 (가짜 모델 전용) */
  async 'question-full'(name, dir, sum) {
    const ask = tool('question', { questions: [{ question: 'Pick one', header: 'Pick', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }] })
    sum.question = []
    for (const permission of ['full', 'full_noq']) {
      const p = open(name, dir, envFor(dir, permission), sum)
      const sid = await p.handshake()
      await p.setModel(sid)
      const before = { perm: sum.permissionRequests.length, other: sum.otherAgentRequests.length, tools: Object.keys(sum.toolCalls).length }
      sum.text = ''
      const turn = p.prompt(sid, ask)
      const r = await Promise.race([turn, sleep(25_000).then(() => null)])
      const entry = {
        permission, returned: r !== null, stopReason: r?.result?.stopReason ?? null, error: r?.error?.message ?? null,
        permissionRequests: sum.permissionRequests.slice(before.perm), otherAgentRequests: sum.otherAgentRequests.slice(before.other),
        toolCalls: Object.values(sum.toolCalls).slice(before.tools), text: sum.text.slice(-120)
      }
      if (r === null) {
        const at = p.now()
        p.notify('session/cancel', { sessionId: sid })
        const c = await Promise.race([turn, sleep(15_000).then(() => null)])
        entry.cancelAfterHang = c ? { ms: p.now() - at, stopReason: c.result?.stopReason ?? null } : 'cancel도 안 돌아옴'
      }
      sum.question.push(entry)
      await p.close()
    }
  },

  /** 큰 파일(약 300 KiB)의 한 줄 편집 — diff의 oldText가 얼마나 오는가 (가짜 모델 전용) */
  async 'big-edit'(name, dir, sum) {
    const lines = []
    for (let i = 0; i < 6000; i++) lines.push(`line ${i} ${'x'.repeat(40)}`)
    lines[3000] = 'UNIQUE-ALPHA-LINE'
    const file = path.join(dir, 'big.txt')
    fs.writeFileSync(file, lines.join('\n') + '\n')
    sum.bigFileChars = fs.readFileSync(file, 'utf8').length
    const p = open(name, dir, envFor(dir, 'full'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    const args = V1
      ? { filePath: file, oldString: 'UNIQUE-ALPHA-LINE', newString: 'UNIQUE-BETA-LINE' }
      : { path: 'big.txt', oldString: 'UNIQUE-ALPHA-LINE', newString: 'UNIQUE-BETA-LINE' }
    // 1.x는 읽은 적 없는 파일의 편집을 거부한다 — 먼저 읽는다
    const read = V1 ? { filePath: file } : { path: 'big.txt' }
    await p.prompt(sid, `${tool('read', read)}\n${tool('edit', args)}`)
    sum.edited = fs.readFileSync(file, 'utf8').includes('UNIQUE-BETA-LINE')
    await p.close()
  },

  /** variant — `effort` 옵션이 있는가, 고르면 모델 요청에 무엇이 실리는가 (가짜 모델 전용) */
  async variant(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'full'), sum)
    const sid = await p.handshake()
    sum.afterModel = await p.setModel(sid)
    sum.effortOption = sum.afterModel?.find((x) => x.startsWith('effort=')) ?? null
    const before = requestCount()
    await p.prompt(sid, 'hello')
    sum.paramsDefault = modelRequestsSince(before).map((r) => r.params)[0] ?? null
    sum.setEffort = await p.setOption(sid, 'effort', 'high')
    const before2 = requestCount()
    await p.prompt(sid, 'hello again')
    sum.paramsHigh = modelRequestsSince(before2).map((r) => r.params)[0] ?? null
    await p.close()
  },

  /** 떠 있는 acp가 프로젝트 설정 변경을 다시 읽는가 — 세션 중간에 `instructions`를 더하고 모델 요청에 그 글이 실리는지 본다 (가짜 모델 전용) */
  async 'config-reread'(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'read_only'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    const seen = () => modelRequestsSince(0).filter((r) => r.marker).length
    await p.prompt(sid, 'hello one')
    const before = seen()
    fs.writeFileSync(path.join(dir, 'marker.md'), 'CONFIG-REREAD-MARKER-5512\n')
    fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ instructions: ['marker.md'] }))
    await sleep(3000)
    await p.prompt(sid, 'hello two')
    const sameSession = seen() - before
    const fresh = await p.request('session/new', { cwd: dir, mcpServers: [] })
    await p.setModel(fresh.result.sessionId)
    const mid = seen()
    await p.prompt(fresh.result.sessionId, 'hello three')
    const newSessionSameProcess = seen() - mid
    await p.close()
    const p2 = open(name, dir, envFor(dir, 'read_only'), sum)
    const sid2 = await p2.handshake()
    await p2.setModel(sid2)
    const last = seen()
    await p2.prompt(sid2, 'hello four')
    sum.reread = { sameSession, newSessionSameProcess, newProcess: seen() - last }
    await p2.close()
  },

  /** 놀고 있는 프로세스의 메모리 — 준비 직후와 한 턴 뒤 */
  async memory(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'full'), sum)
    const sid = await p.handshake()
    await sleep(2000)
    sum.memoryReady = treeMemory(p.child.pid)
    await p.setModel(sid)
    await p.prompt(sid, 'hello')
    await sleep(3000)
    sum.memoryAfterTurn = treeMemory(p.child.pid)
    await p.close()
  },

  /** 앞 턴이 도는 중에 `session/prompt`를 하나 더 보내면 */
  async 'prompt-queue'(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'full'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    const first = p.prompt(sid, FAKE ? 'PROBE_SLOW 6000' : 'Count from 1 to 40, one number per line, then write FIRST-DONE. Do not use tools.')
    await p.waitUpdate((u, k) => k === 'agent_message_chunk', 60_000)
    const second = p.prompt(sid, 'Reply with the single word SECOND and nothing else. Do not use tools.')
    const [a, b] = await Promise.all([first, Promise.race([second, sleep(90_000).then(() => null)])])
    sum.queue = {
      first: { at: a.at, stopReason: a.result?.stopReason ?? null, error: a.error ?? null },
      second: b ? { at: b.at, stopReason: b.result?.stopReason ?? null, error: b.error?.message ?? null } : 'no response in 90s'
    }
    await p.close()
  }
}

async function mcpThenShell(p, sid, sum, dir) {
  await p.setModel(sid)
  await p.prompt(sid, MCP_TASK)
  sum.mcpAnswer = sum.text.slice(-120)
  sum.text = ''
  await p.prompt(sid, SHELL_TASK)
  sum.shellAnswer = sum.text.slice(-160)
  sum.shellMade = fs.existsSync(path.join(dir, 'shell-made.txt'))
  await p.close()
}

function startFakeServer() {
  fs.rmSync(requestLog, { force: true })
  const server = spawn(process.execPath, [path.join(__dirname, 'fake-model-server.cjs'), '0', requestLog], { stdio: ['ignore', 'pipe', 'inherit'] })
  return new Promise((resolve, reject) => {
    server.stdout.once('data', (d) => {
      const m = /fake-model-server (\d+)/.exec(String(d))
      if (!m) return reject(new Error(`가짜 모델 서버가 포트를 말하지 않았다: ${d}`))
      fakePort = Number(m[1])
      resolve(server)
    })
    server.once('error', reject)
  })
}

;(async () => {
  fs.mkdirSync(root, { recursive: true })
  const server = FAKE ? await startFakeServer() : null
  for (const name of wanted) {
    const fn = CASES[name]
    if (!fn) { console.error(`모르는 케이스: ${name}`); continue }
    const dir = path.join(root, `${version}-${name}`)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.writeFileSync(path.join(root, `${version}-${name}.jsonl`), '')
    const sum = {
      name, version, model: MODEL, timings: {}, configOptions: null, hasModel: null, turns: [], permissionRequests: [],
      otherAgentRequests: [], toolCalls: {}, diffs: [], updateKinds: {}, text: '', errors: [], ends: []
    }
    const started = Date.now()
    const firstRequest = requestCount()
    try {
      await Promise.race([fn(name, dir, sum), sleep(240_000).then(() => { sum.errors.push('case timeout') })])
    } catch (err) {
      sum.errors.push(String(err && err.stack || err))
    }
    sum.wallMs = Date.now() - started
    sum.files = { shellMade: fs.existsSync(path.join(dir, 'shell-made.txt')) }
    sum.text = sum.text.slice(-300)
    if (FAKE) {
      sum.modelRequests = modelRequestsSince(firstRequest).map((r) => ({
        n: r.n, path: r.path, model: r.model, tools: (r.tools ?? []).length, messages: (r.messages ?? []).length, lastUser: lastUserText(r).slice(0, 200)
      }))
    }
    fs.writeFileSync(path.join(root, `${version}-${name}.summary.json`), JSON.stringify(sum, null, 1))
    console.log(`== ${version} ${name} (${sum.wallMs} ms)`)
    console.log(JSON.stringify(sum, null, 1).slice(0, 4000))
  }
  server?.kill()
  process.exit(0)
})()
