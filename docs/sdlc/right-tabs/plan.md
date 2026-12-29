# Plan: 이슈 · 메모 · 스킬을 오른쪽 탭으로

- 출처: `spec.md` (승인 2026-12-29 — §7의 기본값 여섯 그대로)
- 상태: **구현 완료** (승인 2026-12-29, 사용자 — "0단계부터 순서대로 끝까지 구현합니다. 커밋은 하지 않습니다"). 완료 증명은 §8.
- 작성일: 2026-12-29

## 0. 코드를 읽고 정한 것

spec을 쓸 때는 몰랐고 plan을 쓰며 코드에서 찾은 것이다. 앞의 넷은 지금 화면에도 있는 문제이고, 탭을 자주 옮기면 더 잘
드러난다. 코드를 읽어 찾은 것이라 아직 재현하지 않았다 — 고치는 단계의 첫 빨간 테스트가 재현이다.

1. **`코드 칸에서 열기`의 요청이 남는다 (기존 결함).** `Dock`의 `openRequest`는 한 번 서면 지워지지 않고 `FilePane`은 마운트할 때마다 그것을
   연다. 폴더 탭에서 다른 파일로 옮긴 뒤 이슈 탭에 다녀오면 처음 파일로 되돌아간다. 다른 일회성 지시처럼 **쓰면 치운다**(3단계).
2. **스킬 상세의 Esc는 충돌을 삼킨다 (기존 결함).** 이슈 · 메모 상세는 Esc에 저장을 흘려보내고 충돌이면 닫지 않는데 `AssetDetail`에는 그
   길이 없다. FR-10이 셋 모두에 걸리므로 같은 길을 만든다(2단계).
3. **열어 둔 스킬은 다른 화면에 다녀오면 닫힌다 (기존 결함).** `useAssets`에는 이슈 · 메모의 `loaded`가 없어 목록이 오기 전에 "사라진
   항목"으로 친다. `loaded`를 더한다(2단계).
4. **스킬 패널은 상세를 열면 목록을 언마운트한다.** 스크롤 자리와 추가 칸의 글이 사라진다. FR-7을 지키려면 숨기기로 바꿔야 한다(2단계).
5. **숨겼다 보인 목록은 스크롤 자리를 지킨다.** 이 저장소의 Electron으로 쟀다: 700px 내린 목록을 `hidden`으로 숨겼다 되돌리면 자기를 숨겨도
   부모를 숨겨도 700px이다. 스크롤을 따로 기억하는 코드는 필요 없다.
6. **대화를 드러내는 자리는 이미 한 줄로 모여 있다.** `Dock`의 `setOpen(true)`다(대화 열기 · 대화 시작 · 답하기 · 대화에 붙이기 · 새 대화).
   workspace에서는 접을 도크가 없으므로 그 자리가 "뜬 칸을 닫는다"가 된다. FR-22의 셋을 App에서 따로 부르지 않아도 된다.
7. **뜨기 시작하는 창 폭은 약 1,195px이다**(사이드바를 접으면 약 1,011px). `MIN_MAIN_PX` 560은 본문의 바깥 여백까지 센 값이라 spec의 첫
   계산(1,208 · 1,024)보다 13px 작다. spec의 수를 고쳤다.

## 1. 모양

```ts
// renderer/rightBar.ts — 순수 함수만
export type ItemTab = 'issue' | 'memo' | 'asset'
export type RightTab = ItemTab | PaneKind
export const RIGHT_TABS: readonly { id: RightTab; label: string }[]      // 순서와 이름은 여기 하나
export const TAB_STRIP_PX = 58
export function rightBarLayout(input: {
  availablePx: number | null            // 본문 + 오른쪽 칸. null = 아직 모른다 → 넓은 창
  tab: RightTab
  itemWidth: number | null              // null = 기본(380px)
  codeWidth: number | null              // null = 기본(40%)
}): { widthPx: number | null; overlay: boolean }
export function readRightBar(): { open: boolean; tab: RightTab }         // one-desk.rightBar

// Dock — 갈래마다 가진 것이 다르다
type DockVariant =
  | { kind: 'workspace'
      pane: PaneKind | null
      onOpenPane: (kind: PaneKind) => void
      onReveal: () => void }            // 대화를 드러낸다 — 뜬 칸이면 닫는다
  | { kind: 'home'; cwd: string; open: boolean; onOpenChange: (open: boolean) => void }
```

- `workspace`에는 접기 · 최대화 · 높이가 **타입에 없고** `home`에는 칸이 없다. App이 한 줄을 빠뜨리면 컴파일되지 않는다.
- 열림 · 탭 · 폭 · 뜨기는 훅 `useRightBar`가 쥐고 App이 부른다. 좁은 창의 규칙(닫힌 채 시작, 그동안 여닫은 것은 기억하지 않음)은
  `useSidebarCollapse`와 같은 모양이다.
- 상세를 닫는 길은 하나다: 상세가 `closeRef`에 `() => Promise<boolean>`(닫혔는가)을 올리고, `목록으로` · Esc · Ctrl+I/M이 그것을 부른다.
  이슈와 메모는 **대칭으로 따로** 고친다(공통 헬퍼로 빼지 않는다).

## 2. 순서

각 단계는 테스트를 먼저 쓰고 빨간 것을 본 뒤 구현한다. 1~5단계는 **화면이 그대로인 채** 초록으로 끝나고, 6단계에서 한 번에 갈아 끼운다.

0. **기준선과 380px 확인**
   - `pnpm typecheck` · `pnpm lint` · `pnpm test` · `pnpm test:e2e`의 수를 적는다. `pnpm dev`가 떠 있지 않은지 먼저 본다.
   - 지금 화면을 캡처한다: 기본 창 · 1,100px · 다크.
   - 시안 worktree에서 spec §6의 4를 380px 폭으로 찍는다: 훑기 · 맡긴 이슈의 띠 · 충돌 배너 · 이슈화 제안 배너 · 200% 확대. **깨지면 기본
     폭을 정하고 간다.** 400px을 넘겨야 하면 멈추고 사용자에게 묻는다(대화가 그만큼 좁아진다).
1. **순수 함수** `renderer/rightBar.ts`(+test) — §1의 모양. 경계값: 칸 320 · 본문 560 · 뜨는 순간의 앞뒤 1px · 뜬 칸 옆의 120px · 모르는 폭 ·
   탭마다 다른 폭. 저장값: 모르는 탭 · 깨진 JSON · 막힌 저장소. `clampPaneWidth`는 그대로 불러 쓴다.
2. **상세를 닫는 길 하나** (FR-7 · 9 · 10, §0의 2~4)
   - `IssueDetail` · `MemoDetail`의 Esc 처리에서 `requestClose`를 떼어 `closeRef`로 올린다. `AssetDetail`에 같은 길을 만든다(패널 창의
     스킬 상세도 같이 좋아진다).
   - 패널의 `축소`가 `onOpen(openId)` 대신 그것을 부른다. 충돌이면 닫히지 않는다.
   - 닫힌 뒤 포커스는 방금 보던 줄의 단추로 간다. 없으면(지워졌으면) 패널로 간다.
   - `useAssets`에 `loaded`, `AssetPanel`은 목록을 숨기기로. `e2e/asset.e2e.ts`의 스크롤 검사가 보는 요소를 같이 옮긴다.
3. **파일 열기 요청을 한 번만 쓰기** (§0의 1) — `FilePane`에 필수 prop `onOpenRequestConsumed`.
4. **도크의 틀 떼기** — 접기 · 최대화 · 높이 · 손잡이 · 그 Esc를 `renderer/components/DockFrame.tsx`로 옮긴다. 동작은 바꾸지 않는다. 기존
   `Dock.test`가 한 줄도 고치지 않고 초록이어야 한다.
5. **탭 줄과 칸의 틀** `renderer/components/RightBar.tsx`(+test) — 탭 여섯, 개수 알약, 키(↑↓ · Home · End는 포커스만, Enter · Space가 연다),
   다시 누르면 닫힘, 폭 경계(끌기 · ←→ · 더블클릭). `renderer/hooks/useRightBar.ts`(+test). 아직 App에 끼우지 않는다.
6. **갈아 끼우기** (FR-1~18 · 23)
   - App: `.columns`와 `.code-column`을 빼고 `RightBar`를 둔다. `openItem`을 탭마다 하나씩(`OpenItems`)으로 바꾼다.
   - 세 패널은 늘 마운트하고 보이는 것 하나만 빼고 `hidden`이다. 패널은 `onCount`로 개수를 올린다(목록을 읽기 전에는 `null` — 0이 잠깐
     보이지 않게).
   - `PanelMode`와 레일을 지운다. 패널은 `openId !== null`로 펼침을 안다. 패널 창은 그대로다.
   - 여는 자리(FR-16)는 `showItem(tab, id)`와 `showTab(tab)` 둘로 모은다. 부르는 곳: `openFromReport`(리포트의 이슈 · 메모, 홈의
     맡긴 일) · 대화 헤더의 이슈 링크 · `triageFromHome` · 홈의 `onOpenIssues` · Ctrl+I/M. **사이드바에서 workspace를 고르는 것과 홈의
     workspace 카드는 탭을 바꾸지 않는다** — 지금 `onOpenIssues`와 같은 `selectWorkspace`를 쓰므로 갈라야 한다.
   - `Dock`: §1의 갈래. 제목 줄 단추 셋 · `TitleBarSlotContext` · `compact` · `toggleRequest` · `onToggleConsumed` · 저장된 높이를 지운다.
     workspace의 `setOpen(true)`는 `onReveal()`이 된다. 세 칸의 `onClose`와 ×를 지운다.
   - Esc: App의 리스너는 **칸이 열려 있고 그 탭에 열린 항목이 있을 때만** `closeRef`를 부른다.
   - Ctrl+J는 `SHORTCUTS`의 `toggle-dock`을 `toggle-right-bar`(`오른쪽 칸 보이기/숨기기`)로 바꾼다. 도움말은 같은 표를 읽는다.
   - 제목 줄 오른쪽의 `오른쪽 칸 숨기기/보이기`.
7. **좁은 창** (FR-20~22) — 뜨기, 닫힌 채 시작, 대화를 누르거나 포커스가 가면 닫힘. 쓸 수 있는 폭은 `.app` 줄에서 본문의 왼쪽 끝을 뺀
   값으로 재고, 첫 그림이 나오기 전에(`useLayoutEffect`) 정한다.
8. **CSS와 캡처** — 토큰만. 0단계와 같은 데이터로 여섯 탭 · 1,100px · 760×500 · 200% · 다크를 찍어 비교하고 고친다. 비교 페이지를 사용자에게
   보낸다.
9. **e2e** — `e2e/right-tabs.e2e.ts`를 새로 쓰고(§5), §3의 기존 파일을 고친 뒤 전체를 돌린다.
10. **문서와 정리** — CLAUDE.md(현재 상태 · 함정 · 단축키 · 셀렉터, 낡은 문장 고치기) · DESIGN.md · 뒤집힌 spec 여섯에 한 줄씩(spec §4) · 이
    plan의 완료 증명. 안 쓰는 CSS(`.columns` · `.panel-rail*` · `.code-column` · `.dock-max`의 workspace 쪽)를 지운다. 시안 worktree는
    **사용자에게 묻고** 치운다(`node_modules` 접합점을 먼저 `cmd /c rmdir`로 뗀다).

커밋은 사용자가 말할 때 한다. 나눈다면 2 · 3(기존 결함 고치기)과 나머지로 가른다 — 앞의 것은 이 배치를 되돌려도 남길 만하다.

## 3. 바뀌는 파일

- **새 파일**: `renderer/rightBar.ts` · `renderer/hooks/useRightBar.ts` · `renderer/components/RightBar.tsx` · `renderer/components/DockFrame.tsx`(각 +test) ·
  `e2e/right-tabs.e2e.ts`
- **크게**: `renderer/App.tsx` · `renderer/components/Dock.tsx` · `renderer/index.css`
- **렌더러**: `Panel` · `IssuePanel` · `MemoPanel` · `AssetPanel` · `IssueDetail` · `MemoDetail` · `AssetDetail` · `PanelWindow` · `code/FilePane` ·
  `code/TerminalPane` · `drawing/DrawingPane` · `code/CodePaneContext` · `hooks/useAssets` · `shortcut.ts` · `code/layout.ts` · `dockHeight.ts`
- **단위 테스트**: `App.test`(134개) · `Dock.test`(130개) · 위 파일들의 테스트. 메모 · 스킬을 누르는 `App.test`는 탭을 먼저 연다. 접기 · 최대화 ·
  높이를 보는 `Dock.test`는 홈 갈래로 옮긴다.
- **e2e**: `panel-collapse`(탭의 이야기로 다시 쓴다) · `dock-resize`(홈 도크로 옮긴다) · `composer` · `conversation` · `model-picker` · `code-pane` · `terminal` ·
  `drawing` · `ui-review` · `asset` · `delete` · `nav-guard` · `settings` · `wsl-real`. `panel-window` · `home-conversation`은 그대로 도는지만 본다.

core · electron · shared · preload는 바뀌지 않는다.

## 4. 변이 (되돌려 빨개지는지 볼 것)

| 망가뜨릴 줄 | 빨개져야 할 테스트 |
|---|---|
| 화살표가 탭을 연다 | 화살표는 포커스만 옮긴다 — 터미널 칸이 서지 않는다(FR-4) |
| 열린 탭을 다시 눌러도 그대로 둔다 | 다시 누르면 닫히고 선택된 탭이 없다(FR-3) |
| 열린 항목을 하나로 합친다 | 메모 탭에 다녀와도 이슈가 열려 있다(FR-8) |
| 안 보이는 패널을 언마운트한다 | 추가 칸에 쓰던 글이 남는다(FR-9) |
| `목록으로`가 `closeRef` 대신 곧바로 닫는다 | 충돌이면 상세와 배너가 남는다(FR-10) |
| 이슈 · 메모 · 스킬 중 한 패널의 `onCount`를 뺀다 | 탭마다 개수(FR-2) — 셋 다 따로 |
| `showItem`에서 탭 열기를 뺀다 | 닫힌 칸에서 대화 헤더의 이슈 링크가 그 상세를 연다(FR-16) |
| 홈의 `onOpenIssues`를 `selectWorkspace`로 되돌린다 | 메모 탭이던 화면이 이슈 탭으로 온다(FR-16) |
| 사이드바의 workspace 선택이 탭을 바꾼다 | workspace를 바꿔도 탭은 그대로다(FR-8) |
| Esc 조건에서 "칸이 열려 있다"를 뺀다 | 닫힌 칸의 이슈는 Esc로 닫히지 않는다(FR-23) |
| `onReveal`을 빈 함수로 | 뜬 칸에서 `대화 시작`을 누르면 칸이 닫힌다(FR-22) |
| 대화 포커스 판정에서 DOM 포함 검사를 뺀다 | 뜬 폴더 칸 안을 눌러도 닫히지 않는다(위험 1) |
| 모르는 폭을 좁은 창으로 본다 | `rightBarLayout(null)`은 뜨지 않는다 |
| 좁은 동안의 열림을 저장한다 | 넓어지면 기억한 값으로 돌아간다(FR-21) |
| `onOpenRequestConsumed`를 부르지 않는다 | 다른 파일을 연 뒤 탭을 다녀와도 그 파일이다(§0의 1) |
| `useAssets`의 `loaded` 검사를 뺀다 | 인박스에 다녀와도 열어 둔 스킬이 남는다(§0의 3) |

## 5. e2e — `right-tabs.e2e.ts`

1. **여섯 탭**: 차례로 열어 그 칸의 내용이 보인다. 칸 폭이 바뀌어도 탭 줄의 x가 같다. 문서가 옆으로 스크롤되지 않는다.
2. **기억**: 이슈 목록을 내리고 하나를 연다 → 메모 탭 → 이슈 탭(상세가 그대로) → `목록으로`(스크롤 자리와 포커스가 그 줄) → 메모 탭인 채 앱을
   다시 켜면 메모 탭이다.
3. **1,100px 창**: 닫힌 채 시작한다. 탭을 누르면 대화 위에 뜨고 대화의 폭은 그대로다. `담기`를 둘 눌러도 떠 있고, 입력칸을 누르면 닫히며 칩 둘이
   보인다. 뜬 폴더 칸 안을 눌러도 닫히지 않는다. 창을 넓히면 열린 채로 돌아온다.
4. **760×500과 200% 확대**: 탭 여섯에 닿을 수 있고 입력 카드가 잘리지 않는다.
5. **대화에서 열기**: 칸을 닫은 채 대화록의 `코드 칸에서 열기` → 폴더 탭과 그 파일. 다른 파일을 열고 이슈 탭에 다녀와도 그 다른 파일이다.
6. **홈 도크**: 홈에서 펼치기 · 최대화 · 손잡이가 예전대로 돈다(`dock-resize`에서 옮긴 것).

## 6. 위험

1. **포털의 이벤트는 DOM이 아니라 React 트리로 올라간다.** 터미널 · 폴더 · 그림판은 `Dock`이 포털로 그리고 `Dock`은 `<main>` 안에 있다. `<main>`에
   "누르면 뜬 칸을 닫는다"를 걸면 **뜬 칸 안을 누를 때도 닫힌다.** 눌린 요소가 실제로 `<main>` 안에 있는지 DOM으로 확인한다. 단위와 e2e 둘 다
   본다.
2. **`hidden`은 `display: flex`에 진다.** `.panel` · 칸의 몸통마다 `[hidden] { display: none }`이 필요하다. jsdom은 이 CSS를 보지 않으므로 e2e가
   맡는다.
3. **jsdom의 폭은 0이다.** 0을 좁은 창으로 읽으면 `App.test` 전체가 닫힌 칸에서 시작한다. 0은 "모른다"다.
4. **localStorage가 테스트 사이로 샌다.** `App.test`는 일부 묶음만 비운다. 탭과 열림이 저장되므로 파일 전체의 `beforeEach`에서 비운다.
5. **창에 돌아올 때도 focus가 온다.** 입력칸에 포커스를 둔 채 Ctrl+J로 뜬 칸을 열고 다른 앱에 다녀오면 그 focus가 칸을 닫는다. 그래서 키보드로 연
   뜬 칸은 포커스를 그 탭으로 옮긴다.
6. **대칭 규칙.** 이슈와 메모를 한쪽만 고치면 결함이다. 2 · 6단계가 끝날 때 두 패널과 두 상세의 diff를 나란히 본다.
7. **e2e를 돌리는 동안 `pnpm dev`를 띄우지 않는다**(같은 `out/`을 쓴다).
8. **되돌리기.** 6단계 전까지는 화면이 그대로다. 6단계 뒤에 마음에 들지 않으면 2 · 3단계만 남기고 되돌린다. DB가 바뀌지 않으므로 옛 버전으로 돌아가도
   잃는 것은 이 장비의 탭 · 폭 기억뿐이다.

## 7. 끝났다고 말할 조건

- `pnpm typecheck` · `pnpm lint` · `pnpm test` · `pnpm test:e2e`가 통과하고, 수를 0단계와 나란히 적는다. 건너뛴 것은 이름을 적는다.
- §4의 변이가 전부 빨개졌다. 살아남은 것은 그대로 적는다.
- 8단계의 캡처를 눈으로 봤고 사용자에게 보냈다.
- 이 변경을 쓰지 않은 에이전트의 리뷰를 한 번 돌렸다.

## 8. 완료 증명 (2026-12-29)

| | 바꾸기 전 | 바꾼 뒤 |
|---|---|---|
| typecheck · lint | 오류 0 | 오류 0 |
| 단위 | 4,508 통과 · 65 건너뜀 | 4,550 통과 · 65 건너뜀 |
| e2e (`*-real` 제외) | 113 통과 · 1 건너뜀 | 118 통과 · 1 건너뜀 |

**돌리지 않은 것:** `wsl-real` · `opencode-real` · `slash-real`(진짜 CLI와 모델을 부른다). `wsl-real`은 셀렉터만 새 탭에 맞췄고 돌려 보지 않았다.

**변이.** §4의 열여섯 줄을 패널마다 나눠 스물아홉 개로 돌렸다. 스물넷이 바로 빨개졌고 다섯이 살아남았다: 메모와 스킬의 `목록으로`가 곧바로 닫기, 스킬 개수,
App이 스킬 패널에 `tab`을 내리는 한 줄, 좁은 동안의 열림 저장. 테스트를 더해 다섯 다 빨개진다. 아래 리뷰로 고친 줄의 변이 열한 개도 처음에 셋이
살아남아(숨은 탭의 `visible`, 덮어쓰기 뒤의 옛 값, 훑기 끝내기) 테스트를 더했고 지금은 살아남은 것이 없다.

**독립 리뷰가 찾은 일곱.** 심각한 것은 없었고 전부 고쳤다.

1. 저장이 실패한 뒤 `목록으로`를 한 번 더 누르면 글을 버린 채 닫혔다. `useDebouncedSave`가 실패한 값을 잊었다(이슈 · 메모의 Esc에는 전부터 있던 구멍이다).
2. 숨은 탭에서 난 충돌을 알 길이 없었다 → 탭의 빨간 점.
3. FR-7의 "760px보다 넓으면 나란히"가 구현되지 않았다. 옛 규칙을 지우고 대신할 것을 넣지 않았다.
4. 느린 저장을 기다리는 동안 두 번 닫으면 다시 열렸다 → `useSingleClose`.
5. 숨은 상세가 다시 마운트될 때마다 "봤다"고 적었다 → 보일 때만.
6. 훑기 도중 목록으로 돌아간 뒤 대화 헤더에서 그 이슈를 열면 훑기 카드가 떴다(전부터 있던 것).
7. 사이드바에서 고른 repo에 없는 이슈를 대화 헤더에서 열면 곧바로 닫혔다(전부터 있던 것) → 거름을 푼다.

**plan과 달라진 것.** 앱 창의 목록 · 상세는 `panel-list` · `panel-split-detail` 두 칸이고 추가 칸은 스크롤하지 않는다 — 머리의 `새 창으로` 단추가 지나가는 줄의
`담기`를 가렸다(캡처로 찾음). 충돌 배너의 글과 단추는 380px 폭에서 줄을 바꾼다.

**남은 것.** 충돌 배너가 뜬 채 workspace를 바꾸면 그 글은 여전히 사라진다(전부터 그렇다 — 이제 탭의 점이 미리 말한다). 세 목록이 동시에 보이지 않는 불편(spec §6의 1)은
며칠 써 봐야 안다.
