// 측정용 stdio MCP 서버 — 앱의 홈 도구(buildAllServer, propose_task까지)를 그대로 쓴다. 데이터는 지어낸 것이다
import { appendFileSync, readFileSync } from 'node:fs'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { buildAllServer } from 'D:/Workspace/one-desk/core/mcp/allTools'
const [dataFile, outFile] = process.argv.slice(2) as [string, string]
const d = JSON.parse(readFileSync(dataFile, 'utf8'))
const find = (list: any[], id: string) => { const r = list.find((x) => x.id === id); if (!r) throw new Error(`찾을 수 없습니다: ${id}`); return r }
const deps: any = {
  workspaces: { list: () => d.workspaces, home: () => null },
  repos: { list: (w: string) => d.repos.filter((r: any) => r.workspaceId === w), get: (id: string) => find(d.repos, id) },
  issues: { list: ({ workspaceId, repoId }: any) => d.issues.filter((i: any) => i.workspaceId === workspaceId && (!repoId || i.repoIds.includes(repoId))), get: (id: string) => find(d.issues, id) },
  memos: { list: () => [], get: (id: string) => find([], id) },
  runs: { list: (w: string) => d.runs.filter((r: any) => r.workspaceId === w), get: (id: string) => find(d.runs, id) }, proposals: { createTaskProposal: ({ payload }: any) => { appendFileSync(outFile, JSON.stringify({ at: Date.now(), ...payload }) + '\n'); return { id: 'p' } } }
}
const server = buildAllServer(deps, { workspaceId: 'home', rootRunId: 'root', runId: 'run' })
await server.connect(new StdioServerTransport())
