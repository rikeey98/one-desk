import { describe, expect, it } from 'vitest'
import { createModelChoiceCatalog, parseInitializeModels } from './modelChoices'
import { HOST_ENV, type ProcessEnvSpec } from '../wsl/env'
import type { CliOutput, RunCli } from './types'

/** 진짜 claude 2.1.330의 `initialize` 응답에서 모양만 옮겼다 — 계정 정보 자리에는 표식을 넣어 새는지 본다 */
function initializeOutput(models: unknown, extra: Record<string, unknown> = {}): string {
  return [
    JSON.stringify({ type: 'system', subtype: 'hook_started' }),
    JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'one-desk-model-choices',
        response: { commands: [], models, account: { email: 'SECRET-ACCOUNT' }, ...extra }
      }
    })
  ].join('\n') + '\n'
}

const REAL_MODELS = [
  {
    value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)',
    description: 'Opus 5.5 · Best for everyday, complex tasks',
    supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max']
  },
  {
    value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', description: 'Efficient for routine tasks',
    supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high']
  },
  { value: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5', description: 'Fastest for quick answers', supportsThinkingOff: true },
  { value: 'odd', supportsEffort: true }
]

describe('parseInitializeModels', () => {
  it('모델마다 이름·설명·effort 단계를 읽고, default 줄은 목록이 아니라 기본값 안내가 된다', () => {
    expect(parseInitializeModels(initializeOutput(REAL_MODELS))).toEqual({
      cliDefault: { description: 'Opus 5.5 · Best for everyday, complex tasks', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      models: [
        { value: 'sonnet', label: 'Sonnet 5.5', description: 'Efficient for routine tasks', efforts: ['low', 'medium', 'high'] },
        // effort 필드가 아예 없는 모델은 effort를 받지 않는다 — 빈 배열이다(null이면 화면이 다섯 단계를 보인다)
        { value: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', description: 'Fastest for quick answers', efforts: [] },
        // 지원한다고만 하고 단계를 주지 않으면 모른다
        { value: 'odd', label: null, description: null, efforts: null }
      ]
    })
  })

  it('계정 정보는 결과 어디에도 없다', () => {
    expect(JSON.stringify(parseInitializeModels(initializeOutput(REAL_MODELS)))).not.toContain('SECRET-ACCOUNT')
  })

  it('줄 앞에 로그인 셸이 찍은 글자가 붙어 있어도 읽는다', () => {
    const out = `motd without newline${initializeOutput([{ value: 'opus', displayName: 'Opus' }]).split('\n')[1]}\n`
    expect(parseInitializeModels(out)?.models.map((m) => m.value)).toEqual(['opus'])
  })

  it('다른 요청의 응답·실패 응답·models가 없는 응답은 목록이 아니다', () => {
    const other = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'someone-else', response: { models: [{ value: 'x' }] } } })
    const failed = JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: 'one-desk-model-choices', error: 'unsupported_request' } })
    expect(parseInitializeModels(`${other}\n${failed}\n`)).toBeNull()
    expect(parseInitializeModels(initializeOutput(undefined))).toBeNull()
    expect(parseInitializeModels('')).toBeNull()
  })

  it('이름이 없는 줄과 겹친 이름은 버린다', () => {
    const parsed = parseInitializeModels(initializeOutput([{ value: '' }, { displayName: 'no value' }, 'junk', { value: 'a' }, { value: 'a', displayName: 'dup' }]))
    expect(parsed?.models).toEqual([{ value: 'a', label: null, description: null, efforts: [] }])
  })
})

interface Call { env: ProcessEnvSpec; input: Parameters<RunCli>[0] }

function harness(answer: (call: Call) => CliOutput | Promise<CliOutput>, names: string[] = []) {
  const calls: Call[] = []
  const listed: Array<[string, string, string | null]> = []
  const catalog = createModelChoiceCatalog({
    run: (env) => async (input) => {
      const call = { env, input }
      calls.push(call)
      return answer(call)
    },
    listNames: async (kind, executable, dialect) => {
      listed.push([kind, executable, dialect])
      return names
    }
  })
  return { catalog, calls, listed }
}

const ok = (stdout: string): CliOutput => ({ code: 0, stdout, stderr: '', failure: null })
const claude = { kind: 'claude-code' as const, executable: 'C:/bin/claude.exe', dialect: null, env: HOST_ENV, cwd: 'D:/repo' }

describe('createModelChoiceCatalog', () => {
  it('claude는 사용자 메시지 없이 initialize 한 줄만 보내고 stdin을 닫는다 — 그 작업 디렉토리에서', async () => {
    const h = harness(() => ok(initializeOutput(REAL_MODELS)))
    const result = await h.catalog.choices(claude)

    expect(result.error).toBeNull()
    expect(result.models.map((m) => m.value)).toEqual(['sonnet', 'claude-haiku-4-5-20251001', 'odd'])
    expect(h.calls).toHaveLength(1)
    const { input } = h.calls[0]!
    expect(input.args).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'])
    expect(input.cwd).toBe('D:/repo')
    const lines = (input.stdin ?? '').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { type: string; request: { subtype: string } })
    // 모델을 부르는 것은 user 메시지다 — 한 줄이라도 섞이면 목록을 볼 때마다 요금이 든다
    expect(lines.map((line) => [line.type, line.request.subtype])).toEqual([['control_request', 'initialize']])
  })

  it('성공한 목록은 다시 띄우지 않고, 동시에 온 조회는 프로세스 하나를 나눠 쓴다', async () => {
    const h = harness(() => ok(initializeOutput(REAL_MODELS)))
    await Promise.all([h.catalog.choices(claude), h.catalog.choices(claude)])
    await h.catalog.choices({ ...claude, cwd: 'D:/other' })
    expect(h.calls).toHaveLength(1)

    h.catalog.refresh()
    await h.catalog.choices(claude)
    expect(h.calls).toHaveLength(2)
  })

  it('실행 환경이나 실행 파일이 다르면 따로 묻는다', async () => {
    const h = harness(() => ok(initializeOutput(REAL_MODELS)))
    await h.catalog.choices(claude)
    await h.catalog.choices({ ...claude, env: { kind: 'wsl', distro: 'Ubuntu' }, executable: '/usr/bin/claude' })
    await h.catalog.choices({ ...claude, executable: 'C:/other/claude.exe' })
    expect(h.calls).toHaveLength(3)
    expect(h.calls[1]!.env).toEqual({ kind: 'wsl', distro: 'Ubuntu' })
  })

  it('못 얻은 것은 캐시하지 않는다 — 까닭을 말하고 다음에 다시 묻는다', async () => {
    let fail = true
    const h = harness(() => fail
      ? { code: null, stdout: '', stderr: '', failure: '20000ms 안에 끝나지 않았습니다' }
      : ok(initializeOutput(REAL_MODELS)))
    const first = await h.catalog.choices(claude)
    expect(first.models).toEqual([])
    expect(first.error).toBe('모델 목록을 조회하지 못했습니다 (20000ms 안에 끝나지 않았습니다)')

    fail = false
    expect((await h.catalog.choices(claude)).error).toBeNull()
    expect(h.calls).toHaveLength(2)
  })

  it('initialize를 모르는 옛 CLI는 목록이 없다고 말한다', async () => {
    const h = harness(() => ok('{"type":"system","subtype":"init"}\n'))
    expect((await h.catalog.choices(claude)).error).toBe('이 버전의 Claude Code는 모델 목록을 알려주지 않습니다.')
  })

  it('띄우는 통로가 던져도 던지지 않는다', async () => {
    const h = harness(() => { throw new Error('spawn EINVAL') })
    await expect(h.catalog.choices(claude)).resolves.toMatchObject({ models: [], error: '모델 목록을 조회하지 못했습니다 (spawn EINVAL)' })
  })

  it('opencode는 models 목록의 이름 그대로다 — 프로세스를 따로 띄우지 않는다', async () => {
    const h = harness(() => ok(''), ['opencode/big-pickle', 'anthropic/claude-sonnet-5'])
    const result = await h.catalog.choices({ kind: 'opencode', executable: 'C:/bin/opencode.exe', dialect: 'v2', env: HOST_ENV, cwd: 'D:/repo' })
    expect(result).toEqual({
      models: [
        { value: 'opencode/big-pickle', label: null, description: null, efforts: null },
        { value: 'anthropic/claude-sonnet-5', label: null, description: null, efforts: null }
      ],
      cliDefault: null,
      error: null
    })
    expect(h.calls).toHaveLength(0)
    expect(h.listed).toEqual([['opencode', 'C:/bin/opencode.exe', 'v2']])
  })
})
