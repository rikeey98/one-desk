import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useClient } from '../../client/ClientProvider'
import { ConversationList } from '../ConversationList'
import { Transcript, type TranscriptExtras } from '../Transcript'
import { useConversationDesk } from '../../hooks/useConversationDesk'
import { useDelegations } from '../../hooks/useDelegations'
import { useDispatchTargets } from '../../hooks/useDispatchTargets'
import { useProposals } from '../../hooks/useProposals'
import { useResend } from '../../hooks/useResend'
import { useRuns } from '../../hooks/useRuns'
import { useTaskProposals } from '../../hooks/useTaskProposals'
import { hidesAnswer, taskRow, type RowContext } from '../../home/taskRows'
import { draftKeyOf } from '../../store/drafts'
import { HomeComposer, type HandedTask } from './HomeComposer'
import { TaskRows } from './TaskRows'
import type { DelegationModel, HomeConversationPlace, Repo } from '@shared/models'

/** 홈에 온 일회성 지시 — 빈 첫 화면으로 갈지, 어느 홈 대화를 열지. 홈이 쓰면 치운다 */
export type HomeRequest = { kind: 'new' } | { kind: 'open'; conversationId: string }

const NO_REPOS: Repo[] = []

/**
 * 홈 — 입력칸 하나로 시작해 보내면 그 자리가 대화가 된다 (`docs/sdlc/home-dispatch/dispatch-spec.md`). 홈 대화의 agent는 모든 워크스페이스를
 * 읽기만 하고, 할 일을 적으면 어느 repo의 일인지 줄로 제안한다. 맡기는 것은 사람이 누른 버튼이다.
 */
export function HomeScreen({ place, request, onRequestConsumed, listSlot, reviewCount, onOpenInbox, onOpenIssue, onOpenSettings }: {
  place: HomeConversationPlace
  request: HomeRequest | null
  onRequestConsumed: () => void
  /** 사이드바의 대화 목록 자리. 접힌 사이드바에는 없고, 그때는 목록도 없다 (FR-6) */
  listSlot: HTMLElement | null
  /** 인박스 배지와 같은 수 (FR-3) */
  reviewCount: number
  onOpenInbox: () => void
  onOpenIssue: (workspaceId: string, issueId: string) => void
  onOpenSettings: () => void
}) {
  const client = useClient()
  const homeId = place.workspace.id
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // 첫 화면과 보낸 직후에만 입력칸에 포커스를 준다. 목록에서 대화를 고를 때는 뺏지 않는다. `new`는 첫 화면이 그려질 때까지 기다린다 —
  // 지시가 온 커밋에는 아직 옛 대화의 입력칸이 서 있다
  const wantFocus = useRef<'new' | 'any' | null>(request?.kind === 'open' ? null : 'new')
  const { runs, error: runsError } = useRuns(homeId)
  const [handed, setHanded] = useState<HandedTask | null>(null)

  const desk = useConversationDesk({
    workspaceId: homeId, runs, repos: NO_REPOS, selectedRepoId: null,
    focusConversationId: request?.kind === 'open' ? request.conversationId : null,
    focusNew: request?.kind === 'new',
    onFocusConsumed: () => { if (request?.kind === 'new') wantFocus.current = 'new'; onRequestConsumed() },
    onReveal: () => setHanded(null),
    onStarted: () => { wantFocus.current = 'any' }
  })
  const { shown, isNew } = desk
  const draftKey = draftKeyOf(shown?.id ?? null, homeId)

  // 매 렌더 본다 — 보낸 대화가 목록에 들어와 입력칸이 갈아끼워진 뒤에 줘야 한다
  useEffect(() => {
    if (wantFocus.current === null || (wantFocus.current === 'new' ? !isNew : shown === null && !isNew)) return
    wantFocus.current = null
    inputRef.current?.focus()
  })

  // undefined는 아직 읽는 중이다 — null(정하지 않았다)로 치고 보내면 대화가 다른 CLI에 매인다
  const [model, setModel] = useState<DelegationModel | null | undefined>(undefined)
  const [modelError, setModelError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    client.settings.homeModel().then(
      (setting) => { if (alive) setModel(setting.effective) },
      (err: unknown) => {
        if (!alive) return
        setModel(null)
        setModelError(err instanceof Error ? err.message : String(err))
      }
    )
    return () => { alive = false }
  }, [client])

  const dispatch = useDispatchTargets()
  // 첫 화면에는 줄이 없다 — 대화를 볼 때만 모든 워크스페이스의 맡김을 읽는다
  const { byIssue } = useDelegations(null, shown !== null)
  const tasks = useTaskProposals(homeId, shown?.id ?? null)
  const context = useMemo<RowContext>(() => ({
    targets: dispatch.targets ?? { blocked: null, repos: [] }, delegated: byIssue, repoReasons: dispatch.reasons
  }), [dispatch.targets, dispatch.reasons, byIssue])
  // git이 답할 까닭은 줄이 고른 repo만 묻는다 (plan §0의 11)
  const { ask } = dispatch
  const pickedRepos = [...new Set(tasks.proposals.filter((p) => p.status === 'pending')
    .flatMap((p) => taskRow(p, tasks.edits[p.id] ?? {}, context).target?.repoId ?? []))].join('\n')
  useEffect(() => { for (const repoId of pickedRepos.split('\n')) if (repoId) ask(repoId) }, [ask, pickedRepos])

  const { proposals: waiting } = useProposals(homeId)
  const waitingCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const p of waiting) counts.set(p.rootRunId, (counts.get(p.rootRunId) ?? 0) + 1)
    return counts
  }, [waiting])

  const { error: resendError, resend } = useResend(shown?.id ?? null, desk.started)
  const ofRun = (runId: string) => tasks.proposals.filter((p) => p.runId === runId)
  const extras: TranscriptExtras = {
    below: (run) => {
      const proposals = ofRun(run.id)
      return proposals.length === 0 ? null : (
        <TaskRows proposals={proposals} desk={tasks} context={context} onOpenIssue={onOpenIssue} onOpenSettings={onOpenSettings} onFocusLost={() => inputRef.current?.focus()} />
      )
    },
    hidesAnswer: (run, answer) => hidesAnswer(answer, ofRun(run.id).length),
    version: `${tasks.proposals.length}`
  }

  const error = desk.actionError ?? runsError ?? tasks.error ?? dispatch.error ?? modelError ?? resendError
  const composer = (
    <HomeComposer
      // 대화가 바뀌면 새로 시작한다 — 고른 repo와 오류를 다른 대화로 들고 가지 않는다. 쓰던 글은 초안 스토어가 쥔다
      key={draftKey}
      place={place}
      conversation={shown}
      draftKey={draftKey}
      model={model ?? null}
      // 방금 만든 대화가 목록에 오기 전에 또 보내면 대화가 둘이 된다
      canSend={model !== undefined && (isNew || shown !== null)}
      dispatch={dispatch}
      inputRef={inputRef}
      onStarted={desk.started}
      onHanded={(task) => { setHanded(task); wantFocus.current = 'any' }}
      onCancel={(runId) => void desk.cancel(runId)}
      onOpenSettings={onOpenSettings}
    />
  )
  const handedLine = <div role="status">{handed && (
    <button type="button" className="home-line" onClick={() => onOpenIssue(handed.workspaceId, handed.issueId)}>
      {handed.delegated ? '맡겼습니다' : '이슈로 만들었습니다'} · {handed.label}
    </button>
  )}</div>

  return (
    <section className={shown ? 'home-screen home-screen-talk' : 'home-screen'} aria-label="홈">
      {/* 지난 대화가 없으면 목록도 없다 — 처음 켠 사람에게는 입력칸 하나다 */}
      {listSlot && runs.length > 0 && createPortal(
        <ConversationList {...desk.list} onClearFilter={() => {}} repoNames={false} proposalCounts={waitingCounts} />, listSlot
      )}
      {error && <div role="alert" className="form-error">{error}</div>}
      {shown && (
        <Transcript conversation={shown} onCancel={(runId) => void desk.cancel(runId)} onResend={resend} onAnswer={() => inputRef.current?.focus()} extras={extras} />
      )}
      <div className="home-bottom">
        {shown && handedLine}
        {composer}
        {!shown && handedLine}
        {!shown && !handed && reviewCount > 0 && (
          <button type="button" className="home-line" onClick={onOpenInbox}>확인할 일 {reviewCount}개</button>
        )}
      </div>
    </section>
  )
}
