import type { Issue, Repo } from '@shared/models'
import { worktreePathOf } from '../worktrees/path'

/** git에 묻는 둘 — worktree 서비스가 준다. 앞의 조건에서 걸리면 부르지 않는다 */
export interface EligibilityProbe {
  isGit(repo: Repo): Promise<boolean>
  headOf(repo: Repo): Promise<string | null>
}

export type Eligibility =
  | { ok: true; repo: Repo }
  | { ok: false; reason: string }

/**
 * 이 이슈를 맡길 수 있는가 (`docs/sdlc/delegated-issues/` spec FR-6). **맡길 때와 꺼낼 때가 이 한 함수를 쓴다** — 판정이 두 곳이면
 * 맡길 때는 되던 이슈가 꺼낼 때 다른 까닭으로 막힌다. 화면은 미리 막지 않고 여기서 돌려준 까닭을 보인다.
 *
 * 순서가 곧 규칙이다 — 앞의 다섯은 값만 보고, 뒤의 둘만 git을 부른다.
 */
export async function checkEligible(
  issue: Pick<Issue, 'status' | 'body' | 'repoIds'>,
  repos: readonly Repo[],
  probe: EligibilityProbe,
  platform: NodeJS.Platform
): Promise<Eligibility> {
  const no = (reason: string): Eligibility => ({ ok: false, reason })
  if (issue.status === 'done') return no('이미 완료한 이슈입니다')
  if (issue.body.trim() === '') return no('본문이 비어 있습니다 — 무엇을 할지 적어 주세요')
  if (issue.repoIds.length !== 1) return no(`repo 태그가 정확히 하나여야 합니다 (지금 ${issue.repoIds.length}개)`)
  const repo = repos.find((r) => r.id === issue.repoIds[0])
  if (!repo) return no('태그한 repo를 찾을 수 없습니다')
  if (repo.agentEnv === 'wsl') return no('WSL repo의 이슈는 아직 맡길 수 없습니다')
  if (worktreePathOf(repo.path, 'x', platform) === null) return no('repo가 드라이브 뿌리에 있어 worktree를 둘 자리가 없습니다')
  if (!await probe.isGit(repo)) return no(`git repo가 아닙니다: ${repo.name}`)
  if (await probe.headOf(repo) === null) return no(`커밋이 하나도 없는 repo입니다: ${repo.name}`)
  return { ok: true, repo }
}
