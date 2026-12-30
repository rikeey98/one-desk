import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

/** 폴더 칸이 보이지 않는 폴더 — git의 속과 받아 온 의존성이다 (docs/sdlc/folder-view/ FR-6). 소문자로 비교한다 */
export const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  '.git', '.hg', '.svn', 'node_modules', '__pycache__', '.venv', 'venv', '.gradle', '.tox'
])

/** git이 **무시하는** 폴더에서만 더 빼는 이름 — 무시됐다면 빌드 산출물이다. git이 아닌 폴더에서는 알 수 없어 보인다 */
export const SKIPPED_IGNORED_DIRS: ReadonlySet<string> = new Set([
  ...SKIPPED_DIRS, 'dist', 'build', 'out', 'target', 'coverage', '.next', '.turbo', '.cache'
])

/** 한꺼번에 여는 폴더 수 */
const BATCH = 16

export interface WalkOptions {
  skip: ReadonlySet<string>
  maxFiles: number
  timeoutMs: number
  now?: () => number
}

export interface WalkResult {
  /** 루트 상대, `/` 구분 */
  files: string[]
  truncated: boolean
}

/**
 * 폴더를 직접 훑는다 (docs/sdlc/folder-view/ FR-1·7·8). `from`은 시작할 하위 폴더(루트 상대, 루트 자신은 `''`)다.
 *
 * **링크는 따라가지 않는다** — 심링크·junction은 폴더 밖이나 자기 자신을 가리킬 수 있다. 얕은 폴더부터(너비 우선) 훑어 상한에 걸려도
 * 위쪽 파일이 남는다. 못 여는 하위 폴더는 건너뛴다. **던지지 않는다.**
 */
export async function walkFiles(root: string, from: readonly string[], opts: WalkOptions): Promise<WalkResult> {
  const now = opts.now ?? Date.now
  const deadline = now() + opts.timeoutMs
  const files: string[] = []
  let queue: string[] = []
  for (const dir of from) {
    if (dir !== '' && (skipped(dir.split('/').at(-1)!, opts.skip) || await isLink(join(root, dir)))) continue
    queue.push(dir)
  }

  while (queue.length > 0) {
    const next: string[] = []
    for (let i = 0; i < queue.length; i += BATCH) {
      if (now() > deadline) return { files, truncated: true }
      const batch = queue.slice(i, i + BATCH)
      const listed = await Promise.all(batch.map((dir) => readdir(join(root, dir), { withFileTypes: true }).catch(() => [])))
      for (const [n, entries] of listed.entries()) {
        const prefix = batch[n] === '' ? '' : `${batch[n]}/`
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue
          if (entry.isDirectory()) {
            if (!skipped(entry.name, opts.skip)) next.push(prefix + entry.name)
          } else if (entry.isFile()) {
            if (files.length >= opts.maxFiles) return { files, truncated: true }
            files.push(prefix + entry.name)
          }
        }
      }
    }
    queue = next
  }
  return { files, truncated: false }
}

function skipped(name: string, skip: ReadonlySet<string>): boolean {
  return skip.has(name.toLowerCase())
}

async function isLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink()
  } catch {
    return true
  }
}
