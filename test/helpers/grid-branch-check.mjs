#!/usr/bin/env node
// test/helpers/grid-branch-check.mjs — does the grid's branch name stay git's, without asking git each time?
//
//     node grid-branch-check.mjs <fleet-grid.mjs> <scratch dir>
//
// Lifts gitBranch() out of the grid and, after each thing that can move a HEAD, compares it with what
// `git rev-parse --abbrev-ref HEAD` says. Prints `ok` or the first cases that were wrong, then how
// often git was run for a folder where nothing had changed. The clock is the check's own, so the
// answers that are only kept for a time are asked about after it without waiting for it.
import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';

const [grid, W] = process.argv.slice(2);
const src = fs.readFileSync(grid, 'utf8');
const from = src.indexOf('const branchCache = new Map()'), to = src.indexOf('function encCwd(');
if (from < 0 || to < from) { console.log('no gitBranch() cache to lift'); process.exit(0); }
let asked = 0, clock = 0;
const gitBranch = new Function('fs', 'path', 'execFileSync', 'Date', `${src.slice(from, to)}; return gitBranch;`)(
  fs, path, (...a) => { asked++; return cp.execFileSync(...a); }, { now: () => Date.now() + clock });

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.com', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.com' };
const git = (d, ...a) => cp.execFileSync('git', ['-C', d, ...a], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const wrong = []; let idle = 0;
const look = (what, d) => {
  let want = ''; try { want = git(d, 'rev-parse', '--abbrev-ref', 'HEAD'); } catch {}
  const got = gitBranch(d), n = asked;
  gitBranch(d); idle += asked - n;
  if (got !== want) wrong.push(`${what}: "${got}", git says "${want}"`);
};
const commit = (d) => git(d, 'commit', '-q', '--allow-empty', '-m', 'one');

for (const format of ['files', 'reftable']) {
  const r = path.join(W, format), wt = `${r}-wt`, deep = path.join(r, 'sub', 'deep'), say = (s) => `${format}, ${s}`;
  // reftable needs git 2.45; Ubuntu 24.04's is 2.43
  try { git(W, 'init', '-q', '-b', 'main', ...(format === 'files' ? [] : ['--ref-format=reftable']), r); } catch { continue; }
  look(say('no commit yet'), r);
  commit(r); clock += 3100; look(say('its first commit'), r);
  git(r, 'checkout', '-q', '-b', 'feat/a'); look(say('a checkout'), r);
  fs.mkdirSync(deep, { recursive: true }); look(say('a folder inside'), deep);
  git(r, 'checkout', '-q', 'main'); look(say('a folder inside, after a checkout'), deep);
  git(r, 'worktree', 'add', '-q', '-b', 'feat/b', wt); look(say('a linked worktree'), wt);
  git(wt, 'checkout', '-q', '-b', 'feat/c'); look(say('a linked worktree, after a checkout'), wt);
  git(r, 'checkout', '-q', '--detach'); look(say('detached'), r);
  git(r, 'checkout', '-q', 'main'); look(say('back on a branch'), r);
  git(r, 'branch', '-q', '-m', 'main', 'trunk'); look(say('renamed'), r);
  fs.symlinkSync(path.join(r, 'sub'), `${r}-link`); look(say('through a symlink'), `${r}-link`);
  git(r, 'checkout', '-q', '-b', 'feat/d'); look(say('through a symlink, after a checkout'), `${r}-link`);
  git(r, 'checkout', '-q', 'trunk');
  git(r, 'tag', 'trunk'); clock += 121000; look(say('a tag of the same name, two minutes on'), r);
}
const plain = path.join(W, 'plain'); fs.mkdirSync(plain); look('no repository', plain);
git(plain, 'init', '-q', '-b', 'dev'); commit(plain); look('a repository made there', plain);
const box = path.join(W, 'box'); fs.mkdirSync(box);
const bare = path.join(W, 'bare.git'); git(W, 'clone', '-q', '--bare', 'files', bare); git(W, 'clone', '-q', '--bare', 'files', path.join(box, '.bare'));
fs.writeFileSync(path.join(box, '.git'), 'gitdir: ./.bare\n');
look('a bare repository', bare); look('a .git file with a relative path', box);
for (const d of [bare, path.join(box, '.bare')]) git(d, 'symbolic-ref', 'HEAD', 'refs/heads/feat/a');
look('a bare repository, HEAD moved', bare); look('a .git file with a relative path, HEAD moved', box);
look('a folder that is gone', path.join(W, 'gone'));
console.log(wrong.length ? wrong.slice(0, 3).join(' | ') : 'ok');
console.log(`asked again with nothing changed: ${idle}`);
