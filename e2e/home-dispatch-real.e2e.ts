import { describe, it, expect } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from './driver'
import { waitConvStatus } from './dock'
import { query } from './fixtures'

/**
 * 홈의 제안을 **진짜 claude로** 본다 (`docs/sdlc/home-dispatch/dispatch-plan.md` 13단계). `ONE_DESK_REAL_CLI=1`과
 * `ONE_DESK_REAL_AGENT_PATH`가 있어야 돈다. 모델을 여덟 번 부른다(기본 sonnet — `ONE_DESK_REAL_MODEL`). 맡기지는 않는다: 보는 것은 줄이 서기까지의
 * 시간과 어느 repo를 고르는가다. 데이터는 지어낸 것이다. 표는 `ONE_DESK_REAL_OUT`에 남는다.
 */
const REPOS: Array<[ws: string, name: string, description: string]> = [
  ['회사', 'api', '결제·로그인·메일 발송 백엔드 (Kotlin)'], ['회사', 'web', '고객이 쓰는 결제 화면 (React)'], ['회사', 'batch', '매일 밤 도는 정산 배치'],
  ['회사', 'infra', '클라우드 자원 (Terraform)'], ['사이드', 'tripnote-app', '여행 기록 서비스의 모바일 앱 (Flutter)'],
  ['사이드', 'tripnote-server', '여행 기록 앱의 API 서버'], ['개인', 'blog', '개인 블로그 (Astro)'], ['개인', 'dotfiles', '셸과 편집기 설정']
]
const ISSUES: Array<[repo: string, title: string]> = [
  ['api', '영수증 메일이 일부 고객에게 발송되지 않음'], ['api', '세션을 Redis로 옮기기'], ['web', '주문 목록 페이지 나누기'],
  ['batch', '배치 재시도 횟수 늘리기'], ['tripnote-app', '오프라인에서 글쓰기'], ['blog', '태그 페이지']
]
/** 지시 · 바라는 줄(첫 후보의 repo). 빈 배열은 줄이 서지 않아야 하는 질문이다 */
const CASES: Array<[text: string, want: string[]]> = [
  ['로그인 유지 시간을 30분으로 늘려줘', ['api']],
  ['여행 사진을 올릴 때 용량을 줄여서 올리게 해줘', ['tripnote-app']],
  ['블로그에 다크 모드 넣어줘', ['blog']],
  ['정산 배치가 새벽 두 시에 끝나게 시작 시간을 당겨줘', ['batch']],
  ['결제 화면의 버튼 글자를 결제하기로 바꾸고, 블로그 글 목록에 읽는 시간도 보여줘', ['web', 'blog']],
  ['영수증 메일이 안 가는 문제 이제 고치자', ['api']],
  ['지금 열린 이슈가 뭐뭐 있지?', []],
  ['tripnote 서버랑 앱은 뭐가 달라?', []]
]

describe.skipIf(process.env['ONE_DESK_REAL_CLI'] !== '1')('진짜 claude로 홈에서 맡길 곳 찾기', () => {
  it('할 일 여섯은 맞는 repo로 줄이 서고 질문 둘에는 줄이 없다', async () => {
    const agentPath = process.env['ONE_DESK_REAL_AGENT_PATH']
    if (!agentPath) throw new Error('ONE_DESK_REAL_AGENT_PATH에 실제 claude 실행 파일 경로를 지정하세요')
    const app = await launchApp({ agentPath })
    const { page } = app
    const dirs = Object.fromEntries(REPOS.map(([, name, description]) => {
      const dir = join(app.repoDir, name)
      mkdirSync(dir)
      writeFileSync(join(dir, 'README.md'), `# ${name}\n\n${description}\n`)
      return [name, dir]
    }))
    await page.evaluate(`(async () => {
      const c = window.oneDesk, ws = {}, repos = {}, dirs = ${JSON.stringify(dirs)}
      for (const [w, name] of ${JSON.stringify(REPOS)}) {
        ws[w] ??= (await c.workspaces.create({ name: w })).id
        repos[name] = await c.repos.create({ workspaceId: ws[w], name, path: dirs[name] })
      }
      for (const [r, title] of ${JSON.stringify(ISSUES)}) await c.issues.create({ workspaceId: repos[r].workspaceId, title, body: '', repoIds: [repos[r].id] })
      await c.settings.setHomeModel({ agentKind: 'claude-code', model: ${JSON.stringify(process.env['ONE_DESK_REAL_MODEL'] ?? 'sonnet')}, effort: null })
    })()`)
    await page.reload()
    const input = page.getByRole('textbox', { name: '무엇을 할까요?' })
    await input.waitFor({ state: 'visible', timeout: 30_000 })

    const table = []
    for (const [text, want] of CASES) {
      await page.locator('button.home-link').click()
      // 앞 대화의 입력칸이 첫 화면의 것으로 바뀐 뒤에 채운다
      await page.locator('.home-screen:not(.home-screen-talk)').waitFor({ state: 'visible', timeout: 10_000 })
      await input.fill(text)
      // 목록의 제목은 긴 지시를 자른다
      const head = text.slice(0, 12)
      const from = Date.now()
      await page.getByRole('button', { name: '보내기' }).click()
      const first = await Promise.race([
        page.locator('.task-row').first().waitFor({ state: 'visible', timeout: 60_000 }).then(() => Date.now() - from, () => null),
        waitConvStatus(page, head, 'succeeded', 60_000).then(() => null, () => null)
      ])
      await waitConvStatus(page, head, 'succeeded', 60_000)
      const rows = await page.locator('.task-row').allTextContents()
      const answer = await page.locator('.turn-answer').allTextContents()
      table.push({ text, want, first, done: Date.now() - from, rows, answer })
    }
    // 앱이 저장한 것 — 첫 후보의 repo와 확신
    const saved = await query<{ prompt: string; payload: string }>(app,
      "SELECT r.user_prompt AS prompt, p.payload FROM proposal p JOIN run r ON r.id = p.root_run_id ORDER BY p.created_at")
    const out = process.env['ONE_DESK_REAL_OUT']
    const names = new Map((await query<{ id: string; name: string }>(app, 'SELECT id, name FROM repo')).map((r) => [r.id, r.name]))
    const named = saved.map((s) => ({ ...s, payload: s.payload.replace(/[0-9a-f-]{36}/g, (id) => names.get(id) ?? id) }))
    if (out) writeFileSync(out, JSON.stringify({ table, saved: named }, null, 1))
    for (const { text, want } of table) {
      const got = saved.filter((s) => s.prompt === text)
        .map((s) => names.get(/"repoId":"([0-9a-f-]{36})"/.exec(s.payload)?.[1] ?? ''))
      expect({ text, repos: got.sort() }).toEqual({ text, repos: [...want].sort() })
    }
  }, 600_000)
})
