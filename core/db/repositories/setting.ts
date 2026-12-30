import { eq } from 'drizzle-orm'
import type { Database } from '../open'
import { appSetting } from '../schema'
import {
  DEFAULT_SUMMARY_MODEL, SESSION_IDLE_MAX_MINUTES, SUMMARY_AGENTS,
  type AgentKind, type AgentPaths, type DelegationModel, type HomeModelSetting, type SummaryAgent, type SummarySettings
} from '@shared/models'

/** 동시 실행 상한을 담는 키 */
export const CONCURRENCY_LIMIT_KEY = 'run.concurrencyLimit'

/** 설계 §6이 정한 기본 상한 */
export const DEFAULT_CONCURRENCY_LIMIT = 3

/** 맡긴 이슈를 돌리는 모델 — 셋을 한 번에 읽고 쓴다 (`docs/sdlc/delegated-issues/` spec FR-32) */
export const DELEGATION_AGENT_KEY = 'delegation.agent'
export const DELEGATION_MODEL_KEY = 'delegation.model'
export const DELEGATION_EFFORT_KEY = 'delegation.effort'
interface ModelKeys { agent: string; model: string; effort: string }
const DELEGATION_KEYS: ModelKeys = { agent: DELEGATION_AGENT_KEY, model: DELEGATION_MODEL_KEY, effort: DELEGATION_EFFORT_KEY }
const HOME_KEYS: ModelKeys = { agent: 'home.agent', model: 'home.model', effort: 'home.effort' }

const AGENT_KINDS: readonly AgentKind[] = ['claude-code', 'opencode']

/** 1 이상의 정수만 상한으로 받는다. */
function isValidLimit(n: number): boolean {
  return Number.isInteger(n) && n >= 1
}

/** claude용 글로벌 asset 경로를 담는 키 */
export const GLOBAL_ROOTS_CLAUDE_KEY = 'assets.globalRoots.claude'
/** opencode용 글로벌 asset 경로를 담는 키 */
export const GLOBAL_ROOTS_OPENCODE_KEY = 'assets.globalRoots.opencode'

/** claude CLI 기본 경로를 담는 키 (agent-path-default FR-2) */
export const AGENT_PATH_CLAUDE_KEY = 'agents.path.claude'
/** opencode CLI 기본 경로를 담는 키 */
export const AGENT_PATH_OPENCODE_KEY = 'agents.path.opencode'
/** WSL 안의 claude 경로(Linux 경로) — WSL repo의 실행 파일 해석이 본다 (docs/sdlc/wsl-support/ FR-12). 비면 WSL의 PATH */
export const AGENT_PATH_CLAUDE_WSL_KEY = 'agents.path.claude.wsl'
/** WSL 안의 글로벌 skill 경로 — Linux 경로 여러 줄, `~`는 그 distro의 홈 (docs/sdlc/wsl-support/ FR-27) */
export const GLOBAL_ROOTS_CLAUDE_WSL_KEY = 'assets.globalRoots.claude.wsl'
export const DEFAULT_WSL_GLOBAL_ROOTS = ['~/.claude/skills']

/** 코드 칸 터미널의 셸 경로를 담는 키 (docs/sdlc/code-editor/terminal-spec.md FR-11) */
export const TERMINAL_SHELL_KEY = 'terminal.shell'

/**
 * 노는 agent 프로세스를 얼마나 두나 — 분 (docs/sdlc/agent-sessions/ FR-27). **0이면 턴이 끝나는 대로 내린다.**
 * 상한을 두는 것은 Windows에서 떠 있는 프로세스가 작업 디렉토리를 붙잡기 때문이다 — 그동안 그 폴더를 옮기거나 지울 수 없다.
 */
export const SESSION_IDLE_MINUTES_KEY = 'agents.session.idleMinutes'
export const DEFAULT_SESSION_IDLE_MINUTES = 10

/** 인박스의 AI 요약을 쓰는 Claude 모델 (docs/sdlc/inbox-summary/ FR-12) */
export const SUMMARY_MODEL_KEY = 'summary.model.claude'
/** 요약을 누가 쓰나와 OpenCode로 고른 동안의 모델 (docs/sdlc/inbox-summary/ FR-17·18) */
export const SUMMARY_AGENT_KEY = 'summary.agent'
export const SUMMARY_MODEL_OPENCODE_KEY = 'summary.model.opencode'

export function isValidIdleMinutes(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= SESSION_IDLE_MAX_MINUTES
}

/** agent 종류별 글로벌 asset 경로 */
export interface GlobalRoots {
  claude: string[]
  opencode: string[]
}

/**
 * 앱 설정 저장소.
 *
 * `homeDir`를 인자로 받는 이유: 글로벌 경로의 기본값이 홈 기준인데 **`core/`가 홈을
 * 스스로 알면 테스트가 개발자의 실제 홈을 훑게 되어** 사람마다 결과가 달라진다.
 * 선택 인자로 두지 않는다 — 빠뜨리면 글로벌 경로가 조용히 비고, 그것이 정확히
 * 이번에 고치려던 증상이다.
 */
export function createSettingRepository(db: Database, homeDir: string) {
  function defaults(): GlobalRoots {
    return {
      claude: [`${homeDir}/.claude/skills`, `${homeDir}/.claude/agents`],
      opencode: [`${homeDir}/.config/opencode/agent`]
    }
  }

  /** 저장된 목록을 읽는다. 비어 있으면 기본값으로 떨어진다. */
  function readRoots(key: string, fallback: string[]): string[] {
    const row = db.select().from(appSetting).where(eq(appSetting.key, key)).get()
    const parsed = (row?.value ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
    return parsed.length > 0 ? parsed : fallback
  }

  function readPath(key: string): string | null {
    const row = db.select().from(appSetting).where(eq(appSetting.key, key)).get()
    const v = (row?.value ?? '').trim()
    return v === '' ? null : v
  }

  /** 하나라도 비었거나 망가졌으면 null이다 — 반쯤 읽은 값으로 유료 기본 모델이 도는 일이 없게 */
  function readModel(keys: ModelKeys): DelegationModel | null {
    const agentKind = readPath(keys.agent)
    const model = readPath(keys.model)
    if (model === null || !AGENT_KINDS.includes(agentKind as AgentKind)) return null
    return { agentKind: agentKind as AgentKind, model, effort: readPath(keys.effort) }
  }

  function saveModel(keys: ModelKeys, value: DelegationModel | null, whenEmpty: string): void {
    if (value !== null) {
      if (!AGENT_KINDS.includes(value.agentKind)) throw new Error(`알 수 없는 agent입니다: ${String(value.agentKind)}`)
      if (value.model.trim() === '') throw new Error(whenEmpty)
    }
    db.transaction((tx) => {
      for (const [key, raw] of [
        [keys.agent, value?.agentKind ?? ''], [keys.model, value?.model ?? ''], [keys.effort, value?.effort ?? '']
      ] as const) {
        const v = raw.trim()
        tx.insert(appSetting).values({ key, value: v }).onConflictDoUpdate({ target: appSetting.key, set: { value: v } }).run()
      }
    })
  }

  function writeRoots(key: string, roots: string[]): void {
    const value = roots.map((r) => r.trim()).filter(Boolean).join('\n')
    db.insert(appSetting).values({ key, value })
      .onConflictDoUpdate({ target: appSetting.key, set: { value } }).run()
  }

  return {
    /**
     * 저장된 동시 실행 상한.
     * 값이 없거나 망가졌으면 기본값으로 떨어진다 — 상한이 0이나 NaN이 되면
     * 큐가 아무것도 시작하지 않고 조용히 멈춘다.
     */
    concurrencyLimit(): number {
      const row = db.select().from(appSetting)
        .where(eq(appSetting.key, CONCURRENCY_LIMIT_KEY)).get()
      if (!row) return DEFAULT_CONCURRENCY_LIMIT
      const n = Number(row.value)
      return isValidLimit(n) ? n : DEFAULT_CONCURRENCY_LIMIT
    },

    setConcurrencyLimit(n: number): number {
      if (!isValidLimit(n)) {
        throw new Error(`동시 실행 상한은 1 이상의 정수여야 합니다: ${n}`)
      }
      const value = String(n)
      db.insert(appSetting).values({ key: CONCURRENCY_LIMIT_KEY, value })
        .onConflictDoUpdate({ target: appSetting.key, set: { value } }).run()
      return n
    },

    /**
     * 훑을 글로벌 경로. 저장된 값이 없거나 다 지워졌으면 기본값으로 돌아간다 —
     * 실수로 비운 사람이 앱을 못 쓰게 되지 않는다.
     */
    globalRoots(): GlobalRoots {
      const d = defaults()
      return {
        claude: readRoots(GLOBAL_ROOTS_CLAUDE_KEY, d.claude),
        opencode: readRoots(GLOBAL_ROOTS_OPENCODE_KEY, d.opencode)
      }
    },

    setGlobalRoots(roots: GlobalRoots): GlobalRoots {
      writeRoots(GLOBAL_ROOTS_CLAUDE_KEY, roots.claude)
      writeRoots(GLOBAL_ROOTS_OPENCODE_KEY, roots.opencode)
      return this.globalRoots()
    },

    /**
     * CLI 기본 경로. 비었으면(공백뿐 포함) null — 어댑터가 PATH에서 찾는다. 쓸 만한 경로인지는
     * 보지 않는다 — 판정은 preflight의 몫이다(workspace의 `updatePaths`와 같다).
     */
    agentPaths(): AgentPaths {
      return { claude: readPath(AGENT_PATH_CLAUDE_KEY), opencode: readPath(AGENT_PATH_OPENCODE_KEY) }
    },

    /** 둘을 함께 받는다 — 부분 갱신을 받지 않는다(`updatePaths`와 같은 규칙). */
    setAgentPaths(paths: AgentPaths): AgentPaths {
      db.transaction((tx) => {
        for (const [key, value] of [
          [AGENT_PATH_CLAUDE_KEY, paths.claude], [AGENT_PATH_OPENCODE_KEY, paths.opencode]
        ] as const) {
          const v = (value ?? '').trim()
          tx.insert(appSetting).values({ key, value: v })
            .onConflictDoUpdate({ target: appSetting.key, set: { value: v } }).run()
        }
      })
      return this.agentPaths()
    },

    /** WSL 글로벌 skill 경로 (wsl-support FR-27) — Linux 경로. 비우면 기본값으로 돌아간다(Windows 글로벌과 같은 규칙) */
    wslGlobalRoots(): string[] {
      return readRoots(GLOBAL_ROOTS_CLAUDE_WSL_KEY, DEFAULT_WSL_GLOBAL_ROOTS)
    },

    setWslGlobalRoots(roots: string[]): string[] {
      writeRoots(GLOBAL_ROOTS_CLAUDE_WSL_KEY, roots)
      return this.wslGlobalRoots()
    },

    /** WSL 안의 claude 경로 (wsl-support FR-12). Windows 둘(`agentPaths`)과 따로다 — 절이 따로이고 저장도 따로다 */
    wslClaudePath(): string | null {
      return readPath(AGENT_PATH_CLAUDE_WSL_KEY)
    },

    setWslClaudePath(path: string | null): string | null {
      const value = (path ?? '').trim()
      db.insert(appSetting).values({ key: AGENT_PATH_CLAUDE_WSL_KEY, value })
        .onConflictDoUpdate({ target: appSetting.key, set: { value } }).run()
      return this.wslClaudePath()
    },

    /** 노는 agent 프로세스의 유지 시간(분). 값이 없거나 망가졌으면 기본값이다 — 빈 문자열이 0(곧바로 내림)으로 읽히면 안 된다 */
    sessionIdleMinutes(): number {
      const row = db.select().from(appSetting).where(eq(appSetting.key, SESSION_IDLE_MINUTES_KEY)).get()
      const text = (row?.value ?? '').trim()
      if (text === '') return DEFAULT_SESSION_IDLE_MINUTES
      const n = Number(text)
      return isValidIdleMinutes(n) ? n : DEFAULT_SESSION_IDLE_MINUTES
    },

    setSessionIdleMinutes(n: number): number {
      if (!isValidIdleMinutes(n)) {
        throw new Error(`유지 시간은 0~${SESSION_IDLE_MAX_MINUTES}분의 정수여야 합니다: ${n}`)
      }
      const value = String(n)
      db.insert(appSetting).values({ key: SESSION_IDLE_MINUTES_KEY, value })
        .onConflictDoUpdate({ target: appSetting.key, set: { value } }).run()
      return n
    },

    /** 비었으면 기본값. 이름은 검증하지 않는다 — 앱의 별칭 표가 낡은 날 새 모델을 못 쓰면 안 된다 */
    summaryModel(): string {
      return readPath(SUMMARY_MODEL_KEY) ?? DEFAULT_SUMMARY_MODEL
    },

    setSummaryModel(model: string): string {
      const value = model.trim()
      db.insert(appSetting).values({ key: SUMMARY_MODEL_KEY, value })
        .onConflictDoUpdate({ target: appSetting.key, set: { value } }).run()
      return this.summaryModel()
    },

    /** 인박스 요약의 설정 (FR-17·18). 저장된 agent가 망가졌으면 기본값(`same`)이다 — 모르는 값으로 엉뚱한 CLI를 띄우지 않는다 */
    summarySettings(): SummarySettings {
      const agent = readPath(SUMMARY_AGENT_KEY)
      return {
        agent: SUMMARY_AGENTS.includes(agent as SummaryAgent) ? agent as SummaryAgent : 'same',
        claudeModel: this.summaryModel(),
        opencodeModel: readPath(SUMMARY_MODEL_OPENCODE_KEY) ?? ''
      }
    },

    /** 셋을 함께 받는다 — 부분 갱신을 받지 않는다. 모델 이름은 검증하지 않는다(`summaryModel`과 같은 이유) */
    setSummarySettings(value: SummarySettings): SummarySettings {
      if (!SUMMARY_AGENTS.includes(value.agent)) throw new Error(`알 수 없는 요약 agent입니다: ${String(value.agent)}`)
      db.transaction((tx) => {
        for (const [key, raw] of [
          [SUMMARY_AGENT_KEY, value.agent], [SUMMARY_MODEL_KEY, value.claudeModel], [SUMMARY_MODEL_OPENCODE_KEY, value.opencodeModel]
        ] as const) {
          const v = raw.trim()
          tx.insert(appSetting).values({ key, value: v }).onConflictDoUpdate({ target: appSetting.key, set: { value: v } }).run()
        }
      })
      return this.summarySettings()
    },

    /** 터미널 셸 경로(FR-11). 비었으면 null — 기본 셸을 쓴다. 파일이 있는지는 core가 본다(저장소는 파일시스템을 모른다) */
    terminalShell(): string | null {
      return readPath(TERMINAL_SHELL_KEY)
    },

    setTerminalShell(path: string | null): string | null {
      const value = (path ?? '').trim()
      db.insert(appSetting).values({ key: TERMINAL_SHELL_KEY, value })
        .onConflictDoUpdate({ target: appSetting.key, set: { value } }).run()
      return this.terminalShell()
    },

    /**
     * 맡긴 이슈를 돌리는 모델 (delegated-issues FR-32). 정하지 않았으면 null이고 그동안 아무것도 꺼내지 않는다.
     * agent나 모델 가운데 하나라도 비었거나 망가졌으면 null이다 — 반쯤 읽은 값으로 유료 기본 모델이 도는 일이 없게.
     */
    delegationModel: (): DelegationModel | null => readModel(DELEGATION_KEYS),

    /**
     * 홈 대화의 모델 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-9). `saved`는 설정 화면의 칸이고 `effective`가 실제로 도는 것이다 —
     * 정하지 않았으면 맡긴 이슈의 자동 모델을 따른다. 둘 다 없으면 null이고 CLI의 기본 모델이다(사람이 보고 있는 대화라 괜찮다).
     */
    homeModel(): HomeModelSetting {
      const saved = readModel(HOME_KEYS)
      return { saved, effective: saved ?? readModel(DELEGATION_KEYS) }
    },

    /** 셋을 함께 받는다. null이면 지운다 — 자동 모델을 따른다 */
    setHomeModel(value: DelegationModel | null): HomeModelSetting {
      saveModel(HOME_KEYS, value, '홈 대화에 쓸 모델을 정해야 합니다')
      return this.homeModel()
    },

    /**
     * 셋을 함께 받는다 — 부분 갱신을 받지 않는다. null이면 지운다(자동 꺼내기가 멈춘다).
     * **모델은 비울 수 없다** — "CLI의 기본 모델"로 맡기면 유료 모델이 사람이 보지 않는 동안 돈다.
     */
    setDelegationModel(value: DelegationModel | null): DelegationModel | null {
      saveModel(DELEGATION_KEYS, value, '맡긴 이슈에 쓸 모델을 정해야 합니다')
      return this.delegationModel()
    }
  }
}

export type SettingRepository = ReturnType<typeof createSettingRepository>
