import type { AgentProbes, AgentStatuses, HomeSetup as Setup, Workspace } from '@shared/models'
import { AGENT_KINDS, AGENT_LABELS } from '../../agents'
import { AgentStatusRow, wslAgentLabel } from '../AgentStatusList'
import type { CliReadiness } from '../../home/setup'
import { IconCheck } from '../icons'

/**
 * 처음 켰을 때 (`docs/sdlc/home/` FR-14~16) — 준비 단계 셋. 끝난 단계는 한 줄로 접힌다. 단계마다 가는 곳은 **이미 있는 자리**다:
 * ① 사이드바의 workspace 추가 폼 ② 사이드바의 repo 등록 폼(폼을 둘 두지 않는다 — WSL 버튼·폴더 선택이 거기 있다) ③ 설정 실행 탭.
 * CLI 칸은 설정 실행 탭·WSL 탭과 **같은 `AgentStatusRow`·같은 데이터**다 — 세 번째로 그리는 자리.
 *
 * 버튼 이름은 사이드바 폼의 `repo 등록`·`추가`·`폴더 선택`을 부분 문자열로 품지 않는다(NFR-3 — 같은 화면에 선다).
 */
export function HomeSetup({
  setup, cli, workspaces, statuses, probes, probing,
  onFocusWorkspaceAdd, onOpenRepoForm, onRefreshCli, onOpenSettings
}: {
  setup: Setup
  cli: CliReadiness
  workspaces: Workspace[]
  statuses: AgentStatuses | null
  probes: AgentProbes | null
  probing: boolean
  onFocusWorkspaceAdd: () => void
  onOpenRepoForm: () => void
  onRefreshCli: () => void
  onOpenSettings: () => void
}) {
  return (
    <section className="home-setup" aria-label="홈">
      <section className="home-card home-setup-steps" aria-labelledby="home-setup-head">
        <header className="home-card-head">
          <h2 id="home-setup-head">시작하기</h2>
          <span className="home-card-meta">셋이 끝나면 여기에 할 일을 적습니다</span>
        </header>
        <ol className="home-steps">
          <Step n={1} done={setup.workspace} title="워크스페이스 만들기" doneLabel={workspaces.map((w) => w.name).join(' · ')}>
            <p>일(회사 · 개인 프로젝트)을 가르는 가장 큰 단위입니다. 이름 하나면 됩니다.</p>
            <button type="button" className="home-primary" onClick={onFocusWorkspaceAdd}>워크스페이스 만들기</button>
          </Step>
          <Step n={2} done={setup.repo} title="폴더 연결하기" doneLabel="연결했습니다" disabled={!setup.workspace}>
            <p>agent가 작업할 git 폴더를 workspace에 등록합니다. WSL 안의 폴더도 됩니다.</p>
            <button type="button" className="home-primary" disabled={!setup.workspace} onClick={onOpenRepoForm}>폴더 연결하기</button>
          </Step>
          <Step n={3} done={cli === 'ready'} title="CLI 확인" doneLabel="로그인된 CLI가 있습니다" disabled={!setup.workspace || !setup.repo}>
            <p>Claude Code나 OpenCode 중 하나가 설치되고 로그인돼 있어야 합니다. 설정 화면의 CLI 상태와 같은 판정입니다.</p>
            {/* ①·②가 끝나야 묻는다(FR-15) — 그전에는 줄 대신 안내 한 줄 */}
            {setup.workspace && setup.repo
              ? (
                <ul className="settings-status" aria-label="CLI 상태">
                  {AGENT_KINDS.map((kind) => (
                    <AgentStatusRow key={kind} label={AGENT_LABELS[kind]} status={statuses?.[kind] ?? null} probe={probes?.[kind] ?? null} busy={probing} />
                  ))}
                  {(statuses?.wsl || probes?.wsl) && (
                    <AgentStatusRow label={wslAgentLabel(statuses?.wsl?.distro ?? probes?.wsl?.distro ?? '')} status={statuses?.wsl ?? null} probe={probes?.wsl ?? null} busy={probing} />
                  )}
                </ul>
              )
              : <p className="home-row-faint">워크스페이스를 만들고 폴더를 연결하면 확인합니다.</p>}
            <div className="home-step-actions">
              <button type="button" disabled={!setup.workspace || !setup.repo || probing} onClick={onRefreshCli}>다시 확인</button>
              <button type="button" onClick={onOpenSettings}>설정에서 경로 지정</button>
            </div>
          </Step>
        </ol>
      </section>
    </section>
  )
}

function Step({ n, done, title, doneLabel, disabled = false, children }: {
  n: number
  done: boolean
  title: string
  doneLabel: string
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <li className={done ? 'home-step home-step-done' : disabled ? 'home-step home-step-disabled' : 'home-step'} aria-current={!done && !disabled ? 'step' : undefined}>
      <span className="home-step-num" aria-hidden="true">{done ? <IconCheck /> : n}</span>
      <div className="home-step-body">
        <h3>{title}{done && <span className="home-step-done-label">{doneLabel}</span>}</h3>
        {!done && children}
      </div>
    </li>
  )
}
