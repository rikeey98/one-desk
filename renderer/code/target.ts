import { repoOfConversation, rootOf, type Conversation } from '../conversation'
import { isWorktreeCwd, repoOfCwd } from '@shared/repoPath'
import type { Repo } from '@shared/models'

/** 코드 칸이 여는 repo, 또는 열 수 없는 이유 — 버튼의 비활성 `title`이 이것이다 */
export type PaneTarget = { repo: Repo } | { repo: null; reason: string }

/**
 * 코드 칸의 대상 repo (docs/sdlc/code-editor/ spec FR-6).
 *
 * 이어 가는 대화는 **뿌리 턴의 cwd**와 경로가 같은 등록 repo다 — 도크 목록의 구획·헤더의 repo 이름과 같은 판정
 * (`repoOfConversation`). 새 대화는 입력부의 작업 디렉토리 알약이 지금 고른 경로(`newCwd`)의 repo다.
 */
/**
 * 보는 대화가 그 repo의 **worktree**에서 도는가 (`docs/sdlc/delegated-issues/` FR-43). 코드 칸·터미널·그림은 repo 폴더를 보이므로
 * 그렇다고 말해야 한다 — 말하지 않으면 agent가 고친 파일을 칸에서 찾다가 "안 고쳐졌다"고 읽는다.
 *
 * 돌려주는 것은 그 worktree를 여는 데 쓸 이슈 id다(렌더러는 경로를 넘기지 않는다). 대화에 이슈가 없으면 열기 단추 없이 안내만 선다.
 */
export function worktreeNoteOf(conversation: Conversation | null, repo: Repo | null): { issueId: string | null } | null {
  if (!conversation || !repo) return null
  if (!isWorktreeCwd(rootOf(conversation).cwd, repo)) return null
  return { issueId: conversation.issue?.id ?? null }
}

export function paneTarget(conversation: Conversation | null, newCwd: string, repos: readonly Repo[]): PaneTarget {
  if (conversation) {
    const repo = repoOfConversation(conversation, repos)
    return repo ? { repo } : { repo: null, reason: '이 대화의 작업 디렉토리는 등록된 repo가 아닙니다' }
  }
  if (repos.length === 0) return { repo: null, reason: '먼저 repo를 등록하세요' }
  if (newCwd === '') return { repo: null, reason: '작업 디렉토리를 먼저 고르세요' }
  const repo = repoOfCwd(newCwd, repos)
  return repo ? { repo } : { repo: null, reason: '작업 디렉토리가 등록된 repo가 아닙니다' }
}
