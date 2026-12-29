import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import type { Page } from 'playwright-core'
import { launchApp, type AppSession } from './driver'
import { convRow } from './dock'

/**
 * 맡긴 이슈 (docs/sdlc/delegated-issues/ spec §7).
 *
 * repo는 **진짜 git 저장소**다 — worktree는 git이 만든다. 드라이버의 임시 폴더 **아래에** 둔다(`<tmp>/<repo>`): worktree는 repo 옆의
 * `.one-desk-worktrees/`에 서므로, repo가 임시 폴더 자체면 그것이 장비의 임시 폴더 뿌리에 남는다.
 *
 * 가짜 CLI는 `ONE_DESK_FAKE_WRITE`로 지시를 받은 작업 디렉토리에 파일 하나를 쓴다(내용은 그 디렉토리의 경로) — "어디서 돌았나"를
 * 파일이 생긴 자리로 본다.
 */

// 홈의 본문은 준비 단계가 끝나야 선다 — 가짜 CLI가 로그인된 것으로 답하게 한다(home.e2e와 같다)
const WRITE_ENV = { ONE_DESK_FAKE_WRITE: 'made.txt', ONE_DESK_FAKE_AUTH: 'ok' }
const WAIT = { timeout: 45_000 }

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

/** 커밋 하나가 있는 git 저장소. 신원은 저장소에만 둔다 — 장비의 전역 설정에 기대지 않는다 */
function makeRepo(root: string, name: string): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-b', 'main')
  git(dir, 'config', 'user.email', 'e2e@example.invalid')
  git(dir, 'config', 'user.name', 'e2e')
  git(dir, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-m', 'init')
  return dir
}

/** 앱의 main 프로세스에서 DB를 읽는다 — 모듈은 절대 경로로 넘긴다(home.e2e의 runSql과 같은 이유) */
async function query<T>(app: AppSession, sql: string): Promise<T[]> {
  const modulePath = createRequire(import.meta.url).resolve('better-sqlite3')
  return await app.electron.evaluate((_electron, input) => {
    type Req = (id: string) => unknown
    const req = (process as unknown as { mainModule?: { require: Req } }).mainModule?.require
      ?? (globalThis as unknown as { require: Req }).require
    const Database = req(input.modulePath) as new (file: string, opts: { readonly: boolean }) => {
      prepare(sql: string): { all(): unknown[] }
      close(): void
    }
    const db = new Database(input.file, { readonly: true })
    try {
      return db.prepare(input.sql).all()
    } finally {
      db.close()
    }
  }, { file: join(app.dataDir, 'one-desk.db'), sql, modulePath }) as T[]
}

interface WorktreeRow { path: string; branch: string; removed_at: number | null }
const worktrees = (app: AppSession) => query<WorktreeRow>(app, 'SELECT path, branch, removed_at FROM worktree ORDER BY created_at')

/** 경로 비교 — Windows는 드라이브 글자의 대소문자와 짧은 이름(8.3)이 갈릴 수 있다 */
const canon = (p: string) => realpathSync.native(p.trim()).toLowerCase()

async function addWorkspace(page: Page, name: string): Promise<void> {
  await page.getByPlaceholder('새 workspace 이름…').fill(name)
  await page.getByPlaceholder('새 workspace 이름…').press('Enter')
  await page.getByRole('button', { name, exact: true }).click()
}

async function addRepo(page: Page, name: string, path: string): Promise<void> {
  await page.getByRole('button', { name: 'repo 등록' }).click()
  await page.getByPlaceholder('repo 이름').fill(name)
  await page.getByPlaceholder('/절대/경로').fill(path)
  await page.getByRole('button', { name: '추가', exact: true }).click()
  await page.getByRole('button', { name: `${name} 맥락에 담기` }).waitFor({ state: 'visible', timeout: 10_000 })
  await pickRepo(page, name)
}

/**
 * 사이드바에서 repo를 고른다 — 고른 채 만든 이슈는 그 repo 태그를 단다(맡기려면 태그가 정확히 하나여야 한다). workspace를 다시
 * 고르면 이 거름이 풀리므로 설정에 다녀온 뒤에는 다시 부른다.
 */
async function pickRepo(page: Page, name: string): Promise<void> {
  const card = page.getByRole('button', { name: `${name} repo` })
  if (!((await card.getAttribute('class')) ?? '').includes('repo-card-selected')) await card.click()
  await expect.poll(async () => (await card.getAttribute('class')) ?? '', { timeout: 10_000 }).toContain('repo-card-selected')
}

/** 설정에서 그 workspace 화면으로 돌아와 repo를 다시 고른다 */
async function backTo(page: Page, workspace: string, repo: string): Promise<void> {
  await page.getByRole('button', { name: workspace, exact: true }).click()
  await pickRepo(page, repo)
}

async function addIssue(page: Page, title: string, body: string): Promise<void> {
  await page.getByPlaceholder('새 이슈 (첫 줄이 제목)').fill(`${title}\n${body}`)
  await page.getByPlaceholder('새 이슈 (첫 줄이 제목)').press('Enter')
  await page.getByRole('button', { name: title, exact: true }).waitFor({ state: 'visible', timeout: 10_000 })
}

const strip = (page: Page) => page.getByRole('group', { name: '맡김', exact: true })

/** 이슈를 열고 맡긴다. 열려 있던 다른 상세는 Esc로 닫는다 */
async function delegate(page: Page, title: string): Promise<void> {
  await openIssue(page, title)
  await page.getByRole('button', { name: '이 이슈 맡기기' }).click()
  await strip(page).waitFor({ state: 'visible', timeout: 10_000 })
}

async function openIssue(page: Page, title: string): Promise<void> {
  if (await page.getByRole('textbox', { name: '제목', exact: true }).count() > 0) await page.keyboard.press('Escape')
  await page.getByRole('button', { name: title, exact: true }).click()
  await expect.poll(() => page.getByRole('textbox', { name: '제목', exact: true }).inputValue(), { timeout: 10_000 }).toBe(title)
}

const waitPhase = (page: Page, phase: string) =>
  expect.poll(() => strip(page).locator('.delegation-phase').textContent(), WAIT).toBe(phase)

async function openSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: '설정', exact: true }).click()
  await page.getByRole('tab', { name: '앱' }).waitFor({ state: 'visible', timeout: 10_000 })
}

/** 설정 앱 탭에서 자동 모델을 정한다 */
async function setAutoModel(page: Page, model: string): Promise<void> {
  await page.getByRole('tab', { name: '앱' }).click()
  await page.getByLabel('자동 모델', { exact: true }).fill(model)
  const save = page.getByRole('button', { name: '자동 모델 저장' })
  await save.click()
  await expect.poll(() => save.isDisabled(), { timeout: 10_000 }).toBe(true)
}

/** 설정 실행 탭에서 그 workspace의 자동 꺼내기를 켠다 */
async function enablePolicy(page: Page, workspace: string): Promise<void> {
  await page.getByRole('tab', { name: '실행' }).click()
  // 라벨이 select를 감싸 접근성 이름에 옵션 글자까지 들어간다 — 클래스로 잡는다
  await page.locator('.settings-workspace select').selectOption({ label: workspace })
  const check = page.getByRole('checkbox', { name: '맡긴 이슈 자동으로 꺼내기' })
  await check.waitFor({ state: 'visible', timeout: 10_000 })
  await check.check()
  const save = page.getByRole('button', { name: '맡긴 이슈 설정 저장' })
  await save.click()
  await expect.poll(() => save.isDisabled(), { timeout: 10_000 }).toBe(true)
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}

describe('맡긴 이슈 (docs/sdlc/delegated-issues/)', () => {
  it('두 workspace의 맡긴 이슈가 각자의 worktree에서 자동 모델로 돌고, repo 폴더는 그대로다', async () => {
    const app = await launchApp({ env: WRITE_ENV })
    const { page } = app
    const api = makeRepo(app.repoDir, 'api')
    const web = makeRepo(app.repoDir, 'web')

    await addWorkspace(page, 'ws-a')
    await addRepo(page, 'api', api)
    await addIssue(page, '로그인 고치기', '세션 만료를 고친다')
    await addIssue(page, '안 맡긴 것', '사람이 할 일')
    await delegate(page, '로그인 고치기')
    // 자동 모델이 없다 — 맡겨 놓고 왜 안 도는지 띠가 말한다
    await expect.poll(() => strip(page).textContent(), WAIT).toContain('자동 모델이 정해지지 않았습니다')
    await page.keyboard.press('Escape')

    await addWorkspace(page, 'ws-b')
    await addRepo(page, 'web', web)
    await addIssue(page, '내보내기 고치기', 'CSV 머리 줄을 고친다')
    await delegate(page, '내보내기 고치기')
    await page.keyboard.press('Escape')

    // 아무것도 돌지 않았다 — 자동 모델도 없고 자동 꺼내기도 꺼져 있다
    expect(await query(app, 'SELECT id FROM run')).toEqual([])
    expect(await worktrees(app)).toEqual([])

    await openSettings(page)
    await setAutoModel(page, 'fake-auto')
    await enablePolicy(page, 'ws-a')
    await enablePolicy(page, 'ws-b')

    // 두 worktree에 파일이 생긴다
    await expect.poll(async () => (await worktrees(app)).filter((w) => existsSync(join(w.path, 'made.txt'))).length, WAIT).toBe(2)
    const made = await worktrees(app)
    expect(new Set(made.map((w) => w.path)).size).toBe(2)
    for (const w of made) expect(w.branch).toMatch(/^one-desk\/[0-9a-f]{8,}$/)

    // 턴은 worktree에서 자동 모델로 돌았다
    const runs = await query<{ cwd: string; model: string | null; permission: string }>(app, 'SELECT cwd, model, permission FROM run')
    expect(runs.map((r) => r.cwd).sort()).toEqual(made.map((w) => w.path).sort())
    expect(runs.map((r) => r.model)).toEqual(['fake-auto', 'fake-auto'])
    expect(runs.map((r) => r.permission)).toEqual(['edit', 'edit'])

    // repo 폴더는 손대지 않았다 — 파일도, 브랜치도, 작업 트리도
    for (const repo of [api, web]) {
      expect(existsSync(join(repo, 'made.txt'))).toBe(false)
      expect(git(repo, 'status', '--porcelain')).toBe('')
      expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    }

    // 맡기지 않은 이슈는 그대로다
    expect(await query(app, "SELECT status FROM issue WHERE title = '안 맡긴 것'")).toEqual([{ status: 'open' }])
    expect(await query(app, 'SELECT id FROM delegation')).toHaveLength(2)

    // 홈 — 확인 대기 둘이 할 일로 서고, 확인하기가 그 workspace의 그 이슈로 간다
    await page.locator('button.home-link').click()
    await expect.poll(() => page.getByRole('region', { name: '맡긴 일' }).textContent(), WAIT).toContain('확인 대기 2')
    await expect.poll(() => page.getByRole('button', { name: '확인하기' }).count(), WAIT).toBe(2)
    await page.getByRole('listitem').filter({ hasText: '로그인 고치기' }).getByRole('button', { name: '확인하기' }).click()
    await expect.poll(() => page.getByRole('textbox', { name: '제목', exact: true }).inputValue(), WAIT).toBe('로그인 고치기')
    await waitPhase(page, '확인 대기')

    // 자동 모델을 비우면 새로 맡긴 것은 돌지 않고, 홈이 까닭을 말한다
    await page.keyboard.press('Escape')
    await openSettings(page)
    await setAutoModel(page, '')
    await backTo(page, 'ws-a', 'api')
    await addIssue(page, '모델 없이 맡긴 것', '돌지 않아야 한다')
    await delegate(page, '모델 없이 맡긴 것')
    await page.locator('button.home-link').click()
    const line = page.getByRole('region', { name: '맡긴 일' })
    await expect.poll(() => line.textContent(), WAIT).toContain('기다림 1')
    expect(await line.textContent()).toContain('자동 모델이 정해지지 않았습니다')
    expect(await query(app, 'SELECT id FROM run')).toHaveLength(2)
  }, 240_000)

  it('같은 repo의 두 이슈는 서로 다른 worktree에서 돌고, 확인하고 닫으면 커밋만 남는다', async () => {
    const app = await launchApp({ env: WRITE_ENV })
    const { page } = app
    const api = makeRepo(app.repoDir, 'api')

    await addWorkspace(page, 'ws-a')
    await addRepo(page, 'api', api)
    await openSettings(page)
    await setAutoModel(page, 'fake-auto')
    await enablePolicy(page, 'ws-a')
    await backTo(page, 'ws-a', 'api')

    await addIssue(page, '첫째 일', '본문 하나')
    await addIssue(page, '둘째 일', '본문 둘')
    await delegate(page, '첫째 일')
    await delegate(page, '둘째 일')

    await expect.poll(async () => (await worktrees(app)).filter((w) => existsSync(join(w.path, 'made.txt'))).length, WAIT).toBe(2)
    const [first, second] = await worktrees(app)
    expect(canon(first!.path)).not.toBe(canon(second!.path))
    // 각자의 파일은 제 폴더에서 쓴 것이다 — 서로의 것도, repo의 것도 아니다
    for (const w of [first!, second!]) expect(canon(readFileSync(join(w.path, 'made.txt'), 'utf8'))).toBe(canon(w.path))
    expect(existsSync(join(api, 'made.txt'))).toBe(false)

    // 확인 대기의 띠 — 브랜치와 바뀐 파일 수, 커밋 안 한 변경
    await openIssue(page, '첫째 일')
    await waitPhase(page, '확인 대기')
    await expect.poll(() => strip(page).textContent(), WAIT).toContain('파일 1')
    const text = await strip(page).textContent()
    expect(text).toContain(first!.branch)
    expect(text).toContain('커밋 안 한 변경 있음')

    await strip(page).getByRole('button', { name: '확인하고 닫기' }).click()
    await strip(page).getByRole('button', { name: '커밋하고 닫기' }).click()

    // 띠가 사라지고 이슈가 완료가 된다 — 상세가 앱이 쓴 값을 받아들인다
    await strip(page).waitFor({ state: 'detached', timeout: 45_000 })
    await expect.poll(() => page.getByLabel('상태', { exact: true }).inputValue(), WAIT).toBe('done')
    expect(await query(app, "SELECT status FROM issue WHERE title = '첫째 일'")).toEqual([{ status: 'done' }])

    // 폴더는 없고 브랜치에 커밋이 남았다. 둘째의 worktree는 그대로다
    expect(existsSync(first!.path)).toBe(false)
    expect(git(api, 'log', '-1', '--format=%s', first!.branch)).toContain('첫째 일')
    expect(git(api, 'rev-list', '--count', `main..${first!.branch}`)).toBe('1')
    expect(existsSync(join(second!.path, 'made.txt'))).toBe(true)
    expect(git(api, 'status', '--porcelain')).toBe('')
    const rows = await worktrees(app)
    expect(rows.map((w) => w.removed_at !== null)).toEqual([true, false])

    // 도크 — 사이드바에서 api를 고른 채다. 두 대화 모두 그 repo의 대화로 보인다(기타가 아니다): 열린 것은 목록에, 닫은 것은 끝낸 대화에
    await page.keyboard.press('Escape')
    await page.getByText('api 대화만').waitFor({ state: 'visible', timeout: 10_000 })
    await convRow(page, '둘째 일').waitFor({ state: 'visible', timeout: 10_000 })
    expect(await convRow(page, '첫째 일').count()).toBe(0)
    await page.getByRole('button', { name: /끝낸 대화/ }).click()
    await convRow(page, '첫째 일').waitFor({ state: 'visible', timeout: 10_000 })
  }, 240_000)

  it('준비 명령이 실패하면 막힘이고 다시 시도가 다시 돌리며, 앱을 끄면 돌던 준비 명령이 자식까지 끝난다', async () => {
    const app = await launchApp({ env: WRITE_ENV })
    const { page } = app
    const api = makeRepo(app.repoDir, 'api')
    const marker = join(app.repoDir, 'setup-ok')
    const pidFile = join(app.repoDir, 'child.pid')

    // 표식 파일이 없으면 실패한다 — 셸 문법 차이를 피하려고 node 한 줄이다(cmd.exe와 sh가 같은 글을 받는다)
    const failing = 'node -e "const fs=require(\'fs\'),p=require(\'path\');if(!fs.existsSync(p.join(process.env.ONE_DESK_REPO_PATH,\'..\',\'setup-ok\'))){console.error(\'setup-failed-marker\');process.exit(1)}"'
    // 자식 하나를 띄워 두고 끝나지 않는다 — 제 pid와 자식의 pid를 파일에 남긴다
    const hanging = 'node -e "const c=require(\'child_process\').spawn(process.execPath,[\'-e\',\'setInterval(()=>{},1000)\'],{stdio:\'ignore\'});require(\'fs\').writeFileSync(require(\'path\').join(process.env.ONE_DESK_REPO_PATH,\'..\',\'child.pid\'),process.pid+\',\'+c.pid);setInterval(()=>{},1000)"'

    await addWorkspace(page, 'ws-a')
    await addRepo(page, 'api', api)
    await openSettings(page)
    await setAutoModel(page, 'fake-auto')
    await enablePolicy(page, 'ws-a')
    await page.getByRole('tab', { name: 'repo' }).click()
    await page.getByLabel('api worktree 준비 명령').fill(failing)
    await page.getByRole('button', { name: 'api 저장', exact: true }).click()
    await expect.poll(() => query(app, 'SELECT setup_command FROM repo'), WAIT).toEqual([{ setup_command: failing }])
    await backTo(page, 'ws-a', 'api')

    await addIssue(page, '준비가 필요한 일', '의존성을 깔아야 돈다')
    await delegate(page, '준비가 필요한 일')
    await waitPhase(page, '막힘')
    expect(await strip(page).textContent()).toContain('setup-failed-marker')
    expect(await query(app, 'SELECT id FROM run')).toEqual([])

    // 까닭을 고치고 다시 시도한다 — worktree는 다시 만들지 않고 준비 명령부터 다시 돈다
    writeFileSync(marker, '')
    await strip(page).getByRole('button', { name: '맡김 다시 시도' }).click()
    await waitPhase(page, '확인 대기')
    const [made] = await worktrees(app)
    expect(existsSync(join(made!.path, 'made.txt'))).toBe(true)

    // 끝나지 않는 준비 명령 — 앱을 끄면 셸 · node · 그 자식까지 남지 않는다
    await openSettings(page)
    await page.getByRole('tab', { name: 'repo' }).click()
    await page.getByLabel('api worktree 준비 명령').fill(hanging)
    await page.getByRole('button', { name: 'api 저장', exact: true }).click()
    await expect.poll(() => query(app, 'SELECT setup_command FROM repo'), WAIT).toEqual([{ setup_command: hanging }])
    await backTo(page, 'ws-a', 'api')
    // 같은 workspace로 돌아오면 열어 둔 상세가 그대로다 (docs/sdlc/right-tabs/ FR-8)
    await page.getByRole('button', { name: '목록으로', exact: true }).click()
    await addIssue(page, '오래 걸리는 준비', '끝나지 않는다')
    await delegate(page, '오래 걸리는 준비')
    await waitPhase(page, '준비 중')
    await expect.poll(() => existsSync(pidFile), WAIT).toBe(true)
    await expect.poll(() => readFileSync(pidFile, 'utf8').split(',').length, WAIT).toBe(2)
    const pids = readFileSync(pidFile, 'utf8').split(',').map(Number)
    expect(pids.every(alive)).toBe(true)

    await app.close()
    await expect.poll(() => pids.map(alive), { timeout: 20_000 }).toEqual([false, false])
  }, 240_000)
})
