/**
 * 본문이 태그 구조를 깨뜨리지 못하게 막는다. 맥락 조립(`assemble.ts`)과 홈 대화의 repo 목록(`roster.ts`)이 같이 쓴다.
 *
 * **`@`도 엔티티로 바꾼다** — claude는 맥락 본문 속 `@경로`(태그 안, `&lt;` 뒤라도)를 도구 권한 밖에서
 * 펼치고 `..`·절대 경로로 repo 밖까지 읽는다(docs/sdlc/input-triggers/ spec §6 실측, §7의 2). 이
 * 치환을 지우면 이슈·메모·asset·파일 본문이 권한 밖 읽기 통로가 된다.
 */
export function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/@/g, '&#64;')
}
