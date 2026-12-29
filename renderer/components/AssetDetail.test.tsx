import { beforeEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClientProvider } from '../client/ClientProvider'
import { AssetDetail } from './AssetDetail'
import type { CloseDetail } from '../hooks/useDetailClose'
import type { Asset } from '@shared/models'
import type { OneDeskClient } from '@shared/client'

function asset(over: Partial<Asset> = {}): Asset {
  return {
    id: 'a1', workspaceId: 'w1', kind: 'skill', source: 'authored',
    name: '내 스킬', description: null, repoId: null, filePath: null,
    content: '처음', lastSeenAt: null, createdAt: 0, updatedAt: 1, ...over
  }
}

function makeClient(over: Record<string, unknown> = {}): OneDeskClient {
  return {
    assets: {
      list: vi.fn().mockResolvedValue([]),
      createAuthored: vi.fn(),
      updateIfUnchanged: vi.fn().mockResolvedValue({ ok: true, asset: asset({ updatedAt: 2 }) }),
      remove: vi.fn(),
      rescan: vi.fn(),
      readBody: vi.fn().mockResolvedValue({ ok: true, content: '' }),
      ...over
    }
  } as unknown as OneDeskClient
}

const onRequestClose = vi.fn()
const onStuck = vi.fn()
const closeRef: { current: CloseDetail | null } = { current: null }
beforeEach(() => { onRequestClose.mockClear() })

function renderDetail(a: Asset, over: Record<string, unknown> = {}) {
  const client = makeClient(over)
  render(
    <ClientProvider client={client}>
      <AssetDetail asset={a} onChanged={vi.fn()} onDeleted={vi.fn()} onRequestClose={onRequestClose} closeRef={closeRef} onStuck={onStuck} />
    </ClientProvider>
  )
  // 본문이 있으면 읽기(마크다운)로 시작한다 (item-windows FR-21) — 이 파일의 테스트는 편집칸을 다루므로 편집(discovered는 원문 보기)으로 옮긴다.
  const raw = screen.queryByRole('button', { name: a.source === 'discovered' ? '원문 보기' : '원문 편집' })
  if (raw && raw.getAttribute('aria-pressed') === 'false') fireEvent.click(raw)
  return client
}

describe('AssetDetail', () => {
  it('discovered는 읽기 전용이고 경로를 보여준다', async () => {
    // 본문은 파일이 원본이다. 앱이 고치면 어느 쪽이 진짜인지 알 수 없게 된다 (설계 §6-2).
    renderDetail(asset({
      source: 'discovered', filePath: '/tmp/api/SKILL.md', content: null, lastSeenAt: 5
    }))
    expect(await screen.findByText('/tmp/api/SKILL.md')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '본문' })).toHaveAttribute('readonly')
    expect(screen.getByRole('textbox', { name: '이름' })).toHaveAttribute('readonly')
  })

  it('Esc는 저장을 끝낸 뒤 닫기를 청한다 — 이슈·메모 상세와 같다 (docs/sdlc/right-tabs/ FR-10)', async () => {
    const client = renderDetail(asset({ content: '처음' }))
    await userEvent.type(screen.getByRole('textbox', { name: '본문' }), '!')
    fireEvent.keyDown(screen.getByRole('textbox', { name: '본문' }), { key: 'Escape' })
    await waitFor(() => expect(onRequestClose).toHaveBeenCalledOnce())
    expect(client.assets.updateIfUnchanged).toHaveBeenCalledWith(expect.objectContaining({ content: '처음!' }))
  })

  it('닫다가 난 충돌은 배너로 남고 닫지 않는다 (docs/sdlc/right-tabs/ FR-10)', async () => {
    renderDetail(asset({ content: '처음' }), {
      updateIfUnchanged: vi.fn().mockResolvedValue({ ok: false, current: asset({ content: '다른 창', updatedAt: 9 }) })
    })
    await userEvent.type(screen.getByRole('textbox', { name: '본문' }), '!')
    fireEvent.keyDown(screen.getByRole('textbox', { name: '본문' }), { key: 'Escape' })
    expect(await screen.findByText(/그 사이 바뀌었습니다/)).toBeInTheDocument()
    expect(onRequestClose).not.toHaveBeenCalled()
    await act(async () => { expect(await closeRef.current!()).toBe(false) })
  })

  it('저장이 계속 실패하면 몇 번을 눌러도 닫지 않고 탭에 알린다 (right-tabs FR-9·10)', async () => {
    renderDetail(asset({ content: '처음' }), { updateIfUnchanged: vi.fn(async () => { throw new Error('DB가 잠겼습니다') }) })
    await userEvent.type(screen.getByRole('textbox', { name: '본문' }), '!')
    for (let i = 0; i < 2; i++) await act(async () => { expect(await closeRef.current!()).toBe(false) })
    expect(onRequestClose).not.toHaveBeenCalled()
    expect(onStuck).toHaveBeenLastCalledWith(true)
  })

  it('authored 본문을 고치면 저장된다', async () => {
    const client = renderDetail(asset({ content: '처음', updatedAt: 1 }))
    await userEvent.type(screen.getByRole('textbox', { name: '본문' }), '!')
    await waitFor(() => expect(client.assets.updateIfUnchanged).toHaveBeenCalledWith(
      expect.objectContaining({ expectedUpdatedAt: 1 })
    ))
  })

  it('성공한 저장마다 기대값을 갱신한다', async () => {
    // 안 하면 다음 자동 저장이 낡은 expectedUpdatedAt을 들고 가 자기 자신과 충돌한다.
    const updateIfUnchanged = vi.fn()
      .mockResolvedValueOnce({ ok: true, asset: asset({ updatedAt: 2 }) })
      .mockResolvedValueOnce({ ok: true, asset: asset({ updatedAt: 3 }) })
    renderDetail(asset({ content: '처음', updatedAt: 1 }), { updateIfUnchanged })

    const box = screen.getByRole('textbox', { name: '본문' })
    await userEvent.type(box, 'a')
    await waitFor(() => expect(updateIfUnchanged).toHaveBeenCalledTimes(1))
    await userEvent.type(box, 'b')
    await waitFor(() => expect(updateIfUnchanged).toHaveBeenCalledTimes(2))

    expect(updateIfUnchanged.mock.calls[1]![0]).toMatchObject({ expectedUpdatedAt: 2 })
  })

  it('충돌하면 배너를 띄운다', async () => {
    const updateIfUnchanged = vi.fn().mockResolvedValue({
      ok: false, current: asset({ content: '남이 고침', updatedAt: 9 })
    })
    renderDetail(asset({ content: '처음', updatedAt: 1 }), { updateIfUnchanged })
    await userEvent.type(screen.getByRole('textbox', { name: '본문' }), '!')
    expect(await screen.findByRole('alert')).toHaveTextContent(/바뀌었습니다/)
  })

  it('다시 불러오기는 저장된 값으로 되돌린다', async () => {
    const updateIfUnchanged = vi.fn().mockResolvedValue({
      ok: false, current: asset({ content: '남이 고침', updatedAt: 9 })
    })
    renderDetail(asset({ content: '처음', updatedAt: 1 }), { updateIfUnchanged })
    await userEvent.type(screen.getByRole('textbox', { name: '본문' }), '!')
    await screen.findByRole('alert')

    await userEvent.click(screen.getByRole('button', { name: '다시 불러오기' }))
    expect(screen.getByRole('textbox', { name: '본문' })).toHaveValue('남이 고침')
  })

  /** discovered의 본문 보기 (docs/sdlc/repo-instructions/ FR-1·FR-2·FR-4) */
  describe('discovered 본문', () => {
    const discovered = asset({
      id: 'd1', source: 'discovered', content: null, filePath: '/tmp/api/CLAUDE.md',
      lastSeenAt: 1, kind: 'instructions', name: 'CLAUDE.md'
    })

    it('상세를 열면 readBody를 그 id로 부르고 본문을 보여준다', async () => {
      const client = renderDetail(discovered, {
        readBody: vi.fn().mockResolvedValue({ ok: true, content: '# 이 repo의 규칙\n' })
      })
      expect(client.assets.readBody).toHaveBeenCalledWith('d1')
      await waitFor(() =>
        expect(screen.getByLabelText('본문')).toHaveValue('# 이 repo의 규칙\n'))
      expect(screen.getByLabelText('본문')).toHaveAttribute('readonly')
    })

    it('못 읽으면 빈 칸이 아니라 실패가 보인다', async () => {
      renderDetail(discovered, {
        readBody: vi.fn().mockResolvedValue({ ok: false, reason: '파일을 읽을 수 없습니다: /tmp/api/CLAUDE.md' })
      })
      await waitFor(() =>
        expect(screen.getByLabelText('본문')).toHaveValue('파일을 읽을 수 없습니다: /tmp/api/CLAUDE.md'))
    })

    it('authored는 readBody를 부르지 않는다 — DB 본문을 편집한다', () => {
      const client = renderDetail(asset({ source: 'authored', content: '처음' }), {
        readBody: vi.fn()
      })
      expect(client.assets.readBody).not.toHaveBeenCalled()
      expect(screen.getByLabelText('본문')).toHaveValue('처음')
    })
  })

})

describe('AssetDetail 본문 읽기 (docs/sdlc/item-windows/ FR-20)', () => {
  it('discovered 본문은 읽어 온 뒤 마크다운으로 읽힌다', async () => {
    render(
      <ClientProvider client={makeClient({ readBody: vi.fn().mockResolvedValue({ ok: true, content: '# 규칙\n\n**하나**' }) })}>
        <AssetDetail onRequestClose={vi.fn()} closeRef={{ current: null }} onStuck={undefined} asset={asset({ source: 'discovered', filePath: '/tmp/a/SKILL.md', content: null, lastSeenAt: 1 })} onChanged={vi.fn()} onDeleted={vi.fn()} />
      </ClientProvider>
    )
    expect(await screen.findByRole('heading', { name: '규칙' })).toBeInTheDocument()
    expect(screen.getByText('하나').tagName).toBe('STRONG')
  })
})
