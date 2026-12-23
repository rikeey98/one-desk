import { posix, win32 } from 'node:path'

/** repo 옆에 worktree를 모으는 폴더 (`docs/sdlc/delegated-issues/` spec FR-12) */
export const WORKTREES_DIR = '.one-desk-worktrees'
const SHORT = 8
const LONG = 12

/**
 * worktree 폴더와 브랜치에 쓰는 이슈 id의 앞부분. 같은 repo에서 앞 8자리가 같은 **다른** 이슈의 worktree가 이미 있으면 12자리다 —
 * UUID라 사실상 일어나지 않지만, 일어났을 때 조용히 남의 브랜치에 붙지 않게 한다.
 */
export function shortIdOf(issueId: string, takenByOthers: ReadonlySet<string>): string {
  const short = issueId.slice(0, SHORT)
  return takenByOthers.has(short) ? issueId.slice(0, LONG) : short
}

export function branchOf(shortId: string): string {
  return `one-desk/${shortId}`
}

/**
 * `<repo의 부모>/.one-desk-worktrees/<repo 폴더 이름>/<짧은 id>`. repo가 드라이브 뿌리(`D:\`·`/`)면 둘 자리가 없어 null이다.
 *
 * 경로 규칙은 **platform 인자로** 고른다 — 기본 `join`은 실행 중인 OS를 따라, 개발 장비에서 다른 쪽 규칙을 검증할 수 없다
 * (CLAUDE.md의 `node:path` 함정).
 */
export function worktreePathOf(repoPath: string, shortId: string, platform: NodeJS.Platform): string | null {
  const p = platform === 'win32' ? win32 : posix
  const self = p.normalize(repoPath)
  const parent = p.dirname(self)
  const name = p.basename(self)
  // 뿌리의 dirname은 자기 자신이고 이름이 없다
  if (name === '' || trimSep(parent, p.sep) === trimSep(self, p.sep)) return null
  return p.join(parent, WORKTREES_DIR, name, shortId)
}

function trimSep(path: string, sep: string): string {
  let end = path.length
  while (end > 1 && path[end - 1] === sep) end--
  return path.slice(0, end)
}
