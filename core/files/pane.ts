import { readdir } from 'node:fs/promises'
import type { ProcessEnvSpec } from '../wsl/env'
import type { FileTreeResult } from '@shared/models'
import { listIgnored, type RepoFileList } from './list'
import { SKIPPED_DIRS, SKIPPED_IGNORED_DIRS, walkFiles } from './walk'

const FOLDER_LIMITS = { maxFiles: 50_000, timeoutMs: 5_000 }
const IGNORED_LIMITS = { maxFiles: 10_000, timeoutMs: 2_000 }

/** 폴더 칸의 목록. `git`은 `@` 피커와 같은 목록이고, 이것이 거기에 읽기 전용 파일을 더한다 */
export type ListPane = (root: string, env: ProcessEnvSpec, git: RepoFileList) => Promise<FileTreeResult>

/**
 * 폴더 칸이 보이는 파일 (docs/sdlc/folder-view/). **`@` 멘션에 쓰지 말 것** — `.env`가 모델로 간다(FR-5).
 *
 * - git 목록이 있으면 거기에 무시된 파일을 더한다. 무시된 폴더는 git이 이름만 주므로 직접 훑는다.
 * - git 목록이 없으면(저장소가 아님·git 없음·시간 초과) 폴더를 훑고, 왜 전부 읽기 전용인지를 `readOnly`에 싣는다. 폴더를 못 열면 git의 이유 그대로다.
 *
 * 무시된 파일을 못 얻어도 트리는 선다 — 예전에 보이던 것은 보인다.
 */
export const listPaneFiles: ListPane = async (root, env, git) => {
  if (!git.ok) {
    try {
      await readdir(root)
    } catch {
      return { ok: false, reason: git.reason }
    }
    const walked = await walkFiles(root, [''], { skip: SKIPPED_DIRS, ...FOLDER_LIMITS })
    return {
      ok: true, files: walked.files, ignored: [], truncated: walked.truncated,
      readOnly: git.notRepo ? 'git 저장소가 아니라 읽기 전용입니다' : `읽기 전용입니다: ${git.reason}`
    }
  }
  const entries = await listIgnored(root, { env })
  const dirs = entries.filter((path) => path.endsWith('/')).map((path) => path.slice(0, -1))
  const walked = await walkFiles(root, dirs, { skip: SKIPPED_IGNORED_DIRS, ...IGNORED_LIMITS })
  const ignored = [...entries.filter((path) => !path.endsWith('/')), ...walked.files]
  return { ok: true, files: [...git.files, ...ignored], ignored, readOnly: null, truncated: git.truncated || walked.truncated }
}
