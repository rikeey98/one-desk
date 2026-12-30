import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { buildWorkspaceServer, type McpHostDeps } from './tools'
import { buildAllServer } from './allTools'
import { clearMcpConfigs, MCP_SERVER_NAME, removeMcpConfig, writeMcpConfig } from './configFile'
import type { ProcessEnvSpec } from '../wsl/env'
import type { OpencodeDialect } from '../runner/types'
import { consoleErrorSink, type ErrorSink } from '../errors'
import type { AgentKind, McpStatus, Permission } from '@shared/models'

// 설정 파일의 mcpServers 키와 --allowedTools의 접두사가 같은 상수를 보도록
// configFile.ts에 정의를 두고 여기서는 re-export만 한다 (host↔tools 순환을
// 피하면서 한 줄로 묶는다).
export { MCP_SERVER_NAME }

export interface RunContext {
  runId: string
  /**
   * 이 턴이 속한 대화의 뿌리 (`docs/sdlc/agent-proposals/` spec FR-6) — `propose_issue`가 제안을 이 대화에 붙인다. 토큰이 run에
   * 묶인 것처럼 대화에도 묶인다. **필수다** — 선택이면 한 자리를 빠뜨려도 컴파일되고 그 run의 제안만 엉뚱한 대화에 붙는다.
   */
  rootRunId: string
  workspaceId: string
  permission: Permission
  /** 설정 파일 형식이 CLI마다 다르다. */
  agentKind: AgentKind
  /** opencode면 그 방언 — 설정 파일의 모양이 1.x와 2.x가 다르다 (opencode-v2 FR-13). claude는 null. 필수다 */
  dialect: OpencodeDialect | null
  /** 어디서 뜨나 — wsl이면 설정 파일의 경로가 전부 Linux 경로다 (wsl-support FR-21). 필수다 */
  env: ProcessEnvSpec
}

/**
 * 토큰이 읽는 범위 (docs/sdlc/home-conversation/ FR-8). **`prepare`가 run의 workspace 행에서 정한다** — `RunContext`에 넣지 않은 것은
 * 호출자(실행 서비스·렌더러)가 범위를 넘길 길이 아예 없게 하려는 것이다. `all`은 홈 workspace의 run뿐이다.
 */
export type McpScope = 'workspace' | 'all'

/**
 * 토큰 하나가 매이는 것 — **세션 프로세스**다 (`docs/sdlc/agent-sessions/` spec FR-16). 프로세스를 띄울 때 만들고 내릴 때 폐기한다.
 * 어느 턴(run)인지는 여기 없다 — `beginTurn`이 열고 `endTurn`이 닫는다.
 */
export type InstanceContext = Omit<RunContext, 'runId'> & {
  /** 프로세스마다 새 값. 토큰을 찾고 설정 파일의 이름을 짓는 열쇠다 */
  instanceId: string
}

interface TokenContext extends InstanceContext {
  scope: McpScope
  /**
   * 지금 열려 있는 턴의 run id. **null이면 그 토큰은 죽어 있다** — 프로세스는 턴 사이에도 살아 있지만, 턴이 돌지 않는 동안
   * 그 토큰으로 workspace를 읽고 쓸 수 있으면 안 된다("run이 없는 동안 서버는 401만 돌려주는 껍데기"가 그대로다).
   */
  turnRunId: string | null
}

export interface PreparedMcp {
  token: string
  url: string
  configFile: string
}

export interface McpHostOptions {
  deps: McpHostDeps
  /** run별 설정 파일을 둘 디렉토리. Electron의 userData 아래를 main이 넘긴다. */
  configDir: string
  /**
   * stdio 브리지를 띄울 실행 파일과 스크립트 경로.
   *
   * `core/`는 `electron`을 import하지 않으므로 main이 계산해 넘긴다 —
   * 마이그레이션 디렉토리와 같은 방식이다.
   */
  execPath: string
  /**
   * `execPath`를 띄울 때 브리지 env에 얹을 것 (`docs/sdlc/linux-launch-env/`) — index.ts가 `appLoaderEnv(process.env)`를 넘긴다.
   * **선택 인자로 두지 않는다** — 한 줄을 빠뜨려도 조용히 컴파일되면 설계 도구의 라이브러리가 `LD_LIBRARY_PATH`에 있는 리눅스에서만
   * 브리지가 뜨지 못하고, agent는 MCP를 failed로 둔 채 도구 없이 "성공"한다.
   */
  execEnv: Record<string, string>
  /**
   * Windows 경로 → 그 distro 안의 경로 (wsl-support FR-11). WSL run이 있을 때만 쓰며, 없으면 WSL run의 준비가 실패한다. WSL run의
   * 브리지는 claude가 `execPath`를 interop으로 직접 띄우므로(FR-23 개정) 그 실행 파일이 있는 드라이브가 WSL에 마운트돼 있어야 한다.
   */
  toLinux?: (distro: string, windowsPath: string) => Promise<string>
  bridgePath: string
  onError?: ErrorSink
}

export function createMcpHost(opts: McpHostOptions) {
  const onError = opts.onError ?? consoleErrorSink
  const tokens = new Map<string, TokenContext>()
  let server: Server | null = null
  let starting: Promise<number> | null = null
  let status: McpStatus = { state: 'starting' }

  // 지난 실행이 남긴 설정 파일을 치운다. 그 토큰들은 이미 죽었지만 파일까지 남길 이유가 없다.
  clearMcpConfigs(opts.configDir)

  /**
   * 서버를 띄운다. **여러 번 불러도 한 번만 뜬다.**
   *
   * 동시에 시작한 두 run이 각자 서버를 띄우면, 한쪽 토큰만 아는 포트가 생겨
   * 절반의 agent가 조용히 연결에 실패한다. 기동 프로미스를 캐시해 두 번째
   * 호출자가 첫 번째 것을 그대로 기다리게 한다.
   */
  function ensureListening(): Promise<number> {
    if (starting) return starting
    starting = new Promise<number>((resolve, reject) => {
      const s = createServer((req, res) => { void handle(req, res) })
      const onStartupError = (err: Error): void => {
        // 실패는 캐시하지 않는다 — 다음 run이 다시 시도할 수 있어야 한다.
        starting = null
        reject(err)
      }
      s.once('error', onStartupError)
      // 포트 0 = OS가 빈 포트를 고른다. 충돌이 원천적으로 불가능하다.
      // 127.0.0.1에만 바인딩하므로 외부 네트워크에서 닿지 않는다.
      s.listen(0, '127.0.0.1', () => {
        // listen이 성공했으니 기동 실패용 리스너는 반드시 떼어낸다. 안 떼면
        // accept 중 EMFILE 같은 사후 오류가 starting을 다시 null로 만들고,
        // 다음 prepare()가 이미 살아 있는 이 서버 위에 두 번째 서버를 새
        // 포트로 띄워 server를 덮어쓴다 — 첫 서버는 닫히지 않고, 이미 돌던
        // run의 설정 파일은 옛 포트를 계속 가리킨다.
        s.off('error', onStartupError)
        s.on('error', (err) => { onError('[mcp] 서버가 기동 후 오류를 냈습니다', err) })
        server = s
        // shutdown()은 동기라 서버가 닫히기를 기다릴 수 없다. unref를 걸어
        // 남은 핸들이 프로세스 종료를 막지 않게 한다.
        s.unref()
        const port = (s.address() as AddressInfo).port
        // 상태 갱신을 여기 한 곳에 둔다. start()에만 두면 부팅 기동이 실패한
        // 뒤 run이 서버를 되살렸을 때 화면이 계속 '실패'로 남는다.
        status = { state: 'listening', port }
        resolve(port)
      })
    })
    return starting
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if ((req.url ?? '').split('?')[0] !== '/mcp') {
        res.writeHead(404).end()
        return
      }

      const auth = req.headers.authorization ?? ''
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : null
      const ctx = token ? tokens.get(token) : undefined
      if (!ctx || ctx.turnRunId === null) {
        // 없는 토큰인지, 폐기된 토큰인지, 턴 밖의 토큰인지, 헤더가 빠진 것인지 구분해 알려주지 않는다.
        res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer' })
        res.end(JSON.stringify({ error: 'unauthorized' }))
        return
      }

      // 요청마다 새로 만든다. 도구 등록은 객체 몇 개를 만드는 일이고,
      // 얻는 것은 "권한이 절대 섞이지 않는다"는 보장이다 (실측 노트 Q28).
      // 도구가 보는 run은 **지금 열려 있는 턴**이다 — `propose_issue`가 그 턴의 id를 적는다
      const mcp = ctx.scope === 'all'
        ? buildAllServer(opts.deps, { workspaceId: ctx.workspaceId, rootRunId: ctx.rootRunId, runId: ctx.turnRunId })
        : buildWorkspaceServer({
          runId: ctx.turnRunId, rootRunId: ctx.rootRunId, workspaceId: ctx.workspaceId, permission: ctx.permission,
          agentKind: ctx.agentKind, dialect: ctx.dialect, env: ctx.env
        }, opts.deps)
      // stateless — 토큰이 이미 세션 역할을 하므로 세션 id는 중복이다.
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      res.on('close', () => {
        void transport.close()
        void mcp.close()
      })
      await mcp.connect(transport)
      await transport.handleRequest(req, res)
    } catch (err) {
      onError('[mcp] 요청 처리에 실패했습니다', err)
      // 헤더를 이미 보냈으면 상태 코드를 다시 쓸 수 없다 — 그렇다고 소켓을
      // 열어 둔 채로 두면 클라이언트가 응답을 기다리며 매달린다. 어느
      // 쪽이든 반드시 end()로 닫는다.
      if (!res.headersSent) res.writeHead(500).end()
      else res.end()
    }
  }

  return {
    /**
     * 세션 프로세스 하나가 쓸 토큰과 설정 파일을 준비한다. **토큰은 죽은 채로 태어난다** — `beginTurn`이 열어야 받는다.
     *
     * 서버 기동을 여기서 await한다. 보통은 부팅의 start()가 이미 띄워 뒀지만,
     * 그것이 실패했다면 여기서 다시 시도한다 — 프로세스마다 한 번의 재기동 기회가 된다.
     */
    async prepare(ctx: InstanceContext): Promise<PreparedMcp> {
      const port = await ensureListening()
      // 32바이트 = 256비트. 무차별 대입이 불가능하다.
      const token = randomBytes(32).toString('base64url')
      const scope: McpScope = opts.deps.workspaces.home()?.id === ctx.workspaceId ? 'all' : 'workspace'
      tokens.set(token, { ...ctx, scope, turnRunId: null })
      const url = `http://127.0.0.1:${port}/mcp`
      const target = { execPath: opts.execPath, execEnv: opts.execEnv, bridgePath: opts.bridgePath, url, token }
      if (ctx.env.kind === 'wsl') {
        // 브리지는 Windows에 남고 claude만 WSL 안이다 — claude가 읽는 두 경로(Electron 실행 파일·설정 파일)만 WSL 안에서 보는
        // 것으로 바꾼다(FR-21·23). 브리지와 인자 파일은 Windows 프로세스가 읽으므로 Windows 경로로 인자에 남는다. 실패하면 토큰을
        // 돌려놓는다 — 호출자가 release()를 부르지만 등록된 적이 있는지 모른다.
        try {
          if (!opts.toLinux) throw new Error('WSL 경로 변환이 배선되지 않았습니다')
          const { distro } = ctx.env
          const [command, configFile] = await Promise.all([
            opts.toLinux(distro, opts.execPath),
            opts.toLinux(distro, join(opts.configDir, `${ctx.instanceId}.json`))
          ])
          writeMcpConfig(opts.configDir, ctx.instanceId, target, ctx.agentKind, ctx.dialect, { command })
          // claude에 넘기는 `--mcp-config`는 WSL 안의 경로다
          return { token, url, configFile }
        } catch (err) {
          tokens.delete(token)
          throw err
        }
      }
      const configFile = writeMcpConfig(opts.configDir, ctx.instanceId, target, ctx.agentKind, ctx.dialect)
      return { token, url, configFile }
    },

    /**
     * 그 프로세스의 토큰으로 턴 하나를 연다 — 이때부터 `endTurn`까지만 요청을 받는다 (agent-sessions FR-16).
     * 모르는 프로세스면 아무 일도 하지 않는다(이미 폐기됐다).
     */
    beginTurn(instanceId: string, runId: string): void {
      for (const ctx of tokens.values()) {
        if (ctx.instanceId === instanceId) ctx.turnRunId = runId
      }
    },

    /** 턴을 닫는다. 프로세스가 살아 있어도 그 토큰은 다음 `beginTurn`까지 401이다 */
    endTurn(instanceId: string): void {
      for (const ctx of tokens.values()) {
        if (ctx.instanceId === instanceId) ctx.turnRunId = null
      }
    },

    /**
     * 토큰을 폐기하고 설정 파일을 지운다. **세션 프로세스를 내리는 자리에서 한 번 부른다** — 프로세스를 띄우지 못했을 때도
     * (prepare가 토큰을 등록한 뒤에 실패했을 수 있다). 등록된 적이 없으면 아무 일도 하지 않는다.
     */
    release(instanceId: string): void {
      for (const [token, ctx] of tokens) {
        if (ctx.instanceId === instanceId) tokens.delete(token)
      }
      removeMcpConfig(opts.configDir, instanceId)
    },

    close(): void {
      tokens.clear()
      // keep-alive 연결이 남아 있으면 close()가 오래 걸린다. 먼저 끊는다.
      server?.closeAllConnections()
      server?.close()
      server = null
      starting = null
      clearMcpConfigs(opts.configDir)
    },

    /** 테스트용. 아직 안 떴으면 null. */
    port(): number | null {
      return server ? (server.address() as AddressInfo).port : null
    },

    /**
     * 부팅 시 서버를 띄운다. **던지지 않는다.**
     *
     * MCP가 없어도 이슈·메모 편집은 멀쩡히 되어야 한다. 포트 하나를 못 열었다고
     * 앱이 안 뜨면 그게 더 나쁘다 — 실패를 상태로 남기고 화면이 보여준다.
     */
    async start(): Promise<McpStatus> {
      try {
        await ensureListening()
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        status = { state: 'failed', message }
        onError('[mcp] 서버를 띄우지 못했습니다', err)
      }
      return status
    },

    status(): McpStatus {
      return status
    }
  }
}

export type McpHost = ReturnType<typeof createMcpHost>
export type { McpHostDeps }
