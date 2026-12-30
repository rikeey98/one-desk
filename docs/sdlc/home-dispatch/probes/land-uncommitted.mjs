import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, copyFileSync, rmSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
const root = mkdtempSync(join(tmpdir(), 'od-merge2-'))
const g = (cwd, a, env) => { const t = Date.now(); const r = spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 1e8 }); return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim(), ms: Date.now() - t } }
const show = (n, x) => console.log('\n## ' + n + '\n', JSON.stringify(x)?.slice(0, 500))
// 커밋 안 한 것까지 담은 임시 커밋 — 진짜 색인은 그대로여야 한다
function snapshot(wt) {
  const idx = resolve(wt, g(wt, ['rev-parse', '--git-path', 'index']).out), tmp = join(root, 'idx' + Math.random()); copyFileSync(idx, tmp)
  const e = { GIT_INDEX_FILE: tmp }, add = g(wt, ['add', '-A'], e), tree = g(wt, ['write-tree'], e).out
  const c = g(wt, ['commit-tree', tree, '-p', 'HEAD', '-m', 'snap']); rmSync(tmp, { force: true }); return { commit: c.out, code: c.code, addCode: add.code }
}
function mk(name) {
  const repo = join(root, name, 'repo'), wt = join(root, name, 'wt'); mkdirSync(repo, { recursive: true })
  for (const a of [['init', '-b', 'main'], ['config', 'user.name', 't'], ['config', 'user.email', 't@t'], ['config', 'core.autocrlf', 'false']]) g(repo, a)
  writeFileSync(join(repo, 'a.txt'), Array.from({ length: 30 }, (_, i) => 'line' + i).join('\n') + '\n'); writeFileSync(join(repo, '.gitignore'), '.env\n'); g(repo, ['add', '-A']); g(repo, ['commit', '-m', 'init']); g(repo, ['worktree', 'add', '-b', 'one-desk/x', wt, 'HEAD']); return { repo, wt }
}
const edit = (d, a, b) => writeFileSync(join(d, 'a.txt'), readFileSync(join(d, 'a.txt'), 'utf8').replace(a, b))
{ const { repo, wt } = mk('snap'); edit(wt, 'line3\n', 'A3\n'); writeFileSync(join(wt, 'new.txt'), 'n\n'); writeFileSync(join(wt, '.env'), 'SECRET'); const before = g(wt, ['status', '--porcelain']).out
  const s = snapshot(wt); show('임시 커밋', s); show(' worktree 상태 그대로', before === g(wt, ['status', '--porcelain']).out); show(' 브랜치 끝 그대로', g(wt, ['log', '--format=%s']).out)
  show(' 담긴 파일(.env 없어야)', g(wt, ['ls-tree', '--name-only', s.commit]).out); show(' merge-tree', g(repo, ['merge-tree', '--write-tree', '--name-only', '-z', 'HEAD', s.commit]).code)
  edit(repo, 'line3\n', 'M3\n'); g(repo, ['commit', '-am', 'm']); show(' main이 같은 줄을 고친 뒤', g(repo, ['merge-tree', '--write-tree', '--name-only', '-z', 'HEAD', s.commit])) }
{ const { repo, wt } = mk('again'); edit(wt, 'line3\n', 'A3\n'); g(wt, ['commit', '-am', 'w'])
  const land = () => { const t = g(repo, ['merge-tree', '--write-tree', '--name-only', '-z', 'HEAD', 'one-desk/x']); const tree = t.out.split('\0')[0]; const head = g(repo, ['rev-parse', 'HEAD^{tree}']).out; if (tree === head) return '바뀔 것 없음'; const c = g(repo, ['commit-tree', tree, '-p', 'HEAD', '-m', 'x']).out; return g(repo, ['merge', '--ff-only', c]).code }
  show('한 번 합침', land()); show('다시 합침(치우기 실패 뒤 재시도)', land()); show(' 커밋 수', g(repo, ['rev-list', '--count', 'HEAD']).out)
  g(repo, ['config', 'merge.ff', 'false']); edit(wt, 'line9\n', 'A9\n'); g(wt, ['commit', '-am', 'w2']); show('merge.ff=false여도 --ff-only', land()) }
{ const { repo } = mk('usage'); show('모르는 git 옵션의 종료 코드', g(repo, ['merge-tree', '--no-such-option', 'a', 'b']).code) }
{ const { repo, wt } = mk('post'); writeFileSync(join(repo, '.git/hooks/post-merge'), '#!/bin/sh\necho ran > post.log\n'); edit(wt, 'line3\n', 'A\n'); g(wt, ['commit', '-am', 'w']); const c = g(repo, ['commit-tree', g(repo, ['merge-tree', '--write-tree', 'HEAD', 'one-desk/x']).out, '-p', 'HEAD', '-m', 'x']).out; g(repo, ['merge', '--ff-only', c]); show('post-merge 훅이 도는가', existsSync(join(repo, 'post.log'))) }
{ const src = process.cwd(), repo = join(root, 'big'), wt = join(root, 'bigwt'); g(root, ['clone', '-q', src, repo]); g(repo, ['worktree', 'add', '-q', '-b', 'one-desk/x', wt, 'HEAD~5']); writeFileSync(join(wt, 'zz.txt'), 'x\n')
  let t = Date.now(); const s = snapshot(wt); const a = Date.now() - t; const m = g(repo, ['merge-tree', '--write-tree', '--name-only', '-z', 'HEAD', s.commit]); show('이 저장소 크기에서 ms (임시 커밋 / merge-tree)', [a, m.ms, m.code]) }
rmSync(root, { recursive: true, force: true, maxRetries: 5 })
