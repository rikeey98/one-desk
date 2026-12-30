#!/usr/bin/env node
// --mcp-config로 받은 설정 파일을 읽어 실제 MCP 호출로 이슈를 만든다.
// 진짜 Claude Code가 하는 일 중 우리가 검증하고 싶은 부분만 흉내낸다.
//
// `ONE_DESK_FAKE_MCP_CALL`(JSON `{ name, arguments }`)이 있으면 그 도구를 부른다 — 없으면 지금의 create_issue 그대로다
// (mcp.e2e가 기댄다). `{ "name": "propose_issue", "existing": "first", ... }`이면 list_issues를 먼저 불러 첫 열린 이슈를
// existingIssueId로 준다(e2e가 이슈 id를 환경변수로 미리 넣을 수 없다 — docs/sdlc/agent-proposals/ plan 9단계).
// 배열이면 그 턴에 차례로 다 부른다(docs/sdlc/home-dispatch/). 항목의 `when`이 지시문에 없으면 건너뛰고, 부를 것이 하나도 없으면 도구 없이
// 답만 한다. `arguments.candidates`의 `{ repo: 'api', reason }`은 `list_repos`로 id를 찾아 `{ repoId, reason }`으로 바꾼다.
// `ONE_DESK_PROMPT_CAPTURE`가 있으면 받은 프롬프트를 남긴다(fake-claude.mjs와 같다).
// `ONE_DESK_FAKE_MCP_CAPTURE`가 있으면 `{ cwd, argv, result }`(result는 마지막 도구 결과의 text)를 남긴다 — 실제 프로세스의 작업 디렉토리와
// 권한 인자, 그리고 도구가 돌려준 것을 e2e가 본다(docs/sdlc/home-conversation/ plan 12단계). 없으면 아무것도 쓰지 않는다.
//
// **두 가지로 돈다** (fake-claude.mjs와 같다 — docs/sdlc/agent-sessions/ plan 3단계). 인자에 `--input-format stream-json`이 있으면
// 세션 모드다: stdin의 사용자 메시지 한 줄마다 `init` → 도구 호출 → `result`를 한 번 돌고 프로세스는 남는다. stdin이 닫히면 끝난다.
// **도구는 메시지를 받은 뒤에 부른다** — 앱은 턴이 도는 동안만 토큰을 받는다(FR-16). 뜨자마자 부르면 401이다.
import { readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

const inputFormatIndex = process.argv.indexOf('--input-format')
const SESSION = inputFormatIndex !== -1 && process.argv[inputFormatIndex + 1] === 'stream-json'

process.stdin.resume()
if (SESSION) {
  // 턴은 하나씩 돈다 — 앞 턴이 끝난 뒤에 다음 메시지를 받는다
  let buffer = ''
  let chain = Promise.resolve()
  process.stdin.on('data', (chunk) => {
    buffer += chunk.toString()
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const part of parts) {
      if (!part.trim()) continue
      let message
      try { message = JSON.parse(part) } catch { continue }
      if (message.type === 'control_request') {
        emit({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } })
        continue
      }
      if (message.type !== 'user') continue
      const content = message.message?.content
      const text = typeof content === 'string' ? content : ''
      chain = chain.then(async () => {
        if (process.env.ONE_DESK_PROMPT_CAPTURE) writeFileSync(process.env.ONE_DESK_PROMPT_CAPTURE, text)
        emit({ type: 'system', subtype: 'init', session_id: 'fake-mcp-session' })
        await main(text)
      })
    }
  })
  process.stdin.on('end', () => { void chain.then(() => { process.exitCode = 0; process.stdin.pause() }) })
} else {
  let receivedPrompt = ''
  process.stdin.on('data', (chunk) => { receivedPrompt += chunk.toString() })
  process.stdin.on('end', () => {
    if (process.env.ONE_DESK_PROMPT_CAPTURE) writeFileSync(process.env.ONE_DESK_PROMPT_CAPTURE, receivedPrompt)
  })
}

/** 시나리오가 끝났다 — 예전 모드는 프로세스가 끝나고, 세션 모드는 턴만 끝난다 */
function finish(code) {
  if (SESSION) return
  process.exitCode = code
  process.stdin.pause()
}

const custom = process.env.ONE_DESK_FAKE_MCP_CALL ? JSON.parse(process.env.ONE_DESK_FAKE_MCP_CALL) : null

// indexOf가 못 찾으면 -1을 주는데 +1을 그대로 더하면 0이 되어 argv[0](node
// 실행 파일 경로)을 집어온다 — 그 값은 항상 참(truthy)이라 아래 !configPath
// 가드가 무력해지고, 그 "경로"를 JSON으로 읽으려다 알아보기 힘든 파싱 에러로
// 죽는다. 플래그가 없는 경우를 명시적으로 null로 떨어뜨려야 방어가 산다.
const mcpConfigFlagIndex = process.argv.indexOf('--mcp-config')
const configPath = mcpConfigFlagIndex === -1 ? null : process.argv[mcpConfigFlagIndex + 1]

if (!SESSION) emit({ type: 'system', subtype: 'init', session_id: 'fake-mcp-session' })

async function main(prompt = '') {
  if (!configPath) {
    emit({ type: 'result', subtype: 'error', is_error: true, result: '--mcp-config가 없다', session_id: 'fake-mcp-session' })
    finish(1)
    return
  }

  // 서버 이름을 리터럴로 쓰지 않는다. writeMcpConfig는 항상 서버 하나만 쓰므로
  // 유일한 값을 집는다 — 이름을 'onedesk'로 박아 뒀다가 MCP_SERVER_NAME이
  // 바뀌자 cfg가 undefined가 되어 e2e가 통째로 깨진 적이 있다.
  const cfg = Object.values(JSON.parse(readFileSync(configPath, 'utf8')).mcpServers)[0]

  // **진짜 claude가 하는 그대로 한다** — 브리지를 자식 프로세스로 띄우고
  // stdio로 JSON-RPC를 주고받는다. HTTP로 직접 부르면 브리지가 통째로
  // 검증에서 빠지는데, 지금은 그게 실행 경로의 전부다.
  const callTool = (name, args) => new Promise((done, fail) => {
    const child = spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env } })
    let buf = ''
    const timer = setTimeout(() => fail(new Error('브리지가 응답하지 않았다')), 15000)
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl === -1) return
      clearTimeout(timer)
      const line = buf.slice(0, nl)
      child.kill()
      try { done(JSON.parse(line)) } catch (err) { fail(err) }
    })
    child.on('error', fail)
    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name, arguments: args }
    })}\n`)
  })

  const callCustom = async (call) => {
    const args = { ...(call.arguments ?? {}) }
    if (args.candidates?.some((c) => c.repo)) {
      const listed = await callTool('list_repos', {})
      const repos = JSON.parse(listed.result.content[0].text)
      args.candidates = args.candidates.map(({ repo, reason }) => ({ repoId: repos.find((r) => r.name === repo).id, reason }))
    }
    if (call.existing === 'first') {
      const listed = await callTool('list_issues', {})
      const open = JSON.parse(listed.result.content[0].text).find((i) => i.status !== 'done')
      args.existingIssueId = open.id
    }
    return callTool(call.name, args)
  }

  let message
  if (Array.isArray(custom)) {
    // 지시문은 조립된 전체다 — 사람이 적은 글로 가른다
    const calls = custom.filter((call) => !call.when || prompt.includes(call.when))
    if (calls.length === 0) message = { result: { content: [{ type: 'text', text: '' }] } }
    for (const call of calls) {
      message = await callCustom(call)
      if (!message.result || message.result.isError) break
    }
  } else if (custom) {
    message = await callCustom(custom)
  } else {
    message = await callTool('create_issue', { title: 'agent가 만든 이슈', body: 'MCP 경유' })
  }

  const ok = Boolean(message.result) && message.result.isError !== true
  if (process.env.ONE_DESK_FAKE_MCP_CAPTURE) {
    writeFileSync(process.env.ONE_DESK_FAKE_MCP_CAPTURE, JSON.stringify({
      cwd: process.cwd(), argv: process.argv.slice(2), result: message.result?.content?.[0]?.text ?? null
    }))
  }

  emit({
    type: 'result', subtype: ok ? 'success' : 'error', is_error: !ok,
    result: ok ? (Array.isArray(custom) ? '제안했습니다.' : custom ? `MCP로 ${custom.name}을 불렀다` : 'MCP로 이슈를 만들었다') : `MCP 실패: ${JSON.stringify(message).slice(0, 200)}`,
    session_id: 'fake-mcp-session'
  })
  finish(ok ? 0 : 1)
}

if (!SESSION) void main()
