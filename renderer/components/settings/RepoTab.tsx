import { useEffect } from 'react'
import type { AgentEnv, Repo, WslDistros } from '@shared/models'
import { isWslUnc } from '@shared/wslPath'
import { describeWslPath, isKnownDistro } from '../../agentEnv'

/** repo 한 줄의 편집 중인 값. 초안 state는 SettingsPanel이 쥔다 (spec FR-11) */
export interface RepoDraft {
  name: string
  path: string
  description: string
  /** claude 실행 환경 (docs/sdlc/wsl-support/ FR-5) */
  agentEnv: AgentEnv
  /** 맡긴 이슈의 worktree를 만든 뒤 돌릴 명령 (docs/sdlc/delegated-issues/ FR-34). 빈 글은 "없음"이다 */
  setupCommand: string
}

/**
 * 설정 화면의 repo 탭. 등록된 repo의 이름·경로·설명을 고친다 (spec FR-8).
 *
 * **state를 갖지 않는다.** 초안·오류·저장 중 여부는 전부 prop이다 — 탭을 옮기면 이
 * 컴포넌트는 언마운트되고, 그때 입력이 사라지지 않으려면 값이 부모에 있어야 한다.
 */
export function RepoTab({ repos, drafts, errors, busyId, wsl, onChange, onSave, focusRepoId, onFocused }: {
  repos: Repo[]
  drafts: Record<string, RepoDraft>
  errors: Record<string, string>
  busyId: string | null
  /** 설치된 WSL 배포판 (wsl-support FR-4). 아직 못 받았으면 null, `supported`가 false면 라디오를 그리지 않는다 */
  wsl: WslDistros | null
  onChange: (id: string, patch: Partial<RepoDraft>) => void
  onSave: (id: string) => void
  /** WSL 탭의 `repo 탭에서 열기`가 고른 repo (docs/sdlc/wsl-repo-setup/ FR-9) — 그 덩어리를 들여와 포커스를 준다 */
  focusRepoId: string | null
  /** 포커스를 준 뒤 부른다 — 부모가 치워야 탭을 다시 열 때마다 같은 자리로 끌려가지 않는다 */
  onFocused: () => void
}) {
  // 상태가 아니라 한 번의 동작이다 — 포커스를 주고 곧바로 치운다. 실행 환경(라디오)이 그 repo에서 바꾸러 온 값이고,
  // 라디오가 없으면(WSL을 쓸 수 없다) 이름 칸이다.
  useEffect(() => {
    if (!focusRepoId) return
    const block = document.getElementById(repoBlockId(focusRepoId))
    if (block) {
      block.scrollIntoView?.({ block: 'start' })
      const target = block.querySelector<HTMLInputElement>('input[type="radio"]:checked') ?? block.querySelector<HTMLInputElement>('input')
      target?.focus()
    }
    onFocused()
  }, [focusRepoId, onFocused])

  if (repos.length === 0) {
    return <p className="settings-hint">등록된 repo가 없습니다. 사이드바의 repo 등록에서 등록합니다.</p>
  }
  return (
    <>
      <p className="settings-hint">
        경로는 실행의 작업 디렉토리이자 skill·agent를 훑는 자리입니다. 바꾸면 그 아래 asset이 새
        경로로 따라갑니다.
      </p>
      {repos.map((r) => {
        const draft = drafts[r.id]
        if (!draft) return null
        const error = errors[r.id]
        // 경로가 바뀌는 중인지 — 저장 전에 알려야 한다. 세션은 특정 디렉토리에서 만든
        // 것이라(전체 설계 §362) 옛 대화를 이어가면 다른 곳을 가리키게 된다.
        const pathChanging = draft.path.trim() !== r.path
        return (
          <div key={r.id} id={repoBlockId(r.id)} className="settings-repo">
            <h3>{r.name}</h3>
            {error && <div role="alert" className="form-error">{error}</div>}
            <label className="settings-field">
              이름
              <input
                aria-label={`${r.name} 이름`}
                value={draft.name}
                onChange={(e) => onChange(r.id, { name: e.target.value })}
              />
            </label>
            <label className="settings-field">
              경로
              <input
                aria-label={`${r.name} 경로`}
                value={draft.path}
                onChange={(e) => onChange(r.id, { path: e.target.value })}
              />
            </label>
            <label className="settings-field">
              설명
              <input
                aria-label={`${r.name} 설명`}
                value={draft.description}
                onChange={(e) => onChange(r.id, { description: e.target.value })}
              />
            </label>
            {pathChanging && (
              <p className="settings-warning">
                경로를 바꾸면 이 repo에서 <strong>이어가던 대화</strong>는 다른 디렉토리를 가리키게
                됩니다. 옛 경로에서 만든 세션은 새 경로에서 이어지지 않을 수 있습니다.
              </p>
            )}
            {/* claude 실행 환경 (docs/sdlc/wsl-support/ FR-6). Windows에서만 — 다른 OS에서는 저장도 거부된다(FR-4). */}
            {wsl?.supported && (
              <AgentEnvField repo={r} draft={draft} distros={wsl.distros} onChange={(agentEnv) => onChange(r.id, { agentEnv })} />
            )}
            {/* worktree 준비 명령 (docs/sdlc/delegated-issues/ FR-34). WSL repo는 맡길 수 없어 칸이 없다 —
                실행 환경을 WSL로 고치는 중이어도 마찬가지다(저장하면 쓸 일이 없는 값이다). */}
            {r.agentEnv !== 'wsl' && draft.agentEnv !== 'wsl' && (
              <>
                <label className="settings-field">
                  worktree 준비 명령
                  <input
                    aria-label={`${r.name} worktree 준비 명령`}
                    className="path-text"
                    value={draft.setupCommand}
                    placeholder="예: pnpm install --frozen-lockfile"
                    onChange={(e) => onChange(r.id, { setupCommand: e.target.value })}
                  />
                </label>
                <p className="settings-hint">
                  맡긴 이슈의 worktree를 새로 만든 직후, 그 폴더에서 셸로 한 번 돌립니다. worktree에는 node_modules 같은
                  무시된 파일이 없어, 의존성을 깔아야 테스트가 도는 repo에서 씁니다. 실패하면 그 맡김은 막힘이 됩니다.
                  명령은 <span className="path-text">ONE_DESK_REPO_PATH</span> · <span className="path-text">ONE_DESK_WORKTREE_PATH</span> ·{' '}
                  <span className="path-text">ONE_DESK_ISSUE_ID</span>를 환경 변수로 받습니다.
                </p>
              </>
            )}
            <button
              type="button"
              disabled={busyId !== null}
              aria-label={`${r.name} 저장`}
              onClick={() => onSave(r.id)}
            >
              저장
            </button>
          </div>
        )
      })}
    </>
  )
}

/** repo 덩어리의 DOM id — WSL 탭의 바로가기가 찾는다 */
function repoBlockId(repoId: string): string {
  return `settings-repo-${repoId}`
}

/**
 * `claude 실행 환경` 라디오와 그 아래 안내 (FR-6). WSL이면 경로의 파싱 결과(배포판 · Linux 경로)나 거부 문구, 목록에 없는
 * 배포판이면 경고(저장은 막지 않는다 — 잠시 꺼져 있을 수 있다). host인데 WSL 폴더면 Windows의 claude가 돈다고 안내한다.
 */
function AgentEnvField({ repo, draft, distros, onChange }: {
  repo: Repo
  draft: RepoDraft
  distros: string[]
  onChange: (agentEnv: AgentEnv) => void
}) {
  const parsed = draft.agentEnv === 'wsl' ? describeWslPath(draft.path) : null
  const unknownDistro = parsed?.ok === true && !isKnownDistro(distros, parsed.distro)
  return (
    <>
      <fieldset className="settings-radios" role="radiogroup" aria-label={`${repo.name} claude 실행 환경`}>
        <legend>claude 실행 환경</legend>
        {(['host', 'wsl'] as const).map((value) => (
          <label key={value} className="settings-radio">
            <input
              type="radio"
              name={`agent-env-${repo.id}`}
              value={value}
              checked={draft.agentEnv === value}
              onChange={() => onChange(value)}
            />
            {value === 'host' ? 'Windows' : 'WSL'}
          </label>
        ))}
      </fieldset>
      {parsed && (parsed.ok
        ? <p className="settings-hint path-text">배포판 {parsed.distro} · {parsed.linuxPath}</p>
        : <p className="settings-warning">{parsed.reason}</p>)}
      {unknownDistro && (
        <p className="settings-warning">이 배포판이 wsl --list에 없습니다 — 꺼져 있거나 이름이 다를 수 있습니다.</p>
      )}
      {draft.agentEnv === 'host' && isWslUnc(draft.path) && (
        <p className="settings-hint">
          WSL 폴더입니다 — Windows의 claude가 이 경로에서 돕니다. WSL 안의 claude를 쓰려면 실행 환경을 바꾸세요.
        </p>
      )}
    </>
  )
}
