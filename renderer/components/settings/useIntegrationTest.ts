import { useEffect, useRef, useState } from 'react'
import type { AgentKind, IntegrationProgress, Permission, Run, StartRunInput } from '@shared/models'
import { useClient } from '../../client/ClientProvider'
import { stripAnsi } from '../../ansi'

export const TEST_PROMPT = '안녕하세요. OK라고만 답해주세요.'
export type Stage = 'start' | IntegrationProgress['stage']

/**
 * 이 테스트에만 쓰는 값 — 저장된 설정을 건드리지 않는다. 없는 칸은 저장된 값을 따른다(빈 문자열은 "비웠다"이다 — 모델을 비우면
 * CLI 기본값으로 돈다).
 */
export interface TestOverrides {
  model?: string
  effort?: string
  permission?: Permission
  agentPath?: string
}

interface Report {
  input: StartRunInput
  /** 이 턴만 쓴 실행 파일 — 저장된 경로를 따랐으면 없다 */
  agentPath?: string
  scope: string
  runId?: string
  steps: Partial<Record<Stage, number>>
  stage: Stage
  lines: Array<{ at: number; text: string }>
  status: 'busy' | 'success' | 'failed' | 'stopped'
  /** 끝난 시각 — 마지막 단계의 소요 시간을 잰다 */
  endedAt?: number
  /** 턴을 실패시키지 않은 오류 — MCP 서버에 붙지 못한 것이 여기 온다. 성공으로 끝나도 보여야 한다 */
  warnings: string[]
  error?: string
  answer?: string
  stopping?: boolean
  stopError?: string
}

function clean(text: string) {
  const value = stripAnsi(text).trim()
    .replace(/(\bBearer\s+)[^\s"',]+/gi, '$1[숨김]')
    .replace(/(\b(?:[\w-]*api[_-]?key|[\w-]*token|password)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[숨김]')
  return value.length > 4000 ? value.slice(0, 4000) + '… (이하 생략)' : value
}

function message(err: unknown) {
  return clean(err instanceof Error ? err.message : String(err))
}

// 설정 안에서 탭을 옮겨도 실행 중인 테스트와 마지막 진단을 유지한다.
export function useIntegrationTest() {
  const client = useClient()
  const [report, setReport] = useState<Report | null>(null)
  // 탭의 선택과 고친 값도 여기 둔다 — 탭을 옮기면 탭 컴포넌트가 언마운트된다 (settings-screen FR-11)
  const [agent, setAgent] = useState<AgentKind | null>(null)
  const [repoId, setRepoId] = useState('')
  // 범위(workspace)와 agent마다 따로다 — claude에 적은 모델이 opencode로 넘어가면 상대가 모르는 이름이다
  const [overrides, setOverrides] = useState<Record<string, TestOverrides>>({})
  const unsubscribe = useRef<(() => void) | null>(null)
  useEffect(() => () => unsubscribe.current?.(), [])

  async function start(input: StartRunInput, scope: string, agentPath?: string) {
    if (unsubscribe.current) return
    const testId = crypto.randomUUID()
    let runId: string | undefined
    let firstText = ''
    let done = false
    setReport({
      input, scope, agentPath, status: 'busy', steps: { start: Date.now() }, stage: 'start', lines: [], warnings: []
    })

    function log(text: string, at = Date.now()) {
      const line = { at, text: clean(text) }
      setReport((prev) => prev && { ...prev, lines: [...prev.lines.slice(-99), line] })
    }

    function end(status: Report['status'], at: number, error?: string, answer?: string) {
      if (done) return
      unsubscribe.current?.()
      setReport((prev) => prev && {
        ...prev, status, error, answer, endedAt: at, warnings: prev.warnings.filter((w) => w !== error)
      })
    }

    function finish(run: Run) {
      if (done || run.status === 'pending' || run.status === 'running') return
      const at = run.endedAt ?? Date.now()
      if (run.usage?.model) log('실제 모델  ' + run.usage.model, at)
      if (run.exitCode !== null) log('종료 코드  ' + run.exitCode, at)
      if (run.resultText?.trim()) log('결과  ' + run.resultText, at)
      const answer = clean(run.resultText || firstText)
      if (run.status === 'canceled') end('stopped', at)
      else if (run.status === 'succeeded' && answer) end('success', at, undefined, answer)
      else end('failed', at, clean(run.errorMessage || run.resultText || '') || (run.status === 'succeeded'
        ? '대화가 끝났지만 응답 본문이 비어 있습니다.'
        : '실행이 중단되었습니다. 상태 ' + run.status))
    }

    // start가 반환되기 전에 preflight가 실패하거나 아주 짧은 턴이 끝날 수 있다.
    const offProgress = client.events.onIntegrationProgress((event) => {
      if (done || event.testId !== testId) return
      runId = event.runId
      setReport((prev) => prev && {
        ...prev, runId: event.runId, stage: event.stage, steps: { ...prev.steps, [event.stage]: event.at }
      })
      if (event.stage === 'queue' && event.detail) log('실행 파일  ' + event.detail, event.at)
    })
    const offRun = client.events.onRunUpdate((run) => {
      if (run.id === runId) finish(run)
    })
    const offEvent = client.events.onRunEvent((event) => {
      if (done || event.runId !== runId) return
      // 조립된 프롬프트, 도구 입출력, 환경 변수, raw 로그는 복사하지 않는다.
      if (event.type === 'error') {
        log('오류  ' + event.message, event.at)
        const warning = clean(event.message)
        setReport((prev) => prev && !prev.warnings.includes(warning)
          ? { ...prev, warnings: [...prev.warnings, warning] }
          : prev)
      }
      if (event.type === 'notice') log('알림  ' + event.text, event.at)
      if (event.type === 'session') log('세션  ' + event.sessionId, event.at)
      if (event.type === 'text' && !event.parentToolUseId && event.text.trim() && !firstText) {
        firstText = clean(event.text).slice(0, 200)
        log('첫 응답  ' + firstText, event.at)
      }
    })
    unsubscribe.current = () => {
      done = true
      offProgress()
      offRun()
      offEvent()
      unsubscribe.current = null
    }

    try {
      const run = await client.runs.start({ ...input, integrationTest: { id: testId, agentPath: agentPath ?? null } })
      if (done) return
      if (!runId) {
        runId = run.id
        setReport((prev) => prev && { ...prev, runId: run.id })
      }
      finish(run)
    } catch (err) {
      end('failed', Date.now(), message(err))
    }
  }

  async function cancel() {
    if (!report?.runId || report.status !== 'busy') return
    const id = report.runId
    setReport((prev) => prev && { ...prev, stopping: true, stopError: undefined })
    try {
      await client.runs.cancel(id)
    } catch (err) {
      setReport((prev) => prev?.runId === id && prev.status === 'busy'
        ? { ...prev, stopping: false, stopError: '중지 실패  ' + message(err) }
        : prev)
    }
  }

  return {
    start, cancel, report, busy: report?.status === 'busy',
    agent, setAgent, repoId, setRepoId,
    overridesOf: (key: string): TestOverrides => overrides[key] ?? {},
    setOverride: (key: string, patch: TestOverrides) => setOverrides((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } })),
    resetOverrides: (key: string) => setOverrides((prev) => ({ ...prev, [key]: {} }))
  }
}
