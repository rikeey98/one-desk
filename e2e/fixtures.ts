import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { AppSession } from './driver'

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

/** 커밋 하나가 있는 git 저장소. 신원은 저장소에만 둔다 — 장비의 전역 설정에 기대지 않는다 */
export function makeRepo(root: string, name: string): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-b', 'main')
  git(dir, 'config', 'user.email', 'e2e@example.invalid')
  git(dir, 'config', 'user.name', 'e2e')
  git(dir, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-m', 'init')
  return dir
}

/** 앱의 main 프로세스에서 DB를 읽는다 — 모듈은 절대 경로로 넘긴다 — 이름으로 찾으면 main의 evaluate 컨텍스트가 node_modules를 못 본다 */
export async function query<T>(app: AppSession, sql: string): Promise<T[]> {
  const modulePath = createRequire(import.meta.url).resolve('better-sqlite3')
  return await app.electron.evaluate((_electron, input) => {
    type Req = (id: string) => unknown
    const req = (process as unknown as { mainModule?: { require: Req } }).mainModule?.require
      ?? (globalThis as unknown as { require: Req }).require
    const Database = req(input.modulePath) as new (file: string, opts: { readonly: boolean }) => {
      prepare(sql: string): { all(): unknown[] }
      close(): void
    }
    const db = new Database(input.file, { readonly: true })
    try {
      return db.prepare(input.sql).all()
    } finally {
      db.close()
    }
  }, { file: join(app.dataDir, 'one-desk.db'), sql, modulePath }) as T[]
}
