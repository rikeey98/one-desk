import { ipcMain } from 'electron'
import { CHANNELS } from '@shared/channels'
import type { Core } from '@core/index'

/** 워크스페이스를 넘어 읽는 것 (docs/sdlc/home/). 핸들러는 core 호출 한 줄이다 — MCP에는 없는 길이다(FR-1). */
export function registerHomeHandlers(core: Core) {
  ipcMain.handle(CHANNELS.homeRunning, () => core.home.running())
  ipcMain.handle(CHANNELS.homeSetup, () => core.home.setup())
}
