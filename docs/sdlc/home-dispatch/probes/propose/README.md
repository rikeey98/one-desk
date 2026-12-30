`dispatch-spec.md` §0의 측정. 데이터는 전부 지어낸 것이다.

- `server.ts` — 앱의 홈 도구에 `propose_task`를 더한 stdio MCP 서버. esbuild로 `server.mjs`에 묶어 쓴다(`@shared`는 `shared/`로).
- `data.mjs <폴더>` → `rich.json` · `bare.json`, 그 폴더에서 `hard.mjs` → `op-*.json`과 `runhard.mjs`.
- `run.mjs <폴더> <조건:과제:횟수,…>` — 진짜 claude를 네 개씩 동시에 돌린다. 로그인과 사용량이 든다. `run-confident.mjs`는 `confident` 표시를, `run-quiet.mjs`는 제안 뒤에 말을 덧붙이지 않는지를 잰 판이다.
- `results.jsonl` — 122번의 결과(조건 · 과제 · 시간 · 비용 · 제안 · 답).
- `run-app.mjs` · `server-app.ts` · `prompt.ts` — **구현한 뒤 다시 잰 판**(2026-12-30). 지시는 앱의 `assemblePrompt` + `buildRoster`가 만들고 도구는 앱의 `propose_task` 그대로다. 결과는 `results-app.jsonl`: 기본 데이터(`easy`)
  14/14, 암호 같은 repo 이름의 데이터(`op-recent`) 13/14이고 틀린 하나("검색이 느려")는 `confident: false`다. 두 판 모두 `confident: true`인데 틀린 것은 0건. 첫 제안까지 3.0~5.7초(`easy`), 28건 합계 $0.89.
