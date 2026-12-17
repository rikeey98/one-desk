import type { AgentKind, ModelChoices, ModelOption } from '@shared/models'
import type { OpencodeDialect } from '../runner/types'
import type { ProcessEnvSpec } from '../wsl/env'
import type { RunCli } from './types'

/** initialize는 실측 2.4초다(진짜 claude 2.1.330, 훅 셋 포함). 느린 장비와 WSL의 로그인 셸을 감안한다 */
const TIMEOUT_MS = 20_000

const REQUEST_ID = 'one-desk-model-choices'

/**
 * 세션 방식으로 띄우되 **사용자 메시지를 보내지 않는다** — `initialize` 제어 요청 한 줄을 쓰고 stdin을 닫으면 claude는
 * 응답을 내고 exit 0으로 끝난다(2.1.330 실측, 모델 호출 없음). 인자는 떠 있는 세션과 같은 입출력 형식뿐이다.
 */
const INITIALIZE_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']

const INITIALIZE_LINE = `${JSON.stringify({ type: 'control_request', request_id: REQUEST_ID, request: { subtype: 'initialize' } })}\n`

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/**
 * 모델 한 줄의 effort 단계. `supportedEffortLevels`가 있으면 그것, 지원한다고만 하면 모른다(null — 화면의 표),
 * 둘 다 없으면 받지 않는다(빈 배열 — 실측에서 Haiku 4.5가 그렇다).
 */
function effortsOf(model: Record<string, unknown>): string[] | null {
  const levels = model['supportedEffortLevels']
  if (Array.isArray(levels)) return levels.filter((level): level is string => typeof level === 'string' && level !== '')
  return model['supportsEffort'] === true ? null : []
}

/**
 * `initialize` 응답에서 모델 목록만 꺼낸다 (docs/sdlc/model-picker/ FR-12). 같은 응답에 계정 정보(`account`)가 같이 오지만
 * **읽지 않는다** — 여기서 고른 필드만 IPC로 나간다.
 *
 * 줄 앞에 글자가 붙어 있어도 읽는다 — WSL의 로그인 셸이 프로필에서 찍은 글자가 첫 줄에 이어 붙을 수 있다(wsl-support §4-C).
 * 응답이 없거나 모양이 다르면 null이다(이 제어 요청을 모르는 옛 CLI).
 */
export function parseInitializeModels(stdout: string): Pick<ModelChoices, 'models' | 'cliDefault'> | null {
  for (const raw of stdout.split('\n')) {
    const start = raw.indexOf('{')
    if (start === -1) continue
    let line: Record<string, unknown> | null
    try { line = record(JSON.parse(raw.slice(start))) } catch { continue }
    if (!line || line['type'] !== 'control_response') continue
    const response = record(line['response'])
    if (!response || response['request_id'] !== REQUEST_ID || response['subtype'] !== 'success') continue
    const listed = record(response['response'])?.['models']
    if (!Array.isArray(listed)) return null

    const models: ModelOption[] = []
    let cliDefault: ModelChoices['cliDefault'] = null
    for (const entry of listed) {
      const model = record(entry)
      const value = model ? text(model['value']) : null
      if (!model || value === null) continue
      const description = text(model['description'])
      // `default`는 모델 이름이 아니라 "비우면 쓰는 것"이다 — 화면의 기본값 줄이 된다
      if (value === 'default') {
        cliDefault = { description, efforts: effortsOf(model) }
        continue
      }
      if (models.some((m) => m.value === value)) continue
      models.push({ value, label: text(model['displayName']), description, efforts: effortsOf(model) })
    }
    return { models, cliDefault }
  }
  return null
}

/**
 * 모델 피커의 목록 (docs/sdlc/model-picker/ FR-10~13).
 *
 * - **claude**는 `initialize` 제어 요청으로 묻는다. 모델을 부르지 않지만 프로세스를 한 번 띄운다(그 작업 디렉토리의
 *   SessionStart 훅이 돈다 — 슬래시 커맨드 probe와 같다).
 * - **opencode**는 설정 화면이 쓰는 `opencode models`의 이름 그대로다(`listNames` — 같은 캐시).
 *
 * **성공만 캐시한다**(실행 환경 + 실행 파일마다). 목록은 계정의 것이라 작업 디렉토리로 가르지 않는다. 못 얻은 것은 다음에
 * 다시 묻는다 — 한 번의 시간 초과가 앱이 사는 동안 목록을 비워 두면 안 된다. 동시에 온 조회는 프로세스 하나를 나눠 쓴다.
 * **던지지 않는다.**
 */
export function createModelChoiceCatalog(deps: {
  run: (env: ProcessEnvSpec) => RunCli
  listNames: (kind: AgentKind, executable: string, dialect: OpencodeDialect | null) => Promise<string[]>
}) {
  const cache = new Map<string, ModelChoices>()
  const loading = new Map<string, Promise<ModelChoices>>()

  async function claudeChoices(executable: string, env: ProcessEnvSpec, cwd: string): Promise<ModelChoices> {
    const out = await deps.run(env)({ executable, args: INITIALIZE_ARGS, stdin: INITIALIZE_LINE, cwd, timeoutMs: TIMEOUT_MS })
    const parsed = parseInitializeModels(out.stdout)
    if (parsed) return { ...parsed, error: null }
    const why = out.failure ?? (out.code === 0 ? null : `종료 코드 ${out.code ?? '없음'}`)
    return {
      models: [],
      cliDefault: null,
      error: why
        ? `모델 목록을 조회하지 못했습니다 (${why})`
        : '이 버전의 Claude Code는 모델 목록을 알려주지 않습니다.'
    }
  }

  async function opencodeChoices(executable: string, dialect: OpencodeDialect | null): Promise<ModelChoices> {
    const names = await deps.listNames('opencode', executable, dialect)
    return {
      models: names.map((value) => ({ value, label: null, description: null, efforts: null })),
      cliDefault: null,
      error: names.length === 0 ? '모델 목록을 조회하지 못했습니다.' : null
    }
  }

  return {
    choices(input: {
      kind: AgentKind
      executable: string
      dialect: OpencodeDialect | null
      env: ProcessEnvSpec
      cwd: string
    }): Promise<ModelChoices> {
      const key = `${input.kind}|${input.env.kind === 'wsl' ? `wsl:${input.env.distro}` : 'host'}|${input.executable}`
      const cached = cache.get(key)
      if (cached) return Promise.resolve(cached)
      const running = loading.get(key)
      if (running) return running

      const started = (input.kind === 'opencode'
        ? opencodeChoices(input.executable, input.dialect)
        : claudeChoices(input.executable, input.env, input.cwd))
        .catch((err: unknown): ModelChoices => ({
          models: [], cliDefault: null,
          error: `모델 목록을 조회하지 못했습니다 (${err instanceof Error ? err.message : String(err)})`
        }))
        .then((result) => {
          if (result.error === null) cache.set(key, result)
          return result
        })
        .finally(() => { loading.delete(key) })
      loading.set(key, started)
      return started
    },

    /** 캐시를 버린다. 설정의 `다시 확인`이 부른다 */
    refresh(): void {
      cache.clear()
    }
  }
}

export type ModelChoiceCatalog = ReturnType<typeof createModelChoiceCatalog>
