# Spec: 맡긴 이슈 — 첫째 사이클 (맡기기 · 꺼내기 · worktree · 확인의 최소)

- 출처: `intent.md` (2026-12-23 승인, 사용자 "승인, spec 작성")
- 작성자: 권용현 (초안: Claude)
- 상태: **승인됨** (2026-12-23, 사용자 "승인, plan 작성") — plan은 `plan.md`
- 작성일: 2026-12-23
- 범위: intent "진행 방식"의 첫째 사이클. 변경사항 칸(둘째)과 계획 먼저 · 더 좋은 모델로 다시 · 홈 대화의 추천(셋째)은 여기 없다.
- 뒤집는 결정: intent의 "뒤집는 결정" 넷 그대로. 이 spec이 **intent의 가정을 고친 것**은 §0-2에 모았고, 사용자가 뒤집을 수 있는
  결정은 §8이다.

## 0. intent에서 넘어온 것

### 0-1. 실측 (2026-12-23, git 2.55.0.windows.3, 임시 repo)

| 본 것 | 결과 | 쓰는 자리 |
|---|---|---|
| repo에 커밋 안 한 변경·추적 안 된 파일이 있는 채 `git worktree add -b <브랜치> <경로> <커밋>` | 성공. repo의 작업 트리·현재 브랜치는 그대로이고 worktree에는 그 변경이 실리지 않는다 | FR-13 |
| worktree에서 base 대비 변경 세기 | `git diff --numstat <base>`는 커밋한 것과 안 한 것을 함께 세지만 **추적 안 된 새 파일은 빠진다.** 색인을 복사한 임시 색인(`GIT_INDEX_FILE`)에 `git add -N .`을 한 뒤 세면 새 파일까지 들어오고 진짜 색인은 그대로다. 바이너리는 `-\t-`다 | FR-17 |
| 브랜치가 이미 있을 때 `-b`로 다시 | 실패(`a branch named … already exists`). `-b` 없이 `git worktree add <경로> <브랜치>`는 성공하고 그 브랜치의 커밋이 그대로 있다 | FR-13 |
| 폴더를 손으로 지운 뒤 다시 add | 실패(`missing but already registered`). `git worktree remove <경로>`가 그 등록 하나만 지운다(전체 `prune`이 필요 없다) | FR-13 |
| 커밋 안 한 변경이 있는 worktree를 `git worktree remove` | 거부(exit 128). `--force`면 지워지고 **브랜치는 남는다** | FR-19 |
| **프로세스가 worktree를 cwd로 쥔 채 `remove --force`** (Windows) | `Permission denied`로 **실패하는데(exit 255) 폴더 안의 파일은 이미 전부 지워졌고 git의 등록도 사라졌다.** 빈 폴더만 남는다 | FR-19·FR-20 |
| repo 폴더를 옮긴 뒤 | worktree에서 git이 `not a git repository`로 깨진다. 옮긴 repo에서 `git worktree repair`를 한 번 부르면 돌아온다 | FR-22 |
| 한글·공백이 든 경로 | 성공 | FR-12 |
| 커밋이 하나도 없는 repo | `git rev-parse --verify HEAD`가 exit 1. `worktree add`는 실패하지 않고 `--orphan`으로 넘어간다 — **HEAD 확인을 먼저 해야 한다** | FR-6 |
| 부모 폴더가 git repo일 때 | 부모의 `git status`에 `?? .one-desk-worktrees/`로 보인다 | §6의 5 |
| git이 아닌 폴더 | `git rev-parse --is-inside-work-tree`가 exit 128 | FR-6 |

### 0-2. 코드를 읽고 intent의 가정을 고친 것

1. **경로로 repo를 찾는 자리는 넷이다**(intent 현황은 고쳤다). `shared/repoPath.ts`의 `repoOfCwd` 하나와, core에 정확 일치로 따로
   적힌 셋 — `core/execution.ts` 438 `cwdRepoOf`, `core/index.ts` 293 `envOfCwd`, `core/index.ts` 488 `retireSessionsAt`. 넷을
   `repoOfCwd` 하나로 모은다(FR-10).
2. **닫을 때 앱이 커밋한다.** intent 가정은 "앱이 대신 커밋하지 않는다"였다. 그런데 편집 허용에는 셸이 없어
   (`core/runner/permission.ts` 59 — `--disallowedTools Bash`) agent가 `git commit`을 할 수 없다. 편집 허용이 기본 권한인데 그대로
   worktree를 치우면 **한 일이 전부 사라진다.** 그래서 닫을 때 커밋 안 한 변경이 있으면 사람이 `커밋하고 닫기`와
   `변경 버리고 닫기` 가운데 고르고, 앞의 것은 앱이 그 브랜치에 커밋한다(FR-18). 사람이 누른 버튼이고 저절로 커밋하지 않는다.
3. **닫으면 worktree는 늘 치운다 — "치울지 묻는다"가 아니다.** intent (4)는 "worktree를 치울지 묻는다"였다. 남기면 그 폴더의
   주인(맡김)이 사라져 앱이 나중에 치울 길이 없다. 묻는 것은 치울지가 아니라 **변경을 어떻게 할지**다(위 2). 브랜치는 남는다.
   그래서 불변식이 하나다 — **살아 있는 worktree가 있다 ⇔ 시작한 맡김이 살아 있다**(§8의 2).
4. **주인을 지우는 것은 막는다 — "묻고 지운다"가 아니다.** 살아 있는 worktree가 있는 repo · workspace · 이슈는 지우기 전에 맡김을
   닫거나 거둬야 한다(FR-21). 지우는 화면마다 worktree 처리를 묻는 것보다 규칙이 하나다.
5. **자동으로 다시 돌리지 않는다.** intent 가정은 "한 이슈가 연속 2번 실패하면 막힘"(한 번은 저절로 다시)이었다. 맡김 하나는
   **한 번만 시작한다.** 실패한 턴은 이미 홈의 할 일과 인박스에 `실패`로 오르고 `다시 보내기`가 있다. workspace 단위의 차단
   (연속 3건)은 남긴다(FR-31).
6. **같은 repo의 동시 수 상한은 두지 않는다.** 동시 실행 상한이 3이면 자동 턴은 많아야 둘이다(FR-25).
7. **프로세스를 내리고 끝나기를 기다리는 길이 없다.** `manager.retire(conversationId)`는 아무것도 돌려주지 않는다
   (`core/runner/session/pool.ts` 212). worktree를 지우기 전에 반드시 기다려야 하므로(0-1의 굵은 줄) 새로 만든다(FR-20).
8. **명령 한 줄을 셸로 실행하는 통로가 없다.** 터미널은 대화형 셸만 띄우고, `runCli`는 실행 파일 + 인자만 받으며 Windows의
   `pnpm`은 `pnpm.cmd`라 셸 없이 못 띄운다(`core/runner/executable.ts` 81). 준비 명령은 새 통로다(FR-15).
9. **"확인 대기"는 인박스에만 둘 수 없다.** 인박스 소속은 뿌리의 `reviewedAt`이고, 도크에서 그 대화를 누르면 저절로 확인되어
   인박스에서 내려간다(lifecycle). 닫기 전에 사라진다. 그래서 진실은 맡김 자신이고, 홈의 할 일 · 이슈 상세 · 인박스 카드가 그것을
   보인다(FR-36~42).

### 0-3. intent의 미해결 질문에 대한 답

| 질문 | 답 | 자리 |
|---|---|---|
| 이름 | 표식 `맡김`, 동작 `이 이슈 맡기기`·`맡김 거두기`, 닫기 `확인하고 닫기`, 기능 이름 "맡긴 이슈" | NFR-5 |
| 데이터 모양 | 표 셋 — `delegation`(맡김 한 건), `worktree`(경로 ↔ repo, 지운 뒤에도 남는다), `delegation_policy`(workspace마다 켜기·권한·차단) — 와 `repo.setup_command` 하나 | §2 |
| 단계 | 저장하는 것은 넷(`queued`·`preparing`·`started`·`blocked`), 화면이 보는 것은 여섯(`queued`·`preparing`·`running`·`needs-answer`·`review`·`blocked`). 뒤의 것은 대화에서 파생한다 | FR-3·FR-4 |
| 사람 몫의 슬롯 | 꺼내는 순간 **빈 슬롯이 둘 이상**일 때만 꺼낸다 — 꺼낸 뒤에도 하나가 빈다 | FR-25 |
| 꺼내는 순서 | 지금 자동으로 도는 것이 적은 workspace 먼저 → 급함(`urgent`·`week`·`someday`·없음) → 맡긴 순 | FR-26 |
| 같은 repo에서 몇 개 | 상한 없음 | 0-2의 6 |
| 무슨 지시 | 고정 지시문 + 이슈를 맥락으로. 권한에 따라 커밋 문장이 다르다 | FR-28 |
| 권한 | workspace마다. 기본 편집 허용, 전체 허용은 올릴 때 경고 + 두 번 누르기 | FR-33 |
| agent가 완료로 못 바꾼다 | 저장소를 감싼 가드 하나 — 시작한 맡김이 있는 이슈는 `done`으로의 쓰기를 거부한다. IPC와 MCP가 같이 받는다 | FR-8 |
| 꺼낼 때 `진행 중`으로 | 바꾼다 | FR-27 |
| worktree의 이름 | `<repo의 부모>/.one-desk-worktrees/<repo 폴더 이름>/<이슈 id 앞 8자리>`, 브랜치 `one-desk/<이슈 id 앞 8자리>` | FR-12 |
| base | 꺼내는 순간 repo의 `HEAD` 커밋 | FR-13 |
| 준비 명령 | repo 탭의 한 줄, 셸을 거쳐 worktree에서, 15분 상한, 실패하면 막힘 + 출력 끝부분 | FR-15·FR-16 |
| `cwdRepoOf`와 `@` | worktree는 그 repo의 실행 환경을 따르고, `@`는 그 턴의 작업 디렉토리(worktree)의 파일 목록으로 해석한다 | FR-10·FR-11 |
| agent가 커밋하지 않고 끝내면 | 닫을 때 사람이 고른다(0-2의 2). 변경 요약은 커밋 여부와 무관하게 base 대비 작업 트리다 | FR-17·FR-18 |
| 되돌려 보내기 | 새 통로 없음 — 그 대화의 입력칸에서 평소처럼 이어 보낸다 | FR-39 |
| 확인 대기의 자리 | `INBOX_RULES`는 그대로. 홈의 할 일 종류 하나, 이슈 상세의 띠, 인박스 카드의 같은 띠 | FR-36~42 |
| 멈추는 규칙 | workspace에서 연속 3건이 실패로 시작하면 그 workspace의 꺼내기를 끈다 | FR-31 |
| 턴의 시간 상한 | 60분(정기 실행과 같은 값) | FR-27 |
| 자동 모델이 없으면 | 꺼내지 않는다. 홈과 설정이 까닭을 말한다. workspace 기본 모델로 떨어지지 않는다 | FR-24·FR-32 |
| 자동 모델의 agent가 그 repo에서 못 돌면 | WSL repo는 맡길 때 막는다(첫 판). 그 밖(권한을 확인할 수 없는 OpenCode 등)은 평소처럼 그 턴이 실패한다 | FR-6, §6의 7 |
| 대화가 놀 때 프로세스 | 자동 턴은 끝나면 내린다 | FR-27 |
| 앱을 끄면 | 준비 중이던 것은 다음에 켤 때 기다림으로 돌아간다. 돌던 턴은 `reapStale`이 중단됨으로 내리고 다시 꺼내지 않는다 | FR-30 |
| 지우면 · 경로를 바꾸면 | 살아 있는 worktree가 있으면 지우기를 막는다. 경로 변경은 `git worktree repair` | FR-21·FR-22 |
| 사내 모델의 동시 호출 | 재지 않았다 — plan 0단계 | §7 |

## 1. 범위

**들어가는 것.**

- **(A) 저장소** — 표 셋과 `repo.setup_command`, 마이그레이션 `0017`.
- **(B) 경로 → repo** — worktree 경로도 그 repo로 답하는 `repoOfCwd`, core의 세 자리 이관, `@` 해석.
- **(C) worktree 서비스** — 만들기 · 준비 명령 · 변경 요약 · 커밋 · 지우기 · 고치기. core의 git 실행 한 자리.
- **(D) 꺼내는 코드** — core의 디스패처. 정기 실행 스케줄러 옆에 선다.
- **(E) 닫기와 거두기** — 프로세스를 내리고 기다린 뒤 worktree를 치우는 한 흐름.
- **(F) 설정** — 자동 모델(앱 탭), 자동 꺼내기와 권한(실행 탭), 준비 명령(repo 탭).
- **(G) IPC** — `delegations` 이름공간, 설정 둘. 얇은 핸들러.
- **(H) 화면** — 이슈 상세의 맡기기와 띠, 목록 줄의 표식, 훑기의 맡기기, 홈의 맡긴 일과 할 일, 인박스 카드의 띠.

**빠지는 것.**

- 변경사항 칸(diff 본문) — 둘째 사이클. 이번에는 worktree를 VS Code로 연다(FR-37).
- 계획 먼저 두 단계, 더 좋은 모델로 다시, 홈 대화의 추천 — 셋째 사이클.
- WSL repo의 맡긴 이슈. 맡길 때 막는다.
- 코드 칸 · 터미널 · `@` 피커가 worktree를 대상으로 삼는 것. 칸은 repo 폴더를 보이고 그 사실을 말한다(FR-43).
- 자동 재시도, 같은 repo의 동시 수 상한, 실행 시간 상한을 고르는 것.
- agent가 MCP로 맡김을 읽거나 만드는 것 — 목록은 MCP `deps`에 넘기지 않는다(NFR-2).
- push · PR · 머지 · 충돌 풀기. 앱은 원격에 닿는 git 명령을 부르지 않는다(NFR-3).
- 도크 대화 헤더의 맡김 띠 — 헤더의 이슈 링크가 상세로 간다.

## 2. 데이터 모양

### 2-1. 비교한 설계 — "맡겼다"와 "어디서 도는가"를 어디에 적나

| | A. 표 둘 `delegation` + `worktree` (고른 것) | B. `issue`의 컬럼 | C. `delegation` 하나에 worktree까지 |
|---|---|---|---|
| 맡김의 수명 | 맡길 때 생기고 닫거나 거두면 지워진다 | 컬럼을 비운다 | 같다 |
| worktree 경로 ↔ repo | **지운 뒤에도 남는다** — 그 대화의 `cwd`는 영영 worktree 경로라, 남아야 닫은 뒤에도 도크·인박스가 그 대화를 그 repo로 부른다 | 둘 자리가 없다 | 맡김을 지우면 같이 사라져 닫은 대화가 `기타`로 떨어진다 |
| `Issue`에 닿는가 | 닿지 않는다 | **닿는다** — `issueOut`이 `Issue`를 통째로 펴서 MCP 출력에 싣고(`core/mcp/tools.ts` 118), 상세의 "다시 읽기·덮어쓰기"가 필드를 손으로 나열한다 | 닿지 않는다 |
| 대가 | 표 둘 | 마이그레이션은 작지만 위 함정 | 표 하나지만 경로 기록을 잃는다 |

**A를 고른다.** 두 표의 수명이 다르다 — 맡김은 일이 끝나면 사라지고, 경로의 기록은 대화가 있는 한 남는다.

### 2-2. 표

- **FR-1.** 새 표 `delegation` (`core/db/schema.ts`):

  | 컬럼 | 타입 | 뜻 |
  |---|---|---|
  | `id` | text PK | `randomUUID()` |
  | `workspace_id` | text NOT NULL, FK `workspace.id` cascade | 소속(목록을 workspace로 가른다) |
  | `issue_id` | text NOT NULL, FK `issue.id` cascade | **유니크** — 한 이슈에 맡김은 하나 |
  | `stage` | text NOT NULL | `'queued'` · `'preparing'` · `'started'` · `'blocked'` (FR-3) |
  | `conversation_id` | text | 시작한 대화의 뿌리 id. `'started'`에서만 있다. 외래키 없음(`schedule.conversation_id`와 같은 판단) |
  | `worktree_id` | text, FK `worktree.id` set null | worktree를 만든 뒤부터 있다 |
  | `blocked_kind` | text | `'ineligible'`(맡길 수 없게 됐다) · `'setup'`(worktree·준비 명령 실패). `'blocked'`에서만 |
  | `message` | text | 막힌 까닭. 준비 명령이면 출력 끝부분(앞 2,000자가 아니라 **끝** 4,000자) |
  | `judged_at` | integer | 첫 턴의 결과로 연속 실패를 판정한 때(FR-31). 한 맡김은 한 번만 센다 |
  | `created_at` · `updated_at` | integer NOT NULL | epoch ms. `created_at`이 맡긴 순서다 |

  인덱스: 유니크 `(issue_id)`, `(workspace_id, stage)`, `(conversation_id)`.
- **FR-2.** 새 표 `worktree`:

  | 컬럼 | 타입 | 뜻 |
  |---|---|---|
  | `id` | text PK | |
  | `workspace_id` | text NOT NULL, FK `workspace.id` cascade | |
  | `repo_id` | text NOT NULL, FK `repo.id` cascade | 이 경로는 이 repo다 |
  | `issue_id` | text NOT NULL | 어느 이슈의 것인가. **외래키 없음** — 이슈가 지워져도 경로의 기록은 남는다 |
  | `path` | text NOT NULL | 절대 경로. 만든 때의 것 그대로(repo 경로를 바꿔도 옮기지 않는다) |
  | `branch` | text NOT NULL | `one-desk/<…>` |
  | `base_commit` | text NOT NULL | 가른 커밋의 전체 해시 |
  | `created_at` | integer NOT NULL | |
  | `removed_at` | integer | 폴더를 치운 때. null이면 살아 있다 |

  인덱스: `(repo_id)`, 유니크 `(path)`. 행은 지우지 않는다(repo·workspace가 지워질 때의 cascade만).
- **FR-3.** 저장하는 단계 `stage`의 전이 — 쓰는 자리는 디스패처(FR-24~31)와 닫기 흐름(FR-23)뿐이다:

  | 에서 | 로 | 언제 |
  |---|---|---|
  | (없음) | `queued` | 사람이 맡긴다 |
  | `queued` | `preparing` | 디스패처가 꺼낸다 |
  | `preparing` | `started` | 대화의 첫 턴을 보냈다(`conversation_id`를 같이 쓴다) |
  | `preparing` | `blocked` | 맡길 수 없게 됐다 · worktree를 못 만들었다 · 준비 명령이 실패했다 |
  | `preparing` | `queued` | 앱이 준비 도중 꺼졌다(다음 부팅, FR-30) |
  | `blocked` | `queued` | 사람이 `맡김 다시 시도`를 누른다 |
  | 어느 것이든 | (행 삭제) | 닫기 · 거두기 |

  **`started`에서 나가는 길은 행 삭제뿐이다** — 한 맡김은 한 번만 시작한다(0-2의 5).
- **FR-4.** 화면이 보는 단계는 순수 함수 하나다 — `phaseOf(delegation, turns)` (`shared/delegation.ts`, core의 홈 요약과 렌더러가
  같이 쓴다):
  - `stage`가 `queued`·`preparing`·`blocked`면 그대로.
  - `started`면 그 대화의 턴에서: 도는 턴(`running`·`pending`)이 있으면 `running`, 없으면 대표 턴(`representativeTurn`)이 답변
    필요면 `needs-answer`, `failed`·`interrupted`면 `blocked`, 그 밖(성공 · 취소됨)이면 `review`.

  답변 필요와 실패를 따로 저장하지 않는다 — 인박스·배지가 보는 것과 같은 턴에서 나와야 한다. 사람이 그 대화에 이어 보낸 턴도
  같은 판정을 탄다(되돌려 보낸 뒤 다시 `review`).
- **FR-5.** 새 표 `delegation_policy`:

  | 컬럼 | 타입 | 뜻 |
  |---|---|---|
  | `workspace_id` | text PK, FK `workspace.id` cascade | |
  | `enabled` | integer(boolean) NOT NULL default false | 자동 꺼내기 |
  | `permission` | text NOT NULL default `'edit'` | `'edit'` · `'full'`. **읽기 전용은 받지 않는다** — 고칠 수 없는 턴에 이슈를 맡길 수 없다 |
  | `disabled_reason` | text | `'failures'`. 사람이 끈 것이면 null. 켜면 지운다 |
  | `consecutive_failures` | integer NOT NULL default 0 | |
  | `updated_at` | integer NOT NULL | |

  행이 없으면 꺼짐 + 편집 허용이다. 사람이 쓰는 것(`enabled`·`permission`)과 디스패처가 쓰는 것(`disabled_reason`·
  `consecutive_failures`)은 **서로의 컬럼을 쓰지 않는다**(정기 실행 FR-4와 같은 이유). workspace 표의 컬럼으로 두지 않는 까닭이
  이것이다 — `updateDefaults`가 부분 갱신을 받지 않는데 디스패처가 같은 행을 쓰면 서로 덮는다.
- **FR-6.** `repo`에 `setup_command text`(null = 없음). `Repo`에 `setupCommand: string | null`과 `worktreePaths: string[]`
  (그 repo의 `worktree.path` 전부 — 지운 것도)가 는다. 둘 다 **필수 필드**다. repo 저장소의 `update`가 `setupCommand`를 받고, 빈
  문자열은 null로 저장한다.

  **맡길 수 있는가의 판정은 한 함수다** — `ineligibleReason(issue, repos, git)` (`core/delegations/eligibility.ts`, 맡길 때와
  꺼낼 때가 같이 쓴다). 순서대로:

  | 조건 | 까닭 |
  |---|---|
  | 이슈가 `done` | `이미 완료한 이슈입니다` |
  | 본문이 비었다(공백뿐) | `본문이 비어 있습니다 — 무엇을 할지 적어 주세요` |
  | repo 태그가 하나가 아니다 | `repo 태그가 정확히 하나여야 합니다 (지금 N개)` |
  | 그 repo가 WSL | `WSL repo의 이슈는 아직 맡길 수 없습니다` |
  | 그 repo의 폴더가 드라이브 뿌리 | `repo가 드라이브 뿌리에 있어 worktree를 둘 자리가 없습니다` |
  | `git rev-parse --is-inside-work-tree` 실패 | `git repo가 아닙니다: <repo 이름>` |
  | `git rev-parse --verify HEAD` 실패 | `커밋이 하나도 없는 repo입니다: <repo 이름>` |

  앞의 다섯은 동기 판정이고 뒤의 둘이 git을 부른다. 화면은 미리 막지 않고 core가 돌려준 까닭을 보인다 — 판정이 두 곳이면 갈린다.
- **FR-7.** 저장소 `core/db/repositories/delegation.ts`(맡김 · 정책)와 `worktree.ts`. 쓰기는 트랜잭션. 맡김과 정책은 바뀜 알림
  래퍼(`core/changes.ts`)로 감싸고 `ItemChange.kind`에 `'delegation'`이 는다. worktree가 생기거나 치워지면 그 workspace의 `'repo'`도
  알린다(`Repo.worktreePaths`가 바뀐다 — 렌더러가 repo 목록을 다시 읽어야 그 대화가 `기타`에서 올라온다).
- **FR-8.** **이슈를 완료로 바꾸는 쓰기의 가드** — `guardDelegated(issues, delegations)` (`core/delegations/guard.ts`). 이슈 저장소를
  만드는 자리에서 한 번 감싸 IPC 표면과 MCP `deps`가 같이 받는다(`lockHomeCreate`와 같은 자리):
  - `update`·`updateIfUnchanged`가 `status: 'done'`을 싣고 그 이슈에 **`started`인 맡김**이 있으면 던진다 —
    `맡긴 이슈는 확인하고 닫기로 닫습니다`. agent의 MCP `update_issue`와 상세의 상태 칸이 같은 문장을 받는다.
  - `queued`·`blocked`인 맡김이 있는 이슈가 `done`이 되면 쓰기는 통과하고 **그 맡김을 지운다**(시작한 적 없는 맡김은 치울 것이
    없다 — 다른 대화에서 이미 처리한 경우다).
  - `remove`는 살아 있는 worktree가 있는 맡김의 이슈면 던진다(FR-21).
  - 닫기 흐름(FR-23)은 감싸지 않은 저장소로 쓴다.

## 3. 기능 요구사항

### (B) 경로 → repo

- **FR-9.** `repoOfCwd<R extends Pick<Repo, 'path' | 'worktreePaths'>>(cwd, repos)`가 `path`와 `worktreePaths`를 같이 본다
  (`pathKey` 비교 그대로). 부르는 자리 넷(`core/home/summary.ts` 75, `renderer/conversation.ts` 154, `renderer/inboxView.ts` 43,
  `renderer/code/target.ts` 21)은 고치지 않는다 — 넘기는 repo 목록이 새 필드를 이미 들고 온다. 같은 파일에
  `isWorktreeCwd(cwd, repo)`(repo의 `path`가 아니라 `worktreePaths`로 맞았는가)를 둔다(FR-43이 쓴다).
- **FR-10.** core의 정확 일치 셋을 `repoOfCwd`로 옮긴다:
  - `core/execution.ts`의 `cwdRepoOf` — 실행 환경(`envOfCwd`)이 worktree에서도 그 repo의 것이다.
  - `core/index.ts`의 `envOfCwd` — 실행 파일 판정.
  - `core/index.ts`의 `retireSessionsAt` — repo를 지우거나 경로·실행 환경을 바꿀 때 그 repo의 **worktree에서 도는 프로세스도**
    내린다. 판정은 바꾸기 **전**의 repo 행으로 한다.
- **FR-11.** `@` 멘션의 해석은 **그 턴의 작업 디렉토리**에서 한다. `files.resolveMentions`가 repo가 아니라
  `{ root: cwd, env }`를 받아 그 폴더의 파일 목록(`listRepoFiles`)과 그 폴더의 파일을 읽는다 — 지금은 `repo.path`에서 읽어
  (`core/files/service.ts` 123·143) worktree 턴에서 `@src/a.ts`가 repo 폴더의 옛 내용을 싣게 된다. repo 밖 판정(양쪽 realpath)의
  뿌리도 그 폴더다. 등록 repo도 그 worktree도 아닌 cwd면 지금처럼 아무것도 싣지 않는다. `file` 맥락 id(`<repoId>:<상대 경로>`)는
  그대로다. 입력칸의 `@` 피커는 고치지 않는다(repo 폴더의 목록을 보인다 — §6의 3).

### (C) worktree 서비스

- **FR-12.** 경로는 순수 함수 `worktreePathOf(repoPath, issueId)` (`core/worktrees/path.ts`, `node:path`의 `win32`/`posix`를
  platform 인자로 고른다):
  `<repoPath의 부모>/.one-desk-worktrees/<repoPath의 마지막 이름>/<issueId 앞 8자리>`. 부모가 자기 자신이면(드라이브 뿌리 · `/`)
  null이다. 브랜치는 `one-desk/<issueId 앞 8자리>`. 같은 repo에서 앞 8자리가 같은 다른 이슈의 worktree 행이 이미 있으면 12자리를
  쓴다(UUID라 사실상 일어나지 않는다 — 조용히 남의 브랜치에 붙지 않게 하는 것이다).
- **FR-13.** `ensure(repo, issue)` — **멱등이다**(준비 도중 앱이 꺼져 다시 불려도 같은 끝 상태):
  1. `git rev-parse --verify HEAD`로 base를 얻는다(없으면 FR-6의 까닭으로 던진다).
  2. 이 이슈의 살아 있는 worktree 행이 있고 `git worktree list --porcelain`에 그 경로가 있으면 그것을 돌려준다.
  3. 경로가 등록돼 있는데 폴더가 없으면 `git worktree remove <경로>`로 그 등록 하나만 지운다(전체 `prune`을 부르지 않는다 —
     사용자가 따로 쓰는 worktree의 등록을 건드리지 않는다).
  4. 폴더가 있는데 등록이 없으면 던진다(`worktree 자리에 이미 다른 폴더가 있습니다: <경로>`) — 앱이 만든 것이 아닌 폴더를 덮지 않는다.
  5. 브랜치가 있으면 `git worktree add <경로> <브랜치>`, 없으면 `git worktree add -b <브랜치> <경로> <base>`. 브랜치가 이미 있던
     경우(거둔 뒤 다시 맡김)의 `base_commit`은 그 이슈의 지난 worktree 행의 값, 없으면 `git merge-base HEAD <브랜치>`다.
  6. 행을 넣고 `'repo'` 바뀜을 알린다.

  repo의 작업 트리 · 현재 브랜치 · 색인은 건드리지 않는다. repo에 커밋 안 한 변경이 있어도 worktree에는 실리지 않는다(0-1).
- **FR-14.** git을 부르는 자리는 `core/git/run.ts` 하나다 — `runGit(env, cwd, args, { timeoutMs })`가
  `{ code, stdout, stderr, failure }`를 준다. git을 찾는 법과 `wrapForEnv`·`userProcessEnv`·`windowsHide`는
  `core/files/list.ts`가 하던 그대로이고, `listRepoFiles`도 이것으로 옮긴다(git을 띄우는 코드가 두 벌이 되지 않게). **git의 문구를
  읽지 않는다** — 판정은 종료 코드와 porcelain 출력뿐이다(`list.ts`의 `not a git repository` 정규식은 그 파일의 일로 남는다).
  기본 시간 상한 30초.
- **FR-15.** 준비 명령은 새 통로 하나다 — `runSetup(command, { cwd, env, timeoutMs, onChild })` (`core/worktrees/setup.ts`):
  - `spawn(command, { shell: true, cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })`. **셸을 켜는 유일한 자리다** —
    명령이 사람이 설정에 적은 한 줄이고, Windows의 `pnpm`·`npm`이 `.cmd`라 셸 없이는 뜨지 않는다. 명령에 앱이 값을 끼워 넣지
    않는다(값은 환경 변수로만 준다).
  - 환경은 `userProcessEnv(process.env)`에 `ONE_DESK_REPO_PATH`(repo 폴더) · `ONE_DESK_WORKTREE_PATH` · `ONE_DESK_ISSUE_ID`를
    더한 것이다 — git이 무시하는 로컬 파일(`.env` 등)은 worktree에 없으므로 준비 명령이 repo 폴더에서 복사해 올 수 있게 한다.
  - stdout·stderr를 한 흐름으로 모으되 **끝 4,000자만** 쥔다. **줄마다 따로 디코딩한다** — UTF-8로 엄격하게 읽고, 깨지면 그
    장비의 콘솔 코드 페이지로 읽는다(plan 0단계 실측: 한국어 Windows의 cmd는 "명령을 찾을 수 없다"를 CP949로 찍고 같은 흐름의
    node·pnpm은 UTF-8로 찍는다. `chcp 65001`을 앞에 붙여도 바뀌지 않았다).
  - 시간 상한 15분(`SETUP_TIMEOUT_MS`). 넘으면 트리째 끝낸다 — Windows는 `taskkillTree`, posix는 `detached`로 띄워 그룹에 신호.
  - `{ ok: true } | { ok: false, reason, tail }`을 준다. 던지지 않는다.
  - 떠 있는 자식은 디스패처가 쥐고 `shutdown()`에서 **동기로** 트리째 끝낸다(`taskkillTreeSync` — `cancelAll`·`terminal.killAll`과
    같은 이유).
- **FR-16.** 준비 명령은 **맡김마다 한 번**, worktree를 만든 직후에 돈다. 실패하면 그 맡김은 `blocked`/`setup`이고 `message`에
  까닭과 출력 끝이 남는다. worktree는 그대로 둔다(`맡김 다시 시도`가 같은 worktree에서 준비 명령을 다시 돌린다). 준비 명령이 없으면
  건너뛴다.
- **FR-17.** 변경 요약 `changes(worktree)`:

  ```ts
  interface WorktreeChanges {
    branch: string
    files: number        // 바뀐 파일(새 파일 포함)
    added: number        // 더한 줄. 바이너리는 세지 않는다
    deleted: number
    binary: number       // 바이너리 파일 수
    commits: number      // base..HEAD의 커밋 수
    dirty: boolean       // 커밋 안 한 변경(추적 안 된 파일 포함)이 있다
  }
  ```

  세는 법은 0-1의 그것이다: 색인을 임시 파일로 복사하고 `GIT_INDEX_FILE`로 `git add -N .` → `git diff --numstat <base_commit>`,
  `git rev-list --count <base_commit>..HEAD`, `git status --porcelain`. **진짜 색인을 건드리지 않는다.** 임시 색인은 끝나면 지운다.
  저장하지 않고 물을 때마다 센다. 폴더가 없으면 `null`이다.
- **FR-18.** 커밋 `commitAll(worktree, message)` — `git add -A` 뒤 `git commit -m <message>`. `--no-verify`를 붙이지 않는다(repo의
  훅이 돈다). 실패하면 git의 출력을 실어 던지고 아무것도 치우지 않는다. 메시지는 `<이슈 제목> (one-desk <이슈 id 앞 8자리>)`.
  작성자는 사용자의 git 설정이다 — 앱이 `user.name`을 지어내지 않는다.
- **FR-19.** 지우기 `remove(worktree)`: `git worktree remove --force <경로>`. 끝난 뒤 `git worktree list --porcelain`에 그 경로가
  없으면 **지운 것으로 친다** — 폴더가 남았으면(0-1: 잠겨서 실패해도 내용과 등록은 이미 없다) 한 번 더 지워 보고, 그래도 남으면
  `removed_at`은 찍되 결과에 `leftover: <경로>`를 실어 화면이 "빈 폴더가 남았습니다"를 말하게 한다. 등록이 남아 있으면 던진다.
  브랜치는 지우지 않는다.

### (E) 닫기와 거두기

- **FR-20.** `manager.retireAndWait(conversationId): Promise<void>` — 그 대화의 프로세스를 내리고 **끝난 뒤에** 풀린다. 놀고 있으면
  정리해서 내리고, 풀의 `RETIRE_WAIT_MS`(15초) 안에 안 끝나면 트리째 끝낸 뒤 풀린다. 프로세스가 없으면 곧바로 풀린다. 도는 턴이
  있으면 던진다(부르는 쪽이 먼저 막는다). 풀의 `retiring`(이미 있는 내부 프로미스)을 밖으로 내는 것이다.
- **FR-21.** **살아 있는 worktree의 주인은 지울 수 없다.** core의 지우는 경로가 먼저 보고 던진다:
  - `repos.remove` · `repos.update`의 실행 환경을 WSL로 바꾸기 — `이 repo에 맡긴 이슈의 worktree가 N개 있습니다 — 먼저 닫거나 거두세요`
  - `workspaces.remove` — `맡긴 이슈 N건의 worktree가 남아 있습니다 — 먼저 닫거나 거두세요`
  - 이슈 `remove`(FR-8) — `맡긴 이슈입니다 — 먼저 맡김을 거두세요`

  시작하지 않은 맡김(`queued`·`blocked`이고 worktree 없음)만 있는 것은 막지 않는다 — cascade로 같이 지워진다. 준비 명령이 실패해 `blocked`인 것은
  worktree가 이미 있으므로 막힌다.
- **FR-22.** repo 경로를 바꾸면(`repos.update`) 바꾼 뒤 그 repo에서 `git worktree repair`를 한 번 부른다(살아 있는 worktree가 있을
  때만). 실패는 `onError`로 가고 저장은 되돌리지 않는다. worktree 폴더는 옮기지 않는다 — 만든 자리에 남고 `worktree.path`가 그것을
  가리킨다.
- **FR-23.** 닫기와 거두기는 한 흐름이다 — `end(issueId, { complete, changes? })` (`core/delegations/service.ts`):
  1. 맡김이 `queued`거나 worktree가 없는 `blocked`면: 행을 지우고 끝(`complete`면 이슈를 `done`으로).
  2. `preparing`이면 던진다 — `준비 중입니다. 잠시 뒤에 다시 해 주세요`.
  3. 대화가 있고 거기 도는 턴이 있으면 던진다 — `도는 턴을 먼저 멈추세요`.
  4. 대화가 있으면 `await manager.retireAndWait(conversationId)`.
  5. `changes(worktree)`를 센다. `dirty`인데 `changes` 인자가 없으면 **쓰지 않고** `{ ok: false, reason: 'dirty', changes }`를
     돌려준다(던지지 않는다 — IPC는 오류의 종류를 잃는다). `'commit'`이면 FR-18, `'discard'`면 그대로 간다.
  6. FR-19로 지운다.
  7. 한 트랜잭션: `worktree.removed_at`, 맡김 행 삭제, `complete`면 이슈를 `done`으로(감싸지 않은 저장소 — 파생 필드는 저장소가
     정한다), 대화가 있으면 끝낸다(`runs.close` — 확인을 겸한다).
  8. 트랜잭션 뒤에 한 번 알린다: `'delegation'`·`'issue'`·`'repo'` 바뀜, 뿌리의 `RUN_UPDATE`, `emitInbox`.

  **대화를 끝내는 까닭**: 그 대화의 cwd가 사라졌다. 이으면 `작업 디렉토리가 없습니다`로 실패한다(§6의 4).
  6이 던지면 맡김은 그대로 남는다. `'commit'`은 이미 됐을 수 있고 다시 불러도 안전하다(더 커밋할 것이 없으면 5가 `dirty`가 아니다).
  `'discard'`에서 6이 반쯤 실패하면 내용은 이미 없다(0-1) — 화면의 경고 문장이 그것을 말한다(FR-37).

### (D) 꺼내는 코드

- **FR-24.** `createDispatcher({ delegations, policies, worktrees, issues, repos, runs, execution, queue, settings, now, onError })`
  (`core/delegations/dispatcher.ts`)가 `kick()`·`start()`·`stop()`·`onRunFinished(run)`을 준다.
  - `kick()`은 재진입하지 않는다(도는 중에 또 불리면 끝난 뒤 한 번 더 돈다).
  - 부르는 때: 부팅(`start()`), 끝난 run(`onRunUpdate`), 큐가 바뀔 때(`onChange`), 맡김을 만들거나 다시 시도할 때, 정책이나 자동
    모델을 저장할 때, 준비가 끝났을 때, 그리고 30초 타이머(`unref` — 놓친 신호의 안전망).
  - **자동 모델이 없으면 아무것도 꺼내지 않는다**(FR-32).
- **FR-25.** 꺼낼 수 있는가 — 순수 함수 `hasRoom(snapshot, preparing)`:
  `snapshot.limit − snapshot.running − snapshot.waiting − preparing ≥ 2`. 꺼낸 뒤에도 슬롯 하나가 비므로 그때 사람이 보낸 턴은
  곧바로 시작한다. 큐는 턴의 출처를 모르고(`core/runner/queue.ts`) 이 규칙은 그것을 알 필요가 없다. 상한이 1이면 자동 턴은 돌지
  않는다 — 설정이 그것을 말한다(FR-44).
- **FR-26.** 무엇을 꺼내나 — 순수 함수 `pickNext(candidates, busyByWorkspace)`. 후보는 `queued`이고 그 workspace의 정책이 켜진
  맡김이다(홈 workspace는 없다). 순서:
  1. 지금 자동으로 도는 것(`preparing` + 도는 턴이 있는 `started`)이 적은 workspace 먼저.
  2. 이슈의 급함 — `urgent` → `week` → `someday` → 없음.
  3. `created_at` 오래된 순.
- **FR-27.** 한 건의 처리 — 순서가 곧 규칙이다:
  1. `stage = 'preparing'`.
  2. `ineligibleReason`을 다시 본다(맡긴 뒤 이슈가 바뀌었을 수 있다). 까닭이 있으면 `blocked`/`ineligible`, 끝.
  3. `worktrees.ensure` → 실패면 `blocked`/`setup`.
  4. 준비 명령(FR-15·16) → 실패면 `blocked`/`setup`. **이 단계는 `kick()`을 붙잡지 않는다** — 떼어 놓은 프로미스이고 그동안
     `preparing` 수가 FR-25의 자리를 차지한다.
  5. 이슈를 `doing`으로(감싼 저장소 — 알림이 나간다. 이미 `doing`이면 쓰지 않는다).
  6. `execution.start({ workspaceId, agentKind, model, effort, cwd: worktree.path, permission: policy.permission, userPrompt,
     context: [{ type: 'issue', id }], issueId, timeoutMs: DELEGATION_TIMEOUT_MS }, { fromDelegation: true })`.
     agent · 모델 · effort는 자동 모델(FR-32), `DELEGATION_TIMEOUT_MS`는 60분.
  7. 돌아오면 `stage = 'started'` + `conversation_id = run.rootRunId ?? run.id`, 그리고 그 run이 이미 끝났는지 다시 본다
     (정기 실행의 `judgeIfEnded`와 같은 까닭 — 시작 전에 실패한 run은 `start`가 돌아오기 전에 끝난다).
  8. `start`가 던지면 `blocked`/`setup` + 그 글.

  `InternalRunOptions`에 `fromDelegation?: boolean`이 는다. 그 턴은 끝나면 프로세스를 내린다(`retireAfterTurn` — 다섯이 놀면
  메모리와 폴더 잠금이 쌓인다). 이슈화 안내는 이슈가 할당돼 있어 원래 붙지 않는다. IPC의 `runs.start`는 이 인자를 받지 않는다.
- **FR-28.** 지시문은 상수 하나다 — `delegationPrompt({ branch, permission })` (`core/delegations/prompt.ts`):

  ```
  이 이슈를 처리해 주세요.

  - 이 작업 디렉토리는 이 이슈만을 위한 git worktree입니다(브랜치 `<branch>`). 이 폴더 밖의 파일은 고치지 마세요.
  - <full> 끝나면 변경을 이 브랜치에 커밋하세요. push하지 마세요.
    <edit> 커밋은 하지 않아도 됩니다. 사람이 확인한 뒤 커밋합니다.
  - 이슈의 상태는 바꾸지 마세요. 사람이 확인한 뒤 닫습니다.
  - 정보가 모자라 진행할 수 없으면 추측하지 말고 물어보세요.
  - 마지막에 무엇을 바꿨고 어떻게 확인했는지 짧게 적어 주세요.
  ```

  이슈 본문은 평소의 맥락 조립이 싣는다. "상태는 바꾸지 마세요"는 안내일 뿐이고 지키는 것은 FR-8이다.
- **FR-29.** 한 맡김은 한 번만 시작한다. `started`인 맡김을 디스패처가 다시 건드리지 않는다 — 그 뒤의 턴(답하기 · 다시 보내기 ·
  되돌려 보내기)은 사람이 보낸다.
- **FR-30.** 배선: `createCore`가 `runs.reapStale()` 뒤, 스케줄러 뒤에 디스패처를 만든다. 만들기 직전에 **`preparing`인 맡김을
  `queued`로 되돌린다**(지난 실행이 준비 도중 꺼졌다 — `ensure`가 멱등이라 다시 돌아도 된다). `shutdown()`은 스케줄러와 함께
  **맨 먼저** `stop()`한다: 새로 꺼내지 않고, 떠 있는 준비 명령을 동기로 끝낸다. 앱을 끌 때 돌던 턴은 `reapStale`이 중단됨으로
  내리고 그 맡김은 `started`로 남아 `blocked`로 보인다 — 다시 꺼내지 않는다.
- **FR-31.** 연속 실패: 첫 턴이 끝날 때(`onRunFinished` — `delegation.conversation_id`로 찾고, 그 run이 뿌리 턴일 때만) 한 번
  판정한다 — `delegation.judged_at`을 `WHERE judged_at IS NULL`로 찍고 처음일 때만 센다(core는 끝난 run의 후속 갱신에도 부른다 —
  정기 실행 FR-20이 밟은 함정). `failed` → 그 workspace의 `consecutive_failures + 1`, `succeeded`(답변 필요 포함) → 0,
  `canceled`·`interrupted` → 그대로. `blocked`/`setup`으로 간 것도 +1이다(`ineligible`은 세지 않는다 — 장비의 고장이 아니다).
  **3이 되면 그 workspace의 정책을 끈다**(`disabled_reason = 'failures'`). 사람이 다시 켜면 0과 null이다.

### (F) 설정

- **FR-32.** 자동 모델 — `app_setting`의 `delegation.agent`·`delegation.model`·`delegation.effort`. 저장소의
  `delegationModel(): { agentKind; model; effort } | null`과 `setDelegationModel(value | null)`이 **셋을 한 번에** 읽고 쓴다(부분
  갱신 없음). **모델은 비울 수 없다** — "CLI의 기본 모델"로 맡기지 못한다(유료 기본 모델로 조용히 도는 사고를 막는다). agent를
  정하지 않았으면 null이고 그동안 아무것도 꺼내지 않는다. 마이그레이션 없음.
- **FR-33.** workspace의 정책 — `delegations.policy(workspaceId)`와 `setPolicy(workspaceId, { enabled, permission })`. 둘을 전부
  받는다. 전체 허용으로 **올릴 때만** 경고 + 두 번 누르기다(실행 기본값 절 · 정기 실행과 같은 모양, `raisesToFull`). 홈
  workspace는 `homeGuard`가 막는다.
- **FR-34.** repo의 준비 명령 — repo 탭의 저장이 `repos.update`에 `setupCommand`를 싣는다. 한 줄(줄바꿈 거부), 1,000자까지.
  **이 값을 쓰는 길은 사람이 누르는 repo 탭의 저장뿐이다** — MCP에는 repo를 쓰는 도구가 없고(지금도 없다) 새로 만들지 않는다(NFR-4).

### (G) IPC

- **FR-35.** `OneDeskClient.delegations` — 핸들러는 core 메서드를 부르기만 한다:

  | 메서드 | 돌려주는 것 |
  |---|---|
  | `list(workspaceId \| null)` | `DelegationView[]` — null이면 전부(홈 · 인박스가 쓴다) |
  | `create(issueId)` | `DelegationView`. 맡길 수 없으면 까닭을 던진다 |
  | `end(issueId, { complete, changes? })` | `{ ok: true, leftover: string \| null } \| { ok: false, reason: 'dirty', changes }` |
  | `retry(issueId)` | `DelegationView` — `blocked`인 것만(`started`의 실패는 대화의 `다시 보내기`다) |
  | `changes(issueId)` | `WorktreeChanges \| null` |
  | `openInEditor(issueId)` | `{ fallbackUrl }` — 그 맡김의 worktree를 VS Code 새 창으로(`repos.openInEditor`와 같은 길, **id로만**) |
  | `policy(workspaceId)` · `setPolicy(workspaceId, input)` | `DelegationPolicy` |

  `settings.delegationModel()` · `setDelegationModel(value)`. `setPolicy`·`setDelegationModel`·`create`·`retry` 넷은
  core에서 `dispatcher.kick()`을 부른다.

  ```ts
  type DelegationPhase = 'queued' | 'preparing' | 'running' | 'needs-answer' | 'review' | 'blocked'
  interface DelegationView {
    issueId: string
    workspaceId: string
    phase: DelegationPhase
    conversationId: string | null
    worktree: { path: string; branch: string; repoId: string } | null
    /** blocked일 때만. run은 그 대화의 실패·중단이다(다시 시도가 아니라 대화로 간다) */
    blocked: { kind: 'ineligible' | 'setup' | 'run'; message: string } | null
    createdAt: number
  }
  interface DelegationPolicy {
    workspaceId: string
    enabled: boolean
    permission: 'edit' | 'full'
    disabledReason: 'failures' | null
  }
  ```

### (H) 화면

- **FR-36.** **이슈 상세.** `.detail-meta`의 끝(대화 단추 뒤)에 `이 이슈 맡기기`. 맡긴 이슈면 그 자리가 `맡김 거두기`이고, 제목과
  속성 줄 사이에 **맡김 띠**(`DelegationStrip`)가 선다. 상세는 `useDelegations(workspaceId)`(바뀜 알림 `'delegation'`에 다시 읽는다)로
  제 맡김을 찾는다 — 패널 창에서도 같다. 맡기기가 던진 까닭은 상세의 오류 줄에 보인다.
- **FR-37.** **맡김 띠**는 단계마다 한 줄이다(§5). `review`에서는 변경 요약(`changes` — 띠가 보일 때와 그 대화의 턴이 끝날 때 다시
  묻는다)과 단추:
  - `확인하고 닫기` → `end({ complete: true })`. `dirty`가 돌아오면 띠가 두 단추로 바뀐다: `커밋하고 닫기`(`changes: 'commit'`)와
    `변경 버리고 닫기`(`ConfirmButton` — `정말 버리기`, 경고 `커밋하지 않은 변경 N개 파일이 사라집니다`).
  - `worktree 열기` → `openInEditor`.
  - `브랜치 이름 복사`.
  - `대화 열기` — 이슈 상세에서만(인박스 카드에는 같은 이름의 단추가 이미 있다).

  `맡김 거두기`도 같은 `end({ complete: false })`이고 `dirty`면 같은 두 갈래다(`커밋하고 거두기`·`변경 버리고 거두기`).
  `blocked`에서는 까닭과 `맡김 다시 시도`(`ineligible`·`setup`) 또는 `대화 열기`(`run`). 준비 명령의 출력 끝은 접힌 `<details>`다.
- **FR-38.** **목록 줄.** `.item-meta`에 `맡김` 표식(`span.axis-chip`, 방치 ⚠ 앞). 단계는 `title`과 `aria-description`이 말한다
  (이름은 `맡김`뿐 — 수와 단계를 이름에 넣지 않는다). 제목 단추의 이름은 그대로다.
- **FR-39.** **되돌려 보내기**는 새 단추가 아니다 — `대화 열기`로 가서 입력칸에 쓴다. 그 턴은 평범한 `runs.resume`이고 작업
  디렉토리는 그 대화의 것(worktree) 그대로다. 끝나면 띠가 다시 `review`다(FR-4).
- **FR-40.** **훑기.** `TriageCard`의 단추 줄에 누름 단추 `정리하고 맡기기`(`aria-pressed`). 켠 채 `다음`을 누르면 축을 저장한
  뒤 `delegations.create`를 부른다. 맡길 수 없으면 그 카드에 까닭이 서고 넘어가지 않는다(축은 저장됐다).
- **FR-41.** (2026-12-30에 걷었다 — 확인 대기와 막힘은 인박스가 보인다, `docs/sdlc/home-dispatch/review-spec.md` FR-1~3.) **홈.**
  - `HomeSummary.delegations`: `{ queued, preparing, running, review, blocked, notes: string[] }`. `notes`는 기다리는 것이 있는데
    돌지 않는 까닭이다 — `자동 모델이 정해지지 않았습니다`, `<workspace>: 자동 꺼내기가 꺼져 있습니다`,
    `<workspace>: 연속 실패로 꺼졌습니다`, `동시 실행 상한이 1이라 자동으로 돌지 않습니다`.
  - `지금 돌고 있는 것` 아래에 `맡긴 일` 한 줄 — `기다림 N · 준비 중 N · 도는 중 N · 확인 대기 N · 막힘 N`과 `notes`. 맡긴 것이
    하나도 없으면 그 줄이 없다.
  - `HomeTodo`에 종류 둘: `review`(확인 대기 — 단추 `확인하기`)와 `delegation-blocked`(`ineligible`·`setup`으로 막힌 것 — 단추
    `이슈 열기`). 둘 다 그 workspace의 그 이슈 상세를 연다(`HomeActions`의 **필수** `onOpenIssue(workspaceId, issueId)` — App의
    `openFromReport('issue')`와 같은 길). `run`으로 막힌 것과 답변 필요는 이미 있는 할 일 줄이 맡는다(같은 대화를 두 줄로 세지
    않는다). 홈 배지(`homeCount`)가 둘을 센다 — "배지 = 할 일 줄 수"가 그대로다.
  - `HomeSources`에 `delegations()`가 **필수**로 는다. `useHome`이 `'delegation'` 바뀜에도 다시 읽는다.
- **FR-42.** **인박스 카드.** 그 대화가 살아 있는 맡김의 대화면 카드의 단추 줄 위에 같은 맡김 띠가 선다(`대화 열기` 없이).
  `InboxPanel`은 **필수** prop `delegations: Record<string, DelegationView>`(대화 id → 맡김)를 받고 App이
  `useDelegations(null)`로 채운다. 카테고리와 `INBOX_RULES`는 그대로다.
- **FR-43.** **코드 칸과 터미널.** 대상 대화의 cwd가 worktree면(`isWorktreeCwd`) 칸 머리에 한 줄이 선다 —
  `이 대화는 worktree에서 돕니다. 칸은 repo 폴더를 보입니다` + `worktree 열기`. 대화록 편집 줄의 `코드 칸에서 열기`는 그 턴에서
  그리지 않는다(repo 폴더의 같은 이름 파일을 열면 다른 내용이다).
- **FR-44.** **설정.**
  - 앱 탭에 절 `맡긴 이슈 — 자동 모델`: `자동 agent`(선택 없음 · Claude Code · OpenCode), `자동 모델`(`ModelField`, 자유 입력),
    `자동 effort`/`자동 variant`, 단추 `자동 모델 저장`. 안내문이 "맡긴 이슈를 앱이 꺼내 돌릴 때 쓰는 모델입니다. 정하지 않으면
    아무것도 꺼내지 않습니다"를 말한다.
  - 실행 탭에 절 `맡긴 이슈 — 이 workspace`: 체크 `맡긴 이슈 자동으로 꺼내기`, `맡긴 이슈 권한`(편집 허용 · 전체 허용), 단추
    `맡긴 이슈 설정 저장`. 연속 실패로 꺼졌으면 그 사실과, 전체 허용이면 "worktree는 파일만 가릅니다. 셸 명령은 폴더 밖에도
    닿습니다"가 선다. 동시 실행 상한이 1이면 그 까닭도.
  - repo 탭의 repo마다 `<repo> worktree 준비 명령`. 안내문이 "맡긴 이슈의 worktree를 만든 직후, 사람이 보지 않는 동안 이 명령이
    실행됩니다"와 쓸 수 있는 환경 변수 셋을 말한다. WSL repo에는 그리지 않는다.
  - 초안 state는 전부 `SettingsPanel`이 쥔다(settings-screen FR-11). 절마다 저장이 따로다.

## 4. 비기능 요구사항

- **NFR-1.** 세 경계 그대로 — `core/`는 electron을 모르고, `renderer/`는 `core/`를 모르며, IPC 핸들러는 얇다. git과 준비 명령은
  core가 띄운다.
- **NFR-2.** **workspace를 넘는 맡김 목록은 MCP `deps`에 넘기지 않는다**(`reports`·`home`·`schedules`와 같은 규칙,
  `core/index.test`가 소스를 읽어 지킨다). MCP가 받는 것은 FR-8의 가드가 감싼 이슈 저장소뿐이다. MCP `list_repos`의 출력에
  `setupCommand`·`worktreePaths`가 실리지 않는지 본다(실리면 출력 함수를 필드 나열로 바꾼다). `tools/list` 스냅샷은 바뀌지 않는다.
- **NFR-3.** 앱이 부르는 git 명령은 이것뿐이다 — `rev-parse`, `worktree add`·`list`·`remove`·`repair`, `merge-base`, `diff`,
  `status`, `rev-list`, `add`, `commit`, `ls-files`. **`push`·`fetch`·`pull`·`merge`·`rebase`·`reset`·`checkout`·`branch -d`를 부르지
  않는다.** `core/git/run.ts`를 부르는 자리의 인자를 테스트가 훑는다.
- **NFR-4.** **사람 없이 실행되는 명령의 출처는 사람뿐이다.** 준비 명령은 repo 탭에서 사람이 친 값이고, agent가 그것을 바꿀 길이
  없다. 렌더러는 명령·경로를 실행 통로에 넘기지 못한다 — 넘기는 것은 이슈 id다.
- **NFR-5.** 이름 (전체 e2e를 먼저 돌려 부분 일치를 본다 — 2026-12-23 훑은 것: 화면에 `맡`·`거두`가 든 글자는 지금 없다):

  | 이름 | 자리 | 피한 것 |
  |---|---|---|
  | `이 이슈 맡기기` · `맡김 거두기` | 상세 | `agent`를 넣지 않는다(설정의 `기본 agent`와 부분 일치) |
  | `맡김` | 목록 줄 표식 | 단계·수를 이름에 넣지 않는다 |
  | `확인하고 닫기` | 띠 | e2e가 부분 일치로 잡는 `확인함`·`다시 확인`·`버전 확인`·`<ws> 삭제 확인` 어느 것도 품지 않는다. `완료`를 넣지 않는다(이슈 묶음 머리 `완료 N`) |
  | `커밋하고 닫기` · `변경 버리고 닫기` · `정말 버리기` | 띠 | |
  | `커밋하고 거두기` · `변경 버리고 거두기` | 띠 | |
  | `worktree 열기` · `브랜치 이름 복사` | 띠 | `VS Code`를 넣지 않는다(`<repo> VS Code로 열기`) |
  | `맡김 다시 시도` | 띠 | `다시 보내기`·`다시 실행`·`다시 확인`과 갈린다 |
  | `정리하고 맡기기` | 훑기 | |
  | `확인하기` · `이슈 열기` | 홈 할 일 | `대화 열기`와 갈린다 |
  | `자동 모델 저장` · `맡긴 이슈 설정 저장` | 설정 | 앱 탭의 글로벌 경로 단추가 이름 `저장`이다 — 그 e2e 셀렉터가 exact인지 먼저 본다 |
- **NFR-6.** App · Dock · 패널이 내리는 새 prop은 필수다(`InboxPanel.delegations`, `HomeActions.onOpenIssue`). 가짜 클라이언트에
  `delegations.list`와 `events.onItemChanged`가 없으면 그것을 쓰는 테스트가 던진다 — 기본값을 두지 않는다.
- **NFR-7.** `Repo`의 새 필드 둘이 필수라 `Repo`를 손으로 만드는 테스트 픽스처가 전부 바뀐다. 선택으로 두지 않는다 — 빠뜨린 한
  자리만 worktree 대화를 `기타`로 부른다.
- **NFR-8.** 사람이 직접 여는 대화의 동작은 한 글자도 바뀌지 않는다. `pickCwd`·RunPanel·`runs.start`의 입력은 그대로이고 기존
  e2e가 전부 통과한다.
- **NFR-9.** 색은 토큰, 글자는 한국어, 아이콘은 `icons.tsx`. 띠의 단계 이름은 표 하나(`renderer/delegationPhase.ts` —
  `기다림`·`준비 중`·`도는 중`·`답변 필요`·`확인 대기`·`막힘`)이고 홈과 띠가 같이 쓴다.

## 5. 화면

맡김 띠 (`DelegationStrip`), 단계마다:

| 단계 | 띠의 글 | 단추 |
|---|---|---|
| `queued` | `맡김 · 기다림` + 돌지 않는 까닭이 있으면 그것(FR-41의 `notes` 가운데 이 workspace의 것) | — |
| `preparing` | `맡김 · 준비 중` (worktree를 만들고 준비 명령을 돌린다) | — |
| `running` | `맡김 · 도는 중` | `대화 열기` |
| `needs-answer` | `맡김 · 답변 필요` | `대화 열기` |
| `review` | `맡김 · 확인 대기 · one-desk/1a2b3c4d · 파일 3 · +42 −7 · 커밋 1` (`dirty`면 끝에 `· 커밋 안 한 변경 있음`) | `확인하고 닫기` · `worktree 열기` · `브랜치 이름 복사` · `대화 열기` |
| `blocked` | `맡김 · 막힘 · <까닭>` | `맡김 다시 시도` 또는 `대화 열기` |

- 띠는 상세에서 제목 아래, 인박스 카드에서 단추 줄 위다. 한 줄이고 좁으면 단추가 다음 줄로 넘어간다.
- 변경 요약을 세는 동안은 `변경을 세는 중…`(`role="status"`), 못 세면 `변경을 읽지 못했습니다`와 단추는 그대로.
- 닫기의 응답에 `leftover`가 있으면 누른 그 자리(상세 · 인박스 카드)에 `빈 폴더가 남았습니다: <경로>` 안내가 선다. 닫기는
  성공한 것이다. 저장하지 않는다 — 화면을 떠나면 사라진다.
- 홈의 `맡긴 일` 줄은 수만 보인다. 누르는 것은 할 일 줄이다.

## 6. 우려 (Areas of concern)

1. **전체 허용의 셸은 worktree에 갇히지 않는다.** worktree는 파일이 섞이지 않게 할 뿐이다. 사람이 보지 않는 동안 도는 턴이
   `rm`·`git push`를 부를 수 있다는 것은 사람이 직접 보낸 전체 허용 턴과 같지만, 이쪽은 지켜보는 사람이 없다. 기본을 편집 허용으로
   두고 올릴 때 경고하는 것이 방어의 전부다. **편집 허용에서는 agent가 테스트를 돌리지 못한다** — 검증 없이 고친 결과를 받는다.
2. **git이 무시하는 로컬 파일이 worktree에 없다** — `.env`, `node_modules`, 로컬 설정. 준비 명령과 환경 변수 셋(FR-15)이 길이지만
   repo마다 사람이 적어야 한다. 적지 않으면 전체 허용의 agent가 "의존성이 없다"에서 시간을 쓴다.
3. **화면 일부는 worktree가 아니라 repo 폴더를 본다** — 코드 칸 · 터미널 · `@` 피커. 칸은 그 사실을 말하지만(FR-43) 피커는 말하지
   않는다. 되돌려 보낼 때 피커에서 고른 `@경로`는 worktree에서 해석되므로(FR-11) repo에만 있는 파일은 조용히 `＠` 글자로 간다.
4. **닫은 맡김의 대화는 이을 수 없다.** 끝낸 대화로 남고 대화록은 읽히지만, 턴을 이으면 `작업 디렉토리가 없습니다`로 실패한다.
   입력칸을 미리 막지 않는다(둘째 사이클에서 본다).
5. **`.one-desk-worktrees`가 repo 옆에 생긴다.** 부모 폴더가 git repo면 그 repo의 `git status`에 추적 안 된 폴더로 보인다. 앱은
   부모의 `.gitignore`·`exclude`를 건드리지 않는다. 그리고 그 폴더를 사람이 탐색기에서 지우면 등록만 남는다 — `ensure`가 다시 만들
   때 그 등록 하나를 지우지만(FR-13), 살아 있는 맡김의 worktree가 손으로 지워진 경우 띠는 `변경을 읽지 못했습니다`를 보이고 닫기는
   그대로 된다(지울 것이 없다).
6. **인박스와 도크 목록이 찬다.** 자동으로 돈 대화도 평소처럼 인박스에 오르고 도크 목록에 남는다(정기 실행 backlog §4와 같은
   문제). 닫으면 대화가 끝나 내려가지만 닫기 전에는 쌓인다.
7. **자동 모델이 사내 모델이라 재지 못한 것이 많다** — 동시 호출 한도, 도구 호출의 정확도, 질문해야 할 때 질문하는지. OpenCode로
   붙는다면: WSL repo 불가, 권한을 확인할 수 없는 2.0.18은 전체 허용만 돈다(그 조합의 편집 허용 턴은 실패로 시작하고 3건이면 그
   workspace가 꺼진다), 2.x 전체 허용에는 `subagent`·`question` 도구가 없다.
8. **앱이 이슈 상태를 쓴다** — 꺼낼 때 `진행 중`. 열어 둔 상세는 다음 저장에서 충돌 배너를 받는다(MCP가 쓸 때와 같다).
9. **닫을 때의 커밋은 repo의 훅을 탄다.** pre-commit이 린트·테스트를 돌리면 느리거나 실패한다. 실패하면 닫히지 않고 git의 출력이
   보인다 — 그때의 길은 worktree를 열어 직접 고치거나 `변경 버리고 닫기`다. git의 `user.name`이 없으면 커밋이 실패한다.
10. **준비 명령은 사람 없이 실행되는 임의의 명령이다.** DB에 평문으로 남고, DB를 고칠 수 있는 것은 그 명령을 고칠 수 있다(앱
    데이터 폴더를 쓰는 다른 프로그램 · 옮겨 온 DB). 설정 화면의 안내문이 그것을 말한다.
11. **`Repo.worktreePaths`는 줄지 않는다.** 맡긴 이슈 하나마다 경로 하나가 영영 남는다. repo 하나에 수백 개가 되어도 글자 수십
    KB다. 대화를 지우는 길이 생기는 날 같이 정리한다.
12. **base는 꺼내는 순간의 HEAD다.** 맡긴 뒤 repo가 앞으로 가면 그 브랜치는 뒤처진다. 앱은 따라가지 않고(rebase 없음) 합치는
    것은 사람이다. repo에 커밋 안 한 채 둔 변경은 agent가 보지 못한다.
13. **닫기는 느릴 수 있다** — 프로세스를 내리고 기다리고(최대 15초), 커밋의 훅, 큰 `node_modules` 폴더의 삭제. 그동안 단추는
    잠기고 `닫는 중…`을 보인다. IPC 하나가 그만큼 열려 있다.

## 7. 검증

- **plan 0단계의 실측** (구현 전에 재고 spec을 고친다):
  - `spawn(command, { shell: true })`로 띄운 `pnpm install`이 Windows에서 도는가, 시간 초과의 `taskkillTree`가 손자(`node`)까지
    끝내는가, 앱 종료의 동기판이 남기지 않는가.
  - 놀고 있는 claude · opencode 프로세스를 `retireAndWait`로 내린 직후 `git worktree remove`가 되는가(파일 잠금이 풀리는 데
    걸리는 시간).
  - 사내 모델이 동시에 둘(상한 3 − 1)을 받는가.
  - 이 저장소 자신을 맡겼을 때 `.one-desk-worktrees/one-desk/<id>`에서 준비 명령 `pnpm install`에 걸리는 시간.
- **단위** — 순수 함수: `phaseOf`(여섯 단계의 경계), `ineligibleReason`, `worktreePathOf`(win32 · posix · 드라이브 뿌리), `hasRoom`
  (상한 1 · 2 · 3, 기다리는 것 · 준비 중인 것), `pickNext`(workspace 돌아가기 · 급함 · 맡긴 순), `delegationPrompt`. `repoOfCwd`가
  worktree 경로를 그 repo로 답하고 다른 repo의 것으로 답하지 않는다.
- **단위 — 진짜 git** (`core/worktrees/service.test.ts`, 임시 repo): `ensure`의 멱등(두 번 · 폴더를 지운 뒤 · 브랜치가 남은 뒤),
  repo의 작업 트리가 그대로인 것, `changes`가 새 파일까지 세고 색인을 건드리지 않는 것, `commitAll`, `remove`, `repair`. 테스트가
  연 것은 닫는다(Windows의 EBUSY).
- **단위 — 디스패처** (가짜 `execution`·시계): 자동 모델이 없으면 0건, 정책이 꺼진 workspace는 0건, 자리가 없으면 0건, 한 맡김은
  한 번, 준비 실패 → `blocked`, `start`가 돌아오기 전에 끝난 run도 센다, 한 맡김은 한 번만 센다, 3건이면 끈다, 부팅 때
  `preparing` → `queued`.
- **단위 — 가드**: 시작한 맡김의 이슈를 `done`으로 → 던진다(IPC 표면과 MCP `update_issue` 둘 다), 기다리는 맡김의 이슈를
  `done`으로 → 맡김이 사라진다, 살아 있는 worktree의 repo · workspace · 이슈 지우기 → 던진다.
- **단위 — `core/index.test`**: 맡김 목록이 MCP `deps`에 없다, `fromDelegation` 턴은 끝나면 프로세스를 내린다, worktree에서 도는
  턴의 실행 환경이 그 repo의 것이다, worktree 턴의 `@`가 worktree의 파일을 싣는다.
- **단위 — 화면**: 띠의 단계별 글과 단추, `dirty`가 돌아오면 두 갈래, 훑기의 `정리하고 맡기기`, 홈 할 일의 두 종류와 배지 수,
  인박스 카드의 띠, App 배선(`InboxPanel.delegations` · `HomeActions.onOpenIssue`를 지우면 빨개진다).
- **e2e** `e2e/delegation.e2e.ts` (가짜 CLI — 지시를 받으면 cwd에 파일 하나를 쓰는 모드 `ONE_DESK_FAKE_WRITE=<상대 경로>`가 는다.
  기본 시나리오는 건드리지 않는다. 임시 폴더에 진짜 git repo를 만든다):
  1. workspace 둘 · repo 하나씩 · 이슈 하나씩 맡기고 자동 꺼내기를 켠다 → 두 대화가 뜨고, 각자의 worktree에 파일이 생기고, 두
     repo 폴더의 `git status`와 현재 브랜치는 그대로다. run 행의 `cwd`가 worktree이고 모델이 자동 모델이다.
  2. 맡기지 않은 이슈는 그대로다. 자동 모델을 비우면 아무것도 돌지 않고 홈이 까닭을 말한다.
  3. 같은 repo의 이슈 둘 → 서로 다른 worktree, 서로의 파일이 없다.
  4. 확인 대기의 띠에 브랜치와 `파일 1`이 보인다. `확인하고 닫기` → `커밋하고 닫기` → 이슈가 `완료`, 폴더가 없고, 브랜치에 커밋이
     있고, 대화가 끝낸 대화로 내려간다.
  5. 그 대화가 도크에서 `기타`가 아니라 repo 구획에 있고, 닫은 뒤에도 그렇다.
  6. 준비 명령이 실패하면(`exit 1`) 막힘과 출력 끝이 보이고 `맡김 다시 시도`가 다시 돌린다.
  7. 앱을 끄면 떠 있던 준비 명령의 자식이 남지 않는다(pid).
- **선택 실행** `ONE_DESK_REAL_CLI=1` — 진짜 claude로 맡긴 이슈 하나가 worktree에서 파일을 고치고 MCP `update_issue`의 `done`이
  거부되는지.
- `pnpm test` · `pnpm typecheck` · `pnpm lint` · `pnpm test:e2e` 전부 통과. 변이 표는 plan이 든다.

## 8. 사용자가 뒤집을 수 있는 결정

1. **닫을 때 앱이 커밋한다**(0-2의 2). 뒤집으면: 편집 허용의 맡김은 사람이 worktree에서 직접 커밋한 뒤에야 닫을 수 있다.
2. **닫으면 worktree를 늘 치운다**(0-2의 3). 뒤집어 "남기기"를 두려면 주인 없는 worktree의 목록과 치우는 단추가 어딘가(repo 탭)에
   더 필요하다.
3. **살아 있는 worktree의 주인은 지우기를 막는다**(FR-21). 뒤집으면 지우는 화면마다 worktree 처리를 묻는다.
4. **자동으로 다시 돌리지 않는다**(0-2의 5). 사내 모델이 자주 끊기면 "한 번은 저절로 다시"가 값지다.
5. **기본 권한은 편집 허용이다**(FR-5). 테스트까지 돌리게 하려면 전체 허용이어야 하고 그 대가가 §6의 1이다.
6. **꺼낼 때 이슈를 `진행 중`으로 바꾼다**(FR-27). 바꾸지 않으면 도는 이슈가 `열림`으로 보인다.
7. **빈 슬롯이 둘 이상일 때만 꺼낸다**(FR-25). 사람이 둘을 쓰는 동안 자동 턴은 하나도 돌지 않는다. "자동은 상한 − 1까지"로
   바꾸려면 큐가 턴의 출처를 알아야 한다.
8. **모델을 비울 수 없다**(FR-32). CLI 기본 모델로도 맡기게 하려면 이 가드를 푼다.
9. **연속 3건이면 그 workspace를 끈다**(FR-31).
10. **준비 명령의 시간 상한은 15분, 턴은 60분이다.**
11. **이름** — `맡김`·`확인하고 닫기` 등(NFR-5).
12. **훑기에서 맡기는 단추를 둔다**(FR-40). 훑기는 분류만 하는 자리로 두고 싶으면 뺀다.
