import { describe, it, expect, afterEach, vi } from 'vitest'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createAdapters, createCore, type Core } from './index'
import { DEFAULT_CONCURRENCY_LIMIT } from './db/repositories/setting'
import type { InboxCounts, ItemChange, McpStatus, Run, TaskPayload, TerminalData } from '@shared/models'
import type { PtyProcess, SpawnPty } from './terminal/service'
import { INBOX_RULES, inboxCategory } from '@shared/inbox'
import { ORIGINAL_LD_LIBRARY_PATH } from './runner/userEnv'
import { APP_LD_LIBRARY_PATH, USER_LD_LIBRARY_PATH, asLinuxPackage } from './runner/fixtures/linuxPackageEnv'

// README의 300ms 상한은 readme.test가 본다 — 여기서는 느린 CI가 그 상한에 걸리지 않게 넉넉히 준다
vi.mock('./home/readme', async (original) => {
  const real = await original<typeof import('./home/readme')>()
  return { ...real, readRepoLead: (path: string) => real.readRepoLead(path, 20_000) }
})

const HERE = dirname(fileURLToPath(import.meta.url))
const MIGRATIONS_DIR = resolve(HERE, '../drizzle')
const FAKE_AGENT = resolve(HERE, 'runner/fixtures/fake-claude.mjs')

/**
 * createCore는 실제 파일 DB를 연다 — 재기동 왕복이 이 테스트의 요점이라 인메모리로는
 * 아무것도 검증할 수 없다. 그래서 임시 디렉토리를 쓰고 반드시 shutdown()으로 닫는다
 * (better-sqlite3는 마지막 연결이 닫힐 때 WAL을 체크포인트한다).
 */
const dirs: string[] = []
const cores: Core[] = []

function makeDataDir(): string {
  const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-core-'))
  dirs.push(dir)
  return dir
}

/**
 * 가짜 pty — 터미널은 네이티브 `node-pty`를 주입받는다(docs/sdlc/code-editor/terminal-spec.md FR-21).
 * **pid는 있을 수 없는 번호다** — 앱 종료·repo 삭제가 Windows에서 진짜 `taskkill /T /F`를 부르므로, 실제 프로세스와 겹치는 번호면
 * 그 프로세스를 죽인다. 없는 번호라 taskkill이 실패하고 서비스가 pty의 kill로 되돌아간다 — `killed`가 그것을 센다.
 */
interface FakePty extends PtyProcess { killed: number; file: string; args: string[]; opts: Parameters<SpawnPty>[2]; emit(data: string): void }
const ptys: FakePty[] = []
const fakeSpawnPty: SpawnPty = (file, args, opts) => {
  const dataCbs: Array<(d: string) => void> = []
  const pty: FakePty = {
    pid: 2_147_483_644, killed: 0, file, args, opts,
    onData(cb) { dataCbs.push(cb); return { dispose() {} } },
    onExit() { return { dispose() {} } },
    write() {}, resize() {},
    kill() { this.killed++ },
    emit(d) { for (const cb of dataCbs) cb(d) }
  }
  ptys.push(pty)
  return pty
}

function open(dataDir: string, homeDir?: string, platform: NodeJS.Platform = 'win32'): Core {
  // 홈은 반드시 임시 경로다 — 진짜 홈을 훑으면 개발자마다 결과가 달라진다.
  // platform은 WSL 가용성 판정(wsl-support FR-4)만 가른다 — 기본 win32라 개발 장비에서도 WSL repo를 둘 수 있다.
  const core = createCore({
    dataDir, migrationsDir: MIGRATIONS_DIR, homeDir: homeDir ?? join(dataDir, 'home'), spawnPty: fakeSpawnPty, platform
  })
  cores.push(core)
  return core
}

function close(core: Core): void {
  core.shutdown()
  cores.splice(cores.indexOf(core), 1)
}

/**
 * 임시 폴더를 지운다. 방금 끝낸 프로세스(SIGKILL한 probe, shutdown이 끝낸 agent)가 그 폴더를 cwd로 쥐고 있었으면 Windows가 핸들을
 * 놓기까지 잠깐 걸린다 — 전체 테스트가 같이 도는 부하에서 EBUSY로 흔들렸다. 5초까지 다시 해 본다(그보다 오래 남으면 진짜 누수다).
 */
async function removeDir(dir: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch (err) {
      if (attempt >= 50) throw err
      await new Promise((r) => setTimeout(r, 100))
    }
  }
}

afterEach(async () => {
  ptys.splice(0)
  for (const core of cores.splice(0)) core.shutdown()
  for (const dir of dirs.splice(0)) await removeDir(dir)
})

function seedRun(core: Core, dataDir: string, userPrompt: string) {
  const workspaceId = core.workspaces.create({ name: 'ws' }).id
  return core.runs.create({
    workspaceId,
    agentKind: 'claude-code',
    model: null,
    effort: null,
    cwd: dataDir,
    permission: 'edit',
    userPrompt,
    assembledPrompt: '<task/>',
    // 실제로 만들지 않는다. 아래에서 logs/ 디렉토리의 부재로 "프로세스가 뜨지
    // 않았다"를 판정하므로 여기서 만들어 버리면 그 단언이 무력해진다.
    logPath: join(dataDir, 'logs', 'seed', 'stream.jsonl'),
    context: []
  })
}

describe('createCore', () => {
  it('바꾼 동시 실행 상한이 재기동 후에도 남는다', () => {
    // app_setting의 첫 사용처다. setLimit이 저장을 빠뜨리거나 부팅이 저장된 값을
    // 읽지 않으면 상한이 매 실행마다 조용히 기본값으로 돌아간다 — 화면에는
    // 아무 오류도 안 뜨고, 사용자는 자기가 설정을 안 눌렀다고 생각하게 된다.
    const dataDir = makeDataDir()

    const first = open(dataDir)
    expect(first.queue.snapshot().limit).toBe(DEFAULT_CONCURRENCY_LIMIT)
    expect(first.queue.setLimit(5)).toEqual({ running: 0, limit: 5, waiting: 0 })
    close(first)

    const second = open(dataDir)
    expect(second.queue.snapshot().limit).toBe(5)
    close(second)
  })

  it('상한이 1 미만이면 거부하고 저장된 값을 건드리지 않는다', () => {
    const dataDir = makeDataDir()

    const first = open(dataDir)
    first.queue.setLimit(2)
    expect(() => first.queue.setLimit(0)).toThrow(/1 이상의 정수/)
    close(first)

    const second = open(dataDir)
    expect(second.queue.snapshot().limit).toBe(2)
    close(second)
  })

  it('부팅은 아무것도 시작하지 않고 남아 있던 run만 정리한다', () => {
    // 앱을 여는 행위가 agent 실행을 부르면 안 된다(전체 설계 §14). 지금은 코드를
    // 읽어야만 알 수 있는 성질이라, 실행 가능한 단언으로 고정해 둔다.
    const dataDir = makeDataDir()

    const first = open(dataDir)
    const wasRunning = seedRun(first, dataDir, '실행 중이던 것')
    first.runs.markStarted(wasRunning.id)
    const wasPending = seedRun(first, dataDir, '대기 중이던 것')
    expect(first.runs.get(wasRunning.id).status).toBe('running')
    expect(first.runs.get(wasPending.id).status).toBe('pending')
    close(first)

    const second = open(dataDir)

    expect(second.runs.get(wasRunning.id).status).toBe('interrupted')
    expect(second.runs.get(wasPending.id).status).toBe('canceled')
    // 큐가 비어 있다 — 복구가 대기열에 다시 밀어 넣지 않았다.
    expect(second.queue.snapshot()).toEqual({
      running: 0, limit: DEFAULT_CONCURRENCY_LIMIT, waiting: 0
    })
    // manager는 프로세스를 띄우는 첫 동작으로 <dataDir>/logs/<runId>/를 만든다.
    // 그 디렉토리가 없다는 것이 "아무 프로세스도 뜨지 않았다"의 관측 가능한 증거다.
    expect(existsSync(join(dataDir, 'logs'))).toBe(false)
    close(second)
  })

  /**
   * 실제로 프로세스를 띄우는 유일한 테스트다.
   *
   * emitInbox는 execution의 onRunUpdate 경로에 있으므로, runs.markFinished를 직접
   * 불러서는 그 경로를 지나지 않아 아무것도 검증하지 못한다. 그래서 가짜 CLI를 실제로
   * 돌린다 — resolveAgentPath가 ONE_DESK_AGENT_PATH를 먼저 보므로 그 이음매로 물린다.
   */
  it('run이 끝나면 인박스 카운트를 push한다', async () => {
    const previous = process.env['ONE_DESK_AGENT_PATH']
    process.env['ONE_DESK_AGENT_PATH'] = FAKE_AGENT
    try {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const seen: InboxCounts[] = []
      core.onInboxUpdate((counts) => seen.push(counts))

      const ws = core.workspaces.create({ name: 'ws' }).id
      const run = await core.execution.start({
        workspaceId: ws, agentKind: 'claude-code', cwd: dataDir,
        permission: 'edit', userPrompt: 'x', context: []
      })
      await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'))

      // **숫자를 직접 못 박지 않는다.** 가짜 CLI는 macOS에서 실제로 돌아 succeeded
      // (=완료·미확인, 배지가 세지 않음)로 끝나고, Windows에서는 .mjs라 spawn조차
      // 되지 않아 failed(=배지가 셈)로 끝난다(CLAUDE.md). `toBe(1)`로 박으면
      // **한쪽 플랫폼에서만 초록인 테스트**가 된다.
      //
      // 이 테스트가 지키는 것은 카테고리 규칙이 아니라 **배선**이다: run이 끝나면
      // emitInbox가 불려 지금 집계가 push되는가. 그래서 (a) push가 한 번이라도
      // 일어났고 (b) 마지막 push가 지금 집계와 같은지를 본다 — onRunUpdate에서
      // emitInbox() 한 줄을 지우면 seen이 비어 (a)가 빨개진다.
      await vi.waitFor(() => {
        expect(seen.length).toBeGreaterThan(0)
        expect(seen.at(-1)).toEqual(core.inbox.counts())
      })
      // 어느 플랫폼이든 그 run이 유일한 대화이므로, 집계는 그 대화의 카테고리가
      // 정하는 값과 정확히 같다.
      const finished = core.runs.get(run.id)
      const expected = INBOX_RULES[inboxCategory(finished)].badge ? 1 : 0
      expect(core.inbox.counts().total).toBe(expected)
    } finally {
      // 전역을 건드렸으니 반드시 되돌린다. 남기면 뒤 테스트가 가짜 CLI를 쓴다.
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = previous
    }
  })

  it('workspace를 지우면 그 run의 로그 폴더도 지운다 — 다른 workspace의 로그는 남는다', async () => {
    const previous = process.env['ONE_DESK_AGENT_PATH']
    process.env['ONE_DESK_AGENT_PATH'] = FAKE_AGENT
    try {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const logDirOfRunIn = async (workspaceId: string) => {
        const run = await core.execution.start({
          workspaceId, agentKind: 'claude-code', cwd: dataDir,
          permission: 'edit', userPrompt: 'x', context: []
        })
        await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'))
        return join(dataDir, 'logs', run.id)
      }
      const doomedWorkspace = core.workspaces.create({ name: '지울 것' }).id
      const keptWorkspace = core.workspaces.create({ name: '남길 것' }).id
      const doomed = await logDirOfRunIn(doomedWorkspace)
      const kept = await logDirOfRunIn(keptWorkspace)
      expect(existsSync(doomed)).toBe(true)

      core.workspaces.remove(doomedWorkspace)

      await vi.waitFor(() => expect(existsSync(doomed)).toBe(false))
      expect(existsSync(kept)).toBe(true)
    } finally {
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = previous
    }
  })

  it('workspace를 지우면 그 workspace에서 도는 agent와 기다리는 run을 멈춘다', async () => {
    const keys = ['ONE_DESK_AGENT_PATH', 'ONE_DESK_AGENT_LAUNCHER', 'ONE_DESK_FAKE_DELAY_MS'] as const
    const previous = keys.map((key) => process.env[key])
    process.env['ONE_DESK_AGENT_PATH'] = FAKE_AGENT
    process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
    process.env['ONE_DESK_FAKE_DELAY_MS'] = '60000'
    try {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      core.queue.setLimit(1)
      const workspaceId = core.workspaces.create({ name: '지울 것' }).id
      const start = () => core.execution.start({
        workspaceId, agentKind: 'claude-code', cwd: dataDir,
        permission: 'edit', userPrompt: 'x', context: []
      })
      const running = await start()
      await start()
      await vi.waitFor(() => expect(core.runs.get(running.id).status).toBe('running'))
      expect(core.queue.snapshot()).toMatchObject({ running: 1, waiting: 1 })

      core.workspaces.remove(workspaceId)

      await vi.waitFor(
        () => expect(core.queue.snapshot()).toMatchObject({ running: 0, waiting: 0 }),
        { timeout: 10_000 }
      )
      await vi.waitFor(() => expect(existsSync(join(dataDir, 'logs', running.id))).toBe(false))
    } finally {
      keys.forEach((key, i) => {
        if (previous[i] === undefined) delete process.env[key]
        else process.env[key] = previous[i]
      })
    }
  }, 20_000)

  it('부팅하면 MCP 서버가 뜨고 상태가 listening이 된다', async () => {
    // 이 단언은 예전에 정반대였다("부팅만으로는 포트를 열지 않는다"). 사용자가
    // 상시 기동을 택해 전체 설계 §14의 결정을 뒤집었다 — 지우지 않고 뒤집어,
    // 이 성질이 계속 실행 가능한 단언으로 남게 한다.
    const core = open(makeDataDir())
    await vi.waitFor(() => {
      expect(core.mcpStatus()).toEqual({ state: 'listening', port: expect.any(Number) })
    })
    expect(core.mcpPort()).toBeTypeOf('number')
    close(core)
  })

  it('부팅 기동의 결과를 onMcpStatus로 흘려보낸다', async () => {
    // 창이 먼저 뜨는 경우를 위해 읽기(mcpStatus)와 구독이 둘 다 있어야 한다.
    // 이 테스트는 구독 쪽 — core/index.ts가 emit하는 한 줄을 지키다.
    const core = open(makeDataDir())
    const seen: McpStatus[] = []
    core.onMcpStatus((s) => seen.push(s))
    await vi.waitFor(() => {
      expect(seen.at(-1)).toEqual({ state: 'listening', port: expect.any(Number) })
    })
    close(core)
  })

  it('run이 요금제 사용률을 내면 읽기와 구독 둘 다로 보이고, DB에는 남지 않는다 (plan-usage FR-1·FR-4)', async () => {
    const keys = ['ONE_DESK_AGENT_PATH', 'ONE_DESK_AGENT_LAUNCHER', 'ONE_DESK_FAKE_PLAN_USAGE'] as const
    const previous = keys.map((k) => process.env[k])
    process.env['ONE_DESK_AGENT_PATH'] = FAKE_AGENT
    // 셔뱅이 없는 .mjs다 — Windows는 런처 없이 띄우지 못한다(driver.ts와 같은 통로).
    process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
    process.env['ONE_DESK_FAKE_PLAN_USAGE'] = '0.42'
    try {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      expect(core.planUsage()).toBeNull()
      const seen: unknown[] = []
      core.onPlanUsage((u) => seen.push(u))

      const ws = core.workspaces.create({ name: 'ws' }).id
      const run = await core.execution.start({
        workspaceId: ws, agentKind: 'claude-code', cwd: dataDir,
        permission: 'edit', userPrompt: 'x', context: []
      })
      await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'))

      expect(core.planUsage()).toMatchObject({ fiveHour: { utilization: 0.42 }, sevenDay: { utilization: 0.02 } })
      expect(seen).toEqual([core.planUsage()])
      close(core)

      // 저장하지 않는다 — 다시 켜면 다음 실행까지 없다.
      expect(open(dataDir).planUsage()).toBeNull()
    } finally {
      keys.forEach((k, i) => {
        const v = previous[i]
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      })
    }
  })

  // 리눅스 패키지 (docs/sdlc/linux-launch-env/) — agent는 사용자의 셸에서 띄운 것처럼, 그 agent가 띄울 MCP 브리지(앱 자신의
  // 실행 파일)는 앱이 뜬 값으로. createCore가 브리지 env를 한 번 정하므로 core를 여는 것부터 그 환경 안이다.
  it('리눅스 패키지에서는 agent를 사용자의 LD_LIBRARY_PATH로 띄우고, 그 agent가 띄울 MCP 브리지에는 앱이 뜬 값을 준다', async () => {
    const dataDir = makeDataDir()
    const capture = join(dataDir, 'env.json')
    const cli = join(dataDir, 'fake-env-claude.mjs')
    writeFileSync(cli, [
      "import { readFileSync, writeFileSync } from 'node:fs'",
      "const i = process.argv.indexOf('--mcp-config')",
      "const server = i === -1 ? null : Object.values(JSON.parse(readFileSync(process.argv[i + 1], 'utf8')).mcpServers)[0]",
      'writeFileSync(process.env.ONE_DESK_ENV_CAPTURE, JSON.stringify({',
      '  ld: process.env.LD_LIBRARY_PATH ?? null,',
      `  marker: process.env.${ORIGINAL_LD_LIBRARY_PATH} ?? null,`,
      '  bridgeLd: server?.env?.LD_LIBRARY_PATH ?? null',
      '}))',
      'process.stdin.resume()',
      // 떠 있는 세션이다 — 메시지 한 줄이 오면 답하고, stdin이 닫히면 끝난다
      "process.stdin.once('data', () => {",
      "  process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' }) + '\\n')",
      "  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's' }) + '\\n')",
      '})',
      "process.stdin.on('end', () => {})"
    ].join('\n'), { mode: 0o755 })
    const keys = ['ONE_DESK_AGENT_PATH', 'ONE_DESK_AGENT_LAUNCHER', 'ONE_DESK_ENV_CAPTURE'] as const
    const previous = keys.map((k) => process.env[k])
    process.env['ONE_DESK_AGENT_PATH'] = cli
    process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
    process.env['ONE_DESK_ENV_CAPTURE'] = capture
    try {
      await asLinuxPackage(async () => {
        const core = open(dataDir)
        const ws = core.workspaces.create({ name: 'ws' }).id
        const run = await core.execution.start({
          workspaceId: ws, agentKind: 'claude-code', cwd: dataDir, permission: 'edit', userPrompt: 'x', context: []
        })
        await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'))
        expect(core.runs.get(run.id).status).toBe('succeeded')
        close(core)
      })
      expect(JSON.parse(readFileSync(capture, 'utf8'))).toEqual({
        ld: USER_LD_LIBRARY_PATH, marker: null, bridgeLd: APP_LD_LIBRARY_PATH
      })
    } finally {
      keys.forEach((k, i) => {
        const v = previous[i]
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      })
    }
  })

  it('실행이 시작되면 MCP 서버가 127.0.0.1에 뜬다', async () => {
    const previous = process.env['ONE_DESK_AGENT_PATH']
    process.env['ONE_DESK_AGENT_PATH'] = FAKE_AGENT
    try {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      const run = await core.execution.start({
        workspaceId: ws, agentKind: 'claude-code', cwd: dataDir,
        permission: 'edit', userPrompt: 'x', context: []
      })
      expect(core.mcpPort()).toBeTypeOf('number')
      await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'))
      close(core)
    } finally {
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = previous
    }
  })

  describe('대화 종료와 이름', () => {
    /**
     * 배선 테스트다 — 저장소의 동작은 `run.test.ts`가 본다. 여기서 지키는 것은
     * **core가 두 이벤트를 내보내는가**뿐이다 (spec FR-15). 빠뜨리면 화면이
     * 조용히 낡는다: 종료해도 배지가 안 줄고, 이름을 바꿔도 도크가 그대로다.
     */
    function finishedRun(core: Core, dataDir: string) {
      const seeded = seedRun(core, dataDir, '대상')
      core.runs.markFinished(seeded.id, {
        status: 'failed', resultText: null, externalSessionId: null,
        needsAnswer: false, exitCode: 1, errorMessage: '깨짐', usage: null
      })
      return seeded
    }

    it('끝내면 run 갱신과 인박스 카운트를 모두 push한다', () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const seeded = finishedRun(core, dataDir)
      expect(core.inbox.counts().total).toBe(1)

      const runsSeen: Run[] = []
      const countsSeen: InboxCounts[] = []
      core.onRunUpdate((r) => runsSeen.push(r))
      core.onInboxUpdate((c) => countsSeen.push(c))

      const closed = core.conversations.close(seeded.id)

      expect(closed.closedAt).toBeTypeOf('number')
      expect(runsSeen.at(-1)?.id).toBe(seeded.id)
      expect(countsSeen.at(-1)).toEqual({ total: 0, byWorkspace: {} })
    })

    it('이름을 바꾸면 run 갱신을 push한다', () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const seeded = finishedRun(core, dataDir)

      const runsSeen: Run[] = []
      const countsSeen: InboxCounts[] = []
      core.onRunUpdate((r) => runsSeen.push(r))
      core.onInboxUpdate((c) => countsSeen.push(c))

      const renamed = core.conversations.rename(seeded.id, '로그인 정리')

      expect(renamed.title).toBe('로그인 정리')
      expect(runsSeen.at(-1)?.title).toBe('로그인 정리')
      // 이름은 인박스 소속을 바꾸지 않지만 같은 경로로 흘려보낸다 — 목록의 제목이
      // 인박스 항목에도 쓰일 수 있고, 한쪽만 보내면 어느 화면이 낡는지가 배선에
      // 따라 달라진다.
      expect(countsSeen.at(-1)).toEqual(core.inbox.counts())
    })
  })

  it('확인함을 누르면 카운트가 줄어든 것을 push한다', () => {
    // 여기서는 프로세스를 띄울 필요가 없다. seedRun으로 행을 만들고 끝난 상태로
    // 바꾼 뒤, inbox.markReviewed가 스스로 push하는지만 본다.
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const seeded = seedRun(core, dataDir, '확인 대상')
    // 배지가 세는 카테고리로 끝낸다 — 완료·미확인은 애초에 0이라(shared/inbox.ts의
    // INBOX_RULES, spec FR-4) succeeded로 두면 "줄어든 것을 push한다"를 확인할 수 없다.
    core.runs.markFinished(seeded.id, {
      status: 'failed', resultText: null, externalSessionId: null,
      needsAnswer: false, exitCode: 1, errorMessage: '깨짐',
      usage: null
    })
    expect(core.inbox.counts().total).toBe(1)

    const seen: InboxCounts[] = []
    core.onInboxUpdate((counts) => seen.push(counts))
    core.inbox.markReviewed(seeded.id, 'confirmed')

    expect(seen.at(-1)).toEqual({ total: 0, byWorkspace: {} })
    expect(core.inbox.list()).toHaveLength(0)
  })
})

describe('createAdapters', () => {
  it('opencode는 OpenCode 어댑터를 쓴다', () => {
    // 임시 매핑(opencode → claudeCodeAdapter)이 남아 있으면 여기서 걸린다.
    // 배선 한 줄은 그 자체로 되돌릴 수 있는 변이다.
    expect(createAdapters()['opencode'].kind).toBe('opencode')
  })

  it('claude-code 매핑은 그대로다', () => {
    expect(createAdapters()['claude-code'].kind).toBe('claude-code')
  })
})

describe('@ 파일 검색 배선 (docs/sdlc/input-triggers/)', () => {
  it('core.files.search가 등록된 repo의 git 목록에서 찾는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const repoPath = join(dataDir, 'repo')
    mkdirSync(join(repoPath, 'notes'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repoPath })
    writeFileSync(join(repoPath, 'notes', 'a.txt'), 'x')
    const repoId = (await core.repos.create({ workspaceId, name: 'api', path: repoPath })).id

    const result = await core.files.search({ workspaceId, repoId, query: 'a.txt', scope: 'mention' })

    expect(result).toEqual({ ok: true, files: [{ path: 'notes/a.txt' }], truncated: false })
    close(core)
  })
})

describe('asset 스캔 배선', () => {
  it('repo를 등록하면 그 repo를 훑는다', async () => {
    // 설계 §3-2의 세 시점 중 하나. 이 한 줄이 빠져도 새로고침으로는 목록이
    // 채워지므로, 테스트가 없으면 "등록해도 안 뜬다"를 아무도 못 잡는다.
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id

    const repoPath = join(dataDir, 'repo')
    const skillDir = join(repoPath, '.claude', 'skills', '알파')
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: 알파\ndescription: 스킬\n---\n')

    core.repos.create({ workspaceId, name: 'api', path: repoPath })

    await vi.waitFor(() => {
      expect(core.assets.list({ workspaceId }).map((a) => a.name)).toEqual(['알파'])
    })
    close(core)
  })

  it('rescan은 다시 훑고 갱신된 목록을 준다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const repoPath = join(dataDir, 'repo')
    mkdirSync(repoPath, { recursive: true })
    core.repos.create({ workspaceId, name: 'api', path: repoPath })

    // 등록 뒤에 파일이 생겼다 — 새로고침이 이 경우를 위해 있다.
    const skillDir = join(repoPath, '.claude', 'skills', '베타')
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: 베타\n---\n')

    const after = await core.assets.rescan(workspaceId)
    expect(after.map((a) => a.name)).toEqual(['베타'])
    close(core)
  })
})

describe('글로벌 asset', () => {
  function writeGlobalSkill(home: string, name: string): void {
    const d = join(home, '.claude', 'skills', name)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: 설명\n---\n`)
  }

  it('부팅하면 글로벌 경로를 훑는다', async () => {
    // repo를 하나도 등록하지 않았는데도 보여야 한다.
    const dataDir = makeDataDir()
    const home = join(dataDir, 'home')
    writeGlobalSkill(home, '글로벌 알파')

    const core = open(dataDir, home)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id

    // workspace가 부팅 뒤에 생겼으므로 한 번 훑어준다.
    await core.assets.rescan(workspaceId)
    expect(core.assets.list({ workspaceId }).map((a) => a.name)).toEqual(['글로벌 알파'])
    close(core)
  })

  it('설정에서 경로를 바꾸면 그 경로를 훑는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir, join(dataDir, 'home'))
    const workspaceId = core.workspaces.create({ name: 'ws' }).id

    const other = join(dataDir, 'other-home')
    writeGlobalSkill(other, '다른 곳 것')
    await core.settings.setGlobalRoots({
      claude: [join(other, '.claude', 'skills')], opencode: []
    })

    // setGlobalRoots가 스스로 다시 훑으므로 새로고침 없이 보인다.
    expect(core.assets.list({ workspaceId }).map((a) => a.name)).toEqual(['다른 곳 것'])
    close(core)
  })

  it('run이 끝나면 그 workspace를 다시 훑는다', async () => {
    // agent가 실행 중에 만든 skill 파일이 새로고침 없이 뜬다.
    const dataDir = makeDataDir()
    const core = open(dataDir, join(dataDir, 'home'))
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const repoPath = join(dataDir, 'repo')
    mkdirSync(repoPath, { recursive: true })
    await core.repos.create({ workspaceId, name: 'api', path: repoPath })
    expect(core.assets.list({ workspaceId })).toEqual([])

    // agent가 실행 중에 만든 skill 파일을 흉내낸다. **run을 띄우기 전에 써 둔다** —
    // 시작한 뒤에 쓰면 Windows에서만 터진다. 거기서는 .mjs 픽스처를 직접 실행하지
    // 못해 spawn이 곧바로 실패하고, run이 start()가 resolve되기도 전에 끝나 버린다.
    // 유일한 재스캔이 그때 이미 지나가므로 뒤늦게 쓴 파일은 영영 안 보인다.
    writeGlobalSkill(repoPath, '실행 중 생김')
    // 파일이 생겼다고 목록이 차지는 않는다 — 아무도 아직 훑지 않았다.
    // 아래 단언이 통과한다면 그것은 run이 끝나며 돈 재스캔 때문이다.
    expect(core.assets.list({ workspaceId })).toEqual([])

    const prev = process.env['ONE_DESK_AGENT_PATH']
    process.env['ONE_DESK_AGENT_PATH'] = FAKE_AGENT
    try {
      const run = await core.execution.start({
        workspaceId, agentKind: 'claude-code', model: null, effort: null, cwd: repoPath,
        permission: 'edit', userPrompt: 'x', context: []
      })
      // status가 아니라 endedAt으로 기다린다 — 재스캔은 endedAt !== null로만 걸리고,
      // Windows에서는 가짜 CLI의 run이 늘 failed로 끝난다(이 파일의 다른 run
      // 테스트가 전부 endedAt만 보는 이유다).
      await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'))
      await vi.waitFor(() => {
        expect(core.assets.list({ workspaceId }).map((a) => a.name)).toEqual(['실행 중 생김'])
      })
    } finally {
      if (prev === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = prev
      close(core)
    }
  })
})

describe('슬래시 커맨드 배선', () => {
  /** 가짜 CLI를 물리는 env를 걸었다가 반드시 되돌린다 — 남기면 뒤 테스트가 그것을 쓴다. */
  async function withAgentPath<T>(path: string, fn: () => Promise<T>): Promise<T> {
    const previous = process.env['ONE_DESK_AGENT_PATH']
    process.env['ONE_DESK_AGENT_PATH'] = path
    try {
      return await fn()
    } finally {
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = previous
    }
  }

  it('실행 파일을 찾지 못하면 던지지 않고 빈 목록과 사유를 준다', async () => {
    // preflight 실패가 예외로 새면 IPC 핸들러가 거부되고 피커는 사유 없이 비어 보인다.
    // 사유는 preflight의 것을 그대로 — 설정한 경로가 무엇이었는지 화면에서 보여야 한다.
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const missing = join(dataDir, '없는-claude')

    const result = await withAgentPath(missing, () => core.commands.list({ workspaceId, cwd: dataDir }))

    expect(result).toEqual({ commands: [], error: expect.stringContaining(missing) })
    // 앱은 멀쩡하다 — core가 계속 응답하고 아무 프로세스도 뜨지 않았다.
    expect(core.queue.snapshot().running).toBe(0)
    expect(existsSync(join(dataDir, 'logs'))).toBe(false)
    close(core)
  })

  it('목록을 얻어도 슬롯·큐·run 테이블·이벤트에 흔적이 없다 (FR-11)', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    // run 테이블이 비어 있으면 "같다"가 자명하다 — 행을 하나 두고 본다.
    const seeded = seedRun(core, dataDir, '기존 것')
    const workspaceId = seeded.workspaceId
    const leaked: unknown[] = []
    core.onRunEvent((e) => leaked.push(e))
    core.onRunUpdate((r) => leaked.push(r))
    core.onQueueUpdate((s) => leaked.push(s))
    const queueBefore = core.queue.snapshot()
    const runsBefore = core.runs.list(workspaceId)

    await withAgentPath(FAKE_AGENT, () => core.commands.list({ workspaceId, cwd: dataDir }))

    expect(core.queue.snapshot()).toEqual(queueBefore)
    expect(core.runs.list(workspaceId)).toEqual(runsBefore)
    expect(leaked).toEqual([])
    // manager는 프로세스를 띄우는 첫 동작으로 logs/를 만든다 — 없다는 것이
    // 탐색이 RunManager를 타지 않았다는 관측 가능한 증거다.
    expect(existsSync(join(dataDir, 'logs'))).toBe(false)
    close(core)
  })

  /**
   * 아래는 shebang 스크립트를 실행 파일로 직접 띄운다. Windows에는 shebang 실행이 없어
   * 성립하지 않는다 — probe.test.ts와 같은 규칙으로 스킵한다.
   */
  describe.skipIf(process.platform === 'win32')('가짜 CLI를 실제로 띄운다', () => {
    it('픽스처의 init에서 터미널 전용을 뺀 목록을 준다', async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const workspaceId = core.workspaces.create({ name: 'ws' }).id

      const result = await withAgentPath(FAKE_AGENT, () => core.commands.list({ workspaceId, cwd: dataDir }))

      expect(result).toEqual({
        commands: [
          { name: 'code-review', description: null, usesArguments: false },
          { name: 'compact', description: null, usesArguments: false },
          { name: 'pinetest', description: null, usesArguments: false }
        ],
        error: null
      })
      close(core)
    })

    it('설명은 넘긴 homeDir에서 읽는다', async () => {
      // opts.homeDir가 describe까지 닿는 한 줄. 빈 문자열이나 cwd를 넘겨도 위 테스트는
      // 통과하므로 따로 고정한다 — 배선 한 줄은 그 자체로 되돌릴 수 있는 변이다.
      const dataDir = makeDataDir()
      const home = join(dataDir, 'home')
      const commandsDir = join(home, '.claude', 'commands')
      mkdirSync(commandsDir, { recursive: true })
      writeFileSync(join(commandsDir, 'pinetest.md'), '---\ndescription: 솔잎 검사\n---\n$ARGUMENTS를 검사한다\n')
      const core = open(dataDir, home)
      const workspaceId = core.workspaces.create({ name: 'ws' }).id

      const { commands } = await withAgentPath(FAKE_AGENT, () => core.commands.list({ workspaceId, cwd: dataDir }))

      expect(commands.find((c) => c.name === 'pinetest'))
        .toEqual({ name: 'pinetest', description: '솔잎 검사', usesArguments: true })
      close(core)
    })

    it('실패한 조회는 수동 새로고침으로 다시 얻는다', async () => {
      // 경로를 고친 뒤 새로고침하면 실패한 캐시를 버리고 다시 탐색한다.
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const workspaceId = core.workspaces.create({ name: 'ws' }).id
      const target = { workspaceId, cwd: dataDir }

      const failed = await withAgentPath(join(dataDir, '없는-claude'), () => core.commands.list(target))
      const retried = await withAgentPath(FAKE_AGENT, () => core.commands.refresh(target))

      expect(failed.commands).toEqual([])
      expect(retried.error).toBeNull()
      expect(retried.commands.map((c) => c.name)).toEqual(['code-review', 'compact', 'pinetest'])
      close(core)
    })

    it('run이 끝나도 다시 탐색하지 않는다 (FR-13)', async () => {
      // createCore에는 probe를 주입할 이음매가 없다 — 그래서 spawn 자체를 센다. 가짜 CLI 앞에
      // argv를 기록해 도구를 비운 probe만 센다. read_only run도 --tools를 쓰지만 값이 비어 있지 않다.
      const dataDir = makeDataDir()
      const spawnLog = join(dataDir, 'spawns.jsonl')
      const counting = join(dataDir, 'counting-claude.mjs')
      writeFileSync(counting, [
        '#!/usr/bin/env node',
        "import { appendFileSync } from 'node:fs'",
        `appendFileSync(${JSON.stringify(spawnLog)}, JSON.stringify(process.argv.slice(2)) + '\\n')`,
        `await import(${JSON.stringify(pathToFileURL(FAKE_AGENT).href)})`,
        ''
      ].join('\n'), { mode: 0o755 })
      const probeSpawns = (): number => existsSync(spawnLog)
        ? readFileSync(spawnLog, 'utf8').trim().split('\n').filter((line) => {
            const args = JSON.parse(line) as string[]
            return args[args.indexOf('--tools') + 1] === ''
          }).length
        : 0

      const core = open(dataDir)
      const workspaceId = core.workspaces.create({ name: 'ws' }).id
      const target = { workspaceId, cwd: dataDir }

      await withAgentPath(counting, async () => {
        const first = await core.commands.list(target)
        expect(first.error).toBeNull()
        expect(probeSpawns()).toBe(1)

        const run = await core.execution.start({
          workspaceId, agentKind: 'claude-code', cwd: dataDir,
          permission: 'edit', userPrompt: 'x', context: []
        })
        await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'))

        // 끝난 뒤의 list가 캐시를 맞으면 CLI가 다시 뜨지 않는다. onRunUpdate가 refresh를
        // 불렀다면 캐시가 비워져 여기서(또는 이미) 한 번 더 떴다 — 진행 중인 조회를 나눠
        // 쓰는 규칙 때문에 그 spawn이 아직 안 찍혔어도 이 await가 그것을 기다린다.
        const after = await core.commands.list(target)
        expect(after).toEqual(first)
        expect(probeSpawns()).toBe(1)
      })
      close(core)
    })
  })
})

describe('WSL repo의 실행 판정 (docs/sdlc/wsl-support/ FR-7·FR-12·FR-13)', () => {
  const FAKE_WSL = resolve(HERE, 'runner/fixtures/fake-wsl.mjs')
  const WSL_PATH = '\\\\wsl$\\Ubuntu\\home\\me\\api'

  /** 가짜 wsl.exe·런처·캡처를 걸었다가 반드시 되돌린다 */
  async function withWsl<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
    const keys = ['ONE_DESK_WSL_PATH', 'ONE_DESK_AGENT_LAUNCHER', 'ONE_DESK_WSL_CAPTURE', 'ONE_DESK_AGENT_PATH', 'ONE_DESK_FAKE_WSL_CLAUDE'] as const
    const previous = keys.map((k) => process.env[k])
    for (const k of keys) delete process.env[k]
    process.env['ONE_DESK_WSL_PATH'] = FAKE_WSL
    process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
    for (const [k, v] of Object.entries(vars)) { if (v !== undefined) process.env[k] = v }
    try {
      return await fn()
    } finally {
      keys.forEach((k, i) => { if (previous[i] === undefined) delete process.env[k]; else process.env[k] = previous[i] })
    }
  }

  function readCapture(file: string): string[][] {
    return readFileSync(file, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { argv: string[] }).argv)
  }

  it('WSL repo에서 OpenCode는 시작 전에 막힌다 — 어댑터가 아니라 core의 판정이다 (FR-7)', async () => {
    await withWsl({}, async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })
      const run = await core.execution.start({
        workspaceId: ws, agentKind: 'opencode', cwd: WSL_PATH, permission: 'edit', userPrompt: 'x', context: []
      })
      const stored = core.runs.get(run.id)
      expect(stored.status).toBe('failed')
      expect(stored.startedAt).toBeNull()
      expect(stored.errorMessage).toContain('WSL repo에서는 OpenCode')
      close(core)
    })
  })

  it('repo의 실행 환경을 바꾸면 옛 환경에서 떠 있던 agent 프로세스가 내려간다 (agent-sessions FR-9의 4)', async () => {
    // 경로는 그대로다 — 환경만 바뀐다. 그 대화에 다음 턴이 없으면 서명으로 갈아 띄울 계기도 없다
    await withWsl({ ONE_DESK_AGENT_PATH: FAKE_AGENT }, async () => {
      const core = open(makeDataDir())
      const ws = core.workspaces.create({ name: 'ws' }).id
      const repo = await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })
      const run = await core.execution.start({
        workspaceId: ws, agentKind: 'claude-code', cwd: WSL_PATH, permission: 'edit', userPrompt: 'x', context: []
      })
      await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'), { timeout: 15_000 })
      expect(core.liveAgentProcesses()).toBe(1)

      await core.repos.update({ id: repo.id, agentEnv: 'host' })
      expect(core.liveAgentProcesses()).toBe(0)
      close(core)
    })
  }, 30_000)

  it('WSL repo의 claude는 WSL 안에서 판정하고(test -x) wsl.exe -d <distro> --cd <linux 경로>로 뜬다', async () => {
    const dataDir = makeDataDir()
    const capture = join(dataDir, 'wsl.jsonl')
    await withWsl({ ONE_DESK_WSL_CAPTURE: capture, ONE_DESK_AGENT_PATH: FAKE_AGENT }, async () => {
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })
      const run = await core.execution.start({
        workspaceId: ws, agentKind: 'claude-code', cwd: WSL_PATH, permission: 'edit', userPrompt: 'x', context: []
      })
      await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'))
      const calls = readCapture(capture)
      // 판정: 명시 경로(ONE_DESK_AGENT_PATH)는 WSL 안의 test -x로 본다 — Windows의 access()가 아니다
      expect(calls[0]).toEqual(['-d', 'Ubuntu', '--exec', 'test', '-x', FAKE_AGENT])
      // 실행: 그 distro 안, 그 Linux 경로에서
      const launch = calls.find((c) => c.includes('--cd'))
      expect(launch?.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--cd', '/home/me/api', '--exec'])
      expect(launch).toContain('--output-format')
      // run 행의 cwd는 UNC 그대로다 (FR-15)
      expect(core.runs.get(run.id).cwd).toBe(WSL_PATH)
      // 런처: /bin/sh <launcher.sh의 Linux 경로> <pidfile의 Linux 경로> 가 실행 파일 앞에 선다 (FR-10·11) — 둘 다 wslpath로 바꾼 것
      const i = launch!.indexOf('/bin/sh')
      expect(i).toBeGreaterThan(0)
      expect(launch![i + 1]).toMatch(/^\/mnt\/.*launcher\.sh$/)
      // pidfile의 이름은 run이 아니라 세션 프로세스의 것이다 (agent-sessions FR-16a)
      expect(launch![i + 2]).toMatch(/^\/mnt\/.*\/wsl\/[0-9a-f-]{36}\.pid$/)
      expect(launch![i + 2]).not.toContain(run.id)
      // wslpath는 userData 아래를 접두사로 만든다 — 묻는 것은 userData·런처·Electron 실행 파일 셋뿐이고 pidfile·MCP 설정 파일은
      // userData 아래라 묻지 않는다 (FR-11). 브리지·인자 파일은 Windows 프로세스가 읽어 Windows 경로로 인자에 남는다. claude가
      // interop으로 띄우는 것은 Electron 자신이다 — cmd.exe는 묻지도 띄우지도 않는다 (FR-23 개정, §4-C)
      const asked = calls.filter((c) => c.includes('wslpath')).map((c) => c.at(-1))
      expect(asked).toHaveLength(3)
      expect(asked).toContain(process.execPath)
      expect(asked.some((p) => /cmd\.exe$/i.test(p ?? ''))).toBe(false)
      // 끝나면 pidfile이 없다 (FR-19)
      expect(readdirSync(join(dataDir, 'wsl')).filter((name) => name.endsWith('.pid'))).toEqual([])
      // MCP 설정 파일도 WSL 안의 경로로 넘어간다 (FR-21) — 브리지는 Windows에 남는다
      const mcpArg = launch![launch!.indexOf('--mcp-config') + 1]
      expect(mcpArg).toMatch(/^\/mnt\/.*\/mcp\/[0-9a-f-]{36}\.json$/)
      // 설정 파일과 pidfile은 같은 프로세스의 것이다 — 이름이 같다
      expect(mcpArg!.split('/').at(-1)!.replace('.json', '')).toBe(launch![i + 2]!.split('/').at(-1)!.replace('.pid', ''))
      close(core)
    })
  })

  it('모델 목록은 그 repo의 실행 환경에서 묻는다 — WSL repo면 WSL 안의 claude가 답하고, OpenCode는 실행과 같은 까닭으로 빈다 (model-picker FR-10·11)', async () => {
    const dataDir = makeDataDir()
    const capture = join(dataDir, 'wsl.jsonl')
    await withWsl({ ONE_DESK_WSL_CAPTURE: capture, ONE_DESK_AGENT_PATH: FAKE_AGENT }, async () => {
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })

      const choices = await core.workspaces.modelChoices(ws, WSL_PATH)

      // 가짜 CLI가 initialize에 답한 모델 — 기본 항목은 목록이 아니라 cliDefault다
      expect(choices['claude-code'].error).toBeNull()
      expect(choices['claude-code'].models.map((m) => m.value)).toEqual(['opus', 'sonnet', 'fake-haiku-legacy'])
      expect(choices['claude-code'].cliDefault?.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
      // 같은 응답의 계정 정보는 core 밖으로 나가지 않는다
      expect(JSON.stringify(choices)).not.toContain('FAKE-ACCOUNT-MUST-NOT-LEAK')
      // 그 distro 안, 그 repo에서 떴다 — Windows의 claude가 아니다
      const asked = readCapture(capture).find((c) => c.includes('--input-format'))
      expect(asked?.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--cd', '/home/me/api', '--exec'])
      // 실행이 막는 조합은 목록도 같은 말로 빈다
      expect(choices.opencode.models).toEqual([])
      expect(choices.opencode.error).toContain('WSL repo에서는 OpenCode')
      close(core)
    })
  })

  it('모델 목록은 던지지 않는다 — 작업 디렉토리가 없거나 실행 파일을 못 찾으면 까닭과 함께 빈 목록이다', async () => {
    const previous = process.env['ONE_DESK_AGENT_PATH']
    process.env['ONE_DESK_AGENT_PATH'] = join(makeDataDir(), '없는-실행-파일')
    try {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      const empty = await core.workspaces.modelChoices(ws, '')
      expect(empty['claude-code']).toEqual({ models: [], cliDefault: null, error: '작업 디렉토리를 고르면 목록을 불러옵니다.' })
      const missing = await core.workspaces.modelChoices(ws, dataDir)
      expect(missing['claude-code'].models).toEqual([])
      expect(missing['claude-code'].error).toBeTruthy()
      expect(missing.opencode.error).toBeTruthy()
      // 없는 workspace도 던지지 않는다
      await expect(core.workspaces.modelChoices('없는-id', dataDir)).resolves.toBeTruthy()
      close(core)
    } finally {
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = previous
    }
  })

  it('WSL repo가 있는 workspace의 글로벌 skill 경로는 그 distro의 홈을 묻고(한 번) UNC로 훑는다 (FR-27)', async () => {
    const dataDir = makeDataDir()
    const capture = join(dataDir, 'wsl.jsonl')
    await withWsl({ ONE_DESK_WSL_CAPTURE: capture }, async () => {
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })
      await core.assets.rescan(ws)
      await core.assets.rescan(ws)
      const homes = readCapture(capture).filter((c) => c.join(' ').includes('echo $HOME'))
      expect(homes).toEqual([['-d', 'Ubuntu', '--exec', 'sh', '-c', 'echo $HOME']])
      // UNC 루트(`\\\\wsl$\\Ubuntu\\home\\me\\.claude\\skills`)는 이 장비에 없어 asset이 생기지 않는다 — 훑으려 한 흔적만 본다
      expect(core.assets.list({ workspaceId: ws })).toEqual([])
      close(core)
    })
  })

  it('WSL repo의 터미널은 wsl.exe --cd <linux 경로>로 그 distro의 로그인 셸을 띄우고, 끝낼 때 pidfile을 본다 (FR-29·30)', async () => {
    const dataDir = makeDataDir()
    await withWsl({}, async () => {
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      const repoId = (await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })).id
      const [first] = await core.terminal.open({ workspaceId: ws, repoId, cols: 80, rows: 24 })
      expect(first!.label).toBe('wsl · Ubuntu')
      const second = await core.terminal.create({ workspaceId: ws, repoId, shell: 'wsl', cols: 80, rows: 24 })
      expect(second.label).toBe('wsl · Ubuntu 2')
      // pidfile은 탭마다 userData/wsl/term-<tabId>.pid (terminal-tabs FR-21) — 가짜 pty는 런처를 돌리지 않으므로 비어 있고, 끝낼 때는 pty만
      expect(existsSync(join(dataDir, 'wsl'))).toBe(true)
      const pidArg = (i: number) => ptys[i]!.args.find((a) => a.endsWith('.pid'))
      expect(pidArg(0)).toMatch(new RegExp(`/term-${first!.tabId}\\.pid$`))
      expect(pidArg(1)).toMatch(new RegExp(`/term-${second.tabId}\\.pid$`))
      close(core)
      expect(ptys.map((p) => p.killed)).toEqual([1, 1])
    })
  })

  // 배선 — core가 터미널에 넘기는 것이 그룹이 아니라 세션 killer여야 한다. 둘 다 GroupKiller라 바꿔 넣어도 컴파일된다.
  // pid는 있을 수 없는 번호다(CLAUDE.md — 실제 프로세스와 겹치면 안 된다). 가짜 wsl.exe는 신호를 보내지 않는다
  it('WSL 터미널을 끝내면 그 세션째 KILL한다 — 다시 시작은 비동기, 앱 종료는 동기 (FR-30)', async () => {
    const dataDir = makeDataDir()
    const capture = join(dataDir, 'wsl.jsonl')
    await withWsl({ ONE_DESK_WSL_CAPTURE: capture }, async () => {
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      const repoId = (await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })).id
      const sessionKill = (sid: string) => ['-d', 'Ubuntu', '--exec', 'pkill', '-KILL', '-s', sid]
      const kills = () => existsSync(capture) ? readCapture(capture).filter((c) => c[3] === 'pkill' || c[3] === 'kill') : []

      const [a] = await core.terminal.open({ workspaceId: ws, repoId, cols: 80, rows: 24 })
      const b = await core.terminal.create({ workspaceId: ws, repoId, shell: 'default', cols: 80, rows: 24 })
      const pidfile = (tabId: string) => join(dataDir, 'wsl', `term-${tabId}.pid`)
      writeFileSync(pidfile(a!.tabId), '2147483644\n')
      writeFileSync(pidfile(b.tabId), '2147483645\n')
      await core.terminal.restart({ workspaceId: ws, tabId: a!.tabId, cols: 80, rows: 24 })
      await vi.waitFor(() => expect(kills()).toEqual([sessionKill('2147483644')]))

      writeFileSync(pidfile(a!.tabId), '2147483644\n')
      close(core)
      expect(kills()).toEqual([sessionKill('2147483644'), sessionKill('2147483644'), sessionKill('2147483645')])
    })
  })

  it('없는 폴더는 등록하지 않는다 — 받아 두면 다음 실행이 원인을 모르는 ENOENT로 끝난다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const ws = core.workspaces.create({ name: 'ws' }).id
    const missing = join(dataDir, 'no-such-dir')
    await expect(core.repos.create({ workspaceId: ws, name: 'x', path: missing }))
      .rejects.toThrow(`존재하지 않는 경로입니다: ${missing}`)
    expect(core.repos.list(ws)).toEqual([])
    close(core)
  })

  it('agentEnv가 wsl이면 경로가 \\\\wsl$\\<배포판>\\… 모양이어야 하고, Windows가 아니면 저장도 거부한다 (FR-2·FR-4)', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const ws = core.workspaces.create({ name: 'ws' }).id
    await expect(core.repos.create({ workspaceId: ws, name: 'x', path: 'C:\\work\\api', agentEnv: 'wsl' }))
      .rejects.toThrow('WSL repo의 경로')
    const made = await core.repos.create({ workspaceId: ws, name: 'h', path: dataDir })
    await expect(core.repos.update({ id: made.id, agentEnv: 'wsl' })).rejects.toThrow('WSL repo의 경로')
    expect(core.repos.get(made.id).agentEnv).toBe('host')
    // host repo의 경로가 WSL 폴더인 것은 막지 않는다 (FR-2)
    await expect(core.repos.create({ workspaceId: ws, name: 'wh', path: WSL_PATH })).resolves.toMatchObject({ agentEnv: 'host' })
    close(core)

    const mac = open(makeDataDir(), undefined, 'darwin')
    const ws2 = mac.workspaces.create({ name: 'ws' }).id
    await expect(mac.repos.create({ workspaceId: ws2, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })).rejects.toThrow('Windows에서만')
    expect(await mac.wsl.listDistros()).toMatchObject({ supported: false, distros: [] })
    close(mac)
  })

  it('같은 경로를 다시 보내는 저장은 경로가 없어도 통과한다 — 실행 환경만 바꾸는 저장이 그렇다', async () => {
    const core = open(makeDataDir())
    const ws = core.workspaces.create({ name: 'ws' }).id
    const made = await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH })
    await expect(core.repos.update({ id: made.id, name: 'w', path: WSL_PATH, description: null, agentEnv: 'wsl' }))
      .resolves.toMatchObject({ agentEnv: 'wsl' })
    await expect(core.repos.update({ id: made.id, path: '\\\\wsl$\\Ubuntu\\other' })).rejects.toThrow('존재하지 않는 경로')
    close(core)
  })

  it('실행 환경을 바꾸면 그 repo의 셸을 끝내고 그 cwd의 커맨드 캐시를 비운다 (FR-3)', async () => {
    const dataDir = makeDataDir()
    const capture = join(dataDir, 'wsl.jsonl')
    await withWsl({ ONE_DESK_WSL_CAPTURE: capture, ONE_DESK_AGENT_PATH: FAKE_AGENT }, async () => {
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      const repoId = (await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH })).id
      await core.terminal.open({ workspaceId: ws, repoId, cols: 80, rows: 24 })
      await core.terminal.create({ workspaceId: ws, repoId, shell: 'default', cols: 80, rows: 24 })
      // host 판정으로 한 번 채운 캐시
      await core.commands.list({ workspaceId: ws, cwd: WSL_PATH })
      expect(existsSync(capture)).toBe(false)

      await core.repos.update({ id: repoId, agentEnv: 'wsl' })
      // Windows는 taskkill이 비동기로 실패한 뒤에야 pty.kill로 되돌아온다 — "repo를 지우면 그 셸을 끝낸다"와 같은 기다림.
      // 탭 둘이 다 끝난다 (terminal-tabs FR-19)
      await vi.waitFor(() => expect(ptys.map((p) => p.killed)).toEqual([1, 1]), { timeout: 10_000 })
      // 캐시가 비었으므로 다음 조회는 WSL 안에서 다시 묻는다
      await core.commands.list({ workspaceId: ws, cwd: WSL_PATH })
      expect(readCapture(capture).some((c) => c.includes('test'))).toBe(true)
      close(core)
    })
  })

  it('checkAgents·probeAgents는 WSL repo가 있을 때만 wsl 칸을 더한다 — 첫 WSL repo의 distro로 (FR-13)', async () => {
    const dataDir = makeDataDir()
    await withWsl({ ONE_DESK_AGENT_PATH: FAKE_AGENT }, async () => {
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      expect('wsl' in await core.workspaces.checkAgents(ws)).toBe(false)
      expect('wsl' in await core.workspaces.probeAgents(ws)).toBe(false)

      await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })
      await core.repos.create({ workspaceId: ws, name: 'w2', path: '\\\\wsl$\\Debian\\srv\\x', agentEnv: 'wsl' })
      const status = await core.workspaces.checkAgents(ws)
      expect(status.wsl).toEqual({ ok: true, executable: FAKE_AGENT, distro: 'Ubuntu' })
      const probes = await core.workspaces.probeAgents(ws)
      expect(probes.wsl?.distro).toBe('Ubuntu')
      close(core)
    })
  })

  it('wsl.listDistros는 wsl.exe --list --quiet를 읽고, 여럿이면 --verbose의 `*`로 기본 배포판을 단다 (FR-4, wsl-repo-setup FR-12)', async () => {
    await withWsl({}, async () => {
      const core = open(makeDataDir())
      expect(await core.wsl.listDistros())
        .toEqual({ supported: true, distros: ['Ubuntu', 'Debian'], defaultDistro: 'Ubuntu', reason: null })
      close(core)
    })
  })

  it('wsl.folderStart는 기본 배포판의 홈 UNC다 — 등록 폼의 WSL 버튼이 대화상자를 여는 곳 (wsl-repo-setup FR-11)', async () => {
    await withWsl({}, async () => {
      const core = open(makeDataDir())
      expect(await core.wsl.folderStart()).toBe('\\\\wsl$\\Ubuntu\\home\\me')
      close(core)
    })
    const mac = open(makeDataDir(), undefined, 'darwin')
    expect(await mac.wsl.folderStart()).toBeNull()
    close(mac)
  })

  it('WSL 설정 둘 — claude 경로는 저장하면 판정 캐시를 비우고, 글로벌 skill 경로는 저장하면 다시 훑는다 (FR-12·27)', async () => {
    const dataDir = makeDataDir()
    const capture = join(dataDir, 'wsl.jsonl')
    await withWsl({ ONE_DESK_WSL_CAPTURE: capture }, async () => {
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })
      expect(core.settings.wslClaudePath()).toBeNull()
      expect(core.settings.setWslClaudePath('/home/me/bin/claude')).toBe('/home/me/bin/claude')
      expect(core.settings.wslGlobalRoots()).toEqual(['~/.claude/skills'])
      // 등록은 그 repo만 훑는 부분 스캔이라 아직 홈을 묻지 않았다
      expect(existsSync(capture) && readCapture(capture).some((c) => c.join(' ').includes('echo $HOME'))).toBe(false)
      expect(await core.settings.setWslGlobalRoots(['/opt/skills'])).toEqual(['/opt/skills'])
      // 저장이 전체를 다시 훑어 그 distro의 홈을 물었다(이 장비에 UNC가 없어 asset은 없다)
      expect(readCapture(capture).filter((c) => c.join(' ').includes('echo $HOME'))).toHaveLength(1)
      close(core)
    })
  })

  it('부팅 때 지난 실행이 남긴 pidfile을 디렉토리째 치운다 (FR-19)', () => {
    const dataDir = makeDataDir()
    mkdirSync(join(dataDir, 'wsl'), { recursive: true })
    writeFileSync(join(dataDir, 'wsl', 'stale.pid'), '123\n')
    const core = open(dataDir)
    expect(existsSync(join(dataDir, 'wsl', 'stale.pid'))).toBe(false)
    close(core)
  })

  it('WSL claude 경로가 비었으면 로그인 셸의 command -v로 찾고, 앱 설정에 두면 그 경로를 test -x로 본다 (FR-12)', async () => {
    const dataDir = makeDataDir()
    const capture = join(dataDir, 'wsl.jsonl')
    await withWsl({ ONE_DESK_WSL_CAPTURE: capture, ONE_DESK_FAKE_WSL_CLAUDE: FAKE_AGENT }, async () => {
      const core = open(dataDir)
      const ws = core.workspaces.create({ name: 'ws' }).id
      // workspace 예외는 Windows 경로라 WSL에서는 무시된다
      core.workspaces.updatePaths({ id: ws, claudePath: join(dataDir, '없는-claude'), opencodePath: null })
      await core.repos.create({ workspaceId: ws, name: 'w', path: WSL_PATH, agentEnv: 'wsl' })

      const found = await core.commands.list({ workspaceId: ws, cwd: WSL_PATH })
      expect(found.error).toBeNull()
      // preflight(command -v)는 짧은 조회라 로그인 셸로 한 번 더 감싸지 않는다 — 스스로 bash -lc다
      expect(readCapture(capture)[0]).toEqual(['-d', 'Ubuntu', '--exec', 'bash', '-lc', 'command -v claude'])
      // probe는 agent CLI라 로그인 셸 안이다 — run과 같은 ~/.profile을 읽는다 (§4-C)
      const LOGIN = ['bash', '-lc', 'exec "$0" "$@"']
      const probe = readCapture(capture).find((c) => c.includes('--cd'))
      expect(probe?.slice(4, 9)).toEqual(['--exec', ...LOGIN, FAKE_AGENT])
      // 인증 조회도 그렇다 — 설정 화면의 WSL 칸이 run과 같은 판정을 쓴다
      await core.workspaces.probeAgents(ws, true)
      const auth = readCapture(capture).find((c) => c.includes('auth') && c.includes('status'))
      expect(auth).toEqual(['-d', 'Ubuntu', '--exec', ...LOGIN, FAKE_AGENT, 'auth', 'status', '--json'])

      core.settings.setWslClaudePath('/home/me/bin/claude')
      await core.commands.refresh({ workspaceId: ws, cwd: WSL_PATH })
      const after = readCapture(capture)
      expect(after).toContainEqual(['-d', 'Ubuntu', '--exec', 'test', '-x', '/home/me/bin/claude'])
      close(core)
    })
    // 가짜 wsl.exe → 가짜 CLI를 여러 번 띄운다. 혼자 3.1초, 전체 실행의 부하에서 main도 4.9초였다(기본 5초에 걸쳐 있었다 — 2026-11-03 실측)
  }, 15_000)
})

describe('core.workspaces.checkAgents', () => {
  /**
   * 설정 화면이 보여주는 판정은 실행을 막는 판정과 **같아야 한다** (설계 §595).
   * 따로 구현하면 화면은 초록인데 실행 버튼은 막히는 상태가 생긴다.
   *
   * ONE_DESK_AGENT_PATH가 잡혀 있으면 workspace 설정보다 먼저다 — e2e가 가짜
   * CLI를 물리는 통로이자 resolveAgentPath의 규칙 그대로다. 여기서는 그 변수가
   * 결과를 오염시키지 않도록 지우고 돈다.
   */
  const withoutOverride = async (fn: () => Promise<void>): Promise<void> => {
    const previous = process.env['ONE_DESK_AGENT_PATH']
    delete process.env['ONE_DESK_AGENT_PATH']
    try {
      await fn()
    } finally {
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = previous
    }
  }

  it('설정한 경로가 실행 가능하면 그 경로를 돌려준다', async () => {
    await withoutOverride(async () => {
      const core = open(makeDataDir())
      const ws = core.workspaces.create({ name: 'ws' }).id
      // 실제로 존재하고 실행 가능한 파일 — 지금 돌고 있는 node 바이너리다.
      // 플랫폼별 실행 권한 규칙을 흉내내지 않고 진짜를 쓴다.
      core.workspaces.updatePaths({ id: ws, claudePath: process.execPath, opencodePath: null })

      const status = await core.workspaces.checkAgents(ws)

      expect(status['claude-code'].ok).toBe(true)
      expect(status['claude-code'].executable).toBe(process.execPath)
    })
  })

  it('설정한 경로가 없으면 그 이유를 돌려준다', async () => {
    await withoutOverride(async () => {
      const core = open(makeDataDir())
      const ws = core.workspaces.create({ name: 'ws' }).id
      core.workspaces.updatePaths({
        id: ws, claudePath: join(makeDataDir(), '없는-claude'), opencodePath: null
      })

      const status = await core.workspaces.checkAgents(ws)

      expect(status['claude-code'].ok).toBe(false)
      expect(status['claude-code'].reason).toContain('실행할 수 없습니다')
    })
  })

  it('두 agent를 각자의 경로로 따로 본다', async () => {
    // 한 칸을 둘 다에 쓰면 claude 경로를 고쳤을 때 opencode까지 초록이 된다.
    await withoutOverride(async () => {
      const core = open(makeDataDir())
      const ws = core.workspaces.create({ name: 'ws' }).id
      core.workspaces.updatePaths({
        id: ws,
        claudePath: process.execPath,
        opencodePath: join(makeDataDir(), '없는-opencode')
      })

      const status = await core.workspaces.checkAgents(ws)

      expect(status['claude-code'].ok).toBe(true)
      expect(status.opencode.ok).toBe(false)
    })
  })

  it('workspace가 비워 둔 agent는 앱 기본 경로를 쓴다 (agent-path-default FR-1)', async () => {
    await withoutOverride(async () => {
      const core = open(makeDataDir())
      const ws = core.workspaces.create({ name: 'ws' }).id
      core.settings.setAgentPaths({ claude: process.execPath, opencode: join(makeDataDir(), '없는-opencode') })

      const status = await core.workspaces.checkAgents(ws)

      expect(status['claude-code'].ok).toBe(true)
      expect(status['claude-code'].executable).toBe(process.execPath)
      // 앱 기본값이 opencode에도 따로 걸린다 — 없는 경로라 그 이유가 보인다.
      expect(status.opencode.ok).toBe(false)
      expect(status.opencode.reason).toContain('없는-opencode')
    })
  })

  it('workspace 경로(예외)가 앱 기본 경로를 이긴다', async () => {
    await withoutOverride(async () => {
      const core = open(makeDataDir())
      const ws = core.workspaces.create({ name: 'ws' }).id
      core.settings.setAgentPaths({ claude: join(makeDataDir(), '없는-claude'), opencode: null })
      core.workspaces.updatePaths({ id: ws, claudePath: process.execPath, opencodePath: null })

      const status = await core.workspaces.checkAgents(ws)

      expect(status['claude-code'].executable).toBe(process.execPath)
    })
  })

  it('없는 workspace면 설정이 없는 것으로 보고 PATH 탐색으로 떨어진다', async () => {
    // 던지지 않는다 — 이 조회는 화면을 그리는 길목이고, workspace가 막 지워진
    // 찰나에 던지면 설정 화면 전체가 빨간 줄만 남는다.
    await withoutOverride(async () => {
      const core = open(makeDataDir())
      const status = await core.workspaces.checkAgents('없는-id')
      expect(status['claude-code']).toHaveProperty('ok')
      expect(status.opencode).toHaveProperty('ok')
    })
  })

  it('지원 범위 밖의 opencode(3.x)는 설정 화면과 실행이 같은 이유로 막고, 버전은 한 번만 읽는다 (FR-17)', async () => {
    // `docs/sdlc/conversation-fixes/` spec FR-17. 버전 게이트를 preflight에 둔 것이 곧
    // "checkAgents와 실행이 같은 판정"이다 — 한쪽에만 있으면 설정 화면은 초록인데 실행은
    // 막히거나, 반대로 화면은 빨간데 2.x가 권한 정책 없이 돈다. 판정은 (경로, 크기, mtime)
    // 캐시를 함께 쓰므로 두 번의 확인과 한 번의 실행이 프로세스를 한 번만 띄운다.
    await withoutOverride(async () => {
      const dataDir = makeDataDir()
      const script = join(dataDir, 'opencode-2.mjs')
      const calls = join(dataDir, 'version-calls.txt')
      writeFileSync(script, [
        "import { appendFileSync } from 'node:fs'",
        'process.stdin.resume()',
        "process.stdin.on('end', () => {",
        "  if (!process.argv.includes('--version')) return",
        `  appendFileSync(${JSON.stringify(calls)}, 'x')`,
        "  process.stdout.write('3.0.0\\n')",
        '})'
      ].join('\n'), { mode: 0o755 })

      // 셔뱅이 없는 .mjs다 — Windows는 런처 없이 띄우지 못한다(driver.ts와 같은 통로).
      const previousLauncher = process.env['ONE_DESK_AGENT_LAUNCHER']
      process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
      try {
        const core = open(dataDir)
        const ws = core.workspaces.create({ name: 'ws' }).id
        core.workspaces.updatePaths({ id: ws, claudePath: null, opencodePath: script })

        const status = await core.workspaces.checkAgents(ws)
        expect(status.opencode.ok).toBe(false)
        expect(status.opencode.reason).toContain('2.x')
        // 다시 열어도 같은 답이다 — 캐시에서 온다.
        expect((await core.workspaces.checkAgents(ws)).opencode).toEqual(status.opencode)

        const run = await core.execution.start({
          workspaceId: ws, agentKind: 'opencode', cwd: dataDir,
          permission: 'read_only', userPrompt: 'x', context: []
        })
        const saved = core.runs.get(run.id)
        expect(saved.status).toBe('failed')
        // 실행을 막은 이유가 설정 화면이 보여준 이유와 글자까지 같다.
        expect(saved.errorMessage).toBe(status.opencode.reason)
        expect(saved.startedAt).toBeNull()

        expect(readFileSync(calls, 'utf8')).toBe('x')
        close(core)
      } finally {
        if (previousLauncher === undefined) delete process.env['ONE_DESK_AGENT_LAUNCHER']
        else process.env['ONE_DESK_AGENT_LAUNCHER'] = previousLauncher
      }
    })
  })

  it('opencode 1.x는 설정 화면에서 그 실행 파일로 잡힌다', async () => {
    // 게이트가 멀쩡한 설치본까지 막지 않는다는 반대쪽 절반이다.
    await withoutOverride(async () => {
      const dataDir = makeDataDir()
      const script = join(dataDir, 'opencode-1.mjs')
      writeFileSync(script, [
        'process.stdin.resume()',
        "process.stdin.on('end', () => { process.stdout.write('1.18.30\\n') })"
      ].join('\n'), { mode: 0o755 })

      const previousLauncher = process.env['ONE_DESK_AGENT_LAUNCHER']
      process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
      try {
        const core = open(dataDir)
        const ws = core.workspaces.create({ name: 'ws' }).id
        core.workspaces.updatePaths({ id: ws, claudePath: null, opencodePath: script })

        const status = await core.workspaces.checkAgents(ws)
        expect(status.opencode).toEqual({ ok: true, executable: script })
        close(core)
      } finally {
        if (previousLauncher === undefined) delete process.env['ONE_DESK_AGENT_LAUNCHER']
        else process.env['ONE_DESK_AGENT_LAUNCHER'] = previousLauncher
      }
    })
  })

  describe('opencode 2.x — 설정 화면과 실행이 같은 방언을 쓴다 (docs/sdlc/opencode-v2/)', () => {
    const FAKE_OPENCODE = resolve(HERE, 'runner/fixtures/fake-opencode.mjs')

    /**
     * 가짜 opencode를 2.x 모드로 물린 core. 가짜는 진짜 2.x의 계약을 요구한다 — `--standalone` 없는 조회·run,
     * `--agent build` 없는 run, `OPENCODE_CONFIG_CONTENT` 없는 run을 exit 2로 거부한다. 그래서 여기서 조회가 읽히고
     * run이 성공했다는 것은 core의 배선(preflight의 방언 → 인증·모델 조회·실행 직전 확인·명령)이 이어졌다는 뜻이다.
     *
     * 가짜를 데이터 폴더로 **복사해** 쓴다 — "확인할 수 없는 바이너리"의 기억이 (경로, 크기, mtime)이라 같은 경로를 두
     * 테스트가 나눠 쓰면 앞 테스트의 판정이 뒤로 샌다.
     */
    async function withV2(env: Record<string, string>, fn: (core: Core, ws: string, dataDir: string) => Promise<void>) {
      await withoutOverride(async () => {
        const dataDir = makeDataDir()
        const script = join(dataDir, 'fake-opencode.mjs')
        writeFileSync(script, readFileSync(FAKE_OPENCODE, 'utf8'), { mode: 0o755 })
        // 가짜의 acp 모드는 옆 파일이다 — 같이 옮긴다(상대 경로로 불러온다)
        writeFileSync(join(dataDir, 'fake-opencode-acp.mjs'), readFileSync(join(dirname(FAKE_OPENCODE), 'fake-opencode-acp.mjs'), 'utf8'))
        const vars = { ONE_DESK_AGENT_LAUNCHER: process.execPath, ONE_DESK_FAKE_STEP_MS: '1', ...env }
        const previous = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
        Object.assign(process.env, vars)
        try {
          const core = open(dataDir)
          const ws = core.workspaces.create({ name: 'ws' }).id
          core.workspaces.updatePaths({ id: ws, claudePath: null, opencodePath: script })
          await fn(core, ws, dataDir)
          close(core)
        } finally {
          for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
          }
        }
      })
    }

    const finished = async (core: Core, id: string): Promise<Run> => {
      await vi.waitFor(() => expect(core.runs.get(id).endedAt).not.toBeNull(), { timeout: 15_000 })
      return core.runs.get(id)
    }
    const start = (core: Core, ws: string, cwd: string, permission: 'read_only' | 'full') => core.execution.start({
      workspaceId: ws, agentKind: 'opencode', cwd, permission, userPrompt: 'x', context: []
    })

    it('인박스 요약은 그 대화의 agent로 쓰고 run을 남기지 않는다 — opencode (docs/sdlc/inbox-summary/ FR-8·9)', async () => {
      await withV2({ ONE_DESK_FAKE_OPENCODE_VERSION: '2.3.2' }, async (core, ws, dataDir) => {
        const run = await finished(core, (await start(core, ws, dataDir, 'read_only')).id)
        const states: string[] = []
        const off = core.onInboxUpdate(() => { states.push(core.inbox.digests([run.id])[0]!.job.state) })
        core.inbox.summarize([run.id])
        await vi.waitFor(() => expect(core.inbox.digests([run.id])[0]!.job.state).not.toBe('running'), { timeout: 15_000 })
        expect(core.inbox.digests([run.id])[0]).toMatchObject({
          job: { state: 'idle' }, summary: { text: expect.stringContaining('가짜 OpenCode 2.x가 처리했습니다'), newerTurns: 0 }
        })
        // 화면은 이 알림으로만 다시 읽는다 (FR-15)
        expect(states).toEqual(['running', 'idle'])
        off()
        expect(core.runs.list(ws)).toHaveLength(1)
      })
    }, 30_000)

    it('요약 agent를 OpenCode로 고르면 claude로 한 대화도 OpenCode가 요약한다 — 되돌리면 다시 대화의 agent다 (inbox-summary FR-17·19)', async () => {
      await withV2({ ONE_DESK_FAKE_OPENCODE_VERSION: '2.3.2' }, async (core, ws, dataDir) => {
        // PATH의 진짜 claude가 아니라 가짜로 — 대화도, "대화의 agent"로 되돌린 뒤의 요약도 이것이 받는다
        core.workspaces.updatePaths({ id: ws, claudePath: FAKE_AGENT, opencodePath: join(dataDir, 'fake-opencode.mjs') })
        const run = await finished(core, (await core.execution.start({
          workspaceId: ws, agentKind: 'claude-code', cwd: dataDir, permission: 'read_only', userPrompt: 'x', context: []
        })).id)
        const summarized = async (): Promise<string> => {
          core.inbox.summarize([run.id])
          await vi.waitFor(() => expect(core.inbox.digests([run.id])[0]!.job.state).not.toBe('running'), { timeout: 15_000 })
          expect(core.inbox.digests([run.id])[0]!.job).toEqual({ state: 'idle' })
          return core.inbox.digests([run.id])[0]!.summary!.text
        }

        expect(core.settings.setSummarySettings({ agent: 'opencode', claudeModel: 'haiku', opencodeModel: '' }).agent).toBe('opencode')
        expect(await summarized()).toContain('가짜 OpenCode 2.x가 처리했습니다')

        core.settings.setSummarySettings({ agent: 'same', claudeModel: 'haiku', opencodeModel: '' })
        expect(await summarized()).not.toContain('OpenCode')
        expect(core.runs.list(ws)).toHaveLength(1)
      })
    }, 30_000)

    it('확인할 수 있는 2.x — 조회가 사설 서버로 가고, 읽기 전용 run이 2.x의 명령으로 돈다', async () => {
      await withV2({ ONE_DESK_FAKE_OPENCODE_VERSION: '2.3.2' }, async (core, ws, dataDir) => {
        expect((await core.workspaces.checkAgents(ws)).opencode.ok).toBe(true)

        const probe = (await core.workspaces.probeAgents(ws)).opencode
        // --standalone 없이 물으면 가짜가 exit 2를 낸다 — 그러면 인증은 unknown, 모델 목록은 비어 온다
        expect(probe.auth.state).toBe('none')
        expect(probe.models).toContain('opencode/big-pickle')
        expect(probe.note).toBeNull()

        const run = await finished(core, (await start(core, ws, dataDir, 'read_only')).id)
        expect(run.errorMessage).toBeNull()
        expect(run.status).toBe('succeeded')
        expect(run.resultText).toContain('가짜 OpenCode 2.x가 처리했습니다')
      })
    }, 30_000)

    it('확인할 수 없는 2.x — 화면이 미리 말하고, 읽기 전용은 실행 전에 막히고, 전체 허용은 돈다', async () => {
      await withV2({ ONE_DESK_FAKE_OPENCODE_VERSION: '2.0.18', ONE_DESK_FAKE_OPENCODE_UNVERIFIABLE: '1' }, async (core, ws, dataDir) => {
        const probe = (await core.workspaces.probeAgents(ws)).opencode
        expect(probe.note).toBe('전체 허용만 실행됩니다 — 읽기 전용·편집 허용은 2.3.2 이상')

        const blocked = await finished(core, (await start(core, ws, dataDir, 'read_only')).id)
        expect(blocked.status).toBe('failed')
        // 확인은 세션 프로세스를 띄울 때다 — 프로세스는 뜨지 않았다(답도 종료 코드도 없다)
        expect(blocked.resultText).toBeNull()
        expect(blocked.exitCode).toBeNull()
        expect(blocked.errorMessage).toContain('실행 전에 권한을 확인할 수 없어')

        const full = await finished(core, (await start(core, ws, dataDir, 'full')).id)
        expect(full.errorMessage).toBeNull()
        expect(full.status).toBe('succeeded')
      })
    }, 30_000)
  })

  it('ONE_DESK_AGENT_PATH가 workspace 설정을 이긴다 — 실행과 같은 규칙이다', async () => {
    const previous = process.env['ONE_DESK_AGENT_PATH']
    process.env['ONE_DESK_AGENT_PATH'] = process.execPath
    try {
      const core = open(makeDataDir())
      const ws = core.workspaces.create({ name: 'ws' }).id
      core.workspaces.updatePaths({
        id: ws, claudePath: join(makeDataDir(), '없는-claude'), opencodePath: null
      })

      const status = await core.workspaces.checkAgents(ws)

      expect(status['claude-code'].ok).toBe(true)
      expect(status['claude-code'].executable).toBe(process.execPath)
    } finally {
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = previous
    }
  })
})

describe('core.workspaces.probeAgents (docs/sdlc/agent-setup/)', () => {
  /** 실행 파일 자리에 가짜 CLI를 물린다. checkAgents 테스트와 같은 통로다. */
  async function withAgentPath<T>(path: string, fn: () => Promise<T>): Promise<T> {
    const previous = process.env['ONE_DESK_AGENT_PATH']
    process.env['ONE_DESK_AGENT_PATH'] = path
    try {
      return await fn()
    } finally {
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = previous
    }
  }

  it('실행 파일이 없으면 두 agent 모두 unknown이고 던지지 않는다', async () => {
    // 이 조회의 실패가 예외로 새면 설정 화면이 통째로 빈다(FR-6).
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const ws = core.workspaces.create({ name: 'ws' }).id
    const missing = join(dataDir, '없는-cli')

    const probes = await withAgentPath(missing, () => core.workspaces.probeAgents(ws))

    expect(probes['claude-code'].auth.state).toBe('unknown')
    expect(probes['claude-code'].model.state).toBe('skipped')
    expect(probes.opencode.auth.state).toBe('unknown')
    close(core)
  })

  it('repo가 없으면 모델 칸이 skipped다', async () => {
    // probe의 cwd는 실행 패널이 쓰는 것과 같아야 한다 — repo가 없으면 그 자리가 없다.
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const ws = core.workspaces.create({ name: 'ws' }).id

    const probes = await withAgentPath(FAKE_AGENT, () => core.workspaces.probeAgents(ws))

    expect(probes['claude-code'].model.state).toBe('skipped')
    close(core)
  })

  it('조회해도 슬롯·큐·run 테이블·이벤트에 흔적이 없다 (FR-5)', async () => {
    // 슬래시 커맨드 FR-11과 같은 규칙이다. RunManager를 타면 실행 슬롯이 물리고
    // 인박스에 유령 run이 뜬다.
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const seeded = seedRun(core, dataDir, '기존 것')
    const workspaceId = seeded.workspaceId
    const leaked: unknown[] = []
    core.onRunEvent((e) => leaked.push(e))
    core.onRunUpdate((r) => leaked.push(r))
    core.onQueueUpdate((s) => leaked.push(s))
    const queueBefore = core.queue.snapshot()
    const runsBefore = core.runs.list(workspaceId)

    await withAgentPath(FAKE_AGENT, () => core.workspaces.probeAgents(workspaceId))

    expect(core.queue.snapshot()).toEqual(queueBefore)
    expect(core.runs.list(workspaceId)).toEqual(runsBefore)
    expect(leaked).toEqual([])
    // manager는 프로세스를 띄우는 첫 동작으로 logs/를 만든다 — 없다는 것이
    // 조회가 RunManager를 타지 않았다는 관측 가능한 증거다.
    expect(existsSync(join(dataDir, 'logs'))).toBe(false)
    close(core)
  })

  it('다시 확인은 workspace의 모든 repo cwd 커맨드 캐시를 비운다 (command-cache-auth FR-1)', async () => {
    // 첫 repo만 비우면, 실행 패널에서 다른 repo를 고른 사람에게는 그 cwd의 옛 실패가 남는다.
    const dataDir = makeDataDir()
    const spawnLog = join(dataDir, 'spawns.jsonl')
    const counting = join(dataDir, 'counting-claude.mjs')
    writeFileSync(counting, [
      '#!/usr/bin/env node',
      "import { appendFileSync } from 'node:fs'",
      `appendFileSync(${JSON.stringify(spawnLog)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n')`,
      `await import(${JSON.stringify(pathToFileURL(FAKE_AGENT).href)})`,
      ''
    ].join('\n'), { mode: 0o755 })
    const probeSpawnsIn = (cwd: string): number => existsSync(spawnLog)
      ? readFileSync(spawnLog, 'utf8').trim().split('\n').filter((line) => {
          const { cwd: at, args } = JSON.parse(line) as { cwd: string; args: string[] }
          return at === cwd && args[args.indexOf('--tools') + 1] === ''
        }).length
      : 0

    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const first = join(dataDir, 'repo-a')
    const second = join(dataDir, 'repo-b')
    mkdirSync(first)
    mkdirSync(second)
    await core.repos.create({ workspaceId, name: 'a', path: first })
    await core.repos.create({ workspaceId, name: 'b', path: second })

    // 셔뱅이 없는 .mjs다 — Windows는 런처 없이 띄우지 못한다(driver.ts와 같은 통로).
    const previousLauncher = process.env['ONE_DESK_AGENT_LAUNCHER']
    process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
    try {
      await withAgentPath(counting, async () => {
        await core.commands.list({ workspaceId, cwd: first })
        await core.commands.list({ workspaceId, cwd: second })
        expect(probeSpawnsIn(realpathSync(second))).toBe(1)

        await core.workspaces.probeAgents(workspaceId, true)
        await core.commands.list({ workspaceId, cwd: second })

        expect(probeSpawnsIn(realpathSync(second))).toBe(2)
      })
    } finally {
      if (previousLauncher === undefined) delete process.env['ONE_DESK_AGENT_LAUNCHER']
      else process.env['ONE_DESK_AGENT_LAUNCHER'] = previousLauncher
      close(core)
    }
  })

  it('checkAgents는 그대로다 — 느린 칸이 빠른 칸을 대신하지 않는다', async () => {
    // 두 메서드가 하나로 합쳐지면 workspace를 고를 때마다 실행 파일 줄까지
    // 1초씩 비어 있게 된다(spec NFR-4).
    const core = open(makeDataDir())
    const ws = core.workspaces.create({ name: 'ws' }).id

    const status = await core.workspaces.checkAgents(ws)

    // 준비 상태의 느린 칸이 여기 섞여 들어오지 않는다.
    expect(status['claude-code']).not.toHaveProperty('auth')
    expect(status['claude-code']).not.toHaveProperty('model')
    close(core)
  })
})

describe('repos.update — 설정 화면의 repo 탭', () => {
  function seedRepoWithSkill(dataDir: string, name: string): string {
    const repoPath = join(dataDir, name)
    const skillDir = join(repoPath, '.claude', 'skills', '알파')
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: 알파\ndescription: 스킬\n---\n')
    return repoPath
  }

  it('경로를 바꾸면 그 repo의 asset이 새 경로로 한 벌만 남는다', async () => {
    // spec FR-9. 치환 없이 재스캔만 하면 옛 행은 "없음"으로 남고 새 행이 쌓여 목록이
    // 두 벌이 된다 — 그것을 잡는 테스트다. 치환만 하고 재스캔을 빼면 lastSeenAt이 낡는다.
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const oldPath = seedRepoWithSkill(dataDir, 'repo-old')
    const made = await core.repos.create({ workspaceId, name: 'api', path: oldPath })
    const before = core.assets.list({ workspaceId })
    expect(before).toHaveLength(1)

    // 디렉토리를 실제로 옮긴다 — 설정에서 경로를 고치는 상황이 이것이다.
    const newPath = join(dataDir, 'repo-new')
    const { renameSync } = await import('node:fs')
    renameSync(oldPath, newPath)

    const seenBefore = before[0]!.lastSeenAt
    await new Promise((r) => setTimeout(r, 2))
    const updated = await core.repos.update({ id: made.id, path: newPath })
    expect(updated.path).toBe(newPath)

    const after = core.assets.list({ workspaceId })
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ id: before[0]!.id, name: '알파' })
    expect(after[0]!.filePath!.startsWith(newPath)).toBe(true)
    // 재스캔까지 갔다는 증거 — 옮긴 자리에서 다시 봤으므로 lastSeenAt이 올라간다.
    expect(after[0]!.lastSeenAt!).toBeGreaterThan(seenBefore!)
    close(core)
  })

  it('존재하지 않는 경로는 거부하고 아무것도 바꾸지 않는다', async () => {
    // 실행의 cwd가 되는 값이다 — 없는 경로를 받아 두면 다음 실행이 조용히 실패한다.
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const repoPath = seedRepoWithSkill(dataDir, 'repo')
    const made = await core.repos.create({ workspaceId, name: 'api', path: repoPath })

    await expect(core.repos.update({ id: made.id, path: join(dataDir, '없는-디렉토리') }))
      .rejects.toThrow('존재하지 않는 경로')
    expect(core.repos.get(made.id).path).toBe(repoPath)
    expect(core.assets.list({ workspaceId })[0]!.filePath!.startsWith(repoPath)).toBe(true)
    close(core)
  })

  it('이름만 바꾸면 다시 훑지 않는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const repoPath = seedRepoWithSkill(dataDir, 'repo')
    const made = await core.repos.create({ workspaceId, name: 'api', path: repoPath })
    const seen = core.assets.list({ workspaceId })[0]!.lastSeenAt

    await new Promise((r) => setTimeout(r, 2))
    const updated = await core.repos.update({ id: made.id, name: 'api-renamed', description: '설명' })
    expect(updated).toMatchObject({ name: 'api-renamed', description: '설명', path: repoPath })
    expect(core.assets.list({ workspaceId })[0]!.lastSeenAt).toBe(seen)
    close(core)
  })
})

describe('paths — 정보 탭', () => {
  it('DB 파일과 로그 디렉토리의 실제 위치를 준다', () => {
    // 정보 탭이 보여주는 값이다. 여기가 실제 경로와 어긋나면 사용자가 엉뚱한 파일을
    // 백업한다 — 그래서 문자열 조립이 아니라 core가 실제로 여는 경로를 그대로 준다.
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const paths = core.paths()
    expect(paths.dbFile).toBe(join(dataDir, 'one-desk.db'))
    expect(paths.logDir).toBe(join(dataDir, 'logs'))
    expect(existsSync(paths.dbFile)).toBe(true)
    close(core)
  })
})

describe('설정 파일 — 에이전트 현황 패널 (docs/sdlc/agent-status/)', () => {
  it('넘긴 homeDir과 그 workspace의 repo에서 찾고, 폴더는 파일로 치지 않는다', async () => {
    // opts.homeDir이 설정 파일까지 닿는 한 줄과 isFile 배선을 지킨다 — 진짜 홈을 보면 개발자마다 결과가 달라진다.
    const dataDir = makeDataDir()
    const home = join(dataDir, 'home')
    const repoDir = join(dataDir, 'api')
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(join(home, '.claude', 'settings.json'), '{}')
    mkdirSync(join(home, '.claude.json'), { recursive: true })
    mkdirSync(repoDir, { recursive: true })
    writeFileSync(join(repoDir, '.mcp.json'), '{}')
    const core = open(dataDir, home)
    const ws = core.workspaces.create({ name: 'ws' })
    const repo = await core.repos.create({ workspaceId: ws.id, name: 'api', path: repoDir })

    const files = await core.configFiles.list(ws.id)
    expect(files.find((f) => f.key === 'claude-settings')).toEqual({
      key: 'claude-settings', repoId: null, path: join(home, '.claude', 'settings.json'), exists: true
    })
    expect(files.find((f) => f.key === 'claude-state')?.exists).toBe(false)
    expect(files.find((f) => f.key === 'repo-mcp')).toEqual({
      key: 'repo-mcp', repoId: repo.id, path: join(repoDir, '.mcp.json'), exists: true
    })
    expect(await core.configFiles.pathOf({ key: 'repo-mcp', repoId: repo.id })).toBe(join(repoDir, '.mcp.json'))
    await expect(core.configFiles.pathOf({ key: 'claude-state', repoId: null })).rejects.toThrow('파일이 없습니다')
    await expect(core.configFiles.pathOf(join(home, '.claude', 'settings.json'))).rejects.toThrow('열 수 없는 설정 파일')
    close(core)
  })
})

describe('바뀜 알림과 패널 창 범위 (docs/sdlc/item-windows/)', () => {
  /** 부팅 스캔은 기다리지 않는다 — 그것이 끝나며 내는 asset 알림이 단언에 섞이지 않게 잠깐 둔다(빈 임시 홈이라 빠르다). */
  const settleBootScan = () => new Promise((r) => setTimeout(r, 150))

  it('IPC 표면의 쓰기와 asset 재스캔이 알린다 — MCP deps도 같은 저장소 변수를 받는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    await settleBootScan()
    const seen: string[] = []
    core.onItemChanged((c) => { seen.push(`${c.kind}:${c.workspaceId === workspaceId}`) })

    const issue = core.issues.create({ workspaceId, title: 'a' })
    core.memos.create({ workspaceId, title: 'b' })
    core.issues.remove(issue.id)
    await core.assets.rescan(workspaceId)
    core.workspaces.rename(workspaceId, 'ws2')

    expect(seen).toEqual(['issue:true', 'memo:true', 'issue:true', 'asset:true', 'workspace:true'])
  })

  it('repo 등록은 repo와 (스캔이 끝난 뒤) asset을 알린다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    await settleBootScan()
    const seen: string[] = []
    core.onItemChanged((c) => { seen.push(c.kind) })
    await core.repos.create({ workspaceId, name: 'api', path: dataDir })
    expect(seen).toEqual(['repo', 'asset'])
  })

  it('리스너가 던져도 쓰기는 성공한다', () => {
    const core = open(makeDataDir())
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    core.onItemChanged(() => { throw new Error('boom') })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(core.issues.create({ workspaceId, title: 'a' }).title).toBe('a')
    errors.mockRestore()
  })

  it('panelScope는 있는 workspace와 그 소속 repo만 받는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const ws = core.workspaces.create({ name: 'ws' }).id
    const other = core.workspaces.create({ name: 'other' }).id
    const repo = await core.repos.create({ workspaceId: ws, name: 'api', path: dataDir })
    const foreign = await core.repos.create({ workspaceId: other, name: 'x', path: dataDir })

    expect(core.panelScope({ kind: 'issue', workspaceId: ws, repoId: repo.id }))
      .toEqual({ kind: 'issue', workspaceId: ws, repoId: repo.id })
    expect(core.panelScope({ kind: 'asset', workspaceId: ws, repoId: null }))
      .toEqual({ kind: 'asset', workspaceId: ws, repoId: null })
    expect(() => core.panelScope({ kind: 'run', workspaceId: ws, repoId: null })).toThrow('열 수 없는 창')
    expect(() => core.panelScope({ kind: 'issue', workspaceId: 'nope', repoId: null })).toThrow('workspace')
    expect(() => core.panelScope({ kind: 'issue', workspaceId: ws, repoId: 'nope' })).toThrow()
    expect(() => core.panelScope({ kind: 'issue', workspaceId: ws, repoId: foreign.id })).toThrow('repo가 아닙니다')
    expect(() => core.panelScope({ kind: 'issue', workspaceId: ws })).toThrow()
    expect(() => core.panelScope('#panel/issue')).toThrow()
  })
})

describe('그림 배선 (docs/sdlc/drawings/)', () => {
  it('그림 쓰기가 알린다 — 충돌로 끝난 저장은 알리지 않는다 (FR-4)', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const repo = await core.repos.create({ workspaceId, name: 'api', path: dataDir })
    const seen: string[] = []
    core.onItemChanged((c) => { if (c.kind === 'drawing') seen.push(`${c.kind}:${c.workspaceId === workspaceId}`) })

    const made = core.drawings.create({ workspaceId, repoId: repo.id })
    core.drawings.saveScene({ id: made.id, scene: '{"elements":[]}', expectedUpdatedAt: made.updatedAt })
    core.drawings.saveScene({ id: made.id, scene: '{"elements":[]}', expectedUpdatedAt: made.updatedAt })
    expect(seen).toEqual(['drawing:true', 'drawing:true'])
  })

  it('그림 창은 있는 그림만 연다 (FR-9)', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const repo = await core.repos.create({ workspaceId, name: 'api', path: dataDir })
    const made = core.drawings.create({ workspaceId, repoId: repo.id })
    expect(core.drawingWindowTarget(made.id)).toBe(made.id)
    // IPC의 get은 없으면 null이다 — 렌더러가 "지워졌다"를 값으로 안다
    expect(core.drawings.find(made.id)?.id).toBe(made.id)
    expect(core.drawings.find('nope')).toBeNull()
    expect(() => core.drawingWindowTarget('nope')).toThrow('그림을 찾을 수 없습니다')
    expect(() => core.drawingWindowTarget('')).toThrow('열 수 없는 그림')
    expect(() => core.drawingWindowTarget({ id: made.id })).toThrow('열 수 없는 그림')
  })

  it('repo를 지우면 그 repo의 그림이 지워진다 (FR-7)', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const api = await core.repos.create({ workspaceId, name: 'api', path: dataDir })
    const web = await core.repos.create({ workspaceId, name: 'web', path: dataDir })
    core.drawings.create({ workspaceId, repoId: api.id })
    const kept = core.drawings.create({ workspaceId, repoId: web.id })
    core.repos.remove(api.id)
    expect(core.drawings.list({ workspaceId }).map((d) => d.id)).toEqual([kept.id])
  })

  it('그림은 MCP deps에 없다 — agent는 그림을 못 본다 (FR-6)', () => {
    // 홈·리포트와 같은 방식이다. 실행 중에 잡을 수 없어 소스로 본다.
    const source = readFileSync(resolve(__dirname, 'index.ts'), 'utf8')
    const deps = source.match(/createMcpHost\(\{\s*deps: \{([^}]*)\}/)
    expect(deps).not.toBeNull()
    expect(deps![1]).not.toMatch(/drawing/i)
  })
})

describe('기간 리포트 배선 (docs/sdlc/period-report/)', () => {
  it('core.reports.build가 실제 DB에서 workspace 둘을 넘어 기간 안의 것만 고른다', () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const a = core.workspaces.create({ name: '회사' }).id
    const b = core.workspaces.create({ name: '개인' }).id
    const since = Date.now() - 1000
    core.issues.create({ workspaceId: a, title: '회사 이슈' })
    core.memos.create({ workspaceId: b, title: '개인 메모' })
    const run = seedRun(core, dataDir, '대화 하나')

    const report = core.reports.build({ workspaceIds: [a, b, run.workspaceId], since, until: Date.now() + 1000 })

    expect(report.workspaces.map((w) => w.name)).toEqual(['회사', '개인', 'ws'])
    expect(report.workspaces[0]!.issues.map((i) => i.title)).toEqual(['회사 이슈'])
    expect(report.workspaces[1]!.memos.map((m) => m.title)).toEqual(['개인 메모'])
    expect(report.workspaces[2]!.conversations.map((c) => c.id)).toEqual([run.id])

    const before = core.reports.build({ workspaceIds: [a, b], since: 0, until: since })
    expect(before.workspaces.every((w) => w.issues.length === 0 && w.memos.length === 0)).toBe(true)
    close(core)
  })
})

describe('core.terminal (docs/sdlc/code-editor/terminal-spec.md, docs/sdlc/terminal-tabs/)', () => {
  /** repo 하나에 탭 둘 — 끝내기 배선이 "그 repo의 탭 전부"인지 본다 (terminal-tabs FR-19·20) */
  async function withShell() {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const repoPath = join(dataDir, 'api')
    mkdirSync(repoPath)
    const repoId = (await core.repos.create({ workspaceId, name: 'api', path: repoPath })).id
    const [first] = await core.terminal.open({ workspaceId, repoId, cols: 80, rows: 24 })
    const second = await core.terminal.create({ workspaceId, repoId, shell: 'default', cols: 80, rows: 24 })
    return { core, dataDir, workspaceId, repoId, repoPath, first: first!, second, pty: ptys[0]! }
  }
  const killedAll = () => ptys.map((p) => p.killed)

  it('CLI 테스트는 저장된 실행 파일과 repo를 쓰고 코드 칸 탭과 별도로 끝난다', async () => {
    const { core, workspaceId, repoId, repoPath } = await withShell()
    core.workspaces.updatePaths({ id: workspaceId, claudePath: process.execPath, opencodePath: null })
    const input = { workspaceId, repoId, agent: 'claude-code', mode: 'version', cols: 80, rows: 24 } as const
    const session = await core.terminal.startTest(input)
    expect(session.executable).toBe(process.execPath)
    expect(ptys[2]!.args).toEqual(['--version'])
    expect(ptys[2]!.opts.cwd).toBe(repoPath)
    expect(await core.terminal.open(input)).toHaveLength(2)
    core.terminal.stopTest()
    await vi.waitFor(() => expect(killedAll()).toEqual([0, 0, 1]), { timeout: 10_000 })
    const other = core.workspaces.create({ name: 'other' }).id
    await expect(core.terminal.startTest({ ...input, workspaceId: other })).rejects.toThrow('이 workspace의 repo가 아닙니다')
    expect(ptys).toHaveLength(3)
  })

  it('CLI 확인 중에 설정을 닫으면 늦게 돌아온 결과로 프로세스를 띄우지 않는다', async () => {
    const core = open(makeDataDir())
    core.settings.setAgentPaths({ claude: process.execPath, opencode: null })
    const starting = core.terminal.startTest({
      workspaceId: null, repoId: null, agent: 'claude-code', mode: 'interactive', cols: 80, rows: 24
    })
    core.terminal.stopTest()
    await expect(starting).rejects.toThrow('취소')
    expect(ptys).toHaveLength(0)
  })

  it('앱을 끄면 탭 둘의 셸을 다 끝낸다 (terminal-spec FR-9, terminal-tabs FR-20)', async () => {
    const { core } = await withShell()
    close(core)
    expect(killedAll()).toEqual([1, 1])
  })

  it('repo를 지우면 그 repo의 탭을 다 끝낸다 (FR-19)', async () => {
    const { core, repoId } = await withShell()
    core.repos.remove(repoId)
    await vi.waitFor(() => expect(killedAll()).toEqual([1, 1]), { timeout: 10_000 })
  })

  it('repo 경로를 바꾸면 그 repo의 탭을 다 끝낸다 — 이름만 바꾸면 그대로다 (FR-19)', async () => {
    const { core, dataDir, repoId } = await withShell()
    await core.repos.update({ id: repoId, name: 'api2' })
    expect(killedAll()).toEqual([0, 0])
    const moved = join(dataDir, 'api-moved')
    mkdirSync(moved)
    await core.repos.update({ id: repoId, path: moved })
    await vi.waitFor(() => expect(killedAll()).toEqual([1, 1]), { timeout: 10_000 })
  })

  it('workspace를 지우면 그 아래 repo의 탭을 다 끝낸다 (FR-19)', async () => {
    const { core, workspaceId } = await withShell()
    core.workspaces.remove(workspaceId)
    await vi.waitFor(() => expect(killedAll()).toEqual([1, 1]), { timeout: 10_000 })
  })

  it('탭을 닫으면 그 탭의 셸만 끝낸다 (FR-18)', async () => {
    const { core, workspaceId, second } = await withShell()
    await core.terminal.close({ workspaceId, tabId: second.tabId })
    await vi.waitFor(() => expect(killedAll()).toEqual([0, 1]), { timeout: 10_000 })
  })

  it('리눅스 패키지에서는 셸에 사용자의 LD_LIBRARY_PATH를 되돌려 주고 표식은 넘기지 않는다 (linux-launch-env)', async () => {
    const { pty } = await asLinuxPackage(() => withShell())
    expect(pty.opts.env['LD_LIBRARY_PATH']).toBe(USER_LD_LIBRARY_PATH)
    expect(pty.opts.env[ORIGINAL_LD_LIBRARY_PATH]).toBeUndefined()
  })

  it('남의 workspace repo로는 셸을 열 수도, 그 탭에 붙을 수도 없다 (terminal-spec FR-18, terminal-tabs FR-14)', async () => {
    const { core, repoId, first } = await withShell()
    const other = core.workspaces.create({ name: 'other' }).id
    await expect(core.terminal.open({ workspaceId: other, repoId, cols: 80, rows: 24 })).rejects.toThrow()
    await expect(core.terminal.attach({ workspaceId: other, tabId: first.tabId })).rejects.toThrow('이 workspace의 repo가 아닙니다')
  })

  it('셸 키는 등록부가 푼다 — 경로를 키로 보내면 셸을 띄우기 전에 거부한다 (FR-12)', async () => {
    const { core, workspaceId, repoId } = await withShell()
    const before = ptys.length
    await expect(core.terminal.create({ workspaceId, repoId, shell: 'C:\\Windows\\System32\\cmd.exe' as 'cmd', cols: 80, rows: 24 }))
      .rejects.toThrow('이 repo에서 쓸 수 없는 셸입니다')
    expect(ptys).toHaveLength(before)
  })

  it('셸 메뉴의 `기본` 표식은 설정 화면이 말하는 셸이다 — `+`가 띄울 셸과 같은 해석 (NFR-3)', async () => {
    const { core, workspaceId, repoId } = await withShell()
    const options = await core.terminal.shells({ workspaceId, repoId })
    const resolved = (await core.settings.terminalShell()).resolved
    expect(options.filter((o) => o.isDefault).map((o) => o.path.toLowerCase())).toEqual([resolved.toLowerCase()])
    expect(ptys[0]!.file).toBe(resolved)
  })

  it('셸 출력을 그 탭 id로 구독자에게 낸다', async () => {
    const { core, pty, first } = await withShell()
    const got: TerminalData[] = []
    core.onTerminalData((d) => { got.push(d) })
    pty.emit('hello')
    await vi.waitFor(() => expect(got.map((d) => d.data).join('')).toBe('hello'))
    expect(got[0]!.tabId).toBe(first.tabId)
  })

  it('셸 설정: 비었으면 기본값을 말하고, 없는 파일은 거부한다 (FR-11)', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const before = await core.settings.terminalShell()
    expect(before.path).toBeNull()
    expect(before.resolved).not.toBe('')
    await expect(core.settings.setTerminalShell(join(dataDir, 'no-such-shell.exe'))).rejects.toThrow('셸 파일이 없습니다')
    const shell = join(dataDir, 'my-shell.exe')
    writeFileSync(shell, '')
    expect(await core.settings.setTerminalShell(`  ${shell} `)).toEqual({ path: shell, resolved: shell })
    expect((await core.settings.setTerminalShell('')).path).toBeNull()
  })
})

describe('홈 배선 (docs/sdlc/home/)', () => {
  it('돌고 있는 것이 홈과 워크스페이스를 넘어 모이고, 준비 단계가 등록을 따라간다', () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    expect(core.home.setup()).toEqual({ workspace: false, repo: false, conversation: false })
    const seeded = seedRun(core, dataDir, '배치 고치기')
    core.runs.markStarted(seeded.id)
    const { workspace: home, cwd } = core.workspaces.home()
    const asked = core.runs.create({
      workspaceId: home.id, agentKind: 'claude-code', model: null, effort: null, cwd, permission: 'read_only',
      userPrompt: '뭐 하고 있었지', assembledPrompt: '', logPath: join(dataDir, 'x.jsonl'), context: []
    })
    core.runs.markStarted(asked.id)
    expect(core.home.running().map((r) => [r.workspaceName, r.title]).sort()).toEqual([['ws', '배치 고치기'], ['홈', '뭐 하고 있었지']].sort())
    core.repos.create({ workspaceId: seeded.workspaceId, name: 'api', path: dataDir })
    expect(core.home.setup()).toEqual({ workspace: true, repo: true, conversation: true })
    close(core)
  })

  it('홈은 MCP deps에 없다 — agent는 토큰의 workspace만 본다 (FR-1, 전체 설계 §8)', () => {
    // reports와 같은 규칙이다. 실행 중에 잡을 수 없어 소스로 본다(core/app/titleBar.test가 CSS를 읽는 것과 같다).
    const source = readFileSync(resolve(__dirname, 'index.ts'), 'utf8')
    const deps = source.match(/createMcpHost\(\{\s*deps: \{([^}]*)\}/)
    expect(deps).not.toBeNull()
    expect(deps![1]).not.toMatch(/home|reports|buildHomeSummary/)
  })
})

describe('agent의 제안 (docs/sdlc/agent-proposals/)', () => {
  const FAKE_MCP = resolve(HERE, 'runner/fixtures/fake-claude-mcp.mjs')

  /** 가짜 MCP CLI가 그 도구를 부르게 하고 fn을 돌린다. 환경변수는 되돌린다 */
  async function withFakeMcp(call: unknown, fn: () => Promise<void>): Promise<void> {
    const keys = ['ONE_DESK_AGENT_PATH', 'ONE_DESK_AGENT_LAUNCHER', 'ONE_DESK_FAKE_MCP_CALL'] as const
    const previous = keys.map((k) => process.env[k])
    process.env['ONE_DESK_AGENT_PATH'] = FAKE_MCP
    process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
    process.env['ONE_DESK_FAKE_MCP_CALL'] = JSON.stringify(call)
    try {
      await fn()
    } finally {
      keys.forEach((k, i) => {
        const v = previous[i]
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      })
    }
  }

  /** 읽기 전용 대화 하나를 돌려 propose_issue를 부르게 하고 끝날 때까지 기다린다 */
  async function proposeVia(core: Core, workspaceId: string, cwd: string, title = '모바일 로그인 버튼') {
    let runId = ''
    await withFakeMcp({ name: 'propose_issue', arguments: { title, body: '오버레이' } }, async () => {
      const run = await core.execution.start({
        workspaceId, agentKind: 'claude-code', cwd, permission: 'read_only', userPrompt: '고쳐줘', context: []
      })
      runId = run.id
      await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'), { timeout: 20_000 })
    })
    return runId
  }

  it('MCP로 제안하면 바뀜 알림 proposal이 나간다 — MCP deps가 감싼 저장소를 받는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const seen: string[] = []
    core.onItemChanged((c) => { if (c.kind === 'proposal') seen.push(c.workspaceId) })
    const runId = await proposeVia(core, workspaceId, dataDir)
    expect(core.runs.get(runId).status).toBe('succeeded')
    expect(seen).toEqual([workspaceId])
    close(core)
  }, 30_000)

  it('받으면 이슈·제안 바뀜과 그 대화의 뿌리·배지를 알린다 — 되돌린 받기는 아무것도 알리지 않는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const rootId = await proposeVia(core, workspaceId, dataDir)
    const [proposal] = core.proposals.pending(workspaceId)
    expect(proposal).toMatchObject({ rootRunId: rootId, status: 'pending' })

    const changes: string[] = []
    const rootUpdates: (string | null)[] = []
    let inbox = 0
    core.onItemChanged((c) => { changes.push(c.kind) })
    core.onRunUpdate((r) => { if (r.id === rootId) rootUpdates.push(r.issue?.title ?? null) })
    core.onInboxUpdate(() => { inbox++ })

    const { issue, conversation } = core.proposals.accept(proposal!.id, { mode: 'new', title: '고친 제목' })
    expect(conversation.issue).toEqual({ id: issue.id, title: '고친 제목' })
    expect(changes).toEqual(['issue', 'proposal'])
    expect(rootUpdates).toEqual(['고친 제목'])
    expect(inbox).toBe(1)

    // 같은 제안을 다시 받으면 던지고(이미 할당됐다), 아무것도 알리지 않는다
    expect(() => core.proposals.accept(proposal!.id, { mode: 'new', title: '또' })).toThrow()
    expect(changes).toEqual(['issue', 'proposal'])
    expect(rootUpdates).toEqual(['고친 제목'])
    expect(inbox).toBe(1)
    expect(core.issues.list({ workspaceId })).toHaveLength(1)
    close(core)
  }, 30_000)

  it('거절하면 제안 바뀜을 알리고, 그 뒤 같은 대화의 propose_issue는 저장되지 않는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const rootId = await proposeVia(core, workspaceId, dataDir)
    const [proposal] = core.proposals.pending(workspaceId)
    const changes: string[] = []
    core.onItemChanged((c) => { changes.push(c.kind) })
    expect(core.proposals.decline(proposal!.id).status).toBe('declined')
    expect(changes).toEqual(['proposal'])

    await withFakeMcp({ name: 'propose_issue', arguments: { title: '다시' } }, async () => {
      const turn = await core.execution.resume({ conversationId: rootId, permission: 'read_only', userPrompt: '이어서', context: [] })
      await vi.waitFor(() => expect(core.runs.get(turn.id).endedAt).toBeTypeOf('number'), { timeout: 20_000 })
      // 도구 오류라 가짜 CLI는 실패로 끝난다 — 제안은 하나도 서지 않는다
      expect(core.runs.get(turn.id).status).toBe('failed')
      expect(core.runs.get(turn.id).assembledPrompt).not.toContain('propose_issue 도구로')
    })
    expect(core.proposals.pending(workspaceId)).toEqual([])
    close(core)
  }, 40_000)
})

describe('정기 실행 (docs/sdlc/scheduled-runs/)', () => {
  const DAY = 24 * 60 * 60_000

  /**
   * 한 시간 전의 UTC HH:MM — 매일 그 시각이면 가장 늦은 회차가 늘 한 시간 전이라 "놓쳐서"가 결정적이다. 고정 시각이면 그 시각 직후 2분
   * 안에 돈 테스트만 "정시"가 된다(e2e가 실제로 그렇게 깨졌다).
   */
  function hourAgoUtc(): string {
    const d = new Date(Date.now() - 60 * 60_000)
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  }

  async function withAgentPath(path: string, fn: () => Promise<void>): Promise<void> {
    const previous = process.env['ONE_DESK_AGENT_PATH']
    process.env['ONE_DESK_AGENT_PATH'] = path
    try {
      await fn()
    } finally {
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = previous
    }
  }

  async function seed(core: Core, dataDir: string, prompt = '훑어 줘') {
    const workspaceId = core.workspaces.create({ name: 'ws' }).id
    const repoPath = join(dataDir, 'api')
    mkdirSync(repoPath, { recursive: true })
    const repoId = (await core.repos.create({ workspaceId, name: 'api', path: repoPath })).id
    const schedule = core.schedules.create({
      workspaceId, repoId, name: '아침', trigger: { kind: 'daily', time: hourAgoUtc() }, timeZone: 'UTC',
      conversationMode: 'new', agentKind: 'claude-code', model: null, effort: null, permission: 'read_only',
      prompt, context: []
    })
    return { workspaceId, repoId, repoPath, schedule }
  }

  /** 앱을 끈 동안 시간이 흐른 것처럼 — 닫힌 파일 DB를 직접 연다 */
  async function sql(dataDir: string, statement: string, params: unknown[]): Promise<void> {
    const { default: Database } = await import('better-sqlite3')
    const db = new Database(join(dataDir, 'one-desk.db'))
    try { db.prepare(statement).run(...params) } finally { db.close() }
  }

  it('만들면 목록에 다음 회차·repo 이름과 함께 서고 바뀜 알림 schedule을 낸다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const changes: ItemChange[] = []
    core.onItemChanged((c) => changes.push(c))
    const { schedule, workspaceId } = await seed(core, dataDir)
    expect(changes).toContainEqual({ workspaceId, kind: 'schedule' })
    const [view] = core.schedules.list()
    expect(view).toMatchObject({ id: schedule.id, repoName: 'api', lastFire: null, enabled: true })
    expect(view!.nextAt).toBeGreaterThan(Date.now())
    close(core)
  })

  it('검증은 core가 한다 — 화면이 보낸 값을 믿지 않는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const { schedule } = await seed(core, dataDir)
    expect(() => core.schedules.update(schedule.id, { ...schedule, repoId: schedule.repoId!, trigger: { kind: 'cron', expr: '*/5 * * * *' } }))
      .toThrow(/10분/)
    expect(core.schedules.preview({ kind: 'cron', expr: '0 25 * * *' }, 'Asia/Seoul')).toMatchObject({ ok: false })
    const preview = core.schedules.preview({ kind: 'weekdays', time: '09:00' }, 'Asia/Seoul')
    expect(preview.ok && preview.next).toHaveLength(3)
    close(core)
  })

  it('지금 실행은 제목이 붙은 새 대화를 띄우고 기록한다 — 마지막으로 보낸 곳은 그대로다 (FR-16·18·23)', async () => {
    await withAgentPath(FAKE_AGENT, async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const { schedule } = await seed(core, dataDir)
      const run = await core.schedules.runNow(schedule.id)
      expect(run.title).toMatch(/^아침 · \d+\/\d+ \d\d:\d\d$/)
      expect(run.permission).toBe('read_only')
      expect(core.schedules.fires(schedule.id)).toMatchObject([{ cause: 'manual', outcome: 'started', runId: run.id, conversationId: run.id }])
      await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'))
      expect(core.schedules.list()[0]!.lastFire).toMatchObject({ runId: run.id, runStatus: core.runs.get(run.id).status })
      close(core)
    })
  })

  it('앱을 끈 동안 놓친 회차는 켤 때 한 번 돈다 (FR-11·14)', async () => {
    await withAgentPath(FAKE_AGENT, async () => {
      const dataDir = makeDataDir()
      const first = open(dataDir)
      const { schedule } = await seed(first, dataDir)
      close(first)
      await sql(dataDir, 'UPDATE schedule SET anchor_at = ? WHERE id = ?', [Date.now() - 3 * DAY, schedule.id])

      const core = open(dataDir)
      await vi.waitFor(() => expect(core.schedules.fires(schedule.id)).toHaveLength(1))
      expect(core.schedules.fires(schedule.id)[0]).toMatchObject({ cause: 'missed', outcome: 'started' })
      await core.schedules.wake()
      expect(core.schedules.fires(schedule.id)).toHaveLength(1)
      await vi.waitFor(() => expect(core.runs.get(core.schedules.fires(schedule.id)[0]!.runId!).endedAt).toBeTypeOf('number'))
      close(core)
    })
  })

  it('reapStale 뒤에 돈다 — 지난 실행의 running 행이 겹침으로 잡히지 않는다 (FR-14)', async () => {
    await withAgentPath(FAKE_AGENT, async () => {
      const dataDir = makeDataDir()
      const first = open(dataDir)
      const { schedule } = await seed(first, dataDir)
      const run = await first.schedules.runNow(schedule.id)
      await vi.waitFor(() => expect(first.runs.get(run.id).endedAt).toBeTypeOf('number'))
      close(first)
      // 앱이 비정상 종료돼 running으로 남은 행 + 그 사이 지나간 회차
      await sql(dataDir, "UPDATE run SET status = 'running', ended_at = NULL WHERE id = ?", [run.id])
      await sql(dataDir, 'UPDATE schedule SET anchor_at = ? WHERE id = ?', [Date.now() - 2 * DAY, schedule.id])

      const core = open(dataDir)
      await vi.waitFor(() => expect(core.schedules.fires(schedule.id)).toHaveLength(2))
      expect(core.schedules.fires(schedule.id)[0]).toMatchObject({ cause: 'missed', outcome: 'started' })
      expect(core.runs.get(run.id).status).toBe('interrupted')
      await vi.waitFor(() => expect(core.runs.get(core.schedules.fires(schedule.id)[0]!.runId!).endedAt).toBeTypeOf('number'))
      close(core)
    })
  })

  it('정기 실행이 낸 run이 돌다 실패로 끝나면 연속 실패를 센다 — onRunUpdate 배선 (FR-20)', async () => {
    // 가짜 CLI의 home 시나리오: 지시에 [실패]가 있으면 is_error + exit 1 — runNow가 돌아온 뒤에 끝난다.
    // 런처(node)가 없으면 Windows에서 가짜 CLI(.mjs)가 뜨지 않아 runNow가 돌아오기 전에 끝난다
    const keys = ['ONE_DESK_FAKE_SCRIPT', 'ONE_DESK_AGENT_LAUNCHER'] as const
    const previous = keys.map((k) => process.env[k])
    process.env['ONE_DESK_FAKE_SCRIPT'] = 'home'
    process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
    try {
      await withAgentPath(FAKE_AGENT, async () => {
        const dataDir = makeDataDir()
        const core = open(dataDir)
        const { schedule } = await seed(core, dataDir, '[실패] 훑어 줘')
        const run = await core.schedules.runNow(schedule.id)
        expect(run.endedAt).toBeNull()
        await vi.waitFor(() => expect(core.runs.get(run.id).status).toBe('failed'))
        await vi.waitFor(() => expect(core.schedules.list()[0]!.consecutiveFailures).toBe(1))
        close(core)
      })
    } finally {
      keys.forEach((k, i) => {
        const v = previous[i]
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      })
    }
  })

  it('시작 전에 실패한 run도 센다 — start가 돌아오기 전에 끝난다 (FR-20)', async () => {
    // 없는 경로 — preflight가 실패해 run이 failed로 끝난다(시작 전 실패도 onRunUpdate를 지난다)
    await withAgentPath(join(tmpdir(), 'no-such-agent-for-schedule-test'), async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const { schedule } = await seed(core, dataDir)
      const run = await core.schedules.runNow(schedule.id)
      await vi.waitFor(() => expect(core.runs.get(run.id).status).toBe('failed'))
      await vi.waitFor(() => expect(core.schedules.list()[0]!.consecutiveFailures).toBe(1))
      close(core)
    })
  })

  it('repo를 지우면 그 repo를 쓰던 정기 실행을 끈다 — 지우지 않는다 (FR-21)', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const { schedule, repoId } = await seed(core, dataDir)
    core.repos.remove(repoId)
    expect(core.schedules.list()).toMatchObject([{ id: schedule.id, enabled: false, disabledReason: 'repo_missing', repoId: null, repoName: null }])
    close(core)
  })

  it('shutdown 뒤에는 tick이 아무것도 하지 않는다 — 스케줄러가 맨 먼저 멈춘다 (FR-14)', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    await seed(core, dataDir)
    close(core)
    // 멈추지 않았다면 닫힌 DB를 읽다 던진다
    await expect(core.schedules.wake()).resolves.toBeUndefined()
  })

  it('인박스 요약은 MCP deps에 없다 — workspace를 넘는 화면의 것이다 (inbox-summary FR-16)', () => {
    const deps = readFileSync(resolve(__dirname, 'index.ts'), 'utf8').match(/createMcpHost\(\{\s*deps: \{([^}]*)\}/)
    expect(deps).not.toBeNull()
    expect(deps![1]).not.toMatch(/summar/i)
  })

  it('정기 실행은 MCP deps에 없다 — workspace를 넘는 목록이다 (FR-25)', () => {
    const source = readFileSync(resolve(__dirname, 'index.ts'), 'utf8')
    const deps = source.match(/createMcpHost\(\{\s*deps: \{([^}]*)\}/)
    expect(deps).not.toBeNull()
    expect(deps![1]).not.toMatch(/schedule/i)
  })
})

describe('홈 대화 (docs/sdlc/home-conversation/)', () => {
  const HOME_LOCKED = '홈 workspace는 바꿀 수 없습니다'

  it('부팅이 홈 workspace를 만들고 home()이 그것과 빈 폴더를 준다 — 목록에는 없다 (FR-2·FR-3·FR-6)', () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const home = core.workspaces.home()
    expect(home.workspace.kind).toBe('home')
    expect(home.workspace.defaultPermission).toBe('read_only')
    expect(home.cwd).toBe(join(dataDir, 'home-conversation'))
    expect(existsSync(home.cwd)).toBe(true)
    expect(core.workspaces.list()).toEqual([])
    close(core)

    const again = open(dataDir)
    expect(again.workspaces.home().workspace.id).toBe(home.workspace.id)
  })

  type Guarded = (core: Core, homeId: string, dataDir: string) => unknown
  const GUARDED: Array<[string, Guarded]> = [
    ['workspaces.rename', (core, id) => core.workspaces.rename(id, '다른 이름')],
    ['workspaces.remove', (core, id) => core.workspaces.remove(id)],
    ['workspaces.updateDefaults', (core, id) => core.workspaces.updateDefaults({
      id, defaultAgentKind: 'claude-code', defaultModelClaude: null, defaultModelOpencode: null,
      defaultEffortClaude: null, defaultVariantOpencode: null, defaultPermission: 'full'
    })],
    ['workspaces.updatePaths', (core, id) => core.workspaces.updatePaths({ id, claudePath: 'C:/x/claude.exe', opencodePath: null })],
    ['repos.create', (core, id, dataDir) => core.repos.create({ workspaceId: id, name: 'api', path: dataDir })],
    ['issues.create', (core, id) => core.issues.create({ workspaceId: id, title: '이슈' })],
    ['memos.create', (core, id) => core.memos.create({ workspaceId: id, title: '메모' })],
    ['assets.createAuthored', (core, id) => core.assets.createAuthored({ workspaceId: id, kind: 'skill', name: 'x' })]
  ]

  it.each(GUARDED)('홈 workspace는 %s로 바꿀 수 없다 (FR-4)', async (_name, fn) => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const home = core.workspaces.home().workspace
    await expect(Promise.resolve().then(() => fn(core, home.id, dataDir))).rejects.toThrow(HOME_LOCKED)
    expect(core.workspaces.home().workspace).toEqual(home)
    expect(core.repos.list(home.id)).toEqual([])
    expect(core.issues.list({ workspaceId: home.id })).toEqual([])
    expect(core.memos.list({ workspaceId: home.id })).toEqual([])
    expect(core.assets.list({ workspaceId: home.id })).toEqual([])
  })

  it('홈 workspace를 다시 훑어도 글로벌 asset이 쌓이지 않는다 — run이 끝난 뒤의 재스캔과 같은 함수다 (plan §0-2)', async () => {
    const dataDir = makeDataDir()
    const home = join(dataDir, 'home')
    const skill = join(home, '.claude', 'skills', '글로벌')
    mkdirSync(skill, { recursive: true })
    writeFileSync(join(skill, 'SKILL.md'), ['---', 'name: 글로벌', 'description: 설명', '---', ''].join('\n'))
    const core = open(dataDir, home)
    const homeId = core.workspaces.home().workspace.id
    expect(await core.assets.rescan(homeId)).toEqual([])
    const ws = core.workspaces.create({ name: '회사' }).id
    expect((await core.assets.rescan(ws)).map((a) => a.name)).toEqual(['글로벌'])
  })

  it('홈 run의 실행 파일은 workspace 예외 없이 앱 기본 경로로 찾는다 (FR-7)', async () => {
    const previous = process.env['ONE_DESK_AGENT_PATH']
    delete process.env['ONE_DESK_AGENT_PATH']
    try {
      const core = open(makeDataDir())
      core.settings.setAgentPaths({ claude: join(makeDataDir(), '없는-claude'), opencode: null })
      const { workspace, cwd } = core.workspaces.home()
      const run = await core.execution.start({
        workspaceId: workspace.id, agentKind: 'claude-code', cwd, permission: 'read_only', userPrompt: '정리해줘', context: []
      })
      await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).toBeTypeOf('number'))
      expect(core.runs.get(run.id).errorMessage).toContain('없는-claude')
    } finally {
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_PATH']
      else process.env['ONE_DESK_AGENT_PATH'] = previous
    }
  })

  it('홈 run은 읽기 전용이 아니면 시작하지 않는다 — core가 실행 서비스에 홈을 넘긴다 (FR-5)', async () => {
    const core = open(makeDataDir())
    const { workspace, cwd } = core.workspaces.home()
    await expect(core.execution.start({
      workspaceId: workspace.id, agentKind: 'claude-code', cwd, permission: 'edit', userPrompt: '고쳐', context: []
    })).rejects.toThrow('홈 대화는 읽기 전용으로만')
    expect(core.runs.list(workspace.id)).toEqual([])
  })

  it('보통 workspace는 가드에 걸리지 않는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const ws = core.workspaces.create({ name: '회사' })
    expect(core.workspaces.rename(ws.id, '회사2').name).toBe('회사2')
    expect(core.issues.create({ workspaceId: ws.id, title: '이슈' }).title).toBe('이슈')
    expect((await core.repos.create({ workspaceId: ws.id, name: 'api', path: dataDir })).name).toBe('api')
  })
})

/**
 * agent 프로세스의 수명 (`docs/sdlc/agent-sessions/` spec FR-9·10·27·28). 턴이 끝나도 대화의 프로세스가 남는다 — 그것을 **언제
 * 내리는가**는 전부 core의 배선 한 줄씩이다. 빠지면 대화를 끝내거나 repo를 지운 뒤에도 프로세스가 유지 시간만큼 남아 그 폴더를
 * 붙잡는다(Windows에서는 옮기지도 지우지도 못한다).
 */
describe('createCore — agent 프로세스의 수명', () => {
  /** 가짜 claude를 물린 core. 턴이 실제로 돌고 끝난다(Windows에서도 — 런처가 node다) */
  async function withAgent(fn: (core: Core, dataDir: string) => Promise<void>): Promise<void> {
    const keys = ['ONE_DESK_AGENT_PATH', 'ONE_DESK_AGENT_LAUNCHER'] as const
    const previous = keys.map((key) => process.env[key])
    process.env['ONE_DESK_AGENT_PATH'] = FAKE_AGENT
    process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
    const dataDir = makeDataDir()
    const core = open(dataDir)
    try {
      await fn(core, dataDir)
    } finally {
      if (cores.includes(core)) close(core)
      keys.forEach((key, i) => {
        if (previous[i] === undefined) delete process.env[key]
        else process.env[key] = previous[i]
      })
    }
  }

  /** 한 턴을 끝까지 돌린다 */
  async function turn(core: Core, workspaceId: string, cwd: string, internal: { fromSchedule?: boolean } = {}): Promise<Run> {
    const run = await core.execution.start(
      { workspaceId, agentKind: 'claude-code', cwd, permission: 'edit', userPrompt: 'x', context: [] }, internal
    )
    await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).not.toBeNull(), { timeout: 15_000 })
    expect(core.runs.get(run.id).status).toBe('succeeded')
    return run
  }

  const folder = (dataDir: string, name: string): string => {
    const path = join(dataDir, name)
    mkdirSync(path, { recursive: true })
    return path
  }

  it('연동 테스트의 단계 알림은 실제 턴이 지나는 순서대로, 그 run의 id로 온다', async () => {
    await withAgent(async (core, dataDir) => {
      const ws = core.workspaces.create({ name: 'ws' }).id
      const seen: Array<{ runId: string; stage: string; detail?: string }> = []
      const run = await core.execution.start(
        { workspaceId: ws, agentKind: 'claude-code', cwd: dataDir, permission: 'read_only', userPrompt: 'x', context: [] },
        { title: 'One Desk 연동 테스트', progress: (runId, stage, detail) => seen.push({ runId, stage, detail }) }
      )
      await vi.waitFor(() => expect(core.runs.get(run.id).endedAt).not.toBeNull(), { timeout: 15_000 })

      expect(seen.map((s) => s.stage)).toEqual(['preflight', 'queue', 'prepare', 'session', 'send', 'response'])
      expect(new Set(seen.map((s) => s.runId))).toEqual(new Set([run.id]))
      // 실행 파일은 대기열에 넣는 순간에 안다 — 진단 로그의 "실행 파일" 줄이 이것이다
      expect(seen[1]!.detail).toBeTruthy()
      expect(core.runs.get(run.id).title).toBe('One Desk 연동 테스트')
    })
  }, 30_000)

  it('연동 테스트가 준 실행 파일은 저장된 해석을 전부 이긴다 — 그 턴에만', async () => {
    await withAgent(async (core, dataDir) => {
      const ws = core.workspaces.create({ name: 'ws' }).id
      const missing = join(dataDir, '시험할-claude')
      // 환경 변수가 가리키는 CLI는 멀쩡하다 — 실패는 준 경로를 실제로 봤다는 뜻이다
      const tested = await core.execution.start(
        { workspaceId: ws, agentKind: 'claude-code', cwd: dataDir, permission: 'read_only', userPrompt: 'x', context: [] },
        { agentPath: missing }
      )
      expect(tested.status).toBe('failed')
      expect(tested.errorMessage).toContain('시험할-claude')
      // 다음 턴은 저장된 해석으로 돌아온다
      await turn(core, ws, dataDir)
    })
  }, 30_000)

  it('실행 파일을 못 찾은 연동 테스트는 확인 단계에서 멈춘다 — 뒤 단계 알림이 없다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const ws = core.workspaces.create({ name: 'ws' }).id
    core.workspaces.updatePaths({ id: ws, claudePath: join(dataDir, '없는-claude'), opencodePath: null })
    const previous = process.env['ONE_DESK_AGENT_PATH']
    delete process.env['ONE_DESK_AGENT_PATH']
    const stages: string[] = []
    try {
      const run = await core.execution.start(
        { workspaceId: ws, agentKind: 'claude-code', cwd: dataDir, permission: 'read_only', userPrompt: 'x', context: [] },
        { progress: (_id, stage) => stages.push(stage) }
      )
      expect(run.status).toBe('failed')
      expect(run.errorMessage).toContain('없는-claude')
    } finally {
      if (previous !== undefined) process.env['ONE_DESK_AGENT_PATH'] = previous
      close(core)
    }
    expect(stages).toEqual(['preflight'])
  })

  it('턴이 끝나도 프로세스가 남고, 대화를 끝내면 내려간다 — 다른 대화의 것은 남는다', async () => {
    await withAgent(async (core, dataDir) => {
      const ws = core.workspaces.create({ name: 'ws' }).id
      const first = await turn(core, ws, dataDir)
      const second = await turn(core, ws, dataDir)
      expect(core.liveAgentProcesses()).toBe(2)

      core.conversations.close(first.id)
      expect(core.liveAgentProcesses()).toBe(1)
      core.conversations.close(second.id)
      expect(core.liveAgentProcesses()).toBe(0)
    })
  }, 30_000)

  it('repo를 지우면 그 폴더에서 떠 있던 프로세스만 내려간다', async () => {
    await withAgent(async (core, dataDir) => {
      const ws = core.workspaces.create({ name: 'ws' }).id
      const api = await core.repos.create({ workspaceId: ws, name: 'api', path: folder(dataDir, 'api') })
      const web = await core.repos.create({ workspaceId: ws, name: 'web', path: folder(dataDir, 'web') })
      await turn(core, ws, api.path)
      await turn(core, ws, web.path)
      expect(core.liveAgentProcesses()).toBe(2)

      core.repos.remove(api.id)
      expect(core.liveAgentProcesses()).toBe(1)
      // 남은 것은 web의 것이다
      core.repos.remove(web.id)
      expect(core.liveAgentProcesses()).toBe(0)
    })
  }, 30_000)

  it('repo의 경로를 바꾸면 옛 경로에서 떠 있던 프로세스가 내려간다 — 이름만 바꾸면 남는다', async () => {
    await withAgent(async (core, dataDir) => {
      const ws = core.workspaces.create({ name: 'ws' }).id
      const api = await core.repos.create({ workspaceId: ws, name: 'api', path: folder(dataDir, 'api') })
      await turn(core, ws, api.path)

      await core.repos.update({ id: api.id, name: 'api2' })
      expect(core.liveAgentProcesses()).toBe(1)

      await core.repos.update({ id: api.id, path: folder(dataDir, 'moved') })
      expect(core.liveAgentProcesses()).toBe(0)
    })
  }, 30_000)

  it('workspace를 지우면 그 workspace의 대화에 매인 프로세스만 내려간다', async () => {
    await withAgent(async (core, dataDir) => {
      const gone = core.workspaces.create({ name: '지울 것' }).id
      const kept = core.workspaces.create({ name: '남길 것' }).id
      await turn(core, gone, dataDir)
      await turn(core, kept, dataDir)
      expect(core.liveAgentProcesses()).toBe(2)

      core.workspaces.remove(gone)
      expect(core.liveAgentProcesses()).toBe(1)
    })
  }, 30_000)

  it('정기 실행이 낸 턴은 끝나면 프로세스를 남기지 않는다', async () => {
    await withAgent(async (core, dataDir) => {
      const ws = core.workspaces.create({ name: 'ws' }).id
      await turn(core, ws, dataDir, { fromSchedule: true })
      expect(core.liveAgentProcesses()).toBe(0)
      // 사람이 보낸 턴은 남는다
      await turn(core, ws, dataDir)
      expect(core.liveAgentProcesses()).toBe(1)
    })
  }, 30_000)

  it('정기 실행이 이어 보낸 턴도 끝나면 내린다 — 사람이 남긴 그 대화의 프로세스까지', async () => {
    // "한 대화를 이어 감"의 정기 실행이다(resume) — 다음 회차는 몇 시간 뒤다
    await withAgent(async (core, dataDir) => {
      const ws = core.workspaces.create({ name: 'ws' }).id
      const root = await turn(core, ws, dataDir)
      expect(core.liveAgentProcesses()).toBe(1)
      const next = await core.execution.resume(
        { conversationId: root.id, permission: 'edit', userPrompt: 'y', context: [] }, { fromSchedule: true }
      )
      await vi.waitFor(() => expect(core.runs.get(next.id).endedAt).not.toBeNull(), { timeout: 15_000 })
      expect(core.runs.get(next.id).status).toBe('succeeded')
      expect(core.liveAgentProcesses()).toBe(0)
    })
  }, 30_000)

  it('유지 시간이 0이면 턴이 끝나는 대로 내린다 — 바꾼 값은 다음에 끝나는 턴부터 따른다', async () => {
    await withAgent(async (core, dataDir) => {
      const ws = core.workspaces.create({ name: 'ws' }).id
      expect(core.settings.sessionIdleMinutes()).toBe(10)
      expect(core.settings.setSessionIdleMinutes(0)).toBe(0)
      await turn(core, ws, dataDir)
      expect(core.liveAgentProcesses()).toBe(0)

      core.settings.setSessionIdleMinutes(5)
      await turn(core, ws, dataDir)
      expect(core.liveAgentProcesses()).toBe(1)
    })
  }, 30_000)

  it('유지 시간은 0~120분의 정수만 받고, 저장한 값은 다시 켜도 남는다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    for (const bad of [-1, 121, 1.5, Number.NaN]) {
      expect(() => core.settings.setSessionIdleMinutes(bad)).toThrow('유지 시간은 0~120분의 정수여야 합니다')
    }
    expect(() => core.settings.setSessionIdleMinutes('5' as unknown as number)).toThrow('유지 시간은')
    expect(core.settings.sessionIdleMinutes()).toBe(10)
    core.settings.setSessionIdleMinutes(120)
    close(core)

    const reopened = open(dataDir)
    expect(reopened.settings.sessionIdleMinutes()).toBe(120)
    close(reopened)
  })

  it('앱을 끄면 노는 프로세스까지 끝난다 — 돌아온 순간 떠 있는 것이 없다', async () => {
    await withAgent(async (core, dataDir) => {
      const ws = core.workspaces.create({ name: 'ws' }).id
      await turn(core, ws, dataDir)
      expect(core.liveAgentProcesses()).toBe(1)
      close(core)
      expect(core.liveAgentProcesses()).toBe(0)
    })
  }, 30_000)
})

describe('맡긴 이슈 (docs/sdlc/delegated-issues/)', () => {
  /** 가짜 CLI가 두 플랫폼에서 실제로 돌아 성공한다 — 런처가 없으면 Windows에서 spawn조차 안 된다 */
  async function withFakeAgent(fn: () => Promise<void>): Promise<void> {
    const keys = ['ONE_DESK_AGENT_PATH', 'ONE_DESK_AGENT_LAUNCHER'] as const
    const previous = keys.map((key) => process.env[key])
    process.env['ONE_DESK_AGENT_PATH'] = FAKE_AGENT
    process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
    try {
      await fn()
    } finally {
      keys.forEach((key, i) => {
        if (previous[i] === undefined) delete process.env[key]
        else process.env[key] = previous[i]
      })
    }
  }

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

  /** workspace + git repo(한 겹 안쪽 — worktree가 dataDir 안에 생겨 같이 지워진다) + 맡길 수 있는 이슈 */
  async function seed(core: Core, dataDir: string, name = 'repo') {
    const path = join(dataDir, 'work', name)
    mkdirSync(path, { recursive: true })
    git(path, 'init', '-q')
    git(path, 'config', 'user.name', 't')
    git(path, 'config', 'user.email', 't@t')
    writeFileSync(join(path, 'a.txt'), 'one\n')
    git(path, 'add', '.')
    git(path, 'commit', '-qm', 'init')
    const workspaceId = core.workspaces.create({ name: `ws-${name}` }).id
    const repo = await core.repos.create({ workspaceId, name, path })
    const issue = core.issues.create({ workspaceId, title: '로그인 고치기', body: '할 일', repoIds: [repo.id] })
    return { workspaceId, repo, issue }
  }
  const FREE = { agentKind: 'claude-code' as const, model: 'free-model', effort: null }
  const phaseOf = (core: Core, issueId: string) => core.delegations.list(null).find((d) => d.issueId === issueId)?.phase

  it('맡기면 꺼내서 worktree에서 자동 모델로 돌리고, 확인하고 닫으면 치우고 이슈를 완료한다', async () => {
    await withFakeAgent(async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const { workspaceId, repo, issue } = await seed(core, dataDir)
      const kinds: string[] = []
      /** 맡김 바뀜 알림이 온 순간의 단계 — 턴이 끝나 확인 대기가 된 것도 알림으로 와야 패널 창의 띠가 따라간다 */
      const phasesOnNotify: Array<string | undefined> = []
      core.onItemChanged((c) => {
        if (c.workspaceId !== workspaceId) return
        kinds.push(c.kind)
        if (c.kind === 'delegation') phasesOnNotify.push(phaseOf(core, issue.id))
      })
      core.settings.setDelegationModel(FREE)
      core.delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' })

      const created = await core.delegations.create(issue.id)
      expect(created.phase).toBe('queued')

      await vi.waitFor(() => expect(phaseOf(core, issue.id)).toBe('review'), { timeout: 20_000 })
      const view = core.delegations.list(workspaceId)[0]!
      const worktreePath = view.worktree!.path
      expect(worktreePath).toBe(join(dataDir, 'work', '.one-desk-worktrees', 'repo', issue.id.slice(0, 8)))
      const run = core.runs.get(view.conversationId!)
      expect(run).toMatchObject({ cwd: worktreePath, model: 'free-model', permission: 'edit', status: 'succeeded' })
      expect(run.issue?.id).toBe(issue.id)
      expect(run.timeoutMs).toBe(60 * 60_000)
      expect(run.userPrompt).toContain(`브랜치 \`one-desk/${issue.id.slice(0, 8)}\``)
      expect(core.issues.get(issue.id).status).toBe('doing')
      // 그 경로는 그 repo의 것이다 — 렌더러가 repo 목록으로 대화의 repo를 찾는다
      expect(core.repos.get(repo.id).worktreePaths).toEqual([worktreePath])
      expect(kinds).toEqual(expect.arrayContaining(['delegation', 'repo', 'issue']))
      expect(phasesOnNotify).toEqual(expect.arrayContaining(['queued', 'running', 'review']))
      // 사람이 대화를 열어 봐서 확인 표시가 찍혀도 인박스와 배지에 남는다 (home-dispatch review FR-1·2)
      core.inbox.markReviewed(run.id, 'confirmed')
      expect(core.inbox.list().map((r) => r.id)).toEqual([run.id])
      expect(core.inbox.counts()).toEqual({ total: 1, byWorkspace: { [workspaceId]: 1 } })

      // agent가 고친 것 — 커밋 안 한 변경이 있으면 한 번 되묻는다
      writeFileSync(join(worktreePath, 'fix.txt'), 'fixed\n')
      expect(await core.delegations.changes(issue.id)).toMatchObject({ files: 1, dirty: true })
      expect(await core.delegations.end(issue.id, { complete: true })).toMatchObject({ ok: false, reason: 'dirty' })
      expect(existsSync(worktreePath)).toBe(true)

      // 첫 턴이 끝나며 프로세스가 내려갔으므로(fromDelegation) Windows에서도 폴더가 지워진다
      const before = kinds.filter((k) => k === 'issue').length
      const ended = await core.delegations.end(issue.id, { complete: true, changes: 'commit' })
      expect(ended).toEqual({ ok: true, leftover: null })
      // 이슈의 바뀜은 닫기가 끝난 뒤 **한 번** 알린다 — 닫기는 맨 저장소로 쓴다(감싼 것이면 트랜잭션 안에서 한 번 더 알린다)
      expect(kinds.filter((k) => k === 'issue').length - before).toBe(1)
      expect(existsSync(worktreePath)).toBe(false)
      expect(core.delegations.list(null)).toEqual([])
      expect(core.inbox.list()).toEqual([])
      expect(core.inbox.counts()).toEqual({ total: 0, byWorkspace: {} })
      expect(core.issues.get(issue.id).status).toBe('done')
      expect(core.runs.get(run.id).closedAt).not.toBeNull()
      expect(git(repo.path, 'log', '-1', '--format=%s', `one-desk/${issue.id.slice(0, 8)}`)).toBe(`로그인 고치기 (one-desk ${issue.id.slice(0, 8)})`)
      // 치운 뒤에도 그 경로는 그 repo의 기록이다 — 끝낸 대화가 `기타`로 떨어지지 않는다
      expect(core.repos.get(repo.id).worktreePaths).toEqual([worktreePath])
    })
  }, 60_000)

  it('자동 꺼내기가 꺼져 있거나 자동 모델이 없으면 기다리고, 정하는 순간 나간다', async () => {
    await withFakeAgent(async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const { workspaceId, issue } = await seed(core, dataDir)
      await core.delegations.create(issue.id)
      await new Promise((r) => setTimeout(r, 200))
      expect(phaseOf(core, issue.id)).toBe('queued')

      // 정책만 켜면 아직이다 — 모델이 없다
      core.delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' })
      await new Promise((r) => setTimeout(r, 200))
      expect(phaseOf(core, issue.id)).toBe('queued')

      core.settings.setDelegationModel(FREE)
      await vi.waitFor(() => expect(phaseOf(core, issue.id)).not.toBe('queued'))
      await vi.waitFor(() => expect(phaseOf(core, issue.id)).toBe('review'), { timeout: 20_000 })
      await core.delegations.end(issue.id, { complete: false })
    })
  }, 60_000)

  it('정책을 켜는 저장이 기다리던 맡김을 깨운다', async () => {
    await withFakeAgent(async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const { workspaceId, issue } = await seed(core, dataDir)
      core.settings.setDelegationModel(FREE)
      await core.delegations.create(issue.id)
      await new Promise((r) => setTimeout(r, 200))
      expect(phaseOf(core, issue.id)).toBe('queued')

      core.delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' })

      await vi.waitFor(() => expect(phaseOf(core, issue.id)).toBe('review'), { timeout: 20_000 })
      await core.delegations.end(issue.id, { complete: false })
    })
  }, 60_000)

  it('끝난 턴이 빈 슬롯으로 다음 맡김을 꺼낸다 — 상한 2면 한 번에 하나씩이다', async () => {
    await withFakeAgent(async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      core.queue.setLimit(2)
      const { workspaceId, repo, issue } = await seed(core, dataDir)
      const second = core.issues.create({ workspaceId, title: '둘째', body: '할 일', repoIds: [repo.id] })
      core.settings.setDelegationModel(FREE)
      core.delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' })
      await core.delegations.create(issue.id)
      await core.delegations.create(second.id)

      await vi.waitFor(() => {
        expect(phaseOf(core, issue.id)).toBe('review')
        expect(phaseOf(core, second.id)).toBe('review')
      }, { timeout: 30_000 })
      await core.delegations.end(issue.id, { complete: false })
      await core.delegations.end(second.id, { complete: false })
    })
  }, 60_000)

  /** 홈 대화의 한 턴과 그 턴이 낸 제안 — agent 대신 저장소에 쓴다 */
  async function homeTurn(core: Core, propose: Partial<TaskPayload>[], parentRunId?: string) {
    const home = core.workspaces.home()
    const run = await core.execution.start({
      workspaceId: home.workspace.id, agentKind: 'claude-code', cwd: home.cwd, permission: 'read_only', userPrompt: '할 일', context: [],
      ...(parentRunId ? { parentRunId } : {})
    })
    const rootRunId = run.rootRunId ?? run.id
    const { default: Database } = await import('better-sqlite3')
    const db = new Database(core.paths().dbFile)
    const made = propose.map((over, n) => {
      const id = `p-${run.id}-${n}`
      const payload = { title: '제안한 제목', body: '제안한 본문', candidates: [{ repoId: 'r0', reason: '' }], confident: true, existingIssueId: null, result: null, ...over }
      db.prepare("INSERT INTO proposal (id, workspace_id, root_run_id, run_id, kind, payload, status, created_at) VALUES (?, ?, ?, ?, 'task', ?, 'pending', ?)")
        .run(id, home.workspace.id, rootRunId, run.id, JSON.stringify({ task: payload }), n)
      return { id }
    })
    db.close()
    return { run, rootRunId, made }
  }
  const ended = (core: Core, id: string) => vi.waitFor(() => expect(core.runs.get(id).endedAt).not.toBeNull(), { timeout: 20_000 })

  it('홈 대화의 제안을 받으면 보고 있던 글로 이슈가 생겨 돌고, 다 답한 대화는 인박스에서 내려간다 (home-dispatch FR-19)', async () => {
    await withFakeAgent(async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const { workspaceId, repo } = await seed(core, dataDir)
      core.settings.setDelegationModel(FREE)
      const candidates = [{ repoId: repo.id, reason: '까닭' }]
      const { run, rootRunId, made } = await homeTurn(core, [{ candidates }, { candidates }])
      await ended(core, run.id)
      expect(core.proposals.tasks(rootRunId).map((t) => t.status)).toEqual(['pending', 'pending'])

      const kinds: string[] = []
      core.onItemChanged((c) => kinds.push(`${c.workspaceId === workspaceId ? 'ws' : 'home'}:${c.kind}`))
      const input = { title: '사람이 고친 제목', body: '사람이 고친 본문', repoId: repo.id, existingIssueId: null, delegate: true, enableWorkspace: true }
      const handed = await core.proposals.acceptTask(made[0]!.id, input)
      expect(core.issues.get(handed.issueId)).toMatchObject({ title: '사람이 고친 제목', body: '사람이 고친 본문', repoIds: [repo.id] })
      expect(kinds.filter((k) => k === 'home:proposal')).toHaveLength(1)
      expect(core.runs.get(rootRunId).reviewedAt).toBeNull()

      core.proposals.decline(made[1]!.id)
      expect(core.runs.get(rootRunId).reviewedAt).not.toBeNull()
      await vi.waitFor(() => expect(phaseOf(core, handed.issueId)).toBe('review'), { timeout: 20_000 })
      expect(core.inbox.list().map((r) => r.workspaceId)).toEqual([workspaceId])
      await core.delegations.end(handed.issueId, { complete: false })
    })
  }, 60_000)

  it('턴이 끝나기 전에 받아도 턴의 끝이 확인 처리를 한다. 제안이 없던 턴은 그대로 남는다 (home-dispatch §0의 3)', async () => {
    await withFakeAgent(async () => {
      const core = open(makeDataDir())
      const { run, rootRunId, made } = await homeTurn(core, [{}])
      core.proposals.decline(made[0]!.id)
      expect(core.runs.get(rootRunId).reviewedAt).toBeNull()
      await ended(core, run.id)
      expect(core.runs.get(rootRunId).reviewedAt).not.toBeNull()

      const next = await homeTurn(core, [], rootRunId)
      await ended(core, next.run.id)
      expect(core.runs.get(rootRunId).reviewedAt).toBeNull()
    })
  }, 60_000)

  it('repo를 미리 골라 보내도 같은 길이고, 홈 대화의 첫 턴은 등록한 repo와 README를 안다 (home-dispatch FR-10·11·20)', async () => {
    await withFakeAgent(async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const { workspaceId, repo } = await seed(core, dataDir)
      writeFileSync(join(repo.path, 'README.md'), '# 결제\n\n환불을 맡는다')
      core.settings.setDelegationModel(FREE)
      core.delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' })
      const handed = await core.delegations.handNew({
        title: '한 줄', body: '', repoId: repo.id, existingIssueId: null, delegate: true, enableWorkspace: false
      })
      expect(core.issues.get(handed.issueId)).toMatchObject({ title: '한 줄', body: '한 줄' })
      await vi.waitFor(() => expect(phaseOf(core, handed.issueId)).toBe('review'), { timeout: 20_000 })
      expect(core.delegations.targets()).toMatchObject({ blocked: null, repos: [{ repoId: repo.id, auto: 'on', lastDelegatedAt: expect.any(Number) }] })
      await core.delegations.end(handed.issueId, { complete: false })

      const { run } = await homeTurn(core, [])
      await ended(core, run.id)
      const prompt = core.runs.get(run.id).assembledPrompt
      expect(prompt).toContain(`- ${repo.id} · ws-repo/repo · 결제 — 환불을 맡는다`)
      expect(prompt).toContain('로그인 고치기')
    })
  }, 60_000)

  it('준비 명령이 실패해 막히면 run이 없어도 배지가 push되고 인박스에 한 줄로 선다 (home-dispatch FR-7)', async () => {
    await withFakeAgent(async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const { workspaceId, repo, issue } = await seed(core, dataDir)
      core.repos.update({
        id: repo.id, name: repo.name, path: repo.path, description: null, agentEnv: 'host', setupCommand: 'node -e "process.exit(3)"'
      })
      core.settings.setDelegationModel(FREE)
      core.delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' })
      const pushed: number[] = []
      core.onInboxUpdate((c) => pushed.push(c.total))
      await core.delegations.create(issue.id)
      await vi.waitFor(() => expect(phaseOf(core, issue.id)).toBe('blocked'), { timeout: 20_000 })
      expect(pushed.at(-1)).toBe(1)
      expect(core.inbox.list()).toEqual([])
      expect(core.inbox.blocked()).toEqual([expect.objectContaining({ issueId: issue.id, repoId: repo.id, title: '로그인 고치기' })])
      await core.delegations.end(issue.id, { complete: false })
      expect(pushed.at(-1)).toBe(0)
    })
  }, 60_000)

  it('workspace를 지우면 그 막힌 맡김이 빠진 수가 push된다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const { workspaceId, issue } = await seed(core, dataDir)
    // worktree를 만들기 전에 막힌 것 — git이 아닌 폴더가 됐다
    core.settings.setDelegationModel(FREE)
    await core.delegations.create(issue.id)
    rmSync(join(core.repos.list(workspaceId)[0]!.path, '.git'), { recursive: true, force: true })
    core.delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' })
    await vi.waitFor(() => expect(core.inbox.counts().total).toBe(1), { timeout: 20_000 })
    const pushed: number[] = []
    core.onInboxUpdate((c) => pushed.push(c.total))
    core.workspaces.remove(workspaceId)
    expect(pushed).toEqual([0])
    close(core)
  }, 60_000)

  it('살아 있는 worktree의 주인은 지울 수 없다 — repo · workspace · 이슈 · WSL로 바꾸기 (FR-21)', async () => {
    await withFakeAgent(async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const { workspaceId, repo, issue } = await seed(core, dataDir)
      core.settings.setDelegationModel(FREE)
      core.delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' })
      await core.delegations.create(issue.id)
      await vi.waitFor(() => expect(phaseOf(core, issue.id)).toBe('review'), { timeout: 20_000 })

      expect(() => core.repos.remove(repo.id)).toThrow('이 repo에 맡긴 이슈의 worktree가 1개 있습니다 — 먼저 닫거나 거두세요')
      expect(() => core.workspaces.remove(workspaceId)).toThrow('맡긴 이슈 1건의 worktree가 남아 있습니다 — 먼저 닫거나 거두세요')
      expect(() => core.issues.remove(issue.id)).toThrow('맡긴 이슈입니다 — 먼저 맡김을 거두세요')
      await expect(core.repos.update({ id: repo.id, agentEnv: 'wsl', path: '\\\\wsl$\\Ubuntu\\home\\me\\api' }))
        .rejects.toThrow('이 repo에 맡긴 이슈의 worktree가 1개 있습니다')
      // 사람도 agent도 이 길로는 닫지 못한다 — IPC 표면과 MCP deps가 같은 저장소다
      expect(() => core.issues.update({ id: issue.id, status: 'done' })).toThrow('맡긴 이슈는 확인하고 닫기로 닫습니다')
      expect(core.repos.list(workspaceId)).toHaveLength(1)
      expect(core.issues.get(issue.id).status).toBe('doing')

      // 거두면 전부 풀린다
      await core.delegations.end(issue.id, { complete: false })
      core.issues.remove(issue.id)
      core.repos.remove(repo.id)
      core.workspaces.remove(workspaceId)
    })
  }, 60_000)

  it('repo 경로를 바꾸면 worktree의 git을 옮긴 repo에서 고친다 (FR-22)', async () => {
    await withFakeAgent(async () => {
      const dataDir = makeDataDir()
      const core = open(dataDir)
      const { workspaceId, repo, issue } = await seed(core, dataDir)
      core.settings.setDelegationModel(FREE)
      core.delegations.setPolicy(workspaceId, { enabled: true, permission: 'edit' })
      await core.delegations.create(issue.id)
      await vi.waitFor(() => expect(phaseOf(core, issue.id)).toBe('review'), { timeout: 20_000 })
      const worktreePath = core.delegations.list(null)[0]!.worktree!.path

      const moved = join(dataDir, 'work', 'repo-moved')
      await vi.waitFor(() => { execFileSync('git', ['--version']); renameFolder(repo.path, moved) }, { timeout: 15_000, interval: 200 })
      await core.repos.update({ id: repo.id, path: moved })

      expect(git(worktreePath, 'status', '--porcelain')).toBe('')
      expect(await core.delegations.changes(issue.id)).toMatchObject({ files: 0, dirty: false })
      await core.delegations.end(issue.id, { complete: false })
      expect(existsSync(worktreePath)).toBe(false)
    })
  }, 60_000)

  it('지난 실행이 준비 도중 꺼졌으면 부팅이 기다림으로 되돌린다 (FR-30)', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const { issue } = await seed(core, dataDir)
    await core.delegations.create(issue.id)
    close(core)
    const { default: Database } = await import('better-sqlite3')
    const db = new Database(join(dataDir, 'one-desk.db'))
    db.prepare("UPDATE delegation SET stage = 'preparing'").run()
    db.close()

    const again = open(dataDir)

    expect(phaseOf(again, issue.id)).toBe('queued')
  })

  it('홈 workspace의 정책은 바꿀 수 없다', () => {
    const core = open(makeDataDir())
    const home = core.workspaces.home().workspace
    expect(() => core.delegations.setPolicy(home.id, { enabled: true, permission: 'edit' })).toThrow('홈 workspace는 바꿀 수 없습니다')
  })

  it('맡길 수 없는 이슈는 까닭을 던진다 — 화면이 그 글을 보인다', async () => {
    const dataDir = makeDataDir()
    const core = open(dataDir)
    const { workspaceId } = await seed(core, dataDir)
    const untagged = core.issues.create({ workspaceId, title: 'x', body: '본문' })
    await expect(core.delegations.create(untagged.id)).rejects.toThrow('repo 태그가 정확히 하나여야 합니다 (지금 0개)')
  })

  it('맡김과 worktree는 MCP deps에 없다 — agent가 스스로 맡기거나 거두지 못한다 (NFR-4)', () => {
    const deps = readFileSync(resolve(__dirname, 'index.ts'), 'utf8').match(/createMcpHost\(\{\s*deps: \{([^}]*)\}/)
    expect(deps).not.toBeNull()
    expect(deps![1]).not.toMatch(/delegat|worktree/i)
  })

  it('종료가 디스패처를 맨 먼저 멈춘다 — 끈 뒤의 타이머가 닫힌 DB를 읽지 않는다 (FR-30)', async () => {
    const dataDir = makeDataDir()
    const errors: string[] = []
    const core = createCore({
      dataDir, migrationsDir: MIGRATIONS_DIR, homeDir: join(dataDir, 'home'), spawnPty: fakeSpawnPty, platform: 'win32',
      scheduleTickMs: 30, onError: (message) => { errors.push(message) }
    })
    cores.push(core)
    await new Promise((r) => setTimeout(r, 100))

    close(core)
    await new Promise((r) => setTimeout(r, 150))

    expect(errors.filter((m) => m.includes('맡긴 이슈'))).toEqual([])
  })
})

function renameFolder(from: string, to: string): void {
  // Windows는 방금 끝난 프로세스가 폴더를 놓기까지 잠깐 걸린다 — 부르는 쪽이 다시 해 본다
  renameSync(from, to)
}
