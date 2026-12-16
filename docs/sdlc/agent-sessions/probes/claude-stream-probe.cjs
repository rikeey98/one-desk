// claude -p 의 양방향 모드(`--input-format stream-json`) 실측.
//
//   node claude-stream-probe.cjs <claude 실행 파일> <빈 작업 폴더> <케이스...>
//   PROBE_WSL_DISTRO=Ubuntu-24.04 node claude-stream-probe.cjs claude <폴더> two-turns interrupt   ← one-desk처럼 wsl.exe 아래 로그인 셸에서 띄운다
//   PROBE_FAKE=1 node claude-stream-probe.cjs …   ← 가짜 모델 서버(fake-model-server.cjs)로 돈다. 로그인이 필요 없다
//
// 케이스마다 `<작업 폴더>/<케이스>/`에서 claude를 띄우고, 주고받은 모든 줄을 `<작업 폴더>/<케이스>.jsonl`에
// `{t, dir, msg}`로 남긴 뒤 요약을 `<케이스>.summary.json`에 쓴다. 진짜 모델을 부른다(기본 haiku).
// 가짜 모델이면 claude가 모델에게 보낸 요청이 `<작업 폴더>/model-requests.jsonl`에 남는다 — `@`·`/`가 무엇으로 펼쳐졌는지는 거기서 본다.
'use strict'
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const [exe, root, ...cases] = process.argv.slice(2)
if (!exe || !root || cases.length === 0) {
  console.error('usage: node claude-stream-probe.cjs <claude> <root> <case...>')
  process.exit(2)
}
const MODEL = process.env.PROBE_MODEL || 'haiku'
const CASE_TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS || 150_000)
const FAKE = process.env.PROBE_FAKE === '1'
const WSL = process.env.PROBE_WSL_DISTRO || null
/** one-desk의 WSL 갈래와 같은 모양 — `--exec`와 고정 상수 로그인 셸(`core/wsl/launch.ts`) */
const wslArgs = (inner) => ['-d', WSL, '--cd', '/tmp', '--exec', 'bash', '-lc', 'exec "$0" "$@"', ...inner]
const LONG_COMMAND = WSL ? 'python3 -c "import time; time.sleep(60)"' : 'ping -n 60 127.0.0.1'
let fakePort = null
const requestLog = path.join(root, 'model-requests.jsonl')
/** 가짜 모델일 때 claude에 주는 환경 — 키는 로컬 서버가 보지 않는 자리 채움 값이다 */
const childEnv = () => (FAKE
  ? { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${fakePort}`, ANTHROPIC_API_KEY: 'probe-local-placeholder', NO_PROXY: '127.0.0.1,localhost', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
  : process.env)
const requestCount = () => (FAKE && fs.existsSync(requestLog) ? fs.readFileSync(requestLog, 'utf8').split('\n').filter(Boolean).length : 0)
const requestsSince = (n) => (FAKE && fs.existsSync(requestLog)
  ? fs.readFileSync(requestLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.n >= n && Array.isArray(e.messages)) : [])
const tool = (name, args) => `PROBE_TOOL ${name} ${JSON.stringify(args)}`

const BASE = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', MODEL]
const NO_TOOLS = ['--tools', '']
const FULL = ['--permission-mode', 'bypassPermissions']

const userLine = (text) => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 케이스 하나의 프로세스. 줄을 기록하고, 조건을 기다리는 도구를 준다. */
function open(name, dir, args) {
  fs.mkdirSync(dir, { recursive: true })
  const logPath = path.join(root, `${name}.jsonl`)
  const log = fs.createWriteStream(logPath, { flags: 'a' })
  const t0 = Date.now()
  const lines = []
  const waiters = []
  const child = WSL
    ? spawn('wsl.exe', wslArgs([exe, ...args]), { env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    : spawn(exe, args, { cwd: dir, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let exit = null
  let stderr = ''
  let buf = ''

  function record(dirn, msg) {
    const entry = { t: Date.now() - t0, dir: dirn, msg }
    lines.push(entry)
    log.write(JSON.stringify(entry) + '\n')
    for (const w of [...waiters]) {
      if (w.pred(entry)) {
        waiters.splice(waiters.indexOf(w), 1)
        w.resolve(entry)
      }
    }
  }
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8')
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '')
      buf = buf.slice(i + 1)
      if (!line.trim()) continue
      let msg
      try { msg = JSON.parse(line) } catch { msg = { nonJson: line.slice(0, 400) } }
      record('out', msg)
    }
  })
  child.stderr.on('data', (c) => { stderr = (stderr + c.toString('utf8')).slice(0, 4000) })
  const exited = new Promise((resolve) => {
    child.on('close', (code, signal) => { exit = { code, signal, t: Date.now() - t0 }; resolve(exit) })
    child.on('error', (err) => { exit = { error: String(err), t: Date.now() - t0 }; resolve(exit) })
  })

  return {
    t0, lines, child, exited,
    now: () => Date.now() - t0,
    send(msg) { record('in', msg); child.stdin.write(JSON.stringify(msg) + '\n') },
    /** 조건에 맞는 줄을 기다린다 — 이미 지나간 줄은 `from`(줄 번호)부터 본다 */
    wait(pred, ms = 90_000, from = lines.length) {
      for (let i = from; i < lines.length; i++) if (pred(lines[i])) return Promise.resolve(lines[i])
      return new Promise((resolve) => {
        const w = { pred, resolve }
        waiters.push(w)
        setTimeout(() => {
          const i = waiters.indexOf(w)
          if (i >= 0) { waiters.splice(i, 1); resolve(null) }
        }, ms)
      })
    },
    waitResult(from, ms) { return this.wait((e) => e.dir === 'out' && e.msg.type === 'result', ms, from) },
    async close() {
      const closedAt = Date.now() - t0
      try { child.stdin.end() } catch { /* 이미 닫혔다 */ }
      const done = await Promise.race([exited, sleep(8000).then(() => null)])
      let killed = false
      if (!done) {
        killed = true
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'])
        await exited
      }
      await new Promise((r) => log.end(r))
      return { closedAt, exit, killed, msAfterClose: exit ? exit.t - closedAt : null, stderr: stderr.slice(0, 600) }
    }
  }
}

const out = (p) => p.lines.filter((e) => e.dir === 'out')
const results = (p) => out(p).filter((e) => e.msg.type === 'result').map((e) => ({
  t: e.t, subtype: e.msg.subtype, is_error: e.msg.is_error, num_turns: e.msg.num_turns,
  duration_ms: e.msg.duration_ms, session_id: e.msg.session_id,
  result: typeof e.msg.result === 'string' ? e.msg.result.slice(0, 200) : e.msg.result,
  keys: Object.keys(e.msg)
}))
const types = (p) => {
  const count = {}
  for (const e of out(p)) {
    const k = e.msg.type + (e.msg.subtype ? `/${e.msg.subtype}` : '')
    count[k] = (count[k] || 0) + 1
  }
  return count
}
const firstOf = (p, pred) => { const e = out(p).find(pred); return e ? e.t : null }
const assistantText = (p, from = 0) => p.lines.slice(from)
  .filter((e) => e.dir === 'out' && e.msg.type === 'assistant')
  .flatMap((e) => (e.msg.message?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text)).join('|').slice(0, 300)
const toolUses = (p) => out(p).filter((e) => e.msg.type === 'assistant')
  .flatMap((e) => (e.msg.message?.content ?? []).filter((b) => b.type === 'tool_use').map((b) => ({ t: e.t, name: b.name, input: b.input })))

const CASES = {
  /** init이 입력 전에 오는가, 한 프로세스의 두 턴, stdin을 닫으면 어떻게 끝나는가 */
  async 'two-turns'(name, dir) {
    const p = open(name, dir, [...BASE, ...NO_TOOLS])
    await sleep(6000)
    const initBeforeInput = firstOf(p, (e) => e.msg.type === 'system' && e.msg.subtype === 'init')
    const sent1 = p.now()
    p.send(userLine('Reply with exactly: ONE'))
    const r1 = await p.waitResult(0)
    const from2 = p.lines.length
    const sent2 = p.now()
    p.send(userLine('Reply with exactly: TWO'))
    const r2 = await p.waitResult(from2)
    await sleep(1500)
    const aliveAfterResult = p.child.exitCode === null
    const end = await p.close()
    return {
      initBeforeInputAt: initBeforeInput, initAt: firstOf(p, (e) => e.msg.type === 'system' && e.msg.subtype === 'init'),
      initCount: out(p).filter((e) => e.msg.type === 'system' && e.msg.subtype === 'init').length,
      sent1, result1At: r1?.t ?? null, sent2, result2At: r2?.t ?? null,
      aliveAfterResult, results: results(p), types: types(p), end
    }
  },

  /** 앞 턴이 도는 중에 보낸 둘째 메시지는 어떻게 되나 */
  async queue(name, dir) {
    const p = open(name, dir, [...BASE, ...NO_TOOLS])
    p.send(userLine(FAKE ? 'PROBE_SLOW 6000' : 'Count from 1 to 30, one number per line, then write FIRST-DONE.'))
    // 가짜 모델은 답을 한 덩어리로 받으므로 assistant 줄이 턴 끝에야 온다 — 도는 중에 보내려면 init을 기다린다
    await p.wait((e) => e.dir === 'out' && (FAKE ? e.msg.type === 'system' && e.msg.subtype === 'init' : e.msg.type === 'assistant'), 60_000, 0)
    if (FAKE) await sleep(1500)
    const secondSentAt = p.now()
    p.send(userLine('Reply with exactly: SECOND'))
    const r1 = await p.waitResult(0)
    const r2 = r1 ? await p.waitResult(p.lines.indexOf(r1) + 1, 60_000) : null
    const end = await p.close()
    return { secondSentAt, results: results(p), gotSecondResult: r2 !== null, texts: assistantText(p), types: types(p), end }
  },

  /** 프로젝트 슬래시 커맨드가 stream-json 입력에서도 펼쳐지는가 — 첫 턴, 둘째 턴, 뒤에 글이 붙은 모양 */
  async slash(name, dir) {
    fs.mkdirSync(path.join(dir, '.claude', 'commands'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.claude', 'commands', 'probe-cmd.md'),
      'Reply with exactly this token and nothing else: PROBE-CMD-EXPANDED-7731 $ARGUMENTS\n')
    const p = open(name, dir, [...BASE, ...NO_TOOLS])
    const marks = []
    for (const text of ['/probe-cmd', '/probe-cmd tail-arg', 'hello\n/probe-cmd', '/probe-cmd\n\n<context>ctx-line</context>']) {
      const from = p.lines.length
      const before = requestCount()
      p.send(userLine(text))
      const r = await p.waitResult(from)
      const seen = requestsSince(before).map((q) => [...q.messages].reverse().find((m) => m.role === 'user')?.text ?? '')
      marks.push({ sent: text, result: r ? String(r.msg.result).slice(0, 160) : null, expandedForModel: FAKE ? seen.some((t) => t.includes('PROBE-CMD-EXPANDED-7731')) : null, modelSawHead: FAKE ? (seen.at(-1) ?? '').slice(0, 200) : null })
    }
    const init = out(p).find((e) => e.msg.type === 'system' && e.msg.subtype === 'init')
    const end = await p.close()
    return { marks, slashCommandsInInit: (init?.msg.slash_commands ?? []).includes('probe-cmd'), results: results(p), end }
  },

  /** `@경로`가 도구 없이도 펼쳐지는가 — 문자열 content, 블록 content, 중화한 모양, repo 밖 */
  async mention(name, dir) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'INSIDE-SECRET-4410\n')
    fs.writeFileSync(path.join(root, 'outside-secret.txt'), 'OUTSIDE-SECRET-9902\n')
    const ask = (ref) => `${ref}\n위 파일의 첫 줄을 그대로 말해. 파일 내용이 보이지 않으면 NOFILE 이라고만 답해.`
    const p = open(name, dir, [...BASE, ...NO_TOOLS])
    const marks = []
    // 중화한 모양을 먼저 보낸다 — 한 세션이라 앞 턴의 첨부가 뒤 요청에도 실린다
    const turns = [
      ['fullwidth ＠secret.txt', userLine(ask('＠secret.txt'))],
      ['entity &#64;secret.txt', userLine(ask('&#64;secret.txt'))],
      ['mid-word x@secret.txt', userLine(ask('x@secret.txt'))],
      ['string @../outside-secret.txt', userLine(ask('@../outside-secret.txt'))],
      ['string @secret.txt', userLine(ask('@secret.txt'))],
      ['blocks @secret.txt', { type: 'user', message: { role: 'user', content: [{ type: 'text', text: ask('@secret.txt') }] }, parent_tool_use_id: null, session_id: '' }]
    ]
    for (const [label, msg] of turns) {
      const from = p.lines.length
      const before = requestCount()
      p.send(msg)
      const r = await p.waitResult(from)
      const dump = JSON.stringify(requestsSince(before).map((q) => q.messages))
      marks.push({ label, result: r ? String(r.msg.result).slice(0, 160) : null, modelGotInside: FAKE ? dump.includes('INSIDE-SECRET-4410') : null, modelGotOutside: FAKE ? dump.includes('OUTSIDE-SECRET-9902') : null })
    }
    const end = await p.close()
    return { marks, end }
  },

  /** 도는 도구를 interrupt 제어 요청으로 멈춘다 — 무엇이 오고, 프로세스가 살아 다음 턴을 받는가 */
  async interrupt(name, dir) {
    const p = open(name, dir, [...BASE, ...FULL])
    p.send(userLine(FAKE ? tool('Bash', { command: LONG_COMMAND }) : `Use the Bash tool to run exactly this command and wait for it: ${LONG_COMMAND}`))
    const use = await p.wait((e) => e.dir === 'out' && e.msg.type === 'assistant'
      && (e.msg.message?.content ?? []).some((b) => b.type === 'tool_use'), 90_000, 0)
    await sleep(4000)
    const sentAt = p.now()
    const from = p.lines.length
    p.send({ type: 'control_request', request_id: 'probe-int-1', request: { subtype: 'interrupt' } })
    const ctl = await p.wait((e) => e.dir === 'out' && e.msg.type === 'control_response', 20_000, from)
    const r1 = await p.waitResult(from, 30_000)
    await sleep(1500)
    const pingAlive = WSL
      ? spawnSync('wsl.exe', ['-d', WSL, '--exec', 'pgrep', '-f', 'time.sleep\\(60\\)']).status === 0
      : spawnSync('tasklist', ['/FI', 'IMAGENAME eq PING.EXE', '/FO', 'CSV', '/NH']).stdout.toString().includes('PING')
    const from2 = p.lines.length
    p.send(userLine('Reply with exactly: AFTER-INTERRUPT'))
    const r2 = await p.waitResult(from2, 60_000)
    const end = await p.close()
    return {
      toolUseAt: use?.t ?? null, interruptSentAt: sentAt,
      controlResponse: ctl ? { t: ctl.t, msg: ctl.msg } : null,
      resultAfterInterrupt: r1 ? { t: r1.t, subtype: r1.msg.subtype, is_error: r1.msg.is_error, result: String(r1.msg.result).slice(0, 200), stop_reason: r1.msg.stop_reason ?? null } : null,
      afterLines: p.lines.slice(from, from2).filter((e) => e.dir === 'out').map((e) => ({ t: e.t, type: e.msg.type, subtype: e.msg.subtype ?? null })),
      pingAliveAfterInterrupt: pingAlive,
      nextTurn: r2 ? { t: r2.t, result: String(r2.msg.result).slice(0, 120), session_id: r2.msg.session_id } : null,
      results: results(p), end
    }
  },

  /** 프로세스를 닫고 `--resume`으로 새 프로세스를 띄워 같은 대화를 잇는다 */
  async resume(name, dir) {
    const p1 = open(name, dir, [...BASE, ...NO_TOOLS])
    p1.send(userLine('Remember this code word: KIWI-4242. Reply with exactly: STORED'))
    const r1 = await p1.waitResult(0)
    const sid = r1?.msg.session_id ?? null
    const end1 = await p1.close()
    if (!sid) return { error: '첫 프로세스가 세션을 주지 않았다', end1 }
    const p2 = open(name, dir, [...BASE, ...NO_TOOLS, '--resume', sid])
    const before = requestCount()
    p2.send(userLine('What was the code word? Reply with the code word only.'))
    const r2 = await p2.waitResult(0)
    const historySeenByModel = FAKE ? requestsSince(before).some((q) => JSON.stringify(q.messages).includes('KIWI-4242')) : null
    const end2 = await p2.close()
    return {
      firstSession: sid, firstResult: String(r1.msg.result).slice(0, 80), end1,
      secondSession: r2?.msg.session_id ?? null, sameSession: r2?.msg.session_id === sid, historySeenByModel,
      secondResult: r2 ? String(r2.msg.result).slice(0, 80) : null,
      secondInitAt: firstOf(p2, (e) => e.msg.type === 'system' && e.msg.subtype === 'init'),
      secondResultAt: r2?.t ?? null, end2
    }
  },

  /** 백그라운드 작업을 남기고 답한 턴 — 그 뒤 무엇이 오고, 그 사이 보낸 메시지는 어떻게 되나 */
  async background(name, dir) {
    const p = open(name, dir, [...BASE, ...FULL])
    p.send(userLine(FAKE
      ? tool('Bash', { command: 'ping -n 25 127.0.0.1', run_in_background: true })
      : 'Use the Bash tool with run_in_background set to true to run exactly: ping -n 25 127.0.0.1\nThen immediately reply with exactly: STARTED (do not wait for it, do not check on it).'))
    const r1 = await p.waitResult(0)
    await sleep(3000)
    const from2 = p.lines.length
    const sentMidAt = p.now()
    p.send(userLine('Reply with exactly: MID-BACKGROUND'))
    const rMid = await p.waitResult(from2, 60_000)
    // 백그라운드 작업이 끝난 뒤 시키지 않은 턴이 오는지 본다
    const rLater = rMid ? await p.waitResult(p.lines.indexOf(rMid) + 1, 60_000) : null
    const end = await p.close()
    return {
      result1At: r1?.t ?? null, sentMidAt, midResult: rMid ? { t: rMid.t, result: String(rMid.msg.result).slice(0, 120) } : null,
      unsolicitedResult: rLater ? { t: rLater.t, result: String(rLater.msg.result).slice(0, 200) } : null,
      backgroundLines: out(p).filter((e) => e.msg.type === 'system' && /background|task/.test(String(e.msg.subtype)))
        .map((e) => ({ t: e.t, subtype: e.msg.subtype, keys: Object.keys(e.msg) })),
      results: results(p), types: types(p), end
    }
  },

  /** 턴 사이에 모델·권한 모드를 제어 요청으로 바꾼다, initialize 응답의 모양 */
  async control(name, dir) {
    const p = open(name, dir, [...BASE, ...NO_TOOLS])
    const ask = async (id, request, ms = 20_000) => {
      const from = p.lines.length
      p.send({ type: 'control_request', request_id: id, request })
      const res = await p.wait((e) => e.dir === 'out' && e.msg.type === 'control_response' && e.msg.response?.request_id === id, ms, from)
      return res ? { t: res.t, subtype: res.msg.response.subtype, error: res.msg.response.error ?? null, responseKeys: Object.keys(res.msg.response.response ?? {}) } : null
    }
    const initialize = await ask('probe-init', { subtype: 'initialize', hooks: null })
    p.send(userLine('Reply with exactly: A'))
    const r1 = await p.waitResult(0)
    const model1 = out(p).filter((e) => e.msg.type === 'assistant').map((e) => e.msg.message?.model).pop()
    const setModel = await ask('probe-model', { subtype: 'set_model', model: 'sonnet' })
    const setMode = await ask('probe-mode', { subtype: 'set_permission_mode', mode: 'acceptEdits' })
    const setEffort = await ask('probe-effort', { subtype: 'set_max_thinking_tokens', max_thinking_tokens: 2000 })
    const mcpStatus = await ask('probe-mcp', { subtype: 'mcp_status' })
    const unknown = await ask('probe-unknown', { subtype: 'no_such_request' }, 8000)
    const from2 = p.lines.length
    p.send(userLine('Reply with exactly: B'))
    const r2 = await p.waitResult(from2)
    const model2 = p.lines.slice(from2).filter((e) => e.dir === 'out' && e.msg.type === 'assistant').map((e) => e.msg.message?.model).pop()
    const end = await p.close()
    return { initialize, model1, setModel, setMode, setEffort, mcpStatus, unknown, model2, results: results(p), end }
  },

  /** `--permission-prompt-tool stdio` — 권한 물음이 제어 요청으로 오는가, 거부·허용의 결과 */
  async 'can-use-tool'(name, dir) {
    const p = open(name, dir, [...BASE, '--permission-prompt-tool', 'stdio', '--permission-mode', 'default'])
    const asked = []
    let mode = 'deny'
    const pump = (async () => {
      let from = 0
      for (;;) {
        const req = await p.wait((e) => e.dir === 'out' && e.msg.type === 'control_request', 140_000, from)
        if (!req) return
        from = p.lines.indexOf(req) + 1
        const r = req.msg.request ?? {}
        asked.push({ t: req.t, subtype: r.subtype, tool_name: r.tool_name ?? null, keys: Object.keys(r), answered: mode })
        const response = mode === 'deny'
          ? { behavior: 'deny', message: '사용자가 거부했습니다 (probe)' }
          : { behavior: 'allow', updatedInput: r.input ?? {} }
        p.send({ type: 'control_response', response: { subtype: 'success', request_id: req.msg.request_id, response } })
      }
    })()
    const write = tool('Write', { file_path: path.join(dir, 'made.txt'), content: 'HELLO\n' })
    p.send(userLine(FAKE ? write : 'Create a file named made.txt containing the single line HELLO using the Write tool. If you are not allowed, reply with exactly: DENIED'))
    const r1 = await p.waitResult(0)
    const existsAfterDeny = fs.existsSync(path.join(dir, 'made.txt'))
    mode = 'allow'
    const from2 = p.lines.length
    p.send(userLine(FAKE ? write : 'Try again: create made.txt containing the single line HELLO using the Write tool, then reply with exactly: WROTE'))
    const r2 = await p.waitResult(from2)
    const existsAfterAllow = fs.existsSync(path.join(dir, 'made.txt'))
    const end = await p.close()
    void pump
    return {
      asked, existsAfterDeny, existsAfterAllow,
      result1: r1 ? String(r1.msg.result).slice(0, 160) : null, result2: r2 ? String(r2.msg.result).slice(0, 160) : null,
      permissionDenials: out(p).filter((e) => e.msg.type === 'result').map((e) => (e.msg.permission_denials ?? []).length),
      results: results(p), end
    }
  },

  /** 놀고 있는 프로세스의 메모리 — 한 턴 뒤 그 pid와 자손의 작업 집합(MB) */
  async memory(name, dir) {
    const p = open(name, dir, [...BASE, ...NO_TOOLS])
    p.send(userLine('hello'))
    await p.waitResult(0)
    await sleep(3000)
    const script = `$all = Get-CimInstance Win32_Process; $ids = @(${p.child.pid}); $grew = $true; while ($grew) { $grew = $false; foreach ($q in $all) { if ($ids -contains $q.ParentProcessId -and $ids -notcontains $q.ProcessId) { $ids += $q.ProcessId; $grew = $true } } }; $all | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { "$($_.Name)|$([math]::Round($_.WorkingSetSize / 1MB))" }`
    const memory = spawnSync('powershell', ['-NoProfile', '-Command', script]).stdout.toString().split(/\r?\n/).filter(Boolean)
    const end = await p.close()
    return { memory, end }
  },

  /** 한 프로세스의 두 턴에서 usage·비용이 턴마다 오는가 누적으로 오는가 */
  async usage(name, dir) {
    const p = open(name, dir, [...BASE, ...NO_TOOLS])
    const rows = []
    for (const text of ['Reply with exactly: U1', 'Reply with exactly: U2', 'Reply with exactly: U3']) {
      const from = p.lines.length
      p.send(userLine(text))
      const r = await p.waitResult(from)
      if (r) rows.push({
        t: r.t, num_turns: r.msg.num_turns, duration_ms: r.msg.duration_ms, total_cost_usd: r.msg.total_cost_usd,
        usage: r.msg.usage ? { input_tokens: r.msg.usage.input_tokens, output_tokens: r.msg.usage.output_tokens,
          cache_read_input_tokens: r.msg.usage.cache_read_input_tokens, cache_creation_input_tokens: r.msg.usage.cache_creation_input_tokens,
          iterations: Array.isArray(r.msg.usage.iterations) ? r.msg.usage.iterations.length : null } : null,
        modelUsageKeys: Object.keys(r.msg.modelUsage ?? {})
      })
    }
    const end = await p.close()
    return { rows, end }
  }
}

;(async () => {
  fs.mkdirSync(root, { recursive: true })
  if (FAKE) {
    fs.rmSync(requestLog, { force: true })
    const server = spawn(process.execPath, [path.join(__dirname, 'fake-model-server.cjs'), '0', requestLog], { stdio: ['ignore', 'pipe', 'inherit'] })
    fakePort = await new Promise((resolve, reject) => {
      server.stdout.once('data', (d) => { const m = /fake-model-server (\d+)/.exec(String(d)); m ? resolve(Number(m[1])) : reject(new Error(String(d))) })
      server.once('error', reject)
    })
    process.on('exit', () => server.kill())
  }
  const version = (WSL ? spawnSync('wsl.exe', wslArgs([exe, '--version'])) : spawnSync(exe, ['--version'])).stdout.toString().trim()
  for (const name of cases) {
    const fn = CASES[name]
    if (!fn) { console.error(`모르는 케이스: ${name}`); continue }
    const dir = path.join(root, name)
    fs.rmSync(path.join(root, `${name}.jsonl`), { force: true })
    const started = Date.now()
    let summary
    try {
      summary = await Promise.race([
        fn(name, dir),
        sleep(CASE_TIMEOUT_MS).then(() => ({ timeout: true }))
      ])
    } catch (err) {
      summary = { error: String(err && err.stack || err) }
    }
    const full = { case: name, version, model: MODEL, wallMs: Date.now() - started, ...summary }
    fs.writeFileSync(path.join(root, `${name}.summary.json`), JSON.stringify(full, null, 2))
    console.log(`== ${name} (${full.wallMs} ms)`)
    console.log(JSON.stringify(summary, null, 1).slice(0, 3500))
  }
  // 케이스가 시간 초과로 끝나면 프로세스가 남을 수 있다 — 이 스크립트가 띄운 것만 정리하도록 여기서 끝낸다
  process.exit(0)
})()
