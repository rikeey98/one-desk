import { describe, expect, it } from 'vitest'
import { handInput, handLabel, hidesAnswer, pickRows, splitTask, taskRow, type RowContext, type RowEdit } from './taskRows'
import { makeTarget, makeTask } from './taskRows.testkit'

const api = makeTarget({ repoId: 'api', name: 'api', workspaceId: 'w1', workspaceName: '회사' })
const blog = makeTarget({ repoId: 'blog', name: 'blog', workspaceId: 'w2', workspaceName: '개인', auto: 'off' })
const wsl = makeTarget({ repoId: 'wsl', name: 'wsl', workspaceId: 'w1', workspaceName: '회사', reason: 'WSL repo는 맡길 수 없습니다' })
const ctx = (over: Partial<RowContext> = {}): RowContext => ({ targets: { blocked: null, repos: [api, blog, wsl] }, delegated: new Map(), repoReasons: {}, ...over })
const issue = (over: object = {}) => ({ id: 'i1', title: '있던 이슈', workspaceId: 'w1', repoIds: ['api'], status: 'open' as const, ...over })
const row = (over: Parameters<typeof makeTask>[0], edit: RowEdit = {}, c = ctx()) => taskRow(makeTask(over), edit, c)

describe('taskRow — 줄이 무엇을 말하나 (dispatch-spec FR-18)', () => {
  it('첫 후보에 근거가 있으면 골라 두고 센다', () => {
    expect(row({ candidates: ['api', 'blog'] })).toMatchObject({ target: { repoId: 'api' }, note: null, counts: true, enables: false, status: 'pending' })
  })

  it('근거가 없으면 고르기 전에는 세지 않고, 고르면 센다', () => {
    expect(row({ candidates: ['api'], confident: false })).toMatchObject({ target: null, counts: false })
    expect(row({ candidates: ['api'], confident: false }, { repoId: 'api' })).toMatchObject({ target: { repoId: 'api' }, counts: true })
  })

  it('자동 실행이 꺼졌으면 그렇다고 말하고 켜고 맡긴다. 연속 실패로 멈춘 것은 다르게 말한다', () => {
    expect(row({ candidates: ['blog'] })).toMatchObject({ note: '개인의 자동 실행이 꺼져 있습니다', counts: true, enables: true })
    const stopped = ctx({ targets: { blocked: null, repos: [{ ...blog, auto: 'stopped' }] } })
    expect(row({ candidates: ['blog'] }, {}, stopped)).toMatchObject({ note: '개인의 자동 실행이 연속 실패로 멈췄습니다', enables: true })
  })

  it('맡길 수 없는 repo는 까닭을 말하고 세지 않는다 — 값으로 아는 것도 git이 답한 것도', () => {
    expect(row({ candidates: ['wsl'] })).toMatchObject({ note: 'WSL repo는 맡길 수 없습니다', counts: false })
    expect(row({ candidates: ['api'] }, {}, ctx({ repoReasons: { api: 'git 저장소가 아닙니다' } }))).toMatchObject({ note: 'git 저장소가 아닙니다', counts: false })
    // 이슈로만 만들기는 된다
    expect(handInput(row({ candidates: ['wsl'] }), false)).toMatchObject({ repoId: 'wsl', delegate: false, enableWorkspace: false })
  })

  it('같은 일의 열린 이슈가 있으면 그 이슈의 제목과 repo다', () => {
    const r = row({ candidates: ['blog'], existingIssue: issue() }, { title: '고친 제목', repoId: 'blog' })
    expect(r).toMatchObject({ title: '있던 이슈', target: { repoId: 'api' }, repoFixed: true, note: '이미 있는 이슈', counts: true })
    expect(handInput(r, true)).toMatchObject({ existingIssueId: 'i1', repoId: 'api' })
    expect(row({ candidates: ['blog'], existingIssue: issue() }, { asNew: true })).toMatchObject({ existing: null, title: '할 일', target: { repoId: 'blog' } })
  })

  it('태그가 없는 이슈는 그 워크스페이스의 repo만 붙인다. 둘 이상이면 맡길 수 없다', () => {
    const untagged = { existingIssue: issue({ repoIds: [] }) }
    expect(row({ candidates: ['blog'], ...untagged })).toMatchObject({ target: null, repoScope: 'w1', counts: false, note: '이미 있는 이슈' })
    expect(row({ candidates: ['api'], ...untagged })).toMatchObject({ target: { repoId: 'api' }, repoFixed: false, counts: true })
    expect(row({ candidates: ['api'], existingIssue: issue({ repoIds: ['api', 'wsl'] }) })).toMatchObject({ counts: false, target: null, repoFixed: true, note: '이미 있는 이슈 · repo 태그가 2개라 맡길 수 없습니다' })
  })

  it('이미 맡긴 이슈는 단계를 말하고 세지 않는다', () => {
    const delegated = new Map([['i1', { phase: 'running' as const }]])
    expect(row({ candidates: ['api'], existingIssue: issue() }, {}, ctx({ delegated }))).toMatchObject({ note: '이미 맡긴 이슈 · 도는 중', counts: false })
  })

  it('완료된 이슈는 없는 것과 같다', () => {
    expect(row({ candidates: ['api'], existingIssue: issue({ status: 'done' }) })).toMatchObject({ existing: null, title: '할 일' })
  })

  it('제목을 비우면 세지 않는다. 지워진 repo는 고르지 않은 것이다', () => {
    expect(row({ candidates: ['api'] }, { title: '  ' }).counts).toBe(false)
    expect(row({ candidates: ['gone'] })).toMatchObject({ target: null, counts: false })
  })

  it('받은 것과 그만둔 것은 앱을 다시 켜도 그렇게 읽힌다', () => {
    const done = { status: 'accepted' as const }
    expect(row({ candidates: ['api'], ...done, result: { issueId: 'x', delegated: true } })).toMatchObject({ status: 'delegated', counts: false })
    expect(row({ candidates: ['api'], ...done, result: { issueId: 'x', delegated: false } })).toMatchObject({ status: 'issue-only' })
    expect(row({ candidates: ['api'], status: 'declined' })).toMatchObject({ status: 'declined', counts: false })
  })
})

describe('handLabel — 버튼 하나 (FR-16·18)', () => {
  const ok = row({ candidates: ['api'] }); const off = row({ candidates: ['blog'] })
  const none = row({ candidates: ['api'], confident: false }); const done = row({ candidates: ['api'], status: 'accepted', result: { issueId: 'x', delegated: true } })
  it.each([
    ['하나', [ok], { label: '맡기기', disabled: false }],
    ['여럿', [ok, ok, ok], { label: '3개 맡기기', disabled: false }],
    ['꺼진 곳 하나', [off], { label: '켜고 맡기기', disabled: false }],
    ['꺼진 곳이 섞임', [ok, off], { label: '켜고 2개 맡기기', disabled: false }],
    ['고르지 않은 줄은 세지 않는다', [ok, none], { label: '맡기기', disabled: false }],
    ['셀 줄이 없다', [none], { label: '맡기기', disabled: true }],
    ['맡긴 줄은 세지 않는다', [done, ok], { label: '맡기기', disabled: false }],
    ['다 맡겼다', [done, done], null]
  ])('%s', (_name, rows, want) => expect(handLabel(rows, null)).toEqual(want))

  it('자동 모델이 없거나 상한이 1이면 잠긴다', () => {
    expect(handLabel([ok], 'model')).toEqual({ label: '맡기기', disabled: true })
    expect(handLabel([ok], 'limit')!.disabled).toBe(true)
  })
})

describe('hidesAnswer', () => {
  it.each([
    ['제안했습니다.', 1, true], [' 제안했습니다 \n', 2, true], ['제안했습니다. 하나는 repo를 모르겠어요', 1, false], ['제안했습니다.', 0, false], ['세 건입니다', 1, false]
  ])('%j + 제안 %i개 → %s', (answer, n, want) => expect(hidesAnswer(answer, n)).toBe(want))
})

describe('pickRows — repo 고르기', () => {
  const many = Array.from({ length: 8 }, (_, i) => makeTarget({ repoId: `r${i}`, name: `r${i}`, workspaceName: i < 4 ? '회사' : '개인', lastDelegatedAt: i === 6 ? 200 : i === 2 ? 100 : null }))
  const ids = (list: { repoId: string }[]) => list.map((r) => r.repoId)

  it('찾기 전에는 최근에 맡긴 것부터 다섯이고, 모자라면 이름순으로 채운다', () => {
    expect(ids(pickRows(many, ''))).toEqual(['r6', 'r2', 'r0', 'r1', 'r3'])
  })
  it('제안의 후보가 먼저고 겹치지 않는다', () => {
    expect(ids(pickRows(many, ' ', ['r5', 'r6', 'gone'])).slice(0, 4)).toEqual(['r5', 'r6', 'r2', 'r0'])
  })
  it('찾으면 전체에서 워크스페이스 이름까지 본다', () => {
    expect(ids(pickRows(many, '개인 R7'))).toEqual(['r7'])
    expect(pickRows(many, '회사')).toHaveLength(4)
    expect(pickRows(many, '없는것')).toEqual([])
  })
})

describe('splitTask', () => {
  it('첫 줄이 제목, 나머지가 본문이다', () => {
    expect(splitTask('배치 고치기\n\n실패하면 알림')).toEqual({ title: '배치 고치기', body: '실패하면 알림' })
    expect(splitTask('한 줄')).toEqual({ title: '한 줄', body: '' })
  })
  it('첫 줄이 200자를 넘으면 앞부분만 제목이고 글 전체가 본문이다', () => {
    const long = '가'.repeat(230)
    expect(splitTask(`${long}\n둘째`)).toEqual({ title: '가'.repeat(200), body: `${long}\n둘째` })
  })
})
