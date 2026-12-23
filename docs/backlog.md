# 백로그

설계 결정을 바꿀 필요는 없지만 아직 손대지 않은 작업을 모은다. 착수하는 항목은
`docs/sdlc/<기능>/`로 떼어 intent → spec → plan을 돈다. 설계 결정을 바꿔야 하는 대화
기능은 여기가 아니라 `docs/sdlc/conversation-next/intent.md`에 있다.

## 1. `@` 파일 참조에서 이번에 뺀 것 (2026-09-28)

`@` 파일 참조는 `docs/sdlc/input-triggers/`로 떼어 구현했다. 그 spec이 범위 밖으로 둔 것:

- **`@agent`**(하위 에이전트 짚기) — opencode만 뜻이 있다. claude에서 무엇을 보일지 정해야 한다.
- **`!` 셸 모드** — 헤드리스(`claude -p`·`opencode run`)에 대응하는 것이 없다.
- **줄 범위 `@a.ts#10-20`·디렉토리 참조** — 지금은 줄 범위를 붙여도 파일 전체가 실린다(spec §7의 8).
- **입력부의 "찾지 못한 참조" 경고** — 손으로 친 `@경로`가 해석되지 않으면 조용히 `＠` 글자로 간다
  (spec §7의 9). 두려면 입력마다 해석 IPC(`files.resolve`)가 하나 더 필요하다.
- **OpenCode Desktop 2.0.18 화면 캡처** — 피커 모양은 1.18.30 소스로 따랐다.
- **파일 원문이 `run.assembled_prompt`에 남는 것** — 보존 정책은 `conversation-next`에서 `raw.jsonl`과 함께
  정한다(spec §7의 7).

## 2. Bedrock·gateway 환경의 사용량 표시 — 보류 (2026-09-29)

구독 로그인의 5시간·7일 사용률(`docs/sdlc/plan-usage/`)과 같은 것을 Bedrock·사내 gateway에서도 보고 싶다는
요청. **보류 이유: "남은 양"을 주는 경로가 gateway마다 다른 사내 API라 범용 기능이 되지 않는다(사용자 판단).**

조사 결과(2026-09-29, 출처는 code.claude.com의 statusline·llm-gateway-protocol·claude-apps-gateway-spend-limits·
costs, AWS Bedrock quotas 문서):

- Claude Code는 Bedrock·API 키·일반 gateway에서 `rate_limit_event`을 내지 않는다. 읽는 한도 헤더는
  `anthropic-ratelimit-unified-*`뿐이고 LiteLLM·Kong의 `x-ratelimit-*`는 무시한다.
- 예외: Anthropic의 **Claude apps gateway**가 개인 지출 상한을 걸면 같은 unified 헤더를 싣는다 — stream-json의
  `rate_limit_event`로 오는지는 실측하지 않았다. 온다면 지금 코드가 창 이름만 늘려 그대로 그릴 수 있다.
- Bedrock 한도는 계정 공유의 분당 토큰(TPM)·일 토큰이고 응답에 남은 양이 없다. CloudWatch·Service Quotas는
  계정 전체 합계이고 개발자 SSO 권한으로는 대개 읽히지 않는다.
- 범용으로 가능한 것은 **앱이 이미 저장한 run 사용량(`costUsd`·토큰)의 기간 합계**뿐이다 — 앱 밖에서 쓴 양은
  빠지고, 예산은 서버 한도가 아니라 사용자가 적은 숫자다. LiteLLM이면 `GET /key/info`(spend·max_budget·
  budget_reset_at)가 진짜 남은 예산을 준다.

## 3. WSL repo — v0.25.1 실측이 기록만 한 것 (2026-10-12)

`docs/sdlc/wsl-support/` spec §4-B·§4-C의 실측과 반박 검토가 찾았지만 이번에 고치지 않은 것. 둘째 줄부터는 설계 결정을 다시 정해야 한다.
(첫 항목이던 "로그아웃한 claude가 인증 확인 불가로 보인다"는 2026-11-03에 고쳤다 — agent-setup spec의 "core — 인증 조회" 다듬음.)

- **`ps`가 없는 배포판에서 런처가 setsid를 끝없이 되풀이한다** — `launcher.sh`가 pgid로 판정하고 `ps`가 실패하면 늘 setsid 갈래로
  간다. Ubuntu에는 procps가 있어 잠복이다. `/proc/$$/stat`로 판정하고 `setsid -w` + 한 번만 표식으로 막는 설계가 있다(§4-C 반박).
- **`~/.profile`이 `exec zsh` 같은 셸 바꾸기를 하면 stdin이 셸 코드로 읽힌다** — run의 프롬프트가 셸 명령으로 실행되고 run은 exit 0
  이다(반박 실측). 이번 개정 전부터 run에 있던 것이다. 런처와 `LOGIN_SHELL`을 stdin을 지키는 고정 상수로 함께 옮기는 안이 있다.
- **Bedrock 자격 증명이 만료된 WSL 사용자의 슬래시 커맨드 probe가 시간 초과로 굳는다** — init이 오지 않는데 `auth status`는
  로그인됨이라 실패가 `failedWhileLoggedIn`으로 캐시된다(command-cache-auth FR-3). 시간 초과는 캐시하지 않는 쪽을 정한다.
- **앱 종료(`cancelAll`)는 run에 TERM 없이 KILL을 보낸다** — claude가 Bash 도구의 자식(다른 세션)을 거둘 틈이 없어 앱을 끄면 run의
  dev 서버가 남을 수 있다. 실측하지 않았다(모델 호출이 든다).

## 4. 정기 실행 — 써 보고 정할 것 (2026-11-02)

정기 실행(`docs/sdlc/scheduled-runs/`)이 1차에 넣지 않은 것. spec §6·§8에 근거가 있다.

- **인박스가 찬다** — 매시간 새 대화면 하루 24줄이 인박스 목록에 오른다(성공은 배지에 세지 않는다). 넘치면 "정기 실행의 성공은 인박스에
  올리지 않는다"를 정한다 — `INBOX_RULES`가 아니라 소속 판정을 바꾸는 일이다(spec §6의 3).
- **도크 목록이 찬다** — `매번 새 대화`의 대화는 손으로 끝내야 한다. 성공하면 저절로 끝내는 안(spec §8의 2).
- 실행 시간 상한을 등록마다(지금 60분 고정, §8의 5), 사이드바의 "저절로 꺼진 정기 실행" 표시(§8의 8), 편집 칸의 `/`·`@` 피커(§8의 9).
- 앱을 켠 순간 놓친 정기 실행이 몰려 돈다 — 대기열이 받지만 늦춰 시작하는 규칙은 없다(spec §6의 7).

## 5. 맡긴 이슈 — 써 보고 정할 것 (2026-12-23)

맡긴 이슈(`docs/sdlc/delegated-issues/`)의 첫째 사이클이 넣지 않은 것. spec §6·§8에 근거가 있다.

- **`@` 피커가 repo 폴더를 본다** — worktree에서 도는 대화에 되돌려 보낼 때 피커는 repo의 목록을 보이고, 보낼 때의 해석은 worktree에서
  한다. repo에만 있는 파일을 고르면 조용히 `＠` 글자로 간다. 피커가 그 대화의 작업 디렉토리에서 목록을 읽게 한다(spec §6의 3).
  코드 칸 · 터미널 · 그림도 repo 폴더를 보인다 — 칸은 그렇다고 말하지만 worktree를 직접 열지는 않는다(`worktree 열기`가 편집기로 연다).
- **닫은 맡김의 대화는 이을 수 없다** — 폴더가 없어 턴을 이으면 `작업 디렉토리가 없습니다`로 실패한다. 입력칸을 미리 막거나, 이을 때
  그 브랜치로 worktree를 되살린다(spec §6의 4).
- **인박스와 도크 목록이 찬다** — 자동으로 돈 대화도 인박스에 오르고 닫기 전까지 도크에 남는다(§4의 정기 실행과 같은 문제, spec §6의 6).
- **`Repo.worktreePaths`는 줄지 않는다** — 맡긴 이슈 하나마다 치운 경로 하나가 남는다. 대화를 지우는 길이 생기는 날 같이 정리한다
  (spec §6의 11).
- **홈의 준비 단계가 끝나기 전에는 `맡긴 일` 줄이 보이지 않는다** — 첫 대화를 한 번도 하지 않은 장비에서 먼저 맡기면 홈은 준비 단계만
  보인다. 까닭은 이슈 상세의 띠가 말한다(e2e를 쓰며 찾았다).
- **재지 않은 것** — 사내 모델이 두 턴을 동시에 받는가, 진짜 claude · opencode를 내린 직후의 `git worktree remove`(`core/delegations/realCli.test.ts`는
  쓰지 않았다 — 가짜 CLI로는 Windows에서 통과한다), posix의 준비 명령 트리 종료(Linux CI가 본다).
- 둘째 사이클의 후보: 맡긴 일을 묶어 보는 화면, 닫을 때 base로 합치기 · PR 만들기, 실패한 맡김의 자동 재시도, WSL repo(spec §8).
