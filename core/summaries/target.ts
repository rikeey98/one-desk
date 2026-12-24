import type { AgentKind, SummarySettings } from '@shared/models'

/** 요약 한 번을 누가 어느 모델로 쓰나. claude는 모델이 늘 있고, OpenCode의 null은 "CLI의 기본 모델"이다 */
export type SummaryTarget =
  | { agentKind: 'claude-code'; model: string }
  | { agentKind: 'opencode'; model: string | null }

/**
 * 무엇으로 요약하나 (`docs/sdlc/inbox-summary/` FR-19). 판정은 여기 한 자리다.
 *
 * `same`은 개정 전의 동작 그대로다 — 그 대화를 한 agent가 쓰고, OpenCode는 그 대화가 속한 workspace의 기본 모델이다.
 * **`same`에서는 OpenCode 요약 모델을 보지 않는다** — 그때는 화면에 칸이 없어, 보이지 않는 값이 결과를 바꾸게 된다.
 */
export function summaryTargetOf(
  settings: SummarySettings, conversationAgent: AgentKind, workspaceOpencodeModel: string | null
): SummaryTarget {
  const agentKind = settings.agent === 'same' ? conversationAgent : settings.agent
  if (agentKind === 'claude-code') return { agentKind, model: settings.claudeModel }
  const chosen = settings.agent === 'opencode' ? settings.opencodeModel.trim() : ''
  return { agentKind, model: chosen !== '' ? chosen : workspaceOpencodeModel }
}
