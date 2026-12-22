import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { CHANNELS, EVENT_CHANNELS } from '@shared/channels'
import { revealDir } from '@core/app/reveal'
import { pickStartOf } from '@core/app/pickStart'
import type { Core } from '@core/index'
import type { AppInfo } from '@shared/models'
import type { Windows } from './index'

export function registerAppHandlers(core: Core, windows: Windows) {
  // 버전은 electron의 것이라 core가 모른다 — 여기서 합친다(경계 규칙 1).
  ipcMain.handle(CHANNELS.appInfo, (): AppInfo => ({
    ...core.paths(), version: app.getVersion(), liveAgentProcesses: core.liveAgentProcesses()
  }))
  // 대상을 실제 경로로 바꾸는 판정은 core의 순수 함수가 한다. 정해진 둘 밖의 값은
  // 거기서 던진다 — 렌더러가 임의 경로를 열 수 없어야 한다(spec NFR-3).
  ipcMain.handle(CHANNELS.appReveal, async (_e, target: unknown) => {
    const failure = await shell.openPath(revealDir(target, core.paths()))
    if (failure) throw new Error(failure)
  })
  // 설정 파일 (docs/sdlc/agent-status/ FR-7) — 렌더러가 보낸 (종류, repo id)를 경로로 바꾸는 것도, 없는 파일을 거부하는 것도
  // core다. 여기는 OS 기본 앱으로 여는 것뿐이다.
  ipcMain.handle(CHANNELS.appConfigFiles, (_e, workspaceId: string | null) => core.configFiles.list(workspaceId))
  ipcMain.handle(CHANNELS.appOpenConfigFile, async (_e, ref: unknown) => {
    const failure = await shell.openPath(await core.configFiles.pathOf(ref))
    if (failure) throw new Error(failure)
  })
  // 경로를 고르는 것은 사람이고, 고른 경로의 검증은 여느 때처럼 repos.create가 한다.
  // 부모 창을 주어야 대화상자가 앱 창 뒤로 숨지 않는다(모달).
  // 시작 폴더는 렌더러가 아니라 core가 정한다 — 렌더러는 "WSL에서"라는 뜻만 넘긴다(docs/sdlc/wsl-repo-setup/ FR-13).
  ipcMain.handle(CHANNELS.appPickDirectory, async (e, input: unknown): Promise<string | null> => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const start = pickStartOf(input) === 'wsl' ? await core.wsl.folderStart() : null
    const options = { properties: ['openDirectory' as const], ...(start ? { defaultPath: start } : {}) }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  // 파일 하나를 고른다 — 경로만 돌려주고 열거나 읽지 않는다 (integration-test FR-10)
  ipcMain.handle(CHANNELS.appPickFile, async (e): Promise<string | null> => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const options = { properties: ['openFile' as const] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  // 범위의 검증은 core가 한다(없는 workspace·남의 repo는 던진다). 여기는 창을 여는 것뿐이다.
  ipcMain.handle(CHANNELS.appOpenPanelWindow, (_e, scope: unknown) => {
    windows.openPanelWindow(core.panelScope(scope))
  })
  // 있는 그림인지는 core가 본다(문자열이 아니거나 없으면 던진다). 여기는 창을 여는 것뿐이다 (docs/sdlc/drawings/ FR-9).
  ipcMain.handle(CHANNELS.appOpenDrawingWindow, (_e, drawingId: unknown) => {
    windows.openDrawingWindow(core.drawingWindowTarget(drawingId))
  })
  // 바뀜 알림은 모든 창으로 간다 (docs/sdlc/item-windows/ FR-17·19).
  core.onItemChanged((change) => {
    for (const win of windows.getAllWindows()) win.webContents.send(EVENT_CHANNELS.itemChanged, change)
  })
}
