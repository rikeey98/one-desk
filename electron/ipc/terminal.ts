import { ipcMain } from 'electron'
import { CHANNELS, EVENT_CHANNELS } from '@shared/channels'
import type { Core } from '@core/index'
import type { CliTestInput, TerminalCreateInput, TerminalOpenInput, TerminalTabInput, TerminalTabRef } from '@shared/models'
import type { Windows } from './index'

/**
 * 코드 칸의 터미널 (docs/sdlc/code-editor/terminal-spec.md). 핸들러는 core 호출 한 줄씩이다(경계 3).
 * 키 입력·크기는 `send`로 온다 — 응답을 기다리지 않으므로 실패를 돌려줄 곳이 없어 로그로만 남긴다(칸은 끝난 셸에 쓰지 않는다).
 * 출력·끝남은 **앱 창에만** 보낸다 — 패널 창에는 터미널이 없다(item-windows FR-17·19).
 */
export function registerTerminalHandlers(core: Core, windows: Pick<Windows, 'getMainWindow'>) {
  ipcMain.handle(CHANNELS.terminalStartTest, (event, input: CliTestInput) => {
    if (event.sender !== windows.getMainWindow()?.webContents) throw new Error('앱 창에서만 CLI를 테스트할 수 있습니다')
    return core.terminal.startTest(input)
  })
  ipcMain.handle(CHANNELS.terminalStopTest, (event) => {
    if (event.sender === windows.getMainWindow()?.webContents) core.terminal.stopTest()
  })
  ipcMain.handle(CHANNELS.terminalOpen, (_e, input: TerminalOpenInput) => core.terminal.open(input))
  ipcMain.handle(CHANNELS.terminalShells, (_e, input: { workspaceId: string; repoId: string }) => core.terminal.shells(input))
  ipcMain.handle(CHANNELS.terminalCreate, (_e, input: TerminalCreateInput) => core.terminal.create(input))
  ipcMain.handle(CHANNELS.terminalAttach, (_e, ref: TerminalTabRef) => core.terminal.attach(ref))
  ipcMain.handle(CHANNELS.terminalRestart, (_e, input: TerminalTabInput) => core.terminal.restart(input))
  ipcMain.handle(CHANNELS.terminalClose, (_e, ref: TerminalTabRef) => core.terminal.close(ref))
  ipcMain.on(CHANNELS.terminalWrite, (_e, tabId: string, data: string) => {
    try { core.terminal.write(tabId, data) } catch (err) { console.error('one-desk: 셸에 쓰지 못했습니다', err) }
  })
  ipcMain.on(CHANNELS.terminalResize, (_e, tabId: string, cols: number, rows: number) => {
    core.terminal.resize(tabId, cols, rows)
  })
  core.onTerminalData((data) => {
    windows.getMainWindow()?.webContents.send(EVENT_CHANNELS.terminalData, data)
  })
  core.onTerminalExit((exit) => {
    windows.getMainWindow()?.webContents.send(EVENT_CHANNELS.terminalExit, exit)
  })
}
