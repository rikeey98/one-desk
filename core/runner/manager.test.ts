import { describe, it, expect, vi, afterEach } from 'vitest'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRunManager, judgeStatus, mergeUsage, type RunManagerOptions } from './manager'
import { claudeCodeAdapter } from './adapters/claudeCode'
import { opencodeAdapter } from './adapters/opencode'
import { consoleErrorSink } from '../errors'
import { HOST_ENV } from '../wsl/env'
import type { GroupKiller } from '../wsl/kill'
import type { RunEvent, RunEventInit, RunUsage } from '@shared/events'
import { emptyUsage } from './adapters/common'
import type { PlanUsage } from '@shared/models'
import type { AgentSession, Provision, SessionLauncher, SessionSpec, SignatureInput, TurnEnd, TurnSink, TurnSpec } from './session/types'
import type { AgentAdapter, McpRunConfig } from './types'

const HERE = dirname(fileURLToPath(import.meta.url))
const FAKE_OPENCODE = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/fake-opencode.mjs')
const FAKE = resolve(HERE, 'fixtures/fake-claude.mjs')

/** close가 **끝난** 원본 로그의 경로. 아래 껍데기가 적는다 */
const closedRawLogs = vi.hoisted(() => [] as string[])

/**
 * 원본 writer를 그대로 통과시키는 껍데기 — close가 끝난 순간만 적는다("돌려준 순간 원본
 * 로그는 닫혀 있다"). 파일로는 이것을 못 본다: libuv는 파일을 FILE_SHARE_DELETE로 열어
 * Windows에서도 열린 스트림째로 디렉토리가 지워지고, 쓴 줄은 닫지 않아도 곧 디스크에 간다.
 */
vi.mock('./logWriter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./logWriter')>()
  return {
    ...actual,
    createRawLogWriter: (...args: Parameters<typeof actual.createRawLogWriter>) => {
      const writer = actual.createRawLogWriter(...args)
      return {
        write: (line: string) => writer.write(line),
        close: async () => {
          await writer.close()
          closedRawLogs.push(args[0])
        }
      }
    }
  }
})

function makeManager(
  extra: Partial<Pick<RunManagerOptions, 'adapters' | 'onError' | 'rawLogMaxBytes' | 'onPlanUsage' | 'killGroup' | 'killGroupSync' | 'sessionIdleMs' | 'interruptGraceMs'>> = {}
) {
  const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-run-'))
  const events: RunEvent[] = []
  const manager = createRunManager({
    adapters: { 'claude-code': claudeCodeAdapter, opencode: opencodeAdapter },
    logDir: dir,
    onEvent: (e) => events.push(e),
    onError: consoleErrorSink,
    onPlanUsage: () => {},
    // 기본은 턴이 끝나는 대로 내린다 — 프로세스를 다시 쓰는 것을 보는 테스트만 유지 시간을 준다
    sessionIdleMs: () => 0,
    ...extra
  })
  return { manager, events, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/**
 * 프로세스 없는 세션 — 턴이 무엇을 내고 어떻게 끝나는지를 그 자리에서 적는다. **manager의 규칙**(실패 이유 고르기·판정·방언
 * 나르기)을 CLI의 모양과 떼어 본다. 세션이 줄을 어떻게 읽는지는 세션의 테스트가 본다.
 */
function scriptedAdapter(
  play: (turn: TurnSpec, sink: TurnSink) => TurnEnd | Promise<TurnEnd>,
  seen: { opened?: SessionSpec[]; signed?: SignatureInput[] } = {}
): AgentAdapter {
  return {
    ...claudeCodeAdapter,
    kind: 'opencode',
    sessionSignature: (input) => {
      seen.signed?.push(input)
      return 'scripted'
    },
    openSession: async (opened): Promise<AgentSession> => {
      seen.opened?.push(opened)
      return {
        pid: undefined,
        runTurn: async (turn, sink) => play(turn, sink),
        interrupt() {},
        dispose() {},
        onExit() {}
      }
    }
  }
}

/** 준비할 것을 그대로 돌려주는 준비 — 무엇을 언제 불렀는지는 따로 보는 테스트가 적는다 */
function provisionOf(prepared: { mcp?: McpRunConfig | null; launcher?: SessionLauncher } = {}): Provision {
  return {
    prepare: async () => ({ mcp: prepared.mcp ?? null, ...(prepared.launcher ? { launcher: prepared.launcher } : {}) }),
    release: () => {},
    beginTurn: () => {},
    endTurn: () => {}
  }
}

/** 환경변수를 잠깐 세운다 — 가짜 CLI의 모드를 고른다 */
function withEnv(vars: Record<string, string>, fn: () => Promise<void>) {
  const previous = new Map(Object.keys(vars).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) process.env[k] = v
  return fn().finally(() => {
    for (const [k, v] of previous) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  })
}

function spec(scenario: string) {
  return {
    runId: `r-${scenario}`,
    // 턴마다 다른 대화다 — 한 프로세스를 나눠 쓰는 것을 보는 테스트는 따로 넘긴다
    conversationId: `c-${scenario}`,
    agentKind: 'claude-code' as const,
    cwd: process.cwd(),
    model: null,
    effort: null,
    permission: 'edit' as const,
    prompt: '테스트',
    resumeSessionId: null,
    dialect: null,
    env: HOST_ENV,
    provision: provisionOf(),
    retireAfterTurn: false,
    // 가짜 CLI를 실행 파일로 주입한다
    executable: process.execPath,
    extraArgs: [FAKE, '--scenario', scenario]
  }
}

describe('RunManager', () => {
  it('정상 종료하면 result 이벤트와 succeeded 상태를 낸다', async () => {
    const { manager, events, cleanup } = makeManager()
    const outcome = await manager.start(spec('success'))
    expect(outcome.status).toBe('succeeded')
    expect(outcome.resultText).toBe('끝남')
    expect(outcome.externalSessionId).toBe('fake-session')
    expect(events.map((e) => e.type)).toContain('text')
    cleanup()
  })

  it('이벤트에 단조 증가하는 seq를 붙인다', async () => {
    const { manager, events, cleanup } = makeManager()
    await manager.start(spec('success'))
    const seqs = events.map((e) => e.seq)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    expect(new Set(seqs).size).toBe(seqs.length)
    cleanup()
  })

  it('CLI가 실패를 보고하면 failed다 — 프로세스는 끝나지 않았으므로 종료 코드는 없다', async () => {
    // 턴의 끝은 result 줄이다 (agent-sessions FR-3·4). 실패는 is_error가 말하고, 그때 프로세스는 살아 있다
    const { manager, cleanup } = makeManager()
    const outcome = await manager.start(spec('fail'))
    expect(outcome.status).toBe('failed')
    expect(outcome.exitCode).toBeNull()
    cleanup()
  })

  it('턴 도중에 프로세스가 죽으면 failed이고 종료 코드가 남는다', async () => {
    const { manager, cleanup } = makeManager()
    const outcome = await manager.start(spec('die'))
    expect(outcome.status).toBe('failed')
    expect(outcome.exitCode).toBe(3)
    cleanup()
  })

  it('취소하면 canceled 상태로 끝난다', async () => {
    const { manager, cleanup } = makeManager()
    const promise = manager.start(spec('hang'))
    await vi.waitFor(() => expect(manager.isRunning('r-hang')).toBe(true))
    manager.cancel('r-hang')
    const outcome = await promise
    expect(outcome.status).toBe('canceled')
    cleanup()
  })

  it('타임아웃이 지나면 프로세스를 죽이고 failed로 끝낸다', async () => {
    // 사용자가 누른 취소가 아니다 (`docs/sdlc/conversation-fixes/` spec FR-10).
    // canceled로 끝내면 인박스에서 "대기 중 취소됨"과 섞이고 배지에서도 빠진다.
    const { manager, cleanup } = makeManager()
    const outcome = await manager.start({ ...spec('hang'), timeoutMs: 200 })
    expect(outcome.status).toBe('failed')
    expect(outcome.errorMessage).toMatch(/시간/)
    cleanup()
  })

  describe('준비물은 프로세스의 것이다 (docs/sdlc/agent-sessions/ FR-16·16a)', () => {
    /** 무엇을 언제 불렀는지 적는 준비 */
    function recordingProvision(prepare: () => Promise<void> = async () => {}) {
      const calls: string[] = []
      const ids = new Set<string>()
      const provision: Provision = {
        async prepare(instanceId) {
          ids.add(instanceId)
          calls.push('prepare')
          await prepare()
          return { mcp: null }
        },
        release(instanceId) { ids.add(instanceId); calls.push('release') },
        beginTurn(instanceId, runId) { ids.add(instanceId); calls.push(`begin:${runId}`) },
        endTurn(instanceId) { ids.add(instanceId); calls.push('end') }
      }
      return { provision, calls, ids }
    }

    it('프로세스를 띄울 때 준비하고, 턴 앞뒤로 열고 닫고, 프로세스가 끝나면 치운다 — 전부 같은 프로세스 id로', async () => {
      const { manager, cleanup } = makeManager()
      const rec = recordingProvision()
      const outcome = await manager.start({ ...spec('success'), provision: rec.provision })
      expect(outcome.status).toBe('succeeded')
      // 턴이 끝난 순간 닫는다. 치우는 것은 프로세스가 끝난 뒤다 — 턴이 끝나도 프로세스는 잠깐 더 산다
      expect(rec.calls.slice(0, 3)).toEqual(['prepare', 'begin:r-success', 'end'])
      await vi.waitFor(() => expect(rec.calls).toEqual(['prepare', 'begin:r-success', 'end', 'release']))
      // run id도 대화 id도 아니다 — 프로세스마다 새 값이다
      expect([...rec.ids]).toHaveLength(1)
      expect([...rec.ids][0]).toMatch(/^[0-9a-f-]{36}$/)
      cleanup()
    })

    it('턴이 실패로 끝나도 닫고 치운다', async () => {
      const { manager, cleanup } = makeManager()
      const rec = recordingProvision()
      const outcome = await manager.start({ ...spec('fail'), provision: rec.provision })
      expect(outcome.status).toBe('failed')
      expect(rec.calls.slice(0, 3)).toEqual(['prepare', 'begin:r-fail', 'end'])
      await vi.waitFor(() => expect(rec.calls).toEqual(['prepare', 'begin:r-fail', 'end', 'release']))
      cleanup()
    })

    it('준비가 던지면 시작이 그 글로 거부되고, 턴을 열지 않고, 한 번 치운다', async () => {
      const { manager, cleanup } = makeManager()
      const rec = recordingProvision(async () => { throw new Error('MCP 서버를 준비하지 못했습니다: 포트') })
      await expect(manager.start({ ...spec('success'), provision: rec.provision })).rejects.toThrow('MCP 서버를 준비하지 못했습니다: 포트')
      expect(rec.calls).toEqual(['prepare', 'release'])
      // 끝난 run은 추적에 남지 않는다
      expect(manager.isRunning('r-success')).toBe(false)
      cleanup()
    })

    it('준비하는 동안 취소하면 턴을 보내지 않고 canceled로 끝난다 — 받은 것은 치운다', async () => {
      const { manager, events, cleanup } = makeManager()
      let open!: () => void
      const rec = recordingProvision(() => new Promise<void>((r) => { open = r }))
      const pending = manager.start({ ...spec('success'), provision: rec.provision })
      await vi.waitFor(() => expect(rec.calls).toEqual(['prepare']))
      expect(manager.isRunning('r-success')).toBe(true)

      manager.cancel('r-success')
      open()
      const outcome = await pending

      expect(outcome.status).toBe('canceled')
      expect(outcome.errorMessage).toBeNull()
      // 턴을 열지 않았다. 띄운 프로세스는 내리고, 끝나면 치운다
      await vi.waitFor(() => expect(rec.calls).toEqual(['prepare', 'release']))
      // agent는 한 줄도 내지 않았다
      expect(events).toEqual([])
      cleanup()
    })

    it('준비가 던져도 그 전에 취소했으면 거부가 아니라 canceled다', async () => {
      // 사용자가 멈춘 턴이 읽을 필요 없는 오류 문구로 인박스에 오르면 안 된다 (conversation-fixes FR-7)
      const { manager, cleanup } = makeManager()
      let fail!: (err: Error) => void
      const rec = recordingProvision(() => new Promise<void>((_, reject) => { fail = reject }))
      const pending = manager.start({ ...spec('success'), provision: rec.provision })
      await vi.waitFor(() => expect(rec.calls).toEqual(['prepare']))

      manager.cancel('r-success')
      fail(new Error('포트를 열지 못했습니다'))
      const outcome = await pending

      expect(outcome.status).toBe('canceled')
      expect(outcome.errorMessage).toBeNull()
      expect(rec.calls).toEqual(['prepare', 'release'])
      cleanup()
    })

    it('준비물의 MCP 설정과 런처가 프로세스를 띄우는 명령까지 간다', async () => {
      // 이 한 줄이 빠지면 MCP가 통째로 꺼지는데 실행은 "성공"한다
      const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-prov-'))
      const capture = resolve(dir, 'argv.json')
      const script = resolve(dir, 'argv.mjs')
      writeFileSync(script, `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(capture)}, JSON.stringify(process.argv.slice(2)))
process.stdin.resume()
process.stdin.on('data', () => { process.stdin.destroy() })
`)
      const { manager, cleanup } = makeManager()
      try {
        await manager.start({
          ...spec('success'), extraArgs: [script],
          provision: provisionOf({ mcp: { serverName: 'onedesk', configFile: '/tmp/proc.json', token: 't', url: 'http://127.0.0.1:1/mcp' } })
        })
        const argv = JSON.parse(readFileSync(capture, 'utf8')) as string[]
        expect(argv[argv.indexOf('--mcp-config') + 1]).toBe('/tmp/proc.json')
      } finally {
        cleanup()
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  it('같은 run을 두 번 띄우면 두 번째 시작을 거부한다', async () => {
    // 동시 실행 상한은 RunQueue가 본다. manager에 남은 가드는 같은 run을
    // 두 번 띄우지 않는다는 방어선뿐이다 — 서로 다른 run은 동시에 돌 수 있다.
    const { manager, cleanup } = makeManager()
    const first = manager.start(spec('slow'))
    await vi.waitFor(() => expect(manager.isRunning('r-slow')).toBe(true))
    await expect(manager.start(spec('slow'))).rejects.toThrow(/실행 중인 run입니다: r-slow/)
    await first
    cleanup()
  })

  it('서로 다른 run 두 개는 동시에 돈다', async () => {
    // 이 브랜치의 간판 기능이다. 같은 runId를 두 번 넘기는 위 테스트로는 가드가
    // active.has(runId)든 active.size > 0이든 똑같이 통과해서, "앱 전체에 하나"로
    // 되돌아가는 회귀를 잡지 못한다. 서로 다른 두 run이 같은 순간에 살아 있는지를
    // 봐야 한다 — 회귀하면 두 번째부터 '이미 실행 중인 run입니다'로 거부된다.
    const { manager, cleanup } = makeManager()
    // 서로 다른 대화다 — 같은 대화의 두 턴은 대기열이 겹치지 않게 하고, 풀도 거부한다
    const first = manager.start({ ...spec('slow'), runId: 'r-slow-a', conversationId: 'c-slow-a' })
    const second = manager.start({ ...spec('slow'), runId: 'r-slow-b', conversationId: 'c-slow-b' })
    // 거부되면 아래 waitFor가 끝나기 전에 unhandled rejection으로 새 나간다.
    // 먼저 붙잡아 두면 실패가 "둘 다 안 돈다"라는 단언으로 드러난다.
    const settled = Promise.allSettled([first, second])

    await vi.waitFor(() => {
      // 같은 동기 시점에 둘 다 true여야 한다 — 번갈아 도는 것으로는 통과하지 않는다.
      expect(manager.isRunning('r-slow-a')).toBe(true)
      expect(manager.isRunning('r-slow-b')).toBe(true)
    })

    const outcomes = await settled
    expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled'])
    expect(manager.logPathFor('r-slow-a')).not.toBe(manager.logPathFor('r-slow-b'))
    cleanup()
  })

  it('끝난 run은 추적에서 지워져 다음 실행을 막지 않는다', async () => {
    const { manager, cleanup } = makeManager()
    await manager.start(spec('success'))
    expect(manager.isRunning('r-success')).toBe(false)
    // 이미 끝난 run을 취소해도 예외가 나지 않는다
    expect(() => manager.cancel('r-success')).not.toThrow()
    const outcome = await manager.start(spec('success'))
    expect(outcome.status).toBe('succeeded')
    cleanup()
  })

  it('로그 파일에 이벤트가 JSONL로 남는다', async () => {
    const { manager, cleanup } = makeManager()
    const outcome = await manager.start(spec('success'))
    const content = readFileSync(outcome.logPath, 'utf8')
    expect(content.trim().split('\n').length).toBeGreaterThan(1)
    expect(JSON.parse(content.trim().split('\n')[0]!)).toHaveProperty('type')
    cleanup()
  })

  it('logPathFor가 실제로 쓰는 경로와 같다', async () => {
    const { manager, cleanup } = makeManager()
    const outcome = await manager.start(spec('success'))
    expect(manager.logPathFor('r-success')).toBe(outcome.logPath)
    cleanup()
  })

  it('로그 파일을 열지 못해도 run은 끝나고, 오류는 onError로 나간다', async () => {
    // 로그 스트림의 open은 비동기다. 리스너가 없으면 처리되지 않은 예외가 되어
    // Electron 메인 프로세스가 죽는다. 여기서는 그 실패가 (1) run을 죽이지
    // 않고 (2) onError로 나가는 것을 본다 — manager가 logWriter에 sink를
    // 건네는 한 줄이 이 단언에 걸려 있다.
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-run-'))
    const errors: string[] = []
    const manager = createRunManager({
      adapters: { 'claude-code': claudeCodeAdapter, opencode: claudeCodeAdapter },
      logDir: dir,
      onEvent: () => {},
      onError: (message) => errors.push(message),
      onPlanUsage: () => {},
      sessionIdleMs: () => 0
    })
    // 로그 파일이 놓일 자리에 같은 이름의 디렉토리를 미리 만들어 둔다.
    mkdirSync(manager.logPathFor('r-success'), { recursive: true })

    const outcome = await manager.start(spec('success'))

    expect(outcome.status).toBe('succeeded')
    expect(errors.some((m) => m.includes('run 로그를 쓸 수 없습니다'))).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })
})

/**
 * 세션 id를 **받는 즉시** 알린다 (`docs/sdlc/conversation-fixes/` spec FR-16).
 *
 * 예전에는 세션 id가 manager의 지역 변수와 로그에만 있다가 종료 때에야 DB에 들어갔다.
 * 첫 턴이 도는 중 앱이 꺼지면 행은 interrupted가 되는데 세션 id가 없어, 그 대화를
 * 이으면 "이어받을 세션이 없습니다"로 실패했다.
 */
/**
 * 대화마다 프로세스 하나 (docs/sdlc/agent-sessions/ spec §2). 턴이 끝나도 프로세스는 남아 같은 대화의 다음 턴이 쓴다.
 * "같은 프로세스"는 준비(prepare)가 한 번뿐인 것으로 본다 — 준비는 프로세스를 띄울 때만 한다.
 */
describe('RunManager — 대화마다 프로세스 하나', () => {
  function counting() {
    const calls: string[] = []
    const provision: Provision = {
      prepare: async () => { calls.push('prepare'); return { mcp: null } },
      release: () => { calls.push('release') },
      beginTurn: (_id, runId) => { calls.push(`begin:${runId}`) },
      endTurn: () => { calls.push('end') }
    }
    const count = (name: string) => calls.filter((call) => call === name).length
    return { provision, calls, count }
  }

  /** 노는 프로세스를 두는 manager — 끝에 전부 끝낸다 */
  function keeping(extra: Parameters<typeof makeManager>[0] = {}) {
    const made = makeManager({ sessionIdleMs: () => 60_000, ...extra })
    return { ...made, cleanup: () => { made.manager.cancelAll(); made.cleanup() } }
  }

  const turnOf = (scenario: string, runId: string, provision: Provision) =>
    ({ ...spec(scenario), runId, conversationId: 'c-1', provision })

  it('같은 대화의 두 턴은 한 프로세스에서 돈다 — 턴 사이에 프로세스가 남는다', async () => {
    const { manager, cleanup } = keeping()
    const rec = counting()
    try {
      await withEnv({ ONE_DESK_FAKE_PID: '1' }, async () => {
        const first = await manager.start(turnOf('success', 'r-1', rec.provision))
        expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })
        const second = await manager.start(turnOf('success', 'r-2', rec.provision))
        expect(first.status).toBe('succeeded')
        expect(second.status).toBe('succeeded')
        // 같은 pid가 두 번 답했다
        expect(first.resultText).toMatch(/pid:\d+/)
        expect(second.resultText).toBe(first.resultText)
        expect(rec.calls).toEqual(['prepare', 'begin:r-1', 'end', 'begin:r-2', 'end'])
      })
    } finally { cleanup() }
  })

  it('유지 시간이 0이면 턴이 끝나는 대로 내린다 — 다음 턴은 새 프로세스다', async () => {
    const { manager, cleanup } = makeManager({ sessionIdleMs: () => 0 })
    const rec = counting()
    try {
      await manager.start(turnOf('success', 'r-1', rec.provision))
      await vi.waitFor(() => expect(manager.liveSessions()).toEqual({ busy: 0, idle: 0 }))
      await manager.start(turnOf('success', 'r-2', rec.provision))
      expect(rec.count('prepare')).toBe(2)
    } finally { cleanup() }
  })

  it('띄울 때 정해지는 것이 바뀌면 내리고 새로 띄운다 — 모델', async () => {
    const { manager, cleanup } = keeping()
    const rec = counting()
    try {
      await manager.start(turnOf('success', 'r-1', rec.provision))
      await manager.start({ ...turnOf('success', 'r-2', rec.provision), model: 'opus' })
      expect(rec.count('prepare')).toBe(2)
      // 앞 프로세스는 내려갔다 — 대화 하나에 프로세스는 하나뿐이다
      expect(rec.count('release')).toBe(1)
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })
    } finally { cleanup() }
  })

  it('서로 다른 대화는 프로세스를 나눠 쓰지 않는다', async () => {
    const { manager, cleanup } = keeping()
    const rec = counting()
    try {
      await manager.start(turnOf('success', 'r-1', rec.provision))
      await manager.start({ ...turnOf('success', 'r-2', rec.provision), conversationId: 'c-2' })
      expect(rec.count('prepare')).toBe(2)
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 2 })
    } finally { cleanup() }
  })

  it('취소는 도는 턴만 멈춘다 — 프로세스는 남아 다음 턴을 받는다 (FR-8)', async () => {
    const { manager, cleanup } = keeping()
    const rec = counting()
    try {
      // 지시문이 시나리오를 고른다 — 첫 턴은 끝나지 않고, 둘째 턴은 곧 끝난다
      await withEnv({ ONE_DESK_FAKE_SCRIPT: 'home' }, async () => {
        const running = manager.start({ ...turnOf('success', 'r-1', rec.provision), prompt: '[오래] 돌아라' })
        await vi.waitFor(() => expect(rec.calls).toContain('begin:r-1'))
        await vi.waitFor(() => expect(manager.liveSessions()).toEqual({ busy: 1, idle: 0 }))
        manager.cancel('r-1')
        const canceled = await running
        expect(canceled.status).toBe('canceled')
        expect(canceled.errorMessage).toBeNull()
        expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })

        const next = await manager.start({ ...turnOf('success', 'r-2', rec.provision), prompt: '이어서' })
        expect(next.status).toBe('succeeded')
        expect(rec.count('prepare')).toBe(1)
        expect(rec.count('release')).toBe(0)
      })
    } finally { cleanup() }
  }, 15_000)

  it('멈추라는 말을 듣지 않으면 유예 뒤에 프로세스째 끝낸다 — 다음 턴은 새 프로세스다 (FR-8)', async () => {
    const { manager, cleanup } = keeping({ interruptGraceMs: 200 })
    const rec = counting()
    try {
      await withEnv({ ONE_DESK_FAKE_IGNORE_INTERRUPT: '1' }, async () => {
        const running = manager.start(turnOf('hang', 'r-1', rec.provision))
        // 턴이 열린 뒤에 누른다 — 띄우는 중의 취소는 턴을 보내지 않고 끝나는 다른 길이다
        await vi.waitFor(() => expect(rec.calls).toContain('begin:r-1'))
        const started = Date.now()
        manager.cancel('r-1')
        const outcome = await running
        expect(outcome.status).toBe('canceled')
        // 누른 순간 죽이지 않았다 — 유예를 채웠다
        expect(Date.now() - started).toBeGreaterThanOrEqual(190)
        await vi.waitFor(() => expect(rec.count('release')).toBe(1))
        expect(manager.liveSessions()).toEqual({ busy: 0, idle: 0 })
      })
      await manager.start(turnOf('success', 'r-2', rec.provision))
      expect(rec.count('prepare')).toBe(2)
    } finally { cleanup() }
  }, 15_000)

  it('멈춘 턴에 백그라운드 작업이 남았으면 그 프로세스를 내린다 — 다음 턴과 섞이지 않게', async () => {
    // 남은 작업이 끝나면 CLI가 시키지 않은 턴을 돈다. 그 프로세스를 다시 쓰면 그 줄이 다음 턴에 섞인다
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-retire-'))
    const path = resolve(dir, 'cli.mjs')
    writeFileSync(path, [
      "const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
      "let buffer = ''",
      'process.stdin.resume()',
      "process.stdin.on('data', (chunk) => {",
      '  buffer += chunk',
      "  const parts = buffer.split('\\n')",
      '  buffer = parts.pop()',
      '  for (const part of parts) {',
      '    if (!part.trim()) continue',
      "    if (JSON.parse(part).type === 'control_request') { emit({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 's' }); continue }",
      "    emit({ type: 'system', subtype: 'init', session_id: 's' })",
      "    emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 't1' }] })",
      '  }',
      '})'
    ].join('\n'))
    const { manager, events, cleanup } = keeping()
    const rec = counting()
    try {
      const running = manager.start({ ...turnOf('success', 'r-1', rec.provision), extraArgs: [path] })
      await vi.waitFor(() => expect(events.some((e) => e.type === 'notice')).toBe(true))
      manager.cancel('r-1')
      expect((await running).status).toBe('canceled')
      // 살아 있는 프로세스지만 놀려 두지 않는다
      await vi.waitFor(() => expect(rec.count('release')).toBe(1))
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 0 })
    } finally {
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('턴 도중에 죽은 프로세스는 버린다 — 다음 턴은 새 프로세스다', async () => {
    const { manager, cleanup } = keeping()
    const rec = counting()
    try {
      const died = await manager.start(turnOf('die', 'r-1', rec.provision))
      expect(died.status).toBe('failed')
      await vi.waitFor(() => expect(rec.count('release')).toBe(1))
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 0 })
    } finally { cleanup() }
  })

  it('대화의 프로세스를 내린다(retire) — 놀고 있으면 지금, 그 대화의 것만', async () => {
    const { manager, cleanup } = keeping()
    const rec = counting()
    try {
      await manager.start(turnOf('success', 'r-1', rec.provision))
      await manager.start({ ...turnOf('success', 'r-2', rec.provision), conversationId: 'c-2' })
      manager.retire('c-1')
      // 풀에서는 곧바로 빠진다 — 프로세스는 stdin이 닫혀 스스로 끝난다
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })
      await vi.waitFor(() => expect(rec.count('release')).toBe(1))
      // 없는 대화는 아무 일도 없다
      manager.retire('c-없음')
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })
    } finally { cleanup() }
  })

  it('도는 턴이 있는 대화를 내리면 그 턴은 끝까지 돌고, 끝난 뒤에 내려간다', async () => {
    const { manager, cleanup } = keeping()
    const rec = counting()
    try {
      await withEnv({ ONE_DESK_FAKE_DELAY_MS: '300' }, async () => {
        const running = manager.start(turnOf('success', 'r-1', rec.provision))
        await vi.waitFor(() => expect(manager.liveSessions()).toEqual({ busy: 1, idle: 0 }))
        manager.retire('c-1')
        expect(manager.liveSessions()).toEqual({ busy: 1, idle: 0 })
        expect((await running).status).toBe('succeeded')
        expect(manager.liveSessions()).toEqual({ busy: 0, idle: 0 })
      })
    } finally { cleanup() }
  })

  it('작업 디렉토리로 골라 내린다(retireCwd) — 다른 폴더의 프로세스는 남는다', async () => {
    const { manager, dir, cleanup } = keeping()
    const rec = counting()
    try {
      const other = resolve(dir, 'other')
      mkdirSync(other)
      await manager.start(turnOf('success', 'r-1', rec.provision))
      await manager.start({ ...turnOf('success', 'r-2', rec.provision), conversationId: 'c-2', cwd: other })
      const asked: string[] = []
      manager.retireCwd((cwd) => { asked.push(cwd); return cwd === other })
      expect(asked.sort()).toEqual([process.cwd(), other].sort())
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })
      // 남은 것은 다른 폴더의 대화다 — 그 대화의 다음 턴은 프로세스를 다시 쓴다
      await manager.start(turnOf('success', 'r-3', rec.provision))
      expect(rec.count('prepare')).toBe(2)
    } finally { cleanup() }
  })

  it('턴 뒤에 내리라고 한 턴(retireAfterTurn)은 유지 시간이 있어도 프로세스를 남기지 않는다', async () => {
    // 정기 실행이 낸 턴이다 — 다음 회차는 몇 시간 뒤다 (FR-9의 5)
    const { manager, cleanup } = keeping()
    const rec = counting()
    try {
      const outcome = await manager.start({ ...turnOf('success', 'r-1', rec.provision), retireAfterTurn: true })
      expect(outcome.status).toBe('succeeded')
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 0 })
      await vi.waitFor(() => expect(rec.count('release')).toBe(1))
    } finally { cleanup() }
  })

  it('앱 종료(cancelAll)는 노는 프로세스까지 끝낸다 (FR-10)', async () => {
    const { manager, cleanup } = keeping()
    const rec = counting()
    try {
      await manager.start(turnOf('success', 'r-1', rec.provision))
      await manager.start({ ...turnOf('success', 'r-2', rec.provision), conversationId: 'c-2' })
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 2 })
      manager.cancelAll()
      // 돌아온 순간 풀에는 남은 것이 없다
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 0 })
      await vi.waitFor(() => expect(rec.count('release')).toBe(2))
    } finally { cleanup() }
  })
})

describe('RunManager — 세션 알림', () => {
  it('session 이벤트가 오면 프로세스가 끝나기 전에 onSession을 부른다', async () => {
    const { manager, cleanup } = makeManager()
    const onSession = vi.fn()
    // hang은 init(세션 id)만 내고 끝나지 않는다 — "도는 중"에 불렸음을 본다.
    const promise = manager.start({ ...spec('hang'), onSession })
    try {
      await vi.waitFor(() => expect(onSession).toHaveBeenCalledWith('r-hang', 'fake-session'))
      expect(manager.isRunning('r-hang')).toBe(true)
    } finally {
      manager.cancel('r-hang')
      await promise
      cleanup()
    }
  })

  it('같은 세션 id를 거듭 받아도 한 번만 부른다', async () => {
    // claude는 init과 result 둘 다에 session_id를 싣는다 — 매번 부르면 DB 쓰기가 는다.
    const { manager, cleanup } = makeManager()
    const onSession = vi.fn()
    await manager.start({ ...spec('success'), onSession })
    expect(onSession).toHaveBeenCalledTimes(1)
    expect(onSession).toHaveBeenCalledWith('r-success', 'fake-session')
    cleanup()
  })

  it('빈 세션 id(init에 session_id가 없다)는 알리지 않고, 뒤에 온 진짜 id를 알린다', async () => {
    // claude 어댑터는 init에 session_id가 없으면 ''를 싣는다. 알리면 저장이 "먼저 쓴 값이
    // 이긴다"라 진짜 id가 막히고, 도는 중 앱이 꺼지면 ''가 남아 대화를 잇지 못한다.
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-session-'))
    const path = resolve(dir, 'fake-cli.mjs')
    const lines = [
      { type: 'system', subtype: 'init' },
      { type: 'result', subtype: 'success', is_error: false, result: '끝', session_id: 'sess-real' }
    ]
    writeFileSync(path, [
      'process.stdin.resume()',
      "process.stdin.once('data', () => {",
      ...lines.map((l) => `  process.stdout.write(${JSON.stringify(JSON.stringify(l) + '\n')})`),
      '})',
      // 내리라는 말(stdin 닫힘)에 끝난다
      "process.stdin.on('end', () => {})"
    ].join('\n'))
    const { manager, cleanup } = makeManager()
    const onSession = vi.fn()
    try {
      const outcome = await manager.start({ ...spec('empty-session'), extraArgs: [path], onSession })
      expect(onSession.mock.calls).toEqual([['r-empty-session', 'sess-real']])
      expect(outcome.externalSessionId).toBe('sess-real')
    } finally {
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('onSession이 던져도 run은 끝까지 가고 오류는 onError로 나간다', async () => {
    // 스트림의 data 핸들러 안에서 불린다 — 새면 처리되지 않은 예외가 되어 메인
    // 프로세스가 통째로 내려간다. 저장 실패는 이어가기를 못 할 뿐 실행의 문제가 아니다.
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-run-'))
    const errors: string[] = []
    const manager = createRunManager({
      adapters: { 'claude-code': claudeCodeAdapter, opencode: opencodeAdapter },
      logDir: dir,
      onEvent: () => {},
      onError: (message) => errors.push(message),
      onPlanUsage: () => {},
      sessionIdleMs: () => 0
    })
    try {
      const outcome = await manager.start({
        ...spec('success'),
        onSession: () => { throw new Error('database is locked') }
      })
      expect(outcome.status).toBe('succeeded')
      expect(outcome.externalSessionId).toBe('fake-session')
      expect(errors.some((m) => m.includes('세션 id'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

/** pid가 살아 있는가. 신호 0은 존재만 본다(Windows에서도 된다) */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * 앱 종료 경로의 트리 종료 (`docs/sdlc/conversation-fixes/` spec FR-18).
 *
 * will-quit의 `core.shutdown()` → `cancelAll()`은 동기로 돌아오고 곧바로 메인 프로세스가
 * 끝난다. 비동기 taskkill은 그 순간 libuv의 job과 함께 죽어 손자가 남는다(실측). 그래서
 * **돌아온 순간 이미 죽어 있어야 한다** — 기다려서 확인하면 비동기판도 통과한다.
 */
describe.runIf(process.platform === 'win32')('RunManager.cancelAll — 실제 Windows 프로세스 트리', () => {
  let grandchild: number | null = null

  afterEach(() => {
    if (grandchild !== null && alive(grandchild)) process.kill(grandchild)
    grandchild = null
  })

  it('돌아오기 전에 agent가 띄운 손자까지 죽인다 — 앱이 곧바로 끝나도 남지 않는다', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-shutdown-'))
    const pidFile = resolve(dir, 'grandchild.pid')
    const script = resolve(dir, 'fake-cli.mjs')
    // 손자는 detached다 — libuv가 띄운 non-detached 손자는 job 때문에 직계와 함께 죽어
    // 옛 코드로도 초록이 된다(terminate.test.ts와 같은 이유). Bash 도구의 손자가 이 모양이다.
    writeFileSync(script, [
      "import { spawn } from 'node:child_process'",
      "import { writeFileSync } from 'node:fs'",
      "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true, windowsHide: true })",
      `writeFileSync(${JSON.stringify(pidFile)}, String(g.pid))`,
      'setInterval(() => {}, 1000)'
    ].join('\n'))
    const { manager, cleanup } = makeManager()
    const run = manager.start({ ...spec('shutdown'), extraArgs: [script] })
    try {
      await vi.waitFor(() => {
        const pid = Number(readFileSync(pidFile, 'utf8'))
        expect(pid).toBeGreaterThan(0)
        grandchild = pid
      }, { timeout: 10_000 })
      expect(alive(grandchild!)).toBe(true)

      manager.cancelAll()

      expect(alive(grandchild!)).toBe(false)
      expect((await run).status).toBe('canceled')
    } finally {
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('턴을 끝내고 놀고 있는 프로세스의 손자도 돌아오기 전에 죽인다 (agent-sessions FR-10)', async () => {
    // 떠 있는 세션은 턴이 끝나도 남는다 — 그 프로세스가 띄워 둔 dev 서버가 앱을 끈 뒤에 남으면 안 된다.
    // 노는 프로세스를 stdin만 닫아 내리면(정리해서 내리기) 직계는 끝나도 손자가 남는다
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-shutdown-idle-'))
    const pidFile = resolve(dir, 'grandchild.pid')
    const script = resolve(dir, 'fake-cli.mjs')
    writeFileSync(script, [
      "import { spawn } from 'node:child_process'",
      "import { writeFileSync } from 'node:fs'",
      'let done = false',
      "process.stdin.on('data', () => {",
      '  if (done) return',
      '  done = true',
      "  const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true, windowsHide: true })",
      `  writeFileSync(${JSON.stringify(pidFile)}, String(g.pid))`,
      `  process.stdout.write(${JSON.stringify(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '끝남', session_id: 's' }) + '\n')})`,
      '})',
      // stdin이 닫혀도 끝나지 않는다 — 정리해서 내리기로는 못 끝내는 프로세스다
      'setInterval(() => {}, 1000)'
    ].join('\n'))
    const { manager, cleanup } = makeManager({ sessionIdleMs: () => 60_000 })
    try {
      const outcome = await manager.start({ ...spec('shutdown-idle'), extraArgs: [script] })
      expect(outcome.status).toBe('succeeded')
      expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })
      grandchild = Number(readFileSync(pidFile, 'utf8'))
      expect(alive(grandchild)).toBe(true)

      manager.cancelAll()

      expect(alive(grandchild)).toBe(false)
    } finally {
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('RunManager — 실행 런처', () => {
  /**
   * **배선 잠금.** manager가 `agentCommand`를 거치지 않으면 이 run은 어느 OS에서도
   * 뜨지 않는다 — 실행 권한 없는 `.mjs`라 직접 spawn하면 POSIX는 EACCES,
   * Windows는 EFTYPE이다. 셔뱅도 일부러 달지 않았다.
   */
  it('ONE_DESK_AGENT_LAUNCHER가 있으면 그것으로 실행 파일을 띄운다', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-launcher-'))
    const script = resolve(dir, 'not-executable.mjs')
    const line = JSON.stringify({
      type: 'result', subtype: 'success', is_error: false,
      result: '런처로 떴다', session_id: 'launcher-session'
    })
    writeFileSync(script, `process.stdout.write(${JSON.stringify(line + '\n')})\n`, { mode: 0o644 })

    const previous = process.env['ONE_DESK_AGENT_LAUNCHER']
    process.env['ONE_DESK_AGENT_LAUNCHER'] = process.execPath
    const { manager, cleanup } = makeManager()
    try {
      const outcome = await manager.start({ ...spec('launcher'), executable: script, extraArgs: [] })
      expect(outcome.status).toBe('succeeded')
      expect(outcome.resultText).toBe('런처로 떴다')
    } finally {
      if (previous === undefined) delete process.env['ONE_DESK_AGENT_LAUNCHER']
      else process.env['ONE_DESK_AGENT_LAUNCHER'] = previous
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('RunManager — WSL 실행 환경 (docs/sdlc/wsl-support/ FR-8·FR-9)', () => {
  const FAKE_WSL = resolve(HERE, 'fixtures/fake-wsl.mjs')
  const WSL_CWD = '\\\\wsl$\\Ubuntu\\home\\me\\api'

  it('env가 wsl이면 wsl.exe -d <distro> --cd <linux cwd> --exec 로 감싸 띄우고 run은 그 안의 결과로 끝난다', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-wsl-'))
    const capture = resolve(dir, 'wsl.jsonl')
    const { manager, cleanup } = makeManager()
    try {
      await withEnv({ ONE_DESK_WSL_PATH: FAKE_WSL, ONE_DESK_AGENT_LAUNCHER: process.execPath, ONE_DESK_WSL_CAPTURE: capture }, async () => {
        const outcome = await manager.start({
          ...spec('wsl'), cwd: WSL_CWD, env: { kind: 'wsl', distro: 'Ubuntu' }, executable: '/home/me/.local/bin/claude',
          // 가짜 wsl이 안쪽 명령을 그대로 띄우므로 실행 파일 자리에 가짜 claude를 둔다
          extraArgs: []
        }).catch((err: unknown) => ({ status: 'failed' as const, errorMessage: String(err) }))
        const lines = readFileSync(capture, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { argv: string[] })
        expect(lines).toHaveLength(1)
        const argv = lines[0]!.argv
        expect(argv.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--cd', '/home/me/api', '--exec'])
        // Windows 쪽 cwd는 넘기지 않았다 — UNC를 cwd로 주면 wsl.exe 자신이 그 자리에서 뜨려다 실패할 수 있다
        expect((lines[0] as unknown as { cwd: string }).cwd).toBe(process.cwd())
        // 런처가 없는 run도 로그인 셸 안이다(agentCommand가 감싼다 — §4-C). 그 뒤가 실행 파일 그대로이고 claude 인자가 온다
        expect(argv.slice(5, 9)).toEqual(['bash', '-lc', 'exec "$0" "$@"', '/home/me/.local/bin/claude'])
        expect(argv).toContain('--output-format')
        // 가짜 wsl이 없는 실행 파일을 띄우려다 실패한다 — 그 실패가 run의 실패로 돌아온다(연결이 끊기면 run은 끝난다)
        expect(outcome.status).toBe('failed')
      })
    } finally {
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('런처가 있으면 /bin/sh <launcher> <pidfile>이 명령 앞에 서고, 끝나면 pidfile(Windows 쪽)을 지운다 (FR-10·19)', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-wsl-'))
    const capture = resolve(dir, 'wsl.jsonl')
    const pidfileHost = resolve(dir, 'r.pid')
    const { manager, cleanup } = makeManager()
    try {
      await withEnv({ ONE_DESK_WSL_PATH: FAKE_WSL, ONE_DESK_AGENT_LAUNCHER: process.execPath, ONE_DESK_WSL_CAPTURE: capture }, async () => {
        const outcome = await manager.start({
          ...spec('success'), cwd: WSL_CWD, env: { kind: 'wsl', distro: 'Ubuntu' }, executable: FAKE,
          // 가짜 wsl은 pidfile에 있을 수 없는 pgid를 쓰고 명령을 그대로 띄운다 — Linux 경로 자리에 호스트 경로를 둔다
          provision: provisionOf({ launcher: { path: '/mnt/c/app/launcher.sh', pidfile: pidfileHost, pidfileHost } })
        })
        expect(outcome.status).toBe('succeeded')
        const argv = (JSON.parse(readFileSync(capture, 'utf8').trim().split('\n')[0]!) as { argv: string[] }).argv
        expect(argv.slice(0, 8)).toEqual(['-d', 'Ubuntu', '--cd', '/home/me/api', '--exec', '/bin/sh', '/mnt/c/app/launcher.sh', pidfileHost])
        expect(argv[8]).toBe(FAKE)
        // pidfile은 프로세스의 것이다 — 턴이 아니라 프로세스가 끝나면 지운다
        await vi.waitFor(() => expect(existsSync(pidfileHost)).toBe(false))
      })
    } finally {
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('멈추라는 말을 듣지 않는 취소는 pidfile의 그룹에 안에서 TERM을 보낸다 — wsl.exe만 죽이면 안의 agent가 남는다 (FR-18)', async () => {
    // 취소는 먼저 말로 한다(interrupt — 프로세스는 남는다). 유예 안에 끝나지 않을 때만 끝내고, 그 길이 그룹 TERM이다
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-wsl-'))
    const pidfileHost = resolve(dir, 'r.pid')
    // 가짜 wsl이 pidfile에 안쪽 프로세스의 진짜 pid를 쓴다 — 그것을 죽이는 것이 "안에서 끝냈다"다
    const killGroup = vi.fn<GroupKiller>((_d, pgid, signal) => { process.kill(pgid, `SIG${signal}`) })
    const { manager, cleanup } = makeManager({ killGroup, interruptGraceMs: 200 })
    try {
      await withEnv({ ONE_DESK_WSL_PATH: FAKE_WSL, ONE_DESK_AGENT_LAUNCHER: process.execPath, ONE_DESK_FAKE_IGNORE_INTERRUPT: '1' }, async () => {
        const promise = manager.start({
          ...spec('hang'), cwd: WSL_CWD, env: { kind: 'wsl', distro: 'Ubuntu' }, executable: FAKE,
          provision: provisionOf({ launcher: { path: '/mnt/c/app/launcher.sh', pidfile: pidfileHost, pidfileHost } })
        })
        await vi.waitFor(() => expect(manager.isRunning('r-hang')).toBe(true))
        await vi.waitFor(() => expect(existsSync(pidfileHost)).toBe(true))
        const pgid = Number(readFileSync(pidfileHost, 'utf8').trim())
        manager.cancel('r-hang')
        // 누른 순간에는 말만 한다
        expect(killGroup).not.toHaveBeenCalled()
        await vi.waitFor(() => expect(killGroup).toHaveBeenCalledTimes(1))
        expect(killGroup.mock.calls[0]!.slice(0, 3)).toEqual(['Ubuntu', pgid, 'TERM'])
        const outcome = await promise
        expect(outcome.status).toBe('canceled')
      })
    } finally {
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('시간 초과도 pidfile의 그룹에 안에서 TERM을 보낸다 — 취소와 같은 길이다', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-wsl-'))
    const pidfileHost = resolve(dir, 'r.pid')
    let inner: number | null = null
    const killGroup = vi.fn<GroupKiller>((_d, pgid, signal) => { process.kill(pgid, `SIG${signal}`) })
    const { manager, cleanup } = makeManager({ killGroup, interruptGraceMs: 200 })
    try {
      await withEnv({ ONE_DESK_WSL_PATH: FAKE_WSL, ONE_DESK_AGENT_LAUNCHER: process.execPath, ONE_DESK_FAKE_IGNORE_INTERRUPT: '1' }, async () => {
        const promise = manager.start({
          ...spec('hang'), cwd: WSL_CWD, env: { kind: 'wsl', distro: 'Ubuntu' }, executable: FAKE, timeoutMs: 2000,
          provision: provisionOf({ launcher: { path: '/mnt/c/app/launcher.sh', pidfile: pidfileHost, pidfileHost } })
        })
        await vi.waitFor(() => expect(existsSync(pidfileHost)).toBe(true))
        inner = Number(readFileSync(pidfileHost, 'utf8').trim())
        await vi.waitFor(() => expect(killGroup).toHaveBeenCalled(), { timeout: 5000 })
        expect(killGroup.mock.calls[0]!.slice(0, 3)).toEqual(['Ubuntu', inner, 'TERM'])
        const outcome = await promise
        expect(outcome.status).toBe('failed')
        expect(outcome.errorMessage).toBe('실행 시간이 초과되어 중단했습니다.')
      })
    } finally {
      // 고치기 전에는 안쪽 프로세스가 남는다 — 테스트가 빨개져도 고아를 두지 않는다
      if (inner !== null) { try { process.kill(inner) } catch { /* 이미 끝났다 */ } }
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('앱 종료(cancelAll)는 동기 그룹 KILL을 먼저 보낸다', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-wsl-'))
    const pidfileHost = resolve(dir, 'r.pid')
    const killGroupSync = vi.fn<GroupKiller>((_d, pgid, signal) => { process.kill(pgid, `SIG${signal}`) })
    const { manager, cleanup } = makeManager({ killGroupSync })
    try {
      await withEnv({ ONE_DESK_WSL_PATH: FAKE_WSL, ONE_DESK_AGENT_LAUNCHER: process.execPath }, async () => {
        const promise = manager.start({
          ...spec('hang'), cwd: WSL_CWD, env: { kind: 'wsl', distro: 'Ubuntu' }, executable: FAKE,
          provision: provisionOf({ launcher: { path: '/mnt/c/app/launcher.sh', pidfile: pidfileHost, pidfileHost } })
        })
        await vi.waitFor(() => expect(existsSync(pidfileHost)).toBe(true))
        const pgid = Number(readFileSync(pidfileHost, 'utf8').trim())
        manager.cancelAll()
        // 돌아온 순간 이미 불렸다 — 기다리지 않았다
        expect(killGroupSync).toHaveBeenCalledTimes(1)
        expect(killGroupSync.mock.calls[0]!.slice(0, 3)).toEqual(['Ubuntu', pgid, 'KILL'])
        await promise
      })
    } finally {
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('가짜 CLI를 안쪽 명령으로 두면 WSL 갈래로도 run이 성공한다 — 스트림이 wsl.exe를 지나 그대로 온다', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-wsl-'))
    const { manager, cleanup } = makeManager()
    try {
      await withEnv({ ONE_DESK_WSL_PATH: FAKE_WSL, ONE_DESK_AGENT_LAUNCHER: process.execPath }, async () => {
        const outcome = await manager.start({ ...spec('success'), cwd: WSL_CWD, env: { kind: 'wsl', distro: 'Ubuntu' }, executable: FAKE })
        expect(outcome.status).toBe('succeeded')
      })
    } finally {
      cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

/**
 * 판정 순서 (`docs/sdlc/conversation-fixes/` spec FR-12). 순수 함수로 표를 고정한다 —
 * 신호로 죽은 프로세스(종료 코드 null)는 OS마다 만드는 법이 달라 spawn으로는
 * 한 플랫폼에서만 검증된다.
 */
describe('judgeStatus', () => {
  /** 턴이 끝났다는 말을 들었다 — 턴마다 끝나는 세션은 종료 코드 0이 그 말이다 */
  const ended = { kind: 'reported', status: null, exitCode: 0, stderr: '' } as const
  const died = (exitCode: number | null) => ({ kind: 'died', exitCode, stderr: '' }) as const
  const base = { canceled: false, timedOut: false, end: ended, reportedStatus: null } as const

  it('어댑터가 succeeded를 보고해도 종료 코드가 0이 아니면 failed다', () => {
    // opencode는 text 줄마다 succeeded를 합성한다(설계 §7). 보고를 먼저 보면
    // 중간 텍스트를 낸 뒤 exit 1로 죽은 run이 성공이 된다.
    expect(judgeStatus({ ...base, end: died(1), reportedStatus: 'succeeded' })).toBe('failed')
  })

  it('신호로 죽어 종료 코드가 null이면 succeeded 보고가 있어도 failed다', () => {
    expect(judgeStatus({ ...base, end: died(null), reportedStatus: 'succeeded' })).toBe('failed')
  })

  it('턴 도중 죽은 프로세스는 종료 코드가 0이어도 failed다 (agent-sessions FR-4)', () => {
    // 떠 있는 세션은 턴이 끝나도 프로세스가 산다 — 턴이 끝났다는 말 없이 끝난 프로세스는 무엇으로 끝났든 실패다
    expect(judgeStatus({ ...base, end: died(0), reportedStatus: 'succeeded' })).toBe('failed')
  })

  it('정상 종료면 어댑터의 보고가 이긴다 — claude의 is_error는 exit 0이어도 실패다', () => {
    expect(judgeStatus({ ...base, reportedStatus: 'failed' })).toBe('failed')
    expect(judgeStatus({ ...base, reportedStatus: 'succeeded' })).toBe('succeeded')
  })

  it('세션이 직접 말한 상태가 이벤트의 보고보다 먼저다', () => {
    const end = { kind: 'reported', status: 'failed', exitCode: null, stderr: '' } as const
    expect(judgeStatus({ ...base, end, reportedStatus: 'succeeded' })).toBe('failed')
  })

  it('턴이 끝났다는 말을 들었으면 프로세스가 살아 있어도(종료 코드 null) 보고대로다', () => {
    const end = { kind: 'reported', status: null, exitCode: null, stderr: '' } as const
    expect(judgeStatus({ ...base, end, reportedStatus: 'succeeded' })).toBe('succeeded')
    expect(judgeStatus({ ...base, end })).toBe('succeeded')
  })

  it('정상 종료에 보고가 없으면 succeeded다', () => {
    expect(judgeStatus(base)).toBe('succeeded')
  })

  it('취소가 타임아웃보다, 타임아웃이 종료 코드보다 먼저다', () => {
    expect(judgeStatus({ ...base, canceled: true, timedOut: true, end: died(null) })).toBe('canceled')
    expect(judgeStatus({ ...base, timedOut: true, reportedStatus: 'succeeded' })).toBe('failed')
  })
})

interface FakeScript {
  /** 한 줄씩 JSON으로 적는다 */
  lines?: unknown[]
  /** lines 뒤에 **그대로** 적는다 — 깨진 줄·CRLF처럼 JSON 한 줄로는 못 적는 출력 */
  stdout?: string
  stderr?: string
  exitCode: number
}

/**
 * 그 자리에서 만든 한 번짜리 가짜 CLI로 manager를 돌린다. `node <스크립트>`로 띄우므로
 * **Windows에서도 실제로 돈다** — `ONE_DESK_AGENT_PATH`만 세운 run은 Windows에서 spawn조차
 * 안 된다(CLAUDE.md).
 */
function withScript(script: FakeScript, managerOptions: Parameters<typeof makeManager>[0] = {}) {
  const dir = mkdtempSync(resolve(tmpdir(), 'one-desk-judge-'))
  const path = resolve(dir, 'fake-cli.mjs')
  // **프롬프트가 오면 쓴다** — 두 길 모두에서 돈다: 턴마다 뜨는 길(opencode)은 stdin에 프롬프트를 쓰고 닫고, 떠 있는 세션
  // (claude)은 메시지 한 줄을 쓰고 열어 둔다. 어느 쪽이든 첫 입력에 한 번 쓰고 끝난다.
  // process.exit()은 파이프 버퍼를 버리므로 exitCode만 정하고 stdin을 놓아 자연 종료시킨다 (fake-claude.mjs와 같은 이유).
  writeFileSync(path, [
    'process.stdin.resume()',
    'let done = false',
    'const go = () => {',
    '  if (done) return',
    '  done = true',
    ...(script.lines ?? []).map((l) => `  process.stdout.write(${JSON.stringify(JSON.stringify(l) + '\n')})`),
    script.stdout ? `  process.stdout.write(${JSON.stringify(script.stdout)})` : '',
    script.stderr ? `  process.stderr.write(${JSON.stringify(script.stderr)})` : '',
    `  process.exitCode = ${script.exitCode}`,
    '  process.stdin.destroy()',
    '}',
    "process.stdin.on('data', go)",
    "process.stdin.on('end', go)"
  ].join('\n'))
  const made = makeManager(managerOptions)
  return {
    ...made,
    run: (agentKind: 'claude-code' | 'opencode', extra: { preEvents?: RunEventInit[] } = {}) =>
      made.manager.start({
        ...spec('judge'), agentKind, dialect: agentKind === 'opencode' ? 'v1' : null, extraArgs: [path],
        ...(extra.preEvents ? { preEvents: extra.preEvents } : {})
      }),
    cleanup: () => {
      made.cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

/**
 * 판정과 실패 이유를 실제 spawn으로 본다 (spec FR-12·FR-13).
 */
describe('RunManager — 판정과 실패 이유', () => {
  /** 프로세스 없는 opencode 세션 하나로 한 턴을 돌린다 */
  async function played(
    play: (turn: TurnSpec, sink: TurnSink) => TurnEnd, extra: { preEvents?: RunEventInit[] } = {}
  ) {
    const made = makeManager({ adapters: { 'claude-code': claudeCodeAdapter, opencode: scriptedAdapter(play) } })
    try {
      const outcome = await made.manager.start({
        ...spec('judge'), agentKind: 'opencode', dialect: 'v1', ...(extra.preEvents ? { preEvents: extra.preEvents } : {})
      })
      return { outcome, events: made.events }
    } finally { made.cleanup() }
  }
  const text = (turn: TurnSpec, value: string): RunEventInit => ({ type: 'text', runId: turn.runId, at: 1, text: value })
  const error = (turn: TurnSpec, message: string): RunEventInit => ({ type: 'error', runId: turn.runId, at: 1, message })
  const reported = (status: 'failed' | null, stderr = ''): TurnEnd => ({ kind: 'reported', status, exitCode: null, stderr })

  it('글을 낸 뒤 턴 도중 죽은 세션은 failed다 — 그 글은 기록에 남는다', async () => {
    const { outcome, events } = await played((turn, sink) => {
      sink.event(text(turn, '중간까지 했습니다'), false)
      return { kind: 'died', exitCode: 1, stderr: '' }
    })
    expect(outcome.status).toBe('failed')
    expect(outcome.exitCode).toBe(1)
    // 끝났다고 말한 적이 없어 답은 없다 — 어디까지 했는지는 기록의 글이 말한다
    expect(outcome.resultText).toBeNull()
    expect(events.some((e) => e.type === 'text' && e.text === '중간까지 했습니다')).toBe(true)
  })

  it('claude가 성공 result를 낸 뒤 프로세스가 비정상 종료해도 그 턴은 succeeded다', async () => {
    // 턴의 끝은 result 줄이다 — 그 뒤에 프로세스가 무엇으로 끝났든 이미 끝난 턴을 바꾸지 않는다 (agent-sessions FR-4,
    // conversation-fixes FR-12 "종료 코드가 이긴다"를 뒤집었다). 죽은 프로세스는 다음 턴이 새로 띄운다
    const t = withScript({
      lines: [{ type: 'result', subtype: 'success', is_error: false, result: '끝남', session_id: 's' }],
      exitCode: 3
    })
    try {
      expect((await t.run('claude-code')).status).toBe('succeeded')
    } finally { t.cleanup() }
  })

  it('claude가 글만 내고 result 없이 죽으면 failed다 — 종료 코드가 0이어도', async () => {
    // 턴 도중에 죽은 프로세스다 (FR-4의 셋째 칸). 끝났다고 말한 적이 없으므로 종료 코드 0도 성공이 아니다
    const t = withScript({
      lines: [{ type: 'assistant', message: { content: [{ type: 'text', text: '중간까지' }] } }],
      exitCode: 0
    })
    try {
      expect((await t.run('claude-code')).status).toBe('failed')
    } finally { t.cleanup() }
  })

  it('실패하면 errorMessage는 세션이 실패 이유라고 한 마지막 error 이벤트의 글이다 — stderr보다 먼저다', async () => {
    // opencode는 오류를 stderr가 아니라 프로토콜로 말한다 — 세션이 그 글을 실패 이유로 넘긴다.
    const { outcome } = await played((turn, sink) => {
      sink.event(error(turn, '첫 오류'), true)
      sink.event(text(turn, '중간'), false)
      sink.event(error(turn, 'Error from provider: 403'), true)
      return reported('failed', 'stderr에 남은 것')
    })
    expect(outcome.status).toBe('failed')
    expect(outcome.errorMessage).toBe('Error from provider: 403')
  })

  it('세션이 실패 이유가 아니라고 한 error 이벤트는 stderr를 가리지 않는다', async () => {
    const { outcome } = await played((turn, sink) => {
      sink.event(error(turn, '경고일 뿐'), false)
      return reported('failed', 'stderr에 남은 것')
    })
    expect(outcome.errorMessage).toBe('stderr에 남은 것')
  })

  it('claude의 MCP 연결 경고는 실패 이유가 되지 않는다 — 진짜 원인(stderr)을 가리면 안 된다', async () => {
    // claude 어댑터의 error 이벤트는 init의 mcp_servers가 connected가 아닐 때의 경고
    // 하나뿐이다 — run을 실패시키지 않는다(claudeCode.ts). 사내 프록시 환경에서는 이
    // 경고가 늘 붙으므로, 이것이 실패 이유 자리를 차지하면 SSO 만료·Bedrock 403 같은
    // 다른 이유로 실패한 run이 전부 "MCP에 연결하지 못했습니다"로 기록된다.
    const t = withScript({
      lines: [
        {
          type: 'system', subtype: 'init', session_id: 's',
          mcp_servers: [{ name: 'onedesk', status: 'failed' }]
        },
        { type: 'result', subtype: 'success', is_error: true, result: 'API Error: 403', session_id: 's' }
      ],
      stderr: 'Bedrock 게이트웨이가 403을 돌려줬다',
      exitCode: 1
    })
    try {
      const outcome = await t.run('claude-code')
      expect(outcome.status).toBe('failed')
      expect(outcome.errorMessage).toBe('Bedrock 게이트웨이가 403을 돌려줬다')
      // 경고 자체는 여전히 화면(이벤트)에 남는다.
      expect(t.events.some((e) => e.type === 'error' && e.message.includes('onedesk'))).toBe(true)
    } finally { t.cleanup() }
  })

  it('error 이벤트가 없으면 errorMessage는 세션이 쥔 stderr다', async () => {
    // 앞 2000자만 쥐는 것은 세션의 일이다(`collectStderr`)
    const { outcome } = await played(() => reported('failed', 'x'.repeat(2000)))
    expect(outcome.errorMessage).toBe('x'.repeat(2000))
  })

  it('성공이면 error 이벤트가 있어도 errorMessage를 채우지 않는다', async () => {
    const { outcome } = await played((turn, sink) => {
      sink.event(error(turn, '경고일 뿐'), true)
      sink.event({ type: 'result', runId: turn.runId, at: 2, status: 'succeeded', resultText: '다 했습니다', sessionId: 's', needsAnswer: false }, false)
      return reported(null)
    })
    expect(outcome.status).toBe('succeeded')
    expect(outcome.resultText).toBe('다 했습니다')
    expect(outcome.errorMessage).toBeNull()
  })

  it('spawn조차 못 하면 그 오류가 실패 이유다', async () => {
    // stderr가 비어 있어 예전에는 errorMessage가 null인 "이유 없는 실패"였다.
    const { manager, cleanup } = makeManager()
    try {
      const outcome = await manager.start({
        ...spec('no-such'), executable: resolve(tmpdir(), 'one-desk-no-such-cli'), extraArgs: []
      })
      expect(outcome.status).toBe('failed')
      expect(outcome.errorMessage).toMatch(/ENOENT/)
    } finally { cleanup() }
  })

  it('작업 디렉토리가 사라졌으면 실행 파일이 아니라 그 경로를 실패 이유로 말한다', async () => {
    // Node는 cwd가 없어도 실행 파일 이름을 단 ENOENT를 낸다 — 멀쩡한 CLI를 탓하게 된다
    const { manager, cleanup } = makeManager()
    const missing = resolve(tmpdir(), 'one-desk-no-such-cwd')
    try {
      const outcome = await manager.start({ ...spec('no-cwd'), cwd: missing })
      expect(outcome.status).toBe('failed')
      expect(outcome.errorMessage).toBe(`작업 디렉토리가 없습니다: ${missing}. 설정의 repo 탭에서 경로를 고치세요.`)
    } finally { cleanup() }
  })

  it('실행 전에 흘린 error(preEvents)는 실패 이유가 되지 않는다', async () => {
    // 맥락 파일을 못 읽었다는 알림은 run을 실패시키지 않는 경고다 (core/execution.ts).
    // 이것이 실패 이유 자리를 차지하면 진짜 원인(stderr)이 가려진다.
    const { outcome } = await played(() => reported('failed', '진짜 원인'), {
      preEvents: [{ type: 'error', runId: 'r-judge', at: 0, message: '맥락 파일을 읽을 수 없어 빠졌습니다' }]
    })
    expect(outcome.errorMessage).toBe('진짜 원인')
  })
})

/**
 * 원본 줄 로그 `raw.jsonl` (`docs/sdlc/conversation-events/` spec FR-1~5, §7-A).
 *
 * 정규화 로그는 어댑터가 고른 것만 남아서 파서를 넓혀도 끝난 대화에 소급되지 않는다.
 * 원본 줄이 그 재료다 — **버리는 줄을 남기는 것이 이 파일의 존재 이유다.**
 */
describe('RunManager — 원본 줄 로그', () => {
  const SIGNATURE = `SIG-${'s'.repeat(4000)}`
  const init = { type: 'system', subtype: 'init', session_id: 's', model: 'claude-opus-5' }
  const thinking = {
    type: 'assistant', session_id: 's', uuid: 'u-1',
    message: { content: [{ type: 'thinking', thinking: '먼저 파일을 본다', signature: SIGNATURE }] }
  }
  /** 어댑터가 버리는 하위 타입 — 정규화 로그에는 없고 원본에는 있어야 한다 */
  const status = { type: 'system', subtype: 'status', status: 'compacting', session_id: 's' }
  const rateLimit = {
    type: 'rate_limit_event', session_id: 's',
    rate_limit_info: { status: 'allowed', resetsAt: 1790000000, unifiedWindows: { five_hour: { utilization: 0.03, resetsAt: 1790000000 } } }
  }
  const result = { type: 'result', subtype: 'success', is_error: false, result: '끝', session_id: 's' }
  const BROKEN = '이건 JSON이 아니다 {'

  const json = (line: unknown) => JSON.stringify(line)

  /** 파일을 줄로 돌려준다. 끝은 반드시 개행이다 */
  function readLines(path: string): string[] {
    const content = readFileSync(path, 'utf8')
    expect(content.endsWith('\n')).toBe(true)
    return content.slice(0, -1).split('\n')
  }

  it('stdout 줄을 파싱하기 전에 받은 그대로 순서대로 쓴다 — 깨진 줄과 어댑터가 버리는 줄도 (FR-1)', async () => {
    // CLI가 CRLF로 써도 원본 로그는 LF다 — 줄 분할기가 끝의 \r을 걷는다(stream.ts).
    // 원본 "그대로"는 분할기가 넘긴 줄 그대로라는 뜻이다.
    const stdout = [json(init), json(thinking), json(status), BROKEN, json(rateLimit), json(result)]
      .map((line) => `${line}\r\n`).join('')
    const t = withScript({ stdout, exitCode: 0 })
    try {
      const outcome = await t.run('claude-code')
      expect(outcome.status).toBe('succeeded')

      const rawPath = t.manager.rawLogPathFor('r-judge')
      // 경로는 정규화 로그의 옆자리다 — DB 컬럼 없이 유도된다(FR-2).
      expect(dirname(rawPath)).toBe(dirname(outcome.logPath))
      const raw = readFileSync(rawPath, 'utf8')
      expect(raw).not.toContain('\r')
      // rate_limit_event만 빠진다 (spec §7-A) — 개인 구독 정보다.
      expect(readLines(rawPath)).toEqual([json(init), json(thinking), json(status), BROKEN, json(result)])
      expect(raw).not.toContain('rate_limit')

      // 서명은 원본 줄째로만 남는다 — 정규화 로그에는 생각의 본문만 간다(E3).
      expect(raw).toContain(SIGNATURE)
      const stream = readFileSync(outcome.logPath, 'utf8')
      expect(stream).not.toContain('SIG-')
      expect(stream).toContain('먼저 파일을 본다')
      expect(stream).not.toContain('compacting')
    } finally { t.cleanup() }
  })

  it('rate_limit_event는 onPlanUsage로만 나간다 — 이벤트·정규화 로그·원본 로그 어디에도 없다 (plan-usage FR-1·FR-3)', async () => {
    const seen: PlanUsage[] = []
    const t = withScript(
      { lines: [init, rateLimit, result], exitCode: 0 },
      { onPlanUsage: (u) => seen.push(u) }
    )
    try {
      const before = Date.now()
      const outcome = await t.run('claude-code')
      expect(seen).toEqual([{
        fiveHour: { utilization: 0.03, resetsAt: 1790000000_000 }, sevenDay: null,
        limited: false, observedAt: expect.any(Number)
      }])
      expect(seen[0]!.observedAt).toBeGreaterThanOrEqual(before)
      expect(readFileSync(outcome.logPath, 'utf8')).not.toContain('rate_limit')
      expect(readFileSync(t.manager.rawLogPathFor('r-judge'), 'utf8')).not.toContain('rate_limit')
      expect(JSON.stringify(t.events)).not.toContain('utilization')
    } finally { t.cleanup() }
  })

  it('onPlanUsage가 던져도 run은 끝까지 돌고 오류는 onError로 간다', async () => {
    const errors: string[] = []
    const t = withScript(
      { lines: [init, rateLimit, result], exitCode: 0 },
      { onPlanUsage: () => { throw new Error('터짐') }, onError: (m) => errors.push(m) }
    )
    try {
      const outcome = await t.run('claude-code')
      expect(outcome.status).toBe('succeeded')
      expect(errors.some((m) => m.includes('요금제'))).toBe(true)
    } finally { t.cleanup() }
  })

  it('상한을 넘기면 표식 한 줄로 끝나고, 정규화 로그와 run은 그대로다 (FR-3)', async () => {
    const limit = Buffer.byteLength(json(init)) + Buffer.byteLength(json(thinking)) + 2
    const t = withScript({ lines: [init, thinking, status, result], exitCode: 0 }, { rawLogMaxBytes: limit })
    try {
      const outcome = await t.run('claude-code')
      expect(outcome.status).toBe('succeeded')
      expect(outcome.resultText).toBe('끝')

      const lines = readLines(t.manager.rawLogPathFor('r-judge'))
      expect(lines.slice(0, 2)).toEqual([json(init), json(thinking)])
      expect(lines).toHaveLength(3)
      expect(JSON.parse(lines[2]!)).toEqual({ oneDesk: 'raw-truncated', limitBytes: limit, at: expect.any(Number) })

      const stream = readFileSync(outcome.logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as RunEvent)
      expect(stream.at(-1)?.type).toBe('result')
    } finally { t.cleanup() }
  })

  it('원본 로그를 열지 못해도 run은 끝나고, 정규화 로그는 온전하다 (FR-4)', async () => {
    const errors: string[] = []
    const t = withScript({ lines: [init, thinking, result], exitCode: 0 }, { onError: (message) => errors.push(message) })
    try {
      // 원본 로그가 놓일 자리에 같은 이름의 디렉토리 — 열기가 비동기로 실패한다.
      mkdirSync(t.manager.rawLogPathFor('r-judge'), { recursive: true })

      const outcome = await t.run('claude-code')

      expect(outcome.status).toBe('succeeded')
      expect(errors.some((m) => m.includes('run 원본 로그를 쓸 수 없습니다'))).toBe(true)
      // 두 로그는 서로 독립이다 — 한쪽이 실패해도 다른 쪽은 끝까지 쓴다.
      expect(errors.some((m) => m.includes('run 로그를 쓸 수 없습니다'))).toBe(false)
      const stream = readFileSync(outcome.logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as RunEvent)
      expect(stream).toEqual(t.events)
      expect(stream.at(-1)?.type).toBe('result')
    } finally { t.cleanup() }
  })

  it('stderr와 실행 전 이벤트(preEvents)는 원본 로그에 쓰지 않는다 (FR-5)', async () => {
    const t = withScript({ lines: [result], stderr: 'stderr에-남은-글\n', exitCode: 0 })
    try {
      const outcome = await t.run('claude-code', {
        preEvents: [{ type: 'error', runId: 'r-judge', at: 0, message: '맥락 파일을 읽을 수 없어 빠졌습니다' }]
      })
      expect(readLines(t.manager.rawLogPathFor('r-judge'))).toEqual([json(result)])
      // preEvents는 프로세스 출력이 아니다 — 정규화 로그에만 간다.
      expect(readFileSync(outcome.logPath, 'utf8')).toContain('맥락 파일을 읽을 수 없어 빠졌습니다')
    } finally { t.cleanup() }
  })

  it('돌려준 순간 원본 로그는 닫혀 있다 — 정상 종료와 spawn 실패 둘 다', async () => {
    // writer가 하나 늘었으니 닫는 자리도 하나 는다. 닫지 않으면 run마다 파일 핸들이 하나씩
    // 새고, 기다리지 않으면 돌려받은 쪽이 아직 쓰는 중인 파일을 본다.
    const t = withScript({ lines: [init, thinking, status, result], exitCode: 0 })
    const { manager, cleanup } = makeManager()
    try {
      await t.run('claude-code')
      expect(closedRawLogs).toContain(t.manager.rawLogPathFor('r-judge'))

      // 오류 경로 — 프로세스가 뜨지도 못한 run도 같은 자리에서 닫는다.
      const failed = await manager.start({
        ...spec('no-such'), executable: resolve(tmpdir(), 'one-desk-no-such-cli'), extraArgs: []
      })
      expect(failed.status).toBe('failed')
      expect(closedRawLogs).toContain(manager.rawLogPathFor('r-no-such'))
    } finally {
      t.cleanup()
      cleanup()
    }
  })
})

/**
 * 병합 규칙 (`docs/sdlc/run-info/spec.md` §3-3). 필드마다 규칙이 다르다 —
 * 토큰·비용은 더하고, 모델과 컨텍스트 둘은 마지막 non-null이 이긴다.
 *
 * 순수 함수로 검증한다. 실제 spawn에 얹으면 Windows에서 가짜 CLI가 뜨지 않아
 * OS마다 다른 것을 보게 된다(CLAUDE.md).
 */
describe('mergeUsage', () => {
  const u = (known: Partial<RunUsage>): RunUsage => emptyUsage(known)

  it('토큰과 비용은 더한다 — opencode는 스텝마다 온다', () => {
    const merged = mergeUsage(
      u({ inputTokens: 100, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 1, reasoningTokens: 2, costUsd: 0.1 }),
      u({ inputTokens: 200, outputTokens: 20, cacheReadTokens: 7, cacheWriteTokens: 3, reasoningTokens: 4, costUsd: 0.2 })
    )
    expect(merged).toMatchObject({
      inputTokens: 300, outputTokens: 30, cacheReadTokens: 12,
      cacheWriteTokens: 4, reasoningTokens: 6
    })
    expect(merged!.costUsd).toBeCloseTo(0.3, 10)
  })

  it('claude처럼 한 번만 오면 그 값이 그대로 남는다', () => {
    // 하나를 더하면 그 하나가 된다 — 한 규칙이 두 CLI를 모두 맞춘다.
    const merged = mergeUsage(null, u({ inputTokens: 2, outputTokens: 4 }))
    expect(merged).toMatchObject({ inputTokens: 2, outputTokens: 4 })
  })

  it('모델과 컨텍스트는 마지막 non-null이 이긴다 — 합이 아니라 상태다', () => {
    const merged = mergeUsage(
      u({ model: 'claude-opus-5[1m]' }),
      u({ contextTokens: 502, contextWindow: 1000000 })
    )
    expect(merged).toMatchObject({
      model: 'claude-opus-5[1m]', contextTokens: 502, contextWindow: 1000000
    })
  })

  it('컨텍스트는 덮어쓴다 — 더하면 창을 넘는다', () => {
    const merged = mergeUsage(u({ contextTokens: 1000 }), u({ contextTokens: 1200 }))
    expect(merged!.contextTokens).toBe(1200)
  })

  it('null은 이미 아는 값을 덮지 않는다', () => {
    const merged = mergeUsage(
      u({ model: 'claude-opus-5', contextWindow: 200000, inputTokens: 5 }),
      u({ outputTokens: 3 })
    )
    expect(merged).toMatchObject({
      model: 'claude-opus-5', contextWindow: 200000, inputTokens: 5, outputTokens: 3
    })
  })

  it('아무것도 없으면 null이다 — 빈 껍데기를 만들지 않는다', () => {
    expect(mergeUsage(null, null)).toBeNull()
  })
})

describe('manager는 방언을 나르기만 한다 (opencode-v2 FR-3)', () => {
  it('StartSpec의 dialect가 서명과 세션을 띄우는 자리에 그대로 도착한다', async () => {
    // 이 한 줄이 빠지면 opencode 어댑터가 방언을 모른 채 프로세스를 띄운다 — 2.x에 1.x의 권한 통로를 쓰면 권한이 무시된다.
    const seen = { opened: [] as SessionSpec[], signed: [] as SignatureInput[] }
    const adapter = scriptedAdapter(() => ({ kind: 'reported', status: 'failed', exitCode: null, stderr: '' }), seen)
    const made = makeManager({ adapters: { 'claude-code': claudeCodeAdapter, opencode: adapter } })
    try {
      await made.manager.start({ ...spec('ok'), agentKind: 'opencode', dialect: 'v2', model: 'opencode/big-pickle', effort: 'high' })
      expect(seen.signed.map((s) => s.dialect)).toEqual(['v2'])
      expect(seen.opened.map((s) => s.dialect)).toEqual(['v2'])
      expect(seen.opened[0]).toMatchObject({ agentKind: 'opencode', permission: 'edit', conversationId: 'c-ok' })
    } finally { made.cleanup() }
  })
})

/**
 * opencode도 대화마다 프로세스 하나다 (`docs/sdlc/agent-sessions/` FR-2·8·14). 진짜 어댑터와 가짜 `opencode acp`로 본다 —
 * 실행 직전 확인(`debug config`)부터 세션까지 실제로 띄운다. 가짜는 `.mjs`라 런처(node)를 물린다(e2e 드라이버와 같다).
 */
describe('RunManager — opencode 세션', () => {
  const LAUNCHER = { ONE_DESK_AGENT_LAUNCHER: process.execPath }
  const turnOf = (runId: string, extra: Partial<ReturnType<typeof spec>> & { prompt?: string } = {}) => ({
    ...spec('oc'), runId, conversationId: 'c-oc', agentKind: 'opencode' as const, dialect: 'v1' as const,
    executable: FAKE_OPENCODE, extraArgs: undefined, ...extra
  })
  function keeping() {
    const made = makeManager({ sessionIdleMs: () => 60_000 })
    return { ...made, cleanup: () => { made.manager.cancelAll(); made.cleanup() } }
  }
  const pidIn = (text: string | null) => /pid:(\d+)/.exec(text ?? '')?.[1]

  it('두 턴이 한 프로세스에서 돌고, 세션 id와 그 턴의 비용이 남는다', async () => {
    const { manager, cleanup } = keeping()
    try {
      await withEnv({ ...LAUNCHER, ONE_DESK_FAKE_PID: '1' }, async () => {
        const first = await manager.start(turnOf('r-1'))
        expect(first).toMatchObject({ status: 'succeeded', externalSessionId: 'ses_fake000000000000000000000', exitCode: null, errorMessage: null })
        expect(first.resultText).toContain('가짜 OpenCode가 처리했습니다')
        expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })

        const second = await manager.start(turnOf('r-2'))
        expect(pidIn(second.resultText)).toBeDefined()
        expect(pidIn(second.resultText)).toBe(pidIn(first.resultText))
        // 가짜의 누적 비용은 0.02다 — 턴의 몫만 적는다
        expect(first.usage?.costUsd).toBeCloseTo(0.01)
        expect(second.usage?.costUsd).toBeCloseTo(0.01)
        expect(second.usage).toMatchObject({ inputTokens: 3815, outputTokens: 31, contextTokens: 3877, contextWindow: 200000 })
      })
    } finally { cleanup() }
  })

  it('취소는 도는 턴만 멈춘다 — 프로세스는 남아 다음 턴을 받는다', async () => {
    const { manager, events, cleanup } = keeping()
    try {
      await withEnv({ ...LAUNCHER, ONE_DESK_FAKE_PID: '1' }, async () => {
        const running = manager.start(turnOf('r-1', { prompt: '[오래] 돌아라' }))
        await vi.waitFor(() => expect(events.some((e) => e.runId === 'r-1' && e.type === 'tool_result')).toBe(true), { timeout: 15_000 })
        manager.cancel('r-1')
        const canceled = await running
        expect(canceled).toMatchObject({ status: 'canceled', errorMessage: null })
        expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })

        const next = await manager.start(turnOf('r-2', { prompt: '이어서' }))
        expect(next.status).toBe('succeeded')
        expect(next.resultText).toContain('이어서')
        expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })
      })
    } finally { cleanup() }
  }, 30_000)

  it('모델과 variant가 턴마다 프로세스에 닿는다 — 모델이 바뀌어도 다시 띄우지 않는다', async () => {
    const { manager, cleanup } = keeping()
    try {
      await withEnv({ ...LAUNCHER, ONE_DESK_FAKE_PID: '1' }, async () => {
        const first = await manager.start(turnOf('r-1', { model: 'opencode/big-pickle', effort: 'high' } as never))
        const second = await manager.start(turnOf('r-2', { model: 'opencode/beam-free' } as never))
        expect(first.status).toBe('succeeded')
        expect(second.status).toBe('succeeded')
        expect(pidIn(second.resultText)).toBe(pidIn(first.resultText))
        // 없는 variant는 그 턴만 실패한다 — 프로세스는 남는다
        const third = await manager.start(turnOf('r-3', { effort: 'ultra' } as never))
        expect(third).toMatchObject({ status: 'failed', errorMessage: '이 모델의 variant는 low · medium · high입니다 — ultra은(는) 없습니다.' })
        expect(manager.liveSessions()).toEqual({ busy: 0, idle: 1 })
      })
    } finally { cleanup() }
  })

  it('실행 직전 확인이 막으면 프로세스를 띄우지 않고 그 글로 실패한다 (FR-14)', async () => {
    // 가짜의 `debug config`는 받은 OPENCODE_PERMISSION을 그대로 돌려준다 — 방언이 2.x면 확인이 `debug agents`를 묻고,
    // 1.x 가짜는 그것을 모른다(배열이 아닌 답) → 확인이 막는다
    const { manager, cleanup } = keeping()
    try {
      await withEnv(LAUNCHER, async () => {
        // 띄우지 못한 턴은 시작이 그 글로 거부된다 — 실행 서비스가 그 글을 실패 이유로 적는다
        await expect(manager.start(turnOf('r-1', { dialect: 'v2' } as never)))
          .rejects.toThrow('OpenCode의 권한을 확인하지 못했습니다')
        expect(manager.liveSessions()).toEqual({ busy: 0, idle: 0 })
      })
    } finally { cleanup() }
  })
})
