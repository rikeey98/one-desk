import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const root = mkdtempSync(join(tmpdir(), 'od-merge-'))
const g = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() } }
let n = 0
function setup() {
  const base = join(root, 'c' + n++), repo = join(base, 'repo'), wt = join(base, 'wt'); mkdirSync(repo, { recursive: true })
  g(repo, 'init', '-b', 'main'); g(repo, 'config', 'user.name', 't'); g(repo, 'config', 'user.email', 't@t'); g(repo, 'config', 'core.autocrlf', 'false')
  writeFileSync(join(repo, 'a.txt'), Array.from({ length: 30 }, (_, i) => 'line' + i).join('\n') + '\n'); writeFileSync(join(repo, 'b.txt'), 'b\n'); writeFileSync(join(repo, 'c.txt'), 'c\n')
  g(repo, 'add', '-A'); g(repo, 'commit', '-m', 'init'); g(repo, 'worktree', 'add', '-b', 'one-desk/x', wt, 'HEAD')
  return { repo, wt }
}
const edit = (d, f, from, to) => writeFileSync(join(d, f), readFileSync(join(d, f), 'utf8').replace(from, to))
function work(wt) { edit(wt, 'a.txt', 'line3\n', 'AGENT3\n'); writeFileSync(join(wt, '새 파일.txt'), 'new\n'); g(wt, 'add', '-A'); g(wt, 'commit', '-m', 'one'); edit(wt, 'b.txt', 'b', 'BB'); g(wt, 'commit', '-am', 'two') }
function land(repo) {
  const t = g(repo, 'merge-tree', '--write-tree', '--name-only', '-z', 'HEAD', 'one-desk/x')
  if (t.code !== 0) return { step: 'merge-tree', code: t.code, out: JSON.stringify(t.out.slice(0, 200)), err: t.err }
  const tree = t.out.split('\0')[0].trim()
  const c = g(repo, 'commit-tree', tree, '-p', 'HEAD', '-m', '이슈 제목 (one-desk 1a2b3c4d)')
  if (c.code !== 0) return { step: 'commit-tree', ...c }
  const m = g(repo, 'merge', '--ff-only', c.out)
  return { step: 'ff', code: m.code, err: m.err.slice(0, 260) }
}
const show = (name, x) => console.log('\n## ' + name + '\n', JSON.stringify(x))
const state = (repo) => ({ status: g(repo, '-c', 'core.quotepath=false', 'status', '--porcelain').out, log: g(repo, 'log', '--oneline', '--format=%s').out.split('\n'), mergeHead: existsSync(join(repo, '.git/MERGE_HEAD')) })
{ const { repo, wt } = setup(); work(wt); show('깨끗한 repo', land(repo)); show(' 상태', state(repo)); show(' branch -d', g(repo, 'branch', '-d', 'one-desk/x')); show(' worktree 치운 뒤 -d', (g(repo, 'worktree', 'remove', '--force', wt), g(repo, 'branch', '-d', 'one-desk/x'))); show(' -D', g(repo, 'branch', '-D', 'one-desk/x')) }
{ const { repo, wt } = setup(); work(wt); edit(repo, 'c.txt', 'c', 'mine'); show('안 겹치는 커밋 안 한 변경', land(repo)); show(' 상태', state(repo)) }
{ const { repo, wt } = setup(); work(wt); edit(repo, 'c.txt', 'c', 'mine'); g(repo, 'add', 'c.txt'); show('안 겹치는 staged 변경', land(repo)); show(' 상태', state(repo)) }
{ const { repo, wt } = setup(); work(wt); edit(repo, 'a.txt', 'line20', 'mine20'); show('겹치는 파일의 커밋 안 한 변경', land(repo)); show(' 상태', state(repo)) }
{ const { repo, wt } = setup(); work(wt); writeFileSync(join(repo, '새 파일.txt'), 'mine\n'); show('추적 안 된 같은 이름', land(repo)); show(' 상태', state(repo)); show(' 내용', readFileSync(join(repo, '새 파일.txt'), 'utf8')) }
{ const { repo, wt } = setup(); work(wt); edit(repo, 'a.txt', 'line25', 'main25'); g(repo, 'commit', '-am', 'main 전진'); show('main이 앞으로 갔고 안 부딪힘', land(repo)); show(' 상태', state(repo)) }
{ const { repo, wt } = setup(); work(wt); edit(repo, 'a.txt', 'line3\n', 'MAIN3\n'); g(repo, 'commit', '-am', 'main 충돌'); show('충돌', land(repo)); show(' 상태', state(repo)) }
{ const { repo, wt } = setup(); work(wt); edit(repo, 'c.txt', 'c', 'x'); g(repo, 'add', 'c.txt'); show('대조: merge --squash + staged', g(repo, 'merge', '--squash', 'one-desk/x')); show(' staged에 섞인 것', g(repo, '-c', 'core.quotepath=false', 'diff', '--cached', '--name-only').out) }
{ const { repo, wt } = setup(); work(wt); edit(repo, 'a.txt', 'line3\n', 'MAIN3\n'); g(repo, 'commit', '-am', 'm'); show('대조: 그냥 merge 충돌', g(repo, 'merge', 'one-desk/x').code); show(' 상태', state(repo)) }
{ const { repo, wt } = setup(); work(wt); g(repo, 'checkout', '--detach'); show('detached symbolic-ref', g(repo, 'symbolic-ref', '-q', '--short', 'HEAD')) }
{ const { repo, wt } = setup(); work(wt); writeFileSync(join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\necho HOOK >&2\nexit 1\n'); show('pre-commit이 막는 repo', land(repo)) }
{ const { repo, wt } = setup(); edit(wt, 'a.txt', 'line3\n', 'X\n'); writeFileSync(join(wt, '한글 "따옴표.txt'.replace('"', '')), 'n\n'); g(wt, 'mv', 'b.txt', 'renamed.txt'); writeFileSync(join(wt, 'bin.dat'), Buffer.from([0, 1, 2, 0])); g(wt, 'add', '-N', '.')
  g(wt, 'config', 'diff.external', 'echo EXT'); show('diff -z numstat -M', g(wt, 'diff', '--no-ext-diff', '--no-textconv', '--numstat', '-z', '-M', 'main').out); show('name-status -z', g(wt, 'diff', '--no-ext-diff', '--name-status', '-z', '-M', 'main').out); show('ext-diff를 안 끄면', g(wt, 'diff', 'main', '--', 'a.txt').out.slice(0, 80)); show('한 파일', g(wt, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '-U3', 'main', '--', 'a.txt').out.slice(0, 160)) }
console.log(g(root, '--version').out); rmSync(root, { recursive: true, force: true, maxRetries: 5 })
