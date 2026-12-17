// 실측 기록(acp-session-probe.cjs·acp-probe.cjs가 남긴 jsonl)에서 번역기·클라이언트 테스트의 픽스처를 뜬다.
//
//   node make-acp-fixtures.cjs <fake 기록 폴더> <진짜 모델 기록 폴더> <ask 기록 폴더> <나갈 폴더>
//
// 기록의 한 줄은 `{t, dir: 'in'|'out', msg}`다. 픽스처에는 **agent가 보낸 줄(`in`)의 `msg`만**, 프롬프트 하나의 몫(그 `session/prompt`를
// 보낸 뒤부터 그 응답까지)을 받은 순서대로 한 줄씩 쓴다 — stdout에 흐르던 모양 그대로다.
//
// 줄을 고치는 것은 셋뿐이다(README에도 적는다):
// 1. 작업 폴더·홈 경로를 `<작업 폴더>`·`<홈>`으로 바꾼다(개인 경로를 저장소에 두지 않는다).
// 2. 2,000자를 넘는 문자열은 앞 400자 + `…[줄임 N자]`로 줄인다(30만 자 파일을 읽고 고친 기록이 있다). 길이에 기대는 판정
//    (이전 내용의 상한)은 테스트가 그 줄을 다시 부풀려 본다.
// 3. `available_commands_update` 줄은 뺀다 — 그 장비에 깔린 skill의 이름과 설명이다. 번역기는 그 줄을 읽지 않는다.
const fs = require('fs')
const path = require('path')
const os = require('os')

const [fakeDir, realDir, askDir, outDir] = process.argv.slice(2)
if (!outDir) { console.error('인자: <fake 기록 폴더> <진짜 모델 기록 폴더> <ask 기록 폴더> <나갈 폴더>'); process.exit(1) }

const LONG = 2000
const KEEP = 400

/** [원본 파일, 나갈 이름, 몇 번째 프롬프트인가(0부터)] */
const CASES = [
  [path.join(fakeDir, '1.18.30-big-edit.jsonl'), '1.18.30-edit', 0],
  [path.join(fakeDir, '2.3.2-big-edit.jsonl'), '2.3.2-edit', 0],
  [path.join(fakeDir, '1.18.30-subagent.jsonl'), '1.18.30-subagent', 0],
  [path.join(fakeDir, '2.3.2-subagent.jsonl'), '2.3.2-subagent', 0],
  [path.join(fakeDir, '1.18.30-mcp-config-ro.jsonl'), '1.18.30-mcp', 0],
  [path.join(fakeDir, '2.3.2-mcp-config-ro.jsonl'), '2.3.2-mcp', 0],
  [path.join(fakeDir, '2.3.2-question-full.jsonl'), '2.3.2-question', 0],
  [path.join(realDir, '1.18.30-cancel.jsonl'), '1.18.30-shell-cancel', 0],
  [path.join(realDir, '2.0.18-cancel.jsonl'), '2.0.18-shell-cancel', 0],
  [path.join(realDir, '2.3.2-cancel.jsonl'), '2.3.2-shell-cancel', 0],
  [path.join(realDir, '1.18.30-cancel.jsonl'), '1.18.30-after-cancel', 1],
  [path.join(realDir, '1.18.30-slash-ro.jsonl'), '1.18.30-tools', 0],
  [path.join(askDir, 'out-1.18.30-ask-reject.jsonl'), '1.18.30-ask-reject', 0],
  [path.join(askDir, 'out-2.0.18-ask-reject.jsonl'), '2.0.18-ask-reject', 0]
]

/** JSON 문자열 안의 경로는 역슬래시가 두 겹이다 — 글자 그대로와 두 겹 둘 다 바꾼다 */
function scrubber(dirs) {
  const pairs = []
  for (const [dir, label] of dirs) {
    if (!dir) continue
    for (const form of new Set([dir, dir.replace(/\\/g, '/'), dir.replace(/\//g, '\\')])) {
      pairs.push([form.replace(/\\/g, '\\\\'), label])
      pairs.push([form, label])
    }
  }
  pairs.sort((a, b) => b[0].length - a[0].length)
  return (text) => {
    let out = text
    for (const [from, to] of pairs) out = out.split(from).join(to)
    // 대소문자만 다른 드라이브 문자(c:\…)까지
    for (const [from, to] of pairs) {
      const lower = from[0].toLowerCase() + from.slice(1)
      if (lower !== from) out = out.split(lower).join(to)
    }
    return out
  }
}

function shorten(value) {
  if (typeof value === 'string') return value.length > LONG ? `${value.slice(0, KEEP)}…[줄임 ${value.length - KEEP}자]` : value
  if (Array.isArray(value)) return value.map(shorten)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shorten(v)]))
  return value
}

fs.mkdirSync(outDir, { recursive: true })
for (const [source, name, promptIndex] of CASES) {
  if (!fs.existsSync(source)) { console.error(`없음: ${source}`); process.exitCode = 1; continue }
  const lines = fs.readFileSync(source, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const prompts = lines.map((l, i) => (l.dir === 'out' && l.msg.method === 'session/prompt' ? i : -1)).filter((i) => i >= 0)
  const start = prompts[promptIndex]
  if (start === undefined) { console.error(`프롬프트 ${promptIndex}번이 없음: ${source}`); process.exitCode = 1; continue }
  const promptId = lines[start].msg.id
  const cwd = lines.find((l) => l.dir === 'out' && l.msg.method === 'session/new')?.msg.params.cwd
  const scrub = scrubber([[cwd, '<작업 폴더>'], [cwd ? path.dirname(cwd) : null, '<작업 폴더들>'], [os.homedir(), '<홈>']])
  const picked = []
  for (const line of lines.slice(start + 1)) {
    if (line.dir !== 'in') continue
    if (line.msg.params?.update?.sessionUpdate === 'available_commands_update') continue
    picked.push(scrub(JSON.stringify(shorten(line.msg))))
    if (line.msg.id === promptId && !line.msg.method) break
  }
  const text = picked.join('\n') + '\n'
  if (/Users[\\/]+[A-Za-z]/.test(text) || /@[a-z0-9-]+\.(com|net|org)/i.test(text)) {
    console.error(`개인 경로나 주소가 남았다: ${name}`); process.exitCode = 1; continue
  }
  fs.writeFileSync(path.join(outDir, `${name}.jsonl`), text)
  console.log(`${name}: ${picked.length}줄, ${text.length}자`)
}
