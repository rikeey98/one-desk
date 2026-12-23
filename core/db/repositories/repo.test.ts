import { describe, it, expect, beforeEach } from 'vitest'
import { makeTestDb } from './testing'
import { createWorkspaceRepository } from './workspace'
import { createRepoRepository } from './repo'
import { NotFoundError } from '../../errors'
import type { Database } from '../open'

describe('RepoRepository', () => {
  let db: Database
  let repos: ReturnType<typeof createRepoRepository>
  let workspaceId: string

  beforeEach(() => {
    db = makeTestDb()
    workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    repos = createRepoRepository(db)
  })

  it('workspace에 속한 repo만 반환한다', () => {
    const other = createWorkspaceRepository(db).create({ name: 'other' })
    repos.create({ workspaceId, name: 'api-server', path: '/tmp/api' })
    repos.create({ workspaceId: other.id, name: '남의것', path: '/tmp/x' })

    const list = repos.list(workspaceId)
    expect(list).toHaveLength(1)
    expect(list[0]?.name).toBe('api-server')
  })

  it('sortOrder, name 순으로 정렬한다', () => {
    repos.create({ workspaceId, name: 'zulu', path: '/tmp/z' })
    repos.create({ workspaceId, name: 'alpha', path: '/tmp/a' })
    expect(repos.list(workspaceId).map((r) => r.name)).toEqual(['alpha', 'zulu'])
  })

  it('workspace를 지우면 repo도 함께 사라진다', () => {
    repos.create({ workspaceId, name: 'api-server', path: '/tmp/api' })
    createWorkspaceRepository(db).remove(workspaceId)
    expect(repos.list(workspaceId)).toHaveLength(0)
  })
})

describe('RepoRepository.rename', () => {
  // workspace 쪽 짝과 같은 약속이다 — 한쪽만 고치면 두 화면이 다르게 동작한다.
  it('이름을 바꾸고 바뀐 행을 돌려준다', () => {
    const db = makeTestDb()
    const workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    const repos = createRepoRepository(db)
    const created = repos.create({ workspaceId, name: '옛 이름', path: '/tmp/a' })

    expect(repos.rename(created.id, '새 이름').name).toBe('새 이름')
    expect(repos.list(workspaceId).map((r) => r.name)).toEqual(['새 이름'])
  })

  it('앞뒤 공백을 떼어낸다', () => {
    const db = makeTestDb()
    const workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    const repos = createRepoRepository(db)
    const created = repos.create({ workspaceId, name: '이름', path: '/tmp/a' })

    expect(repos.rename(created.id, '  다듬은 이름  ').name).toBe('다듬은 이름')
  })

  it('빈 이름은 거부한다', () => {
    const db = makeTestDb()
    const workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    const repos = createRepoRepository(db)
    const created = repos.create({ workspaceId, name: '이름', path: '/tmp/a' })

    expect(() => repos.rename(created.id, '  ')).toThrow('이름은 비울 수 없습니다')
    expect(repos.list(workspaceId)[0]!.name).toBe('이름')
  })

  it('없는 id면 던진다', () => {
    const db = makeTestDb()
    expect(() => createRepoRepository(db).rename('없음', '이름')).toThrow('repo를 찾을 수 없습니다')
  })

  it('경로는 건드리지 않는다 — 이름만 바꾸는 것이 이 메서드의 약속이다', () => {
    const db = makeTestDb()
    const workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    const repos = createRepoRepository(db)
    const created = repos.create({ workspaceId, name: '이름', path: '/tmp/a' })

    expect(repos.rename(created.id, '새 이름').path).toBe(created.path)
  })
})

describe('RepoRepository.get', () => {
  it('id로 repo를 찾아 돌려준다', () => {
    const db = makeTestDb()
    const workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    const repos = createRepoRepository(db)
    const made = repos.create({ workspaceId, name: 'api-server', path: '/tmp/api' })

    expect(repos.get(made.id).path).toBe('/tmp/api')
  })

  it('없는 id는 NotFoundError를 던진다', () => {
    const db = makeTestDb()
    const repos = createRepoRepository(db)

    expect(() => repos.get('없음')).toThrow(NotFoundError)
  })
})

describe('RepoRepository.update', () => {
  let db: Database
  let repos: ReturnType<typeof createRepoRepository>
  let workspaceId: string

  beforeEach(() => {
    db = makeTestDb()
    workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    repos = createRepoRepository(db)
  })

  it('넘어온 필드만 고치고 바뀐 행을 돌려준다', () => {
    const made = repos.create({ workspaceId, name: 'api', path: '/tmp/api', description: '설명' })
    const row = repos.update(made.id, { description: '새 설명' })
    expect(row).toMatchObject({ name: 'api', path: '/tmp/api', description: '새 설명' })
  })

  it('경로를 바꾼다', () => {
    const made = repos.create({ workspaceId, name: 'api', path: '/tmp/api' })
    expect(repos.update(made.id, { path: '/srv/api' }).path).toBe('/srv/api')
    expect(repos.get(made.id).path).toBe('/srv/api')
  })

  it('빈 경로·빈 이름은 거부한다', () => {
    const made = repos.create({ workspaceId, name: 'api', path: '/tmp/api' })
    expect(() => repos.update(made.id, { path: '  ' })).toThrow('경로는 비울 수 없습니다')
    expect(() => repos.update(made.id, { name: '' })).toThrow('이름은 비울 수 없습니다')
    expect(repos.get(made.id)).toMatchObject({ name: 'api', path: '/tmp/api' })
  })

  it('없는 id는 NotFoundError다', () => {
    expect(() => repos.update('없음', { name: 'x' })).toThrow(NotFoundError)
  })

  // docs/sdlc/wsl-support/ FR-1·3 — claude 실행 환경은 repo의 속성이다
  it('agentEnv는 기본이 host이고 create가 받는다 (wsl-support FR-1·5)', () => {
    expect(repos.create({ workspaceId, name: 'api', path: '/tmp/api' }).agentEnv).toBe('host')
    const wsl = repos.create({ workspaceId, name: 'w', path: '\\\\wsl$\\Ubuntu\\home\\me\\w', agentEnv: 'wsl' })
    expect(wsl.agentEnv).toBe('wsl')
    expect(repos.get(wsl.id).agentEnv).toBe('wsl')
    expect(repos.list(workspaceId).map((r) => r.agentEnv).sort()).toEqual(['host', 'wsl'])
  })

  it('update는 agentEnv만 바꿀 수 있고 다른 필드는 그대로다 (wsl-support FR-3)', () => {
    const made = repos.create({ workspaceId, name: 'w', path: '\\\\wsl$\\Ubuntu\\home\\me\\w', description: '설명' })
    const row = repos.update(made.id, { agentEnv: 'wsl' })
    expect(row).toMatchObject({ name: 'w', path: made.path, description: '설명', agentEnv: 'wsl' })
    expect(repos.update(made.id, { description: '다른' }).agentEnv).toBe('wsl')
  })

  describe('준비 명령 (delegated-issues FR-6·FR-34)', () => {
    it('새 repo는 준비 명령이 없고 worktree 경로가 비어 있다', () => {
      const made = repos.create({ workspaceId, name: 'api', path: '/work/api' })
      expect(made).toMatchObject({ setupCommand: null, worktreePaths: [] })
      expect(repos.get(made.id)).toMatchObject({ setupCommand: null, worktreePaths: [] })
    })

    it('준비 명령을 저장하고 앞뒤 공백을 뗀다 — 다른 필드는 그대로다', () => {
      const made = repos.create({ workspaceId, name: 'api', path: '/work/api', description: '설명' })
      const row = repos.update(made.id, { setupCommand: '  pnpm install  ' })
      expect(row).toMatchObject({ setupCommand: 'pnpm install', name: 'api', path: '/work/api', description: '설명' })
      expect(repos.get(made.id).setupCommand).toBe('pnpm install')
    })

    it('빈 문자열과 null은 "없음"으로 저장한다', () => {
      const made = repos.create({ workspaceId, name: 'api', path: '/work/api' })
      repos.update(made.id, { setupCommand: 'pnpm install' })
      expect(repos.update(made.id, { setupCommand: '   ' }).setupCommand).toBeNull()
      repos.update(made.id, { setupCommand: 'pnpm install' })
      expect(repos.update(made.id, { setupCommand: null }).setupCommand).toBeNull()
    })

    it('줄바꿈이 든 명령은 거부한다 — 셸에 그대로 넘기는 값이라 둘째 명령이 된다', () => {
      const made = repos.create({ workspaceId, name: 'api', path: '/work/api' })
      expect(() => repos.update(made.id, { setupCommand: 'pnpm install\nrm -rf x' })).toThrow('한 줄')
      expect(() => repos.update(made.id, { setupCommand: 'a\r\nb' })).toThrow('한 줄')
      expect(repos.get(made.id).setupCommand).toBeNull()
    })

    it('1,000자를 넘으면 거부한다', () => {
      const made = repos.create({ workspaceId, name: 'api', path: '/work/api' })
      expect(repos.update(made.id, { setupCommand: 'x'.repeat(1000) }).setupCommand).toHaveLength(1000)
      expect(() => repos.update(made.id, { setupCommand: 'x'.repeat(1001) })).toThrow('1000자')
    })

    it('준비 명령을 넘기지 않은 저장은 그것을 건드리지 않는다', () => {
      const made = repos.create({ workspaceId, name: 'api', path: '/work/api' })
      repos.update(made.id, { setupCommand: 'pnpm install' })
      expect(repos.update(made.id, { name: 'api2' }).setupCommand).toBe('pnpm install')
      expect(repos.rename(made.id, 'api3').setupCommand).toBe('pnpm install')
    })
  })
})
