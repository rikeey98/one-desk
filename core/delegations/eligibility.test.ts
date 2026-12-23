import { describe, it, expect, vi } from 'vitest'
import { checkEligible, type EligibilityProbe } from './eligibility'
import type { Issue, Repo } from '@shared/models'

const REPO: Repo = {
  id: 'r1', workspaceId: 'w1', name: 'api', path: '/work/api', description: null, sortOrder: 0, agentEnv: 'host',
  setupCommand: null, worktreePaths: [], createdAt: 0
}
const issue = (over: Partial<Pick<Issue, 'status' | 'body' | 'repoIds'>> = {}) => ({
  status: 'open' as const, body: '할 일', repoIds: ['r1'], ...over
})
const probe = (over: Partial<EligibilityProbe> = {}): EligibilityProbe & { isGit: ReturnType<typeof vi.fn>; headOf: ReturnType<typeof vi.fn> } => ({
  isGit: vi.fn(over.isGit ?? (async () => true)),
  headOf: vi.fn(over.headOf ?? (async () => 'abc'))
})

describe('checkEligible (delegated-issues FR-6)', () => {
  it('본문이 있고 repo 태그가 하나인 열린 이슈는 맡길 수 있다 — 그 repo를 돌려준다', async () => {
    expect(await checkEligible(issue(), [REPO], probe(), 'linux')).toEqual({ ok: true, repo: REPO })
    expect(await checkEligible(issue({ status: 'doing' }), [REPO], probe(), 'linux')).toEqual({ ok: true, repo: REPO })
  })

  it('완료한 이슈는 맡길 수 없다', async () => {
    expect(await checkEligible(issue({ status: 'done' }), [REPO], probe(), 'linux'))
      .toEqual({ ok: false, reason: '이미 완료한 이슈입니다' })
  })

  it('본문이 비었거나 공백뿐이면 맡길 수 없다', async () => {
    const reason = '본문이 비어 있습니다 — 무엇을 할지 적어 주세요'
    expect(await checkEligible(issue({ body: '' }), [REPO], probe(), 'linux')).toEqual({ ok: false, reason })
    expect(await checkEligible(issue({ body: '  \n\t ' }), [REPO], probe(), 'linux')).toEqual({ ok: false, reason })
  })

  it('repo 태그가 없거나 둘 이상이면 맡길 수 없다 — 개수를 말한다', async () => {
    expect(await checkEligible(issue({ repoIds: [] }), [REPO], probe(), 'linux'))
      .toEqual({ ok: false, reason: 'repo 태그가 정확히 하나여야 합니다 (지금 0개)' })
    expect(await checkEligible(issue({ repoIds: ['r1', 'r2'] }), [REPO], probe(), 'linux'))
      .toEqual({ ok: false, reason: 'repo 태그가 정확히 하나여야 합니다 (지금 2개)' })
  })

  it('WSL repo는 아직 맡길 수 없다', async () => {
    const wsl = { ...REPO, agentEnv: 'wsl' as const }
    expect(await checkEligible(issue(), [wsl], probe(), 'win32'))
      .toEqual({ ok: false, reason: 'WSL repo의 이슈는 아직 맡길 수 없습니다' })
  })

  it('repo가 드라이브 뿌리면 worktree를 둘 자리가 없다', async () => {
    expect(await checkEligible(issue(), [{ ...REPO, path: '/' }], probe(), 'linux'))
      .toEqual({ ok: false, reason: 'repo가 드라이브 뿌리에 있어 worktree를 둘 자리가 없습니다' })
  })

  it('git repo가 아니면 맡길 수 없다 — repo 이름을 말한다', async () => {
    expect(await checkEligible(issue(), [REPO], probe({ isGit: async () => false }), 'linux'))
      .toEqual({ ok: false, reason: 'git repo가 아닙니다: api' })
  })

  it('커밋이 하나도 없는 repo는 맡길 수 없다', async () => {
    expect(await checkEligible(issue(), [REPO], probe({ headOf: async () => null }), 'linux'))
      .toEqual({ ok: false, reason: '커밋이 하나도 없는 repo입니다: api' })
  })

  it('순서가 규칙이다 — 값으로 걸리면 git을 부르지 않는다', async () => {
    const p = probe()
    await checkEligible(issue({ status: 'done', body: '', repoIds: [] }), [REPO], p, 'linux')
    await checkEligible(issue({ body: '' }), [REPO], p, 'linux')
    await checkEligible(issue({ repoIds: ['r1', 'r2'] }), [REPO], p, 'linux')
    await checkEligible(issue(), [{ ...REPO, agentEnv: 'wsl' }], p, 'win32')
    await checkEligible(issue(), [{ ...REPO, path: '/' }], p, 'linux')

    expect(p.isGit).not.toHaveBeenCalled()
    expect(p.headOf).not.toHaveBeenCalled()
  })

  it('git이 아니면 HEAD를 묻지 않는다', async () => {
    const p = probe({ isGit: async () => false })
    await checkEligible(issue(), [REPO], p, 'linux')
    expect(p.headOf).not.toHaveBeenCalled()
  })

  it('태그한 repo가 목록에 없으면 맡길 수 없다', async () => {
    expect(await checkEligible(issue({ repoIds: ['없는-repo'] }), [REPO], probe(), 'linux'))
      .toEqual({ ok: false, reason: '태그한 repo를 찾을 수 없습니다' })
  })
})
