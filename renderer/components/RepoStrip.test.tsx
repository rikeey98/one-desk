import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from '../client/ClientProvider'
import { RepoStrip, deleteConfirmLabel } from './RepoStrip'
import type { OneDeskClient } from '@shared/client'
import type { Repo } from '@shared/models'

const repos: Repo[] = [
  { id: 'r1', workspaceId: 'w1', name: 'api-server', path: '/tmp/api', description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 },
  { id: 'r2', workspaceId: 'w1', name: 'web-client', path: '/tmp/web', description: null, sortOrder: 0, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: 0 }
]

// 그림 개수 경고(docs/sdlc/drawings/ FR-19)가 그림 목록을 읽고 바뀜 알림을 듣는다 — 가짜 클라이언트마다 얹는다
const drawingStubs = {
  drawings: { list: vi.fn(async () => []) },
  events: { onItemChanged: () => () => {} }
}

const client = {
  ...drawingStubs,
  repos: { list: vi.fn().mockResolvedValue(repos), create: vi.fn(), remove: vi.fn() }
} as unknown as OneDeskClient

describe('RepoStrip', () => {
  it('repo 카드를 모두 보여준다', async () => {
    render(
      <ClientProvider client={client}>
        <RepoStrip
          workspaceId="w1"
          repos={repos}
          error={null}
          refresh={vi.fn()}
          selectedRepoId={null}
          onSelect={vi.fn()}
          chipKeys={new Set()}
          onToggleContext={vi.fn()}
          onDeleted={vi.fn()}
          openRequested={false}
          onOpenConsumed={() => {}}
        />
      </ClientProvider>
    )
    expect(await screen.findByText('api-server')).toBeTruthy()
    expect(screen.getByText('web-client')).toBeTruthy()
  })

  it('선택된 repo를 다시 클릭하면 선택이 해제된다', async () => {
    const onSelect = vi.fn()
    render(
      <ClientProvider client={client}>
        <RepoStrip
          workspaceId="w1"
          repos={repos}
          error={null}
          refresh={vi.fn()}
          selectedRepoId="r1"
          onSelect={onSelect}
          chipKeys={new Set()}
          onToggleContext={vi.fn()}
          onDeleted={vi.fn()}
          openRequested={false}
          onOpenConsumed={() => {}}
        />
      </ClientProvider>
    )
    await userEvent.click(await screen.findByText('api-server'))
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(null))
  })

  // 등록 결과가 눈에 보여야 한다 — WSL로 등록됐는지 설정에 가 보지 않아도 안다 (docs/sdlc/wsl-repo-setup/ FR-6)
  it('WSL repo 카드는 이름 뒤에 WSL 표식과 배포판·Linux 경로 풍선을 단다 — 접근성 이름은 그대로다', async () => {
    const mixed: Repo[] = [
      { ...repos[0]!, id: 'w', name: 'wsl-api', path: '\\\\wsl$\\Ubuntu-24.04\\home\\me\\api', agentEnv: 'wsl' },
      repos[1]!
    ]
    render(
      <ClientProvider client={client}>
        <RepoStrip
          workspaceId="w1"
          repos={mixed}
          error={null}
          refresh={vi.fn()}
          selectedRepoId={null}
          onSelect={vi.fn()}
          chipKeys={new Set()}
          onToggleContext={vi.fn()}
          onDeleted={vi.fn()}
          openRequested={false}
          onOpenConsumed={() => {}}
        />
      </ClientProvider>
    )
    // 복사하는 것은 풍선의 표시가 아니라 등록한 경로 그대로다
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      await userEvent.click(await screen.findByRole('button', { name: 'wsl-api 경로 복사' }))
      expect(writeText).toHaveBeenLastCalledWith('\\\\wsl$\\Ubuntu-24.04\\home\\me\\api')
      await userEvent.click(screen.getByRole('button', { name: 'web-client 경로 복사' }))
      expect(writeText).toHaveBeenLastCalledWith('/tmp/web')
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard')
    }
    const card = await screen.findByRole('button', { name: 'wsl-api repo' })
    expect(card).toHaveTextContent('wsl-apiWSL')
    expect(card).toHaveAttribute('title', 'WSL · Ubuntu-24.04 · /home/me/api')
    const host = screen.getByRole('button', { name: 'web-client repo' })
    expect(host).not.toHaveTextContent('WSL')
    expect(host).toHaveAttribute('title', '/tmp/web')
  })
})

describe('RepoStrip 맥락 담기 토글', () => {
  // 이슈·메모 목록과 같은 약속이다 — 셋이 같은 모양이어야 같은 동작으로 읽힌다.
  function renderStrip(chipKeys = new Set<string>()) {
    render(
      <ClientProvider client={client}>
        <RepoStrip
          workspaceId="w1"
          repos={repos}
          error={null}
          refresh={vi.fn()}
          selectedRepoId={null}
          onSelect={vi.fn()}
          chipKeys={chipKeys}
          onToggleContext={vi.fn()}
          onDeleted={vi.fn()}
          openRequested={false}
          onOpenConsumed={() => {}}
        />
      </ClientProvider>
    )
  }

  it('토글이 카드보다 앞에 온다', () => {
    renderStrip()
    const pick = screen.getByRole('button', { name: 'api-server 맥락에 담기' })
    expect(pick.parentElement!.firstElementChild).toBe(pick)
  })

  it('담긴 상태를 aria-pressed로 알린다 — 이슈·메모 짝과 대칭이다', () => {
    renderStrip(new Set(['repo:r1']))
    expect(screen.getByRole('button', { name: 'api-server 맥락에 담기' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'web-client 맥락에 담기' })).toHaveAttribute('aria-pressed', 'false')
  })
})

describe('RepoStrip 세로 목록', () => {
  function renderStrip() {
    return render(
      <ClientProvider client={client}>
        <RepoStrip
          workspaceId="w1"
          repos={repos}
          error={null}
          refresh={vi.fn()}
          selectedRepoId={null}
          onSelect={vi.fn()}
          chipKeys={new Set()}
          onToggleContext={vi.fn()}
          onDeleted={vi.fn()}
          openRequested={false}
          onOpenConsumed={() => {}}
        />
      </ClientProvider>
    )
  }

  it('repo 슬롯은 전부 목록 안에 들어간다', () => {
    const { container } = renderStrip()
    const list = container.querySelector('.repo-list')!
    expect(list).toBeTruthy()
    expect(list.querySelectorAll('.repo-slot')).toHaveLength(repos.length)
  })

  it('추가 폼은 "repo 등록"을 눌러야 펼쳐지고, 목록 밖에 있다', async () => {
    // 등록은 repo마다 한 번 있는 일이라 평소엔 접혀 있다. 펼쳐진 폼이 목록 안으로
    // 들어가면 repo가 늘어났을 때 스크롤을 끝까지 내려야만 닿는다.
    const { container } = renderStrip()
    expect(container.querySelector('form.add-repo-form')).toBeNull()
    const toggle = screen.getByRole('button', { name: 'repo 등록' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(toggle)
    const form = container.querySelector('form.add-repo-form')!
    expect(form).toBeTruthy()
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(container.querySelector('.repo-list')!.contains(form)).toBe(false)
    expect(container.querySelector('.repo-strip')!.contains(form)).toBe(true)
    await userEvent.click(toggle)
    expect(container.querySelector('form.add-repo-form')).toBeNull()
  })

  it('경로는 화면에 없고 hover(title)로만 닿는다 — 사이드바에는 둘 자리가 없다', () => {
    renderStrip()
    const card = screen.getByTitle('/tmp/api')
    expect(card).toHaveTextContent('api-server')
    expect(screen.queryByText('/tmp/api')).toBeNull()
  })
})

describe('RepoStrip repo 관리', () => {
  function renderWith(over: { rename?: unknown; remove?: unknown; refresh?: () => Promise<void>; onDeleted?: (id: string) => void; drawings?: unknown } = {}) {
    const c = {
      ...drawingStubs,
      ...(over.drawings ? { drawings: { list: over.drawings } } : {}),
      repos: {
        list: vi.fn().mockResolvedValue(repos),
        create: vi.fn(),
        rename: over.rename ?? vi.fn().mockResolvedValue(undefined),
        remove: over.remove ?? vi.fn().mockResolvedValue(undefined)
      }
    } as unknown as OneDeskClient
    render(
      <ClientProvider client={c}>
        <RepoStrip
          workspaceId="w1"
          repos={repos}
          error={null}
          refresh={over.refresh ?? vi.fn().mockResolvedValue(undefined)}
          selectedRepoId={null}
          onSelect={vi.fn()}
          chipKeys={new Set()}
          onToggleContext={vi.fn()}
          onDeleted={over.onDeleted ?? vi.fn()}
          openRequested={false}
          onOpenConsumed={() => {}}
        />
      </ClientProvider>
    )
    return c
  }

  it('이름 바꾸기를 누르면 그 자리가 입력창이 된다', async () => {
    renderWith()
    await userEvent.click(screen.getByRole('button', { name: 'api-server 이름 바꾸기' }))
    expect(screen.getByRole('textbox', { name: 'api-server 새 이름' })).toBeInTheDocument()
  })

  it('저장하면 rename을 부르고 목록을 다시 읽는다', async () => {
    const rename = vi.fn().mockResolvedValue(undefined)
    const refresh = vi.fn().mockResolvedValue(undefined)
    renderWith({ rename, refresh })

    await userEvent.click(screen.getByRole('button', { name: 'api-server 이름 바꾸기' }))
    const input = screen.getByRole('textbox', { name: 'api-server 새 이름' })
    await userEvent.clear(input)
    await userEvent.type(input, 'api-v2{Enter}')

    await waitFor(() => expect(rename).toHaveBeenCalledWith('r1', 'api-v2'))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  it('삭제는 두 번 눌러야 한다 — repo 삭제는 이슈·메모의 태그만 떼고 본문은 남긴다', async () => {
    const remove = vi.fn().mockResolvedValue(undefined)
    const onDeleted = vi.fn()
    renderWith({ remove, onDeleted })

    await userEvent.click(screen.getByRole('button', { name: 'api-server 삭제' }))
    expect(remove).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: /정말/ }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('r1'))
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('r1'))
  })

  it('그 repo에 그림이 있으면 확인 글이 개수를 말한다 — 다른 repo의 그림은 세지 않는다 (docs/sdlc/drawings/ FR-19)', async () => {
    const remove = vi.fn().mockResolvedValue(undefined)
    const list = vi.fn(async () => [
      { id: 'd1', workspaceId: 'w1', repoId: 'r1', title: '그림 1', createdAt: 1, updatedAt: 1 },
      { id: 'd2', workspaceId: 'w1', repoId: 'r1', title: '그림 2', createdAt: 2, updatedAt: 2 },
      { id: 'd3', workspaceId: 'w1', repoId: 'r2', title: '그림 1', createdAt: 3, updatedAt: 3 }
    ])
    renderWith({ remove, drawings: list })
    await waitFor(() => expect(list).toHaveBeenCalledWith({ workspaceId: 'w1' }))

    await userEvent.click(screen.getByRole('button', { name: 'api-server 삭제' }))
    expect(await screen.findByRole('button', { name: '그림 2개도 지워집니다 · 정말 삭제?' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '그림 2개도 지워집니다 · 정말 삭제?' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('r1'))
  })

  it('그림이 없으면 확인 글은 그대로다', () => {
    expect(deleteConfirmLabel(0)).toBe('정말 삭제?')
    expect(deleteConfirmLabel(1)).toBe('그림 1개도 지워집니다 · 정말 삭제?')
  })
})

describe('RepoStrip VS Code로 열기', () => {
  function renderStrip(c: OneDeskClient) {
    return render(
      <ClientProvider client={c}>
        <RepoStrip
          workspaceId="w1"
          repos={repos}
          error={null}
          refresh={vi.fn()}
          selectedRepoId={null}
          onSelect={vi.fn()}
          chipKeys={new Set()}
          onToggleContext={vi.fn()}
          onDeleted={vi.fn()}
          openRequested={false}
          onOpenConsumed={() => {}}
        />
      </ClientProvider>
    )
  }

  it('버튼을 누르면 그 repo의 id로 연다', async () => {
    const openInEditor = vi.fn().mockResolvedValue(undefined)
    renderStrip({ ...drawingStubs, repos: { ...client.repos, openInEditor } } as unknown as OneDeskClient)

    await userEvent.click(await screen.findByLabelText('web-client VS Code로 열기'))

    await waitFor(() => expect(openInEditor).toHaveBeenCalledWith('r2'))
  })

  it('열기에 실패하면 이유를 보여준다', async () => {
    // 조용히 아무 일도 안 일어나면 VS Code가 없는 것인지 버튼이 죽은 것인지 모른다.
    const openInEditor = vi.fn().mockRejectedValue(new Error('VS Code가 설치돼 있지 않습니다'))
    renderStrip({ ...drawingStubs, repos: { ...client.repos, openInEditor } } as unknown as OneDeskClient)

    await userEvent.click(await screen.findByLabelText('api-server VS Code로 열기'))

    expect(await screen.findByRole('alert')).toHaveTextContent('VS Code가 설치돼 있지 않습니다')
  })
})

describe('홈 준비 단계 ② — openRequested (docs/sdlc/home/ FR-16)', () => {
  it('등록 폼을 펼쳐 이름 칸에 포커스하고 요청을 치운다', async () => {
    const consumed = vi.fn()
    const client = {
      ...drawingStubs,
      repos: { list: vi.fn(async () => []), create: vi.fn(), remove: vi.fn(), rename: vi.fn(), openInEditor: vi.fn() },
      wsl: { listDistros: vi.fn(async () => ({ supported: false, distros: [], reason: 'x' })) },
      app: { pickDirectory: vi.fn() }
    } as unknown as OneDeskClient
    render(
      <ClientProvider client={client}>
        <RepoStrip
          workspaceId="w1" repos={[]} error={null} refresh={vi.fn().mockResolvedValue(undefined)}
          selectedRepoId={null} onSelect={vi.fn()} chipKeys={new Set()} onToggleContext={vi.fn()} onDeleted={vi.fn()}
          openRequested={true} onOpenConsumed={consumed}
        />
      </ClientProvider>
    )
    await waitFor(() => expect(screen.getByPlaceholderText('repo 이름')).toHaveFocus())
    expect(screen.getByRole('button', { name: 'repo 등록' })).toHaveAttribute('aria-expanded', 'true')
    expect(consumed).toHaveBeenCalled()
  })
})
