import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { taskkillTree, taskkillTreeSync, type TreeKiller } from '../runner/terminate'
import { userProcessEnv } from '../runner/userEnv'
import { shellEnv } from '../terminal/shell'
import { consoleEncoding, decodeOutput, trimLeadingContinuation } from './decode'

/** 준비 명령의 시간 상한 (`docs/sdlc/delegated-issues/` spec FR-15·§8의 10) */
export const SETUP_TIMEOUT_MS = 15 * 60_000
/** 쥐는 출력의 끝부분 — 글자 수 */
export const SETUP_TAIL_CHARS = 4_000
/** 글자 4,000개를 어느 인코딩으로도 덮는 바이트 수 */
const TAIL_BYTES = SETUP_TAIL_CHARS * 4

export type SetupResult =
  | { ok: true }
  | { ok: false; reason: string; tail: string }

export interface SetupOptions {
  cwd: string
  env: Record<string, string>
  timeoutMs?: number
}

export interface SetupDeps {
  platform?: NodeJS.Platform
  spawn?: (command: string, opts: SpawnOptions) => ChildProcess
  killTree?: TreeKiller
  killTreeSync?: TreeKiller
  /** 줄을 UTF-8로 못 읽을 때의 인코딩 — 기본은 이 장비의 콘솔 코드 페이지 */
  encoding?: () => Promise<string | null>
}

export interface SetupHandle {
  /** **던지지 않는다** — 실패는 까닭과 출력 끝으로 돌려준다 */
  result: Promise<SetupResult>
  /** 앱 종료 경로 — 돌아오기 전에 트리째 끝낸다(`cancelAll`·`terminal.killAll`과 같은 이유) */
  killSync(): void
}

/**
 * 준비 명령의 환경 — 사용자의 환경에서 앱의 변수(`ONE_DESK_*`·`ELECTRON_*`)를 걷고 셋을 더한다 (spec FR-15). git이 무시하는 로컬
 * 파일(`.env` 등)은 worktree에 없으므로, 명령이 repo 폴더에서 복사해 올 수 있게 경로를 준다. **명령에 값을 끼워 넣지 않는다** — 값은
 * 환경 변수로만 간다.
 */
export function setupEnv(
  base: NodeJS.ProcessEnv,
  target: { repoPath: string; worktreePath: string; issueId: string }
): Record<string, string> {
  // 되돌린 뒤에 걷는다 — shellEnv가 ONE_DESK_*를 지우므로 순서가 바뀌면 리눅스 패키지의 표식이 먼저 사라진다(linux-launch-env)
  const env = shellEnv(userProcessEnv(base))
  // shellEnv는 터미널용이라 TERM을 못박는다 — 여기는 터미널이 아니다. 사용자의 값으로 되돌린다
  const term = base['TERM']
  if (term === undefined) delete env['TERM']
  else env['TERM'] = term
  env['ONE_DESK_REPO_PATH'] = target.repoPath
  env['ONE_DESK_WORKTREE_PATH'] = target.worktreePath
  env['ONE_DESK_ISSUE_ID'] = target.issueId
  return env
}

/**
 * 준비 명령 한 줄을 셸로 돌린다 (spec FR-15). **사용자 값이 셸에 닿는 유일한 자리다** — 사람이 repo 탭에 적은 한 줄이고, Windows의
 * `pnpm`·`npm`은 `.cmd`라 셸 없이는 뜨지 않는다(plan 0단계: `ENOENT`). `decode.ts`의 `chcp`도 셸로 뜨지만 고정된 글자다.
 *
 * 시간을 넘기면 트리째 끝낸다 — Windows는 `taskkill /T /F`(셸 → node → 손자까지, 실측), posix는 새 그룹으로 띄워 그 그룹에 KILL.
 * 출력은 stdout·stderr를 한 흐름으로 모아 **끝부분만** 쥔다.
 */
export function runSetup(command: string, opts: SetupOptions, deps: SetupDeps = {}): SetupHandle {
  const platform = deps.platform ?? process.platform
  const spawn = deps.spawn ?? ((cmd: string, o: SpawnOptions) => nodeSpawn(cmd, o))
  const killTree = deps.killTree ?? taskkillTree
  const killTreeSync = deps.killTreeSync ?? taskkillTreeSync
  const encoding = deps.encoding ?? (() => consoleEncoding(platform))
  const timeoutMs = opts.timeoutMs ?? SETUP_TIMEOUT_MS

  let child: ChildProcess | null = null
  let exited = false

  /** posix — 새 그룹의 리더로 띄웠으므로 pid가 곧 그룹 id다 */
  const killGroup = (pid: number): void => {
    try { process.kill(-pid, 'SIGKILL') } catch { /* 이미 끝났다 */ }
  }

  const result = new Promise<SetupResult>((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let cut = false
    const add = (chunk: Buffer): void => {
      chunks.push(chunk)
      size += chunk.length
      // 끝부분만 남긴다 — 수 MB를 찍는 설치 로그를 다 쥐지 않는다
      while (chunks.length > 1 && size - chunks[0]!.length >= TAIL_BYTES) {
        size -= chunks.shift()!.length
        cut = true
      }
    }
    const tailOf = async (): Promise<string> => {
      let bytes: Buffer = Buffer.concat(chunks)
      if (bytes.length > TAIL_BYTES) { bytes = bytes.subarray(bytes.length - TAIL_BYTES); cut = true }
      if (cut) bytes = trimLeadingContinuation(bytes)
      const text = decodeOutput(bytes, await encoding()).replace(/\r\n/g, '\n').trimEnd()
      return text.length > SETUP_TAIL_CHARS ? text.slice(text.length - SETUP_TAIL_CHARS) : text
    }

    let settled = false
    let timedOut = false
    const settle = (make: () => Promise<SetupResult>): void => {
      if (settled) return
      settled = true
      exited = true
      clearTimeout(timer)
      void make().then(resolve, () => resolve({ ok: false, reason: '준비 명령의 출력을 읽지 못했습니다', tail: '' }))
    }
    const fail = (reason: string): void => settle(async () => ({ ok: false, reason, tail: await tailOf() }))

    const timer = setTimeout(() => {
      timedOut = true
      const pid = child?.pid
      if (pid === undefined) return
      if (platform === 'win32') killTree(pid, () => { child?.kill() })
      else killGroup(pid)
    }, timeoutMs)

    try {
      child = spawn(command, {
        shell: true,
        cwd: opts.cwd,
        env: opts.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        // posix는 새 그룹으로 — 시간 초과와 앱 종료가 손자까지 닿게
        ...(platform === 'win32' ? {} : { detached: true })
      })
    } catch (err) {
      fail(`준비 명령을 띄우지 못했습니다: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    child.stdout?.on('data', add)
    child.stderr?.on('data', add)
    child.on('error', (err) => fail(`준비 명령을 띄우지 못했습니다: ${err.message}`))
    child.on('close', (code, signal) => {
      if (timedOut) { fail(`준비 명령이 ${formatLimit(timeoutMs)} 안에 끝나지 않아 멈췄습니다`); return }
      if (code === 0) { settle(async () => ({ ok: true })); return }
      fail(code === null ? `준비 명령이 중단됐습니다${signal ? ` (${signal})` : ''}` : `준비 명령이 종료 코드 ${code}로 끝났습니다`)
    })
  })

  return {
    result,
    killSync(): void {
      const pid = child?.pid
      if (exited || pid === undefined) return
      if (platform === 'win32') killTreeSync(pid, () => { child?.kill() })
      else killGroup(pid)
    }
  }
}

function formatLimit(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)}분` : `${ms}ms`
}
