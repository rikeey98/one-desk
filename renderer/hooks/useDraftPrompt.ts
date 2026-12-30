import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useDraftStore } from '../store/DraftContext'

/**
 * 입력칸의 글 — 이 컴포넌트가 아니라 초안 스토어가 쥔다 (`docs/sdlc/conversation-timeline/` spec FR-31). 입력부는 대화를 바꿀
 * 때마다(key) 다시 마운트되고, 인박스·설정에 가면 도크째로 사라진다 — state만 두면 그때마다 쓰던 지시가 지워진다.
 * workspace의 입력부(`RunPanel`)와 홈의 입력칸(`HomeComposer`)이 같이 쓴다.
 */
export function useDraftPrompt(draftKey: string, onAppended: (text: string) => void): {
  prompt: string
  setPrompt: Dispatch<SetStateAction<string>>
  /** 전송이 나갔다 — 스토어도 그 자리에서 비운다 */
  clearDraft: () => void
} {
  const drafts = useDraftStore()
  const [prompt, setPrompt] = useState(() => drafts.get(draftKey))
  // 마운트된 채로 키가 바뀌면(다른 대화·다른 workspace) 그 키의 초안에서 다시 시작한다. 도크가
  // key로 다시 마운트해 주지만 그 약속 하나에 기대면 앞 대화의 글을 다음 대화로 들고 간다.
  // effect가 아니라 렌더 중에 맞춘다 — effect면 옛 글이 새 키에 한 번 쓰인다.
  const [promptKey, setPromptKey] = useState(draftKey)
  if (promptKey !== draftKey) {
    setPromptKey(draftKey)
    setPrompt(drafts.get(draftKey))
  }
  // 바뀔 때마다 쓴다 — 치기·커맨드 넣기·"다시 실행"이 채우기가 전부 이 한 자리를 지난다.
  useEffect(() => {
    drafts.set(draftKey, prompt)
  }, [drafts, draftKey, prompt])
  // 밖에서 덧붙인 글(터미널의 `대화에 붙이기`, 리포트의 `agent에게 다듬기`)을 다시 읽는다. 콜백은 늘 최신을 부른다
  const appended = useRef(onAppended)
  appended.current = onAppended
  useEffect(() => drafts.onAppend((key) => {
    if (key !== draftKey) return
    const text = drafts.get(key)
    setPrompt(text)
    appended.current(text)
  }), [drafts, draftKey])

  return {
    prompt,
    setPrompt,
    // 스토어도 여기서 바로 비운다 — 위 effect에만 맡기지 않는다. 새 대화의 첫 턴이면
    // onStarted가 도크를 그 대화로 넘기며 이 입력부를 갈아끼우는데, 두 갱신이 한 번에
    // 그려지면 이 인스턴스는 빈 입력을 그려 보지도 못하고 사라져 effect가 돌지 않는다
    // — 방금 보낸 지시가 새 대화 칸의 초안으로 되살아난다.
    clearDraft: () => {
      setPrompt('')
      drafts.set(draftKey, '')
    }
  }
}
