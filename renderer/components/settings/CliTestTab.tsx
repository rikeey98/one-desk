import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { CLI_TEST_TAB, type AgentKind, type CliTestInput, type CliTestSession, type Repo, type Workspace } from '@shared/models'
import { AGENT_KINDS, AGENT_LABELS } from '../../agents'
import { stripAnsi } from '../../ansi'
import { useClient } from '../../client/ClientProvider'
import { createTerminalStream } from '../../code/terminalStream'
import { CopyButton } from '../CopyButton'
import type { TerminalViewHandle } from '../code/TerminalView'

const TerminalView = lazy(() => import('../code/TerminalView').then((m) => ({ default: m.TerminalView })))

interface Props {
  workspace: Workspace | null
  repos: Repo[]
  reposError?: string | null
  appVersion?: string
  saving: boolean
  dirty: boolean
}

type Mode = CliTestInput['mode']
type Result =
  | { state: 'starting' }
  | { state: 'running'; session: CliTestSession }
  | { state: 'exited'; session: CliTestSession; code: number }
  | { state: 'stopped'; session?: CliTestSession }
  | { state: 'failed'; error: string }

function statusOf(result: Result | null): string {
  if (!result) return '실행 대기'
  switch (result.state) {
    case 'starting': return '실행 파일 확인 중…'
    case 'running': return '실행 중'
    case 'stopped': return '중지됨'
    case 'failed': return '실행 실패'
    case 'exited': return `${result.code === 0 ? '정상 종료' : '오류 종료'} · 종료 코드 ${result.code}`
  }
}

export function CliTestTab({ workspace, repos, reposError, appVersion, saving, dirty }: Props) {
  const [agent, setAgent] = useState<AgentKind>(workspace?.defaultAgentKind ?? 'claude-code')
  const [repoId, setRepoId] = useState('')
  const repo = repos.find((r) => r.id === repoId)
  const [busy, setBusy] = useState(false)

  return (
    <>
      <p className="settings-scope">
        <strong>{workspace?.name ?? '앱 기본값'}</strong>의 저장된 CLI 경로로 실행합니다. 탭이나 워크스페이스를 바꾸면 종료됩니다.
      </p>
      {dirty && <p className="settings-warning">저장하지 않은 경로가 있습니다. 새 경로를 테스트하려면 먼저 저장하세요.</p>}
      {reposError && <p role="alert" className="form-error">{reposError}</p>}
      <div className="settings-grid">
        <label className="settings-field">
          테스트할 CLI
          <select disabled={busy} value={agent} onChange={(e) => setAgent(e.target.value as AgentKind)}>
            {AGENT_KINDS.map((kind) => <option key={kind} value={kind}>{AGENT_LABELS[kind]}</option>)}
          </select>
        </label>
        <label className="settings-field">
          작업 폴더
          <select disabled={busy || repos.length === 0} value={repo?.id ?? ''} onChange={(e) => setRepoId(e.target.value)}>
            <option value="">테스트 전용 폴더</option>
            {repos.map((r) => <option key={r.id} value={r.id} title={r.path}>{r.name}{r.agentEnv === 'wsl' && ' (WSL)'}</option>)}
          </select>
        </label>
      </div>
      <TestTerminal
        key={JSON.stringify([agent, repo?.id, repo?.path, repo?.agentEnv])}
        agent={agent}
        workspace={workspace}
        repo={repo}
        appVersion={appVersion}
        saving={saving}
        onBusy={setBusy}
      />
    </>
  )
}

function TestTerminal({ agent, workspace, repo, appVersion, saving, onBusy }: {
  agent: AgentKind
  workspace: Workspace | null
  repo?: Repo
  appVersion?: string
  saving: boolean
  onBusy: (busy: boolean) => void
}) {
  const client = useClient()
  const view = useRef<TerminalViewHandle | null>(null)
  const leave = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const [selected, setSelected] = useState(false)
  const [stopError, setStopError] = useState('')
  const attempt = useRef(0)
  const generation = useRef<number | null>(null)
  const earlyExit = useRef(new Map<number, number>())
  const mode = useRef<Mode>('interactive')
  const started = useRef('')
  const output = useRef('')
  const stream = useRef<ReturnType<typeof createTerminalStream> | null>(null)
  const busy = result?.state === 'running' || result?.state === 'starting'
  const session = result && 'session' in result ? result.session : null
  const failed = result?.state === 'failed' || (result?.state === 'exited' && result.code !== 0)
  const status = statusOf(result)

  useEffect(() => {
    const offData = client.events.onTerminalData((chunk) => stream.current?.push(chunk))
    const offExit = client.events.onTerminalExit((exit) => {
      if (exit.tabId !== CLI_TEST_TAB || !stream.current) return
      if (generation.current === null) {
        earlyExit.current.set(exit.generation, exit.exitCode)
      } else if (exit.generation === generation.current) {
        setResult((prev) => prev?.state === 'running'
          ? { state: 'exited', session: prev.session, code: exit.exitCode } : prev)
        onBusy(false)
      }
    })
    return () => {
      attempt.current++
      offData()
      offExit()
      onBusy(false)
      if (stream.current) void client.terminal.stopTest().catch(() => {})
    }
  }, [client, onBusy])

  async function start(nextMode: Mode) {
    const handle = view.current
    if (!handle || busy) return
    const seq = ++attempt.current
    handle.clear()
    setSelected(false)
    setStopError('')
    setResult({ state: 'starting' })
    onBusy(true)
    mode.current = nextMode
    started.current = new Date().toISOString()
    generation.current = null
    earlyExit.current.clear()
    output.current = ''
    stream.current = createTerminalStream(CLI_TEST_TAB, (text) => {
      // 전체 화면 CLI가 종료하며 화면을 지워도 최근 오류를 복사할 수 있다.
      output.current = (output.current + text).slice(-65536)
      handle.write(text)
    })
    try {
      const next = await client.terminal.startTest({
        agent, mode: nextMode, workspaceId: workspace?.id ?? null, repoId: repo?.id ?? null, ...handle.size()
      })
      if (seq !== attempt.current) return
      generation.current = next.generation
      stream.current.attach(next.generation, next.snapshot)
      const code = next.exited?.exitCode ?? earlyExit.current.get(next.generation)
      if (code !== undefined) {
        setResult({ state: 'exited', session: next, code })
        onBusy(false)
      } else {
        setResult({ state: 'running', session: next })
        handle.focus()
      }
    } catch (error) {
      if (seq !== attempt.current) return
      setResult({ state: 'failed', error: error instanceof Error ? error.message : String(error) })
      onBusy(false)
    }
  }

  async function stop() {
    const seq = attempt.current
    try {
      await client.terminal.stopTest()
      if (seq !== attempt.current) return
      attempt.current++
      stream.current = null
      setResult({ state: 'stopped', session: session ?? undefined })
      setStopError('')
      onBusy(false)
    } catch (error) {
      setStopError(error instanceof Error ? error.message : String(error))
    }
  }

  function report() {
    const screen = view.current?.getText().trim()
    const recent = stripAnsi(output.current).replace(/\r\n?/g, '\n').trim()
    const lines = [
      `one-desk ${appVersion ?? ''} · ${navigator.platform} · ${started.current}`,
      `CLI: ${AGENT_LABELS[agent]} ${mode.current === 'version' ? '--version' : '(대화형)'}`,
      `워크스페이스: ${workspace?.name ?? '앱 기본값'}`,
      `환경: ${repo?.agentEnv === 'wsl' ? 'WSL' : 'host'} · ${repo?.name ?? '테스트 전용 폴더'}`,
      session && `실행 파일: ${session.executable}`,
      session && `작업 폴더: ${session.cwd}`,
      status, result?.state === 'failed' && result.error, stopError,
      screen || recent
    ]
    return lines.filter(Boolean).join('\n')
  }

  return (
    <section className="cli-test" aria-label="CLI 테스트 터미널">
      <div className="cli-test-actions" ref={leave}>
        <button type="button" disabled={!ready || saving || busy} onClick={() => void start('interactive')}>
          대화형 실행
        </button>
        <button type="button" className="settings-secondary" disabled={!ready || saving || busy} onClick={() => void start('version')}>
          버전 확인
        </button>
        {busy && <button type="button" className="settings-secondary" onClick={() => void stop()}>중지</button>}
        <span className={failed ? 'cli-test-status is-error' : 'cli-test-status'} role="status">{status}</span>
      </div>
      {session && <div className="cli-test-path path-text">{session.executable} · {session.cwd}</div>}
      {result?.state === 'failed' && <div role="alert" className="form-error cli-test-error">{result.error}</div>}
      {stopError && <div role="alert" className="form-error">{stopError}</div>}
      <div className="cli-test-screen" onKeyDown={(e) => e.stopPropagation()}>
        <Suspense fallback={<p className="settings-hint">터미널을 불러오는 중…</p>}>
          <TerminalView
            onReady={(handle) => { view.current = handle; setReady(true) }}
            onData={(data) => { if (result?.state === 'running') client.terminal.write(CLI_TEST_TAB, data) }}
            onResize={(cols, rows) => { if (busy) client.terminal.resize(CLI_TEST_TAB, cols, rows) }}
            onSelectionChange={setSelected}
            onLeave={() => leave.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus()}
          />
        </Suspense>
      </div>
      <div className="cli-test-actions settings-actions">
        <span className="terminal-leave-hint">Ctrl+Shift+Tab으로 나가기</span>
        {selected && <CopyButton label="선택 복사" display="선택 복사" text={() => view.current?.getSelection() ?? ''} />}
        {result && <CopyButton label="진단 로그 복사" display="진단 로그 복사" text={report} />}
      </div>
    </section>
  )
}
