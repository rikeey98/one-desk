# Plan: 맡긴 이슈 — 첫째 사이클

- 출처: `spec.md` (승인됨 2026-12-23, 사용자 "승인, plan 작성")
- 작성자: 권용현 (초안: Claude)
- 상태: **구현 완료(2026-12-23)** — 완료 증명은 맨 아래. 남은 실측 둘은 재지 않았다(완료 증명의 끝). 승인 2026-12-23(사용자 "플랜 만들고 그대로 권장사항대로 개발진행해"). 뒤집을 수 있는 결정은 spec §8이다. 0단계에 남은 실측 둘이 spec과 다르게 나오면 구현을 멈추고
  spec을 먼저 고친다.
- 작성일: 2026-12-23
- 작업 자리: 이 체크아웃의 브랜치 `feat/delegated-issues`(`main` 20e4768에서 가른다). `pnpm dev`가 떠 있으면 e2e는 복사본에서
  돌린다(CLAUDE.md 함정 절).

## 0단계 사전 확인 (2026-12-23, plan을 쓰며 — Windows 11, Node 22.23.2, git 2.55.0, pnpm 10.18.1)

git worktree의 실측은 spec 0-1에 있다. 아래는 spec §7이 plan으로 넘긴 것과 코드를 다시 읽어 확인한 것이다.

| 확인 | 결과 | 반영 |
|---|---|---|
| 셸 한 줄 실행 | `spawn('pnpm --version', { shell: true })`는 0.8초에 `10.18.1`. 셸 없이 `spawn('pnpm', …)`은 `ENOENT` | spec FR-15 그대로 |
| 연결 명령과 환경 변수 | `echo %VAR% && node -e …`가 순서대로 돌고 cwd가 맞다. 한글 값이 넘어간다 | spec FR-15 그대로 |
| 실패와 끝부분 | `exit 3`이 `code: 3`으로 오고, 9,000자 출력의 끝 4,000자가 온전하다 | spec FR-15 그대로 |
| **출력 인코딩** | cmd 자신의 글(`'x'은(는) 내부 또는 외부 명령…`, `echo`)은 **CP949**, 같은 흐름의 node는 UTF-8이다. `chcp 65001>nul &`를 앞에 붙여도 그대로다. 줄마다 UTF-8 엄격 → 실패하면 `TextDecoder('euc-kr')`로 읽으니 세 줄이 다 읽혔다 | **spec FR-15 다듬음**(줄 단위 디코딩). 5단계 |
| 시간 초과의 트리 종료 | `taskkill /PID <셸 pid> /T /F`가 셸 → node → node(손자, `detached` 포함)까지 끝낸다. 1.5초 상한에서 1.6~1.7초에 돌아온다 | spec FR-15 그대로 |
| 동기 트리 종료 | `spawnSync('taskkill', …)`가 115ms에 돌아오고 **돌아온 순간 손자가 죽어 있다** | spec FR-15·FR-30 그대로 |
| cwd를 쥔 프로세스를 끝낸 직후 지우기 | worktree를 cwd로 쥔 node를 끝내고 `exit` 이벤트 직후 `git worktree remove --force` — 5번 중 5번 성공(기다린 시간 114~124ms), 폴더가 남지 않았다 | spec FR-20·FR-23의 순서로 충분하다. **진짜 claude·opencode는 아직**(아래) |
| 준비 명령의 시간 | 이 저장소의 `package.json`·lockfile로 `pnpm install --frozen-lockfile --ignore-scripts` — **6.7초**(저장소가 같은 드라이브라 하드 링크, 스토어가 따뜻한 상태). postinstall(electron-rebuild)은 뺀 값이다 | 15분 상한은 넉넉하다(spec §8의 10) |
| `Repo`를 손으로 만드는 자리 | `sortOrder:`가 든 리터럴이 56줄, 파일 40개 | 2단계의 codemod(위험 1) |
| MCP `list_repos` | `deps.repos.list(…)`의 행을 **그대로** 낸다(`core/mcp/tools.ts` 164, `allTools.ts` 60) — `Repo`에 필드를 더하면 agent에게 새어 나간다 | 2단계에서 `repoOut`으로 필드를 나열한다(spec NFR-2가 조건부로 적은 것이 사실로 확인됐다) |
| core의 `envOfCwd` | `core/index.ts` 293 한 함수를 CLI 상태·probe·모델 목록·연동 테스트(271·302·317·636·768)가 같이 쓴다 | 함수 하나만 고치면 다섯 자리가 따라온다(6단계) |
| 진짜 git을 쓰는 테스트 | `core/files/list.test.ts`가 이미 임시 repo를 만들어 돈다(CI 두 플랫폼) | worktree 테스트도 같은 모양 |
| 대화의 턴을 한 번에 읽기 | `runs.conversationsOf(rootRunIds)`(`core/db/repositories/run.ts` 679) | `delegations.list`의 `phaseOf`가 쓴다(9단계) |
| 큐 스냅샷 | `{ running, limit, waiting }` 셋 다 수다 | spec FR-25의 식 그대로 |

**아직 재지 않은 것 — 구현 중에 잰다.**

1. **진짜 claude · opencode 프로세스를 `retireAndWait`로 내린 직후의 `git worktree remove`.** 위는 node로 흉내낸 것이다. agent가
   띄운 손자(언어 서버 · 파일 감시)가 폴더를 더 쥐고 있을 수 있다. 8·9단계가 끝나면 `ONE_DESK_REAL_CLI=1`의 선택 실행 테스트
   하나로 본다. 실패하면 spec FR-23의 4를 "정리해서 내리기"가 아니라 "트리째 끝내기"로 고친다.
2. **사내 무료 모델이 동시에 둘을 받는가.** 이 장비에는 그 모델이 없다. 구현이 끝난 뒤 사용자의 장비에서 맡긴 이슈 둘을 동시에
   돌려 본다. 못 받으면 spec FR-25의 2를 3으로 올리는 것이 아니라 "자동 턴은 한 번에 하나"라는 상한을 더한다.

## 순서

각 단계는 테스트를 먼저 쓰고 빨간 것을 본 뒤 구현한다. 회귀 테스트는 대상 줄을 망가뜨려 빨개지는지 본다(아래 "변이"). 한 단계가 끝날 때
`pnpm typecheck`와 그 단계의 테스트 파일이 초록이다. 타입 → 스키마 → git → worktree → 경로 해석 → 가드 → 닫기 → 디스패처 → core
배선 → IPC → 화면 → e2e 순이다 — 앞 단계가 뒤 단계 없이 검증되도록.

0. **기준선** — `git switch -c feat/delegated-issues`. `pnpm typecheck` · `pnpm lint` · `pnpm test` 초록, `pnpm test:e2e` 통과 수와
   시간을 적는다. `e2e/`·`renderer/`에서 `맡`·`거두`·`확인하`·`커밋`·`worktree`·`브랜치`·`자동 `를 grep해 spec NFR-5의 표를 다시
   본다. 앱 탭의 글로벌 경로 `저장` 셀렉터가 exact인지 확인한다(`e2e/asset.e2e.ts`).
1. **타입과 순수 함수** (spec FR-4·FR-12·FR-35) — `shared/models.ts`에 `DelegationStage`·`DelegationPhase`·`DelegationView`·
   `DelegationPolicy`·`WorktreeChanges`·`DelegationModel`·`EndDelegationResult`, `ItemChange['kind']`에 `'delegation'`.
   `shared/delegation.ts`의 `phaseOf(delegation, turns)`(턴은 `{ status, needsAnswer, startedAt }`만 — `representativeTurn`을 쓴다).
   `core/worktrees/path.ts`의 `worktreePathOf(repoPath, issueId, platform)`·`branchOf(issueId)`·`shortId(issueId, taken)`.
   테스트: `shared/delegation.test.ts`(여섯 단계의 경계 — 도는 턴 · 예약 · 답변 필요 · 실패 · 중단 · 취소 · 시작 못 하고 취소된 턴만
   있는 대화), `core/worktrees/path.test.ts`(win32 · posix · 끝 구분자 · 드라이브 뿌리 `D:\` · `/` · UNC · 한글, 8자리가 겹치면
   12자리).
2. **스키마와 `Repo`** (spec FR-1·2·5·6·9, NFR-2·7) — `core/db/schema.ts`에 `delegation`·`worktree`·`delegation_policy`와
   `repo.setupCommand`. `pnpm db:generate` → `drizzle/0017_*.sql`을 **읽는다**: `CREATE TABLE` 셋 · `CREATE INDEX` · `ALTER TABLE repo
   ADD` 하나뿐이고 `DROP`·기존 테이블 재생성이 없어야 한다(`worktree.issue_id`에 외래키가 없는 것, `delegation.worktree_id`의
   `ON DELETE set null`을 확인). `Repo`에 `setupCommand`·`worktreePaths`(필수). repo 저장소의 읽기가 `worktree.path`를 붙인다(repo
   id로 한 번 더 읽어 묶는다 — `list`가 N+1이 되지 않게), `update`가 `setupCommand`를 받는다(빈 문자열 → null, 줄바꿈 · 1,000자 초과
   거부 — spec FR-34). **픽스처는 codemod로 고친다**(위험 1). `shared/repoPath.ts`의 `repoOfCwd`가 `worktreePaths`를 같이 보고
   `isWorktreeCwd`가 는다. MCP 두 서버의 `list_repos`가 `repoOut`(지금 나가는 여덟 필드의 나열)을 쓴다.
   테스트: `repoPath.test`(worktree 경로 → 그 repo, 다른 repo의 worktree → 그 다른 repo, 지운 worktree의 경로도 → 그 repo, 대소문자 ·
   끝 구분자), `repo.test`(읽기에 경로가 붙는다 · `setupCommand` 검증), `tools.test`·`allTools.test`("`list_repos`의 키는 여덟뿐이다"),
   `core/db/open.test.ts`의 모양으로 기존 DB 위에서 `0017`.
3. **저장소** (spec FR-1~3·5·7) — `core/db/repositories/worktree.ts`: `create` · `get` · `liveOfIssue(issueId)` · `lastOfIssue(issueId)`
   (지운 것 포함 — 다시 맡길 때의 `base_commit`) · `liveCountOfRepo` · `liveCountOfWorkspace` · `takenShortIds(repoId)` ·
   `markRemoved(id, now)`. `core/db/repositories/delegation.ts`: `create(issue)` · `ofIssue` · `ofConversation` · `list(workspaceId |
   null)` · `setStage(id, patch)`(단계와 그 단계의 칸을 한 번에) · `remove(id)` · `removeUnstartedOfIssue(issueId)` ·
   `markJudged(id, now): boolean` · `requeuePreparing(): number`. 정책: `policy(workspaceId)` · `setPolicy(workspaceId, { enabled,
   permission })` · `recordResult(workspaceId, 'failed' | 'ok'): { disabled: boolean }` · `policies()`. `core/changes.ts`의
   `notifyingDelegations`. 테스트: 한 이슈에 둘은 막힌다 · 이슈를 지우면 cascade · `markJudged`는 한 번만 참 · **`setPolicy`가
   `consecutive_failures`·`disabled_reason`을 덮지 않고 `recordResult`가 `enabled`·`permission` 가운데 `permission`을 덮지 않는다** ·
   켜면 0과 null · 행이 없으면 꺼짐 + 편집 허용 · 읽기 전용은 거부 · `requeuePreparing`. 연 DB는 `$client.close()`.
4. **git 실행 한 자리** (spec FR-14, NFR-3) — `core/git/run.ts`의 `runGit(env, cwd, args, opts)`. `core/files/list.ts`가 그것을 쓴다
   (찾기 · `wrapForEnv` · `userProcessEnv` · `windowsHide` · 시간 상한을 옮긴다). **더하기 전에 모은다** — 기존 `list.test.ts`가 한 줄도
   바뀌지 않고 초록이어야 한다. `run.test.ts`: 종료 코드 · 시간 초과 · git을 못 찾음 · 환경 덧붙이기(`GIT_INDEX_FILE`).
5. **worktree 서비스와 준비 명령** (spec FR-13·15~19·22) — `core/worktrees/service.ts`의 `createWorktreeService({ git, worktrees,
   now, fs })`: `baseOf(repo)` · `ensure(repo, issue)` · `changes(worktree)` · `commitAll(worktree, message)` · `remove(worktree)` ·
   `repair(repo)`. `core/worktrees/setup.ts`의 `runSetup`과 `core/worktrees/decode.ts`(줄 단위 디코딩 — Windows의 콘솔 코드 페이지는
   `chcp` 출력 끝의 수를 한 번 읽어 기억하고, 표에 없는 수면 latin1). `service.test.ts`는 진짜 git이다: repo는 **테스트가 만든 폴더의
   하위 폴더**에 둔다(`<tmp>/x/repo` — worktree가 `<tmp>/x/.one-desk-worktrees`에 생겨 같이 지워진다, 위험 6). repo에
   `git config user.name`·`user.email`을 로컬로 준다(CI 러너에는 git 신원이 없다). 항목: spec §7의 "단위 — 진짜 git" 전부 + 폴더가
   있는데 등록이 없으면 던진다 + 브랜치가 남은 뒤 다시 만들면 커밋이 그대로다 + `changes`가 바이너리를 `binary`로 센다 + `remove` 뒤
   브랜치가 남는다. `setup.test.ts`: 성공 · `exit 1`과 끝부분 · 끝 4,000자 · 환경 변수 셋 · 시간 초과가 **`detached`로 띄운 손자**까지
   끝낸다(`terminate.test`의 모양 — detached가 아니면 옛 코드로도 초록이다) · 던지지 않는다. `decode.test.ts`: UTF-8 줄 · CP949 줄 ·
   둘이 섞인 버퍼 · 줄 가운데서 끊긴 버퍼.
6. **경로 → repo의 core 세 자리** (spec FR-10·11) — `core/execution.ts`의 `cwdRepoOf`가 `repoOfCwd(spec.cwd,
   opts.repos.list(workspaceId))`, `core/index.ts`의 `envOfCwd`·`retireSessionsAt`도 같다(뒤의 것은 **바꾸기 전** repo 행의 `path`와
   `worktreePaths`로). `files.resolveMentions(target: { root: string; env: ProcessEnvSpec } | null, prompt)` — 실행 서비스가
   `{ root: spec.cwd, env }`를 넘긴다(cwd가 repo도 worktree도 아니면 null). `file` 맥락 id의 repo id는 `cwdRepoOf`의 것 그대로.
   테스트: `service.test`(목록과 읽기가 `root`에서 온다 — **repo 폴더와 worktree에 같은 이름 · 다른 내용의 파일을 두고** worktree의
   내용이 실리는지), `execution.test`(worktree cwd의 턴이 그 repo의 실행 환경으로 뜬다 · 그 턴의 `@`가 worktree의 파일이다),
   `index.test`(repo 경로를 바꾸면 그 repo의 worktree에서 놀던 프로세스도 내린다).
7. **맡길 수 있는가와 가드** (spec FR-6·8·21) — `core/delegations/eligibility.ts`의 `ineligibleReason(issue, repos, probe)`(`probe`는
   `{ isGit(repo), hasHead(repo) }` — 5단계의 서비스가 준다), `core/delegations/guard.ts`의 `guardDelegated(issues, { delegations,
   worktrees })`. `core/index.ts`에서 이슈 저장소의 **맨 바깥**에 씌운다(`lockHomeCreate` 밖 — IPC 표면과 MCP `deps`가 같은 것을
   받는다). 테스트: `eligibility.test`(일곱 조건과 그 순서 — 앞의 다섯은 git을 부르지 않는다), `guard.test`(spec §7의 "단위 — 가드"
   + `status`가 없는 저장은 통과 + `doing`으로의 저장은 통과 + 충돌로 끝날 저장도 `done`이면 던진다), `tools.test`(진짜 MCP 서버에
   감싼 저장소를 물려 `update_issue`의 `done`이 도구 오류로 오고 그 문장이 `맡긴 이슈는 확인하고 닫기로 닫습니다`다).
8. **프로세스를 내리고 기다리기** (spec FR-20) — `pool.retireAndWait(conversationId)`와 `manager.retireAndWait`. `pool.test.ts`:
   놀던 프로세스가 **끝난 뒤에** 풀린다(끝나기 전에는 풀리지 않는다) · 15초 안에 안 끝나면 강제로 끝낸 뒤 풀린다 · 프로세스가 없으면
   곧바로 · 도는 턴이 있으면 · 여는 중이면 던진다 · 이미 내리는 중이면 그것을 기다린다.
9. **맡기기 · 닫기 · 거두기** (spec FR-17·18·23·35) — `core/delegations/service.ts`의 `createDelegationService({ db, raw: { issues,
   runs, delegations, worktrees }, worktreeService, manager, repos, eligibility, now })`(전부 **감싸지 않은** 저장소 — 알림은 core
   표면이 트랜잭션 뒤에 한 번 낸다, agent-proposals FR-17과 같은 모양): `create(issueId)` · `end(issueId, opts)` · `retry(issueId)` ·
   `list(workspaceId | null)`(`conversationsOf` 한 번 + `phaseOf`) · `changes(issueId)` · `worktreePathOf(issueId)`. 테스트(진짜 git +
   가짜 manager): spec FR-23의 여덟 걸음 각각 — `queued`는 행만 지운다 · `preparing`은 던진다 · 도는 턴이 있으면 던진다 ·
   **`retireAndWait`가 풀리기 전에는 git을 부르지 않는다**(가짜 manager의 프로미스를 쥐고 순서를 본다) · `dirty`면 쓰지 않고
   돌려준다 · `'commit'`은 브랜치에 커밋이 생긴다 · `'discard'`는 생기지 않는다 · 커밋이 실패하면(훅을 `exit 1`로 심는다) 아무것도
   치우지 않는다 · 닫으면 이슈가 `done`이고 `closedAt`이 찍힌다 · 거두면 상태가 그대로다 · 대화가 끝낸 대화가 된다 · worktree 행은
   남고 `removed_at`이 찍힌다 · 폴더가 손으로 지워져 있어도 닫힌다.
   **이 단계 끝에 0단계의 남은 실측 1을 돈다**(`core/delegations/realCli.test.ts`, 선택 실행).
10. **디스패처** (spec FR-24~31) — `core/delegations/room.ts`의 `hasRoom`, `order.ts`의 `pickNext`, `prompt.ts`의
    `delegationPrompt`, `dispatcher.ts`의 `createDispatcher`. `InternalRunOptions.fromDelegation`과 `retireAfterTurn`의 식
    (`core/execution.ts` 636 · 696). 테스트: 순수 함수 셋 + `dispatcher.test.ts`(가짜 `execution` · `queue` · 시계, 진짜 저장소,
    worktree 서비스는 가짜 — spec §7의 "단위 — 디스패처" 전부 + `kick`이 겹쳐 불려도 한 맡김을 두 번 꺼내지 않는다 + 준비 명령이
    도는 동안 다른 workspace의 것을 꺼낸다 + 준비 중인 수가 자리를 차지한다 + `stop()` 뒤에는 꺼내지 않고 떠 있는 준비 명령을
    동기로 끝낸다 + `ineligible`은 실패로 세지 않는다 + 사람이 켜면 다시 꺼낸다). 타이머는 `vi.useFakeTimers`로 둘만.
    `execution.test`: `fromDelegation` 턴은 `retireAfterTurn`이다.
11. **core 배선** (spec FR-21·22·30·32·33, NFR-2) — `core/index.ts`: 저장소 · 서비스 · 가드를 만드는 자리(asset 서비스의 TDZ 함정을
    피해 `settings` 아래), 스케줄러 **뒤**에 `requeuePreparing()` → `createDispatcher` → `start()`, `onRunUpdate`의 끝난 run 갈래에
    `dispatcher.onRunFinished(run)`, 큐의 `onChange`에 `dispatcher.kick()`(한 틱 미뤄 부른다 — `enqueue` 안에서 다시 들어가지 않게),
    `repos.remove`·`workspaces.remove`·`repos.update`(WSL로 바꾸기)의 가드, `repos.update`의 경로 변경 뒤 `repair`, `shutdown()` 맨
    앞의 `dispatcher.stop()`, 표면 `delegations`와 `settings.delegationModel`·`setDelegationModel`. `homeGuard`에 `setPolicy`를 더한다.
    `core/db/repositories/setting.ts`의 세 키. `core/index.test.ts`: spec §7의 "단위 — `core/index.test`" + 부팅이 `preparing`을
    되돌린다 + `shutdown` 뒤 꺼내지 않는다 + **맡긴 것이 없으면 부팅이 git을 한 번도 부르지 않는다**(위험 3) + 닫으면 알림 다섯
    (`delegation`·`issue`·`repo`·뿌리 `RUN_UPDATE`·인박스)이 나가고 `dirty`로 돌아온 닫기는 아무것도 알리지 않는다 + 살아 있는
    worktree의 repo · workspace 지우기가 던진다.
12. **홈 요약** (spec FR-41) — `HomeSummary.delegations`, `HomeTodo`의 `review`·`delegation-blocked`, `homeCount`, `HomeSources`의
    필수 `delegations()`. `core/home/summary.test.ts`: 수 다섯 · `notes` 넷의 조건 · **`run`으로 막힌 것은 할 일에 한 줄뿐이다**(기존
    `failed` 줄 — 두 줄이 되면 빨개진다) · 배지 수 = 할 일 줄 수.
13. **IPC** (spec FR-35) — `shared/channels.ts` · `shared/client.ts` · `electron/preload.ts` · `electron/ipc/delegations.ts`(한 줄씩) ·
    `electron/ipc/settings.ts`의 둘 · 등록. `openInEditor`는 `repos.openInEditor`와 같은 main 쪽 길에 경로만 core가 준다. 경계 grep 둘.
14. **화면의 순수 함수와 훅** — `renderer/delegationPhase.ts`(단계 이름 표), `renderer/delegations/strip.ts`(단계 · 변경 요약 ·
    `dirty` 응답 → 띠의 글과 단추 목록), `renderer/delegations/model.ts`(자동 모델 초안 ↔ 저장값, 모델이 비면 저장 못 함),
    `renderer/hooks/useDelegations.ts`(`workspaceId | null`, 바뀜 알림 `delegation` + 끝난 run), `useDelegationChanges(issueId, phase)`.
    각 테스트(spec §5의 표가 `strip.test`의 표다).
15. **화면** (spec FR-36~44) — `IconHandoff`(`icons.tsx`). `DelegationStrip.tsx`(state는 "누른 뒤 `dirty`가 돌아왔다" 하나),
    `IssueDetail`(맡기기 · 거두기 · 띠), `IssuePanel`의 줄 표식, `TriageCard`의 `정리하고 맡기기`, `InboxPanel`의 필수
    `delegations`와 App의 `useDelegations(null)`, `home/HomeDelegations.tsx`와 `HomeTodos`의 두 종류, `HomeActions.onOpenIssue`와
    App 배선, `FilePane`·`TerminalPane` 머리의 worktree 안내와 `TimelineBlocks`의 `코드 칸에서 열기` 숨김, 설정 세 절(초안은
    `SettingsPanel`). CSS는 토큰만(띠는 `.delegation-strip` 하나 — 상세와 인박스 카드가 같이 쓴다). 가짜 클라이언트에 `delegations`를
    세운다(0단계에서 센 파일들). 테스트: spec §7의 "단위 — 화면" + 띠의 단추가 도는 동안 잠긴다(`닫는 중…`) + 전체 허용으로 올릴 때만
    두 번 + 모델이 비면 `자동 모델 저장`이 잠긴다 + WSL repo에는 준비 명령 칸이 없다.
16. **e2e** (spec §7) — `fake-claude.mjs`의 `ONE_DESK_FAKE_WRITE=<상대 경로>`(세션 모드에서 지시를 받으면 cwd에 그 파일을 쓴다 —
    기본 시나리오와 `fixtures.test`는 그대로). `e2e/delegation.e2e.ts`: repo는 `<tmp>/od-e2e-…/<이름>`에 `git init` + 로컬 신원 +
    커밋 하나. spec §7의 일곱 시나리오. 준비 명령은 `node -e "…"`로(셸 문법 차이를 피한다), 자식 pid는 파일로 받는다. 이어서
    **`pnpm test:e2e` 전체** — 새 이름의 부분 일치를 여기서 잡는다.
17. **캡처와 문서** — 실제 앱 캡처(라이트 · 다크 × 1440×900 · 1100×760: 이슈 상세의 띠 여섯 단계, `dirty` 두 갈래, 인박스 카드, 홈의
    맡긴 일 줄과 할 일, 설정 세 절). 캡처를 보고 고친 것은 "구현하며 달라진 것"에 적는다. CLAUDE.md에 현재 상태 절 하나, 함정 절(아래
    "위험"에서 실제로 밟은 것), 문서 표. `docs/backlog.md`에 spec §6의 3·4·6·11.
18. **완료 증명** — `pnpm typecheck` · `pnpm lint` · `pnpm test` · `pnpm test:e2e` 전부, 경계 grep 둘, `core/git/run.ts` 밖에서
    git을 띄우는 자리가 없다는 grep, `shell: true`가 `core/worktrees/setup.ts` 하나라는 grep, 변이 표의 결과, 실제 DB를 복사해 연
    `0017` 한 번, 0단계의 남은 실측 1의 결과. 남은 실측 2는 사용자에게 넘기는 확인 항목으로 적는다.

## 바뀌는 파일

| 자리 | 파일 |
|---|---|
| 새 파일 | `shared/delegation.ts`(+test) · `core/git/run.ts`(+test) · `core/worktrees/{path,service,setup,decode}.ts`(+test) · `core/delegations/{eligibility,guard,service,room,order,prompt,dispatcher}.ts`(+test) · `core/delegations/realCli.test.ts` · `core/db/repositories/{delegation,worktree}.ts`(+test) · `drizzle/0017_*.sql` · `electron/ipc/delegations.ts` · `renderer/delegationPhase.ts` · `renderer/delegations/{strip,model}.ts`(+test) · `renderer/hooks/useDelegations.ts` · `renderer/components/DelegationStrip.tsx`(+test) · `renderer/components/home/HomeDelegations.tsx` · `e2e/delegation.e2e.ts` |
| 고치는 파일 | `core/db/schema.ts` · `shared/models.ts` · `shared/repoPath.ts`(+test) · `shared/channels.ts` · `shared/client.ts` · `core/db/repositories/{repo,setting}.ts`(+test) · `core/changes.ts` · `core/homeGuard.ts` · `core/files/{list,service}.ts`(+test) · `core/execution.ts`(+test) · `core/runner/session/pool.ts`(+test) · `core/runner/manager.ts` · `core/mcp/{tools,allTools}.ts`(+test) · `core/home/summary.ts`(+test) · `core/index.ts`(+test) · `core/runner/fixtures/fake-claude.mjs` · `electron/preload.ts` · `electron/ipc/{index,settings}.ts` · `renderer/components/{IssueDetail,IssuePanel,TriageCard,InboxPanel,SettingsPanel,TimelineBlocks,icons}.tsx` · `renderer/components/settings/RepoTab.tsx` · `renderer/components/code/{FilePane,TerminalPane}.tsx` · `renderer/components/home/{HomePanel,HomeTodos}.tsx` · `renderer/hooks/useHome.ts` · `renderer/App.tsx`(+test) · `renderer/index.css` · `Repo`를 손으로 만드는 테스트 40개 · 가짜 클라이언트가 있는 테스트들 · `CLAUDE.md` · `docs/backlog.md` |
| 건드리지 않는 것 | `core/runner/queue.ts` · 어댑터 · 권한(`permission.ts`) · `core/schedules/**` · `shared/inbox.ts`(`INBOX_RULES`) · `renderer/cwdRule.ts` · `RunPanel` · `Dock` · MCP `tools/list` 스냅샷 |

## 변이 (되돌려 빨개지는지 볼 것)

| # | 망가뜨릴 줄 | 빨개져야 할 테스트 |
|---|---|---|
| 1 | `repoOfCwd`가 `worktreePaths`를 보지 않음 | repoPath "worktree 경로 → 그 repo", e2e 5 |
| 2 | `execution`의 `cwdRepoOf`를 정확 일치로 되돌림 | execution "worktree cwd의 턴이 그 repo의 실행 환경으로 뜬다" |
| 3 | `resolveMentions`가 `repo.path`에서 읽음 | files service "worktree의 내용이 실린다" |
| 4 | `ensure`가 등록만 남은 경로를 지우지 않음 | worktree service "폴더를 지운 뒤 다시 만든다" |
| 5 | `changes`가 임시 색인 없이 `git add -N`을 함 | worktree service "색인을 건드리지 않는다" |
| 6 | `changes`가 `add -N` 없이 셈 | worktree service "새 파일까지 센다" |
| 7 | `end`가 `retireAndWait`를 기다리지 않고 지움 | delegation service "풀리기 전에는 git을 부르지 않는다" |
| 8 | `end`가 `dirty`인데도 지움 | delegation service "`dirty`면 쓰지 않고 돌려준다", DelegationStrip "두 갈래" |
| 9 | 가드에서 `done` 거부를 뺌 | guard · tools "`update_issue`의 `done`이 도구 오류다" |
| 10 | 가드를 IPC 표면에만 씌움(MCP `deps`에 맨 저장소) | tools · index의 가드 테스트 |
| 11 | `end`가 감싼 이슈 저장소로 `done`을 씀 | index "닫기의 이슈 알림은 한 번이다"(감싼 것이면 트랜잭션 안에서 한 번 더 알린다. 맡김을 먼저 지우므로 가드에는 막히지 않았다 — 처음 적은 테스트로는 살아남았다) |
| 12 | `hasRoom`의 2를 1로 | room "꺼낸 뒤에도 하나가 빈다" |
| 13 | `hasRoom`이 준비 중인 수를 빼지 않음 | dispatcher "준비 중인 수가 자리를 차지한다" |
| 14 | `pickNext`에서 workspace 돌아가기를 뺌 | order "도는 것이 적은 workspace 먼저" |
| 15 | 디스패처가 `started`를 다시 꺼냄 | dispatcher "한 맡김은 한 번" |
| 16 | `markJudged`의 `IS NULL` 조건 삭제 | dispatcher "한 맡김은 한 번만 센다" |
| 17 | `start`가 돌아온 뒤의 다시 보기 삭제 | dispatcher "start가 돌아오기 전에 끝난 run도 센다" |
| 18 | 자동 모델이 없을 때 workspace 기본값으로 꺼냄 | dispatcher "자동 모델이 없으면 0건" |
| 19 | `fromDelegation`이 `retireAfterTurn`에 안 들어감 | execution "`fromDelegation` 턴은 끝나면 내린다" |
| 20 | 디스패처를 `reapStale()` 앞에서 시작 / `requeuePreparing` 삭제 | index "부팅이 `preparing`을 되돌린다" |
| 21 | `shutdown()`의 `dispatcher.stop()` 삭제 / 준비 명령을 비동기로 끝냄 | index "shutdown 뒤 꺼내지 않는다" / dispatcher "돌아온 순간 자식이 죽어 있다"(Windows) |
| 22 | `repos.remove`의 가드 삭제 | index "살아 있는 worktree의 repo 지우기가 던진다" |
| 23 | MCP `deps`에 `delegations` 추가 / `list_repos`가 행을 그대로 냄 | index의 소스 읽기 검사 / tools "키는 여덟뿐이다" |
| 24 | `setPolicy`가 디스패처의 컬럼까지 씀 | delegation 저장소 "서로의 컬럼을 덮지 않는다" |
| 25 | 홈 요약이 `run`으로 막힌 맡김도 `delegation-blocked`로 냄 | summary "한 줄뿐이다" |
| 26 | App의 `InboxPanel delegations` 한 줄 / `HomeActions.onOpenIssue` 한 줄 | App "인박스 카드에 띠가 선다" / "확인하기가 그 이슈를 연다" |
| 27 | 설정의 전체 허용 확인이 늘 참 / 늘 거짓 | SettingsPanel "이미 전체 허용이면 묻지 않는다" / "올릴 때 두 번" |
| 28 | `runSetup`의 줄 단위 디코딩을 UTF-8 한 번으로 | decode "CP949 줄" |

## 위험

1. **`Repo`의 필수 필드 둘이 테스트 40개를 건드린다.** 손으로 고치지 않는다 — `sortOrder:`가 든 객체 리터럴에 두 필드를 넣는 일회용
   스크립트를 돌리고 `pnpm typecheck`가 남은 자리를 짚게 한다. 스크립트는 커밋하지 않는다. Python으로 쓰지 않는다(이 장비에서 LF가
   CRLF로 바뀐다).
2. **`queue.onChange → kick → start → enqueue → onChange`의 고리.** `kick`은 다시 들어가지 않고(도는 중에 불리면 끝난 뒤 한 번 더),
   큐의 신호는 한 틱 미뤄 받는다. `dispatcher.test`가 "겹쳐 불려도 한 번"으로 지킨다.
3. **맡긴 것이 없는 장비에서 드는 값은 0이어야 한다.** 부팅 · 30초 타이머 · 큐 신호마다 `kick`이 돌지만 후보가 없으면 DB 한 번
   읽고 끝난다. git도 프로세스도 띄우지 않는다. core 테스트 대부분이 `shutdown`을 부르지 않으므로 타이머는 `unref`다.
4. **메인 프로세스를 막지 않는다.** git과 준비 명령은 전부 비동기 `spawn`이다(`execFileSync` 함정 — MCP 서버가 같은 프로세스다).
   동기는 `shutdown()`의 트리 종료 하나뿐이다.
5. **닫기의 IPC가 길게 열린다** — 프로세스 내리기(많아야 15초) + 커밋의 훅 + 큰 폴더 삭제. 렌더러는 그동안 단추를 잠그고
   `닫는 중…`을 보인다. 창을 닫으면 core의 흐름은 끝까지 간다(트랜잭션 앞에서 끊기면 맡김이 남고 다시 누르면 된다 — `end`의 각
   걸음이 멱등이다).
6. **테스트가 남의 폴더에 worktree를 만든다.** repo를 임시 폴더 바로 아래에 두면 `.one-desk-worktrees`가 OS 임시 폴더의 뿌리에
   생겨 테스트끼리 섞이고 남는다. 단위 · e2e 모두 repo를 한 겹 안쪽에 둔다. Windows에서는 연 것을 닫아야 지워진다(EBUSY).
7. **CI의 git.** 러너에는 `user.name`이 없어 커밋이 실패한다 — 테스트 repo에 로컬 신원을 준다. Windows 러너의 `core.autocrlf`는
   `changes`의 줄 수에 영향이 없게 테스트 파일을 한 줄짜리로 쓴다.
8. **posix의 준비 명령 트리 종료는 이 장비에서 재지 못했다.** `detached` + 그룹 신호는 Linux CI의 `setup.test`가 본다. macOS는
   CI에 없다.
9. **콘솔 코드 페이지를 못 읽는 장비.** `chcp`가 실패하면 UTF-8로만 읽는다 — 글자가 깨질 뿐 판정(종료 코드)은 맞다.
10. **이슈 저장소를 한 겹 더 감싼다.** `lockHomeCreate` · `announcingAssignedConversations` · `notifyingIssues` 위에 가드가 선다.
    맨 저장소가 필요한 자리(닫기 · 제안 받기)가 감싼 것을 받거나 그 반대가 되면 조용히 틀린다 — 변이 10·11이 양쪽을 지킨다.
11. **부팅 직후의 디스패처와 창.** 정기 실행과 같다 — 화면은 마운트할 때 목록을 읽으므로 잃는 것이 없다.
12. **e2e가 진짜 git을 부른다.** git이 PATH에 없는 장비에서는 `delegation.e2e`가 실패한다(건너뛰지 않는다 — 조용히 초록이면
    아무것도 지키지 못한다).

## 구현하며 달라진 것

spec의 결정을 뒤집은 것은 없다. 아래는 구현하며 좁히거나 더한 것이다.

**데이터와 core**

1. **맡길 수 있는가는 `checkEligible`이다** — spec이 부른 이름(`ineligibleReason`)과 달리 `{ ok: true, repo } | { ok: false, reason }`를 돌려준다.
   부르는 쪽이 그 repo를 곧바로 쓴다. 까닭이 하나 늘었다: `태그한 repo를 찾을 수 없습니다`(태그한 repo가 그 사이 지워졌다).
2. **worktree 행은 경로가 유일하다** — `open`은 같은 경로의 지난 행(치운 것)을 되살린다. 닫은 이슈를 다시 맡기면 같은 폴더 · 같은 브랜치다.
3. **`ensure`는 빈 채 남은 폴더를 우리 것으로 본다** — 잠긴 채 지우다 남은 껍데기(FR-19)다. 내용이 있으면 던진다.
4. **가드가 넓어졌다** — 시작한 맡김뿐 아니라 준비 중이거나 worktree가 살아 있는 맡김의 이슈도 완료 · 삭제를 막는다(`먼저 맡김을
   거두세요`). 치울 것이 없는 맡김(기다림 · worktree 없는 막힘)만 이슈와 같이 지운다.
5. **`setPolicy`는 꺼졌다 켜질 때만 연속 실패 수를 지운다** — 권한만 고칠 때 지우면 세 번째 실패가 영영 오지 않는다.
6. **`end`가 두 번 본다** — `retireAndWait` 앞뒤로 도는 턴을 본다(기다리는 사이 사람이 턴을 보낼 수 있다). 같은 이슈의 닫기가 겹치면
   둘째는 `이미 닫는 중입니다`다.
7. **`DelegationView.idle`이 늘었다** — 기다리는 맡김이 꺼내지지 않는 까닭(`app` | `workspace` 범위와 글)을 core가 정한다. spec은 홈
   요약이 까닭을 만든다고 했지만, 띠와 홈이 같은 글을 보여야 해서 한 자리로 올렸다. 홈의 `notes`는 그것에서 뽑는다. `HomeDelegations`에
   `needsAnswer`도 늘었다.
8. **살아 있는 worktree의 가드는 준비 중인 맡김도 본다** — workspace · repo 지우기와 WSL로 바꾸기가 `맡긴 이슈를 준비하는 중입니다`로
   막힌다(행이 생기기 직전의 틈).
9. **맡김의 바뀜 알림은 그 대화의 모든 run 갱신에 난다** — 단계가 턴에서 파생되므로 패널 창의 상세가 이것으로만 따라간다.
10. **디스패처의 `drain`은 동기이고 준비는 전부 떼어 낸다** — 꺼냈다고 쓰는 것까지가 한 틱이라 겹쳐 불려도 같은 맡김을 두 번 집지
    않는다. 확인 간격은 정기 실행의 `scheduleTickMs`를 같이 쓴다(옵션을 늘리지 않았다).
11. **`resolveMentions`는 `{ repo, root }`를 받는다** — 목록과 내용은 `root`(그 턴의 작업 디렉토리)에서, 실행 환경은 `repo`에서 온다.
    `retireSessionsAt`은 `retireSessionsOf(repo)`가 되어 그 repo의 worktree에서 노는 프로세스까지 내린다.
12. **`collectContext`의 repo 순서는 저장소의 순서다** — 그 턴의 repo를 `repoOfCwd`로 찾게 되면서 순서가 정해졌다.

**화면**

13. **상세가 앱이 쓴 값을 받아들인다** (`adoptAppWrite`) — spec §6의 8은 "열어 둔 상세는 다음 저장에서 충돌 배너를 받는다"였다. 제 손으로
    맡긴 일이 유령 충돌로 돌아오는 것이라, 치고 있는 글이 없을 때만 목록을 다시 읽어 맞춘다. 치는 중이면 예전대로 배너다. 거부된 상태
    쓰기는 칸을 되돌린다.
14. **대화로 가는 단추는 `맡긴 대화 보기`다** — spec의 `대화 열기`는 이슈 상세의 `대화 열기`(`IssueConversationButtons`)와 한 화면에 서서
    이름이 겹친다. 인박스 카드의 띠에는 그 단추가 없다(카드의 `대화 열기`가 같은 일을 한다).
15. **되묻기에 `그만두기`가 있다** — 커밋도 버리기도 고르지 않고 접는다. 되묻는 동안 `확인하고 닫기`는 사라지고 `맡김 거두기`는 잠긴다.
    거두기의 되묻기는 `커밋하고 거두기` · `변경 버리고 거두기`다.
16. **닫는 동안은 단추 이름을 바꾸지 않고 `worktree를 정리하는 중…`(`role="status"`)을 보인다** — plan은 `닫는 중…`이었다. 닫기와 거두기가
    같은 글을 쓰고, 이름이 바뀌지 않아 포커스와 셀렉터가 남는다.
17. **worktree 안내는 코드 칸 상자의 맨 위 한 줄이다** — plan은 `FilePane` · `TerminalPane` 머리였다. 도크가 한 번 그려 세 종류(파일 ·
    터미널 · 그림)가 같이 쓴다. 그 대화에서는 `코드 칸에서 열기`를 숨긴다 — 도크가 opener를 내리지 않는다(`TimelineBlocks`는 그대로다).
18. **자동 모델을 비우고 저장하면 지운다** — plan은 "모델이 비면 저장이 잠긴다"였다. 자동으로 도는 것을 통째로 멈추는 스위치가 그것뿐이라
    남겼고, 저장 전에 "더는 자동으로 돌지 않습니다"를 말한다. 정한 적 없이 비어 있으면 저장은 잠긴다.
19. **준비 명령은 repo의 `저장` 하나에 실린다** — repo 저장은 이제 다섯(이름 · 경로 · 설명 · 실행 환경 · 준비 명령)을 전부 보낸다. WSL repo와
    WSL로 고치는 중인 repo에는 칸이 없다.
20. **App은 인박스가 열려 있을 때만 모든 workspace의 맡김을 읽는다** — `useDelegations(null, view === 'inbox')`.
21. `renderer/delegations/{strip,model}.ts`는 만들지 않았다 — 띠의 글 규칙은 `renderer/delegationPhase.ts`에, 닫기 흐름은
    `useDelegationEnd`에, 설정 초안은 `useDelegationSettings`에 있다.

**e2e를 쓰며 찾은 것**

22. **workspace를 다시 고르면 사이드바의 repo 거름이 풀린다** — 설정에 다녀온 뒤 만든 이슈에 repo 태그가 없어 `repo 태그가 정확히
    하나여야 합니다 (지금 0개)`로 막혔다. 앱은 까닭을 제대로 말했고 e2e가 repo를 다시 고른다.
23. **홈의 `맡긴 일` 줄은 준비 단계가 끝나야 보인다** — 첫 대화를 하기 전에 맡기면 홈은 준비 단계다(backlog §5). e2e는 자동 모델을 비운
    뒤의 까닭을 실행 뒤에 본다.
24. e2e는 세 `it`이다 — spec §7의 일곱 시나리오를 묶었다(1·2 / 3·4·5 / 6·7). 앱을 띄우는 값이 커서다.

**하지 않은 것**

- `core/delegations/realCli.test.ts`(진짜 CLI를 내린 직후의 `git worktree remove`) — 가짜 CLI로 core와 e2e 두 층에서 Windows를 통과했다.
  진짜 CLI는 backlog §5에 남겼다.
- 변이 23의 뒷절(`list_repos`의 키) · 24 · 28은 돌리지 않았다 — 해당 테스트는 있다.

## 완료 증명

2026-12-23, Windows 11 · Node 22.23.2 · pnpm 10.18.1 · git 2.55.0. 브랜치 `feat/delegated-issues`(`main` 20e4768에서 갈랐다), 커밋 전의 작업 트리.

**기준선(`main` 20e4768).** typecheck 0 · lint 0 · `pnpm test` 229 파일 / 4104 테스트 · `pnpm test:e2e` 1 실패 | 108 통과 | 4 건너뜀. 그 실패
하나(`e2e/asset.e2e.ts`의 "도크를 높이 끌어 패널이 짧아져도 asset 본문이 패널 밖으로 나가지 않는다")는 이 작업 전부터 있었다.

**명령과 실제 출력.**

```
$ pnpm typecheck        → exit 0  (tsc --build --force)
$ pnpm lint             → exit 0  (eslint .)
$ pnpm test             → exit 0
   Test Files  246 passed | 6 skipped (252)
        Tests  4462 passed | 65 skipped (4527)
$ pnpm test:e2e         → exit 0
   Test Files  46 passed | 3 skipped (49)
        Tests  112 passed | 4 skipped (116)
```

**경계.**

```
$ grep -rn "from 'electron'" core/                          → 출력 없음
$ grep -rn "window.oneDesk" renderer/ | grep -v main.tsx    → 출력 없음
$ grep -rnE "spawn\w*\(\s*['\"]git['\"]|execFile\w*\(\s*['\"]git['\"]" core/ (테스트 · core/git/run.ts 제외)  → 출력 없음
$ grep -rn "shell: true" core/ (테스트 제외)
   core/worktrees/decode.ts:82   — chcp, 고정된 글자
   core/worktrees/setup.ts:126   — 준비 명령(사람이 repo 탭에 적은 한 줄)
$ grep -nE "delegation|worktree" core/mcp/{tools,allTools,host}.ts
   core/mcp/tools.ts:118 — list_repos가 필드를 나열하는 까닭을 적은 주석 한 줄뿐 (deps에 없다)
$ grep -rnw "ask" core/delegations core/worktrees (테스트 제외)  → 출력 없음
```

18단계가 적은 "`shell: true`가 `setup.ts` 하나"는 틀렸다 — `decode.ts`가 콘솔 코드 페이지를 묻는 `chcp`도 셸로 띄운다. 사용자 값이 셸에
닿는 자리는 `setup.ts` 하나다(CLAUDE.md 함정 절이 그렇게 적는다).

**변이.** 한 줄을 망가뜨리고 그 테스트 파일을 통째로 돌린 뒤 되돌렸다.

| 묶음 | 돌린 수 | 처음 결과 | 고친 뒤 |
|---|---|---|---|
| core (표의 1~22 · 25 · 29 · 30, 8b · 15b 포함) | 27 | 25 잡힘, 2 살아남음(7 · 11) | 27 잡힘 |
| renderer (띠 · 상세 · 패널 · 인박스 · 홈 · 설정 · App 배선 · 코드 칸 대상) | 38 | 36 잡힘, 2 살아남음 | 38 잡힘 |
| renderer — 캡처를 보고 고친 둘(인박스의 `관련 이슈 닫기` 거름 · 닫는 동안의 안내) | 2 | 2 잡힘 | — |

살아남은 넷과 고친 것:

- **7 `end`가 `retireAndWait`를 기다리지 않는다** — 표가 가리킨 테스트가 없었다. delegation service "프로세스가 풀리기 전에는 git을 부르지
  않는다"를 더했다(풀리지 않는 `retireAndWait`를 물려 git 호출이 0번인지, 풀린 뒤 `changes → commit → remove` 순서인지).
- **11 닫기가 가드 씌운 이슈 저장소로 `done`을 쓴다** — 맡김을 먼저 지우므로 가드에는 막히지 않는다. 드러나는 차이는 이슈 알림이 두 번
  나는 것이라 index의 닫기 테스트에 "이슈 알림은 한 번"을 더했다.
- **IssueDetail: 본문을 저장하지 않고 맡긴다** — 저장을 미뤄 두고 그 사이 `delegations.create`가 불리지 않는지 보게 고쳤다.
- **target: 마지막 턴의 cwd로 본다** — 테스트 데이터가 오래된 순이라 뿌리와 마지막이 같은 자리였다. 최신 먼저로 넣고 `conv.last`를 확인한다.

돌리지 않은 것: 23의 뒷절 · 24 · 28(해당 테스트는 있다), 26 · 27은 renderer 묶음에 들어 있다.

**실제 DB.** 이 장비의 앱 DB(`%APPDATA%/one-desk/one-desk.db`)를 복사해 복사본에만 마이그레이션을 돌렸다(원본은 읽기만).

```
{"migrationsBefore":16,"migrationsAfter":18,"rowsUnchanged":true,"setupCommand":true,"setupCommandNonNull":0,
 "delegation":0,"worktree":0,"policy":0,"foreignKeyViolations":0,"integrity":"ok"}
```

`0016`(인박스 요약)과 `0017`이 같이 돌았고 기존 행의 수는 그대로다.

**e2e.** `e2e/delegation.e2e.ts` 세 시나리오 — 진짜 git 저장소에서 맡기기 → worktree에서 한 턴 → 확인하고 닫기(브랜치와 커밋이 남고 폴더가
사라진다), 커밋 안 한 변경의 되묻기 두 갈래, 자동 모델이 없을 때 기다림.

**캡처.** 실제 앱을 라이트 · 다크로 찍어 눈으로 봤다(1440×900, 좁은 것은 1100×760) — 맡기기 전의 상세, 기다림, 목록의 `맡김` 표식, 막힘과
자세히, 확인 대기, `dirty` 되묻기, 인박스 카드의 띠, 홈의 `맡긴 일`, 설정의 자동 모델 · workspace 정책(전체 허용 경고) · repo의 준비 명령.
캡처를 보고 고친 것은 위 "구현하며 달라진 것"에 있다.

**0단계의 남은 실측.**

1. **진짜 claude · opencode를 내린 직후의 `git worktree remove` — 재지 않았다.** 가짜 CLI로는 core(`service.test` · `index.test`)와
   e2e 두 층에서 Windows를 통과했다. 진짜 CLI가 띄운 손자가 폴더를 더 쥐는 경우는 `docs/backlog.md` §5에 남겼다. 그 경우에도 닫기는
   실패로 치지 않고 남은 빈 폴더의 경로를 돌려준다(`leftover`).
2. **사내 무료 모델이 동시에 둘을 받는가 — 이 장비에는 그 모델이 없다.** 사용자의 장비에서 맡긴 이슈 둘을 동시에 돌려 확인할 항목이다.
   못 받으면 "자동 턴은 한 번에 하나"라는 상한을 더한다(0단계의 2).
