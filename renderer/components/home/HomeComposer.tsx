import { useEffect, useState, type KeyboardEvent, type RefObject } from 'react'
import { useClient } from '../../client/ClientProvider'
import { ComposerNotices, composerStateOf } from '../ComposerNotices'
import { IconSend, IconStop } from '../icons'
import { useDraftPrompt } from '../../hooks/useDraftPrompt'
import type { useDispatchTargets } from '../../hooks/useDispatchTargets'
import { BLOCKED_TEXT, autoOffNote, reasonOf, splitTask, targetLabel } from '../../home/taskRows'
import { NO_HISTORY, historyOf, stepHistory } from '../../promptHistory'
import { runShortcutLabel } from '../../shortcut'
import { isBlankDraft } from '../../store/drafts'
import { RepoPick } from './RepoPick'
import type { Conversation } from '../../conversation'
import type { DelegationModel, DispatchTargets, HomeConversationPlace, Run } from '@shared/models'

const NO_TARGETS: DispatchTargets = { blocked: null, repos: [] }

/** 미리 고른 repo로 맡긴 일 하나 */
export interface HandedTask { workspaceId: string; issueId: string; label: string; delegated: boolean }

/**
 * 홈의 입력칸 (`docs/sdlc/home-dispatch/dispatch-spec.md` FR-1·2·20·21). 버튼은 둘이다: 맡길 곳과 전송. repo를 고르지 않으면 홈 대화로
 * 보내고, 고르면 AI를 거치지 않고 그 자리에서 맡긴다. 권한은 늘 읽기 전용이고 모델은 설정에서 정한다.
 */
export function HomeComposer({ place, conversation, draftKey, model, canSend, dispatch, inputRef, onStarted, onHanded, onCancel, onOpenSettings }: {
  place: HomeConversationPlace
  conversation: Conversation | null
  draftKey: string
  /** 설정이 정한 모델 — null이면 CLI의 기본 모델이다 (FR-9) */
  model: DelegationModel | null
  /** 거짓이면 아직 대화로 보낼 수 없다. 고른 repo에 맡기는 것은 된다 */
  canSend: boolean
  dispatch: Pick<ReturnType<typeof useDispatchTargets>, 'targets' | 'reasons' | 'ask'>
  inputRef: RefObject<HTMLTextAreaElement | null>
  onStarted: (run: Run) => void
  onHanded: (task: HandedTask) => void
  onCancel: (runId: string) => void
  onOpenSettings: () => void
}) {
  const client = useClient()
  const [historyIndex, setHistoryIndex] = useState(NO_HISTORY)
  const { prompt, setPrompt, clearDraft } = useDraftPrompt(draftKey, (text) => {
    setHistoryIndex(NO_HISTORY)
    // 덧붙인 글은 다음 렌더에 그려진다 — 커서는 그 뒤에 끝으로 보낸다
    requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.setSelectionRange(text.length, text.length) })
  })
  const [pickedRepoId, setPickedRepoId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const targets = dispatch.targets ?? NO_TARGETS
  const picked = targets.repos.find((r) => r.repoId === pickedRepoId) ?? null
  const { ask } = dispatch
  useEffect(() => { if (pickedRepoId !== null) ask(pickedRepoId) }, [ask, pickedRepoId])

  const state = composerStateOf(conversation)
  const reason = picked ? reasonOf(picked, dispatch.reasons) : null
  const blocked = picked && reason === null ? targets.blocked : null
  const offNote = picked && reason === null && blocked === null ? autoOffNote(picked) : null
  const filled = !isBlankDraft(prompt)
  // repo를 고른 글은 대화와 무관하다 — 대화에 예약이 있어도 맡길 수 있다
  const ready = filled && !busy && (picked ? reason === null && blocked === null && offNote === null : canSend && !state.reserved)
  const stop = state.running && !filled ? state.running : null

  async function act(run: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await run()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const send = () => act(async () => {
    // 세션을 만든 CLI로만 이을 수 있다. 설정이 같은 CLI면 설정의 모델로, 아니면 그 대화의 마지막 조건으로 잇는다 (plan §0의 16)
    const last = conversation?.last ?? null
    const use = last && model?.agentKind !== last.agentKind ? last : model
    const shared = { model: use?.model ?? null, effort: use?.effort ?? null, permission: 'read_only' as const, userPrompt: prompt, context: [] }
    const run = conversation
      ? await client.runs.resume({ conversationId: conversation.id, ...shared })
      : await client.runs.start({
          workspaceId: place.workspace.id, cwd: place.cwd, agentKind: model?.agentKind ?? place.workspace.defaultAgentKind, ...shared
        })
    clearDraft()
    setHistoryIndex(NO_HISTORY)
    onStarted(run)
  })

  const hand = (delegate: boolean, enableWorkspace: boolean) => act(async () => {
    if (!picked) return
    const sent = prompt
    const result = await client.delegations.handNew({
      ...splitTask(prompt), repoId: picked.repoId, existingIssueId: null, delegate, enableWorkspace
    })
    // git을 기다리는 사이 이어 친 글은 남긴다
    setPrompt((now) => (now.startsWith(sent) ? now.slice(sent.length).trimStart() : now))
    // 남아 있으면 다음에 적은 질문이 이슈가 된다 (FR-21)
    setPickedRepoId(null)
    onHanded({ workspaceId: result.workspaceId, issueId: result.issueId, label: targetLabel(picked), delegated: result.delegated })
  })

  function submit() {
    if (!ready) return
    void (picked ? hand(true, false) : send())
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      submit()
      return
    }
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
    const step = stepHistory({ entries: historyOf(conversation), index: historyIndex, text: prompt }, e.key === 'ArrowUp' ? 'up' : 'down')
    if (!step) return
    e.preventDefault()
    setHistoryIndex(step.index)
    setPrompt(step.text)
  }

  const shortcut = runShortcutLabel(navigator.platform)
  return (
    <div className="home-composer">
      <ComposerNotices state={state} closed={conversation !== null && conversation.closedAt !== null} onCancel={onCancel} />
      <div className="home-input">
        <textarea
          ref={inputRef}
          aria-label="무엇을 할까요?"
          placeholder="무엇을 할까요?"
          rows={1}
          value={prompt}
          onChange={(e) => { setPrompt(e.target.value); setHistoryIndex(NO_HISTORY); setError(null) }}
          onKeyDown={onKeyDown}
        />
        <div className="home-input-row">
          <RepoPick
            repos={targets.repos}
            value={picked}
            onPick={(repoId) => { setPickedRepoId(repoId); setError(null) }}
            label="맡길 곳"
            auto
            emptyText="알아서 고르기"
            disabled={busy}
          />
          {stop
            ? <button type="button" className="run-start run-stop" aria-label="중지" title="중지" onClick={() => onCancel(stop.id)}><IconStop /></button>
            : (
              <button
                type="button" className="run-start" disabled={!ready} onClick={submit}
                aria-label={picked ? '이 repo에 맡기기' : '보내기'} title={`${picked ? '이 repo에 맡기기' : '보내기'} (${shortcut})`}
              >
                <IconSend />
              </button>
            )}
        </div>
      </div>
      {error && <p role="alert" className="task-note task-failure">{error}</p>}
      {reason !== null && (
        <p role="status" className="task-note">
          {reason}{' '}
          <button type="button" className="task-link" disabled={!filled || busy} onClick={() => void hand(false, false)}>이슈로만 만들기</button>
        </p>
      )}
      {blocked && (
        <p role="status" className="task-note">
          {BLOCKED_TEXT[blocked]} <button type="button" className="task-link" onClick={onOpenSettings}>설정 열기</button>
        </p>
      )}
      {offNote && (
        <p role="status" className="task-note">
          {offNote} <button type="button" className="task-link" disabled={!filled || busy} onClick={() => void hand(true, true)}>켜고 맡기기</button>
        </p>
      )}
    </div>
  )
}
