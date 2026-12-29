import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from '../client/ClientProvider'
import { MemoDetail } from './MemoDetail'
import type { CloseDetail } from '../hooks/useDetailClose'
import type { Memo, Repo } from '@shared/models'
import type { OneDeskClient } from '@shared/client'

function makeMemo(over: Partial<Memo> = {}): Memo {
  return {
    id: 'm1', workspaceId: 'w1', title: '토큰 만료', body: '원본',
    repoIds: [], createdAt: 0, updatedAt: 100, ...over
  }
}

function makeRepo(id: string, name: string): Repo {
  return {
    id, workspaceId: 'w1', name, path: `/tmp/${id}`,
    description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0
  }
}

const REPOS = [makeRepo('r1', 'api'), makeRepo('r2', 'web')]

/** updateIfUnchanged와 update만 가진 최소 클라이언트. 나머지는 부르지 않는다. */
function makeClient(over: Partial<OneDeskClient['memos']> = {}): OneDeskClient {
  return {
    memos: {
      list: vi.fn(), create: vi.fn(),
      update: vi.fn(async (i) => makeMemo({ ...i, updatedAt: 200 })),
      updateIfUnchanged: vi.fn(async (i) => ({
        ok: true as const, memo: makeMemo({ ...i, updatedAt: 200 })
      })),
      remove: vi.fn(),
      ...over
    }
  } as unknown as OneDeskClient
}

function renderDetail(client: OneDeskClient, memo = makeMemo(), over = {}) {
  const props = {
    memo, repos: [] as Repo[],
    onChanged: vi.fn(), onDeleted: vi.fn(), onRequestClose: vi.fn(), closeRef: { current: null } as { current: CloseDetail | null }, onStuck: vi.fn(), ...over
  }
  render(
    <ClientProvider client={client}>
      <MemoDetail {...props} />
    </ClientProvider>
  )
  // 본문이 있으면 읽기(마크다운)로 시작한다 (item-windows FR-21) — 이 파일의 테스트는 편집칸을 다루므로 편집으로 옮긴다.
  const edit = screen.queryByRole('button', { name: '원문 편집' })
  if (edit && edit.getAttribute('aria-pressed') === 'false') fireEvent.click(edit)
  return props
}

/**
 * 충돌 배너와 오류 배너가 둘 다 role="alert"라 getByRole('alert')이 모호해질 수 있다 —
 * 자리로 갈라 각자를 정확히 집는다.
 *
 * **role 쿼리를 남겨 두는 것이 핵심이다.** 클래스로만 찾으면 role="alert"를 지우는
 * 변이를 잡지 못한다 — 자동 저장 실패는 사용자가 보고 있지 않을 때 일어나므로
 * 알림 역할이 붙어 있어야 한다 (설계 §8).
 */
function alertWith(className: string): HTMLElement | null {
  return screen.queryAllByRole('alert').find((el) => el.classList.contains(className)) ?? null
}
const conflictAlert = (): HTMLElement | null => alertWith('conflict-banner')
const errorAlert = (): HTMLElement | null => alertWith('form-error')

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
afterEach(() => { vi.useRealTimers() })

describe('MemoDetail — id', () => {
  const ID = '9d81c0aa-2e3f-4b5c-8d7e-6f1a2b3c4d5e'

  it('짧은 id를 보이고, 누르면 전체 id를 복사한다 (IssueDetail과 대칭)', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    renderDetail(makeClient(), makeMemo({ id: ID }))
    const button = screen.getByRole('button', { name: '메모 id 복사' })
    expect(button).toHaveTextContent('#9d81c0aa')
    expect(button).toHaveAttribute('title', expect.stringContaining(ID))
    await act(async () => { fireEvent.click(button) })
    expect(writeText).toHaveBeenCalledWith(ID)
  })

  it('만든 날을 보인다 (IssueDetail과 대칭)', () => {
    const year = new Date().getFullYear()
    renderDetail(makeClient(), makeMemo({ createdAt: new Date(year, 8, 28, 9).getTime() }))
    expect(screen.getByText('만듦 9월 28일')).toBeInTheDocument()
  })
})

describe('MemoDetail', () => {
  it('제목과 본문을 보여준다', () => {
    renderDetail(makeClient())
    expect(screen.getByDisplayValue('토큰 만료')).toBeInTheDocument()
    expect(screen.getByDisplayValue('원본')).toBeInTheDocument()
  })

  it('본문을 고치면 기대 updatedAt과 함께 저장한다', async () => {
    const client = makeClient()
    renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(client.memos.updateIfUnchanged).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'm1', body: '원본!', expectedUpdatedAt: 100 })
    )
  })

  it('성공한 저장이 기대값을 갱신해 두 번째 저장이 충돌하지 않는다', async () => {
    // 갱신을 빠뜨리면 두 번째 자동 저장이 자기 자신과 충돌한다 (설계 §6).
    const client = makeClient()
    renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), 'a')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    await userEvent.type(screen.getByLabelText('본문'), 'b')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })

    const calls = vi.mocked(client.memos.updateIfUnchanged).mock.calls
    expect(calls[0]![0].expectedUpdatedAt).toBe(100)
    expect(calls[1]![0].expectedUpdatedAt).toBe(200)
  })

  it('Esc는 대기 중인 저장을 끝낸 뒤에 접기를 청한다', async () => {
    const client = makeClient()
    const props = renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')

    fireEvent.keyDown(screen.getByLabelText('본문'), { key: 'Escape' })

    await waitFor(() => expect(props.onRequestClose).toHaveBeenCalled())
    expect(client.memos.updateIfUnchanged).toHaveBeenCalledWith(
      expect.objectContaining({ body: '원본!' })
    )
  })

  it('닫기를 부르면 저장을 끝낸 뒤 닫고 true를 준다 — 목록으로·Esc·단축키가 같은 길을 탄다 (docs/sdlc/right-tabs/ FR-10)', async () => {
    const client = makeClient()
    const props = renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')

    await act(async () => { expect(await props.closeRef.current!()).toBe(true) })

    expect(client.memos.updateIfUnchanged).toHaveBeenCalledWith(expect.objectContaining({ body: '원본!' }))
    expect(props.onRequestClose).toHaveBeenCalledOnce()
  })

  it('저장이 계속 실패하면 몇 번을 눌러도 닫지 않고, 되면 그 글을 쓰고 닫는다 (right-tabs FR-10)', async () => {
    const fail = async () => { throw new Error('DB가 잠겼습니다') }
    const client = makeClient()
    const save = vi.mocked(client.memos.updateIfUnchanged)
    const real = save.getMockImplementation()!
    save.mockImplementation(fail)
    const props = renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    for (let i = 0; i < 2; i++) await act(async () => { expect(await props.closeRef.current!()).toBe(false) })
    expect(props.onRequestClose).not.toHaveBeenCalled()

    save.mockImplementation(real)
    await act(async () => { expect(await props.closeRef.current!()).toBe(true) })
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ body: '원본!' }))
    expect(props.onRequestClose).toHaveBeenCalledOnce()
  })

  it('느린 저장을 기다리는 동안 두 번 눌러도 닫기는 한 번이다 — 두 번이면 App의 토글이 다시 연다 (right-tabs FR-10)', async () => {
    const client = makeClient()
    const save = vi.mocked(client.memos.updateIfUnchanged)
    const real = save.getMockImplementation()!
    let release!: () => void
    save.mockImplementation(async (input) => { await new Promise<void>((r) => { release = r }); return real(input) })
    const props = renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    fireEvent.keyDown(screen.getByLabelText('본문'), { key: 'Escape' })
    fireEvent.keyDown(screen.getByLabelText('본문'), { key: 'Escape' })
    await act(async () => { await Promise.resolve(); release() })
    await waitFor(() => expect(props.onRequestClose).toHaveBeenCalled())
    expect(props.onRequestClose).toHaveBeenCalledOnce()
  })

  it('충돌이나 오류가 서면 탭에 알리고, 풀리면 거둔다 (right-tabs FR-9)', async () => {
    const client = makeClient({ updateIfUnchanged: vi.fn(async () => ({ ok: false as const, current: makeMemo({ body: '다른 창', updatedAt: 9 }) })) })
    const props = renderDetail(client)
    expect(props.onStuck).not.toHaveBeenCalled()
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await props.closeRef.current!() })
    expect(props.onStuck).toHaveBeenLastCalledWith(true)
    await userEvent.click(screen.getByRole('button', { name: '다시 불러오기' }))
    expect(props.onStuck).toHaveBeenLastCalledWith(false)
  })

  it('저장하지 못했으면 닫지 않고 오류를 남긴다 (right-tabs FR-10)', async () => {
    const client = makeClient({ updateIfUnchanged: vi.fn(async () => { throw new Error('DB가 잠겼습니다') }) })
    const props = renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')

    await act(async () => { expect(await props.closeRef.current!()).toBe(false) })

    expect(props.onRequestClose).not.toHaveBeenCalled()
    expect(errorAlert()).toHaveTextContent('DB가 잠겼습니다')
  })

  it('Esc로 접다가 난 충돌은 배너로 남고 상세를 닫지 않는다', async () => {
    // 언마운트 flush에 맡기면 setConflict가 이미 사라진 컴포넌트에 떨어져 React가
    // 조용히 버린다 — 배너도 오류도 없이, flush가 이미 소비한 텍스트만 사라진다.
    // 상세가 살아 있는 동안 flush를 끝내고, 충돌이면 닫지 않는다 (설계 §7).
    const client = makeClient({
      updateIfUnchanged: vi.fn(async () => ({
        ok: false as const, current: makeMemo({ body: 'agent가 쓴 것', updatedAt: 300 })
      }))
    })
    const props = renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')

    fireEvent.keyDown(screen.getByLabelText('본문'), { key: 'Escape' })

    // 배너는 flush가 끝난 뒤에만 뜬다 — 여기까지 왔으면 닫을지 말지는 이미 정해졌다.
    await waitFor(() => expect(conflictAlert()).toHaveTextContent('그 사이 바뀌었습니다'))
    expect(props.onRequestClose).not.toHaveBeenCalled()
  })

  it('충돌하면 배너를 띄우고 자동 저장을 멈춘다', async () => {
    const client = makeClient({
      updateIfUnchanged: vi.fn(async () => ({
        ok: false as const, current: makeMemo({ body: 'agent가 쓴 것', updatedAt: 300 })
      }))
    })
    renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(conflictAlert()).toHaveTextContent('그 사이 바뀌었습니다')

    // 배너가 떠 있는 동안은 더 쳐도 저장하지 않는다 — 재시도하면 결국 덮어쓰기가 된다
    await userEvent.type(screen.getByLabelText('본문'), '?')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(client.memos.updateIfUnchanged).toHaveBeenCalledTimes(1)
  })

  it('다시 불러오기가 최신 본문을 띄운다', async () => {
    const client = makeClient({
      updateIfUnchanged: vi.fn(async () => ({
        ok: false as const, current: makeMemo({ body: 'agent가 쓴 것', updatedAt: 300 })
      }))
    })
    renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    await userEvent.click(screen.getByRole('button', { name: '다시 불러오기' }))
    expect(screen.getByLabelText('본문')).toHaveValue('agent가 쓴 것')
    // queryByText는 정규화된 전체 문자열 매치라 배너 문구('이 항목이 그 사이
    // 바뀌었습니다.')와 부분 일치해도 항상 null을 돌려준다 — 배너가 남아 있어도
    // 이 단언은 계속 통과해 무력하다. role로 실제 마운트 여부를 본다.
    expect(conflictAlert()).toBeNull()
  })

  it('다시 불러오기가 대기 중인 저장을 취소해 되돌린 내용을 몰래 덮어쓰지 않는다', async () => {
    // 배너가 뜬 채로 계속 타이핑하면 충돌 전(스테일) 텍스트를 든 디바운스 타이머가
    // 새로 걸린다. 다시 불러오기가 그 타이머를 취소하지 않으면, 화면은 agent의
    // 텍스트를 보여주면서도 그 타이머가 나중에 마침 새로 맞춰진 expectedUpdatedAt과
    // 함께 스테일한 값을 몰래 써버려 화면과 DB가 갈린다 (설계 §6).
    const client = makeClient({
      updateIfUnchanged: vi.fn(async () => ({
        ok: false as const, current: makeMemo({ body: 'agent가 쓴 것', updatedAt: 300 })
      }))
    })
    renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(conflictAlert()).toBeInTheDocument()

    // 배너가 뜬 채로 계속 쳐서 충돌 전 텍스트를 든 새 타이머를 건다 — 이 타이머가
    // 돌기 전에 다시 불러온다.
    await userEvent.type(screen.getByLabelText('본문'), '?')
    // userEvent.click은 본문(textarea)에 있던 포커스를 버튼으로 옮기며 실제
    // 브라우저처럼 자연스러운 blur를 먼저 흘려보낸다. useDebouncedSave의 flush는
    // save를 부르기 전에 무조건 타이머부터 지우므로(구현 참고), 그 blur 하나만으로도
    // onReload의 로직과 무관하게 타이머가 사라져 이 테스트가 무력해진다(실측 확인 —
    // onReload에서 cancel 호출을 지워도 초록이었다). fireEvent.click은 포커스 이동을
    // 흉내내지 않아 오직 onReload 자신의 취소 여부만 남긴다.
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }))

    vi.mocked(client.memos.updateIfUnchanged).mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })

    expect(client.memos.updateIfUnchanged).not.toHaveBeenCalled()
  })

  it('다시 불러오기 뒤의 저장은 새 기대값을 쓴다', async () => {
    // onReload가 expected.current를 conflict.updatedAt으로 갱신하지 않으면, 다시
    // 불러온 뒤의 다음 저장도 옛 기대값(마운트 때 값)을 들고 나가 또 충돌한다 —
    // "성공한 저장이 기대값을 갱신…" 테스트의 대칭 성질이다 (설계 §6).
    const updateIfUnchanged = vi.fn()
      .mockResolvedValueOnce({
        ok: false as const, current: makeMemo({ body: 'agent가 쓴 것', updatedAt: 300 })
      })
      .mockResolvedValue({
        ok: true as const, memo: makeMemo({ body: 'agent가 쓴 것 더', updatedAt: 400 })
      })
    const client = makeClient({ updateIfUnchanged })
    renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    await userEvent.click(screen.getByRole('button', { name: '다시 불러오기' }))

    await userEvent.type(screen.getByLabelText('본문'), '?')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })

    expect(updateIfUnchanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ expectedUpdatedAt: 300 })
    )
  })

  it('덮어쓴 뒤 닫을 때 충돌했던 옛 글을 다시 쓰지 않는다 (right-tabs FR-10)', async () => {
    const client = makeClient({
      updateIfUnchanged: vi.fn(async () => ({ ok: false as const, current: makeMemo({ body: '다른 창', updatedAt: 9 }) })),
      update: vi.fn(async () => makeMemo({ updatedAt: 10 }))
    })
    const props = renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await props.closeRef.current!() })
    await userEvent.click(screen.getByRole('button', { name: '덮어쓰기' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '덮어쓰기' })).toBeNull())
    await act(async () => { expect(await props.closeRef.current!()).toBe(true) })
    expect(client.memos.updateIfUnchanged).toHaveBeenCalledTimes(1)
  })

  it('덮어쓰기가 잠금 없는 update를 부른다', async () => {
    const client = makeClient({
      updateIfUnchanged: vi.fn(async () => ({
        ok: false as const, current: makeMemo({ body: 'agent가 쓴 것', updatedAt: 300 })
      }))
    })
    renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    await userEvent.click(screen.getByRole('button', { name: '덮어쓰기' }))
    expect(client.memos.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'm1', body: '원본!' })
    )
  })

  it('저장이 실패하면 알림 역할이 붙은 자리에 띄운다', async () => {
    // 자동 저장은 사용자가 결과를 보지 않는다 — 실패를 숨기면 안 썼는데 썼다고 믿게
    // 된다 (설계 §8). 이 앱의 다른 오류 자리와 같이 role="alert"여야 한다.
    const client = makeClient({
      updateIfUnchanged: vi.fn(async () => { throw new Error('DB가 잠겼습니다') })
    })
    renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(errorAlert()).toHaveTextContent('DB가 잠겼습니다')
  })

  it('삭제는 두 번 눌러야 하고, 지워지면 알린다', async () => {
    const client = makeClient()
    const props = renderDetail(client)
    await userEvent.click(screen.getByRole('button', { name: '삭제' }))
    expect(client.memos.remove).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: '정말 삭제?' }))
    expect(client.memos.remove).toHaveBeenCalledWith('m1')
    expect(props.onDeleted).toHaveBeenCalled()
  })

  it('삭제 확인이 대기 중인 저장을 취소해 지워진 행에 쓰지 않는다', async () => {
    // 지우기 전에 대기 중이던 저장을 취소하지 않으면, 그 타이머(또는 실제 화면에서는
    // 언마운트 flush)가 나중에 살아남아 이미 지워진 행에 쓰기를 시도한다.
    const client = makeClient()
    const props = renderDetail(client)
    await userEvent.type(screen.getByLabelText('본문'), '!')
    // fireEvent로 클릭해 blur가 flush를 대신 흘려보내며 취소 여부를 가리는 것을
    // 막는다 (다시 불러오기 테스트와 같은 이유 — 실측 확인). fireEvent.click은
    // userEvent.click과 달리 반환값이 없어 onConfirm 안의 비동기 IIFE(await remove →
    // onDeleted)가 끝나길 기다려주지 않으므로, 클릭들 사이와 뒤에 act로 마이크로태스크를
    // 직접 흘려보낸다.
    fireEvent.click(screen.getByRole('button', { name: '삭제' }))
    fireEvent.click(screen.getByRole('button', { name: '정말 삭제?' }))
    await act(async () => {})
    expect(client.memos.remove).toHaveBeenCalledWith('m1')
    expect(props.onDeleted).toHaveBeenCalled()

    vi.mocked(client.memos.updateIfUnchanged).mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })

    expect(client.memos.updateIfUnchanged).not.toHaveBeenCalled()
  })
})

describe('MemoDetail repo 태그', () => {
  // 이슈 쪽과 대칭이다. `repoIds`는 설계 §9가 **공통 필드로 대칭 유지**라고
  // 명시한 쪽이라, 한쪽만 고치면 그것이 진짜 결함이다.
  it('workspace의 repo를 칩으로 보여주고 붙어 있는 것을 켠다', () => {
    renderDetail(makeClient(), makeMemo({ repoIds: ['r2'] }), { repos: REPOS })
    expect(screen.getByRole('button', { name: 'api' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'web' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('칩을 누르면 잠긴 경로로 즉시 저장한다', async () => {
    const client = makeClient()
    renderDetail(client, makeMemo(), { repos: REPOS })
    await userEvent.click(screen.getByRole('button', { name: 'api' }))

    await waitFor(() => expect(client.memos.updateIfUnchanged).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'm1', repoIds: ['r1'], expectedUpdatedAt: 100 })
    ))
    expect(client.memos.update).not.toHaveBeenCalled()
  })

  it('두 번째 저장은 첫 저장이 준 새 기대값을 쓴다', async () => {
    const client = makeClient()
    renderDetail(client, makeMemo(), { repos: REPOS })
    await userEvent.click(screen.getByRole('button', { name: 'api' }))
    await waitFor(() => expect(client.memos.updateIfUnchanged).toHaveBeenCalledTimes(1))

    await userEvent.click(screen.getByRole('button', { name: 'web' }))
    await waitFor(() => expect(client.memos.updateIfUnchanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ repoIds: ['r1', 'r2'], expectedUpdatedAt: 200 })
    ))
  })

  it('다시 불러오기가 repo 태그도 되돌린다', async () => {
    const client = makeClient({
      updateIfUnchanged: vi.fn(async () => ({
        ok: false as const, current: makeMemo({ repoIds: ['r2'], updatedAt: 300 })
      }))
    })
    renderDetail(client, makeMemo(), { repos: REPOS })
    await userEvent.click(screen.getByRole('button', { name: 'api' }))
    await waitFor(() => expect(conflictAlert()).toBeInTheDocument())

    await userEvent.click(screen.getByRole('button', { name: '다시 불러오기' }))
    expect(screen.getByRole('button', { name: 'api' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'web' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('덮어쓰기가 repo 태그도 함께 쓴다', async () => {
    // 빠뜨리면 방금 고른 repo가 덮어쓰기에서 조용히 사라진다.
    const client = makeClient({
      updateIfUnchanged: vi.fn(async () => ({
        ok: false as const, current: makeMemo({ updatedAt: 300 })
      }))
    })
    renderDetail(client, makeMemo(), { repos: REPOS })
    await userEvent.click(screen.getByRole('button', { name: 'api' }))
    await waitFor(() => expect(conflictAlert()).toBeInTheDocument())

    await userEvent.click(screen.getByRole('button', { name: '덮어쓰기' }))
    expect(client.memos.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'm1', repoIds: ['r1'] })
    )
  })
})

describe('MemoDetail 본문 읽기 (docs/sdlc/item-windows/ FR-20)', () => {
  it('본문이 있으면 마크다운으로 읽힌다 — 상세가 BodyField를 쓴다', () => {
    render(
      <ClientProvider client={makeClient()}>
        <MemoDetail closeRef={{ current: null }} onStuck={undefined} memo={makeMemo({ body: '## 절차\n\n**배포**' })} repos={[]} onChanged={vi.fn()} onDeleted={vi.fn()} onRequestClose={vi.fn()} />
      </ClientProvider>
    )
    expect(screen.getByRole('heading', { name: '절차' })).toBeInTheDocument()
    expect(screen.getByText('배포').tagName).toBe('STRONG')
  })
})
