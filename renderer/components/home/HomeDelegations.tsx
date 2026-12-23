import type { HomeDelegations as Counts } from '@shared/models'
import { DELEGATION_PHASE_LABELS } from '../../delegationPhase'

/**
 * 홈의 `맡긴 일` 한 줄 (`docs/sdlc/delegated-issues/` FR-41) — 수만 보인다. 누르는 것은 할 일 줄이다. 맡긴 것이 하나도 없으면
 * 줄이 없다. 기다리는 것이 돌지 않는 까닭(`notes`)이 있으면 그 아래에 선다 — 맡겨 놓고 왜 안 도는지 모르는 일이 없게.
 */
export function HomeDelegations({ delegations }: { delegations: Counts }) {
  const counts: Array<[string, number]> = [
    [DELEGATION_PHASE_LABELS.queued, delegations.queued],
    [DELEGATION_PHASE_LABELS.preparing, delegations.preparing],
    [DELEGATION_PHASE_LABELS.running, delegations.running],
    [DELEGATION_PHASE_LABELS['needs-answer'], delegations.needsAnswer],
    [DELEGATION_PHASE_LABELS.review, delegations.review],
    [DELEGATION_PHASE_LABELS.blocked, delegations.blocked]
  ]
  if (counts.every(([, n]) => n === 0)) return null
  return (
    <section className="home-card home-delegations" aria-labelledby="home-delegations-head">
      <header className="home-card-head">
        <h2 id="home-delegations-head">맡긴 일</h2>
        <span className="home-delegation-counts">
          {counts.filter(([, n]) => n > 0).map(([label, n]) => (
            <span key={label} className="home-delegation-count">{label} <span className="group-count">{n}</span></span>
          ))}
        </span>
      </header>
      {delegations.notes.length > 0 && (
        <ul className="home-delegation-notes" aria-label="맡긴 일이 돌지 않는 까닭">
          {delegations.notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
    </section>
  )
}
