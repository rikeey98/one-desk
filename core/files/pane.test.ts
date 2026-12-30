import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createFileService } from './service'
import { SKIPPED_DIRS, walkFiles } from './walk'
import type { Repo } from '@shared/models'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'one-desk-pane-'))
  dirs.push(dir)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}

function serviceFor(path: string) {
  const repo: Repo = {
    id: 'r1', workspaceId: 'w1', name: 'api', path, description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0
  }
  return { repo, service: createFileService({ getRepo: () => repo }) }
}
const IN = { workspaceId: 'w1', repoId: 'r1' }

describe('git이 아닌 폴더 (docs/sdlc/folder-view/)', () => {
  const files = { 'notes/a.md': 'a', '.env': 'KEY=1\n', 'dist/app.js': 'x', 'node_modules/x/i.js': 'x', '.svn/entries': 'x' }

  it('폴더를 직접 훑어 보이고, 받아 온 의존성과 버전 관리 폴더만 뺀다 (FR-1·6)', async () => {
    const { service } = serviceFor(folder(files))
    const tree = await service.tree(IN)
    expect(tree).toMatchObject({ ok: true, readOnly: 'git 저장소가 아니라 읽기 전용입니다', ignored: [], truncated: false })
    expect((tree as { files: string[] }).files.sort()).toEqual(['.env', 'dist/app.js', 'notes/a.md'])
  })

  it('열리지만 읽기 전용이고, 저장은 core가 거부한다 (FR-3)', async () => {
    const dir = folder(files)
    const { service } = serviceFor(dir)
    const opened = await service.open({ ...IN, path: 'notes/a.md' })
    expect(opened).toMatchObject({ ok: true, text: 'a', readOnly: 'git 저장소가 아니라 읽기 전용입니다' })
    expect(await service.save({ ...IN, path: 'notes/a.md', content: 'b', expectedHash: (opened as { hash: string }).hash }))
      .toMatchObject({ ok: false, reason: expect.stringMatching(/^git 저장소가 아니라/) })
    expect(readFileSync(join(dir, 'notes/a.md'), 'utf8')).toBe('a')
  })

  it('git init을 하면 새로고침부터 고칠 수 있다 (FR-9)', async () => {
    const dir = folder({ 'a.md': 'a' })
    const { service } = serviceFor(dir)
    await service.tree(IN)
    execFileSync('git', ['init', '-q'], { cwd: dir })
    expect(await service.tree({ ...IN, fresh: true })).toEqual({ ok: true, files: ['a.md'], ignored: [], readOnly: null, truncated: false })
    expect(await service.open({ ...IN, path: 'a.md' })).toMatchObject({ ok: true, readOnly: null })
  })

  it('없는 폴더면 이유를 준다', async () => {
    const { service } = serviceFor(join(folder({}), '없음'))
    expect(await service.tree(IN)).toMatchObject({ ok: false })
  })
})

describe('git이 무시하는 파일 (FR-2·3)', () => {
  function gitFolder(): string {
    const dir = folder({
      '.gitignore': '.env\nlogs/\nnode_modules/\ndist/\n', 'src/a.ts': 'a', 'src/.env': 'S=2\n', '.env': 'S=1\n',
      'logs/2026/run.log': 'l', 'node_modules/x/i.js': 'x', 'dist/app.js': 'x'
    })
    execFileSync('git', ['init', '-q'], { cwd: dir })
    return dir
  }

  it('트리에 서고 무시됐다고 표시한다 — 의존성과 빌드 산출물, .git은 없다', async () => {
    const tree = await serviceFor(gitFolder()).service.tree(IN)
    expect(tree).toMatchObject({ ok: true, readOnly: null })
    const { files, ignored } = tree as { files: string[]; ignored: string[] }
    expect([...ignored].sort()).toEqual(['.env', 'logs/2026/run.log', 'src/.env'])
    expect([...files].sort()).toEqual(['.env', '.gitignore', 'logs/2026/run.log', 'src/.env', 'src/a.ts'])
  })

  it('무시된 파일은 읽기 전용으로 열리고 저장은 던진다. 추적할 수 있는 파일은 그대로 고친다', async () => {
    const dir = gitFolder()
    const { service } = serviceFor(dir)
    const env = await service.open({ ...IN, path: '.env' })
    expect(env).toMatchObject({ ok: true, text: 'S=1\n', readOnly: 'git이 무시하는 파일이라 읽기 전용입니다' })
    await expect(service.save({ ...IN, path: '.env', content: 'S=9\n', expectedHash: (env as { hash: string }).hash }))
      .rejects.toThrow('git 목록에 없는')
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('S=1\n')

    const source = await service.open({ ...IN, path: 'src/a.ts' })
    expect(source).toMatchObject({ ok: true, readOnly: null })
    expect(await service.save({ ...IN, path: 'src/a.ts', content: 'b', expectedHash: (source as { hash: string }).hash })).toMatchObject({ ok: true })
    expect(await service.open({ ...IN, path: '.git/config' })).toEqual({ ok: false, reason: '파일 목록에 없어 열 수 없습니다: .git/config' })
  })

  it('찾기는 칸이면 넓은 목록, @ 피커면 git 목록이다 (FR-4·5)', async () => {
    const { service } = serviceFor(gitFolder())
    const found = async (scope: 'pane' | 'mention') => {
      const result = await service.search({ ...IN, query: 'env', scope })
      return (result as { files: { path: string }[] }).files.map((f) => f.path).sort()
    }
    expect(await found('pane')).toEqual(['.env', 'src/.env'])
    expect(await found('mention')).toEqual([])
    expect(await found(undefined as never)).toEqual([])
  })

  it('트리에 보여도 지시문의 @.env는 싣지 않는다 — git이 아닌 폴더도 같다 (FR-5)', async () => {
    for (const dir of [gitFolder(), folder({ '.env': 'S=1\n' })]) {
      const { repo, service } = serviceFor(dir)
      await service.tree(IN)
      await service.open({ ...IN, path: '.env' })
      expect(await service.resolveMentions({ repo, root: dir }, '@.env 봐')).toEqual({ files: [], resolvedStarts: [] })
    }
  })
})

describe('walkFiles (FR-7·8)', () => {
  const opts = { skip: SKIPPED_DIRS, maxFiles: 100, timeoutMs: 5_000 }

  it('폴더 밖이나 자신을 가리키는 링크를 따라가지 않는다 — 시작 폴더가 링크여도', async () => {
    const outside = folder({ 'secret.txt': 's' })
    const dir = folder({ 'a.txt': 'a', 'sub/b.txt': 'b' })
    symlinkSync(outside, join(dir, 'link'), 'junction')
    symlinkSync(dir, join(dir, 'sub', 'loop'), 'junction')
    expect((await walkFiles(dir, [''], opts)).files.sort()).toEqual(['a.txt', 'sub/b.txt'])
    expect(await walkFiles(dir, ['link', 'sub'], opts)).toEqual({ files: ['sub/b.txt'], truncated: false })
  })

  it('상한에 걸리면 얕은 파일이 남고 잘렸다고 말한다', async () => {
    const dir = folder({ 'deep/x/1.txt': '1', 'deep/x/2.txt': '2', 'top.txt': 't' })
    expect(await walkFiles(dir, [''], { ...opts, maxFiles: 1 })).toEqual({ files: ['top.txt'], truncated: true })
  })

  it('시간이 다 되면 거기까지다', async () => {
    let clock = 0
    const dir = folder({ 'a.txt': 'a', 'sub/b.txt': 'b' })
    const result = await walkFiles(dir, [''], { ...opts, timeoutMs: 5, now: () => { clock += 4; return clock } })
    expect(result).toEqual({ files: ['a.txt'], truncated: true })
  })
})
