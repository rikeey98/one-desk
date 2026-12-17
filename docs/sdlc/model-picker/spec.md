# Spec: agent · 모델 · effort를 한 풍선에서 고른다 (Orca와 같은 모양)

- 출처: 사용자 지시 (2026-12-17) — "대화 입력창에 옵션에 모델선택도 목록이 전부 보이도록", "orca와 동일한 ui/ux로 claude, opencode
  선택과 모델 선택 effort 선택 하는걸 동일하게 하고싶어", 그리고 그 앞의 "어떤 모델 사용하는지도 바로 알 수 있나"
- 작성자: 권용현 (초안: Claude)
- 상태: 구현 완료 (2026-12-17). intent·plan은 따로 두지 않았다 — 문제와 범위가 위 세 문장으로 정해졌고, 작업이 한 사이클이다.
  변이 표와 완료 증명은 §7에 있다.

## 0. Orca에서 본 것 (2026-12-17, Orca 1.4.x를 computer use로 관찰)

- 입력 카드에 **알약 하나**가 있다 — `[agent 아이콘] 모델 이름 ⌄`. 풍선 도움말은 `모델 · agent`다.
- 누르면 알약 **위로** 풍선이 열린다(폭 약 420px). 위에서부터:
  1. 검색 칸 (`모든 모델 및 에이전트 검색…`)
  2. 왼쪽에 agent 아이콘 세로 줄(Claude · Codex · OpenCode), 오른쪽에 그 agent의 모델 목록(스크롤, 지금 것에 ✓)
  3. 바닥에 effort 막대 — 이름표(`기본값`·`중간`) + 점이 찍힌 단계 막대. 기본값이면 손잡이가 없고, 고르면 거기까지 채워진다.
     Claude에만 `Ultracode`·`빠름` 토글이 더 있다.
- 검색하면 agent를 넘는 평평한 결과다 — 줄마다 agent 아이콘이 붙는다.

## 1. 지금까지의 화면과 문제

입력 카드의 알약 다섯 중 셋이 이 일을 나눠 맡았다: agent 드롭다운 · 모델 자유 입력칸(`<datalist>`) · effort 드롭다운(OpenCode는
variant 입력칸).

- **모델 목록이 보이지 않는다.** `<datalist>`는 글자를 쳐야 제안이 뜨고, 값이 들어 있으면 그 값과 맞는 것만 보인다. 무엇을 고를 수
  있는지 한눈에 볼 길이 없었다.
- **Claude Code의 목록은 손으로 옮겨 적은 별칭 넷이었다**(`renderer/models.ts` — `fable`·`opus`·`sonnet`·`haiku`). CLI가 아는 모델
  (2.1.330에서 13개)과 모델마다 다른 effort 단계는 화면에 없었다.
- **도는 턴이 무슨 모델로 도는지 끝나야 알았다.** 관측한 모델(`run.usage.model`)은 턴이 끝날 때 저장된다. 모델을 비우고 보낸 턴은 그
  동안 끝줄에 모델이 없었고, OpenCode는 끝나도 없었다(`run` 방식은 모델을 알려 주지 않았다).

## 2. 실측 (2026-12-17)

- **claude는 모델 호출 없이 목록을 준다.** `claude -p --input-format stream-json --output-format stream-json --verbose`를 띄워
  stdin에 `{"type":"control_request","request_id":…,"request":{"subtype":"initialize"}}` 한 줄을 쓰고 닫으면, `control_response`가
  오고 프로세스가 exit 0으로 끝난다(2.1.330, 약 2.4초 — SessionStart 훅이 돈다). `response.response.models`가
  `[{ value, displayName, description, supportsEffort, supportedEffortLevels, … }]`이고 첫 항목은 `value: "default"`다.
  effort를 받지 않는 모델은 `supportedEffortLevels`가 없다.
- **같은 응답에 `account`(로그인한 계정)와 `commands`가 같이 온다.** 계정 정보는 읽지 않는다(FR-12).
- **OpenCode는 `opencode models`가 이름만 준다**(2.x는 `--standalone` — 2.3.2에서 350줄, 전부 `provider/model` 모양).
  `--verbose`(메타데이터 JSON)는 1.x에만 있다. 모델마다 다른 variant는 떠 있는 ACP 세션(`configOptions.effort.options`)만 안다.
- **떠 있는 OpenCode 세션은 지금 모델을 안다** — `session/new`·`session/set_config_option`의 `configOptions`에서
  `model.currentValue`. 모델을 비우고 보내도 세션의 기본 모델이 거기 있다.
- 앱에서 진짜 CLI로 풍선을 열면 두 목록이 다 올 때까지 2.9초였다(claude 13개 + 기본 항목, opencode 350개 — 이 장비, 한 번).

## 3. 요구사항

### (A) 알약과 풍선

- **FR-1. 알약 하나.** agent 드롭다운 · 모델 입력칸 · effort 드롭다운(variant 입력칸) 셋을 알약 하나(이름 `모델 고르기`)로 바꾼다.
  입력 카드의 알약은 셋이 된다(모델 · 권한 · 작업 디렉토리). 알약은 agent 아이콘 · 모델의 보이는 이름 · (고른 effort) · 꺾쇠를 그리고,
  빈 모델은 `기본 모델`이다. `title`과 `aria-description`이 `agent · 모델 · effort`를 말한다.
- **FR-2. 풍선.** 누르면 알약 위로 열린다(폭 최대 420px). 검색 칸 · agent 줄(왼쪽) + 모델 목록(오른쪽) · effort 막대 순이다.
  입력부가 `overflow: hidden`이므로 최상위 레이어(`popover="manual"` + CSS anchor positioning)에 그린다 — 슬래시 피커와 같은 길이다.
- **FR-3. 모델 목록.** 첫 줄은 늘 `기본 모델`(빈 값 — CLI가 정한 모델, CLI가 알려 준 설명이 있으면 그것)이고 그 아래가 CLI가 알려 준
  모델 전부다. 지금 고른 모델에 ✓가 서고, 풍선을 열면 그 줄이 강조돼 있다(Enter가 다른 모델로 바꾸지 않는다). 목록에 없는 이름이
  들어 있으면 그 이름의 줄이 `목록에 없는 이름`으로 선다.
- **FR-4. agent 줄.** 아이콘 탭 둘(Claude Code · OpenCode). 누르면 **곧바로 그 agent가 된다** — 모델·effort는 입력부가 지금처럼 그
  agent의 workspace 기본값으로 세운다(예전 드롭다운과 같다). 풍선은 열린 채 그 agent의 목록을 보인다. 이어 가는 대화와 실행이
  막는 조합(WSL repo의 OpenCode)은 `aria-disabled`이고 `title`이 까닭을 말한다.
- **FR-5. 검색.** 치면 두 agent를 넘는 평평한 결과다(이름이나 값에 들어 있는 것, 줄마다 agent 아이콘). 고를 수 없는 agent의 모델은
  나오지 않는다. **다른 agent의 줄을 고르면 agent와 모델이 함께 바뀌고, 그 이름이 그 agent의 기본 모델에 덮이지 않는다.**
- **FR-6. 목록에 없는 이름도 쓴다.** 검색어와 값이 같은 줄이 없으면 맨 아래에 `이 이름 그대로 쓰기` 줄이 선다. 고르면 그 글자가 모델
  이름이 된다. `agent-setup` FR-8("표가 낡은 날 새 모델을 못 쓰면 안 된다")을 그대로 지킨다.
- **FR-7. effort.** Claude Code는 단계 막대다(`role="radiogroup"`, 이름 `effort`). 단계는 `기본값` + **고른 모델이 받는 단계**이고
  (CLI가 알려 준 것 — 기본 모델이면 기본 모델의 것, 모르면 표의 다섯), 한 단계뿐이면 `이 모델은 effort를 받지 않습니다`다.
  단계 이름은 CLI 인자 그대로다(`low`…`max` — `renderer/effort.ts`의 표). OpenCode는 `variant` 자유 입력칸 그대로다(`agent-setup`
  FR-13 — provider마다 값이 다르고 목록은 떠 있는 세션만 안다).
- **FR-8. 키보드와 닫기.** 검색 칸에서 ↑↓로 줄을 옮기고 Enter로 고른다(IME 조합 중에는 듣지 않는다). 막대는 ←→. 모델을 고르면
  닫히고 포커스가 알약으로 돌아간다. 바깥을 누르거나 Esc면 닫힌다 — **Esc는 풍선만 닫는다**(전파를 막는다 — 도크 최대화·열린 항목은
  그대로다, `conversation-timeline` FR-39의 사다리 맨 안쪽).
- **FR-9. 들이지 않은 것.** Orca의 `Ultracode`·`빠름` 토글 — 헤드리스 실행에는 그 기능이 없다. Codex agent — one-desk에 없다.
  effort 단계의 한국어 이름 — 이 앱은 CLI 인자 이름을 그대로 쓴다.

### (B) 목록의 출처

- **FR-10. core 한 자리.** `workspaces.modelChoices(workspaceId, cwd)`가 두 agent의 목록을 함께 준다(`AgentModelChoices`).
  실행 파일 해석은 실행과 같은 길(`preflightFor`)이고, **그 cwd의 실행 환경에서 묻는다** — WSL repo면 WSL 안의 claude가 답한다.
  claude는 §2의 `initialize`(`core/agent/modelChoices.ts`), OpenCode는 기존 `opencode models` 캐시다.
- **FR-11. 풍선을 열 때만 부른다.** claude는 프로세스를 한 번 띄운다. 늘 떠 있는 입력 카드가 그릴 때마다 부르면 workspace를 고를
  때마다 claude가 뜬다(`probeAgents`를 하단 줄에 걸지 않는 것과 같은 이유). 성공한 목록만 (agent, 실행 환경, 실행 파일)로 기억하고
  실패는 기억하지 않는다. 설정의 `다시 확인`이 비운다. **던지지 않는다** — 못 얻으면 까닭과 함께 빈 목록이고, 화면은 까닭을 보이되
  칸은 그대로 쓸 수 있다(Claude Code는 그동안 별칭 표를 보인다).
- **FR-12. 계정 정보는 core 밖으로 나가지 않는다.** `initialize` 응답에서 `models`만 읽는다. `account`는 읽지도, 기록하지도, IPC로
  보내지도 않는다.
- **FR-13. 모델 이름이 아닌 줄은 목록이 아니다.** `opencode models`의 출력에서 `provider/model` 모양의 줄만 받는다. CLI가 앞뒤에 찍는
  경고·로그가 모델로 서면 고른 사람은 실행하고 나서야 틀린 줄 안다.

### (C) 도는 턴의 실제 모델

- **FR-14. OpenCode 세션이 지금 모델을 알린다.** 턴을 시작할 때 세션 id 바로 뒤에, 세션이 아는 지금 모델
  (`configOptions`의 `model.currentValue` — 그 턴의 모델을 맞춘 뒤의 값)을 사용량 이벤트로 낸다. 토큰·비용은 싣지 않는다(null —
  manager가 더하는 값이다). 턴이 끝나면 `run.usage.model`에 남는다 — OpenCode에서도 끝줄에 실제 모델이 선다.
- **FR-15. 끝줄은 흘러온 값을 쓴다.** 턴의 끝줄 모델은 저장된 관측값 → **도는 중에 흘러온 관측값**(`liveModelOf` — 마지막으로 온
  사용량 이벤트의 모델) → 요청한 이름 순이다. 모델을 비우고 보낸 턴도 CLI가 알리는 순간(claude는 `init`, OpenCode는 FR-14) 이름이 선다.

## 4. 비기능

- **NFR-1.** 규칙은 순수 함수(`renderer/modelPicker.ts` — 줄·검색·이름·effort 단계)이고 컴포넌트는 그리기만 한다.
- **NFR-2.** 마이그레이션·스키마 변경 없음. IPC 채널 하나(`workspaces:modelChoices`).
- **NFR-3.** 색은 `:root` 토큰, 아이콘은 `icons.tsx`에서만 온다(agent 아이콘 둘과 돋보기를 더했다).
- **NFR-4. 이름.** 새 접근성 이름은 `모델 고르기`(알약) · `agent와 모델`(풍선) · `모델 검색` · `agent 고르기`(탭 줄 — 탭 이름은
  `Claude Code`·`OpenCode`) · `모델 목록` · `effort`(radiogroup) · `variant`다. 입력 카드에서 `agent`·`모델`·`effort`라는 이름의 칸은
  없어졌다. 알약은 보이는 이름을 그리므로 테스트는 값을 `data-agent`·`data-model`·`data-effort`로 읽는다.
- **NFR-5.** 설정 화면과 정기 실행의 모델 칸(`ModelField` — 자유 입력 + 제안)은 그대로다. 기본값을 적어 두는 자리이고 실행 환경이
  정해지지 않아 목록을 물을 cwd가 없다.

## 5. 뒤집거나 다듬은 결정

- `ux-polish` FR-5 "입력 카드의 알약 다섯" → **셋**.
- `agent-setup` FR-9 "claude의 제안은 `renderer/models.ts`의 별칭 표" → 입력 카드에서는 **CLI가 알려 준 목록**이고 표는 목록을 못
  얻었을 때의 대역이다. FR-8(자유 입력)은 `이 이름 그대로 쓰기`로 지킨다. effort 드롭다운(FR-12) → 단계 막대.
- `shared/events.ts`의 "opencode는 실제 모델을 알 수 없어 null" → 떠 있는 세션이 알려 준다(agent-sessions가 만든 재료다).

## 6. 우려

1. **목록을 처음 열 때 2~3초가 걸린다.** 그동안 `목록을 불러오는 중…`과 별칭 표가 보인다. 두 agent의 목록을 한 번에 기다리므로
   빠른 쪽(OpenCode 약 1초)도 느린 쪽을 기다린다. 한 번 얻으면 앱이 사는 동안 기억한다.
2. **풍선을 열면 claude가 한 번 뜬다(SessionStart 훅이 돈다).** 모델 호출은 없다. 훅이 무거운 장비에서는 그만큼 더 걸린다.
3. **`initialize`의 `models`는 문서에 없는 제어 프로토콜이다.** CLI가 모양을 바꾸면 `이 버전의 Claude Code는 모델 목록을 알려주지
   않습니다`와 별칭 표로 떨어진다(칸은 쓸 수 있다).
4. **effort 단계가 모델을 따라 바뀌어도, 고른 effort는 지우지 않는다.** `xhigh`를 고른 채 그것을 받지 않는 모델로 바꾸면 막대 끝에
   그 값이 남아 보인다 — CLI는 effort를 검증하지 않는다(`agent-setup` 실측). 지우면 사람이 고른 것을 말없이 바꾸게 된다.
5. **WSL repo의 목록은 가짜 `wsl.exe`로만 봤다**(`core/index.test`). 진짜 WSL 안의 claude로는 재지 않았다.

## 7. 완료 증명 (2026-12-17)

- `pnpm typecheck` 오류 없음 · `pnpm lint` 깨끗함 · `pnpm test` 4,036 통과(63 건너뜀).
- e2e(작업 트리 사본에서 — 사용자의 dev 앱이 떠 있었다): 전체 104 중 99 통과 · 4 건너뜀 · 1 실패 → 원인은 가짜 CLI의 인자 기록
  (아래)이었고, 고친 뒤 닿는 묶음(`agent-setup`·`model-picker`·`workspace-defaults`·`events`·`session`·`opencode-v2`·`wsl`·`slash`)
  21 통과. **고친 뒤 전체를 다시 돌리지는 않았다.**
- 진짜 CLI(claude 2.1.330, opencode 2.3.2)로 앱을 띄워 풍선을 캡처했다 — claude 13개 + 기본 항목, OpenCode 350개, 화면에 메일 주소
  모양의 글자 없음. 모델 호출은 하지 않았다(그래서 FR-14·15는 가짜 CLI와 단위 테스트로만 봤다).
- 변이 13개 중 12개를 테스트가 잡았다: 다른 agent에서 고른 모델을 기본값이 덮음 · 열지 않아도 목록을 물음 · Esc가 밖으로 샘 ·
  실패한 목록을 기억함 · 세션의 모델을 알리지 않음 · 끝줄이 흘러온 모델을 안 씀 · 저장값보다 흘러온 값이 이김 · 모델이 아닌 줄을 안
  거름 · 열어도 첫 줄이 강조됨 · 목록을 호스트에서 물음 · 풍선에 다른 cwd를 넘김 · `initialize` 말고 다른 것을 보냄.
  **살아남은 하나**는 가짜 CLI가 뜨자마자 인자를 남기는 것이다 — 단위 테스트는 그 파일을 읽지 않는다.
- **e2e가 찾은 것.** 가짜 CLI(`fake-claude.mjs`)가 뜰 때마다 `ONE_DESK_ARGS_CAPTURE`를 썼다. 풍선을 열면 목록 조회가 그 뒤에 떠
  run의 인자를 덮었다(`["models"]`가 남았다). 이제 **지시를 받은 프로세스만** 남긴다.
