import { spawn } from 'node:child_process'
import { agentCommand } from '../runner/executable'
import { userProcessEnv } from '../runner/userEnv'
import { HOST_ENV, type ProcessEnvSpec } from '../wsl/env'
import { wrapForEnv, type Launch } from '../wsl/launch'
import type { CliOutput, RunCli } from './types'

const DEFAULT_TIMEOUT_MS = 10_000

/**
 * 명령을 한 번 띄워 출력을 모두 모은다. **던지지 않는다** — 띄우지 못한 것도
 * 시간이 초과된 것도 `failure`에 담아 돌려준다.
 */
const runVia = (launchOf: (executable: string, args: readonly string[], cwd: string | undefined) => Launch): RunCli => (input) => {
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return new Promise<CliOutput>((resolve) => {
    let child
    try {
      const launch = launchOf(input.executable, input.args, input.cwd)
      child = spawn(launch.cmd, launch.args, {
        // WSL 갈래는 cwd를 `--cd`로 넘기고 여기는 비어 온다(wrapForEnv)
        cwd: launch.cwd,
        // run과 같은 환경 — 리눅스 패키지에서는 사용자의 LD_LIBRARY_PATH가 돌아온다(linux-launch-env)
        env: userProcessEnv(process.env),
        stdio: [input.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
      })
    } catch (err) {
      // .cmd처럼 spawn이 동기로 던지는 경우(EINVAL). 아직 치울 것이 없다.
      resolve({ code: null, stdout: '', stderr: '', failure: message(err) })
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false

    const settle = (out: CliOutput): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(out)
    }

    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      settle({ code: null, stdout, stderr, failure: `${timeoutMs}ms 안에 끝나지 않았습니다` })
    }, timeoutMs)

    if (input.stdin !== undefined && child.stdin) {
      // 받기 전에 끝난 프로세스에 쓰면 EPIPE가 온다 — 리스너가 없으면 메인 프로세스가 죽는다. 결과는 close가 말한다
      child.stdin.on('error', () => {})
      child.stdin.end(input.stdin)
    }

    // 덩어리마다 toString하면 경계에 걸린 한글이 깨진다 — 스트림이 이어 붙여 푼다
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })

    // 없는 경로는 여기로 온다(ENOENT). 'close'가 뒤따르지 않을 수 있다.
    child.on('error', (err) => settle({ code: null, stdout, stderr, failure: err.message }))
    child.on('close', (code) => settle({ code, stdout, stderr, failure: null }))
  })
}

/**
 * agent CLI를 한 번 띄워 출력을 모두 모은다.
 *
 * `probeCommands`와 달리 **스트림을 읽지 않는다.** 여기 오는 명령
 * (`auth status`·`auth list`·`models`)은 전부 짧게 끝나고 모델을 부르지 않는다 —
 * 요금이 들지 않고, `RunManager`를 타지 않으므로 슬롯·큐·`run` 테이블에도 흔적이
 * 없다(spec FR-4·FR-5).
 *
 * Windows에서 `.mjs` 같은 것을 직접 실행하지 못하는 문제는 `agentCommand`가
 * 이미 푼다 — 여기서 따로 흉내내면 판정이 두 벌이 된다. WSL에서는 `agentCommand`가 로그인 셸로 감싸
 * run과 같은 `~/.profile`을 읽는다(wsl-support §4-C).
 *
 * **환경을 묶어 만든다**(`runCliIn(env)`, wsl-support FR-9) — `checkAuth`·모델 목록은 실행 파일만 알고 환경을
 * 모르므로, 환경이 다른 CLI에는 환경을 미리 묶은 RunCli를 넘긴다. `runCli`는 host에 묶인 것이다.
 */
export const runCliIn = (env: ProcessEnvSpec): RunCli =>
  runVia((executable, args, cwd) => agentCommand(env, executable, args, cwd === undefined ? {} : { cwd }))

/**
 * WSL 안의 짧은 조회 — preflight의 `test -x`·`bash -lc 'command -v claude'`, distro 홈의 `sh -c 'echo $HOME'`. **agent CLI가
 * 아니라 로그인 셸로 감싸지 않는다**(wsl-support §4-C): 홈은 `~/.profile`과 무관한데 프로필이 찍는 글자에 깨지기만 하고, preflight는
 * 필요한 PATH를 이미 `bash -lc`로 읽는다. wslpath·kill·git과 같은 자리다 — `wrapForEnv`를 직접 탄다.
 */
export const runQueryIn = (env: ProcessEnvSpec): RunCli =>
  runVia((executable, args, cwd) => wrapForEnv(env, executable, args, cwd === undefined ? {} : { cwd }))

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 앱이 도는 OS에서 띄우는 RunCli — Windows의 claude·opencode */
export const runCli: RunCli = runCliIn(HOST_ENV)
