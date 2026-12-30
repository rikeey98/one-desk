import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, rmSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const dir = process.argv[2], plan = process.argv[3]
const T = [ ['mixed', 'batch repo는 뭐 하는 거야? 그리고 블로그 rss 깨진 것도 고쳐줘', ['r7']], ['report', '아래 리포트를 팀에 공유할 글로 다듬어줘. 사실은 바꾸지 마.\n\n# 이번 주\n## 완료\n- 정산 합계가 1원 어긋남 (회사 · batch)\n## 진행 중\n- 세션을 Redis로 옮기기 (회사 · api)', 'none'],
  ['login', '로그인이 너무 빨리 풀린다는 얘기가 있어 30분으로 늘려줘', ['r1']], ['settle', '정산 리포트에 환불 건이 두 번 잡혀', ['r3']], ['photo', '여행 앱에서 사진 올리면 가끔 꺼져', ['r5']], ['dark', '블로그에 다크 모드 넣자', ['r7']],
  ['wording', '결제 실패했을 때 화면에 뜨는 문구가 너무 불친절해', ['r2']], ['db', '스테이징 DB 용량 늘려야 해', ['r4']], ['vague-search', '검색이 느려', 'many'], ['three', '주문 목록에 정렬 버튼 추가하고, 배치 실패하면 슬랙으로 알림 오게 하고, 블로그 rss 깨진 것도 고쳐줘', ['r2', 'r3', 'r7']],
  ['existing', '영수증 메일이 안 온다는 문의가 또 왔어', 'i-receipt'], ['q-week', '이번 주에 뭐가 막혔어?', 'none'], ['q-repo', 'batch repo는 뭐 하는 거야?', 'none'], ['vague', '그거 좀 고쳐줘', 'none']]
const { promptOf } = await import(pathToFileURL(dir + '/prompt.mjs').href)
const RO = 'Read,Glob,Grep,WebFetch,WebSearch,TodoWrite,TaskCreate,TaskGet,TaskUpdate,TaskList'
async function one(cfg, [key, text, want], n) {
  const id = `app-${cfg.name}-${key}-${n}`, out = `${dir}/out/${id}.props`, mcp = `${dir}/out/${id}.mcp.json`; rmSync(out, { force: true })
  writeFileSync(mcp, JSON.stringify({ mcpServers: { 'one-desk': { command: process.execPath, args: [`${dir}/server-app.mjs`, `${dir}/${cfg.data}.json`, out] } } }))
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--tools', RO, '--allowedTools', RO + ',mcp__one-desk', '--disallowedTools', 'Bash,Edit,Write,NotebookEdit', '--permission-mode', 'acceptEdits', '--mcp-config', mcp, '--strict-mcp-config', ...(cfg.model ? ['--model', cfg.model] : [])]
  const t0 = Date.now(), c = spawn('claude', args, { cwd: dir + '/empty', windowsHide: true }); let buf = '', init = null, tools = [], res = null
  c.stdout.on('data', (b) => { buf += b; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let o; try { o = JSON.parse(l) } catch { continue } if (o.type === 'system' && o.subtype === 'init') init = { at: Date.now() - t0, model: o.model }; if (o.type === 'assistant') for (const b2 of o.message.content) if (b2.type === 'tool_use') tools.push(b2.name.replace('mcp__one-desk__', '')); if (o.type === 'result') res = { at: Date.now() - t0, cost: o.total_cost_usd, text: o.result, err: o.is_error } } })
  const d = JSON.parse(readFileSync(`${dir}/${cfg.data}.json`, 'utf8'))
  c.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: promptOf(d, text) }, parent_tool_use_id: null, session_id: '' }) + '\n'); c.stdin.end()
  const timer = setTimeout(() => c.kill(), 150000); await new Promise((f) => c.on('close', f)); clearTimeout(timer)
  const props = existsSync(out) ? readFileSync(out, 'utf8').trim().split('\n').map((x) => JSON.parse(x)) : []
  const top = props.map((p) => p.candidates[0].repoId)
  const ok = want === 'none' ? props.length === 0 : want === 'many' ? props.length === 0 || props[0].candidates.length > 1 : typeof want === 'string' ? props.some((p) => p.existingIssueId === want) : want.length === top.length && want.every((w) => top.includes(w))
  const row = { cfg: cfg.name, key, n, ok, model: init?.model, init: init?.at, first: props[0] ? props[0].at - t0 : null, done: res?.at ?? null, cost: res?.cost, tools: tools.filter((x) => x !== 'propose_task'), top, props, text: res?.text, err: res?.err ?? 'no result' }
  appendFileSync(dir + '/app.jsonl', JSON.stringify(row) + '\n'); return row
}
mkdirSync(dir + '/out', { recursive: true })
const C = { 'easy': { data: 'easy', model: 'sonnet', roster: 'recent' }, 'op-desc': { data: 'op-desc', model: 'sonnet', roster: true }, 'op-open': { data: 'op-hist', model: 'sonnet', roster: true }, 'op-recent': { data: 'op-hist', model: 'sonnet', roster: 'recent' }, 'op-none': { data: 'op-none', model: 'sonnet', roster: true }, 'sonnet-tools': { data: 'rich', model: 'sonnet' }, 'sonnet-roster': { data: 'rich', model: 'sonnet', roster: true }, 'haiku-roster': { data: 'rich', model: 'haiku', roster: true }, 'sonnet-bare': { data: 'bare', model: 'sonnet', roster: true } }
const jobs = plan.split(',').flatMap((p) => { const [name, keys, reps] = p.split(':'); return T.filter((t) => !keys || keys === 'all' || keys.split('+').includes(t[0])).flatMap((t) => Array.from({ length: +(reps || 1) }, (_, i) => [{ name, ...C[name] }, t, i])) })
const rows = []; await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.shift());) rows.push(await one(...j)) }))
for (const r of rows.sort((a, b) => a.cfg.localeCompare(b.cfg))) console.log(r.cfg.padEnd(14), r.key.padEnd(13), r.ok ? 'O' : 'X', `init ${(r.init / 1000).toFixed(1)}s 첫제안 ${r.first ? (r.first / 1000).toFixed(1) : '-'}s 끝 ${r.done ? (r.done / 1000).toFixed(1) : '-'}s $${r.cost?.toFixed(3)}`, 'tools', r.tools.join('+') || '-', '→', r.props.map((p) => p.candidates.map((c) => c.repoId).join('>') + (p.existingIssueId ? '#' + p.existingIssueId : '')).join(' | ') || '제안 없음', r.err === true || r.err === 'no result' ? 'ERR ' + r.text : '')
