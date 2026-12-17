import type { AgentSession, SessionDeps, SessionSpec, SignatureInput } from './session/types'
import type { AgentKind, Permission } from '@shared/models'

/**
 * opencode CLI의 방언 (`docs/sdlc/opencode-v2/` spec §2-1). 1.x와 2.x는 권한을 넘기는 통로·인자·MCP 설정 모양이 다르다.
 * **띄우는 쪽만 가른다** — 줄을 읽는 쪽(`acp/translate.ts`)은 두 모양을 다 읽는다.
 */
export type OpencodeDialect = 'v1' | 'v2'

export interface PreflightResult {
  ok: boolean
  /** 실행 파일의 절대 경로 (ok일 때) */
  executable?: string
  /** 실패 사유 (ok가 아닐 때) — 사용자에게 그대로 보여준다 */
  reason?: string
  /** opencode만 싣는다 (ok일 때). 버전을 못 읽었으면 `v1`이다 — 틀린 방언은 실행 직전 확인이 잡는다 (spec FR-2·§2-2) */
  dialect?: OpencodeDialect
}

/** run 하나에 발급된 MCP 접속 정보. 호스트가 만들고 실행 서비스가 실어 나른다. */
export interface McpRunConfig {
  /** 도구 접두사가 `mcp__<serverName>`이 된다 */
  serverName: string
  /** 0600으로 쓰인 설정 파일 경로. 커맨드에는 이 경로만 실린다 */
  configFile: string
  /** 설정 파일 안에만 있어야 한다. 인자에 실으면 ps aux로 새어나간다 */
  token: string
  url: string
}

/**
 * 실행 직전 마지막 확인에 필요한 것 — 세션 프로세스를 띄우기 직전에 어댑터가 스스로 한다(`openSession`, agent-sessions FR-14).
 * preflight는 cwd를 받지 않는다.
 */
export interface VerifyRunnableInput {
  executable: string
  cwd: string
  permission: Permission
  /** opencode의 방언 (opencode-v2 spec FR-3). claude는 null이다. **필수다** — 선택이면 한 자리를 빠뜨려도 컴파일되고 그 길만 2.x를 1.x 방식으로 확인한다 */
  dialect: OpencodeDialect | null
}

export interface SpawnSpec {
  cmd: string
  args: string[]
  env: Record<string, string>
  cwd: string
}

export interface AgentAdapter {
  kind: AgentKind
  preflight(explicitPath: string | null): Promise<PreflightResult>
  /**
   * 대화마다 떠 있는 프로세스 (`docs/sdlc/agent-sessions/` spec §2). `sessionSignature`는 띄울 때 정해져 바꿀 수 없는 것의 묶음 —
   * 다르면 내리고 새로 띄운다. `openSession`은 그 프로세스를 띄운다. 줄을 읽고 턴의 끝을 아는 것은 세션의 일이다 — manager는
   * agent의 줄을 모른다.
   */
  sessionSignature(input: SignatureInput): string
  openSession(spec: SessionSpec, deps: SessionDeps): Promise<AgentSession>
  /**
   * 실제로 쓸 cwd와 권한으로 하는 마지막 확인. **실행 서비스가 부르지 않는다** — 어댑터가 세션 프로세스를 띄우기 직전에 스스로
   * 부른다(`openSession`, agent-sessions FR-14). 필요한 어댑터만 구현한다: claude는 권한 플래그를 우리가 전부 소유하므로 합쳐질
   * 남의 설정이 없다. OpenCode는 설정이 병합되고 그중 일부는 우리가 이길 수 없다.
   */
  verifyRunnable?(input: VerifyRunnableInput): Promise<PreflightResult>
  /**
   * 통과한 preflight에 붙일 안내 (docs/sdlc/opencode-v2/ spec FR-8a). 실행은 되지만 사람이 미리 알아야 하는 제약이 있으면
   * 그 문장, 없으면 null. 설정 화면의 느린 칸이 부른다 — 프로세스를 띄울 수 있다.
   */
  statusNote?(preflight: PreflightResult): Promise<string | null>
}
