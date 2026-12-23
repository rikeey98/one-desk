import { describe, it, expect } from 'vitest'
import { branchOf, shortIdOf, worktreePathOf } from './path'

const ISSUE = '1a2b3c4d-5e6f-7a8b-9c0d-112233445566'

describe('shortIdOf · branchOf (spec FR-12)', () => {
  it('이슈 id의 앞 8자리다', () => {
    expect(shortIdOf(ISSUE, new Set())).toBe('1a2b3c4d')
    expect(branchOf('1a2b3c4d')).toBe('one-desk/1a2b3c4d')
  })

  it('같은 repo에서 다른 이슈가 그 8자리를 쓰고 있으면 12자리다', () => {
    expect(shortIdOf(ISSUE, new Set(['1a2b3c4d']))).toBe('1a2b3c4d-5e6')
  })

  it('다른 8자리는 상관없다', () => {
    expect(shortIdOf(ISSUE, new Set(['ffffffff']))).toBe('1a2b3c4d')
  })
})

describe('worktreePathOf (spec FR-12)', () => {
  it('Windows — repo 옆 .one-desk-worktrees 아래 repo 폴더 이름과 짧은 id다', () => {
    expect(worktreePathOf('D:\\Workspace\\one-desk', '1a2b3c4d', 'win32'))
      .toBe('D:\\Workspace\\.one-desk-worktrees\\one-desk\\1a2b3c4d')
  })

  it('posix', () => {
    expect(worktreePathOf('/home/me/src/api', '1a2b3c4d', 'linux'))
      .toBe('/home/me/src/.one-desk-worktrees/api/1a2b3c4d')
  })

  it('끝 구분자가 붙어 있어도 같다', () => {
    expect(worktreePathOf('D:\\Workspace\\one-desk\\', '1a2b3c4d', 'win32'))
      .toBe('D:\\Workspace\\.one-desk-worktrees\\one-desk\\1a2b3c4d')
    expect(worktreePathOf('/home/me/src/api/', '1a2b3c4d', 'linux'))
      .toBe('/home/me/src/.one-desk-worktrees/api/1a2b3c4d')
  })

  it('한글과 공백이 든 이름을 그대로 쓴다', () => {
    expect(worktreePathOf('D:\\작업 폴더\\내 repo', '1a2b3c4d', 'win32'))
      .toBe('D:\\작업 폴더\\.one-desk-worktrees\\내 repo\\1a2b3c4d')
  })

  it('부모가 드라이브 뿌리인 repo는 뿌리 바로 아래에 둔다', () => {
    expect(worktreePathOf('D:\\repo', '1a2b3c4d', 'win32')).toBe('D:\\.one-desk-worktrees\\repo\\1a2b3c4d')
    expect(worktreePathOf('/repo', '1a2b3c4d', 'linux')).toBe('/.one-desk-worktrees/repo/1a2b3c4d')
  })

  it('repo가 드라이브 뿌리면 둘 자리가 없다', () => {
    expect(worktreePathOf('D:\\', '1a2b3c4d', 'win32')).toBeNull()
    expect(worktreePathOf('/', '1a2b3c4d', 'linux')).toBeNull()
  })

  it('UNC 공유의 뿌리도 둘 자리가 없고, 그 아래 폴더는 된다', () => {
    expect(worktreePathOf('\\\\server\\share', '1a2b3c4d', 'win32')).toBeNull()
    expect(worktreePathOf('\\\\server\\share\\repo', '1a2b3c4d', 'win32'))
      .toBe('\\\\server\\share\\.one-desk-worktrees\\repo\\1a2b3c4d')
  })

  it('실행 중인 OS가 아니라 넘긴 platform의 규칙을 쓴다', () => {
    // posix 규칙에서 역슬래시는 구분자가 아니다 — 이름의 일부다
    expect(worktreePathOf('/srv/a\\b', '1a2b3c4d', 'linux')).toBe('/srv/.one-desk-worktrees/a\\b/1a2b3c4d')
  })
})
