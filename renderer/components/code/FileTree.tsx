import { useState, type KeyboardEvent } from 'react'
import { IconChevronRight, IconFile } from '../icons'
import type { TreeRow } from '../../code/tree'
import type { FileHit } from '@shared/models'

const IGNORED_DESCRIPTION = 'git이 무시함, 읽기 전용'

/** 보이는 표시일 뿐이다 — 이름에 섞이면 줄의 이름이 파일 이름이 아니게 된다. 뜻은 `aria-description`이 말한다 */
function IgnoredMark() {
  return <span className="code-tree-ignored-mark" aria-hidden="true">무시됨</span>
}

/**
 * 코드 칸의 트리와 찾기 (docs/sdlc/code-editor/ FR-8·FR-9). **그리기만 한다** — 줄은 `code/tree.ts`가, 퍼지 결과는
 * `files.search`(`useFileSearch`)가 만든다. 펼침은 스토어가 쥔다. 여기 state는 찾기 결과에서 고른 줄뿐이다.
 */
export function FileTree({ rows, empty, ignored, openPath, dirtyPaths, query, onQueryChange, search, onToggleDir, onOpenFile }: {
  rows: TreeRow[]
  /** 목록을 읽었는데 파일이 하나도 없다 */
  empty: boolean
  /** git이 무시하는 파일 — 찾기 결과가 표시한다. 트리 줄은 제가 안다 */
  ignored: ReadonlySet<string>
  openPath: string | null
  /** 저장하지 않은 파일 — 줄에 점이 선다(FR-20) */
  dirtyPaths: ReadonlySet<string>
  query: string
  onQueryChange: (query: string) => void
  /** 찾기 결과. 질의가 비면 null — 트리를 그린다 */
  search: { files: FileHit[]; reason: string | null; loading: boolean } | null
  onToggleDir: (path: string) => void
  onOpenFile: (path: string) => void
}) {
  const [picked, setPicked] = useState(0)
  const results = search?.files ?? []
  const pickedIndex = Math.min(picked, Math.max(0, results.length - 1))

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!search) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setPicked(Math.min(pickedIndex + 1, results.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setPicked(Math.max(pickedIndex - 1, 0)) }
    else if (e.key === 'Enter' && results[pickedIndex]) { e.preventDefault(); onOpenFile(results[pickedIndex]!.path) }
  }

  return (
    <div className="code-tree">
      <input
        className="code-tree-filter"
        type="search"
        aria-label="파일 이름으로 찾기"
        placeholder="파일 이름으로 찾기"
        value={query}
        onChange={(e) => { onQueryChange(e.target.value); setPicked(0) }}
        onKeyDown={onKeyDown}
      />
      {search
        ? (
          <ul className="code-tree-list" role="listbox" aria-label="찾은 파일">
            {search.reason && <li className="code-tree-note">{search.reason}</li>}
            {!search.reason && !search.loading && results.length === 0 && (
              <li className="code-tree-note">일치하는 파일이 없습니다</li>
            )}
            {results.map((hit, i) => (
              <li
                key={hit.path}
                role="option"
                aria-selected={i === pickedIndex}
                className={['code-tree-row', i === pickedIndex && 'code-tree-picked', ignored.has(hit.path) && 'code-tree-ignored'].filter(Boolean).join(' ')}
                title={hit.path}
                {...(ignored.has(hit.path) ? { 'aria-description': IGNORED_DESCRIPTION } : {})}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onOpenFile(hit.path)}
              >
                <IconFile className="code-tree-icon" width="12" height="12" />
                <span className="path-text code-tree-name">{hit.path}</span>
                {ignored.has(hit.path) && <IgnoredMark />}
                {dirtyPaths.has(hit.path) && <span className="code-tree-dirty" aria-hidden="true" title="저장하지 않음" />}
              </li>
            ))}
          </ul>
        )
        : (
          <ul className="code-tree-list" aria-label="파일 목록">
            {empty && <li className="code-tree-note">파일이 없습니다</li>}
            {rows.map((row) => (
              <li key={row.path}>
                <button
                  type="button"
                  className={['code-tree-row', row.path === openPath && 'code-tree-current', row.ignored && 'code-tree-ignored'].filter(Boolean).join(' ')}
                  style={{ paddingLeft: `${0.375 + row.depth * 0.75}rem` }}
                  title={row.path}
                  {...(row.ignored ? { 'aria-description': IGNORED_DESCRIPTION } : {})}
                  {...(row.kind === 'dir' ? { 'aria-expanded': row.expanded } : {})}
                  {...(row.path === openPath ? { 'aria-current': 'true' as const } : {})}
                  onClick={() => (row.kind === 'dir' ? onToggleDir(row.path) : onOpenFile(row.path))}
                >
                  {row.kind === 'dir'
                    ? <IconChevronRight className={row.expanded ? 'code-tree-chevron code-tree-chevron-open' : 'code-tree-chevron'} width="10" height="10" />
                    : <IconFile className="code-tree-icon" width="12" height="12" />}
                  <span className="code-tree-name">{row.name}</span>
                  {row.marked && <IgnoredMark />}
                  {row.kind === 'file' && dirtyPaths.has(row.path) && (
                    <span className="code-tree-dirty" aria-hidden="true" title="저장하지 않음" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
    </div>
  )
}
