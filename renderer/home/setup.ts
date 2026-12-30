import type { AgentProbes, AgentStatuses, HomeSetup } from '@shared/models'

/** CLI 칸의 판정 — 설정 화면 실행 탭과 같은 데이터에서 센다 (home FR-15) */
export type CliReadiness = 'ready' | 'pending' | 'none'

/**
 * 어느 하나가 실행 파일 · 인증 · 모델까지 통과했는가 (spec §0 — OpenCode만 준비돼도 끝). 모델 칸이 `skipped`인 것은
 * opencode(관측 수단이 없다)이므로 인증까지로 친다.
 *
 * `none`은 **못 쓰는 것이 확실할 때만**이다: 실행 파일이 하나도 없거나, 있는 것이 전부 로그인되지 않았다. 인증을 확인하지 못했거나 모델
 * 이름을 못 얻은 것은 `pending`이다 — 홈의 입력칸이 이 판정에 걸려 있어(`needsSetup`), 확인 실패를 막힌 것으로 치면 멀쩡히 도는
 * CLI를 두고 입력칸이 사라진다.
 */
export function cliReadinessOf(statuses: AgentStatuses | null, probes: AgentProbes | null): CliReadiness {
  if (statuses === null) return 'pending'
  const kinds = (['claude-code', 'opencode', 'wsl'] as const).filter((k) => statuses[k]?.ok === true)
  if (kinds.length === 0) return 'none'
  if (probes === null) return 'pending'
  const found = kinds.map((k) => probes[k])
  if (found.some((p) => p?.auth.state === 'ok' && (p.model.state === 'resolved' || p.model.state === 'skipped'))) return 'ready'
  return found.every((p) => p?.auth.state === 'none') ? 'none' : 'pending'
}

/**
 * 입력칸 대신 준비 화면을 세울 때인가 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-9a). CLI 판정이 아직 오지 않은 것(`pending`)은 막힌 것이
 * 아니다 — 앱을 켤 때마다 1~2초 동안 준비 화면이 섰다 사라지면 결함으로 보인다. 홈 대화가 이미 있으면 CLI가 막혀도 세우지 않는다: 지난 대화를
 * 가리고, 까닭은 보낼 때 실행이 말한다.
 */
export function needsSetup(setup: HomeSetup, cli: CliReadiness): boolean {
  return !setup.workspace || !setup.repo || (cli === 'none' && !setup.conversation)
}
