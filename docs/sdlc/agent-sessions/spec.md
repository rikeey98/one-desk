# Spec: 대화마다 떠 있는 agent 프로세스

- intent: `intent.md` (방향은 사용자가 정했다 — 2026-12-16 "claude와 opencode의 방식을 orca와 동일하게 바꿔줘")
- 상태: **승인됨** (2026-12-16, 사용자 "승인, plan 쓰기") — §7의 여덟 결정은 기본값 그대로다. plan은 `plan.md`. plan을 쓰며 고친 것 둘은
  plan §0에 있다(FR-16a를 더함, FR-28의 자리).
- 작성일: 2026-12-16
- 실측: `probes/` — 스크립트 넷(`fake-model-server.cjs`가 로그인·한도 없이 진짜 CLI를 돌린다)과 그 출력(`out-claude-*`·`out-acp-*`·
  `out-fake-*`·`out-real-*`). 앞선 OpenCode 실측은 `../opencode-acp/`.
- **0단계 실측 반영 (2026-12-16):** §0-2·§0-4를 결과로 바꿨다. 결과가 문장을 바꾼 곳은 FR-3·FR-7a(새로)·FR-14·FR-19·FR-20·FR-22·
  FR-26a(새로), §6, 그리고 §7의 9(새로 생긴 결정 — **2026-12-16 사용자 "기본값으로 진행"으로 승인**)다. §0-1은 로그인 전에 모델 없이 잰 것이고 §0-2가 그 뒤를 잇는다.

## 0. 실측 (2026-12-16, Windows 11)

### 0-1. Claude — `claude -p --input-format stream-json --output-format stream-json --verbose` (2.1.330)

`node probes/claude-stream-probe.cjs <claude.exe> <빈 폴더> two-turns control queue slash mention`. 로그아웃 상태라 모든 턴의 답은
`Failed to authenticate`(`is_error: true`)였다 — 아래는 그 답과 무관하게 성립하는 것이다.

| 본 것 | 결과 |
|---|---|
| 입력 전에 `system/init`이 오는가 | **오지 않는다.** 6초를 기다려도 없고, 첫 사용자 메시지를 넣은 179ms 뒤에 왔다 |
| 턴마다 `init`이 오는가 | 온다 — 두 턴에 둘, `session_id`는 같다 |
| 턴의 끝 | 턴마다 `result` 한 줄. 새 필드 `result_index`(0, 1, …)·`queued_turn_count`·`terminal_reason`이 있다 |
| `result` 뒤 프로세스 | **살아 있다.** stdin을 닫으면 0.7~2.2초 뒤 끝난다(오류 턴 뒤라 종료 코드 1 — 성공 턴 뒤의 코드는 못 쟀다) |
| 사용자 메시지의 모양 | `{"type":"user","message":{"role":"user","content":"…"}}` 한 줄. `content`는 문자열도 블록 배열도 받는다 |
| 제어 요청 | `{"type":"control_request","request_id":…,"request":{"subtype":…}}` → `control_response`. `initialize`·`set_model`·`set_permission_mode`·`set_max_thinking_tokens`·`mcp_status` 성공(`interrupt`는 도는 턴이 있어야 해 §0-2), 모르는 것은 `error_code: unsupported_request` |
| `initialize` 응답 | **사용자 메시지 없이도** 온다(모델 호출 없음). `commands` 132개(`name`·`description`·`argumentHint`), `agents`, `models`(`value`·`supportedEffortLevels`…), `current_permission_mode`. 계정 정보(`account`)도 들어 있다 |
| 슬래시 커맨드 | 프로젝트 커맨드가 `init`의 `slash_commands`에 있고, **메시지 맨 앞의 `/이름`은 펼쳐진다**(세션 기록에 `<command-name>`과 본문이 남는다). 뒤에 붙인 글은 `$ARGUMENTS`가 된다(지금 조립기의 "커맨드 먼저, 맥락 뒤"와 같다). `hello\n/이름`은 펼치지 않는다 |
| `@경로` (`--tools ""`) | **여전히 도구 권한 밖에서 펼친다.** `@secret.txt`와 **repo 밖** `@../outside-secret.txt`가 둘 다 파일 첨부가 됐다(세션 기록). `＠`(U+FF20)·`&#64;`는 첨부가 없다 — 지금의 중화 두 겹(`input-triggers` §6)이 이 모드에서도 필요하고 충분하다 |

### 0-2. Claude — 0단계에서 잰 것 (2026-12-16, 가짜 모델 서버 + 진짜 모델 대조)

두 길로 쟀다. ① **가짜 모델 서버**(`probes/fake-model-server.cjs`, `PROBE_FAKE=1`) — Anthropic messages API를 흉내내는 로컬 서버에
claude를 `ANTHROPIC_BASE_URL`로 붙인다. CLI·도구·세션·제어 요청은 진짜이고 **모델의 답만 지시문대로**다. 로그인·한도가 필요 없고,
claude가 모델에게 보낸 요청을 서버가 전부 적으므로 "무엇이 펼쳐졌는가"를 요청 본문에서 본다. ② **진짜 모델**(haiku, 로그인 뒤) —
같은 케이스 여섯과 WSL 둘로 대조했고 **전부 같은 모양**이었다. 원본은 `probes/out-fake-claude-*`·`out-real-claude-*`.

| 본 것 | 결과 |
|---|---|
| 띄우는 값 | 프로세스를 띄운 뒤 첫 `init`까지 **2.9~3.0초**(사용자 훅 셋 0.7초 포함). 떠 있는 프로세스의 다음 턴은 보낸 지 **0.1초**에 `init`이 온다(가짜 모델 — 모델 지연 제외). 진짜 모델: 첫 턴 5.5초, 둘째 턴 1.8초 |
| stdin 닫기 | 성공한 턴 뒤 **종료 코드 0**, 0.14~0.9초 |
| `interrupt` | 응답 `success`(`still_queued: []`)가 10~18 ms, 이어 `task_notification`(`status: stopped`) · `[Request interrupted by user for tool use]` · **`result`(`subtype: error_during_execution`, `is_error: true`)가 30~40 ms 안**. 도구가 띄운 프로세스가 남지 않았다. **프로세스는 살아 같은 세션으로 다음 턴을 받는다** |
| 백그라운드 작업 | `result`(작업 1개 남음) → **그 사이 보낸 메시지는 곧바로 제 턴으로 돈다**(작업을 기다리지 않는다) → 작업이 끝나면 `task_notification`·`background_tasks_changed`(0개)와 **같은 순간에 시키지 않은 턴이 시작**해 `init` → 답 → `result`가 온다(0.2~2.8초 뒤). 턴마다 `init`이 오고 `result.result_index`가 0·1·2로 오른다 |
| `--resume` | 이 입력 모드와 같이 쓴 새 프로세스가 대화를 잇는다 — 세션 id가 같고, 모델이 앞 턴의 글을 받는다 |
| 사용량 | `result.usage`와 `model_usage_since_last_result`는 **그 턴의 것**, **`total_cost_usd`와 `modelUsage`는 프로세스가 뜬 뒤의 누적**이다. `usage.iterations`는 떠 있는 프로세스에서도 온다(진짜 모델) |
| 도는 중에 보낸 메시지 | CLI가 줄 세워 앞 턴의 `result` 뒤에 제 턴으로 돌린다 |
| `set_model` | 다음 요청의 모델이 실제로 바뀐다(요청 본문: haiku → sonnet). effort를 바꾸는 제어 요청은 없다(`set_max_thinking_tokens`뿐) |
| `--permission-prompt-tool stdio` | 권한 물음이 `can_use_tool` 제어 요청으로 온다(`tool_name`·`input`·`permission_suggestions`·`tool_use_id`). 거부하면 파일이 안 생기고 `permission_denials`에 오른다, 허용하면 생긴다 — **이 spec은 쓰지 않는다**(FR-12). 물음 카드의 재료다 |
| 슬래시 커맨드 | 모델이 받은 글이 `<command-message>`·`<command-name>`·`<command-args>` + 커맨드 본문이다. 뒤에 붙인 맥락 블록은 `<command-args>`와 `$ARGUMENTS`로 들어간다 — 지금의 "커맨드 먼저, 맥락 뒤"가 그대로 돈다 |
| `@경로` (`--tools ""`) | 요청 본문에서 확인: `@secret.txt`와 repo 밖 `@../outside-secret.txt`의 내용이 모델에게 간다. `＠`·`&#64;`·`x@secret.txt`는 가지 않는다 |
| WSL | `wsl.exe -d … --exec bash -lc 'exec "$0" "$@"' claude …`(one-desk의 WSL 갈래와 같은 모양) 아래에서 stdin을 열어 둔 채 두 턴이 돌고, `interrupt`도 같다(진짜 모델, claude 2.1.296) |
| 메모리 | 한 턴 뒤 노는 `claude.exe` 약 240 MB. 이 장비에서는 사용자 설정의 MCP 서버(node 둘, 약 400 MB)가 프로세스마다 같이 뜬다 |

재지 않은 것: WSL의 백그라운드·`--resume`(Windows와 다를 이유를 찾지 못했다), `interrupt` 직전에 도구의 프로세스가 살아 있었는지는
직접 보지 않았다(`task_notification`이 그 명령을 `stopped`로 알린 것으로 본다).

### 0-3. OpenCode — `opencode acp` 두 번째 실측 (모델 `opencode/big-pickle`)

`node probes/acp-session-probe.cjs <opencode.exe> <빈 폴더> <케이스…>`. 권한 환경은 one-desk가 지금 `run`에 넘기는 것과 같게 만들었다
(1.x는 `OPENCODE_PERMISSION`, 2.x는 `OPENCODE_CONFIG_CONTENT`의 최상위 + `agents.build` 규칙). 첫 실측(`opencode-acp`)이 "재지 않은 것"으로
남긴 항목이다.

| 본 것 | 1.18.30 | 2.0.18 | 2.3.2 |
|---|---|---|---|
| 도는 셸(`ping -n 60`)을 `session/cancel`로 멈춤 | 281ms 뒤 `cancelled`, ping 죽음 | 147ms, 죽음 | 141ms, 죽음 |
| 멈춘 뒤 같은 세션의 다음 턴 | 됨 (2.7초) | 됨 (5.1초) | 됨 (2.5초) |
| 새 프로세스에서 `session/load` | 0.9초, 대화를 이음, 지난 턴을 `session/update`로 다시 보냄 | 0.6초, 같음 | 1.1초, 같음 |
| 없는 세션 id를 `load` | 오류 `-32603` | 오류 `-32602` | 오류 `-32602` — **조용히 새 세션을 만들지 않는다**(`run --session`과 다르다) |
| 읽기 전용 + MCP를 `OPENCODE_CONFIG` 파일로 | `onedesk_probe_echo` 직접 호출 · 셸 막힘 | 같음 | 같음 |
| 읽기 전용 + MCP를 ACP `session/new.mcpServers`로 | 됨 | **도구가 없다**(`NOTOOL`) | 됨 |
| 읽기 전용에서 권한 물음 | 0건 | 0건 | 0건 |
| 프로젝트가 느슨한 설정 — 건드리지 않음 | (1.x: `permission.bash: allow`) 셸 막힘 — 환경변수가 이긴다 | **모드가 `loose`로 시작 · 파일이 만들어짐** (구멍) | 같은 구멍 |
| 같은 프로젝트, `session/set_config_option mode=build` | — | 셸 막힘 | 셸 막힘 |
| 앞 턴이 도는 중 `session/prompt` 하나 더 | — | — | 곧바로 오류 `-32603 Session already has an active ACP prompt` |
| 설정 옵션(`configOptions`) | `model`·`mode` | `model`·`effort`·`mode` | `model`·`effort`·`mode` |
| 준비(initialize + session/new) | 2.6~2.7초 | 1.2~1.6초 | 1.5~1.6초 |
| stdin을 닫은 뒤 종료 | 0.1~0.4초, 코드 0 | 20ms, 코드 0 | 20~40ms, 코드 0 |
| 끝난 뒤 남은 프로세스 | 없음 | 없음 | 없음 |

덤으로 본 것 셋.

- **`/`로 시작하는 프롬프트는 커맨드로 돈다.** 1.18.30에 `/init`을 보내자 내장 커맨드가 돌았다(도구 13번, "AGENTS.md를 만들지 않았다"는 답 —
  읽기 전용이라 파일은 없다). `run`에서는 그냥 글자였다.
- **무료 모델의 하루 한도에 닿으면** 2.3.2는 `session/prompt`가 곧바로 오류(`provider.free-limit`)로 돌아오고, **1.18.30은 아무 응답 없이
  매달린다**(지금 `run`과 같다).
- 2.x의 `effort` 값 목록은 모델마다 다르다(`big-pickle`: `low`·`medium`·`high`·`default`).

### 0-4. OpenCode — 0단계에서 잰 것 (2026-12-16, 가짜 모델 서버)

무료 모델 한도가 다시 찼고 provider 로그인도 되지 않아, **로컬 provider**로 쟀다 — 환경변수 설정의 `provider`에 OpenAI 호환 서버
(`fake-model-server.cjs`)를 등록한다(`PROBE_FAKE=1`). 1.18.30과 2.3.2가 받는다. **2.0.18은 받지 않는다**(그 모양도, 2.x 자체 모양도 모델
목록에 서지 않았고 `ANTHROPIC_BASE_URL`도 따르지 않는다) — 아래는 두 버전의 결과다. 원본은 `probes/out-fake-acp-*`. 취소·이어받기·
MCP·구멍(§0-3)도 같은 길로 다시 돌려 같은 결과를 얻었다.

| 본 것 | 1.18.30 | 2.3.2 |
|---|---|---|
| 프롬프트의 `@경로` | **펼치지 않는다** — 모든 권한 없음·읽기 전용 둘 다, 줄머리·문장 가운데·repo 밖 어느 모양도 모델 요청에 파일 내용이 없고 도구 호출도 없다 | 같다 |
| `/`로 시작하는 프롬프트 | 앞뒤 공백을 걷고 `/`로 시작하면 커맨드다(`/init`, ` /init`, `\n/init` 모두). **모르는 커맨드(`/nosuchcommand hello`)는 모델을 부르지 않고 `end_turn`으로 끝난다** — 지시가 조용히 사라진다. `/compact`는 압축을 돌린다 | `/init`·`\n/init`은 모델을 부르지 않고 `end_turn`, ` /init`은 커맨드를 돌린다, `/compact`는 압축. 모르는 커맨드는 글자 그대로 간다 |
| `/`를 글자로 넘기는 모양 | **앞에 다른 글이 있으면 글자다**(`<context>…</context>\n\n/init`). 맨 앞에 U+200B 하나를 둬도 글자다 | 같다 |
| 전체 허용의 도구 목록 | `bash`·`edit`·`glob`·`grep`·`read`·`skill`·`task`·`todowrite`·`webfetch`·`write` — **question 도구가 없다** | `question`·`subagent`·`execute` 등 13개. `OPENCODE_ENABLE_QUESTION_TOOL=false`·`OPENCODE_CLIENT=acp`는 목록을 바꾸지 않는다 |
| question을 부르면 | (도구 없음) | **매달리지 않는다** — client에 아무 요청도 오지 않고 도구가 곧바로 `failed`("The question couldn't be shown to the user in this client. Continue without an answer…")이고 턴은 이어진다. 규칙에 `question deny`를 더하면 도구가 사라진다 |
| 하위 에이전트 | `task` — **동기다.** `tool_call` 하나(`kind: think`, 제목 = `description`, `rawOutput.metadata`에 `parentSessionId`·`sessionId`·`model`)이고 자식이 끝나야 부모의 턴이 끝난다. 자식의 활동은 오지 않는다 | `subagent` — **백그라운드다.** 도구는 "working in the background"로 곧바로 `completed`이고 부모의 턴이 끝난다(`end_turn`). 자식이 끝나면 **열린 `session/prompt` 없이** 부모 세션이 한 번 더 돌아 `agent_message_chunk`가 온다(8초 뒤 실측). 그 끝을 알리는 줄은 없다 |
| 큰 파일(30만 자)의 한 줄 편집 | `diff.oldText`는 **바꾼 글자만**(17자), `metadata.filediff`가 있다 | `diff.oldText`·`newText`가 **파일 전체**(304,857자)다 |
| variant | **`effort` 옵션이 있다** — variant가 있는 모델을 고르면 선다(§0-3의 "1.18.30에는 없다"는 `big-pickle`에 variant가 없어서였다). 값은 `low`·`medium`·`high`, **`default`가 없고 처음 값이 `low`다** — 아무것도 고르지 않아도 요청에 `reasoning_effort: low`가 실린다 | `effort` 값에 `default`가 있고 그것이 처음 값이다(요청에 effort 없음). `high`를 고르면 `reasoning_effort: high` |
| 도는 중의 둘째 `session/prompt` | 줄 세워 앞 턴 뒤에 돈다 | 곧바로 오류(§0-3) |
| 떠 있는 프로세스가 프로젝트 설정을 다시 읽나 | **읽지 않는다** — 세션 중간에 `opencode.json`을 만들어도 같은 세션·같은 프로세스의 새 세션 모두 옛 설정이다. 새 프로세스만 읽는다 | **읽는다** — 같은 세션의 바로 다음 턴부터 새 설정이다 |
| 메모리 | `acp` 하나 — 준비 직후 약 450 MB, 한 턴 뒤 약 570 MB | `acp` 약 155 MB + `serve` 약 360 MB |

재지 못한 것: **2.0.18의 위 항목 전부**(가짜 모델을 못 붙인다 — 진짜 모델 한도가 풀리면 `mention-deny`·`slash-ro`만이라도 돌린다. 그 버전은
어차피 전체 허용만 돈다), `acp`가 있는 가장 낮은 1.x 버전(이 장비에는 1.18.30뿐이다).

## 1. 무엇이 바뀌나 — 한 문단

**턴(run 행)은 그대로이고 그 밑의 프로세스가 바뀐다.** 지금은 run 하나가 프로세스 하나다. 앞으로는 **대화 하나가 프로세스 하나**이고 run은
그 프로세스에 보낸 메시지 하나와 그 답이다. 실행 서비스(`core/execution.ts`)·대기열·DB·IPC·화면은 여전히 run을 본다 —
`manager.start(spec)`이 "한 턴을 돌리고 `RunOutcome`을 돌려준다"는 계약은 남고, 그 안에서 프로세스를 새로 띄우는 대신 그 대화의 떠 있는
프로세스를 찾아 쓴다.

## 2. 모델

### 2-1. 낱말

- **턴** — run 행 하나. 사용자의 지시 하나와 agent의 답.
- **세션 프로세스** — 대화 하나(뿌리 run id)에 매인 agent 프로세스. 그 자식까지 포함한다(OpenCode는 `acp`가 `serve --stdio`를 띄운다).
- **서명** — 프로세스를 띄울 때 정해져 **떠 있는 동안 바꿀 수 없는 것**의 묶음. 턴의 서명이 떠 있는 프로세스의 것과 다르면 그 프로세스를
  내리고 새로 띄운다(대화는 `--resume`·`session/load`로 잇는다).

### 2-2. 서명

| | claude | opencode |
|---|---|---|
| 실행 파일 · 실행 환경(host / WSL 배포판) · cwd | 서명 | 서명 |
| 권한 | 서명 (`--tools`·`--allowedTools`·`--permission-mode`) | 서명 (환경변수의 규칙) |
| MCP 범위(workspace / 전체) | 서명 (`--mcp-config`) | 서명 (`OPENCODE_CONFIG`) |
| 모델 | 서명 (`--model`) | **턴마다** (`session/set_config_option`) |
| effort / variant | 서명 (`--effort`) | **턴마다** (2.x의 `effort` 옵션) |
| 방언(v1 / v2) | — | 서명 |
| 프로젝트 설정의 지문 | — | 서명 (FR-14) |

claude의 모델은 `set_model` 제어 요청으로 턴 사이에 바꿀 수 있음을 봤지만(§0-1) **첫 사이클은 다시 띄운다** — 인자가 지금과 한 글자도
다르지 않아야 권한·MCP의 기존 검증이 그대로 선다. 다시 띄우는 값은 지금 매 턴 내는 값과 같다.

### 2-3. 세션 프로세스의 상태

```
(없음) ──턴 도착──▶ 띄우는 중 ──준비됨──▶ 도는 중(run) ──턴 끝──▶ 노는 중 ──턴 도착(같은 서명)──▶ 도는 중
                       │                     │                      │
                       │                     │ 프로세스가 죽음       ├─ 유지 시간이 지남 · 상한 초과 · 대화 끝냄 ─▶ 내리는 중 ─▶ (없음)
                       ▼                     ▼                      └─ 턴 도착(다른 서명) ─▶ 내리는 중 ─▶ 띄우는 중
                  턴 실패(시작 전)        턴 실패 → (없음)
```

- **도는 중은 한 번에 하나다.** 같은 대화의 두 턴을 겹쳐 보내지 않는 것은 지금처럼 대기열의 `groupKey`가 맡는다. 두 CLI 자신도 그렇다
  (acp는 겹친 프롬프트를 오류로 거부한다 — §0-3. claude는 안에서 줄을 세우지만 쓰지 않는다 — 예약은 one-desk의 것이다).
- **노는 프로세스는 실행 슬롯을 쥐지 않는다.** 슬롯은 지금처럼 도는 턴을 센다.

### 2-4. 코드의 모양 (plan이 다듬는다)

```ts
/** 대화 하나의 떠 있는 프로세스. 어댑터가 만든다 — claude는 stream-json, opencode는 ACP */
interface AgentSession {
  /** 한 턴. 끝나면 결과 — 프로세스가 죽어도 reject하지 않고 결과로 말한다 */
  runTurn(turn: TurnSpec, emit: (e: RunEventInit) => void): Promise<TurnOutcome>
  /** 도는 턴을 멈춰 달라고 한다. 프로세스는 남는다 */
  interrupt(): void
  /** 프로세스를 내린다 — 정리('graceful')·강제('kill')·앱 종료('kill-sync') */
  dispose(how: 'graceful' | 'kill' | 'kill-sync'): Promise<void> | void
}

interface AgentAdapter {
  // preflight·parseLine·verifyRunnable 등은 남는다
  openSession(spec: SessionSpec): Promise<AgentSession>   // buildCommand를 대신한다
}
```

`RunManager`는 세션 풀(`Map<대화 id, { 서명, AgentSession, 상태 }>`)을 쥐고 `start(spec)`에서 `풀.얻기(대화 id, 서명)` → `runTurn`을
부른다. 로그 writer·seq·`mergeUsage`·실패 이유 고르기는 지금 자리에 남는다.

## 3. 요구사항

### (A) 턴과 프로세스

- **FR-1 (대화마다 하나)** 턴은 그 대화(뿌리 run id)의 세션 프로세스에서 돈다. 서명이 같은 프로세스가 놀고 있으면 그것을 쓰고, 없으면 띄운다.
  `StartSpec`에 **대화 id가 필수**로 들어간다(선택이면 한 자리를 빠뜨려도 컴파일되고 그 길만 턴마다 새로 띄운다).
- **FR-2 (서명이 다르면 다시 띄운다)** §2-2의 표. 내릴 때는 FR-9의 순서, 띄울 때는 앞 턴이 남긴 세션 id로 잇는다
  (claude `--resume`, opencode `session/load`). 세션 id가 없으면 지금처럼 `이어받을 세션이 없습니다`로 실패한다.
- **FR-3 (턴의 끝)** 프로세스 종료가 아니라 **CLI가 턴이 끝났다고 말한 때**다.
  - claude: `result` 줄. **단, 백그라운드 작업이 남아 있으면(`background_tasks_changed`의 남은 수 ≥ 1) 그 턴은 열어 둔다** — 남은 수가
    0이 된 뒤의 `result`가 끝이다. 화면의 `답 도착 · 기다리는 중`(`background-wait`)이 그대로 선다. (기다리지 않게 하는 것은 §7의 2.)
    실측(§0-2): 작업이 끝나는 순간 시키지 않은 턴이 시작해 `init` → 답 → `result`가 온다 — **그 `result`까지가 이 턴이다**(지금 one-shot에서
    둘째 `result`까지 기다리는 것과 같다). 남은 수가 0이 됐는데 5초 안에 `init`이 오지 않으면 그때 끝낸다(멈춘 작업처럼 뒤따르는 턴이
    없는 경우의 안전망 — 재지 않은 가정이다).
  - opencode: `session/prompt`의 응답. `stopReason`이 `end_turn`이면 성공이다.
- **FR-4 (성패)** `judgeStatus`의 순서는 남고 셋째 칸이 바뀐다: 취소 → 타임아웃 → **턴 도중 프로세스가 죽음**(failed) → CLI의 보고.
  - claude의 보고: 지금대로 `is_error`.
  - opencode의 보고: `end_turn` → succeeded. JSON-RPC 오류 → failed, 이유는 그 `message`(예: 무료 한도). 우리가 멈추지 않았는데 온
    `cancelled`와 그 밖의 `stopReason`(`max_tokens`·`refusal` 등) → failed, 이유에 그 값을 적는다.
  - opencode가 text 줄마다 합성하던 succeeded는 없어진다 — 응답이 끝을 말한다(`conversation-fixes` FR-12가 막던 일이 구조로 사라진다).
  - `run.exit_code`는 턴이 끝날 때 프로세스가 살아 있으면 null이다.
- **FR-5 (세션 id)** 지금처럼 알게 되는 즉시 저장한다(`onSession`). opencode는 `session/new`의 응답에서 안다 — 프롬프트를 보내기 전이다.
- **FR-6 (타임아웃)** `timeoutMs`는 턴에 건다. 시간이 다 되면 FR-8의 멈추기를 타고 상태는 failed다(지금과 같다).
- **FR-7 (턴 밖에 온 줄)** 어느 run의 로그에도 쓰지 않는다. 턴 밖의 `result`는 `onError`로 한 줄 남긴다(진단).
- **FR-7a (opencode 2.x의 하위 에이전트는 뺀다)** 2.x의 `subagent`는 백그라운드라 부모의 턴이 끝난 뒤, 열린 `session/prompt` 없이 부모의
  글이 온다 — 끝을 알리는 줄도 없다(§0-4). 턴에 매달 수 없으므로 **2.x의 전체 허용 규칙에 `subagent deny`를 더해 도구를 없앤다**
  (실측: 그 도구와 `question`만 사라지고 셸·편집은 그대로다). `question deny`도 같이 더한다 — 어차피 실패하는 도구다. 1.x의 `task`는
  동기라 그대로 둔다. 권한을 넓히는 변경이 아니라 좁히는 변경이다. 다른 길은 §7의 9.

### (B) 멈추기와 내리기

- **FR-8 (멈추기는 먼저 말로)** 실행 중인 턴의 취소는 ① claude `interrupt` 제어 요청 / opencode `session/cancel` 알림 → ② 유예(기본
  5초) 안에 턴이 끝나면 canceled이고 **프로세스는 남는다** → ③ 안 끝나면 지금의 트리 종료(`terminate` — Windows `taskkill /T /F`, WSL 그룹
  종료)로 내리고 canceled다. 다음 턴은 새 프로세스가 잇는다. 취소가 뿌리에 찍는 규칙(`conversation-fixes` FR-8)은 그대로다.
- **FR-9 (내리기)** stdin을 닫고 5초를 기다린 뒤 남아 있으면 트리 종료다. 내리는 때:
  1. 놀기 시작한 지 **유지 시간**(기본 10분)이 지났다.
  2. 노는 프로세스가 **상한**(기본 4개)을 넘었다 — 가장 오래 논 것부터.
  3. 서명이 다른 턴이 왔다.
  4. 대화를 끝냈다(`close`) · workspace를 지웠다 · 그 cwd의 repo를 지우거나 경로·실행 환경을 바꿨다.
  5. 정기 실행이 낸 턴이 끝났다(다음 회차는 몇 시간 뒤다).
- **FR-10 (앱 종료)** `shutdown`이 **도는 것과 노는 것 전부**를 동기로 트리째 끝낸다(지금 `cancelAll`이 도는 run에 하는 것을 풀 전체로).
  돌아왔을 때 agent의 손자까지 없어야 한다(`manager.test`의 Windows 전용 테스트를 풀 전체로 넓힌다).
- **FR-11 (프로세스가 스스로 죽으면)** 노는 중이면 풀에서 빼고 끝이다. 도는 중이면 그 턴이 failed이고 이유는 지금 규칙(어댑터가 인정한
  마지막 error → stderr 앞 2000자)이다.

### (C) 권한과 MCP — 지키는 것

- **FR-12 (권한은 띄울 때 정해진다)** claude의 권한 인자와 opencode의 권한 환경은 **지금과 같은 값**이다. `ask`를 만들지 않는다.
  권한이 다른 턴은 프로세스를 다시 띄운다(FR-2). claude에는 `--permission-prompt-tool`을 붙이지 않는다(묻는 통로를 열지 않는다).
- **FR-13 (opencode의 agent 고정)** 2.x는 `session/new`·`session/load` 뒤에 **늘** `session/set_config_option mode=build`를 보내고, 응답의
  `mode`가 `build`가 아니면 그 턴을 시작하지 않고 실패시킨다. `run`의 `--agent build`(`opencode-v2` FR-6)를 대신한다 — 빼면 프로젝트의
  `default_agent`가 읽기 전용을 연다(§0-3 실측, 두 버전).
- **FR-14 (opencode 실행 직전 확인은 띄울 때)** `verifyRunnable`(해결된 권한에 우리 규칙이 그대로 있는가)은 **프로세스를 띄우기 직전에**
  한 번 돈다. 떠 있는 프로세스를 다시 쓰는 턴에는 돌지 않는다. 대신 **프로젝트 설정의 지문**(cwd의 `opencode.json`·`opencode.jsonc`·
  `.opencode/`의 크기와 mtime)이 서명에 들어가, 설정이 바뀌면 다시 띄우고 다시 확인한다. 확인할 수 없는 바이너리(2.0.18)가 전체 허용만
  도는 것은 그대로다.
  **2.x는 떠 있는 프로세스가 프로젝트 설정을 다시 읽는다**(§0-4 — 같은 세션의 다음 턴부터) — 그래서 2.x의 지문은 **전역 설정**
  (`debug paths`가 말하는 config 폴더의 `opencode.json`·`opencode.jsonc`)까지 넣고, 지문은 **턴을 보내기 직전에** 다시 잰다(stat 몇 번이다).
  지문이 못 보는 틈(턴이 도는 중에 바뀐 설정)에서도 우리 규칙이 이기는 것은 규칙의 순서가 지킨다 — 환경변수의 `agents.build`가 프로젝트의
  것보다 뒤에 붙는다(`opencode-v2` 0-1). 1.x는 다시 읽지 않는다(새 프로세스만 읽는다).
- **FR-15 (권한 물음이 오면)** 오지 않아야 한다(FR-12). 그래도 `session/request_permission`이 오면 **거부로 답하고** 공지를 남긴다
  (`권한 때문에 막힘`). 그 밖의 agent → client 요청(`fs/*`·`terminal/*`)에는 `-32601`로 답한다 — `clientCapabilities`는 전부 false로 알린다.
- **FR-16 (MCP 토큰은 프로세스에 매인다, 턴 밖에서는 죽어 있다)** 토큰과 설정 파일은 세션 프로세스를 띄울 때 만들고 내릴 때 폐기한다.
  호스트는 그 토큰을 **그 프로세스의 턴이 도는 동안에만** 받는다 — 노는 동안에는 지금의 폐기된 토큰과 같이 401이다.
  `RunContext.runId`는 지금 도는 턴의 것이다(`propose_issue`가 적는다). 권한·workspace·범위는 서명이라 프로세스가 사는 동안 바뀌지 않는다.
- **FR-16a (준비는 프로세스를 띄울 때)** MCP 토큰·설정 파일, WSL 런처의 pidfile, opencode의 실행 직전 확인(FR-14)은 **세션 프로세스를
  띄우는 순간**에 한다 — 지금은 턴을 대기열에 넣기 전이다. 그래서 이 셋의 실패는 "시작하지 못한 턴"(`startedAt` null)이 아니라
  **시작한 뒤 곧바로 실패한 턴**이 된다. 실행 파일 확인(preflight)은 지금처럼 대기열에 넣기 전이다. 토큰은 run이 아니라 프로세스의
  것이므로 "토큰을 받은 run을 포기하는 모든 자리에서 폐기한다"는 규칙(`execution.ts`의 `releaseMcp`)은 "프로세스를 내리는 한 자리"로 줄어든다.
- **FR-17 (opencode의 MCP는 설정 파일로)** 지금처럼 `OPENCODE_CONFIG` 파일(2.x는 `codemode: false`)이다. ACP의 `mcpServers`로 주지
  않는다 — 2.0.18에서 도구가 서지 않는다(§0-3).

### (D) 프롬프트

- **FR-18 (조립은 그대로)** claude에 가는 글은 지금의 조립 결과 그대로이고 사용자 메시지 한 줄의 `content` 문자열로 간다. `@`의 중화
  두 겹과 "슬래시 커맨드는 맨 앞"은 이 모드에서도 같은 뜻이다(§0-1).
- **FR-19 (opencode의 `/`)** opencode에 가는 프롬프트는 **`/`로 시작하지 않는다.** acp는 그것을 커맨드로 돌린다(§0-3) — OpenCode 슬래시
  커맨드를 정식으로 들이기 전까지는 글자로 넘긴다. **조립은 opencode에서 "슬래시 커맨드는 맨 앞" 갈래를 타지 않는다**(맥락이 앞에 오면
  글자다 — §0-4). 그래도 앞뒤 공백을 걷은 프롬프트가 `/`로 시작하면(맥락 없이 `/…`만 보낸 지시) **맨 앞에 U+200B 하나를 붙인다** —
  두 버전에서 글자 그대로 모델에 간다. 붙이지 않으면 1.18.30은 모르는 커맨드를 모델 호출 없이 `end_turn`으로 끝내 지시가 조용히 사라진다.
  `@`는 acp가 펼치지 않는다(§0-4) — opencode에는 지금처럼 중화가 필요 없다.

### (E) OpenCode — ACP를 이벤트로

- **FR-20 (번역)** `session/update`를 지금의 `RunEvent`로 옮긴다 — 화면과 로그의 모양은 그대로다.

  | ACP | RunEvent |
  |---|---|
  | `agent_message_chunk` | 같은 메시지의 조각을 이어 붙여 `text` 하나(다음 종류가 오거나 턴이 끝날 때 낸다) |
  | `agent_thought_chunk` | 이어 붙여 `reasoning` 하나(시작·끝 시각은 첫·마지막 조각) |
  | `tool_call` → `tool_call_update` | `tool_use`(첫 `in_progress`) · `tool_result`(`completed`/`failed`) — `rawInput`·`rawOutput.metadata`에서 지금의 detail(셸 종료 코드·검색 수·편집 hunk)을 읽는다 |
  | `tool_call_update`의 `content[type=diff]` | 편집 detail. **2.x의 `oldText`는 파일 전체다**(§0-4, 30만 자 파일에서 304,857자) — `before`에 싣되 지금 상한(131,072자)을 넘으면 싣지 않는다(`too_large`). hunk는 `rawOutput.metadata`의 `files`에서 읽는다. **1.x의 `oldText`는 바꾼 글자뿐이라 `before`가 아니다**(`unavailable` — 지금과 같다) |
  | `usage_update {used, size, cost}` | `usage`의 컨텍스트 점유·창 크기(`run`에서는 추정하던 값이다) |
  | `session/prompt` 응답의 `usage` | `usage`의 토큰 |
  | 응답 `stopReason` | `result`(답은 마지막 메시지 글) |

  `needsAnswer` 판정은 지금 opencode 어댑터가 마지막 글에 하는 것을 그대로 쓴다.
- **FR-21 (원본 줄 로그)** `raw.jsonl`에는 agent가 보낸 줄을 받은 그대로 쓴다(지금과 같은 규칙 — 파싱 전, 상한 32 MiB). 우리가 보낸
  줄은 쓰지 않는다.
- **FR-22 (모델·effort)** 프롬프트를 보내기 전에 `session/set_config_option`으로 맞춘다(지금 값과 같으면 보내지 않는다). 모델이 null이면
  건드리지 않는다. 응답의 현재 값이 요청과 다르면 시작 전 실패다. effort가 그 모델의 값 목록에 없으면 목록을 말하며 실패한다.
  `effort` 옵션은 두 버전 모두 **variant가 있는 모델을 골랐을 때만** 선다(§0-4) — 옵션이 없는데 variant가 지정된 턴은 이유를 말하며
  실패한다(조용히 무시하지 않는다). **1.18.30은 `default` 값이 없고 처음 값이 첫 variant(`low`)다** — variant를 지정하지 않은 턴에도
  그 값이 모델에 간다. 고칠 길이 없어 그대로 두고 §6의 9에 적는다.
- **FR-23 (지원 범위)** 1.x의 최소 버전이 **1.18.30**으로 오른다(지금 1.4.0). 그 아래에서 `acp`의 응답 모양을 본 적이 없다. 0단계가 더 낮은
  버전을 확인하면 내린다(§0-4의 6). 2.x는 2.0.18 이상 그대로다.
- **FR-24 (준비 시간 초과)** `initialize`·`session/new`·`session/load`가 30초 안에 답하지 않으면 프로세스를 내리고 턴은 시작 전 실패다.
- **FR-24a (플러그인 준비를 기다린다, 2026-12-21)** 2.x는 세션을 열 때 플러그인 준비를 5초만 기다리고 `Internal error: Internal service
  failure`로 거부한다. 진짜 이름은 `error.data.errorName`에만 있다(2.3.2 실측). 그것이 `ServiceUnavailableError`면 **같은 프로세스에**
  60초까지 다시 묻는다 — 준비는 그 프로세스 안에서 계속된다(20초 걸리는 플러그인이 22초에 열렸다. `session/load`도 같다). 그래도 안
  되면 무엇을 볼지 말하며 실패한다(npm 레지스트리에 닿지 못하는 장비에서는 55초를 다시 물어도 풀리지 않았다). `LocationNotFoundError`는
  작업 디렉토리가 없다는 말로 바꾸고, 그 밖의 이름은 실패 이유에 덧붙인다.

### (F) Claude

- **FR-25 (인자)** 지금 인자에 `--input-format stream-json`만 더한다. 프롬프트를 stdin에 쓰고 닫던 것이 "사용자 메시지 한 줄을 쓰고
  열어 둔다"가 된다. `parseLine`은 그대로다 — `control_response`는 버리는 줄이다.
- **FR-26 (`init`은 턴마다 온다)** 지금처럼 `session` 이벤트가 되고 같은 id면 저장을 다시 하지 않는다.
- **FR-26a (비용은 그 턴의 것만)** `result.total_cost_usd`와 `modelUsage`는 **프로세스가 뜬 뒤의 누적**이다(§0-2) — 그대로 적으면 둘째 턴부터
  비용이 앞 턴의 것까지 겹쳐 대화 합계가 부푼다. 턴의 비용과 모델별 사용량은 `model_usage_since_last_result`에서 읽고, 그 필드가 없는
  판이면 세션이 쥔 직전 누적과의 차다. 토큰(`usage`)은 이미 그 턴의 것이다. 한 턴이 `result`를 둘 내면(FR-3의 시키지 않은 턴) 더한다.

### (G) 설정과 화면

- **FR-27 (설정)** 앱 탭에 절 `agent 프로세스` — `유지 시간(분)` 하나(`app_setting`의 `agents.session.idleMinutes`, 기본 10, 0~120).
  **0이면 턴이 끝나는 대로 내린다** — 떠 있는 프로세스가 없는, 지금과 가장 가까운 동작이다. 마이그레이션 없음.
- **FR-28 (에이전트 현황)** 패널의 "지금 동작" 아래에 `떠 있는 프로세스 N`(0이면 그리지 않는다) 한 줄. 하단 줄의 글자는 바꾸지 않는다.
  수는 패널이 이미 읽는 `app.info()`에 싣는다 — 패널을 열 때의 값이고 push하지 않는다.
- **FR-29 (그 밖의 화면은 그대로)** 대화록·상태 줄·멈추기 셋·예약 칩·인박스·홈의 이름과 동작이 같다. 멈춘 뒤 대화를 이어도 화면이
  보는 것은 같다(밑에서 프로세스가 살아 있을 뿐이다).

## 4. 비기능

- **NFR-1 (옛 길을 남기지 않는다)** 실행은 새 방식 하나다. 턴마다 띄우는 코드와 그 테스트는 같은 작업에서 지운다 — 두 길이면 가짜 CLI와
  e2e가 두 벌이 된다. 조심스러운 사람의 손잡이는 FR-27의 0이다. (되돌릴 수 있는 결정 — §7의 4.) **조회용 한 번 실행은 그대로다** —
  슬래시 커맨드 probe·`auth status`·`--version`·`debug agents`.
- **NFR-2 (경계)** `core/`는 electron을 모른다. ACP 클라이언트는 `core/runner/acp/`의 순수 모듈(줄 → 메시지 → 요청/응답 짝짓기)이고
  프로세스 없이 단위 테스트한다. CLI 방언은 어댑터 밖으로 나가지 않는다(`conversation-events` NFR-2).
- **NFR-3 (가짜 CLI가 같은 말을 한다)** `fake-claude*.mjs`는 stdin의 사용자 메시지 줄마다 시나리오를 한 번 돌리고 `interrupt`에 답하며
  stdin이 닫힐 때 끝난다. `fake-opencode.mjs`는 ACP를 말한다(2.x 모드 포함 — 진짜와 뜻이 다른 호출은 지금처럼 exit 2). 시나리오를
  고르는 환경변수는 그대로다. 가짜는 답에 **자기 pid**를 실을 수 있어야 한다(같은 프로세스인지 e2e가 본다).
- **NFR-4 (필수 인자)** 대화 id·서명의 재료는 타입에서 필수다. 풀의 "지금 떠 있는 수"는 테스트가 볼 수 있다(`launchingCount`와 같은
  이유 — 새도 동작으로는 드러나지 않는다).
- **NFR-5 (앱이 죽어도)** 두 CLI 모두 stdin이 닫히면 스스로 끝난다(§0-1·§0-3). 앱이 비정상 종료해도 노는 프로세스는 남지 않는다 —
  도는 턴이 띄운 자식은 지금과 같다(backlog §3).

## 5. 뒤집는 결정

| 어디의 무엇 | 어떻게 |
|---|---|
| 전체 설계 §7·2단계 계획 — "run = 프로세스 하나", 프롬프트를 stdin에 쓰고 닫는다 | 대화 = 프로세스 하나, stdin을 열어 둔다 |
| `conversation-fixes` FR-12 — "run의 성패는 종료 코드가 이긴다" | 턴의 끝은 CLI의 보고다. 종료 코드는 "턴 도중 죽었는가"로만 남는다 (FR-4) |
| `conversation-fixes` FR-18 — 취소는 트리 종료 | 먼저 말로 멈추고, 안 되면 트리 종료 (FR-8). 앱 종료는 그대로 트리 종료 |
| 2026-08-14 MCP 설계 — 토큰은 run 단위 | 프로세스 단위이되 턴이 도는 동안만 받는다 (FR-16) |
| OpenCode 어댑터 설계 §6·§7 — `run --format json`을 읽고 text마다 result를 합성 | ACP를 읽는다, 합성이 없다 (FR-20·FR-4) |
| `opencode-v2` FR-6(`--agent build`)·FR-7·FR-10·FR-14 | 모드 고정(FR-13), variant는 설정 옵션(FR-22), 없는 세션은 `load`가 거부한다 |
| `opencode-v2` FR-8 — 실행 직전 확인을 턴마다 | 띄울 때 + 프로젝트 설정이 바뀌었을 때 (FR-14) |
| `conversation-events` FR-21 — opencode에 `--thinking` | 필요 없다(acp는 생각을 늘 보낸다). 그래서 1.x 최소 버전의 근거가 바뀐다 (FR-23) |
| `opencode-acp` intent의 "범위 밖: Claude 전환" | 범위 안 |
| `docs/ideas.md` "대화 내내 떠 있는 agent 프로세스" | 꺼내 썼다 — 구현되면 그 항목을 지운다 |

`background-wait`(백그라운드 작업을 기다리는 턴)는 **뒤집지 않는다**(FR-3) — §7의 2.

## 6. 우려

1. **Claude 쪽도 쟀다(§0-2).** 멈추기·백그라운드·`--resume`·사용량·WSL이 spec의 가정대로였고, 가정에 없던 것 하나(비용은 누적 — FR-26a)를
   더했다. FR-8의 ③(트리 종료)은 `interrupt`가 듣지 않을 때의 안전망으로 남는다.
2. **메모리(§0-2·§0-4).** 노는 프로세스 하나가 claude 약 240 MB(사용자 설정의 MCP 서버가 있으면 그것도 프로세스마다), opencode 약
   450~570 MB다. 기본 상한 4개면 노는 것만으로 **1~2 GB**가 될 수 있다 — §7의 5.
3. **실행 직전 확인을 턴마다 하지 않는다(FR-14).** 지금은 OpenCode 턴마다 1.4~1.8초를 내고 "이 순간의 설정"을 본다. 바꾸면 그 시간이
   사라진다. **2.x는 떠 있는 프로세스가 프로젝트 설정을 다시 읽는다**(§0-4) — 그래서 지문을 턴마다 다시 재고 전역 설정까지 넣었다. 남는
   틈은 지문이 못 보는 자리(환경변수로 가리킨 다른 파일, 턴이 도는 중의 변경)이고, 거기서는 규칙의 순서만이 지킨다.
4. **1.x 사용자의 최소 버전이 오른다(FR-23).** 1.4.0~1.18.29를 쓰던 사람은 preflight에서 막힌다.
5. **가짜 CLI와 e2e 전부가 이 변경을 지난다.** e2e 파일 45개가 가짜 CLI에 기댄다. 가짜가 진짜와 뜻이 달라지면 "전부 초록인데 진짜는 안 돈다"가
   된다(`wsl.exe --`가 그랬다) — 그래서 `realCli`·`realOpencode`에 새 방식의 시나리오(두 턴·멈추기·이어받기·읽기 전용)를 더하고 릴리스 전에
   돌린다. claude의 것은 로그인이 있어야 돈다.
6. **claude가 턴 밖에 내는 줄.** 백그라운드 작업을 기다리게 했으므로(FR-3) 턴 밖의 답은 없어야 한다. 있다면 FR-7이 진단으로 남긴다.
   "남은 수가 0이 됐는데 뒤따르는 턴이 없는 경우"(FR-3의 5초)는 재지 않았다.
7. **WSL.** 두 턴과 `interrupt`는 봤다(§0-2). 백그라운드·`--resume`·MCP 브리지가 붙은 채의 여러 턴은 `wsl-real` e2e가 본다(8단계).
8. **opencode 2.x의 전체 허용에서 하위 에이전트와 question 도구가 사라진다(FR-7a).** 지금 `run`에서는 모델에게 보이던 도구다(실제로
   쓰였는지는 모른다). 턴 밖에서 오는 글을 둘 자리가 없어서다 — §7의 9.
9. **1.18.30의 effort 처음 값.** variant가 있는 모델에서 variant를 지정하지 않아도 `low`가 모델에 간다(§0-4). `run`에서는 지정하지 않으면
   아무것도 가지 않았다. `default`로 되돌릴 값이 옵션에 없다 — 1.x에서 그런 모델을 쓰는 사람에게는 동작이 달라진다.
10. **2.0.18은 가짜 모델로 잴 수 없다(§0-4).** 그 버전의 `@`·`/`·편집 모양은 2.3.2와 같다고 **가정**한다. 그 버전은 전체 허용만 돌고
    (`opencode-v2` FR-8a) 진짜 CLI 테스트(`realOpencode`)가 한도가 풀렸을 때 본다.

## 7. 뒤집을 수 있는 결정 — 기본값을 골랐다

말하지 않으면 왼쪽으로 간다.

| # | 기본값 | 다른 길 |
|---|---|---|
| 1 | 권한은 지금 세 단계 그대로, 묻지 않는다 | 묻는 단계(물음 카드)를 같이 — 별도 intent가 낫다 |
| 2 | 백그라운드 작업이 남은 턴은 지금처럼 끝까지 기다린다 | `result`에서 턴을 끝내고 다음 지시를 받는다 — 나중에 오는 "시키지 않은 답"을 둘 자리(사용자 지시 없는 턴)를 새로 정해야 한다. 0-2의 2를 잰 뒤 둘째 사이클로 |
| 3 | claude의 모델·effort를 바꾸면 다시 띄운다(약 3초 — §0-2) | 모델만은 `set_model` 제어 요청으로 그 자리에서 바꾼다(실측: 다음 요청부터 바뀐다). effort는 제어 요청이 없어 어느 쪽이든 다시 띄운다 |
| 4 | 턴마다 띄우는 옛 길을 지운다 (FR-27의 0이 손잡이) | 한두 릴리스 동안 설정으로 남긴다 — 가짜 CLI·e2e가 두 벌 |
| 5 | 유지 시간 10분 · 노는 프로세스 4개(노는 것만 1~2 GB일 수 있다 — §6의 2) | 상한 2개 · Orca는 30분 |
| 6 | opencode 실행 직전 확인은 띄울 때만 (FR-14) | 지금처럼 턴마다 — 느리지만 지금과 같은 보장 |
| 7 | opencode 1.x 최소 1.18.30 | 그 아래는 `run`으로 남긴다 — 옛 길이 남는다(4와 충돌) |
| 8 | 슬래시 커맨드·모델 목록 조회는 지금의 probe 그대로 | `initialize` 제어 요청으로(모델 호출 없이 132개가 온다) — 별도 작업 |
| 9 | **(0단계에서 새로 생긴 결정 — 기본값으로 승인됨)** opencode 2.x 전체 허용에서 `subagent`·`question` 도구를 규칙으로 뺀다(FR-7a) | ① 그대로 두고 부모 턴이 끝난 뒤 온 글은 버린다(FR-7 — 하위 에이전트의 결과 요약이 화면에 안 온다) ② 그 턴을 열어 두고 뒤따르는 글이 조용해질 때까지 기다린다(끝 표식이 없어 시간으로 어림한다) |

## 8. 구현 순서 (plan의 뼈대)

0. **0단계 실측** — §0-2(로그인 필요)·§0-4. 결과가 가정을 깨면 spec을 고친다.
1. manager를 "풀 + `AgentSession`"으로 가른다. 동작은 그대로(세션이 턴마다 새로 뜨고 끝나는 구현 하나) — 기존 테스트가 초록이어야 한다.
2. claude 세션(stream-json 입력) + 가짜 claude 둘 + 단위 테스트.
3. ACP 클라이언트(순수 모듈) → opencode 세션 + 번역 + 가짜 opencode + 단위 테스트.
4. MCP 토큰 수명과 턴 게이트.
5. 유지 시간·상한·내리기·앱 종료·설정·에이전트 현황.
6. 옛 길 삭제, e2e(새 `session.e2e.ts` + 기존 전부), 진짜 CLI 테스트, 문서(`CLAUDE.md`·릴리스 노트).

## 9. 완료의 증명

- 단위: 풀의 상태 전이(§2-3의 모든 화살표), 서명 비교, `judgeStatus`의 새 순서, ACP 번역(진짜 출력에서 뜬 픽스처), MCP 턴 게이트.
  회귀 테스트는 대상 코드를 망가뜨려 빨개지는지 확인한다.
- e2e(가짜 CLI): 같은 대화 두 턴의 pid가 같다 · 멈춘 뒤 다음 턴의 pid가 같다 · 권한을 바꾸면 pid가 다르고 대화는 이어진다 ·
  유지 시간 0이면 턴마다 pid가 다르다 · 앱을 끄면 노는 프로세스와 그 자식이 없다 · 기존 e2e 전부 초록.
- 진짜 CLI: `ONE_DESK_REAL_CLI=1 pnpm test realCli`(claude — 두 턴·멈추기·`@` 중화·MCP), `realOpencode`(세 바이너리 — 읽기 전용이
  셸을 막는다·프로젝트 구멍·MCP·이어받기).
- 실제 앱 캡처: 두 agent로 세 턴을 주고받고 멈추는 것을 화면에서 본다.
