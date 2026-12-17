# Plan: 대화마다 떠 있는 agent 프로세스

- spec: `spec.md` (승인 2026-12-16 — "승인, plan 쓰기". §7의 여덟 결정은 기본값 그대로)
- 상태: **구현됨** (2026-12-17 — 아홉 단계 전부. `main`에 병합하지 않았고 릴리스하지 않았다). 시작은 2026-12-16, 사용자 "기본값으로
  진행" — spec §7의 9를 기본값으로 승인했고, 그 말을 이 plan으로 구현을 시작하라는 뜻으로 읽었다. 단계별 기록은 §6.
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

### 3단계 — claude 세션 (2026-12-16)

더한 것: `session/claudeSession.ts`(+ 테스트 23), 가짜 CLI 둘의 세션 모드. 고친 것: `adapters/claudeCode.ts`(`sessionSignature`·
`openSession`·`claudeSessionCommand`, 인자 조립을 `claudeArgs` 하나로 — `buildCommand`와 세션이 같이 쓴다, 턴별 비용),
`manager.ts`(서명과 `openSession`으로 풀에 묻는다 · 필수 옵션 `sessionIdleMs` · `liveSessions()` · `retire` 표식 · 선택 옵션
`interruptGraceMs`), `session/types.ts`(`SignatureInput`, `TurnEnd.reported.retire`), `runner/types.ts`(어댑터의 선택 메서드 둘),
`core/index.ts`(유지 시간 10분 상수 — 설정은 6단계). 결과: typecheck·lint 통과, 단위 테스트 3934 통과 · 62 건너뜀(두 번 연속).

**사용자가 보는 차이 (claude만 — opencode는 5단계까지 옛 길이다).**

- 같은 대화의 다음 턴이 **떠 있는 프로세스로 곧바로 간다.** 진짜 claude 2.1.330 + 가짜 모델 서버에서 첫 턴은 지시부터 `init`까지
  2.9초(훅·기동), 둘째 턴은 26밀리초였다.
- **취소가 프로세스를 죽이지 않는다.** `interrupt` 제어 요청을 보내고 5초 안에 턴이 끝나지 않을 때만 트리째 끝낸다. 멈춘 뒤의
  다음 턴은 같은 프로세스가 받는다.
- **턴의 성패가 종료 코드가 아니라 `result` 줄이다** (spec FR-4). `result`를 낸 뒤 프로세스가 무엇으로 끝나든 그 턴은 바뀌지 않고,
  `result` 없이 죽으면 종료 코드가 0이어도 실패다. 실패를 보고한 턴의 `exitCode`는 null이다(프로세스가 살아 있다).
- **노는 프로세스가 10분까지 남는다.** Windows에서는 그동안 그 프로세스가 repo 폴더를 작업 디렉토리로 쥐고 있어 **탐색기에서 그
  폴더의 이름을 바꾸거나 지울 수 없다**(전에는 턴이 도는 동안만 그랬다). 대화를 끝내거나 repo를 지우면 내리는 것은 6단계다 —
  그때까지 이 가지에서는 유지 시간이 지나야 내려간다. spec §7에 없던 대가라 사용자에게 알린다.

**plan과 달라진 것.**

- **실패를 보고한 턴은 닫기 전에 100밀리초 stderr를 기다린다** (`STDERR_SETTLE_MS`). 실패 이유는 stderr인데 stdout의 `result`와
  다른 파이프라 순서가 없다 — 곧바로 닫으면 이유가 비기도 했다(전체 테스트 부하에서 흔들려 찾았다). 그 사이 프로세스가 끝나면
  `died`로 끝나 종료 코드가 남는다. 멈춘 턴과 성공한 턴은 기다리지 않는다.
- **멈춘 턴에 백그라운드 작업이 남았으면 그 프로세스를 다시 쓰지 않는다** (`TurnEnd`의 `retire`). 남은 작업이 끝나면 CLI가 시키지
  않은 턴을 돌아 다음 턴의 줄과 섞인다. manager가 정리해서 내리고(`discard('graceful')`) 다음 턴은 새 프로세스가 `--resume`으로 잇는다.
- **CLI가 시키지 않은 턴을 도는 중에 보낸 지시는 그 턴의 `result` 뒤부터 받는다** (`skippingStray`). CLI가 우리 메시지를 줄
  세웠다가 앞 턴 뒤에 돌기 때문이다(0단계 실측). 턴 밖의 `result`는 어느 쪽이든 `onError`로 알린다.
- 뒤따르는 턴이 시작하면(`init`) 유예로 끊지 않는다는 표식(`followUp`)이 따로 필요했다 — 유예 타이머만 끄면 그다음 줄이 다시 건다.
- 턴별 비용은 어댑터가 `model_usage_since_last_result`의 `costUSD` 합으로 읽고, 그 필드가 없는 판에서만 세션이 `total_cost_usd`의
  차를 낸다. 창 크기도 그 필드에서 고른다(없으면 `modelUsage`).
- 가짜 CLI의 `events` 시나리오에서 **JSON이 아닌 줄을 `result` 앞으로 옮겼다.** 떠 있는 프로세스에서 턴은 `result`에서 끝나고
  그 뒤의 줄은 어느 턴에도 실리지 않는다(FR-7) — e2e 전체에서 이것 하나가 빨개졌다. 화면의 순서는 같다.
- 가짜 MCP CLI는 세션 모드에서 **메시지를 받은 뒤에** 도구를 부른다 — 뜨자마자 부르면 턴이 열리기 전이라 401이다(2단계의 FR-16).
- 가짜 CLI에 `--scenario die`(턴 도중 죽음), `ONE_DESK_FAKE_PID`, `ONE_DESK_FAKE_IGNORE_INTERRUPT`를 더했다.

**다시 쓴 테스트** (의미가 바뀐 것): "비정상 종료하면 failed" → "CLI가 실패를 보고하면 failed — 종료 코드는 없다" + "턴 도중에 죽으면
failed이고 종료 코드가 남는다", "claude가 성공 result를 낸 뒤 비정상 종료해도 failed" → "…그 턴은 succeeded" + "result 없이 죽으면
failed — 종료 코드가 0이어도"(conversation-fixes FR-12를 FR-4가 뒤집은 자리), 준비물 테스트 셋(치우기는 프로세스가 끝난 뒤 —
기다린다), WSL 취소·시간 초과(누른 순간에는 말만 한다 — 가짜가 듣지 않게 하고 유예를 200밀리초로 줄여 그룹 TERM을 본다),
`withScript`의 스크립트 틀(stdin이 닫히기를 기다리지 않고 첫 입력에 답한다 — 두 길 겸용). 테스트 정리 둘은 임시 폴더를 다시
지워 본다(턴이 끝난 뒤에도 프로세스가 잠깐 그 폴더를 쥔다 — `rmSync`의 `maxRetries`는 이벤트 루프를 막아 stdin 닫기조차 못 나간다).

**변이 (24개 전부 잡혔다 — 처음에 하나가 살아남아 테스트를 더했다).**

| 변이 | 잡은 테스트 |
|---|---|
| `interrupt`가 곧바로 프로세스를 끝낸다 · 가짜 CLI가 interrupt에 프로세스째 끝난다 | 세션: interrupt는 도는 턴만 끝낸다 · manager: 취소는 도는 턴만 멈춘다 |
| 유예 뒤에도 끝내지 않는다 | manager: 멈추라는 말을 듣지 않으면 유예 뒤에 프로세스째 끝낸다 · WSL 그룹 TERM 둘 |
| 백그라운드가 남아도 첫 `result`에서 닫는다 | 세션: 뒤따른 턴의 result에서 끝낸다 |
| 뒤따르는 턴이 와도 유예로 끊는다 / 안 와도 기다리기만 한다 | 세션: 유예 둘 |
| 앱 종료가 도는 것만 끝낸다 | manager: cancelAll은 노는 프로세스까지 끝낸다 |
| 서명에서 모델·권한을 뺀다 · manager가 서명을 run마다 새로 만든다 · claude도 옛 길로 띄운다 · 유지 시간을 늘 0으로 둔다 | 세션: 서명 · manager: 대화마다 프로세스 하나(여덟) |
| `retire` 표식을 안 싣는다 / manager가 무시한다 | 세션·manager: 멈춘 턴에 백그라운드 작업이 남았으면 |
| `--input-format`을 붙이지 않는다 | 세션: 인자 하나만 는다(붙이지 않으면 가짜가 옛 모드로 돌아 나머지도 빨개진다) |
| 턴 밖 `result`를 알리지 않는다 · 시키지 않은 턴의 줄을 걸러내지 않는다 | 세션: 턴 밖의 줄 둘 |
| 턴 도중 죽어도 `died`가 아니다 | 세션·manager 여섯 |
| 누적 비용을 그대로 쓴다 · 턴별 필드를 읽지 않는다 | 세션: 턴마다의 비용 둘 |
| graceful이 유예 뒤에 끝내지 않는다 | 세션: stdin을 닫아도 끝나지 않으면 |
| 실패 보고 뒤 stderr를 기다리지 않는다(**처음에 살아남았다**) / 성공한 턴도 기다린다 | 세션: 닫기 전에 stderr를 잠깐 기다린다 · 성공한 턴은 기다리지 않는다 |

**e2e (3단계 끝, 실제 앱 전체).** 45파일 97개 가운데 92 통과 · 4 건너뜀 · 1 실패(`events` — 위의 `result` 뒤 줄). 가짜를 고친 뒤
그 파일만 다시 돌려 2개 통과. **고친 뒤에 전체를 다시 돌리지는 않았다** — 바뀐 것은 그 시나리오의 줄 순서 하나다.

**진짜 claude로 본 것** (2.1.330 실행 파일 + `probes/fake-model-server.cjs` — 구독을 쓰지 않는다, 임시 테스트라 남기지 않았다).
`createClaudeSession`으로 네 턴(두 턴 → 20초짜리 턴을 3초에 멈춤 → 다음 턴)을 아홉 번: 전부 한 프로세스에서 돌았고, 멈춘 턴은
제어 응답 2밀리초 · `result` 8밀리초 안에 끝났고, stdin을 닫으면 150밀리초 안에 종료 코드 0으로 끝났다. 멈추는 시점을 지시 뒤
0~2,500밀리초로 바꿔 스무 번(`init` 앞·뒤 포함): 턴마다 `result`가 정확히 하나였고(`result_index`가 1씩 는다) 턴 밖의 줄이 없었다.
처음 한 번의 실패는 임시 테스트의 문법 실수(세미콜론 없는 줄 뒤의 괄호)였다. **진짜 모델로는 돌리지 않았다** — 8단계의 `realCli`다.

### 4단계 — ACP 클라이언트와 번역 (2026-12-16)

순수한 두 모듈이다 — 프로세스를 띄우지 않고 아직 어디에도 배선하지 않았다(사용자에게 달라진 것 없음).

**만든 것**

- `core/runner/acp/client.ts` — 줄 단위 JSON-RPC. `request`(시간 제한은 선택 — 턴은 끝없이 기다린다)·`notify`·`onNotification`·
  `onRequest`·`onLine`(파싱 전의 줄, FR-21)·`close`(기다리던 요청을 `AcpClosedError`로 푼다). 오류는 `AcpRpcError`·`AcpTimeoutError`·
  `AcpClosedError` 셋으로 갈린다 — 세션이 "실패 이유"·"프로세스를 내린다"·"죽음"을 가르는 재료다.
- `core/runner/acp/translate.ts` — `createAcpTranslator({ runId, dialect, costBefore, now })` → `begin`·`update`·`asked`·`finish`·`abort`·`cost`.
- `core/runner/fixtures/opencode-acp/` — 진짜 줄 14개 파일(1.18.30·2.0.18·2.3.2). `probes/make-acp-fixtures.cjs`가 실측 기록에서 뜬다.
  원본과 다른 점 셋(경로 가리기 · 2,000자 넘는 문자열 줄임 · `available_commands_update` 빼기)은 그 폴더의 README에 있다.
- 도구 이름 → 효과 표가 `opencode.ts`에서 `opencode.detail.ts`로 옮겨 갔다(`opencodeToolEffect`) — 번역기와 `parseLine`이 같이 쓴다.

**계획과 달라진 것**

1. `finish(response)`가 `finish(response, { sessionId, interrupted })`다. **시키지 않은 `cancelled`는 실패다**(FR-4) — 번역기가 가르려면
   우리가 멈췄는지를 알아야 한다. 멈춘 턴에 오류 카드("턴을 끝까지 돌지 못했습니다")가 서면 안 되기도 한다.
2. `asked(toolCallId)`가 늘었다(FR-15). 권한 물음을 거부한 도구의 공지는 **그 도구가 실패로 끝나는 자리에, 끝나지 않으면 턴의 끝에 한 번**
   선다. 세션이 물음을 받는 순간 따로 내면 실패 줄의 공지(오류 문구로 알아본 것)와 겹친다. 2.0.18은 거부하면 프롬프트가 오류로 끝나
   실패 줄이 아예 없다 — 그 픽스처(`2.0.18-ask-reject`)가 턴 끝의 공지를 고정한다.
3. **2.x 하위 세션의 조각은 버린다.** 자식의 글이 부모 세션의 이름으로 오고 표식은 `_meta`의 `opencode/child-session`뿐이다
   (`2.3.2-subagent` 실측) — 섞으면 자식의 말이 부모의 답이 된다. FR-7a가 그 도구를 끄므로 올 일이 없어야 하는 줄의 안전망이다.
4. **턴 앞의 누적 비용을 모르면 그 턴의 비용도 모른다(null)** — 이어받은 세션의 첫 턴이다. 처음 본 값을 기준으로 삼으면 그 값이 이미
   이 턴의 몫을 품어 0이 되고, 0은 "안 썼다"는 거짓말이다. 비용 갱신을 한 번도 못 본 턴도 null이다. `cost.amount`가 세션 누적이라는
   것은 여전히 재지 못했다(무료·가짜 모델은 늘 0이다) — 8단계의 진짜 CLI에서 본다.
5. 압축 공지는 `status: completed`만 낸다. 실측한 값은 `started`·`failed`뿐이라 **끝난 압축의 값은 추정이다**.
6. 1.x의 `tool_call`에는 `name`이 없어 그때의 `title`이 도구 이름이다(뒤의 title은 명령·파일 이름으로 바뀐다). `tool_call` 없이 온
   update는 이름이 빈 도구다 — title을 이름 자리에 세우지 않는다.

**확인**

- `pnpm typecheck` 오류 0, `pnpm lint` 깨끗, `pnpm test` 4001 통과 / 62 건너뜀(3단계 3934 + 67).
- `run`을 읽던 때와 같은 모양인지: `opencode-v2/shapes-2.3.2.jsonl`을 `parseLine`으로 읽은 이벤트와 read·edit·shell의
  `tool_use`·`tool_result`, 편집 세부, 글·사용량·결과의 **필드 이름**을 나란히 비교한다(`translate.test`의 마지막 describe).
  1.x 쪽은 나란히 놓을 `run` 픽스처가 같은 도구로 없어 비교하지 않았다.
- 변이 72개(번역기 54 · 클라이언트 18): 69개 잡힘. 처음에 살아남은 둘은 고쳤다 — "공백뿐인 생각도 낸다"(테스트가 `finish`의
  반환값만 보고 있었다), "빈 줄도 줄이다"(줄 분할기가 이미 거르는 것을 클라이언트가 한 번 더 걸렀다 — 그 줄을 지웠다).
  남은 하나("거부 문구가 있어도 물음 공지를 쓴다")는 두 갈래의 문구가 같아 결과가 같다.

### 5단계 — opencode 세션 (2026-12-16)

**만든 것**

- `core/runner/session/acpSession.ts` — `createAcpSession(codec, spec, deps, timing)`. `opencode acp` 하나를 띄워 대화 하나를 맡는다.
  `acpPromptText`(FR-19), `PREPARE_TIMEOUT_MS`(30초, FR-24), `DISPOSE_GRACE_MS`(5초), `ACP_MODE`(`build`, FR-13).
- `core/runner/adapters/opencode.ts` — `opencodeAcpCommand`(명령은 `acp` 하나, 권한은 `run`을 띄우던 때와 같은 환경변수),
  `opencodeConfigFingerprint`, `sessionSignature`, `openSession`. 최소 버전 1.18.30.
- `core/runner/fixtures/fake-opencode-acp.mjs` — 가짜의 ACP 모드. `fake-opencode.mjs`가 `acp` 인자를 받으면 이리로 온다. 진짜와 뜻이
  다른 호출(권한 환경변수 없이 뜸 · fs/terminal 능력을 켬 · `mcpServers`를 줌 · 2.x에서 `mode=build` 없이 프롬프트)은 exit 2다.
- `core/context/assemble.ts` — `slashCommands`(필수). opencode의 지시는 `/`로 시작해도 슬래시 갈래를 타지 않는다(FR-19).
- `core/runner/permission.ts` — `OPENCODE_V2_FULL_DENIED`(`subagent`·`question`, FR-7a — spec §7의 9를 사용자가 "기본값으로 진행"으로 승인).
- 지운 것: 실행 서비스의 `verifyRunnable` 옵션과 `provisionFor`의 확인, `opencode.verify.ts`의 세션 확인(`api session.get`)과
  "모델 없는 variant" 검사(variant는 이제 세션이 옵션 목록으로 본다).

**계획과 달라진 것**

1. **handshake는 프로세스를 띄울 때가 아니라 첫 턴 안에서 한다.** opencode는 세션을 열 때 MCP 서버에 붙는데 MCP 토큰은 턴이 도는
   동안에만 유효하다(FR-16) — 띄울 때 열면 붙지 못한다. 덤으로 handshake의 줄이 그 턴의 원본 로그에 남고, handshake의 실패가 그 턴의
   실패 이유가 된다. 그래서 준비 중의 멈추기는 `session/cancel`이 아니라 프로세스를 끝낸다(말할 세션이 아직 없다).
2. **이어받을 때 agent가 되풀이하는 지난 대화는 원본 로그에 쓰지 않는다.** `session/load`는 지난 대화를 `session/update`로 전부 다시
   보낸다 — 그대로 쓰면 이을 때마다 대화 전체가 그 턴의 `raw.jsonl`에 다시 쌓인다. 프롬프트를 보내기 전의 `session/update` 줄만 건너뛴다
   (응답 줄은 남는다).
3. **실행 직전 확인의 입력이 줄었다** — `{executable, cwd, permission, dialect}`. 모델·variant·세션 id는 확인이 아니라 세션이 본다:
   없는 variant는 옵션 목록으로("이 모델의 variant는 low · medium · high입니다 — ultra은(는) 없습니다."), 없는 세션은 `session/load`의
   거부로. opencode-v2 FR-9a(2.3.2의 `--session`이 없는 id로 새 세션을 만든다)는 그 인자를 쓰지 않으므로 사라졌다.
4. **전역 설정 폴더는 `~/.config/opencode`다** — 1.18.30(`debug paths`)·2.3.2(`debug paths config`) 둘 다, Windows에서도(실측).
   `XDG_CONFIG_HOME`이 있으면 그 아래다. 2.x의 지문만 전역을 본다(1.x는 새 프로세스만 설정을 읽는다 — 그때 프로젝트 지문이 잡는다).
5. **`opencode.command.test`·`opencode.v2.test`는 그대로 뒀다.** 옛 `buildCommand`가 7단계까지 남으므로 그 테스트도 같이 지운다.
   새 모양은 `opencode.session.test`(명령·지문·서명·띄우기 직전 확인)가 본다.
6. **manager의 판정·실패 이유 테스트를 프로세스 없는 세션으로 다시 썼다**(`scriptedAdapter`). 그 테스트들은 opencode의 `run` 줄을 내는
   한 번짜리 스크립트로 manager의 규칙을 보고 있었다 — CLI의 모양과 떼어 놓았다. 진짜 어댑터 + 가짜 `acp`로 manager를 도는 것은
   새 describe "RunManager — opencode 세션"이다.
7. **가짜를 복사해 쓰는 테스트는 옆 파일도 같이 옮겨야 한다**(`index.test`의 `withV2`) — `fake-opencode.mjs`가
   `fake-opencode-acp.mjs`를 상대 경로로 불러온다. 빠지면 `--version`조차 못 떠 인증이 `unknown`이 된다.

**사용자가 보게 되는 것 (이 단계)**

- OpenCode 최소 버전이 1.4.0 → **1.18.30**이다. 그 사이의 버전은 실행 전에 막힌다.
- OpenCode의 생각 시간과 하위 에이전트의 걸린 시간은 **우리 시계로 잰다**(ACP의 줄에는 시각이 없다) — `events.e2e`의 카드가
  `34초`(CLI가 준 값)에서 `1초`(가짜가 쉰 1.2초)가 됐다.
- 1.x 전체 허용에서 `--dangerously-skip-permissions`가 사라졌다. 권한은 `OPENCODE_PERMISSION`의 `"*": "allow"`와 15개 키가 연다 —
  그래도 물음이 오면 거부하고 공지를 남긴다(FR-15).
- 2.x 전체 허용에서 하위 에이전트(`subagent`)와 묻는 도구(`question`)가 없다(FR-7a).
- OpenCode에서 `/…`로 시작하는 지시는 글자 그대로 간다(슬래시 커맨드로 펼치지 않는다 — 피커도 원래 OpenCode에서는 꺼져 있다).
- OpenCode 대화의 둘째 턴부터는 프로세스를 다시 띄우지 않는다. 모델·variant를 바꿔도 그렇다(권한·작업 디렉토리·프로젝트 설정이
  바뀌면 다시 띄우고 다시 확인한다).

**확인**

- `pnpm typecheck` 오류 0, `pnpm lint` 깨끗, `pnpm test` 4062 통과 / 62 건너뜀(4단계 4001 + 61).
- `pnpm test:e2e` 전체 93 통과 / 4 건너뜀 / 실패 0 (3단계 뒤로 처음 다시 돌린 전체다 — 3단계가 고친 `events.e2e`도 여기서 확인됐다).
  그 뒤에 고친 것(가짜의 스위치 셋 · 아래 중복 판정 한 줄)은 OpenCode를 쓰는 e2e 다섯(`events`·`opencode-v2`·`workspace-defaults`·
  `agent-setup`·`agent-status`, 13개)을 다시 빌드해 돌렸다.
- 변이 61개(세션 35 · 어댑터 20 · 조립·권한 6): 처음에 54개 잡힘. 남은 일곱:
  - 고친 것 다섯 — "권한 물음을 공지로 남기지 않는다"(거부하면 실패 줄 없이 오류로 끝나는 2.0.18 모양을 가짜에 더했다 —
    `ONE_DESK_FAKE_ACP_ASK=abort`), "모르는 요청에 답을 준다"(`ONE_DESK_FAKE_ACP_ASK_FS`), "유예 뒤에도 끝내지 않는다"
    (`ONE_DESK_FAKE_ACP_STAY`), 슬래시 배선 둘(`execution.test`의 "슬래시로 시작하는 지시는 claude에서만…").
  - 코드에서 지운 것 하나 — "프롬프트 전의 update도 번역한다". 번역기가 프롬프트를 보낼 때 서므로 같은 판정을 두 번 하고 있었다.
  - 찾을 글이 달라 건너뛴 하나("최소 버전을 1.4.0으로")는 고쳐서 다시 돌려 잡혔다.
- **재지 않은 것**: 진짜 `opencode acp`로 세션을 통째로 도는 것(8단계의 `realOpencode`). 이 단계의 세션은 가짜로만 돌았다 — 줄의
  모양은 4단계의 진짜 픽스처가, 가짜가 진짜와 뜻이 다른 호출을 거부하는 것은 가짜 자신이 지킨다.

### 6단계 — 수명과 화면 (2026-12-16 ~ 17)

**만든 것**

- `setting.ts` — `agents.session.idleMinutes`(0~120의 정수, 기본 10). 상한은 `shared/models.ts`의 `SESSION_IDLE_MAX_MINUTES` 한
  자리이고 설정 화면의 칸과 저장소가 같이 본다. manager의 `sessionIdleMs`가 턴이 끝날 때마다 읽는다(바꾼 값은 다음에 끝나는
  턴부터 — 이미 놀고 있는 프로세스의 타이머는 그대로다).
- `manager.retire(conversationId)`·`retireCwd(matches)`, `StartSpec.retireAfterTurn`(필수 — 정기 실행의 `fromSchedule`이 흐른다).
- `core/index.ts`의 내리는 계기: 대화 끝내기 · workspace 삭제 · repo 삭제 · repo 경로/실행 환경 변경(`retireSessionsAt` —
  `pathKey`로 비교한다).
- `core.liveAgentProcesses()` → `AppInfo.liveAgentProcesses`(main이 버전과 같이 합친다).
- IPC `settings:getSessionIdleMinutes`·`setSessionIdleMinutes`(채널·클라이언트·preload·핸들러 네 자리).
- 설정 앱 탭의 절 `agent 프로세스` — `유지 시간(분)` 칸과 `유지 시간 저장`. 초안 state는 `SettingsPanel`이 쥔다. 읽기 전에는
  칸을 열지 않고, 빈 칸은 0이 아니라 오류다(`Number('')`가 0이라 그대로 두면 칸을 비운 사람이 "곧바로 내림"을 저장한다).
- 에이전트 현황 패널의 `떠 있는 프로세스 N`(0이면 줄이 없다).

**계획과 달라진 것**

1. **`App.test`의 배선 한 줄은 없다.** 설정 절은 `useClient()`로 직접 읽고 쓰고, 현황 줄은 패널이 이미 읽는 `app.info()`에
   실려 온다 — App이 내려보내는 prop이 늘지 않았다.
2. **repo의 경로·실행 환경을 바꾸면 옛 경로의 프로세스를 지금 내린다.** 서명(cwd·실행 환경)이 달라 다음 턴에 어차피 갈아
   띄우지만, 그 대화에 다음 턴이 없으면 옛 폴더를 유지 시간만큼 붙잡는다.
3. workspace 삭제는 cwd가 아니라 **그 workspace의 대화(뿌리 run id)** 로 내린다 — repo 밖의 폴더에서 돈 대화도 있다.

**확인**

- `pnpm typecheck` 오류 0, `pnpm lint` 깨끗, `pnpm test` 4089 통과 / 62 건너뜀(5단계 4062 + 27).
- 변이 30개(core 배선 13 · manager 3 · 저장소 4 · 설정 화면 8 · 현황 2): 28개 잡힘. 살아남은 둘은 테스트가 없던 갈래였다 —
  "repo 실행 환경을 바꿔도 내리지 않는다"(가짜 wsl로 WSL repo를 host로 바꾸는 테스트를 더했다), "이어 보낸 정기 실행 턴을 내리지
  않는다"(`resume`에 `fromSchedule`을 준 테스트를 더했다). 둘 다 다시 돌려 잡혔다.
- e2e는 설정·현황 화면을 쓰는 여덟 파일(`agent-setup`·`agent-status`·`asset`·`opencode-v2`·`settings`·`terminal`·
  `workspace-defaults`·`wsl`, 27 통과 / 1 건너뜀)만 다시 빌드해 돌렸다. **전체는 7단계 끝에 돈다.** 새 IPC 두 채널의 왕복
  (preload → `ipcMain.handle`)은 8단계의 `session.e2e`가 본다 — 지금은 단위 테스트의 가짜 클라이언트까지만 묶여 있다.
- Windows 전용 "턴을 끝내고 놀고 있는 프로세스의 손자도 돌아오기 전에 죽인다"(`manager.test`)가 FR-10을 노는 세션으로 고정한다.

### 7단계 — 옛 길을 지웠다 (2026-12-17)

**지운 것**

- `session/oneShot.ts`, `AgentAdapter`의 `buildCommand`·`parseLine`·`errorEventsAreFailureReasons`·`parsePlanUsage`와 타입
  `ResolvedRunSpec`. `sessionSignature`·`openSession`은 **필수**가 됐다 — manager의 "세션을 내지 않는 어댑터" 갈래가 없다.
- opencode 어댑터의 `run` 인자 조립(`buildCommand`·`buildV2Command`)과 `run` 줄을 읽던 `parseLine` 전체(도우미 아홉 포함).
  `debug`·`models` 조회는 `parseLine`을 쓰지 않아 남길 것이 없었다.
- 테스트 `opencode.command.test`·`opencode.v2.test`·`opencode.parse.test`(세 파일 101개 가운데 97개)와 `run` 줄 픽스처 `fixtures/opencode-v2/`
  (원본은 `docs/sdlc/opencode-v2/probes/`에 남는다). preflight 테스트 넷은 `opencode.preflight.test`로 옮겼다.
- 가짜 opencode의 `run` 갈래(1.x 기본·events 시나리오, 2.x). **가짜는 이제 `run`을 exit 2로 거부한다** — 턴마다 띄우던 길이
  어딘가 남아 있으면 거기서 드러난다(가짜 wsl.exe의 `--`와 같은 규칙).
- `rg -n "buildCommand|oneShot|--format', 'json'" core/` 출력 없음.

**계획과 달라진 것**

1. **`SpawnSpec`은 남겼다.** 세션의 명령(`claudeSessionCommand`·`opencodeAcpCommand`)이 돌려주는 타입이다.
2. **claude 어댑터가 제 세션의 codec이다.** 옛 `buildCommand`를 감싸던 `CODEC`이 없어지고 어댑터에 `command(spec)`이 생겼다.
   `claudeArgs`가 `--input-format stream-json`을 늘 넣는다.
3. **가짜 claude의 "예전 모드"는 남는다.** `--input-format stream-json` 없이 뜨는 길은 one-shot run이 아니라 슬래시 커맨드
   probe와 인증 확인이 쓰는 길이다(제품 코드 `commands/probe.ts`·`agent/exec.ts`가 지금도 그렇게 띄운다).
4. **`execute`의 안쪽 실패 판정을 번역기로 옮겼다** (opencode-v2 FR-20). `run` 줄을 읽던 `parseLine`만 그것을 봤고 ACP 번역에는
   없었다 — 옛 길을 지우면 판정이 통째로 사라질 자리였다. `translate.ts`의 `executeFailedInside`가 `execute`에 한해 세부의
   `error`를 한 겹·두 겹 모두 본다. **ACP에서 이 모양은 재지 않았다**(우리 MCP 서버는 codemode를 꺼 `execute`로 불리지 않는다.
   `run`에서는 `state.metadata.metadata.error`였고, ACP의 `rawOutput.metadata`는 셸에서 안쪽 겹만 왔다 — 2.3.2 실측).
5. **진짜 CLI 테스트 셋을 세션으로 다시 썼다**(8단계의 일을 컴파일에 필요한 만큼 당겼다). `mcp/realCli`·`proposals/realCli`는
   세션 명령으로 띄워 stdin에 메시지 한 줄을 쓰고 닫는다. `mcp/realOpencode`는 어댑터의 `openSession` → 세션의 한 턴이고,
   끝난 도구는 원본 줄이 아니라 번역된 이벤트에서 센다. **셋 다 이 단계에서는 돌리지 않았다** — 8단계가 돌린다.
6. 4단계의 "run을 읽던 때와 같은 모양이다" 비교(`translate.test`)는 비교 대상(`parseLine`)이 없어져 지웠다. 가짜 ACP의
   events 시나리오는 `acpSession.test`의 새 테스트가 세션을 통과시켜 본다(예전에는 `fixtures.test`가 `parseLine`으로 봤다).
7. **세부의 두 겹 읽기를 걷었다.** `opencode.detail`의 `state.metadata.metadata` 갈래는 2.x `run` 줄의 모양이었다. ACP의
   `rawOutput.metadata`는 세 버전 모두 한 겹으로 온다(픽스처 14개의 도구 결과 전부) — 변이가 살아남아 죽은 갈래인 것이 드러났다.

**확인**

- `pnpm typecheck` 오류 0, `pnpm lint` 깨끗, `pnpm test` 3971 통과 / 61 건너뜀(6단계 4089에서 옛 테스트 97개를 지우고 새로 더한 것을 합친 수).
- **전체 `pnpm test:e2e` 93 통과 / 4 건너뜀 / 실패 0** (45파일, 368초) — 6단계가 미룬 전체 실행을 겸한다. 그 뒤에 고친 것(7번)은
  `events`·`opencode-v2` 두 파일(4개)을 다시 빌드해 돌렸다.
- 변이 17개(세부 9 · `execute` 판정 4 · claude 인자 1 · 리눅스 패키지 환경 2 · 가짜의 `run` 거부 1): 15개 잡힘. 살아남은 둘 —
  "실패한 다른 도구에도 세부를 싣는다"는 같은 뜻의 변이다(셸이 아닌 도구의 실패에는 `exit`·`interrupted`가 없어 어차피 세부가
  없다). "두 겹 metadata의 안쪽을 읽지 않는다"는 위 7번으로 그 갈래를 지웠다.
- **재지 않은 것:** 진짜 CLI 테스트 셋(다시 쓰기만 했다), ACP에서 `execute`의 안쪽 실패 모양.

### 8단계 — e2e와 진짜 CLI (2026-12-17)

**더한 것**

- `e2e/session.e2e.ts` 다섯 — 가짜 CLI가 답에 적는 pid로 본다. (1) 같은 대화의 두 턴이 같은 pid · 멈춘 뒤에도 그 pid가 살아 있고 다음 턴을
  받는다 · 권한을 바꾸면 다른 pid이고 옛 프로세스는 없다 · 대화 줄은 하나, 턴은 다섯. (2) 설정 앱 탭의 `유지 시간(분)`을 0으로 저장하면
  (다녀와도 0) 턴마다 새 pid이고 현황 패널에 `떠 있는 프로세스` 줄이 없다. (3) 대화를 끝내면 그 프로세스가 내려가고 패널의 수가 준다.
  (4) 앱을 끄면 놀던 프로세스와 **그것이 띄운 detached 자식**까지 남지 않는다. (5) OpenCode(acp) — 두 턴이 같은 pid, 멈춘 뒤에도 같은 pid.
- 가짜 claude의 `ONE_DESK_FAKE_CHILD=1`(세션 모드에서 detached 자식을 한 번 띄우고 답 끝에 ` child:<pid>`).
- `core/runner/session/realCli.test.ts`(진짜 claude) — 한 프로세스에서 네 턴: 낱말을 기억시킨다 → 되묻는다(같은 pid, `--resume` 없음) →
  긴 글을 3초 뒤 `interrupt`로 멈춘다(턴은 `reported`로 끝나고 pid가 산다) → 다시 되묻는다(같은 pid).
- `core/mcp/realOpencode.test.ts`의 "세션 — 한 프로세스가 대화를 받는다"(세 바이너리 공통) — 두 턴이 한 프로세스에서 앞 턴을 기억한다 ·
  `session/cancel`로 멈춰도 프로세스가 남아 다음 턴을 받는다 · 내린 뒤 새 프로세스가 `session/load`로 같은 대화를 잇는다.
- `core/files/realCli.test.ts`를 세션의 입력 모양(`--input-format stream-json` + 사용자 메시지 한 줄)으로 옮겼다 — `@` 중화는 프롬프트가
  claude에 닿는 모양에 달린 약속이라 같은 통로로 봐야 한다.
- `e2e/wsl-real.e2e.ts`의 8단계를 새 약속에 맞추고 8b단계를 더했다(아래 "찾은 것 2").

**찾은 것**

1. **정리해서 내린 프로세스의 detached 자식이 e2e의 앱 종료를 막는다.** 대화 끝내기·유지 시간 0으로 프로세스를 정리해서 내리면 그것이
   띄워 둔 detached 자식은 남는다(설계대로 — 턴마다 프로세스가 끝나던 때와 같다). Windows에서 그 자식은 Electron의 출력 파이프(Playwright가
   쥔 것)를 물려받고 있어 `app.close()`가 60초 타임아웃까지 끝나지 않았다. 제품의 결함이 아니라 관찰 통로의 문제다 — 그래서 "대화를
   끝내면 내려간다"(자식 없음)와 "앱을 끄면 자식까지 남지 않는다"(한 대화)를 두 시나리오로 갈랐다.
2. **`wsl-real.e2e`의 "취소 뒤 프로세스가 남았다"는 이제 약속이 아니다.** 첫 실행에서 8단계가 빨개졌다 — 멈춘 뒤에도 WSL 안의 claude와
   그것이 쥔 MCP 브리지(Windows 쪽 Electron)가 남아 있었다. FR-8이 정한 그대로다(멈추기는 프로세스를 끝내지 않는다). 그 단계를
   "그 턴이 띄운 것(Bash 도구의 셸·python)은 끝나고 대화의 프로세스와 브리지는 남는다"로 고치고, **8b: 멈춘 그 프로세스가 다음 턴을
   받는다**(스캔의 claude pid가 같다)를 더했다. 고친 뒤의 실측(Ubuntu-24.04 · claude 2.1.296): 멈춤 44ms, 턴의 프로세스 정리 210ms,
   8b의 답 `AFTER_OK`·같은 pid, 앱 종료 뒤 WSL·Windows 양쪽에 남은 것 없음(터미널 백그라운드 작업 다섯 포함). 모델 호출은 넷이 됐다.
3. **턴이 끝난 뒤에 프로세스가 내려가므로, 그 cwd를 곧바로 지우는 테스트가 Windows에서 흔들린다.** `execution.test`의 홈 대화 describe만
   프로세스의 cwd(임시 폴더)를 `afterEach`에서 지운다 — 유지 시간 0이어도 내리기는 턴의 끝 **뒤**라, 부하가 걸린 전체 실행에서 한 번
   EBUSY로 빨개졌다(단독·core만으로는 재현되지 않았다 — 오류 글을 잡지 못해 원인은 추정이다). `rmSync`에 재시도를 줬다. 같은 전체
   실행들에서 `DrawingWindow.test`의 1초 `waitFor`도 한 번 빨개졌다 — 이 작업이 손대지 않은 렌더러 테스트이고 다시 돌리면 통과한다.

**확인**

- `pnpm test:e2e session` 5 통과. 배선 변이 아홉 전부 잡힘 — 대화 끝내기가 내리지 않는다 · 앱 종료가 노는 것을 끝내지 않는다 · 멈추기가
  프로세스를 죽인다 · claude 서명에서 권한을 뺀다 · 유지 시간 설정을 읽지 않는다 · 설정 저장 핸들러가 저장하지 않는다 · 설정 읽기가
  IPC를 건너지 않는다 · `liveAgentProcesses`가 늘 0 · opencode가 `session/cancel`을 보내지 않는다.
- **진짜 claude**(2.1.330, haiku): `session/realCli`·`mcp/realCli`·`files/realCli` 3 통과 — 한 프로세스의 두 턴이 기억한다, 멈춰도
  프로세스가 남는다, init에 MCP 서버가 붙고 도구 열둘이 보인다, stream-json 입력에서도 `@` 중화가 선다. 중화를 끄면(`assemble.ts`의
  `&#64;`와 `NEUTRAL_AT`) `files/realCli`가 빨개진다 — repo 안팎의 비밀 낱말을 둘 다 답했다.
- **진짜 OpenCode**(무료 모델 `opencode/big-pickle`): 2.3.2 — 권한 여섯(읽기 전용의 구멍 넷 · 편집 허용 · 읽기 전용 MCP) + 세션 1 통과.
  1.18.30 — 읽기 전용 MCP · 셸 막힘 둘 + 세션 1 통과. 2.0.18 — 확인할 수 없는 바이너리 넷(읽기 전용·편집 허용은 실행 전에 막힘, 전체
  허용에서 셸·파일·MCP 직접 호출) + 세션 1 통과. 나머지는 그 바이너리의 것이 아니라 건너뛴다.
- `ONE_DESK_REAL_WSL=1 pnpm test:e2e wsl-real` 통과(위 2).
- **전체 `pnpm test:e2e` 98 통과 / 4 건너뜀 / 실패 0** (46파일, 402초). `pnpm typecheck` 오류 0, `pnpm lint` 깨끗, `pnpm test`는 아래 "찾은 것 3"을
  고친 뒤 다시 돌렸다.
- **실제 앱 캡처**(가짜 CLI로 두 턴을 돌린 뒤 현황 패널 · 설정 앱 탭 라이트/다크): 패널의 `떠 있는 프로세스`가 이름 칸(76px)에서 두 줄로
  꺾여 있었다 — `.activity-facts dt`를 100px로 넓혔다. 설정의 절 `agent 프로세스`는 두 스킴 모두 그대로 읽힌다.
- **재지 않은 것:** `core/proposals/realCli.test.ts`(다시 쓰기만 했다 — 진짜 모델을 열두 번 부른다), 패키징한 앱(포터블 exe·AppImage)에서의
  세션, ACP에서 `execute`의 안쪽
  실패 모양, macOS.

### 9단계 — 문서 (2026-12-17)

- `CLAUDE.md`: 현재 상태 절 "agent 프로세스가 대화 동안 떠 있다"(`## 환경변수` 앞), OpenCode 2.x 절·`conversation-events` 절의 `run`·
  `--thinking`·`buildCommand` 문장, 함정 절의 일곱 항목(stdin · 성패 판정 · 취소 · 앱 종료 · 실패 이유 · 2.x 두 자리 · OpenCode의 인자·도구·
  턴의 끝 · 같은 대화의 두 턴)을 새 사실로 고쳤고, 새 함정 둘(프로세스에 매는 것 다섯 · 가짜 CLI의 두 모드와 `run` 거부·detached 자식)을
  더했다. WSL 절의 실측 e2e 설명(모델 호출 넷, 멈춘 뒤 남는 것)과 문서 표의 행도 고쳤다.
- 뒤집힌 설계 문서 일곱에 개정 각주: 전체 설계(취소·토큰 두 자리), `conversation-fixes` FR-12·FR-18, MCP stdio·상시 기동 설계의 토큰,
  OpenCode 어댑터 설계 §6·§7, `opencode-v2` spec 머리(FR-6·7·8·10·14), `conversation-events` FR-21. `opencode-acp` intent는 이미 머리에서
  이 문서를 가리킨다.
- `docs/ideas.md`: "대화 내내 떠 있는 agent 프로세스"를 지우고, 남은 생각(백그라운드 작업이 남은 턴에서 다음 지시 받기 — spec §7의 2)을
  새 항목으로 남겼다.
- `docs/releases/v0.36.0.md` 초안. **버전·태그는 올리지 않았다** — 사용자가 말할 때 한다.
