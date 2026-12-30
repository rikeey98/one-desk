import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { launchApp, type AppSession } from './driver'
import { openTab } from './dock'

/** 있으면 화면을 남긴다 — 사람이 눈으로 볼 캡처다 */
const OUT = process.env['ONE_DESK_CAPTURE_DIR']

let app: AppSession | null = null
afterEach(async () => { await app?.close(); app = null })

/** 폴더 칸이 git이 아닌 폴더와 무시된 파일을 읽기 전용으로 보인다 (docs/sdlc/folder-view/) — IPC와 진짜 편집기를 거친다 */
it('git이 아닌 폴더를 읽기 전용으로 보고, git init 뒤에는 무시된 파일만 읽기 전용이며 @에는 나오지 않는다', async () => {
  app = await launchApp()
  const { page, repoDir } = app
  const files = {
    '.env': 'API_KEY=test\n', '.gitignore': '.env\nlogs/\n', 'src/app.ts': 'export const a = 1\n',
    'logs/today.log': 'line\n', 'node_modules/x/index.js': 'x\n'
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repoDir, path)), { recursive: true })
    writeFileSync(join(repoDir, path), text)
  }
  await page.getByPlaceholder('새 workspace 이름…').fill('e2e-ws')
  await page.getByPlaceholder('새 workspace 이름…').press('Enter')
  await page.getByRole('button', { name: 'e2e-ws', exact: true }).click()
  await page.getByRole('button', { name: 'repo 등록' }).click()
  await page.getByPlaceholder('repo 이름').fill('자료')
  await page.getByPlaceholder('/절대/경로').fill(repoDir)
  await page.getByRole('button', { name: '추가', exact: true }).click()
  await page.getByRole('button', { name: '자료 repo', exact: true }).waitFor()

  await openTab(page, '폴더')
  const pane = page.getByRole('region', { name: '코드 칸' })
  const row = (name: string) => pane.locator('.code-tree').getByRole('button', { name, exact: true })
  const capture = async (name: string) => { if (OUT) await page.screenshot({ path: join(OUT, `folder-view-${name}.png`) }) }

  // 1. git이 아닌 폴더 — 전부 읽기 전용이다
  await pane.getByText('git 저장소가 아니라 읽기 전용입니다').waitFor()
  expect(await row('node_modules').count()).toBe(0)
  await row('.env').click()
  await expect.poll(() => pane.locator('.cm-content').innerText()).toContain('API_KEY=test')
  expect(await pane.locator('.cm-content').getAttribute('contenteditable')).toBe('false')
  expect(await pane.getByRole('button', { name: '파일 저장' }).count()).toBe(0)
  await capture('no-git')

  // 2. git init — 새로고침하면 무시된 파일만 읽기 전용이다
  execFileSync('git', ['init', '-q'], { cwd: repoDir })
  await pane.getByRole('button', { name: '파일 목록 새로고침' }).click()
  await pane.getByText('git이 무시하는 파일이라 읽기 전용입니다').waitFor()
  expect(await row('.env').innerText()).toContain('무시됨')
  expect(await row('logs').innerText()).toContain('무시됨')
  await capture('ignored')
  if (OUT) { await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(300); await capture('ignored-dark'); await page.emulateMedia({ colorScheme: 'light' }) }
  await row('src').click()
  await row('app.ts').click()
  await expect.poll(() => pane.locator('.cm-content').getAttribute('contenteditable')).toBe('true')
  expect(await pane.getByText('읽기 전용입니다').count()).toBe(0)

  // 3. 칸의 찾기에는 나오고 `@`에는 나오지 않는다 — 고른 파일의 내용이 모델로 가는 자리다
  await pane.getByRole('searchbox', { name: '파일 이름으로 찾기' }).fill('env')
  await pane.getByRole('option', { name: '.env' }).waitFor()
  const prompt = page.getByRole('textbox', { name: '지시' })
  await prompt.click()
  await prompt.pressSequentially('@app')
  await page.getByRole('option', { name: /app\.ts/ }).waitFor()
  await prompt.fill('')
  await prompt.pressSequentially('@env')
  await page.getByText('일치하는 파일이 없습니다').waitFor()
}, 60_000)
