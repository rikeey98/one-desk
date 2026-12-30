// 지어낸 데이터. rich = 설명과 기록이 있다, bare = 이름뿐이다
import { writeFileSync } from 'node:fs'
const dir = process.argv[2], now = Date.now(), day = 864e5
const W = [['w1', '회사', '결제 서비스'], ['w2', '사이드', '여행 기록 서비스 tripnote'], ['w3', '개인', '블로그와 설정 파일']]
const R = [['r-api', 'w1', 'api', '결제·로그인·메일 발송 백엔드 (Kotlin)'], ['r-web', 'w1', 'web', '고객이 쓰는 결제 화면 (React)'], ['r-batch', 'w1', 'batch', '매일 밤 도는 정산 배치'], ['r-infra', 'w1', 'infra', '클라우드 자원 (Terraform)'],
  ['r-app', 'w2', 'tripnote-app', '모바일 앱 (Flutter)'], ['r-srv', 'w2', 'tripnote-server', '앱의 API 서버'], ['r-blog', 'w3', 'blog', '개인 블로그 (Astro)'], ['r-dot', 'w3', 'dotfiles', '셸과 편집기 설정']]
const I = [['i1', 'w1', 'r-api', '로그인 실패 횟수 제한', 'done'], ['i-receipt', 'w1', 'r-api', '영수증 메일이 일부 고객에게 발송되지 않음', 'open'], ['i3', 'w1', 'r-api', '세션을 Redis로 옮기기', 'doing'], ['i4', 'w1', 'r-web', '카드 등록 화면의 오류 문구 정리', 'done'], ['i5', 'w1', 'r-web', '주문 목록 페이지 나누기', 'open'],
  ['i6', 'w1', 'r-batch', '정산 합계가 1원 어긋남', 'done'], ['i7', 'w1', 'r-batch', '배치 재시도 횟수 늘리기', 'open'], ['i8', 'w1', 'r-infra', '스테이징 비용 줄이기', 'open'], ['i9', 'w2', 'r-app', '사진 여러 장 고르기', 'done'], ['i10', 'w2', 'r-srv', '여행 검색 API', 'done'], ['i11', 'w2', 'r-app', '오프라인에서 글쓰기', 'open'], ['i12', 'w3', 'r-blog', '태그 페이지', 'done']]
const make = (rich) => ({
  workspaces: W.map(([id, name, description]) => ({ id, name, description: rich ? description : null })),
  repos: R.map(([id, workspaceId, name, description], i) => ({ id, workspaceId, name, path: `D:\\work\\${name}`, description: rich ? description : null, sortOrder: i, agentEnv: 'host', setupCommand: null, worktreePaths: [], createdAt: now - 90 * day })),
  issues: rich ? I.map(([id, workspaceId, repo, title, status], i) => ({ id, workspaceId, repoIds: [repo], title, body: title, status, source: null, kind: null, priority: null, createdAt: now - (40 - i) * day, updatedAt: now - (20 - i) * day, startedAt: null, closedAt: status === 'done' ? now - 10 * day : null, triagedAt: now, seenAt: now })) : [],
  runs: rich ? I.map(([id, workspaceId, repo, title, status], i) => ({ id: 'c' + i, rootRunId: 'c' + i, workspaceId, title, userPrompt: title + ' 처리해줘', cwd: `D:\\work\\${R.find((r) => r[0] === repo)[2]}`, status: 'succeeded', needsAnswer: false, issue: { id, title }, closedAt: status === 'done' ? now : null, createdAt: now - (30 - i) * day, startedAt: now - (30 - i) * day, endedAt: now - (30 - i) * day + 6e5, resultText: '끝났습니다', parentRunId: null })) : []
})
writeFileSync(dir + '/rich.json', JSON.stringify(make(true))); writeFileSync(dir + '/bare.json', JSON.stringify(make(false)))
