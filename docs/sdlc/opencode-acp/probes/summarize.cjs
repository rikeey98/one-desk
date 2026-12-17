// 사용: node summarize.cjs <out 폴더> <요약 이름...>
const fs = require('node:fs')
const [d, ...names] = process.argv.slice(2)
for (const n of names) {
  const file = `${d}/${n}.summary.json`
  if (!fs.existsSync(file)) { console.log(`=== ${n}: 요약 없음`); continue }
  const s = JSON.parse(fs.readFileSync(file, 'utf8'))
  console.log(`=== ${n} stop: ${JSON.stringify(s.stopReasons)} secs: ${s.totalSecs} by: ${s.finishedBy} files: ${JSON.stringify(s.files)}`)
  console.log(` timings: ${JSON.stringify(s.timings)} setModel: ${JSON.stringify(s.setModel ?? null)} config: ${JSON.stringify(s.configOptions)}`)
  if (s.errors.length) console.log(` errors: ${JSON.stringify(s.errors).slice(0, 600)}`)
  console.log(' permission requests:')
  for (const p of s.permissionRequests) console.log(`  - ${p.kind} | ${p.title} | ${p.answered} | ${p.options.join(', ')}`)
  console.log(' tool calls:')
  for (const [id, t] of Object.entries(s.toolCalls)) {
    console.log(`  - ${t.kind} | ${t.title} | ${t.statuses.join('>')} | content: ${t.contentTypes.join(',')} | asked: ${s.permissionRequests.some((p) => p.toolCallId === id)}`)
  }
  for (const x of s.diffs) console.log(` diff: old=${JSON.stringify(x.oldText)} new=${JSON.stringify(x.newText)}`)
  console.log(` text: ${JSON.stringify(s.text)}`)
  console.log(` updates: ${JSON.stringify(s.updateKinds)} other: ${JSON.stringify(s.otherAgentRequests)} commands: ${JSON.stringify(s.commands ?? null)}`)
  if (s.stderr) console.log(` stderr: ${s.stderr.slice(0, 300)}`)
}
