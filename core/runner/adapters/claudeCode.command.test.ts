import { describe, it, expect } from 'vitest'
import { claudeSessionCommand } from './claudeCode'
import { MCP_SERVER_NAME } from '../../mcp/host'
import { HOST_ENV } from '../../wsl/env'
import type { SessionSpec } from '../session/types'
import { ORIGINAL_LD_LIBRARY_PATH } from '../userEnv'
import { asLinuxPackage, USER_LD_LIBRARY_PATH } from '../fixtures/linuxPackageEnv'

function spec(over: Partial<SessionSpec> = {}): SessionSpec {
  return {
    conversationId: 'c1',
    instanceId: 'i1',
    agentKind: 'claude-code',
    env: HOST_ENV,
    cwd: '/tmp/repo',
    model: null,
    effort: null,
    permission: 'edit',
    resumeSessionId: null,
    executable: '/usr/local/bin/claude',
    mcp: null,
    dialect: null,
    ...over
  }
}

const MCP = {
  // 리터럴 'onedesk'를 쓰지 않는다 — 그러면 MCP_SERVER_NAME이 바뀌어도 이
  // 픽스처는 여전히 옛 값과 우연히 일치해 어긋남을 못 잡는다 (전 브랜치
  // 리뷰 I-1). 실제 execution.ts가 채우는 값과 같은 소스를 쓴다.
  serverName: MCP_SERVER_NAME,
  configFile: '/tmp/one-desk/mcp/r1.json',
  token: 'super-secret-token-value',
  url: 'http://127.0.0.1:51234/mcp'
}

describe('claude 세션의 명령', () => {
  it('stream-json에는 반드시 --verbose를 함께 넣는다', () => {
    const { args } = claudeSessionCommand(spec())
    expect(args).toContain('--output-format')
    expect(args).toContain('stream-json')
    // --verbose가 없으면 CLI가 실행을 거부한다 (실측 확인됨)
    expect(args).toContain('--verbose')
  })

  it('지시는 인자가 아니라 stdin의 메시지로 받는다 — 프로세스가 대화 동안 떠 있다 (agent-sessions FR-25)', () => {
    const { args } = claudeSessionCommand(spec())
    const i = args.indexOf('--input-format')
    expect(args.slice(i, i + 2)).toEqual(['--input-format', 'stream-json'])
    expect(args[0]).toBe('-p')
  })

  it('resumeSessionId가 있으면 --resume을 붙인다', () => {
    const { args } = claudeSessionCommand(spec({ resumeSessionId: 'sess-1' }))
    const i = args.indexOf('--resume')
    expect(i).toBeGreaterThanOrEqual(0)
    expect(args[i + 1]).toBe('sess-1')
  })

  it('resumeSessionId가 없으면 --resume을 붙이지 않는다', () => {
    const { args } = claudeSessionCommand(spec())
    expect(args).not.toContain('--resume')
  })

  it('model이 있으면 --model을 붙인다', () => {
    const { args } = claudeSessionCommand(spec({ model: 'sonnet' }))
    const i = args.indexOf('--model')
    expect(args[i + 1]).toBe('sonnet')
  })

  it('effort가 있으면 --effort를 붙인다', () => {
    const { args } = claudeSessionCommand(spec({ effort: 'high' }))
    const i = args.indexOf('--effort')
    expect(i).toBeGreaterThanOrEqual(0)
    expect(args[i + 1]).toBe('high')
  })

  it('effort가 null이면 --effort를 아예 붙이지 않는다', () => {
    // 빈 값은 "CLI 자신의 기본값"이다 — `--effort ''`를 붙이면 그 뜻이 깨진다.
    expect(claudeSessionCommand(spec({ effort: null })).args).not.toContain('--effort')
  })

  it('표에 없는 effort 값도 그대로 넘긴다', () => {
    // CLI가 값을 검증하지 않는다(`--effort bogus`도 통과, 2026-09-22 실측).
    // 어댑터가 거르면 새 단계가 생겼을 때 앱이 먼저 막는다.
    const { args } = claudeSessionCommand(spec({ effort: 'ultra' }))
    expect(args[args.indexOf('--effort') + 1]).toBe('ultra')
  })

  it('cwd와 executable을 SpawnSpec에 담는다', () => {
    const s = claudeSessionCommand(spec())
    expect(s.cwd).toBe('/tmp/repo')
    expect(s.cmd).toBe('/usr/local/bin/claude')
  })
})

describe('claude 세션의 명령 — MCP', () => {
  it('mcp가 null이면 MCP 인자를 붙이지 않는다', () => {
    const { args } = claudeSessionCommand(spec())
    expect(args).not.toContain('--mcp-config')
    expect(args).not.toContain('--strict-mcp-config')
    expect(args.join(' ')).not.toContain('mcp__')
  })

  it('설정 파일 경로를 --mcp-config로 넘긴다', () => {
    const { args } = claudeSessionCommand(spec({ mcp: MCP }))
    const i = args.indexOf('--mcp-config')
    expect(i).toBeGreaterThanOrEqual(0)
    expect(args[i + 1]).toBe(MCP.configFile)
  })

  it('--strict-mcp-config로 사용자의 개인 MCP 설정을 차단한다', () => {
    // 이것이 없으면 사용자 홈의 MCP 서버가 실행에 딸려 들어와, 우리가 통제하지
    // 못하는 도구가 agent에게 열린다.
    const { args } = claudeSessionCommand(spec({ mcp: MCP }))
    expect(args).toContain('--strict-mcp-config')
  })

  it('토큰과 URL이 커맨드 인자에 나타나지 않는다', () => {
    // ps aux로 같은 머신의 다른 사용자에게 인자가 그대로 보인다. 토큰이 인자에
    // 실리면 그 순간 workspace가 열린다.
    const built = claudeSessionCommand(spec({ mcp: MCP }))
    const joined = built.args.join(' ')
    expect(joined).not.toContain(MCP.token)
    expect(joined).not.toContain(MCP.url)
    expect(JSON.stringify(built.env)).not.toContain(MCP.token)
  })

  it('세 권한 모두 allowedTools에 mcp__<MCP_SERVER_NAME>이 들어간다', () => {
    for (const permission of ['read_only', 'edit', 'full'] as const) {
      const { args } = claudeSessionCommand(spec({ permission, mcp: MCP }))
      const i = args.indexOf('--allowedTools')
      expect(i, `${permission}에 --allowedTools가 없다`).toBeGreaterThanOrEqual(0)
      expect(args[i + 1]!.split(',')).toContain(`mcp__${MCP_SERVER_NAME}`)
    }
  })
})

describe('띄우는 환경 (docs/sdlc/linux-launch-env/)', () => {
  it('리눅스 패키지에서는 claude를 사용자의 LD_LIBRARY_PATH로 띄우고 표식은 넘기지 않는다', async () => {
    const env = await asLinuxPackage(() => claudeSessionCommand(spec()).env)
    expect(env['LD_LIBRARY_PATH']).toBe(USER_LD_LIBRARY_PATH)
    expect(env[ORIGINAL_LD_LIBRARY_PATH]).toBeUndefined()
    // 프록시 예외는 그대로 얹힌다
    expect(env['NO_PROXY']).toContain('127.0.0.1')
  })
})

describe('프록시 예외', () => {
  function noProxyOf(over: Record<string, string | undefined>): string {
    const saved = { NO_PROXY: process.env['NO_PROXY'], no_proxy: process.env['no_proxy'] }
    try {
      delete process.env['NO_PROXY']
      delete process.env['no_proxy']
      for (const [k, v] of Object.entries(over)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      return claudeSessionCommand(spec()).env['NO_PROXY'] ?? ''
    } finally {
      for (const k of ['NO_PROXY', 'no_proxy']) delete process.env[k]
      for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    }
  }

  it('NO_PROXY가 없어도 루프백을 넣는다', () => {
    // MCP 서버는 항상 127.0.0.1이다. 사내 프록시가 잡힌 환경에서 이게 빠지면
    // agent의 MCP 요청이 프록시로 나가 30초 뒤 타임아웃으로 죽는다.
    const value = noProxyOf({}).split(',')
    expect(value).toContain('127.0.0.1')
    expect(value).toContain('localhost')
  })

  it('기존 NO_PROXY 항목을 지우지 않는다', () => {
    const value = noProxyOf({ NO_PROXY: 'example.internal' }).split(',')
    expect(value).toContain('example.internal')
    expect(value).toContain('127.0.0.1')
  })

  it('소문자 no_proxy만 있어도 그 항목을 보존한다', () => {
    const value = noProxyOf({ no_proxy: 'example.internal' }).split(',')
    expect(value).toContain('example.internal')
    expect(value).toContain('127.0.0.1')
  })

  it('이미 있는 루프백을 중복해 넣지 않는다', () => {
    const value = noProxyOf({ NO_PROXY: '127.0.0.1' }).split(',')
    expect(value.filter((h) => h === '127.0.0.1')).toHaveLength(1)
  })

  it('대소문자 두 키에 같은 값을 넣는다 — 도구마다 읽는 키가 다르다', () => {
    const env = claudeSessionCommand(spec()).env
    expect(env['no_proxy']).toBe(env['NO_PROXY'])
  })
})
