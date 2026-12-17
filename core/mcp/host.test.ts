import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { makeTestDb } from '../db/repositories/testing'
import { createRepoRepository } from '../db/repositories/repo'
import { createIssueRepository } from '../db/repositories/issue'
import { createMemoRepository } from '../db/repositories/memo'
import { createRunRepository } from '../db/repositories/run'
import { createProposalRepository } from '../db/repositories/proposal'
import { createWorkspaceRepository } from '../db/repositories/workspace'
import { claudeSessionCommand } from '../runner/adapters/claudeCode'
import { HOST_ENV } from '../wsl/env'
import { createMcpHost, MCP_SERVER_NAME, type McpHost } from './host'
import { bridgeFileOf } from './configFile'
import { rpc } from './testing'
import { prepareInTurn } from './turn.testkit'

let host: McpHost
let dir: string
let workspaceId: string

beforeEach(() => {
  const db = makeTestDb()
  workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
  dir = mkdtempSync(resolve(tmpdir(), 'one-desk-mcphost-'))
  host = createMcpHost({
    deps: {
      repos: createRepoRepository(db),
      issues: createIssueRepository(db),
      memos: createMemoRepository(db),
      runs: createRunRepository(db),
      proposals: createProposalRepository(db, () => {}), workspaces: createWorkspaceRepository(db)
    },
    configDir: resolve(dir, 'mcp'),
    execPath: process.execPath,
    execEnv: {},
    bridgePath: fileURLToPath(new URL('./bridge.mjs', import.meta.url))
  })
})

afterEach(() => {
  host.close()
  rmSync(dir, { recursive: true, force: true })
})

const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' }

describe('McpHost', () => {
  it('유효한 토큰이면 tools/list에 응답한다', async () => {
    const p = await prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: HOST_ENV })
    const res = await rpc(p.url, p.token, LIST)
    expect(res.status).toBe(200)
    expect(res.json.result.tools).toBeInstanceOf(Array)
  })

  it('토큰이 없으면 401이다', async () => {
    const p = await prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: HOST_ENV })
    expect((await rpc(p.url, null, LIST)).status).toBe(401)
  })

  it('모르는 토큰이면 401이다', async () => {
    // 토큰은 Authorization 헤더 값으로 들어간다. fetch의 Headers는 ByteString만
    // 받으므로(WHATWG 명세) 비ASCII 문자를 쓰면 요청 자체가 만들어지지 못한다.
    const p = await prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: HOST_ENV })
    expect((await rpc(p.url, 'aaaa-unknown-token', LIST)).status).toBe(401)
  })

  it('release한 토큰은 더 이상 통하지 않는다', async () => {
    // 이 한 줄이 4단계 전체의 보안 경계다. 폐기를 빠뜨리면 끝난 run의 토큰으로
    // workspace를 계속 읽고 쓸 수 있다.
    const p = await prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: HOST_ENV })
    expect((await rpc(p.url, p.token, LIST)).status).toBe(200)
    host.release('r1')
    expect((await rpc(p.url, p.token, LIST)).status).toBe(401)
  })

  describe('토큰은 턴이 도는 동안만 산다 (docs/sdlc/agent-sessions/ FR-16)', () => {
    const CTX = { rootRunId: 'root', permission: 'edit' as const, agentKind: 'claude-code' as const, dialect: null, env: HOST_ENV }

    it('준비만 한 토큰은 401이다 — 턴을 열어야 받는다', async () => {
      // 세션 프로세스는 턴 사이에도 살아 있다. 그동안 그 토큰이 통하면 "run이 없는 동안 서버는 껍데기"가 깨진다.
      const p = await host.prepare({ instanceId: 'proc-1', workspaceId, ...CTX })
      expect((await rpc(p.url, p.token, LIST)).status).toBe(401)

      host.beginTurn('proc-1', 'turn-1')
      expect((await rpc(p.url, p.token, LIST)).status).toBe(200)
    })

    it('턴을 닫으면 다시 401이고, 다음 턴을 열면 같은 토큰이 다시 통한다', async () => {
      const p = await host.prepare({ instanceId: 'proc-1', workspaceId, ...CTX })
      host.beginTurn('proc-1', 'turn-1')
      expect((await rpc(p.url, p.token, LIST)).status).toBe(200)

      host.endTurn('proc-1')
      expect((await rpc(p.url, p.token, LIST)).status).toBe(401)

      host.beginTurn('proc-1', 'turn-2')
      expect((await rpc(p.url, p.token, LIST)).status).toBe(200)
    })

    it('한 프로세스의 턴을 열고 닫아도 다른 프로세스의 토큰은 그대로다', async () => {
      const a = await host.prepare({ instanceId: 'proc-a', workspaceId, ...CTX })
      const b = await host.prepare({ instanceId: 'proc-b', workspaceId, ...CTX })
      host.beginTurn('proc-a', 'turn-a')
      expect((await rpc(a.url, a.token, LIST)).status).toBe(200)
      expect((await rpc(b.url, b.token, LIST)).status).toBe(401)

      host.beginTurn('proc-b', 'turn-b')
      host.endTurn('proc-a')
      expect((await rpc(a.url, a.token, LIST)).status).toBe(401)
      expect((await rpc(b.url, b.token, LIST)).status).toBe(200)
    })

    it('폐기한 프로세스는 턴을 열어도 401이다', async () => {
      const p = await host.prepare({ instanceId: 'proc-1', workspaceId, ...CTX })
      host.release('proc-1')
      host.beginTurn('proc-1', 'turn-1')
      expect((await rpc(p.url, p.token, LIST)).status).toBe(401)
    })

    it('설정 파일의 이름은 프로세스의 것이다 — 턴이 바뀌어도 같은 파일이다', async () => {
      const p = await host.prepare({ instanceId: 'proc-1', workspaceId, ...CTX })
      expect(p.configFile).toMatch(/proc-1\.json$/)
      host.beginTurn('proc-1', 'turn-1')
      host.endTurn('proc-1')
      host.beginTurn('proc-1', 'turn-2')
      expect(existsSync(p.configFile)).toBe(true)
    })
  })

  it('release가 설정 파일도 함께 지운다', async () => {
    const p = await prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: HOST_ENV })
    expect(existsSync(p.configFile)).toBe(true)
    host.release('r1')
    expect(existsSync(p.configFile)).toBe(false)
  })

  it('/mcp가 아닌 경로는 404다', async () => {
    const p = await prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: HOST_ENV })
    const root = p.url.replace('/mcp', '/')
    const res = await fetch(root, { method: 'POST', body: '{}' })
    expect(res.status).toBe(404)
  })

  it('127.0.0.1에만 바인딩한다', async () => {
    const p = await prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: HOST_ENV })
    expect(p.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  })

  it('동시에 두 run을 준비해도 포트를 하나만 연다', async () => {
    // 기동 프로미스를 캐시하지 않으면 두 서버가 뜨고, 한쪽 토큰만 아는 포트가
    // 생겨 절반의 agent가 조용히 연결에 실패한다.
    const [a, b] = await Promise.all([
      prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: HOST_ENV }),
      prepareInTurn(host, { runId: 'r2', rootRunId: 'r2', workspaceId, permission: 'read_only', agentKind: 'claude-code', dialect: null, env: HOST_ENV })
    ])
    expect(new URL(a.url).port).toBe(new URL(b.url).port)
    // 두 토큰 모두 그 포트에서 통한다
    expect((await rpc(a.url, a.token, LIST)).status).toBe(200)
    expect((await rpc(b.url, b.token, LIST)).status).toBe(200)
  })

  it('close 후에는 아무 토큰도 통하지 않는다', async () => {
    const p = await prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: HOST_ENV })
    host.close()
    await expect(rpc(p.url, p.token, LIST)).rejects.toThrow()
  })

  it('설정 파일의 mcpServers 키와 --allowedTools의 mcp__ 접두사가 같은 값에서 나온다', async () => {
    // 전 브랜치 리뷰 I-1. CLI가 도구에 붙이는 이름은 설정 파일의 mcpServers
    // 키에서 나오고(mcp__<그 키>__<도구명>), 승인 목록은 MCP_SERVER_NAME에서
    // 나온다. 둘이 서로 다른 리터럴이면 한쪽만 바뀌었을 때 모든 MCP 호출이
    // 조용히 거부된다 — execution.ts가 실제로 하는 일(host.prepare가 쓴 설정
    // 파일 경로와 MCP_SERVER_NAME을 그대로 어댑터에 넘김)을 재현해 확인한다.
    const p = await prepareInTurn(host, { runId: 'r-name', rootRunId: 'r-name', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: HOST_ENV })
    const parsed = JSON.parse(readFileSync(p.configFile, 'utf8')) as { mcpServers: Record<string, unknown> }
    const configKey = Object.keys(parsed.mcpServers)[0]

    const { args } = claudeSessionCommand({
      conversationId: 'r-name',
      instanceId: 'r-name',
      agentKind: 'claude-code',
      env: HOST_ENV,
      cwd: '/tmp',
      model: null,
      effort: null,
      permission: 'edit',
      resumeSessionId: null,
      executable: '/usr/local/bin/claude',
      mcp: { serverName: MCP_SERVER_NAME, configFile: p.configFile, token: p.token, url: p.url },
      dialect: null
    })
    const i = args.indexOf('--allowedTools')
    expect(args[i + 1]!.split(',')).toContain(`mcp__${configKey}`)
  })
})

describe('prepare — 브리지를 띄울 환경 (docs/sdlc/linux-launch-env/)', () => {
  it.each(['claude-code', 'opencode'] as const)('%s: 받은 execEnv(앱이 뜬 LD_LIBRARY_PATH)를 브리지 env에 싣는다', async (agentKind) => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-host-env-'))
    const db = makeTestDb()
    const workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    const host = createMcpHost({
      deps: { repos: createRepoRepository(db), issues: createIssueRepository(db), memos: createMemoRepository(db), runs: createRunRepository(db), proposals: createProposalRepository(db, () => {}), workspaces: createWorkspaceRepository(db) },
      configDir: resolve(dir, 'mcp'), execPath: '/app/one-desk.bin', bridgePath: '/app/resources/mcp-bridge.mjs',
      execEnv: { LD_LIBRARY_PATH: '/tmp/.mount_one-dAbC/usr/lib' }
    })
    try {
      await prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind, dialect: agentKind === 'opencode' ? 'v1' : null, env: HOST_ENV })
      const body = JSON.parse(readFileSync(resolve(dir, 'mcp', 'r1.json'), 'utf8'))
      const env = agentKind === 'opencode' ? body.mcp[MCP_SERVER_NAME].environment : body.mcpServers[MCP_SERVER_NAME].env
      expect(env['LD_LIBRARY_PATH']).toBe('/tmp/.mount_one-dAbC/usr/lib')
      expect(env['ELECTRON_RUN_AS_NODE']).toBe('1')
    } finally {
      host.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('prepare — opencode 방언 (docs/sdlc/opencode-v2/ FR-13)', () => {
  it.each([['v1', false], ['v2', true]] as const)('%s: 받은 방언의 모양으로 설정 파일을 쓴다', async (dialect, nested) => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-host-dialect-'))
    const db = makeTestDb()
    const workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    const host = createMcpHost({
      deps: { repos: createRepoRepository(db), issues: createIssueRepository(db), memos: createMemoRepository(db), runs: createRunRepository(db), proposals: createProposalRepository(db, () => {}), workspaces: createWorkspaceRepository(db) },
      configDir: resolve(dir, 'mcp'), execPath: '/app/one-desk', bridgePath: '/app/resources/mcp-bridge.mjs', execEnv: {}
    })
    try {
      await prepareInTurn(host, { runId: 'r1', rootRunId: 'r1', workspaceId, permission: 'edit', agentKind: 'opencode', dialect, env: HOST_ENV })
      const body = JSON.parse(readFileSync(resolve(dir, 'mcp', 'r1.json'), 'utf8'))
      expect(body.mcp.servers !== undefined).toBe(nested)
      expect((nested ? body.mcp.servers : body.mcp)[MCP_SERVER_NAME].type).toBe('local')
    } finally {
      host.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('prepare — WSL run (docs/sdlc/wsl-support/ FR-21·23)', () => {
  it('Electron 실행 파일과 설정 파일의 경로만 Linux로 바꾸고, 브리지·인자 파일은 Windows 경로로 인자에 남는다', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-host-wsl-'))
    const db = makeTestDb()
    const workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    const asked: string[] = []
    const host = createMcpHost({
      deps: { repos: createRepoRepository(db), issues: createIssueRepository(db), memos: createMemoRepository(db), runs: createRunRepository(db), proposals: createProposalRepository(db, () => {}), workspaces: createWorkspaceRepository(db) },
      configDir: resolve(dir, 'mcp'), execPath: 'C:\\app\\one-desk.exe', bridgePath: 'C:\\app\\resources\\mcp-bridge.mjs',
      // 리눅스 로더의 변수는 WSL 브리지(Windows 프로세스)에 싣지 않는다 — 아래 env 단언이 본다
      execEnv: { LD_LIBRARY_PATH: '/tmp/.mount_one-dAbC/usr/lib' },
      toLinux: async (distro, p) => { asked.push(`${distro}:${p}`); return `/mnt/host${p.replace(/\\/g, '/')}` }
    })
    try {
      const p = await prepareInTurn(host, { runId: 'r-wsl', rootRunId: 'r-wsl', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: { kind: 'wsl', distro: 'Ubuntu' } })
      expect(p.configFile).toBe(`/mnt/host${resolve(dir, 'mcp', 'r-wsl.json').replace(/\\/g, '/')}`)
      const server = JSON.parse(readFileSync(resolve(dir, 'mcp', 'r-wsl.json'), 'utf8')).mcpServers[MCP_SERVER_NAME]
      // claude가 interop으로 띄우는 것은 Electron 자신이다 — cmd.exe를 거치지 않는다 (§4-C)
      expect(server.command).toBe('/mnt/hostC:/app/one-desk.exe')
      // 브리지·인자 파일은 Windows 프로세스가 읽으므로 Windows 경로 그대로다 — /mnt/…를 주면 Electron이 C:\mnt\…로 읽는다
      expect(server.args).toEqual(['C:\\app\\resources\\mcp-bridge.mjs', bridgeFileOf(resolve(dir, 'mcp'), 'r-wsl')])
      expect(server.env).toEqual({ ELECTRON_RUN_AS_NODE: '1', WSLENV: 'ELECTRON_RUN_AS_NODE' })
      expect(asked).toEqual(['Ubuntu:C:\\app\\one-desk.exe', `Ubuntu:${resolve(dir, 'mcp', 'r-wsl.json')}`])
      expect(readdirSync(resolve(dir, 'mcp')).sort()).toEqual(['r-wsl.bridge.json', 'r-wsl.json'])
      // 토큰은 유효하다 — 인자 파일로 붙는 브리지가 쓴다
      expect(JSON.parse(readFileSync(bridgeFileOf(resolve(dir, 'mcp'), 'r-wsl'), 'utf8')).token).toBe(p.token)
    } finally {
      host.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('경로 변환이 배선되지 않았거나 실패하면 던지고 토큰을 남기지 않는다', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-host-wsl-'))
    const db = makeTestDb()
    const workspaceId = createWorkspaceRepository(db).create({ name: 'ws' }).id
    const host = createMcpHost({
      deps: { repos: createRepoRepository(db), issues: createIssueRepository(db), memos: createMemoRepository(db), runs: createRunRepository(db), proposals: createProposalRepository(db, () => {}), workspaces: createWorkspaceRepository(db) },
      configDir: resolve(dir, 'mcp'), execPath: '/host/electron', execEnv: {}, bridgePath: '/host/bridge.mjs',
      toLinux: async () => { throw new Error('WSL 경로를 변환하지 못했습니다 (Ubuntu): x') }
    })
    try {
      await expect(prepareInTurn(host, { runId: 'r-wsl', rootRunId: 'r-wsl', workspaceId, permission: 'edit', agentKind: 'claude-code', dialect: null, env: { kind: 'wsl', distro: 'Ubuntu' } }))
        .rejects.toThrow('WSL 경로를 변환하지 못했습니다')
      // 설정 파일이 없고, 어떤 토큰으로도 서버에 붙을 수 없다
      expect(existsSync(resolve(dir, 'mcp', 'r-wsl.json'))).toBe(false)
    } finally {
      host.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
