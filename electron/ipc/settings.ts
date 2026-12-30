import { ipcMain } from 'electron'
import { CHANNELS } from '@shared/channels'
import type { Core } from '@core/index'
import type { AgentPaths, DelegationModel, GlobalRoots, SummarySettings } from '@shared/models'

export function registerSettingHandlers(core: Core) {
  ipcMain.handle(CHANNELS.settingsGetGlobalRoots, () => core.settings.globalRoots())
  ipcMain.handle(
    CHANNELS.settingsSetGlobalRoots,
    (_e, roots: GlobalRoots) => core.settings.setGlobalRoots(roots)
  )
  ipcMain.handle(CHANNELS.settingsGetAgentPaths, () => core.settings.agentPaths())
  ipcMain.handle(
    CHANNELS.settingsSetAgentPaths,
    (_e, paths: AgentPaths) => core.settings.setAgentPaths(paths)
  )
  ipcMain.handle(CHANNELS.settingsGetTerminalShell, () => core.settings.terminalShell())
  ipcMain.handle(
    CHANNELS.settingsSetTerminalShell,
    (_e, path: string | null) => core.settings.setTerminalShell(path)
  )
  // agent 프로세스의 유지 시간 (docs/sdlc/agent-sessions/ FR-27) — 검증은 core의 저장소가 한다
  ipcMain.handle(CHANNELS.settingsGetSessionIdleMinutes, () => core.settings.sessionIdleMinutes())
  ipcMain.handle(CHANNELS.settingsSetSessionIdleMinutes, (_e, minutes: number) => core.settings.setSessionIdleMinutes(minutes))
  ipcMain.handle(CHANNELS.settingsGetSummaryModel, () => core.settings.summaryModel())
  ipcMain.handle(CHANNELS.settingsSetSummaryModel, (_e, model: string) => core.settings.setSummaryModel(model))
  ipcMain.handle(CHANNELS.settingsGetSummarySettings, () => core.settings.summarySettings())
  ipcMain.handle(CHANNELS.settingsSetSummarySettings, (_e, value: SummarySettings) => core.settings.setSummarySettings(value))
  ipcMain.handle(CHANNELS.settingsGetDelegationModel, () => core.settings.delegationModel())
  ipcMain.handle(CHANNELS.settingsSetDelegationModel, (_e, value: DelegationModel | null) => core.settings.setDelegationModel(value))
  ipcMain.handle(CHANNELS.settingsGetHomeModel, () => core.settings.homeModel())
  ipcMain.handle(CHANNELS.settingsSetHomeModel, (_e, value: DelegationModel | null) => core.settings.setHomeModel(value))
  // WSL (docs/sdlc/wsl-support/ FR-4·12·27) — core 호출 한 줄씩
  ipcMain.handle(CHANNELS.settingsGetWslClaudePath, () => core.settings.wslClaudePath())
  ipcMain.handle(CHANNELS.settingsSetWslClaudePath, (_e, path: string | null) => core.settings.setWslClaudePath(path))
  ipcMain.handle(CHANNELS.settingsGetWslGlobalRoots, () => core.settings.wslGlobalRoots())
  ipcMain.handle(CHANNELS.settingsSetWslGlobalRoots, (_e, roots: string[]) => core.settings.setWslGlobalRoots(roots))
  ipcMain.handle(CHANNELS.wslListDistros, () => core.wsl.listDistros())
}
