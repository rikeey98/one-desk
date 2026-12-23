import { useState } from 'react'
import {
  SOURCE_ORDER, KIND_ORDER, PRIORITY_ORDER,
  SOURCE_LABELS, KIND_LABELS, PRIORITY_LABELS
} from '../issueAxes'
import { RepoTags } from './RepoTags'
import type { Issue, IssueSource, IssueKind, IssuePriority, Repo } from '@shared/models'

export interface TriagePick {
  source: IssueSource
  kind: IssueKind
  priority: IssuePriority
  /** 설계 §4: repo 태그는 **선택이다.** 비어 있으면 workspace 공통이다. */
  repoIds: string[]
}

/**
 * 훑기 카드 한 장. 이슈 상세를 여는 바로 그 자리에 뜬다 (설계 §4).
 *
 * **seenAt을 찍지 않는다.** 분류와 열람은 다른 행위다 — 훑어서 `언젠가`로 분류한
 * 이슈는 분류는 됐지만 손대지는 않은 상태이고, 방치 시계는 계속 가야 한다.
 * 축을 찍었다는 이유로 시계가 리셋되면 훑기가 방치를 감추는 도구가 된다.
 */
export function TriageCard({ issue, repos, position, total, onDone, onSkip }: {
  issue: Issue
  repos: Repo[]
  /** 1부터 센다 */
  position: number
  total: number
  /**
   * `delegate`가 참이면 정리한 뒤 이 이슈를 맡긴다 (`docs/sdlc/delegated-issues/` FR-40). 맡길 수 없으면 부르는 쪽이 그 까닭을
   * 보이고 넘어가지 않는다 — 축은 이미 저장됐다.
   */
  onDone: (pick: TriagePick, options: { delegate: boolean }) => void
  onSkip: () => void
}) {
  const [source, setSource] = useState<IssueSource | null>(issue.source)
  const [kind, setKind] = useState<IssueKind | null>(issue.kind)
  const [priority, setPriority] = useState<IssuePriority | null>(issue.priority)
  const [repoIds, setRepoIds] = useState<string[]>(issue.repoIds)
  // 카드마다 끈 채로 시작한다 — 켠 것이 다음 이슈로 따라가면 읽지 않은 이슈를 맡기게 된다
  const [delegate, setDelegate] = useState(false)

  // **repoIds는 이 조건에 넣지 않는다.** 설계 §4가 repo 태그를 선택으로 둔 것은
  // 태그 없음이 곧 "workspace 공통"이기 때문이다 — 요구하면 공통 이슈를 훑을 수 없다.
  // 셋이 다 찍혀야 넘어간다. 부분만 찍고 넘어가면 triagedAt이 안 찍혀
  // 그 이슈가 대기열에 그대로 남는다 (설계 §3의 파생 규칙과 짝을 이룬다).
  const complete = source !== null && kind !== null && priority !== null

  return (
    <div className="triage-card">
      <div className="triage-position">{total}건 중 {position}번째</div>
      <h3 className="triage-title">{issue.title}</h3>

      <AxisRow label="출처" values={SOURCE_ORDER} labels={SOURCE_LABELS}
        picked={source} onPick={setSource} />
      <AxisRow label="성격" values={KIND_ORDER} labels={KIND_LABELS}
        picked={kind} onPick={setKind} />
      <AxisRow label="급함" values={PRIORITY_ORDER} labels={PRIORITY_LABELS}
        picked={priority} onPick={setPriority} />
      <RepoTags repos={repos} picked={repoIds} onChange={setRepoIds} />

      <div className="triage-actions">
        <button type="button" onClick={onSkip}>건너뛰기</button>
        <button
          type="button"
          className={delegate ? 'triage-pick triage-picked' : 'triage-pick'}
          aria-pressed={delegate}
          title="다음을 누르면 정리한 뒤 이 이슈를 앱에 맡깁니다"
          onClick={() => setDelegate((on) => !on)}
        >
          정리하고 맡기기
        </button>
        <button
          type="button"
          disabled={!complete}
          onClick={() => { if (complete) onDone({ source, kind, priority, repoIds }, { delegate }) }}
        >
          다음
        </button>
      </div>
    </div>
  )
}

function AxisRow<T extends string>({ label, values, labels, picked, onPick }: {
  label: string
  values: readonly T[]
  labels: Record<T, string>
  picked: T | null
  onPick: (value: T) => void
}) {
  return (
    <div className="triage-row">
      <span className="triage-row-label">{label}</span>
      {values.map((value) => (
        <button
          key={value}
          type="button"
          className={picked === value ? 'triage-pick triage-picked' : 'triage-pick'}
          aria-pressed={picked === value}
          onClick={() => onPick(value)}
        >
          {labels[value]}
        </button>
      ))}
    </div>
  )
}
