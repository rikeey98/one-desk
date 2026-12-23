import { describe, it, expect } from 'vitest'
import { createSessionPool, RETIRE_WAIT_MS } from './pool'
import type { AgentSession } from './types'

/** 가짜 세션 — 무엇으로 내렸는지 적고, `exit()`로 프로세스가 끝난 것을 흉내낸다 */
function fakeSession(opts: { exitOnDispose?: boolean } = {}) {
  const listeners: Array<() => void> = []
  let exited = false
  const session = {
    pid: 1,
    disposed: [] as string[],
    runTurn: async () => ({ kind: 'reported' as const, status: null, exitCode: null, stderr: '' }),
    interrupt: () => {},
    dispose(how: 'graceful' | 'kill' | 'kill-sync') {
      session.disposed.push(how)
      if (opts.exitOnDispose !== false) session.exit()
    },
    onExit(cb: () => void) {
      if (exited) cb()
      else listeners.push(cb)
    },
    exit() {
      if (exited) return
      exited = true
      for (const cb of listeners) cb()
    }
  }
  return session satisfies AgentSession & { disposed: string[]; exit(): void }
}

/** 손으로 돌리는 시계 */
function fakeClock() {
  let time = 0
  let nextId = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => time,
    setTimer: (fn: () => void, ms: number) => { const id = nextId++; timers.set(id, { at: time + ms, fn }); return id },
    clearTimer: (handle: unknown) => { timers.delete(handle as number) },
    advance(ms: number) {
      time += ms
      for (const [id, t] of [...timers]) {
        if (t.at <= time) { timers.delete(id); t.fn() }
      }
    }
  }
}

function makePool(extra: { idleMs?: number; maxIdle?: number } = {}) {
  const clock = fakeClock()
  const errors: string[] = []
  let idleMs = extra.idleMs ?? 600_000
  const pool = createSessionPool<{ cwd: string }>({
    idleMs: () => idleMs,
    maxIdle: extra.maxIdle ?? 4,
    onError: (message) => { errors.push(message) },
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now
  })
  return { pool, clock, errors, setIdleMs: (ms: number) => { idleMs = ms } }
}

const META = { cwd: '/repo' }
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('세션 풀 — 얻기', () => {
  it('없으면 띄우고, 그 대화는 도는 중이다', async () => {
    const { pool } = makePool()
    const session = fakeSession()
    const lease = await pool.acquire('c1', 'sig', META, async () => session)
    expect(lease.session).toBe(session)
    expect(lease.reused).toBe(false)
    expect(pool.count()).toEqual({ busy: 1, idle: 0 })
  })

  it('턴이 끝나면 놀고, 같은 서명의 다음 턴은 그 프로세스를 다시 쓴다', async () => {
    const { pool } = makePool()
    const session = fakeSession()
    let opened = 0
    const open = async () => { opened++; return session }
    const first = await pool.acquire('c1', 'sig', META, open)
    first.release()
    expect(pool.count()).toEqual({ busy: 0, idle: 1 })

    const second = await pool.acquire('c1', 'sig', META, open)
    expect(second.session).toBe(session)
    expect(second.reused).toBe(true)
    expect(opened).toBe(1)
    expect(session.disposed).toEqual([])
  })

  it('서명이 다르면 내린 뒤에 새로 띄운다 — 앞 프로세스가 끝나기 전에는 띄우지 않는다', async () => {
    const { pool } = makePool()
    const old = fakeSession({ exitOnDispose: false })
    const next = fakeSession()
    ;(await pool.acquire('c1', 'sig-a', META, async () => old)).release()

    let opened = false
    const pending = pool.acquire('c1', 'sig-b', META, async () => { opened = true; return next })
    await tick()
    expect(old.disposed).toEqual(['graceful'])
    expect(opened).toBe(false)

    old.exit()
    const lease = await pending
    expect(opened).toBe(true)
    expect(lease.session).toBe(next)
    expect(lease.reused).toBe(false)
  })

  it('도는 중인 대화의 얻기는 거부한다', async () => {
    const { pool } = makePool()
    await pool.acquire('c1', 'sig', META, async () => fakeSession())
    await expect(pool.acquire('c1', 'sig', META, async () => fakeSession())).rejects.toThrow('이미 턴이 도는 대화입니다')
  })

  it('띄우는 중인 대화의 얻기도 거부한다', async () => {
    const { pool } = makePool()
    let finish!: (s: AgentSession) => void
    const opening = pool.acquire('c1', 'sig', META, () => new Promise<AgentSession>((resolve) => { finish = resolve }))
    await tick()
    await expect(pool.acquire('c1', 'sig', META, async () => fakeSession())).rejects.toThrow('이미 턴이 도는 대화입니다')
    finish(fakeSession())
    await opening
  })

  it('띄우다 던지면 항목이 남지 않는다 — 다음 얻기가 새로 띄운다', async () => {
    const { pool } = makePool()
    await expect(pool.acquire('c1', 'sig', META, async () => { throw new Error('못 띄움') })).rejects.toThrow('못 띄움')
    expect(pool.count()).toEqual({ busy: 0, idle: 0 })
    const lease = await pool.acquire('c1', 'sig', META, async () => fakeSession())
    expect(lease.reused).toBe(false)
  })

  it('다른 대화는 서로의 프로세스를 쓰지 않는다', async () => {
    const { pool } = makePool()
    const a = fakeSession()
    const b = fakeSession()
    ;(await pool.acquire('c1', 'sig', META, async () => a)).release()
    const lease = await pool.acquire('c2', 'sig', META, async () => b)
    expect(lease.session).toBe(b)
    expect(pool.count()).toEqual({ busy: 1, idle: 1 })
  })
})

describe('세션 풀 — 내리기', () => {
  it('유지 시간이 지나면 내린다', async () => {
    const { pool, clock } = makePool({ idleMs: 1000 })
    const session = fakeSession()
    ;(await pool.acquire('c1', 'sig', META, async () => session)).release()
    clock.advance(999)
    expect(session.disposed).toEqual([])
    clock.advance(1)
    expect(session.disposed).toEqual(['graceful'])
    expect(pool.count()).toEqual({ busy: 0, idle: 0 })
  })

  it('다시 쓰기 시작하면 유지 시간의 타이머가 꺼진다 — 도는 프로세스를 내리지 않는다', async () => {
    const { pool, clock } = makePool({ idleMs: 1000 })
    const session = fakeSession()
    const open = async () => session
    ;(await pool.acquire('c1', 'sig', META, open)).release()
    clock.advance(500)
    await pool.acquire('c1', 'sig', META, open)
    clock.advance(5000)
    expect(session.disposed).toEqual([])
    expect(pool.count()).toEqual({ busy: 1, idle: 0 })
  })

  it('다시 놀기 시작하면 유지 시간을 처음부터 센다 — 앞의 타이머가 남아 일찍 내리지 않는다', async () => {
    const { pool, clock } = makePool({ idleMs: 1000 })
    const session = fakeSession()
    const open = async () => session
    ;(await pool.acquire('c1', 'sig', META, open)).release()
    clock.advance(500)
    const lease = await pool.acquire('c1', 'sig', META, open)
    clock.advance(100)
    lease.release()
    // 처음 놀기 시작한 때로부터 1000ms — 앞의 타이머가 살아 있으면 여기서 내린다
    clock.advance(400)
    expect(session.disposed).toEqual([])
    clock.advance(600)
    expect(session.disposed).toEqual(['graceful'])
  })

  it('유지 시간이 0이면 턴이 끝나는 대로 내린다', async () => {
    const { pool } = makePool({ idleMs: 0 })
    const session = fakeSession()
    ;(await pool.acquire('c1', 'sig', META, async () => session)).release()
    expect(session.disposed).toEqual(['graceful'])
    expect(pool.count()).toEqual({ busy: 0, idle: 0 })
  })

  it('유지 시간은 놀기 시작할 때 읽는다 — 설정을 바꾸면 다음 턴부터 따른다', async () => {
    const { pool, setIdleMs } = makePool({ idleMs: 1000 })
    const session = fakeSession()
    const lease = await pool.acquire('c1', 'sig', META, async () => session)
    setIdleMs(0)
    lease.release()
    expect(session.disposed).toEqual(['graceful'])
  })

  it('노는 것이 상한을 넘으면 가장 오래 논 것부터 내린다', async () => {
    const { pool, clock } = makePool({ maxIdle: 2 })
    const sessions = [fakeSession(), fakeSession(), fakeSession()]
    for (const [i, session] of sessions.entries()) {
      ;(await pool.acquire(`c${i}`, 'sig', META, async () => session)).release()
      clock.advance(10)
    }
    expect(sessions.map((s) => s.disposed)).toEqual([['graceful'], [], []])
    expect(pool.count()).toEqual({ busy: 0, idle: 2 })
  })

  it('도는 것은 상한에 세지 않는다', async () => {
    const { pool } = makePool({ maxIdle: 1 })
    const busy = fakeSession()
    const idle = fakeSession()
    await pool.acquire('c1', 'sig', META, async () => busy)
    ;(await pool.acquire('c2', 'sig', META, async () => idle)).release()
    expect(busy.disposed).toEqual([])
    expect(idle.disposed).toEqual([])
  })

  it('노는 중에 프로세스가 스스로 죽으면 풀에서 빠지고, 다음 턴은 새로 띄운다', async () => {
    const { pool } = makePool()
    const dead = fakeSession()
    ;(await pool.acquire('c1', 'sig', META, async () => dead)).release()
    dead.exit()
    expect(pool.count()).toEqual({ busy: 0, idle: 0 })
    const fresh = fakeSession()
    const lease = await pool.acquire('c1', 'sig', META, async () => fresh)
    expect(lease.session).toBe(fresh)
    expect(lease.reused).toBe(false)
    expect(dead.disposed).toEqual([])
  })

  it('버리면 풀에서 빠지고 프로세스를 끝낸다 — 그 뒤의 돌려주기는 아무것도 하지 않는다', async () => {
    const { pool } = makePool()
    const session = fakeSession()
    const lease = await pool.acquire('c1', 'sig', META, async () => session)
    lease.discard()
    lease.release()
    expect(session.disposed).toEqual(['kill'])
    expect(pool.count()).toEqual({ busy: 0, idle: 0 })
  })

  it('대화를 내리면 — 놀고 있으면 지금, 돌고 있으면 그 턴이 끝날 때', async () => {
    const { pool } = makePool()
    const idle = fakeSession()
    const busy = fakeSession()
    ;(await pool.acquire('c1', 'sig', META, async () => idle)).release()
    const lease = await pool.acquire('c2', 'sig', META, async () => busy)

    pool.retire('c1')
    pool.retire('c2')
    expect(idle.disposed).toEqual(['graceful'])
    expect(busy.disposed).toEqual([])

    lease.release()
    expect(busy.disposed).toEqual(['graceful'])
    expect(pool.count()).toEqual({ busy: 0, idle: 0 })
  })

  it('꼬리표로 골라 내린다', async () => {
    const { pool } = makePool()
    const a = fakeSession()
    const b = fakeSession()
    ;(await pool.acquire('c1', 'sig', { cwd: '/a' }, async () => a)).release()
    ;(await pool.acquire('c2', 'sig', { cwd: '/b' }, async () => b)).release()
    pool.retireWhere((info) => info.meta.cwd === '/a')
    expect(a.disposed).toEqual(['graceful'])
    expect(b.disposed).toEqual([])
  })

  it('내린 프로세스가 끝나지 않으면 상한 뒤에 강제로 끝내고 다음 턴을 막지 않는다', async () => {
    const { pool, clock, errors } = makePool()
    const stuck = fakeSession({ exitOnDispose: false })
    ;(await pool.acquire('c1', 'sig-a', META, async () => stuck)).release()

    let opened = false
    const pending = pool.acquire('c1', 'sig-b', META, async () => { opened = true; return fakeSession() })
    await tick()
    expect(opened).toBe(false)

    clock.advance(RETIRE_WAIT_MS)
    await pending
    expect(opened).toBe(true)
    expect(stuck.disposed).toEqual(['graceful', 'kill'])
    expect(errors).toHaveLength(1)
  })
})

describe('세션 풀 — 내리고 기다리기 (delegated-issues FR-20)', () => {
  it('놀던 프로세스를 내리고, 그것이 끝난 뒤에야 풀린다', async () => {
    const { pool } = makePool()
    const slow = fakeSession({ exitOnDispose: false })
    ;(await pool.acquire('c1', 'sig', META, async () => slow)).release()

    let done = false
    const waiting = pool.retireAndWait('c1').then(() => { done = true })
    await tick()
    expect(slow.disposed).toEqual(['graceful'])
    // 아직 살아 있다 — 풀리면 부르는 쪽이 그 폴더를 지운다
    expect(done).toBe(false)

    slow.exit()
    await waiting
    expect(done).toBe(true)
    expect(pool.count()).toEqual({ busy: 0, idle: 0 })
  })

  it('끝나지 않으면 상한 뒤에 강제로 끝내고 풀린다', async () => {
    const { pool, clock, errors } = makePool()
    const stuck = fakeSession({ exitOnDispose: false })
    ;(await pool.acquire('c1', 'sig', META, async () => stuck)).release()

    let done = false
    const waiting = pool.retireAndWait('c1').then(() => { done = true })
    await tick()
    expect(done).toBe(false)

    clock.advance(RETIRE_WAIT_MS)
    await waiting
    expect(stuck.disposed).toEqual(['graceful', 'kill'])
    expect(errors).toHaveLength(1)
  })

  it('프로세스가 없는 대화는 곧바로 풀린다', async () => {
    const { pool } = makePool()
    await expect(pool.retireAndWait('없는-대화')).resolves.toBeUndefined()
  })

  it('도는 턴이 있으면 던지고 프로세스를 건드리지 않는다 — "턴이 끝날 때"로 미루지 않는다', async () => {
    const { pool } = makePool()
    const busy = fakeSession()
    const lease = await pool.acquire('c1', 'sig', META, async () => busy)

    await expect(pool.retireAndWait('c1')).rejects.toThrow('아직 턴이 도는 대화입니다')
    expect(busy.disposed).toEqual([])

    // 미뤄 둔 것이 없다 — 턴이 끝나도 그 프로세스는 놀며 남는다
    lease.release()
    expect(busy.disposed).toEqual([])
    expect(pool.count()).toEqual({ busy: 0, idle: 1 })
  })

  it('띄우는 중인 대화도 던진다', async () => {
    const { pool } = makePool()
    let open!: (s: AgentSession) => void
    const acquiring = pool.acquire('c1', 'sig', META, () => new Promise<AgentSession>((resolve) => { open = resolve }))
    await tick()

    await expect(pool.retireAndWait('c1')).rejects.toThrow('아직 턴이 도는 대화입니다')

    open(fakeSession())
    ;(await acquiring).release()
  })

  it('이미 내리는 중이면 그것이 끝나기를 기다린다', async () => {
    const { pool } = makePool()
    const slow = fakeSession({ exitOnDispose: false })
    ;(await pool.acquire('c1', 'sig', META, async () => slow)).release()
    pool.retire('c1')

    let done = false
    const waiting = pool.retireAndWait('c1').then(() => { done = true })
    await tick()
    expect(done).toBe(false)
    // 두 번 내리지 않는다
    expect(slow.disposed).toEqual(['graceful'])

    slow.exit()
    await waiting
    expect(done).toBe(true)
  })
})

describe('세션 풀 — 전부 내리기 (앱 종료)', () => {
  it('도는 것과 노는 것을 전부 그 방식으로 끝낸다', async () => {
    const { pool } = makePool()
    const idle = fakeSession()
    const busy = fakeSession()
    ;(await pool.acquire('c1', 'sig', META, async () => idle)).release()
    const lease = await pool.acquire('c2', 'sig', META, async () => busy)

    pool.disposeAll('kill-sync')
    expect(idle.disposed).toEqual(['kill-sync'])
    expect(busy.disposed).toEqual(['kill-sync'])

    // 도는 턴은 죽은 프로세스를 보고 스스로 빠진다
    lease.discard()
    expect(busy.disposed).toEqual(['kill-sync'])
    expect(pool.count()).toEqual({ busy: 0, idle: 0 })
  })

  it('띄우는 중이던 것은 뜨는 대로 끝내고 그 얻기는 실패한다', async () => {
    const { pool } = makePool()
    const late = fakeSession()
    let finish!: (s: AgentSession) => void
    const opening = pool.acquire('c1', 'sig', META, () => new Promise<AgentSession>((resolve) => { finish = resolve }))
    await tick()
    pool.disposeAll('kill-sync')
    finish(late)
    await expect(opening).rejects.toThrow('앱이 종료')
    expect(late.disposed).toEqual(['kill-sync'])
    expect(pool.count()).toEqual({ busy: 0, idle: 0 })
  })

  it('전부 내린 뒤에는 유지 시간의 타이머가 남지 않는다', async () => {
    const { pool, clock } = makePool({ idleMs: 1000 })
    const session = fakeSession()
    ;(await pool.acquire('c1', 'sig', META, async () => session)).release()
    pool.disposeAll('kill-sync')
    clock.advance(5000)
    expect(session.disposed).toEqual(['kill-sync'])
  })
})
