import { describe, it, expect, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from '../client/ClientProvider'
import { AssetPanel } from './AssetPanel'
import type { Asset } from '@shared/models'
import type { OneDeskClient } from '@shared/client'

function asset(over: Partial<Asset> = {}): Asset {
  return {
    id: 'a1', workspaceId: 'w1', kind: 'skill', source: 'discovered',
    name: '알파', description: '스킬 설명', repoId: 'r1',
    filePath: '/tmp/api/.claude/skills/알파/SKILL.md', content: null,
    lastSeenAt: 1000, createdAt: 0, updatedAt: 0, ...over
  }
}

function makeClient(list: Asset[], over: Record<string, unknown> = {}): OneDeskClient {
  return {
    assets: {
      list: vi.fn().mockResolvedValue(list),
      createAuthored: vi.fn(),
      updateIfUnchanged: vi.fn(),
      remove: vi.fn(),
      rescan: vi.fn().mockResolvedValue(list),
      readBody: vi.fn().mockResolvedValue({ ok: true, content: '' }),
      ...over
    },
    events: { onItemChanged: () => () => {} }
  } as unknown as OneDeskClient
}

function renderPanel(client: OneDeskClient, props: Record<string, unknown> = {}) {
  render(
    <ClientProvider client={client}>
      <AssetPanel
        workspaceId="w1"
        repos={[]}
        repoId={null}
        context={{ keys: new Set<string>(), onToggle: vi.fn() }}
        {...props}
      />
    </ClientProvider>
  )
}

describe('AssetPanel', () => {
  it('kind로 나눠 보여준다', async () => {
    renderPanel(makeClient([
      asset({ id: 'a1', kind: 'skill', name: '알파' }),
      asset({ id: 'a2', kind: 'agent', name: '베타' })
    ]))
    expect(await screen.findByText('알파')).toBeInTheDocument()
    expect(screen.getByText('베타')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '스킬' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '에이전트' })).toBeInTheDocument()
  })

  it('이번 스캔에서 안 보인 파일은 목록에서 빠지고 "사라진 파일" 토글 안에서 "없음"으로 보인다 (docs/sdlc/asset-missing/)', async () => {
    // 스캔이 담긴 적 없는 것은 지웠으므로 여기 남은 사라진 행은 과거 run 때문에 남긴 것이다.
    renderPanel(makeClient([
      asset({ id: 'a1', name: '있음', lastSeenAt: 2000 }),
      asset({ id: 'a2', name: '사라짐', lastSeenAt: 1000 })
    ]))
    await screen.findByText('있음')
    expect(screen.queryByRole('listitem', { name: '사라짐' })).toBeNull()
    expect(screen.getByRole('heading', { name: '스킬' }).parentElement).toHaveTextContent('1')

    await userEvent.click(screen.getByRole('button', { name: /사라진 파일/ }))
    expect(screen.getByRole('listitem', { name: '사라짐' })).toHaveTextContent('없음')
    expect(screen.getByRole('listitem', { name: '있음' })).not.toHaveTextContent('없음')
  })

  it('사라진 파일이 없으면 토글도 없다', async () => {
    renderPanel(makeClient([asset({ id: 'a1', name: '있음', lastSeenAt: 2000 })]))
    await screen.findByText('있음')
    expect(screen.queryByRole('button', { name: /사라진 파일/ })).toBeNull()
  })

  it('authored에는 "없음"이 절대 붙지 않는다', async () => {
    // lastSeenAt이 null이다. 스캔과 무관하다.
    renderPanel(makeClient([
      asset({
        id: 'a1', name: '내가 쓴 것', source: 'authored',
        lastSeenAt: null, filePath: null, repoId: null
      }),
      asset({ id: 'a2', name: '발견된 것', lastSeenAt: 5000 })
    ]))
    await screen.findByText('내가 쓴 것')
    expect(screen.getByRole('listitem', { name: '내가 쓴 것' })).not.toHaveTextContent('없음')
  })

  it('새로고침을 누르면 다시 훑는다', async () => {
    const rescan = vi.fn().mockResolvedValue([asset({ name: '새로 발견' })])
    renderPanel(makeClient([], { rescan }))
    await userEvent.click(screen.getByRole('button', { name: '새로고침' }))
    expect(rescan).toHaveBeenCalledWith('w1')
    expect(await screen.findByText('새로 발견')).toBeInTheDocument()
  })

  it('담기 토글을 누르면 맥락에 담긴다', async () => {
    const onToggleContext = vi.fn()
    renderPanel(makeClient([asset({ name: '알파' })]), { context: { keys: new Set<string>(), onToggle: onToggleContext } })
    await screen.findByText('알파')
    await userEvent.click(screen.getByRole('button', { name: '알파 맥락에 담기' }))
    expect(onToggleContext).toHaveBeenCalledWith({ type: 'asset', id: 'a1', label: '알파' })
  })

  it('연 asset은 헤더에서 바로 담는다 — 축소하지 않아도 된다', async () => {
    const onToggle = vi.fn()
    renderPanel(makeClient([asset({ name: '알파' })]), {
      context: { keys: new Set<string>(), onToggle }, openId: 'a1', onOpen: vi.fn()
    })
    await userEvent.click(await screen.findByRole('button', { name: '대화에 담기' }))
    expect(onToggle).toHaveBeenCalledWith({ type: 'asset', id: 'a1', label: '알파' })
  })

  it('상세를 열었다 닫아도 추가 칸에 쓰던 글이 남는다 — 목록을 언마운트하지 않는다 (docs/sdlc/right-tabs/ FR-7)', async () => {
    const client = makeClient([asset({ name: '알파' })])
    const panel = (openId: string | null) => (
      <ClientProvider client={client}>
        <AssetPanel workspaceId="w1" repos={[]} repoId={null} openId={openId} onOpen={vi.fn()} />
      </ClientProvider>
    )
    const { rerender } = render(panel(null))
    await screen.findByText('알파')
    await userEvent.type(screen.getByPlaceholderText('새 asset 이름…'), '쓰던 이름')
    rerender(panel('a1'))
    expect(await screen.findByRole('textbox', { name: '이름' })).toHaveValue('알파')
    expect(screen.queryByRole('button', { name: '알파' })).toBeNull()
    rerender(panel(null))
    expect(screen.getByPlaceholderText('새 asset 이름…')).toHaveValue('쓰던 이름')
  })

  it('목록을 읽기 전에는 열린 항목을 닫지 않고, 읽었는데 없으면 닫는다 (docs/sdlc/right-tabs/ plan §0의 3)', async () => {
    let give: (list: Asset[]) => void = () => {}
    const list = vi.fn(() => new Promise<Asset[]>((resolve) => { give = resolve }))
    const onOpen = vi.fn()
    renderPanel(makeClient([], { list }), { openId: 'a1', onOpen })
    await waitFor(() => expect(list).toHaveBeenCalled())
    expect(onOpen).not.toHaveBeenCalled()
    await act(async () => { give([asset({ id: 'other' })]) })
    expect(onOpen).toHaveBeenCalledWith('a1')
  })

  it('workspace가 없으면 목록을 부르지 않는다', async () => {
    const client = makeClient([])
    renderPanel(client, { workspaceId: null })
    await waitFor(() => expect(client.assets.list).not.toHaveBeenCalled())
  })
})

describe('AssetPanel — authored 만들기', () => {
  it('이름을 넣으면 skill로 만든다', async () => {
    const createAuthored = vi.fn().mockResolvedValue(asset({ source: 'authored' }))
    renderPanel(makeClient([], { createAuthored }))

    await userEvent.type(screen.getByPlaceholderText('새 asset 이름…'), '내 스킬{Enter}')

    expect(createAuthored).toHaveBeenCalledWith({
      workspaceId: 'w1', kind: 'skill', name: '내 스킬'
    })
  })

  it('종류를 agent로 바꾸면 agent로 만든다', async () => {
    const createAuthored = vi.fn().mockResolvedValue(asset({ source: 'authored' }))
    renderPanel(makeClient([], { createAuthored }))

    await userEvent.selectOptions(screen.getByLabelText('새 asset 종류'), 'agent')
    await userEvent.type(screen.getByPlaceholderText('새 asset 이름…'), '내 agent{Enter}')

    expect(createAuthored).toHaveBeenCalledWith({
      workspaceId: 'w1', kind: 'agent', name: '내 agent'
    })
  })

  it('이름을 누르면 상세가 열린다', async () => {
    const onOpen = vi.fn()
    renderPanel(makeClient([asset({ name: '알파' })]), { onOpen })
    await userEvent.click(await screen.findByRole('button', { name: '알파' }))
    expect(onOpen).toHaveBeenCalledWith('a1')
  })
})

describe('AssetPanel — 출처와 필터', () => {
  const repos = [
    { id: 'r1', workspaceId: 'w1', name: 'api', path: '/tmp/api', description: null, sortOrder: 0, createdAt: 0 }
  ]

  it('출처를 세 가지로 구분해 보여준다', () => {
    // 이름에 라벨 단어를 넣지 않는다 — 넣으면 이름에 걸려 통과하는 자기충족 테스트가 된다.
    renderPanel(makeClient([
      asset({ id: 'a1', name: '하나', repoId: null, filePath: '/home/g/SKILL.md' }),
      asset({ id: 'a2', name: '둘', repoId: 'r1', filePath: '/tmp/api/a/SKILL.md' }),
      asset({
        id: 'a3', name: '셋', source: 'authored',
        repoId: null, filePath: null, lastSeenAt: null
      })
    ]), { repos })

    return waitFor(() => {
      expect(screen.getByRole('listitem', { name: '하나' })).toHaveTextContent('글로벌')
      expect(screen.getByRole('listitem', { name: '둘' })).toHaveTextContent('api')
      expect(screen.getByRole('listitem', { name: '셋' })).toHaveTextContent('앱에서 작성')
    })
  })

  it('repoId를 조회에 실어 보낸다', async () => {
    // 거르는 것은 저장소가 한다. 패널은 무엇을 물어볼지만 정한다.
    const client = makeClient([])
    renderPanel(client, { repoId: 'r1', repos })
    await waitFor(() => expect(client.assets.list)
      .toHaveBeenCalledWith({ workspaceId: 'w1', repoId: 'r1' }))
  })

  it('repo를 고르지 않으면 repoId 없이 묻는다', async () => {
    const client = makeClient([])
    renderPanel(client, { repoId: null })
    await waitFor(() => expect(client.assets.list)
      .toHaveBeenCalledWith({ workspaceId: 'w1', repoId: null }))
  })

  /** repo 루트의 지시 파일 (docs/sdlc/repo-instructions/ FR-7·FR-8·FR-10) */
  describe('지시 파일', () => {
    const rows = [
      asset({ id: 'a1', kind: 'skill', name: '알파' }),
      asset({ id: 'i1', kind: 'instructions', name: 'CLAUDE.md', filePath: '/tmp/api/CLAUDE.md' })
    ]

    it('지시 파일 절에 지시 파일만 보인다', async () => {
      renderPanel(makeClient(rows))
      expect(await screen.findByText('CLAUDE.md')).toBeInTheDocument()
      const section = screen.getByRole('heading', { name: '지시 파일' }).closest('section')!
      expect(within(section).getByText('CLAUDE.md')).toBeInTheDocument()
      expect(within(section).queryByText('알파')).toBeNull()
    })

    it('지시 파일 줄에는 담기 버튼이 없다 — CLI가 알아서 읽는다', async () => {
      renderPanel(makeClient(rows))
      await screen.findByText('CLAUDE.md')
      expect(screen.queryByRole('button', { name: 'CLAUDE.md 맥락에 담기' })).toBeNull()
      // skill 줄에는 그대로 있다 — 조건이 통째로 사라진 것이 아니다.
      expect(screen.getByRole('button', { name: '알파 맥락에 담기' })).toBeInTheDocument()
    })

    it('열어도 헤더에 담기 버튼이 없다', async () => {
      renderPanel(makeClient(rows), { openId: 'i1', onOpen: vi.fn() })
      await screen.findByLabelText('이름')
      expect(screen.queryByRole('button', { name: '대화에 담기' })).toBeNull()
    })

    it('이름을 누르면 상세가 열린다 — 보기는 된다', async () => {
      const onOpen = vi.fn()
      renderPanel(makeClient(rows), { onOpen })
      await userEvent.click(await screen.findByRole('button', { name: 'CLAUDE.md' }))
      expect(onOpen).toHaveBeenCalledWith('i1')
    })

    it('새 asset 종류에 instructions가 없다', async () => {
      renderPanel(makeClient([]))
      const select = await screen.findByLabelText('새 asset 종류')
      const options = within(select).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)
      expect(options).toEqual(['skill', 'agent'])
    })
  })

})
