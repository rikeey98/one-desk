import { ipcMain } from 'electron'
import { CHANNELS, EVENT_CHANNELS } from '@shared/channels'
import type { Core } from '@core/index'
import type { ResumeRunInput, StartRunInput } from '@shared/models'
import type { GetWindow } from './index'

export function registerRunHandlers(core: Core, getWindow: GetWindow) {
  ipcMain.handle(CHANNELS.runsList, (_e, workspaceId: string) => core.runs.list(workspaceId))
  ipcMain.handle(CHANNELS.runsStart, ({ sender }, input: StartRunInput) => {
    const test = input.integrationTest
    if (!test) return core.execution.start(input)
    const testId = test.id
    return core.execution.start(input, {
      title: 'One Desk 연동 테스트',
      agentPath: test.agentPath ?? null,
      integrationTest: true,
      progress(runId, stage, detail) {
        // 창을 닫는 중에 진단 알림이 실패해도 대화 자체는 계속 실행한다.
        if (sender.isDestroyed()) return
        try {
          sender.send(EVENT_CHANNELS.integrationProgress, { testId, runId, at: Date.now(), stage, detail })
        } catch (err) {
          console.warn('[integration] 진행 상황 전송 실패', err)
        }
      }
    })
  })
  ipcMain.handle(CHANNELS.runsCancel, (_e, runId: string) => core.execution.cancel(runId))
  ipcMain.handle(CHANNELS.runsReadLog, (_e, runId: string) => core.runs.readLog(runId))
  ipcMain.handle(CHANNELS.runsQueueSnapshot, () => core.queue.snapshot())
  ipcMain.handle(CHANNELS.runsSetConcurrencyLimit, (_e, n: number) => core.queue.setLimit(n))
  ipcMain.handle(CHANNELS.runsInbox, () => core.inbox.list())
  ipcMain.handle(CHANNELS.runsInboxCounts, () => core.inbox.counts())
  ipcMain.handle(CHANNELS.runsInboxBlocked, () => core.inbox.blocked())
  ipcMain.handle(CHANNELS.runsInboxDigests, (_e, rootRunIds: string[]) => core.inbox.digests(rootRunIds))
  ipcMain.handle(CHANNELS.runsSummarize, (_e, rootRunIds: string[]) => core.inbox.summarize(rootRunIds))
  ipcMain.handle(
    CHANNELS.runsMarkReviewed,
    (_e, runId: string, kind: 'confirmed' | 'archived') => core.inbox.markReviewed(runId, kind)
  )
  ipcMain.handle(CHANNELS.runsResume, (_e, input: ResumeRunInput) => core.execution.resume(input))
  ipcMain.handle(CHANNELS.runsClose, (_e, rootRunId: string) => core.conversations.close(rootRunId))
  ipcMain.handle(
    CHANNELS.runsRename,
    (_e, rootRunId: string, title: string) => core.conversations.rename(rootRunId, title)
  )
  ipcMain.handle(
    CHANNELS.runsAssignIssue,
    (_e, rootRunId: string, issueId: string | null) => core.conversations.assignIssue(rootRunId, issueId)
  )
  ipcMain.handle(CHANNELS.mcpStatus, () => core.mcpStatus())
  ipcMain.handle(CHANNELS.accountPlanUsage, () => core.planUsage())

  // core의 이벤트를 렌더러로 중계한다. 데몬화 시 바뀌는 곳은 여기 한 지점뿐이다.
  core.onRunEvent((event) => {
    getWindow()?.webContents.send(EVENT_CHANNELS.runEvent, event)
  })
  core.onRunUpdate((run) => {
    getWindow()?.webContents.send(EVENT_CHANNELS.runUpdate, run)
  })
  core.onQueueUpdate((snapshot) => {
    getWindow()?.webContents.send(EVENT_CHANNELS.queueUpdate, snapshot)
  })
  core.onInboxUpdate((counts) => {
    getWindow()?.webContents.send(EVENT_CHANNELS.inboxUpdate, counts)
  })
  core.onMcpStatus((status) => {
    getWindow()?.webContents.send(EVENT_CHANNELS.mcpStatusUpdate, status)
  })
  core.onPlanUsage((usage) => {
    getWindow()?.webContents.send(EVENT_CHANNELS.planUsageUpdate, usage)
  })
}
