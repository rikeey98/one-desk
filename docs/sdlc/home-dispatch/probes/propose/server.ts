// 측정용 stdio MCP 서버 — 앱의 홈 도구(buildAllServer)를 그대로 쓰고 propose_task 하나를 더한다. 데이터는 지어낸 것이다
import { appendFileSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { buildAllServer } from '../../../../../core/mcp/allTools'
const [dataFile, outFile] = process.argv.slice(2) as [string, string]
const d = JSON.parse(readFileSync(dataFile, 'utf8'))
const find = (list: any[], id: string) => { const r = list.find((x) => x.id === id); if (!r) throw new Error(`찾을 수 없습니다: ${id}`); return r }
const deps: any = {
  workspaces: { list: () => d.workspaces, home: () => null },
  repos: { list: (w: string) => d.repos.filter((r: any) => r.workspaceId === w), get: (id: string) => find(d.repos, id) },
  issues: { list: ({ workspaceId, repoId }: any) => d.issues.filter((i: any) => i.workspaceId === workspaceId && (!repoId || i.repoIds.includes(repoId))), get: (id: string) => find(d.issues, id) },
  memos: { list: () => [], get: (id: string) => find([], id) },
  runs: { list: (w: string) => d.runs.filter((r: any) => r.workspaceId === w), get: (id: string) => find(d.runs, id) }, proposals: {}
}
const server = buildAllServer(deps)
server.registerTool('propose_task', {
  description: '사람이 시킨 할 일을 어느 repo에 맡길지 후보와 함께 제안한다. 아무것도 만들거나 바꾸지 않는다 — 사람이 카드에서 repo를 고르고 눌러야 이슈가 생긴다. 할 일이 여럿이면 하나씩 따로 부른다.',
  inputSchema: {
    title: z.string().trim().min(1).max(200).describe('한 줄, 무엇을 해야 하는지가 드러나게'),
    body: z.string().max(4000).describe('맡은 agent가 이것만 읽고 일할 수 있게. 사람이 말하지 않은 요구사항을 지어내지 말 것'),
    candidates: z.array(z.object({ repoId: z.string(), reason: z.string().max(80).describe('왜 이 repo인가, 한 구절') })).min(1).max(3).describe('가장 맞을 것부터'),
    confident: z.boolean().describe('첫 후보에 근거(repo 이름·설명·이슈)가 있으면 true, 짐작이면 false'),
    existingIssueId: z.string().nullish().describe('같은 일을 하는 열린 이슈의 id')
  }
}, async (a: any) => { for (const c of a.candidates) if (!d.repos.some((r: any) => r.id === c.repoId)) return { content: [{ type: 'text', text: `없는 repo입니다: ${c.repoId}` }], isError: true }
  appendFileSync(outFile, JSON.stringify({ at: Date.now(), ...a }) + '\n'); return { content: [{ type: 'text', text: '{"status":"pending"}' }] } })
await server.connect(new StdioServerTransport())
