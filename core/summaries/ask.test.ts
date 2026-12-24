import { describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CliOutput, RunCli } from '../agent/types'
import type { ProcessEnvSpec } from '../wsl/env'
import { HOST_ENV } from '../wsl/env'
import { createSummaryAsker, parseClaudeResult } from './ask'

const RESULT = '{"type":"result","is_error":false,"result":"한 일: {가}"}'
const OK: CliOutput = { code: 0, stdout: `${RESULT}\n`, stderr: '', failure: null }

function claude(out: CliOutput, env: ProcessEnvSpec = HOST_ENV) {
  const run = vi.fn<RunCli>(async () => out)
  const emptyDir = join(tmpdir(), 'one-desk-summary-test')
  const asker = createSummaryAsker({
    preflight: async () => ({ ok: true, executable: '/bin/claude' }),
    envOfCwd: () => env,
    runCliIn: () => run,
    opencode: { openSession: () => Promise.reject(new Error('쓰지 않는다')) },
    sessionDeps: { onError: () => {}, killGroup: () => {}, killGroupSync: () => {} },
    emptyDir
  })
  return {
    run, emptyDir,
    ask: (model = 'haiku') => asker.ask({ target: { agentKind: 'claude-code', model }, workspaceId: 'w', cwd: '/repo', material: '자료' })
  }
}

describe('parseClaudeResult', () => {
  it('로그인 셸이 앞에 찍은 글자를 건너뛴다 — 같은 줄에 붙어 있어도', () => {
    expect(parseClaudeResult(`환영합니다 {x}\n$ ${RESULT}`)).toEqual({ text: '한 일: {가}', isError: false })
    expect(parseClaudeResult(`{not json\n${RESULT}\n뒤에 붙은 줄`)?.text).toBe('한 일: {가}')
  })
  it('result가 없으면 null이다', () => { expect(parseClaudeResult('{"type":"system"}\n')).toBeNull() })
})

describe('실행 파일을 어디 기준으로 찾나 (inbox-summary FR-20)', () => {
  function asker() {
    const preflight = vi.fn(async () => ({ ok: false as const, reason: '여기서 멈춘다' }))
    const emptyDir = join(tmpdir(), 'one-desk-summary-test')
    const made = createSummaryAsker({
      preflight,
      envOfCwd: () => HOST_ENV,
      runCliIn: () => vi.fn<RunCli>(async () => OK),
      opencode: { openSession: () => Promise.reject(new Error('쓰지 않는다')) },
      sessionDeps: { onError: () => {}, killGroup: () => {}, killGroupSync: () => {} },
      emptyDir
    })
    return { preflight, emptyDir, made }
  }

  it('claude는 대화의 작업 디렉토리로 묻는다 — WSL repo의 대화는 WSL 안의 claude다', async () => {
    const { preflight, made } = asker()
    await expect(made.ask({ target: { agentKind: 'claude-code', model: 'haiku' }, workspaceId: 'w', cwd: '/repo', material: 'x' }))
      .rejects.toThrow('여기서 멈춘다')
    expect(preflight).toHaveBeenCalledWith('claude-code', 'w', '/repo')
  })

  it('OpenCode는 빈 폴더로 묻는다 — 대화의 작업 디렉토리가 WSL repo여도 막히지 않는다', async () => {
    const { preflight, emptyDir, made } = asker()
    await expect(made.ask({ target: { agentKind: 'opencode', model: null }, workspaceId: 'w', cwd: '/wsl-repo', material: 'x' }))
      .rejects.toThrow('여기서 멈춘다')
    expect(preflight).toHaveBeenCalledWith('opencode', 'w', emptyDir)
  })
})

describe('Claude로 요약하기 (inbox-summary FR-9·10)', () => {
  it('도구·MCP·세션 저장 없이, repo가 아닌 빈 폴더에서 돈다', async () => {
    const { run, emptyDir, ask } = claude(OK)
    expect(await ask()).toBe('한 일: {가}')
    const input = run.mock.calls[0]![0]
    expect(input.cwd).toBe(emptyDir)
    expect(input.stdin).toBe('자료')
    expect(input.args[input.args.indexOf('--tools') + 1]).toBe('')
    expect(input.args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--no-session-persistence']))
    expect(input.args[input.args.indexOf('--model') + 1]).toBe('haiku')
  })

  it('요청이 실어 온 모델로 띄운다 (FR-19)', async () => {
    const { run, ask } = claude(OK)
    await ask('sonnet')
    const { args } = run.mock.calls[0]![0]
    expect(args[args.indexOf('--model') + 1]).toBe('sonnet')
  })

  it('WSL repo면 그 배포판의 /tmp에서 돈다', async () => {
    const { run, ask } = claude(OK, { kind: 'wsl', distro: 'Ubuntu' })
    await ask()
    expect(run.mock.calls[0]![0].cwd).toMatch(/^\\\\wsl[^\\]*\\Ubuntu\\tmp$/)
  })

  it.each([
    ['CLI가 말한 이유', { ...OK, code: 1, stdout: '{"type":"result","subtype":"success","is_error":true,"result":"Not logged in"}' }, 'Not logged in'],
    ['시간 초과', { code: null, stdout: '', stderr: '', failure: '120000ms 안에 끝나지 않았습니다' }, '안에 끝나지 않았습니다'],
    ['stderr', { code: 1, stdout: '', stderr: 'unknown option', failure: null }, 'unknown option']
  ])('실패는 이유로 던진다 — %s', async (_name, out, reason) => {
    await expect(claude(out).ask()).rejects.toThrow(reason)
  })
})
