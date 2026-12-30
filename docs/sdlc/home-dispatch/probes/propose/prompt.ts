// 앱이 조립한 그대로의 첫 턴 지시
import { assemblePrompt } from 'D:/Workspace/one-desk/core/context/assemble'
import { buildRoster } from 'D:/Workspace/one-desk/core/context/roster'
export const promptOf = (d: any, userPrompt: string) => assemblePrompt({
  repos: [], issues: [], memos: [], assets: [], userPrompt, proposeIssue: false, slashCommands: true,
  proposeTask: { roster: buildRoster(d.repos.map((r: any) => ({
    id: r.id, name: r.name, workspaceName: d.workspaces.find((w: any) => w.id === r.workspaceId).name, about: r.description,
    issues: d.issues.filter((i: any) => i.repoIds.includes(r.id)).map((i: any) => ({ id: i.id, title: i.title, open: i.status !== 'done', updatedAt: i.updatedAt ?? 0 }))
  }))) }
})
