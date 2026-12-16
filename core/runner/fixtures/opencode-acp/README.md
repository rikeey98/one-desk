# `opencode acp`의 진짜 줄

`docs/sdlc/agent-sessions/probes/make-acp-fixtures.cjs`가 실측 기록에서 뜬 것이다 — 손으로 고치지 않는다. 파일 하나가 프롬프트 하나의
몫이고, 한 줄이 agent가 stdout에 쓴 JSON-RPC 메시지 하나다(받은 순서대로, 마지막 줄이 `session/prompt`의 응답).

| 파일 | 어디서 | 무엇 |
|---|---|---|
| `1.18.30-edit` · `2.3.2-edit` | 가짜 모델 | 읽기 → 편집. 2.x의 `diff.oldText`는 파일 전체다 |
| `1.18.30-subagent` · `2.3.2-subagent` | 가짜 모델 | 하위 에이전트. 2.x는 자식의 조각이 부모 세션 이름으로 온다(`_meta`) |
| `1.18.30-mcp` · `2.3.2-mcp` | 가짜 모델 | MCP 도구 호출 |
| `2.3.2-question` | 가짜 모델 | 묻는 도구 — 곧바로 실패한다 |
| `1.18.30-shell-cancel` · `2.0.18-shell-cancel` · `2.3.2-shell-cancel` | 진짜 모델 | 생각 → 셸 → `session/cancel` |
| `1.18.30-after-cancel` | 진짜 모델 | 멈춘 뒤의 다음 턴 — 글 조각 둘 |
| `1.18.30-tools` | 진짜 모델 | `/init` — 글·생각·도구 13번이 섞인 긴 턴 |
| `1.18.30-ask-reject` · `2.0.18-ask-reject` | 진짜 모델 | 권한 물음(`session/request_permission`)을 거부. 2.0.18은 프롬프트가 오류로 끝난다 |

원본과 다른 점은 셋이다.

1. 작업 폴더·홈 경로는 `<작업 폴더>`·`<작업 폴더들>`·`<홈>`이다.
2. 2,000자를 넘는 문자열은 앞 400자 + `…[줄임 N자]`다. 길이에 기대는 판정은 테스트가 그 줄을 다시 부풀려 본다.
3. `available_commands_update` 줄은 뺐다(그 장비에 깔린 skill의 이름과 설명이다).

가짜 모델(`probes/fake-model-server.cjs`)의 답은 `ECHO[…]`·`DONE` 같은 정해진 글이다 — 줄의 **모양**은 진짜 OpenCode가 만든 것이다.
