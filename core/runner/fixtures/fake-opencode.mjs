#!/usr/bin/env node
// 가짜 OpenCode. 실제 CLI의 모양만 흉내낸다 — 모델을 부르지 않는다.
//
// one-desk는 OpenCode와 `opencode acp`로만 말한다(docs/sdlc/agent-sessions/). 그 대화는 옆 파일(`fake-opencode-acp.mjs`)이
// 맡고, 여기는 **조회**(`--version`·`debug config`·`debug agents`·`auth list`·`models`)와 갈래 나누기다.
//
// **진짜와 뜻이 다른 호출은 조용히 받아 주지 않고 exit 2로 실패한다**(가짜 wsl.exe가 `--`를 거부하는 것과 같은 이유) — 받아 주면
// 그 인자를 빼는 변이가 e2e에서 초록이다. `run`도 그렇다: 턴마다 띄우던 옛 길이 어딘가 남아 있으면 여기서 드러난다.
//
// 서버 이름 같은 값을 리터럴로 박지 않는다: 과거에 fake-claude-mcp.mjs가 `.mcpServers.onedesk`를 하드코딩해 상수 하나 바뀌자
// e2e가 통째로 깨졌고, 단위 테스트는 전부 초록이었다.
import { runAcp } from './fake-opencode-acp.mjs'

const args = process.argv.slice(2)
const has = (flag) => args.includes(flag)
const fail = (code, message) => {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}
const print = (text) => {
  process.stdout.write(text)
  process.exit(0)
}

// ── 2.x 흉내 (docs/sdlc/opencode-v2/ spec FR-26) ───────────────────────────────
// `ONE_DESK_FAKE_OPENCODE_VERSION`이 2로 시작할 때만 켜진다. 없으면 아래의 1.x 갈래다 — 기존 e2e가 거기 기댄다.
const fakeVersion = process.env.ONE_DESK_FAKE_OPENCODE_VERSION ?? ''
if (fakeVersion.startsWith('2.')) v2()
else v1()

function v2() {
  // `--standalone` 없는 호출은 진짜 2.x에서 백그라운드 서비스를 띄우고 남긴다
  const needStandalone = (what) => {
    if (!has('--standalone')) fail(2, `가짜 opencode 2.x: ${what}에 --standalone이 없다 — 진짜는 백그라운드 서비스를 띄운다`)
  }

  if (has('--version')) print(`opencode v${fakeVersion}\n`)

  if (args[0] === 'acp') {
    runAcp('v2', fakeVersion)
    return
  }

  if (args[0] === 'debug' && args[1] === 'agents') {
    // 2.0.18은 이 옵션을 모른다(실측 문구) — 실행 직전 확인을 할 수 없는 바이너리다
    if (process.env.ONE_DESK_FAKE_OPENCODE_UNVERIFIABLE === '1') {
      fail(1, 'ERROR\n  Unrecognized flag: --standalone in command opencode debug agents')
    }
    needStandalone('debug agents')
    // 진짜가 규칙을 붙이는 순서 그대로: agent 기본값 → 환경변수 최상위 → 환경변수 agents.build → 꼬리
    const sent = process.env.OPENCODE_CONFIG_CONTENT ? JSON.parse(process.env.OPENCODE_CONFIG_CONTENT) : {}
    const rule = (action, resource, effect) => ({ action, resource, effect })
    const permissions = [
      rule('*', '*', 'allow'), rule('read', '*.env', 'ask'), rule('question', '*', 'allow'),
      ...(sent.permissions ?? []),
      ...(sent.agents?.build?.permissions ?? []),
      rule('browser', '*', 'deny'), rule('skill', 'browser', 'deny')
    ]
    print(JSON.stringify([{ id: 'build', name: 'Build', mode: 'primary', permissions }]))
  }

  if (args[0] === 'auth' && args[1] === 'list') {
    needStandalone('auth list')
    print('No authenticated integrations\n')
  }

  if (args[0] === 'models') {
    needStandalone('models')
    print('opencode/big-pickle\nopencode/beam-free\n')
  }

  fail(2, `가짜 opencode 2.x: 흉내 내지 않는 명령이다 — ${args.join(' ')}`)
}

function v1() {
  if (args[0] === 'acp') {
    runAcp('v1', '1.18.30')
    return
  }

  // `opencode debug config` — 실행 직전 확인이 세션을 띄우기 전에 부른다. 받은 권한을 해결된 설정으로 그대로 돌려준다
  if (args[0] === 'debug' && args[1] === 'config') {
    const permission = process.env.OPENCODE_PERMISSION ? JSON.parse(process.env.OPENCODE_PERMISSION) : {}
    print(JSON.stringify({ permission }))
  }

  // 버전 게이트(preflight)가 부른다 — 1.x는 버전 한 줄만 찍는다(실측)
  if (has('--version')) print('1.18.30\n')

  // 자격 증명 목록은 흉내 내지 않는다 — 읽어내지 못한 출력은 "0개"가 아니라 "확인 불가"다(core/agent/auth.ts)
  if (args[0] === 'auth' && args[1] === 'list') print('가짜 opencode: 자격 증명 목록을 흉내 내지 않는다\n')

  if (args[0] === 'models') print('opencode/big-pickle\nopencode/beam-free\n')

  fail(2, `가짜 opencode: 흉내 내지 않는 명령이다 — ${args.join(' ')}`)
}
