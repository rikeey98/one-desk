import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from '../client/ClientProvider'
import { MemoPanel } from './MemoPanel'
import type { Memo, Repo } from '@shared/models'
import type { OneDeskClient } from '@shared/client'

const NOW = Date.now()

function makeMemo(over: Partial<Memo> = {}): Memo {
  return {
    id: 'm1', workspaceId: 'ws', title: '제목', body: '',
    repoIds: [], createdAt: NOW, updatedAt: NOW,
    ...over
  }
}

interface PanelMocks {
  list: ReturnType<typeof vi.fn>
  create: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
}

function renderPanel(memos: Memo[], over: {
  openId?: string | null
  expanded?: boolean
  onOpen?: (id: string) => void
  repos?: Repo[]
} = {}): PanelMocks {
  const mocks: PanelMocks = {
    // 실제 IPC처럼 매번 새 배열이다 — 같은 배열을 돌려주면 React가 갱신을 건너뛰어 '지우면 닫힌다'를 못 본다
    list: vi.fn(async () => [...memos]),
    create: vi.fn(),
    remove: vi.fn(async () => {})
  }
  const client = {
    memos: {
      ...mocks,
      update: vi.fn(),
      updateIfUnchanged: vi.fn()
    },
    // useMemos가 run 완료를 구독한다. 해제 함수를 돌려주지 않으면 언마운트가 터진다.
    events: { onRunUpdate: () => () => {}, onItemChanged: () => () => {} }
  } as unknown as OneDeskClient

  render(
    <ClientProvider client={client}>
      <MemoPanel
        workspaceId="ws"
        repoId={null}
        repos={over.repos ?? []}
        context={{ keys: new Set(), onToggle: () => {} }}
        openId={over.openId ?? null}
        onOpen={over.onOpen ?? (() => {})}
      />
    </ClientProvider>
  )
  return mocks
}

/** 앱 창에서는 상세가 열려 있는 동안 목록이 숨는다. openId를 고정해 두고 목록의 단추를 누르는 테스트는 숨은 것까지 찾는다 */
const IN_LIST = { hidden: true } as const

describe('MemoPanel 목록 줄', () => {
  it('제목 아래에 본문 미리보기와 repo·날짜가 선다 — 본문이 없으면 미리보기 줄이 없다', async () => {
    const repos: Repo[] = [{
      id: 'r1', workspaceId: 'ws', name: 'api', path: '/tmp/r1',
      description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0
    }]
    const at = new Date(new Date().getFullYear(), 10, 24).getTime()
    renderPanel([
      makeMemo({ id: 'a', title: 'A', body: '## 결정\n- 문구 정리', repoIds: ['r1'], updatedAt: at }),
      makeMemo({ id: 'b', title: 'B', body: '' })
    ], { repos })

    const rowA = (await screen.findByRole('button', { name: 'A' })).closest('li')!
    expect(rowA.querySelector('.item-preview')).toHaveTextContent('결정 · 문구 정리')
    expect(rowA.querySelector('.item-main > .item-meta')).toHaveTextContent('api')
    expect(rowA.querySelector('.item-main > .item-meta')).toHaveTextContent('11월 24일')

    const rowB = screen.getByRole('button', { name: 'B' }).closest('li')!
    expect(rowB.querySelector('.item-preview')).toBeNull()
  })
})

describe('MemoPanel 목록 삭제', () => {
  it('한 번 눌러서는 지우지 않는다', async () => {
    const mocks = renderPanel([makeMemo({ id: 'a', title: 'A' })])
    await userEvent.click(await screen.findByRole('button', { name: 'A 삭제' }))
    // 되돌릴 수 없는 동작이라 두 번 눌러야 한다 (IssuePanel과 대칭).
    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('두 번 누르면 그 메모를 지우고 목록을 다시 읽는다', async () => {
    const mocks = renderPanel([makeMemo({ id: 'a', title: 'A' })])
    await userEvent.click(await screen.findByRole('button', { name: 'A 삭제' }))
    await userEvent.click(screen.getByRole('button', { name: '정말 삭제?' }))
    expect(mocks.remove).toHaveBeenCalledWith('a')
    // 지운 뒤 다시 읽지 않으면 방금 지운 줄이 화면에 그대로 남는다.
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2))
  })

  it('삭제가 실패하면 오류를 보여준다', async () => {
    const mocks = renderPanel([makeMemo({ id: 'a', title: 'A' })])
    mocks.remove.mockRejectedValueOnce(new Error('DB가 잠겼습니다'))
    await userEvent.click(await screen.findByRole('button', { name: 'A 삭제' }))
    await userEvent.click(screen.getByRole('button', { name: '정말 삭제?' }))
    // 조용히 삼키면 줄이 그대로 남아 "안 눌렸나" 하고 다시 누르게 된다.
    expect(await screen.findByRole('alert')).toHaveTextContent('DB가 잠겼습니다')
  })

  it('열려 있는 메모를 목록에서 지우면 상세가 닫힌다', async () => {
    const memos = [makeMemo({ id: 'a', title: 'A' })]
    const opened: string[] = []
    const mocks = renderPanel(memos, { openId: 'a', expanded: true, onOpen: (id) => opened.push(id) })
    mocks.remove.mockImplementationOnce(async (id: string) => {
      memos.splice(memos.findIndex((m) => m.id === id), 1)
    })
    await userEvent.click(await screen.findByRole('button', { name: 'A 삭제', ...IN_LIST }))
    // 지우기 전에는 접지 않았다 — 마운트 순간(목록이 비어 있을 때) 접던 예전 동작이 이 테스트를 공짜로 통과시켰다
    expect(opened).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: '정말 삭제?', ...IN_LIST }))
    await waitFor(() => expect(opened).toContain('a'))
  })

  it('목록이 오기 전에는 열린 메모를 접지 않는다 — 다른 workspace에서 건너와 연 항목 (period-report FR-19)', async () => {
    // 막 마운트돼 목록이 비어 있는 순간에 접으면, 리포트에서 연 항목이 목록이 오기도 전에 닫힌다
    const opened: string[] = []
    renderPanel([makeMemo({ id: 'a', title: 'A' })], { openId: 'a', expanded: true, onOpen: (id) => opened.push(id) })
    expect(await screen.findAllByText('A')).not.toHaveLength(0)
    await new Promise((r) => setTimeout(r, 20))
    expect(opened).toEqual([])
  })
})
