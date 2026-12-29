import { useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import { useClient } from '../client/ClientProvider'
import { useDebouncedSave } from '../hooks/useDebouncedSave'
import { ConflictBanner } from './ConflictBanner'
import { ConfirmButton } from './ConfirmButton'
import { BodyField } from './BodyField'
import { useSingleClose, type CloseDetail } from '../hooks/useDetailClose'
import { useStuck } from './Panel'
import type { Asset } from '@shared/models'

export function AssetDetail({ asset, onChanged, onDeleted, onRequestClose, closeRef, onStuck }: {
  asset: Asset
  /** 목록을 다시 읽게 한다 */
  onChanged: () => void
  onDeleted: () => void
  /** 닫기를 청한다. 대기 중인 저장을 흘려보낸 뒤에만 부른다 — 이슈·메모 상세와 같다 (docs/sdlc/right-tabs/ FR-10) */
  onRequestClose: () => void
  closeRef: Ref<CloseDetail>
  /** 충돌이나 오류가 섰음을 알린다 — 패널 창에는 탭이 없어 받는 곳이 없다 */
  onStuck: ((stuck: boolean) => void) | undefined
}) {
  const client = useClient()
  const [name, setName] = useState(asset.name)
  const [body, setBody] = useState(asset.content ?? '')
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflictState] = useState<Asset | null>(null)
  // 닫는 길은 flush를 기다린 뒤 충돌을 봐야 하는데 클로저의 conflict는 그 전 렌더의 값이다 — 판단은 ref가 맡는다(이슈·메모와 같다)
  const conflictRef = useRef<Asset | null>(null)
  function setConflict(next: Asset | null) {
    conflictRef.current = next
    setConflictState(next)
  }
  // 낙관적 잠금의 기대값. **성공한 모든 쓰기가 이것을 갱신한다** (설계 §6-2).
  // 안 하면 다음 자동 저장이 낡은 값을 들고 가 자기 자신과 충돌한다.
  const expected = useRef(asset.updatedAt)

  /**
   * discovered는 앱에서 고칠 수 없다 — 본문은 파일이 원본이고, 앱이 고치면
   * 어느 쪽이 진짜인지 알 수 없게 된다 (설계 §6-2).
   */
  const readOnly = asset.source === 'discovered'

  // discovered의 본문은 DB에 없다 — 파일의 지금 내용을 id로 읽어 온다
  // (docs/sdlc/repo-instructions/ FR-1·FR-3). 못 읽으면 빈 칸이 아니라 실패 문구가
  // 본문 자리에 들어간다 — 빈 칸은 "파일이 비었다"로 읽힌다(FR-2).
  useEffect(() => {
    if (!readOnly) return
    let alive = true
    setBody('읽는 중…')
    client.assets.readBody(asset.id)
      .then((result) => {
        if (!alive) return
        setBody(result.ok ? result.content : result.reason)
      })
      .catch((err: unknown) => {
        if (alive) setBody(err instanceof Error ? err.message : String(err))
      })
    return () => { alive = false }
  }, [client, asset.id, readOnly])

  async function persist(patch: { name?: string; content?: string }) {
    setError(null)
    const result = await client.assets.updateIfUnchanged({
      id: asset.id, ...patch, expectedUpdatedAt: expected.current
    })
    if (!result.ok) { setConflict(result.current); return false }
    expected.current = result.asset.updatedAt
    onChanged()
    return true
  }

  useStuck(onStuck, conflict !== null || error !== null)

  const bodySave = useDebouncedSave(async (value) => {
    // 배너가 떠 있으면 멈춘다. 계속 재시도하면 결국 덮어쓰기가 되어 잠금이 무의미해진다.
    // 저장하지 못했으면 false다 — 창 닫기가 그것을 보고 닫지 않는다 (item-windows FR-16b).
    if (conflict) return false
    try { return await persist({ content: value }) }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); return false }
  })

  const nameSave = useDebouncedSave(async (value) => {
    // 저장하지 못했으면 false다 — 창 닫기가 그것을 보고 닫지 않는다 (item-windows FR-16b).
    if (conflict) return false
    try { return await persist({ name: value }) }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); return false }
  })

  const requestClose = useSingleClose(async () => {
    try {
      const nameSaved = await nameSave.flush()
      const bodySaved = await bodySave.flush()
      if (!nameSaved || !bodySaved) return false
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    }
    if (conflictRef.current) return false
    onRequestClose()
    return true
  })
  useImperativeHandle(closeRef, () => requestClose)

  // 문서까지 올라가면 상세가 그 자리에서 언마운트되고 흘려보낸 저장의 충돌이 말없이 사라진다 (IssueDetail의 같은 자리)
  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    void requestClose()
  }

  return (
    <div className="detail" onKeyDown={handleKeyDown}>
      {conflict && (
        <ConflictBanner
          onReload={() => {
            // 스테일한 텍스트를 든 디바운스 타이머를 버린다 — 남겨두면 새로 맞춰진
            // 기대값과 함께 옛 값을 몰래 써버려 화면과 DB가 갈린다.
            bodySave.cancel()
            nameSave.cancel()
            setName(conflict.name)
            setBody(conflict.content ?? '')
            expected.current = conflict.updatedAt
            setConflict(null)
            onChanged()
          }}
          onOverwrite={() => {
            // 화면의 글을 통째로 쓴다. 저장하지 못해 남겨 둔 값을 두면 다음 닫기가 그 옛 글을 한 번 더 쓴다
            bodySave.cancel()
            nameSave.cancel()
            void (async () => {
              try {
                // 지금 저장된 값을 기대값으로 삼아 다시 쓴다. 별도의 무보호 갱신을
                // 두지 않는 이유다 — 그 사이 또 바뀌었다면 다시 배너가 뜨는 것이 맞다.
                const result = await client.assets.updateIfUnchanged({
                  id: asset.id, name, content: body, expectedUpdatedAt: conflict.updatedAt
                })
                if (!result.ok) { setConflict(result.current); return }
                expected.current = result.asset.updatedAt
                setConflict(null)
                onChanged()
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err))
              }
            })()
          }}
        />
      )}
      {error && <div role="alert" className="form-error">{error}</div>}

      <input
        aria-label="이름"
        className="detail-title"
        value={name}
        readOnly={readOnly}
        onChange={(e) => { setName(e.target.value); nameSave.schedule(e.target.value) }}
        onBlur={() => { void nameSave.flush() }}
      />

      {/* 경로는 계속 띄운다 — 본문이 어느 파일의 것인지 보여야 한다 (설계 §6-2). */}
      {readOnly && <div className="asset-path">{asset.filePath}</div>}

      {/* 마크다운으로 그리지 않는다 — 외부 repo의 파일이라 신뢰할 수 없는 입력이다
          (설계 §6-3). */}
      <BodyField
        value={body}
        readOnly={readOnly}
        onChange={(next) => { setBody(next); bodySave.schedule(next) }}
        onBlur={() => { void bodySave.flush() }}
      />

      <div className="detail-actions">
        <ConfirmButton
          label="삭제"
          confirmLabel="정말 삭제?"
          onConfirm={() => {
            bodySave.cancel()
            nameSave.cancel()
            void (async () => {
              try { await client.assets.remove(asset.id); onDeleted() }
              catch (err) { setError(err instanceof Error ? err.message : String(err)) }
            })()
          }}
        />
      </div>
    </div>
  )
}
