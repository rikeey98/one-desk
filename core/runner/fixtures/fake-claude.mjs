#!/usr/bin/env node
// 인자로 받은 시나리오대로 stream-json을 흉내낸다.
// --scenario success | fail | hang | slow | die
//
// **두 가지로 돈다.** 인자에 `--input-format stream-json`이 없으면 예전 그대로다 — 뜨자마자 시나리오를 한 번 돌고 끝난다
// (probe·인증 확인이 이렇게 띄운다). 있으면 **세션 모드**다(`docs/sdlc/agent-sessions/` plan 3단계, 줄의 모양은 claude 2.1.330 실측):
// stdin의 사용자 메시지 한 줄마다 시나리오를 한 번 돌고(`init` → … → `result`) 끝나도 프로세스는 남는다. `interrupt` 제어
// 요청이 오면 도는 시나리오를 멈추고 `result`(`error_during_execution`·`is_error: true`)를 낸다. stdin이 닫히면 exit 0이다.
// 도는 중에 온 메시지는 줄을 세워 두었다가 앞 턴이 끝나면 돈다(진짜 CLI와 같다). **두 모드 모두 시나리오의 줄은 같다.**
//
// 세션 모드에서만 뜻이 있는 것:
// - `ONE_DESK_FAKE_PID=1` — 기본 시나리오의 답 끝에 ` pid:<n>`을 붙인다(두 턴이 같은 프로세스에서 돌았는지 본다).
// - `ONE_DESK_FAKE_CHILD=1` — 첫 턴에 자식 프로세스 하나를 콘솔·job 밖(detached)에 띄워 두고 답 끝에 ` child:<n>`을 붙인다
//   (agent가 띄워 둔 dev 서버 흉내 — 앱을 끌 때 노는 프로세스의 자식까지 끝나는지 본다). 스스로는 그 자식을 끝내지 않는다.
// - `ONE_DESK_FAKE_IGNORE_INTERRUPT=1` — `interrupt`에 성공이라고 답만 하고 멈추지 않는다(유예 뒤 강제 종료를 본다).
// - `ONE_DESK_FAKE_WRITE=<상대 경로>` — 기본 시나리오에서 지시를 받으면 **작업 디렉토리에** 그 파일을 쓴다(내용은 그 디렉토리의
//   경로). 맡긴 이슈가 repo 폴더가 아니라 worktree에서 도는지를 파일이 생긴 자리로 본다 (docs/sdlc/delegated-issues/ §7).
// - `--scenario die` — 글을 낸 뒤 `result` 없이 종료 코드 3으로 죽는다(턴 도중 죽은 프로세스).
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const scenario = process.argv[process.argv.indexOf('--scenario') + 1] ?? 'success'

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

// 받은 인자를 그대로 남긴다. 어댑터가 조립한 커맨드가 실제로 CLI까지 닿는지는
// 여기서만 드러난다 — 단위 테스트는 어댑터가 만든 명령의 반환값만 보므로, manager나
// execution이 중간에서 값을 떨어뜨려도 전부 초록이다 (docs/sdlc/agent-setup/).
//
// **지시를 받은 프로세스만 남긴다 — run만이다.** 이 픽스처는 run 말고도 여러 번 뜬다: 버전·인증 확인, init probe,
// 모델 목록 조회(`initialize`만 보내고 닫는 세션 모드 — docs/sdlc/model-picker/), 그리고 e2e에서는 opencode 자리에도 물려
// `models`로 뜬다. 뜨자마자 남기면 풍선을 연 e2e에서 그 조회들이 run의 인자를 덮는다(실제로 `["models"]`가 남았다).
function captureArgs() {
  if (process.env.ONE_DESK_ARGS_CAPTURE) {
    writeFileSync(process.env.ONE_DESK_ARGS_CAPTURE, JSON.stringify(process.argv.slice(2)))
  }
}

const inputFormatIndex = process.argv.indexOf('--input-format')
/** 세션 모드 — stdin을 닫지 않고 메시지를 한 줄씩 받는다 */
const SESSION = inputFormatIndex !== -1 && process.argv[inputFormatIndex + 1] === 'stream-json'
/** 인박스의 AI 요약 — `-p --output-format json` (docs/sdlc/inbox-summary/). 결과 한 줄만 낸다 */
const ONE_SHOT_JSON = process.argv[process.argv.indexOf('--output-format') + 1] === 'json'
let argsCaptured = false

// 프롬프트를 stdin으로 받는다. 끝까지 읽어야 부모의 write가 막히지 않는다.
process.stdin.resume()
let receivedPrompt = ''

/** 세션 모드: 도는 턴이 있는가, 그 턴의 타이머들, 줄 선 메시지 */
let turnActive = false
const turnTimers = new Set()
const queued = []

/** 세션 모드에서 띄워 둔 자식의 pid (`ONE_DESK_FAKE_CHILD`). 프로세스마다 하나다 */
let childPid = null
function childTag() {
  if (!SESSION || !process.env.ONE_DESK_FAKE_CHILD) return ''
  if (childPid === null) {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true, windowsHide: true })
    child.unref()
    childPid = child.pid
  }
  return ` child:${childPid}`
}

/** 시나리오의 타이머. 세션 모드에서는 `interrupt`가 한꺼번에 끈다 */
function later(fn, ms) {
  const handle = setTimeout(() => { turnTimers.delete(handle); fn() }, ms)
  turnTimers.add(handle)
  return handle
}

function clearTurnTimers() {
  for (const handle of turnTimers) clearTimeout(handle)
  turnTimers.clear()
}

/** 프롬프트가 다 왔을 때 — 예전 모드는 stdin이 닫힌 뒤, 세션 모드는 메시지를 받은 그 자리다 */
function whenPromptReady(fn) {
  if (SESSION) fn()
  else process.stdin.on('end', fn)
}

if (SESSION) {
  let buffer = ''
  process.stdin.on('data', (chunk) => {
    buffer += chunk.toString()
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const part of parts) {
      if (part.trim()) onSessionLine(part)
    }
  })
  process.stdin.on('end', () => {
    // 내리라는 말이다. 도는 시나리오는 버린다 — 남은 타이머가 없어야 프로세스가 끝난다
    clearTurnTimers()
    process.exitCode = 0
    process.stdin.pause()
  })
} else {
  process.stdin.on('data', (chunk) => { receivedPrompt += chunk.toString() })
  process.stdin.on('end', () => {
    // 요약의 입력은 run의 것과 섞지 않는다 — run의 프롬프트를 보는 테스트를 덮는다
    const capture = ONE_SHOT_JSON ? process.env.ONE_DESK_SUMMARY_CAPTURE : process.env.ONE_DESK_PROMPT_CAPTURE
    if (capture) writeFileSync(capture, ONE_SHOT_JSON ? JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), stdin: receivedPrompt }) : receivedPrompt)
  })
}

function onSessionLine(line) {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.type === 'control_request') {
    const subtype = message.request?.subtype
    emit({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: controlAnswer(subtype) } })
    if (subtype !== 'interrupt' || !turnActive || process.env.ONE_DESK_FAKE_IGNORE_INTERRUPT) return
    // 도는 시나리오를 멈춘다 — 2.1.330 실측: 30~40ms 안에 이 result가 오고 프로세스는 남는다
    clearTurnTimers()
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, stop_reason: 'tool_use', session_id: 'fake-session' })
    endSessionTurn()
    return
  }
  if (message.type !== 'user') return
  if (!argsCaptured) {
    argsCaptured = true
    captureArgs()
  }
  const content = message.message?.content
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content) ? content.map((block) => block?.text ?? '').join('') : ''
  if (turnActive) { queued.push(text); return }
  startSessionTurn(text)
}

/**
 * 제어 요청의 답. `initialize`는 진짜(2.1.330)의 모양대로 모델 목록을 준다 — 모델 피커가 읽는다 (docs/sdlc/model-picker/).
 * 계정 자리는 표식이다: 이 글자가 화면이나 로그에 보이면 걸러야 할 것이 샌 것이다.
 */
function controlAnswer(subtype) {
  if (subtype === 'interrupt') return { still_queued: [] }
  if (subtype !== 'initialize') return {}
  const five = ['low', 'medium', 'high', 'xhigh', 'max']
  return {
    commands: [],
    account: { email: 'FAKE-ACCOUNT-MUST-NOT-LEAK' },
    models: [
      { value: 'default', displayName: 'Default (recommended)', description: 'Fake Opus · 기본 모델', supportsEffort: true, supportedEffortLevels: five },
      { value: 'opus', displayName: 'Fake Opus', description: '어려운 일에', supportsEffort: true, supportedEffortLevels: five },
      { value: 'sonnet', displayName: 'Fake Sonnet', description: '보통 일에', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
      { value: 'fake-haiku-legacy', displayName: 'Fake Haiku', description: 'effort를 받지 않는다' }
    ]
  }
}

function startSessionTurn(text) {
  turnActive = true
  receivedPrompt = text
  // 마지막 메시지의 글 — 예전 모드의 "stdin 전체"와 같은 자리다
  if (process.env.ONE_DESK_PROMPT_CAPTURE) writeFileSync(process.env.ONE_DESK_PROMPT_CAPTURE, text)
  runScenario()
}

function endSessionTurn() {
  turnActive = false
  if (queued.length > 0) startSessionTurn(queued.shift())
}

/**
 * 시나리오가 끝났다. 예전 모드는 프로세스가 끝난다 — stdout이 파이프일 때 process.exit()은 아직 flush되지 않은 버퍼를
 * 버리므로 exitCode만 정하고 stdin 핸들을 놓아 자연 종료시킨다. 세션 모드는 턴만 끝나고 프로세스는 남는다(종료 코드는
 * 뜻이 없다 — 실패는 `result`의 `is_error`가 말한다).
 */
function finish(code) {
  if (SESSION) { endSessionTurn(); return }
  process.exitCode = code
  process.stdin.pause()
}

/**
 * 턴 도중에 프로세스가 죽는다 — 두 모드 모두. 세션 모드의 stdin은 아직 열려 있어 pause로는 끝나지 않는다(Windows 파이프) —
 * 쓴 줄이 나간 뒤에 직접 끝낸다.
 */
function die(code) {
  clearTurnTimers()
  process.stdout.write('', () => process.exit(code))
}

// `auth status --json` (docs/sdlc/home/ plan 개정 6). **옵트인이다** — `ONE_DESK_FAKE_AUTH=ok`일 때만 로그인된 것으로
// 답한다. 기본은 지금처럼 init을 찍어(JSON이 아니다) 설정 화면이 "인증 확인 불가"가 된다 — `agent-setup.e2e`가 그것에 기댄다.
// 홈의 준비 단계는 어느 CLI 하나가 인증까지 초록이어야 끝나므로(FR-15) 홈 e2e만 이것을 켠다.
if (process.argv.includes('auth') && process.env.ONE_DESK_FAKE_AUTH === 'ok') {
  process.stdout.write(`${JSON.stringify({ loggedIn: true, authMethod: 'fake', subscriptionType: 'fake' })}\n`)
  process.exitCode = 0
  process.stdin.pause()
} else if (ONE_SHOT_JSON) {
  // 모양은 claude 2.1.330 실측 그대로다. `ONE_DESK_FAKE_SUMMARY=fail`이면 로그인하지 않은 CLI처럼 실패한다
  process.stdin.on('end', () => {
    const failed = process.env.ONE_DESK_FAKE_SUMMARY === 'fail'
    const done = () => {
      emit({
        type: 'result', subtype: 'success', is_error: failed, session_id: 'fake-summary',
        result: failed ? 'Not logged in · Please run /login' : '- **한 일:** 만료 검사를 고쳤다.\n- **결과:** 테스트가 통과한다.\n- **남은 일:** 배포할지 정하기'
      })
      process.exitCode = failed ? 1 : 0
    }
    setTimeout(done, Number(process.env.ONE_DESK_FAKE_SUMMARY_MS ?? 0))
  })
} else if (!SESSION) {
  runScenario()
}

function runScenario() {
// 슬래시 커맨드 목록은 시나리오를 가르지 않고 모든 init에 싣는다 — e2e 드라이버는
// --scenario를 못 넘기고 기본 픽스처를 그대로 spawn하므로, 가르면 e2e에서 피커가 빈다.
// terminal_slash_commands는 slash_commands의 부분집합이다(진짜 CLI와 같다).
emit({
  type: 'system', subtype: 'init', session_id: 'fake-session',
  // 실제로 쓰인 모델. 진짜 CLI가 여기에만 싣는다 (docs/sdlc/run-info/ FR-9).
  model: 'claude-fake-5[1m]',
  // 설정 화면의 CLI 상태 줄이 이것을 보여준다 (docs/sdlc/agent-setup/).
  claude_code_version: '9.9.9-fake',
  slash_commands: ['code-review', 'compact', 'doctor', 'color', 'reload-plugins', 'pinetest'],
  terminal_slash_commands: ['doctor', 'color', 'reload-plugins'],
  plugins: []
})

// 요금제 사용률 줄 (docs/sdlc/plan-usage/). **옵트인이다** — 기본 시나리오에 넣으면 사이드바에 줄이
// 하나 늘어 기존 e2e가 기대지 않은 화면이 된다. 값을 주면 그 사용률(5시간), '1'이면 6%이고 리셋은 늘
// 지금부터 한 시간 뒤다(지난 리셋은 화면이 `—`로 그린다). 모양은 claude 2.1.283 실측 그대로다.
const planUsage = process.env.ONE_DESK_FAKE_PLAN_USAGE
if (planUsage) {
  const now = Math.floor(Date.now() / 1000)
  emit({
    type: 'rate_limit_event', uuid: 'fake-uuid', session_id: 'fake-session',
    rate_limit_info: {
      status: 'allowed', resetsAt: now + 3600, rateLimitType: 'five_hour',
      overageStatus: 'rejected', overageDisabledReason: 'out_of_credits', isUsingOverage: false,
      unifiedWindows: {
        five_hour: { utilization: planUsage === '1' ? 0.06 : Number(planUsage), resetsAt: now + 3600 },
        seven_day: { utilization: 0.02, resetsAt: now + 6 * 86400 }
      }
    }
  })
}

// probe 테스트의 "모델 호출이 나갔다" 신호. init 200ms 뒤에도 살아 있으면 마커를 쓴다 —
// probe가 init 직후 죽이면 이 파일은 생기지 않아야 한다. 환경변수가 없으면 아무것도 안 한다.
const marker = process.env.ONE_DESK_PROBE_MARKER
if (marker) setTimeout(() => writeFileSync(marker, ''), 200)

if (scenario === 'hang') {
  // 종료하지 않는다. 세션 모드는 열린 stdin이 프로세스를 붙잡는다 — 타이머를 두면 stdin이 닫혀도 끝나지 않는다
  if (!SESSION) setInterval(() => {}, 1000)
} else if (scenario === 'die') {
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: '작업 중' }] } })
  die(3)
} else if (scenario === 'slow') {
  later(() => {
    emit({ type: 'result', subtype: 'success', is_error: false, result: '늦게 끝남', session_id: 'fake-session' })
    finish(0)
  }, 300)
} else if (scenario === 'fail') {
  emit({ type: 'result', subtype: 'error', is_error: true, result: '실패함', session_id: 'fake-session' })
  finish(1)
} else if (process.env.ONE_DESK_FAKE_SCRIPT === 'timeline') {
  runTimeline()
} else if (process.env.ONE_DESK_FAKE_SCRIPT === 'events') {
  runEvents()
} else if (process.env.ONE_DESK_FAKE_SCRIPT === 'home') {
  runHome()
} else if (process.env.ONE_DESK_FAKE_SCRIPT === 'background') {
  runBackground()
} else {
  // e2e가 running 상태를 관찰할 수 있도록 결과를 늦출 수 있다. 기본은 0(즉시).
  // 값이 이상하면 Number()가 NaN을 내고 setTimeout(fn, NaN)은 즉시 실행된다 —
  // 오타 하나가 "지연 없음"으로 조용히 둔갑해 running 탭 단언이 간헐적으로 깨진다.
  const parsedDelay = Number(process.env.ONE_DESK_FAKE_DELAY_MS ?? 0)
  const delayMs = Number.isFinite(parsedDelay) ? parsedDelay : 0
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: '작업 중' }] } })
  // agent가 파일을 고친 흉내 — 세션 모드(run)에서만. probe·인증 확인이 repo에 파일을 남기면 안 된다
  if (SESSION && process.env.ONE_DESK_FAKE_WRITE) {
    const target = join(process.cwd(), process.env.ONE_DESK_FAKE_WRITE)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, `${process.cwd()}\n`)
  }
  later(() => {
    emit({
      type: 'result', subtype: 'success', is_error: false,
      result: `${process.env.ONE_DESK_FAKE_PID ? `끝남 pid:${process.pid}` : '끝남'}${childTag()}`,
      session_id: 'fake-session',
      // 토큰·비용·컨텍스트. 모양은 claude 2.1.278 실측 그대로다.
      usage: {
        input_tokens: 2, output_tokens: 4,
        cache_read_input_tokens: 15428, cache_creation_input_tokens: 37917,
        output_tokens_details: { thinking_tokens: 0 },
        iterations: [
          { input_tokens: 2, cache_read_input_tokens: 15428, cache_creation_input_tokens: 37917 }
        ]
      },
      total_cost_usd: 0.386994,
      modelUsage: { 'claude-fake-5[1m]': { contextWindow: 1000000, costUSD: 0.386994 } }
    })
    finish(0)
  }, delayMs)
}

}

/**
 * 대화록의 타임라인을 흉내 내는 시나리오 (docs/sdlc/conversation-timeline/ plan 다듬은 것 7).
 *
 * e2e 드라이버는 --scenario를 못 넘기므로(위 주석) 환경변수 `ONE_DESK_FAKE_SCRIPT=timeline`으로
 * 켠다. 기본 시나리오("작업 중" → "끝남")는 **건드리지 않는다** — 기존 e2e 전부가 그것에 기댄다.
 *
 * 줄 사이마다 `ONE_DESK_FAKE_STEP_MS`(기본 300ms)를 쉰다 — 도구 호출과 그 결과 사이가 곧
 * "지금 도는 도구"가 상태 줄에 보이는 창이다. 모양은 claude stream-json 그대로다: 도구 호출은
 * assistant의 `tool_use` 블록, 결과는 user의 `tool_result` 블록이고 성공이면 `is_error`가 없다.
 *
 * 마지막 답에는 **적대적인 마크다운**을 섞는다(spec §7 e2e) — 원시 HTML·원격 이미지·
 * `javascript:` 링크가 아무것도 실행·로드·탐색하지 않는지 빌드된 앱에서 본다. 이미지 주소의
 * 포트 9(discard)는 곧바로 연결이 거부된다 — 막는 데 실패해도 바깥으로 나가지 않는다.
 */
function runTimeline() {
  const parsedStep = Number(process.env.ONE_DESK_FAKE_STEP_MS ?? 300)
  const stepMs = Number.isFinite(parsedStep) ? parsedStep : 300
  // 작업 디렉토리 기준으로 만든다 — 화면의 상대 경로가 두 OS에서 같게 `src/auth.ts`(Windows는
  // `src\auth.ts`)로 떨어진다.
  const file = join(process.cwd(), 'src', 'auth.ts')

  const assistant = (block) => ({ type: 'assistant', message: { content: [block] } })
  const toolUse = (id, name, input) => assistant({ type: 'tool_use', id, name, input })
  const toolResult = (id, content, isError = false) => ({
    type: 'user',
    message: {
      content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }]
    }
  })

  // 200자를 넘는다 — 어댑터의 요약이 잘려 "출력 앞부분만 기록됩니다"가 붙어야 한다.
  const testOutput = Array.from({ length: 12 }, (_, i) => ` ✓ src/auth${i}.test.ts (3 tests)`).join('\n')

  const answer = [
    '원인은 토큰 만료 검사가 `<`가 아니라 `<=`여야 하는 것이었습니다.',
    '',
    '```ts',
    'if (now >= expiresAt) return refresh()',
    '```',
    '',
    '- 만료 경계를 고쳤습니다',
    '- 린트 오류는 남아 있습니다',
    '',
    '| 파일 | 변경 |',
    '| --- | --- |',
    '| src/auth.ts | +1 −1 |',
    '',
    '자세한 것은 [문서](https://example.com)를 보세요. [x](javascript:alert(1))',
    '',
    '![p](http://127.0.0.1:9/p.png)',
    '',
    '<img src="http://127.0.0.1:9/q.png">',
    '',
    '<script>window.__pwned=1</script>'
  ].join('\n')

  const steps = [
    assistant({ type: 'text', text: '먼저 인증 모듈을 봅니다.' }),
    toolUse('toolu_read', 'Read', { file_path: file }),
    toolResult('toolu_read', 'export function isExpired(now, expiresAt) { return now > expiresAt }'),
    toolUse('toolu_grep', 'Grep', { pattern: 'expiresAt', output_mode: 'files_with_matches' }),
    toolResult('toolu_grep', 'Found 3 files\nsrc/auth.ts\nsrc/session.ts\nsrc/token.ts'),
    toolUse('toolu_test', 'Bash', { command: 'pnpm test', description: '테스트 실행' }),
    toolResult('toolu_test', testOutput),
    toolUse('toolu_lint', 'Bash', { command: 'pnpm lint' }),
    toolResult('toolu_lint', 'src/auth.ts:1:1  error  세미콜론이 없습니다', true),
    toolUse('toolu_edit', 'Edit', { file_path: file, old_string: 'a < b', new_string: 'a <= b' }),
    toolResult('toolu_edit', 'The file has been updated.'),
    // 이름은 화면에 보일 글자일 뿐이다 — 이 픽스처는 MCP 서버에 붙지 않는다.
    toolUse('toolu_mcp', 'mcp__onedesk__list_issues', {}),
    toolResult('toolu_mcp', '[]'),
    assistant({ type: 'text', text: answer }),
    // claude는 마지막 assistant 텍스트를 result에 다시 담는다 — 화면이 두 번 그리면 안 된다.
    { type: 'result', subtype: 'success', is_error: false, result: answer, session_id: 'fake-session' }
  ]

  let index = 0
  const next = () => {
    emit(steps[index++])
    if (index < steps.length) later(next, stepMs)
    else finish(0)
  }
  next()
}

/**
 * 어댑터가 새로 싣는 것을 흉내 내는 시나리오 (docs/sdlc/conversation-events/ spec §8 e2e, plan 6단계).
 *
 * `ONE_DESK_FAKE_SCRIPT=events`로 켠다(`timeline`과 같은 방식). 기본 시나리오와 `timeline`은
 * **건드리지 않는다**. 줄 사이마다 `ONE_DESK_FAKE_STEP_MS`(기본 300ms)를 쉰다.
 *
 * 모양은 claude 2.1.280 SDK 스키마를 옮긴 합성이다(spec §7 우려 3 — 모델을 부르지 않아 스트림을 새로
 * 뜨지 못했다). 순서는 spec §8: 생각(서명 4KB) · 셸(7만 자 출력, 끝에 PASS) · Grep(파일 3개) ·
 * Edit(41줄의 hunk) · Write 덮어쓰기(원본 포함) · API 재시도 · Agent와 그 자식 Read(`parent_tool_use_id`) ·
 * 권한 거부된 셸(system 줄 + result의 `permission_denials` — 두 번 알린다) · 대화 압축 · JSON이 아닌 줄.
 * 줄마다 `uuid`가 있다(E7). 셸 출력은 파일에 박지 않고 여기서 만든다.
 *
 * **출력은 결정적이다** — 시각도 난수도 싣지 않는다(경로만 작업 디렉토리를 따른다). e2e가 같은
 * 디렉토리에서 이 스크립트를 한 번 더 돌려, 앱이 남긴 `raw.jsonl`이 그 출력과 줄마다 같은지 본다.
 */
function runEvents() {
  const parsedStep = Number(process.env.ONE_DESK_FAKE_STEP_MS ?? 300)
  const stepMs = Number.isFinite(parsedStep) ? parsedStep : 300
  const cwd = process.cwd()
  const auth = join(cwd, 'src', 'auth.ts')
  const readme = join(cwd, 'README.md')
  const login = join(cwd, 'src', 'login.ts')

  let serial = 0
  const origin = (parent) => ({ parent_tool_use_id: parent, uuid: `fake-uuid-${++serial}`, session_id: 'fake-session' })
  const assistant = (block, parent = null) => ({
    type: 'assistant', message: { role: 'assistant', content: [block] }, ...origin(parent)
  })
  const toolUse = (id, name, input, parent = null) => assistant({ type: 'tool_use', id, name, input }, parent)
  const toolResult = (id, content, toolUseResult, { isError = false, parent = null } = {}) => ({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }]
    },
    ...origin(parent),
    // 도구의 전체 Output 객체 — 실패하면 문자열이다(spec §2-1)
    tool_use_result: toolUseResult
  })
  const system = (subtype, fields) => ({ type: 'system', subtype, ...fields, uuid: `fake-uuid-${++serial}`, session_id: 'fake-session' })

  // 7만 자를 넘는 셸 출력 — 어댑터가 끝 65,536자만 남긴다. 남긴 끝에 PASS가 있어야 한다.
  let testOutput = ''
  for (let i = 0; testOutput.length < 70_000; i++) testOutput += ` ✓ src/case${i}.test.ts (3 tests)\n`
  testOutput += 'PASS'

  const oldAuth = Array.from({ length: 50 }, (_, i) => `// ${i + 1}`)
  oldAuth.splice(40, 3, 'export function isExpired(token) {', '  return now > token.expiresAt', '}')
  const oldReadme = '# 인증 모듈\n\n만료 경계는 `>`다.\n'
  const newReadme = '# 인증 모듈\n\n만료 경계는 `>=`다.\n'
  const report = [{ type: 'text', text: 'login은 세션 쿠키를 쓴다.' }]

  const steps = [
    assistant({
      type: 'thinking',
      thinking: '테스트가 왜 깨지는지 먼저 본다.\n만료 경계가 **의심스럽다**.',
      // 서명은 정규화 로그에 싣지 않는다 — raw.jsonl에만 남는다(E3)
      signature: `EqQBsignature${'A'.repeat(4096)}`
    }),
    assistant({ type: 'text', text: '테스트부터 돌립니다.' }),
    toolUse('toolu_ev_bash', 'Bash', { command: 'pnpm test', description: '테스트 실행' }),
    toolResult('toolu_ev_bash', testOutput, {
      stdout: testOutput, stderr: '', interrupted: false, isImage: false, noOutputExpected: false
    }),
    toolUse('toolu_ev_grep', 'Grep', { pattern: 'expiresAt', output_mode: 'files_with_matches' }),
    toolResult('toolu_ev_grep', 'Found 3 files\nsrc/auth.ts\nsrc/session.ts\nsrc/token.ts', {
      mode: 'files_with_matches', numFiles: 3, filenames: ['src/auth.ts', 'src/session.ts', 'src/token.ts']
    }),
    toolUse('toolu_ev_edit', 'Edit', {
      file_path: auth, old_string: 'return now > token.expiresAt', new_string: 'return now >= token.expiresAt'
    }),
    toolResult('toolu_ev_edit', `The file ${auth} has been updated successfully.`, {
      filePath: auth, oldString: 'return now > token.expiresAt', newString: 'return now >= token.expiresAt',
      originalFile: `${oldAuth.join('\n')}\n`,
      structuredPatch: [{
        oldStart: 41, oldLines: 3, newStart: 41, newLines: 3,
        lines: [' export function isExpired(token) {', '-  return now > token.expiresAt', '+  return now >= token.expiresAt', ' }']
      }],
      userModified: false, replaceAll: false
    }),
    toolUse('toolu_ev_write', 'Write', { file_path: readme, content: newReadme }),
    toolResult('toolu_ev_write', `The file ${readme} has been updated.`, {
      type: 'update', filePath: readme, content: newReadme,
      structuredPatch: [{
        oldStart: 1, oldLines: 3, newStart: 1, newLines: 3,
        lines: [' # 인증 모듈', ' ', '-만료 경계는 `>`다.', '+만료 경계는 `>=`다.']
      }],
      originalFile: oldReadme
    }),
    system('api_retry', {
      attempt: 2, max_retries: 10, retry_delay_ms: 4200, error_status: 529, error: 'overloaded_error'
    }),
    toolUse('toolu_ev_agent', 'Agent', {
      description: '로그인 흐름 조사', prompt: 'login이 세션을 어떻게 쓰는지 보고해라', subagent_type: 'Explore'
    }),
    toolUse('toolu_ev_child', 'Read', { file_path: login }, 'toolu_ev_agent'),
    toolResult('toolu_ev_child', '     1\texport function login() {}', {
      type: 'text', file: { filePath: login, content: 'export function login() {}', numLines: 1, startLine: 1, totalLines: 1 }
    }, { parent: 'toolu_ev_agent' }),
    toolResult('toolu_ev_agent', report, {
      content: report, resolvedModel: 'claude-fake-sonnet', totalToolUseCount: 1, totalDurationMs: 3400,
      totalTokens: 1200, usage: { input_tokens: 1000, output_tokens: 200 }
    }),
    toolUse('toolu_ev_denied', 'Bash', { command: 'rm -rf build' }),
    system('permission_denied', {
      tool_name: 'Bash', tool_use_id: 'toolu_ev_denied', decision_reason_type: 'rule',
      message: 'Permission to use Bash has been denied.'
    }),
    toolResult('toolu_ev_denied', 'Permission to use Bash has been denied.',
      'Error: Permission to use Bash has been denied.', { isError: true }),
    system('compact_boundary', {
      compact_metadata: { trigger: 'auto', pre_tokens: 153214, post_tokens: 12400, duration_ms: 5100 }
    }),
    // 해석하지 못하는 줄 — 어댑터는 raw 이벤트로, raw.jsonl에는 그대로 남는다. **result보다 앞이다**: 떠 있는 프로세스에서
    // 턴은 result에서 끝나고 그 뒤의 줄은 어느 턴의 것도 아니다(docs/sdlc/agent-sessions/ FR-7)
    'fake-claude: 이 줄은 JSON이 아니다',
    assistant({ type: 'text', text: '만료 경계를 고쳤습니다.' }),
    {
      type: 'result', subtype: 'success', is_error: false, result: '만료 경계를 고쳤습니다.',
      session_id: 'fake-session', uuid: `fake-uuid-${++serial}`,
      // 권위 있는 기록 — system 줄이 이미 알린 호출을 한 번 더 알린다(화면은 한 번만 그린다)
      permission_denials: [{ tool_name: 'Bash', tool_use_id: 'toolu_ev_denied', tool_input: { command: 'rm -rf build' } }]
    }
  ]

  let index = 0
  const next = () => {
    const step = steps[index++]
    if (typeof step === 'string') process.stdout.write(`${step}\n`)
    else emit(step)
    if (index < steps.length) later(next, stepMs)
    else finish(0)
  }
  next()
}

/**
 * 홈 e2e의 시나리오 (docs/sdlc/home/ spec §7, plan 개정 6) — **지시문으로 가른다.** e2e 드라이버는 --scenario를 못 넘기고
 * 한 앱에는 환경변수 하나뿐이라, 같은 앱에서 답변 필요 대화와 실패 대화를 둘 다 만들려면 지시문이 갈라야 한다.
 * `[질문]`으로 시작하면 [NEEDS_ANSWER] 결과(어댑터의 표식 — core/runner/adapters/common.ts), `[실패]`로 시작하면
 * is_error + exit 1, 그 밖은 기본 시나리오와 같다. 프롬프트는 stdin으로 오므로 끝까지 읽은 뒤에 정한다.
 * 기본 시나리오는 건드리지 않는다.
 */
function runHome() {
  whenPromptReady(() => {
    // 받는 것은 조립된 프롬프트다(맥락·안내가 앞뒤에 붙는다) — 표식은 어디든 있으면 된다
    const prompt = receivedPrompt
    if (prompt.includes('[질문]')) {
      const answer = '[NEEDS_ANSWER] 어느 브랜치에 적용할까요?'
      emit({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] } })
      emit({ type: 'result', subtype: 'success', is_error: false, result: answer, session_id: 'fake-session' })
      finish(0)
      return
    }
    if (prompt.includes('[실패]')) {
      emit({ type: 'result', subtype: 'error', is_error: true, result: '실패함', session_id: 'fake-session' })
      finish(1)
      return
    }
    if (prompt.includes('[오래]')) {
      // 오래 도는 턴 — 홈의 "돌고 있는 것" 카드를 볼 창. 10분 뒤에야 끝난다(앱 종료가 트리째 끝낸다)
      emit({ type: 'assistant', message: { content: [{ type: 'text', text: '테스트를 돌리는 중' }] } })
      later(() => {
        emit({ type: 'result', subtype: 'success', is_error: false, result: '끝남', session_id: 'fake-session' })
        finish(0)
      }, 600_000)
      return
    }
    // 그 밖은 기본 시나리오와 같다 — ONE_DESK_FAKE_DELAY_MS도 같은 뜻이다(홈의 "돌고 있는 것"을 볼 창)
    const parsedDelay = Number(process.env.ONE_DESK_FAKE_DELAY_MS ?? 0)
    const delayMs = Number.isFinite(parsedDelay) ? parsedDelay : 0
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: '작업 중' }] } })
    later(() => {
      emit({ type: 'result', subtype: 'success', is_error: false, result: '끝남', session_id: 'fake-session' })
      finish(0)
    }, delayMs)
  })
}

/**
 * 답을 낸 뒤 백그라운드 작업을 기다리는 시나리오 (docs/sdlc/background-wait/). 줄의 모양과 순서는
 * claude 2.1.312 실측(2026-11-16) 그대로다: 첫 result 뒤에도 프로세스가 끝나지 않고, 작업이 끝나면
 * 목록이 비었다고 알린 뒤 한 턴이 더 돌아 둘째 result를 낸다. `ONE_DESK_FAKE_BG_MS`(기본 3000)가
 * 첫 result와 작업 종료 사이의 대기다. 기본 시나리오는 건드리지 않는다.
 */
function runBackground() {
  const parsed = Number(process.env.ONE_DESK_FAKE_BG_MS ?? 3000)
  const waitMs = Number.isFinite(parsed) ? parsed : 3000
  const sys = (subtype, extra) => emit({ type: 'system', subtype, uuid: 'fake-uuid', session_id: 'fake-session', ...extra })
  emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_bg', name: 'Bash', input: { command: 'pnpm dev', description: 'dev 서버 띄우기', run_in_background: true } }] } })
  sys('background_tasks_changed', { tasks: [{ task_id: 'bvd1h5tqx', run_id: 'fake-run', task_type: 'local_bash', description: 'dev 서버 띄우기' }] })
  emit({
    type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_bg', content: 'Command running in background with ID: bvd1h5tqx' }] },
    tool_use_result: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: 'bvd1h5tqx' }
  })
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'dev 서버를 띄웠습니다.' }] } })
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'dev 서버를 띄웠습니다.', session_id: 'fake-session' })
  later(() => {
    sys('background_tasks_changed', { tasks: [] })
    // 떠 있는 프로세스에서는 시키지 않은 턴도 init으로 시작한다(2.1.330 실측). 예전 모드의 줄은 그대로 둔다
    if (SESSION) emit({ type: 'system', subtype: 'init', session_id: 'fake-session', model: 'claude-fake-5[1m]' })
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'dev 서버가 종료 코드 0으로 끝났습니다.' }] } })
    emit({ type: 'result', subtype: 'success', is_error: false, result: 'dev 서버가 종료 코드 0으로 끝났습니다.', session_id: 'fake-session' })
    finish(0)
  }, waitMs)
}
