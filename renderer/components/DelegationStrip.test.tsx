import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from '../client/ClientProvider'
import { DelegationStrip } from './DelegationStrip'
import { useDelegationEnd } from '../hooks/useDelegations'
import { WORKTREE, fakeDelegations, makeChanges, makeDelegation } from './delegation.testkit'
import type { OneDeskClient } from '@shared/client'
import type { DelegationView } from '@shared/models'

/** 띠와, 상세·인박스가 쥐는 것과 같은 닫기 흐름 */
function Harness({ view, onOpenConversation, onEnded }: {
  view: DelegationView
  onOpenConversation?: () => void
  onEnded: (result: { leftover: string | null }, complete: boolean) => void
}) {
  const ender = useDelegationEnd(view.issueId, onEnded)
  return <DelegationStrip view={view} ender={ender} onOpenConversation={onOpenConversation} />
}

function renderStrip(view: DelegationView, over: Partial<OneDeskClient['delegations']> = {}, withOpen = true) {
  const delegations = fakeDelegations(over)
  const onOpenConversation = vi.fn()
  const onEnded = vi.fn()
  render(
    <ClientProvider client={{ delegations } as unknown as OneDeskClient}>
      <Harness view={view} onEnded={onEnded} onOpenConversation={withOpen ? onOpenConversation : undefined} />
    </ClientProvider>
  )
  return { delegations, onOpenConversation, onEnded }
}

const REVIEW = makeDelegation({ phase: 'review', conversationId: 'c1', worktree: WORKTREE })
const names = () => screen.getAllByRole('button').map((b) => b.textContent)

describe('DelegationStrip (delegated-issues FR-37 · §5)', () => {
  it('기다림 — 단계만 보이고 단추가 없다', () => {
    renderStrip(makeDelegation())
    const strip = screen.getByRole('group', { name: '맡김' })
    expect(strip).toHaveTextContent('맡김')
    expect(strip).toHaveTextContent('기다림')
    expect(screen.queryAllByRole('button')).toEqual([])
  })

  it('기다리는데 꺼내지지 않으면 그 까닭을 말한다', () => {
    renderStrip(makeDelegation({ idle: { scope: 'app', reason: '자동 모델이 정해지지 않았습니다' } }))
    expect(screen.getByRole('group', { name: '맡김' })).toHaveTextContent('자동 모델이 정해지지 않았습니다')
  })

  it('준비 중 — 무엇을 하는지 말하고 단추가 없다', () => {
    renderStrip(makeDelegation({ phase: 'preparing' }))
    expect(screen.getByRole('group', { name: '맡김' })).toHaveTextContent('준비 중')
    expect(screen.queryAllByRole('button')).toEqual([])
  })

  it.each(['running', 'needs-answer'] as const)('%s — 대화로 가는 단추 하나', async (phase) => {
    const { onOpenConversation } = renderStrip(makeDelegation({ phase, conversationId: 'c1', worktree: WORKTREE }))
    expect(names()).toEqual(['맡긴 대화 보기'])
    await userEvent.click(screen.getByRole('button', { name: '맡긴 대화 보기' }))
    expect(onOpenConversation).toHaveBeenCalledTimes(1)
  })

  it('확인 대기 — 변경을 세는 동안 그렇게 말하고, 세면 요약 한 줄이 선다', async () => {
    let resolve!: (c: ReturnType<typeof makeChanges>) => void
    const { delegations } = renderStrip(REVIEW, { changes: vi.fn(() => new Promise<ReturnType<typeof makeChanges>>((r) => { resolve = r })) })
    expect(screen.getByRole('status')).toHaveTextContent('변경을 세는 중…')
    expect(delegations.changes).toHaveBeenCalledWith('i1')
    resolve(makeChanges())
    await waitFor(() => expect(screen.getByRole('group', { name: '맡김' }))
      .toHaveTextContent('one-desk/1a2b3c4d · 파일 3 · +42 −7 · 커밋 1'))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('확인 대기 — 변경을 못 읽어도 닫을 수 있다', async () => {
    renderStrip(REVIEW, { changes: vi.fn(async () => { throw new Error('git이 없다') }) })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('변경을 읽지 못했습니다'))
    expect(screen.getByRole('button', { name: '확인하고 닫기' })).toBeEnabled()
  })

  it('확인 대기의 단추 — 확인하고 닫기 · worktree 열기 · 브랜치 이름 복사 · 맡긴 대화 보기', async () => {
    renderStrip(REVIEW)
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(names()).toEqual(['확인하고 닫기', 'worktree 열기', '브랜치 이름 복사', '맡긴 대화 보기'])
  })

  it('인박스 카드에서는 대화로 가는 단추가 없다 — 카드에 같은 단추가 이미 있다', async () => {
    renderStrip(REVIEW, {}, false)
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(names()).toEqual(['확인하고 닫기', 'worktree 열기', '브랜치 이름 복사'])
  })

  it('확인하고 닫기 — 완료로 닫으라고 이슈 id만 넘긴다', async () => {
    const { delegations, onEnded } = renderStrip(REVIEW)
    await userEvent.click(screen.getByRole('button', { name: '확인하고 닫기' }))
    expect(delegations.end).toHaveBeenCalledWith('i1', { complete: true })
    await waitFor(() => expect(onEnded).toHaveBeenCalledWith({ ok: true, leftover: null }, true))
  })

  it('커밋 안 한 변경이 있으면 되묻는다 — 커밋하고 닫기는 한 번, 버리기는 두 번 누른다', async () => {
    const end = vi.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'dirty', changes: makeChanges({ dirty: true, files: 2 }) })
      .mockResolvedValue({ ok: true, leftover: null })
    const { onEnded } = renderStrip(REVIEW, { end })
    await userEvent.click(screen.getByRole('button', { name: '확인하고 닫기' }))

    const pending = await screen.findByRole('group', { name: '커밋 안 한 변경' })
    expect(pending).toHaveTextContent('커밋하지 않은 변경 2개 파일이 있습니다. 버리면 사라집니다.')
    // 되묻는 동안 첫 단추 줄의 닫기는 사라진다 — 같은 일을 하는 단추가 둘이면 어느 것이 무엇을 하는지 모른다
    expect(screen.queryByRole('button', { name: '확인하고 닫기' })).toBeNull()
    expect(onEnded).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: '변경 버리고 닫기' }))
    expect(end).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: '정말 버리기' }))
    expect(end).toHaveBeenLastCalledWith('i1', { complete: true, changes: 'discard' })
    await waitFor(() => expect(onEnded).toHaveBeenCalledWith({ ok: true, leftover: null }, true))
    expect(screen.queryByRole('group', { name: '커밋 안 한 변경' })).toBeNull()
  })

  it('닫는 동안 그렇다고 말하고 단추를 잠근다 — 프로세스를 내리고 폴더를 지우는 데 시간이 걸린다', async () => {
    let finish!: () => void
    const end = vi.fn(() => new Promise<{ ok: true; leftover: null }>((resolve) => { finish = () => resolve({ ok: true, leftover: null }) }))
    const { onEnded } = renderStrip(REVIEW, { end })
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    await userEvent.click(screen.getByRole('button', { name: '확인하고 닫기' }))
    expect(screen.getByRole('status')).toHaveTextContent('worktree를 정리하는 중…')
    expect(screen.getByRole('button', { name: '확인하고 닫기' })).toBeDisabled()
    // 잠긴 동안 다시 눌러도 두 번 닫지 않는다
    await userEvent.click(screen.getByRole('button', { name: '확인하고 닫기' }))
    expect(end).toHaveBeenCalledTimes(1)
    finish()
    await waitFor(() => expect(onEnded).toHaveBeenCalled())
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('커밋하고 닫기는 커밋하라고 넘긴다', async () => {
    const end = vi.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'dirty', changes: makeChanges({ dirty: true }) })
      .mockResolvedValue({ ok: true, leftover: null })
    renderStrip(REVIEW, { end })
    await userEvent.click(screen.getByRole('button', { name: '확인하고 닫기' }))
    await userEvent.click(await screen.findByRole('button', { name: '커밋하고 닫기' }))
    expect(end).toHaveBeenLastCalledWith('i1', { complete: true, changes: 'commit' })
  })

  it('되묻기를 그만두면 처음 단추로 돌아온다', async () => {
    const end = vi.fn().mockResolvedValue({ ok: false, reason: 'dirty', changes: makeChanges({ dirty: true }) })
    renderStrip(REVIEW, { end })
    await userEvent.click(screen.getByRole('button', { name: '확인하고 닫기' }))
    await userEvent.click(await screen.findByRole('button', { name: '그만두기' }))
    expect(screen.queryByRole('group', { name: '커밋 안 한 변경' })).toBeNull()
    expect(screen.getByRole('button', { name: '확인하고 닫기' })).toBeEnabled()
  })

  it('닫기가 실패하면 그 까닭을 보이고 띠가 남는다', async () => {
    renderStrip(REVIEW, { end: vi.fn(async () => { throw new Error('아직 턴이 도는 대화입니다') }) })
    await userEvent.click(screen.getByRole('button', { name: '확인하고 닫기' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('아직 턴이 도는 대화입니다')
    expect(screen.getByRole('button', { name: '확인하고 닫기' })).toBeEnabled()
  })

  it('worktree 열기는 이슈 id만 넘긴다 — 경로를 넘기지 않는다', async () => {
    const { delegations } = renderStrip(REVIEW)
    await userEvent.click(screen.getByRole('button', { name: 'worktree 열기' }))
    expect(delegations.openInEditor).toHaveBeenCalledWith('i1')
  })

  it('막힘(맡길 수 없음·준비 실패) — 까닭과 다시 시도', async () => {
    const { delegations } = renderStrip(makeDelegation({ phase: 'blocked', blocked: { kind: 'ineligible', message: '본문이 비어 있습니다' } }))
    expect(screen.getByRole('group', { name: '맡김' })).toHaveTextContent('본문이 비어 있습니다')
    expect(names()).toEqual(['맡김 다시 시도'])
    await userEvent.click(screen.getByRole('button', { name: '맡김 다시 시도' }))
    expect(delegations.retry).toHaveBeenCalledWith('i1')
  })

  it('준비 명령의 출력은 첫 줄만 띠에 서고 나머지는 접힌다', () => {
    renderStrip(makeDelegation({
      phase: 'blocked', worktree: WORKTREE,
      blocked: { kind: 'setup', message: '준비 명령이 실패했습니다: 종료 코드 1\nERR_PNPM_OUTDATED_LOCKFILE' }
    }))
    expect(screen.getByText('준비 명령이 실패했습니다: 종료 코드 1')).toBeInTheDocument()
    const details = screen.getByText('막힌 까닭 전부 보기').closest('details')!
    expect(details.open).toBe(false)
    expect(details).toHaveTextContent('ERR_PNPM_OUTDATED_LOCKFILE')
  })

  it('막힘(그 대화의 실패) — 다시 시도가 아니라 대화로 간다', () => {
    renderStrip(makeDelegation({ phase: 'blocked', conversationId: 'c1', worktree: WORKTREE, blocked: { kind: 'run', message: '턴이 실패했습니다' } }))
    expect(names()).toEqual(['맡긴 대화 보기'])
  })

  it('다시 시도가 실패하면 그 까닭을 보인다', async () => {
    renderStrip(
      makeDelegation({ phase: 'blocked', blocked: { kind: 'ineligible', message: '본문이 비어 있습니다' } }),
      { retry: vi.fn(async () => { throw new Error('다시 시도할 수 있는 맡김이 아닙니다') }) }
    )
    await userEvent.click(screen.getByRole('button', { name: '맡김 다시 시도' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('다시 시도할 수 있는 맡김이 아닙니다')
  })
})
