import { esc } from './escape'

/** 홈 대화의 첫 턴에 싣는 repo 하나 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-10) */
export interface RosterRepo {
  id: string
  name: string
  workspaceName: string
  /** 설명, 비어 있으면 README의 첫머리 (FR-11) */
  about: string | null
  issues: RosterIssue[]
}
export interface RosterIssue { id: string; title: string; open: boolean; updatedAt: number }

export const ROSTER_MAX_CHARS = 12_000
export const ROSTER_ISSUES = 5
const TITLE_CHARS = 100
const ABOUT_CHARS = 300

const line = (text: string, chars: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return esc(flat.length > chars ? `${flat.slice(0, chars)}…` : flat)
}

/** 열린 것 먼저, 그 안에서 최근에 손댄 순. 끝난 이슈도 싣는다 — "정산은 batch에서 한다"를 알려 주는 단서가 거기 있다 */
function recent(issues: readonly RosterIssue[], count: number): RosterIssue[] {
  return [...issues].sort((a, b) => Number(b.open) - Number(a.open) || b.updatedAt - a.updatedAt).slice(0, count)
}

function entry(repo: RosterRepo, issueCount: number, withAbout: boolean): string {
  const about = withAbout && repo.about ? ` · ${line(repo.about, ABOUT_CHARS)}` : ''
  return [
    `- ${repo.id} · ${line(repo.workspaceName, TITLE_CHARS)}/${line(repo.name, TITLE_CHARS)}${about}`,
    // id는 열린 이슈에만 — existingIssueId로 줄 수 있는 것이 그것뿐이다
    ...recent(repo.issues, issueCount).map((i) => `    ${i.open ? `열린 이슈 ${i.id}` : '끝난 이슈'}: ${line(i.title, TITLE_CHARS)}`)
  ].join('\n')
}

/**
 * repo 목록 글. 넘치면 이슈 제목부터 줄이고(repo마다 같은 수로), 그다음 설명을 빼고, 그래도 넘치면 뒤의 repo를 빼며 그렇다고 말한다 —
 * 조용히 빼면 agent가 있는 것 전부를 봤다고 믿는다. repo가 없으면 null이다.
 */
export function buildRoster(repos: readonly RosterRepo[], maxChars = ROSTER_MAX_CHARS): string | null {
  if (repos.length === 0) return null
  const wrap = (entries: string[]) => `<repos>\n${entries.join('\n')}\n</repos>`
  for (let count = ROSTER_ISSUES; count >= 0; count -= 1) {
    const text = wrap(repos.map((r) => entry(r, count, true)))
    if (text.length <= maxChars) return text
  }
  const short = repos.map((r) => entry(r, 0, false))
  for (let kept = short.length; kept > 0; kept -= 1) {
    const rest = short.length - kept
    const text = wrap(rest > 0 ? [...short.slice(0, kept), `(repo ${rest}개는 싣지 못했다 — list_repos로 볼 것)`] : short)
    if (text.length <= maxChars) return text
  }
  return wrap(['(repo가 너무 많아 싣지 못했다 — list_repos로 볼 것)'])
}
