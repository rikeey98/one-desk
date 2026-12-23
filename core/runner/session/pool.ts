import type { ErrorSink } from '../../errors'
import type { AgentSession } from './types'

/** 내린 프로세스가 끝나기를 기다리는 상한. 넘으면 강제로 끝내고 더 기다리지 않는다 */
export const RETIRE_WAIT_MS = 15_000

/** 노는 프로세스를 두는 기본 시간 — 10분 (spec FR-9의 1) */
export const DEFAULT_IDLE_MS = 10 * 60_000

/** 노는 프로세스의 기본 상한 (spec FR-9의 2) */
export const DEFAULT_MAX_IDLE = 4

export interface SessionPoolOptions {
  /**
   * 노는 프로세스를 얼마나 둘 것인가(ms). **그때그때 읽는다** — 설정을 바꾸면 다음에 놀기 시작하는 프로세스부터 따른다.
   * 0이면 턴이 끝나는 대로 내린다 (spec FR-27).
   */
  idleMs: () => number
  /** 노는 프로세스의 상한. 넘으면 가장 오래 논 것부터 내린다 */
  maxIdle: number
  onError: ErrorSink
  /** 테스트가 시계를 쥔다. 기본은 `setTimeout`(unref) */
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  now?: () => number
}

/** 풀에서 빌린 세션. 턴이 끝나면 둘 중 하나를 **꼭 한 번** 부른다 */
export interface Lease {
  session: AgentSession
  /** 떠 있던 프로세스를 다시 쓰는가 */
  reused: boolean
  /** 턴이 끝났고 프로세스는 살아 있다 — 놀게 둔다 */
  release(): void
  /** 프로세스가 죽었거나 죽여야 한다 — 풀에서 뺀다. 살아 있으면 `how`로 끝낸다 */
  discard(how?: 'graceful' | 'kill'): void
}

export interface PoolEntryInfo<M> {
  conversationId: string
  signature: string
  meta: M
}

type State = 'opening' | 'busy' | 'idle'

interface Entry<M> extends PoolEntryInfo<M> {
  state: State
  session: AgentSession | null
  idleSince: number
  timer: unknown
  /** 도는 중에 내리라는 말을 들었다 — 턴이 끝나면 놀리지 않고 내린다 */
  retireOnRelease: boolean
  /** 띄우는 중에 전부 내리라는 말을 들었다(앱 종료) — 뜨는 대로 그 방식으로 끝낸다 */
  disposeOnOpen: 'graceful' | 'kill' | 'kill-sync' | null
  /** 프로세스가 이미 끝났다 — 다시 끝내지 않는다(그 pid는 이제 남의 것일 수 있다) */
  exited: boolean
}

/**
 * 세션 풀 — 대화마다 프로세스 하나 (`docs/sdlc/agent-sessions/` spec §2-3).
 *
 * **프로세스를 모른다.** 띄우는 함수(`open`)를 받고 `AgentSession`의 네 메서드만 부른다 — 상태 전이만 여기 있어 가짜 세션과
 * 가짜 시계로 전부 고정한다(`pool.test`).
 *
 * `M`은 내릴 대상을 고르는 데 쓰는 꼬리표다(cwd 등 — `retireWhere`).
 */
export function createSessionPool<M>(opts: SessionPoolOptions) {
  const setTimer = opts.setTimer ?? ((fn, ms) => {
    const t = setTimeout(fn, ms)
    t.unref()
    return t
  })
  const clearTimer = opts.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout))
  const now = opts.now ?? Date.now

  const entries = new Map<string, Entry<M>>()
  /** 내리는 중인 프로세스 — 같은 대화의 다음 프로세스는 이것이 끝난 뒤에 뜬다(`--resume`은 앞 프로세스가 끝나야 한다) */
  const retiring = new Map<string, Promise<void>>()

  function safeDispose(session: AgentSession, how: 'graceful' | 'kill' | 'kill-sync'): void {
    try {
      session.dispose(how)
    } catch (err) {
      opts.onError('[session-pool] 세션 프로세스를 내리지 못했습니다', err)
    }
  }

  /** 풀에서 빼고 내린다. 끝날 때까지를 `retiring`에 적어 둔다 */
  function retireEntry(entry: Entry<M>, how: 'graceful' | 'kill'): void {
    if (entries.get(entry.conversationId) === entry) entries.delete(entry.conversationId)
    if (entry.timer !== null) { clearTimer(entry.timer); entry.timer = null }
    const session = entry.session
    if (!session || entry.exited) return
    const exited = new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimer(cap)
        resolve()
      }
      // 끝나지 않는 프로세스가 다음 턴을 영영 막지 않게 한다 — 강제로 끝내고 더 기다리지 않는다
      const cap = setTimer(() => {
        opts.onError(`[session-pool] 내린 프로세스가 ${RETIRE_WAIT_MS}ms 안에 끝나지 않아 강제로 끝냅니다 (대화 ${entry.conversationId})`, null)
        safeDispose(session, 'kill')
        finish()
      }, RETIRE_WAIT_MS)
      session.onExit(finish)
    })
    const chained = (retiring.get(entry.conversationId) ?? Promise.resolve()).then(() => exited)
    retiring.set(entry.conversationId, chained)
    void chained.then(() => {
      if (retiring.get(entry.conversationId) === chained) retiring.delete(entry.conversationId)
    })
    safeDispose(session, how)
  }

  /** 노는 것이 상한을 넘으면 가장 오래 논 것부터 내린다 */
  function enforceMaxIdle(): void {
    const idle = [...entries.values()].filter((e) => e.state === 'idle').sort((a, b) => a.idleSince - b.idleSince)
    for (const entry of idle.slice(0, Math.max(0, idle.length - opts.maxIdle))) retireEntry(entry, 'graceful')
  }

  function leaseOf(entry: Entry<M>, session: AgentSession, reused: boolean): Lease {
    let settled = false
    return {
      session,
      reused,
      release() {
        if (settled) return
        settled = true
        // 그 사이 풀에서 빠졌으면(전부 내리기) 할 일이 없다
        if (entries.get(entry.conversationId) !== entry) return
        // 턴은 끝났는데 프로세스도 끝나 있다(턴마다 끝나는 세션) — 놀릴 것이 없다. 다음 턴이 죽은 프로세스를 받으면 안 된다
        if (entry.exited) { entries.delete(entry.conversationId); return }
        const idleMs = opts.idleMs()
        if (entry.retireOnRelease || idleMs <= 0) {
          retireEntry(entry, 'graceful')
          return
        }
        entry.state = 'idle'
        entry.idleSince = now()
        entry.timer = setTimer(() => {
          entry.timer = null
          if (entries.get(entry.conversationId) === entry && entry.state === 'idle') retireEntry(entry, 'graceful')
        }, idleMs)
        enforceMaxIdle()
      },
      discard(how = 'kill') {
        if (settled) return
        settled = true
        if (entries.get(entry.conversationId) === entry) retireEntry(entry, how)
      }
    }
  }

  /**
   * 그 대화의 세션을 빌린다. 서명이 같은 노는 프로세스가 있으면 그것, 서명이 다르면 내린 **뒤에** 새로, 없으면 새로.
   *
   * **도는 중인 대화는 거부한다(던진다).** 같은 대화의 두 턴을 겹치지 않는 것은 대기열의 `groupKey`가 맡지만, 막는 자리가
   * 하나면 그것이 깨졌을 때 한 프로세스에 두 턴이 들어간다.
   */
  async function acquire(conversationId: string, signature: string, meta: M, open: () => Promise<AgentSession>): Promise<Lease> {
    const existing = entries.get(conversationId)
    if (existing) {
      if (existing.state !== 'idle') throw new Error(`이미 턴이 도는 대화입니다: ${conversationId}`)
      if (existing.signature === signature && existing.session) {
        if (existing.timer !== null) { clearTimer(existing.timer); existing.timer = null }
        existing.state = 'busy'
        return leaseOf(existing, existing.session, true)
      }
      retireEntry(existing, 'graceful')
    }

    const entry: Entry<M> = {
      conversationId, signature, meta, state: 'opening', session: null, idleSince: 0, timer: null,
      retireOnRelease: false, disposeOnOpen: null, exited: false
    }
    // 기다리기 전에 자리를 잡는다 — 그 사이 온 같은 대화의 acquire가 거부되게
    entries.set(conversationId, entry)
    try {
      // 내리는 중인 앞 프로세스가 끝난 뒤에 띄운다
      await retiring.get(conversationId)
      const session = await open()
      entry.session = session
      if (entry.disposeOnOpen !== null) {
        safeDispose(session, entry.disposeOnOpen)
        throw new Error('세션 프로세스를 띄우는 중에 앱이 종료됐습니다')
      }
      entry.state = 'busy'
      session.onExit(() => {
        entry.exited = true
        // 노는 중에 스스로 죽었다 — 풀에서 뺀다 (spec FR-11). 도는 중의 죽음은 턴의 결과가 말한다
        if (entries.get(conversationId) !== entry || entry.state !== 'idle') return
        entries.delete(conversationId)
        if (entry.timer !== null) { clearTimer(entry.timer); entry.timer = null }
      })
      return leaseOf(entry, session, false)
    } catch (err) {
      if (entries.get(conversationId) === entry) entries.delete(conversationId)
      throw err
    }
  }

  function retireOne(entry: Entry<M>): void {
    if (entry.state === 'idle') retireEntry(entry, 'graceful')
    else entry.retireOnRelease = true
  }

  /** 그 대화의 프로세스를 내린다 — 놀고 있으면 지금, 돌고 있으면 그 턴이 끝날 때 */
  function retire(conversationId: string): void {
    const entry = entries.get(conversationId)
    if (entry) retireOne(entry)
  }

  /**
   * 그 대화의 프로세스를 내리고 **끝난 뒤에** 풀린다 (`docs/sdlc/delegated-issues/` spec FR-20). 맡긴 이슈의 worktree를 치우기 전에
   * 부른다 — Windows에서는 프로세스가 폴더를 쥔 채 지우면 실패하면서도 내용이 사라진다. 정리해서 내리고, `RETIRE_WAIT_MS` 안에 안
   * 끝나면 강제로 끝낸 뒤 풀린다(`retireEntry`의 상한). 프로세스가 없으면 곧바로, 이미 내리는 중이면 그것을 기다린다.
   *
   * **도는 턴이나 띄우는 중인 프로세스가 있으면 던진다** — `retire`처럼 "턴이 끝날 때"로 미루면 부르는 쪽이 끝난 줄 알고 폴더를
   * 지운다. 부르는 쪽이 먼저 턴을 멈춰야 한다.
   */
  async function retireAndWait(conversationId: string): Promise<void> {
    const entry = entries.get(conversationId)
    if (entry) {
      if (entry.state !== 'idle') throw new Error(`아직 턴이 도는 대화입니다: ${conversationId}`)
      retireEntry(entry, 'graceful')
    }
    await retiring.get(conversationId)
  }

  /** 조건에 맞는 프로세스를 내린다 — workspace·repo를 지웠거나 경로·실행 환경을 바꿨을 때 */
  function retireWhere(pred: (info: PoolEntryInfo<M>) => boolean): void {
    for (const entry of [...entries.values()]) {
      if (pred({ conversationId: entry.conversationId, signature: entry.signature, meta: entry.meta })) retireOne(entry)
    }
  }

  /**
   * 전부 내린다. **앱 종료 경로는 `kill-sync`다** — 도는 것과 노는 것 전부, 돌아오기 전에 끝나 있어야 한다 (spec FR-10).
   * 도는 턴의 항목은 남긴다 — 그 턴이 죽은 프로세스를 보고 스스로 빠진다.
   */
  function disposeAll(how: 'graceful' | 'kill' | 'kill-sync'): void {
    for (const entry of [...entries.values()]) {
      if (entry.timer !== null) { clearTimer(entry.timer); entry.timer = null }
      if (entry.state === 'opening') { entry.disposeOnOpen = how; continue }
      if (entry.session && !entry.exited) safeDispose(entry.session, how)
      if (entry.state === 'idle') entries.delete(entry.conversationId)
    }
  }

  function count(): { busy: number; idle: number } {
    let busy = 0
    let idle = 0
    for (const entry of entries.values()) {
      if (entry.state === 'idle') idle++
      else busy++
    }
    return { busy, idle }
  }

  return { acquire, retire, retireAndWait, retireWhere, disposeAll, count }
}

export type SessionPool<M> = ReturnType<typeof createSessionPool<M>>
