import { ipcMain, shell } from 'electron'
import { CHANNELS } from '@shared/channels'
import type { Core } from '@core/index'
import type { DelegationPolicyInput, EndDelegationInput, HandInput } from '@shared/models'

/**
 * 맡긴 이슈 (docs/sdlc/delegated-issues/ FR-35). 핸들러는 core 호출 한 줄이다 — 검증은 core가 한다.
 * 렌더러가 넘기는 것은 이슈 id뿐이다. 경로를 여는 것도 core가 그 id에서 정한다.
 */
export function registerDelegationHandlers(core: Core) {
  ipcMain.handle(CHANNELS.delegationsList, (_e, workspaceId: string | null) => core.delegations.list(workspaceId))
  ipcMain.handle(CHANNELS.delegationsCreate, (_e, issueId: string) => core.delegations.create(issueId))
  ipcMain.handle(CHANNELS.delegationsEnd, (_e, issueId: string, input: EndDelegationInput) => core.delegations.end(issueId, input))
  ipcMain.handle(CHANNELS.delegationsRetry, (_e, issueId: string) => core.delegations.retry(issueId))
  ipcMain.handle(CHANNELS.delegationsChanges, (_e, issueId: string) => core.delegations.changes(issueId))
  ipcMain.handle(CHANNELS.delegationsOpenInEditor, async (_e, issueId: string) => {
    const { fallbackUrl } = await core.delegations.openInEditor(issueId)
    if (fallbackUrl) await shell.openExternal(fallbackUrl)
  })
  ipcMain.handle(CHANNELS.delegationsHandNew, (_e, input: HandInput) => core.delegations.handNew(input))
  ipcMain.handle(CHANNELS.delegationsTargets, () => core.delegations.targets())
  ipcMain.handle(CHANNELS.delegationsRepoReason, (_e, repoId: string) => core.delegations.repoReason(repoId))
  ipcMain.handle(CHANNELS.delegationsPolicy, (_e, workspaceId: string) => core.delegations.policy(workspaceId))
  ipcMain.handle(
    CHANNELS.delegationsSetPolicy,
    (_e, workspaceId: string, input: DelegationPolicyInput) => core.delegations.setPolicy(workspaceId, input)
  )
}
