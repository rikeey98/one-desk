# Intent: OpenCode를 `opencode acp`로 — 도는 중에 권한을 묻는 통로

- 출처: 대화 (2026-12-14 ~ 12-16) — "orca … 분석해서 one-desk에 적용할 부분을 검토해봐. 절대 먼저 적용하지마" → "orca에서 opencode는
  어떻게 대화해?" → "one-desk도 opencode acp로 바꾸면 어떤 장점이 있어" → "실측해 줘" → "문서로 남겨줘"
- 작성자: 권용현 (초안: Claude)
- 상태: **방향이 정해졌다 (2026-12-16)** — 사용자 "그래서 claude와 opencode의 방식을 orca와 동일하게 바꿔줘": 아래 세 후보 중 **(가) 대화마다
  프로세스 유지**이고, 이 문서가 범위 밖으로 둔 Claude 쪽 전환도 같이 한다. 이어지는 문서는 `../agent-sessions/`(intent·spec, 남은
  항목의 둘째 실측 포함)다. 이 문서는 첫 실측의 기록으로 남는다.
- 작성일: 2026-12-16
- 관계: `opencode-v2`(지금의 `run` 방식과 권한 규칙), `conversation-events`(편집 원본이 없다 — OpenCode 어댑터 설계 §10-1),
  `docs/ideas.md`의 "대화 내내 떠 있는 agent 프로세스"(2026-11-16). Claude 쪽의 같은 전환(`--input-format stream-json`)은 이 문서의
  범위 밖이다.

## 문제

one-desk는 OpenCode를 턴마다 `opencode run --format json`으로 띄운다. 이 통로는 한 방향이라 세 가지를 못 한다.

1. **도는 중에 권한을 물을 수 없다.** 허용·거부를 시작 전에 전부 정해야 하고, 설정에 `ask`가 남으면 `run`이 조용히 거부한 채
   성공으로 끝난다. 그래서 생성하는 권한에 `ask`를 넣지 않고(CLAUDE.md), 실행 직전에 해결된 권한을 다시 읽어 확인한다
   (턴마다 1.4~1.8초, `opencode-v2` FR-8). "이 명령만 한 번 허용"은 만들 수 없다.
2. **도구가 끝난 뒤에야 보고된다.** `tool_use` 줄이 `completed` 상태로 오므로 "지금 도는 도구"를 못 보여 주고, 턴의 끝을 알리는
   줄이 없어 `text` 줄마다 결과를 합성한다.
3. **편집 전 파일 내용이 없다.** `filediff`에는 줄 번호 patch만 있어 diff 뷰어가 원본을 얻지 못한다.

Orca(1.4.310)는 같은 CLI를 `opencode acp`로 띄운다. 이 통로가 위 셋을 푸는지, one-desk가 지원하는 세 버전에서 같은지를 쟀다.

## 현황 (실측, 2026-12-16 — Windows · 모델 `opencode/big-pickle`)

실측 스크립트와 원본 메시지는 `probes/`에 있다(아래 "실측 다시 돌리기").

### Orca가 하는 방식

- **프로세스(관찰)**: Orca의 데몬이 `opencode.exe acp`를 직접 자식으로 띄우고, 그 `acp`가 스스로 `opencode.exe serve --stdio --port 0`을
  하나 더 띄운다(2.3.2). pty를 거치지 않는다. 답이 끝난 뒤에도 두 프로세스가 남아 있었다 — 대화마다 프로세스를 유지한다.
- **환경변수(설치본 코드에서 읽음)**: `OPENCODE_CLIENT=acp`, `OPENCODE_ENABLE_QUESTION_TOOL=false`. 실측에서는 주지 않았다.
- **다른 agent(설치본 코드에서 읽음)**: kilo·goose·kimi·hermes 등도 `<명령> acp`로 띄운다.

### ACP가 주는 것 — 세 버전 공통

`opencode acp`는 표준입출력에 줄 단위 JSON-RPC를 주고받는다(Agent Client Protocol, 프로토콜 버전 1).

| 하는 일 | 메시지 |
|---|---|
| 시작 | `initialize` → `session/new { cwd, mcpServers }` |
| 지시 보내기 | `session/prompt` — **응답이 턴의 끝**이고 `stopReason`과 토큰 수를 싣는다 |
| 진행 받기 | `session/update` — 생각·답 조각, `tool_call`(대기) → `tool_call_update`(진행 → 완료/실패), `usage_update`(점유/창 크기) |
| 권한 묻기 | agent가 보내는 요청 `session/request_permission` — 클라이언트가 고른 답을 돌려준다 |
| 모델·모드 | `session/new`가 `configOptions`(model·mode, 2.0.18은 effort도)를 주고 `session/set_config_option`으로 바꾼다 |
| 커맨드 | `available_commands_update` — 쓸 수 있는 슬래시 커맨드 목록 |

세 버전 모두 `loadSession: true`(세션 이어받기)이고, stdin을 닫으면 `acp`와 그 자식이 종료 코드 0으로 끝났다(남은 프로세스 없음).

### 질문 1 — 권한 물음이 빠짐없이 오는가: 온다

ask 규칙(1.x는 `permission: { bash, edit, webfetch: 'ask' }`, 2.x는 `permissions`의 `shell`·`edit`·`write` ask)을 주고 네 가지를
시켰다: `echo PROBE > shell-made.txt`, `exit 3`, 새 파일 `made.txt`, `seed.txt` 고치기.

| | 1.18.30 | 2.0.18 | 2.3.2 |
|---|---|---|---|
| 전부 허용으로 답함 — 물음 / 도구 호출 | 4 / 4 (+ 묻지 않은 읽기 1, 시작 전 실패한 편집 1) | 4 / 4 | 4 / 4 |
| `exit 3` (`run`에서는 `* * ask` 아래 묻지 않고 실행됐다 — `opencode-v2` spec 0-2) | 물음 | 물음 | 물음. `* * ask` 한 줄 규칙에서도 물음 |
| 거부로 답함 — 파일 | 하나도 안 생김 | 하나도 안 생김 | 하나도 안 생김 |
| **거부한 뒤의 턴** | **계속 돈다.** 그 도구만 실패하고 `end_turn` | **끝난다.** `stopReason: cancelled` | **끝난다.** `stopReason: cancelled` |

- 고를 수 있는 답은 세 버전 모두 셋이다: `allow_once`, `allow_always`, `reject_once`. "거부하고 계속"은 없다.
- 물음에는 도구 종류(`execute`·`edit`), 제목(명령 또는 파일 경로), 입력 원문(`rawInput`)이 실린다.
- **deny 규칙은 `acp`에서도 먹는다**(2.3.2, `* * deny` + `read * allow`). 셸·쓰기 도구가 모델에게서 사라지고 물음이 오지 않으며
  파일이 생기지 않았다. 환경변수 `OPENCODE_CONFIG_CONTENT`가 `acp`의 자식 서버까지 닿는다는 뜻이다.
- **2.0.18의 흠**: 모델이 도구 넷을 한꺼번에 내 물음이 둘 걸린 상태에서 둘 다 거부하자, `session/prompt`가 종료 이유 대신
  JSON-RPC 내부 오류(`PermissionNotFoundError`)로 끝났다. 첫 거부가 턴을 끝내며 둘째 물음이 사라진 것으로 보인다(추정).
  물음이 하나일 때는 `cancelled`로 깔끔하게 끝난다.

### 질문 2 — 편집 전 내용이 오는가: 2.3.2만 파일 전체

편집 도구의 완료 갱신에 `diff` 조각(`oldText`·`newText`)이 실린다.

| | `oldText` | 경로 |
|---|---|---|
| 2.3.2 | **고치기 전 파일 전체** (`first line\nalpha line\nlast line\n`) | 절대 경로 |
| 2.0.18 | 바뀐 낱말만 (`alpha`) | 상대 경로 |
| 1.18.30 | 편집 도구의 `oldString`만 (`alpha line`) | 절대 경로 |

- 줄 번호 patch는 세 버전 모두 `rawOutput.metadata`에 따로 온다 — 지금 `run`에서 받는 것과 같은 모양이다
  (1.x `filediff.patch`, 2.x `files[].patch`).
- 새 파일 만들기에는 `diff` 조각이 없다.
- 셸의 종료 코드는 1.18.30에서 `rawOutput.metadata.exit`로 확인했다(3). 2.x는 보지 않았다.
- 3줄짜리 파일 하나로만 봤다. 큰 파일에서 `oldText`가 잘리는지는 재지 않았다.

### 질문 3 — 버전마다 있고 같은 모양인가: 있고 거의 같다

| | 1.18.30 | 2.0.18 | 2.3.2 |
|---|---|---|---|
| `acp` 커맨드 | 있다 | 있다 | 있다 |
| 핸드셰이크(`initialize` + `session/new`) | 2.3 ~ 2.8초 | 1.2 ~ 1.7초 | 1.5초 안팎 |
| 세션 기능 | close·fork·list·resume | + delete | + delete·additionalDirectories |
| 설정의 `model` | 따른다 | **무시한다**(마지막에 쓴 모델) — `set_config_option`으로 바꾸면 된다 | 따른다 |
| 커맨드 목록 | 46개(skill이 커맨드로 섞여 온다) | 2개 | 4개 |
| 클라이언트에 `fs/write_text_file` 요청 | **보낸다** — 못 받는다고 알렸는데도. 오류로 답해도 스스로 쓴다 | 안 보낸다 | 안 보낸다 |

### 덤으로 잰 것

- **같은 프로세스의 둘째 턴**(2.3.2): 첫 턴 3.3초, 둘째 턴 3.5초. 모델 시간은 같고, 아끼는 것은 핸드셰이크뿐이다.
- **컨텍스트 점유**: `usage_update`가 점유와 창 크기를 준다(예: 10,389 / 200,000).

### 재지 않은 것

- 프로젝트 설정이 우리 규칙을 넘는 구멍(`agents.<id>.permissions`, `default_agent` — `opencode-v2` spec 0-1)이 `acp`에서도 같은지.
  `acp`에는 `run`의 `--agent build`에 해당하는 인자가 없고 `mode` 옵션이 그 자리로 보인다(추정).
- MCP 도구의 권한 물음, `session/new`의 `mcpServers`로 one-desk 브리지(stdio)가 붙는지. 2.x는 `mcpCapabilities`가 `http`만 참이다.
- 하위 에이전트 활동(2.x가 `opencode/child-session-updates`를 알린다), reasoning 조각의 모양, 세션 이어받기(`session/load`)의 실제 동작.
- 2.x의 `--standalone`에 해당하는 것 — `acp`가 사설 서버를 띄우는 것은 봤지만 백그라운드 서비스가 이미 떠 있을 때는 보지 않았다.
- 지원 하한 1.4.0(이 장비에 없다), WSL, 오래 떠 있는 프로세스의 안정성, 취소(`session/cancel`)와 트리 종료.
- 무료 모델 하나(`opencode/big-pickle`)로 케이스마다 한 번씩만 돌렸다. 모델이 도구를 내는 순서에 따라 결과가 달라질 수 있다.

## 원하는 결과

정하지 않았다. 후보는 셋이고 서로 배타적이지 않다.

- **(가) 대화마다 `acp` 프로세스를 유지한다** — Orca 방식. 권한 묻기·깔끔한 턴 종료·핸드셰이크 절약을 다 얻는다. "run = 프로세스
  하나"(성패 판정·슬롯·취소·`reapStale`·run 단위 MCP 토큰)를 다시 정해야 한다.
- **(나) 턴마다 `acp`를 띄워 한 턴만 돌린다** — 세션을 이어받고(`session/load`) `session/prompt` 하나 뒤에 stdin을 닫는다.
  실행 모델은 그대로 두고 권한 묻기·턴 종료·도구 진행·`oldText`만 얻는다. 핸드셰이크(1.2~2.8초)는 턴마다 낸다 — 지금의
  실행 직전 확인(1.4~1.8초)을 대신할 수 있다면 비슷한 값이다.
- **(다) 지금대로 둔다** — `run`은 무인 실행(정기 실행·홈 대화)에 맞고 v0.34.0에서 세 버전 검증이 끝났다. "승인 요청" 단계를
  만들기로 할 때 (나)로 간다.

## 뒤집게 될 결정 (채택한다면)

- **"생성하는 권한 설정에 `ask`를 절대 넣지 않는다"**(CLAUDE.md, `opencode-v2` FR-4) → `acp`에서는 물음이 앱에 도착하므로
  사람이 답하는 단계에 한해 `ask`를 쓸 수 있다. 근거는 위 질문 1이다. `run`으로 도는 실행에서는 규칙이 그대로다.
- **OpenCode 어댑터 설계 §10-1 "편집 원본을 얻을 수 없다"** → 2.3.2에 한해 풀린다.

## 제약

- **금지는 deny 규칙으로 남긴다.** 읽기 전용을 "묻고 자동 거부"로 바꾸지 않는다 — 2.x는 거부하는 순간 턴이 끝나고,
  deny는 도구를 모델에게서 지워 시도조차 못 하게 한다. `ask`는 사람이 답하는 단계에만 쓴다.
- 무인 실행(정기 실행·홈 대화)에는 물음이 오면 안 된다. 물어볼 사람이 없다.
- 프로젝트 설정이 우리 규칙을 넘지 못한다는 것을 `acp`에서 다시 확인하기 전에는 읽기 전용·편집 허용을 `acp`로 옮기지 않는다.
- 설정 화면과 실행이 같은 판정을 쓴다. 버전 방언은 어댑터 밖으로 나가지 않는다.
- 취소가 `acp`와 그 자식(`serve`)을 트리째 끝내고, 앱 종료가 남기지 않는다.
- 세 경계, 주석·오류 메시지 한국어, TDD.

## 범위 밖

- Claude Code를 `--input-format stream-json` 양방향으로 바꾸는 것(같은 문제의 Claude 쪽 — 따로 본다).
- ACP로 다른 agent(kilo·goose 등)를 붙이는 것.
- Orca의 나머지(worktree 격리, OS 알림, 변경사항 칸 등 — 2026-12-14 검토에서 따로 꼽았다).
- OpenCode 슬래시 커맨드(커맨드 목록이 ACP로 오는 것은 확인했지만 실행 통로는 재지 않았다).

## 미해결 질문

사용자가 정할 것:

- [ ] **(가)·(나)·(다) 중 무엇으로 가나.** 권장: (다)로 두고, "승인 요청" 단계(permission card)를 만들 때 (나)부터.
  (가)는 `docs/ideas.md`의 상시 프로세스 항목과 같이 정한다.
- [ ] **거부가 턴을 끝내는 2.x의 동작을 받아들이나.** 사람이 거부한 뒤 다음 지시를 새 턴으로 보내는 흐름이 된다.
- [ ] 2.0.18(실행 직전 확인을 못 해 지금은 전체 허용만)을 `acp`로 풀 것인가.

spec에서 실측으로 정할 것:

- [ ] 위 "재지 않은 것" 전부 — 특히 프로젝트 설정의 구멍과 MCP 브리지.
- [ ] `acp`를 지원하는 가장 낮은 1.x.
- [ ] 큰 파일의 `oldText`, 한 턴에 편집이 여럿일 때의 무게(이벤트 상한과의 관계).
- [ ] `PermissionNotFoundError`로 끝난 턴을 무엇으로 기록하나(취소인가 실패인가).

## 성공 기준

채택이 정해지면 다시 쓴다. 지금 이 문서가 보장하는 것은 하나다 — `probes/`의 스크립트로 위 표를 다시 만들 수 있다.

## 실측 다시 돌리기

```
node probes/acp-probe.cjs <opencode.exe> <빈 작업 폴더> <케이스...>
node probes/summarize.cjs <작업 폴더> <버전>-<케이스>...
```

- 케이스: `handshake`(모델 호출 없음) · `ask-allow` · `ask-reject` · `star-ask-allow` · `reject-echo` · `reject-exit3` ·
  `star-reject-exit3` · `reject-write` · `reject-edit` · `deny` · `two-turns`. 모델은 `PROBE_MODEL`(기본 `opencode/big-pickle`).
- 케이스마다 `<작업 폴더>/<버전>-<케이스>/`에 git 저장소와 `seed.txt`를 만들고, 주고받은 메시지를 `<버전>-<케이스>.jsonl`에,
  요약을 `.summary.json`에 남긴다. **작업 폴더는 저장소 밖에 둔다.**
- `probes/out-<버전>-<케이스>.*`는 2026-12-16의 결과다(요약을 다시 보려면 `node probes/summarize.cjs probes out-2.3.2-ask-allow`).
  폴더 이름 `out/`은 저장소의 무시 규칙에 걸려 파일 이름에 접두사를 붙였다. 옮기며 장비의 작업 폴더 경로를 `<작업 폴더>`로 바꾸고, 생각 조각(`agent_thought_chunk`)과
  10개가 넘는 목록(모델 옵션·1.18.30의 커맨드)은 개수만 남겼다. 핸드셰이크는 요약만 있다.
- 무료 모델은 계정 단위 일일 한도가 있다. 이번에는 16턴을 돌렸고 한도에 닿지 않았다.
- 돌린 세션은 OpenCode의 세션 기록에 남는다(`run`의 `--archived`에 해당하는 것을 찾지 못했다).
