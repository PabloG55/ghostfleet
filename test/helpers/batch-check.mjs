// test/helpers/batch-check.mjs — bin/fleet-batch, run for real against a GitHub on disk
// (test/helpers/batch-gh.mjs says how that one answers). Rows: name<US>want<US>got.
//
//     node test/helpers/batch-check.mjs [<root>] [<scenario> …]     no scenario: all of them
//
// Each scenario is a world of its own: a bare origin, a checkout, a fleet dir, a HOME, and pull
// requests that are real branches. What is asserted is what is left on the "remote" and what `gh`
// was really called with, not only what the command says of itself.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] || new URL('../..', import.meta.url).pathname);
const picked = process.argv.slice(3);
const flat = (s) => String(s).replace(/\n/g, '⏎');
const row = (name, want, got) => console.log(`${name}\x1f${flat(want)}\x1f${flat(got)}`);
const says = (name, text, ...parts) => row(name, 'yes', parts.every(p => text.includes(p)) ? 'yes' : `no: ${text.trim()}`);
const silent = (name, text, ...parts) => row(name, 'yes', parts.some(p => text.includes(p)) ? `no: ${text.trim()}` : 'yes');

for (const k of Object.keys(process.env)) if (/^(CLAUDE|GHOSTFLEET_|XDG_|TMUX|FLEET_)/.test(k)) delete process.env[k];
const REPO = 'acme/acme-api';
// Short, and in /tmp by name: a tmux socket lives under it, and macOS allows a socket path 104 bytes.
const dir = fs.realpathSync(fs.mkdtempSync('/tmp/gfbatch.'));
reapTmux(dir);
const write = (f, s, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); if (mode) fs.chmodSync(f, mode); };
const exec = (cmd, args, o = {}) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 120_000, input: '', ...o }); return { rc: r.status, sig: r.signal, out: r.stdout || '', all: (r.stdout || '') + (r.stderr || '') }; };
write(`${dir}/bin/gh`, `#!/bin/sh\nexec "${process.execPath}" "${root}/test/helpers/batch-gh.mjs" "$@"\n`, 0o755);
Object.assign(process.env, { GIT_CONFIG_GLOBAL: `${dir}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1' });
write(`${dir}/gitconfig`, '[user]\n name = t\n email = t@t\n[init]\n defaultBranch = staging\n[advice]\n detachedHead = false\n');

let count = 0;
// prs: { 11: { 'file': 'text', … } }, each cut from the first commit of staging.
function world(prs, extra = {}) {
  const w = `${dir}/w${++count}`, bare = `${w}/hub.git`, repo = `${w}/acme-api`, F = `${w}/gh.json`, fleet = `${w}/home/.claude/fleet`, tmp = `${w}/tmp`;
  for (const d of [fleet, tmp]) fs.mkdirSync(d, { recursive: true });
  const git = (d, ...a) => { const r = exec('git', ['-C', d, ...a]); if (r.rc !== 0) throw new Error(`git ${a.join(' ')}: ${r.all}`); return r.out.trim(); };
  git(dir, 'init', '-q', '--bare', bare); git(dir, 'init', '-q', repo);
  write(`${repo}/shared.txt`, 'one\n');
  for (const f of extra.base || []) write(`${repo}/${f}`, 'x\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'first');
  // The address is GitHub's, as in a real checkout; git is told where it really is.
  git(repo, 'config', `url.${bare}.insteadOf`, `https://github.com/${REPO}.git`);
  git(repo, 'remote', 'add', 'origin', `https://github.com/${REPO}.git`);
  git(repo, 'push', '-q', '-u', 'origin', 'staging');
  const W = { repo: REPO, bare, next: 100, phase: 'half', required: ['test'], rules: null, baseRuns: true, runs: {}, prs: {}, kill: '', ...extra.gh };
  for (const [n, files] of Object.entries(prs)) {
    git(repo, 'checkout', '-q', '-b', `feat/${n}`, 'staging');
    for (const [f, s] of Object.entries(files)) write(`${repo}/${f}`, s);
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', `work of ${n}`);
    git(repo, 'push', '-q', 'origin', `feat/${n}`, `feat/${n}:refs/pull/${n}/head`);
    W.prs[n] = { number: Number(n), title: `Change ${n}`, body: `Why ${n}.\n\nSecond paragraph.\n`, base: 'staging', head: `feat/${n}`, last: git(repo, 'rev-parse', 'HEAD'), state: 'OPEN', ...extra.pr?.[n] };
    git(repo, 'checkout', '-q', 'staging');
  }
  fs.writeFileSync(F, JSON.stringify(W));
  const env = { ...process.env, HOME: `${w}/home`, TMPDIR: tmp, PATH: `${dir}/bin:${process.env.PATH}`, BATCH_GH: F, CLAUDE_FLEET_BATCH_PAUSE_MS: '0',
    FLEET_HOLDS_FILE: `${w}/holds.json`, CLAUDE_FLEET_DIR: fleet, CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'master', CLAUDECODE: '1' };
  const me = {
    w, bare, repo, fleet, tmp, env, git: (...a) => git(repo, ...a), hub: (...a) => git(bare, ...a),
    run: (args, o = {}) => exec('bash', [`${root}/bin/fleet-batch`, ...args.map(String)], { cwd: o.cwd || repo, env: { ...env, ...o.env } }),
    gh: () => JSON.parse(fs.readFileSync(F, 'utf8')),
    set: (fn) => { const x = JSON.parse(fs.readFileSync(F, 'utf8')); fn(x); fs.writeFileSync(F, JSON.stringify(x)); },
    // What gh was called with: `pr merge` -> [{ args, body }].
    calls: (a, b) => { try { return fs.readFileSync(`${F}.log`, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(c => c.args[0] === a && c.args[1] === b); } catch { return []; } },
    merged: () => me.calls('pr', 'merge').map(c => c.args[2]).join(' '),
    // The PRs in staging, from its own history.
    landed: () => git(bare, 'log', '--reverse', '--format=%s', 'staging').split('\n').map(s => (/\(#(\d+)\)$/.exec(s) || [])[1]).filter(Boolean).join(' '),
    branches: () => git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/batch').split('\n').filter(Boolean).join(' '),
    drafts: () => Object.values(me.gh().prs).filter(p => p.head.startsWith('batch/')),
    tree: (ref) => git(bare, 'rev-parse', `${ref}^{tree}`),
    push: (branch, file) => { git(repo, 'checkout', '-q', '-B', 'other', `origin/${branch}`); write(`${repo}/${file}`, 'x\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', `more on ${branch}`); git(repo, 'push', '-q', 'origin', `other:${branch}`); git(repo, 'checkout', '-q', 'staging'); git(repo, 'branch', '-qD', 'other'); },
    phase: (p) => me.set(x => { x.phase = p; }),
    // `--go`, then every step until nothing is left to wait for. -> { id, out }
    go: (...nums) => { const r = me.run([...nums, '--go']); return { ...r, id: (/Batch (\d{8}-[a-z0-9]{4}):/.exec(r.all) || [])[1] || '' }; },
    state: (id) => JSON.parse(fs.readFileSync(`${fleet}/batches/${id}.json`, 'utf8')),
    steps: (id, n = 8) => { let r; for (let i = 0; i < n; i++) { r = me.run(['step', id]); if (r.rc !== 0 || !/still running/.test(r.all)) break; } return r; },
  };
  return me;
}
const spotless = (m) => [m.git('worktree', 'list').split('\n').length, fs.readdirSync(m.tmp).filter(f => f.startsWith('fleet-batch')).length, m.git('status', '--porcelain'), m.git('rev-parse', '--abbrev-ref', 'HEAD')].join('|');
const SPOTLESS = '1|0||staging';
const nothing = (m) => `${m.landed() || 'none'} / ${m.merged() || 'none'}`;
const NOTHING = 'none / none';

const scenarios = {
  // ── the dry run ───────────────────────────────────────────────────────────
  plan() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' }, 14: { d: '1' }, 15: { e: '1' }, 16: { 'shared.txt': 'sixteen\n' }, 17: { a: 'seventeen' }, 18: { f: '1' } },
      { pr: { 13: { draft: true }, 14: { state: 'CLOSED' }, 15: { base: 'main' }, 18: { status: 'BLOCKED', title: 'Change \x1b[31m18' } } });
    m.hub('update-ref', 'refs/heads/main', 'staging');
    m.push('staging', 'later'); m.git('fetch', '-q', 'origin');
    m.set(x => { x.prs[16].base = 'staging'; });
    // 16 conflicts with staging itself, 17 only with 11.
    m.git('checkout', '-q', '-B', 'tmp', 'origin/staging'); write(`${m.repo}/shared.txt`, 'two\n'); m.git('commit', '-qam', 'shared'); m.git('push', '-q', 'origin', 'tmp:staging'); m.git('checkout', '-q', 'staging'); m.git('branch', '-qD', 'tmp');
    // The checkout last fetched a while ago, and a dry run is no reason for its origin/staging to move.
    m.git('update-ref', 'refs/remotes/origin/staging', 'staging');
    const refs = m.git('for-each-ref');
    const r = m.run([11, '#12', 13, 14, 15, 16, 17, 18, 99, 11]);
    row('dry run: it ends well', '0', r.rc);
    says('...a PR that qualifies', r.all, '✓ #11 Change 11', '✓ #12 Change 12');
    says('...a draft does not', r.all, '✗ #13', 'is a draft');
    says('...nor a closed one', r.all, '✗ #14', 'is closed');
    says('...nor one for another base than the first', r.all, '✗ #15', 'targets main, and the batch goes to staging');
    says('...nor one that conflicts with its base', r.all, '✗ #16', 'conflicts with staging');
    says('...nor one GitHub does not have', r.all, '✗ #99', 'could not be read');
    says('...one that conflicts with an earlier one is left out, named, with the file', r.all, 'left out: #17 conflicts with #11 in a');
    says('...and the rest merge together', r.all, 'together: #11 #12 #18 merge cleanly on staging', 'fleet-batch 11 12 18 --go');
    row('...the gate being off is said once', '1', r.all.split('review gate: off').length - 1);
    says('...what GitHub would refuse today is said', r.all, 'GitHub would refuse #18 (BLOCKED) today');
    row("...and a title's escape sequence does not reach the terminal", 'no', r.all.includes('\x1b') ? 'yes' : 'no');
    row('dry run: nothing is pushed, opened or written', '|0|no', `${m.branches()}|${m.calls('pr', 'create').length}|${fs.existsSync(`${m.fleet}/batches`) ? 'yes' : 'no'}`);
    row('...and the checkout, its refs and the temp dir are as they were', `${SPOTLESS}|same`, `${spotless(m)}|${m.git('for-each-ref') === refs ? 'same' : 'moved'}`);
    const one = m.run([11, 13, '--go']);
    row('--go with one PR left refuses: it has a CI run of its own', '1||yes', `${one.rc}|${m.branches()}|${one.all.includes('only #11 is left') ? 'yes' : one.all}`);
    row('a word that is no PR number is a usage error', '2', m.run(['11', 'x']).rc);
  },

  // ── green ─────────────────────────────────────────────────────────────────
  green() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' } });
    const heads = Object.fromEntries([11, 12, 13].map(n => [n, m.gh().prs[n].last]));
    const g = m.go(11, 12, 13);
    row('--go starts it and returns', '0|1', `${g.rc}|${m.drafts().length}`);
    const d = m.drafts()[0] || { body: '', head: '', title: '' };
    row('...the PR for the CI is a draft, on batch/<id>, into the same base', `true|batch/${g.id}|staging`, `${d.draft}|${d.head}|${d.base}`);
    row('...its body lists each PR with its head', 'yes', [11, 12, 13].every(n => d.body.includes(`- #${n} at ${heads[n]}`)) ? 'yes' : d.body);
    says('...and says it is a throwaway that is never merged', d.body, 'throwaway', 'never merged');
    row('...it holds the base and every head', 'yes', [m.hub('rev-parse', 'staging'), ...Object.values(heads)].every(h => exec('git', ['-C', m.bare, 'merge-base', '--is-ancestor', h, d.head]).rc === 0) ? 'yes' : 'no');
    row("...and the checkout was not touched", SPOTLESS, spotless(m));
    m.phase('queued');
    says('step: no check yet is not green', m.run(['step', g.id]).all, 'no check has started');
    m.phase('half');
    const h = m.run(['step', g.id]);
    says('step: every check so far green, and the required one not there yet, is still running', h.all, 'still running', 'waiting for test, which has not started');
    row('...and merges nothing', NOTHING, nothing(m));
    says('status reads the checks once and says the same', m.run(['status', g.id]).all, 'still running', 'waiting for test');
    says('...and finds the batch with no id given', m.run(['status']).all, g.id, 'still running');
    const tested = m.tree(d.head);
    m.phase('done');
    says('status, when they are done: the next move is there', m.run(['status', g.id]).all, 'green', `fleet-batch step ${g.id}`);
    row('...and status itself merges nothing', NOTHING, nothing(m));
    const s = m.run(['step', g.id]);
    row('step, green: every PR is merged, in order', '0|11 12 13', `${s.rc}|${m.landed()}`);
    const c = m.calls('pr', 'merge');
    row('...each squashed, at the head that was tested', 'yes', c.length === 3 && c.every((x, i) => x.args.includes('--squash') && x.args[x.args.indexOf('--match-head-commit') + 1] === heads[11 + i]) ? 'yes' : JSON.stringify(c));
    row("...with the PR's own title and body as the message", 'Change 12 (#12)⏎⏎Why 12.⏎⏎Second paragraph.', flat(m.hub('log', '-1', '--format=%B', m.gh().prs[12].merged)));
    row('...and never --admin by itself', '0', c.filter(x => x.args.includes('--admin')).length);
    says('...the base is compared with what was tested', s.all, 'is exactly the tree that was tested');
    row('...and it is that tree', tested, m.tree('staging'));
    row('...the draft PR is closed, not merged, and its branch is gone', 'CLOSED|', `${m.drafts()[0].state}|${m.branches()}`);
    const again = m.run(['step', g.id]);
    row('step again: done is done, and nothing is merged twice', '0|11 12 13|11 12 13', `${again.rc}|${m.merged()}|${m.landed()}`);
    row('...and the checkout is as it was', SPOTLESS, spotless(m));
  },
  anyCheck() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } }, { gh: { required: [] } });
    const g = m.go(11, 12);
    const h = m.run(['step', g.id]);
    says('nothing required: green so far, with a workflow still going, is still running', h.all, 'still running, waiting for ci');
    row('...and merges nothing', NOTHING, nothing(m));
    m.phase('done'); m.run(['step', g.id]);
    row('...and all of them passed is green', '11 12', m.landed());
  },
  ruleset() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } }, { gh: { required: [], phase: 'done', rules: [{ type: 'deletion' }, { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'never-reported' }] } }] } });
    const g = m.go(11, 12);
    says('a check a ruleset requires is waited for too, and one that never comes is said', m.run(['step', g.id]).all, 'the required never-reported never reported');
    row('...and nothing is merged', NOTHING, nothing(m));
  },

  // ── something changed under it ────────────────────────────────────────────
  headMoved() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } });
    const g = m.go(11, 12);
    m.git('fetch', '-q', 'origin'); m.push('feat/12', 'more');
    m.phase('done');
    const s = m.run(['step', g.id]);
    row('a head that moved during the run: refused', '1', s.rc);
    says('...naming the PR', s.all, '#12 moved from');
    row('...and the whole batch with it: nothing merged', NOTHING, nothing(m));
    row('...the draft PR closed and the branch gone', 'CLOSED|', `${m.drafts()[0].state}|${m.branches()}`);
    m.run(['step', g.id]);
    row('...and it stays refused', NOTHING, nothing(m));
  },
  baseMoved() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } });
    const g = m.go(11, 12), first = m.hub('rev-parse', `batch/${g.id}`);
    m.push('staging', 'later');
    m.phase('done');
    m.set(x => { x.runs[first] = { id: 9000, attempt: 1 }; });
    const s = m.run(['step', g.id]);
    says('a base that moved: said, and tested again on the new tip', s.all, 'staging moved to', 'Testing again on the new tip');
    row('...the new run holds the new tip', 'yes', first !== m.state(g.id).runs[''].sha && exec('git', ['-C', m.bare, 'merge-base', '--is-ancestor', m.hub('log', '--format=%H', '--grep=more on staging', '-1', 'staging'), m.state(g.id).runs[''].sha]).rc === 0 ? 'yes' : 'no');
    row('...on the same draft PR', '1', m.drafts().length);
    m.run(['step', g.id]);
    row('...and when that is green they are merged', '11 12', m.landed());
  },
  baseMovedConflict() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } });
    const g = m.go(11, 12);
    m.push('staging', 'b');
    m.phase('done');
    says('a PR that conflicts with the moved base is left out then, and named', m.run(['step', g.id]).all, '#12 is left out now: it conflicts with staging in b');
    m.steps(g.id);
    row('...and the rest is tested without it, and merged', '11', m.landed());
  },
  baseMovedHalfway() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { 'right.txt': '1' } }, { gh: { stranger: 11 } });
    const g = m.go(11, 12, 13);
    m.phase('done');
    m.set(x => { x.phase = 'done'; });
    // One step merges #11, sees somebody else's commit behind it, tests the rest again, and goes on.
    const s = m.run(['step', g.id]);
    says('a base that moved between two merges: the rest is tested again', s.all, 'Merged before it moved: #11', '#12 #13 were not tested on that');
    m.steps(g.id);
    row('...and then merged, each once', '11 12 13|11 12 13', `${m.landed()}|${m.merged()}`);
  },
  lastTree() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } }, { gh: { stranger: 12, phase: 'done' } });
    const s = m.run(['step', m.go(11, 12).id]);
    says('a base that is not the tested tree at the end is said', s.all, 'is NOT the tree that was tested', 'stranger-', 'own last merge');
  },

  // ── red ───────────────────────────────────────────────────────────────────
  red() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { 'bad-13': '1' }, 14: { d: '1' } }, { gh: { phase: 'done' } });
    const before = m.hub('rev-parse', 'staging');
    const g = m.go(11, 12, 13, 14);
    const one = m.run(['step', g.id]);
    says('red: the failed jobs are re-run first, and that is said', one.all, 'test failed. Its failed jobs are being re-run once');
    row('...only the failed ones, once', '1|yes', `${m.calls('run', 'rerun').length}|${m.calls('run', 'rerun').every(c => c.args.includes('--failed')) ? 'yes' : 'no'}`);
    row('...before any split', '1', m.drafts().length);
    const end = m.steps(g.id);
    says('red: the PR that breaks it is named', end.all, '#13 is red with nothing else in the batch: test');
    silent('...and no other is', end.all, '#11 is red', '#12 is red', '#14 is red', 'clash');
    row('...and nothing is merged', `${NOTHING}|same`, `${nothing(m)}|${m.hub('rev-parse', 'staging') === before ? 'same' : 'moved'}`);
    row('...every throwaway is closed and deleted', '0|', `${m.drafts().filter(d => d.state === 'OPEN').length}|${m.branches()}`);
    row('...and the checkout is as it was', SPOTLESS, spotless(m));
    says('...the halves that came out green are listed with their own step', end.all, '#11 #12 came out green together', `fleet-batch step ${g.id}-a`);
    m.run(['step', g.id]);
    row('step on the batch never merges a green half', NOTHING, nothing(m));
    const half = m.run(['step', `${g.id}-a`]);
    row('step on the half does, by the same path', '0|11 12|yes', `${half.rc}|${m.landed()}|${half.all.includes('exactly the tree that was tested') ? 'yes' : half.all}`);
    const other = m.run(['step', `${g.id}-b-b`]);
    says('...which moves the base, so the other green part is tested again first', other.all, 'Testing again on the new tip');
    row('...and is not merged on the old result', '11 12', m.landed());
  },
  redHalfMoved() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { 'bad-13': '1' } }, { gh: { phase: 'done' } });
    const g = m.go(11, 12, 13);
    m.steps(g.id);
    m.git('fetch', '-q', 'origin'); m.push('feat/12', 'more');
    const was = m.hub('rev-parse', 'feat/12~1');
    says('a green half whose PR moved since is refused too', m.run(['step', `${g.id}-a`]).all, '#12 moved from');
    row('...and nothing is merged', NOTHING, nothing(m));
    m.hub('update-ref', 'refs/heads/feat/12', was);
    const s = m.run(['step', `${g.id}-a`]);
    row('...nor when its head is put back, and the exit code says so', `1|${NOTHING}|yes`, `${s.rc}|${nothing(m)}|${s.all.includes('#12 moved from') ? 'yes' : s.all}`);
  },
  clash() {
    const m = world({ 11: { 'left.txt': '1' }, 12: { 'right.txt': '1' } }, { gh: { phase: 'done' } });
    const g = m.go(11, 12), end = m.steps(g.id);
    says('two PRs that only fail together: the pair is named', end.all, '#11 and #12 clash: each is green alone, and together they fail test');
    silent('...and neither is called red', end.all, 'is red with nothing else');
    row('...and nothing is merged', NOTHING, nothing(m));
  },
  clashHalves() {
    const m = world({ 11: { 'left.txt': '1' }, 12: { b: '1' }, 13: { c: '1' }, 14: { 'right.txt': '1' } }, { gh: { phase: 'done' } });
    const end = m.steps(m.go(11, 12, 13, 14).id);
    says('a clash across bigger halves: the halves are named', end.all, '#11 #12 are green together and #13 #14 are green together');
    says('...and no more than that is claimed', end.all, 'which, this did not find out');
    silent('...and no pair is named', end.all, 'each is green alone');
  },
  clashOnNewBase() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } }, { base: ['broken.txt'], gh: { phase: 'done', baseRuns: false } });
    const g = m.go(11, 12);
    m.run(['step', g.id]);
    // The base was the broken one, and is mended before the halves are cut from it.
    m.git('fetch', '-q', 'origin'); m.git('checkout', '-q', '-B', 'tmp', 'origin/staging'); m.git('rm', '-q', 'broken.txt'); m.git('commit', '-qm', 'mend'); m.git('push', '-q', 'origin', 'tmp:staging'); m.git('checkout', '-q', 'staging'); m.git('branch', '-qD', 'tmp');
    const s = m.run(['step', g.id]);
    says('both halves green on a newer base than the red run is not called a clash', s.all, 'proves no clash');
    silent('...and the two are not named as one', s.all, 'and #12 clash');
    m.steps(g.id);
    row('...the whole is tested again there, and merged', '11 12', m.landed());
  },
  flaky() {
    const m = world({ 11: { 'flaky.txt': '1' }, 12: { b: '1' } }, { gh: { phase: 'done' } });
    const end = m.steps(m.go(11, 12).id);
    says('a failure that passes on its re-run blames nobody, and is said', end.all, 'failed once and passed', 'nobody is blamed');
    row('...it was re-run once, never split, and merged', '1|1|11 12', `${m.calls('run', 'rerun').length}|${m.drafts().length}|${m.landed()}`);
  },
  baseRed() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } }, { base: ['broken.txt'], gh: { phase: 'done' } });
    const end = m.steps(m.go(11, 12).id);
    says('a base that is red on the same check: said, and nobody blamed', end.all, 'staging itself is red on test', 'nobody is blamed');
    row('...with no split, and nothing merged', `1|${NOTHING}`, `${m.drafts().length}|${nothing(m)}`);
    const u = world({ 11: { a: '1' }, 12: { 'bad-12': '1' } }, { gh: { phase: 'done', baseRuns: false } });
    says('a base with no result of its own: said beside the name, not guessed', u.steps(u.go(11, 12).id).all, '#12 is red', 'staging has no result of its own for test');
  },

  // ── a crash, and a refusal halfway ────────────────────────────────────────
  crash() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' } }, { gh: { kill: 'create' } });
    const g = m.go(11, 12, 13), id = fs.readdirSync(`${m.fleet}/batches`).find(f => f.endsWith('.json')).slice(0, -5);
    row('killed as the draft PR was opened', 'SIGKILL', g.sig);
    m.run(['step', id]);
    row('...step finds that one, and opens no second', '1', m.drafts().length);
    m.set(x => { x.phase = 'done'; x.kill = 'merge 11'; });
    row('killed between two merges', 'SIGKILL', m.run(['step', id]).sig);
    row('...one is in, and the state file does not know', '11|0', `${m.landed()}|${m.state(id).runs[''].merged.length}`);
    const s = m.run(['step', id]);
    row('...step again: none merged twice, none forgotten', '0|11 12 13|11 12 13', `${s.rc}|${m.merged()}|${m.landed()}`);
    says('...the first is known for what it is, and the tree is the tested one', s.all, '#11 is already merged', 'exactly the tree');
    const f = world({ 11: { 'bad-11': '1' }, 12: { b: '1' } }, { gh: { phase: 'done', kill: 'rerun' } });
    const k = f.go(11, 12); f.run(['step', k.id]);
    f.run(['step', k.id]);
    row('killed as the failed jobs were re-run: they are not re-run a second time', '1', f.calls('run', 'rerun').filter(c => c.args[2] === '9000').length);
  },
  halfway() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' } }, { gh: { phase: 'done', refuse: { 12: 'GraphQL: At least 1 approving review is required.' } } });
    const g = m.go(11, 12, 13), s = m.run(['step', g.id]);
    row('a merge refused halfway stops there', '1|11|11 12', `${s.rc}|${m.landed()}|${m.merged()}`);
    says("...with GitHub's words, and which are in and which are not", s.all, 'At least 1 approving review', 'merged: #11 (', 'Not merged: #12 #13');
    m.set(x => { x.refuse = {}; });
    m.run(['step', g.id]);
    row('...and step goes on from there', '11 12 13', m.landed());
  },
  admin() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } }, { gh: { phase: 'done' }, pr: { 12: { status: 'BLOCKED' } } });
    const e = m.run([11, 12, '--go', '--admin']);
    row('--admin is not for --go, which merges nothing', '2|', `${e.rc}|${m.branches()}`);
    const g = m.go(11, 12), s = m.run(['step', g.id]);
    row('a PR GitHub would block stops the merge before the first one, not halfway', `1|${NOTHING}`, `${s.rc}|${nothing(m)}`);
    says('...naming it and the way on', s.all, '#12 (BLOCKED)', `fleet-batch step ${g.id} --admin`);
    write(`${m.w}/holds.json`, JSON.stringify({ holds: [{ repo: REPO, pr: 12, words: 'after the demo' }] }));
    row('--admin lifts no check of ours: a hold still refuses', `1|${NOTHING}`, `${m.run(['step', g.id, '--admin']).rc}|${nothing(m)}`);
    fs.rmSync(`${m.w}/holds.json`);
    m.run(['step', g.id, '--admin']);
    row('--admin, typed by the caller, reaches each merge', '11 12|2', `${m.landed()}|${m.calls('pr', 'merge').filter(c => c.args.includes('--admin')).length}`);
  },

  // "stop" is how somebody says do not merge this. The batch may be green, and stays so on file.
  over() {
    const blocked = { gh: { phase: 'done' }, pr: { 11: { status: 'BLOCKED' } } };
    const free = (w) => w.set(x => { delete x.prs[11].status; x.refuse = {}; });
    const m = world({ 11: { a: '1' }, 12: { b: '1' } }, blocked);
    const g = m.go(11, 12);
    // Green, and GitHub would not have it yet; given up there, and then GitHub would.
    m.run(['step', g.id]); m.run(['stop', g.id]); free(m);
    let s = m.run(['step', g.id]);
    row('a green batch that was stopped: step merges nothing', `1|${NOTHING}`, `${s.rc}|${nothing(m)}`);
    says('...saying it was given up, when, and how to start a new one', s.all, 'over since 20', ' UTC, given up by hand', 'Nothing of it was merged', 'start a new batch: fleet-batch 11 12');
    s = m.run(['step', g.id, '--admin']);
    row('...nor with --admin', `1|${NOTHING}`, `${s.rc}|${nothing(m)}`);
    // A base that moved is when a step would push again, to test on the new tip.
    const b = world({ 11: { a: '1' }, 12: { b: '1' } }, blocked), e = b.go(11, 12);
    b.run(['step', e.id]); b.run(['stop', e.id]); free(b); b.push('staging', 'later'); b.run(['step', e.id]);
    row('...and with the base moved it pushes and opens nothing', '|1', `${b.branches()}|${b.drafts().length}`);

    const h = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { 'bad-13': '1' } }, { gh: { phase: 'done' } });
    const k = h.go(11, 12, 13); h.steps(k.id); h.run(['stop', k.id]);
    s = h.run(['step', `${k.id}-a`]);
    const t = h.run(['step', `${k.id}-a`, '--admin']);
    row('a green half of a batch that was stopped: not by its own name either, nor with --admin', `1 1|${NOTHING}`, `${s.rc} ${t.rc}|${nothing(h)}`);
    says('...saying it was given up', s.all, 'over since 20', 'given up by hand', 'fleet-batch 11 12 13');

    const v = world({ 11: { a: '1' }, 12: { b: '1' } }, blocked);
    const q = v.go(11, 12), was = v.hub('rev-parse', 'feat/12');
    v.run(['step', q.id]);
    v.git('fetch', '-q', 'origin'); v.push('feat/12', 'more');
    s = v.run(['step', q.id]);
    row('a green batch whose head moved is refused', `1|${NOTHING}|yes`, `${s.rc}|${nothing(v)}|${s.all.includes('refused: #12 moved from') ? 'yes' : s.all}`);
    v.hub('update-ref', 'refs/heads/feat/12', was); free(v);
    s = v.run(['step', q.id, '--admin']);
    row('...and stays refused with the head put back', `1|${NOTHING}`, `${s.rc}|${nothing(v)}`);
    says('...saying why, and how to start a new one', s.all, '#12 moved from', 'start a new batch: fleet-batch 11 12');

    const w = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' } }, { gh: { phase: 'done', refuse: { 12: 'GraphQL: At least 1 approving review is required.' } } });
    const p = w.go(11, 12, 13); w.run(['step', p.id]);
    says('stopped halfway: which are in is said, and which are not', w.run(['stop', p.id]).all, 'Merged before that: #11. Not merged: #12 #13');
    free(w); s = w.run(['step', p.id]);
    row('...and the rest stay out', '1|11', `${s.rc}|${w.landed()}`);

    const c = world({ 11: { a: '1' }, 12: { b: '1' } }, { gh: { phase: 'done', kill: 'merge 11' } });
    const d = c.go(11, 12); c.run(['step', d.id]);
    says('stopped after a crash between two merges: the one nobody wrote down is said to be in', c.run(['stop', d.id]).all, 'Merged before that: #11. Not merged: #12');
  },
  // A red batch that ended by naming somebody is NOT over. Each green half is on its own from there.
  halves() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { 'bad-13': '1' }, 14: { d: '1' } }, { gh: { phase: 'done' } });
    const g = m.go(11, 12, 13, 14); m.steps(g.id);
    m.push('staging', 'later'); m.git('fetch', '-q', 'origin');
    m.phase('half'); m.run(['step', `${g.id}-b-b`]); m.push('feat/14', 'more');
    const s = m.run(['step', g.id]);
    row('a half tested again, whose PR moves meanwhile, is refused by itself', `1|yes|${NOTHING}`, `${s.rc}|${s.all.includes('#14 moved from') ? 'yes' : s.all}|${nothing(m)}`);
    m.phase('done'); m.run(['step', `${g.id}-a`]); m.steps(g.id); m.run(['step', `${g.id}-a`]);
    row('...and the other half still goes in by its own name', '11 12', m.landed());
    row('...with nothing of the two left behind', '', m.branches());
  },

  // The batch's CI reads the draft's text and never the PR's own, so a PR's own red is looked for by name.
  ownChecks() {
    const red = [{ name: 'pr-text', run: 8001, says: 'FAILURE' }], blocked = { status: 'BLOCKED' };
    const m = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' } }, { gh: { phase: 'done' }, pr: { 11: { ...blocked, own: red }, 12: blocked, 13: blocked } });
    const d = m.run([11, 12, 13]);
    says('a PR with a failed check of its own is left out of the dry run, and named', d.all, '✗ #11', 'has a failed check of its own: pr-text', 'together: #12 #13 merge cleanly');
    m.go(11, 12, 13);
    row('...and of --go', 'no yes yes', [11, 12, 13].map(n => ((m.drafts()[0] || { body: '' }).body.includes(`- #${n} at`) ? 'yes' : 'no')).join(' '));

    const set = (w, n, own) => w.set(x => { x.prs[n].own = own; });
    set(m, 11, []);
    const g = m.go(11, 12, 13);
    set(m, 12, red);
    let s = m.run(['step', g.id, '--admin']);
    row('a check of its own that failed since: --admin merges nothing', `1|${NOTHING}`, `${s.rc}|${nothing(m)}`);
    says('...naming the PR, the check and the way on', s.all, '#12 has a failed check of its own: pr-text', 'merged: none. Not merged: #11 #12 #13', 'Fix it, or re-run it');
    s = m.run(['step', g.id]);
    says('...and without --admin it says that, and does not send the caller to --admin', s.all, '#12 has a failed check of its own: pr-text');
    silent('...by no word of it', s.all, `step ${g.id} --admin`);
    // Re-run and passed (12), and one re-run that is still queued behind its failure (13).
    set(m, 12, [{ name: 'pr-text', run: 8002, says: 'SUCCESS' }, ...red, { name: 'test', run: 8003, says: 'SUCCESS' }]);
    set(m, 13, [{ name: 'pr-text', run: 8004, says: '' }, ...red]);
    s = m.run(['step', g.id, '--admin']);
    row('a re-run that passed after the failure does not refuse, nor do checks with no answer yet', '0|11 12 13', `${s.rc}|${m.landed()}`);
    says('...and what --admin went past is said, for each PR', s.all, '#11: --admin goes past its own test (no result)', '#13: --admin goes past its own pr-text (still going), test (no result)');
    silent('...and not for the one whose checks all passed', s.all, '#12: --admin');

    const h = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' } }, { gh: { phase: 'done', turns: { 11: { 12: red } } } });
    const k = h.go(11, 12, 13);
    s = h.run(['step', k.id, '--admin']);
    row('a check of its own that fails between two merges stops at that PR', '1|11|11', `${s.rc}|${h.landed()}|${h.merged()}`);
    says('...saying which are in and which are not', s.all, '#12 has a failed check of its own: pr-text', 'merged: #11 (', 'Not merged: #12 #13');
    says('...and status says it later', h.run(['status', k.id]).all, 'stopped: #12 has a failed check of its own');
    set(h, 12, [{ name: 'pr-text', run: 8002, says: 'SUCCESS' }]);
    h.run(['step', k.id, '--admin']);
    row('...and once it is mended, step goes on from there', '11 12 13|11 12 13', `${h.landed()}|${h.merged()}`);

    const v = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' } }, { gh: { phase: 'done', moves: { 11: ['refs/heads/feat/12', 'refs/heads/feat/13'] } } });
    s = v.run(['step', v.go(11, 12).id, '--admin']);
    row('a head that moves between two merges: its checks are not those of what was tested, so it is not merged', '1|11|11', `${s.rc}|${v.landed()}|${v.merged()}`);
    says('...and that is said', s.all, '#12 moved from');
  },

  // ── what the merge guard refuses, this refuses, before anything is pushed ──
  guard() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' } });
    const refused = (r) => `${r.rc}|${m.branches()}|${m.calls('pr', 'create').length}`;
    const REFUSED = '1||0';
    const hold = (on) => (on ? write(`${m.w}/holds.json`, JSON.stringify({ holds: [{ repo: REPO, pr: 12, words: 'not before I see it' }] })) : fs.rmSync(`${m.w}/holds.json`));
    const gate = `${m.fleet}/cf-acme-api.review-gate`;
    const pass = (n, sha) => write(`${m.fleet}/cf-acme-api.reviews/acme~acme-api~${n}.tsv`, ['1', 'api-fix', '1', sha, '0', '-', '0', 'pass', 'sonnet', 'medium', '-'].join('\t') + '\n');

    hold(true);
    let r = m.go(11, 12);
    row('a held PR: --go is refused and nothing is pushed', REFUSED, refused(r));
    says("...in the owner's words", r.all, 'not before I see it');
    r = m.run([11, 12, 13]);
    says('...and with two others in the batch, those go on without it', r.all, '✗ #12', 'together: #11 #13 merge cleanly');
    hold(false);

    write(gate, '');
    r = m.go(11, 12);
    row('the gate on and no PASS: refused, nothing pushed', REFUSED, refused(r));
    says('...saying so', r.all, 'No review is recorded for this PR');
    pass(11, m.gh().prs[11].last); pass(12, m.hub('rev-parse', 'staging'));
    r = m.go(11, 12);
    row('the gate on and a PASS at an older head: refused, nothing pushed', REFUSED, refused(r));
    says('...naming the PR whose PASS is old', r.all, "PR #12 has no passing review at its head", 'the PR has moved since');
    fs.rmSync(gate);
    r = m.go(11, 12);
    row('the gate off, and still a PASS at an older head: refused, as the guard pins it', REFUSED, refused(r));
    pass(12, m.gh().prs[12].last);
    r = m.run([11, 12]);
    says('a PASS at this head is said', r.all, '#12 Change 12', 'reviewed: PASS at this head');

    // A worker, three ways: standing in its worktree, moved to the main checkout, and there by its pane alone.
    const wt = `${m.w}/api-fix`;
    m.git('worktree', 'add', '-q', '-b', 'api-fix', wt);
    r = m.run([11, 12, '--go'], { cwd: wt, env: { CLAUDE_FLEET_SLOT: 'api-fix' } });
    row('a worker: refused, nothing pushed', REFUSED, refused(r));
    says('...by the rule of the merge guard, in its words, once', r.all, 'a worker does not merge its own PR', 'the merge guard, on #11 #12:');
    r = m.run([11, 12, '--go'], { env: { CLAUDE_FLEET_SLOT: 'api-fix', CLAUDE_PROJECT_DIR: wt } });
    row('...from the main checkout too, by its project folder', REFUSED, refused(r));
    {
      const tenv = { ...m.env, TMUX_TMPDIR: `${dir}/t` }; fs.mkdirSync(tenv.TMUX_TMPDIR, { recursive: true });
      const t = (...a) => exec('tmux', ['-u', '-L', 'cf-acme-api', '-f', '/dev/null', ...a], { env: tenv }).out.trim();
      t('new-session', '-d', '-s', 'api-fix', '-c', wt, 'sleep 300');
      const [sock, pid, pane] = t('list-panes', '-t', 'api-fix', '-F', '#{socket_path}\t#{pid}\t#{pane_id}').split('\t');
      r = m.run([11, 12, '--go'], { env: { CLAUDE_FLEET_SLOT: 'api-fix', TMUX: `${sock},${pid},0`, TMUX_PANE: pane, TMUX_TMPDIR: tenv.TMUX_TMPDIR } });
      row('...and by where its pane was started', REFUSED, refused(r));
      t('kill-server');
    }

    // The one it may: its children's PRs into its own branch, and no other.
    const kid = m.git('rev-parse', 'feat/11');
    m.hub('update-ref', 'refs/heads/api-fix', 'staging');
    m.set(x => { for (const n of [21, 22]) x.prs[n] = { number: n, title: `Kid ${n}`, body: '', base: 'api-fix', head: `kid-${n}`, last: kid, state: 'OPEN' }; });
    for (const [n, from] of [[21, 'feat/11'], [22, 'feat/12']]) { m.hub('update-ref', `refs/heads/kid-${n}`, from); m.hub('update-ref', `refs/pull/${n}/head`, from); }
    write(`${m.fleet}/cf-acme-api.manifest.tsv`, `${m.w}/k21\tk21\tkid-21\t-\n${m.w}/k22\tk22\tkid-22\t-\n`);
    write(`${m.fleet}/cf-acme-api.k21.parent`, 'api-fix\n'); write(`${m.fleet}/cf-acme-api.k22.parent`, 'api-fix\n');
    const sub = { cwd: wt, env: { CLAUDE_FLEET_SLOT: 'api-fix' } };
    r = m.run([11, 12, '--go'], sub);
    row("a sub-lead: PRs that are not its children's are refused", REFUSED, refused(r));
    r = m.run([21, 22], sub);
    says("...its children's PRs into its own branch are not", r.all, '✓ #21', '✓ #22', 'into api-fix');
    fs.rmSync(`${m.fleet}/cf-acme-api.k21.parent`); fs.rmSync(`${m.fleet}/cf-acme-api.k22.parent`);

    // "workers can merge" is the guard's setting, and so it is this command's.
    write(`${m.fleet}/cf-acme-api.api-fix.workers-merge`, '');
    r = m.run([11, 12], sub);
    says('a worker with "workers can merge" on qualifies', r.all, '✓ #11', '✓ #12');
    fs.rmSync(`${m.fleet}/cf-acme-api.api-fix.workers-merge`);

    // The lead starts it, and what changes afterwards is asked again before the merge.
    const g = m.go(11, 12);
    row('the lead starts it', '0|1', `${g.rc}|${m.drafts().length}`);
    m.phase('done');
    r = m.run(['step', g.id], { cwd: wt, env: { CLAUDE_FLEET_SLOT: 'api-fix' } });
    row("a worker cannot step the lead's batch either", `1|${NOTHING}`, `${r.rc}|${nothing(m)}`);
    hold(true);
    r = m.run(['step', g.id]);
    row('a hold placed while the CI ran: nothing is merged', `1|${NOTHING}`, `${r.rc}|${nothing(m)}`);
    says("...and the owner's words are said", r.all, 'not before I see it');
    hold(false);
    m.run(['step', g.id]);
    row('...and once released the batch goes on', '11 12', m.landed());
  },
  // The guard gone, or unable to answer, is a refusal and not a yes.
  guardGone() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } });
    const half = `${m.w}/half`;
    for (const d of ['bin', 'lib', 'hooks']) fs.cpSync(`${root}/${d}`, `${half}/${d}`, { recursive: true });
    fs.rmSync(`${half}/hooks/fleet-guard.sh`);
    const r = exec('bash', [`${half}/bin/fleet-batch`, '11', '12', '--go'], { cwd: m.repo, env: m.env });
    row('no guard to ask: refused, nothing pushed', '1|', `${r.rc}|${m.branches()}`);
    says('...saying so', r.all, 'the merge guard could not be asked');
  },
  // hooks/fleet-guard.sh in front of the tool, and Jarvis's list.
  async front() {
    const m = world({ 11: { a: '1' } }), wt = `${m.w}/api-fix`;
    m.git('worktree', 'add', '-q', '-b', 'api-fix', wt);
    const hook = (command, cwd, env = {}) => exec('bash', [`${root}/hooks/fleet-guard.sh`], { env: { ...m.env, ...env }, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd, tool_input: { command } }) }).rc;
    const w = { CLAUDE_FLEET_SLOT: 'api-fix' };
    row("in front of the tool: a worker's --go is refused", 2, hook('fleet-batch 11 12 --go', wt, w));
    row('...its step', 2, hook('fleet-batch step 20260101-ab12', wt, w));
    row('...by its path, inside bash -c', 2, hook(`bash -c "~/.local/bin/fleet-batch 11 12 --go"`, wt, w));
    row('...after a cd to the main checkout, which from inside looks like the lead', 2, hook(`cd ${m.repo} && fleet-batch 11 12 --go`, wt, w));
    row('...and its dry run and status are not', '0 0', `${hook('fleet-batch 11 12', wt, w)} ${hook('fleet-batch status', wt, w)}`);
    row('...nor a message that only says it', 0, hook('fleet-ack "the lead runs fleet-batch 11 12 --go"', wt, w));
    write(`${m.fleet}/cf-acme-api.review-gate`, '');
    // The gate stays on for the rest: a batch command names no PR to look a PASS up for, so all three
    // are asked about each PR inside, by number.
    row('the lead passes: the gate is asked PR by PR inside', 0, hook('fleet-batch 11 12 --go', m.repo));
    write(`${m.fleet}/cf-acme-api.kid.parent`, 'api-fix\n');
    row('a sub-lead passes, and is asked about each PR inside', 0, hook('fleet-batch 11 12 --go', wt, w));
    fs.rmSync(`${m.fleet}/cf-acme-api.kid.parent`);
    write(`${m.fleet}/cf-acme-api.workers-merge`, '');
    row('"workers can merge" lets a worker through', 0, hook('fleet-batch 11 12 --go', wt, w));
    const J = await import(pathToFileURL(`${root}/lib/jarvis.mjs`));
    const j = (c) => J.bashSpec(c, null).action;
    row("Jarvis asks the owner before a batch, as before a merge", 'confirm confirm ok', `${j('fleet-batch 11 12 --go')} ${j('fleet-batch step 20260101-ab12')} ${j('fleet-batch 11 12')}`);
  },

  // ── it cleans up only what it made ────────────────────────────────────────
  leftovers() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } });
    m.hub('update-ref', 'refs/heads/batch/mine', 'staging');
    const g = m.go(11, 12);
    const st = m.run(['stop', g.id]);
    row('stop closes the draft PR and deletes its branch, and no other batch/ one', '0|CLOSED|batch/mine', `${st.rc}|${m.drafts()[0].state}|${m.branches()}`);
    row('...and nothing was merged', NOTHING, nothing(m));
    const h = m.go(11, 12);
    m.hub('update-ref', `refs/heads/batch/${h.id}`, 'feat/11');
    says('a branch somebody else pushed to is left, and said', m.run(['stop', h.id]).all, `batch/${h.id} was left on the remote`);
    row('...it is still there', 'yes', m.branches().includes(h.id) ? 'yes' : 'no');
    const f = `${m.fleet}/batches/${h.id}.json`, x = JSON.parse(fs.readFileSync(f, 'utf8'));
    x.made[0] = { ...x.made[0], branch: 'feat/11', sha: m.hub('rev-parse', 'feat/11'), gone: false }; fs.writeFileSync(f, JSON.stringify(x));
    m.run(['step', h.id]);
    row('a name that is not batch/<id> is never deleted, whatever the file says', 'yes', exec('git', ['-C', m.bare, 'rev-parse', '--verify', '-q', 'refs/heads/feat/11']).rc === 0 ? 'yes' : 'no');
    const q = m.go(11, 12), lock = `${m.fleet}/batches/${q.id}.json.lock`;
    write(`${lock}/pid`, String(process.pid));
    says('two steps at once: the second is refused', m.run(['step', q.id]).all, 'another step');
    write(`${lock}/pid`, '999999');
    row('...and the lock of one that died is taken over', '0', m.run(['step', q.id]).rc);
  },
  // Any repository: hooks that would fail in a bare folder, and a push hook that must still run.
  hooks() {
    const m = world({ 11: { a: '1' }, 12: { b: '1' } }), H = `${m.w}/hooks`;
    for (const k of ['commit-msg', 'pre-merge-commit', 'post-checkout', 'post-merge']) write(`${H}/${k}`, '#!/bin/sh\necho no >&2; exit 1\n', 0o755);
    write(`${H}/pre-push`, `#!/bin/sh\npwd >> "${m.w}/pushed"\n[ -e "${m.w}/no-push" ] && { echo 'a withheld name' >&2; exit 1; }\nexit 0\n`, 0o755);
    m.git('config', 'core.hooksPath', H);
    const g = m.go(11, 12);
    row("a repository's commit hooks do not judge the throwaway merge", '0', g.rc);
    row('...its pre-push hook does run, in the checkout', m.repo, fs.existsSync(`${m.w}/pushed`) ? fs.readFileSync(`${m.w}/pushed`, 'utf8').trim() : 'never');
    write(`${m.w}/no-push`, '');
    const no = m.go(11, 12);
    row('...and its no is a no', '1|1', `${no.rc}|${m.drafts().length}`);
    says('...in its words', no.all, 'a withheld name', 'Nothing was merged');
  },

  // ── the decisions, as data ────────────────────────────────────────────────
  async table() {
    const B = await import(pathToFileURL(`${root}/lib/batch.mjs`));
    const cr = (name, conclusion, run = 1, startedAt = '2026-01-01T00:00:01Z') => ({ name, workflowName: 'ci', status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, detailsUrl: `https://github.com/a/b/actions/runs/${run}/job/1`, startedAt });
    const j = (rows, runs, required = []) => B.judge({ checks: B.checksOf(rows, runs), runs, required }).state;
    const done = [{ databaseId: 1, status: 'completed', event: 'pull_request' }], going = [{ databaseId: 1, status: 'in_progress', event: 'pull_request' }];
    row('judge: skipped and neutral pass, as they do for GitHub', 'green', j([cr('a', 'SKIPPED'), cr('b', 'NEUTRAL'), cr('c', 'SUCCESS')], done));
    row('judge: cancelled and timed out are red', 'red red', `${j([cr('a', 'CANCELLED')], done)} ${j([cr('a', 'TIMED_OUT')], done)}`);
    row('judge: a check that is not required does not decide', 'green', j([cr('a', 'SUCCESS'), cr('extra', 'FAILURE')], done, ['a']));
    row('judge: a failure whose run is still going waits, since no job of it can be re-run yet', 'wait', j([cr('a', 'FAILURE')], going, ['a']));
    row('judge: the newer of two answers of one workflow stands', 'green', j([cr('a', 'FAILURE', 1), cr('a', 'SUCCESS', 1, '2026-01-01T00:00:09Z')], done));
    row('judge: a newer run still queued, with no start time yet, stands over the failure it re-runs', 'wait', j([{ ...cr('a', '', 2), startedAt: '0001-01-01T00:00:00Z' }, cr('a', 'FAILURE', 1)], [...done, { databaseId: 2, status: 'queued', event: 'pull_request' }]));
    const two = [{ databaseId: 1, status: 'completed', event: 'push' }, { databaseId: 2, status: 'completed', event: 'pull_request' }];
    row('judge: a push run that failed is not hidden by a newer pull_request run', 'red', j([cr('a', 'FAILURE', 1), cr('a', 'SUCCESS', 2, '2026-01-01T00:00:09Z')], two));
    row('judge: a status from another service counts', 'red', j([{ context: 'ext', state: 'ERROR' }], done));
    row('halves: every PR in one of them, the first the bigger', '[[1,2,3],[4,5]]', JSON.stringify(B.halves([1, 2, 3, 4, 5])));
    row('ids: a part of a batch, and nothing with a path in it', '["20260101-ab12","a-b"] null', `${JSON.stringify(B.splitId('batch/20260101-ab12-a-b'))} ${JSON.stringify(B.splitId('../20260101-ab12'))}`);
  },
};

try {
  for (const [name, fn] of Object.entries(scenarios)) {
    if (picked.length && !picked.includes(name)) continue;
    const t = Date.now();
    try { await fn(); } catch (e) { row(`scenario ${name} ran to its end`, 'yes', `no: ${e.stack}`); }
    if (process.env.BATCH_TIMES) process.stderr.write(`${name} ${Date.now() - t}ms\n`);
  }
} finally { rmDir(dir); }
