import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { makeTestDb } from '../db/repositories/testing'
import { createWorkspaceRepository } from '../db/repositories/workspace'
import { createRepoRepository } from '../db/repositories/repo'
import { createIssueRepository } from '../db/repositories/issue'
import { createRunRepository } from '../db/repositories/run'
import { createDelegationRepository } from '../db/repositories/delegation'
import { createWorktreeRepository } from '../db/repositories/worktree'
import { createProposalRepository } from '../db/repositories/proposal'
import { createTaskService, NEEDS_POLICY, type TaskServiceDeps } from './hand'
import { IDLE_LIMIT_ONE, IDLE_NO_MODEL } from '../delegations/service'
import type { HandInput, ItemChange } from '@shared/models'

/** 할 일을 이슈로 만들어 맡기기 (docs/sdlc/home-dispatch/ dispatch FR-19·20) */

let f: ReturnType<typeof fixture>
let notified: ItemChange[]
let git: { isGit: boolean; head: string | null; before?: () => void }
let hasModel: boolean
let queueLimit: number

function fixture() {
  const db = makeTestDb()
  const workspaces = createWorkspaceRepository(db)
  const repos = createRepoRepository(db)
  const issues = createIssueRepository(db)
  const delegations = createDelegationRepository(db)
  const proposals = createProposalRepository(db, () => {})
  const worktrees = createWorktreeRepository(db)
  const home = workspaces.ensureHome().id
  const ws = workspaces.create({ name: '회사' }).id
  const api = repos.create({ workspaceId: ws, name: 'api', path: '/work/api' }).id
  const web = repos.create({ workspaceId: ws, name: 'web', path: '/work/web' }).id
  const rootRunId = createRunRepository(db).create({
    workspaceId: home, agentKind: 'claude-code', model: null, effort: null, cwd: '/home', permission: 'read_only',
    userPrompt: '할 일', assembledPrompt: '', logPath: '/tmp/x', context: []
  }).id
  const deps: TaskServiceDeps = {
    db, issues, repos, workspaces, delegations, proposals, worktrees,
    git: { isGit: async () => { git.before?.(); return git.isGit }, headOf: async () => git.head },
    hasModel: () => hasModel, queueLimit: () => queueLimit,
    notify: (c) => { notified.push(c) }, now: () => 100, platform: 'linux'
  }
  return { db, workspaces, repos, issues, delegations, proposals, worktrees, home, ws, api, web, rootRunId, service: createTaskService(deps) }
}

beforeEach(() => {
  notified = []; git = { isGit: true, head: 'abc' }; hasModel = true; queueLimit = 3
  f = fixture()
  f.delegations.setPolicy(f.ws, { enabled: true, permission: 'full' }, 1)
})
afterEach(() => { f.db.$client.close() })

const input = (over: Partial<HandInput> = {}): HandInput =>
  ({ title: '세션 30분', body: '로그인 유지', repoId: f.api, existingIssueId: null, delegate: true, enableWorkspace: false, ...over })
const propose = () => f.proposals.createTaskProposal({
  workspaceId: f.home, rootRunId: f.rootRunId, runId: f.rootRunId,
  payload: { title: 'agent의 제목', body: 'agent의 본문', candidates: [{ repoId: f.api, reason: '' }], confident: true, existingIssueId: null, result: null }
}).id
/** 아무것도 쓰이지 않았다 — 거부는 이래야 한다 */
function untouched(proposalId?: string) {
  expect(f.issues.list({ workspaceId: f.ws })).toEqual([])
  expect(f.delegations.list(null)).toEqual([])
  expect(notified).toEqual([])
  if (proposalId) expect(f.proposals.get(proposalId).status).toBe('pending')
}

describe('맡기기', () => {
  it('이슈 · 맡김 · 제안을 함께 쓰고 종류마다 한 번 알린다', async () => {
    const id = propose()
    const { issueId } = await f.service.hand(input(), id)
    expect(f.issues.get(issueId)).toMatchObject({ workspaceId: f.ws, title: '세션 30분', body: '로그인 유지', repoIds: [f.api], status: 'open' })
    expect(f.delegations.ofIssue(issueId)).toMatchObject({ stage: 'queued', workspaceId: f.ws })
    expect(f.proposals.get(id)).toMatchObject({ status: 'accepted', payload: { result: { issueId, delegated: true } } })
    expect(notified).toEqual([
      { workspaceId: f.ws, kind: 'issue' }, { workspaceId: f.ws, kind: 'delegation' }, { workspaceId: f.home, kind: 'proposal' }
    ])
  })

  it('같은 제안을 두 번 누르면 이슈는 하나다 — git을 기다리는 사이에 겹쳐도', async () => {
    const id = propose()
    const both = await Promise.allSettled([f.service.hand(input(), id), f.service.hand(input(), id)])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(f.issues.list({ workspaceId: f.ws })).toHaveLength(1)
    await expect(f.service.hand(input(), id)).rejects.toThrow('이미 처리된 제안입니다')
  })

  it('자동 실행이 꺼져 있으면 거부하고, 켜고 맡기기는 권한을 그대로 둔 채 켠다', async () => {
    f.delegations.setPolicy(f.ws, { enabled: false, permission: 'full' }, 2)
    await expect(f.service.hand(input(), null)).rejects.toThrow(NEEDS_POLICY)
    untouched()
    await f.service.hand(input({ enableWorkspace: true }), null)
    expect(f.delegations.policy(f.ws)).toMatchObject({ enabled: true, permission: 'full' })
  })

  it.each<[string, () => void, string]>([
    ['git이 아닌 repo', () => { git.isGit = false }, 'git repo가 아닙니다: api'],
    ['커밋이 없는 repo', () => { git.head = null }, '커밋이 하나도 없는 repo입니다: api'],
    ['자동 모델이 없음', () => { hasModel = false }, IDLE_NO_MODEL],
    ['동시 실행 상한이 1', () => { queueLimit = 1 }, IDLE_LIMIT_ONE]
  ])('%s이면 아무것도 쓰지 않고 까닭을 던진다', async (_name, arrange, reason) => {
    const id = propose()
    arrange()
    await expect(f.service.hand(input(), id)).rejects.toThrow(reason)
    untouched(id)
  })

  it('이슈로만 만들기는 맡길 수 없는 repo에서도 된다 — 자동 실행을 켜지 않는다', async () => {
    git.isGit = false; hasModel = false
    f.delegations.setPolicy(f.ws, { enabled: false, permission: 'edit' }, 2)
    const id = propose()
    const { issueId, delegated } = await f.service.hand(input({ delegate: false, enableWorkspace: true }), id)
    expect(delegated).toBe(false)
    expect(f.delegations.ofIssue(issueId)).toBeNull()
    expect(f.delegations.policy(f.ws).enabled).toBe(false)
    expect(f.proposals.get(id)).toMatchObject({ payload: { result: { issueId, delegated: false } } })
    expect(notified.map((c) => c.kind)).toEqual(['issue', 'proposal'])
  })

  it.each([['', '제목이 비었습니다'], ['a\nb', '제목은 한 줄이어야 합니다'], ['가'.repeat(201), '제목은 200자를 넘을 수 없습니다']])(
    '제목 %j은 받지 않는다', async (title, reason) => {
      await expect(f.service.hand(input({ title }), null)).rejects.toThrow(reason)
      untouched()
    })
})

describe('이미 있는 이슈 (§0의 10)', () => {
  const existing = (over: { body?: string; repoIds?: string[] } = {}) => f.issues.create({ workspaceId: f.ws, title: '세션 만료', ...over })

  it('비어 있는 칸만 채워 그것을 맡긴다 — 제목도 적힌 본문도 덮지 않는다', async () => {
    const blank = existing()
    await f.service.hand(input({ existingIssueId: blank.id }), null)
    expect(f.issues.get(blank.id)).toMatchObject({ title: '세션 만료', body: '로그인 유지', repoIds: [f.api] })
    const written = existing({ body: '사람의 글', repoIds: [f.web] })
    await f.service.hand(input({ existingIssueId: written.id, repoId: f.web }), null)
    expect(f.issues.get(written.id)).toEqual(written)
    expect(f.issues.list({ workspaceId: f.ws })).toHaveLength(2)
    expect(f.delegations.list(null)).toHaveLength(2)
  })

  it('git을 기다리는 사이 사람이 고친 것을 옛 값으로 덮지 않는다', async () => {
    const during = (change: () => void) => { git.before = () => { git.before = undefined; change() } }
    const blank = existing()
    during(() => { f.issues.update({ id: blank.id, body: '방금 쓴 글' }) })
    await f.service.hand(input({ existingIssueId: blank.id }), null)
    expect(f.issues.get(blank.id)).toMatchObject({ body: '방금 쓴 글', repoIds: [f.api] })

    const done = existing({ body: '글', repoIds: [f.api] })
    during(() => { f.issues.update({ id: done.id, status: 'done' }) })
    await expect(f.service.hand(input({ existingIssueId: done.id }), null)).rejects.toThrow('이미 완료한 이슈입니다')
    const moved = existing({ body: '글' })
    during(() => { f.issues.update({ id: moved.id, repoIds: [f.web] }) })
    await expect(f.service.hand(input({ existingIssueId: moved.id }), null)).rejects.toThrow('이 이슈의 repo는 web입니다')
    expect(f.issues.get(moved.id).repoIds).toEqual([f.web])
    expect(f.delegations.list(null).map((d) => d.issueId)).toEqual([blank.id])
  })

  it('다른 repo · 여러 repo · 다른 workspace · 완료 · 이미 맡긴 이슈는 거부한다', async () => {
    const other = f.workspaces.create({ name: '개인' }).id
    const blog = f.repos.create({ workspaceId: other, name: 'blog', path: '/work/blog' }).id
    const hand = (id: string, over: Partial<HandInput> = {}) => f.service.hand(input({ existingIssueId: id, ...over }), null)
    await expect(hand(existing({ repoIds: [f.web] }).id)).rejects.toThrow('이 이슈의 repo는 web입니다')
    await expect(hand(existing({ repoIds: [f.web, f.api] }).id)).rejects.toThrow('repo 태그가 2개인 이슈입니다')
    await expect(hand(existing().id, { repoId: blog })).rejects.toThrow('다른 워크스페이스')
    const done = existing({ repoIds: [f.api] })
    f.issues.update({ id: done.id, status: 'done' })
    await expect(hand(done.id)).rejects.toThrow('이미 완료한 이슈입니다')
    const taken = existing({ repoIds: [f.api], body: '글' })
    f.delegations.create({ workspaceId: f.ws, issueId: taken.id }, 1)
    await expect(hand(taken.id)).rejects.toThrow('이미 맡긴 이슈입니다')
    expect(notified).toEqual([])
  })
})

describe('맡길 수 있는 곳', () => {
  it('workspace마다의 자동 실행과 repo마다의 까닭 · 마지막으로 맡긴 때를 준다. 홈은 없다', () => {
    const other = f.workspaces.create({ name: '개인' }).id
    f.repos.create({ workspaceId: other, name: '뿌리', path: '/' })
    for (let i = 0; i < 3; i += 1) f.delegations.recordResult(f.ws, 'failed', 2)
    f.worktrees.open({ workspaceId: f.ws, repoId: f.api, issueId: 'i1', path: '/w/1', branch: 'b1', baseCommit: 'c' }, 50)
    f.worktrees.open({ workspaceId: f.ws, repoId: f.api, issueId: 'i2', path: '/w/2', branch: 'b2', baseCommit: 'c' }, 40)
    const at = { workspaceId: f.ws, workspaceName: '회사', auto: 'stopped', reason: null }
    expect(f.service.targets()).toEqual({
      blocked: null,
      repos: [
        expect.objectContaining({ name: '뿌리', workspaceName: '개인', auto: 'off', reason: expect.stringContaining('드라이브 뿌리') }),
        { repoId: f.api, name: 'api', ...at, lastDelegatedAt: 50 },
        { repoId: f.web, name: 'web', ...at, lastDelegatedAt: null }
      ]
    })
    queueLimit = 1
    expect(f.service.targets().blocked).toBe('limit')
    hasModel = false
    expect(f.service.targets().blocked).toBe('model')
  })

  it('고른 repo는 git까지 묻는다', async () => {
    expect(await f.service.repoReason(f.api)).toBeNull()
    git.isGit = false
    expect(await f.service.repoReason(f.api)).toBe('git repo가 아닙니다: api')
  })
})
