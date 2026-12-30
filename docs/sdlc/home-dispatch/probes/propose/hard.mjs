import { readFileSync, writeFileSync } from 'node:fs'
const alias = { api: 'orion', web: 'lumen', batch: 'atlas', infra: 'forge', 'tripnote-app': 'nimbus', 'tripnote-server': 'delta', blog: 'quill', dotfiles: 'nest' }
const base = JSON.parse(readFileSync('rich.json', 'utf8'))
const mk = (desc, hist) => { const d = structuredClone(base); d.workspaces.forEach((w) => { w.description = null }); d.repos.forEach((r) => { r.name = alias[r.name]; r.path = 'D:\\work\\' + r.name; if (!desc) r.description = null }); if (!hist) { d.issues = []; d.runs = [] } else d.runs.forEach((r) => { r.cwd = 'D:\\work\\' + alias[r.cwd.split('\\').pop()] }); // id도 이름을 흘리지 않게
  const s = JSON.stringify(d); return s.replaceAll('r-api', 'r1').replaceAll('r-web', 'r2').replaceAll('r-batch', 'r3').replaceAll('r-infra', 'r4').replaceAll('r-app', 'r5').replaceAll('r-srv', 'r6').replaceAll('r-blog', 'r7').replaceAll('r-dot', 'r8') }
writeFileSync('op-desc.json', mk(true, false)); writeFileSync('op-hist.json', mk(false, true)); writeFileSync('op-none.json', mk(false, false))
let s = readFileSync('run.mjs', 'utf8')
s = s.replaceAll("'r-api'", "'r1'").replaceAll("'r-web'", "'r2'").replaceAll("'r-batch'", "'r3'").replaceAll("'r-infra'", "'r4'").replaceAll("'r-app'", "'r5'").replaceAll("'r-blog'", "'r7'")
 .replace("const C = {", "const C = { 'op-desc': { data: 'op-desc', model: 'sonnet', roster: true }, 'op-open': { data: 'op-hist', model: 'sonnet', roster: true }, 'op-recent': { data: 'op-hist', model: 'sonnet', roster: 'recent' }, 'op-none': { data: 'op-none', model: 'sonnet', roster: true },")
 .replace("const roster = (d) =>", "const roster = (d, recent) =>").replace("&& i.status !== 'done')", "&& (recent || i.status !== 'done'))").replace("열린 이슈 ${i.id}", "${i.status === 'done' ? '끝난 이슈' : '열린 이슈'} ${i.id}").replace("roster(d)", "roster(d, cfg.roster === 'recent')").replace("'/rows.jsonl'", "'/hard.jsonl'")
writeFileSync('runhard.mjs', s)
