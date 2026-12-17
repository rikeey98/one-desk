import { describe, it, expect, vi, afterEach } from 'vitest'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { Permission } from '@shared/models'
import { HOST_ENV } from '../../wsl/env'
import { ORIGINAL_LD_LIBRARY_PATH } from '../userEnv'
import { asLinuxPackage, USER_LD_LIBRARY_PATH } from '../fixtures/linuxPackageEnv'
import { opencodePermissionConfig, opencodeV2Config } from '../permission'
import type { AgentSession, SessionDeps, SessionSpec, SignatureInput } from '../session/types'
import type { OpencodeDialect } from '../types'
import { opencodeAcpCommand, opencodeAdapter, opencodeConfigFingerprint, type ConfigProbe } from './opencode'

/**
 * opencode의 세션 프로세스 — 어댑터가 정하는 것 (`docs/sdlc/agent-sessions/` spec FR-12·14·17·22).
 * 세션이 프로토콜로 무엇을 말하는지는 `session/acpSession.test`, 줄을 어떻게 읽는지는 `acp/translate.test`가 본다.
 */

const FAKE = resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures/fake-opencode.mjs')
const dirs: string[] = []
const sessions: AgentSession[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'one-desk-oc-session-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => new Promise<void>((done) => {
    session.onExit(done)
    session.dispose('kill')
  })))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function specOf(over: Partial<SessionSpec> = {}): SessionSpec {
  return {
    conversationId: 'c-1', instanceId: 'i-1', agentKind: 'opencode', executable: '/bin/opencode', env: HOST_ENV,
    cwd: '/tmp/work', permission: 'edit', dialect: 'v1', model: 'opencode/big-pickle', effort: 'high',
    resumeSessionId: 'ses_old', mcp: null, ...over
  }
}

const ALL: Permission[] = ['read_only', 'edit', 'full']
const DEPS: SessionDeps = { onError: () => {}, killGroup: () => {}, killGroupSync: () => {} }

describe('opencodeAcpCommand — 세션 프로세스의 명령 (FR-12·17)', () => {
  it('명령은 `opencode acp` 하나다 — 모델·variant·세션은 인자가 아니라 프로토콜로 간다', () => {
    for (const dialect of ['v1', 'v2'] as const) {
      const built = opencodeAcpCommand(specOf({ dialect }))
      expect(built.cmd).toBe('/bin/opencode')
      expect(built.args).toEqual(['acp'])
      expect(built.cwd).toBe('/tmp/work')
    }
  })

  it.each(ALL)('1.x %s: 권한은 run을 띄우던 때와 같은 값이 OPENCODE_PERMISSION으로 간다', (permission) => {
    const { env } = opencodeAcpCommand(specOf({ permission }))
    expect(JSON.parse(env['OPENCODE_PERMISSION']!)).toEqual(opencodePermissionConfig(permission))
    expect(env['OPENCODE_CONFIG_CONTENT']).toBeUndefined()
  })

  it.each(ALL)('2.x %s: 권한은 OPENCODE_CONFIG_CONTENT의 규칙 목록으로 간다 — 최상위와 agents.build 두 자리', (permission) => {
    const { env } = opencodeAcpCommand(specOf({ dialect: 'v2', permission }))
    const sent = JSON.parse(env['OPENCODE_CONFIG_CONTENT']!) as { permissions: unknown[]; agents: { build: { permissions: unknown[] } } }
    expect(sent).toEqual(opencodeV2Config(permission))
    expect(sent.agents.build.permissions).toEqual(sent.permissions)
    // 2.x에는 그 환경변수가 없다 — 실어도 아무것도 막지 않는다
    expect(env['OPENCODE_PERMISSION']).toBeUndefined()
  })

  it('어느 권한에도 ask를 만들지 않는다', () => {
    for (const dialect of ['v1', 'v2'] as const) {
      for (const permission of ALL) {
        const { env } = opencodeAcpCommand(specOf({ dialect, permission }))
        const text = env['OPENCODE_PERMISSION'] ?? env['OPENCODE_CONFIG_CONTENT'] ?? ''
        expect(/"ask"/.test(text), `${dialect} ${permission}`).toBe(false)
      }
    }
  })

  it('MCP 설정만 파일로 간다 — 토큰은 환경변수에 없다', () => {
    const mcp = { serverName: 'onedesk', configFile: '/tmp/x/opencode.json', token: 'SECRET-TOKEN', url: 'http://127.0.0.1:1' }
    for (const dialect of ['v1', 'v2'] as const) {
      const { env, args } = opencodeAcpCommand(specOf({ dialect, mcp }))
      expect(env['OPENCODE_CONFIG']).toBe('/tmp/x/opencode.json')
      expect(JSON.stringify({ env: Object.entries(env).filter(([k]) => k.startsWith('OPENCODE')), args })).not.toContain('SECRET-TOKEN')
    }
    expect(opencodeAcpCommand(specOf()).env['OPENCODE_CONFIG']).toBeUndefined()
  })

  it('루프백은 프록시를 타지 않는다 — MCP 서버가 127.0.0.1이다', () => {
    const { env } = opencodeAcpCommand(specOf())
    expect(env['NO_PROXY']).toContain('127.0.0.1')
  })

  it.each(['v1', 'v2'] as const)('리눅스 패키지에서는 %s 프로세스를 사용자의 LD_LIBRARY_PATH로 띄우고 표식은 넘기지 않는다 (linux-launch-env)', async (dialect) => {
    const env = await asLinuxPackage(() => opencodeAcpCommand(specOf({ dialect })).env)
    expect(env['LD_LIBRARY_PATH']).toBe(USER_LD_LIBRARY_PATH)
    expect(env[ORIGINAL_LD_LIBRARY_PATH]).toBeUndefined()
  })

  it('방언을 모르면 만들지 않는다 — 조용히 1.x로 떨어지면 2.x가 권한 없이 돈다', () => {
    expect(() => opencodeAcpCommand(specOf({ dialect: null }))).toThrow('버전 방언이 정해지지 않았습니다')
  })
})

describe('설정의 지문과 서명 (FR-14·22)', () => {
  const signature = (over: Partial<SignatureInput> = {}) => opencodeAdapter.sessionSignature({
    executable: '/bin/opencode', env: HOST_ENV, cwd: tempDirOnce(), permission: 'edit', dialect: 'v1',
    model: null, effort: null, ...over
  })
  let shared: string | null = null
  const tempDirOnce = () => (shared ??= tempDir())
  afterEach(() => { shared = null })

  it('모델과 variant는 서명이 아니다 — 바뀌어도 다시 띄우지 않는다', () => {
    expect(signature({ model: 'a/b', effort: 'high' })).toBe(signature({ model: 'c/d', effort: null }))
    expect(signature({ model: 'a/b' })).toBe(signature())
  })

  it('실행 파일·작업 디렉토리·권한·방언·실행 환경이 바뀌면 서명이 바뀐다', () => {
    const base = signature()
    expect(signature({ executable: '/other/opencode' })).not.toBe(base)
    expect(signature({ cwd: tempDir() })).not.toBe(base)
    expect(signature({ permission: 'full' })).not.toBe(base)
    expect(signature({ dialect: 'v2' })).not.toBe(base)
    expect(signature({ env: { kind: 'wsl', distro: 'Ubuntu' } })).not.toBe(base)
    expect(signature()).toBe(base)
  })

  it('프로젝트 설정이 생기거나 바뀌면 서명이 바뀐다 — 다시 띄워 다시 확인한다', () => {
    const cwd = tempDirOnce()
    const before = signature()
    writeFileSync(join(cwd, 'opencode.json'), '{"permission":{"bash":"allow"}}')
    const created = signature()
    expect(created).not.toBe(before)
    // 크기가 같아도 mtime이 다르면 다른 설정이다
    utimesSync(join(cwd, 'opencode.json'), new Date(2020, 0, 1), new Date(2020, 0, 1))
    expect(signature()).not.toBe(created)
  })

  it.each(['opencode.json', 'opencode.jsonc', '.opencode'])('%s를 본다', (name) => {
    const cwd = tempDir()
    const before = opencodeConfigFingerprint(cwd, 'v1')
    if (name === '.opencode') mkdirSync(join(cwd, name))
    else writeFileSync(join(cwd, name), '{}')
    expect(opencodeConfigFingerprint(cwd, 'v1')).not.toBe(before)
  })

  it('없는 파일은 -다 — 없는 폴더에서도 던지지 않는다', () => {
    expect(opencodeConfigFingerprint(join(tempDir(), 'none'), 'v1')).toBe('-|-|-')
    expect(opencodeConfigFingerprint(join(tempDir(), 'none'), 'v2', join(tempDir(), 'none'))).toBe('-|-|-|-|-')
  })

  it('2.x는 전역 설정까지 본다 — 떠 있는 2.x는 설정을 다시 읽는다. 1.x는 보지 않는다', () => {
    const cwd = tempDir()
    const globalDir = tempDir()
    const of = (dialect: OpencodeDialect) => opencodeConfigFingerprint(cwd, dialect, globalDir)
    const v1 = of('v1')
    const v2 = of('v2')
    writeFileSync(join(globalDir, 'opencode.json'), '{"default_agent":"plan"}')
    expect(of('v2')).not.toBe(v2)
    expect(of('v1')).toBe(v1)
    const withJson = of('v2')
    writeFileSync(join(globalDir, 'opencode.jsonc'), '{}')
    expect(of('v2')).not.toBe(withJson)
  })
})

describe('openSession — 띄우기 직전에 확인한다 (FR-14)', () => {
  /** 해결된 설정이 보낸 것 그대로라고 답하는 probe */
  const passing = (permission: Permission): ConfigProbe => vi.fn(async () => JSON.stringify({ permission: opencodePermissionConfig(permission) }))

  it('해결된 권한이 보낸 것과 다르면 던지고 프로세스를 띄우지 않는다', async () => {
    const cwd = tempDir()
    const marker = join(cwd, 'spawned.jsonl')
    // 띄웠다면 가짜가 이 파일을 쓴다
    process.env['ONE_DESK_FAKE_ACP_CAPTURE'] = marker
    try {
      const probe: ConfigProbe = vi.fn(async () => JSON.stringify({ permission: { ...opencodePermissionConfig('edit'), bash: 'ask' } }))
      await expect(opencodeAdapter.openSession(
        specOf({ executable: process.execPath, extraArgs: [FAKE], cwd }), DEPS, probe
      )).rejects.toThrow('bash')
      expect(probe).toHaveBeenCalledTimes(1)
      await new Promise((done) => setTimeout(done, 300))
      expect(() => rmSync(marker)).toThrow()
    } finally {
      delete process.env['ONE_DESK_FAKE_ACP_CAPTURE']
    }
  })

  it('확인은 세션과 같은 실행 파일·작업 디렉토리·권한으로 한다', async () => {
    const cwd = tempDir()
    const probe = passing('read_only')
    const session = await opencodeAdapter.openSession(
      specOf({ executable: process.execPath, extraArgs: [FAKE], cwd, permission: 'read_only' }), DEPS, probe
    )
    sessions.push(session)
    const asked = vi.mocked(probe).mock.calls[0]![0]
    expect(asked).toMatchObject({ executable: process.execPath, cwd })
    expect(JSON.parse(asked.env['OPENCODE_PERMISSION']!)).toEqual(opencodePermissionConfig('read_only'))
  })

  it('통과하면 세션이 뜨고 턴이 돈다 — 띄운 환경의 권한이 확인한 것과 같다', async () => {
    const cwd = tempDir()
    const capture = join(cwd, 'capture.jsonl')
    process.env['ONE_DESK_FAKE_ACP_CAPTURE'] = capture
    try {
      const session = await opencodeAdapter.openSession(
        specOf({ executable: process.execPath, extraArgs: [FAKE], cwd, resumeSessionId: null, permission: 'read_only' }), DEPS, passing('read_only')
      )
      sessions.push(session)
      const events: string[] = []
      const end = await session.runTurn({ runId: 'r-1', prompt: '지시', model: null, effort: null }, {
        rawLine: () => {}, planUsage: () => {},
        event: (e) => { events.push(e.type) }
      })
      expect(end).toMatchObject({ kind: 'reported', status: null })
      expect(events).toContain('result')
      const first = JSON.parse(readFileSync(capture, 'utf8').split('\n')[0]!) as { permission: unknown; spawned: { argv: string[] } }
      expect(first.permission).toEqual(opencodePermissionConfig('read_only'))
      expect(first.spawned.argv).toEqual(['acp'])
    } finally {
      delete process.env['ONE_DESK_FAKE_ACP_CAPTURE']
    }
  })

  it('방언을 모르면 확인에서 막힌다', async () => {
    await expect(opencodeAdapter.openSession(specOf({ dialect: null }), DEPS, passing('edit')))
      .rejects.toThrow('버전 방언이 정해지지 않았습니다')
  })
})
