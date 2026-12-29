import { describe, it, expect } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchApp } from './driver'
import { openTab } from './dock'
import { modelPill, pickEffort, pickModel, switchAgent } from './modelPicker'

/**
 * 탭 기반 설정 화면의 IPC 왕복 (docs/sdlc/settings-screen, 수용 기준 5·7·8).
 *
 * 실행 기본값·CLI 경로는 `workspace-defaults.e2e.ts`가 이미 덮는다. 여기는 그 뒤에
 * 붙은 것 — repo 경로 편집이 asset을 데리고 가는지, 앱 탭의 상한이 도크와 같은 값인지,
 * 탭을 옮겨도 입력이 남는지 — 를 실제 앱에서 확인한다.
 */
describe('설정 화면 탭', () => {
  it('연동 테스트가 Claude 홈 대화를 만들고 실제 결과와 단계를 복사한다', async () => {
    const { page } = await launchApp()
    await page.getByRole('button', { name: '설정', exact: true }).click()
    await page.getByRole('tab', { name: '연동 테스트' }).click()
    await page.getByRole('button', { name: '연동 테스트 시작' }).click()
    await page.getByText('연동 성공', { exact: true }).waitFor({ timeout: 10_000 })
    await page.evaluate(`navigator.clipboard.writeText = async (text) => { window.copied = text }`)
    await page.getByRole('button', { name: '진단 로그 복사' }).click()
    const log = await page.evaluate<string>('window.copied')
    expect(log).toContain('[완료] 실행 파일 확인')
    expect(log).toContain('[완료] 메시지 전송')
    expect(log).toContain('결과  끝남')
    const runs = await page.evaluate<Array<{ id: string; title: string; permission: string; userPrompt: string }>>(
      '(async () => window.oneDesk.runs.list((await window.oneDesk.workspaces.home()).workspace.id))()'
    )
    expect(runs[0]).toMatchObject({ title: 'One Desk 연동 테스트', permission: 'read_only', userPrompt: '안녕하세요. OK라고만 답해주세요.' })
    expect(log).toContain(runs[0]!.id)
  })

  it('연동 테스트의 상세 설정으로 실행 파일·모델·effort를 저장하지 않고 바꿔 본다', async () => {
    const { page, dataDir, electron: app } = await launchApp()
    await page.getByRole('button', { name: '설정', exact: true }).click()
    await page.getByRole('tab', { name: '연동 테스트' }).click()
    const exe = page.getByLabel('테스트 CLI 실행 파일')
    const missing = join(dataDir, 'missing-claude')
    // 찾아보기는 OS 대화상자다 — main의 dialog만 바꿔 세우고 IPC 왕복은 진짜로 탄다
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog
    }, missing)
    await page.getByRole('button', { name: '실행 파일 찾아보기' }).click()
    await expect.poll(() => exe.inputValue()).toBe(missing)
    const start = page.getByRole('button', { name: '연동 테스트 시작' })
    await start.click()
    await page.getByText('연동 실패 · 실행 파일 확인', { exact: true }).waitFor({ timeout: 10_000 })
    expect(await page.locator('.cli-test-error').textContent()).toContain(missing)
    expect(await page.locator('.integration-log pre').textContent()).toContain('지정한 실행 파일  ' + missing)

    // 실행 파일 칸을 비우면 저장된 해석으로 돌아가고, 모델·effort는 이 턴에만 실린다
    await exe.fill('')
    // 대화 입력부와 같은 풍선에서 고른다
    await pickModel(page, 'test-model')
    await pickEffort(page, 'high')
    expect(await modelPill(page).getAttribute('data-model')).toBe('test-model')
    await start.click()
    await page.getByText('연동 성공', { exact: true }).waitFor({ timeout: 10_000 })
    const runs = await page.evaluate<Array<{ model: string | null; effort: string | null; status: string }>>(
      '(async () => window.oneDesk.runs.list((await window.oneDesk.workspaces.home()).workspace.id))()'
    )
    expect(runs.find((r) => r.status === 'succeeded')).toMatchObject({ model: 'test-model', effort: 'high' })
    // 홈 대화의 권한은 읽기 전용에 잠겨 있다
    expect(await page.getByLabel('테스트 권한').isDisabled()).toBe(true)
  })

  it('연동 테스트가 선택한 workspace의 repo와 모델을 써서 모델 설정 실패를 짚는다', async () => {
    const agentPath = fileURLToPath(new URL('../core/runner/fixtures/fake-opencode.mjs', import.meta.url))
    const { page, repoDir } = await launchApp({ agentPath })
    await page.getByPlaceholder('새 workspace 이름…').fill('integration-ws')
    await page.getByPlaceholder('새 workspace 이름…').press('Enter')
    await page.getByRole('button', { name: 'integration-ws', exact: true }).click()
    await page.getByRole('button', { name: 'repo 등록' }).click()
    await page.getByPlaceholder('repo 이름').fill('샘플')
    await page.getByPlaceholder('/절대/경로').fill(repoDir)
    await page.getByRole('button', { name: '추가', exact: true }).click()
    await page.getByRole('button', { name: '샘플 맥락에 담기' }).waitFor()
    await page.getByRole('button', { name: '설정', exact: true }).click()
    await page.getByRole('tab', { name: '실행' }).click()
    await page.getByLabel('기본 agent').selectOption('opencode')
    await page.getByLabel('OpenCode 기본 모델').fill('missing/test-model')
    const save = page.getByRole('button', { name: '기본값 저장', exact: true })
    await save.click()
    await expect.poll(() => save.isDisabled()).toBe(true)
    await page.getByRole('tab', { name: '연동 테스트' }).click()
    await page.getByRole('button', { name: '연동 테스트 시작' }).click()
    await page.getByText('연동 실패 · 모델 및 옵션 설정', { exact: true }).waitFor({ timeout: 10_000 })
    const log = await page.locator('.integration-log pre').textContent()
    expect(log).toContain(repoDir)
    expect(log).toContain('missing/test-model')
    expect(log).toContain('integration-ws · OpenCode')
    expect(log).not.toContain('[완료] 메시지 전송')
  })

  it('연동 테스트에서 실행 파일을 찾지 못하면 전송 전에 실패하고 경로를 복사한다', async () => {
    const { page, dataDir } = await launchApp({ agentPath: '' })
    const path = join(dataDir, 'missing-claude')
    await page.getByRole('button', { name: '설정', exact: true }).click()
    await page.getByLabel('Claude Code 기본 실행 파일').fill(path)
    await page.getByRole('button', { name: 'CLI 기본 경로 저장' }).click()
    await page.getByRole('tab', { name: '연동 테스트' }).click()
    await page.getByRole('button', { name: '연동 테스트 시작' }).click()
    await page.getByText('연동 실패 · 실행 파일 확인', { exact: true }).waitFor({ timeout: 10_000 })
    await page.evaluate(`navigator.clipboard.writeText = async (text) => { window.copied = text }`)
    await page.getByRole('button', { name: '오류 복사' }).click()
    expect(await page.evaluate<string>('window.copied')).toContain(path)
    expect(await page.locator('.integration-steps li').filter({ hasText: '메시지 전송' }).getAttribute('data-state')).toBe('대기')
  })

  it('연동 테스트에서 OpenCode ACP의 응답 오류와 중지를 구분한다', async () => {
    const agentPath = fileURLToPath(new URL('../core/runner/fixtures/fake-opencode.mjs', import.meta.url))
    const { page } = await launchApp({
      agentPath, env: { ONE_DESK_FAKE_OPENCODE_VERSION: '2.3.2', ONE_DESK_FAKE_ACP_ERROR: 'provider unavailable', ONE_DESK_FAKE_DELAY_MS: '1200' }
    })
    await page.getByRole('button', { name: '설정', exact: true }).click()
    await page.getByRole('tab', { name: '연동 테스트' }).click()
    await switchAgent(page, 'opencode')
    const start = page.getByRole('button', { name: '연동 테스트 시작' })
    await start.click()
    await page.getByText('연동 실패 · 응답 수신 및 처리', { exact: true }).waitFor({ timeout: 15_000 })
    expect(await page.locator('.integration-log pre').textContent()).toContain('[완료] 모델 및 옵션 설정')
    expect(await page.locator('.cli-test-error').textContent()).toContain('provider unavailable')
    await start.click()
    await page.getByText('응답 수신 및 처리 중', { exact: true }).waitFor({ timeout: 10_000 })
    await page.getByRole('button', { name: '중지', exact: true }).click()
    await page.getByText('중지됨', { exact: true }).waitFor({ timeout: 10_000 })
  })

  it('CLI 테스트에서 OpenCode의 버전 출력과 종료 코드를 복사한다', async () => {
    const agentPath = fileURLToPath(new URL('../core/runner/fixtures/fake-opencode.mjs', import.meta.url))
    const { page } = await launchApp({ agentPath })
    await page.getByRole('button', { name: '설정', exact: true }).click()
    await page.getByRole('tab', { name: 'CLI 테스트' }).click()
    await page.getByLabel('테스트할 CLI').selectOption('opencode')
    await page.getByRole('button', { name: '버전 확인' }).click()
    await page.getByText('정상 종료 · 종료 코드 0').waitFor({ timeout: 10_000 })
    await expect.poll(() => page.locator('.cli-test-screen .xterm-rows').innerText()).toContain('1.18.30')
    // 테스트 중 시스템 클립보드를 바꾸지 않는다.
    await page.evaluate(`navigator.clipboard.writeText = async (text) => { window.copied = text }`)
    await page.getByRole('button', { name: '진단 로그 복사' }).click()
    const log = await page.evaluate<string>('window.copied')
    expect(log).toContain('OpenCode --version')
    expect(log).toContain('1.18.30')
    expect(log).toContain('종료 코드 0')
    expect(log).not.toContain('\x1b')
  })

  it('앱에 저장한 Claude 경로로 대화형 입력과 오류를 확인하고 실패한 경로도 복사한다', async () => {
    // 대화형 CLI 대역은 Node REPL이다. 실제 계정이나 토큰을 쓰지 않는다.
    const { page, dataDir } = await launchApp({ agentPath: '', env: { NODE_REPL_HISTORY: '' } })
    await page.getByRole('button', { name: '설정', exact: true }).click()
    const path = page.getByLabel('Claude Code 기본 실행 파일')
    const save = page.getByRole('button', { name: 'CLI 기본 경로 저장' })
    await path.fill(process.execPath)
    await save.click()
    await page.getByRole('button', { name: '터미널에서 테스트' }).click()
    const run = page.getByRole('button', { name: '대화형 실행' })
    await run.click()
    const rows = page.locator('.cli-test-screen .xterm-rows')
    await expect.poll(() => rows.innerText(), { timeout: 10_000 }).toContain('Welcome to Node')
    await page.locator('.cli-test-screen .xterm-screen').click()
    await page.keyboard.type("'TEST-' + (6 * 7)", { delay: 25 })
    await page.keyboard.press('Enter')
    await expect.poll(() => rows.innerText()).toContain('TEST-42')
    await page.keyboard.type('process.exit(7)', { delay: 25 })
    await page.keyboard.press('Enter')
    await page.getByText('오류 종료 · 종료 코드 7').waitFor({ timeout: 10_000 })
    await page.evaluate(`navigator.clipboard.writeText = async (text) => { window.copied = text }`)
    const copy = page.getByRole('button', { name: '진단 로그 복사' })
    await copy.click()
    expect(await page.evaluate<string>('window.copied')).toContain('TEST-42')

    await run.click()
    await expect.poll(() => rows.innerText()).toContain('Welcome to Node')
    await page.getByRole('button', { name: '중지', exact: true }).click()
    await page.getByText('중지됨', { exact: true }).waitFor({ timeout: 5000 })

    await page.getByRole('tab', { name: '앱' }).click()
    const missing = join(dataDir, 'missing-claude')
    await path.fill(missing)
    await save.click()
    await page.getByRole('button', { name: '터미널에서 테스트' }).click()
    await run.click()
    await page.getByText('실행 실패', { exact: true }).waitFor({ timeout: 10_000 })
    await copy.click()
    expect(await page.evaluate<string>('window.copied')).toContain(missing)
  })

  it('repo 경로를 바꾸면 그 repo의 asset이 두 벌로 늘지 않는다', async () => {
    // spec FR-9 / 수용 기준 5. 치환 없이 재스캔만 하면 옛 행이 "없음"으로 남고 새 행이
    // 쌓여 목록이 두 벌이 된다.
    const app = await launchApp()
    const page = app.page

    const skillDir = join(app.repoDir, '.claude', 'skills', '알파')
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: 알파\ndescription: e2e\n---\n')

    await page.getByPlaceholder('새 workspace 이름…').fill('settings-ws')
    await page.getByPlaceholder('새 workspace 이름…').press('Enter')
    const ws = page.getByRole('button', { name: 'settings-ws', exact: true })
    await ws.waitFor({ state: 'visible', timeout: 10_000 })
    await ws.click()

    await page.getByRole('button', { name: 'repo 등록' }).click()
    await page.getByPlaceholder('repo 이름').fill('샘플')
    await page.getByPlaceholder('/절대/경로').fill(app.repoDir)
    await page.getByRole('button', { name: '추가' }).click()
    await openTab(page, '스킬')
    await page.getByRole('button', { name: '알파 맥락에 담기' })
      .waitFor({ state: 'visible', timeout: 10_000 })

    // "옮긴 자리"를 새 디렉토리로 만든다 — 설정에서 경로를 고치는 상황이 이것이다.
    // renameSync로 진짜 옮기면 Windows에서 EBUSY가 난다(앱이 그 디렉토리에 핸들을 쥔다,
    // CLAUDE.md의 "열린 핸들이 있는 파일을 지우지 못한다"와 같은 함정). dataDir 아래에
    // 두어야 세션 정리가 함께 지운다.
    const movedDir = join(app.dataDir, 'repo-moved')
    mkdirSync(join(movedDir, '.claude', 'skills', '알파'), { recursive: true })
    writeFileSync(join(movedDir, '.claude', 'skills', '알파', 'SKILL.md'), '---\nname: 알파\ndescription: e2e\n---\n')

    await page.getByRole('button', { name: '설정' }).click()
    await page.getByRole('tab', { name: 'repo' }).click()
    const pathBox = page.getByLabel('샘플 경로')
    await pathBox.waitFor({ state: 'visible', timeout: 10_000 })
    await pathBox.fill(movedDir)
    // 경로가 바뀌는 중이면 옛 대화 경고가 먼저 뜬다.
    await page.getByText(/이어가던 대화/).waitFor({ state: 'visible', timeout: 5_000 })
    await page.getByRole('button', { name: '샘플 저장', exact: true }).click()
    // 저장이 끝나면 App이 목록을 다시 읽어 실행 패널의 작업 디렉토리가 새 경로다. 알약의
    // 옵션 글자는 repo 이름뿐이고 경로는 값·title이다(docs/sdlc/conversation-timeline/ spec FR-27).
    await ws.click()
    const cwdOption = page.getByLabel('작업 디렉토리', { exact: true })
      .getByRole('option', { name: '샘플', exact: true })
    await expect.poll(() => cwdOption.getAttribute('title'), { timeout: 10_000 }).toBe(movedDir)

    // 새로고침으로 다시 훑어도 한 벌이다 — 옛 경로의 행이 옮겨졌지 새 행이 생긴 것이 아니다.
    // 새로고침 뒤에만 생길 수 있는 것(옮긴 자리에 방금 심은 베타)을 기다려야 "새로고침의
    // 결과가 화면에 왔다"를 알 수 있다 — 알파는 새로고침 전에도 하나였다.
    mkdirSync(join(movedDir, '.claude', 'skills', '베타'), { recursive: true })
    writeFileSync(join(movedDir, '.claude', 'skills', '베타', 'SKILL.md'), '---\nname: 베타\n---\n')
    await page.getByRole('button', { name: '새로고침' }).click()
    await expect.poll(
      () => page.getByRole('button', { name: '베타 맥락에 담기' }).count(),
      { timeout: 10_000 }
    ).toBe(1)
    expect(await page.getByRole('button', { name: '알파 맥락에 담기' }).count()).toBe(1)

    // 방금 두 번(경로 변경 재스캔·새로고침) 본 asset에 "없음"이 붙으면 안 된다. e2e 앱은
    // 진짜 홈을 훑으므로 이 장비의 글로벌 skill이 repo 뒤에 스캔되는데, 한 번의 스캔이
    // 배치마다 다른 시각을 찍던 시절에는 repo asset이 글로벌보다 몇 ms 오래돼 "없음"으로
    // 칠해졌다. 시각 하나를 잡는 규칙은 core/assets/service.test.ts가 결정적으로 고정하고,
    // 여기는 그것이 화면까지 닿는지를 본다(글로벌 skill이 없는 장비에서는 원래 재현되지 않는다).
    expect(await page.getByRole('listitem', { name: '알파', exact: true }).innerText()).not.toContain('없음')
  })

  it('앱 탭에서 바꾼 상한을 도크의 슬롯 표시기가 같은 값으로 보여준다', async () => {
    // spec FR-7 / 수용 기준 8. 둘이 같은 스냅샷과 같은 IPC를 타므로 한쪽의 저장이
    // event:queueUpdate로 다른 쪽에 돌아온다.
    const app = await launchApp()
    const page = app.page

    await page.getByPlaceholder('새 workspace 이름…').fill('limit-ws')
    await page.getByPlaceholder('새 workspace 이름…').press('Enter')
    const ws = page.getByRole('button', { name: 'limit-ws', exact: true })
    await ws.waitFor({ state: 'visible', timeout: 10_000 })
    await ws.click()

    const slots = page.getByRole('button', { name: '실행 슬롯' })
    await slots.waitFor({ state: 'visible', timeout: 10_000 })
    await expect.poll(() => slots.innerText(), { timeout: 5_000 }).toContain('/3')

    await page.getByRole('button', { name: '설정' }).click()
    await page.getByRole('tab', { name: '앱' }).click()
    const limitBox = page.getByLabel('동시 실행 상한')
    await limitBox.waitFor({ state: 'visible', timeout: 10_000 })
    await limitBox.fill('5')
    await page.getByRole('button', { name: '상한 저장', exact: true }).click()

    await ws.click()
    await slots.waitFor({ state: 'visible', timeout: 10_000 })
    await expect.poll(() => slots.innerText(), { timeout: 5_000 }).toContain('/5')
  })

  it('탭을 옮겼다 돌아와도 고치던 입력이 그대로다', async () => {
    // spec FR-11 / 수용 기준 7. 초안 state가 탭이 아니라 설정 화면에 있어야 성립한다.
    const app = await launchApp()
    const page = app.page

    await page.getByPlaceholder('새 workspace 이름…').fill('tabs-ws')
    await page.getByPlaceholder('새 workspace 이름…').press('Enter')
    const ws = page.getByRole('button', { name: 'tabs-ws', exact: true })
    await ws.waitFor({ state: 'visible', timeout: 10_000 })
    await ws.click()

    await page.getByRole('button', { name: '설정' }).click()
    await page.getByRole('tab', { name: '실행' }).click()
    const model = page.getByLabel('Claude Code 기본 모델')
    await model.waitFor({ state: 'visible', timeout: 10_000 })
    await model.fill('opus')

    await page.getByRole('tab', { name: '정보' }).click()
    await page.getByRole('list', { name: '앱 정보' }).waitFor({ state: 'visible', timeout: 10_000 })
    await page.getByRole('tab', { name: '실행' }).click()

    await expect.poll(() => page.getByLabel('Claude Code 기본 모델').inputValue(), { timeout: 5_000 })
      .toBe('opus')
  })
})
