import type { Repo, Issue, Memo, AssetKind } from '@shared/models'
import { rewriteMentions } from '@shared/mentions'
import { PROPOSE_ISSUE_GUIDE } from '../proposals/guide'
import { PROPOSE_TASK_GUIDE } from '../proposals/taskGuide'
import { esc } from './escape'

/** 지시문의 `@경로`에서 해석해 읽은 파일 (docs/sdlc/input-triggers/ FR-14). 본문은 호출자가 읽는다 */
export interface FileForPrompt {
  repoName: string
  /** repo 상대 경로, `/` 구분 */
  path: string
  content: string
}

/** 프롬프트에 실을 asset. 본문은 호출자가 채운다 — discovered는 디스크에서 읽는다 */
export interface AssetForPrompt {
  kind: AssetKind
  name: string
  description: string | null
  content: string
}

export interface AssembleInput {
  repos: Repo[]
  issues: Issue[]
  memos: Memo[]
  assets: AssetForPrompt[]
  /** 지시문의 멘션에서 읽은 파일. 없으면 `<files>` 블록이 없다 */
  files?: FileForPrompt[]
  /**
   * 해석된 멘션의 `@` 자리(원문 `userPrompt` 기준). 이 자리의 `@`만 떼고 나머지 멘션의 `@`는
   * 중화한다(FR-12) — 비우면 지시문의 멘션이 전부 중화된다.
   */
  resolvedMentions?: number[]
  userPrompt: string
  /**
   * 이슈 없는 대화에 `propose_issue` 안내를 붙이는가 (`docs/sdlc/agent-proposals/` FR-14). **필수다** — 선택이면 호출 자리가
   * 빠뜨려도 조용히 거짓으로 돈다(`resolveAgentPath`의 앱 기본값과 같은 이유). 판정은 `shouldProposeIssue`가 한다
   */
  proposeIssue: boolean
  /**
   * 홈 대화의 턴이면 할 일 제안 안내를 붙이고, 첫 턴이면 repo 목록을 앞에 싣는다 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-10·13).
   * 홈 대화가 아니면 null. **필수다** — 위와 같은 이유. `roster`는 이미 이스케이프된 글이다(`buildRoster`)
   */
  proposeTask: { roster: string | null } | null
  /**
   * 이 agent가 지시문 맨 앞의 슬래시 커맨드를 받는가 (`docs/sdlc/agent-sessions/` spec FR-19). claude는 받는다 — 그래서 커맨드를
   * 맨 앞에 둔다. **opencode는 아니다**: `opencode acp`는 `/`로 시작하는 프롬프트를 커맨드로 돌리고, 모르는 커맨드면 모델을
   * 부르지 않고 턴을 끝낸다. OpenCode 슬래시 커맨드를 정식으로 들이기 전까지는 글자로 넘긴다(맥락이 앞에 오면 글자다).
   * **필수다** — 선택이면 호출 자리가 빠뜨려도 조용히 컴파일되고 그 길의 지시가 사라진다.
   */
  slashCommands: boolean
}

/**
 * 속성 값. `esc`에 `"`까지 막는다 — git이 주는 경로에는 `"`가 올 수 있다. 기존 블록(`repo name=` 등)은
 * 조립 결과를 바꾸지 않으려고 `esc` 그대로 두었다.
 */
function attr(text: string): string {
  return esc(text).replace(/"/g, '&quot;')
}

/** 끝의 안내들 — NEEDS_ANSWER 바로 뒤에 제안 안내가 온다(FR-14). 슬래시 갈래와 보통 갈래가 같이 쓴다 */
function guides(input: AssembleInput): string[] {
  return [
    NEEDS_ANSWER_GUIDE,
    ...(input.proposeIssue ? [PROPOSE_ISSUE_GUIDE] : []),
    ...(input.proposeTask ? [PROPOSE_TASK_GUIDE] : [])
  ]
}

const NEEDS_ANSWER_GUIDE = `
사용자의 결정이 필요해 작업을 진행할 수 없으면, 최종 응답의 첫 줄에
[NEEDS_ANSWER] 만 단독으로 출력하고 그 다음 줄부터 질문을 쓸 것.
작업을 마쳤다면 이 표식을 쓰지 말 것.
`.trim()

export function assemblePrompt(input: AssembleInput): string {
  const sections: string[] = []

  if (input.repos.length > 0) {
    const items = input.repos.map((r) =>
      `  <repo name="${esc(r.name)}" path="${esc(r.path)}">${esc(r.description ?? '')}</repo>`
    )
    sections.push(`  <repos>\n${items.join('\n')}\n  </repos>`)
  }

  if (input.issues.length > 0) {
    const items = input.issues.map((i) =>
      `    <issue id="${esc(i.id)}" status="${i.status}">\n` +
      `      <title>${esc(i.title)}</title>\n` +
      `      <body>${esc(i.body)}</body>\n` +
      `    </issue>`
    )
    sections.push(`  <issues>\n${items.join('\n')}\n  </issues>`)
  }

  if (input.memos.length > 0) {
    const items = input.memos.map((m) =>
      `    <memo id="${esc(m.id)}">\n` +
      `      <title>${esc(m.title)}</title>\n` +
      `      <body>${esc(m.body)}</body>\n` +
      `    </memo>`
    )
    sections.push(`  <memos>\n${items.join('\n')}\n  </memos>`)
  }

  // 멘션한 파일 (FR-14). 외부 repo의 파일이라 신뢰할 수 없는 입력이다 — 반드시 이스케이프한다.
  const files = input.files ?? []
  if (files.length > 0) {
    const items = files.map((f) =>
      `    <file repo="${attr(f.repoName)}" path="${attr(f.path)}">${esc(f.content)}</file>`
    )
    sections.push(`  <files>\n${items.join('\n')}\n  </files>`)
  }

  // discovered asset의 본문은 호출자가 디스크에서 읽어 넘긴다 — 조립기는 순수하게
  // 둔다(설계 §5-2). 본문은 반드시 이스케이프한다: 외부 repo의 파일이라
  // 신뢰할 수 없는 입력이다.
  const assetBlock = (kind: AssetKind, tag: string): void => {
    const picked = input.assets.filter((a) => a.kind === kind)
    if (picked.length === 0) return
    const items = picked.map((a) =>
      `    <${kind} name="${esc(a.name)}">\n` +
      `      <description>${esc(a.description ?? '')}</description>\n` +
      `      <content>${esc(a.content)}</content>\n` +
      `    </${kind}>`
    )
    sections.push(`  <${tag}>\n${items.join('\n')}\n  </${tag}>`)
  }
  assetBlock('skill', 'skills')
  assetBlock('agent', 'agents')

  const contextBlock = [
    ...(input.proposeTask?.roster ? [input.proposeTask.roster] : []),
    ...(sections.length > 0 ? [`<context>\n${sections.join('\n')}\n</context>`] : [])
  ].join('\n\n') || null

  // 슬래시로 시작하면 조립 결과의 첫 글자도 '/'여야 CLI가 커맨드로 확장한다. 맥락과
  // 안내문을 뒤로 밀고 <task> 래퍼는 쓰지 않는다(FR-7). 앞 공백을 남겨 보내면 우리는
  // 슬래시로 보고 CLI는 아니라고 보므로, 판정한 것과 같은 trimStart된 문자열을 보낸다.
  //
  // 지시문의 `@`는 CLI에 그대로 가지 않는다 (FR-12) — 해석된 멘션은 `@`만 떼고(파일은 위 `<files>`에
  // 있다), 나머지는 claude가 펼치지 못하게 중화한다. 바꾸는 것은 `@` 한 글자라 슬래시 판정과
  // 위치는 그대로이고, `@`가 없으면 글자 하나 바뀌지 않는다.
  const userPrompt = rewriteMentions(input.userPrompt, new Set(input.resolvedMentions ?? []))
  const trimmedPrompt = userPrompt.trimStart()
  if (input.slashCommands && trimmedPrompt.startsWith('/')) {
    const slashParts = [trimmedPrompt]
    if (contextBlock) slashParts.push(contextBlock)
    slashParts.push(...guides(input))
    return slashParts.join('\n\n')
  }

  const parts: string[] = []
  if (contextBlock) parts.push(contextBlock)

  // userPrompt는 이스케이프하지 않는다. 사용자가 직접 쓴 지시이므로 그대로 전달한다.
  // 맥락 데이터만 이스케이프한다 — 4단계에서 agent가 create_memo로 쓴 내용도 거기 들어온다.
  parts.push(`<task>\n${userPrompt}\n</task>`)
  parts.push(...guides(input))

  return parts.join('\n\n')
}
