# one-desk

workspace/repo/issue/memo를 한 화면에서 관리하고, 필요한 맥락을 골라 CLI 코딩 agent(Claude Code, OpenCode)에게 넘겨 헤드리스로 실행한 뒤 결과를 앱에 기록하는 Electron 데스크톱 앱.

**현재 상태:** 4단계 완료(MCP 서버 — 호스트/도구 아홉 개(지금은 열두 개 — 읽기 전용에도 `propose_issue`가 선다)/권한별 등록/커맨드 배선), `main`에 병합됨(`a19b4fd`). 이슈·메모 본문 편집(설계 `2026-08-14-issue-memo-body-design.md`)도 `main`에 병합됨(`c91438e`) — 저장소의 `updateIfUnchanged`로 낙관적 잠금, 선택한 패널이 커지는 동적 3컬럼, 맥락 담기와 열기 분리, `IssueDetail`·`MemoDetail` 본문 편집기, 그리고 `e2e/body.e2e.ts`가 IPC 왕복(`client.issues.updateIfUnchanged` → preload → `ipcMain.handle` → 저장소)을 실제로 검증한다. **상태 편집은 상세에만 있다** — 목록의 상태 칩은 읽기 전용 배지다(§5·§9). 3b 리뷰가 4단계로 이월한 것 둘 다 해소됐다: `core/`의 `console.error`가 주입식 `onError`로 바뀌었고, `resume`의 catch는 DB 장애를 더 이상 뭉개지 않는다.

**릴리스 파이프라인**(설계 `2026-08-14-release-pipeline-design.md`)이 붙었다. `v*` 태그를 밀면 GitHub Actions가 빌드해 draft 릴리스에 산출물을 올린다. **지금 빌드하는 것은 Windows portable `.exe`(x64)와 Linux `AppImage`(x86_64) 둘이다** (2026-10-12, Linux를 더했다). release job이 `needs: build`라 한쪽이 깨지면 다른 쪽 산출물까지 못 올라간다 — macOS를 빼 둔 이유다(워크플로 matrix 주석에 되살리는 법이 적혀 있다). **AppImage의 배포판 하한은 RHEL 8(glibc 2.28)이다** (2026-10-14, `docs/sdlc/linux-glibc-floor/`) — 러너에서 컴파일한 node-pty와 better-sqlite3가 품은 사전 빌드는 `GLIBC_2.34`를 요구하므로, 리눅스 빌드가 `pnpm install` 직후 둘을 manylinux_2_28 컨테이너에서 다시 빌드하고(`build/linux/build-native.sh`) electron-builder 다음에 `build/linux/check-appimage.sh`로 산출물의 실행 껍데기·glibc 하한·네이티브 모듈을 확인한다(아래 함정 절). RHEL 7은 Electron 자신이 `GLIBC_2.25`를 요구해 안 된다(`docs/sdlc/linux-launch-env/` §4). **Windows 포터블 exe는 실행마다 새 임시 폴더에 앱을 푼다** (2026-10-15, `docs/sdlc/portable-unpack/` — 고정 이름이던 v0.26.2까지는 앱이 떠 있을 때 exe를 다시 실행하면 떠 있는 앱의 파일이 지워졌다, 아래 함정 절). macOS는 개발 장비에서 `pnpm run pack`으로 언제든 만든다. **네이티브 모듈 때문에 크로스 컴파일은 불가능하므로** 각 러너에서 빌드한다 — 리눅스의 node-pty는 사전 빌드가 없어 러너에서 컴파일한다(릴리스는 그것을 위 컨테이너에서 다시 빌드한다). better-sqlite3 13은 패키지에 든 N-API 사전 빌드(`prebuilds/<플랫폼>-<arch>.node`)를 `build/Release`보다 먼저 집으므로 postinstall의 electron-rebuild가 컴파일한 것은 쓰이지 않는다 — 리눅스 릴리스는 그 사전 빌드 자리를 컨테이너에서 빌드한 것으로 갈아 끼운다. Windows 러너는 `windows-2022`로 고정돼 있다(최신 이미지의 Visual Studio 18을 node-gyp가 못 읽는다). **태그를 밀기 전에 `docs/releases/<태그>.md`(예: `v0.17.0.md`)에 그 버전의 변경 내용을 커밋해야 한다** — release job이 그 파일 + `.github/release-install.md`(설치 안내)로 본문을 조립하고, 파일이 없으면 실패한다(v0.16.0까지는 본문이 설치 안내와 compare 링크뿐이었다). 이 장비에는 `gh`가 없어 draft 본문을 나중에 고칠 수 없으니, 노트는 태그 전에 쓴다.

**`main` push와 PR에는 `.github/workflows/ci.yml`이 돈다** (2026-11-06) — Windows·Linux에서 typecheck·lint·단위 테스트다. 문서만 고친 커밋은 건너뛰고, e2e는 아직 CI에 없다. `cache: pnpm`을 켜지 않은 이유는 그 파일의 주석에 있다.

**agent는 MCP에 stdio로 붙는다**(설계 `2026-08-14-mcp-stdio-design.md`) — claude가 `core/mcp/bridge.mjs`를 자식 프로세스로 띄우고, 브리지가 앱 안의 HTTP 서버로 중계한다. 사내 프록시가 루프백 HTTP를 403으로 막던 환경 때문이다. `ONE_DESK_REAL_CLI=1 pnpm test realCli`가 진짜 CLI로 이 계약을 검증한다.

**MCP 서버는 이제 부팅과 함께 뜬다**(설계 `2026-08-14-mcp-always-on-design.md`). 전체 설계 §14의 "앱을 여는 행위가 아무것도 시작하지 않는다"를 사용자가 명시적으로 뒤집은 것이다 — 사이드바 하단이 상태를 보여준다 — 지금은 `● Claude Code ● MCP`이고 포트는 풍선과 에이전트 현황 패널에 있다(`docs/sdlc/agent-status/` FR-1 개정). 토큰은 여전히 run 단위라, run이 없는 동안 서버는 401만 돌려주는 껍데기다. **포트는 원래부터 동적이었다** — `listen(0)`이 OS에게 빈 포트를 받으므로 충돌이 구조적으로 불가능하다.

같은 작업에서 **Windows 실행 경로**가 처음으로 열렸다. 실행 파일 탐색이 `core/runner/executable.ts`로 떨어져 나와 `PATHEXT`와 폴백 디렉토리를 다루고, `.cmd` 설치본은 preflight가 명확한 메시지로 거부한다. 그 과정에서 로그 스트림의 미처리 오류가 메인 프로세스를 죽이던 결함도 잡혔다.

**대화(세션을 이어가는 대화)**가 10개 태스크로 완성돼 `main`에 병합됐다(`79a612e`, 설계 `2026-08-18-conversation-design.md`, 계획 `2026-08-18-conversation.md`). v0.2.0으로 릴리스됐다 — **첫 실행에 마이그레이션이 돈다**(`run.root_run_id` 추가 + 기존 행 백필). run은 더 이상 일회용이 아니라 전부 대화다: `run.rootRunId`가 턴을 한 대화로 묶고(승계 규칙은 "부모의 rootRunId, 부모가 없으면 자기 id"), 도크는 run이 아니라 대화 단위이며(`renderer/conversation.ts`의 `groupConversations` — 가로 탭이던 것이 지금은 세로 목록이다, 아래 수명 주기 절), 인박스 항목도 대화 하나당 한 줄로 그 대화의 마지막 턴을 보여준다 — "로그 보기"·"이어서 실행" 두 버튼이 "대화 열기" 하나로 합쳐졌다. **대화당 예약은 하나뿐이다**(설계 §3-2): 앞 턴이 도는 중에 다음 지시를 보내면 그 턴은 `pending`으로 걸리고(대화록이 아니라 입력칸 위 예약 칩 — 아래 대화 화면 절) 전송이 잠긴다 — `RunQueue`의 `groupKey`(대화의 root run id)가 같은 대화의 두 턴이 동시에 뜨는 것을 막는다(`claude --resume`은 이전 프로세스가 끝나야 한다). 대화록의 각 턴은 **전부 접힌 채로 시작한다 — 진행 중이어도 마찬가지다**(2026-09-22, 사용자가 설계 §4-1을 뒤집었다: 도구 호출이 흐르면 대화록이 그것으로 가득 차 지시와 답변이 밀려난다). 접힌 턴도 진행은 보여준다 — 상태 줄(경과 시간·지금 도는 도구)·활동 요약 한 줄·답 칸(진행 중이면 지금까지의 마지막 텍스트, 끝났으면 최종 답)·끝줄이고, "자세히"를 눌러야 중간 텍스트·도구 호출·diff가 보인다(아래 대화 화면 절). **펼치고 접는 것은 전부 사용자가 정한다** — 상태 전이가 그 선택을 되돌리지 않으므로 `Turn`에는 `open`을 강제하는 effect가 없다(되살리면 `Transcript.test`의 "예약된 턴이 자동으로 시작돼도 접힌 채로 남는다"가 빨개진다). `e2e/conversation.e2e.ts`가 화면을 벗어나지 않고 3턴을 실제로 주고받아 이 핵심 약속 — 특히 "앞 턴이 끝나면 예약된 턴이 자동으로 뜬다" — 을 검증한다.

**5단계의 첫 하위 과제인 OpenCode 어댑터가 붙었다**(설계 `2026-09-06-opencode-adapter-design.md`, 계획 `2026-09-06-opencode-adapter.md`). 마이그레이션은 없다 — 스키마에 이미 `defaultAgentKind`·`defaultModelOpencode`·`opencodePath`가 있었다. 실행 패널의 agent 드롭다운이 열렸고(그전까지 `disabled`였다), 대화를 이어갈 때만 잠긴다. 5단계는 세 하위 시스템이 서로 독립이라 **하나의 스펙으로 묶지 않고 각각 spec → plan → 구현 사이클을 따로 돈다.**

**asset 스캔도 붙었다**(설계 `2026-09-07-asset-scan-design.md`, 계획 `2026-09-07-asset-scan.md`). **첫 실행에 마이그레이션 `0004`가 돈다** — `asset` 테이블 하나가 추가된다. repo의 `.claude/skills/*/SKILL.md`·`.claude/agents/*.md`·`.opencode/agent/*.md`를 훑어 목록에 띄우고(`discovered`), 앱에서 직접 쓴 것(`authored`)과 함께 맥락에 담아 실행에 실어 보낸다. `SKILLS / AGENTS` 패널의 자리표시자가 사라졌다.

**asset 범위가 글로벌까지 넓어졌다**(intent·spec·plan은 `docs/sdlc/asset-scope/`). **첫 실행에 마이그레이션 `0005`가 돈다** — 동일성 인덱스를 갈아끼우고 그 전에 중복 행을 정리한다. repo 루트뿐 아니라 `~/.claude/skills` 같은 **글로벌 경로**도 훑고, 그 경로는 **설정 화면의 앱 탭**에서 claude용·opencode용을 따로 정한다. 목록은 repo를 고르면 글로벌 + 그 repo만 보여주고, run이 끝나면 그 workspace를 다시 훑는다.

**workspace 실행 기본값이 배선됐다** (2026-09-19). `default_model_claude`·
`default_model_opencode`·`default_agent_kind` 세 컬럼은 스키마에만 있고 **읽는 코드가
없거나(모델 둘) 바꿀 UI가 없어(agent)** 모델을 고정하려면 매 실행마다 손으로 쳐야 했다.
전체 설계 §131·§199가 컬럼을, §403이 "workspace 기본값은 설정 화면에서 바꾼다"를 이미
정해 두었으므로 **설계가 버린 것이 아니라 구현이 빠진 자리였다** — 지워야 할 컬럼이
아니라 이어야 할 배선이었다. 마이그레이션은 없다. 설정 화면 아래에 절이 하나 붙어
(글로벌 asset 경로는 앱 전역, 이 절은 **고른 workspace 하나**의 범위다) agent와 모델 둘을
저장하고, 실행 패널의 모델 칸이 **지금 고른 agent에 따라** 해당 칸에서 기본값을 가져온다.
저장소 메서드는 `update`가 아니라 `updateDefaults`이고 **부분 갱신을 받지 않는다** —
세 값을 전부 받아 무엇이 덮이는지가 흐려지지 않게 한다(`rename`만 열어 두었던 이유와
같다). 빈 모델은 null로 저장한다(null = "CLI 자신의 기본값"). `e2e/workspace-defaults.e2e.ts`가
설정 저장 → 실행 패널 반영까지 IPC 왕복을 실제로 검증한다.

**같은 모양의 구멍 둘도 이어서 메웠다.** 이제 workspace 설정은 세 절이고 **절마다 저장이
따로다.** `default_permission`은 실행 기본값 절에 들어갔고, 전체 설계 §403이 요구한
**별도 확인 절차**는 `ConfirmButton`(두 번 누르기)과 경고 문장으로 붙었다 — 다만
**전체 허용으로 "올릴 때"만 묻는다.** 이미 전체 허용인 workspace에서 모델만 고칠 때까지
확인을 요구하면 사람이 확인 자체를 읽지 않게 되기 때문이다. `claude_path`·`opencode_path`는
"CLI 경로" 절이 따로 받고(`updatePaths`), 그 아래에 **지금 무엇이 잡히는지**를
`core.workspaces.checkAgents`로 보여준다 — 전체 설계 §595가 그린 고리("실행이 막힘 →
설정에서 경로 지정")의 마지막 칸이다.

**CLI 경로는 앱 기본값 + workspace 예외다** (2026-10-02, `docs/sdlc/agent-path-default/`). 해석 순서는
`ONE_DESK_AGENT_PATH` → workspace 경로(예외) → **앱 기본 경로**(앱 탭 `CLI 기본 경로`, `app_setting`의
`agents.path.claude`·`agents.path.opencode` — 마이그레이션 없음) → PATH 탐색. 실행 탭의 절은
`CLI 경로 — 이 workspace만`이고 빈 칸의 placeholder가 따르는 값(`앱 기본값: …`)을 말한다. 해석은
`core/index.ts`의 `agentPathOf` 한 자리이고 `resolveAgentPath`가 앱 기본값을 **필수 인자**로 받는다 —
선택이면 여섯 호출 자리 중 하나만 빠뜨려도 조용히 컴파일되고 설정 화면과 실행이 갈린다.

**경로 절과 기본값 절을 한 저장으로 합치지 말 것.** 고치는 때가 다르다 — 경로는 PATH가
깨졌을 때 한 번 고치는 것이고 기본값은 계속 손보는 것이라, 합치면 경로를 고치러 온 사람이
모델 기본값까지 함께 덮어쓴다. 저장소의 `updateDefaults`/`updatePaths`도 같은 이유로
갈라져 있고, 각자 **부분 갱신을 받지 않는다**(자기 몫의 값을 전부 받는다).

**`checkAgents`는 실행과 같은 판정을 써야 한다.** `resolveAgentPath` → 어댑터 `preflight`를
그대로 탄다(`ONE_DESK_AGENT_PATH`가 workspace 설정을 이기는 것까지 같다). 따로 구현하면
**설정 화면은 초록인데 실행 버튼은 막히는** 상태가 생긴다. claude는 프로세스를 띄우지 않아
값싸다. **opencode는 처음 한 번 `--version`을 띄운다** — 2.x를 막는 버전 게이트가 preflight
안에 있기 때문이다(`docs/sdlc/conversation-fixes/` FR-17). 같은 판정을 쓰는 규칙은 게이트를
preflight에 둔 것으로 지켜진다 — `core/index.test.ts`의 "opencode 2.x는 설정 화면과 실행이
같은 이유로 막고, 버전은 한 번만 읽는다"가 사유의 글자까지 비교한다. 결과는 (경로, 크기,
mtime)으로 캐시하므로 그 뒤로는 stat뿐이다.
e2e에서 진짜 경로를 넣어 검증하려면 `launchApp({ agentPath: '' })`로 그 변수를 비워야 한다 —
비우지 않으면 무엇을 넣든 가짜 CLI가 이긴다.

**설정 화면은 네 탭이다**(intent·spec·plan은 `docs/sdlc/settings-screen/`). 실행 · 앱 · repo ·
정보 — **탭은 값의 범위로 가른다.** 실행과 repo는 지금 고른 workspace 하나에, 앱은 장비
전체에 걸리고, 정보는 읽기 전용이다. **Windows에서는 repo와 정보 사이에 `WSL` 탭이 하나 더 선다** — 그 규칙의 사용자가 승인한
예외다(아래 WSL 절의 `wsl-repo-setup`). 위에서 "세 절"이라 부른 것이 탭으로 갈라졌다 —
실행 기본값(권한 포함)과 CLI 경로는 **실행 탭**에, 글로벌 asset 경로와 CLI 기본 경로는 **앱 탭**에 있고
동시 실행 상한이 앱 탭에 더해졌다. **절마다 저장이 따로인 것은 그대로다.** 정보 탭은
MCP 상태와 포트 · DB 파일 · 로그 디렉토리 · 앱 버전을 보여주고 데이터/로그 폴더를 연다 —
여는 대상은 경로가 아니라 **이름**(`'data'`·`'logs'`)으로 넘긴다. 임의 경로를 여는 통로를
만들지 않기 위해서고, 그 검증은 `core/app/reveal.ts`의 순수 함수다(electron IPC에는 테스트가
없어 main에 두면 아무것도 고정하지 못한다 — `core/editor/vscodeUrl.ts`와 같은 구조).

**초안 state는 전부 `SettingsPanel`이 쥔다 — 절을 자식 컴포넌트로 떼면서 state를 함께
내리지 말 것.** 탭 전환이 곧 언마운트가 되어 고치던 입력이 사라진다(spec FR-11). `RepoTab`·
`InfoTab`이 떨어져 나가 있는 것은 **state 없이 그리기만 하기 때문**이다. e2e "탭을 옮겼다
돌아와도 고치던 입력이 그대로다"가 이것을 고정한다.

**repo 이름·경로·설명은 이제 repo 탭에서 고친다** — 그전에는 DB를 SQL로 직접 고쳐야 했다.
경로를 바꾸면 그 repo의 asset `file_path`가 같은 트랜잭션에서 따라 옮겨간다(아래 함정 절).

**문서 체계가 하나 늘었다.** 이 작업부터 `docs/sdlc/<기능>/`에 intent → spec → plan 세 artifact를 두고 각각 사람의 승인을 받는다. 기존 `docs/superpowers/{specs,plans}/`는 그대로 두고 새 작업만 이쪽을 쓴다.

남은 5단계 과제는 diff 뷰어 하나다 — 그 재료(줄 번호 hunk, claude의 편집 전 원본 `before`)는 `conversation-events`가 로그에 남기기 시작했다(아래 절). **착수를 막던 환경변수 결정은 해소됐다**(아래 절). 본문 작업이 넷으로 쪼갠 것 중 첫째였으므로 나머지 셋(마크다운 렌더링 · 검색/필터/정렬 · run 완료 구독)도 후보로 남아 있다. 대화 기능은 이 목록과 별개로 진행돼 완료·병합됐다(위 절). 그중 **run 완료 구독은 이미 해소됐고** 마크다운 렌더링은 agent 답에 붙은 뒤 이슈·메모·asset 본문의 읽기 화면에도 붙었으므로(`item-windows`) 남은 것은 검색/필터/정렬이다.

**이슈 훑기**가 붙었다(설계 `2026-08-27-issue-triage-design.md`, 계획 `2026-08-27-issue-triage.md`). **첫 실행에 마이그레이션 `0003`이 돈다** — 컬럼 다섯 추가 + 기존 이슈의 `triaged_at` 백필. 이슈를 제목 한 줄로 던져 넣고 분류는 나중에 훑기로 몰아서 한다. 목록은 축(급함·출처·성격·repo)으로 묶고 접되 **접혀도 개수는 보이며**, 그룹 안은 `seenAt` 오래된 순이다. MCP `create_issue`가 축을 받으므로 agent가 회의 메모를 이슈로 쪼개며 분류까지 끝낼 수 있다.

**asset 종류가 셋이다** (2026-09-21, `docs/sdlc/repo-instructions/`). `skill`·`agent`에 더해
repo 루트의 `CLAUDE.md`·`AGENTS.md`가 `instructions`로 목록에 오른다. **보기 전용이다** —
CLI가 실행할 때 알아서 읽는 파일이라 담으면 두 번 들어가므로, 패널에 담기 버튼이 없고
core의 `collectContext`가 그 id를 거부한다(`assertFound`와 같은 자리에서 `start`가 던진다).
앱에서 작성할 수도 없다. 같은 작업에서 **discovered asset의 본문이 드디어 보인다** —
`assets.readBody(id)`가 파일의 지금 내용을 읽어 온다. **id로만 받는다**: 렌더러가 경로를
넘기는 통로는 없다(`core/app/reveal.ts`가 이름만 받는 것과 같은 원칙). 읽기 함수는
`core/assets/body.ts` 하나이고 실행 서비스도 그것을 쓴다. 마이그레이션 없음 — `kind`에
CHECK 제약이 없다.

**agent 준비 상태와 실행 조건이 붙었다** (`docs/sdlc/agent-setup/`). **첫 실행에
마이그레이션 `0007`이 돈다** — 컬럼 셋 추가(`workspace.default_effort_claude`·
`default_variant_opencode`, `run.effort`). 설정 화면의 CLI 상태가 **세 칸이 쌓인 판정**을
보여준다: 실행 파일(기존 `checkAgents`, 값싸다) → 인증(`auth status`/`auth list`) →
모델(`init`의 `model`). **`checkAgents`는 그대로 두고 `probeAgents`를 옆에 놓았다** —
느린 칸(1~1.6초)을 합치면 workspace를 고를 때마다 실행 파일 줄까지 비어 있게 된다.
**모델 probe는 슬래시 커맨드 probe와 같은 기동·같은 캐시다**(`commands.agentInfo`) —
CLI가 새로 뜨지 않는다. 모델 칸은 `<datalist>`가 붙은 자유 입력이고(opencode는
`opencode models`의 382개, claude는 `renderer/models.ts`의 별칭 표), **목록에 없는 이름도
그대로 실행에 쓰인다** — 드롭다운으로 강제하면 표가 낡은 날 새 모델을 아예 못 쓴다.
effort는 claude만 다섯 단계 드롭다운이고 opencode의 `--variant`는 자유 입력이다
(provider마다 값이 다르다).

**슬래시 커맨드가 붙었다** (`docs/sdlc/slash-commands/`). Claude Code 실행 입력에서 `/`로
커맨드를 검색하고 ↑↓·Enter/Tab으로 삽입한다. 목록은 cwd마다 한 번 얻어 core에 캐시하며,
실패 결과도 수동 새로고침 전까지 유지하되, **로그인하지 않은 채 난 실패는 로그인이 확인되는 순간 버린다**(`docs/sdlc/command-cache-auth/` — 실패할 때 인증 상태를 적어 두고 그 실패를 다시 내줄 때만 `auth status`를 묻는다. 설정의 `다시 확인`은 workspace의 모든 repo cwd를 비운다). probe는 init 직후 SIGKILL로 종료한다 — 일반 실행의
SIGTERM 유예를 쓰면 모델 호출까지 진행할 수 있다. OpenCode에서는 피커와 조회를 비활성화한다.
슬래시 프롬프트는 커맨드를 맨 앞에 두고 맥락·답변 필요 안내를 뒤에 붙인다. 마이그레이션 없음.
`e2e/slash.e2e.ts`가 IPC부터 실제 CLI stdin까지, 선택 실행하는 `e2e/slash-real.e2e.ts`가
실제 Claude의 첫 턴·resume 커맨드 확장을 검증한다.

**`@`로 작업 디렉토리의 파일을 짚는다** (`docs/sdlc/input-triggers/`). 마이그레이션 없음 —
`run_context_item.item_type`에 CHECK가 없어 `'file'`만 타입에 더했다. 입력칸에서 `@`를 치면(두 agent 모두)
작업 디렉토리 repo의 `git ls-files -co --exclude-standard` 목록에서 퍼지로 고르고, 고르면 `@경로 ` 글자가 들어간다.
**지시문의 멘션이 곧 맥락이다** — 파일 칩은 없고, 보낼 때 core가 원문을 다시 해석해 파일을 읽어 `<files>`에
싣고(`file` 맥락 id는 `<repoId>:<상대 경로>`), 대화 헤더에 `파일 · 경로`로 보인다. 읽기 거부(repo 밖·바이너리·
UTF-8 아님·256 KiB/턴 512 KiB/20개 초과)는 run 행을 만들기 전에 전송을 막는다. **맥락 본문의 `@`가 이제
`&#64;`로 조립된다** — 이 기능 이전부터 있던 구멍을 같이 막았다(아래 함정 절).

**사이드바 하단에 Claude 요금제 사용률이 선다** (`docs/sdlc/plan-usage/`). MCP 줄 아래 `요금제 5h 6% · 7d 2%`,
자세한 것(리셋 시각·마지막 확인)은 `title`이다. 마이그레이션·저장 없음 — claude가 턴마다 내는 `rate_limit_event`를
어댑터의 `parsePlanUsage`가 읽고 manager의 필수 옵션 `onPlanUsage`로 넘겨 **core 메모리에 마지막 값 하나만** 쥔다.
**이벤트로 만들지 말 것** — RunEvent가 되면 `stream.jsonl`에 쓰이고 run 이벤트로 흘러 run-info §7의 "개인 구독
정보를 남기지 않는다"가 깨진다(`raw.jsonl`의 `RAW_LOG_EXCLUDED_TYPES`도 그대로다). 값은 실행이 있어야 생기고
(probe는 모델 호출 전에 끊는다), 구독 로그인이 아니면(Bedrock·API 키) 오지 않아 줄이 없다. 리셋 시각이 지난 창은
`—`다. 가짜 CLI는 `ONE_DESK_FAKE_PLAN_USAGE`가 있을 때만 그 줄을 낸다(기본 시나리오에 넣지 말 것 — 모든 e2e의
사이드바가 바뀐다). `e2e/plan-usage.e2e.ts`가 IPC 왕복과 "로그에 없다"를 본다.

**시각으로 정리할 수 있다** (`docs/sdlc/timestamps/`). **첫 실행에 마이그레이션 `0009`가 돈다** — `issue.started_at`
하나(마지막으로 doing이 된 때, 백필 없음). `closedAt`·`startedAt`은 **상태가 실제로 바뀔 때만** 파생한다 — 충돌
배너의 덮어쓰기와 MCP `update_issue`는 상태를 늘 함께 보내, 같은 값으로 다시 찍으면 "언제 완료했나"가 거짓이 된다
(`issue.test`의 "같은 상태로 다시 저장해도…"). **MCP가 내보내는 시각은 전부 시간대가 붙은 ISO다**(`core/mcp/time.ts`) —
epoch ms로 되돌리지 말 것, 모델이 요일을 계산하다 틀린다. `list_issues`·`list_memos`는 `since`·`until`(그 기간에
만듦·시작·완료·수정 중 하나)을 받고, `list_conversations`(읽기 전용에서도)가 대화 요약을 준다 — 상태는
`representativeTurn`이다(인박스와 같은 턴). `get_conversation`(읽기 전용에서도)은 대화 하나의 턴을 오래된 순으로 펴서 턴마다
보낸·시작·끝 시각과 기다린·걸린 초를 준다(spec FR-9 — 새 컬럼 없이 run 행의 `created_at`·`started_at`·`ended_at`). 상세의 메타 줄 오른쪽 끝에 `만듦 · 시작 · 완료` 한 줄과 id 알약(`#` + 앞
8자리, 누르면 전체 id 복사 — 이름 `이슈 id 복사`·`메모 id 복사`)이 선다. "누가 손댔나"(활동 기록)는 범위 밖이다(spec §4).

**이슈·메모·skill 패널을 repo마다 별도 창으로 연다** (`docs/sdlc/item-windows/`). 마이그레이션 없음. 패널 헤더의
`<종류> 새 창으로 열기`(이슈·메모·skill)가 **누른 순간의 (종류, workspace, repo)** 로 OS 창을 띄우고, 창은 그 범위에
고정된다 — 앱 창에서 repo를 바꿔도 따라가지 않는다. 같은 범위는 창 하나다(다시 열면 앞으로 가져온다). 창은 같은 패널
컴포넌트를 `layout="window"`로 그려 목록과 상세가 나란하고, **맥락 담기가 없다**(패널의 `context` prop이 선택이다 —
App만 넘긴다). 창 제목은 `이슈 · api`(전체면 `<workspace> 전체`)이고 repo가 지워지면 "이 repo는 삭제됐습니다"다. 창에서는 헤더의 `목록 숨기기`로 목록을 숨기고(언마운트가 아니라 `hidden` — 추가 칸의 글자가 남는다), 목록과 상세 사이 경계(`목록 폭 조절`)를 끌어 폭을 바꾼다(200px ~ 창의 60%, 종류마다 localStorage — `renderer/listWidth.ts`). 상태는 `PanelWindow`의 `WindowSplitProvider`가 쥐고 앱 창에는 없다.
같은 작업에서 **상세 본문에 `마크다운으로 보기 / 원문 편집` 전환**이 붙었다(앱 창도) — 본문이 있으면 읽기로 시작하고,
SKILL.md의 frontmatter는 평문 칸으로 뗀다. 그리고 **창을 닫기 직전에 친 글자를 더는 잃지 않는다**(앱 창도 — 아래 함정 절).

**대화에 수명 주기와 정체성이 생겼다** (`docs/sdlc/conversation-lifecycle/`). **첫 실행에
마이그레이션 `0008`이 돈다** — `run.title`·`run.closed_at` 두 컬럼 추가(백필 없음). 증상은
셋이었지만 뿌리는 하나였다: 대화가 저장되지 않는 파생값이라 "끝났다"도 "무엇에 관한
것이다"도 어디에도 없었다.

- **빨간 배지는 이제 행동을 요구하는 것만 센다** — 답변 필요·실패·중단됨. 완료·미확인은
  세지 않는다(예전에는 대화 수만큼 단조 증가했다). 인박스 *목록*은 그대로다.
- **본 대화는 저절로 확인된다.** 도크 목록에서 대화를 **명시적으로 누르면** 뿌리에
  확인 표시가 찍힌다. 되돌리는 자리는 원래 있었다 — `create(parentRunId)`가 뿌리의
  `reviewedAt`을 지우므로 새 턴이 오면 배지에 다시 오른다. **열어 봐도 남는 것은 답변
  필요뿐이다** — 실패·중단은 배지에 세지만 열면 내려간다(2026-09-27, `conversation-fixes`).
- **대화를 끝낼 수 있다.** 줄 끝 체크(`IconCheck` — ×는 삭제로 읽힌다)가 `closed_at`을
  찍고 **같은 트랜잭션에서 확인도 겸한다.** 끝낸 대화는 목록 아래 "끝낸 대화" 토글로
  내려가고, 턴을 이으면 되살아난다.
- **도크가 세로 목록이다.** 가로 탭 스트립(`.dock-tabs`)이 사라지고 본문이 좌우로
  갈렸다(`.dock-side`/`.dock-main`). 줄마다 제목·상태·repo·턴 수·시각이 보인다.
- **제목은 폴백 사다리다** — 사용자가 붙인 이름 > 담긴 첫 이슈·메모(`이름 +N`) >
  첫 repo 이름 > 첫 지시의 첫 줄.

**대화의 확인된 결함 묶음을 고쳤다** (`docs/sdlc/conversation-fixes/`). 마이그레이션 없음.

- **대화의 상태는 대표 턴이다** — 가장 최근 턴이 아니라 `representativeTurn`(아래 함정 절).
  도크 목록의 점·답변 필요·자동 확인과 인박스·배지가 같은 턴을 본다.
- **취소는 누른 그 턴을 누른 순간에 멈춘다.** launch 중(행은 있고 큐에는 아직 없다)에
  온 취소도 표식으로 잡는다. 실행 중인 턴은 대화록 상태 줄의 "실행 중인 턴 멈추기"로
  멈춘다. 이 작업이 도크 헤더에 둔 같은 버튼은 `conversation-timeline`이 걷었다 — 지금
  멈추는 자리는 셋이다(아래 함정 절의 "멈추는 자리는 셋이고").
- **취소가 뿌리에 찍는 것은 그 대화에 다른 활성 턴이 없을 때만이다.** 실행 중에 멈춘
  턴은 그 프로세스가 취소로 끝날 때 한 번 더 판정하고(두 취소가 겹쳐도 찍힌다), 이미
  끝난 턴에 온 취소는 아무것도 하지 않는다. **타임아웃은 failed다.**
- **run의 성패는 종료 코드가 이긴다** — opencode가 text 줄마다 합성하는 succeeded가
  exit 1을 못 이긴다. opencode의 `{"type":"error"}` 줄은 실패 이유가 된다.
- **세션 id는 도는 중에 저장된다**(`saveExternalSessionId`) — 첫 턴이 앱 종료로 끊겨도
  이을 수 있다. 종료 기록의 null은 그 값을 지우지 않는다.
- **OpenCode 2.x는 preflight가 막는다**(권한 환경변수를 따른다는 보장이 없다 — 2026-11-19부터 지원 범위 밖의 버전만 막는다,
  `docs/sdlc/opencode-v2/`). 판정은
  (경로, 크기, mtime)으로 캐시하되 못 읽은 판정은 캐시하지 않는다.
- **Windows 취소는 taskkill `/T /F`로 트리째 죽인다.** 앱 종료 경로(`cancelAll`)는 그것을
  기다린다(아래 함정 절).
- **읽기 전용·편집 허용에도 할 일 도구가 산다** — `--tools` 화이트리스트에 `Task*` 넷을
  더했다(아래 함정 절).
- 작은 것 넷: `readLog`가 비동기이고 로그 되살리기는 seq 병합이다, 브리지가 SSE에서 요청
  id에 맞는 응답을 고른다, 대화 이름을 비우면 파생 제목으로 돌아간다, workspace를 바꾸면
  도크의 선택·이름 칸·오류 배너가 처음 상태로 돌아간다.
- **화면에 새로 생긴 것은 "실행 중인 턴 멈추기" 버튼 하나다** — 대화록 재구성은 다음
  기능(`conversation-timeline`, 바로 아래 절)이 했다. 리뷰가 재현했지만 이 spec의 결정을
  뒤집어야 해서 코드로 고치지 않은 셋(답을 보낸 뒤 시작 전 취소, `reapStale`이 내린 예약
  건너뛰기, 도크 점과 헤더의 불일치)은 spec §7에 있다 — 마지막 것은 그 기능이 풀었다(목록
  점이 도는 턴을 먼저 그린다, 2026-09-27 결정 — 아래 함정 절의 `Conversation` 항목).

**대화 화면이 OpenCode처럼 읽힌다** (`docs/sdlc/conversation-timeline/`). 마이그레이션·IPC·
스키마 변경 없음 — 이미 렌더러에 push로 와 있던 text·tool_use·tool_result를 화면이 쓰기 시작한
것이다. 의존성 둘(`react-markdown` 10.1.0 · `remark-gfm` 4.0.1, devDependencies)이 늘었고 렌더러
번들이 726,814 B → 1,164,390 B(+60%, electron-vite 기본대로 압축하지 않은 크기)다.

- **턴은 여전히 전부 접힌 채 시작하지만 접힌 턴이 보여주는 것이 늘었다** — 진행 중이면 상태
  줄(스피너 · 작업 중 · 경과 시간 · 지금 도는 도구 · 멈추기)과 지금까지의 마지막 텍스트, 끝났으면
  최종 답, 그리고 활동 요약 한 줄("도구 7회 · 실패 1")과 끝줄(상태 알약 · `agent · 모델 · 22초 ·
  effort · 권한` · 응답 복사 · 자세히). "자세히"는 OpenCode "컴팩트" 타임라인이다 — 중간 텍스트 ·
  한 줄 활동 묶음("4 읽기, Grep, 셸 사용됨") · 묶음 밖에 따로 선 실패 · 파일별 편집 diff.
  `RunLog.tsx`는 없어졌다. 턴 사이에 요청한 모델·effort가 바뀌면 가운데 공지선이 선다.
- **답은 마크다운이다** — 원시 HTML은 글자, 링크는 http(s)만, 이미지는 그리지 않고, main도 새 창·
  창 안 탐색·다운로드를 막는다(아래 함정 절).
- **입력부는 도크 바닥에 고정된 카드 하나다** — 맥락 칩 · 입력칸 · 알약 다섯(agent · 모델 ·
  effort/variant · 권한 · 작업 디렉토리 — **지금은 셋이다**: agent·모델·effort가 알약 하나의 풍선으로 모였다, 아래 model-picker 절) · 전송. 도는 턴이 있고 입력이 비었으면 전송이 **중지**가
  된다. 예약(이어 보낸 지시)은 대화록의 버블이 아니라 입력칸 위 칩이다. 대화마다 쓰던 지시가
  남는다 — 대화를 바꾸거나 인박스에 다녀와도.
- **대화 헤더가 생겼다** — 제목(누르면 이름 바꾸기) · `⋯` 메뉴(이름 바꾸기 · 대화 끝내기) · 부제 ·
  멈추기 · 컨텍스트 링(누르면 누적 토큰과 추정 비용). "이 대화에 담긴 것" 줄도 헤더로 올라왔다.
  lifecycle의 남은 일("끝내기가 hover에만 있다")이 이것으로 풀렸다.
- **도크 헤더는 토글 · 슬롯 표시기 · 최대화다** — 취소가 없어졌다. 최대화는 세 패널을 숨기고
  Esc로 푼다. 기본 높이가 창의 34% → 50%, 하한이 120 → 280px이다(**지금은 없다** — 대화가 위아래를 다 쓴다, right-tabs · home-dispatch). **스크롤은 대화록만 한다** —
  헤더와 입력부가 고정이고, 바닥에 붙어 있으면 새 내용을 따라 내려가며 위로 올려 두면
  `최신으로 이동`이 뜬다.
- 실패·중단된 마지막 턴에는 **"다시 보내기"**(같은 대화에 같은 지시·맥락·조건 — `runs.resume`),
  답변 필요면 **"답하기"**(입력칸 포커스)가 붙는다. 인박스의 "다시 실행"(새 대화)은 그대로다.
- 상태 이름은 한국어 표(`renderer/runStatus.ts`) 하나, agent 이름도 표(`renderer/agents.ts`)
  하나다 — 영어 enum이 화면에 나가지 않는다. 대화 영역의 글자 `opacity`와 유니코드 글리프가
  토큰·SVG 아이콘으로 바뀌었다.
- `e2e/timeline.e2e.ts`가 가짜 CLI의 도구·마크다운 시나리오로 접힌 진행·펼친 블록·답의 보안을,
  `e2e/composer.e2e.ts`가 중지·초안·최대화·헤더 메뉴·최신으로 이동을, `e2e/nav-guard.e2e.ts`가
  main의 가드를 렌더러를 거치지 않고 검증한다.
- spec §8의 과제는 2026-09-27에 정해졌다(사용자 위임, 각 항목의 "결정") — 이어 가는 대화의 작업
  디렉토리 알약은 repo 이름이고 경로는 `title`과 곁의 `작업 디렉토리 경로 복사`다, 컨텍스트 링 곁에
  퍼센트 글자가 서고 링은 짧은 호로 그린다, 도는 턴의 끝줄 메타에는 시간이 없고(상태 줄이 말한다)
  헤더의 멈추기는 입력칸에 초안이 있을 때만 선다, 빈 입력칸은 한 줄에서 시작하고 맥락이 비면 칩 줄이
  없다(1440×900 기본 도크, 담긴 것 줄이 없는 헤더에서 입력 카드 71px · 대화록 268px), mcp 도구 이름은 백틱 없이 모노(`1 list_issues 사용됨`)이고
  꺾쇠는 글자 바로 뒤(파일 줄만 오른쪽 끝), 경로는 모노(`.path-text`)라 `₩`로 보이지 않는다, 점유를
  모르는 마지막 턴의 링은 앞 턴의 짝을 그대로 보인다(FR-36 문장을 그 동작대로 고쳤다). **여전히 남은
  것은 마크다운 예산의 대가 하나다** — 지금대로 두기로 했다.

**대화가 버리던 데이터를 싣는다** (`docs/sdlc/conversation-events/`). 마이그레이션·IPC 채널·스키마 변경
없음 — 로그는 줄 단위 JSON 그대로이고 이벤트에 선택 필드와 종류 둘(`reasoning`·`notice`)이 늘었다.
화면이 못 그리던 이유는 화면이 아니라 어댑터였다: 도구 출력은 200자 요약만 남았고, claude의
`tool_use_result`·opencode의 `state.metadata`·생각·하위 에이전트 출처·system 공지는 전부 버려졌다.

- **도구 결과가 세 겹이다** — 200자 `summary`(그대로 — 옛 소비자가 읽는다), 원문의 **끝부분** `output`
  (≤ 65,536자, 읽기 도구의 원문은 싣지 않는다 — spec §7-A), 구조화된 `detail`(`shell` 종료 코드·중단 /
  `search` 개수와 단위 / `edit` 파일별 hunk·`+N −M`·claude의 `before` / `subagent` 도구 수·시간·모델).
  CLI 방언은 어댑터 밖으로 나가지 않는다(spec NFR-2의 grep).
- **대화록에 새로 보이는 것** — 셸 줄의 출력 블록(열 때 바닥, ANSI는 화면에서만 걷는다)과 `종료 코드 N`,
  검색 줄의 `(파일 N개)`·`(N개 일치)`·`(N줄)`(TL의 `(N개 일치)`는 claude Grep 기본이 파일 수라 바로잡았다),
  편집 파일의 줄 번호 diff(`⋯ N줄`, 번호 칸은 복사에서 빠진다)와 `이전 내용 보기`, 생각 블록(`생각 · 약 4초`
  — 평문), 하위 에이전트 카드(자식 도구가 카드 안으로), 공지선(`API 재시도 중 · 2/10번째`·`대화가 압축됨`·
  `권한 때문에 막힘: Bash`·`모델 대체`), 접힌 턴 요약 `도구 7회 · 실패 1 · 권한 거부 1 · 대화 압축됨`, 창
  때문에 앞이 잘린 턴의 `앞의 기록 N개는 생략했습니다`.
- **run마다 원본 stdout 줄이 `logs/<runId>/raw.jsonl`에 남는다** — 파서가 좋아지면 지난 대화에 쓸 재료다.
  다시 파싱하는 기능과 읽는 코드는 없다(아래 함정 절).
- **opencode의 생각은 `acp`가 늘 보낸다** — `--thinking`을 붙이던 길은 없다(agent-sessions). claude의 숨은
  `--thinking-display`는 붙이지 않는다(모르는 옵션이면 CLI가 시작부터 exit 1이다). **1.x의 최소 버전은 1.18.30이다.**
- `readLog`는 파일 전체가 아니라 끝에서부터 창만큼 읽고, 렌더러 스토어와 **같은 창**을 본다(아래 함정 절).
- `e2e/events.e2e.ts`가 가짜 CLI의 `ONE_DESK_FAKE_SCRIPT=events`(claude·opencode 둘 다)로 위 화면과
  `raw.jsonl`을 검증한다. 가짜 opencode의 그 시나리오는 `acp` 모드(`fake-opencode-acp.mjs`)가 낸다 —
  `acpSession.test`의 "events 시나리오"가 세션을 통과시켜 먼저 본다.
- **리뷰가 남긴 과제 다섯은 spec §9다.** 빈 claude 생각(§9의 1)은 2026-09-27에 "이벤트를 만들지 않는다"로
  정했다. 남은 것 중 둘은 spec의 결정을 다시 정해야 한다 — 화면이 쓰지 않는 Edit `before`의 무게(§9의 2),
  그리고 **`raw.jsonl`이 agent가 읽은 파일 원문(`.env` 같은 것)·생각 서명을 평문으로 무기한 남기는 것**
  (§9의 3 — 로그 보존 정책이 아직 없다. claude 자신도 `~/.claude/projects/`에 같은 원문을 남기므로 새로 생긴
  노출은 아니지만, 지우는 규칙은 `conversation-next`에서 정해야 한다). 픽스처는 합성이다 — 실제 run의
  `raw.jsonl`로 바꾸는 것이 plan의 후속 항목이다.

**대화에 이슈를 할당한다** (`docs/sdlc/conversation-issue/`, v0.20.0). **첫 실행에 마이그레이션 `0010`이 돈다** —
`run.issue_id` 하나(뿌리 행에서만 의미, 외래키 없는 text, 백필 없음). 대화에 이슈는 0~1개, 이슈에 대화는 여럿이고
이슈가 없는 대화를 "공통"이라 부른다. 이슈 상세에 `대화 시작`/`대화 열기`+`▾ N`, 대화 헤더에 이슈 링크와 `⋯`의
할당·바꾸기·해제가 있다. 할당은 맥락 담기를 겸하고(실린 적 없으면 다음 턴에 실린다), 첫 턴에 이슈 하나만 담으면 자동
할당되며, 제목 사다리에서 붙인 이름 다음이다. **도크 목록은 이슈로 접는다**(FR-28 — `foldByIssue`, 대화가 둘 이상인
이슈만, 공통 대화는 최신순에 섞인다). **대화 쪽에서 이슈 상태를 쓰지 않는다** — 열린 상세에 충돌 배너를 띄운다.
**개발 버전으로 릴리스됐다 — plan이 아직 없다.** spec은 "써 본 뒤 plan을 쓴다"이고, 미룬 것은 `Dock`의 새 prop(선택 →
필수 + App 배선 테스트)과 spec §7의 e2e(이슈에서 대화 시작·열기, 헤더에서 이슈 열기, 이슈 삭제)다. 같은 릴리스에
**이슈·메모의 첫 줄이 제목**(`docs/sdlc/first-line-title/` — Enter 만들기, Shift+Enter 줄바꿈, `splitTitleBody`)이 들어갔다.

**새 대화의 작업 디렉토리는 `renderer/cwdRule.ts`의 `pickCwd` 하나가 정한다** (`docs/sdlc/issue-flow/` FR-1~4, 2026-11-05 — conversation-issue FR-16 "지금 규칙
그대로"를 뒤집었다). 순서는 "다시 실행"의 경로 → 알약으로 고른 경로(`pickedCwd`) → 기준 이슈의 repo(이 workspace에서 **정확히 하나**일 때) → 사이드바 → 지금 값 → 첫 repo다.
기준 이슈는 `baseIssueOf` 한 함수가 고른다 — 할당 예정 이슈, 없으면 **하나만** 담은 이슈다. 둘 이상 담으면 기준이 없다(같은 repo여도). 할당 예정 이슈에 repo가 없어도 담은 이슈로 넘어가지 않는다. 이어 가는 대화와 "다시 실행"이 경로를 정한 칸에는 기준이 없다(경로를 바꿀 수 없어 안내의 버튼이 아무 일도 못 한다).
**사이드바는 이슈를 이기지 못하고 알약 값도 덮지 못한다** — 알약 값은 전송·대화 칸 변경·할당 예정 이슈 변경에서만 잊는다. 그 바람에 `대화 시작`이 입력부를 갈아끼워도(지금 값이 사라져) 첫 repo로 떨어지지
않는다. `PendingIssue.repoIds`와 이슈 칩의 `repoIds`, RunPanel의 `pendingIssue`는 필수다 — 선택이면 한 줄을 빠뜨려도 조용히 컴파일되고 그 길로 연 대화만 다른 repo에서 돈다. `ContextChip`은 합집합이라 이슈 칩만 `repoIds`를 든다. 이슈의 repo가 지금 작업 디렉토리와 어긋나면 입력칸 위에
`.composer-repo-mismatch`(버튼 `<repo>에서 시작`)가 서고 전송은 막지 않는다 — repo 태그가 둘 이상인 이슈는 이것으로 고른다. 칩의 태그는 담은 순간의 값이다(spec §6 우려 3 — 담은 뒤 태그를 고치면 다시 담아야 한다). `Run.issue`는 그대로
`AssignedIssue`이고 태그가 없다(FR-20은 아직이다). 새 대화의 빈 칸(`.conversation-panel > .panel-empty`)은 도크 하한에서 입력부에 자리를 내주며 줄어든다 — `flex: 1 1 auto`로 되돌리면 안내가 설 때 입력 카드 아랫줄이 잘린다.

**기간 리포트가 붙었다** (`docs/sdlc/period-report/`, v0.21.0). 마이그레이션 없음. 사이드바의 인박스 아래 `리포트`가
기간(월요일 시작 주·지난 7/30일·직접 지정)과 workspace(체크, 기본 전부)를 골라 **여러 workspace를 넘어** 이슈·메모·대화를
모은다. 보기는 탭 셋 — `문서`(내보낼 마크다운과 같은 순서)·`요일`(workspace × 날 보드)·`이슈 흐름`(기간 축 트랙) — 이고
조건은 셋이 같이 쓴다(App이 `reportQuery`로 쥔다 — 이슈를 열러 갔다 와도 남는다). 내보내기는 `마크다운 복사`·
`<workspace>에 메모로 저장`·`agent에게 다듬기`(2026-11-03부터 메모 없이 **홈의 입력칸**에 지시 + 리포트
마크다운을 덧붙이고 **보내지 않는다** — 아래 홈 절). **workspace를 넘는 읽기는 `core.reports.build` 하나이고 MCP `deps`에 넘기지 않는다** —
workspace 대화의 agent는 여전히 토큰의 workspace만 본다(전체 설계 §8, 예외는 홈 대화 하나). "기간 안"의 판정(`touchedIn`·대화 겹침)은
`core/period/`로 옮겨 MCP `list_*`와 리포트가 같이 쓰고, 대화 제목 사다리는 `shared/conversationTitle.ts`로 옮겨 도크와
리포트가 같이 쓴다 — 따로 두면 agent가 센 수와 화면의 수, 도크의 이름과 리포트의 이름이 갈린다. 칸 분류·합계·요일·트랙·
마크다운은 전부 `renderer/report/`의 순수 함수다(컴포넌트는 그리기만 한다). **완료 칸은 `closedAt`이 기간 안이고 지금
done인 것뿐이고, 진행 중은 지금 상태다** — 활동 기록이 없어 기간 끝 시점의 상태를 알 수 없다(spec §6, 화면 안내문이 말한다).
`e2e/report.e2e.ts`가 workspace 둘을 넘는 IPC 왕복과 내보내기 셋을 실제 앱으로 본다.

**도크 대화 목록이 repo로 나뉜다** (`docs/sdlc/dock-repo-sections/`, v0.22.0). 마이그레이션·IPC 없음 — 렌더러만. 대화의
repo는 **뿌리 턴의 `cwd`**와 경로가 같은 등록 repo(`repoOfConversation` — 끝 구분자 무시, Windows 경로는 대소문자 무시)이고,
없으면 `기타`다. 사이드바에서 repo를 고르지 않았으면 끝나지 않은 대화를 repo 구획(최근 활동순, `기타`는 맨 아래, 구획 안에서만
이슈 접기)으로 나누고 — 구획이 하나뿐이면 머리 없이 예전 목록 그대로다 — 고르면 그 repo의 대화만(끝낸 것도) 보이고 맨 위에
거름 줄(`api 대화만` + `repo 거름 풀기`)이 선다. **거름은 보기만 바꾼다** — 열린 대화가 거름 밖이어도 닫거나 바꾸지 않는다(입력부의
전송 대상이 조용히 바뀌면 안 된다). 풀기는 App의 `setRepoId(null)`이라 이슈·메모 패널의 거름도 같이 풀린다(앱의 repo 거름은
하나다) — `Dock`의 필수 prop `onClearRepoFilter`. 구획 접힘은 이 장비의 localStorage(`renderer/dockSections.ts`)에 repo id로
남고, `focusConversationId`로 연 대화가 접힌 구획 안이면 그 구획만 편다(이슈 줄의 `revealIssueOf`와 같은 자리). 목록 줄·헤더·
작업 디렉토리 알약의 repo 이름(`repoLabel`)도 같은 판정이다 — 예전에는 마지막 턴 `cwd`의 정확 일치였다. 구획 머리의 이름은
`<repo> 대화 묶음`(접기/펼치기를 넣지 않는다). `e2e/dock-repo.e2e.ts`가 repo 둘에서 실제로 돈 대화로 본다.

**대화 옆에 코드 칸이 붙었다 — 셋 중 첫째(틀과 파일 칸)** (`docs/sdlc/code-editor/`). 마이그레이션 없음. Claude Code 데스크톱의
상단 버튼(터미널 · 변경사항 · 폴더)을 들이는 작업이고 intent 하나에 spec → plan → 구현을 **셋으로 따로** 돈다(① 틀 + 파일 칸
② 터미널 — 네이티브 모듈 pty ③ 변경사항 — **diff는 git diff로 간다, 전체 설계 §10의 스냅샷 방식은 그 spec에서 고친다**. 2026-10-10에
사용자가 ②·③을 바꿨다). **앱 창은 OS 제목 표시줄 대신 앱이 그린 제목 줄을 쓴다**(아래 함정 절) — 그 오른쪽 끝, OS의
최소화·최대화·닫기 바로 왼쪽의 `파일` 아이콘(2026-10-10 — 처음엔 대화 헤더 오른쪽 끝의 글자 버튼이었다)이 **앱 창 오른쪽 끝에 위아래
전체 높이로** 칸을 연다 — 트리 + CodeMirror 6 편집기 하나(안 B, 2026-10-10 — 처음 구현한 도크 안 배치를 사용자가 캡처를 보고
바꿨다). **지금은 버튼이 아니라 오른쪽 칸의 탭 `폴더`다**(right-tabs — 열림과 종류는 App의 `useRightBar`가 쥔다). 칸의 내용은 `Dock`이 그려 App이 내린 자리에 **포털로** 보낸다
(`CodePaneSlotContext`). 자리가 없으면 서지 않으므로 인박스·설정에서는 도크와 함께 없다. 대상
repo는 이어 가는 대화면 뿌리 cwd(`repoOfConversation`), 새 대화면 입력부의 작업 디렉토리 알약이다(RunPanel의 필수 prop
`onCwdChange`가 올린다). **앱이 repo 파일을 쓰는 첫 통로다** — 저장은 `@` 피커와 같은 `git ls-files -co --exclude-standard`
목록 안의 파일만 받는다(캐시가 아닌 새 목록 — `.git/hooks`·무시된 파일을 쓰는 길이 없다). **보는 것은 더 넓다**(아래 folder-view 절). 저장은 명시적(Ctrl+S)이고 연 때의 디스크 해시와 지금이 같을 때만 쓴다 —
다르면 충돌 배너다. 줄바꿈·BOM은 core가 디스크 파일의 것으로 되살린다(렌더러는 `\n` 텍스트만 다룬다), 섞인 줄바꿈 파일은 읽기
전용이다. 고친 글은 `main.tsx`의 버퍼 스토어가 쥐어 칸을 닫거나 인박스에 다녀와도 남고, 저장하지 않은 채 앱 창을 닫으면 앱 안의
확인(`CloseConfirm` — 앱에서 하나뿐인 모달)이 묻는다. 칸이 보이는 동안 2초마다 디스크를 확인해 고친 것이 없으면 따라간다.
대화록 편집 줄의 `코드 칸에서 열기`가 그 파일을 그 편집 줄로 연다. `e2e/code-pane.e2e.ts`가 디스크 바이트(CRLF·BOM)까지 본다.

**폴더 칸은 git이 아닌 폴더와 무시된 파일도 읽기 전용으로 보인다** (`docs/sdlc/folder-view/`, 2026-12-29 — code-editor spec §4의 1·3을 뒤집었다). 마이그레이션 · IPC
채널 없음. 목록이 둘이다: **git 목록**(`core/files/list.ts`의 `listRepoFiles`)은 `@` 피커 · 멘션 해석 · **저장**이, **칸 목록**(`core/files/pane.ts`의 `listPaneFiles`)은 트리 · 찾기 · 열기가
본다. 칸 목록은 git 목록에 무시된 파일을 더한 것이고, git 목록을 못 얻으면 `core/files/walk.ts`가 폴더를 훑은 것이다. **둘을 합치지 말 것** — 멘션이 칸 목록을 보면 `@.env`의
내용이 모델로 가고, 저장이 보면 git이 모르는 파일을 덮어쓴다. 같은 IPC(`files.search`)를 나눠 쓰므로 필수 인자 `scope`가 가르고 core는 `'pane'`일 때만 넓은 목록을 준다. 고칠 수
없는 이유는 불리언이 아니라 글이다(`FileOpenResult.readOnly` → `CodeBuffer.readOnly`) — 버퍼 스토어가 섞인 줄바꿈의 이유와 한 칸에 담는다. 읽기 전용 버퍼는 다시 고르거나
새로고침하면 다시 읽는다(`git init` 뒤에 굳지 않게). 훑기는 링크를 따라가지 않고 `node_modules` 같은 폴더를 건너뛴다. `core/files/pane.test.ts`가 진짜 git과 junction으로,
`e2e/folder-view.e2e.ts`가 앱으로 본다.

**코드 칸의 둘째 — 터미널** (`docs/sdlc/code-editor/terminal-spec.md`·`terminal-plan.md`). 마이그레이션 없음. 오른쪽 칸의 탭
`터미널`이 같은 칸을 그 대화 repo의 셸로 바꾼다(칸은 한 번에 한 종류 — `PaneKind = 'files' | 'terminal'`). **셸은 탭마다 하나이고
core에 산다**(`core/terminal/service.ts` — repo당 탭 여럿은 아래 `terminal-tabs` 절) — 칸을 닫거나 다른 repo로 옮기거나 인박스에 다녀와도 돌고, 칸은 붙었다 떨어진다(셸마다
최근 출력 512 KiB를 core가 쥐고 다시 붙을 때 준다). 앱을 끄면 `shutdown`이 모든 셸을 **동기로** 트리째 끝내고(`taskkillTreeSync` —
`cancelAll`과 같은 이유), repo 삭제·경로 변경·workspace 삭제도 그 셸을 끝낸다. 셸은 설정 앱 탭의 `터미널 셸`(`app_setting`의
`terminal.shell`)이고 비면 PATH의 `pwsh` → Windows PowerShell(posix는 `$SHELL`). 렌더러는 repo id만 넘긴다 — cwd·셸·명령을 정하지
못한다. pty는 **네이티브 모듈 `node-pty` 1.1.0**이다(아래 함정 절). 화면은 `@xterm/xterm` 6.0.0(지연 로드). `e2e/terminal.e2e.ts`가
진짜 셸로 출력·repo 전환·다시 시작·셸 바꾸기·**앱을 끄면 셸의 자식 프로세스까지 끝나는지**(pid)를 본다.
터미널 칸 머리의 `대화에 붙이기`(이름 `선택 영역을 대화에 붙이기`)가 고른 글을 코드 블록(`code/terminalSelection.ts`)으로 **도크가
보는 대화의 입력칸 끝**에 붙인다 — 보내지는 않는다. 통로는 초안 스토어의 `append`/`onAppend`다: 입력부는 글을 state로 쥐므로
`set`만으로는 모르고, `set`을 들으면 전송이 비우는 자기 쓰기에도 반응한다. 좁은 창에서 대화를 덮은 칸은 닫힌다.

**터미널은 repo마다 탭 여럿이고, 탭을 열 때 셸을 고른다** (`docs/sdlc/terminal-tabs/` — terminal-spec FR-5 "repo당 하나"·FR-11 "설정 하나가
정한다"를 뒤집었다). 마이그레이션 없음. 칸 머리 첫 줄이 repo 이름 · 탭 줄(`터미널 탭`, 탭 이름 = 셸 이름 + 비어 있는 가장 작은 번호 — `pwsh 2`) ·
`새 터미널`(기본 셸) · `셸 고르기`(▾ 메뉴 — Windows는 PowerShell 7 · Windows PowerShell · 명령 프롬프트 · Git Bash 중 **있는 것만**, posix는
`$SHELL` 하나, WSL repo는 그 distro 하나) · 닫기이고, 둘째 줄이 지금 탭의 `대화에 붙이기` · `다시 시작`이다. 탭은 repo당 8개(`TERMINAL_TABS_PER_REPO`,
끝난 탭·띄우는 중인 탭도 센다)이고 도는 탭의 닫기는 두 번 누르기(`정말 닫기`)다. **탭 목록의 진실은 core다** — 평평한 `Map<tabId, Shell>`이고
렌더러가 쥐는 것은 repo마다 본 탭 하나(localStorage `one-desk.terminal.tab.<repoId>`)뿐이다. 보이는 탭 하나만 마운트하고(`TerminalTabView`,
`key={tabId}`) 탭을 바꾸면 스냅샷으로 다시 그린다. **렌더러가 넘기는 것은 셸의 키(`TerminalShellKey`)이고 경로가 아니다** — 키 → 셸은
`core/terminal/shell.ts`의 `resolveShellKey` 한 자리이고 메뉴(`discoverShells`)·만들기·다시 시작이 그것을 탄다. `default`는 설정 앱 탭의
`터미널 셸`(그대로 남았다 — `+`와 처음 열 때의 셸). push·쓰기·크기는 `repoId`가 아니라 `tabId`로 간다.

**사이드바를 아이콘 줄로 접는다.** 제목 줄 왼쪽 끝의 `사이드바 최소화`/`사이드바 복원`(App이 쥐고 `Sidebar`의 필수 prop
`collapsed`로 내린다, 이 장비의 localStorage `one-desk.sidebar.collapsed`). 접히면 인박스·리포트·설정 타일과 MCP 점이 남고
요금제 줄·등록 폼은 그리지 않는다. 타일의 글자는 화면에서만 숨겨 버튼 이름이 그대로라 e2e의 `{ name: '설정' }`이 산다.
**workspace가 둘 이상이면 이니셜 타일(`.ws-tiles`, `ul[aria-label="워크스페이스"]`)이 선다** (`docs/sdlc/ux-polish/` FR-7, 2026-10-20 —
"접히면 workspace 목록을 그리지 않는다"를 뒤집었다: 접는 목적은 폭이지 workspace를 못 바꾸게 하는 것이 아니다). 타일의 이름은
workspace 이름 그대로이고 펼친 목록과 동시에 서지 않아 같은 이름의 버튼이 둘 생기지 않는다. 하나뿐이면 타일이 없다.

**인박스를 시간순 · workspace별 · 상태별로 본다** (`docs/sdlc/inbox-views/`). 마이그레이션·IPC 없음 — 렌더러만. 목록 위 도구 줄이
보기 세 칸(`인박스 보기` 그룹)과 정렬 버튼(`정렬: 최신 먼저`/`정렬: 오래된 먼저` — 기준은 대표 턴의 `endedAt`, 오래된 먼저는 최신 먼저를
**정확히 뒤집은** 순서)이다. 기본은 시간순 · 최신 먼저로 예전 화면 그대로이고(`.inbox-list > li.inbox-item`), 시간순 카드의 소속이
`workspace · repo`로 넓어졌다. workspace별은 workspace → repo 두 단이고 묶음 순서는 정렬한 목록에서 첫 항목이 나온 순(`기타`는 workspace
안 맨 아래), 상태별은 답변 필요 → 실패 → 중단됨 → 실행 중 → 대기 중 → 완료·미확인 → 대기 중 취소됨 고정이다. 묶음 머리의 이름은 `<이름> 묶음`
(`회사 · api 묶음`)이고 접힘·보기·정렬은 이 장비의 localStorage에 남는다. 판정은 전부 `renderer/inboxView.ts`의 순수 함수다. **항목의 repo는
그 run의 workspace에 등록된 repo에서만 찾는다**(`repoOfItem`) — 인박스는 workspace를 넘는 목록이라 App이 `useInboxRepos`로 workspace마다
`repos.list`를 읽어 `InboxPanel`의 필수 prop `reposByWorkspace`로 내린다(인박스가 열려 있을 때만). 경로로 repo를 찾는 것은
`conversation.ts`의 `repoOfCwd` 한 함수이고 도크 구획·코드 칸이 같이 쓴다.

**도는 대화도 인박스에 온다** (`docs/sdlc/inbox-views/` spec §6, 2026-12-24 — 3b 설계 §4의 "인박스는 끝난 것만"을 사용자가 뒤집었다).
마이그레이션·IPC 채널 없음 — `runs.inbox()`의 목록이 늘 뿐이다. 턴이 돌거나(`running`) 기다리는(`pending`) 대화는 **뿌리의 확인 표시와
무관하게** 목록에 오고(끝낸 대화도 턴이 도는 동안에는 보인다 — 저장소의 `ongoingRootIds`), 카드는 `shared/inbox.ts`의 `inboxTurn`이
고른 턴이다: 도는 턴, 없으면 기다리는 턴, 없으면 대표 턴. 인박스 카테고리가 둘 늘었다 — `running`(`실행 중`) · `queued`(`대기 중`).
- **둘 다 배지에 세지 않고 열어도 확인되지 않는다.** 확인 표시는 새 턴을 **만들 때만** 지워지므로 도는 중에 찍으면 그 턴의 결과가
  인박스에 오지 않는다. 그래서 카드의 행동이 **`대화 열기` 하나**다(`InboxPanel`의 `shows` — `확인함`·`보관`·`관련 이슈 닫기`가 없다).
  `inboxCategory`가 끝나지 않은 턴을 `done`으로 떨어뜨리면 `확인함`이 서고 이 약속이 깨진다.
- **`INBOX_RULES`의 불변식 둘은 끝난 카테고리에만 걸린다**(`ONGOING_CATEGORIES`·`isOngoing`) — 도는 대화는 두 칸이 다 false여도
  목록에 영원히 남지 않는다: 턴이 끝나면 카테고리가 바뀐다.
- **순서는 core가 정한다**: 도는 것(최근에 시작한 것부터) → 기다리는 것(최근에 보낸 것부터) → 끝난 것. 화면의 `sortInbox`는 끝나지 않은
  것을 core가 준 순서 그대로 맨 위에 두고(끝난 시각이 없다고 0으로 치면 맨 아래로 간다), `오래된 먼저`가 그것을 정확히 뒤집는다.
- 카드 머리의 시각은 `… 시작`·`… 보냄`이다(`stampOf`). `모두 요약`은 도는 대화를 빼고 센다. 진행(지금 도는 도구)은 보이지 않는다 —
  턴의 시작과 끝에 core가 이미 내는 인박스 알림으로만 다시 읽는다.
- **인박스가 비었다고 가정하는 e2e는 도는 턴이 없을 때만 맞다** — `처리할 결과가 없습니다`와 `.inbox-item` 개수를 보는 시나리오는 턴이
  끝난 뒤에 인박스를 연다. 맡긴 이슈의 확인 대기도 남는다(아래 맡긴 이슈 절).

**WSL2 안의 repo를 WSL 안의 claude로 돌린다** (`docs/sdlc/wsl-support/`). **첫 실행에 마이그레이션 `0011`이 돈다** —
`repo.agent_env` 하나(기본 `host`, 백필 없음). repo 탭의 라디오 `claude 실행 환경`(`Windows` | `WSL`, Windows에서만 보인다)이
그 repo의 **모든 프로세스**(claude 실행 · 슬래시 커맨드 probe · CLI 상태 · `git ls-files` · 터미널 셸)를 `wsl.exe -d <distro>`로
그 distro 안에서 띄운다. **경로는 UNC(`\\wsl$\<distro>\…`)를 저장하고** distro·Linux 경로는 `shared/wslPath.ts`가 판다 —
`repo.path`를 읽는 자리(존재 검사·asset `file_path` 접두사·`run.cwd`·`repoOfCwd`·폴더 선택)가 전부 Windows 경로를 전제라 한 줄도
안 바뀐다(spec §0). 파일 읽기/쓰기·asset 스캔은 지금처럼 Windows가 UNC로 한다. **MCP 브리지는 Windows에 남는다** — WSL 안의
claude가 interop으로 **Electron 실행 파일을 직접** 자식으로 띄우고 stdio가 경계를 넘는다(`command`는 그 실행 파일의 Linux 경로,
인자는 브리지·`<runId>.bridge.json`의 **Windows 경로**, URL·토큰은 그 인자 파일, `ELECTRON_RUN_AS_NODE`는 서버 env의
`WSLENV: 'ELECTRON_RUN_AS_NODE'`가 넘긴다 — 아래 함정 절). spawn 직전의 변환은 `core/wsl/launch.ts`의
`wrapForEnv` 하나이고 `agentCommand`가 **실행 환경을 필수 인자**로 받는다(아래 함정 절). WSL claude 경로·WSL 글로벌 skill 경로는
설정의 **WSL 탭**에 있고(각자 저장 — 2026-10-14까지는 앱 탭이었다), WSL repo에서 OpenCode는 막는다. 구현은 실측 없이 나갔고(v0.24.0, spec §4-A) **v0.24.0·v0.25.0의
WSL run은 전부 시작조차 못 했다** — `wsl.exe -- …`가 인자를 `bash -c` 문자열로 넘겨 `wslpath`가 깨졌다(아래 함정 절). **첫 실측
(2026-10-12, Ubuntu-24.04 · claude 2.1.296 — spec §4-B)**이 그것을 `--exec`로 고치고(v0.25.1) 나머지를 확인했다: MCP 도구 호출,
`@` 멘션의 UNC 읽기, 코드 칸, WSL 터미널, 340 KB 셸 출력, 취소 2초 안에 손자와 Windows 쪽 브리지까지, 앱 종료 뒤 터미널 셸·브리지가 남지 않음(도는 run이 없을 때 — 도는 run은 backlog §3).
그 수정의 리뷰가 CRLF 런처(아래 함정 절)를, 반박 검토를 붙인 설계 워크플로가 기존 설계의 빈틈 셋을 찾아 **같은 v0.25.1에서 고쳤다
(spec §4-C, 사용자 결정 "셋 다 고친 뒤 릴리스")**: CLI 상태의 인증·probe를 run과 같은 로그인 셸 안에서 띄운다(`LOGIN_SHELL`), 터미널은
그룹이 아니라 **세션**째 끝낸다(`pkill -s` — 셸의 `cmd &`·`nohup`·`disown`까지), MCP 브리지는 `cmd.exe` 배치를 걷어내고 Electron을
interop으로 직접 띄운다(`WSLENV` — 사용자 폴더 이름의 한글·`&^%()`에서 깨지던 것). 같은 시나리오가 **선택 실행 e2e
`e2e/wsl-real.e2e.ts`**다(`ONE_DESK_REAL_WSL=1`, 배포판은
`ONE_DESK_REAL_WSL_DISTRO` 기본 `Ubuntu-24.04` — WSL 안의 claude가 로그인돼 있어야 하고 실제 모델을 네 번 부른다(2026-12-17부터 — 멈춘 프로세스가 다음 턴을 받는지까지 본다. **멈춘 뒤에도 WSL 안의 claude와 Windows 쪽 브리지는 남는 것이 맞다** — 내려가는 것은 그 턴이 띄운 것과, 앱을 껐을 때의 전부다). 관찰은
`ONE_DESK_REAL_WSL_OUT`(기본 `e2e/artifacts/wsl-real-<시각>`)에 로그·스크린샷과 함께 남는다. 데이터 폴더 이름은 일부러 적대적이고
(`홍 a&b^c%PATH%!(x)` — 드라이버의 `dataDirPrefix`), MCP 연결은 답 문구가 아니라 init 줄의 `mcp_servers`로 판정한다). 같은 작업에서 **repo 탭의 저장이 실행
환경·경로가 바뀌면 CLI 상태를 다시 판정한다**(`SettingsPanel`의 `saveRepo`) — 예전에는 workspace를 고를 때만 물어 WSL 줄이 1분 넘게
"확인 중"이었다.

**WSL repo는 등록 폼에서 한 번에 만든다 — WSL 설정은 WSL 탭에 모았다** (`docs/sdlc/wsl-repo-setup/`). 마이그레이션 없음. 다른 장비에서
써 본 사용자가 "등록한 뒤에야 설정에서 바꿀 수 있어 동선이 어색하다"고 wsl-support FR-5(등록 폼은 그대로)를 뒤집었다. 사이드바 등록 폼의
폴더 아이콘 옆 **`WSL` 글자 버튼**(이름 `WSL 폴더 고르기`)이 `app.pickDirectory({ start: 'wsl' })`로 **기본 배포판의 홈**에서 대화상자를
연다 — 렌더러는 뜻만 넘기고 시작 폴더는 core가 정한다(`core.wsl.folderStart` — `folderStartOf`, IPC 인자 판정은 `core/app/pickStart.ts`).
경로가 WSL 경로면(쳤든 골랐든) 체크 `WSL 안의 claude로 실행`이 **켜진 채** 서고 `agentEnv: 'wsl'`로 등록한다 — 판정은
`renderer/agentEnv.ts`의 `registerEnvOf`다. 사람이 끈 체크는 경로가 WSL인 동안 남고, WSL이 아니게 되거나 대화상자가 새 경로를 넣으면
잊는다. 사이드바의 WSL repo 카드는 `WSL` 표식을 단다. 설정의 **WSL 탭**(Windows에서만)은 배포판(`기본` 표식) · WSL 안의 claude(실행 탭
CLI 상태와 **같은 `AgentStatusRow`·같은 데이터** — 따로 묻지 않는다) · WSL claude 경로 · `WSL repo — <workspace>`(`repo 탭에서 열기`가 repo
탭의 그 실행 환경 라디오에 포커스) · WSL 글로벌 skill 경로이고, 맨 위의 `다시 확인`이 배포판 목록과 CLI 상태를 캐시째 다시 묻는다. **WSL
repo가 없으면 WSL claude를 미리 판정하지 않는다** — WSL VM을 깨운다(spec §5의 1). `WslDistros`에 `defaultDistro`가 늘었다(배포판이
여럿일 때만 `wsl --list --verbose`의 `*` 줄 — 머리 줄은 로캘을 타므로 읽지 않고, 그 이름이 `--quiet` 목록에 있을 때만 믿는다).

**UI/UX 분석이 꼽은 여덟 가지를 고쳤다** (`docs/sdlc/ux-polish/`, 2026-10-20 — 시안을 worktree에서 먼저 만들어 실제 캡처로 비교한 뒤
사용자가 "다 적용해줘"로 전부 들였다). 렌더러만, 마이그레이션·IPC 없음. ① 상세가 열려 있으면 도크가 하한(280px)에서 시작하던 규칙은 right-tabs가 없앴다(대화와 상세가 높이를
다투지 않는다). ② 코드 칸은 목록을 못 얻으면
왼쪽 이유만 남고, 리포트는 비면 **데이터가 있는 가장 가까운 preset을 개수와 함께 제안**한다(`이번 주 → 지난 7일 → 지난주 → 지난 30일`
순으로 `reports.build`를 더 부른다 — 기본 preset은 그대로다). ③ **화면이 전부 한국어다** — 패널 `이슈`·`메모`·`스킬 / 에이전트`, asset
구획 `스킬`·`에이전트`·`지시 파일`, 사이드바 `워크스페이스`, 이슈 상태 배지는 `renderer/issueStatus.ts`의 표(`열림`·`진행 중`·`완료`,
**`열림`은 배지를 그리지 않는다**). ④ 훑기 배너의 개수도 알약이고 버튼은 `훑기`다. ⑤ 입력 카드의 알약 다섯이 값만 보인다 — 빈 값의 이름이
종류를 말한다(`effort 기본값`·`variant 기본값`·`모델 기본값`, `ModelField`의 `compact`). ⑥ **제목 줄 가운데가 지금 보는 범위**(`회사 · api`,
인박스·리포트·설정)이고 `document.title`도 같다. ⑦ **접힌 사이드바에 workspace 이니셜 타일**이 선다(둘 이상일 때만, 아래 절). ⑧
**전역 단축키 여섯이 `renderer/shortcut.ts`의 `SHORTCUTS` 한 표다** — 새 대화 Ctrl+N · 새 이슈 Ctrl+I · 새 메모 Ctrl+M · 오른쪽 칸 토글
Ctrl+J(right-tabs — 처음엔 대화창 토글이었다) · 인박스 Ctrl+Shift+I · `?` 목록(`ShortcutHelp` popover, Esc 사다리의 맨 안쪽). App이 keydown을 받아 **받는 쪽에 일회성 prop으로
내린다**(패널의 `focusAdd`·`onFocusAddConsumed` → `AddForm`의 `focusRequested`) —
DOM을 짚지 않는다. 수정키 없는 `?`는 글을 받는 자리(`isEditableTarget`)에서 듣지 않는다. 따라온 것 둘: 설정의 저장 버튼은 그 절에
바뀐 것이 있을 때만 활성이고, CLI 상태의 `확인 중…`은 버튼이 아니라 `role="status"` 글자다(`다시 확인` 버튼은 잠긴 채 남는다).

**UI 검토의 HIGH 10건을 고쳤다** (2026-11-08, better-interface 검토). 마이그레이션 없음. 색과 모양의 규칙은 jsdom이 못 재므로 `renderer/tokenContrast.test.ts`가
`index.css`를 글자로 읽어 두 스킴에서 잰다(도구는 `renderer/cssTokens.testkit.ts`, `diffContrast.test`와 같이 쓴다). 조용히 깨지는 셋.
**입력 칸의 테두리는 `--border-control`이다** — 새 입력 칸에 `--border`를 쓰면 1.27:1이라 칸이 보이지 않는다. **`repos.create`는 없는 폴더를 거부한다** — 다만 WSL 경로는 보지 않는다(stat이
꺼진 VM을 깨운다, `update`는 경로를 바꿀 때 본다). 등록 뒤 폴더가 사라지면 manager가 ENOENT를 `작업 디렉토리가 없습니다`로 바꾼다(Node는 cwd가 없어도 실행 파일 이름을 단 ENOENT를 낸다).
**`aria-label`로 보이는 수를 가리지 말 것** — 이름을 e2e가 부분 일치로 잡으면 수를 이름에 넣어도 되고(`실행 슬롯, 실행 중 0/3`), 단위 테스트의
전체 일치를 지키려면 `aria-description`(인박스 묶음 머리, id 알약, 삭제 확인)이나 `aria-describedby`를 쓴다. 터미널에서 나가는 키는 `Ctrl+Shift+Tab`이다(`TerminalView`의 키 처리).

**레이아웃 검토의 HIGH 4건을 고쳤다** (2026-11-09, better-layout 검토). 마이그레이션·IPC 없음. 실측은 `e2e/ui-review.e2e.ts`의 "좁은 창의 레이아웃"이고,
넷 다 jsdom이 못 재는 것이라 단위 테스트가 없다(사이드바 규칙만 `App.test`). 조용히 깨지는 다섯.
**목록 줄의 접기는 목록 칸의 container query다**(`rows` — `.panel-body`, 패널 창은 `.panel-split-list`) — 그 규칙 앞의 `:is(.panel-body, .panel-split-list)`를
지우지 말 것. container query는 특이도를 더하지 않아, 없으면 파일 뒤쪽의 `.item-meta { display: flex }`·`.asset-desc`가 이겨 아무것도 접히지 않는다.
**제목 폭은 `.item-title` 한 자리다** — `button.item-title`에 `min-width: 0`을 다시 주면 더 구체적인 선택자라 제목 몫(40%, 최대 6em)이 사라진다(실제로 그랬다).
**`.item-meta`에 `min-width: 0`을 주지 말 것** — 표식이 칸보다 넓어져 왼쪽으로 넘쳐 이름을 덮는다(1100px 창의 스킬 줄에서 캡처로 찾았다).
**창 폭 900 CSS px 아래면 사이드바가 저절로 접힌다**(`useSidebarCollapse` — 좁은 동안 펼친 것은 기억하지 않는다) — 그래서 **확대한 뒤 사이드바의 workspace·repo를
누르는 e2e는 못 찾는다**(200% 기본 창이 727px). 앱 창의 최소 크기는 760×500이라 그보다 작게 `setContentSize`해도 줄지 않는다(`home.e2e`의 1100×520은 그 위다).
**상세 스크롤 칸의 `scroll-padding-block-end`(48px)는 바닥의 삭제 띠 몫이다** — 지우면 Tab으로 내려간 링크가 띠 밑에 통째로 숨는다.

**앱을 열면 홈이고, 홈은 입력칸 하나다 — 할 일을 적으면 어느 repo의 일인지 찾아 한 번에 맡긴다** (`docs/sdlc/home-dispatch/`, 2026-12-30). 마이그레이션 없음. `docs/sdlc/home/`의
"오늘 할 일"(할 일 목록 · 돌고 있는 것 · 타임라인 · 카드 · 홈 배지)과 바닥의 홈 도크를 **걷었다** — 사용자가 카드 많은 시안을 물리고 "보자마자 피곤함이 없어야 해"로 정했다.
홈 화면에 무엇을 더하기 전에 `docs/sdlc/home-dispatch/mock/`의 여섯 장을 본다.
- **길이 둘이다.** 맡길 곳을 고르지 않고 보내면 홈 대화(아래 홈 대화 절)의 agent가 MCP `propose_task`로 할 일마다 한 줄(제목 + repo)을 제안하고, 줄들 아래의 단추 하나(`맡기기` · `3개 맡기기` ·
  `켜고 3개 맡기기`)가 이슈를 만들어 맡긴다. `알아서 고르기`에서 repo를 미리 고르면 **AI를 거치지 않고** 그 자리에서 맡긴다(`delegations.handNew`). 둘 다 `core/tasks/hand.ts`의 `hand` 하나를 탄다.
  순서가 곧 규칙이다: 맡길 수 있는지 먼저 묻고(git을 기다린다) → 한 트랜잭션에서 이슈를 **다시 읽고** 이슈 · 자동 실행 · 맡김 · 제안을 쓴다 → 알린다. 다시 읽지 않으면 기다리는 사이 사람이 쓴 본문을 agent의 글이 덮는다. 맨 저장소를 쓴다(agent-proposals의 받기와 같은 규칙).
- **줄의 판정은 순수 함수 `renderer/home/taskRows.ts` 하나다**(`taskRow` · `handLabel` · `pickRows` · `hidesAnswer`). `confident: false`면 첫 후보를 고른 것으로 치지 않는다 — 사람이 `repo 고르기`를 눌러야 단추가 센다.
  agent가 근거 없이 고른 repo에서 일이 저절로 돌지 않게 하려는 것이다. 맡길 수 없는 까닭은 값만 봐도 아는 것(`targets().repos[].reason`)과 고른 repo만 git에 묻는 것(`repoReason`) 둘이다. repo 알림이 오면 다시 묻되 옛 까닭을 먼저 지우지 않는다(`useDispatchTargets`) — 지우면 그 사이 맡길 수 없는 줄을 단추가 센다.
- **agent가 repo를 아는 것은 첫 턴에 싣는 목록 덕분이다** (`core/context/roster.ts` — repo마다 id · 설명(비면 README 첫머리) · 최근 이슈 다섯, 12,000자). 없이 `list_*`를 부르게 하면 첫 제안이 늦다. 이어지는 턴에는
  싣지 않고 연동 테스트에도 싣지 않는다. 이슈 제목 · README는 신뢰할 수 없는 글이라 `esc`를 거친다(`@` 중화 포함). WSL repo의 README는 읽지 않고(VM을 깨운다), 심링크도 읽지 않으며, 300ms에 포기한다.
- **`propose_task`는 제안 저장소에만 쓴다** — 홈 범위의 "읽기만"에 난 하나뿐인 예외다. 한 대화에 기다리는 것은 열까지다. payload는 `{ task: … }`로 한 겹 싸서 저장한다(예전 버전이 이슈화 제안으로 읽지 않게).
  이슈화 배너(`bannerOf`)와 저장소의 부분 유니크 인덱스는 종류(`kind`)로 갈린다 — 종류를 보지 않는 읽기를 새로 만들지 말 것.
- **제안에 다 답한 홈 대화는 확인한 것으로 친다** (`core/tasks/settle.ts`) — 마지막 턴이 제안을 낸 턴일 때만이고, 받기 · 그만두기 · **턴의 끝**이 같은 함수를 부른다. 제안은 턴이 끝나기 전에 오므로 하나만 두면
  도는 중에 다 맡긴 대화가 인박스에 남는다.
- **홈 대화의 모델은 설정 앱 탭의 `홈 대화 모델`이다**(`home.agent` · `home.model` · `home.effort`, 비면 자동 모델, 그것도 없으면 CLI 기본). 입력칸에는 모델도 권한도 없다. 대화를 만든 CLI와 설정의 CLI가 다르면 그 대화의 마지막 조건으로 잇는다.
- **준비 화면은 앞의 셋(워크스페이스 · 폴더 · CLI)만이고, CLI는 못 쓰는 것이 확실할 때만 막는다** (`renderer/home/setup.ts` — 실행 파일이 하나도 없거나 전부 로그아웃). 인증 확인 불가 · 모델 이름 모름 · 판정 전은
  `pending`이고 입력칸이 선다. 되돌리면 앱을 켤 때마다 준비 화면이 1~2초 섰다 사라지고, `auth status`가 시간을 넘긴 날에는 입력칸이 아예 없다. CLI는 **홈의 id로** 묻는다(`useCliReadiness(homeId)`) — 첫 워크스페이스로 물으면 그 예외 경로나 WSL이 홈을 막거나 연다. 지난 홈 대화가 있으면 CLI가 막혀도 세우지 않는다.
- **App이 홈에 주는 일회성 지시는 `homeRequest` 하나다**(`{ kind: 'new' }` | `{ kind: 'open', conversationId }`). 도크의 `focusConversationId`와 나누지 않으면 홈이 준비 화면인 동안 남은 지시가 workspace 도크로 샌다. 사이드바의
  `홈` · `Ctrl+Shift+H` · 홈에서의 `Ctrl+N`은 늘 빈 첫 화면이다. 리포트의 `agent에게 다듬기`와 홈 대화의 `다시 실행`은 `draftAtHome`(초안 스토어의 `append` — 쓰던 글 뒤에 붙인다)이다.
- **홈의 대화 목록은 사이드바에만 선다** — 접힌 사이드바에는 없고 대화 칸으로 돌아오지도 않는다(workspace 화면과 다르다). 줄에 `제안 N`이 붙는다. 대화를 고르는 state는 `useConversationDesk` 훅이고 도크와 홈이 같이 쓴다.
- **포커스는 첫 화면과 보낸 직후에만 준다**(`HomeScreen`의 `wantFocus`) — 매 렌더 보는 effect다. 보내면 입력칸이 새 대화의 것으로 갈아끼워지므로, 목록이 온 뒤에 주지 않으면 이어 치던 글자가 사라진다.
- **워크스페이스를 넘는 읽기는 `core.home`의 `running()` · `setup()` 둘이고 MCP `deps`에 넘기지 않는다** (`index.test`가 소스를 읽어 지킨다). `running()`은 에이전트 현황 패널이 쓴다(지금 도는 도구는 core 메모리의 스냅샷 `core/home/live.ts`).
- 가짜 MCP CLI의 `ONE_DESK_FAKE_MCP_CALL`은 배열도 받는다 — 항목의 `when`은 지시문의 부분 문자열이고 후보는 repo 이름으로 적는다. **지시문에는 repo 목록(이슈 제목까지)이 들어 있으므로 `when`은 이슈 제목과 겹치지 않아야 한다.**
  `e2e/home-dispatch.e2e.ts`가 제안 → 맡기기 → worktree → 인박스를 진짜 git으로 보고, `e2e/home-dispatch-real.e2e.ts`(`ONE_DESK_REAL_CLI=1` · `ONE_DESK_REAL_AGENT_PATH`)가 진짜 claude로 고르는 정확도와 시간을 잰다.

**agent가 대화를 이슈로 제안하고 사람은 한 번 누른다** (`docs/sdlc/agent-proposals/` 첫째 사이클, 2026-10-27). **첫 실행에 마이그레이션
`0012`가 돈다** — `proposal` 테이블 하나(종류 · JSON payload · 상태 `pending`/`accepted`/`declined`, 백필 없음). 이슈 없는
대화의 턴에 안내(`PROPOSE_ISSUE_GUIDE`, `core/proposals/guide.ts`)가 붙고, agent가 MCP `propose_issue`로 제안하면 대화 칸의 대화록과
입력부 사이에 `이 대화를 이슈로 만들까요?`(새 이슈 — 제목만 고친다) 또는 `기존 이슈 「…」에 붙일까요?`가 선다. 버튼은 `이슈로 만들기` ·
`기존 이슈에 붙이기` · `이슈로 만들지 않기`(영구 — 그 대화에는 안내도 도구도 다시 서지 않는다).
- **읽기 전용의 뜻이 "앱 데이터(이슈·메모·대화)와 파일을 바꾸는 도구가 없다"로 바뀌었다** (spec FR-13). `propose_issue`는 `tools.ts`의
  `read_only` 조기 반환 **앞에** 있고 제안 저장소에만 쓴다 — 받기는 사람이 누른 버튼이라 IPC(`proposals.accept`)로만 간다. MCP에 받는
  도구를 만들지 말 것. 뒤로 옮기면 `tools.test`의 "읽기 전용에도 propose_issue가 있다"가 빨개진다.
- **토큰이 대화를 안다** — `RunContext.rootRunId`(필수). 제안은 턴이 아니라 뿌리에 붙는다.
- **안내의 판정은 `shouldProposeIssue` 한 자리**(MCP · 할당 · 기다리는 제안 · 거절)이고 `assemblePrompt`의 `proposeIssue`는 필수다.
  새 대화는 자동 할당(`soleIssueOf`) **뒤의** 이슈를 본다. **OpenCode에도 모든 권한에서 붙는다** — 1.18.30의 읽기 전용·편집 허용에서는
  `"*": "deny"`가 MCP 도구를 모델에게서 지워(plan 0단계 실측) 그 두 권한의 OpenCode는 `list_issues`조차 못 썼다. 2026-10-27 사용자 결정
  "one-desk MCP만 허용"으로 권한 설정이 one-desk 서버의 키를 연다(아래 OpenCode 권한 항목, spec §8의 6).
- **받기는 core의 한 트랜잭션이다** (`core/proposals/service.ts`) — 이슈 만들기/고르기 → 뿌리에 할당 → `accepted`. 저장소마다 제
  `db.transaction`을 쓰지만 better-sqlite3가 안쪽을 savepoint로 바꿔 바깥 하나가 전부 되돌린다(실측). **서비스에는 감싸지 않은 저장소를
  넘긴다** — 감싼 것이면 되돌린 쓰기를 알린다. 알림(`issue`·`proposal` 바뀜, 뿌리 `RUN_UPDATE`, `emitInbox`)은 `core.proposals.accept`가
  끝난 뒤 한 번 낸다. MCP 쪽 저장은 `notifyingProposals`가 알린다(감싼 것을 MCP `deps`가 받는다 — 맨 것을 넘기면 `index.test`가 빨개진다).
- **대화당 기다리는 이슈화 제안은 하나** — 부분 유니크 인덱스 `(root_run_id) WHERE status = 'pending' AND kind = 'conversation-issue'`. **기다리는
  동안 다시 부르면 도구 오류이고 첫 제안이 남는다**(2026-10-27 사용자 결정 "첫 제안 유지", spec FR-4·§8의 4) — 갈아끼우던 동안 앞 턴 뒤에
  예약된 턴(안내를 받은 채 조립된다)이 사람이 고치던 배너를 바꿨다. 판정은 저장소의 `createIssueProposal` 한 자리다(트랜잭션 안에서 기다리는
  행을 본다). drizzle이 `WHERE`를 빼먹으면 받거나 거절한 행 하나가 다음 제안을 막는다 — 스키마를 고치면 생성된 SQL을 읽는다.
- **도크가 기다리는 제안을 쥔다**(`useProposals` — 바뀜 알림 `proposal`에 다시 읽는다)**.** `ConversationPanel`의 `proposal`·
  `onAcceptProposal`·`onDeclineProposal`은 필수이고 App을 거치지 않는다. 가짜 클라이언트에 `proposals`가 있어야 도크를 그리는 테스트가
  제대로 돈다(`Dock.test`·`App.test`). 배너는 그 대화를 열었을 때만 보인다(목록·홈·인박스 표시 없음 — spec §6 우려 4).
- 가짜 MCP CLI(`fake-claude-mcp.mjs`)는 `ONE_DESK_FAKE_MCP_CALL`(JSON `{ name, arguments }`, `existing: 'first'`면 `list_issues`의 첫 열린
  이슈를 `existingIssueId`로)로 부를 도구를 받고 `ONE_DESK_PROMPT_CAPTURE`를 남긴다. **없으면 예전 `create_issue` 그대로다** — `mcp.e2e`가
  기댄다. `e2e/proposal.e2e.ts`가 세 시나리오를 실제 앱으로 본다(셀렉터는 `{ name: '이슈로 만들기', exact: true }` — 인박스 실패 항목의
  버튼과 이름이 같지만 한 화면에 서지 않는다). 다크 캡처는 `emulateMedia` 뒤에 버튼의 transition(.12s)을 기다려야 한다 — 바로 찍으면
  버튼이 흰 채로 찍힌다.

**repo마다 Excalidraw로 그림을 그린다** (`docs/sdlc/drawings/`, 2026-11-02 — `docs/ideas.md`의 "무한 캔버스"를 꺼내 썼다). **첫 실행에
마이그레이션 `0014`가 돈다** (정기 실행의 `0013`과 같이 병합하며 번호를 옮겼다) — `drawing` 테이블 하나(repo · workspace cascade, 장면은 JSON text, 백필 없음). 오른쪽 칸의 탭 `그림판`이
코드 칸을 셋째 종류(`PaneKind` `'drawing'`)로 바꾼다 — 그 대화 repo의 그림을 `그림 고르기` 메뉴로 고르고 `새 그림`(이름 `그림 N`)·`그림 이름
바꾸기`·`그림 삭제`(두 번)·`그림 새 창으로 열기`. 별도 창은 **그림 하나 = 창 하나**(`#drawing/<id>`, `shared/drawingWindow.ts` — 패널 창의
`PanelKind`에 끼우지 않았다)이고 이름 바꾸기 · 지우기는 칸에만 있다. **저장은 자동이고(600ms) 칸과 창이 같은 그림을 같이 고칠 수 있다** —
낙관적 잠금(`saveScene`) 충돌이나 바뀜 알림(`drawing`)이 오면 Excalidraw의 `reconcileElements`로 요소 단위로 합친다. 규칙은
`renderer/drawing/sync.ts`의 순수 함수다. 사용자가 정한 것: 저장은 **앱 DB**(repo 파일이 아니다 — agent는 그림을 못 본다, MCP `deps`에도
없다), 이미지 · 내보내기 · 라이브러리 · 끼워 넣기 없음, **repo를 지우면 그 그림도 지워진다**(이슈 · 메모와 다르다 — 사이드바의 삭제 확인 글이
`그림 N개도 지워집니다 · 정말 삭제?`다, `정말 삭제?`를 품는다). `@excalidraw/excalidraw` 0.18.1(MIT, devDependencies, 정확한 판)이고 mermaid
밑의 2주가 안 된 판 둘을 `pnpm.overrides`로 묶었다. 앱 시작 청크는 19 KB만 늘었다 — Excalidraw는 칸을 처음 열 때 불린다(아래 함정 절).
`e2e/drawing.e2e.ts`가 진짜 Excalidraw로 저장 · 창 사이 합치기 · 묘비 · 창 닫기 흘려보내기 · 끌어 놓기 막기 · 한글 글꼴 · CSP · 재기동 ·
repo 삭제를 본다(요소는 main에서 DB를 읽어 센다).
**사이드바 하단 줄이 에이전트 현황이다** (`docs/sdlc/agent-status/`, 2026-11-02 · 하단 줄 개정 2026-11-03). 마이그레이션 없음. MCP 줄이
버튼(이름 `에이전트 현황` — 바뀌는 글자를 이름에 넣지 않는다, 부분 일치 셀렉터 `상태`·`설정`·`agent`·`실행 슬롯`과 부딪힌다)이고 글자는
**쓸 수 있는 agent와 MCP만**이다: `● Claude Code  ● OpenCode        ● MCP`(한 줄, MCP는 오른쪽 끝, 좁으면 agent 이름이 말줄임). 포트·실행 수·
대기는 풍선과 패널에만 있다(사용자 결정 — 글자에 `대기 N`을 쓰지 않는 것은 `queue.e2e`의 `getByText('대기 1')` 때문이기도 하다). agent 칩은
App의 `useAgentAvailability`가 고른 workspace(없으면 첫 workspace)로 부른 **`checkAgents`(빠른 칸)만**이고 Sidebar의 필수 prop `agents`로 내린다 —
**`probeAgents`를 하단 줄에 걸지 말 것**(늘 떠 있는 줄이라 workspace를 고를 때마다 claude init probe가 돌고, 홈 준비 단계가 겪은 가짜 CLI 캡처
파일 덮기와 같은 경합이 생긴다). 다시 묻는 때는 대상 변경·그 workspace의 `workspace`·`repo` 바뀜 알림·설정 화면에서 나올 때다(앱 탭 CLI 기본
경로는 알림이 없다). 판정 전이면 칩이 없고 하나도 없으면 `agent 없음`이다. 누르면 App이 그리는 popover `AgentActivityPanel`이 뜬다: 지금 동작(홈
요약의 `running`) · 에이전트 설치(설정 실행 탭과 같은 `useCliReadiness`·`AgentStatusRow`) · 실행 환경(workspace 기본값) · 설정 파일. **설정 파일은
(종류, repo id)로만 연다** — `core/app/configFiles.ts`가 종류·repoId 모양을 검증해 경로를 정하고 없는 파일은 던지며, electron은 `shell.openPath`만
한다(`reveal`과 같은 원칙). 파일 확인은 비동기 stat이다(`\\wsl$` UNC). Sidebar의 `queue`·`agents`·`activityOpen`·`onToggleActivity`는 필수다.

**지시를 등록해 두면 정해진 주기마다 agent가 저절로 돈다 — 정기 실행** (`docs/sdlc/scheduled-runs/`, 2026-11-02). **첫 실행에 마이그레이션
`0013`이 돈다** — 테이블 둘(`schedule` · `schedule_fire`, 백필 없음). 사이드바의 리포트 아래 `정기 실행`이 workspace를 넘는 목록(workspace로
묶음)과 편집 칸·실행 기록을 보인다. 등록은 실행 패널이 받는 것(workspace · repo · agent · 모델 · effort · 권한 · 지시 · 맥락)에 주기(프리셋
`평일`·`매일`·`매주`·`N시간마다` + 5필드 cron, 등록마다 IANA 시간대)와 대화 방식(`매번 새 대화` / `한 대화를 이어 감`)을 더한 것이다.
**앱이 떠 있을 때만 돈다** — 데몬·트레이는 없고(전체 설계 §14의 데몬은 하지 않았다), 꺼져 있던 동안 놓친 회차는 **몇 개든 켤 때 한 번**이다.
- **시각 계산은 `core/schedules/clock.ts` 한 자리이고 croner(10.0.1)를 import하는 유일한 파일이다** — 렌더러는 IPC `schedules.preview`로
  묻는다(판정이 두 곳이면 화면이 받는 cron과 core가 받는 cron이 갈린다). 최소 간격 10분, 5필드만(croner는 초 필드·`@daily`도 받는다).
- **판정은 `anchor_at` 하나다** — "이 시각까지의 회차는 처리했다". `dueOf`가 `anchor < s ≤ now`인 가장 늦은 회차 하나를 주고, 처리하면
  anchor가 그 회차가 된다. 앱을 켠 순간·절전에서 깬 뒤(main의 `powerMonitor` `resume` → `core.schedules.wake`)·30초 타이머가 같은 함수다.
  만들 때·켤 때·주기나 시간대를 고칠 때 anchor가 그 순간이 된다(고치기 전 주기의 지난 회차가 돌지 않게). **anchor는 `start`를 부르기 전에
  쓴다** — 많아야 한 번(`scheduler.test`의 "start가 던져도 같은 회차를 다시 돌리지 않는다").
- **스케줄러는 `runs.reapStale()` 뒤에 시작하고 `shutdown()`이 맨 먼저 멈춘다** — 앞이면 지난 실행의 running 행 때문에 "앞 실행이 돌고
  있다"로 건너뛴다. 사람의 실행과 **같은 `execution.start`/`resume`**을 탄다(큐 상한·권한·MCP 경계 그대로). 렌더러가 넘기지 못하는 내부
  인자(`InternalRunOptions` — `title`·`fromSchedule`)가 둘째 인자로 붙고 IPC 핸들러는 첫 인자만 넘긴다. **정기 실행 턴에는 이슈화 안내가
  붙지 않는다**(`shouldProposeIssue`의 필수 `fromSchedule`).
- 겹치면 건너뛴다(앞 실행이 pending·running이거나, 이어 감의 대화에 사람이 보낸 턴이 돈다), 이어 감의 대화가 답변을 기다리면 건너뛴다,
  지워진 맥락은 빼고 수를 기록한다(`execution.start`는 없는 항목을 받으면 던진다), 턴은 60분이 지나면 끝난다, **연속 3번 실패하면 끈다**,
  repo를 지우면(`repo_id`는 set null) 끈다. 저장소의 `update`(정의)와 스케줄러의 쓰기(`markHandled`·`setFailures`·…)는 **서로의 컬럼을
  쓰지 않는다**.
- **workspace를 넘는 목록이라 MCP `deps`에 넘기지 않는다**(`reports`·`home`과 같은 규칙, `index.test`가 소스를 읽어 지킨다).
- 전체 허용은 **올릴 때만** 경고 + 두 번 누르기(`raisesToFull`), 이어 감에서 agent·repo를 바꾸면 이어 가던 대화가 끊긴다고 말한다
  (`conversationBreaks` — core의 `update`가 `conversation_id`를 지운다). 편집 칸(`ScheduleForm`)은 state 없이 그리기만 하고 초안은
  `SchedulePanel`이 쥔다. `Sidebar`의 필수 prop `onSelectSchedules`, 기록의 `대화 열기`는 App의 `openReportConversation`(리포트와 같은 길).
- `e2e/schedule.e2e.ts`는 `ONE_DESK_SCHEDULE_TICK_MS`(main이 `scheduleTickMsFromEnv`로 읽는다)로 간격을 한 시간으로 늘려 **부팅 tick만**
  돌게 하고, main의 SQL로 anchor를 이틀 전으로 돌린 뒤 `relaunch()`해 "놓쳐서 실행" 한 줄을 본다.

**홈에서 모든 workspace를 넘어 읽는 대화 — 홈 대화** (`docs/sdlc/home-conversation/`, 2026-11-03). **첫 실행에 마이그레이션
`0015`가 돈다** — `workspace.kind`(`'normal' | 'home'`, 기본 `normal`, 백필 없음). 홈의 입력칸에서 보낸 대화의 agent는 홈을 뺀 **모든 workspace를 읽기만** 한다 — 전체 설계 §8의 "토큰의
workspace만"을 이 대화 하나에 한해 사용자가 뒤집었다(§8에 한 줄). 화면은 위 홈 절이다 — 접히는 홈 도크와 리포트 바닥의 도크는 2026-12-30에 걷었다.
- **홈 대화는 숨은 workspace 한 행에 산다.** core가 부팅 때 없으면 만든다(`ensureHome`, 이름 `홈`, 권한 기본 읽기 전용). **저장소의 `list()`는
  `normal`만 준다** — 사이드바·리포트·asset 부팅 스캔·`panelScope`·정기 실행 화면이 손대지 않고 홈을 안 본다. 홈이 필요한 자리는
  `home()`을 부른다(돌고 있는 것). 렌더러는 IPC `workspaces.home()`의 `{ workspace, cwd }`로 알고 **id로** 가른다.
- **홈 행에 손대는 길은 `core/homeGuard.ts`가 막는다** — `workspaces.rename`·`remove`·`updateDefaults`·`updatePaths`, `repos.create`·
  `issues.create`·`memos.create`·`assets.createAuthored`가 홈 id면 `홈 workspace는 바꿀 수 없습니다`. 저장소를 만드는 자리에서 한 번 감싸
  IPC와 MCP `deps`가 같이 받는다(바뀜 알림과 같은 규칙). **workspace id를 받는 쓰기를 새로 만들면 가드에 더한다.** 정기 실행 입력 검증은
  workspace 표를 직접 읽으므로 `kind = 'normal'`을 같이 본다. run이 끝난 뒤의 asset 재스캔은 홈 id면 돌지 않는다(글로벌 루트를 홈 아래에 쌓는다).
- **홈 run은 읽기 전용 + `<dataDir>/home-conversation/` 빈 폴더로만 뜬다** — 실행 서비스의 필수 옵션 `home`이 `launch` 맨 앞에서(run 행을
  만들기 전) 다르면 던진다. 조용히 낮추지 않는다. CLI 경로는 workspace 예외 없이 앱 기본 경로다(`workspaceOf`가 홈에서 null). 홈 턴에는
  이슈화 안내가 붙지 않는다(`shouldProposeIssue`의 필수 `home`).
- **MCP 범위는 `prepare`가 정한다** (`core/mcp/host.ts`의 `McpScope`) — run의 workspace가 `deps.workspaces.home()`이면 `all`이다. **`RunContext`에
  범위를 넣지 말 것** — 호출자가 범위를 넘길 길이 생긴다. `all` 토큰은 `core/mcp/allTools.ts`의 `buildAllServer`로 가고, 도구는 **읽기 여덟**
  (`list_workspaces`·`list_repos`·`list_issues`·`list_memos`·`list_conversations`·`get_issue`·`get_memo`·`get_conversation`)과 `propose_task`(제안 저장소에만 쓴다 — 위 홈 절)뿐이다 — 이슈 · 메모 쓰기도
  `propose_issue`도 등록하는 자리가 없다(권한과 별개인 두 번째 겹). 항목마다 `workspaceId`·`workspaceName`이 붙고 `list_conversations`는
  `closed`를 받는다. 홈 대화는 홈 대화를 읽지 않는다(없는 id와 같은 말). **workspace 범위 서버는 한 글자도 바뀌지 않았다** — `tools.test`의
  `tools/list` 스냅샷(`core/mcp/__snapshots__/`)이 지킨다. 설명을 고치면 스냅샷이 빨개지는 것이 맞다(`-u`로 갱신하기 전에 의도인지 본다).
- 인박스·"지금 돌고 있는 것"에서 홈 대화는 `홈`이고(`InboxPanel`의 필수 `homeWorkspaceId`, workspace별 보기에서 `홈 묶음`은 맨 아래), `대화 열기`·`다시 실행`은 workspace 화면이 아니라
  **홈으로** 간다 — App의 `goToRun`·`openReportConversation` 두 자리가 가른다. 홈 대화의 목록 줄에는 repo 이름이 없다(`repoNames` — 없으면 내부 폴더 이름 `home-conversation`이 보였다).
- App을 그리는 테스트의 가짜 클라이언트에 `workspaces.home`이 있어야 한다(App이 마운트하며 부른다). 가짜 MCP CLI는 `ONE_DESK_FAKE_MCP_CAPTURE`가
  있으면 `{ cwd, argv, result }`를 남긴다 — `e2e/home-conversation.e2e.ts`가 실제 프로세스의 cwd·권한 인자와 두 workspace의 대화를 본다.

**OpenCode 2.x CLI를 지원한다** (`docs/sdlc/opencode-v2/`, 2026-11-19). 마이그레이션·IPC 채널 없음. `conversation-fixes` FR-17의 "2.x는
막는다"를 뒤집었다 — 막은 이유("권한을 강제할 길이 없다")가 실측에서 틀렸다. 지원 범위는 **1.x(1.4.0 이상)와 2.x(2.0.18 이상)** 이고
3.x와 2.0.17 이하는 preflight가 막는다(**1.x의 최소는 지금 1.18.30이다** — 아래 agent-sessions 절). agent 종류는 `opencode` 하나 그대로이고 어댑터 안에 **방언**(`OpencodeDialect` — `v1`·`v2`)이
생겼다: preflight가 버전으로 정해 결과에 싣고, 실행 서비스가 MCP 준비·manager·세션의 명령(`opencodeAcpCommand`)에 **필수 값**으로 넘긴다.
- **2.x의 권한은 `OPENCODE_CONFIG_CONTENT`의 규칙 목록이다**(`opencodeV2Rules` — 순서가 뜻이고 뒤가 이긴다). 2.x 바이너리에는
  `OPENCODE_PERMISSION`이라는 글자가 없다. 같은 목록을 **최상위와 `agents.build` 두 자리**에 넣고 세션은 늘 `mode=build`다(아래 함정 절).
- **실행 직전 확인이 긍정 확인이 됐다 — 1.x도.** "ask가 없다"가 아니라 "보낸 권한이 해결된 설정에 그대로 있다"를 본다
  (`opencode.verify.ts`). 버전을 못 읽어 2.x가 1.x 방식으로 뜨려 하면 여기서 막힌다.
- **`debug agents --standalone`을 모르는 2.x(2.0.18 — 데스크톱 번들의 CLI)는 전체 허용만 돈다.** 그 바이너리에는 "이 run의 환경으로
  해결된 권한"을 묻는 길이 없다. 읽기 전용·편집 허용은 실행 전에 실패하고, 설정 화면의 CLI 상태가 미리 말한다(`AgentProbe.note`).
- 프로세스는 두 방언 모두 `opencode acp` 하나다(agent-sessions) — 모델·variant·agent는 인자가 아니라 프로토콜로 간다. MCP 설정 파일은
  `mcp.servers.<이름>`에 **`codemode: false`** 다.
- 읽는 쪽은 ACP 번역기(`core/runner/acp/translate.ts`) 하나이고 세부는 `opencode.detail`이 만든다. 픽스처는 진짜 1.18.30·2.0.18·2.3.2가
  `acp`로 낸 줄이다(`core/runner/fixtures/opencode-acp/`). `run`의 원본 출력은 `docs/sdlc/opencode-v2/probes/`에 남아 있다.
- `e2e/opencode-v2.e2e.ts`와 `core/index.test.ts`의 "opencode 2.x"가 가짜 CLI의 2.x 모드로, `ONE_DESK_REAL_CLI=1 pnpm test realOpencode`가
  진짜 CLI로 본다(`ONE_DESK_REAL_OPENCODE_PATH`로 바이너리를 고른다).

**agent 프로세스가 대화 동안 떠 있다** (`docs/sdlc/agent-sessions/`, 2026-12-17 — Orca가 하는 방식). 마이그레이션 없음. 턴마다 CLI를
띄워 프롬프트를 stdin에 쓰고 닫던 것을 **대화(뿌리 run id)마다 프로세스 하나**로 바꿨다 — claude는 `--input-format stream-json`(stdin에
사용자 메시지를 한 줄씩), OpenCode는 `opencode acp`(줄 단위 JSON-RPC, `core/runner/acp/`)다. 턴(run 행)·대기열·권한 세 단계·화면은
그대로이고 **옛 길(`buildCommand`·opencode `run`)은 남기지 않았다**(spec NFR-1). 아래 절들에서 `opencode run`·`--thinking`·
`--agent build`·`buildCommand`·"run의 프로세스"를 말하는 옛 문장은 이 절과 함정 절의 고친 항목이 이긴다.
- **턴의 끝은 프로세스 종료가 아니라 CLI의 말이다** — claude는 `result` 줄(백그라운드 작업이 남았으면 그 뒤의 `result`까지 —
  `background-wait` 그대로), opencode는 `session/prompt`의 응답이다. `run.exit_code`는 턴이 끝날 때 프로세스가 살아 있으면 null이다.
- **프로세스는 턴이 끝나도 남아 같은 대화의 다음 턴이 다시 쓴다**(`core/runner/session/pool.ts`). 내리는 때: 놀기 시작한 지 유지 시간이
  지남(설정 앱 탭의 절 `agent 프로세스` — `유지 시간(분)`, `app_setting`의 `agents.session.idleMinutes`, 기본 10 · 0~120 · **0이면 턴이
  끝날 때마다**) · 노는 것이 넷을 넘음(오래 논 것부터) · 서명이 다른 턴이 옴 · 대화 끝내기 · workspace 삭제 · repo 삭제나 경로·실행 환경
  변경 · 정기 실행이 낸 턴의 끝. 앱 종료는 도는 것·노는 것 전부를 동기로 트리째 끝낸다.
- **서명이 다르면 내리고 새로 띄워 세션을 잇는다**(claude `--resume`, opencode `session/load`). 서명은 실행 파일·실행 환경·cwd·권한·MCP
  범위이고, claude는 모델·effort까지(띄울 때의 인자다), opencode는 방언과 설정 지문까지다(모델·variant는 턴마다
  `session/set_config_option`으로 맞춘다).
- **멈추기는 먼저 말로 한다** — claude `interrupt` 제어 요청, opencode `session/cancel`. 5초 안에 턴이 끝나면 프로세스는 남고, 안 끝나면
  트리 종료다. 화면의 멈추는 자리 셋과 취소가 뿌리에 찍는 규칙은 그대로다.
- **OpenCode에서 달라진 것**: 1.x의 최소 버전이 1.4.0 → **1.18.30**(그 아래의 `acp`는 본 적이 없다) · 2.x 전체 허용에서 `subagent`·
  `question` 도구가 빠진다(2.x의 하위 에이전트는 부모 턴이 끝난 뒤에 답해 둘 자리가 없다 — spec FR-7a, 사용자 승인) · `/`로 시작하는
  지시는 커맨드가 아니라 글자로 간다 · 전체 허용에 붙이던 자동 승인 플래그가 없다(전부 allow라 물을 것이 없고, 그래도 온 권한 물음은
  거부하고 공지를 남긴다) · 실행 직전 확인(`verifyRunnable`)은 턴마다가 아니라 **프로세스를 띄울 때**다 · 생각·하위 에이전트의 시간은
  CLI가 아니라 우리 시계로 잰다.
- **MCP 토큰은 run이 아니라 프로세스의 것이고, 턴이 도는 동안에만 받는다**(spec FR-16) — 노는 프로세스의 토큰은 401이다.
- 에이전트 현황 패널에 `떠 있는 프로세스 N`(0이면 줄이 없다, `app.info()`의 `liveAgentProcesses`). **노는 프로세스는 메모리(claude 약
  240 MB, opencode 450~570 MB — 실측)와 작업 디렉토리를 쥔다** — Windows에서는 그동안 탐색기에서 그 repo 폴더의 이름을 바꾸거나 지울 수
  없다(대화를 끝내거나 유지 시간을 줄이면 풀린다).
- `e2e/session.e2e.ts`가 가짜 CLI가 답에 적는 pid(`ONE_DESK_FAKE_PID=1`)로 본다 — 같은 대화는 같은 pid, 멈춘 뒤에도 같은 pid, 권한을
  바꾸면 다른 pid, 유지 시간 0, 대화 끝내기, 앱 종료(놀던 프로세스의 자식까지). 진짜 CLI는 `ONE_DESK_REAL_CLI=1 pnpm test realCli`
  (`core/runner/session/realCli.test.ts` — 한 프로세스의 두 턴이 앞 턴을 기억하고 멈춰도 프로세스가 남는다)와 `realOpencode`(세
  바이너리 — 두 턴·멈추기·`session/load`, 읽기 전용 구멍, MCP)다.
- **재지 않은 것**(spec §6·plan §6): 백그라운드 작업의 남은 수가 0이 된 뒤 뒤따르는 턴이 없는 경우의 5초, ACP에서 `execute`의 안쪽
  실패 모양, 1.18.30에서 variant를 지정하지 않았을 때 모델에 가는 `low`를 되돌리는 길.

**agent · 모델 · effort를 알약 하나의 풍선에서 고른다 — Orca와 같은 모양** (`docs/sdlc/model-picker/`, 2026-12-17). 마이그레이션 없음.
입력 카드의 agent 드롭다운 · 모델 입력칸 · effort 드롭다운(variant 입력칸)이 알약 하나(이름 `모델 고르기` — agent 아이콘 · 모델 이름 ·
고른 effort)가 됐다. 누르면 위로 풍선(`agent와 모델`)이 열린다: 검색 칸(`모델 검색` — 두 agent를 넘는 결과) · 왼쪽 agent 탭 줄 +
오른쪽 모델 목록(첫 줄은 늘 `기본 모델`) · 바닥의 effort 단계 막대(OpenCode는 `variant` 자유 입력 그대로). 규칙은 순수 함수
`renderer/modelPicker.ts`, 그리는 것은 `ModelPicker.tsx`다. 설정 화면·정기 실행의 모델 칸(`ModelField`)은 그대로다.
- **목록은 CLI가 알려 준 것이다** — `workspaces.modelChoices(workspaceId, cwd)`. claude는 세션 모드로 띄워 `initialize` 제어 요청
  한 줄만 쓰고 닫는다(모델 호출 없음, 약 2.4초 — `core/agent/modelChoices.ts`). 응답의 `models`에 모델마다 받는 effort 단계가 있어
  막대의 단계가 고른 모델을 따른다. OpenCode는 기존 `opencode models` 캐시다. **그 cwd의 실행 환경에서 묻는다**(WSL repo면 WSL 안의
  claude). 성공만 기억하고 설정의 `다시 확인`이 비운다.
- **풍선을 열 때만 부른다 — 그릴 때 부르지 말 것.** claude가 한 번 뜬다(SessionStart 훅까지). `probeAgents`를 하단 줄에 걸지 않는
  것과 같은 이유다. `ModelPicker.test`의 "열기 전에는 목록을 묻지 않는다"와 `RunPanel.test`가 지킨다.
- **`initialize` 응답의 `account`(로그인한 계정)는 core 밖으로 나가지 않는다** — `models`만 읽는다. 가짜 CLI가 표식
  (`FAKE-ACCOUNT-MUST-NOT-LEAK`)을 실어 단위·e2e가 화면과 IPC 결과에 없는지 본다.
- **목록에 없는 이름도 쓴다** — 검색어와 값이 같은 줄이 없으면 `이 이름 그대로 쓰기` 줄이 선다(agent-setup FR-8). 목록을 못 얻으면
  까닭을 보이고 claude는 별칭 표(`renderer/models.ts`)를 대신 보인다.
- **검색으로 다른 agent의 모델을 고르면 그 이름이 이긴다** — agent가 바뀌면 RunPanel의 "그 agent의 workspace 기본 모델" effect가 도는데,
  방금 고른 것을 ref(`pickedModel`)에 적어 한 번 쓴다. 지우면 화면은 고른 모델인데 실행은 기본 모델로 나간다(`RunPanel.test`의
  "검색으로 다른 agent의 모델을 고르면…"). agent 탭으로 바꾸면 전처럼 그 agent의 기본값이다.
- **Esc는 풍선만 닫는다**(`preventDefault` + `stopPropagation` — 도크 Esc 사다리의 맨 안쪽).
- **도는 턴의 끝줄이 실제 모델을 바로 보인다** — 저장된 관측값 → 흘러온 사용량 이벤트의 모델(`liveModelOf`) → 요청한 이름 순이다.
  **OpenCode도 실제 모델을 안다**: ACP 세션이 아는 지금 모델(`configOptions`의 `model.currentValue`)을 턴 시작에 세션 id 바로 뒤의
  사용량 이벤트로 낸다(토큰·비용은 null — manager가 더하는 값이라 0을 실으면 안 된다). `shared/events.ts`의 "opencode는 알 수 없어
  null"은 옛말이다.
- **`opencode models`의 출력은 `provider/model` 모양의 줄만 모델이다**(`isModelId` — 진짜 2.3.2의 350줄이 전부 그 모양). 경고·로그
  줄이 목록에 서지 않는다.
- **e2e·단위 테스트의 셀렉터가 바뀌었다.** 입력 카드에 `agent`·`모델`·`effort`라는 이름의 칸은 없다. e2e는 `e2e/modelPicker.ts`
  (`switchAgent`·`pickModel`·`pickEffort`·`modelPill`), 단위 테스트는 `renderer/components/modelPill.testkit.ts`를 쓴다. 알약은
  **보이는 이름**(`Sonnet 5.5`)을 그리므로 값은 `data-agent`·`data-model`·`data-effort`로 읽는다. RunPanel·Dock·App을 그리는 테스트의
  가짜 클라이언트에 `workspaces.modelChoices`가 있어야 풍선을 열 수 있다.
- **가짜 CLI는 지시를 받은 프로세스에서만 `ONE_DESK_ARGS_CAPTURE`를 남긴다** — 뜨자마자 남기던 동안에는 풍선이 띄운 목록 조회
  (e2e에서는 opencode 자리에도 같은 가짜가 물려 `models`로 뜬다)가 run의 인자를 덮었다(`["models"]`가 남았다 — 전체 e2e가 찾았다).
- **재지 않은 것**: 진짜 WSL 안의 claude로 목록 묻기(가짜 `wsl.exe`로만 봤다), 진짜 모델을 부른 턴에서의 실제 모델 표시.

**설정에 CLI 테스트 · 연동 테스트 탭이 섰다** (`docs/sdlc/integration-test/`, 2026-12-22). 마이그레이션 없음. 설정의 탭은 `앱 · 실행 · repo · (WSL) · CLI 테스트 ·
연동 테스트 · 정보`이고 **앱 탭으로 시작한다**(예전에는 실행 탭 — e2e는 실행 탭의 칸을 쓰기 전에 그 탭을 누른다). 탭 줄 오른쪽의 `워크스페이스` 칸이 설정이 보는
workspace를 사이드바와 따로 고른다(App의 `settingsWorkspaceId`). **연동 테스트는 대화 입력부와 같은 `runs.start`를 탄다** — 테스트 전용 실행 경로를 만들지 말 것.
다른 것은 `StartRunInput.integrationTest`(`{ id, agentPath? }`) 하나이고, IPC 핸들러가 그것을 보면 내부 인자로 제목·`progress` 콜백·그 턴만의 실행 파일을
붙인다. 탭의 `테스트 조건`(agent · 모델 · effort는 입력부와 같은 `ModelPicker` 풍선, 권한, CLI 실행 파일 — `실행 파일 찾아보기`가 `app.pickFile`)은 저장하지 않고 그 테스트에만 실리고, 실행 파일은 `resolveExecutable`의 **필수** 넷째 인자
`pathOverride`로 가서 저장된 해석 전체를 대신한다(null이면 저장된 해석). 단계 알림
(`event:integrationProgress` — preflight · queue · prepare · session · model(OpenCode만) · send · response)을 **요청한 창에만** 보낸다. 단계는 그 일이
시작될 때 실제 코드가 지나는 자리(`execution.launch`·`manager`·두 세션의 `sink.progress`)에서 낸다 — 실패하면 마지막으로 닿은 단계가 실패한 단계다.
상태는 `SettingsPanel`이 쥔 `useIntegrationTest`다(탭을 옮겨도 남는다). 진단 로그는 조립된 프롬프트·도구 입출력·환경 변수를 싣지 않고 토큰 모양을 가린다.
성공한 턴의 error 이벤트(claude의 MCP 연결 실패)는 `연동 성공 · 경고 N건`으로 남는다. 테스트 대화는 실제 대화라 기록·인박스에 남고 사용량을 쓴다.

**인박스 카드가 대화의 내용을 보인다 — 원문 | AI 요약** (`docs/sdlc/inbox-summary/`, 2026-12-23). **첫 실행에 마이그레이션 `0016`이 돈다** —
`conversation_summary` 테이블 하나(뿌리 run마다 한 행, cascade). 도구 줄의 `카드 내용` 그룹이 고르고 이 장비에 남는다(기본 `원문`).
원문은 대화 제목 · 턴 수 · 지시 · agent의 마지막 답(답변 필요면 `질문`)이고 `더 보기`로 편다. AI 요약은 `한 일 · 결과 · 남은 일`이다.
- **요약은 사람이 누를 때만 돈다**(`요약하기`·`다시 요약`·`모두 요약 (N건)`) — 자동으로 돌리지 말 것(사용자 결정).
- **run이 아니다** — 대화를 한 agent의 CLI를 따로 한 번 띄운다(`core/summaries/ask.ts`). run 행·슬롯·도크·원래 세션에 흔적이 없고,
  도는 중·실패는 core 메모리에만 있다. 시작과 끝에 `emitInbox`를 내 화면이 `inboxDigests`를 다시 읽는다.
- **자료의 `@`를 바꾸는 `esc`를 지우지 말 것**(`core/summaries/prompt.ts`) — claude는 도구가 없어도 `@경로`를 펼친다. 작업 디렉토리도
  repo가 아니라 빈 폴더다(WSL은 `/tmp`).
- 모델은 앱 탭의 `요약 모델`(claude, 기본 haiku)이고 OpenCode는 workspace 기본 모델이다. OpenCode에는 도구를 전부 끄는 길이 없어
  읽기 전용으로 돈다.
- **누가 요약하나는 인박스에서 고른다** (spec §5, 2026-12-24 — FR-8 "그 대화를 한 agent가 쓴다"를 기본값으로 내렸다). `AI 요약`일 때 도구
  줄의 `요약 agent`(`대화의 agent` | `Claude Code` | `OpenCode`)와, 하나로 골랐을 때만 서는 `요약 모델` 칸이다. 앱 전체에 하나이고
  `app_setting`에 남는다(`summary.agent` · `summary.model.claude` · `summary.model.opencode` — claude 모델은 앱 탭의 칸과 **같은 값**이다).
  판정은 순수 함수 `core/summaries/target.ts`의 `summaryTargetOf` 한 자리다. **`대화의 agent`에서는 OpenCode 요약 모델을 보지 않는다** —
  칸이 보이지 않는 동안 그 값이 결과를 바꾸면 안 되고, 기본값의 동작이 개정 전과 같아야 한다. OpenCode의 실행 파일은 대화의 작업
  디렉토리가 아니라 빈 폴더로 묻는다 — 대화의 cwd로 물으면 WSL repo의 대화가 "WSL repo에서는 OpenCode를 쓸 수 없습니다"에 막힌다.
  하나로 고르면 **모든 대화의 지시와 답이 그 provider로 간다**(도구 줄이 그렇게 말한다). `InboxPanel`의 `summarySettings`·
  `onSummarySettings`는 필수 prop이고 App의 `useSummarySettings`가 인박스를 열 때마다 읽는다.
- 가짜 claude는 `--output-format json`이면 요약 한 줄만 낸다(`ONE_DESK_FAKE_SUMMARY=fail`·`_MS`, 받은 것은 `ONE_DESK_SUMMARY_CAPTURE`).
  진짜는 `ONE_DESK_REAL_CLI=1 pnpm test core/summaries/realCli`다. App·인박스를 그리는 테스트의 가짜 클라이언트에 `runs.inboxDigests`와
  `settings.summarySettings`가, 설정을 그리는 테스트에 `settings.summaryModel`이 있어야 한다. Claude의 `요약 모델` 칸은 제안 목록이 붙어
  역할이 `combobox`다 — 테스트는 역할이 아니라 이름(`getByLabelText('요약 모델')`)으로 잡는다.

**이슈를 앱에 맡긴다 — 맡긴 이슈는 이슈마다 따로 만든 git worktree에서 저절로 돈다** (`docs/sdlc/delegated-issues/`, 2026-12-23). **첫 실행에
마이그레이션 `0017`이 돈다** — 테이블 셋(`delegation` · `worktree` · `delegation_policy`)과 `repo.setup_command` 하나(백필 없음). 이슈 상세의
`이 이슈 맡기기`(훑기 카드는 `정리하고 맡기기`)가 그 이슈에 표식을 찍으면, 앱이 workspace를 넘어 차례로 꺼내 **repo 옆의
`.one-desk-worktrees/<repo 폴더>/<짧은 id>`**(브랜치 `one-desk/<짧은 id>`)에서 설정의 **자동 모델**로 한 턴을 돌린다. 사람은 인박스에서
결과를 보고 `확인하고 닫기`로 닫는다 — 닫으면 worktree 폴더가 사라지고 **브랜치와 커밋만 남는다**(합치는 것은 사람이 한다). 사람이 보내는
대화는 예전 그대로 repo 폴더에서 돈다: worktree는 맡긴 이슈만 쓴다(사용자 결정).

- **단계는 저장한 것과 파생한 것의 두 겹이다.** 행의 `stage`는 넷(`queued` · `preparing` · `started` · `blocked`)이고 화면의 단계 여섯(`기다림` ·
  `준비 중` · `도는 중` · `답변 필요` · `확인 대기` · `막힘`)은 순수 함수 `phaseOf`(`shared/delegation.ts`)가 그 대화의 턴에서 뽑는다. **시작한
  맡김의 단계를 행에 적지 말 것** — 사람이 그 대화에 턴을 이으면 단계가 따라 바뀌어야 하고, 적어 두면 둘이 갈린다. 이름 표는
  `renderer/delegationPhase.ts` 하나다.
- **꺼내는 것은 core의 디스패처다**(`core/delegations/dispatcher.ts`) — agent가 아니라 평범한 코드이고 판정은 순수 함수 둘이다: `hasRoom`(`상한 −
  도는 것 − 기다리는 것 − 준비 중 > 1` — **사람 몫 하나는 늘 남긴다**, 그래서 상한 1에서는 돌지 않는다)과 `pickNext`(도는 것이 적은 workspace
  → 급함 → 맡긴 순). 계기는 맡기기 · 설정 저장 · 턴의 끝 · 큐 변화 · 30초 타이머이고, 사람의 실행과 **같은 `execution.start`**를 탄다(내부 인자
  `fromDelegation` — 그 턴이 끝나면 프로세스를 내린다). **한 맡김은 한 번만 시작한다** — 그 뒤의 다시 보내기 · 답하기는 사람이 그 대화에서 한다.
- **맡길 수 있는가는 `checkEligible` 한 자리**(`core/delegations/eligibility.ts`)이고 화면은 미리 막지 않고 core가 던진 까닭을 보인다: 완료된
  이슈 · 빈 본문 · repo 태그가 하나가 아님 · WSL repo · git이 아님 · 커밋이 없음 · 드라이브 뿌리의 repo.
- **닫기의 순서가 곧 규칙이다**(`core/delegations/service.ts`의 `end`) — 그 대화의 프로세스를 내리고 **끝나기를 기다린 뒤**(`manager.retireAndWait`)
  → 변경을 세고 → 커밋 안 한 변경이 있으면 쓰지 않고 `dirty`를 돌려 사람에게 되묻고(`커밋하고` · `변경 버리고`) → worktree를 치우고 → 한
  트랜잭션(worktree `removed_at` · 맡김 삭제 · 닫기면 이슈 `완료` · 대화 끝내기). 거두기(`맡김 거두기`)는 이슈를 완료로 치지 않는 같은 길이다.
  **worktree 행은 지우지 않는다** — 그 대화의 `cwd`가 영영 그 경로이고 `repoOfCwd`가 그것으로 대화의 repo를 찾는다(`Repo.worktreePaths`).
- **자동 모델은 앱 전체에 하나다**(설정 앱 탭 `맡긴 이슈 — 자동 모델`, `app_setting`의 `delegation.agent` · `model` · `effort`). **모델은 비울 수
  없다** — CLI의 기본 모델로 조용히 돌지 않게 하려는 것이다. 정하지 않으면 맡긴 이슈는 기다리기만 하고 띠가 까닭을 말한다. workspace마다
  켜고 끄는 것과 권한(`편집 허용` · `전체 허용` — 읽기 전용은 없다)은 실행 탭의 `맡긴 이슈 — 이 workspace`, repo마다의 `worktree 준비 명령`
  (worktree에는 `node_modules` 같은 무시된 파일이 없다)은 repo 탭이다. **연속 3번 실패하면 그 workspace의 자동 꺼내기를 끈다.**
- **MCP에는 없다** — `delegations` · `worktrees`를 MCP `deps`에 넘기지 않는다(`index.test`가 소스를 읽어 지킨다). agent는 맡기지도 닫지도 못하고,
  `update_issue`로 시작한 맡김의 이슈를 완료로 바꾸면 도구 오류다(`core/delegations/guard.ts`).
- 화면: 이슈 상세의 제목 아래와 인박스 카드의 단추 줄 위에 **같은 띠**(`DelegationStrip`)가 서고, 목록 줄에 `맡김` 표식이 선다. **확인 대기인 대화는 확인 표시와 무관하게
  인박스에 남고 배지에 센다**(`core/inbox.ts` — 닫거나 거둘 때까지), 시작 전에 막힌 맡김은 대화가 없어 인박스에 제목 · 까닭 · `이슈 열기` 한 줄로 따로 선다. 인박스의 목록 · 배지를 `runs.inbox`에서 바로 읽지 말 것 — 맡김이 빠진다. 그 대화를 보는 동안 코드 칸은 `이 대화는 worktree에서 돕니다. 칸은 repo 폴더를 보입니다.`를 말한다.
- `e2e/delegation.e2e.ts`가 진짜 git 저장소로 본다(가짜 CLI의 `ONE_DESK_FAKE_WRITE=<상대 경로>` — 지시를 받은 작업 디렉토리에 파일을 쓴다).
- **재지 않은 것**: 사내 모델이 두 턴을 동시에 받는가(동시 호출 한도), 진짜 claude · opencode 프로세스를 내린 직후의 `git worktree remove`
  (가짜 CLI로는 Windows에서 통과한다).

**이슈 · 메모 · 스킬 · 터미널 · 폴더 · 그림판이 오른쪽 세로 탭 하나로 모였다 — 대화가 가운데를 위아래로 다 쓴다** (`docs/sdlc/right-tabs/`, 2026-12-29).
렌더러만, 마이그레이션 · IPC 없음. workspace 화면은 사이드바 · 대화 · 오른쪽 칸이고, 칸의 오른쪽 끝에 탭 줄(58px)이 늘 선다. 세 패널이 나란하던 배치와
레일(expand-rail), 제목 줄의 터미널 · 파일 · 그림 단추(code-editor FR-1), workspace 도크의 접기 · 최대화 · 높이 조절을 **뒤집었다**. 아래의 옛 절에서 "제목 줄의
`파일`", "세 패널", "도크 최대화"를 말하는 문장은 이 절이 이긴다.
- **임자는 App의 `useRightBar` 하나다** — 열림 · 탭(`one-desk.rightBar`), 이슈 묶음의 폭(`one-desk.rightBar.itemWidth`, 기본 380px), 도구 묶음의 폭(예전 코드 칸 키
  그대로). 순서와 이름은 `renderer/rightBar.ts`의 `RIGHT_TABS` 한 표다. 탭을 다시 누르거나 `Ctrl+J`, 제목 줄 오른쪽의 `오른쪽 칸 숨기기`가 여닫는다.
- **열린 항목은 탭마다 하나다**(`openItems`). workspace가 바뀔 때만 셋 다 닫힌다. 다른 자리(대화 헤더 · 리포트 · 홈)에서 여는 것은 `showItem`이고 탭까지 연다 —
  목록에서 누른 것(`openIn`)만 토글이다. 대화 헤더의 이슈가 사이드바에서 고른 repo의 목록에 없으면 거름을 풀고 연다(`showIssue`).
- **항목을 열면 상세가 목록을 대신하고 `목록으로`가 돌아가는 단추다**(옛 `축소`). 이슈 · 메모는 칸 안쪽이 760px을 넘으면 목록과 상세가 나란하다 — 대화의 최소
  폭 560px을 남겨야 하므로 창 1600px에서도 사이드바를 접어야 닿는다. 스킬은 늘 상세가 대신한다.
- **창이 좁으면(`rightBarLayout`의 `overlay`) 칸이 대화를 밀지 않고 그 위에 뜬다.** 닫힌 채 시작하고, 대화를 누르거나 포커스가 대화로 가면 닫히며, 좁은 동안 여닫은
  것은 저장하지 않는다.
- `e2e/right-tabs.e2e.ts`가 폭 · 스크롤 · 포커스 · 좁은 창 · 나란히를 실제 창으로 본다.

**사이드바 카드에는 고른 워크스페이스만 남는다 — 나머지는 찾기 목록이다** (`docs/sdlc/sidebar-switcher/`, 2026-12-30). 렌더러만, 마이그레이션 · IPC 없음. 워크스페이스 12개 · 대화 36개면
1440×900에서 대화가 3개만 보이고 고른 워크스페이스는 카드 밖으로 밀렸다. 바로 아래 절의 "이름표 · 추가 칸 · 목록"은 **아직 고르지 않았을 때**의 모양이다. 이름 줄 끝의 `다른 곳 N`(이름
`워크스페이스 바꾸기`, `WorkspaceSwitcher`)이 풍선을 연다: 찾기 칸 · 전부 · 새 이름 칸. 풍선에서 만들면 그리로 옮긴다. 이름 바꾸기 · 삭제는 카드의 이름 줄에만 있다. 조용히 깨지는 넷.
(1) **풍선의 줄은 `option`이다** — 버튼으로 바꾸면 카드의 이름 버튼과 같은 이름이 둘 선다. 그래서 **고른 뒤에 다른 워크스페이스로 가는 테스트는 버튼이 아니라 `워크스페이스 바꾸기` →
`option`이다**(`App.test`의 `switchWorkspace`). 앱을 막 켰을 때 만들고 누르는 흐름은 그대로 산다. (2) **포커스는 `togglePopover` 뒤에 준다** — React의 `autoFocus`는 풍선이 아직 숨어 있을 때
불려 아무 일도 하지 않는데 jsdom에서는 초록이다(e2e가 찾았다). (3) 폭은 이 장비의 localStorage(`one-desk.sidebar.width`, 기본 300 · 220~480)이고 `Sidebar`가 쥔다. **창 폭의 33% 상한은
CSS와 `renderer/sidebarWidth.ts` 두 자리에 같은 값으로 있다** — CSS는 창을 줄일 때, JS는 끌 때다. 경계(`SidebarResizer`)는 `<nav>` 뒤의 형제다: 앞에 두면 `useRightBar`가 재는
`firstElementChild`가 사이드바가 아니게 된다. (4) `대화 찾기`(`searchConversations`)는 **끝낸 대화까지** 찾고, 찾던 글은 `Dock`이 쥐어 새 대화 전송 · 다른 화면에서 열기 · 워크스페이스
변경에서 비운다 — 안 비우면 방금 연 대화가 목록에 없다. 대화 내용은 찾지 않는다. `e2e/sidebar-switcher.e2e.ts`가 자리 · 끌기 · 낮은 창을 본다.

**대화 목록이 왼쪽 사이드바에 선다 — 워크스페이스 카드 아래** (`docs/sdlc/sidebar-conversations/`, 2026-12-29). 렌더러만, 마이그레이션 · IPC 없음. 워크스페이스
이름표 · 추가 칸 · 목록 · repo 트리가 카드 하나(`.ws-block`)이고 그 아래(`.sidebar-conversations`)에 `새 대화` · 목록 · `끝낸 대화`가 선다. "도크 왼쪽의 목록"을 말하는
옛 문장은 이 절이 이긴다. **목록의 임자는 여전히 `Dock`이다** — App이 사이드바의 자리를 `listSlot`(필수)으로 내리고 도크가 포털로 그린다. 고른 대화 · 이름 편집
state를 App으로 올리지 말 것. **사이드바가 접히면(900px 아래 · 200% 확대에서는 저절로) 자리가 null이 되어 목록이 대화 칸의 왼쪽 열로 돌아온다** — 이 갈래를 지우면 그
폭에서 다른 대화로 갈 길이 없다. 홈에서는 같은 자리에 홈 대화의 목록이 선다(접히면 없다). 인박스 · 설정에서는 목록이 없다. 사이드바의 바닥 줄은 `설정`만 `margin-top: auto`다 — 에이전트
줄까지 auto면 남는 높이를 나눠 가져 설정이 가운데에 뜬다(캡처). **`<nav>` 안에 대화 제목이 있으므로 사이드바 단추는
`/^인박스\s*[\d!]*$/`처럼 앞뒤를 묶어 잡는다** — 아니면 제목에 그 말이 든 대화 줄과 그 줄 끝 단추(`인박스 … 이름 바꾸기`)가 같이 걸린다(`inbox.e2e`가 깨졌다). `e2e/sidebar-conversations.e2e.ts`가 자리와 스크롤을 잰다.

## 환경변수 — Windows에서는 해결됐고, `Workspace.env`는 필요 없다

한동안 "5단계 착수 전에 정할 것"으로 잡아두고 **평문 SQLite에 자격 증명을 넣을지**를 막힌 결정으로 남겼던 항목이다. 대상 환경을 실측해 보니 **배관 자체가 불필요했다.**

**Windows GUI 앱은 사용자·시스템 환경변수를 정상적으로 물려받는다.** macOS의 launchd와 다르다. 실측한 환경에서 Bedrock에 필요한 변수 셋(사용 플래그·사내 게이트웨이 주소·사설 CA 번들 경로)이 모두 사용자 범위에 영구 등록돼 있었고, 어댑터의 `env: { ...process.env }`가 그대로 넘긴다.

자격 증명도 문제가 아니다. `aws sso login`이 받은 토큰은 `~/.aws/sso/cache/`에 **파일로** 저장되고 Claude Code 안의 AWS SDK가 직접 읽는다 — **앱이 자격 증명을 손에 쥘 일이 없어** 저장 위치를 정할 필요가 없다.

**macOS에서는 여전히 미해결이다.** launchd가 최소 환경만 주므로, macOS에서 Bedrock을 쓰려는 사람이 나오면 그때 `Workspace.env`나 로그인 셸 환경 가져오기를 검토한다. 실행 파일 탐색은 `core/runner/executable.ts`의 폴백이 세 OS 모두에서 해결했다.

**4단계 리뷰가 5단계로 이월한 것 (전부 비차단):** `core/execution.ts`가 `serverName: MCP_SERVER_NAME`을 넘기는 한 줄이 어떤 테스트로도 묶여 있지 않다 — 다른 리터럴로 바꿔도 단위·e2e 모두 초록이다(가짜 CLI가 `--allowedTools`를 보지 않는다). `core/mcp/host.ts`의 listen 후 error 리스너 교체(M-7)와 헤더 전송 후 오류의 `res.end()`(M-8)는 고쳤지만 전용 테스트가 없다 — 결정적으로 재현하려면 서버 핸들을 밖으로 빼는 이음매가 필요하다.

핵심 한 바퀴(맥락 담기 → 실행 → 로그 → 완료)는 `pnpm test:e2e`가 빌드된 앱을 실제로 클릭해 검증한다. 3단계가 `RunManager`의 동시 실행 상한과 대기 큐, 결과 인박스, 사이드바 배지, 세션 이어서 실행을 붙였다. `needs_answer`는 이제 인박스의 "답변 필요" 카테고리로 드러난다. 4단계는 agent가 실행 중에 `127.0.0.1`의 run별 MCP 서버로 workspace 데이터를 직접 읽고 쓰는 통로를 붙였다 — `e2e/mcp.e2e.ts`가 가짜 CLI로 실제 HTTP 호출까지 왕복시켜 검증한다. **이 단계는 렌더러를 건드리지 않았다** — agent가 MCP로 만든 이슈/메모는 그 패널을 다시 마운트해야(예: 다른 화면으로 갔다 오기) 화면에 보인다. `IssuePanel`/`MemoPanel`이 run 완료를 구독하지 않기 때문이며, 설계 문서(`2026-08-12-stage4-mcp-design.md` §1 "빠지는 것")가 "UI 변경 없음"으로 명시한 의도된 경계다.

## 명령어

**npm이 아니라 pnpm을 쓴다.**

```bash
pnpm dev          # 개발 실행
pnpm test         # Vitest (core=node, renderer=jsdom)
pnpm test:e2e     # 빌드 후 Playwright로 실제 앱을 띄워 클릭 (pnpm test와 섞이지 않는다)
pnpm typecheck    # tsc --build
pnpm lint         # eslint
pnpm db:generate  # Drizzle 마이그레이션 생성
pnpm run pack     # 패키징 (pnpm pack은 내장 명령이라 다름 — run을 빼지 말 것)
gh workflow run release.yml   # 3플랫폼 산출물을 손으로 빌드 (태그 없이)
```

**Node는 22다.** 루트의 `.nvmrc`가 고정한다 — Node 26은 renderer 테스트 78개를 깬다(회귀가 아니다). CI도 22로 돈다.

**Windows 장비에서 처음 셋업한다면 `docs/windows-setup.md`를 먼저 읽을 것.** 빌드 도구는 Visual Studio Build Tools **2022**여야 하고(최신 VS 18은 node-gyp가 못 읽는다), 앱 데이터를 옮겨 왔다면 repo 경로를 다시 지정해야 한다 — 설정 화면의 **repo 탭**에서 고친다(전에는 SQL로 직접 고쳐야 했다).

## 절대 지켜야 할 경계 세 가지

깨지면 이후 단계가 무너진다. tsconfig와 ESLint가 강제하고 있으니 **우회하지 말고 설계를 다시 볼 것.**

1. **`core/`는 `electron`을 import하지 않는다.** 나중에 `core/`를 별도 데몬으로 떼어내기 위해서다. 경로가 필요하면 인자로 받는다 — `app.getPath()`를 core에서 부르면 안 된다.
2. **`renderer/`는 `core/`를 import하지 않는다.** `window.oneDesk` 참조는 `renderer/main.tsx` **한 곳뿐**이어야 한다. 컴포넌트는 `useClient()`를 쓴다.
3. **IPC 핸들러는 얇다.** core 메서드 호출만 하고 로직을 넣지 않는다.

확인:

```bash
grep -rn "from 'electron'" core/                        # 출력 없어야 함
grep -rn "window.oneDesk" renderer/ | grep -v main.tsx  # 출력 없어야 함
```

## 의도된 중복 — 합치지 말 것

`issue.ts`↔`memo.ts`, `useIssues.ts`↔`useMemos.ts`는 거의 같은 코드다. **실수가 아니라 사용자가 명시적으로 승인한 설계 결정이다.**

이슈에는 앞으로 상태 전이, agent 실행(run) 연결, `needs_answer`가 붙지만 메모에는 붙지 않는다. 지금 공통 헬퍼로 추출하면 다음 단계에서 되돌려야 하고, 그 비용이 중복을 유지하는 비용보다 크다.

**대신 두 쌍을 항상 대칭으로 유지한다.** 한쪽을 고치면 반드시 다른 쪽도 고친다. 어긋나면 그건 진짜 결함이다.

**반대로, 하나의 enum을 옮겨 적은 표는 공유한다.** 권한 세 단계의 화면 이름은
`renderer/permission.ts` 하나뿐이고 실행 패널과 설정 화면이 같이 쓴다 — 따로 두면 같은
값을 두 화면이 다른 말로 부르게 되고, "편집 허용"으로 기본값을 정해 둔 사람이 실행 패널에서
다른 이름을 본다. 위 규칙과 어긋나 보이지만 다루는 것이 다르다: issue/memo는 **앞으로 갈라질
두 도메인**이고 이것은 **갈라질 일이 없는 표시 문자열**이다.

**대칭은 공통 필드에서 끝난다 (2026-08-27).** `title`·`body`·`repoIds`·삭제·낙관적 잠금은 계속 대칭으로 유지한다. 그러나 **분류 축(`source`·`kind`·`priority`)·`triagedAt`·`seenAt`·훑기는 이슈 전용이고, 메모에 옮기지 않는다.** 이 절이 예고한 갈림길("이슈에는 앞으로 상태 전이, run 연결이 붙지만 메모에는 붙지 않는다")에 실제로 도착한 것이다 — 메모는 *적어두는 것*이고 이슈는 *처리해야 하는 것*이라, 분류·우선순위·방치 판정은 전부 처리에 딸린 개념이다. **어긋난 것을 "고치려" 하지 말 것.** 설계 `2026-08-27-issue-triage-design.md` §9.

## 밟으면 조용히 깨지는 것들

전부 실제로 겪은 것들이다.

**worktree를 치우기 전에 그 폴더를 쥔 프로세스가 끝났어야 한다 — `retireAndWait`의 `await`를 지우지 말 것** (`docs/sdlc/delegated-issues/` spec 0-1,
Windows 실측). 프로세스가 작업 디렉토리를 쥔 채 `git worktree remove --force`를 부르면 **실패하면서 내용은 지운다**: 폴더는 빈 껍데기로 남고
등록도 남아, 다음 `ensure`가 "이미 있다"로 그 빈 폴더에서 턴을 띄운다. 그래서 닫기는 `manager.retireAndWait`(노는 프로세스를 정리해서 내리고
그 종료를 기다린다 — 도는 턴이 있으면 던진다)를 기다린 뒤에 git을 부르고, 기다리는 사이 사람이 턴을 보냈을 수 있어 **한 번 더** 도는 턴을
본다. 그래도 남은 빈 폴더(백신 · 탐색기가 쥔 경우)는 닫기를 실패로 치지 않고 경로를 돌려준다(`leftover` — 상세가 `빈 폴더가 남았습니다`를
말한다). 등록이 남으면 던지고 맡김은 그대로다. `service.test`의 "풀리기 전에는 git을 부르지 않는다"가 순서를 고정한다.

**변경을 셀 때 worktree의 색인을 건드리지 않는다 — 임시 색인이다** (`core/worktrees/service.ts`의 `changes`). 추적 안 된 새 파일까지 세려면
`git add -N`이 필요한데 그것은 색인을 고친다 — agent가 다음 턴에 보는 `git status`가 바뀐다. 그래서 색인을 임시 파일로 복사해
`GIT_INDEX_FILE`로 가리킨 채 `add -N` → `diff --numstat <base>`를 한다. 같은 이유로 **git은 `core/git/run.ts`의 `runGit` 하나로만 띄운다**
(`shell` 없이 인자 배열, 훅 · 페이저 · 프롬프트를 끈 환경) — 따로 띄우면 사람의 git 설정이 결과를 바꾼다. **사용자 값이 셸에 닿는 것은 준비 명령
(`core/worktrees/setup.ts`) 한 자리다**: 사람이 repo 탭에 적은 한 줄이고, Windows의 `pnpm` · `npm`은 `.cmd`라 셸 없이는 뜨지 않는다. 그 출력의
글자를 읽으려고 콘솔 코드 페이지를 묻는 `chcp`(`decode.ts`)도 셸로 뜨지만 고정된 글자다.

**맡긴 이슈의 가드는 저장소를 만드는 자리에서 한 번 씌운다 — 그리고 닫기 자신은 맨 저장소로 쓴다** (`core/index.ts`, spec FR-8). 가드
(`guardDelegated`)는 시작한 맡김의 이슈를 `완료`로 바꾸거나 지우는 쓰기를 던진다 — IPC 표면과 MCP `deps`가 같은 것을 받아야 agent의
`update_issue`도 막힌다(바뀜 알림 · 홈 가드와 같은 규칙). 그런데 **`확인하고 닫기`가 이슈를 완료로 쓰는 것도 같은 쓰기다**: 맡김 서비스에
감싼 저장소를 넘기면 닫기가 "트랜잭션 안에서 맡김을 먼저 지운다"는 쓰기 순서에 기대게 되고(순서가 바뀌면 제 가드에 막힌다), 되돌릴 수 있는
쓰기를 트랜잭션 안에서 알린다(알림이 두 번 난다). 그래서 서비스는 `createIssueRepository(db)`를 직접 받고, 알림은 서비스가 끝난 뒤
한 번 낸다(`agent-proposals`의 받기와 같은 모양 — `index.test`가 닫기의 이슈 알림이 한 번인지 본다). 시작하지 않은 맡김(기다림 · 막힘, worktree 없음)의 이슈를 완료하거나 지우면 가드가 막지
않고 그 맡김을 같이 지운다 — 치울 것이 없다. 준비 중이거나 worktree가 남았으면 `먼저 맡김을 거두세요`다.

**이슈 상세는 앱이 쓴 값을 받아들인다 — 치고 있는 글이 없을 때만이다** (`IssueDetail`의 `adoptAppWrite`). 상세는 열 때의 값을 state로 쥐고
`expectedUpdatedAt`으로 낙관적 잠금을 한다. 디스패처가 꺼내며 이슈를 `진행 중`으로, 닫기가 `완료`로 쓰면 그 기대값만 낡아 **사람의 다음
저장이 제 손으로 맡긴 일과 충돌한다**(유령 배너). 그래서 맡김의 단계가 바뀌거나 닫기가 끝나면 목록을 다시 읽어 받아들이되, 제목 · 본문에
저장 안 된 글이 있거나 충돌 배너가 떠 있으면 손대지 않는다. **이것을 일반 규칙으로 넓히지 말 것** — agent나 다른 창이 고친 것은 사람이
모르는 변경이라 배너가 맞고, `body.e2e`가 그 배너에 기댄다. 같은 자리에서 **거부된 상태 쓰기는 칸을 되돌린다**(맡긴 이슈를 상태 칸으로
완료하려 하면 core가 던진다 — 칸이 저장되지 않은 값을 보이면 안 된다).

**맡김의 바뀜 알림은 그 대화의 턴이 바뀔 때도 난다** (`core/index.ts`의 `onRunUpdate`). 단계가 턴에서 파생되므로 run push를 받지 못하는 패널
창의 상세는 이 알림으로만 따라간다. 화면은 `useDelegations`(알림 `delegation`에 다시 읽는다)를 쓴다 — **App은 인박스가 열려 있을 때만**
모든 workspace의 맡김을 읽는다(`useDelegations(null, view === 'inbox')`). 닫기 · 거두기의 흐름(되묻기 포함)은 `useDelegationEnd` 하나이고,
상세에서는 `맡김 거두기` 단추와 띠가 **같은 것**을 쥔다 — 따로 쥐면 되묻기가 두 자리에 선다. `맡긴 대화 보기`는 `대화 열기`를 부분 문자열로
품지 않게 지은 이름이다(이슈 상세의 `대화 열기` · 인박스 카드의 `대화 열기`와 한 화면에 선다). `worktree 열기`는 띠와 코드 칸 안내 두 곳에
같은 이름으로 서므로 e2e는 자리로 좁혀 잡는다.

**저장소가 드라이브 뿌리에 있으면 worktree를 둘 자리가 없다** — `.one-desk-worktrees`는 repo의 **부모 폴더**에 선다(repo 안에 두면 `git status`에
뜨고 `git ls-files -co`가 훑는다). e2e와 단위 테스트의 git 저장소를 임시 폴더 **아래의** 하위 폴더로 만드는 이유이기도 하다 — 임시 폴더
자체를 repo로 쓰면 worktree가 장비의 임시 폴더 뿌리에 남는다. repo 경로를 옮기면 `git worktree repair`가 따라가고(`core.repos.update`),
살아 있는 worktree가 있는 repo · workspace는 지우지 못한다(`먼저 닫거나 거두세요`).

**정기 실행이 낸 run의 판정은 "한 run은 한 번"이어야 한다 — `schedule_fire.judged_at`을 지우지 말 것** (`docs/sdlc/scheduled-runs/` FR-20
개정). core의 `onRunUpdate`는 끝난 run의 **후속 갱신**(확인함·보관 — 인박스에서 대화를 열기만 해도 자동 확인된다)에도 `endedAt`이 있는
run으로 부른다. 그것을 그대로 세면 같은 실패가 열 때마다 또 세어져 멀쩡한 정기 실행이 꺼진다. 반대로 **시작 전에 실패한 run은 `start`가
돌아오기 전에 끝나** 그때는 실행 기록이 아직 없다 — 스케줄러가 기록을 쓴 직후 이미 끝났는지 다시 본다(`judgeIfEnded`). 둘 다 `scheduler.test`
("한 run은 한 번만 센다"·"start가 돌아오기 전에 끝난 run도 센다")와 `index.test`("돌다 실패로 끝나면"·"시작 전에 실패한 run도")가 지킨다.

**root로 도는 리눅스 컨테이너에서 e2e를 돌리려면 `ELECTRON_DISABLE_SANDBOX=1 xvfb-run -a pnpm test:e2e`다** — Chromium은 root에서
샌드박스 없이는 뜨지 않고, 드라이버는 `--no-sandbox`를 넘기지 않는다(환경변수는 그대로 물려받는다). 표시 장치가 없으면 `xvfb-run`이다.
샌드박스를 못 켜고 돌면 창이 뜨지 않아 모든 e2e가 60초 타임아웃으로 하나씩 죽는다 — 결함처럼 보인다.

**홈이 보이는 동안 workspace 이름과 같은 버튼을 두 개 만들지 말 것** (`docs/sdlc/home/` NFR-3). 사이드바의 workspace 버튼 이름이
곧 workspace 이름이라(`{ name: 'e2e-ws', exact: true }`), 준비 단계의 버튼은 `repo 등록`·
`추가`·`폴더 선택`을 부분 문자열로 품지 않는다(`워크스페이스 만들기`·`폴더 연결하기`) — 사이드바 폼과 같은 화면에 선다.
`notifyingWorkspaces`가 `create`도 알리는 이유는 준비 단계다 — 홈에 남은 채 사이드바 폼으로 만든 workspace를 `useHomeSetup`이 알아야 한다. **e2e에서 DB를 직접 고치려면 main의 evaluate에 모듈의 절대 경로를 넘긴다** — 이름으로 `require`하면 그 컨텍스트가
node_modules를 못 본다(`e2e/fixtures.ts`의 `query`).

**창이 여럿이다 — push는 앱 창에만, 바뀜 알림만 모든 창으로 간다** (`docs/sdlc/item-windows/` FR-17~19).
`registerIpc`가 받는 것은 창 하나가 아니라 `Windows`(`getMainWindow`·`getAllWindows`·`openPanelWindow`)다. run 이벤트·큐·
인박스·MCP·요금제는 `getMainWindow`로만, `event:itemChanged`만 전부로 간다. 그 알림은 **core가 저장소를 만드는 자리에서
감싼 래퍼**(`core/changes.ts`)가 낸다 — 감싼 것을 IPC 표면과 MCP `deps`가 같이 받으므로 agent가 고친 것도 창에 보인다.
맨 저장소를 따로 만들어 어느 한쪽에 넘기지 말 것. `markSeen`·충돌로 끝난 쓰기·읽기는 알리지 않고, asset 스캔은 끝날 때
한 번 알린다. 렌더러는 `useItemChanged`(같은 workspace·같은 종류)로 목록을 다시 읽는다 — 테스트의 가짜 클라이언트에
`events.onItemChanged`가 없으면 그 훅을 쓰는 컴포넌트가 전부 던진다.

**새 창은 `electron/windows.ts`의 `createWindow` 하나로 만든다** (FR-14). webPreferences·`setWindowOpenHandler`·
`will-navigate`가 거기서 한 번에 붙는다 — 창을 따로 만들면 가드 하나만 빠져도 그 창이 원격 문서로 넘어가고 preload의
앱 API가 그 문서에 붙는다. `nav-guard.e2e`의 "패널 창"이 실제 창으로 본다. 패널 창의 범위는 렌더러가 보낸 값을 믿지 않고
`core.panelScope`가 검증한다(없는 workspace·남의 repo는 던진다). 해시(`#panel/<kind>/<ws>/<repo|all>`)를 만들고 읽는 것은
`shared/panelWindow.ts` 한 쌍이다.

**앱 창은 OS 제목 표시줄이 없다 — 렌더러의 `.titlebar`가 그 자리다** (`docs/sdlc/code-editor/` FR-1, 2026-10-10). `createMainWindow`만
`frame: customTitleBar()`(`titleBarStyle: 'hidden'` + `titleBarOverlay` — Windows·Linux는 OS가 창 단추를 그 줄 위에 겹쳐 그리고, macOS는
신호등이 왼쪽)를 넘기고 패널 창은 OS 제목 표시줄 그대로다. 세 가지가 조용히 깨진다. (1) **OS 단추의 높이·색은 `shared/titleBar.ts`
한 자리다** — main은 CSS를 못 읽는다. 바탕은 `--bg-canvas`, 기호는 `--text-secondary`와 같아야 하고(다르면 오른쪽 끝에 OS 단추만 다른
색 띠로 보인다) `core/app/titleBar.test.ts`가 CSS를 읽어 비교한다 — `shared/`에 두지 못한 것은 `shared/`가 렌더러 타입 검사에도 걸려
node 모듈을 못 쓰기 때문이다. 토큰을 바꾸면 그 상수도 바꾼다. 테마가 바뀌면 main이 `nativeTheme`의 `updated`로 `setTitleBarOverlay`한다.
(2) **줄은 `-webkit-app-region: drag`다** — 그 안에서 눌러야 하는 것은 전부 `no-drag` 상자(`.titlebar-actions`) 안에 둔다. drag 영역의
요소는 마우스 이벤트를 받지 않는다. (3) **OS 단추는 `page.screenshot`에 찍히지 않는다**(OS가 그린다) — 제목 줄을 보이는 캡처는 창이
놓인 화면 영역을 찍어야 한다. e2e는 `navigator.windowControlsOverlay`(`visible`·`getTitlebarAreaRect`)로 버튼이 OS 단추 바로 왼쪽인지
본다(`code-pane.e2e`) — main의 창 틀을 되돌리면 그것이 빨개진다.

**창을 닫는 것은 React 언마운트가 아니다 — 대기 중인 저장은 `beforeunload`가 흘려보낸다** (FR-15·16a·16b). 디바운스
자동 저장의 "언마운트 때 흘려보내기"는 창 닫기에서 돌지 않아, 예전에는 앱을 끄기 600ms 안에 친 글자를 잃었다. 지금은
`useDebouncedSave`가 창마다 하나인 등록부(`renderer/store/pendingSaves.ts`)에 자기를 올리고(대기 중 **또는 저장이 날아가는
중**), `main.tsx`의 `guardUnload`가 바쁘면 닫기를 미루고 전부 흘려보낸 뒤 `window.close()`한다. **저장 콜백은 실패를
`false`로 돌려준다** — 오류를 스스로 잡아 화면에 두는 save도 결과로는 실패를 알려야 닫기가 멈춘다(충돌 배너가 떠 있을 때도
false다). Provider가 없으면 등록만 안 할 뿐 던지지 않는다 — 그래서 `main.tsx`의 그 줄은 e2e(`panel-window`의 FR-15·16a)가
맡는다. e2e 드라이버는 모든 창의 `dialog`를 받아 닫는다: Playwright가 미뤄진 beforeunload를 대화상자로 보고 처리하려다
"No dialog is showing" 거부를 남기기 때문이다. 창을 "X를 누른 것처럼" 닫으려면 `page.close()`가 아니라 main의
`BrowserWindow.close()`를 부른다(`page.close()`는 기본으로 beforeunload를 건너뛴다).

**macOS Cmd+Q는 저장 대기 중인 창이 있으면 한 번 취소된다** (spec §5-3, 알려진 제약). 창 하나가 `beforeunload`로 닫기를
미루면 Electron은 종료 전체를 취소하고, 그 창은 저장 뒤 스스로 닫히지만 앱은 다시 종료를 시작하지 않는다. Windows의 창
닫기는 `window-all-closed`로 이어져 문제가 없다. macOS로 받는 사람이 생기면 `before-quit`에서 다시 시작하는 길을 본다.

**상세 본문은 읽기로 시작할 수 있다 — e2e와 단위 테스트는 편집칸을 쓰기 전에 `원문 편집`을 누른다** (FR-21). 본문이
있는 항목을 열면 `BodyField`가 마크다운 읽기로 시작해 `textbox '본문'`이 없다. 새로 만든(빈) 항목은 편집으로 시작한다.
discovered asset은 늘 읽기로 시작하고 전환 이름이 `원문 보기`다. 전환 그룹의 이름은 `보기 방식`이다 — `본문`을 품으면
Playwright의 `getByLabel('본문')`이 부분 일치로 그것까지 잡는다. 읽기도 `Markdown`을 그대로 쓴다(asset 본문은 신뢰할 수
없는 입력이다 — 아래 마크다운 항목의 규칙).

**preload 경로는 `../preload/index.mjs`다.** `package.json`에 `"type": "module"`이 있어 electron-vite가 preload를 `.mjs`로 내보낸다. `.js`로 "고치면" **창은 정상적으로 뜨는데 `contextBridge`가 실행되지 않아 `window.oneDesk`가 영원히 `undefined`**가 된다. 흰 창만 보고는 못 잡는다.

**`--output-format stream-json`은 `--verbose` 없이는 실행이 거부된다.** Claude Code 실측 확인.

**Claude Code는 프롬프트를 인자로 줘도 stdin을 읽는다.** 닫지 않으면 3초 대기 후 진행한다. **한 번 돌고 끝나는 호출(슬래시 커맨드 probe·`auth status`·`--version`)은 stdin을 닫아 띄운다.** 대화의 프로세스는 반대다 — `--input-format stream-json`으로 띄워 stdin을 열어 두고 사용자 메시지를 한 줄씩 쓴다. 거기서는 닫는 것이 "내려가라"는 말이다(`docs/sdlc/agent-sessions/` FR-25 — 닫으면 도는 턴을 마치고 끝난다). 그 모드의 claude는 **메시지를 받기 전에는 `init`조차 내지 않는다**(2.1.330 실측) — 띄운 직후의 출력을 기다리면 영영 안 온다.

**Dynamic Workflows는 `claude -p`에서 돌지 않는다.** 헤드리스에는 워크플로 도구가 노출되지 않아 `ultracode` 키워드도 `--effort ultracode`도 무력하다(v2.1.226 실측). one-desk가 띄우는 실행에는 해당 없음.

**생성하는 권한 설정에 `ask`를 절대 넣지 않는다.** 헤드리스에서 물어보면 응답할 사람이 없다 — 멈추든(claude, 실측 기록 없음) 조용히 거부하고 성공으로 끝나든(opencode 1.18.x, 아래 OpenCode 절) 결과가 틀린다. 모든 정책은 `allow` 아니면 `deny`로만 떨어져야 한다. **테스트에서 `ask`를 부분 문자열로 찾지 말 것** — `TaskCreate`·`TaskList`가 `ask`를 품어 멀쩡한 인자에 걸린다. `permission.test.ts`의 `mentionsAsk`가 낱말로만 본다.

**Vite dev 서버는 `127.0.0.1`로 고정돼 있다.** 기본값으로 두면 IPv6 `[::1]`에만 바인딩하는데 macOS는 `localhost`를 양쪽으로 해석해서 Electron이 `ERR_TIMED_OUT`으로 멈춘다. `electron.vite.config.ts`의 `server.host`를 지우지 말 것.

**better-sqlite3는 외래키를 기본으로 끄고 시작한다.** `openDb`의 `pragma('foreign_keys = ON')`이 없으면 스키마의 `onDelete: 'cascade'`가 전부 무효가 된다.

**`pnpm test:e2e`와 `pnpm dev`를 동시에 돌리지 말 것.** `test:e2e`는 `electron-vite build`로 시작하는데, 그 산출물 디렉토리가 `electron-vite dev --watch`가 감시하는 `out/`과 같아서 실행 중인 dev 앱의 main/preload가 e2e용 빌드로 갈아끼워진다. 반대 방향(dev가 떠 있어도 e2e는 정상 동작)은 검증돼 있으니, 손해를 보는 쪽은 항상 dev다. **dev를 끌 수 없으면 작업 트리를 복사한 곳에서 돌린다** — 추적 파일과 새 파일(`git ls-files -co --exclude-standard`)을 다른 디렉토리로 복사하고 `node_modules`만 저장소의 것으로 잇는 접합점(`mklink /J`)을 둔 뒤 거기서 `pnpm test:e2e`를 부른다. 드라이버가 앱 루트를 제 파일 위치에서 뽑으므로(`e2e/driver.ts`의 `APP_ROOT`) 복사본의 `out/`을 쓴다. 치울 때 접합점은 링크만 지운다(`cmd /c rmdir`) — 도구에 따라 재귀 삭제가 접합점을 따라 들어가 저장소의 `node_modules` 내용까지 지운다(Windows PowerShell 5.1의 `Remove-Item -Recurse`가 그렇다). `conversation-timeline`의 리뷰 반영과 마지막 검증이 이렇게 돌았다.

**e2e의 앱 창은 화면 밖에 뜬다 — 도는 동안 사람의 화면을 가로채지 않게 하려는 것이다** (`e2e/background-window.cjs`, 2026-11-04). 전에는 앱을 띄울 때마다
창이 화면 한가운데에 뜨고 11ms 만에 포커스를 가져가(실측) 전체 suite가 도는 5분 동안 다른 일을 못 했다. 드라이버가 Electron의 `-r`로 이 모듈을 앱보다 먼저 실어
`browser-window-created`에서 창을 (-20000, -20000)으로 옮기고 `show`→`showInactive`, `focus`→아무것도 안 함으로 갈아 끼운다 — 제품 코드에 테스트 분기가 없다. 모든 창이
`createWindow`의 `ready-to-show`에서 `win.show()`를 부르는 것에 기댄다. 전체 suite에서 창 86개가 전부 화면 밖이었고 포커스 이동은 0번이었다(EnumWindows 기록).
**렌더러는 멈추지 않는다** — 창을 12초 동안 움직여도 `visible`·rAF 약 121/초·타이머 100%였고 가림 판정을 끄는 스위치를 넣어도 수가 같아 그 스위치는 뺐다.
`e2e/background-window.e2e.ts`가 이것을 고정한다. 창을 눈으로 보며 고칠 때는 `ONE_DESK_E2E_SHOW=1 pnpm test:e2e`다.

**`dev` 스크립트의 `--watch`를 지우지 말 것.** `electron-vite dev`는 `--watch` 없이는 **main과 preload를 시작할 때 딱 한 번만 빌드한다.** 렌더러는 HMR로 즉시 반영되므로 화면은 멀쩡해 보이는데, `core/`나 `electron/`을 고쳐도 앱은 낡은 코드를 계속 돌린다. 2단계에서 어댑터를 고치고도 반영이 안 돼 한참 헤맸다 — `out/main/index.js`의 mtime이 소스보다 오래됐는지 보면 바로 드러난다.

**MCP 서버의 응답은 SSE(`text/event-stream`)다.** `StreamableHTTPServerTransport`가 그렇게 응답한다. `res.json()`으로 바로 파싱하면 깨진다 — 본문을 텍스트로 받아 `data:`로 시작하는 줄을 찾아 그 뒤를 JSON.parse해야 한다. `core/runner/fixtures/fake-claude-mcp.mjs`가 그 패턴이다.

**`vscode://file/...`로는 새 창을 못 연다.** URL 스킴은 마지막으로 쓰던 창을 재사용해 그
폴더를 덮어쓴다 — 보고 있던 작업이 사라진다. URL에 새 창 옵션을 달라는 요청은 아직 열려
있다(microsoft/vscode#141548). 그래서 repo 열기는 CLI의 `--new-window`를 spawn한다.
**Windows에서 PATH의 `code`는 `<설치>in\code.cmd`라 그대로 spawn하면 `EINVAL`이다** —
다행히 그 shim이 부르는 `Code.exe`가 `bin`의 부모에 있어 거기서 유도한다
(`core/editor/vscodeLaunch.ts`). CLI를 못 찾으면 URL로 되돌아간다 — 기존 창에 열리더라도
아무 일도 안 일어나는 것보다 낫다(macOS에서 "Install 'code' command in PATH"를 누른 적
없는 경우).

**`--tools`와 `--allowedTools`는 다른 일을 한다.** `--tools`는 도구 자체를 존재하지 않게 만들어 모델이 시도조차 못 하게 하고, `--allowedTools`는 존재하는 도구를 묻지 않고 승인한다. **MCP 도구는 `--permission-mode`로 자동 승인되지 않는다** — `mcp__<serverName>` 접두사를 `--allowedTools`에 직접 얹어야 하고, 빠뜨리면 agent가 MCP 도구를 전혀 못 쓰는데 실패가 조용하다(`core/runner/adapters/claudeCode.ts`의 `mcpToolPrefixes`).

**할 일 도구는 `TodoWrite`만이 아니다 — `--tools` 화이트리스트에 `Task*` 넷이 있어야 한다.** Claude Code 2.1.280은 기본이 `TaskCreate`·`TaskGet`·`TaskUpdate`·`TaskList`이고 `TodoWrite`는 `CLAUDE_CODE_ENABLE_TASKS`가 false일 때만 켜진다. `--tools`는 이름을 대지 않은 도구를 **존재하지 않게** 만들므로, 넷이 빠지면 읽기 전용·편집 허용에서 할 일 도구가 하나도 남지 않는데 모델은 그런 도구가 있는 줄도 모르니 실패가 조용하다. `TodoWrite`는 구버전·환경변수 경로를 위해 남긴다(`core/runner/permission.ts`의 `READ_ONLY_TOOLS`, `docs/sdlc/conversation-fixes/` FR-15). 빼면 `permission.test.ts`의 "%s에 할 일 도구(Task*·TodoWrite)가 살아 있다"가 빨개진다. CLI가 기본 도구 이름을 또 바꾸면 여기가 가장 먼저 조용히 낡는다.

**agent가 MCP로 만든 데이터는 run이 끝나면 화면에 나타난다.** `useIssues`/`useMemos`가 `onRunUpdate`를 구독해, **같은 workspace의 끝난 run**에 대해 목록을 다시 읽는다. 4단계 설계 §1이 "UI 변경 없음"으로 미뤄뒀던 경계였고, MCP가 실제로 돌기 시작하면서 매번 걸려 해소했다. 같은 run의 후속 갱신(확인함/보관)으로는 다시 읽지 않는다. **`e2e/mcp.e2e.ts`는 화면을 벗어나지 않고 확인한다** — 예전처럼 인박스에 갔다 돌아오면 패널이 다시 마운트돼 구독이 죽어도 통과해 버린다.

**`Run`을 만드는 스프레드는 새 컬럼을 그대로 흘려보낸다.** `hydrate`의
`{ ...row, contextItems }`는 초과 속성 검사를 받지 않으므로, run 테이블에 컬럼을 더하면
그것이 **말없이 `Run`에 실려 IPC로 나간다.** 사용량 아홉 컬럼은 `usage` 하나로 접어
보내는데, 접기만 하고 원본을 빼지 않으면 같은 값이 두 벌 나가고 나중에 누가
`run.inputTokens`를 쓰기 시작하면 출처가 갈린다. 타입은 끝까지 아무 말도 하지 않는다 —
`core/db/repositories/run.test.ts`의 "아홉 컬럼이 Run에 낱개로 새지 않는다"가 그것을 잡는다.

**사용량의 합계와 컨텍스트 점유는 다른 수다.** 토큰 합계로 창 대비 비율을 그리면 도구를
여러 번 쓴 턴에서 **100%를 넘는다.** 점유는 마지막 요청의 프롬프트 크기이고(claude는
`usage.iterations`의 마지막, opencode는 마지막 `step_finish`), **캐시를 빼면 안 된다** —
실측에서 `input_tokens`가 2인데 캐시 읽기 15,428 + 캐시 쓰기 37,917이라 실제 프롬프트는
53,347토큰이었다. 병합 규칙도 그래서 필드마다 다르다(`mergeUsage`): 토큰·비용은 더하고,
모델·컨텍스트는 마지막 non-null이 이긴다. **`iterations`가 없으면 점유는 null이다 — 최상위
`usage`로 폴백하지 말 것**(`docs/sdlc/context-occupancy/`): 최상위는 턴 안의 요청을 전부 더한 값이라
도구를 쓴 턴마다 링이 `>99%`로 튀었다가 가벼운 턴에 떨어졌다. 창 크기도 `modelUsage`의 첫 항목이
아니라 프롬프트를 가장 많이 처리한 모델의 것이다 — 보조 모델(200k)이 앞에 오면 비율이 5배로 부푼다.

**`--effort`는 어느 CLI도 스트림으로 되돌려 주지 않는다.** claude는 `--effort`를,
opencode는 `--variant`를 받지만 `init`에도 `result`에도 그 값이 없다(2026-09-21 실측).
그래서 "무슨 effort로 돌았나"는 **앱이 보낸 값으로만** 알 수 있다 — `run.effort`가 기록의
전부이고 `actual_model` 같은 관측본 컬럼이 없는 이유다. **CLI는 값을 검증하지도 않는다**
(`--effort bogus`도 오류 없이 통과, 2026-09-22 실측) — 화면의 드롭다운이 유일한 가드다.

**`system/init`은 인증도 모델 유효성도 보지 않는다.** 토큰이 하나도 없어도 init은 정상으로
오고 `model`까지 실려 온다(`--bare`로 OAuth·키체인을 막고 실측: 384ms, `claude-opus-5[1m]`).
`apiKeySource: "none"`은 "API 키 환경변수에서 오지 않았다"는 뜻이지 "인증이 없다"가 **아니다**
— 로그인한 경우와 값이 같다. 그래서 준비 상태는 `claude auth status --json`(JSON이 기본 출력,
실측 0.24초, 훅을 타지 않는다)이 먼저 보고, **그것이 `ok`일 때만** init probe를 돌린다
(`core/agent/service.ts`). 이 순서를 뒤집거나 probe만으로 판정하면 **아무것도 못 돌리는
사람에게 초록으로 모델 이름을 띄운다.** **로그아웃한 CLI의 `auth status`는 `loggedIn: false`를 찍고 exit 1로
끝난다**(2.1.296부터, Windows·WSL 실측) — 그래서 파서(`core/agent/auth.ts`)는 종료 코드보다 `loggedIn`을 먼저 본다.
되돌리면 "로그인 필요"가 "인증 확인 불가 (종료 코드 1)"가 되고(v0.30.0까지 그랬다), `auth.test`의 "로그아웃한 CLI가 exit 1로
loggedIn: false를 내도 none이다"가 빨개진다. 모델 이름 역시 검증이 아니다 — 없는 이름 `gpt-9`도
그대로 되돌아오므로 화면은 "이 이름으로 넘어갑니다"까지만 말한다.

**`result`는 `subtype: "success"`인 채로 `is_error: true`가 올 수 있다.** 로그인하지 않고
한 턴을 돌리면 그렇게 온다(exit 1, 답변 텍스트는 `model: "<synthetic>"`의
`"Not logged in · Please run /login"`). **성공 판정에 `subtype`을 쓰지 말 것** — 어댑터는
`is_error`를 본다.

**턴의 성패는 CLI의 보고다 — 종료 코드는 "턴 도중에 죽었는가"로만 남는다** (`core/runner/manager.ts`의 순수 함수
`judgeStatus`, `docs/sdlc/agent-sessions/` FR-4 — `conversation-fixes` FR-12 "종료 코드가 이긴다"를 뒤집었다: 프로세스가 턴이 끝나도
살아 있어 종료 코드가 없다). 순서가 곧 규칙이다: 취소 → `canceled`, 타임아웃 → `failed`, **턴 도중 프로세스가 죽음**(`TurnEnd.kind === 'died'`)
→ `failed`, 그 밖에는 세션이 말한 값 → 그 턴의 `result` 이벤트가 말한 값 → `succeeded`. FR-12가 막던 일(opencode가 `text` 줄마다
합성하던 succeeded가 exit 1을 이긴다)은 합성이 없어져 구조로 사라졌다 — opencode의 끝은 `session/prompt`의 응답이고 `end_turn`만
성공이다(JSON-RPC 오류, 우리가 멈추지 않았는데 온 `cancelled`, `max_tokens`·`refusal`은 failed이고 이유에 그 값이 선다). claude는 그대로
`is_error`다. **타임아웃은 `canceled`가 아니다** — 사용자가 누른 취소와 섞이면 인박스에 "대기 중 취소됨"으로 떠 배지에서 빠진다. 취소와
타임아웃이 겹치면 취소가 이긴다. `run.exit_code`는 턴이 끝날 때 프로세스가 살아 있으면 null이다. `manager.test.ts`의 `judgeStatus`
describe("턴 도중 죽은 프로세스는 종료 코드가 0이어도 failed다"·"턴이 끝났다는 말을 들었으면 프로세스가 살아 있어도 보고대로다")가
고정한다. 실패 이유(`errorMessage`)는 **세션이 실패 이유라고 넘긴 마지막 error 이벤트 → stderr 앞 2000자** 순이다(아래 "실패 이유는"
항목).

**`updatedAt`은 단조 증가해야 낙관적 잠금이 성립한다.** 같은 밀리초 안에 두 번 쓰면 `Date.now()`만으로는 이전 값과 같아져 "그 사이 바뀌었다"를 놓친다. `updateIfUnchanged`의 `buildPatch`는 `Math.max(Date.now(), previousUpdatedAt + 1)`로 반드시 이전 값보다 크게 만든다(`core/db/repositories/issue.ts`·`memo.ts`).

**성공한 저장이 기대값(`expected.current`)을 갱신하지 않으면 두 번째 저장이 자기 자신과 충돌한다.** `IssueDetail`/`MemoDetail`의 `persist()`는 매 성공 응답의 `result.issue.updatedAt`(또는 `memo`)으로 `expected.current`를 다시 세운다 — 안 하면 디바운스로 이어지는 다음 자동 저장이 이미 낡은 `expectedUpdatedAt`을 들고 가 스스로와 충돌 배너를 띄운다.

**`node:path`의 기본 `join`은 실행 중인 OS를 따른다.** macOS에서 `join('C:\\bin', 'claude.exe')`는 `C:\bin/claude.exe`가 되고, posix로 `C:\...`를 PATH 구분자(`:`)로 쪼개면 경로가 두 동강 난다. Windows 경로 규칙을 다루는 코드는 `win32`/`posix` 변형을 **platform 인자로** 골라야 개발 장비에서 검증할 수 있다(`core/runner/executable.ts`). 반대로 **진짜 파일을 만들어 탐색시키는 테스트는 호스트 플랫폼을 그대로 써야 한다** — 실제 경로에 다른 플랫폼 규칙을 씌우면 검증하려던 것과 다른 것을 보게 된다.

**`access(path, X_OK)`는 Windows에서 실행 권한을 보지 않는다.** 파일시스템에 그 개념이 없어 존재 여부(`F_OK`)처럼 동작한다. 그래서 Windows에서는 `PATHEXT` 확장자를 붙인 후보만 만들고 확장자 없는 이름은 아예 제외한다 — 만들면 npm이 Git Bash용으로 함께 까는 sh 스크립트를 실행 파일로 골라버린다.

**`.cmd`/`.bat`는 `shell: true` 없이 spawn하면 `EINVAL`이다**(Node 18.20.2+ / 20.12.2+, CVE-2024-27980). shell을 켜면 인자가 cmd.exe의 인용 규칙을 타고, `terminate`가 죽이는 대상이 cmd.exe 껍데기가 되어 취소가 자식에 닿지 않는다. 그래서 켜지 않고 **preflight가 거부한다** — npm 전역 설치 대신 네이티브 설치 스크립트(`claude.exe`)를 쓰게 안내한다. **예외: opencode는 npm 껍데기를 벗겨 쓴다** (2026-10-02, `core/runner/executable.ts`의 `unwrapNpmShim`). `npm i -g opencode-ai`의 `opencode.cmd`는 node 없이 `"%dp0%\node_modules\opencode-ai\bin\opencode.exe"`를 부르는 껍데기이고 그 `.exe`가 postinstall이 둔 진짜 바이너리라, preflight가 그것을 찾아 직접 띄운다(명시 경로·PATH 탐색 둘 다). `node_modules\` 아래의 `.exe`만 받는다 — JS 껍데기(claude의 npm 설치)에도 `"%dp0%\node.exe"`가 있어 아무 `.exe`나 집으면 node를 agent로 띄운다. 그래서 claude의 `.cmd`는 여전히 거부된다.

**`createWriteStream`의 open은 비동기다 — `error` 리스너가 없으면 앱이 죽는다.** `mkdirSync`가 방금 만든 디렉토리라도 그 사이에 사라질 수 있고, 디스크가 차거나 권한이 막혀도 실패한다. 리스너가 없으면 처리되지 않은 예외가 되어 Electron 메인 프로세스가 통째로 내려간다. `core/runner/logWriter.ts`가 이를 `ErrorSink`로 흘려보내고, 실패한 뒤 `close()`가 매달리지 않게 한다(매달리면 run이 안 끝나 동시 실행 슬롯이 영영 점유된다).

**취소는 먼저 말로 한다 — 트리 종료는 그 말을 듣지 않을 때와 앱 종료의 길이다** (`docs/sdlc/agent-sessions/` FR-8 — `conversation-fixes` FR-18 "취소는 트리 종료"를 좁혔다). 도는 턴의 취소·타임아웃은 claude `interrupt` 제어 요청 / opencode `session/cancel` 알림을 보내고, 5초 안에 턴이 끝나면 **프로세스는 남아 다음 턴을 받는다.** 안 끝나면 아래의 트리 종료로 내리고 다음 턴은 새 프로세스가 세션을 잇는다. 어느 쪽이든 그 턴은 `canceled`다(`interrupt` 뒤의 claude `result`는 `is_error: true`이지만 취소가 이긴다). 프로세스를 내릴 때(유지 시간·서명 변경·대화 끝내기)는 stdin을 닫고 5초를 기다린 뒤 남으면 트리 종료다 — **정리해서 내린 프로세스가 띄워 둔 detached 자식은 남는다**(턴마다 프로세스가 끝나던 때와 같다). `e2e/session.e2e.ts`의 "멈춰도 그 프로세스가 다음 턴을 받는다"가 pid로 본다.

**Windows 취소는 `taskkill /PID <pid> /T /F`로 트리째 죽인다** (`core/runner/terminate.ts`, `docs/sdlc/conversation-fixes/` FR-18). `child.kill()`은 직계만 즉시 강제 종료하므로 Bash 도구가 띄운 손자(dev 서버 등)가 주인 없이 남는다. taskkill이 실패하거나 pid가 없으면(spawn 실패) `child.kill()`로 되돌아가고, Windows 갈래에는 SIGKILL 유예 타이머가 없다(`/F`가 이미 강제다). 플랫폼과 트리 종료 함수는 인자로 주입해 개발 장비에서 두 갈래를 다 본다. **진짜 트리를 죽여 보는 테스트는 손자를 `detached`로 띄워야 한다** — detached가 아닌 손자는 libuv가 부모와 같은 job에 넣어 부모가 죽을 때 같이 죽으므로, 옛 `child.kill()` 코드에서도 테스트가 초록이다(실측). `terminate.test.ts`의 "자식이 띄운 손자 프로세스까지 죽인다"가 그 모양이다.

**앱 종료 경로의 taskkill은 기다려야 한다 — 비동기면 손자가 남는다.** libuv는 detached가 아닌 자식을 "부모가 죽으면 같이 죽는" job에 넣는데 taskkill 자신도 그 자식이다. will-quit의 `core.shutdown()` → `manager.cancelAll()`이 비동기 taskkill만 띄우고 돌아오면 메인 프로세스가 끝나며 taskkill도 함께 죽는다 — 직계 agent는 job 때문에 죽지만, job을 빠져나간 손자(Bash 도구의 dev 서버 등)는 남는다(2026-09-27 실측: 비동기 8/8 생존, 동기 8/8 종료). 그래서 `cancelAll`만 `taskkillTreeSync`를 쓴다. **`cancelAll`은 도는 턴뿐 아니라 놀고 있는 프로세스까지 끝낸다**(`pool.disposeAll('kill-sync')`, agent-sessions FR-10 — `manager.test`의 "턴을 끝내고 놀고 있는 프로세스의 손자도 돌아오기 전에 죽인다"). **일반 취소에 동기판을 쓰지 말 것** — 아래 `execFileSync` 함정 그대로 MCP 서버가 멈춘다. `manager.test.ts`의 Windows 전용 테스트 "돌아오기 전에 agent가 띄운 손자까지 죽인다 — 앱이 곧바로 끝나도 남지 않는다"가 **돌아온 순간 손자가 이미 죽어 있는지**로 고정한다(기다려서 확인하면 비동기판도 통과한다).

**실패 이유는 세션이 인정한 error 이벤트만 된다** (`TurnSink.event(e, failureReason)`의 둘째 인자 — 예전의 `AgentAdapter.errorEventsAreFailureReasons`). error 이벤트의 뜻이 agent마다 다르다: opencode 세션은 JSON-RPC 오류와 `end_turn`이 아닌 `stopReason`을 error 이벤트로 내며 실패 이유로 넘기고, claude의 error는 init의 MCP 연결 경고뿐이라 넘기지 않는다. 넘기면 사내 프록시 환경처럼 MCP 경고가 늘 붙는 곳에서 **다른 이유로 실패한 run이 전부 "MCP 서버에 연결하지 못했습니다"로 기록된다** — stderr의 진짜 원인이 가려진다. spawn 오류(`ENOENT` 등)는 어댑터와 무관하게 늘 실패 이유다. 실행 서비스가 흘리는 `preEvents`의 error(맥락 파일을 못 읽었다는 알림 — run을 실패시키지 않는다)는 후보가 아니다(`manager.test.ts`의 "실행 전에 흘린 error(preEvents)는 실패 이유가 되지 않는다"). 성공한 run에서는 error 이벤트가 있어도 `errorMessage`를 비워 둔다.

**Windows에서 가짜 CLI는 spawn조차 되지 않는다 — run은 `start()`가 resolve되기도 전에 끝난다.** 픽스처가 `.mjs`라 Windows가 직접 실행하지 못해 spawn이 즉시 실패하고, `markFinished`와 그에 딸린 `onRunUpdate`(인박스 push, asset 재스캔)가 **`await core.execution.start(...)` 안에서 이미 다 지나간다.** 그래서 두 가지가 따라온다. 첫째, run 상태는 항상 `failed`다 — `core/index.test.ts`의 run 테스트들이 `succeeded`가 아니라 `endedAt`만 보는 이유다. 둘째, **`start()` 뒤에 만든 파일은 그 run의 재스캔이 영영 못 본다** — "실행 중에 생긴 파일"을 흉내내려면 run을 띄우기 **전에** 써 둬야 한다. macOS에서는 가짜 CLI가 실제로 100ms쯤 돌아 순서가 늘 맞아떨어지므로 **로컬은 초록인데 릴리스 CI만 깨진다**(v0.7.0·v0.7.1 릴리스 빌드가 이것으로 연속해서 깨졌다). 로컬에서 재현하려면 `ONE_DESK_AGENT_PATH`를 없는 경로로 주면 된다.

**그 함정은 e2e에는 해당하지 않는다 — `e2e/driver.ts`가 `ONE_DESK_AGENT_LAUNCHER`로 node를 물린다.** 그래서 **e2e의 run은 두 플랫폼에서 똑같이 성공한다.** 위 항목이 말하는 "항상 `failed`"는 `ONE_DESK_AGENT_PATH`만 세우는 **단위 테스트**(`core/index.test.ts`)의 이야기다. 둘을 섞으면 반대 방향으로 두 번 틀린다: 단위 테스트에 `succeeded`를 못 박으면 macOS에서만 초록이고, e2e에서 "어차피 실패하니까"로 판단을 건너뛰면 실제로는 성공하는 경로를 검증하지 못한다. **단위 테스트에서 run 결과에 기대는 단언은 카테고리를 실제 행에서 다시 계산해 쓴다**(`core/index.test.ts`의 "run이 끝나면 인박스 카운트를 push한다"가 그 모양이다).

**배지가 세는 것과 열었을 때 자동 확인되는 것은 `INBOX_RULES` 한 표의 두 칸이다** (`shared/inbox.ts`, `docs/sdlc/conversation-fixes/` FR-4). core의 `inboxCounts()`는 `badge` 칸을, renderer의 `Dock`은 `clearsOnView` 칸을 본다 — 표를 두 곳에 적으면 **어느 쪽에도 안 걸리는 카테고리**가 생겨 그 대화는 인박스 목록에만 영원히 남는다. `shared/`에 둔 이유가 이것이다. 예전의 한 칸짜리 `ACTIONABLE`에서는 두 판정이 서로의 부정이었지만 **이제 아니다** — 실패·중단은 배지에 세면서 열면 확인된다(2026-09-27 결정). 부정 관계가 풀린 자리는 `inbox.test.ts`의 불변식 둘이 지킨다: **끝난 대화 중** 배지에 세지 않는 것은 반드시 열면 확인되고, 열어 봐도 남는 것은 답변 필요 하나뿐이다(도는 대화의 `running`·`queued`는 예외다 — 위 "도는 대화도 인박스에 온다" 절). **표를 다시 한 칸으로 접지 말 것.** 같은 파일의 `representativeTurn`이 **대화의 상태를 정하는 한 함수**다 — 시작하지 못하고 취소된 턴을 건너뛴 가장 최근 턴이고, core의 인박스·배지(`lastTurnsOf`)와 renderer의 도크 목록(`Conversation.state`)이 같이 쓴다. 따로 적으면 배지와 도크가 다른 턴을 본다. `inboxCategory`·`representativeTurn`이 `Run`이 아니라 `{ status, needsAnswer }`·`{ status, startedAt }`만 받는 것도 의도다 — `inboxCounts`의 슬림한 select가 그대로 들어가야 `assembled_prompt`를 나르지 않는다.

**자동 확인을 `Dock`의 `selected`나 마운트 effect에 걸지 말 것.** `pickedId`가 null이면 `selected`는 `openConversations[0]`으로 떨어지므로, **도크를 열기만 해도** 최근 대화가 조용히 인박스에서 내려간다 — 사용자는 그 대화를 본 적이 없다. 목록 줄의 클릭 핸들러(`pick`)에만 건다. 되살리면 `Dock.test`의 "마운트만으로는 찍지 않는다"·"focusConversationId로 열려도 찍지 않는다"가 빨개진다.

**`Conversation`의 턴 셋은 서로 다른 질문의 답이다 — `last`를 상태로 쓰지 말 것** (`renderer/conversation.ts`, `docs/sdlc/conversation-fixes/` FR-3·FR-11). `last`는 가장 최근에 **만든** 턴(목록 줄의 시각·repo), `state`는 대표 턴(`representativeTurn` — 답변 필요·자동 확인), `active`는 멈출 턴(running, 없으면 pending, 없으면 null)이다. **목록 줄의 상태 점은 표시용으로 `conv.active ?? conv.state`를 그린다**(2026-09-27 결정 — conversation-fixes spec §7-3을 `conversation-timeline` spec FR-45 다듬음이 풀었다) — 대표 턴만 그리면 앞 턴이 도는 동안 이어 보낸 예약이 점을 "대기 중"으로 만들어, 대화록·헤더는 실행 중이라는데 목록만 기다린다고 한다. **표시만 그렇다** — 답변 필요 표시와 자동 확인은 계속 `state`다(배지를 세는 core와 같은 턴이어야 한다). 되돌리면 `Dock.test`의 "도는 턴이 있으면 예약이 걸려 있어도 점은 실행 중이다"가 빨개진다. 예전에는 전부 `last`였다: 예약이 있으면 도크 헤더의 취소가 예약을 겨눠 **실행 중인 턴을 멈출 버튼이 없었고**, 예약을 취소하면 마지막 턴이 canceled가 되어 버튼이 사라졌다. 지금 멈추는 자리 셋(입력부 `중지`·대화 헤더 `이 대화의 실행 멈추기`·상태 줄 `실행 중인 턴 멈추기`)은 **running일 때의 `active`만** 겨누고, 예약은 입력칸 위 칩의 `예약 취소`, 슬롯을 기다리는 첫 지시는 상태 줄의 `대기 취소`다. **이름이 같으면 같은 턴이다** — 멈추는 셋의 이름에 "취소"를 넣지 않은 것은 예약·대기의 "취소"와 부분 일치로도 갈리게 하려는 것이다. `Dock.test`의 "예약이 걸린 대화에서 중지·멈추기는 도는 턴을, 예약 취소는 예약을 겨눈다"·"예약을 취소해 마지막 턴이 끝났어도 도는 턴이 있으면 중지가 남는다"가 고정한다. 자동 확인은 `INBOX_RULES[inboxCategory(conv.state)].clearsOnView`와 `conv.state.endedAt`을 본다 — 예약이 기다리거나 도는 턴이 있으면 끝난 대화가 아니다.

**workspace가 바뀌면 도크의 선택은 렌더 중에 처음으로 돌린다 — effect가 아니다** (FR-22). `view`·`pickedId`·`renaming`·`actionError`를 이전 `workspaceId`와 비교해 렌더 중에 맞춘다(React의 "prop이 바뀌면 state 조정" 패턴). effect면 옛 선택과 새 workspace가 함께 그려지는 한 프레임이 생긴다. 끝낸 대화 펼침(`showClosed`)은 선택이 아니라 보기 취향이라 두고 간다. `App`의 `focusConversationId`는 **한 번 쓰면 치운다** — Dock의 필수 prop `onFocusConsumed`가 그 배선이다. 선택 prop이면 `App`의 한 줄을 지워도 조용히 컴파일되고, 그러면 다른 화면에 갔다 올 때마다 그 대화로 끌려간다(`App.test`의 "\"대화 열기\"는 한 번만 연다"). 의존성 배열에 `onFocusConsumed`를 넣지 말 것 — `App`이 매 렌더 새 함수를 넘겨 치워지기 전 렌더마다 다시 연다.

**로그 되살리기는 교체가 아니라 seq 병합이다 — 그리고 `readLog`는 비동기다** (FR-19). `useRunEvents`는 턴을 펼칠 때(`Transcript`의 펼친 몸통 — 접힌 턴은 로그를 읽지 않는다, 아래 항목) `runs.readLog`를 부르는데, 그 응답이 오는 사이 `onRunEvent` push가 계속 들어온다. 스토어의 `hydrate`가 목록을 통째로 바꾸면 그 사이 도착한 이벤트가 지워진다. 그래서 seq로 합치고 중복 seq는 하나만 남긴다(`runEvents.test`의 "로그를 읽는 사이에 push된 이벤트를 지우지 않는다"). 병합한 뒤에는 push와 같은 창(`RUN_EVENT_WINDOW`)을 건다 — 예전에는 병합에 상한이 없어 되살린 로그를 전부 들고 있었지만, 도구 출력·hunk가 실리면서 이벤트 하나가 수십만 자일 수 있게 됐다(`conversation-events` FR-31, 아래 창 항목). `readLog`는 `fs/promises`로 읽는다 — 메인 프로세스에 MCP 서버가 같이 있어 긴 로그를 동기로 읽는 동안 IPC와 agent의 MCP 호출이 전부 멈춘다(위 `execFileSync` 함정과 같은 뿌리). 파일이 없으면(ENOENT) 빈 배열이고 그 밖의 읽기 실패는 던진다 — 삼키면 로그가 원래 없던 run처럼 보인다.

**대화 이름을 비우고 저장하면 파생 제목으로 돌아간다** (FR-21, lifecycle FR-14). `RenameField`는 기본이 "빈 이름 = 취소"라 붙인 이름을 지울 길이 없었다. `allowEmpty`를 대화 이름 칸(목록 줄과 대화 헤더 — 편집 state는 Dock의 `renaming: { id, where }` 하나라 한 번에 한 자리뿐이다)에서만 켜 `rename(root, '')`를 부른다 — IPC 시그니처가 string이고 저장소가 빈 문자열을 null로 저장한다. 이름이 없던 칸을 그대로 닫으면 여전히 취소다. 같은 컴포넌트를 쓰는 workspace(`Sidebar`)·repo(`RepoStrip`) 이름에는 켜지 않는다 — 비우면 되돌아갈 파생 이름이 없다.

**`run.title`·`run.closed_at`은 뿌리 행에서만 의미가 있고 타입은 그것을 지켜주지 않는다.** 이어지는 턴의 행에도 컬럼이 있고 null일 뿐이다. 저장소의 `close`/`rename`이 `assertRoot`로 던지는 것이 유일한 방어선이다 — 조용히 엉뚱한 행에 찍히면 화면에서 영영 드러나지 않는다. 읽는 쪽도 같다: `groupConversations`는 뿌리를 **id로 찾는다**(`ordered[0]`이 아니다). 가장 오래된 행이 뿌리라는 것은 "목록이 그 대화의 모든 턴을 담고 있다"에 얹힌 가정이고, `runs.list`에 개수 제한이 붙는 날 조용히 null이 된다.

**도크 줄의 제목은 지시가 아니라 담은 맥락에서 온다.** e2e가 프롬프트 문자열로 줄을 찾으면 못 찾는다 — 이슈를 담은 대화의 제목은 그 이슈 이름이다(`core-loop.e2e.ts`·`conversation.e2e.ts`가 이것으로 한 번 깨졌다). 그리고 **제목으로 개수를 세지 말 것**: 줄 끝 액션의 접근성 이름이 `<제목> 이름 바꾸기`·`<제목> 대화 끝내기`라 제목 문자열은 줄 하나당 세 번 걸린다. 개수는 `.dock-conv`로, 제목 확인은 `.dock-conv-title`로 한다.

**`shared/`의 테스트는 `vitest.config.ts`의 include에 넣어야 돈다.** 프로젝트가 core(`core/**`)와 renderer(`renderer/**`) 둘뿐이라, `shared/x.test.ts`를 만들면 **어느 쪽에도 안 걸려 실행되지 않은 채로 통과한 것처럼 보인다.** 같은 파일의 renderer include 주석이 경고하던 그 함정이다 — 지금은 core 프로젝트가 `shared/**/*.test.ts`도 함께 잡는다.

**Windows는 열린 핸들이 있는 파일을 지우지 못한다 — 테스트가 연 DB는 반드시 닫아야 한다.** POSIX는 열려 있는 파일도 unlink되므로 macOS·Linux에서는 핸들을 흘려도 `rmSync`가 조용히 성공한다. Windows에서만 `EBUSY: resource busy or locked`로 죽고, **그래서 로컬은 전부 초록인데 릴리스 CI의 Windows 잡에서만 터진다**(v0.2.0 릴리스가 실제로 이렇게 한 번 깨졌다). `openDb`는 핸들을 돌려주지 않는 것처럼 보이지만 반환한 drizzle 인스턴스의 `$client`가 그것이다 — `core/db/open.test.ts`의 기존 테스트들이 이미 `db.$client.close()`를 쓰고 있으니 그 패턴을 따를 것. **Node의 `fs` 스트림은 이 함정에 걸리지 않는다** — libuv가 파일을 `FILE_SHARE_DELETE`로 열어, 닫지 않은 `WriteStream`이 있어도 Windows 11에서 `rmSync`가 성공한다(2026-09-27 실측). 그래서 "임시 디렉토리가 지워지는가"로는 로그 writer를 닫았는지 검증하지 못한다 — `manager.test`는 `createRawLogWriter`를 `vi.mock`으로 감싸 close가 **끝났는지**를 직접 기록한다(`conversation-events` plan 3단계의 완료 확인이 이것으로 바뀌었다).

**`productName`이 사용자 데이터 위치를 정한다 — `appId`가 아니다.** Electron은 `userData`를 `appData` + 앱 이름으로 만들고 앱 이름은 `productName`을 우선한다. `electron-builder.yml`의 `productName: one-desk`를 보기 좋게 바꾸면 기존 사용자의 DB 디렉토리를 앱이 더 이상 보지 않는다.

**Windows 포터블 exe는 실행마다 새 임시 폴더에 푼다 — `portable.unpackDirName: true`를 지우거나 `false`로 "고치지" 말 것**
(`docs/sdlc/portable-unpack/`, 2026-10-15). 래퍼는 앱(약 430 MB)을 TEMP에 풀어 띄우고, 풀기 전과 앱이 끝난 뒤 그 폴더를 지운다.
기본값(빌드마다 고정된 이름 하나)이면 앱이 떠 있는 동안 같은 exe를 다시 실행했을 때 두 번째 래퍼가 떠 있는 앱의 폴더를 비워,
열려 있지 않은 파일(`wsl-launcher.sh`·`mcp-bridge.mjs`·node-pty의 `.node`)이 쓰는 중에 사라졌다 — v0.26.2의 WSL 대화가
`cannot open …/wsl-launcher.sh`로 실패했고, MCP는 조용히 빠졌다. **문서와 달리 `false`는 기본값과 같다**(electron-builder 26의
`NsisTarget.js` — `true`만 `$PLUGINSDIR\app`을 남긴다). `core/app/portableUnpack.test.ts`가 yml·`NsisTarget.js`·`portable.nsi`를
읽어 지킨다. 그 대가로 비정상 종료(래퍼가 먼저 끝남)가 남긴 `nsXXXX.tmp`(1 GB 가까이)는 다음 실행이 지운다(`removePortableLeftovers`) —
`app\one-desk.exe`가 **지워지는** 폴더만이다(실행 중인 실행 파일은 Windows가 못 지우게 한다 — 그것이 "돌고 있지 않다"의 판정이다).
**그 정리의 파일 함수는 `original-fs`여야 한다** — Electron의 `fs`는 `.asar`를 폴더로 보여 줘 `rm`이 `app.asar`를 못 지운다(실측).
일반 Node의 단위 테스트는 그것을 못 보므로 필수 인자다. 포터블 exe를 몰아 확인하려면 래퍼에 `--remote-debugging-port`를 넘기고
CDP로 붙는다(래퍼는 받은 인자를 앱에 넘기고, 데이터 폴더는 `ONE_DESK_USER_DATA`로 따로 둔다).

**MCP는 stdio로 간다 — HTTP가 아니다.** claude가 `core/mcp/bridge.mjs`를 자식 프로세스로 띄우고 표준입출력으로 JSON-RPC를 주고받으면, 브리지가 그것을 앱 안의 HTTP 서버로 중계한다. **HTTP로 직접 붙던 시절에는 사내 프록시가 루프백 요청을 403으로 막아 그 환경에서 아예 못 썼다** — 같은 포트에 `curl`은 401을 받는데 agent만 실패하는 증상이었다. Node의 `http`/`fetch`는 `HTTP_PROXY`를 자동으로 쓰지 않으므로 브리지는 통과한다. **브리지는 멍청한 파이프다** — 권한 게이팅과 도구 등록은 전부 서버에 남는다. **예외는 하나, SSE 본문에서 응답을 고르는 것이다** (`docs/sdlc/conversation-fixes/` FR-20). 서버는 응답 앞에 알림을 먼저 보낼 수 있는데 첫 `data:` 줄만 넘기면 claude가 알림을 응답으로 받고 진짜 응답은 버려진다. 그래서 이벤트 단위로 가르고(여러 줄 data·CRLF 포함) **요청 id가 같고 `method`가 없는** 메시지를 한 줄로 다시 직렬화해 보낸다. 맞는 것이 없으면 그 id로 JSON-RPC 오류를 돌려준다 — 알림을 응답 대신 넘기면 claude가 영영 기다린다. 알림과 서버발 요청은 stdio 쪽으로 전달하지 않고 버린다(서버가 sampling·elicitation·progress를 쓰기 시작하면 전달 경로가 필요하다). `bridge.test.ts`의 "응답 앞에 온 알림을 건너뛰고 요청 id와 같은 응답을 돌려준다"가 고정한다.

**브리지는 `extraResources`로 나간다.** 번들되지 않는 원본 `.mjs`이고, `command`는 Electron 바이너리에 `ELECTRON_RUN_AS_NODE=1`이다(패키징된 앱에 독립 `node`가 없다). asar 안에 두지 않는다 — asar 내부 경로를 자식 프로세스로 실행할 수 있는지가 플랫폼마다 미묘하다.

**사내 프록시가 잡힌 환경에서는 루프백을 예외로 못박아야 한다.** MCP 서버는 항상 `127.0.0.1`인데 `NO_PROXY`에 루프백이 빠져 있으면 agent의 MCP 요청이 프록시로 나가 30초 뒤 타임아웃으로 죽는다. **같은 포트에 `curl`은 401을 받는데 agent만 못 붙는 증상**으로 나타난다 — 그게 이 원인을 가리키는 신호다. `claudeCode.ts`의 `withLoopbackBypass`가 기존 값을 보존하며 `127.0.0.1`·`localhost`·`::1`을 더한다. NO_PROXY는 목적지만 정하므로 원격 호출에는 영향이 없다.

**claude는 프롬프트의 `@경로`를 도구 권한 밖에서 펼친다 — 조립기의 중화를 지우지 말 것** (`docs/sdlc/input-triggers/`
spec §6 실측, claude 2.1.283). `--tools ""`로 도구를 하나도 주지 않아도, `@`가 줄머리이거나 공백류(탭 포함) 바로
뒤면 그 파일을 읽어 첨부로 넣고, `@../x`·절대 경로로 **repo 밖**까지 읽는다. `<context>` 태그 안이든 `&lt;` 뒤든
마찬가지다. `x@…`·`(@…`·`"@…`는 펼치지 않고, `＠`(U+FF20)·`&#64;`도 펼치지 않는다. 그래서 두 겹이다: 지시문은
`shared/mentions.ts`의 `rewriteMentions`가 해석된 멘션의 `@`만 떼고 나머지 멘션의 `@`를 `＠`로 바꾸고, 맥락
본문은 `assemble.ts`의 `esc`가 모든 `@`를 `&#64;`로 바꾼다. **멘션의 경계(`(^|\s)@`)를 좁히면 중화에 구멍이
난다** — 그 경계가 claude가 펼치는 조건 그대로다. `ONE_DESK_REAL_CLI=1 pnpm test realCli`의 `core/files/realCli.test.ts`가
진짜 claude로 이것을 본다(중화를 끄면 repo 안팎의 비밀 문장을 둘 다 답한다 — 실측). opencode `run`은 `@`를 펼치지 않는다.

**`@` 피커와 보낼 때의 해석은 같은 목록 함수를 쓴다** (`core/files/list.ts`의 `listRepoFiles`). 따로 두면 피커에
없는 `.env`가 손으로 치면 실린다. 해석은 캐시가 아니라 **새 목록**이다(피커를 연 뒤 만든 파일도 잡는다). 파일
읽기는 `core/files/read.ts` 하나이고, repo 밖 판정은 **양쪽 realpath**다 — 정규화한 문자열만 보면 루트 안의
junction/심링크가 밖을 가리키는 것을 못 막는다. `..` 검사 테스트는 **없는 이름**으로 해야 한다 — 임시 폴더에 우연히
있는 이름이면 realpath 검사가 대신 막아 `..` 검사를 지워도 초록이었다(실측). `file` 맥락이 요청(`ContextItemRef`)으로
오면 core가 거부한다 — "다시 보내기"가 `file` 항목을 걸러 보내는 이유다. git이 아닌 repo에서는 `@`가 아무것도
싣지 않는다(폴백으로 디렉토리를 훑지 않는다 — `.gitignore`를 못 따른다).

**에이전트의 Bash 도구로 소스를 쓸 때 역슬래시 두 개가 하나로 접힌다** — heredoc·python 인라인으로 쓴 TS에서
`'C:\\Windows'`가 `'C:\Windows'`가 되어 `\W`가 이스케이프로 먹혔다(input-triggers 구현 중 실측). 역슬래시가 든
소스는 Write/Edit 도구로 쓴다.

**`execFileSync`는 이벤트 루프를 막는다 — 같은 프로세스의 서버를 죽인다.** MCP 서버가 붙어 있는 테스트에서 CLI를 동기로 띄우면 서버가 연결을 하나도 받지 못해 클라이언트가 30초 타임아웃으로 죽는다. **제품이 멀쩡한데 `status: failed`가 나온다.** 실제로 이 함정에 빠져 존재하지 않는 결함을 한참 쫓았다 — `core/mcp/realCli.test.ts`가 비동기 `spawn`을 쓰는 이유다.

**픽스처에 서버 이름을 리터럴로 박지 않는다.** `fake-claude-mcp.mjs`가 `.mcpServers.onedesk`를 하드코딩하고 있어서 `MCP_SERVER_NAME`을 바꾸자 `cfg`가 `undefined`가 되고 e2e가 통째로 깨졌다. **단위 테스트 412개는 전부 초록이었다.** 지금은 `Object.values(...)[0]`로 유일한 값을 집는다.

**ad-hoc 서명(`identity: '-'`)은 hardened runtime의 라이브러리 검증에 걸린다.** Team ID가 없어 Electron Framework조차 로드되지 않고 앱이 아예 안 뜬다 — `build/entitlements.mac.plist`의 `com.apple.security.cs.disable-library-validation`이 그것을 푼다. **설정이 문법에 맞는 것과 앱이 열리는 것은 다르다** — DMG를 실제로 열어봐야만 드러난다.

**asset의 동일성 키는 `(workspace_id, file_path)`다 — `repo_id`를 넣지 말 것.** 글로벌 asset은 `repo_id`가 NULL인데 SQLite가 유니크 인덱스에서 NULL을 서로 다르게 취급한다. 키에 `repo_id`가 남아 있으면 스캔마다 같은 글로벌 skill이 새 행으로 쌓이는데, 목록이 조금씩 길어질 뿐 오류가 없어 한참 모른다. **저장소의 조회도 같은 키를 봐야 한다** — `eq(asset.repoId, null)`은 SQL에서 `repo_id = NULL`이 되어 절대 참이 되지 않으므로, 글로벌이 매번 INSERT를 시도하다 유니크 인덱스에 걸려 스캔이 통째로 죽는다. authored는 `file_path`가 NULL이라 여전히 여러 개 만들 수 있다.

**repo 경로를 바꾸면 그 아래 asset의 `file_path`가 전부 달라진다** — 동일성 키가 그것이라, 아무것도 안 하면 옛 행이 "없음"으로 남고 재스캔이 새 행을 쌓아 **목록이 조용히 두 벌이 된다.** 그래서 `repo.update`는 `asset.moveAssetPathPrefix`로 그 repo의 `file_path`를 **같은 트랜잭션에서** 새 접두사로 옮기고(행은 그대로 — 과거 run이 첨부한 기록이 id로 이어진다), core가 그 뒤에 재스캔한다. 치환은 경로 경계에서만 맞는다(`/tmp/api`가 `/tmp/api2`를 끌고 가지 않는다). 글로벌 행은 `repo_id`가 NULL이라 `eq(asset.repoId, repoId)`에 걸리지 않는 것이 **의도다** — `isNull`이나 `or`로 넓히면 글로벌이 딸려 온다. 설계 `docs/sdlc/settings-screen/spec.md` FR-9.

**`createSettingRepository`와 `CoreOptions`는 `homeDir`를 필수로 받는다.** 글로벌 경로의 기본값이 홈 기준인데 `core/`에서 `os.homedir()`를 부르면 **테스트가 개발자의 실제 홈을 훑어** 사람마다 결과가 달라진다. 선택 인자로 바꾸지 말 것 — 빠뜨리면 글로벌 경로가 조용히 비고, 그게 이 기능이 고치려던 증상 그 자체다.

**`core/index.ts`에서 `settings`는 `assetService`보다 먼저 선언해야 한다.** asset 서비스의 `globalRoots`가 `settings`를 닫아 잡는데, repo가 하나도 없는 workspace에서는 부팅 스캔이 같은 틱에 그 함수를 불러 **TDZ 오류**가 난다.


**스캔은 `authored` 행을 건드리면 안 된다.** `source`로 갈라 보지 않으면 앱에서 쓴 asset이 첫 스캔에 전부 "없음"이 된다 — 파일이 없으니 당연히 안 보인다. 같은 이유로 화면의 "없음" 판정도 `source === 'discovered'`를 먼저 본다.

**사라진 asset은 어떤 run에도 담긴 적 없을 때만 지운다** (`docs/sdlc/asset-missing/`, 2026-09-28 — 예전에는 전부 남겼다). 담긴 적 있는 것은 과거 run의 기록이 끊기지 않게 남기되(전체 설계 §232) 목록에서 빼고 접힌 `사라진 파일 N` 토글 안에서만 보인다. 전부 남기던 동안은 폴더 이름을 바꾼 skill이 옛 이름·새 이름 두 줄로 보였다. `pruneUnusedMissing`의 "담긴 id" 서브쿼리는 **`item_id IS NOT NULL`을 걸어야 한다** — `NOT IN (…, NULL)`은 참이 되지 않아 NULL 행 하나가 정리를 통째로 멈춘다. **repo 루트가 없으면 그 repo는 정리하지 않는다**(드라이브를 뺀 것일 수 있다).

**한 번의 스캔은 시각 하나를 찍는다 — 배치마다 `Date.now()`를 따로 찍지 말 것.** 화면의 "없음"은 그 workspace에서 가장 최근에 본 `lastSeenAt`보다 오래된 discovered asset이다(엄격 비교). `scanWorkspace`가 repo 하나·글로벌 루트 하나마다 시각을 새로 찍으면, 먼저 훑은 repo의 asset이 나중에 훑은 글로벌보다 몇 ms 오래돼 **방금 본 파일에 "없음"이 붙는다.** 글로벌 skill이 많은 장비일수록 걷는 데 1ms를 넘겨 잘 나고, 단위 테스트는 임시 디렉토리가 작아 시각이 같아져 조용히 초록이다 — `core/assets/service.test.ts`는 그래서 `Date.now`를 호출마다 1ms씩 흐르는 시계로 바꿔 결정적으로 잡는다. `scanRepo`(등록·경로 변경)는 그 repo만 훑는 부분 스캔이라 이 규칙 밖이다 — 그 뒤에는 같은 workspace의 나머지(글로벌 포함)가 상대적으로 오래돼 다음 전체 스캔까지 "없음"으로 보일 수 있다. 설계 §3-2("등록할 때 — 그 repo만")가 정한 것이라 코드에서 바꾸지 않았다.

**`core.repos.create`는 스캔을 await한다 — 이 `await`는 어떤 테스트도 고정하지 못한다.** 기다리지 않으면 화면이 목록을 다시 읽는 시점에 스캔이 아직 안 끝나 있어 방금 등록한 repo의 asset이 새로고침 전까지 안 보인다. 그런데 스캔이 워낙 빨라 e2e는 `await`를 빼도 통과한다(실측). 지우지 말 것 — 통과는 경합에서 이긴 것이지 옳아서가 아니다.

**asset 목록은 repo 목록이 바뀌면 다시 읽어야 한다.** `useAssets`가 `repoKey`(repo id를 이어붙인 문자열)를 의존성으로 받는 이유다. 이것이 빠지면 repo를 등록해도 asset이 화면에 나타나지 않는다 — 실제로 e2e가 여기서 걸렸다.

**asset 본문은 신뢰할 수 없는 입력이다.** 외부 repo의 SKILL.md를 그대로 화면에 그리고 프롬프트에 싣는다. 조립기는 반드시 이스케이프하고, 화면은 평문으로 그린다. 마크다운은 agent 답과 상세 본문의 읽기 화면(`BodyField`, `item-windows`)에 붙었다 — 둘 다 `renderer/components/Markdown.tsx`를 쓴다(아래 마크다운 항목). 규칙을 우회하는 렌더러를 따로 두지 말 것. 렌더링에 구멍이 있으면 그 스크립트가 preload의 앱 API로 `runs.start({ permission: 'full' })`을 부를 수 있다.

**OpenCode는 설정을 병합하고, 우리가 이길 수 없는 자리가 있다.** (1.x 방언의 이야기다 — 2.x는 위의 규칙 목록이다.) 우선순위는 `OPENCODE_PERMISSION` 환경변수 > 프로젝트 `opencode.json` > `OPENCODE_CONFIG`가 가리키는 파일 > 전역 설정이고, `permission` 안에서 키 단위로 합쳐진다. **`"*"`는 구체 키를 이기지 못한다** — 소스 우선순위와 무관하게 구체적인 키가 와일드카드를 이긴다. 그래서 권한은 파일이 아니라 환경변수로 넘기고 알려진 키 15개를 전부 명시한다. 이름을 대지 않은 키는 남의 설정 값이 그대로 산다. **읽기 전용·편집 허용은 one-desk MCP 도구만 하나 더 연다** — `` `${MCP_SERVER_NAME}_*`: "allow" ``(`core/runner/permission.ts`, agent-proposals spec §8의 6). OpenCode는 MCP 도구를 `<서버>_<도구>`로 부르고 `"*": "deny"`가 그것까지 모델에게서 지운다(1.18.30 실측). 키는 서버 이름에서 만든다 — 리터럴로 적으면 서버 이름을 바꾼 날 조용히 닫힌다. 다른 MCP 서버는 열지 않는다. 키 모양을 바꾸면 `ONE_DESK_REAL_CLI=1 ONE_DESK_REAL_OPENCODE_MODEL=opencode/big-pickle pnpm test realOpencode`(기본 read_only, `ONE_DESK_REAL_OPENCODE_PERMISSION`)로 진짜 CLI에서 본다 — 그 둘째 테스트가 bash가 여전히 막혀 있는지 본다.

**OpenCode는 설정이 잘못돼도 조용히 무시한다.** `OPENCODE_CONFIG`가 없는 파일을 가리켜도, 거기에 인라인 JSON을 넣어도(경로만 받는다), `OPENCODE_PERMISSION`이 깨진 JSON이어도 **종료 코드 0으로 사용자 설정에 그대로 되돌아간다.** 셋 다 결과가 같다 — 사용자 설정의 `ask`가 살아남는다. **1.18.x의 `run`은 그 `ask`를 자동 거부하고 조용히 exit 0으로 끝난다**(남는 것은 도구 실패뿐이다 — 소스 `run.ts` v1.18.30:801-822, 1.18.27과 바이트 동일). 예전에 여기 적혀 있던 "헤드리스 실행이 영원히 멈추고 슬롯을 점유한다"는 틀린 서술이었다(2026-09-27 정정, `docs/sdlc/conversation-fixes/` FR-14). 멈추지 않는 대신 **agent가 그 도구를 못 쓴 run이 성공으로 기록되고** 사용자는 이유를 알 길이 없다. `opencodeAdapter.verifyRunnable`이 실행 직전에 해결된 설정을 다시 읽어 `ask`가 남았는지 보는 이유이고, 그것을 실행 전의 명시적 실패로 바꾸므로 그 검사는 여전히 선택이 아니다.

**OpenCode 2.x의 권한 규칙은 두 자리에 넣고 agent를 못박는다 — 한 자리만 빠져도 프로젝트 설정이 읽기 전용을 연다**
(`docs/sdlc/opencode-v2/` spec 0-1·FR-5·6, 진짜 2.0.18·2.3.2 실측). 2.x는 규칙이 순서 있는 목록이고 **뒤가 이긴다.** 붙는 순서는
agent 기본값 → 프로젝트 최상위 `permissions` → 환경변수 최상위 → **프로젝트 `agents.<id>.permissions`** → 환경변수 `agents.<id>` →
agent 꼬리다. 그래서 환경변수의 최상위에만 `* deny`를 넣으면 프로젝트의 `agents.build.permissions: [shell allow]`가 그 뒤에 붙어 셸이
열리고, `default_agent`로 다른 agent를 지정하면 우리 규칙이 없는 agent로 돈다(둘 다 파일이 만들어지는 것까지 실측). `opencodeV2Config`의
`agents.build`를 빼거나 세션의 `mode=build`(`session/new`·`session/load` 뒤에 **늘** 보내는 `session/set_config_option` — agent-sessions
FR-13. 예전의 `--agent build`다)를 빼면 `permission.test`·`acpSession.test`의 "세션을 연 뒤 mode=build를 보내고 나서야 프롬프트를 보낸다"·가짜 CLI(exit 2)·`realOpencode`의
3·4번이 빨개진다. 조용히 깨지는 것 여섯 — **(2)·(5)·(6)의 `run` 이야기는 지금 이렇게 읽는다**: 프로세스는 `acp`라 `--standalone`이 필요한 것은
조회(`auth list`·`models`·`debug agents`)뿐이고, 없는 세션은 `session/load`가 거부하며(`api session.get`으로 미리 보지 않는다), 줄의 모양은
ACP의 것이다(호출 id `toolCallId`, 세부는 `rawOutput.metadata` **한 겹**). `verifiable`도 턴마다가 아니라 프로세스를 띄울 때와 설정 지문이
바뀌었을 때 다시 읽는다. (1) **규칙의 `ask`와 좁힌 resource는 샌다** — `* * ask` 아래에서 `exit 3`이 묻지
않고 실행됐다(셸이 명령에서 resource를 못 뽑으면 볼 규칙이 없다). action 전체를 `deny`하면 도구가 모델에게서 사라진다 — 그래서
`OpencodeRule`의 타입에 `ask`가 없고 resource가 리터럴 `'*'`다. (2) **`--standalone`을 빼면 2.x가 백그라운드 서비스를 띄우고 남긴다** —
run뿐 아니라 `auth list`·`models`·`debug agents`·`api`도 그렇다(`--version`만 무관). 서비스에 붙은 조회는 **서비스가 뜰 때의 환경**으로
답해 우리 환경변수를 보지 않는다. (3) **`debug agents`가 `Unrecognized flag: --standalone`으로 거부하면 "확인할 수 없는 바이너리"다**
(`capabilityOf` — 2.0.18). 다른 실패를 그것으로 치지 말 것: 시간 초과 한 번이 읽기 전용을 막거나 진짜 오류가 "전체 허용만"으로 뭉개진다.
`unverifiable`만 (경로, 크기, mtime)으로 기억하고, `verifiable`은 턴마다 다시 읽는다(프로젝트 설정이 턴 사이에 바뀐다 — OpenCode 턴마다
1.4~1.8초). (4) **MCP 서버의 `codemode: false`를 지우지 말 것** — 기본값이면 MCP 도구가 `execute` 도구의 JS 코드로만 불려, 2.0.18의 읽기
전용에서는 사라지고 전체 허용에서는 대화록에 `execute` 한 줄로 보인다. (5) **2.3.2의 `--session`은 없는 id로 새 세션을 만든다** — 실행
직전 확인이 `api --standalone session.get`으로 먼저 본다. 확인하는 것은 launch 시점에 이미 아는 세션뿐이다(`knownSessionOf` — 앞 턴이
아직 돌고 있으면 그 세션은 쓰이는 중이라 건너뛴다). (6) **2.x의 줄은 모양이 다르다** — 호출 id가 `part.id`(`callID`가 없다), 경로가
`input.path`, 세부가 한 겹 안쪽(`state.metadata.metadata`), 편집이 `files[]`, `execute`는 안쪽이 실패해도 `status: completed`다. 화면도
`path`를 읽는다(`renderer/timeline.ts`의 부제 — 검색어 뒤에 본다. e2e가 찾았다). 가짜 opencode의 2.x 모드
(`ONE_DESK_FAKE_OPENCODE_VERSION`)는 진짜와 뜻이 다른 호출을 exit 2로 거부한다 — 받아 주게 "고치지" 말 것. 무료 모델
(`opencode/*`)은 계정 단위 한도가 있다: 2.x는 오류 줄을 내고 끝나지만 **1.18.30은 아무것도 찍지 않고 매달린다**.

**지원 범위 밖의 OpenCode는 preflight가 막는다 — 권한 정책이 조용히 무시될 수 있다** (`docs/sdlc/conversation-fixes/` FR-17, 범위는
`docs/sdlc/opencode-v2/` FR-1과 agent-sessions FR-23: 1.x는 **1.18.30 이상**, 2.x는 2.0.18 이상, 3.x는 막는다. 아래의 "2.x를 막는다"는 그 범위 밖의 이야기로 읽는다). 데스크톱 번들의 `opencode-cli.exe` 2.0.18을 경로로 주면 `--variant`가 없고 바이너리에 `OPENCODE_PERMISSION` 문자열조차 없다 — **읽기 전용 run이 파일을 고칠 수 있다.** 그래서 preflight가 `--version` 첫 줄의 major를 보고 2 이상이면 거부한다(명시 경로와 PATH 탐색이 합류한 뒤, `.cmd` 거부 다음 — 한쪽 갈래에만 두면 다른 쪽으로 샌다). 버전을 못 읽으면 막지 않는다(게이트 전의 동작). 판정은 (경로, 크기, mtime)으로 **프로미스째** 캐시해 동시에 들어온 조회도 프로세스를 한 번만 띄운다. **못 읽은 판정(실패·시간 초과)은 캐시에서 뺀다** — 통과(fail-open)가 굳으면 Windows 백신이 새 바이너리의 첫 실행을 붙잡은 한 번의 시간 초과가 앱이 사는 동안 2.x 차단을 꺼 둔다. 되살리면 `opencode.version.test.ts`의 "못 읽은 판정은 캐시하지 않는다"가 빨개진다. **`--version`을 띄울 때도 stdin을 닫고 `agentCommand`를 거친다** — 닫지 않으면 stdin을 기다리는 CLI가 5초 타임아웃까지 매달리고, 런처 없이는 가짜 CLI(`.mjs`)가 Windows에서 뜨지 않는다. e2e에서는 두 agent가 모두 가짜 CLI에 물려 있어 설정 화면이 열리면 `node fake-claude.mjs --version`이 한 번 돈다 — 기본 시나리오를 찍으므로(버전이 아니다) 통과하고, `ONE_DESK_FAKE_DELAY_MS`만큼 첫 `checkAgents`가 늦어지며, `ONE_DESK_*_CAPTURE`를 세운 테스트라면 그 파일을 덮는다. **가짜 CLI가 `--version`에 버전 문자열을 찍게 "고치지" 말 것** — 2.x 모양이면 게이트가 e2e의 opencode 실행을 전부 막는다. 2.0.18의 `--version` 출력 형식은 실측하지 않았다 — 파서가 받는 것은 첫 줄의 `[opencode ]v?X.Y.Z`뿐이라 형식이 다르면 "못 읽음 → 통과"로 게이트가 무력해진다.

**`agentCommand`는 실행 환경(`ProcessEnvSpec`)을 필수로 받는다 — 선택으로 되돌리지 말 것** (`docs/sdlc/wsl-support/` FR-9).
WSL repo의 프로세스는 `wsl.exe -d <distro>` 안에서 떠야 하는데, 선택이면 호출 자리 하나만 빠뜨려도 조용히 컴파일되고 그
경로만 Windows에서 돈다(`resolveAgentPath`의 앱 기본값과 같은 이유). 호출 자리는 넷(`manager.ts`·`commands/probe.ts`·
`agent/exec.ts`의 `runCliIn(env)`·`adapters/opencode.ts`)이고 `git ls-files`(`files/list.ts`)·터미널 pty는 `wrapForEnv`를
직접 탄다. **WSL에서 agent CLI는 늘 로그인 셸 안이다** (spec §4-C) — run은 런처가, 런처 없이 뜨는 인증·probe는 `agentCommand`가
`LOGIN_SHELL`(`bash -lc 'exec "$0" "$@"'` — 런처 마지막 줄과 같은 상수, `launcher.test`가 둘을 묶는다)로 감싼다. 빠뜨리면 그 판정만
`~/.profile` 밖에서 돌아 Bedrock 변수를 거기 둔 사람에게 설정 화면이 "인증 확인 불가"·다른 모델을 띄우는데 run은 된다. **짧은 조회는
감싸지 않는다** — preflight(`test -x`·`bash -lc 'command -v claude'`)·distro 홈(`sh -c 'echo $HOME'`)은 `runQueryIn`이고 wslpath·kill·
git과 같다(홈은 프로필과 무관한데 프로필이 찍는 글자에 깨지기만 하고, 취소가 `~/.profile`에 기대면 안 된다). 로그인 셸이 출력 앞에
글자를 찍을 수 있으므로 **인증 파서는 출력 끝의 JSON을, `parseInit`은 init 줄 앞에 붙은 글자를 건너뛰고** 읽는다 — 특히 후자를
되돌리면 개행 없이 찍는 프로필에서 init 직후의 SIGKILL이 걸리지 않아 probe가 **모델 호출까지 간다**. **WSL 갈래는 spawn의 `cwd`를 넘기지 않는다** — 디렉토리는 `--cd <linux 경로>`로 wsl.exe에 준다(UNC를 cwd로 주면
wsl.exe 자신이 거기서 뜨려다 실패할 수 있다). 인자는 **배열 원소 그대로** 간다 — 런처(`core/wsl/launcher.sh`)의 `bash -lc`도
고정 상수 `exec "$0" "$@"`이고 사용자 값은 인자로만 들어간다. 런처는 새 프로세스 그룹을 만들어 pidfile(`<userData>/wsl/<id>.pid`)에
적고, 취소는 그 그룹에 `kill -TERM -- -<pgid>` → 유예 → `-KILL` → 그래도 남으면 `taskkill`로 wsl.exe다(`terminate.ts`의 `wsl`
옵션, 앱 종료는 `killGroupSync`로 동기). **터미널은 그룹이 아니라 세션째 끝낸다**(`killSession`·`killSessionSync` = `pkill -KILL -s
<sid>`, spec FR-30 개정) — 대화형 bash는 작업 제어로 작업마다 그룹을 따로 만들어 그룹 KILL은 셸만 맞히고 `npm run dev &`가 앱을 끈
뒤에도 남았다(실측). wsl.exe의 `--exec`가 명령을 세션 리더로 띄우므로(pid = pgid = sid, 실측) pidfile의 수가 곧 sid다. 세션 KILL은
리눅스 터미널 닫기(HUP)보다 넓어 `nohup`·`disown`도 끝난다 — 터미널 스펙의 "트리째"·Windows의 `taskkill /T`에 맞춘 것이니 HUP으로
"고치지" 말 것. 둘 다 `GroupKiller` 타입이라 바꿔 넣어도 컴파일된다 — `index.test`의 "WSL 터미널을 끝내면 그 세션째 KILL한다"가
비동기·동기 배선을 둘 다 고정한다. pidfile의 수는 **2 이상**이어야 한다(`kill -- -1`은 그 사용자의 모든 프로세스다). 터미널 pidfile은
`end()`가 읽고 곧바로 지운다 — 셸이 스스로 끝났어도. **셸이 이미 끝났으면(`exit`·크래시) 신호를 보내지 않는다** — 그 셸의 백그라운드 작업은 남는다(끝난 세션의 sid는 재사용됐을 수 있다. Windows 셸 칸도 끝난 셸에는 `taskkill`을 보내지 않는다). **`wsl.exe --list --quiet`의 출력은 UTF-16LE다** — utf8로 읽으면 글자 사이에 NUL이 끼어
어떤 이름도 맞지 않는다(`core/wsl/distros.ts`의 `decodeWslList`). Windows 경로 → Linux 경로는 드라이브 문자로 결정적으로 바꾸지
않고 `wslpath -a -u`에 묻는다(automount 루트는 설정값) — distro마다 `userData` 하나를 캐시하고 그 아래는 접두사다
(`core/wsl/paths.ts`). WSL 판정(`test -x`·`command -v claude`)·distro 홈·`wslpath`는 **못 읽은 판정을 캐시하지 않는다**(opencode
버전 게이트와 같은 규칙). `core/index.ts`의 WSL 블록(`wslPaths`·`wslHome`·`wslLauncherFor`)은 **asset 서비스보다 먼저**
선언한다 — 부팅 스캔이 같은 틱에 `globalRoots`를 부를 수 있어 뒤에 두면 TDZ다(`settings`와 같은 함정). 가짜 `wsl.exe`
(`core/runner/fixtures/fake-wsl.mjs`, `ONE_DESK_WSL_PATH`로 물린다)는 인자를 캡처하고 안의 명령을 그대로 띄우되 pidfile에 그
자식의 **진짜 pid**를 쓴다 — 자식과 파이프를 나눠 쓰는 픽스처라 자신만 죽으면 run이 안 끝나고, 테스트의 가짜 killGroup이 그
pid를 죽여 "안에서 끝냈다"를 흉내낸다. core 테스트의 `open()`은 `platform: 'win32'`를 넘겨 개발 장비에서 WSL repo를 둔다(그
값은 WSL 가용성 판정만 가른다). **e2e의 WSL 시나리오(`e2e/wsl.e2e.ts`)는 Windows에서만 돈다** — 가짜 wsl.exe라 모양만 본다.
진짜는 `e2e/wsl-real.e2e.ts`(위 WSL 절).

**`wsl.exe`의 구분자는 `--`가 아니라 `--exec`다 — `--`로 되돌리지 말 것** (`core/wsl/launch.ts`, `docs/sdlc/wsl-support/` spec
§4-B). wsl.exe는 `--` 뒤의 명령줄을 그 배포판의 기본 셸에 `/bin/bash -c` **문자열**로 넘긴다 — Node가 배열로 보낸 인자가 셸
문법이 되어 `C:\WINDOWS\…`의 `\`가 이스케이프로 먹히고(`C:WINDOWS…`) `$HOME`이 펼쳐지고 `$(…)`가 실행된다(2026-10-12 실측, 앱과
같은 `spawnSync` 인자 배열). v0.24.0·v0.25.0은 `--`였고 **모든 WSL run이 `wslpath` 단계에서 시작조차 못 했는데** 단위·e2e는 전부
초록이었다 — 가짜 wsl.exe가 `--` 뒤를 배열 그대로 띄웠기 때문이다. 그래서 가짜는 이제 **`--`를 받으면 exit 2로 실패한다**(진짜와
뜻이 다른 것은 흉내내지 말고 거부한다). `--exec`는 셸이 없으므로 안쪽 명령은 실행 파일이어야 한다(`kill`은 `/usr/bin/kill`이다).
셸이 필요하면 `sh -c`·`bash -lc`를 명시하고 그 문자열은 고정 상수여야 한다(FR-33). 되살리면 `launch.test.ts`의 "안쪽 명령 앞의
구분자는 `--`가 아니라 `--exec`다"와 manager의 WSL run 테스트들(가짜가 exit 2)이 빨개진다. **e2e 실측에서 Claude Code는 단독
`sleep N`을 스스로 막는다**(`Blocked: standalone sleep`) — 오래 도는 프로세스가 필요하면 다른 명령으로 잔다(`wsl-real.e2e.ts`는 python).

**테스트·스크립트에서 `fs.cpSync`를 쓰지 말 것 — Node 22는 Windows에서 원본 경로에 한글이 있으면 프로세스째 죽는다** (22.23.2 실측,
접근 위반 0xC0000005 — `&^%!()`만 있으면 멀쩡하다). `wsl-real.e2e.ts`가 한글 이름의 데이터 폴더에서 로그를 `cpSync`로 복사하다
vitest 워커가 **아무 출력 없이** "Worker exited unexpectedly"로 죽었고, 그 바람에 `app.close()`에 닿지 못해 앱과 WSL 터미널이 고아로
남았다 — 앱의 결함처럼 보여 한참 헤맸다. 디렉토리는 `readdirSync` + `copyFileSync`(libuv — 한글 경로 정상)로 복사한다(`copyDir`). 앱
코드에는 `cpSync`가 없다(DB 백업은 `copyFileSync`). 워커가 죽으면 그 안의 콘솔 출력도 사라지므로, 오래 도는 실측 e2e는 진행을 파일에
곧바로 쓴다(`progress.log`).

**`core/wsl/launcher.sh`는 어느 체크아웃에서도 LF여야 한다 — `.gitattributes`의 `*.sh text eol=lf`를 지우지 말 것** (spec §4-B).
Git for Windows의 기본은 `core.autocrlf=true`이고 릴리스 CI의 Windows 러너는 그것을 끄지 않는다(이 장비는 `.git/config`가 끈다 —
그래서 로컬에서는 드러나지 않는다). 패키징된 런처가 CRLF면 WSL의 dash가 `shift: not found`로 거부해 모든 WSL run·터미널이 깨지는데
probe·인증·git은 런처를 안 써 CLI 상태는 초록이다. `launcher.test.ts`의 "모든 플랫폼" describe(CR 검사와 `LOGIN_SHELL` 동기화)만 **Windows에서도 돈다** —
나머지는 sh가 없어 Windows에서 건너뛴다. WSL 안에서 읽힐 파일을 새로 패키징하면 같은 규칙을 건다.

**WSL run의 MCP 브리지는 `cmd.exe`를 거치지 않는다 — 배치 파일로 되돌리지 말 것** (`core/mcp/configFile.ts`, spec FR-23 개정·§4-C).
claude가 Electron 실행 파일의 Linux 경로를 interop으로 직접 띄우고, 브리지·인자 파일은 **Windows 경로로** 인자에 남는다(읽는 쪽이 Windows
프로세스이고 interop은 argv를 바이트 그대로 넘긴다 — 한글·공백·`&^%!()` 실측). v0.24.0~v0.25.0의 `cmd.exe /c <run>.bridge.cmd`는 cmd가
`/c` 뒤를 다시 읽어 사용자 폴더 이름의 `&`·`^`·`%이름%`·괄호에서 쪼갰고(7개 중 6개 실패), 배치를 OEM 코드 페이지로 읽어 한글을 깨뜨렸고,
`AutoRun`까지 돌렸다 — 실패하면 claude는 MCP를 failed로 두고 도구 없이 "성공"한다. **`ELECTRON_RUN_AS_NODE`는 서버 env의
`WSLENV: 'ELECTRON_RUN_AS_NODE'`로만 넘어간다** — Linux 쪽 변수는 `WSLENV`에 이름이 있는 것만 Windows 프로세스에 가고(실측), 빠지면
Electron이 node가 아니라 앱으로 뜬다. `configFile.test`의 "WSL 서버 env의 변수는 전부 WSLENV에 이름이 있다"가 지킨다. wsl.exe의 Windows
환경에 두지 말 것 — claude가 띄우는 모든 Windows 프로세스(Bash 도구의 `code .`)에 퍼진다. 브리지는 Electron 앱(`process.type ===
'browser'`)으로 뜨면 곧바로 exit 1이다(그대로 두면 claude가 30초를 기다리고 Chromium 자식이 남았다). 실행 파일의 드라이브가 WSL에
마운트돼 있어야 한다(패키징 앱은 `%TEMP%`라 C:다). `WslConfigTarget`의 필드가 `execPath`가 아니라 `command`인 것은 Windows 경로인
`McpConfigTarget.execPath`와 바꿔 넣어도 컴파일되지 않게 하려는 것이다.

**폴더 선택 대화상자는 `\\wsl$`(배포판 목록)를 시작 폴더로 받지 않는다 — 늘 배포판 하나의 폴더를 준다** (`docs/sdlc/wsl-repo-setup/`
§0, 2026-10-14 실측). `defaultPath`가 `\\wsl$`·`\\wsl.localhost`면 그 글자가 파일 이름 칸에 들어가고 대화상자는 마지막 폴더에서 열린다.
배포판의 홈(`\\wsl$\Ubuntu-24.04\home\me`)은 탐색 창에 `Linux`가 보이지 않는 장비에서도 그대로 열린다 — 그래서 `folderStartOf`는 기본
배포판(없으면 첫 배포판)의 홈, 홈을 못 물으면 그 배포판의 루트다. 네이티브 대화상자는 Playwright가 누르지 못하므로 e2e는 main의
`dialog.showOpenDialog`를 바꿔 세우고 받은 `defaultPath`를 적어 둔다(`wsl.e2e`). 진짜 대화상자를 보려면 창을 `PrintWindow`로 찍는다 —
`CopyFromScreen`은 앞에 있는 창(터미널)을 찍는다.

**e2e 드라이버는 `ONE_DESK_WSL_PATH`를 세우지 않는다 — WSL이 깔린 장비에서는 모든 e2e가 진짜 `wsl.exe --list`를 부른다.** 등록 폼과
설정 화면이 열릴 때마다다(빠르고 VM을 깨우지 않는다). 그래서 그 장비의 모든 e2e에서 등록 폼에 `WSL 폴더 고르기`가, 설정에 `WSL` 탭이
선다 — 짧은 이름을 새로 붙일 때 이 둘과의 부분 일치를 본다. 그 버튼 이름에 `폴더 선택`을, WSL 탭 바로가기 이름에 `<이름> repo`를 넣지
않은 이유다(`repo-pick.e2e`의 `{ name: '폴더 선택' }`, 사이드바 카드의 `<이름> repo`). 바로가기 이름은 `<이름>: repo 탭에서 열기`다.

**리눅스 패키지는 실행 껍데기로 뜬다 — 앱이 사용자 대신 띄우는 프로세스는 `userProcessEnv(process.env)`를 거친다**
(`docs/sdlc/linux-launch-env/`, 2026-10-14). Electron 실행 파일은 시스템의 `libexpat.so.1`을 직접 쓰고 electron-builder의 AppRun은
사용자의 `LD_LIBRARY_PATH`를 이어 붙여 그것을 띄운다 — 거기 설계 도구가 들고 온 오래된 expat이 있으면 시작조차 못 했다(RHEL,
`undefined symbol: XML_SetHashSalt`, v0.26.0까지). 그래서 afterPack 훅(`build/linux/afterPack.mjs`)이 Electron을 `<이름>.bin`으로 옮기고
그 자리에 `build/linux/launcher.sh`를 둔다 — 껍데기가 사용자의 값을 `ONE_DESK_ORIG_LD_LIBRARY_PATH`에 남기고 Electron은
`<AppDir>/usr/lib`만 보고 뜬다. 셋이 조용히 깨진다. (1) **새로 프로세스를 띄우는 자리는 `{ ...process.env }`가 아니라
`userProcessEnv(process.env)`다** — 빠뜨리면 그 자리만 사용자의 라이브러리 폴더 없이 돌아 agent의 Bash 도구·터미널에서 사용자의 도구가
깨진다. 표식이 없는 Windows·macOS에서는 그냥 복사본이라 단위 테스트는 `core/runner/fixtures/linuxPackageEnv.ts`의 `asLinuxPackage`로
흉내낸다. 터미널은 `shellEnv(userProcessEnv(…))` 순서다(`shellEnv`가 `ONE_DESK_*`를 지운다). (2) **`process.env`를 고치지 말 것** — 그 뒤에
뜨는 Chromium의 GPU 프로세스가 사용자의 값을 물려받아 같은 오류로 죽는다. (3) **MCP 브리지는 앱 자신의 실행 파일이라 앱이 뜬
값(`appLoaderEnv`)을 서버 env에 얹는다**(`McpHostOptions.execEnv`, 필수) — agent는 서버 env를 자기 환경 위에 얹으므로 그대로면 브리지가
못 뜨고 agent는 도구 없이 "성공"한다. `process.execPath`는 `<이름>.bin`이다. 훅이 돌지 않아도 빌드는 초록이라 릴리스 CI가
`build/linux/check-appimage.sh`로 산출물을 본다(오래된 expat을 흉내낸 폴더로 `.bin`은 죽고 껍데기는 뜨는지). 실측할 때 Chromium
프로세스의 `/proc/<pid>/environ`은 프로세스 제목에 덮여 비어 보인다 — 앱의 환경은 앱 안에서 묻는다.

**리눅스 네이티브 모듈은 manylinux_2_28 컨테이너에서 다시 빌드한다 — 러너에서 만든 것을 그대로 싣지 말 것**
(`docs/sdlc/linux-glibc-floor/`, 2026-10-14). 러너(ubuntu-latest)에서 컴파일한 node-pty와 better-sqlite3가 품은 linux-x64 사전 빌드는
`GLIBC_2.34`를 요구해 RHEL 8에서는 앱이 DB를 여는 순간 죽는다(창도 뜨지 않는다). 그래서 릴리스의 리눅스 빌드가 `pnpm install` 직후
`build/linux/build-native.sh`를 그 이미지(AlmaLinux 8 + gcc-toolset-14) 안에서 부른다. 조용히 깨지는 다섯. (1) **두 모듈의 진입점 순서가
반대다** — better-sqlite3는 `prebuilds/`를 `build/Release`보다 먼저 집으므로 결과를 `prebuilds/linux-x64.node`에 갈아 끼운다(빌드만
하면 원래 사전 빌드가 그대로 쓰인다). 사전 빌드가 있으면 `binding.gyp`가 빌드를 건너뛰므로 `--force_build=1`이 필요하다. node-pty는
`build/Release`를 먼저 본다. (2) **갈아 끼우기 전에 지운다** — pnpm은 node_modules의 파일을 저장소에서 하드 링크하므로 제자리에서
덮으면 CI가 캐시하는 pnpm 저장소의 원본까지 바뀐다. (3) **이미지는 태그와 다이제스트를 같이 고정한다**(올릴 때 둘을 같이 바꾼다).
시스템 GCC 8은 better-sqlite3의 `-std=c++20`을 모르므로 툴셋이 있는 이미지여야 하고, 툴셋은 시스템 libstdc++에 없는 것만 정적으로
넣어 결과가 RHEL 8의 libstdc++로 돈다. (4) **하한은 `build/linux/check-glibc.sh` 한 자리다** — `GLIBC_2.28`·`GLIBCXX_3.4.25`·
`CXXABI_1.3.11`, 강한 참조만, x86-64 ELF만(better-sqlite3가 품은 linux-arm64 사전 빌드는 `GLIBCXX_3.4.29`라 아키텍처를 거르지 않으면
늘 실패한다). 두 모듈은 `fcntl64@GLIBC_2.28` 때문에 정확히 2.28이다 — 빌드 환경의 glibc가 곧 하한이다. Electron을 올려 실행 파일이
더 새 glibc를 요구하게 돼도(지금은 `GLIBC_2.25`) check-appimage 3단계가 릴리스를 막는다. (5) **postinstall의 electron-rebuild가
리눅스에서는 node-pty도 다시 빌드하고 그 사본을 `node-pty/bin/linux-x64-<ABI>/`에 남긴다** — `-w`는 고르는 것이 아니라 더하는 것이다
(고르는 것은 `-o`). node-pty는 `bin/`을 읽지 않지만(`lib/utils.js`) 그 사본은 러너의 glibc(`GLIBC_2.34`)라
패키지에 실리면 하한 검사에 걸린다. 그래서 build-native.sh가 지우고, 자체 검사는 두 패키지 폴더 전체를 본다. v0.26.1의 첫 릴리스 CI가
3단계에서 이것을 잡았다 — 로컬 재현은 `pnpm install --ignore-scripts`로 돌아 사본이 생기지 않았다. **CI를 재현할 때는 설치 스크립트를
켠다.** 로컬에 docker가 없으면 이미지를 받아 사용자 네임스페이스 + chroot로 돌린다(spec §3).

**OpenCode에 붙이는 인자는 `acp` 하나다 — 옵션을 더하면 그 옵션이 생긴 버전을 소스 태그에서 확인한다** (agent-sessions FR-23). 예전의 `run`은
옵션 때문에 두 번 깨졌다: `--thinking`(1.1.50에서 생겼다)과 전체 허용의 `--auto`(1.18.0에서 생긴 별칭 — 1.4.0~1.17.x는 모르는 옵션으로
보고 **이유 한 줄 없이 도움말만** 찍고 exit 1로 끝났다). 지금은 전체 허용에 자동 승인 플래그가 없다 — 권한 환경이 전부 allow라 물을
것이 없고, 그래도 `session/request_permission`이 오면 세션이 거부로 답하고 공지를 남긴다(FR-15). 최소 버전(`MIN_SUPPORTED`)은 **1.18.30**이다
— 그 아래에서 `acp`의 응답 모양을 본 적이 없다. 내리려면 그 바이너리로 `realOpencode` 묶음을 돌린다.

**OpenCode의 도구는 ACP에서 시작과 끝이 따로 온다 — 그래도 편집 전 원본은 방언마다 다르다.** `tool_call`(pending) → `tool_call_update`(`in_progress` → `completed`·`failed`)이고 번역기(`core/runner/acp/translate.ts`)가 `tool_use`·`tool_result` 두 이벤트로 옮긴다. 도구 이름은 첫 `tool_call`에만 있다(2.x는 `name`, 1.x는 그때의 `title` — 뒤의 `title`은 명령·파일 이름으로 바뀐다). 편집의 `content`에 든 `oldText`는 **2.x는 파일 전체, 1.x는 바꾼 글자뿐**이라(실측) 이전 내용(`before`)은 2.x에서만 싣는다 — 전체 설계 §553의 "쓰기 도구 호출을 감지하면 원본을 복사한다"는 여전히 앱이 하지 않는다. `run`이 내던 "이미 끝난 도구 한 줄"은 없다.

**OpenCode 턴의 끝은 `session/prompt`의 응답이다 — 글 조각은 번역기가 모아 답으로 만든다** (agent-sessions FR-3·FR-20). `agent_message_chunk`를 메시지마다 이어 붙여 `text` 이벤트로 내고, 응답이 오면 마지막 글이 `result`의 `resultText`가 된다. 예전의 `run`에는 끝을 알리는 줄이 없어 `text` 줄마다 `result`를 합성했다 — 그 합성과 "종료 코드가 이긴다"는 같이 없어졌다(위 `judgeStatus` 항목). 오류는 JSON-RPC 오류(예: 무료 모델의 한도)로 오고 그 `message`가 실패 이유다. **준비(`initialize` → `session/new`·`session/load` → 2.x의 `mode=build`)는 첫 턴 안에서 한다** — MCP 토큰이 턴이 도는 동안에만 살아 있어서다. `session/load`는 지난 대화를 `session/update`로 다시 흘리므로, 프롬프트를 보내기 전에 온 update는 로그에도 화면에도 쓰지 않는다.

**OpenCode 2.x의 `Internal error: Internal service failure`는 이유가 아니다 — 진짜 이름은 `error.data.errorName`에 있다** (agent-sessions FR-24a, 2.3.2 실측).
`ServiceUnavailableError`는 플러그인 준비가 5초를 넘었다는 뜻이고(막힌 네트워크에서 npm 플러그인을 받는 장비) 준비는 그 프로세스 안에서 계속되므로,
세션이 **같은 프로세스에** 60초까지 다시 묻는다. 새로 띄우면 처음부터라 풀리지 않는다. 가짜는 `ONE_DESK_FAKE_ACP_OPEN_ERROR=<이름>[:N]`이다.

**같은 대화의 두 턴은 동시에 돌면 안 된다** — 한 프로세스가 대화 하나를 받고, 세션의 `runTurn`은 한 번에 하나다. `RunQueue`의 `groupKey`(대화의 뿌리 run id)가 막고 풀(`session/pool.ts`)이 한 번 더 지킨다. 예전의 이유(`claude --resume`은 이전 프로세스가 끝나야 한다)는 서명이 바뀌어 다시 띄울 때만 남았다.

**agent 프로세스의 수명에 딸린 것은 run이 아니라 프로세스에 맨다 — 턴에 매면 둘째 턴부터 깨진다** (`docs/sdlc/agent-sessions/` FR-16·16a·26a). 조용히 깨지는 다섯. (1) **MCP 토큰·설정 파일은 프로세스를 띄울 때 만들고 내릴 때 폐기한다** — 설정 파일은 CLI가 뜰 때 한 번 읽는다. 토큰은 죽은 채로 태어나 `host.beginTurn`이 열고 `endTurn`이 닫는다: 노는 프로세스의 토큰은 401이고, `RunContext.runId`는 지금 도는 턴의 것이다(`propose_issue`가 적는다). 테스트는 `core/mcp/turn.testkit.ts`의 `prepareInTurn`을 쓴다 — `host.prepare`만 부르면 모든 도구 호출이 401이다. (2) **claude의 `result.total_cost_usd`와 `modelUsage`는 프로세스가 뜬 뒤의 누적이다**(2.1.330 실측) — 세션이 앞 턴까지의 값을 빼고 싣는다. 그대로 적으면 둘째 턴부터 비용이 부푼다. (3) **준비의 실패는 "시작하지 못한 턴"이 아니라 "시작한 뒤 곧바로 실패한 턴"이다** — MCP 준비·WSL pidfile·opencode의 실행 직전 확인이 대기열에 넣기 전이 아니라 프로세스를 띄우는 순간으로 옮겨 왔다. 실행 파일 확인(preflight)만 대기열 앞이다. (4) **서명의 재료와 대화 id·`retireAfterTurn`은 타입에서 필수다** — 선택이면 한 자리를 빠뜨려도 컴파일되고 그 길만 턴마다 새로 띄우거나 정기 실행의 프로세스가 다음 회차까지 논다. claude의 모델·effort는 서명이고(바꾸면 약 3초를 들여 다시 띄운다) opencode의 것은 서명이 아니다. (5) **턴 밖에 온 줄은 어느 run의 로그에도 쓰지 않는다** — 턴 밖의 `result`만 `onError`로 한 줄 남긴다.

**가짜 CLI는 진짜가 하는 말만 한다 — 가짜 opencode는 `run`을 exit 2로 거부한다** (`core/runner/fixtures/`, agent-sessions NFR-3). `fake-claude.mjs`는 두 가지로 돈다: 인자에 `--input-format stream-json`이 있으면 세션 모드(메시지 한 줄마다 시나리오를 한 번 돌고 프로세스는 남는다, `interrupt`에 답한다, 메시지 전에는 `init`도 내지 않는다), 없으면 뜨자마자 한 번 돌고 끝난다 — **그 예전 모드는 지우지 말 것**: 슬래시 커맨드 probe와 인증 확인이 지금도 그렇게 띄운다. 두 모드의 줄은 한 글자도 다르지 않다(`fixtures.test`). `fake-opencode.mjs`는 조회(`--version`·`debug`·`auth list`·`models`)와 갈래 나누기이고 대화는 `fake-opencode-acp.mjs`다 — **테스트가 가짜를 다른 폴더로 복사할 때는 둘을 같이 복사한다**(정적 import라 하나만 있으면 `--version`조차 죽는다 — `index.test`의 `withV2`). 가짜 acp는 진짜와 뜻이 다른 호출(2.x에서 `mode=build` 없는 프롬프트, 권한 환경 없는 세션, `mcpServers`를 준 `session/new`, 파일·터미널 능력을 켠 `initialize`)을 exit 2로 끝낸다 — 받아 주게 "고치지" 말 것. `ONE_DESK_FAKE_PID=1`은 답 끝에 ` pid:<n>`을, `ONE_DESK_FAKE_CHILD=1`(claude 세션 모드)은 detached 자식을 띄우고 ` child:<n>`을 붙인다. **e2e에서 자식을 띄운 프로세스를 앱이 떠 있는 동안 정리해서 내리지 말 것**(대화 끝내기·유지 시간 0) — 고아가 된 자식이 Electron의 출력 파이프(Playwright가 쥔 것)를 물려받아 `app.close()`가 끝나지 않는다(실측, `session.e2e`가 그래서 두 시나리오로 갈려 있다).



**`root_run_id`를 NOT NULL로 "고치지" 말 것** — SQLite에서 그러려면 테이블을 다시 만들어야 하고, 그 `DROP TABLE run`이 `run_context_item`의 cascade를 태워 모든 맥락 기록을 지운다. 마이그레이션의 `PRAGMA foreign_keys=OFF`는 트랜잭션 안이라 무시된다.

**e2e에서 `getByRole('button', { name: '실행' })`은 exact 없이 쓰면 강제로 실패한다.** substring 매칭이 기본이라 슬롯 표시기(`aria-label="실행 슬롯"`)까지 같이 걸려 strict mode 위반이 된다 — 전송 버튼(`.run-start`, 이름 `실행`)을 잡으려면 `{ name: '실행', exact: true }`가 필수다(태스크 8이 라벨을 "▶ 실행"에서 "실행"으로 줄이면서 처음 생긴 충돌). **대화가 도는 동안에는 셋이 더 걸린다** — 상태 줄의 `실행 중인 턴 멈추기`(`Transcript.tsx`의 `STOP_RUNNING_TURN`), 대화 헤더의 `이 대화의 실행 멈추기`(입력칸에 초안이 있을 때만 선다), 그리고 **목록 줄 버튼 자체**다(상태 점의 이름 `실행 중`이 줄 버튼의 이름에 들어간다). 예전에는 도크 토글("▾ 실행")도 걸렸다 — 토글이 글자 "실행"을 버린 이유다(아래 "새 이름" 항목).

**이 함정은 "실행"만의 것이 아니다 — 짧은 라벨을 새로 붙일 때마다 기존 e2e가 깨진다.** 설정 화면에 "기본값 저장"을 더하자 글로벌 경로의 `{ name: '저장' }`이 둘을 잡아 `asset.e2e.ts`가 깨졌다. `getByLabel`도 같다 — 예전 "Skills / Agents" 패널(지금은 "스킬 / 에이전트")이 `getByLabel('agent')`에 걸렸다. **Vitest/RTL의 `getByLabelText`는 전체 일치라 단위 테스트는 전부 초록인 채로 넘어간다.** 새 라벨이 기존 라벨의 부분 문자열이면 e2e를 먼저 돌려볼 것. 그리고 `<label>`이 `<select>`를 감싸고 있으면 Playwright가 계산하는 접근성 이름에 `<option>` 텍스트까지 빨려 들어가므로(`"agentClaude CodeOpenCode"`), 그런 컨트롤에는 `aria-label`을 명시한다.

**줄 끝의 아이콘은 폭 0으로 접혀 있어 Playwright가 직접 hover할 수 없다.** 이슈·메모 줄의
삭제(`.item-actions`)와 repo 줄의 열기·경로 복사·이름 바꾸기·삭제(`.repo-actions`)는 hover·포커스에만
폭이 풀린다 — 접힌 상태의 버튼은 폭이 0이라 `.hover()`가 "li.item intercepts pointer events"로
막힌다(실측). **줄 끝 버튼은 `e2e/rowAction.ts`의 `clickRowAction(row, name)`으로 누른다**
(`docs/sdlc/conversation-fixes/` FR-23, 대화 줄의 `.dock-conv-actions`도 같다). 줄을 한 번
hover하고 바로 누르면 가끔 깨진다 — 눌리지 않은 click이 스크롤 방식을 바꿔 다시 시도하는
동안 목록이 스크롤되면 줄이 멈춘 마우스 밑에서 빠져나가 hover가 풀리고, 그다음 시도는
전부 같은 이유로 막힌다. 헬퍼는 **매번 줄을 다시 hover하고 시험 클릭(`click({ trial: true })`)이
통과할 때까지 기다린 뒤** 누른다 — "폭을 얻었는가"를 CSS 구조가 아니라 Playwright 자신의
판정으로 기다린다. 시험 클릭은 이벤트를 보내지 않으므로 "정말 삭제?" 같은 두 번 누르기
버튼이 미리 무장되지 않는다. 문자열 `name`은 **전체 일치**다: 접근성 이름이
`<제목> 삭제`라 상세의 `삭제`와 갈린다 — RTL의 이름 매칭은 전체 일치라 단위 테스트는 안
부딪히지만, Playwright는 부분 일치이므로 `{ name: '삭제' }`로 잡으면 둘 다 걸린다.

**대화의 첫 턴을 시작한 직후 도크 목록 줄 텍스트로 "떴다"고 판단하지 말 것.** Dock의 `view`/`pickedId` 전환(RunPanel의 `onStarted` 콜백, 동기)과 `runs` 목록 갱신(`useRuns`의 `onRunUpdate` IPC push, 비동기)이 서로 다른 경로로 온다. 목록 줄은 `runs`가 갱신되는 즉시 그려지지만, 그 순간 `ConversationPanel`은 아직 `key='new:<workspaceId>'`인 옛 인스턴스일 수 있다 — 줄 텍스트가 보인다고 바로 다음 입력을 채우면 곧 재마운트될 RunPanel에 채워 넣어 버려 전송이 빈 프롬프트로 막힌다(실행 버튼이 계속 disabled). 대화록 안의 `.turn-user` 텍스트로 기다려야 재마운트가 끝난 안정된 인스턴스를 보장한다(`e2e/conversation.e2e.ts`).

**대화록의 규칙은 순수 함수 `projectTurn` 하나에 있다 — 컴포넌트에 두지 말 것** (`renderer/timeline.ts`, `docs/sdlc/conversation-timeline/` spec FR-1~FR-11). 이벤트에서 블록(text·activity·edit·tool-error·error·notice, `conversation-events`가 더한 reasoning·subagent)·답 칸·활동 요약·지금 도는 도구가 전부 여기서 나오고 `Transcript`·`TimelineBlocks`는 그리기만 한다 — 렌더링 없이 경계값을 고정하려는 것이다(`timeline.test.ts`). 조용히 깨지는 셋: **끝난 턴의 답은 `resultText`뿐이다** — 스토어에 텍스트가 있어도 쓰지 않는다. 앱을 다시 켜면 스토어가 비므로 스토어에 기대면 같은 턴이 재시작 전후로 달라 보인다("끝났는데 resultText가 없으면 스토어에 text가 있어도 답이 없다"). **마지막 text 블록이 답과 같으면 뺀다** — claude는 마지막 텍스트를 흘린 뒤 result에 같은 글을 다시 담는다("마지막 text가 답과 같으면 블록에서 빠진다"). **tool_use와 tool_result는 두 번 훑어 id로 짝짓는다** — 실패 여부를 use 자리에서 알아야 실패한 도구를 묶음 밖에 세운다(한 번 훑기로 바꾸면 "실패한 도구는 묶음을 끊고 제자리에 따로 선다"를 포함해 여섯이 빨개졌다). `result` 이벤트는 그리지 않는다 — opencode가 text마다 합성하므로 같은 글이 두 번 나온다. 셸 출력은 `tool_result.output`(원문의 끝부분, `conversation-events`)이 있으면 그것이고, 없으면(옛 로그) 200자 요약이라 `…`로 끝날 때만 "출력 앞부분만 기록됩니다"를 붙인다(`isSummaryCut` — 원문이 `…`로 끝나는 것은 잘린 표시가 아니다). 검색 개수는 `detail`(search)의 `count`·`unit`이고, 없으면 claude Grep의 `Found N ` 한 형식에서만 읽는다(파일 수라 `(파일 N개)`) — 요약에서 줄을 세면 잘린 수라 거짓이다.

**접힌 턴은 로그 파일을 읽지 않는다 — 펼친 턴만 읽는다** (spec FR-14). `Turn`의 몸통이 둘로 갈린다: 접힌 몸통은 스토어 스냅샷(`useRunEventSnapshot`)만 보고, 펼친 몸통만 `useRunEvents`로 스토어가 비었을 때 `readLog`한다. 접힌 턴까지 `useRunEvents`를 걸면 대화를 열 때마다 모든 턴의 로그 파일을 읽는다(설계 §4-1). 대가로 **앱을 다시 켠 뒤의 끝난 턴은 한 번 펼치기 전까지 활동 요약이 없다**(spec §6 우려 4). 되살리면 `Transcript.test`의 "접힌 턴은 스토어만 보고 로그 파일을 읽는 훅을 걸지 않는다 — 펼친 턴만 건다"가 빨개진다. **블록의 펼침 state는 몸통이 아니라 `Turn`이 쥔다** — 몸통은 접고 펼 때마다 갈아끼워지므로 거기 두면 열어 둔 묶음이 전부 닫힌다("턴을 접었다 다시 펼쳐도 열어 둔 묶음은 그대로다"). 그리고 **열림은 블록 key가 아니라 도구 id에 매단다**(`group:<id>`·`file:<id>`·`tool:<id>`, FR-15 다듬음) — 블록 key(첫 이벤트의 seq)는 claude가 한꺼번에 낸 도구의 첫 결과가 뒤늦게 실패로 와 묶음 밖으로 빠지면 바뀐다. 블록 key로 되돌리면 "병렬 도구의 첫 항목이 실패로 빠져도 열어 둔 묶음은 닫히지 않는다"가 빨개진다. 위 대화 절의 "턴을 여는 effect가 없다"는 이 층까지 넓어졌다 — 묶음·도구 한 줄·편집 파일도 상태 전이나 새 이벤트로 열리거나 닫히지 않는다.

**claude의 `result`는 run의 끝이 아니다 — 백그라운드 작업이 남아 있으면 프로세스가 계속 산다** (`docs/sdlc/background-wait/`, 2026-11-16 실측, claude 2.1.312). agent가 Bash `run_in_background`로 띄운 작업이 끝날 때까지(상한 기본 10분) claude -p가 끝나지 않고, 끝나면 시키지 않은 턴이 한 번 더 돌아 둘째 `result`를 낸다. run은 프로세스 종료로 끝나므로 그동안 답은 와 있는데 "실행 중"이고 슬롯과 예약 턴이 묶인다. **대기를 줄이거나 첫 `result`에서 끝내지 말 것**(사용자 결정 — 일반 Claude Code처럼 작업을 끝까지 둔다). 화면은 이유만 말한다: 어댑터가 `system/background_tasks_changed`(도는 작업의 전체 목록)를 `kind: 'background'` 공지로 내고 남은 수 `pending`을 실으며, 투영의 `waiting`(도는 턴 · `pending` ≥ 1 · 마지막 활동이 `result`)이 상태 줄을 `답 도착 · 기다리는 중`으로 바꾼다. 가짜 CLI는 `ONE_DESK_FAKE_SCRIPT=background`(대기 `ONE_DESK_FAKE_BG_MS`)이고 `e2e/background-wait.e2e.ts`가 본다. 9월의 claude는 반대로 `result` 5초 뒤 백그라운드를 죽였다 — CLI 판에 따라 갈린다.

**원본 줄 로그(`raw.jsonl`)는 재파싱 재료다 — 읽는 코드가 없고, "모든 줄"에는 예외가 한 자리 있다** (`core/runner/logWriter.ts`, `docs/sdlc/conversation-events/` spec FR-1~6·§7-A). manager가 줄 분할기가 넘긴 stdout 줄을 **파싱하기 전에** 받은 그대로 쓴다 — JSON이 아닌 줄도, 어댑터가 버리는 줄도. 그것이 이 파일의 존재 이유라, 기록을 `parseLine` 뒤로 옮기면 `manager.test`의 "stdout 줄을 파싱하기 전에 받은 그대로 순서대로 쓴다 — 깨진 줄과 어댑터가 버리는 줄도"가 빨개진다. 분할기가 `\r`을 걷으므로 CLI가 CRLF로 써도 파일은 LF다. **예외는 `RAW_LOG_EXCLUDED_TYPES` 한 상수**(`rate_limit_event` — 구독 상태·리셋 시각, run-info spec §7이 "원본 줄이 남지 않는다"고 약속한 개인 계정 정보)다. 목록을 다른 곳에 옮겨 적지 말 것. 판정은 줄의 `type`이다 — 글자로만 거르면 그 이름을 말한 assistant 줄까지 빠진다. **상한은 run당 32 MiB**(`RAW_LOG_MAX_BYTES`, UTF-8 바이트·개행 포함): 넘는 순간 그 줄 대신 `type` 없는 표식 한 줄 `{"oneDesk":"raw-truncated",…}`을 쓰고 이후는 전부 버린다 — 마지막 `result`까지 버려진다(spec §9의 4). stderr·`preEvents`는 쓰지 않고, `readLog`는 `stream.jsonl`만 읽는다. 두 writer는 서로 독립이고(한쪽이 못 열려도 다른 쪽은 쓴다) 원본 writer의 `onError`에는 기본값이 없다 — 넘기는 한 줄을 지우면 컴파일이 깨져야 한다. **이 파일에는 개인 정보가 남는다** — Read가 연 파일 원문, 생각 서명, opencode reasoning의 암호문. 지우는 것은 workspace 삭제뿐이고(`manager.removeLogs`), 보존 기간은 없다(spec §9의 3).

**필드마다 상한은 `core/runner/adapters/common.ts` 한 자리다 — 어댑터 밖에서 다시 자르지 말 것** (spec FR-10~12). `output`은 **끝부분** 65,536자(버린 앞 글자 수 `outputTruncated` — 자른 자리가 줄 가운데면 다음 줄바꿈까지 더 버리고 그 글자도 센다), 생각 `text`는 앞부분 65,536자(`truncated`), 편집 hunk는 결과 하나의 모든 파일을 합쳐 131,072자(파일마다 `hunksTruncated`, `+N −M`은 **자르기 전에** 센다), `before`는 131,072자를 넘으면 **싣지 않는다**(`beforeMissing: 'too_large'` — 잘린 원본은 원본이 아니다). 글자 수는 `string.length`이고 서로게이트 쌍을 가르지 않는다. **자르면 반드시 잘림 표식을 싣는다** — 화면은 그것으로 "앞부분 N자는 기록하지 않았습니다"·"뒷부분 N자는 …"·"… N줄 더"를 말한다. 표식 없이 자르면 잘린 출력이 전부처럼 보인다. manager·로그·IPC·렌더러는 이미 잘린 값만 본다 — 두 자리가 다른 수로 자르면 로그와 화면이 조용히 갈린다. 상한은 `string.length`로 재고 창의 무게는 JSON 길이라 따옴표·제어 문자가 많은 값은 그보다 무겁다(spec §9의 2).

**새 이벤트 필드는 값이 있을 때만 싣는다 — null로 채우지 말 것** (spec FR-7). 메인 스레드의 `parent_tool_use_id`는 null로 오는데 그대로 옮기면 모든 이벤트에 `"parentToolUseId":null`이 붙어 로그만 늘고 옛 로그와 모양이 갈린다(`claudeCode.parse.test`의 "메인 스레드의 이벤트에는 parentToolUseId 키 자체가 없다"). 읽는 쪽은 키가 없으면 "모른다"로 읽는다 — 그래서 **옛 로그(필드 없는 줄)가 같은 길로 그려진다**: 투영은 새 필드가 없으면 `conversation-timeline` 규칙 그대로다. 예외는 새 모양 둘(`reasoning`의 `startedAt`·`endedAt`, `ToolDetail`·`EditFileDetail`의 필드)로, null을 명시한다.

**`parentToolUseId`가 하위 에이전트의 자식을 카드 안으로 보내는 유일한 끈이다 — claude만 있다** (spec FR-16·38·39). 투영이 그 id의 호출(Agent/Task) 카드 안에 자식을 넣고(재귀 — 중첩은 카드 안의 카드, 조상을 따라가다 같은 id를 다시 만나면 멈춘다), 부모 호출이 창 밖으로 잘렸으면 자식을 버리지 않고 메인에 그린다. **접힌 턴의 "도구 N회"는 메인만 센다**(카드는 하나) — 예전에는 자식이 메인으로 섞여 수가 부풀었다. 기본 스트림에는 자식의 도구 호출만 흐른다 — 자식의 말·생각은 `--forward-subagent-text`가 있어야 오고 붙이지 않았다(spec §7-A). opencode `run`은 하위 세션의 part를 아예 내보내지 않아 부모 task 한 줄뿐이고, 카드가 `OpenCode는 하위 에이전트의 활동을 보내지 않습니다`를 말한다. 하위 에이전트는 전체 허용에서만 뜬다(`--tools` 화이트리스트에 `Agent`/`Task`가 없다). claude의 메시지 `uuid`와 opencode의 `part.messageID`는 `messageId`로 저장만 한다(되돌리기·분기의 재료, 둘 다 — §7-A).

**claude의 `tool_use_result`에는 도구 이름이 없고, 실패하면 문자열이다 — detail은 모양으로 가른다** (`core/runner/adapters/claudeCode.detail.ts`, spec FR-14). `user` 줄에는 `tool_use_id`뿐이고 `parseLine`은 앞 줄을 기억하지 않는다. 그래서 `structuredPatch` + `type`이면 Write, `structuredPatch` + `oldString`이면 Edit, `stdout`/`stderr` + `interrupted`면 셸, `filenames` + `numFiles`면 Grep·Glob … 식으로 **모양**으로 가르고, 타입이 하나라도 어긋나면 detail을 통째로 버린다(반쯤 맞는 detail은 거짓말이다). **실패한 도구의 `tool_use_result`는 객체가 아니라 `"Error: Exit code 2\n…"` 같은 문자열이다**(기록 67건 전부) — 객체라고 가정하면 실패한 도구의 detail이 조용히 사라진다. 결과 블록이 둘 이상인 `user` 줄에는 어느 블록의 것인지 몰라 `tool_use_result`를 붙이지 않고, 읽기인지 가를 수 없으므로 **원문 `output`도 싣지 않는다**(§7-A — 파일 내용이 로그·IPC로 새느니 요약만). 개수·줄 번호·도구 수는 음이 아닌 정수여야 싣는다 — `shared/events.ts`의 `isCount`가 어댑터와 렌더러의 같은 판정이다. 어댑터만 느슨하면 로그·IPC에는 실린 detail을 렌더러의 `readDetail`이 버려 화면에서만 말없이 사라진다.

**claude 셸의 종료 코드는 `content`에서만 읽는다** (spec FR-14 다듬음). Bash·PowerShell의 `tool_use_result`에는 종료 코드 필드가 없다 — 성공하면 코드를 알 길이 없어 `exitCode: null`이고 화면은 성공한 셸에 코드를 적지 않는다. 실패하면 `content`의 첫 줄이 `Exit code N`이다. **둘째 줄이 `[Request interrupted by user for tool use]`일 때만 중단이다** — 출력 속의 같은 글자는 중단이 아니다. **`timedOutAfterMs`는 시간 초과가 아니다** — "시간이 다 돼 백그라운드로 넘겼다"이고 명령은 계속 돈다(2.1.280 스키마, 늘 `backgroundTaskId`와 함께 온다). 그래서 claude의 `timedOut`은 늘 거짓이다. opencode bash는 `metadata.exit`를 준다.

**opencode 1.18.30의 `filediff`에는 `before`가 없다 — 줄 번호 hunk만 풀렸다** (`core/runner/adapters/opencode.detail.ts`, spec §2-3·FR-24). edit의 `metadata.filediff`는 `{file, patch, additions, deletions}`이고 `patch`는 unified diff다 — `parseUnifiedDiff`가 `PatchHunk`로 편다(hunk 끝은 머리의 줄 수로 찾는다 — `---`로 시작하는 본문 줄을 머리로 버리지 않게). 파일 원본은 여전히 없으므로 opencode 편집의 `before`는 늘 null(`beforeMissing: 'unavailable'`)이고 OpenCode 어댑터 설계 §10-1의 스냅샷 문제는 절반만 풀렸다(그 절의 각주). 게다가 그 `patch`는 `trimDiff`가 공통 들여쓰기를 걷은 것이라 줄 번호는 맞지만 본문이 파일과 다르다(spec §9의 5). **apply_patch의 파일별 diff는 `diff`가 아니라 `patch` 키다** — `diff`만 읽던 동안 실제 run의 apply_patch는 늘 `hunks: []`였다. write는 `exists`뿐이다(이전 내용 없음). opencode의 `read` 원문도 싣지 않는다(실패한 read의 오류 글은 싣는다 — 파일 내용이 아니다).

**생각은 텍스트만 저장한다 — 서명은 정규화 로그에 싣지 않는다** (spec E3·FR-15·FR-22·§7-A). 옛 "thinking 블록은 버린다(서명이 3~5KB)"는 `claudeCode.ts`의 주석과 2단계 계획에 있던 결정이고 이것이 대신한다. claude `thinking`의 `signature`와 opencode reasoning의 `part.metadata`(provider 서명·암호문)는 `stream.jsonl`·IPC 어디에도 없다 — `raw.jsonl`에만 남는다. **claude의 생각은 대부분 본문 없이 온다**(기록 1,851개 중 1,800개가 서명뿐) — 생각 블록이 비어 보이는 것은 결함이 아닐 수 있다. **본문이 빈(공백뿐인) claude thinking은 이벤트를 만들지 않는다**(spec §9-1 결정, 2026-09-27 — §7-A의 "빈 본문도 낸다"를 되돌렸다). 빈 생각을 줄로 내면 도구 호출마다 끼어 펼친 턴의 활동 묶음이 조각나고(reasoning은 묶음을 끊는다) 2,000개 창을 먹는다 — `claudeCode.parse.test.ts`의 "본문이 빈 thinking은 이벤트를 내지 않는다"가 고정한다. 본문이 있는 생각은 `생각 · 약 N초` 한 줄이고, claude는 시간을 주지 않아 같은 스코프의 바로 앞 이벤트 시각부터 잰다(그래서 "약", 스코프 첫 이벤트면 턴 시작이나 그 하위 에이전트 호출부터). **opencode의 공백뿐인 reasoning은 이벤트가 없다**(FR-22 — OpenAI 계열은 본문 없는 암호문이 흔해 내면 턴마다 빈 줄이 여럿 선다). 두 CLI가 다른 것은 의도다. **opencode reasoning은 `--thinking` 없이는 오지 않는다**(run 루프가 그 플래그일 때만 낸다). `redacted_thinking`은 버린다. 생각 본문은 마크다운으로 해석하지 않는다(평문 — `Transcript.test`의 "접힌 한 줄 \"생각 · 약 N초\"이고, 펼치면 본문을 마크다운이 아니라 글자 그대로 보인다").

**`readLog`와 렌더러 스토어는 `RUN_EVENT_WINDOW` 한 값을 같이 본다** (`shared/events.ts`, spec FR-29·31·33). 끝에서부터 2,000개 **그리고** 800만 자이고, 무게는 `eventWeight` = 로그 한 줄의 길이(`JSON.stringify(event).length`)다. 따로 적으면 되살린 턴과 실시간 턴의 모양이 갈린다. 개수만 세던 때와 달리 이벤트 하나가 수십만 자일 수 있다. **`readLog`는 파일 전체를 읽지 않는다** — `core/db/repositories/logTail.ts`가 끝에서부터 64KiB 덩어리로 거꾸로 읽어 창이 차면 멈추고, 줄은 바이트 `\n`으로 가른다(덩어리 경계가 여러 바이트 글자에 걸려도 온전하다). 깨진 줄은 건너뛰고 창에도 세지 않으며, 혼자서 창보다 무거운 이벤트는 **양쪽 다** 남기지 않는다(한쪽만 "하나는 남긴다"면 둘이 갈린다). 스토어는 창 밖으로 버린 seq도 기억한다 — 늦게 온 옛 이벤트가 되살아나지 않게. 창 때문에 앞이 잘린 턴은 `앞의 기록 N개는 생략했습니다`(N = 첫 이벤트의 seq)를 보인다 — 그래서 **테스트 데이터의 run 첫 seq는 0이어야 한다**(0보다 크면 그 안내가 선다 — `Transcript.test`의 `LOG_LINE`과 배치를 정확히 보는 기존 테스트 넷의 첫 seq가 이것으로 1에서 0으로 바뀌었다). "`eventWeight`가 logWriter가 쓴 줄 길이와 같다"는 `shared/events.test.ts`가 아니라 `run.test.ts`가 고정한다 — `shared/`는 renderer 타입 검사(`tsconfig.web.json`)에도 걸려 node 모듈을 import할 수 없다.

**권한 거부 공지는 로그에 두 번 올 수 있다 — 화면이 `toolUseId`로 한 번만 그린다** (spec FR-19·41·NFR-3). claude는 `system/permission_denied`(best-effort)와 `result.permission_denials`(권위 있는 기록) 둘로 알리고 `parseLine`은 한 줄만 보므로 둘 다 공지가 된다. manager에서 거르면 manager가 이벤트 내용을 판단하는 첫 자리가 된다 — 거르지 않았다. 공지는 거부된 도구의 실패 줄 바로 뒤, 같은 스코프에 선다(`timeline.test`의 "권한 거부는 그 도구의 실패 줄 바로 뒤에 한 번만 선다 — system과 result가 둘 다 알려도", e2e는 `권한 때문에 막힘: Bash`가 정확히 하나인지 본다). opencode는 오류 문구(영어 문장 — `OPENCODE_DENIED_BY_ASK`·`_BY_RULE`)로 판정하므로 CLI가 문구를 바꾸면 공지만 조용히 빠진다(도구 실패 줄은 남는다).

**agent의 답은 마크다운이지만 HTML은 아니다 — 네 가지를 되살리지 말 것** (`renderer/components/Markdown.tsx`, spec FR-20~FR-26). agent 출력은 신뢰할 수 없는 입력이다 — 렌더링에 구멍이 있으면 그 스크립트가 preload의 앱 API로 `runs.start({ permission: 'full' })`을 부른다. (1) 원시 HTML을 요소로 되살리는 rehype의 raw 플러그인도, React의 innerHTML 주입 prop도 쓰지 않는다 — HTML은 글자로 보인다(`skipHtml`도 켜지 않는다: HTML 조각을 설명하는 답에서 조각이 사라지면 답이 거짓말이 된다). (2) 링크는 `shared/links.ts`의 `externalLinkOf`를 통과한 http(s)만 `<a target="_blank">`이고 나머지(`javascript:`·`file:`·상대 경로·`#조각`·`mailto:`·사용자 정보가 붙은 `github.com@evil.com`)는 글자다 — react-markdown의 기본 `urlTransform`은 끄고 `a`·`img` 컴포넌트에서 거른다. 통과한 링크의 `title`은 agent가 적은 제목이 아니라 실제 목적지다. (3) 이미지는 그리지 않는다(`[이미지: alt]` 글자). (4) 마크다운을 쓰는 곳은 답 칸과 펼친 턴의 text 블록, 상세 본문의 읽기 화면(`BodyField`, `item-windows` FR-22), 인박스에서 펼친 답(`inbox-summary` FR-3) 넷뿐이다 — 사용자 버블·도구 입력/출력·오류 카드는 평문이다. `Markdown.test`의 "적대적인 문서 전체에서 로드·실행·앱 안 탐색이 가능한 속성이 하나도 없다"가 DOM 전체를 훑어 고정한다(raw 플러그인을 끼우면 넷, `a`의 검사를 빼면 열셋이 빨개졌다). **완료 증명의 grep은 주석에도 걸린다** — `renderer/`의 주석에 그 두 이름이나 `window.oneDesk`를 그대로 적으면 `grep -rn "dangerouslySetInnerHTML\|rehype-raw" renderer/`와 위 경계 grep이 출력을 낸다(실제로 걸렸다 — `Markdown.tsx`의 설명이 이름을 풀어 쓰는 이유다).

**main도 막는다 — 렌더러 한 겹에 기대지 않는다** (`electron/main.ts`, spec FR-24). 앱 창이 원격 문서로 넘어가면 preload가 그 문서에도 붙는다. 새 창 요청(`setWindowOpenHandler`)은 `externalLinkOf`를 통과한 것만 `shell.openExternal`하고 창은 어느 쪽이든 만들지 않는다. 창 안 탐색(`will-navigate`)은 `isAppNavigation(target, appUrl)`이 통과시킨 것만이다 — 개발 서버면 같은 origin(Vite의 전체 새로고침), `file:`이면 **같은 문서**. `file:`의 origin은 전부 불투명한 `"null"`이라 origin을 비교하면 디스크의 아무 파일로나 넘어간다(`links.test`의 "file: 앱에서 다른 file: 문서는 막는다"). **다운로드도 막는다**(`session.defaultSession`의 `will-download`) — Chromium은 Windows·Linux에서 Alt+클릭한 링크를 새 창도 탐색도 아닌 다운로드로 처리해 위 두 가드를 비켜 간다(`nav-guard.e2e`의 "Alt+클릭한 링크는 내려받지 않는다"). 판정을 `shared/links.ts`에 두는 이유는 `core/app/reveal.ts`와 같다 — main에는 단위 테스트가 없고, 렌더러와 main이 같은 함수를 써야 한다. 실제 창 동작은 `e2e/nav-guard.e2e.ts`가 렌더러의 거름을 거치지 않고 `window.open`·`location`을 직접 불러 본다.

**답의 마크다운은 파싱 전에 예산을 잰다 — 파서가 던지면 앱 창 전체가 빈다** (`renderer/markdownBudget.ts`, spec FR-20 다듬음). `- ` 1,000번(2KB)이나 `>` 3,000번이면 mdast → hast 재귀가 스택을 넘기고, 렌더 중에 던진 오류를 받을 경계가 없으면 React 19가 루트를 통째로 내린다 — 답은 DB에 남으므로 그 대화를 열 때마다 빈 화면이다. 시간도 흔한 모양에서 제곱으로 는다(여는 기호 없는 `a_ ` × 33,000 = 15초). 그래서 `fitsMarkdownBudget`이 선형으로 재 넘으면 평문(`.md-plain`)이고, 그것을 빠져나간 오류는 `Markdown`의 오류 경계가 그 답만 평문으로 떨어뜨린다. **예산은 코드 울타리를 쫓지 않는다** — 울타리 판정이 파서와 한 번이라도 어긋나면(HTML 블록 안의 ```, 목록 항목과 같이 닫히는 울타리) 그 뒤를 세지 않아 판정 전체가 뚫린다. 대가로 빈 줄 없이 수백 줄 이어지는 코드와 서식 있는 수백 행의 표는 평문으로 떨어진다(spec §8의 6). `markdownBudget.test`·`Markdown.test`의 "무너뜨리는 입력"·`Markdown.boundary.test`가 고정한다.

**입력칸의 ↑↓는 이 대화의 지시를 불러온다 — 입력칸이 비었을 때만이다** (`renderer/promptHistory.ts`, `docs/sdlc/prompt-history/`). 규칙은 순수 함수 둘(`historyOf`·`stepHistory`)에 있고 `RunPanel`은 적용만 한다. history로 보는 것은 비었거나 **불러온 글을 손대지 않았을 때**뿐이다 — 한 글자라도 고치면 초안이고 그 뒤의 ↑↓는 줄 이동이다(`onChange`가 index를 되돌리는 것이 그 규칙의 절반이다 — 지우면 "불러온 글을 다 지우면…"이 빨개진다). 피커가 열려 있으면 피커가 먼저 갖고, 불러온 글이 `/`로 시작해도 피커를 열지 않는다(`setDismissed(true)` — 열리면 다음 ↑를 피커가 먹는다). 새 대화 칸에는 history가 없다. 넘기기 상태는 저장하지 않는다.

**초안은 `main.tsx`의 스토어가 쥔다 — RunPanel의 `useState`로 되돌리지 말 것** (`renderer/store/drafts.ts`·`DraftContext.tsx`, spec FR-31). Dock은 인박스·설정에 가면 언마운트되고 `ConversationPanel`은 대화를 바꿀 때마다 key로 재마운트된다 — 그 아래 어디에 두든 쓰던 지시가 사라진다(설정 화면 FR-11과 같은 이유). App state에 두면 한 글자마다 App 전체가 다시 그려진다. 키는 대화 id, 새 대화면 `new:<workspaceId>`이고 도크의 `ConversationPanel` key도 같은 값이다 — `'new'`로 두면 새 대화 칸이 workspace를 넘어 옛 인스턴스로 남는다(`Dock.test`의 "workspace가 바뀌면 새 대화 칸도 새로 시작한다"). **전송이 성공하면 effect를 기다리지 않고 그 자리에서 비운다** — 새 대화의 첫 턴이면 `onStarted`가 입력부를 갈아끼우는데, 두 갱신이 한 번에 그려지면 방금 보낸 지시가 새 대화 칸에 되살아난다(`RunPanel.test`의 "전송이 성공한 그 순간 입력부가 갈아끼워져도 초안이 비워진다"). `useDraftStore()`는 Provider가 없으면 던진다 — 모듈 전역 기본값을 두면 Provider 한 줄을 빠뜨려도 조용히 돌고 테스트끼리 초안이 샌다. `main.tsx`의 그 한 줄은 단위 테스트가 못 잡으므로(각 테스트가 제 Provider를 세운다) `e2e/composer.e2e.ts`의 인박스 왕복이 맡는다. `useState`로 되돌리면 `RunPanel.test`의 "다시 마운트해도 쓰던 지시가 남는다"와 `App.test`의 "쓰던 지시는 인박스에 다녀와도 남는다"가 빨개진다. 남은 틈 하나: "다시 실행" 뒤 그 지시를 고치다 인박스에 다녀오면 고친 글이 원래 지시로 되돌아간다(App이 `draftPrompt`를 쥐고 있고 RunPanel의 그 effect가 마운트마다 돈다 — spec FR-31 다듬음).

**예약은 "뿌리가 아닌 pending"이다 — 대화록이 아니라 입력칸 위 칩이 그린다** (`Transcript.tsx`의 `isReservation`·`reservationOf`, spec FR-30). 대화록의 거름과 입력부의 칩이 같은 함수를 쓴다 — 따로 적으면 예약이 두 곳에 그려지거나 어디에도 없다. **뿌리 pending은 예약이 아니다** — 새 대화의 첫 지시가 슬롯을 기다리는 것까지 빼면 대화록이 비어 무엇이 걸려 있는지 보이지 않는다. 그 턴은 대화록에 **같은 `Turn`**으로 남고 상태 줄만 대기 모양(`대기 중 · 실행 슬롯이 비면 시작합니다 · 대기 취소`)이다 — 따로 그리면 시작하는 순간 다른 컴포넌트로 갈아끼워져 펼쳐 둔 것이 풀린다. 그때 입력부는 칩이 아니라 안내(`role="status"`)다. 칩의 이유는 도는 턴이 있으면 "앞 턴이 끝나면 보냅니다", 없으면 "실행 슬롯이 비면 보냅니다"다. "다시 보내기·답하기"가 붙는 "마지막 턴"도 예약을 빼고 세고, 예약이 있으면 둘 다 잠긴다(대화당 예약은 하나다). 대화록이 예약을 거르지 않으면 `Transcript.test`의 "이어 보낸 지시(뿌리가 아닌 pending)는 대화록에 없다"를 포함해 다섯, 뿌리 pending까지 거르면 셋이 빨개진다.

**멈추는 자리는 셋이고 도크 헤더에는 없다** (spec FR-28·FR-29). 입력부의 `중지`(도는 턴이 있고 입력이 비었을 때 전송 버튼 자리), 대화 헤더의 `멈추기`(이름 `이 대화의 실행 멈추기`), 대화록 상태 줄의 `멈추기`(이름 `실행 중인 턴 멈추기`)다. **입력부 중지와 헤더 멈추기는 번갈아 선다** — 헤더의 것은 입력칸에 초안이 있을 때만이다(spec §8의 3). 판정은 한 함수(`isBlankDraft`)이고 헤더는 초안 스토어를 듣는다(`useDraftFilled` — 스토어의 `subscribe`). 그래서 도는 턴 하나에 한 화면의 멈추기는 늘 둘이다. 셋 다 running일 때의 `conversation.active`만 겨누고 예약은 건드리지 않는다(예약은 이어서 뜬다 — conversation-fixes FR-9). 헤더의 것이 있어야 하는 이유: 입력칸에 초안이 있으면 전송 버튼이 실행(예약)이 되고, 대화록을 위로 올려 두면 상태 줄이 화면 밖이다. 실패는 전부 도크의 `cancel`을 타 도크 배너로 보인다. 도크 헤더에 되살리지 말 것 — `Dock.test`의 "도크 헤더에는 취소가 없다 — 토글과 슬롯 표시기뿐이다". **Esc로는 멈추지 않는다** — 이 앱의 Esc는 "안쪽부터 푼다"(아래)이고 멈춤은 되돌릴 수 없다.

**도크의 Esc는 안쪽부터 푼다 — 안쪽의 Esc는 `preventDefault`와 `stopPropagation`을 같이 한다** (spec FR-39). 순서는 피커 · 이름 편집 · 헤더 메뉴 · 사용량 팝오버 · 슬롯 상한 편집 → 보이는 탭의 "열린 항목 닫기"(`useDetailClose`)다. 안쪽 하나가 전파를 막지 않으면 같은 Esc가 바깥까지 푼다. React의 `stopPropagation`은 document까지 닿지 않으므로 App의 Esc도 같이 돌지 않는다.

**바닥 따라가기의 계기는 내용 버전이다 — 내용의 높이 변화가 아니다** (`renderer/hooks/useFollowBottom.ts`, spec FR-42). 대화록이 바닥에서 24px 안이면 붙어 있고, 붙어 있을 때 **내용 버전**(보이는 턴마다 `id:상태:답 길이:오류 길이`와 활성 턴 이벤트의 `수:마지막 seq`)이 바뀌면 내려간다. 사용자가 턴을 펼치거나 접은 것은 버전이 아니다 — 지난 턴의 `자세히`를 눌렀는데 바닥으로 튀면 방금 누른 것이 사라진다. 그래서 ResizeObserver는 **스크롤러 자신의 상자 높이(`clientHeight`)만** 본다: 도크를 끌거나 예약 칩이 떠 칸이 줄면 scrollTop이 위를 기준으로 남아 바닥이 가려지므로(실측: 하한까지 끌면 72px 떨어졌다) 붙어 있을 때 바닥을 지키되, 칸 높이가 같으면 아무것도 하지 않는다. 내용 높이를 계기로 쓰면 `ConversationPanel.test`의 "펼쳐도 바닥으로 가지 않는다"가 빨개진다. 이벤트 수만 보면 스토어 상한(run당 2,000개·800만 자 — `RUN_EVENT_WINDOW`)에 닿은 뒤 오는 줄을 못 본다("스토어 상한에 닿은 뒤에 오는 줄도 따라간다"). 펼침에는 스크롤 이벤트가 없으므로 대화록 안을 누르면 한 프레임 뒤에 "붙어 있다"를 다시 잰다.

**대화록과 입력부는 같은 방식으로 잰다 — 폭만 맞추지 말 것** (`renderer/index.css`의 `.transcript`·`.conversation-panel .run-panel`, spec §4). 둘 다 좌우 24px 안쪽 여백 + `scrollbar-gutter: stable both-edges` + 가운데 선 최대 `--conversation-width`(1280px) 열이다. 폭만 같게 계산하던 때는 대화록에 스크롤바(Windows 15px)가 서면 턴 열만 밀리고, 예약 칩이 떠 넘치기 시작하는 순간 대화록이 옆으로 튀었다. 입력부는 그 속성이 걸리도록 `overflow: hidden`이다(피커는 최상위 레이어, 드롭다운은 네이티브라 잘릴 것이 없다). `conversation.e2e`가 하한 도크에서 턴 열과 입력 카드의 좌우 끝이 1px 안인지 본다. **모노 글꼴은 `--font-mono` 토큰이다** — generic `monospace`는 한국어 Windows에서 GulimChe라 `.`이 `,`처럼, 경로의 `\`가 `₩`로 보인다(`timeline.e2e`가 CDP로 실제 글꼴을 묻는다). UI 글꼴(`system-ui` = Malgun Gothic) 자리의 `₩`는 아직 그대로다(spec §8의 7).

**상태 이름은 한국어 표이고, e2e는 목록 줄을 문구가 아니라 클래스로 잡는다** (`renderer/runStatus.ts`·`e2e/dock.ts`, spec FR-45·§6 우려 9). 대화록의 상태 알약과 목록 점의 `aria-label`·`title`이 `RUN_STATUS_LABELS`(`대기 중`·`실행 중`·`완료`·`실패`·`취소됨`·`중단됨`)를 쓴다. agent 이름도 `renderer/agents.ts`의 `AGENT_LABELS` 한 표다(권한 이름의 `permission.ts`와 같은 이유 — 실행 패널·설정 화면·`AgentStatusList`·헤더 부제·메타 줄이 같이 쓴다). **클래스는 enum 그대로다**(`.status-<enum>`) — 색과 e2e가 거기 걸려 있다. 예전 e2e 아홉 파일은 줄 버튼의 영어 이름(`/succeeded.*제목/`)으로 잡다가 한꺼번에 깨졌다 — 지금은 `convRow(page, text)`(`.dock-conv` + `hasText`)와 `waitConvStatus(page, text, status)`(그 줄의 `.status-dot.status-<enum>`)를 쓴다. 한국어 정규식으로 옮기지 말 것 — 문구가 바뀔 때마다 또 깨진다. `e2e/dock.ts`는 `RunStatus`를 옮겨 적는다(eslint가 e2e의 `@shared` import를 막는다).

**e2e 셀렉터가 이렇게 바뀌었다** (`docs/sdlc/conversation-timeline/`).

- 가짜 CLI의 텍스트 "작업 중"이 상태 줄의 "작업 중"과 겹친다 — `page.getByText('작업 중')`은 strict 위반이다. 접힌 턴은 `.turn-answer`, 펼친 턴은 `.tl-text`로 좁힌다(core-loop는 흐르는 답을 볼 창을 벌려고 `ONE_DESK_FAKE_DELAY_MS=4000`이다 — 끝나면 최종 답으로 바뀌어 사라진다).
- 예약은 대화록에 없다 — 이어 보낸 턴은 칩(`.composer-queue`)을 먼저 기다리고, 시작된 뒤 대화록의 `.turn-user`를 기다린다. `page.getByText('대기 중')`은 칩의 단독 span(`.composer-queue-label`) 하나에 걸린다(상태 알약의 `대기 중`은 뿌리 pending에서만 대화록에 나온다).
- 새 대화는 `{ name: '새 대화', exact: true }`(옛 `＋ 새 대화`), 도크 토글은 `대화창 숨기기`/`대화창 보이기`, 옛 `.turn-info`는 `.turn-meta`다. 컨텍스트 점유는 턴이 아니라 헤더 링의 이름(`사용량, 컨텍스트 5%`)으로 잡는다. `.run-settings`·`.run-log`·`.log-*`·`.dock-cancel`·`.turn-pending`은 없어졌다. 작업 디렉토리 옵션의 글자는 repo 이름뿐이라 경로는 옵션의 `title`로 본다(settings·triage가 이것으로 한 번 깨졌다).
- `ONE_DESK_FAKE_SCRIPT=timeline`이면 가짜 CLI가 기본 시나리오 대신 도구·편집·mcp와 적대적인 마크다운 답을 낸다(줄 사이 `ONE_DESK_FAKE_STEP_MS`, 기본 300ms). **기본 시나리오를 건드리지 말 것** — 기존 e2e 전부가 거기 기댄다.
- `https` 링크를 누르는 e2e는 `app.electron.evaluate`로 main의 `shell.openExternal`을 기록만 하게 바꿔 세운다 — e2e가 사용자의 브라우저를 열면 안 된다. 코드 복사를 보는 e2e는 사용자의 클립보드를 덮으므로 `finally`에서 되돌린다.

**새 이름이 늘었다 — 부분 일치로 부딪히지 않게 고른 것들이다** (spec NFR-6). `중지`·`실행 중인 턴 멈추기`·`이 대화의 실행 멈추기`·`예약 취소`·`대기 취소`·`다시 보내기`·`답하기`·`응답 복사`·`코드 복사`·`명령 복사`·`대화 메뉴`·`이름 바꾸기`(menuitem)·`대화 끝내기`(menuitem)·`사용량, 컨텍스트 …`·`최신으로 이동`·`대화창 최대화`·`대화창 원래 크기로`·`대화창 숨기기`·`대화창 보이기`·`새 대화`·`작업 디렉토리 경로 복사`. **`작업 디렉토리 경로 복사`는 알약의 이름 `작업 디렉토리`를 부분 문자열로 품는다** — 이어 가는 대화에서 `getByLabel('작업 디렉토리')`는 반드시 `{ exact: true }`로 쓴다. 피한 충돌: **도크 토글에서 글자 "실행"을 버렸다** — 아이콘이 `aria-hidden`이면 토글 이름이 정확히 "실행"이 되어 전송 버튼의 exact와도 부딪힌다. **"접기"/"펼치기"도 쓰지 않는다**(턴의 `접기`). 최대화의 반대는 "원래 크기로"다. **대화 제목은 버튼이 아니다** — 접근성 이름이 제목과 같은 버튼이 생기면 이슈 줄(`{ name: <이슈 이름>, exact: true }`)과 부딪힌다(대화 제목이 곧 담은 이슈 이름이다). 키보드 경로는 `⋯` 메뉴다. `자세히`·`응답 복사`는 턴마다 하나라 e2e는 턴으로 좁혀 잡는다. 이름 편집 칸은 목록 줄과 헤더가 같은 이름(`<제목> 새 이름`)이지만 편집 state가 하나(`renaming: { id, where }`)라 한 번에 한 자리뿐이다.

**인박스 소속은 뿌리의 `reviewedAt`으로 판정한다.** 확인·보관·취소 같은 "인박스에서 내리는" 동작은 전부 **뿌리(root run) id**에 찍어야 한다. 턴 id에 찍으면 아무 일도 일어나지 않는다 — 대화는 인박스에 그대로 남는다. 실제로 `execution.cancel()`이 이 자리에서 걸렸다: 예약된 뒤 턴을 취소하면서 그 턴의 id에 확인 표시를 찍었더니, 뿌리는 계속 미확인으로 남아 대화 전체가 "대기 중 취소됨"으로 인박스에 다시 떴다(C-1-a). 반대로 뿌리에 찍는 것만으로는 새 문제가 생긴다 — `markReviewed`는 한 번 찍히면 스스로 지워지지 않으므로, 뿌리(=첫 턴)를 실행 중에 취소하면 그 대화는 세션이 살아 있어 계속 이어갈 수 있는데도 이후 어떤 턴도(`needs_answer`로 멈춘 턴을 포함해) 인박스에도 배지에도 다시 나타나지 않는다(C-1-b). 그래서 반대쪽 절반이 반드시 같이 있어야 한다: **`create()`가 `parentRunId`를 받으면(=기존 대화에 새 턴을 잇는 것이면) 뿌리의 `reviewedAt`/`reviewedKind`를 지운다.** 확인 표시를 찍는 자리(취소·확인함·보관)와 지우는 자리(새 턴 생성)가 항상 짝을 이뤄야 한다 — 한쪽만 고치면 반대 방향으로 조용히 깨진다.

**취소가 뿌리에 찍는 것은 그 대화에 취소 대상 말고 활성 턴(running·pending)이 없을 때만이다** (`core/execution.ts`의 `archiveRootIfIdle`, `docs/sdlc/conversation-fixes/` FR-8). 찍는 자리는 여전히 뿌리다 — 바뀐 것은 **언제** 찍느냐다. 예전에는 어느 분기든 찍어서, 2턴이 도는 중 예약한 3턴을 취소했을 뿐인데 2턴이 답변 필요·실패로 끝나도 인박스·배지에 안 떴다. 판정은 누른 순간 한 번으로 끝나지 않는다: **실행 중에 멈춘 턴은 그 프로세스가 `canceled`로 끝날 때(`finish`, `stopRequested`) 한 번 더 판정한다** — 도는 턴을 멈추고 프로세스가 내려가기 전에 예약까지 취소하면 두 판정이 서로를 활성으로 보고 아무도 찍지 않는다. 멈추지 못하고 제 결과로 끝났으면 찍지 않는다. **멈출 프로세스가 없는 취소는 아무것도 하지 않는다**(`manager.isRunning` 가드) — 턴이 실패로 끝나는 순간과 누른 순간이 겹치면, 렌더러가 종료 push를 받기 전에 온 취소가 방금 생긴 결과를 인박스에서 조용히 뺀다. 이 셋을 되돌리면 `execution.test.ts`의 "도는 턴 뒤의 예약을 취소해도 뿌리에 찍지 않는다"·"도는 턴을 멈추고 그 프로세스가 끝나기 전에 예약까지 취소해도, 대화가 인박스에 남지 않는다"·"이미 끝난 턴에 뒤늦게 온 취소는 뿌리에 찍지 않는다"가 빨개진다. **다른 활성 턴이 없는 경우의 C-1("취소하면 대화째 빠진다")은 그대로다** — 같은 파일의 "(C-1)" 두 테스트가 좁혀진 채 지킨다.

**launch 중인 run도 취소를 받는다 — 행은 있고 큐에는 아직 없는 틈이다** (FR-7). `launch`는 pending 행을 만들어 먼저 알린 뒤 실행 파일 확인·`verifyRunnable`(opencode는 `opencode debug config` 프로세스)·MCP 준비를 await하고 나서야 enqueue한다. 그 틈의 취소는 큐에도 manager에도 닿지 않아 **턴이 그대로 돌았다.** 그래서 `launching` 표식에 요청만 기록하고, launch가 await 뒤마다(그리고 enqueue 직전에) 요청을 보고 토큰을 폐기한 뒤 `canceled`(`startedAt` null)로 끝낸다. 요청이 있으면 그 단계가 실패했더라도 실패가 아니라 취소로 끝난다. **표식은 launch의 모든 출구에서 지운다**(try/finally) — 새도 동작으로는 드러나지 않아 `launchingCount()`가 테스트에서 지킨다("launch가 어느 출구로 끝나든 표식을 남기지 않는다"). 대기 중 취소와 launch 중 취소는 같은 `finishUnstarted`를 탄다 — 그것이 `representativeTurn`이 건너뛰는 "시작하지 못하고 취소된 턴"을 만드는 유일한 자리다.

**세션 id는 도는 중에 저장한다 — 종료 기록까지 기다리지 않는다** (FR-16). 예전에는 session 이벤트의 id가 manager 지역 변수와 로그에만 있다가 `markFinished`에서야 DB에 들어가, 첫 턴이 도는 중 앱을 끄면 `reapStale`이 interrupted로 내린 행에 세션이 없어 그 대화를 이으면 "이어받을 세션이 없습니다"로 실패했다. 이제 manager가 새 세션 id를 알게 되는 즉시 run마다 넘긴 `StartSpec.onSession`을 부르고 실행 서비스가 `runs.saveExternalSessionId`로 쓴다(`external_session_id IS NULL`일 때만, 빈 문자열은 무시). 콜백이 던지면 manager가 삼켜 `onError`로 보낸다 — 스트림 data 핸들러 안이라 새면 메인 프로세스가 죽는다. **짝이 되는 규칙: `markFinished`의 `externalSessionId: null`은 있던 값을 지우지 않는다** — manager.start가 세션을 배운 뒤 거부되면 실행 서비스는 null로 끝내는데, 덮으면 이을 수 있던 대화가 끊긴다. `execution.test.ts`의 "첫 턴이 도는 중 앱이 꺼져도 그 대화를 이을 수 있다 (FR-16)"·"세션을 배운 뒤 manager.start가 거부돼도 도는 중에 남긴 세션을 지우지 않는다"가 고정한다.

**패널은 목록을 읽은 뒤에만 "열린 항목이 목록에 없다"를 믿는다** (`useIssues`·`useMemos`의 `loaded`, period-report FR-19).
`IssuePanel`·`MemoPanel`의 "열린 항목이 목록에서 사라졌으면 접는다" effect가 예전에는 마운트 순간(목록이 아직 빈 배열)에도
돌아, **다른 workspace에서 건너와 연 항목**(리포트의 이슈 줄)이 목록이 오기도 전에 닫혔다. 같은 workspace 안에서만 열던
동안에는 목록이 이미 있어 드러나지 않았다. `loaded`는 지금 범위(workspace·repo)의 목록을 한 번이라도 읽었는가이고, 실패도
읽은 것으로 친다. 두 훅·두 패널이 대칭이다. **패널 테스트의 가짜 `list`는 매번 새 배열을 돌려준다** — 같은 배열을 고쳐
돌려주면 React가 갱신을 건너뛰어, "지우면 상세가 닫힌다"가 마운트 순간의 접힘 덕에 공짜로 통과하고 있었다.

**`updatedAt`으로 "사람이 마지막으로 본 시각"을 판정하면 안 된다.** agent가 MCP `update_issue`로 본문을 고쳐도 `updatedAt`이 올라가므로, 사람이 그 이슈를 본 적이 없는데 "방금 본 것"이 된다. **agent가 건드린 이슈일수록 조용해진다** — 정확히 거꾸로다. 그래서 `seenAt`이 따로 있고, `markSeen`은 `buildPatch`를 타지 않는다. 이슈 목록 정렬은 `updatedAt DESC`가 아니라 **`seenAt` 오래된 순**이다(안 본 것이 위로). 되돌리지 말 것.

**`markSeen` 뒤에 목록을 다시 읽으면 안 된다.** 정렬이 `seenAt` 오래된 순이라, 이슈를 여는 순간 목록을 갱신하면 **방금 클릭한 항목이 눈앞에서 맨 아래로 점프한다.** `IssueDetail`의 `markSeen` effect가 `onChanged`를 부르지 않는 이유다.

**"정리 안 됨"과 "미지정"은 다른 말이다.** 전자는 훑기 대기열(`triagedAt IS NULL`), 후자는 지금 묶은 축의 값이 비었다는 뜻이다. 마이그레이션 `0003`이 백필한 이슈는 `triagedAt`은 있는데 축이 비어 있어 두 값이 갈린다 — 같은 단어로 쓰면 "정리 안 됨 0건인데 미분류 그룹에 3개"라는 화면이 나온다.

**CodeMirror는 한 벌이어야 한다 — 올릴 때 `pnpm.overrides` 여덟을 같이 올린다** (`docs/sdlc/code-editor/` plan 위험 1).
`@codemirror/state`가 두 인스턴스면 확장이 거부되거나 강조가 조용히 안 먹는다. pnpm 10은 하위 의존성을 가장 새 판으로 고르므로
직접 의존만 박아서는 언어 패키지의 `^6.x`가 새 판을 끌어온다 — `package.json`의 `pnpm.overrides`가 `state`·`view`·`language`·
`@lezer/highlight`와, 2주가 안 된 판을 끌어오던 `@lezer/lr`·`css`·`markdown`·`javascript`를 묶는다. 올린 뒤에는
`pnpm why @codemirror/state`로 한 벌인지 본다.

**Excalidraw를 import하는 것은 `renderer/components/drawing/DrawingCanvas.tsx` 하나이고, 부르는 쪽은 `lazy`다** (`docs/sdlc/drawings/` FR-20).
Excalidraw는 JS만 수 MB다 — 다른 파일이 값 하나라도 import하면(합치기 함수 `reconcileElements`까지) 앱 시작 청크에 통째로 든다. 그래서
`sync.ts`는 합치기를 인자로 받는다. 타입 import(`import type`)는 괜찮다. 조용히 깨지는 넷:
(1) **`excalidrawSetup.ts`가 그 파일의 첫 import여야 한다** — Excalidraw는 모듈을 불러오는 순간 글꼴을 등록하며 주소를 만든다. 모듈 본문에서
`window.EXCALIDRAW_ASSET_PATH`를 세우면 늦어 글꼴이 esm.sh로 간다(CSP가 막는다 — 손글씨가 시스템 글꼴로 그려진다). 그 값은 **문서 주소 기준의
절대 URL**이다 — `./`로 시작하면 Excalidraw가 `location.origin`으로 푸는데 file:의 origin은 `"null"`이다. 글꼴(14 MB, 한글은 Xiaolai)은
`build/viteExcalidrawAssets.ts`가 `out/renderer/excalidraw-assets/fonts`로 복사한다(`cpSync`가 아니다). 같은 모듈이 `window.FontFace`를 감싸
원본 목록에서 `https://esm.sh/@excalidraw/excalidraw@`만 걷는다 — Excalidraw는 글꼴마다 원격 대체 원본을 붙이고 Chromium은 그것을 등록할 때마다
CSP 위반을 찍는다(칸을 열 때마다 231줄). (2) **장면은 지운 요소(`isDeleted`)를 묘비로 남겨 저장한다 — `serializeAsJSON`을 쓰지 말 것.** 그것은
지운 요소를 거르고, 묘비가 없으면 아직 그 요소를 가진 다른 창의 합치기가 그것을 되살린다(`sync.test`의 "지운 요소를 남겨 저장한다", e2e의
"창에서 전부 지우고 칸에서 하나 그린다"). (3) **Excalidraw는 다시 그려질 때마다 onChange를 부른다** — 넘기는 속성(`UIOptions`·`onPaste`·
`excalidrawAPI`·메뉴 자식)이 렌더마다 새것이면 부모의 "저장 중" 표시 한 번이 onChange를 부른다. `sync`가 날아가는 저장의 열쇠(`saving`)를
같이 보지 않으면 같은 장면의 저장이 늘 대기로 남아 **창 닫기(`guardUnload`)가 끝나지 않았다**(e2e에서 앱 종료가 멈췄다 — 단위 테스트는 초록이었다).
(4) **라이브러리 버튼 숨김은 `.drawing-canvas .excalidraw .sidebar-trigger__label-element`다** — Excalidraw의 CSS가 지연 청크로 뒤에 불려
같은 구체성이면 그것이 이긴다. 키: 캔버스 안의 Esc · Ctrl+Z는 Excalidraw가 전파를 막고(그래도 감싸는 요소가 Esc를 막는다), `?`는
`isEditableTarget`이 `.excalidraw`를 글 받는 자리로 봐 앱 도움말이 같이 열리지 않는다. 이미지 파일 붙여넣기 · 끌어 놓기는 `tools.image: false`가
막고, 끌어 놓은 `.excalidraw` 파일(장면을 통째로 바꾼다)은 감싸는 요소가 capture에서 막는다. **jsdom은 Excalidraw를 그리지 못한다** — `DrawingPane`·
`DrawingWindow` 테스트는 `./DrawingCanvas`를 `vi.mock`으로, `Dock.test`는 `./drawing/DrawingPane`째 바꾼다. 사이드바 `RepoStrip`이 그림 개수를
읽으므로(`useDrawings`) 그것을 그리는 테스트의 가짜 클라이언트에 `drawings.list`와 `events.onItemChanged`가 있어야 한다.

**jsdom에서는 CodeMirror를 그릴 수 없다 — 코드 칸이 파일을 여는 단위 테스트는 `CodeEditor`를 `vi.mock`으로 바꾼다.** 측정 API
(`getClientRects`)가 없어 "처리되지 않은 오류"로 테스트 파일이 실패한다(`FilePane.test`·`Dock.test`가 대역을 둔다). 그래서
Ctrl+S·바깥 글 교체·처음 갈 줄·언어 조각 불러오기는 `e2e/code-pane.e2e.ts`만 본다 — `CodeEditor`에 판정을 두지 말 것.
`App`·코드 칸을 그리는 테스트는 `CodeBufferProvider`가 있어야 한다(기본값이 없어 던진다 — 초안 스토어와 같은 규칙).
xterm도 같다 — `TerminalView`(xterm 껍데기)에 판정을 두지 않고, `TerminalPane.test`는 그것을 대역으로 바꾸며 `Dock.test`는
`TerminalPane`째 바꾼다. **대역은 `onReady`를 effect에서 한 번만 불러야 한다** — 그릴 때마다 부르면 열기 → state → 다시 그리기가
끝없이 돈다(실측).

**`node-pty`는 네이티브 모듈이다 — 네 자리가 같이 있어야 한다** (`docs/sdlc/code-editor/terminal-plan.md` 0·11단계). (4)부터:
**`electron-builder.yml`의 `npmRebuild: false`를 지우지 말 것** — electron-builder는 패키징하며 모든 네이티브 모듈을 다시 빌드하는데
node-pty의 사전 빌드를 알아보지 못하고 소스에서 컴파일하려다 실패한다(`GetCommitHash.bat` — npm 패키지에 없다). 로컬 `pnpm run pack`과
CI의 `electron-builder --win`이 같이 깨진다. Electron용 빌드는 postinstall이 이미 했다. (1) `dependencies`
(패키징에 실린다), (2) `pnpm.onlyBuiltDependencies` — pnpm 10은 목록에 없는 패키지의 설치 스크립트를 건너뛰는데 node-pty의 설치
스크립트(`prebuild.js || node-gyp rebuild`)가 사전 빌드를 고르는 자리다, (3) `electron-builder.yml`의 `asarUnpack` — `.node`뿐 아니라
`conpty.dll`·`OpenConsole.exe`를 자기 폴더에서 찾아 띄우므로 폴더째 asar 밖이다. 1.1.0은 N-API 사전 빌드(Windows x64·arm64, macOS)를
품어 그 플랫폼에서는 **컴파일하지 않고**, Electron을 올려도 다시 빌드하지 않는다(Windows 개발 장비의 node-pty에는 electron-rebuild의
사본 폴더 `bin/`이 없다). 리눅스는 사전 빌드가 없어 설치 스크립트가 컴파일하고 postinstall의 `electron-rebuild -w better-sqlite3`도 다시
빌드한다 — 릴리스는 위 리눅스 항목대로 컨테이너에서 다시 빌드한다.
core는 그것을 import하지 않는다 — `CoreOptions.spawnPty`(**필수**)로 main이 넘긴다. **core 테스트의 가짜 pty pid는 있을 수 없는
번호(2147483644)여야 한다** — repo 삭제·앱 종료가 Windows에서 진짜 `taskkill /T /F`를 부르므로, 실제 프로세스와 겹치면 그것을 죽인다.

**Git Bash는 PATH의 `bash`로 찾지 않는다 — `git.exe`에서 거슬러 오른다** (`core/terminal/shell.ts`의 `findGitBash`, terminal-tabs FR-10).
PATH에는 `C:\Windows\System32`가 Git보다 앞에 오는 일이 흔하고 그 `bash.exe`는 WSL을 띄우는 껍데기다. `git.exe`의 폴더가 `cmd`·`bin`이면 부모,
`mingw64\bin`이면 그 위의 위가 Git 루트다(이 장비는 PATH의 첫 `git`이 `mingw64\bin`에 있다), 이어 고정 설치 자리 셋. SystemRoot·WindowsApps 아래는
따로 거른다. cmd는 `%ComSpec%`가 아니라 `%SystemRoot%\System32\cmd.exe`다 — 사용자가 바꿀 수 있는 값이라 "cmd"가 다른 것을 띄울 수 있다.
**WSL 탭의 pidfile은 탭마다(`term-<tabId>.pid`)다** — `term-<repoId>`로 되돌리면 한 repo의 두 WSL 탭이 같은 파일을 써 하나를 닫을 때 다른 탭의
세션을 겨눈다(`service.test`·`index.test` 둘 다 잡는다). **띄우는 중에 끝내면 돌아온 셸을 곧바로 끝낸다** — `killRepo`·`killAll`이 세대를 올리고
`launch`가 spawn 뒤에 본다(앱 종료면 동기로). 없으면 지운 repo의 셸이 목록에 들어가 앱을 끌 때까지 돈다. 다시 시작은 같은 탭 id·같은 자리
(`Map.set`)이고 그 사이 탭을 닫았으면 새 셸을 끝낸다. 다시 시작이 셸을 못 띄우면 그 탭은 core에서 사라지고 칸이 목록을 다시 읽는다.

**ConPTY는 닫히며 콘솔에 붙은 자식을 같이 끝낸다 — 탭 닫기의 트리 종료는 콘솔 밖 손자로만 보인다** (terminal-tabs plan 10단계 변이). 탭 닫기를
`taskkill /T` 없이 pty kill만으로 바꿔도 탭에서 띄운 `node`는 죽어 e2e가 초록이었다. 그래서 `terminal.e2e`의 탭 시나리오는 Windows에서
`detached`로 띄운 손자의 pid를 본다(posix의 닫기는 pty kill이라 setsid한 손자는 남는 것이 규칙 — 그 갈래는 평범한 node다). 변이를 돌리면
손자가 살아남으니 직접 치운다.

**터미널 e2e는 셸이 조용해질 때까지 기다린 뒤 친다** (`e2e/terminal.e2e.ts`의 `waitShellIdle`). PowerShell은 프로필을 읽는 동안 친
글자를 버린다 — 이 장비의 conda 프로필은 3초 가까이 걸려 입력이 통째로 사라졌다(실측). 프롬프트 모양에는 기대지 않고, 명령은 계산을
품게 써서(`echo "api-$(40+2)"`) 되울림이 아니라 출력에만 나타나는 글자(`api-42`)를 기다린다. xterm은 DOM 렌더러라 보이는 줄이
`.xterm-rows`에 있다. **칸은 개발 모드에서 두 번 마운트된다**(StrictMode) — 붙기 응답이 왔을 때 껍데기가 바뀌었으면 버린다
(`TerminalTabView`의 `view.current !== handle`), 안 그러면 스냅샷이 두 번 찍힌다. 탭은 `getByRole('tab', { name, exact: true })`로,
보이는 탭은 `{ selected: true }`로 잡는다 — 옛 `.terminal-shell`(머리의 셸 이름)은 없어졌다. `새 터미널`·`셸 고르기`는 `aria-disabled`로 잠기는데
Playwright는 그것을 비활성으로 보아 `click()`이 30초 기다린다 — 잠긴 단추를 누르는 e2e는 `force: true`다.

**앱 창의 `beforeunload`는 `closeGuard`다 — 패널 창은 `guardUnload` 그대로다** (`renderer/main.tsx`). 대기 중인 저장을 먼저
흘려보내고, 그 `close()`가 다시 부른 `beforeunload`에서 코드 칸의 고친 글을 본다. **e2e에서 칸에 고친 글을 남긴 채 끝내면
드라이버의 `close()`가 확인 창에 막힌다** — 저장하거나 버리고 끝낸다.

**대화록 편집 줄의 `코드 칸에서 열기`는 이름에 경로가 없다 — 경로를 넣지 말 것.** 기존 e2e 셋(`events`·`timeline`)이 파일 줄을
`{ name: /auth\.ts/ }`로 잡는데 처음에 `<경로> 코드 칸에서 열기`로 지었더니 그 셀렉터가 두 버튼을 잡아 strict 위반으로 깨졌다.
어느 파일인지는 `aria-describedby`가 그 줄의 경로를 가리켜 말한다. e2e는 줄로 좁혀 잡는다(`.tl-file-row` + `hasText`) — 표시
경로는 CLI의 구분자 그대로라 Windows에서 `src\auth.ts`다. `파일` 버튼도 이름이 짧다 — `{ name: '파일', exact: true }`로 잡는다.

**색은 `renderer/index.css` 맨 위의 `:root` 토큰에서만 나온다 — 규칙 안에 hex를 직접 쓰지 말 것.**
다크 스킴(`prefers-color-scheme: dark`)은 같은 이름의 값만 바꾸므로, hex를 하나라도 직접 쓰면
그 자리만 다크에서 흰 채로 남는다. 새 색이 필요하면 토큰을 더하고 다크 값도 같이 정한다.
글꼴 크기는 rem이다. 안내문·빈 상태를 `opacity`로 흐리게 하지 않는다(대비 4.5:1 아래로
떨어진다) — `--text-muted`를 쓴다. 규칙은 `DESIGN.md`.

**슬래시 피커는 `popover` + CSS anchor positioning으로 최상위 레이어에 뜬다.** 인라인이면
"/"를 칠 때마다 위 내용이 밀리고, 도크 안에 `position: absolute`로 두면 `.dock-body`의
overflow에 잘린다. jsdom에는 `togglePopover`가 없어 옵셔널 호출이다 — 단위 테스트에서는
그냥 보통 요소로 보인다. 입력창의 `aria-controls`·`aria-activedescendant`가 피커의 id를
가리키므로 option의 id 규칙(`optionId`)을 바꾸면 그 둘도 같이 본다.

**맥락 칩의 접근성 이름은 `<이름> 맥락에서 빼기`다.** 보이는 글자에는 동작이 없으니 e2e와
`App.test`가 이 이름으로 칩을 잡는다. 담기 버튼(`맥락에 담기`)과 부분 문자열이 겹치지
않게 고른 것이다. 실행 단축키 안내는 `renderer/shortcut.ts`가 플랫폼에 따라 정한다 —
placeholder에 ⌘를 직접 쓰면 Windows 사용자에게 없는 키를 가리킨다.

**아이콘은 `renderer/components/icons.tsx`에서만 온다.** 유니코드 글리프(✎ 🗑 ⧉ ▾)를 버튼에
직접 넣지 않는다 — 글꼴마다 굵기가 달라 한 줄에서 어긋난다. 아이콘은 전부 `aria-hidden`이라
버튼의 이름은 반드시 `aria-label`이 준다. 예외는 훑기 배너의 `⚠`인데,
테스트가 그 글자를 텍스트로 잡고 있어서 남겨 두었다. 입력부의 빈 맥락 안내문("왼쪽 항목의 ＋를
눌러…")은 없어졌다 — 칩 줄은 담은 것이 있을 때만 선다(conversation-timeline spec §8의 4). 도크의 `▾`·
`＋ 새 대화`·끝낸 대화 토글의 `▸`는 `conversation-timeline`이 아이콘으로 바꿨다.

**담기 버튼은 `renderer/components/ContextPick.tsx` 하나이고 자리가 셋이다** (`docs/sdlc/context-pick/`, 2026-11-05 — 2026-08-14 설계 §5의
"줄 맨 앞의 체크박스"를 사용자가 뒤집었다. 빈 동그라미는 눌러 보기 전에는 뜻을 알 수 없었고, 왼쪽 끝의 파란 체크는 이슈 완료로 읽혔다). 목록 줄(`place="row"`)은
**맨 끝**의 `＋ 담기`/`✓ 담김`이고 — 맨 끝이라 삭제가 hover에 펼쳐져도 움직이지 않는다 — 좁은 열에서는 글자가 사라지고 아이콘만 남는다. 열린 항목의 패널 헤더(`place="header"`)는
`＋ 대화에 담기`/`✓ 대화에 담김`이고 **목록으로 돌아가지 않고 담고 뺀다**. 사이드바 repo 줄(`place="repo"`)은 자리가 없어 왼쪽 아이콘뿐이다. 접근성 이름은 줄이 `<이름> 맥락에 담기`,
헤더가 `대화에 담기`다 — 헤더 이름에 제목을 넣지 말 것: 상세가 열려도 목록은 DOM에 남아 단위 테스트에서 같은 이름이 둘이 된다. 지시 파일(`isAttachable`)은 어느 자리에도 없고, 패널 창에는
`context`가 없어 그리지 않는다.

**그룹 헤더의 개수는 괄호가 아니라 알약이다.** 접근성 이름이 `"긴급 (2)"`가 아니라 `"긴급 2"`다 —
`IssuePanel.test`의 정규식이 그것을 본다. `Panel`의 `count` prop과 asset 절 제목의 개수도
같은 `.group-count` 알약이고, asset 절은 개수를 `h3` 밖에 둔다(제목 이름이 "스킬 3"이 되면
안 된다). 훑기 배너의 개수도 알약이다(`docs/sdlc/ux-polish/` FR-4) — 글자 `정리 안 됨`과 수를 따로 본다(`toHaveTextContent('정리 안 됨 1')`,
e2e는 `getByText('정리 안 됨')` + `textContent`).

**오른쪽 칸의 패널은 숨어도 마운트돼 있다 — "마운트됐다"를 "보인다"로 읽지 말 것** (`docs/sdlc/right-tabs/` FR-9). 이슈 · 메모 · 스킬 패널은 `hidden`으로만
숨는다(쓰던 글 · 충돌 배너 · 자동 저장이 남는다). 도구 칸(터미널 · 폴더 · 그림판)은 반대로 보이는 하나만 마운트한다. App이 패널마다 `tab={{ active, onCount, onStuck }}`을
내리고 패널 창에는 없다. 조용히 깨지는 여섯.
(1) **Esc는 `active`인 패널만 듣는다** — 빼면 다른 탭을 보며 누른 Esc가 숨은 이슈를 닫는다. (2) **`markSeen`은 보일 때만 찍는다**(`IssueDetail`의 `visible`) — 빼면
인박스에 다녀올 때마다 아무도 안 본 이슈가 "방금 본 것"이 되어 오래 안 봄에서 빠진다. (3) **숨은 상세의 충돌 · 오류는 탭의 빨간 점이 말한다**(`onStuck` → `RightBar`의
`stuck`). 배너만 두면 아무도 못 본 채 workspace를 바꾸다 글을 잃는다. (4) **닫는 길은 `useDetailClose`의 `requestClose` 하나다**(`목록으로` · Esc · 단축키) — 곧바로
`onOpen`으로 접으면 언마운트하며 난 충돌이 사라진 컴포넌트에 떨어진다. 닫는 중에 또 부르면 같은 닫기다(`useSingleClose`): `onOpen`은 토글이라 두 번 닫으면 다시 열린다.
(5) **`useDebouncedSave`는 저장하지 못한 값을 잊지 않는다** — 다음 flush가 다시 쓰고, 될 때까지 `false`다. 잊으면 두 번째 `목록으로`가 "저장할 것이 없다"로 읽고 글을
버린다. 창 닫기의 `busy`에는 세지 않고(세면 창을 영영 못 닫는다), 화면의 글을 통째로 바꾸는 자리(다시 불러오기 · 덮어쓰기 · 삭제)는 `cancel`로 비운다. (6) **"대화를
눌렀다"는 DOM에 묻는다**(`main.contains`) — 도구 칸은 도크가 포털로 그려 React의 부모가 본문이다. `<main>`의 onPointerDown으로 두면 폴더 칸 안을 눌러도 칸이 닫힌다.

**오른쪽 탭의 e2e · 단위 셀렉터** — 탭은 `getByRole('tab', { name: '이슈', exact: true })`이고 이름은 `이슈` · `메모` · `스킬` · `터미널` · `폴더` · `그림판`이다(개수는
`aria-description`). 도우미는 `e2e/dock.ts`의 `openTab`(이미 열려 있으면 누르지 않는다 — 다시 누르면 닫힌다), `lowerWindow`, `waitNarrow`(창을 줄인 뒤 칸이 뜨는 모양으로
바뀔 때까지 — 안 기다리면 아직 열린 탭을 보고 누르지 않는다)이고 `App.test`에도 같은 이름의 `openTab`이 있다. **메모 · 스킬을 쓰는 e2e는 먼저 탭을 연다.** 상세를 연 채로는
목록의 단추를 못 누른다 — `목록으로`를 먼저 누른다. 단위 테스트의 목록 단추는 나란한 배치 때문에 이슈 · 메모에서는 DOM에 보인다(폭은 CSS가 가른다).

이슈 상세의 상태·축·repo는
`.detail-meta` 한 줄이다 — 세로로 쌓으면 본문이 그만큼 밀려 내려간다.

**이슈·메모 줄은 두 줄이고 상세는 문서처럼 읽힌다** (`docs/sdlc/item-look/`, 2026-11-24). 줄은 `.item-main` 안에 제목 버튼과 그 아래
흐린 `.item-meta`(이슈: 상태 글자 · 성격 · 출처 · repo · 방치 ⚠ / 메모: repo · 날짜) — 메모는 그 사이에 `.item-preview`(`previewOf`)가
선다. **제목 버튼에 표식을 넣지 말 것** — 버튼 이름이 곧 제목이라 e2e의 `{ name: <제목>, exact: true }`가 깨진다. 줄 앞의 상태 표시
(`IconIssueState`)는 `aria-hidden`인 표시일 뿐이다(상태 편집은 상세에만). 축 칩·상태는 `.axis-chip`·`.status` 요소 그대로이고
둘째 줄에서만 글자로 보이게 덮는다 — 요소를 바꾸면 그것을 잡는 테스트가 깨진다. 상세의 시각·id(`DetailStamp`)는 속성 줄이 아니라
삭제와 같은 `.detail-actions` 줄이다. 읽기 모드 본문은 `.detail-body.detail-body-read`가 상자를 걷는다(편집칸만 상자).

**repo 목록은 사이드바의 고른 workspace 아래에 붙는다** (2026-09-22). `App`이 `RepoStrip`을
`Sidebar`의 `repoTree` prop으로 넘기고, 사이드바가 `selectedId`인 workspace 줄 밑에 그린다 —
본문 상단의 전체 폭 줄은 없어졌다. **등록 폼은 "repo 등록"을 눌러야 펼쳐지고 등록이 끝나면
접힌다.** 그래서 repo를 등록하는 e2e·단위 테스트는 전부 `getByRole('button', { name: 'repo 등록' })`를
먼저 누른다. 토글 이름에 "추가"를 넣지 않은 것은 폼의 "추가" 버튼을 부분 일치로 잡는 e2e와
부딪히기 때문이다. repo 카드의 접근성 이름은 `"<이름> repo"`다 — 이름만이면 상세의 repo 태그
칩("api")과 같아져 스크린리더도 테스트도 못 가른다. 경로는 화면에 없고 카드의 `title`로만 닿는다.
등록 폼의 경로 칸 옆 폴더 아이콘(이름 "폴더 선택")이 `app.pickDirectory`로 OS 대화상자를 띄우고,
이름이 비어 있으면 폴더 이름으로 채운다. 경로 칸은 직접 치는 용도로 남아 있다(e2e가 그것을 쓴다).
네이티브 대화상자는 Playwright가 못 누르므로 `e2e/repo-pick.e2e.ts`는 `app.electron.evaluate`로
main의 `dialog.showOpenDialog`만 바꿔 세우고 IPC 왕복은 진짜로 탄다.
줄 끝의 열기·이름 바꾸기·삭제 아이콘은 줄 위에 겹치지 않고 폭 0으로 접혀 있다가 hover·포커스에
펼쳐진다 — 겹치면 이름 가운데를 누르는 클릭을 아이콘이 가로챈다(실측).

## 데이터 규칙

- **시각은 전부 epoch milliseconds 정수.** `Date.now()`로 명시 삽입한다. 스키마의 `unixepoch() * 1000` 기본값은 해상도가 초라서 같은 초에 만든 항목들의 정렬이 무너진다.
- **id는 `randomUUID()`.** 자동증가 정수가 아니다.
- **쓰기는 트랜잭션으로 감싼다.** 본문 INSERT와 태그 조작이 원자적이어야 한다.
- **태그로 붙이는 repo는 같은 workspace 소속인지 검증한다.** 외래키는 존재만 보장하고 소속은 보지 않는다.
- **`closedAt`은 `status`에서 파생된다.** 호출자가 따로 넘기게 하면 둘이 어긋난다.

## 컨벤션

- 들여쓰기 2칸, 함수명 camelCase, 상수 UPPER_SNAKE_CASE
- `verbatimModuleSyntax: true` — 타입 전용 import는 `import type`
- 주석과 오류 메시지는 한국어
- 테스트는 TDD로 — 실패를 먼저 확인하고 구현한다. 특히 **회귀 테스트를 추가할 때는 대상 코드를 잠시 망가뜨려 그 테스트가 실제로 실패하는지 확인할 것.** 1단계에서 트랜잭션 회귀 테스트가 다음 태스크의 검증 로직에 무력화돼, 트랜잭션을 통째로 지워도 통과하는 상태가 한동안 유지된 적이 있다.
- **배선(prop 전달)도 검증 대상이다.** 특히 `App.tsx`가 `Sidebar`·`Dock`·`InboxPanel` 같은 자식에게 내려보내는 prop 한 줄은 그 자체로 되돌릴 수 있는 변이다 — 지우거나 다른 값을 넘겨도 테스트가 잡아야 한다. 3a는 테스트 175개가 초록인 채로 핵심 약속 넷이 무방비였고, 3b는 최종 리뷰가 변이 18개를 돌려 13개가 살아남는 것을 찾았다. **두 단계 다 새어나간 자리는 예외 없이 `App.tsx`가 자식에게 내려보내는 prop 한 줄이었다.**

## 문서

| 파일 | 내용 |
|---|---|
| `docs/superpowers/specs/2026-08-07-one-desk-design.md` | 전체 설계. 데이터 모델, 실행 파이프라인, 권한, UI, 구현 순서 |
| `docs/superpowers/specs/2026-08-07-implementation-notes.md` | 실측으로 검증된 CLI 사실과 파싱 코드 (큰 파일, 필요한 부분만 grep) |
| `docs/superpowers/specs/2026-08-08-stage2-handoff.md` | 2단계 착수 전 남은 장애물 |
| `docs/superpowers/plans/2026-08-08-stage2-agent-execution.md` | 2단계 구현 계획 (14개 태스크) |
| `docs/superpowers/specs/2026-08-10-e2e-ui-driver-design.md` | e2e UI 드라이버 설계 |
| `docs/superpowers/plans/2026-08-10-e2e-ui-driver.md` | e2e UI 드라이버 구현 계획 (완료) |
| `docs/superpowers/specs/2026-08-11-stage3b-inbox-design.md` | 3b 설계 — 결과 인박스, 후속 행동표(§5) |
| `docs/superpowers/plans/2026-08-11-stage3b-inbox.md` | 3b 구현 계획 (완료) |
| `docs/superpowers/specs/2026-08-12-stage4-mcp-design.md` | 4단계 설계 — MCP 서버, 범위와 "빠지는 것"(§1) |
| `docs/superpowers/plans/2026-08-13-stage4-mcp.md` | 4단계 구현 계획 (완료, 8개 태스크) |
| `docs/superpowers/specs/2026-08-14-issue-memo-body-design.md` | 이슈·메모 본문 편집 설계 — 낙관적 잠금, 동적 3컬럼, 맥락 담기/열기 분리, 범위와 "빠지는 것"(§2) |
| `docs/superpowers/plans/2026-08-14-issue-memo-body.md` | 이슈·메모 본문 편집 구현 계획 (완료, 7개 태스크) |
| `docs/superpowers/specs/2026-08-14-release-pipeline-design.md` | 릴리스 파이프라인 설계 — 3플랫폼 빌드, Windows 실행 경로, 서명 |
| `docs/superpowers/plans/2026-08-14-release-pipeline.md` | 릴리스 파이프라인 구현 계획 (5개 태스크) |
| `docs/superpowers/specs/2026-08-14-mcp-always-on-design.md` | MCP 상시 기동과 상태 표시 — 전체 설계 §14를 뒤집은 근거(§2) |
| `docs/superpowers/specs/2026-08-14-mcp-stdio-design.md` | MCP를 stdio로 옮긴 설계 — 프록시가 막던 실측 근거(§1), 브리지 구조(§2) |
| `docs/superpowers/specs/2026-08-18-conversation-design.md` | 대화 설계 — 일회용 run을 이어지는 대화로, `rootRunId` 데이터 모델(§2), 큐 직렬화(§3), 도크/인박스 UI(§4·§5) |
| `docs/superpowers/plans/2026-08-18-conversation.md` | 대화 구현 계획 (완료, 10개 태스크) |
| `docs/superpowers/specs/2026-08-27-issue-triage-design.md` | 이슈 훑기 설계 — 분류 축, `triagedAt` 파생(§3), `seenAt`과 방치(§3), 훑기 UI(§4), 대칭 규칙의 끝(§9) |
| `docs/superpowers/plans/2026-08-27-issue-triage.md` | 이슈 훑기 구현 계획 (9개 태스크) |
| `docs/superpowers/specs/2026-09-06-opencode-adapter-design.md` | OpenCode 어댑터 설계 — 설정 병합 규칙 실측(§2), 권한과 `ask` 검사(§3), 스트림 파싱(§6), 다른 설계로 넘긴 발견(§10) |
| `docs/superpowers/plans/2026-09-06-opencode-adapter.md` | OpenCode 어댑터 구현 계획 (9개 태스크) |
| `docs/superpowers/specs/2026-09-07-asset-scan-design.md` | asset 스캔 설계 — 데이터 모델과 `updated_at`(§2), 스캔 시점과 동일성(§3), frontmatter 파서(§4), 맥락 조립(§5), UI와 평문 렌더(§6) |
| `docs/superpowers/plans/2026-09-07-asset-scan.md` | asset 스캔 구현 계획 (10개 태스크) |
| `docs/sdlc/asset-scope/` | asset 범위 확장 — intent(문제)·spec(FR/NFR과 정책 검토)·plan(12단계). 글로벌 경로, 설정 화면, repo 필터 |
| `docs/sdlc/settings-screen/` | 탭 기반 설정 화면 — intent·spec·plan. 탭을 값의 범위로 가르는 근거(spec FR-2), 초안 state와 탭 전환(FR-11), repo 경로 변경과 asset 이동(FR-9) |
| `docs/sdlc/slash-commands/` | 슬래시 커맨드 — intent·spec·plan. 커맨드 조회와 캐시, 피커, 프롬프트 조립 |
| `docs/sdlc/conversation-context/` | 대화에 담긴 맥락 표시 — intent·spec·plan. 담긴 것의 합집합을 어디에 두는지, 이름을 core가 붙이는 이유, 지워진 asset 필터링 개정 |
| `docs/sdlc/run-info/` | 대화에 실행 정보 표시 — intent·spec·plan. 두 CLI가 주는 것의 실측 표, 합계와 컨텍스트 점유를 가르는 근거(spec §3-2), 필드마다 다른 병합 규칙(§3-3) |
| `docs/sdlc/agent-setup/` | agent 준비 상태와 실행 조건 — intent·spec·plan. 세 칸이 쌓이는 판정(FR-1), init이 인증·모델을 보지 않는 실측, 자유 입력을 남긴 근거(FR-8), effort/variant를 가른 이유(FR-13) |
| `docs/sdlc/repo-instructions/` | repo의 지시 파일 보기 — intent·spec·plan. discovered 본문 읽기 통로(`readBody`, id로만), `instructions` 종류가 맥락에 담기지 않는 이유(FR-9) |
| `docs/sdlc/conversation-lifecycle/` | 대화의 수명 주기와 정체성 — intent·spec·plan. 배지가 세는 것과 자동 확인이 한 표의 양면인 근거(spec FR-3), 종료가 확인을 겸하는 이유(FR-12), 찍는 자리와 지우는 자리의 짝(FR-13), 제목 폴백 사다리(FR-11) |
| `docs/sdlc/conversation-fixes/` | 대화의 확인된 결함 묶음 — intent·spec·plan. 대표 턴(spec FR-1), 두 칸짜리 인박스 표(FR-4), 취소가 뿌리에 찍는 조건(FR-8), 종료 코드가 이기는 판정(FR-12), OpenCode 버전 게이트(FR-17), Windows 트리 종료(FR-18) |
| `docs/sdlc/conversation-timeline/` | OpenCode처럼 읽히는 대화 화면 — intent·spec·plan. 턴 투영이 순수 함수인 이유(spec FR-1), 접힌 턴의 여섯 칸(FR-12)과 로그를 읽지 않는 이유(FR-14), 열림을 도구 id에 매다는 이유(FR-15 다듬음), 마크다운 보안·파싱 예산과 main의 탐색 가드(FR-20~24), 멈추는 자리 셋(FR-29)·예약 칩(FR-30)·초안 스토어(FR-31), 대화 헤더와 컨텍스트 링(FR-33~36), 최대화와 Esc(FR-38·39), 바닥 따라가기(FR-42), 상태 이름 표(FR-45), 치수(§4), 리뷰가 남긴 과제(§8). plan의 완료 증명에 단계별 변이 결과와 번들 크기 |
| `docs/sdlc/conversation-events/` | 대화가 버리던 데이터 — intent·spec·plan. 두 CLI가 이미 보내는 것의 실측 표(spec §2 — 스키마·기록·바이너리, 리뷰의 정정 포함), 이벤트 모델(§3), 원본 줄 로그와 상한(FR-1~6), 필드별 상한(FR-10), claude detail을 모양으로 가르는 표(FR-14)·공지 문구(FR-18), opencode detail(FR-24)·거부 공지(FR-26), 창(FR-29~34), 투영과 화면(FR-35~53), 크기 추정(§5), 우려에 대한 결정(§7-A), 리뷰가 남긴 과제(§9). plan의 완료 증명에 기준선·변이 결과·로그 크기 |
| `docs/sdlc/command-cache-auth/` | 로그인한 뒤에도 슬래시 커맨드 실패가 남던 결함 — spec·plan(backlog §1에서 뗌). 실패 캐시에 인증 상태를 적는 규칙(FR-2~4), slash-commands FR-13 개정 |
| `docs/sdlc/prompt-history/` | 입력칸의 ↑로 이전 지시 불러오기 — intent·spec·plan. 비었을 때만·이 대화만(intent의 결정), 불러온 글을 고치면 초안(FR-2), 피커 억제(FR-6) |
| `docs/sdlc/input-triggers/` | `@` 파일 참조 — intent(OpenCode 트리거·UI 조사)·spec·plan. claude가 `@경로`를 권한 밖에서 펼친다는 실측표(spec §6), 멘션이 곧 맥락인 이유(§7의 6), 중화 두 겹(FR-12·§7의 2), 읽기 거부 규칙(FR-10·FR-13) |
| `docs/sdlc/asset-missing/` | 사라진 asset 정리 — spec. 폴더 이름을 바꾼 skill이 두 줄로 남던 원인(설계 §3-4), 안 쓴 것만 지우는 규칙(FR-1), 루트가 없는 repo는 정리하지 않는 이유(FR-4) |
| `docs/sdlc/context-occupancy/` | 컨텍스트 링이 턴마다 100% 가까이 튀던 결함 — spec. `iterations` 폴백을 버린 이유(FR-1), 창 크기를 고르는 모델(FR-2), run-info §8 개정 |
| `docs/sdlc/plan-usage/` | Claude 요금제 사용률 — spec. `rate_limit_event` 실측(§1), 저장하지 않는 이유와 이벤트가 아닌 이유(FR-1·FR-3), 지난 리셋은 `—`(FR-5), run-info §7 좁힘 |
| `docs/sdlc/timestamps/` | 시각으로 정리하기 — spec. `startedAt`과 상태가 바뀔 때만 파생(FR-1·2), MCP 시각 ISO·기간 거름·`list_conversations`(FR-4~7)·턴별 시각 `get_conversation`(FR-9), 활동 기록을 뺀 이유(§4) |
| `docs/sdlc/item-windows/` | 패널을 repo마다 별도 창으로 — spec·plan. 창의 단위와 고정(FR-1~3), 범위만 받는 IPC(FR-12), 모든 창의 가드(FR-14), 닫기 전 저장(FR-15·16), 바뀜 알림(FR-17~19), 본문 읽기/편집(FR-20~25), Cmd+Q 제약(§5). plan에 변이 표 |
| `docs/sdlc/agent-path-default/` | CLI 경로의 앱 기본값과 workspace 예외 — spec. 해석 순서(FR-1), 키-값 저장(FR-2), 앱 탭·실행 탭 화면(FR-3) |
| `docs/sdlc/period-report/` | 기간 리포트 — intent·spec·plan. workspace를 넘는 읽기를 MCP가 아니라 화면에만 둔 이유(intent, spec FR-1·24), 기간 판정 공유(FR-2), 칸 분류와 합계가 다른 질문인 이유(FR-6·7), 세 보기(FR-16~18), 내보내기 셋(FR-22~24), 상태가 "지금"인 한계(§6). 시안 https://claude.ai/artifact/6bn58ES8XQwBP9k68VfV4E |
| `docs/sdlc/dock-repo-sections/` | 도크 대화 목록의 repo 구획과 사이드바 거름 — spec·plan. 대화의 repo를 뿌리 cwd로 정하는 이유(FR-1), 구획이 하나면 머리가 없는 이유(FR-5), 거름이 보기만 바꾸는 이유(FR-9), 머리를 대문자로 쓰지 않는 이유(NFR-2) |
| `docs/sdlc/code-editor/` | 코드 칸(터미널 · 변경사항 · 파일) — intent 하나, spec·plan은 첫 사이클(틀 + 파일 칸), `terminal-spec.md`·`terminal-plan.md`는 둘째(터미널 — repo당 셸 하나, 앱 종료의 동기 트리 종료, 렌더러는 repo id만, 출력 이어 붙이기 규칙, node-pty 사전 빌드와 패키징). git diff로 가는 결정(intent), 배치 시안(안 A로 구현했다가 안 B — 창 오른쪽 전체 높이로 바꿈, spec §0), 버튼을 앱 제목 줄의 OS 창 단추 왼쪽으로 옮긴 것과 사이클 순서 변경(spec §0·FR-1), 목록 안의 파일만 읽고 쓰는 이유(spec §3-4), 명시적 저장과 해시 충돌(FR-17·19), 줄바꿈·BOM 되살리기(FR-18), 닫기 확인(FR-21), 우려와 승인(§4). plan에 변이 결과와 번들 크기 |
| `docs/sdlc/folder-view/` | 폴더 칸이 git이 아닌 폴더와 무시된 파일도 읽기 전용으로 — spec. 숨겨서 얻는 것이 적었던 이유(§1), 저장과 `@`는 git 목록 그대로인 이유(FR-3·5), 건너뛰는 폴더(FR-6), 상한(FR-8), 뒤집은 결정(§3) |
| `docs/sdlc/terminal-tabs/` | 터미널 탭과 셸 고르기 — intent·spec·plan. 평평한 `Map<tabId, Shell>`을 고른 비교(spec §2-3), 키 등록부와 렌더러가 경로를 못 넘기는 이유(§2-1·FR-12), Git Bash 찾기(FR-10), 상한(FR-3), 띄우는 중 끝내기(FR-19), 탭마다 pidfile(FR-21), 뒤집을 수 있는 결정 여덟(§0-B). plan에 변이 표·완료 증명·달라진 것 |
| `docs/sdlc/inbox-views/` | 인박스의 보기(시간순 · workspace별 · 상태별)와 정렬 — spec·plan. 시간 기준과 정확한 역순(spec FR-2), 묶음 순서가 정렬을 따르는 이유(FR-7)와 상태별 고정 순서(FR-10), 그 workspace의 repo만 보는 이유(FR-6), repo를 App이 읽어 필수 prop으로 내리는 이유(FR-16). plan에 변이 결과. 도는 대화도 인박스에 오는 개정(spec §6 — FR-19~26: 확인 표시와 무관하게 오는 이유, `inboxTurn`, 순서, 배지에 세지 않고 열어도 남는 두 카테고리, 카드의 행동이 하나인 이유) |
| `docs/sdlc/wsl-support/` | WSL2 안의 repo를 WSL 안의 claude로 — intent·spec·plan. UNC를 저장하는 이유(spec §0), spawn 변환 한 자리와 필수 인자(FR-8·9), 런처와 그룹 종료(FR-10·18), 브리지가 Windows에 남는 이유와 인자 파일(FR-21·22), WSL 판정 캐시 규칙(FR-13), 실측을 건너뛴 결정과 그래서 어느 쪽이든 되게 만든 두 자리(§4-A), 첫 실측이 찾은 `--`의 셸 해석과 고친 뒤의 결과(§4-B), 둘째 실측 — 로그인 셸 판정·터미널 세션 종료·cmd.exe 없는 브리지(§4-C). plan의 "달라진 것" |
| `docs/sdlc/wsl-repo-setup/` | WSL repo를 등록 폼에서 한 번에, WSL 설정을 WSL 탭에 — spec. 대화상자가 `\\wsl$`를 시작 폴더로 받지 않는 실측(§0), wsl-support FR-5를 뒤집은 등록 동선(FR-1~6), 탭 규칙의 예외인 WSL 탭과 절의 순서(FR-7·8), 렌더러가 뜻만 넘기는 시작 폴더(FR-11~13), WSL VM을 깨우지 않는 이유(§5의 1), 캡처로 고친 것과 변이 결과(§6) |
| `docs/sdlc/linux-launch-env/` | 리눅스 패키지가 사용자의 `LD_LIBRARY_PATH`에 깨지지 않게 (RHEL, `XML_SetHashSalt`) — spec. 원인 실측(§0 — Electron이 시스템 libexpat을 직접 쓰고 AppRun이 사용자의 값을 이어 붙인다), 막아야 할 자리 셋(§1), 실행 껍데기·되돌리기·브리지 env·릴리스 확인(FR-1~7)과 버린 안, 대가(§3), 배포판 하한과 RHEL 7을 Electron 자신이 막는 실측(§4), 변이와 WSL 실측(§5) |
| `docs/sdlc/linux-glibc-floor/` | 리눅스 패키지의 배포판 하한을 RHEL 8(glibc 2.28)로 — spec. 무엇이 RHEL 8을 막나(§0 — 네이티브 모듈 둘), manylinux_2_28 컨테이너에서 다시 빌드·사전 빌드 갈아 끼우기·하한 검사 한 자리·스모크(FR-1~7)와 버린 안, 대가(§2), AlmaLinux 8.10 userland 실측·대조·변이(§3) |
| `docs/sdlc/portable-unpack/` | Windows 포터블 exe를 한 번 더 실행하면 떠 있는 앱의 파일이 지워지던 결함(v0.26.2의 WSL `wsl-launcher.sh`) — spec. 래퍼가 고정 이름 폴더를 비우는 실측(§0), 사라지는 파일 셋과 증상(§1), 문서와 반대인 `unpackDirName: true`(FR-1), 남은 폴더를 지우는 판정(FR-2), `original-fs`(FR-3), 버린 안(NSIS 설치본 등), 패키징 앱을 CDP로 몬 실측(§4) |
| `docs/sdlc/ux-polish/` | UI/UX 분석이 꼽은 여덟 가지 — intent·spec·plan. 상세가 열리면 도크가 하한(FR-1), 빈 상태 하나·리포트의 가까운 preset 제안(FR-2), 한국어 표와 `열림` 배지 생략(FR-3), 전역 단축키 표와 일회성 prop 배선(FR-8·9), 뒤집은 결정(intent), App 배선 변이 표(plan). 시안 비교 https://claude.ai/artifact/VQBSR9ruuhjttD6P9Choqn |
| `docs/sdlc/home/` | **`home-dispatch`가 걷었다 — 준비 단계와 `core.home`의 경계만 남았다.** 앱을 열면 "오늘 할 일"이 보이던 홈 — intent·spec·plan. 미해결 질문의 답(spec §0), 할 일 넷과 배지(FR-3·4), core 한 자리와 MCP 제외(FR-1), 렌더러가 넘기는 오늘의 경계(FR-5), 새 대화 카드를 App이 직접 보내던 이유(FR-11·plan 개정 1 — 2026-11-03에 카드를 걷었다), 준비 단계와 CLI 칸(FR-14~16·plan 개정 8), 이름 충돌(NFR-3), 코드를 보고 spec을 고친 여덟(plan §0), 변이 표와 완료 증명(plan). 시안 https://claude.ai/artifact/ST6FQPHU8XPSKXTREZHPVN 셋째 줄 |
| `docs/sdlc/agent-proposals/` | agent가 알아채 제안하고 사람은 한 번 누른다 — intent·spec·plan(첫째 사이클: 대화의 이슈화). 세 데이터 모양 비교(spec §2-1), 읽기 전용의 새 정의(FR-13), 안내의 조건(FR-15)과 문구(FR-16), 받기 트랜잭션(FR-17·18), 배너(FR-21~23), 사용자가 뒤집을 수 있는 결정(§8). plan에 0단계 실측(중첩 트랜잭션·OpenCode MCP 권한)·변이 표·진짜 claude 측정 |
| `docs/sdlc/drawings/` | repo마다 Excalidraw 그림 — intent·spec·plan. tldraw를 뺀 근거(intent), 패키지를 풀어 읽은 실측(spec §0 — 합치기·직렬화·글꼴·한글), 데이터 모양과 묘비(§2), 낙관적 잠금 저장(FR-1·2), 그림 하나 = 창 하나(FR-8~10), 동기화 규칙 일곱(FR-21), 끄는 것과 막는 길(FR-25~28), 글꼴과 원격 대체 원본 걷기(FR-29·30), 뒤집을 수 있는 결정(§12). plan에 0단계 실측(Electron 하네스)·변이 표·완료 증명 |
| `docs/sdlc/agent-status/` | 사이드바 하단의 에이전트 현황 — spec. 하단 줄의 이름과 글자 규칙(FR-1·2), 패널의 넷(FR-3~5), 설정 파일을 (종류, repo id)로만 여는 이유(FR-7), 뒤집을 수 있는 결정(§4) |
| `docs/sdlc/scheduled-runs/` | 정기 실행 — intent·spec·plan. 대화를 어디에 매다는지 비교(spec §2-1 — run 컬럼이 아니라 실행 기록 테이블), anchor 하나로 정시·놓침·절전을 한 판정에(FR-10~12), start 전에 anchor를 쓰는 이유(FR-12), 겹침·답 기다림 건너뛰기(FR-15), 한 run은 한 번 세기(FR-20 개정), 이슈화 안내를 빼는 이유(FR-22), 뒤집을 수 있는 결정 아홉(§8). plan에 croner 실측·변이 표·완료 증명 |
| `docs/sdlc/home-dispatch/` | 홈에서 바로 맡기기 — intent·`dispatch-spec.md`·`dispatch-plan.md`(첫째 사이클, 구현됨)·`review-spec.md`(둘째 — 인박스에서 확인과 합치기, FR-1~3만 구현됨)·`mock/`(화면 기준 여섯 장)·`probes/`(합치기와 제안 정확도 실측). 단순한 홈으로 정한 까닭(dispatch-spec §0), 줄의 여섯 상태(FR-18), 제안 도구와 안내(FR-10~15), 맡기는 함수 하나(FR-19·20), 코드를 보고 정한 것들(plan §0), 변이 표와 완료 증명(plan §4·§9) |
| `docs/sdlc/home-conversation/` | **화면은 `home-dispatch`가 바꿨다.** 홈 대화 — intent·spec·plan. 저장 자리 세 안의 비교와 숨은 workspace(spec §0), 전체 설계 §8의 예외(FR-1), `list()`가 홈을 빼고 `home()`이 필요한 자리(FR-3·plan §0-1·§0-9), 가드(FR-4), 읽기 전용·홈 폴더 강제(FR-5·6), `prepare`가 정하는 범위와 읽기 여덟(FR-8·9), 도크·카드·인박스(FR-12~14), plan을 v0.30.0에 맞춰 다시 쓴 개정 열둘(plan §0), 새 대화 카드를 걷고 리포트에 홈 도크·다듬기를 홈 대화로 보낸 사용자 결정(spec §6). plan에 변이 표·완료 증명 |
| `docs/sdlc/context-pick/` | 대화에 담는 버튼 — spec. 왼쪽 동그라미를 줄 끝의 글자 버튼으로 옮긴 이유(FR-1·2), 열린 항목의 헤더에서 담기(FR-3), 비교한 시안(§2) |
| `docs/sdlc/expand-rail/` | 펼쳐도 목록이 보이게 — spec. 옆 패널을 레일로 접은 이유와 숨김을 버린 기록(§2), 레일을 누르면 세 패널로 돌아가는 기본(FR-3), 좁으면 상세만(FR-5), `PanelMode`(§4), 스킬 패널을 남긴 이유(§5) |
| `docs/sdlc/right-tabs/` | 이슈 · 메모 · 스킬 · 터미널 · 폴더 · 그림판을 오른쪽 세로 탭으로 — spec·plan. 가로가 아니라 세로를 고른 비교와 전에 되돌린 기록(spec §0), 탭마다 열린 항목(FR-8), 저절로 여는 자리의 표(FR-16), 좁은 창에서 뜨는 칸(FR-20~22), 뒤집는 결정 아홉(§4), 뒤집을 수 있는 기본값 여섯(§7). plan에 코드에서 찾은 기존 결함 넷(§0), 변이 표, 독립 리뷰가 찾은 일곱과 완료 증명(§8) |
| `docs/sdlc/sidebar-conversations/` | 대화 목록을 왼쪽 사이드바로 — spec. 워크스페이스 카드(FR-1), 접힌 사이드바에서 목록이 대화 칸으로 돌아오는 이유(FR-4), 도크가 포털로 그리는 이유(FR-6), 뒤집을 수 있는 것 셋(§3) |
| `docs/sdlc/item-look/` | 이슈·메모의 모습 — spec. 두 줄 목록(FR-1·3)과 줄 앞 상태 표시(FR-2), 문서형 상세(FR-4·5), 좁은 칸에서 한 줄로(FR-6), 시안과 다르게 한 것(§3) |
| `docs/sdlc/issue-flow/` | 이슈 흐름 — intent·spec·plan. 새 대화의 작업 디렉토리가 이슈의 repo를 따르는 규칙(spec FR-1~4, 구현됨), 대화를 끝낼 때 이슈 완료 묻기·MCP 쓰기 범위·agent의 이슈 정리 제안(§(B) 이후, 아직 구현하지 않음), 뒤집은 결정과 우려(§6) |
| `docs/sdlc/background-wait/` | 답을 낸 뒤 백그라운드 작업을 기다리는 턴 — spec. claude -p가 `result` 뒤에도 프로세스를 붙잡는 실측(§0), 이유를 보여 주기만 하는 결정(§2·§3), 재지 않은 것(§0) |
| `docs/sdlc/opencode-v2/` | OpenCode 2.x CLI 지원 — intent·spec·plan과 `probes/`(실측 스크립트·원본 출력). 2.x의 권한 통로와 규칙이 붙는 순서(spec 0-1 — 구멍 둘과 막는 방법), action 이름과 `ask`가 새는 실측(0-2), 줄 모양(0-3), 2.0.18과 다른 점과 확인할 길이 없는 이유(0-5), 방언과 긍정 확인(§2), 규칙·두 자리·agent 고정·확인(FR-4~9), 확인할 수 없는 바이너리는 전체 허용만(FR-8a·§5의 4 — 사용자 결정). plan에 0단계 실측·변이 표·완료 증명 |
| `docs/sdlc/opencode-acp/` | `opencode acp` 첫 실측 — intent와 `probes/`. Orca가 OpenCode를 띄우는 방식, ACP가 주는 것, 권한 물음이 빠짐없이 오는가·편집 전 내용·세 버전의 차이. **구현 없음** |
| `docs/sdlc/agent-sessions/` | 대화마다 떠 있는 agent 프로세스(claude는 stream-json 입력, OpenCode는 `acp`) — intent·spec·plan과 `probes/`. claude 양방향 모드 실측(spec §0-1·§0-2 — `init`은 입력 뒤·턴마다, `@`는 여전히 권한 밖에서 펼친다, 비용은 프로세스 누적, `interrupt` 뒤 프로세스가 산다), acp 실측(§0-3·§0-4 — 취소·`session/load`·MCP·프로젝트 `default_agent` 구멍과 `mode=build`, 2.x의 하위 에이전트는 턴 밖에서 답한다, 2.x는 떠 있는 채 설정을 다시 읽는다), `probes/fake-model-server.cjs`(모델만 가짜로 바꿔 로그인·한도 없이 진짜 CLI를 돌린다), 서명과 상태(§2), 턴의 끝·성패(FR-3·4), 멈추기·내리기·앱 종료(FR-8~10), 권한과 MCP 토큰의 턴 게이트(FR-12~17), ACP 번역(FR-20), 뒤집는 결정(§5), 우려(§6), 기본값을 고른 결정(§7). plan §6에 단계별 구현 기록·변이 표·진짜 CLI 확인 |
| `docs/sdlc/model-picker/` | agent · 모델 · effort 풍선(Orca와 같은 모양) — spec. Orca에서 본 것(§0), claude `initialize`로 모델 목록을 얻는 실측(§2), 알약 하나와 풍선(FR-1~9), 목록의 출처와 열 때만 묻는 이유·계정 정보(FR-10~13), 도는 턴의 실제 모델(FR-14·15), 뒤집은 결정(§5), 우려(§6), 변이와 완료 증명(§7) |
| `docs/sdlc/inbox-summary/` | 인박스의 원문 · AI 요약 — spec. 실측 시간과 값(§0), 카드(FR-1~6), 누를 때만·별도 실행·빈 폴더·자르고 이스케이프하는 규칙(FR-7~16), 버린 안(§3), OpenCode의 읽기 전용과 한계(§4), 요약할 agent와 모델을 인박스에서 고르는 개정(§5 — FR-17~22) |
| `docs/sdlc/integration-test/` | 설정의 연동 테스트 — spec. 실제 대화와 같은 `runs.start`(FR-1), 단계와 알림을 내는 자리(FR-3·4), 경고와 소요 시간(FR-5), 로그에 싣지 않는 것(FR-7), 뒤집을 수 있는 결정과 한계(§4) |
| `docs/sdlc/delegated-issues/` | 맡긴 이슈와 이슈마다의 worktree — intent·spec·plan. git worktree 실측(spec 0-1 — 쥔 채 지우면 실패하면서 내용을 지운다, 임시 색인으로 세기), 저장한 단계 넷과 파생한 단계 여섯(§2·FR-35), 맡길 수 있는 조건(FR-6), 디스패처의 두 순수 함수와 한 번만 시작하기(FR-25~31), 닫기의 순서와 `dirty` 되묻기(FR-20~23), 가드와 MCP 제외(FR-8·NFR), 자동 모델·workspace 정책·준비 명령(FR-32~34), 띠의 단계별 표(§5), 우려(§6), 뒤집을 수 있는 결정(§8). plan에 0단계 실측·변이 표·완료 증명 |
| `docs/sdlc/sidebar-switcher/` | 고른 워크스페이스만 남는 사이드바 — spec. 비교한 시안 셋과 실측(§1), 고르기 전에는 전체 목록인 이유(FR-6), 폭과 창 33% 상한(FR-8·9), 대화 찾기가 보는 곳과 비워지는 때(FR-10~12), 대가(§4) |
| `docs/backlog.md` | **백로그** — 설계를 바꾸지 않고 할 수 있는데 아직 손대지 않은 작업. 착수하면 `docs/sdlc/<기능>/`로 뗀다 |
| `docs/ideas.md` | **아이디어 창고** — 하기로 정하지 않은 생각을 던져 두는 곳. 할 일이 아니다. 꺼내 쓰면 백로그나 `docs/sdlc/`로 옮기고 지운다 |
| `docs/windows-setup.md` | **Windows 개발 환경 이관 가이드** — 빌드 도구(VS 2022 고정), 앱 데이터 옮기기와 경로 재지정(§4), Windows에서 다르게 도는 것(§5), git이 안 실어 나르는 것(§6) |
| `docs/diagrams/` | 아키텍처 다이어그램 — `one-desk-architecture.html`(단독 실행 가능)과 그것을 만든 archify 사양 `one-desk.architecture.json`. `main`에 들어가면 `.github/workflows/pages.yml`이 GitHub Pages로 올린다 |

**설계 문서의 결정을 코드에서 임의로 바꾸지 않는다.** 설계에 구멍이 보이면 고치지 말고 지적할 것 — 그게 더 값지다.
