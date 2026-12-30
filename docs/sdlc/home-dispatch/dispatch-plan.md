# Plan: 홈은 입력칸 하나다 (첫째)

- 출처: `dispatch-spec.md`, 그리고 `review-spec.md`의 FR-1~3 (이 사이클에서 먼저 만든다)
- 상태: 구현 완료 (2026-12-30, 승인: 사용자 "0단계부터 끝까지 / 0~14단계를 순서대로 구현합니다"). 결과는 §9다.
- 작성일: 2026-12-30

## 0. 코드를 읽고 정한 것

spec을 쓸 때 몰랐거나 말하지 않은 것이다. 코드를 읽어 찾았고 아직 재현하지 않았다 — 그 단계의 첫 빨간 테스트가 재현이다.

**놓치면 조용히 틀리는 것**

1. **잰 지시와 앱이 보낼 지시가 다르다.** 실측은 `안내 → repo 목록 → 할 일` 순서였고 `[NEEDS_ANSWER]` 안내가 없었다. 앱은 `맥락 → 할 일 → 안내들` 순서이고 그 안내가 늘 붙는다. 앱의 순서를
   지키고 **3단계 끝에서 앱이 실제로 조립한 글로 다시 잰다.** 나빠지면 안내의 순서만 바꾼다.
2. **설정의 연동 테스트는 워크스페이스를 고르지 않으면 홈 대화로 돈다**(`IntegrationTestTab` → `runs.start`). 그대로 두면 "OK만 답하라"는 시험 지시에도 repo 목록과 제안 안내가 붙는다. 연동 테스트의 턴에는 둘 다 붙이지 않는다.
3. **제안은 턴이 끝나기 전에 온다**(첫 제안 2.7초, 끝 3.9초). 사람이 그 사이에 `맡기기`를 누를 수 있다. 누른 순간에만 "확인한 것"으로 치면 두 가지가 깨진다: 도는 중에 찍은 확인 표시가 되물음까지 가리고,
   안 찍으면 턴이 끝난 뒤 인박스에 남는다. 그래서 판정을 함수 하나(`settleHomeConversation`)로 두고 **받을 때 · 그만둘 때 · 그 대화의 턴이 끝날 때** 셋이 부른다. 기다리는 제안이 없고, 도는 턴이 없고,
   대표 턴이 `완료`일 때만 찍는다.
4. **끝줄을 hover에만 보이면 `다시 보내기`와 `답하기`가 같이 숨는다.** 둘은 끝줄 안에 있다. 숨기는 것은 `완료이고 답변 필요가 아닌` 턴의 끝줄뿐이다.
5. **대화록의 바닥 따라가기는 제안을 모른다.** 내용 버전이 턴의 상태와 이벤트로만 만들어진다. 제안 수를 버전에 더하지 않으면 긴 대화에서 새 제안 줄이 화면 아래에 숨는다.
6. **받은 뒤의 줄을 다시 그릴 재료가 없다.** `proposals.pending`은 기다리는 것만 준다. 받을 때 payload에 결과(`issueId` · 맡겼는가)를 적고, 대화 하나의 제안을 상태와 함께 읽는 통로를 더한다. 마이그레이션은
   여전히 없다.
7. **배지는 맡김이 바뀔 때 다시 세지 않는다.** `emitInbox`는 run이 바뀔 때만 나간다. 시작 전에 막힌 맡김에는 run이 없다. `delegation` 바뀜 알림이 나가는 한 자리에서 `emitInbox`를 같이 부른다.
8. **앱을 켤 때마다 준비 화면이 잠깐 서게 된다.** 지금은 CLI 판정이 끝나기 전(`pending`)도 "준비 안 됨"이라 1~2초 동안 `시작하기`가 보인다. 입력칸이 첫 화면이면 이것은 결함이다. `none`일 때만 준비 화면을 세운다.
9. **제안의 payload는 한 겹 싸서 저장한다**(`{ task: … }`). 지금의 읽기는 `kind`를 보지 않고 모양만 본다. 평평하게 저장하면 제목과 본문이 있어 `이 대화를 이슈로 만들까요?`로 읽힌다(같은 스키마로 확인했다).
   새 코드는 `kind`로 가르고, 옛 버전으로 되돌렸을 때는 모양이 맞지 않아 그 줄이 빠진다. 평평하면 옛 버전에서 숨은 홈 workspace에 이슈가 생길 수 있다.

**spec이 말하지 않아 여기서 정한 것** (§7에서 뒤집을 수 있다)

10. **이미 있는 이슈를 맡길 때 repo.** 이슈에 repo 태그가 하나면 그것이고 바꿀 수 없다. 태그가 없으면 고른 repo를 붙이고, 본문이 비었으면 제안의 본문을 넣는다. **빈 칸만 채우고 사람이 적은 것은 덮지 않는다.**
   태그가 둘 이상이면 맡길 수 없다고 말하고 `새 이슈로 만들기`를 권한다.
11. **맡길 수 없는 repo의 판정은 둘로 나눈다.** WSL과 드라이브 뿌리는 값만 보면 알아 목록에 바로 싣는다. git이 아닌 것과 커밋이 없는 것은 프로세스를 띄워야 알므로 **그 줄이 고른 repo에 대해서만** 묻는다. 목록 전체에
    물으면 repo 서른 개에 git을 예순 번 띄운다.
12. **최근에 맡긴 repo는 `worktree` 표에서 읽는다.** 맡김 행은 닫으면 지워지지만 worktree 행은 남는다. 새 기록을 만들지 않는다.
13. **긴 한 줄.** 제목은 200자까지다. 미리 골라 보낸 글의 첫 줄이 그보다 길면 앞 200자를 제목으로 하고 글 전체를 본문에 넣는다. 거절하면 사람이 줄바꿈을 넣어야 한다.
14. **홈 대화 칸에는 `/` 커맨드와 `@` 파일이 없다.** 작업 디렉토리가 빈 폴더라 `@`는 지금도 아무것도 찾지 못한다. `/`는 글로벌 커맨드에 쓸 수 있었는데 없어진다. ↑로 이전 지시 불러오기는 남긴다.
15. **인박스에서 확인 대기는 제 이름으로 선다.** 배지에 세면서 상태별 보기의 맨 아래 `완료·미확인`에 있으면 찾을 수 없다. `답변 필요 → 맡김 막힘 → 확인 대기 → 실패 → …` 순서다. `INBOX_RULES`는 건드리지 않는다.
16. **OpenCode로 정해도 이어 가는 대화의 agent는 바꾸지 않는다.** 세션을 만든 CLI로만 이을 수 있다. 설정의 agent가 그 대화의 것과 같으면 설정의 모델로, 다르면 그 대화의 마지막 모델로 보낸다.

## 1. 모양

```ts
// shared/models.ts
export interface TaskPayload {
  title: string; body: string
  candidates: { repoId: string; reason: string }[]      // 1~3
  confident: boolean
  existingIssueId: string | null
  result: { issueId: string; delegated: boolean } | null // 받을 때 core가 적는다 (§0의 6)
}
export interface TaskProposal extends ProposalBase {
  kind: 'task'; payload: TaskPayload
  existingIssue: { id: string; title: string; workspaceId: string; repoIds: string[]; status: IssueStatus } | null
}
export type Proposal = IssueProposal | TaskProposal

/** 맡길 수 있는 곳 전부 — 줄의 `회사 · api ▾`와 입력칸의 고르기가 같은 것을 본다 */
export interface DispatchTargets { hasModel: boolean; repos: DispatchTarget[] }
export interface DispatchTarget {
  repoId: string; name: string; workspaceId: string; workspaceName: string
  auto: 'on' | 'off' | 'stopped'        // stopped = 연속 실패로 저절로 꺼짐
  reason: string | null                  // 값만 봐도 아는 까닭 (WSL · 드라이브 뿌리)
  lastDelegatedAt: number | null
}
export interface HandInput {
  title: string; body: string; repoId: string
  existingIssueId: string | null         // 있으면 새 이슈를 만들지 않는다
  delegate: boolean                      // false = `이슈로만 만들기`
  enableWorkspace: boolean               // `켜고 맡기기`
}

/** 시작 전에 막힌 맡김 — run이 없어 인박스 목록과 따로 온다 */
export interface InboxBlocked { issueId: string; workspaceId: string; repoId: string | null; title: string; reason: string; at: number }
```

```ts
// core/tasks/hand.ts — 제안을 받는 길과 미리 골라 보내는 길이 이 함수 하나다 (FR-19 · 20)
hand(input: HandInput, proposalId: string | null): Promise<{ issue: Issue; delegation: DelegationView | null }>
//  맡길 수 있는가(await, 아무것도 쓰지 않는다) → 한 트랜잭션(제안이 아직 기다리는가 → 이슈 → 자동 실행 켜기 → 맡김 → 제안 accepted + result)
//  → 알림 한 번 → 디스패처 깨우기. 저장소는 감싸지 않은 것이다 (agent-proposals FR-18)

// renderer/home/taskRows.ts — 순수 함수만 (NFR-1)
export type TaskRow = { proposal: TaskProposal; pick: string | null; asNew: boolean; note: string | null; counts: boolean; enables: boolean; locked: boolean }
export function taskRow(p: TaskProposal, edit: RowEdit, targets: DispatchTargets, delegated: ReadonlyMap<string, DelegationView>, repoReason: string | null): TaskRow
export function handLabel(rows: readonly TaskRow[]): { label: string; disabled: boolean }   // 맡기기 · 3개 맡기기 · 켜고 맡기기 · 켜고 3개 맡기기
export function hidesAnswer(answer: string | null, proposals: number): boolean              // 정확히 `제안했습니다.`일 때만
export function pickRows(targets: DispatchTargets, query: string): DispatchTarget[]          // 빈 찾기면 최근 다섯

// Transcript — 턴 아래에 끼우는 것. 필수이고 workspace의 대화는 null을 넘긴다 (NFR-2)
extras: { below(run: Run): ReactNode; hidesAnswer(run: Run): boolean; version: string; quietFoot: boolean } | null
```

IPC: `proposals.tasks(rootRunId)` · `proposals.acceptTask(id, input)` · `delegations.handNew(input)` · `delegations.targets()` · `delegations.repoReason(repoId)` · `runs.inboxBlocked()` · `settings.homeModel/setHomeModel` ·
`home.setup()` · `home.running()`. 없어지는 것: `home.summary` · `home.count`. 렌더러가 넘기는 것은 id와 글뿐이다 — 경로도 권한도 넘기지 못한다.

**화면의 부품**

- 홈은 도크가 아니다. `Dock`에서 대화 고르기(고른 대화 · 새 대화 · 이름 바꾸기 · 끝내기 · 찾기 · 자동 확인 · 목록)를 훅 `useConversationDesk`로 떼고, 홈의 `HomeScreen`과 `Dock`이 같이 쓴다. `Dock`은 workspace의
  대화만 그리게 되어 `variant` 갈래가 없어진다.
- `HomeScreen` = (첫 화면이면) 가운데 `HomeComposer` + `확인할 일` / (대화면) `Transcript` + 바닥의 같은 `HomeComposer`. 입력부는 `RunPanel`을 늘리지 않고 새로 쓴다: 알약 · 맥락 칩 · 피커 · 작업 디렉토리가
  전부 필요 없다. 대신 `RunPanel`에서 `homeCwd` 갈래를 지운다. 초안을 다루는 부분만 훅 `useDraftPrompt`로 떼어 둘이 같이 쓴다.
- App은 홈의 일회성 지시를 `homeRequest: { kind: 'new' } | { kind: 'open'; conversationId; reply: boolean } | null` 하나로 쥔다. workspace 도크의 `focusConversationId`와 나누지 않는다 — 나누면 홈이 준비 화면인 동안
  남은 지시가 workspace 도크로 샌다.

## 2. 순서

각 단계는 테스트를 먼저 쓰고 빨간 것을 본 뒤 구현한다. **1~8단계는 화면이 그대로인 채** 초록으로 끝나고 9단계에서 한 번에 갈아 끼운다. 단계가 끝날 때마다 typecheck · lint와 관련 단위 테스트를 돌리고, 5 · 8 · 11단계
끝에서 전체를 돌린다.

0. **기준선** — `pnpm typecheck` · `lint` · `test` · `test:e2e`의 수를 적는다. `pnpm dev`가 떠 있지 않은지 먼저 본다. 지금 홈 · 인박스 · 리포트를 밝은 · 어두운 화면으로 찍는다.

**core**

1. **인박스가 맡김을 안다** (review-spec FR-1~3, dispatch FR-7 · §0의 7 · 15)
   - `runs.inbox(extraRoots)`에 확인 대기인 대화를 더한다. core의 `inboxList()` · `inboxCountsAll()` 두 함수로 모으고 IPC와 알림이 그것만 쓴다. 배지 = run의 배지 + 확인 대기 + 시작 전에 막힌 것. 확인 대기의 대표 턴은
     배지에 세지 않는 카테고리뿐이라 두 번 세지 않는다 — 모든 상태를 훑는 테스트로 고정한다.
   - `inbox.blocked()`와 `delegation` 알림 → `emitInbox`.
   - 렌더러: `inboxView`의 정렬 · 묶기가 `InboxEntry`(대화 | 막힘)를 받는다. 카드: 확인 대기면 `확인함` · `보관`이 없고 이름이 `확인 대기`다. 막힘 줄은 제목 · 까닭 · `이슈 열기`뿐이다. **이 단계의 인박스는 사용자에게 보이는
     변화다**(홈은 아직 그대로).
2. **제안 도구** (FR-14 · 15, §0의 9) — payload 스키마 · `kind: 'task'`의 읽기(지워진 후보는 뺀다) · `createTaskProposal`(열까지) · `tasksOf(rootRunId)`. `buildAllServer(deps, ctx)`에 `propose_task`. `host.ts`가 도는 턴의 id를 넘긴다.
   workspace 범위의 스냅샷은 바뀌지 않아야 한다. `bannerOf`는 종류로 좁힌다.
3. **지시에 싣는 것** (FR-10 · 11 · 13, §0의 1 · 2) — `esc`를 `core/context/escape.ts`로 떼고 `core/context/roster.ts`(순수: 자르기 · 이스케이프, id를 같이 싣는다), `core/home/readme.ts`(읽기 8KB · 300자 · 없으면 없는
   대로), `PROPOSE_TASK_GUIDE`. `AssembleInput`의 `proposeTask` · `roster`는 필수다. FR-12의 `repoName`도 여기서 한다.
   - 끝에서 **앱이 조립한 글로 다시 잰다**: 할 일 여덟 · 질문 넷 · 다듬기 둘(지어낸 데이터, Sonnet, 약 1분 · $0.2). 기준은 spec §0의 12/12와 `confident: true`의 틀림 0이다. 못 미치면 멈추고 안내의 순서부터 본다.
4. **맡기는 함수** (FR-19 · 20, §0의 3 · 10 · 11 · 12) — `eligibility.ts`에서 repo만 보는 절반을 `repoReasonOf`로 뗀다(맡길 때와 꺼낼 때가 여전히 같은 함수다). `core/tasks/hand.ts` · `targets()` · `settleHomeConversation`.
5. **홈 대화 모델** (FR-9) — `home.agent` · `home.model` · `home.effort`. `homeModel()`은 저장값과 실제로 쓸 값(저장값 → 자동 모델 → 없음)을 같이 준다. 설정 앱 탭의 절은 자동 모델 절과 같은 모양이고 초안은
   `SettingsPanel`이 쥔다. → 단위 전체.

**화면 (아직 끼우지 않는다)**

6. **떼어 내기** — `useConversationDesk` · `useDraftPrompt` · `useResend` · `Transcript`의 `extras`. 동작을 바꾸지 않는다. `Dock.test`(124개) · `RunPanel.test`(123개) · `ConversationPanel.test`(22개)의 기대값을 한 줄도 고치지 않고
   초록이어야 한다.
7. **순수 함수** — `renderer/home/taskRows.ts`(FR-18의 표 여섯 줄 전부 × 하나 · 여럿), `pickRows`, 준비 화면 판정(`pending`은 입력칸, `none`은 준비 화면).
8. **부품** (FR-1~5 · 16~21) — `HomeComposer` · `RepoPick`(입력칸의 고르기와 줄의 `▾`가 같은 부품, `WorkspaceSwitcher`와 같은 키) · `TaskRows` · `HomeScreen` · 훅 `useDispatchTargets` · `useTaskProposals`. 단위 테스트로만 그린다. → 단위 전체.

**갈아 끼우기**

9. **홈을 바꾼다** (FR-4 · 6~8 · 9a · 19a)
   - App: 홈 화면을 `HomeScreen`으로. 홈 도크 · `homeDockOpen` · `homeDraftPrompt` · 홈의 줄 행동 여덟 · `useHomeCount`를 뺀다. 사이드바 `홈`과 `Ctrl+Shift+H`는 늘 빈 첫 화면이고 포커스가 입력칸에 간다.
   - 사이드바: 홈 배지를 빼고, 대화 목록의 자리를 홈에서도 세운다(워크스페이스를 고르지 않았어도). 목록 줄에 `제안 N`(필수 prop, workspace는 빈 것).
   - 리포트: 도크를 빼고 `agent에게 다듬기`가 초안 스토어의 홈 새 대화 칸에 글을 **덧붙인** 뒤 홈으로 간다. 쓰던 글을 지우지 않는다. 인박스의 홈 대화 `다시 실행`도 같은 길이다.
   - 준비 화면: 앞의 셋만(FR-9a). 넷째 단계와 옆 카드를 지운다.
   - `core.home`을 `setup()`과 `running()` 둘로 가른다. 단순한 홈은 도는 턴을 보이지 않으므로 2초마다 모든 대화를 읽을 까닭이 없다. 에이전트 현황 패널은 `running()`을 쓴다.
10. **지운다** — `components/home/`의 카드 여섯과 테스트 · `home/timeline.ts` · `DockFrame` · `homeDock.ts` · `Dock`의 `variant` · `RunPanel`의 `homeCwd` · `HomeSummary`와 그 타입들 · CSS. 지운 뒤 `rg`로 남은 이름이 없는지 본다.
    `dockHeight.ts`는 도크 높이에 쓰던 것만 지운다(`code/layout.ts`와 `listWidth.ts`가 같은 파일을 가리킨다).
11. **CSS와 캡처** — 토큰만. `mock/`의 여섯 장과 나란히: 첫 화면 · 고르기 · 제안 하나와 셋 · FR-18의 각 줄 · 편 줄 · 맡긴 뒤, 그리고 인박스의 확인 대기 · 막힘 줄. 밝은 · 어두운 화면, 1100px, 200% 확대. 본 뒤 고친다. → 단위 전체.
12. **e2e** (§5, NFR-3) — 가짜 MCP CLI의 `ONE_DESK_FAKE_MCP_CALL`이 배열도 받고, 후보를 repo **이름**으로 적으면 `list_repos`로 id를 찾게 한다(e2e는 id를 미리 알 수 없다).
13. **진짜 claude** (`ONE_DESK_REAL_CLI=1`) — 앱을 띄워 할 일 여섯 · 질문 둘. 적은 뒤 줄이 설 때까지의 시간을 잰다. 지어낸 데이터만 쓴다.
14. **리뷰와 문서** — 이 변경을 쓰지 않은 에이전트의 리뷰 한 번. CLAUDE.md(현재 상태 · 함정 · 낡은 홈 절 고치기) · 뒤집힌 spec(home · home-conversation · period-report FR-24 · integration-test)에 한 줄씩 · 이 plan의 완료 증명.

커밋은 사용자가 말할 때 한다. 나눈다면 1단계(인박스)와 나머지다 — 1단계는 홈을 되돌려도 남길 만하다.

## 3. 바뀌는 파일

- **새로**: `core/tasks/hand.ts` · `core/context/{escape,roster}.ts` · `core/home/readme.ts` · `core/proposals/taskGuide.ts` · `renderer/home/taskRows.ts` · `renderer/hooks/{useConversationDesk,useDraftPrompt,useResend,useDispatchTargets,useTaskProposals}` ·
  `renderer/components/home/{HomeScreen,HomeComposer,RepoPick,TaskRows}.tsx` · `renderer/components/settings/HomeModelSection.tsx` · `e2e/home-dispatch.e2e.ts`
- **크게**: `renderer/App.tsx` · `renderer/components/Dock.tsx` · `core/index.ts` · `core/home/summary.ts` · `renderer/inboxView.ts` · `renderer/components/InboxPanel.tsx` · `renderer/index.css`
- **core**: `execution.ts` · `context/assemble.ts` · `proposals/{payload,service}.ts` · `db/repositories/{proposal,run,worktree,setting}.ts` · `mcp/{allTools,host}.ts` · `delegations/{eligibility,service}.ts` · `changes.ts`
- **IPC**: `shared/{models,channels,client}.ts` · `electron/preload.ts` · `electron/ipc/{proposals,delegations,settings,home,runs}.ts` (인박스의 통로는 `runs.ts`에 있다)
- **렌더러**: `Sidebar` · `ConversationList` · `ConversationPanel` · `RunPanel` · `Transcript` · `ReportPanel` · `AgentActivityPanel` · `SettingsPanel` · `HomeSetup` · `home/setup.ts` · `hooks/{useHome,useInbox}`
- **지우는 e2e**: `dock-resize`(홈 도크만의 것이다). **고치는 e2e**: `home` · `home-conversation` · `delegation` · `report` · `settings`(연동 테스트) · `inbox` · `smoke`(첫 화면) · `sidebar-switcher`(홈 캡처)
- **단위**: `App.test`(148개 가운데 홈 · 다듬기를 이름에 적은 것이 16개). 없앤 화면의 테스트는 지우고, 같은 약속이 남은 것(답하기 · 다시 실행 · 다듬기)은 새 자리로 옮긴다.

마이그레이션은 없다.

## 4. 변이 (되돌려 빨개지는지 볼 것)

| 망가뜨릴 줄 | 빨개져야 할 테스트 |
|---|---|
| 확인 대기의 대화를 인박스에 더하지 않는다 | 대화를 눌러 본 뒤에도 확인 대기가 남는다 |
| `delegation` 알림에서 `emitInbox`를 뺀다 | 준비 명령이 실패하면 배지가 오른다 |
| 확인 대기를 배지에서 두 번 센다 | 모든 턴 상태에서 배지 수 = 줄 수 |
| 연동 테스트에도 안내를 붙인다 | 연동 테스트의 조립된 글에 `propose_task`가 없다 |
| 이어지는 턴에도 repo 목록을 싣는다 | 둘째 턴에는 `<repos>`가 없다 |
| 목록에서 `esc`를 뺀다 | 이슈 제목의 `@../secret`이 `&#64;`로 실린다 |
| WSL repo의 README도 읽는다 | WSL 경로는 읽지 않는다 |
| `propose_task`가 홈 workspace의 repo · 없는 repo를 받는다 | 도구 오류이고 행이 0이다 |
| 읽을 때 `kind`로 가르지 않는다 | 홈의 제안이 이슈화 배너로 서지 않는다 |
| payload를 싸지 않고 저장한다 | 옛 스키마로 읽으면 실패한다 |
| 열한 번째 제안을 받는다 | 던지고 열 개가 남는다 |
| 트랜잭션 안에서 "아직 기다리는가"를 보지 않는다 | 두 번 눌러도 이슈와 맡김은 하나다 |
| 맡길 수 있는지 묻기 전에 이슈를 만든다 | 거부되면 이슈 · 맡김 · 정책이 그대로다 |
| `enableWorkspace`가 권한도 바꾼다 | 전체 허용이던 권한이 그대로다 |
| 기존 이슈의 본문을 덮는다 | 적힌 본문은 그대로이고 빈 본문만 채운다 |
| `settleHomeConversation`에서 도는 턴 검사를 뺀다 | 도는 중에 다 맡겨도 되물음이 인박스에 온다 |
| 턴이 끝날 때 그것을 부르지 않는다 | 도는 중에 다 맡기면 끝난 뒤 인박스에 남지 않는다 |
| `confident: false`를 세어 버린다 | 고르기 전에는 버튼이 잠긴다 |
| 세 줄 가운데 하나가 거부되면 멈춘다 | 둘은 `맡겼습니다`, 하나는 까닭이다 |
| 보낸 뒤 고른 repo를 남긴다 | 버튼이 `알아서 고르기`로 돌아온다 |
| 거부되면 글을 비운다 | 글과 까닭이 남는다 |
| 끝줄을 실패한 턴에서도 숨긴다 | `다시 보내기`가 hover 없이 보인다 |
| `pending`을 준비 안 됨으로 본다 | 켜자마자 입력칸이다 |
| App이 `extras` · `제안 N` · `확인할 일` · `homeRequest`를 내리는 줄 | 각각 따로 하나씩 |
| 다듬기가 초안을 덮는다 | 쓰던 글이 앞에 남는다 |

## 5. e2e — `home-dispatch.e2e.ts`

1. **제안**: 홈에 적는다 → 줄 셋(하나는 `repo 고르기`) → repo를 고르고 하나는 다른 repo로 바꾼다 → `켜고 3개 맡기기` → 줄이 `맡겼습니다`가 되고 worktree에서 돈다 → 인박스에 `확인 대기`로 온다 → 그 대화를 눌러 보고 와도 남아 있다.
2. **미리 고르기**: `알아서 고르기`에서 찾아 고른다 → 보낸다 → 화면은 그대로이고 `맡겼습니다 · 회사 · api` → 고르기가 되돌아와 있다. 대화는 늘지 않는다.
3. **맡길 수 없는 곳**: git이 아닌 폴더를 고르면 글이 남고 까닭이 선다.
4. **막힘**: 준비 명령이 실패하면 인박스에 제목 · 까닭 · `이슈 열기`가 한 줄로 서고 배지와 `확인할 일`이 같은 수다.
5. **대화**: 되물음에 답하고, 사이드바의 `홈`을 누르면 빈 첫 화면이며, 지난 홈 대화를 사이드바에서 다시 연다. 앱을 다시 켜도 `맡겼습니다`와 링크가 남는다.
6. **리포트**: `agent에게 다듬기`가 홈 입력칸을 채우고 보내지 않는다. 긴 글에서 입력칸은 창 높이의 40%에서 멈춘다.
7. **낮은 창 · 200% 확대**: 입력칸과 버튼이 잘리지 않고 문서가 스크롤되지 않는다. 접힌 사이드바에는 목록이 없다.

`맡기기`는 `{ exact: true }`로 잡는다. 1번은 진짜 git 저장소를 임시 폴더의 하위 폴더에 만든다.

## 6. 위험

1. **6단계가 가장 크다.** `Dock`의 state 가운데 대화를 고르는 것 전부를 훅으로 옮긴다. 기존 테스트가 받쳐 주지만, 렌더 중에 맞추는 것(workspace가 바뀔 때)을 effect로 바꾸면 한 프레임 동안 옛 대화에 전송이 겨눠진다. 옮기기만 하고 고치지 않는다.
2. **포커스를 뺏지 않는다.** 첫 화면과 보낸 직후에만 입력칸에 포커스를 준다. 보내면 입력부가 새 대화의 것으로 갈아끼워지므로 주지 않으면 이어 치던 글자가 사라진다. 목록에서 대화를 고를 때는 주지 않는다.
3. **초안은 전송이 성공한 그 자리에서 비운다.** effect에 맡기면 방금 보낸 글이 첫 화면에 되살아난다(`RunPanel`이 겪은 것).
4. **`home.summary`를 지우면 가짜 클라이언트 셋이 깨진다**(`App.test` · `AgentActivityPanel.test` · `useHome.test`). 컴파일이 잡아 준다.
5. **README를 읽는 동안 전송이 늦어질 수 있다.** 네트워크 드라이브의 repo가 있으면 그렇다. 파일마다 300ms에서 포기하고 없는 것으로 친다.
6. **단서가 없는 repo는 여전히 짐작이다.** `confident`가 잡아 주지만 처음 며칠은 직접 고르는 일이 잦을 수 있다.
7. **되돌리기.** 8단계까지는 인박스 말고 바뀐 화면이 없다. DB는 바뀌지 않는다. 옛 버전으로 돌아가면 새 종류의 제안을 읽지 못해 그 줄만 빠지고 오류 한 줄이 남는다(§0의 9).

## 7. 정해 둔 기본값 — 다르게 원하면 말해 주세요

1. **이미 있는 이슈의 빈 칸은 채운다**(§0의 10). 뒤집으면 빈 칸이 있는 이슈는 맡길 수 없다고만 말한다.
2. **홈에서 만든 이슈도 `정리 안 됨`이다.** 닫을 때까지 그 workspace의 훑기 배너에 세어진다. 뒤집으면 맡긴 이슈를 훑기에서 빼는데, 지금 규칙(셋을 다 정해야 정리된 것)에 예외가 생긴다.
3. **홈에서 `/` 커맨드를 쓸 수 없다**(§0의 14).
4. **다듬기는 쓰던 글을 지우지 않고 뒤에 붙인다.**
5. **제안을 다 처리한 홈 대화는 목록에 남는다.** 저절로 끝내지 않는다(spec §3의 5).

## 8. 끝났다고 말할 조건

- typecheck · lint · 단위 · e2e가 통과하고 수를 0단계와 나란히 적는다. 건너뛴 것은 이름을 적는다.
- §4의 변이가 전부 빨개졌다. 살아남은 것은 그대로 적는다.
- 3단계와 13단계의 측정값을 적었다.
- 11단계의 캡처를 `mock/`과 나란히 봤고 사용자에게 보냈다.
- 독립 리뷰를 한 번 돌렸다.

## 9. 완료 증명과 달라진 것 (2026-12-30)

| | 기준선 | 끝 |
|---|---|---|
| typecheck · lint | 0 · 0 | 0 · 0 |
| 단위 (renderer) | 2175 | 2194 |
| 단위 (core) | 2425 (건너뜀 65) | 2473 (건너뜀 65) |
| e2e | 121 통과 · 4 건너뜀 | 124 통과 · 5 건너뜀 |

건너뛴 것은 진짜 CLI · WSL을 쓰는 묶음이다. 홈 카드들의 테스트가 사라져 renderer의 수는 새로 더한 것보다 적게 늘었다.

**3단계 — 앱이 조립한 글로 다시 잰 것** (Sonnet, 지어낸 데이터): 쉬운 조건 14/14, 단서가 최근 이슈뿐인 조건 13/14, `confident: true`인데 틀린 것 0. 첫 제안까지 3.0~5.7초, 전부 $0.89.

**13단계 — 앱을 띄워 진짜 claude로** (`e2e/home-dispatch-real.e2e.ts`, Sonnet, 리뷰를 고치기 전과 뒤 한 번씩): 두 번 다 할 일 여섯이 전부 맞는 repo로 섰고(둘이 섞인 문장은 두 줄, 같은 일의 열린 이슈는 그 이슈로), 질문 둘에는 줄이 없었다. 보낸 뒤 첫 줄까지
2.9~5.5초(할 일 열둘). 표본이 작아 폭은 더 넓을 수 있다.

**변이** — §4의 표와 배선 여섯, 리뷰 뒤에 더한 열여덟. 처음에 셋이 살아남았다.
- `bannerOf`가 종류를 보지 않는 것 → `proposal.test`에 할 일 제안을 넣어 잡았다.
- App이 `homeRequest`를 치우지 않는 것 → 홈을 두 번 눌러 보게 해서 잡았다(한 번만 누르면 늘 처음 지시다).
- 트랜잭션에서 제안이 기다리는지 보지 않는 것 → 같은 검사가 `acceptTask`에 있어 겹친 줄이었다. `hand.ts`의 것을 지웠고, `acceptTask`의 것을 빼면 빨개진다.

**독립 리뷰가 찾아 고친 것** (전부 재현한 뒤 고쳤다. 심링크만 이 장비에서 만들 수 없어 가짜 `lstat`로 봤다)
1. git을 기다리는 사이 사람이 고친 이슈를 옛 값으로 덮었다 → 트랜잭션 안에서 다시 읽는다.
2. repo 알림이 오면 맡길 수 없는 까닭이 지워지고 다시 묻지 않았다(맡길 수 없는 줄을 버튼이 셌다) → 다시 묻고, 새 답이 올 때까지 옛 까닭을 둔다. 막힌 repo는 다시 고르면 다시 묻는다.
3. 준비 화면이 첫 워크스페이스의 CLI를 봤다 → 홈 대화가 도는 조건(앱 기본 경로)으로 묻는다. 지난 홈 대화가 있으면 CLI가 막혀도 준비 화면이 가리지 않는다.
4. README 읽기에 §6의 5가 약속한 300ms가 없었다 → 넣었다. 심링크 README는 읽지 않는다.
5. 맡기는 사이 이어 친 글이 지워졌다 · 모델 설정을 읽기 전에 보낼 수 있었다 · 목록이 늦으면 대화가 둘이 됐다 · 고친 줄에 옛 까닭이 남았다 · 누른 버튼이 사라지며 포커스를 잃고 결과를 말하지 않았다 ·
   workspace를 지우면 배지가 높은 채였다 · repo 태그가 여럿인 이슈에 쓸모없는 고르기가 섰다.

**계획과 달라진 것**
- **CLI 칸은 못 쓰는 것이 확실할 때만 막는다.** 인증 확인 불가 · 모델 이름 모름은 `none`이 아니라 `pending`이다. 입력칸이 이 판정에 걸려 있어, `auth status`가 한 번 늦으면 멀쩡한 CLI를 두고 입력칸이 사라진다.
- **`homeRequest`에 `reply`가 없다.** 홈에서 `답하기`로 오는 길이 없어졌다(인박스는 `대화 열기`뿐이다).
- 첫 화면의 입력칸은 2px 고리 대신 테두리 색으로 포커스를 말한다 — 늘 포커스를 쥔 채 떠서 고리가 화면에서 가장 센 것이 됐다.

**재지 않은 것**: 실제 워크스페이스와 repo로 고르는 정확도(지어낸 데이터만 썼다), Sonnet 말고 다른 모델과 OpenCode로 제안하는 것, 화면 낭독기로 직접 듣는 것.
