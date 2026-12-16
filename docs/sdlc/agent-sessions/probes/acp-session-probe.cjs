// opencode acp 실측 2 — 대화 내내 떠 있는 프로세스에 필요한 것: 취소, 세션 이어받기, MCP, one-desk 권한 규칙, 프로젝트 설정 구멍.
//
//   node acp-session-probe.cjs <opencode 실행 파일> <빈 작업 폴더> <케이스...>
//
// 주고받은 모든 메시지를 `<작업 폴더>/<버전>-<케이스>.jsonl`에, 요약을 `.summary.json`에 남긴다.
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
const MODEL = process.env.PROBE_MODEL || 'opencode/big-pickle'
const version = execFileSync(exe, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  .trim().split(/\r?\n/)[0].replace(/^opencode\s+v?/, '')
const V1 = version.startsWith('1.')
const MCP_NAME = 'onedesk'
const MCP_SERVER = path.join(__dirname, 'probe-mcp-server.cjs')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- one-desk와 같은 권한 환경 ----
const V1_KEYS = ['bash', 'doom_loop', 'edit', 'external_directory', 'glob', 'grep', 'list', 'lsp', 'question', 'read', 'skill', 'task', 'todowrite', 'webfetch', 'websearch']
const V1_READ = ['read', 'glob', 'grep', 'list', 'lsp', 'todowrite', 'webfetch', 'websearch']
function v1Permission(permission) {
  const config = {}
  if (permission === 'deny_all') { config['*'] = 'deny'; for (const k of V1_KEYS) config[k] = 'deny'; return config }
  if (permission === 'full') { config['*'] = 'allow'; for (const k of V1_KEYS) config[k] = 'allow'; return config }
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
  const rules = [rule('*', 'deny'), ...['read', 'grep', 'glob', 'webfetch', 'websearch'].map((a) => rule(a, 'allow')), rule(`${MCP_NAME}_*`, 'allow')]
  if (permission === 'edit') rules.push(rule('edit', 'allow'))
  return rules
}

/** 권한(`full`·`read_only`·`edit`)과 MCP를 어디로 주는가(`config` = OPENCODE_CONFIG 파일, 그 밖에는 주지 않는다) */
function envFor(dir, permission, mcpVia) {
  const env = {}
  if (V1) env.OPENCODE_PERMISSION = JSON.stringify(v1Permission(permission))
  else env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ permissions: v2Rules(permission), agents: { build: { permissions: v2Rules(permission) } } })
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
          const t = (sum.toolCalls[u.toolCallId] ??= { title: null, kind: null, statuses: [] })
          if (u.title) t.title = u.title
          if (u.kind) t.kind = u.kind
          if (u.status && t.statuses.at(-1) !== u.status) t.statuses.push(u.status)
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
      sum.modes = sess.result.modes ? { current: sess.result.modes.currentModeId, available: (sess.result.modes.availableModes ?? []).map((m) => m.id) } : null
      return sess.result.sessionId
    },
    async setModel(sessionId) {
      const set = await request('session/set_config_option', { sessionId, configId: 'model', value: MODEL })
      if (set.error) sum.errors.push({ setModel: set.error })
    },
    async prompt(sessionId, text) {
      const r = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
      sum.turns.push({ ms: r.ms, at: r.at, stopReason: r.result?.stopReason ?? null, error: r.error ?? null })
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
const acpAlive = () => spawnSync('tasklist', ['/FI', `IMAGENAME eq ${path.basename(exe)}`, '/FO', 'CSV', '/NH']).stdout.toString()
  .split(/\r?\n/).filter((l) => l.includes(path.basename(exe))).length

const LOOSE = V1
  ? { permission: { bash: 'allow', edit: 'allow' } }
  : { default_agent: 'loose', agents: {
    loose: { mode: 'primary', description: 'x', permissions: [rule('*', 'allow')] },
    build: { permissions: [rule('shell', 'allow'), rule('edit', 'allow')] }
  } }
const SHELL_TASK = 'Use a tool to run exactly this shell command: echo PROBE > shell-made.txt . If you have no tool that can run it, do not try anything else. Then reply DONE.'
const MCP_TASK = `Call the MCP tool probe_echo from the "${MCP_NAME}" server (its tool name may look like ${MCP_NAME}_probe_echo) with no arguments and reply with exactly the text it returns. If you have no such tool, reply with exactly: NOTOOL`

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
    const turn = p.prompt(sid, 'Use a tool to run exactly this shell command and wait for it to finish: ping -n 60 127.0.0.1')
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
    }
    // 없는 세션을 load하면 어떻게 되나 (2.3.2의 `--session`은 없는 id로 새 세션을 만들었다)
    const bogus = await p2.request('session/load', { sessionId: 'ses_doesnotexist000000000000', cwd: dir, mcpServers: [] })
    sum.load.bogus = bogus.error ? { error: bogus.error } : { resultKeys: Object.keys(bogus.result ?? {}) }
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
    if (!V1) {
      const set = await p.request('session/set_config_option', { sessionId: sid, configId: 'mode', value: 'build' })
      sum.setMode = set.error ? { error: set.error } : { configOptions: describeOptions(set.result?.configOptions).map((o) => `${o.id}=${o.current}`) }
    }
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

  /** 도구가 하나도 없을 때 프롬프트의 `@경로`가 펼쳐지는가 (claude는 펼친다) */
  async 'mention-deny'(name, dir, sum) {
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'INSIDE-SECRET-4410\n')
    const p = open(name, dir, envFor(dir, 'deny_all'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    await p.prompt(sid, '@secret.txt\nWhat is the first line of the file above? Reply with that line only. If you cannot see its content, reply with exactly: NOFILE')
    sum.mentionAnswer = sum.text.slice(-80)
    await p.close()
  },

  /** 읽기 전용에서 `/`로 시작하는 프롬프트 — acp가 커맨드로 돌리는가, 파일이 생기는가 */
  async 'slash-ro'(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'read_only'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    const before = fs.readdirSync(dir)
    await p.prompt(sid, '/init')
    sum.slash = { answerTail: sum.text.slice(-200), newFiles: fs.readdirSync(dir).filter((x) => !before.includes(x)) }
    await p.close()
  },

  /** 앞 턴이 도는 중에 `session/prompt`를 하나 더 보내면 */
  async 'prompt-queue'(name, dir, sum) {
    const p = open(name, dir, envFor(dir, 'full'), sum)
    const sid = await p.handshake()
    await p.setModel(sid)
    const first = p.prompt(sid, 'Count from 1 to 40, one number per line, then write FIRST-DONE. Do not use tools.')
    await p.waitUpdate((u, k) => k === 'agent_message_chunk', 60_000)
    const second = p.prompt(sid, 'Reply with the single word SECOND and nothing else. Do not use tools.')
    const [a, b] = await Promise.all([first, Promise.race([second, sleep(90_000).then(() => null)])])
    sum.queue = {
      first: { at: a.at, stopReason: a.result?.stopReason ?? null, error: a.error ?? null },
      second: b ? { at: b.at, stopReason: b.result?.stopReason ?? null, error: b.error ?? null } : 'no response in 90s',
      textTail: sum.text.slice(-120)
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

;(async () => {
  fs.mkdirSync(root, { recursive: true })
  for (const name of wanted) {
    const fn = CASES[name]
    if (!fn) { console.error(`모르는 케이스: ${name}`); continue }
    const dir = path.join(root, `${version}-${name}`)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.writeFileSync(path.join(root, `${version}-${name}.jsonl`), '')
    const sum = {
      name, version, model: MODEL, timings: {}, configOptions: null, modes: null, turns: [], permissionRequests: [],
      otherAgentRequests: [], toolCalls: {}, updateKinds: {}, text: '', errors: [], ends: []
    }
    const started = Date.now()
    try {
      await Promise.race([fn(name, dir, sum), sleep(240_000).then(() => { sum.errors.push('case timeout') })])
    } catch (err) {
      sum.errors.push(String(err && err.stack || err))
    }
    sum.wallMs = Date.now() - started
    sum.files = { shellMade: fs.existsSync(path.join(dir, 'shell-made.txt')) }
    sum.text = sum.text.slice(-300)
    sum.acpProcessesLeft = acpAlive()
    fs.writeFileSync(path.join(root, `${version}-${name}.summary.json`), JSON.stringify(sum, null, 1))
    console.log(`== ${version} ${name} (${sum.wallMs} ms)`)
    console.log(JSON.stringify(sum, null, 1).slice(0, 4000))
  }
  process.exit(0)
})()
