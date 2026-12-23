import { describe, it, expect } from 'vitest'
import { isWorktreeCwd, pathKey, repoOfCwd } from './repoPath'

const api = { id: 'api', path: '/work/api', worktreePaths: [] as string[] }
const web = { id: 'web', path: 'C:\\work\\web', worktreePaths: [] as string[] }
const repos = [api, web]

describe('repoOfCwd', () => {
  it('경로로 repo 찾기는 한 함수다 — 도크 구획·코드 칸·인박스 묶음·홈 요약이 같이 쓴다 (inbox-views NFR-2)', () => {
    expect(repoOfCwd('/work/api/', repos)).toBe(api)
    expect(repoOfCwd('c:/WORK/web\\', repos)).toBe(web)
    // posix 경로는 대소문자가 다르면 다른 디렉토리다
    expect(repoOfCwd('/work/API', repos)).toBeNull()
    expect(repoOfCwd('/work/api', [])).toBeNull()
  })

  it('WSL UNC의 두 접두사는 같은 폴더다 — `\\\\wsl.localhost\\U\\a`와 `\\\\wsl$\\U\\a` (wsl-support §4의 9)', () => {
    const wsl = { id: 'wsl', path: '\\\\wsl$\\Ubuntu\\home\\me\\proj', worktreePaths: [] }
    const all = [...repos, wsl]
    expect(repoOfCwd('\\\\wsl.localhost\\Ubuntu\\home\\me\\proj', all)).toBe(wsl)
    expect(repoOfCwd('\\\\WSL$\\Ubuntu\\home\\me\\proj\\', all)).toBe(wsl)
    // Linux 경로 부분은 대소문자가 다르면 다른 디렉토리다 — Windows 규칙으로 접지 않는다
    expect(repoOfCwd('\\\\wsl$\\Ubuntu\\home\\me\\PROJ', all)).toBeNull()
  })
})

describe('repoOfCwd — 맡긴 이슈의 worktree (delegated-issues FR-9)', () => {
  const apiWt = { id: 'api', path: '/work/api', worktreePaths: ['/work/.one-desk-worktrees/api/1a2b3c4d', '/work/.one-desk-worktrees/api/99887766'] }
  const webWt = { id: 'web', path: 'C:\\work\\web', worktreePaths: ['C:\\work\\.one-desk-worktrees\\web\\aabbccdd'] }
  const all = [apiWt, webWt]

  it('worktree 경로는 그것을 가른 repo다', () => {
    expect(repoOfCwd('/work/.one-desk-worktrees/api/1a2b3c4d', all)).toBe(apiWt)
    expect(repoOfCwd('/work/.one-desk-worktrees/api/99887766', all)).toBe(apiWt)
  })

  it('다른 repo의 worktree는 그 다른 repo다', () => {
    expect(repoOfCwd('C:\\work\\.one-desk-worktrees\\web\\aabbccdd', all)).toBe(webWt)
  })

  it('경로 비교 규칙은 repo 경로와 같다 — 끝 구분자, Windows의 대소문자와 구분자', () => {
    expect(repoOfCwd('/work/.one-desk-worktrees/api/1a2b3c4d/', all)).toBe(apiWt)
    expect(repoOfCwd('c:/WORK/.one-desk-worktrees/web/AABBCCDD', all)).toBe(webWt)
    expect(repoOfCwd('/work/.one-desk-worktrees/API/1a2b3c4d', all)).toBeNull()
  })

  it('어느 repo의 것도 아닌 worktree 폴더는 null이다', () => {
    expect(repoOfCwd('/work/.one-desk-worktrees/api/00000000', all)).toBeNull()
  })

  it('worktree 폴더를 따로 repo로 등록해 두었으면 그 등록이 이긴다', () => {
    const registered = { id: 'wt', path: '/work/.one-desk-worktrees/api/1a2b3c4d', worktreePaths: [] }
    expect(repoOfCwd('/work/.one-desk-worktrees/api/1a2b3c4d', [apiWt, registered])).toBe(registered)
  })
})

describe('isWorktreeCwd (delegated-issues FR-43)', () => {
  const repo = { path: '/work/api', worktreePaths: ['/work/.one-desk-worktrees/api/1a2b3c4d'] }

  it('repo 폴더 자신은 worktree가 아니다', () => {
    expect(isWorktreeCwd('/work/api', repo)).toBe(false)
    expect(isWorktreeCwd('/work/api/', repo)).toBe(false)
  })

  it('그 repo의 worktree 경로면 참이다', () => {
    expect(isWorktreeCwd('/work/.one-desk-worktrees/api/1a2b3c4d/', repo)).toBe(true)
  })

  it('모르는 경로는 거짓이다', () => {
    expect(isWorktreeCwd('/elsewhere', repo)).toBe(false)
  })
})

describe('pathKey', () => {
  it('Windows 경로는 구분자와 대소문자를 접고 posix는 그대로다', () => {
    expect(pathKey('C:/Work/Web/')).toBe('c:\\work\\web')
    expect(pathKey('/work/API/')).toBe('/work/API')
  })
})
