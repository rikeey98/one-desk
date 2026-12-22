import { useState } from 'react'
import type { AgentKind, AgentStatuses, Permission, Repo, Workspace } from '@shared/models'
import { useClient } from '../../client/ClientProvider'
import { agentBlockedReason } from '../../agentEnv'
import { AGENT_LABELS } from '../../agents'
import { useHomeWorkspace } from '../../hooks/useHomeWorkspace'
import { PERMISSION_LABELS } from '../../permission'
import { defaultEffortOf, defaultModelOf } from '../../runDefaults'
import { CopyButton } from '../CopyButton'
import { ModelPicker } from '../ModelPicker'
import { IconFolder } from '../icons'
import { TEST_PROMPT, type Stage, type useIntegrationTest } from './useIntegrationTest'

interface Props {
  test: ReturnType<typeof useIntegrationTest>
  workspace: Workspace | null
  repos: Repo[]
  reposError?: string | null
  appVersion?: string
  /** 저장된 설정으로 지금 잡히는 실행 파일 (설정 실행 탭과 같은 판정) — 홈 대화나 아직 못 받았으면 null */
  agents?: AgentStatuses | null
  saving: boolean
  dirty: boolean
}

const stages: Record<Stage, string> = {
  start: '새 대화 생성',
  preflight: '실행 파일 확인',
  queue: '실행 순서 대기',
  prepare: 'MCP 및 실행 환경 준비',
  session: 'OpenCode ACP 세션 연결',
  model: '모델 및 옵션 설정',
  send: '메시지 전송',
  response: '응답 수신 및 처리'
}

function elapsed(ms: number) {
  return ms < 1000 ? Math.max(0, Math.round(ms)) + 'ms' : (ms / 1000).toFixed(1) + '초'
}

export function IntegrationTestTab({ test, workspace, repos, reposError, appVersion, agents, saving, dirty }: Props) {
  const home = useHomeWorkspace()
  const agent = test.agent ?? workspace?.defaultAgentKind ?? 'claude-code'
  const repo = repos.find((r) => r.id === test.repoId) ?? repos[0]
  const cwd = workspace ? repo?.path : home.place?.cwd
  const workspaceId = workspace?.id ?? home.place?.workspace.id
  // 고친 값은 범위와 agent마다 따로 쥔다 — 고치지 않은 칸은 저장된 설정을 따른다 (integration-test FR-9)
  const keyOf = (kind: AgentKind) => (workspace?.id ?? 'home') + ':' + kind
  const key = keyOf(agent)
  const custom = test.overridesOf(key)
  const customized = Object.values(custom).some((v) => v !== undefined)
  // 홈 대화는 읽기 전용으로만 돈다 — core가 다른 권한을 거부한다
  const permission = workspace ? custom.permission ?? workspace.defaultPermission : 'read_only'
  const modelText = custom.model ?? defaultModelOf(workspace, agent)
  const effortText = custom.effort ?? defaultEffortOf(workspace, agent)
  const model = modelText.trim() || null
  const effort = effortText.trim() || null
  const agentPath = custom.agentPath?.trim() || undefined
  const wslRepo = repo?.agentEnv === 'wsl'
  const found = wslRepo ? agents?.wsl : agents?.[agent]
  const client = useClient()
  const [pickError, setPickError] = useState<string | null>(null)

  async function browse() {
    setPickError(null)
    try {
      const picked = await client.app.pickFile()
      if (picked) test.setOverride(key, { agentPath: picked })
    } catch (err) {
      setPickError('파일 선택 창을 열지 못했습니다: ' + (err instanceof Error ? err.message : String(err)))
    }
  }
  const blocked = workspace
    ? reposError || (!saving && !repo ? '이 워크스페이스에 repo를 등록하거나 홈 대화를 선택하세요.' : agentBlockedReason(repo?.agentEnv ?? 'host', agent))
    : home.error

  const { report, busy } = test
  const shownAgent = report?.input.agentKind ?? agent
  const steps = (Object.keys(stages) as Stage[])
    .filter((stage) => stage !== 'model' || shownAgent === 'opencode')
    .map((stage) => {
      const label = stage === 'session' && shownAgent === 'claude-code' ? 'Claude Code 실행 및 모델 인자 적용' : stages[stage]
      const at = report?.steps[stage]
      const state = !at ? '대기' : report?.stage !== stage || report.status === 'success' ? '완료'
        : busy ? '진행 중' : report.status === 'stopped' ? '중지' : '실패'
      return { stage, label, state, at }
    })
    // 걸린 시간은 다음에 닿은 단계까지다 — 마지막 단계는 턴이 끝난 때까지이고, 도는 중이면 아직 모른다
    .map((step, i, all) => {
      const next = all.slice(i + 1).find((s) => s.at)?.at ?? report?.endedAt
      return { ...step, took: step.at && next ? elapsed(next - step.at) : '' }
    })
  const active = steps.find((s) => s.stage === report?.stage)
  const warnings = report?.warnings ?? []
  const status = !report ? '실행 대기' : busy ? active?.label + ' 중'
    : report.status === 'success' ? '연동 성공' + (warnings.length > 0 ? ' · 경고 ' + warnings.length + '건' : '')
      : report.status === 'stopped' ? '중지됨' : '연동 실패 · ' + active?.label
  const log = report ? [
    'One Desk 연동 테스트 ' + (appVersion ?? '') + ' · ' + navigator.platform,
    report.scope + ' · ' + AGENT_LABELS[shownAgent] + ' · ' + PERMISSION_LABELS[report.input.permission],
    '작업 폴더  ' + report.input.cwd,
    '요청 모델  ' + (report.input.model ?? 'CLI 기본값') + ' · effort/variant  ' + (report.input.effort ?? '기본값'),
    report.agentPath && '지정한 실행 파일  ' + report.agentPath,
    '메시지  ' + TEST_PROMPT,
    'Run ID  ' + (report.runId ?? '생성 전'),
    ...steps.flatMap(({ at, state, label, took }) => at ? [{ at, text: '[' + state + '] ' + label + (took && ' (' + took + ')') }] : [])
      .concat(report.lines)
      .sort((a, b) => a.at - b.at)
      .map(({ at, text }) => new Date(at).toISOString() + '  ' + text),
    report.stopError,
    status,
    ...warnings.map((w) => '경고  ' + w),
    report.error
  ].filter(Boolean).join('\n') : ''

  return (
    <>
      <h3 className="integration-title">One Desk 연동 테스트</h3>
      <p className="settings-scope">
        새 대화에 “{TEST_PROMPT}”를 보냅니다. 실제 계정의 사용량이 차감될 수 있으며 대화 기록에 남습니다.
      </p>
      {dirty && <p className="settings-warning">저장된 설정으로 실행합니다. 변경 사항을 테스트하려면 먼저 저장하세요.</p>}
      <fieldset className="integration-options" disabled={busy}>
        <legend>테스트 조건</legend>
        <p className="settings-hint">
          저장된 설정에서 가져온 값입니다. 여기서 고친 값은 이 테스트에만 쓰이고 저장되지 않습니다.
        </p>
        <div className="settings-grid">
          {/* 대화 입력부와 같은 풍선이다 — CLI가 알려 준 모델 목록에서 고르고 effort는 그 모델이 받는 단계만 보인다 */}
          <div className="settings-field">
            에이전트 · 모델 · effort
            <span className="integration-pill">
              <ModelPicker
                workspaceId={workspaceId ?? null}
                cwd={cwd ?? ''}
                agentKind={agent}
                model={modelText}
                effort={effortText}
                agentLocked={false}
                blockedReasonOf={(kind) => agentBlockedReason(repo?.agentEnv ?? 'host', kind)}
                onSwitchAgent={test.setAgent}
                onPickModel={(kind, value) => {
                  test.setAgent(kind)
                  test.setOverride(keyOf(kind), { model: value })
                }}
                onEffort={(value) => test.setOverride(key, { effort: value })}
              />
            </span>
          </div>
          <label className="settings-field">
            작업 폴더
            <select disabled={repos.length < 2} value={repo?.id ?? ''} title={cwd} onChange={(e) => test.setRepoId(e.target.value)}>
              {!repo && <option value="">{workspace ? '등록된 repo 없음' : '홈 대화 폴더'}</option>}
              {repos.map((r) => <option key={r.id} value={r.id} title={r.path}>{r.name}{r.agentEnv === 'wsl' && ' (WSL)'}</option>)}
            </select>
          </label>
          <label className="settings-field">
            테스트 권한
            <select
              aria-label="테스트 권한"
              value={permission}
              disabled={!workspace}
              title={workspace ? undefined : '홈 대화는 읽기 전용으로만 실행합니다'}
              onChange={(e) => test.setOverride(key, { permission: e.target.value as Permission })}
            >
              {(Object.keys(PERMISSION_LABELS) as Permission[]).map((value) => (
                <option key={value} value={value}>{PERMISSION_LABELS[value]}</option>
              ))}
            </select>
          </label>
          <div className="settings-field">
            CLI 실행 파일
            <span className="integration-path">
              <input
                aria-label="테스트 CLI 실행 파일"
                className="path-text"
                value={custom.agentPath ?? ''}
                placeholder="저장된 설정대로 찾기"
                spellCheck={false}
                onChange={(e) => test.setOverride(key, { agentPath: e.target.value })}
              />
              {/* WSL repo의 실행 파일은 WSL 안의 경로라 Windows 대화상자로 고를 수 없다 */}
              {!wslRepo && (
                <button type="button" className="settings-secondary" aria-label="실행 파일 찾아보기" title="실행 파일 찾아보기" onClick={() => void browse()}>
                  <IconFolder />
                </button>
              )}
            </span>
          </div>
        </div>
        {/* 고칠 때 가장 자주 넣는 값은 지금 잡히는 파일이다 — 치지 않고 눌러 넣는다 */}
        {found?.executable && found.executable !== agentPath && (
          <p className="settings-hint">
            저장된 설정으로는{' '}
            <button type="button" className="integration-found path-text" title="이 경로를 칸에 넣기" onClick={() => test.setOverride(key, { agentPath: found.executable })}>
              {found.executable}
            </button>
            {' '}가 잡힙니다.
          </p>
        )}
        {found && !found.ok && !agentPath && <p className="settings-warning">저장된 설정으로는 실행 파일을 찾지 못합니다 — {found.reason}</p>}
        {pickError && <p className="form-error" role="alert">{pickError}</p>}
        {wslRepo && <p className="settings-hint">WSL repo의 실행 파일은 WSL 안의 경로로 적습니다.</p>}
        {customized && (
          <button type="button" className="settings-secondary" onClick={() => test.resetOverrides(key)}>저장된 설정으로 되돌리기</button>
        )}
      </fieldset>
      {blocked && <p className="form-error" role="alert">{blocked}</p>}
      <div className="cli-test-actions">
        {busy ? (
          <button type="button" disabled={!report?.runId || report.stopping} onClick={() => void test.cancel()}>
            {report?.stopping ? '중지 중…' : '중지'}
          </button>
        ) : (
          <button type="button" disabled={!!blocked || saving || !cwd || !workspaceId} onClick={() => {
            if (workspaceId && cwd) void test.start({
              workspaceId, agentKind: agent, model, effort, permission, cwd, context: [], userPrompt: TEST_PROMPT
            }, workspace?.name ?? '홈 대화', agentPath)
          }}>연동 테스트 시작</button>
        )}
        {report && (
          <span className="settings-actions">
            <CopyButton text={log} label="진단 로그 복사" display="진단 로그 복사" />
            {report.error && <CopyButton text={report.error} label="오류 복사" display="오류 복사" />}
          </span>
        )}
        <strong role="status" className={'cli-test-status' + (report?.error ? ' is-error' : '')}>{status}</strong>
      </div>
      {report && <div className="cli-test-path">{report.scope} · {AGENT_LABELS[shownAgent]} · {report.input.cwd}</div>}
      <ol className="integration-steps">
        {steps.map(({ stage, label, state, took }) => (
          <li key={stage} data-state={state}><span>{label}</span><strong>{state}{took && ' · ' + took}</strong></li>
        ))}
      </ol>
      {report?.stopError && <p role="alert" className="form-error">{report.stopError}</p>}
      {report?.error && <p role="alert" className="form-error cli-test-error">{report.error}</p>}
      {warnings.map((w) => <p key={w} role="alert" className="settings-warning cli-test-error">경고 · {w}</p>)}
      {report?.answer && <p className="cli-test-path"><strong>받은 응답</strong>　{report.answer}</p>}
      {report && (
        <details className="integration-log">
          <summary>진단 로그 · 공유 전 경로와 민감한 정보를 확인하세요</summary>
          <pre>{log}</pre>
        </details>
      )}
    </>
  )
}
