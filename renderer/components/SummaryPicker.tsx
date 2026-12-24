import { useState } from 'react'
import { AGENT_KINDS, AGENT_LABELS } from '../agents'
import { ModelField } from './ModelField'
import type { AgentKind, SummaryAgent, SummarySettings } from '@shared/models'

const MODEL_KEY: Record<AgentKind, 'claudeModel' | 'opencodeModel'> = {
  'claude-code': 'claudeModel', opencode: 'opencodeModel'
}

/**
 * 고른 agent의 요약 모델. 자유 입력이라 한 글자마다 저장하지 않는다 — Enter나 포커스가 떠날 때 저장한다.
 * `ModelField`는 그대로 쓴다(제안 목록과 placeholder가 설정 화면과 같다) — 저장하는 때만 감싼 요소가 듣는다.
 */
function SummaryModel({ agentKind, saved, onCommit }: { agentKind: AgentKind; saved: string; onCommit: (model: string) => void }) {
  const [draft, setDraft] = useState(saved)
  const [seen, setSeen] = useState(saved)
  // 저장된 값이 바뀌면(다듬어 돌아왔거나 기본값으로 되돌아갔다) 칸이 따라간다
  if (seen !== saved) {
    setSeen(saved)
    setDraft(saved)
  }
  const commit = () => { if (draft.trim() !== saved) onCommit(draft.trim()) }
  return (
    <span
      className="inbox-summary-model"
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit() } }}
    >
      <ModelField agentKind={agentKind} label="요약 모델" value={draft} onChange={setDraft} compact />
    </span>
  )
}

/**
 * 인박스 요약을 누가 어느 모델로 쓰나 (docs/sdlc/inbox-summary/ FR-17·18·22). state는 모델 칸의 초안뿐이다.
 *
 * `대화의 agent`가 기본이고 그때는 모델 칸이 없다 — claude는 설정 앱 탭의 `요약 모델`, OpenCode는 그 대화의 workspace 기본
 * 모델로 돈다. agent를 하나로 고르면 모든 대화의 지시와 답이 그 agent의 provider로 넘어가므로 그렇다고 말한다.
 */
export function SummaryPicker({ settings, onChange }: { settings: SummarySettings; onChange: (next: SummarySettings) => void }) {
  const fixed = settings.agent === 'same' ? null : settings.agent
  return (
    <div className="inbox-summary-picker" role="group" aria-label="요약에 쓸 agent와 모델">
      <select
        aria-label="요약 agent"
        value={settings.agent}
        onChange={(e) => onChange({ ...settings, agent: e.target.value as SummaryAgent })}
      >
        <option value="same">대화의 agent</option>
        {AGENT_KINDS.map((kind) => <option key={kind} value={kind}>{AGENT_LABELS[kind]}</option>)}
      </select>
      {fixed && (
        <SummaryModel
          key={fixed}
          agentKind={fixed}
          saved={settings[MODEL_KEY[fixed]]}
          onCommit={(model) => onChange({ ...settings, [MODEL_KEY[fixed]]: model })}
        />
      )}
      {fixed && (
        <span className="inbox-summary-warning">모든 대화의 지시와 답을 {AGENT_LABELS[fixed]}에 보냅니다</span>
      )}
    </div>
  )
}
