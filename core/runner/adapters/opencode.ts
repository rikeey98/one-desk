import { statSync } from 'node:fs'
import { access, constants, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import type { AgentAdapter, OpencodeDialect, PreflightResult, SpawnSpec, VerifyRunnableInput } from '../types'
import { opencodePermissionConfig, opencodeV2Config } from '../permission'
import { agentCommand, findExecutable, isBatchShim, unwrapNpmShim, type LookupOptions } from '../executable'
import { userProcessEnv } from '../userEnv'
import { HOST_ENV } from '../../wsl/env'
import { withLoopbackBypass } from './common'
import {
  createOpencodeV2Verifier, isWhollyUnapplied, judgeV1Config, UNVERIFIABLE_NOTE, type OpencodeV2Verifier
} from './opencode.verify'
import type { Permission } from '@shared/models'
import { createAcpSession, type AcpCodec } from '../session/acpSession'
import type { AgentSession, SessionDeps, SessionSpec, SignatureInput } from '../session/types'

const execFileAsync = promisify(execFile)

/**
 * 해결된 설정을 JSON 문자열로 가져온다. 테스트가 갈아끼우는 이음매다.
 *
 * **동기 실행을 쓰면 안 된다.** `execFileSync`는 이벤트 루프를 막아 같은
 * 프로세스에 떠 있는 MCP 서버가 연결을 받지 못하게 만든다.
 */
export type ConfigProbe = (input: {
  executable: string
  cwd: string
  env: Record<string, string>
}) => Promise<string>

const defaultProbe: ConfigProbe = async ({ executable, cwd, env }) => {
  // opencode는 host에서만 돈다 — WSL repo에서는 preflight가 먼저 막는다(wsl-support FR-7).
  const launch = agentCommand(HOST_ENV, executable, ['debug', 'config'])
  const { stdout } = await execFileAsync(launch.cmd, launch.args, { cwd, env })
  return stdout
}

const BATCH_SHIM_REASON =
  'opencode.cmd를 실행할 수 없습니다 — 그 안에서 node_modules의 opencode.exe를 찾지 못했습니다(설치의 postinstall이 돌지 않았을 수 있습니다). 네이티브 설치본(opencode.exe)을 쓰거나, workspace 설정에 opencode.exe의 절대 경로를 지정하세요.'

/**
 * `--version` 출력을 가져온다. 테스트가 갈아끼우는 이음매다. 못 읽으면 null.
 *
 * **동기 실행을 쓰면 안 된다** — `ConfigProbe`와 같은 이유다(같은 프로세스의 MCP 서버).
 */
export type VersionReader = (executable: string) => Promise<string | null>

/** 버전 게이트의 판정 — 거부 사유(통과면 null)와 그 바이너리의 방언 */
export interface VersionVerdict {
  rejected: string | null
  /** major가 2면 `v2`, 그 밖에는(못 읽은 것 포함) `v1` (`docs/sdlc/opencode-v2/` spec FR-2) */
  dialect: OpencodeDialect
}

/** 실행 파일을 받아 판정을 돌려준다 */
export type VersionGate = (executable: string) => Promise<VersionVerdict>

/** 못 읽은 버전의 판정 — 막지 않고 v1 방언이다. 틀린 방언은 실행 직전 확인이 잡는다 (opencode-v2 spec §2-2) */
const UNREAD: VersionVerdict = { rejected: null, dialect: 'v1' }

/** 지원하지 않는 첫 major. 3.x의 권한 통로는 실측한 적이 없다 (opencode-v2 spec FR-1) */
const FIRST_UNSUPPORTED_MAJOR = 3

/**
 * 지원하는 가장 낮은 2.x (opencode-v2 spec FR-1). 2.0.18(데스크톱 번들의 CLI)과 2.3.2를 실측했다 — 그 전 버전은
 * `OPENCODE_CONFIG_CONTENT`의 규칙이 먹히는지 본 적이 없다. 내리려면 `realOpencode` 묶음을 그 바이너리로 돌린다.
 */
const MIN_SUPPORTED_V2: readonly [number, number, number] = [2, 0, 18]

/**
 * 지원하는 가장 낮은 1.x (`docs/sdlc/agent-sessions/` spec FR-23). one-desk는 OpenCode와 `opencode acp`로 말하는데, 그 응답의
 * 모양(세션 옵션·도구 줄·사용량)을 본 것이 1.18.30부터다. 그 아래 버전은 `acp`가 있더라도 같은 모양으로 답하는지 확인한 적이 없다 —
 * 내리려면 그 바이너리로 `realOpencode` 묶음을 돌린다. (예전의 1.4.0은 `run`에 붙이던 옵션이 정한 값이었다.)
 */
const MIN_SUPPORTED: readonly [number, number, number] = [1, 18, 30]

/** 버전 출력은 즉시 온다. 매달린 CLI가 설정 화면을 붙잡지 않게 넉넉히만 준다 */
const VERSION_TIMEOUT_MS = 5_000

/**
 * `--version` 출력의 **첫 줄**에서 버전을 읽는다. 1.x는 `1.18.30`만 찍는다(실측) —
 * 앞에 `opencode `나 `v`가 붙는 변형까지만 받아 준다. 첫 줄이 버전이 아니면 null이다:
 * 오류 문구나 도움말 뒤쪽의 숫자를 버전으로 오인하면 멀쩡한 설치본을 막는다.
 *
 * **포크의 배포판도 읽는다** — 사내 판은 `opencode-onprem v2.3.0-onprem-v0.1.2`를 찍는다(실제 출력). 이름은 `opencode`로
 * 시작하는 한 낱말까지 받고(아무 낱말이나 받으면 `error 2.0.18`이 버전이 된다), 버전 뒤의 꼬리는 버린다 — 지원 범위와 방언은
 * 포크가 올라탄 원본 버전으로 정한다. 못 읽으면 2.x가 1.x 방식으로 떠 실행 직전 확인에 막힌다.
 */
export function parseOpencodeVersion(
  output: string
): { version: string; major: number; minor: number; patch: number } | null {
  const first = output.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '')
  if (!first) return null
  const m = /^(?:opencode[\w.-]*\s+)?v?((\d+)\.(\d+)\.(\d+))\b/i.exec(first)
  if (!m) return null
  return { version: m[1]!, major: Number(m[2]), minor: Number(m[3]), patch: Number(m[4]) }
}

/** 오류 문구에 싣는 `--version` 첫 줄의 상한 — 엉뚱한 실행 파일이 찍은 긴 줄이 문구를 덮지 않게 */
const VERSION_LINE_MAX = 80

/**
 * 권한이 통째로 안 걸렸을 때 덧붙이는 **버전 사정**. 그 실패는 대개 방언을 잘못 짚은 것이고, 방언은 `--version`으로 정한다 —
 * 못 읽으면 1.x로 취급한다(`UNREAD`). 그 사실이 문구에 없으면 사용자는 왜 1.x 방식으로 물었는지 알 길이 없다.
 * `output`은 **지금 다시 읽은** 것이다(실행 파일 확인 때의 것이 아니다) — 그때 못 읽고 지금 읽히면 그렇게 말한다.
 */
export function versionNote(output: string | null): string {
  if (output === null) {
    return '`--version`이 5초 안에 답하지 않았거나 실패해 버전을 읽지 못해 1.x로 취급했습니다. 일시적인 것이면 다시 실행하면 됩니다.'
  }
  const parsed = parseOpencodeVersion(output)
  if (!parsed) {
    const first = output.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '') ?? ''
    const shown = first.length > VERSION_LINE_MAX ? `${first.slice(0, VERSION_LINE_MAX)}…` : first
    return `\`--version\`의 첫 줄이 버전 모양이 아니라 버전을 읽지 못해 1.x로 취급했습니다: "${shown}"`
  }
  if (parsed.major !== 1) {
    return `지금은 버전이 ${parsed.version}로 읽힙니다 — 실행 파일을 확인할 때는 읽지 못해 1.x로 취급했습니다. 다시 실행하세요.`
  }
  return `읽은 버전은 ${parsed.version}입니다.`
}

/** `min`보다 낮은가 — major·minor·patch를 차례로 비교한다 */
function below(
  v: { major: number; minor: number; patch: number },
  min: readonly [number, number, number]
): boolean {
  const parts = [v.major, v.minor, v.patch]
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] !== min[i]) return parts[i]! < min[i]!
  }
  return false
}

function judgeVersion(executable: string, output: string | null): VersionVerdict {
  const parsed = output === null ? null : parseOpencodeVersion(output)
  // 버전을 못 읽으면 막지 않는다 — 게이트 전의 동작 그대로다 (spec FR-17).
  if (!parsed) return UNREAD
  const dialect: OpencodeDialect = parsed.major === 2 ? 'v2' : 'v1'
  if (parsed.major >= FIRST_UNSUPPORTED_MAJOR) {
    return {
      dialect,
      rejected:
        `OpenCode ${parsed.version} CLI는 아직 지원하지 않습니다 — 지원하는 것은 1.x(${MIN_SUPPORTED.join('.')} 이상)와 ` +
        `2.x(${MIN_SUPPORTED_V2.join('.')} 이상)입니다. 그 밖의 버전은 우리가 넘기는 권한 정책을 따르는지 확인한 적이 없어, ` +
        `읽기 전용 실행이 파일을 고칠 수 있습니다. 설정의 CLI 경로를 지원하는 실행 파일로 바꾸세요: ${executable}`
    }
  }
  if (dialect === 'v2') {
    if (!below(parsed, MIN_SUPPORTED_V2)) return { rejected: null, dialect }
    const min = MIN_SUPPORTED_V2.join('.')
    return {
      dialect,
      rejected:
        `OpenCode ${parsed.version} CLI는 지원하지 않습니다 — 2.x는 ${min} 이상이어야 합니다(그 전 버전은 권한 정책이 ` +
        `걸리는지 확인한 적이 없습니다). ${min} 이상으로 올리거나 1.x를 쓰세요: ${executable}`
    }
  }
  if (below(parsed, MIN_SUPPORTED)) {
    const min = MIN_SUPPORTED.join('.')
    return {
      dialect,
      rejected:
        `OpenCode ${parsed.version} CLI는 너무 오래됐습니다 — one-desk가 OpenCode와 대화하는 방식(opencode acp)을 ` +
        `${min} 전 버전에서는 확인한 적이 없습니다. ` +
        `${min} 이상으로 올리거나 설정의 CLI 경로를 새 실행 파일로 바꾸세요: ${executable}`
    }
  }
  return { rejected: null, dialect }
}

/**
 * 기본 읽기 — 실행 파일을 `--version`으로 띄운다. 실패·타임아웃·0이 아닌 종료는 전부 null.
 *
 * **stdin을 곧바로 닫는다.** 닫지 않으면 stdin을 기다리는 CLI(claude가 그렇고, e2e의
 * 가짜 CLI도 그렇다)가 타임아웃까지 매달린다. 띄우는 자리는 `agentCommand`를 거친다 —
 * 가짜 CLI(`.mjs`)는 런처 없이는 Windows에서 뜨지 않는다.
 */
const readVersion: VersionReader = (executable) => new Promise((resolve) => {
  const launch = agentCommand(HOST_ENV, executable, ['--version'])
  let child: ChildProcess
  try {
    child = execFile(
      launch.cmd, launch.args,
      // run과 같은 환경 — 같은 실행 파일을 판정한다(linux-launch-env)
      { timeout: VERSION_TIMEOUT_MS, windowsHide: true, encoding: 'utf8', env: userProcessEnv(process.env) },
      (err, stdout, stderr) => resolve(err ? null : (stdout || stderr || null))
    )
  } catch {
    resolve(null)
    return
  }
  child.stdin?.end()
})

/**
 * 버전 게이트를 만든다. 결과를 **(경로, 크기, mtime)**으로 캐시한다 (spec FR-17).
 *
 * 설정 화면의 `checkAgents`가 workspace를 고를 때마다 프로세스를 띄우지 않게 하기 위해서다
 * — 캐시 뒤에는 stat만 한다. 크기나 mtime이 바뀌면 설치본을 갈아끼운 것으로 보고 다시
 * 읽는다. **판정 자체(프로미스)를 캐시한다** — 동시에 들어온 조회(checkAgents는 두 agent를,
 * probeAgents는 같은 preflight를 함께 부른다)가 프로세스를 두 번 띄우지 않는다.
 *
 * **못 읽은 판정(실패·시간 초과·0이 아닌 종료)은 끝난 뒤 캐시에서 뺀다.** 그 판정은 통과
 * (fail-open)라, 캐시하면 한 번의 일시적 실패 — Windows에서 새 바이너리의 첫 실행이 백신
 * 검사로 시간을 넘기는 것 — 가 앱이 사는 동안 2.x 차단을 꺼 둔다. 이 게이트는 보안
 * 장치다(2.x는 읽기 전용 run이 파일을 고칠 수 있다). 대가는 `--version`에 매달리는
 * 바이너리에서 조회마다 시간 초과만큼 기다리는 것이다. 버전이 아닌 출력은 캐시한다 —
 * 같은 바이너리는 같은 것을 찍는다.
 *
 * 파일을 stat조차 못 하면 읽지 않고 통과시킨다 — 실행 파일이 있는지는 preflight 앞단이
 * 이미 봤고, 그 사이 사라졌다면 실제 spawn이 더 정확한 이유를 낸다.
 */
export function createVersionGate(read: VersionReader): VersionGate {
  interface Entry { size: number; mtimeMs: number; verdict: Promise<VersionVerdict> }
  const cache = new Map<string, Entry>()

  return async (executable) => {
    let info: { size: number; mtimeMs: number }
    try {
      info = await stat(executable)
    } catch {
      return UNREAD
    }
    const hit = cache.get(executable)
    if (hit && hit.size === info.size && hit.mtimeMs === info.mtimeMs) return hit.verdict

    // 그 사이 다른 조회가 새 항목을 세웠으면 그것은 건드리지 않는다.
    const forget = () => { if (cache.get(executable) === entry) cache.delete(executable) }
    const entry: Entry = {
      size: info.size,
      mtimeMs: info.mtimeMs,
      verdict: read(executable).then(
        (output) => {
          if (output === null) forget()
          return judgeVersion(executable, output)
        },
        () => {
          forget()
          return UNREAD
        }
      )
    }
    cache.set(executable, entry)
    return entry.verdict
  }
}

/**
 * 앱 전체가 나눠 쓰는 게이트. **실행(`resolveExecutable`)과 설정 화면(`checkAgents`·
 * `probeAgents`)이 같은 캐시를 본다** — 셋 다 이 어댑터의 preflight를 타기 때문이다.
 */
const defaultVersionGate = createVersionGate(readVersion)

export interface OpencodePreflightOptions extends LookupOptions {
  /** 버전 게이트. 테스트가 갈아끼우는 이음매다 — 기본은 앱 전체가 나눠 쓰는 캐시다 */
  versionGate?: VersionGate
}

const NO_DIALECT = 'OpenCode의 버전 방언이 정해지지 않았습니다 — 실행 파일 확인(preflight)을 거치지 않은 실행입니다.'

/** 앱 전체가 나눠 쓰는 2.x 확인기 — "확인할 수 없는 바이너리"의 기억을 실행과 설정 화면이 같이 쓴다 */
const defaultV2Verifier = createOpencodeV2Verifier()

/**
 * 2.x 프로세스의 환경변수 (opencode-v2 spec FR-12). **권한은 `OPENCODE_CONFIG_CONTENT`의 규칙 목록으로 간다** — 2.x에는
 * `OPENCODE_PERMISSION`이 없다(바이너리에 그 문자열이 없다). 실행 직전 확인도 이 함수를 쓴다 — 다른 환경으로 확인하면
 * 확인이 무의미해진다.
 */
function v2Env(permission: Permission): Record<string, string> {
  const env = withLoopbackBypass(userProcessEnv(process.env))
  env['OPENCODE_CONFIG_CONTENT'] = JSON.stringify(opencodeV2Config(permission))
  return env
}

/**
 * 세션 프로세스의 명령 (`docs/sdlc/agent-sessions/` spec FR-12·17). `opencode acp` 하나다 — 모델·variant·세션은 인자가 아니라
 * 프로토콜로 간다. **권한의 환경은 `run`을 띄우던 때와 같은 값이다**: 1.x는 `OPENCODE_PERMISSION`, 2.x는
 * `OPENCODE_CONFIG_CONTENT`의 규칙 목록. 전체 허용에 붙이던 자동 승인 플래그는 없다 — 전부 allow라 물을 것이 없고, 그래도
 * 물음이 오면 세션이 거부한다(FR-15). MCP 설정만 파일로 간다(토큰이 든다 — ACP의 `mcpServers`로 주지 않는다).
 */
export function opencodeAcpCommand(spec: SessionSpec): SpawnSpec {
  // 방언을 모르면 만들지 않는다 — 조용히 1.x로 떨어지면 2.x가 권한 없이 돈다 (opencode-v2 FR-3)
  if (spec.dialect === null) throw new Error(NO_DIALECT)
  let env: Record<string, string>
  if (spec.dialect === 'v2') {
    env = v2Env(spec.permission)
  } else {
    env = withLoopbackBypass(userProcessEnv(process.env))
    env['OPENCODE_PERMISSION'] = JSON.stringify(opencodePermissionConfig(spec.permission))
  }
  if (spec.mcp) env['OPENCODE_CONFIG'] = spec.mcp.configFile
  return { cmd: spec.executable, args: ['acp'], env, cwd: spec.cwd }
}

const ACP_CODEC: AcpCodec = { command: opencodeAcpCommand }

/** OpenCode의 전역 설정 폴더 — 1.18.30·2.3.2 모두 `~/.config/opencode`다(`debug paths` 실측, Windows 포함) */
function globalConfigDir(): string {
  const xdg = process.env['XDG_CONFIG_HOME']
  return join(xdg && xdg !== '' ? xdg : join(homedir(), '.config'), 'opencode')
}

/**
 * 설정의 지문 (`docs/sdlc/agent-sessions/` spec FR-14). 실행 직전 확인은 프로세스를 띄울 때 한 번뿐이라, 설정이 바뀌면 다시
 * 띄워 다시 확인해야 한다 — 그 "바뀌었다"가 이것이다. 크기와 mtime만 본다(stat 몇 번 — 턴마다 잰다). 없는 파일은 `-`다.
 *
 * 2.x는 전역 설정까지 넣는다 — 떠 있는 2.x 프로세스는 설정을 다시 읽는다(spec §0-4). 1.x는 새 프로세스만 읽지만 그 프로세스가
 * 읽을 프로젝트 설정은 같은 이유로 본다.
 */
export function opencodeConfigFingerprint(cwd: string, dialect: OpencodeDialect | null, globalDir: string = globalConfigDir()): string {
  const paths = [join(cwd, 'opencode.json'), join(cwd, 'opencode.jsonc'), join(cwd, '.opencode')]
  if (dialect === 'v2') paths.push(join(globalDir, 'opencode.json'), join(globalDir, 'opencode.jsonc'))
  return paths.map((path) => {
    try {
      const info = statSync(path)
      return `${info.size}:${info.mtimeMs}`
    } catch {
      return '-'
    }
  }).join('|')
}

// `: AgentAdapter`가 아니라 `satisfies`인 이유는 claudeCode.ts와 같다 —
// preflight의 두 번째 인자(opts)가 테스트의 이음매인데, 인터페이스로 표기하면
// 타입에서 잘려 테스트가 부를 수 없다.
export const opencodeAdapter = {
  kind: 'opencode',

  /**
   * 실행 파일을 찾고, **지원하는 버전인지까지** 본다 (spec FR-17).
   *
   * 버전 확인이 `verifyRunnable`이 아니라 여기 있는 이유: 설정 화면의 `checkAgents`와
   * 실행이 같은 판정을 써야 한다(CLAUDE.md) — 둘 다 preflight를 타므로 여기 두면
   * 설정 화면이 초록인데 실행은 막히는 상태가 구조적으로 생기지 않는다.
   */
  async preflight(
    explicitPath: string | null,
    opts: OpencodePreflightOptions = {}
  ): Promise<PreflightResult> {
    let executable: string
    if (explicitPath) {
      try {
        await access(explicitPath, constants.X_OK)
      } catch {
        return { ok: false, reason: `설정된 경로에서 실행할 수 없습니다: ${explicitPath}` }
      }
      executable = explicitPath
    } else {
      const found = await findExecutable('opencode', opts)
      if (!found) {
        return {
          ok: false,
          reason:
            'PATH에서 opencode 실행 파일을 찾을 수 없습니다. workspace 설정에서 경로를 지정하세요.'
        }
      }
      executable = found
    }
    // 배치 shim 판별은 두 경로가 합류한 뒤 한 번만 한다 (claudeCode.ts와 같은 이유).
    // 버전보다 먼저다 — shim은 shell 없이 띄울 수조차 없다. npm 전역 설치의 껍데기는 그것이
    // 부르는 opencode.exe로 풀어 쓴다(`unwrapNpmShim`). 풀리지 않는 것만 거부한다.
    if (isBatchShim(executable)) {
      const unwrapped = await unwrapNpmShim(executable)
      if (!unwrapped) return { ok: false, reason: BATCH_SHIM_REASON }
      executable = unwrapped
    }
    // 버전 게이트도 합류한 뒤다 — 한쪽 갈래에만 두면 다른 쪽으로 2.x가 새어나간다.
    const verdict = await (opts.versionGate ?? defaultVersionGate)(executable)
    if (verdict.rejected) return { ok: false, reason: verdict.rejected }
    return { ok: true, executable, dialect: verdict.dialect }
  },

  /**
   * 서명 (spec §2-2) — 띄울 때 정해져 바꿀 수 없는 것. **모델과 variant는 없다**: 턴마다 프로토콜로 맞춘다(FR-22).
   * 설정의 지문이 들어 있어 프로젝트 설정이 바뀌면 다시 띄우고 다시 확인한다(FR-14).
   */
  sessionSignature(input: SignatureInput): string {
    return JSON.stringify([
      input.executable, input.env, input.cwd, input.permission, input.dialect,
      opencodeConfigFingerprint(input.cwd, input.dialect)
    ])
  },

  /**
   * 세션 프로세스를 띄운다. **띄우기 직전에** 해결된 권한을 확인한다(FR-14) — 확인되지 않은 프로세스가 뜨지 않는다.
   * 던진 글이 그 턴의 실패 이유다.
   */
  async openSession(
    spec: SessionSpec, deps: SessionDeps, probe: ConfigProbe = defaultProbe, v2: OpencodeV2Verifier = defaultV2Verifier
  ): Promise<AgentSession> {
    const verified = await opencodeAdapter.verifyRunnable(
      { executable: spec.executable, cwd: spec.cwd, permission: spec.permission, dialect: spec.dialect }, probe, v2
    )
    if (!verified.ok) throw new Error(verified.reason ?? '실행 전 확인에 실패했습니다.')
    return createAcpSession(ACP_CODEC, spec, deps)
  },

  /**
   * 실행 직전 마지막 확인 — 해결된 설정에 `ask`가 남아 있지 않은지 본다.
   *
   * 15개 키를 전부 명시해도 구멍이 셋 남는다: opencode가 나중에 추가하는 키,
   * OPENCODE_PERMISSION이 깨진 JSON일 때의 조용한 무시, MCP 도구 이름 같은
   * 임의 키. 셋 다 결과가 같다 — `ask`가 남는다. **1.18.x의 `run`은 그 `ask`를
   * 자동 거부하고 조용히 exit 0으로 끝난다**(도구 실패만 남는다 — 소스 `run.ts`
   * v1.18.30:801-822, 1.18.27과 동일). 멈추지는 않지만 agent가 그 도구를 못 쓴
   * run이 성공으로 기록되고 사용자는 이유를 알 길이 없다. 이 검사가 그것을 실행 전의
   * 명시적 실패로 바꾸므로 여전히 필수다 (설계 §3-3과 그 2026-09-27 정정·§8).
   *
   * 모델을 호출하지 않으므로 비용도 지연도 작다.
   */
  async verifyRunnable(
    input: VerifyRunnableInput,
    probe: ConfigProbe = defaultProbe,
    v2: OpencodeV2Verifier = defaultV2Verifier,
    readVer: VersionReader = readVersion
  ): Promise<PreflightResult> {
    if (input.dialect === null) return { ok: false, reason: NO_DIALECT }
    // 실제로 실행에 쓸 환경변수를 그대로 실어야 검사가 의미를 갖는다 — 세션의 명령(`opencodeAcpCommand`)과 같은 함수다.
    if (input.dialect === 'v2') return v2.verify(input, v2Env(input.permission))

    const sent = opencodePermissionConfig(input.permission)
    const env = withLoopbackBypass(userProcessEnv(process.env))
    env['OPENCODE_PERMISSION'] = JSON.stringify(sent)

    let raw: string
    try {
      raw = await probe({ executable: input.executable, cwd: input.cwd, env })
    } catch {
      return {
        ok: false,
        reason: `OpenCode 설정을 확인하지 못했습니다. ${input.cwd} 에서 실행할 수 있는지 보세요.`
      }
    }
    // **긍정 확인이다** (opencode-v2 spec §2-2·FR-9) — ask가 없는 것만으로는 통과하지 않는다. 버전을 못 읽어 2.x가 이 갈래로
    // 오면 출력이 배열이라 여기서 막힌다.
    const judged = judgeV1Config(raw, sent, input.cwd)
    if (!isWhollyUnapplied(judged)) return judged
    // 방언을 잘못 짚은 모양이다 — 왜 1.x로 알았는지를 같이 말한다. 실패한 길에서만 한 번 더 띄운다.
    const version = await readVer(input.executable).catch(() => null)
    return { ok: false, reason: `${judged.reason} ${versionNote(version)}` }
  },

  /**
   * 설정 화면의 안내 (opencode-v2 spec FR-8a). 실행 직전 확인을 못 하는 2.x면 "전체 허용만 실행됩니다"를 미리 말한다 —
   * 실행 버튼을 누른 뒤에야 막힌 것을 알면 안 된다. 판정은 실행과 **같은 확인기**(같은 기억)다. 1.x와 확인할 수 있는 2.x,
   * 판정하지 못한 경우는 안내가 없다. cwd는 판정과 무관해 임시 폴더를 쓴다(프로젝트 설정이 깨져 있어도 옵션을 받는지는
   * 그대로 답한다).
   */
  async statusNote(pre: PreflightResult, v2: OpencodeV2Verifier = defaultV2Verifier): Promise<string | null> {
    if (!pre.ok || !pre.executable || pre.dialect !== 'v2') return null
    const capability = await v2.capability(pre.executable, tmpdir(), v2Env('read_only'))
    return capability === 'unverifiable' ? UNVERIFIABLE_NOTE : null
  },

} satisfies AgentAdapter
