# Plan: 대화마다 떠 있는 agent 프로세스

- spec: `spec.md` (승인 2026-12-16 — "승인, plan 쓰기". §7의 여덟 결정은 기본값 그대로)
- 상태: **진행 중** (2026-12-16, 사용자 "기본값으로 진행" — spec §7의 9를 기본값으로 승인했고, 그 말을 이 plan으로 구현을 시작하라는
  뜻으로 읽었다). 단계별 기록은 §6.
- 작성일: 2026-12-16
- 브랜치: `feat/agent-sessions` (worktree `.claude/worktrees/agent-sessions`)

## 0. plan을 쓰며 본 것과 spec을 고친 것

### 0단계는 끝났다 (2026-12-16) — 가짜 모델 서버로

처음에는 둘 다 막혀 있었다(claude 로그아웃, opencode 무료 한도·provider 로그인 실패). **모델만 가짜로 바꾸면 로그인이 필요 없다** —
`probes/fake-model-server.cjs`가 OpenAI·Anthropic 두 API를 흉내내고, opencode는 설정의 로컬 provider로, claude는 `ANTHROPIC_BASE_URL`로
붙인다. 받은 요청을 전부 적어 "모델이 실제로 무엇을 받았는가"까지 본다. 그 뒤 claude 로그인이 돌아와 진짜 모델(haiku)로 대조했다.
결과는 spec §0-2·§0-4이고, 문장이 바뀐 곳은 spec 머리에 적었다. plan에 미치는 것:

- **3단계**: 비용은 누적이다(FR-26a) — `claudeCode.ts:85`의 `total_cost_usd`를 그대로 읽으면 안 된다. `interrupt` 뒤의 `result`는
  `error_during_execution`·`is_error: true`다(취소가 이긴다). 시키지 않은 턴은 `init`으로 시작한다(FR-3).
- **4·5단계**: 2.x `oldText`는 파일 전체, 1.x는 바꾼 글자뿐. 2.x 전체 허용 규칙에 `subagent deny`·`question deny`(FR-7a — **§7의 9 승인 뒤**).
  `/`로 시작하면 U+200B(FR-19). 2.x의 지문은 전역 설정까지, 턴마다(FR-14).
- **6단계**: 노는 프로세스의 무게(240 MB / 450~570 MB)를 설정 화면의 안내 글에 적는다.
- 가짜 CLI(3·5단계)는 이 실측의 줄 모양(`out-fake-*`·`out-real-*`)에서 만든다.

### 코드를 읽고 고친 것 (spec에 반영했다)

1. **FR-16a를 더했다 — 준비는 프로세스를 띄울 때.** 지금 `execution.ts`의 `prepareAndEnqueue`는 대기열에 넣기 **전에** 실행 직전 확인·MCP
   준비·WSL 런처를 끝낸다(run id로). 대화마다 프로세스 하나면 그 셋은 프로세스의 것이라, 떠 있는 프로세스를 다시 쓰는 턴에는 할 일이
   없고 새로 띄울 때만 한다 — 그 판단은 슬롯을 받은 뒤(`beginRun` 이후)에야 할 수 있다. 그래서 셋의 실패가 "시작 전 실패"에서
   "시작 직후 실패"로 바뀐다. `releaseMcp`와 그것을 부르던 자리들은 없어진다(토큰은 run의 것이 아니다).
2. **FR-28의 수는 `app.info()`에 싣는다.** `AgentActivityPanel`이 열릴 때 이미 그것을 읽는다 — IPC 채널을 더하지 않는다.

### 코드를 읽고 안 것 (spec은 그대로)

- `buildCommand`를 부르는 자리는 `manager.ts` 하나다. 슬래시 커맨드 probe·인증·버전은 따로 명령을 만든다 — NFR-1의 "조회용 한 번 실행은
  그대로"가 코드에서도 갈라져 있다.
- 가짜 CLI `fake-claude.mjs`는 run뿐 아니라 probe(`init` 뒤 SIGKILL)·`auth status`·`--version`에도 불린다. 그래서 가짜는 **인자로 두
  모드를 가른다** — `--input-format stream-json`이 있으면 세션 모드, 없으면 지금 그대로.
- ACP의 도구 이름은 첫 `tool_call`에만 있다(2.x는 `name`, 1.x는 첫 `title` — 뒤의 `title`은 명령 글자로 바뀐다). `rawInput`·
  `rawOutput.{output,metadata,error}`는 `run`의 `state.{input,output,metadata,error}`와 같은 재료라, **지금의 `opencodeToolDetail(tool, state)`를
  그대로 쓴다**(state를 그 모양으로 다시 만든다). 글 조각에는 `messageId`가 있어 그것으로 묶는다.
- 번역의 픽스처는 이미 있다 — `../opencode-acp/probes/out-*.jsonl`과 `probes/out-acp-*.jsonl`이 진짜 세 버전의 줄이다.
- e2e에서 OpenCode 턴을 도는 파일(`events`·`opencode-v2`)은 `fake-opencode.mjs`를 명시한다. 기본 가짜(`fake-claude.mjs`)로 OpenCode 턴을
  도는 e2e는 없다(`agent-setup`·`workspace-defaults`는 고르기만 한다) — 8단계에서 전체를 돌려 다시 확인한다.
- 단위 테스트의 Windows 함정(가짜 `.mjs`는 런처 없이는 spawn되지 않는다)은 그대로다. 세션 테스트는 `manager.test`처럼
  `process.execPath` + `extraArgs`로 띄운다.

## 1. 설계 — 타입과 흐르는 길

### 1-1. 새 모듈

```
core/runner/session/
  types.ts        SessionSpec · TurnSpec · TurnSink · TurnEnd · AgentSession · Provision
  pool.ts         세션 풀 — 상태 전이(spec §2-3), 유지 시간·상한·내리기. 프로세스를 모른다(open 함수를 받는다)
  claudeSession.ts    stream-json 입력 세션
  acpSession.ts       ACP 세션 (opencode)
core/runner/acp/
  client.ts       줄 ↔ JSON-RPC: 요청/응답 짝짓기, 알림, agent가 보낸 요청. 순수 — 스트림 둘만 받는다
  translate.ts    session/update → RunEventInit (조각 모으기·도구 짝짓기·사용량). 순수
```

### 1-2. 타입

```ts
/** 프로세스 하나를 띄우는 데 드는 것. 서명이 같으면 다시 쓴다 */
export interface SessionSpec {
  conversationId: string          // 뿌리 run id
  instanceId: string              // 프로세스마다 새 uuid — MCP 토큰·설정 파일·pidfile의 이름
  agentKind: AgentKind
  executable: string
  env: ProcessEnvSpec
  cwd: string
  permission: Permission
  dialect: OpencodeDialect | null
  model: string | null            // claude는 인자, opencode는 첫 턴 전에 옵션으로
  effort: string | null
  resumeSessionId: string | null  // 있으면 --resume / session/load
  mcp: McpRunConfig | null        // Provision이 만들어 준 것
  launcher?: StartSpec['launcher']
  extraArgs?: string[]
}

export interface TurnSpec { runId: string; prompt: string; model: string | null; effort: string | null }

/** 세션이 턴 동안 밖으로 내는 것. seq·로그·사용량 합치기는 manager가 한다 */
export interface TurnSink {
  rawLine(line: string): void               // 파싱 전 — raw.jsonl
  event(e: RunEventInit, failureReason: boolean): void
  planUsage(u: Omit<PlanUsage, 'observedAt'>): void
}

/** 턴이 어떻게 끝났나. 프로세스가 죽어도 reject하지 않는다 */
export type TurnEnd =
  | { kind: 'reported'; status: RunStatus | null }                 // CLI가 끝을 말했다
  | { kind: 'died'; exitCode: number | null; stderr: string }      // 턴 도중 프로세스가 끝났다

export interface AgentSession {
  readonly pid: number | undefined
  runTurn(turn: TurnSpec, sink: TurnSink): Promise<TurnEnd>
  interrupt(): void
  dispose(how: 'graceful' | 'kill' | 'kill-sync'): Promise<void> | void
  /** 턴 밖에서 프로세스가 끝났을 때 — 풀이 항목을 뺀다 */
  onExit(cb: () => void): void
}

/** 프로세스에 매이는 것을 만들고 치운다. 실행 서비스가 넘긴다 — manager는 MCP도 WSL도 모른다 */
export interface Provision {
  prepare(instanceId: string): Promise<{ mcp: McpRunConfig | null; launcher?: StartSpec['launcher'] }>
  release(instanceId: string): void
  beginTurn(instanceId: string, runId: string): void   // MCP 턴 게이트 (FR-16)
  endTurn(instanceId: string): void
}
```

어댑터가 둘을 더 낸다.

```ts
interface AgentAdapter {
  /** 이 턴이 떠 있는 프로세스를 다시 쓸 수 있는가의 열쇠 (spec §2-2). 문자열 하나 — 비교가 한 자리다 */
  sessionSignature(input: SignatureInput): string
  openSession(spec: SessionSpec, deps: SessionDeps): Promise<AgentSession>
  // buildCommand는 7단계에서 지운다
}
```

`sessionSignature`가 어댑터에 있는 이유: 무엇이 프로세스에 묶이는가가 CLI마다 다르다(claude는 모델·effort가 인자, opencode는 프로젝트
설정의 지문이 들어간다). manager에 두면 CLI 방언이 어댑터 밖으로 나온다(NFR-2).

### 1-3. 흐르는 길

```
execution.launch      행 만들기 → preflight(실행 파일·방언) → enqueue                [실행 직전 확인·MCP 준비가 여기서 빠진다]
execution.beginRun    세션 id 고르기 → markStarted → manager.start(StartSpec)
manager.start         서명 = adapter.sessionSignature(…)
                      lease = await pool.acquire(conversationId, 서명, open)
                         └ open: provision.prepare(instanceId) → adapter.openSession(spec)   [opencode는 여기서 실행 직전 확인]
                      provision.beginTurn → session.runTurn(turn, sink) → provision.endTurn
                      judge → lease.release()(노는 중) 또는 lease.discard()(죽음·강제 종료)
                      → RunOutcome                                                    [계약은 지금과 같다]
```

- `StartSpec`에 **필수**로 더하는 것: `conversationId`, `provision`, `retireAfterTurn`(정기 실행 — FR-9의 5). 빼는 것: `mcp`·`launcher`
  (provision이 만든다).
- `judgeStatus`의 입력은 `{ canceled, timedOut, end: TurnEnd }`가 된다. `died`면 failed, `reported`면 그 값(없으면 succeeded).
- 취소: `manager.cancel(runId)` → `session.interrupt()` + 유예 타이머(5초) → 안 끝나면 `dispose('kill')`. 그러면 `runTurn`이 `died`로
  풀리고 판정은 canceled다(취소가 먼저다).

### 1-4. 풀

```ts
createSessionPool({
  idleMs: () => number,            // 설정을 그때그때 읽는다 — 0이면 턴이 끝나는 대로 내린다
  maxIdle: number,                 // 4
  setTimer, clearTimer,            // 테스트가 시계를 쥔다
  onError
})
  acquire(conversationId, signature, open): Promise<Lease>   // 같은 서명의 노는 것 → 그것 / 다른 서명 → 내리고 새로 / 없음 → 새로
  retire(conversationId): void                               // 대화를 끝냄
  retireWhere(pred): void                                    // workspace·repo 삭제, 경로 변경
  disposeAll(how): void                                      // 앱 종료 — 'kill-sync'
  count(): { busy: number; idle: number }                    // app.info()와 테스트
```

같은 대화의 `acquire`가 겹치는 일은 대기열의 `groupKey`가 막지만, 풀도 **도는 중인 대화의 `acquire`를 거부한다**(던진다) — 막는 자리가
하나면 그것이 깨졌을 때 한 프로세스에 두 턴이 들어간다.

## 2. 단계

각 단계는 `pnpm typecheck && pnpm lint && pnpm test`가 초록인 채로 끝나고 커밋 하나다. e2e는 3·5·6·8단계 끝에 돌린다.

### 0단계 — 남은 실측 (구현 전에 풀어야 하는 것부터)

**끝났다 (2026-12-16).** 결과는 spec §0-2(claude)·§0-4(opencode), 원본은 `probes/out-fake-*`·`out-real-*`. 다시 돌리는 법:

```
PROBE_FAKE=1 node probes/claude-stream-probe.cjs <claude.exe> <빈 폴더> two-turns queue slash mention interrupt resume background can-use-tool usage control memory
node probes/claude-stream-probe.cjs <claude.exe> <빈 폴더> two-turns usage resume interrupt background queue          # 진짜 모델(haiku)
PROBE_WSL_DISTRO=Ubuntu-24.04 node probes/claude-stream-probe.cjs claude <빈 폴더> two-turns interrupt                # WSL, 진짜 모델
PROBE_FAKE=1 node probes/acp-session-probe.cjs <opencode.exe> <빈 폴더> mention-forms slash-forms tools-full tools-nosub question-full subagent subagent-slow big-edit variant config-reread memory cancel load holes-default holes-build mcp-config-ro prompt-queue
```

남은 것은 둘이고 구현을 막지 않는다: 2.0.18(가짜 모델을 못 붙인다 — spec §6의 10), `acp`가 생긴 1.x 버전(FR-23은 1.18.30으로 둔다).
spec §7의 9(2.x에서 `subagent`·`question`을 뺀다)는 2026-12-16에 기본값으로 승인됐다.

### 1단계 — 뼈대: 풀과 세션 인터페이스, 동작은 그대로

- 더한다: `session/types.ts`, `session/pool.ts`, `session/oneShot.ts`(**임시** — 지금 `manager.start`의 spawn·stdin 닫기·종료 기다리기를
  `AgentSession`으로 옮긴 것. 턴 하나를 돌면 끝나는 세션이다. 7단계에서 지운다).
- 고친다: `manager.ts`가 풀을 쥐고 `start`가 `acquire → runTurn → release`를 탄다. one-shot 세션은 `runTurn`이 늘 `died`로 끝나므로
  이 단계의 판정은 지금과 글자까지 같다. `StartSpec.conversationId`(필수)를 더하고 `execution.ts`가 `created.rootRunId ?? created.id`를 넘긴다.
- 테스트: `pool.test.ts` — spec §2-3의 화살표 전부(가짜 `AgentSession`, 가짜 시계). 유지 시간 0, 상한 초과 시 가장 오래 논 것, 서명이
  다르면 내린 **뒤에** 연다, 도는 중인 대화의 `acquire` 거부, `open`이 던지면 항목이 남지 않는다, 노는 중 `onExit`. 기존
  `manager.test`·`execution.test`·`index.test`는 손대지 않고 초록이어야 한다(동작이 같다는 증명).

### 2단계 — 준비를 프로세스로 옮긴다 (FR-16·16a)

- `core/mcp/host.ts`: 토큰의 열쇠가 run id에서 `instanceId`로. `beginTurn(instanceId, runId)`·`endTurn(instanceId)`를 더하고, `handle`이
  **턴이 열려 있지 않은 토큰을 401로 답한다**. `RunContext.runId`는 열려 있는 턴의 것. 설정 파일 이름도 `<instanceId>.json`
  (`configFile.ts`, WSL 인자 파일 포함).
- `execution.ts`: `prepareAndEnqueue`에서 실행 직전 확인·MCP 준비·WSL 런처를 걷고 `Provision`을 만들어 `StartSpec`에 싣는다.
  `releaseMcp`와 그것을 부르던 자리를 지운다. `ExecutionOptions.verifyRunnable`은 5단계까지 남긴다(one-shot opencode가 아직 쓴다 —
  부르는 자리만 `Provision.prepare` 안으로 옮긴다).
- `manager.ts`: `open` 안에서 `provision.prepare`, 내릴 때 `provision.release`, 턴 앞뒤로 `beginTurn`·`endTurn`(**try/finally** — 턴이
  어떻게 끝나든 닫는다).
- 테스트: `host.test` — 턴 밖의 토큰은 401, 턴 안은 통과, `endTurn` 뒤 다시 401, `release` 뒤 401, `propose_issue`가 지금 턴의 run id를
  적는다. `execution.test`의 "토큰 폐기" 테스트들은 "프로세스를 내릴 때 한 번"으로 다시 쓴다. launch 중 취소(FR-7)는 준비가 빠져
  단순해진다 — 표식 테스트는 남긴다(preflight의 await가 남아 있다).
- 이 단계까지는 세션이 턴마다 새로 뜨므로 사용자가 보는 동작은 같다. **바뀌는 것 하나: MCP 준비 실패가 `startedAt`이 있는 실패가 된다.**

### 3단계 — claude 세션 (FR-3·8·18·25·26·26a)

- `session/claudeSession.ts`: spawn(지금 인자 + `--input-format stream-json`), 턴마다 사용자 메시지 한 줄. 줄 → `sink.rawLine` →
  `parsePlanUsage` → `parseLine`. `result` 줄에서 턴을 닫되 백그라운드 남은 수 ≥ 1이면 열어 둔다(FR-3 — 남은 수는
  `background_tasks_changed`에서 센다. 지금은 어댑터가 공지로만 낸다 → 세션이 같은 줄에서 수를 읽는다). `interrupt()`는 제어 요청 한 줄.
  `dispose('graceful')`는 stdin 닫기 → 5초 → `terminate`. WSL 갈래(`agentCommand`·런처·그룹 종료)는 지금 manager의 것을 옮긴다.
- `claudeCode.ts`: `sessionSignature`(실행 파일·환경·cwd·권한·MCP 범위·모델·effort), `openSession`. `parseLine`은 그대로.
- 가짜: `fake-claude.mjs`·`fake-claude-mcp.mjs`에 세션 모드 — stdin 줄마다 시나리오 한 번(`init` → … → `result`), `interrupt` 제어 요청이
  오면 도는 시나리오를 멈추고 `result`(실측한 모양 — `error_during_execution`·`is_error: true`), stdin이 닫히면 exit 0. `ONE_DESK_PROMPT_CAPTURE`는 마지막 메시지의 글,
  `ONE_DESK_ARGS_CAPTURE`는 그대로. `ONE_DESK_FAKE_PID=1`이면 답에 `pid:<n>`을 싣는다(NFR-3). **기본 시나리오의 줄은 건드리지 않는다.**
- 테스트: `claudeSession.test.ts`(가짜로 — 두 턴이 한 프로세스, 멈추고 다음 턴, 유예 뒤 강제 종료, 백그라운드 남은 턴은 둘째 `result`에서
  끝, 턴 도중 죽으면 `died`, 턴 밖의 `result`는 `onError`), `claudeCode.command.test`(인자 — `--input-format`이 있고 `--permission-prompt-tool`이
  없다), `fixtures.test`.
- 끝에 e2e 전체 — claude 턴은 이제 프로세스가 남는다(유지 시간 기본값). 깨지는 e2e는 대부분 "앱 종료가 끝나지 않는다"일 것이다 →
  6단계의 앱 종료를 이 단계로 당겨 온다(`pool.disposeAll('kill-sync')`를 `cancelAll` 자리에).

### 4단계 — ACP 클라이언트와 번역 (순수, FR-20)

- `acp/client.ts`: `request(method, params, timeoutMs)`, `notify`, `onNotification`, `onRequest`(agent → client), 줄 분할은
  `createLineSplitter`. 깨진 줄은 버리고 센다. 프로세스가 끝나면 대기 중인 요청이 전부 `closed`로 풀린다.
- `acp/translate.ts`: `createAcpTranslator(runId)` → `update(u): RunEventInit[]` · `finish(response): RunEventInit[]`. 조각 모으기(`messageId`),
  도구(첫 `tool_call`에서 이름, `in_progress`에서 `tool_use`, `completed`/`failed`에서 `tool_result` + `opencodeToolDetail`), diff의
  `oldText`(2.x는 파일 전체라 `before`에 싣고 상한을 넘으면 `too_large`, 1.x는 바꾼 글자뿐이라 싣지 않는다 — 방언으로 가른다), `usage_update`, 응답 `usage`,
  거부 공지(`opencodeDeniedNotice`), 상한은 `common.ts`의 것.
- 테스트: 진짜 줄 픽스처(`core/runner/fixtures/opencode-acp/` — `probes/out-*.jsonl`에서 뜬다, 세 버전)로 `translate.test.ts`·
  `client.test.ts`. 같은 시나리오를 `run`의 픽스처와 나란히 놓아 **이벤트의 모양이 같은지** 본다(도구 이름·경로·detail·답).

### 5단계 — opencode 세션 (FR-4·13·14·15·17·19·22·23·24)

- `session/acpSession.ts`: spawn `opencode acp`(환경은 지금 `buildCommand`의 것 — 권한 규칙·`OPENCODE_CONFIG`), `initialize`(능력 전부
  false) → `session/new` 또는 `session/load` → 2.x면 `mode=build` 고정과 확인 → 턴마다 모델·effort 맞추기 → `session/prompt`.
  `interrupt()`는 `session/cancel`. agent가 보낸 요청: 권한 물음은 거부 + 공지, 나머지는 `-32601`.
- `opencode.ts`: `openSession`이 **띄우기 전에** 지금의 `verifyRunnable`을 부른다(세션 확인 `api session.get`은 뺀다 — `load`가 거부한다).
  `sessionSignature`에 프로젝트 설정의 지문(`statSync` 셋 — 없으면 `-`). 1.x 최소 버전 1.18.30(`MIN_SUPPORTED`), 문구에서 `--thinking`을
  뺀다. `/`로 시작하는 프롬프트에는 U+200B를 붙인다(FR-19). 2.x 전체 허용 규칙의 `subagent deny`·`question deny`(FR-7a — spec §7의 9 승인 뒤).
- `execution.ts`·`index.ts`: `verifyRunnable` 옵션과 `knownSessionOf`를 지운다.
- 가짜: `fake-opencode.mjs`가 `acp` 인자를 받으면 ACP를 말한다 — `initialize`·`session/new`·`session/load`(없는 id는 오류)·
  `session/set_config_option`·`session/prompt`·`session/cancel`. 1.x/2.x 모드의 차이(도구 이름·`effort` 옵션·`mode` 목록)를 흉내내고,
  2.x 모드에서 `mode=build`를 받지 않은 채 프롬프트가 오면 **exit 2**(진짜와 뜻이 다른 호출은 거부한다). `events` 시나리오를 ACP 줄로.
- 테스트: `acpSession.test.ts`(가짜로 — 두 턴·취소·`load`·모드 고정 실패·옵션 불일치·준비 시간 초과·권한 물음 거부·JSON-RPC 오류가
  실패 이유), `opencode.command.test`·`opencode.v2.test`를 새 모양으로 다시 쓴다, `opencode.version.test`(1.18.30 경계).
- 끝에 e2e 전체.

### 6단계 — 수명과 화면 (FR-9·10·11·27·28)

- 내리는 계기를 잇는다: `runs.close`(대화 끝내기) · workspace 삭제 · repo 삭제/경로·실행 환경 변경(`retireWhere` — cwd로 찾는다) ·
  `retireAfterTurn`(정기 실행). `core/index.ts`의 저장소 래퍼 자리(바뀜 알림을 내는 곳)에서 부른다.
- 앱 종료: `shutdown()`의 `manager.cancelAll()`이 풀 전체를 동기로 끝낸다. `mcp.close()`보다 앞이다(지금 순서 그대로).
- 설정: `setting.ts`에 `agents.session.idleMinutes`(0~120, 기본 10) → IPC(`shared/channels.ts`·`client.ts`·`preload.ts`·
  `electron/ipc/`) → `SettingsPanel` 앱 탭의 절 `agent 프로세스`(초안 state는 `SettingsPanel`이 쥔다 — FR-11 규칙).
- `app.info()`에 `liveAgentProcesses`, `AgentActivityPanel`의 한 줄.
- 테스트: `index.test` — 대화를 끝내면/ repo를 지우면 프로세스가 내려간다, `shutdown`이 노는 프로세스까지 끝낸다. Windows 전용
  "돌아온 순간 손자까지 죽어 있다"를 **노는 세션**으로 하나 더. `setting.test`, `SettingsPanel.test`(저장·범위 밖 값), `App.test`의
  배선 한 줄, `AgentActivityPanel.test`.

### 7단계 — 옛 길을 지운다 (NFR-1)

- 지운다: `session/oneShot.ts`, `AgentAdapter.buildCommand`와 `ResolvedRunSpec`·`SpawnSpec`, opencode의 `run` 인자 조립(`--thinking`·
  `--agent build`·`--dangerously-skip-permissions`·`-m model#variant`)과 text마다 `result`를 합성하던 `parseLine` 갈래, `run` 줄 픽스처
  중 번역이 쓰지 않는 것, 가짜 CLI의 one-shot run 갈래(**probe·auth·version 갈래는 남긴다**).
- `rg -n "buildCommand|oneShot|--format', 'json'" core/` 출력이 없어야 한다.
- 남는 `parseLine`(opencode): `debug`·`models` 등 조회가 쓰는 것만 — 쓰는 곳이 없으면 그것도 지운다.

### 8단계 — e2e와 진짜 CLI

- 새 `e2e/session.e2e.ts` (가짜, `ONE_DESK_FAKE_PID=1`): 같은 대화 두 턴의 pid가 같다 · 실행 중 멈춘 뒤 다음 턴의 pid가 같다 · 권한을
  바꾸면 pid가 다르고 대화록은 이어진다 · 유지 시간 0이면 턴마다 다르다 · 대화를 끝내면 프로세스가 없다 · 앱을 끄면 노는 프로세스와
  그 자식(pid)이 없다 · 설정의 유지 시간 저장 왕복. OpenCode로 두 턴·멈추기 하나씩.
- 기존 e2e 전부 초록. `ONE_DESK_*_CAPTURE`를 읽는 다섯(`agent-setup`·`home-conversation`·`mention`·`proposal`·`slash`)은 캡처 시점을 본다.
- `realCli`(claude): 두 턴이 한 프로세스 · 멈추기 · `@` 중화(지금 테스트를 새 방식으로) · MCP 도구. `realOpencode`(세 바이너리): 읽기
  전용이 셸을 막는다 · 프로젝트 `default_agent` 구멍이 막힌다 · MCP · `load`. `wsl-real.e2e`(claude 로그인 필요)도 한 번.
- 실제 앱 캡처: 두 agent로 세 턴, 멈추기, 에이전트 현황의 `떠 있는 프로세스`.

### 9단계 — 문서

`CLAUDE.md`(현재 상태 절 하나, 함정 절: "run의 성패는 종료 코드가 이긴다"·"Windows 취소"·"opencode 2.x의 두 자리"·"stdin을 닫는다"를 새
사실로 고치고, 새 함정 — 턴 게이트·서명·가짜의 두 모드), 뒤집힌 설계 문서들에 각주 한 줄씩(spec §5의 표), `docs/ideas.md`의 그 항목 삭제,
`docs/releases/<태그>.md`. **릴리스(버전·태그)는 사용자가 말할 때 한다.**

## 3. 변이 — 구현하며 돌릴 것

회귀 테스트를 더할 때마다 대상 코드를 잠시 망가뜨려 빨개지는지 본다. 꼭 돌릴 것:

| 변이 | 잡아야 하는 테스트 |
|---|---|
| 풀이 서명을 비교하지 않는다(늘 다시 쓴다) | pool: 서명이 다르면 내리고 새로 연다 · e2e: 권한을 바꾸면 pid가 다르다 |
| 풀이 늘 새로 연다 | e2e: 두 턴의 pid가 같다 |
| `endTurn`을 부르지 않는다 | host: 턴이 끝난 뒤 토큰은 401 |
| `beginTurn` 없이도 토큰을 받는다 | host: 턴 밖의 토큰은 401 |
| 2.x에서 `mode=build`를 보내지 않는다 | acpSession: 가짜가 exit 2 · realOpencode: 프로젝트 구멍 |
| 응답의 `mode`를 확인하지 않는다 | acpSession: 모드 고정 실패는 시작 전 실패 |
| 권한 물음에 허용으로 답한다 | acpSession: 권한 물음은 거부 + 공지 |
| 멈추기가 곧바로 트리 종료 | claudeSession·acpSession: 멈춘 뒤 같은 프로세스가 다음 턴 |
| 유예 뒤 강제 종료를 뺀다 | 멈추지 않는 가짜 → 5초 뒤 canceled |
| `shutdown`이 도는 것만 끝낸다 | index(Windows): 노는 세션의 손자 · e2e: 앱을 끄면 없다 |
| 백그라운드 남은 턴을 첫 `result`에서 닫는다 | claudeSession: 둘째 `result`에서 끝 · `background-wait.e2e` |
| opencode의 `/`를 그대로 보낸다 | acpSession: 프롬프트의 첫 글자 · realOpencode |
| `App.tsx`·`index.ts`의 새 배선 한 줄씩 | 각 배선 테스트 |

## 4. 위험

1. **(해소) 0단계가 가정을 깨지 않았다.** `interrupt` 뒤 프로세스가 살아 다음 턴을 받는다(Windows·WSL). 남은 것은 가짜 모델로만 본
   항목이 진짜 모델에서 다를 가능성이다 — claude는 여섯 케이스를 대조했고 opencode는 한도 때문에 대조하지 못했다(8단계의 `realOpencode`).
2. **가짜가 진짜와 다르게 말한다.** 가짜의 세션 모드는 0단계 실측의 줄 모양(`probes/out-fake-*`·`out-real-*`)에서만 만든다(추측으로 채우지 않는다). 진짜 CLI 테스트가
   릴리스 전의 문이다.
3. **e2e가 프로세스를 남긴다.** 유지 시간 기본값(10분) 아래에서 e2e의 앱이 닫힐 때마다 노는 가짜 CLI가 끝나야 한다 — 3단계에서 앱
   종료를 먼저 잇는 이유다. 드라이버의 `close()`가 매달리면 여기부터 본다.
4. **1·2단계의 임시 one-shot 세션**이 7단계까지 남는다. 중간 상태는 `feat/agent-sessions`에만 머문다 — main에는 7단계가 끝난 뒤에만 합친다.
5. **`execution.test`(2,449줄)·`index.test`(2,282줄)의 다시 쓰기.** 토큰 폐기·실행 직전 확인·시작 전 실패를 보는 테스트가 2·5단계에서
   모양이 바뀐다. 지우지 않고 새 규칙으로 옮긴다 — 옮긴 수를 단계 기록에 적는다.
6. **WSL.** 런처·pidfile이 run에서 프로세스로 옮겨 간다. `wsl.e2e`(가짜 wsl.exe)는 모양만 보므로 `wsl-real`을 반드시 한 번 돌린다.

## 5. 완료의 뜻

- spec §9의 넷(단위·e2e·진짜 CLI·캡처)이 전부 됐다. 못 돌린 것이 있으면 무엇을 왜 못 돌렸는지 §6에 적는다.
- `grep -rn "from 'electron'" core/`와 `grep -rn "window.oneDesk" renderer/ | grep -v main.tsx`의 출력이 없다.
- 턴 지연을 전후로 잰다(같은 지시, 진짜 CLI, 둘째 턴이 시작해 첫 글자가 오기까지) — 수와 재는 방법을 §6에 적는다.

## 6. 구현 기록

기준선(구현 전, 2026-12-16): typecheck·lint 통과, 단위 테스트 3857 통과 · 62 건너뜀(파일 218 + 4).

### 1단계 — 뼈대 (2026-12-16)

더한 것: `core/runner/session/{types,pool,process,oneShot}.ts`, `pool.test.ts`(22개). 고친 것: `manager.ts`가 풀을 쥐고
`start`가 `acquire → runTurn → release/discard`를 탄다. `StartSpec.conversationId`(필수), `execution.ts`가 뿌리 run id를 넘긴다.
결과: typecheck·lint 통과, 단위 테스트 3882 통과 · 62 건너뜀.

**plan과 달라진 것.**

- `TurnEnd`의 두 갈래가 모두 `exitCode`·`stderr`를 싣는다(`RunOutcome.exitCode`·실패 이유가 거기서 온다). `reported`의 `exitCode`는
  프로세스가 살아 있으면 null이다.
- 임시 one-shot 세션은 "늘 `died`"가 아니라 **종료 코드 0이면 `reported`, 그 밖이면 `died`**로 끝난다. `judgeStatus`의 새 규칙
  (`died`는 무엇으로 끝났든 실패 — FR-4)을 1단계부터 그대로 쓰려는 것이다. 늘 `died`면 판정에 "one-shot이면 종료 코드를 본다"는
  갈래가 하나 더 필요하고 7단계에서 지워야 한다. 결과는 예전 판정과 같다(기존 manager·execution·index 테스트가 그대로 초록).
- `session/process.ts`를 더했다 — stderr 모으기 · spawn 오류 글 · 끝내는 두 길(비동기 트리 종료 / 앱 종료의 동기 종료). 세 세션
  (one-shot · claude · acp)이 같이 쓴다.
- `pool.acquire`가 꼬리표(`meta` — 지금은 cwd)를 받는다. `retireWhere`가 그것으로 고른다(6단계의 repo 삭제·경로 변경).
- `AgentSession.dispose`는 늘 동기다(기다리는 것은 풀이 `onExit`으로 한다 — 15초 상한 `RETIRE_WAIT_MS`).
- 멈추기는 `manager`의 `requestStop` 하나다: `interrupt()` → 5초(`INTERRUPT_GRACE_MS`) → `dispose('kill')`. one-shot의
  `interrupt`는 지금의 트리 종료 그대로라 유예가 하는 일이 없다 — 3·5단계의 세션이 쓴다.
- 기존 테스트에서 고친 것은 둘이다: `manager.test`의 `spec()`에 `conversationId`를 더했고(필수 필드), "서로 다른 run 두 개는
  동시에 돈다"가 두 run에 서로 다른 대화 id를 넘긴다(같은 대화의 두 턴은 풀이 거부한다). `judgeStatus` 표는 새 입력 모양으로 옮기고
  셋을 더했다(종료 코드 0으로 죽은 턴 · 세션이 직접 말한 상태 · 살아 있는 프로세스의 보고).

**변이 (17개 중 15개가 처음부터 잡혔고, 살아남은 둘은 테스트를 더해 잡았다).**

| 변이 | 잡은 테스트 |
|---|---|
| 풀이 서명을 비교하지 않는다 | pool: 서명이 다르면 내린 뒤에 새로 띄운다 |
| 풀이 늘 새로 연다 | pool: 같은 서명의 다음 턴은 그 프로세스를 다시 쓴다 |
| 내린 프로세스를 기다리지 않고 띄운다 | pool: 앞 프로세스가 끝나기 전에는 띄우지 않는다 |
| 도는 대화의 얻기를 거부하지 않는다 | pool: 도는 중·띄우는 중인 대화의 얻기는 거부한다 |
| 띄우다 던져도 항목을 남긴다 | pool: 띄우다 던지면 항목이 남지 않는다 |
| 상한을 보지 않는다 | pool: 가장 오래 논 것부터 내린다 |
| 다시 쓸 때 유지 타이머를 끄지 않는다 | **살아남음** → pool: 다시 놀기 시작하면 유지 시간을 처음부터 센다(더함) |
| 유지 시간 0을 놀린다 | pool: 유지 시간이 0이면 턴이 끝나는 대로 내린다 |
| 노는 중 죽은 프로세스를 풀에 둔다 | pool: 스스로 죽으면 풀에서 빠진다 |
| `disposeAll`이 도는 것만 끝낸다 | pool: 도는 것과 노는 것을 전부 끝낸다 |
| 띄우는 중의 전부 내리기를 잊는다 | pool: 뜨는 대로 끝내고 그 얻기는 실패한다 |
| `died`를 성공으로 친다 | manager: judgeStatus 표 + exit 1·신호 종료 테스트 12개 |
| `cancelAll`이 풀을 내리지 않는다 / 비동기로 끝낸다 | manager: 돌아오기 전에 손자까지 죽인다(Windows) · 동기 그룹 KILL(WSL) |
| 취소·시간 초과가 멈추라고 말하지 않는다 | manager: 취소·타임아웃 테스트 |
| execution이 대화 id 대신 턴 id를 넘긴다 | **살아남음** → execution: 예약 턴의 `conversationId`가 뿌리 id다(더함) |

### 2단계 — 준비를 프로세스로 (2026-12-16)

고친 것: `core/mcp/host.ts`(토큰의 열쇠가 `instanceId`, `beginTurn`·`endTurn`, 턴 밖의 토큰은 401, 설정 파일 이름도 프로세스의 것),
`session/types.ts`(`Provision`), `manager.ts`(`StartSpec.provision` 필수 — `mcp`·`launcher`가 빠졌다. 프로세스를 띄울 때
`prepare`, 끝날 때 `release`, 턴 앞뒤로 열고 닫는다), `execution.ts`(`provisionFor` — 실행 직전 확인 → MCP → WSL 런처.
`releaseMcp`와 부르던 자리 여섯, `knownSessionOf`를 지웠다). 더한 것: `core/mcp/turn.testkit.ts`(테스트가 토큰을 만들며 턴을 연다).
결과: typecheck·lint 통과, 단위 테스트 3893 통과 · 62 건너뜀.

**사용자가 보는 차이.** 실행 직전 확인·MCP 준비·WSL 런처의 실패가 "시작 전 실패(`startedAt` null)"에서 **슬롯을 받은 뒤의 실패
(`startedAt` 있음)**가 됐다. 인박스 카테고리(실패)와 실패 이유의 글은 같다. 대기 중인 run은 토큰을 쥐지 않는다.

**plan과 달라진 것.**

- `knownSessionOf`를 5단계가 아니라 지금 지웠다. 확인이 `beginRun` 뒤(프로세스를 띄울 때)로 옮겨 가 **실제로 고른 세션 id**를
  받는다 — "앞 턴이 아직 돌면 건너뛴다"는 갈래가 필요 없다(대기열이 앞 턴을 끝낸 뒤에 부른다).
- **프로세스를 띄우지 못했어도 그 전에 취소했으면 실패가 아니라 취소다** (`manager.start`가 거부를 삼킨다 — conversation-fixes FR-7의
  "요청이 있으면 그 단계가 실패해도 취소"를 프로세스 쪽으로 옮긴 것). 그 밖의 띄우기 실패는 거부로 올라가 그 글이 실패 이유가 된다.
- 토큰을 폐기하는 자리는 **프로세스의 `onExit` 하나**다(띄우지 못했을 때는 그 자리에서 한 번). `manager`가 세션마다 쓴 준비물을
  `WeakMap`으로 기억해 턴 앞뒤에 쓴다.
- pidfile·설정 파일·브리지 인자 파일의 이름이 run id에서 프로세스 id(UUID)로 바뀌었다 — `index.test`의 WSL 테스트가 두 파일의
  이름이 같은 프로세스의 것인지 본다.
- `execution.test`의 가짜 manager는 `provisioned()`로 진짜 manager의 순서(준비 → 열기 → 닫기 → 치우기)를 흉내낸다. 가짜는
  프로세스 id로 run id를 쓴다.

**다시 쓴 테스트** (의미가 바뀐 것): 실행 직전 확인 거부(시작 시각이 있다 · MCP를 준비하지 않았다), launch 중 취소 넷 →
"프로세스를 띄우는 동안의 취소" 넷, 표식 테스트에서 확인·MCP 실패 갈래 삭제(launch의 출구가 아니다), "run이 끝나면 토큰 폐기" →
"프로세스가 끝나면", "유령 run도 폐기" → "유령 run은 토큰을 만들지 않는다", "대기 중 취소도 폐기" → "대기 중인 run은 토큰을 쥐지
않는다", WSL 런처 실패(시작 전 실패가 아니다), opencode 2.0.18 읽기 전용 차단(`startedAt` 단언을 뺐다).

**변이 (18개 전부 잡혔다).**

| 변이 | 잡은 테스트 |
|---|---|
| `beginTurn` 없이도 토큰을 받는다 · 토큰이 턴을 연 채로 태어난다 | host: 준비만 한 토큰은 401이다 |
| `endTurn`이 아무것도 안 한다 | host: 턴을 닫으면 다시 401 |
| `beginTurn`이 모든 토큰을 연다 | host: 다른 프로세스의 토큰은 그대로다 |
| manager가 `beginTurn`·`endTurn`을 부르지 않는다 | manager: 준비 순서 · execution: 프로세스가 끝나면 토큰을 폐기한다 |
| 프로세스가 끝나도 / 준비가 실패해도 치우지 않는다 | manager: 준비 순서 · 준비가 던지면 한 번 치운다 · execution 여섯 |
| 준비물의 mcp·런처를 세션에 넘기지 않는다 | manager: 명령까지 간다 · WSL 런처 넷 |
| 띄우지 못하면 취소도 실패로 던진다 | manager·execution: 그 전에 취소했으면 canceled다 |
| 확인을 건너뛴다 / MCP 실패를 삼킨다 / WSL 런처를 준비하지 않는다 | execution·index |
| 토큰의 대화가 뿌리가 아니다 · 확인에 고른 세션을 안 넘긴다 | execution |
| execution의 `beginTurn`·`release`가 비었다 | execution·index(제안 셋) |


**e2e (2단계 끝, 실제 앱).** `mcp` · `proposal` · `core-loop` · `conversation` · `wsl` · `opencode-v2` 여섯 파일 — 10 통과 · 1 건너뜀.
가짜 MCP CLI가 프로세스 id로 된 설정 파일을 읽고 턴이 열린 토큰으로 도구를 부르는 것까지 왕복한다.
