/**
 * 홈 도크의 높이 (docs/sdlc/right-tabs/ FR-15 — workspace의 대화는 높이를 다 쓰므로 여기 걸리지 않는다). 경계값을 렌더링 없이 고정하려고
 * 순수 함수로 뗀다. 끌어 넓힌 높이는 기억하지 않는다.
 */

/**
 * 도크 헤더 + 대화 헤더 + 입력 카드 + 대화록 두어 줄이 들어가는 하한 (FR-40).
 * **입력부는 고정이다**(FR-41) — 도크가 이보다 짧으면 입력 카드가 스크롤로 빠질 곳 없이
 * 잘린다.
 */
export const MIN_DOCK_PX = 280

/** 위의 이슈·메모 영역이 완전히 사라지는 것을 막는 상한 */
export const MAX_DOCK_RATIO = 0.85

/** 높이 경계의 화살표 한 번 — 코드 칸 폭 경계(`PANE_STEP_PX`)와 같다 */
export const DOCK_STEP_PX = 16

/**
 * 도크 위에 남기는 높이 — 제목 줄 37 + 본문 여백 24 + 틈 10 + 위 화면(홈 · 리포트)의 최소 높이 160.
 * 비율만으로는 낮은 창에서 패널이 입력칸 하나 높이로 눌린다(1108×622에서 99px, 200% 확대에서 0px).
 */
export const PANELS_RESERVED_PX = 231

/**
 * 창 안에 들어가는 높이로 자른다.
 *
 * 패널 자리를 남기면 하한보다 작아지는 창에서는 **하한이 이기고** 본문(`.main`)이 스크롤한다 — 입력부가
 * 고정이라 도크가 하한보다 짧으면 입력 카드가 잘려 보낼 수 없다.
 *
 * **창이 하한보다도 작으면 상한이 이긴다.** 하한을 지키면 도크가 창을 넘어
 * 위 영역이 음수 높이가 된다 — 좁은 도크가 넘치는 도크보다 낫다.
 */
export function clampDockHeight(px: number, viewportPx: number): number {
  // 숫자가 아니면 하한이다. NaN을 그대로 흘리면 React가 style을 통째로 무시해 도크가 접힌 것처럼 보인다.
  const wanted = Number.isFinite(px) ? px : MIN_DOCK_PX
  const ratioMax = viewportPx * MAX_DOCK_RATIO
  const min = Math.min(MIN_DOCK_PX, ratioMax)
  const max = Math.max(min, Math.min(ratioMax, viewportPx - PANELS_RESERVED_PX))
  return Math.min(max, Math.max(min, wanted))
}
