import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, type Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readmeLead, readRepoLead } from './readme'

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return { ...real, lstat: vi.fn(real.lstat) }
})

describe('README의 첫머리 (docs/sdlc/home-dispatch/ dispatch FR-11)', () => {
  it.each([
    ['제목과 첫 문단', '# api\n\n로그인과 세션을\n맡는다.\n\n## 설치\n\n긴 글', 'api — 로그인과 세션을 맡는다.'],
    ['배지 · 그림 · 주석 · HTML은 건너뛴다', '<!-- 숨은\n글 -->\n<p align="center">\n# api\n[![ci](x)](y)\n![logo](z)\n\n본문이다', 'api — 본문이다'],
    ['코드 울타리는 문단이 아니다', '# api\n```sh\npnpm i\n```\n설명', 'api — 설명'],
    ['제목만', '# api\n', 'api'],
    ['제목 없이 문단만', '그냥 글', '그냥 글'],
    ['문단 다음 제목에서 멈춘다', '글\n# 뒤', '글'],
    ['빈 파일', '\n\n', null]
  ])('%s', (_name, markdown, expected) => {
    expect(readmeLead(markdown)).toBe(expected)
  })

  it('300자에서 자른다', () => {
    expect(readmeLead('가'.repeat(500))).toBe(`${'가'.repeat(300)}…`)
  })

  describe('읽기', () => {
    const dirs: string[] = []
    const make = () => { const d = mkdtempSync(join(tmpdir(), 'one-desk-readme-')); dirs.push(d); return d }
    afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

    it('BOM을 떼고 앞 8KB만 읽는다', async () => {
      const dir = make()
      writeFileSync(join(dir, 'README.md'), `\uFEFF# api\n${'\n'.repeat(9000)}못 읽는 글`)
      expect(await readRepoLead(dir, 20_000)).toBe('api')
    })

    it('없거나 폴더면 null이다 — 던지지 않는다', async () => {
      const dir = make()
      expect(await readRepoLead(dir)).toBeNull()
      mkdirSync(join(dir, 'README.md'))
      expect(await readRepoLead(dir)).toBeNull()
      expect(await readRepoLead(join(dir, 'gone'))).toBeNull()
    })

    it('심링크는 따라가지 않는다 — repo 밖의 파일이 지시에 실리지 않게', async () => {
      const dir = make()
      writeFileSync(join(dir, 'README.md'), '# api')
      vi.mocked(lstat).mockResolvedValueOnce({ isFile: () => false } as Stats)
      expect(await readRepoLead(dir)).toBeNull()
    })

    it('늦으면 포기한다 — 끊긴 드라이브 하나가 첫 지시를 붙잡지 않는다', async () => {
      vi.mocked(lstat).mockReturnValueOnce(new Promise(() => {}))
      const before = Date.now()
      expect(await readRepoLead(make())).toBeNull()
      expect(Date.now() - before).toBeLessThan(2_000)
    })

    it('WSL repo는 열어 보지 않는다', async () => {
      const before = Date.now()
      expect(await readRepoLead('\\\\wsl$\\Ubuntu-24.04\\home\\me\\api')).toBeNull()
      expect(Date.now() - before).toBeLessThan(200)
    })
  })
})
