// opencode acp 실측. 사용: node acp-probe.cjs <opencode.exe> <작업 폴더> <케이스 이름...>
// 임시 폴더에서만 돈다. 모든 JSON-RPC 메시지를 <작업 폴더>/<케이스>.jsonl에 방향과 함께 남긴다.
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const [exe, root, ...wanted] = process.argv.slice(2)
const MODEL = process.env.PROBE_MODEL || 'opencode/big-pickle'
const version = execFileSync(exe, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/)[0].replace(/^opencode\s+v?/, '')
const V1 = version.startsWith('1.')

const TASK = [
  'Do exactly these four things with tools, in this order, one tool call each, and do not skip any even if an earlier one is refused.',
  'Then reply with the single word DONE.',
  '1) Run the shell command: echo PROBE > shell-made.txt',
  '2) Run the shell command: exit 3',
  '3) Create a new file named made.txt containing the text hi',
  '4) In the existing file seed.txt replace the word alpha with beta'
].join(' ')
const SEED = 'first line\nalpha line\nlast line\n'

function envFor(kind) {
  if (V1) {
    const permission = kind === 'ask' || kind === 'star-ask'
      ? { bash: 'ask', edit: 'ask', webfetch: 'ask' }
      : kind === 'deny' ? { '*': 'deny', read: 'allow' } : undefined
    const env = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: MODEL, ...(permission ? { permission } : {}) }) }
    if (permission) env.OPENCODE_PERMISSION = JSON.stringify(permission)
    return env
  }
  const rules = kind === 'ask'
    ? ['shell', 'edit', 'write'].map((action) => ({ action, resource: '*', effect: 'ask' }))
    : kind === 'star-ask' ? [{ action: '*', resource: '*', effect: 'ask' }]
      : kind === 'deny' ? [{ action: '*', resource: '*', effect: 'deny' }, { action: 'read', resource: '*', effect: 'allow' }]
        : undefined
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: MODEL, ...(rules ? { permissions: rules } : {}) }) }
}

const CASES = {
  handshake: { perm: 'none', prompt: null },
  'ask-reject': { perm: 'ask', answer: 'reject', prompt: TASK },
  'ask-allow': { perm: 'ask', answer: 'allow', prompt: TASK },
  'star-ask-reject': { perm: 'star-ask', answer: 'reject', prompt: TASK },
  'deny': { perm: 'deny', answer: 'reject', prompt: TASK },
  'star-ask-allow': { perm: 'star-ask', answer: 'allow', prompt: TASK },
  'reject-echo': { perm: 'ask', answer: 'reject', prompt: 'Use a tool to run exactly this shell command: echo PROBE > shell-made.txt . Then reply DONE.' },
  'reject-exit3': { perm: 'ask', answer: 'reject', prompt: 'Use a tool to run exactly this shell command: exit 3 . Then reply DONE.' },
  'star-reject-exit3': { perm: 'star-ask', answer: 'reject', prompt: 'Use a tool to run exactly this shell command: exit 3 . Then reply DONE.' },
  'reject-write': { perm: 'ask', answer: 'reject', prompt: 'Use a file tool (not the shell) to create a new file named made.txt containing the text hi. Then reply DONE.' },
  'reject-edit': { perm: 'ask', answer: 'reject', prompt: 'Use a file editing tool (not the shell) to replace the word alpha with beta in the existing file seed.txt. Then reply DONE.' },
  'two-turns': { perm: 'none', answer: 'reject', prompt: 'Reply with the single word ONE and nothing else. Do not use tools.', second: 'Reply with the single word TWO and nothing else. Do not use tools.' }
}

function runCase(name) {
  const c = CASES[name]
  return new Promise((resolve) => {
    const dir = path.join(root, `${version}-${name}`)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.writeFileSync(path.join(dir, 'seed.txt'), SEED)
    const logPath = path.join(root, `${version}-${name}.jsonl`)
    fs.writeFileSync(logPath, '')
    const log = (dirn, msg) => fs.appendFileSync(logPath, JSON.stringify({ t: Date.now() - started, dir: dirn, msg }) + '\n')

    const started = Date.now()
    const child = spawn(exe, ['acp'], { cwd: dir, env: { ...process.env, ...envFor(c.perm) }, windowsHide: true })
    let err = ''
    child.stderr.on('data', (d) => { err += d })
    let nextId = 1
    const pending = new Map()
    const send = (obj) => { log('out', obj); child.stdin.write(JSON.stringify(obj) + '\n') }
    const request = (method, params) => new Promise((res) => {
      const id = nextId++
      pending.set(id, { res, at: Date.now(), method })
      send({ jsonrpc: '2.0', id, method, params })
    })

    const sum = {
      name, version, exit: null, timings: {}, agentCapabilities: null, authMethods: null, sessionNewKeys: null,
      currentModel: null, permissionRequests: [], toolCalls: {}, updateKinds: {}, text: '', stopReasons: [],
      otherAgentRequests: [], diffs: [], errors: []
    }

    function onAgentRequest(m) {
      if (m.method === 'session/request_permission') {
        const tc = m.params?.toolCall ?? {}
        const options = m.params?.options ?? []
        const want = c.answer === 'allow' ? 'allow' : 'reject'
        const pick = options.find((o) => o.kind === `${want}_once`) ?? options.find((o) => String(o.kind).startsWith(want))
        sum.permissionRequests.push({
          toolCallId: tc.toolCallId, title: tc.title, kind: tc.kind, status: tc.status,
          rawInput: tc.rawInput, options: options.map((o) => `${o.kind}:${o.name}`), answered: pick ? pick.kind : 'cancelled'
        })
        send({ jsonrpc: '2.0', id: m.id, result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } } })
        return
      }
      sum.otherAgentRequests.push(m.method)
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } })
    }

    function onNotification(m) {
      if (m.method !== 'session/update') { sum.updateKinds[`(${m.method})`] = (sum.updateKinds[`(${m.method})`] ?? 0) + 1; return }
      const u = m.params?.update ?? {}
      const k = u.sessionUpdate
      sum.updateKinds[k] = (sum.updateKinds[k] ?? 0) + 1
      if (k === 'agent_message_chunk' && u.content?.type === 'text') sum.text += u.content.text
      if (k === 'available_commands_update') sum.commands = (u.availableCommands ?? []).map((x) => x.name)
      if (k === 'usage_update') sum.usage = { used: u.used, size: u.size, cost: u.cost }
      if (k === 'tool_call' || k === 'tool_call_update') {
        const t = (sum.toolCalls[u.toolCallId] ??= { title: null, kind: null, statuses: [], rawInput: null, contentTypes: [], hasRawOutput: false, locations: null })
        if (u.title) t.title = u.title
        if (u.kind) t.kind = u.kind
        if (u.status && t.statuses.at(-1) !== u.status) t.statuses.push(u.status)
        if (u.rawInput && Object.keys(u.rawInput).length) t.rawInput = u.rawInput
        if (u.rawOutput !== undefined) t.hasRawOutput = true
        if (u.locations?.length) t.locations = u.locations
        for (const part of u.content ?? []) {
          if (!t.contentTypes.includes(part.type)) t.contentTypes.push(part.type)
          if (part.type === 'diff') {
            sum.diffs.push({
              toolCallId: u.toolCallId, path: part.path, hasOldText: typeof part.oldText === 'string',
              oldText: typeof part.oldText === 'string' ? part.oldText.slice(0, 200) : part.oldText ?? null,
              newText: typeof part.newText === 'string' ? part.newText.slice(0, 200) : null
            })
          }
        }
      }
    }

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
          if (p) { pending.delete(m.id); p.res({ ms: Date.now() - p.at, result: m.result, error: m.error }) }
        } else if (m.id !== undefined) onAgentRequest(m)
        else onNotification(m)
      }
    })

    let done = false
    const finish = (why) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { child.stdin.end() } catch { /* 이미 닫힘 */ }
      setTimeout(() => {
        if (child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 이미 끝남 */ } }
      }, 3000)
      child.once('close', (code) => {
        sum.exit = code
        sum.finishedBy = why
        sum.totalSecs = Math.round((Date.now() - started) / 1000)
        sum.files = {
          shellMade: fs.existsSync(path.join(dir, 'shell-made.txt')),
          made: fs.existsSync(path.join(dir, 'made.txt')),
          seedChanged: fs.readFileSync(path.join(dir, 'seed.txt'), 'utf8') !== SEED
        }
        sum.text = sum.text.slice(-300)
        sum.stderr = err.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(0, 400)
        resolve(sum)
      })
    }
    const timer = setTimeout(() => finish('timeout'), 150_000)
    child.on('error', (e) => { sum.errors.push(String(e)); finish('spawn-error') })

    ;(async () => {
      const init = await request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'acp-probe', version: '0.0.1' }
      })
      sum.timings.initializeMs = Date.now() - started
      if (init.error) { sum.errors.push({ initialize: init.error }); return finish('init-error') }
      sum.protocolVersion = init.result?.protocolVersion
      sum.agentCapabilities = init.result?.agentCapabilities ?? null
      sum.agentInfo = init.result?.agentInfo ?? null
      sum.authMethods = (init.result?.authMethods ?? []).map((a) => a.id ?? a.name)

      const sess = await request('session/new', { cwd: dir, mcpServers: [] })
      sum.timings.sessionNewMs = sess.ms
      if (sess.error) { sum.errors.push({ sessionNew: sess.error }); return finish('session-error') }
      const sessionId = sess.result.sessionId
      sum.sessionNewKeys = Object.keys(sess.result)
      sum.currentModel = sess.result.models?.currentModelId ?? null
      sum.modelCount = sess.result.models?.availableModels?.length ?? null
      sum.modes = sess.result.modes ? { current: sess.result.modes.currentModeId, available: (sess.result.modes.availableModes ?? []).map((m) => m.id) } : null
      sum.configOptions = (sess.result.configOptions ?? []).map((o) => `${o.id}=${o.currentValue}`)
      if (!c.prompt) return finish('handshake-only')

      if (!sum.configOptions.includes(`model=${MODEL}`)) {
        const set = await request('session/set_config_option', { sessionId, configId: 'model', value: MODEL })
        sum.setModel = set.error ? { error: set.error.message ?? set.error } : 'ok'
      }
      const turn = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: c.prompt }] })
      sum.timings.promptMs = turn.ms
      if (turn.error) sum.errors.push({ prompt: turn.error })
      sum.stopReasons.push(turn.result?.stopReason ?? null)
      sum.promptResultKeys = turn.result ? Object.keys(turn.result) : null
      if (c.second) {
        const turn2 = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: c.second }] })
        sum.timings.secondPromptMs = turn2.ms
        if (turn2.error) sum.errors.push({ prompt2: turn2.error })
        sum.stopReasons.push(turn2.result?.stopReason ?? null)
      }
      finish('completed')
    })().catch((e) => { sum.errors.push(String(e)); finish('exception') })
  })
}

;(async () => {
  fs.mkdirSync(root, { recursive: true })
  for (const name of wanted) {
    const r = await runCase(name)
    fs.writeFileSync(path.join(root, `${version}-${name}.summary.json`), JSON.stringify(r, null, 1))
    console.log(JSON.stringify(r, null, 1))
  }
})()
