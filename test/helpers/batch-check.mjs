// test/helpers/batch-check.mjs — bin/fleet-batch, run for real against a GitHub on disk
// (test/helpers/batch-gh.mjs says how that one answers). Rows: name<US>want<US>got.
//
//     node test/helpers/batch-check.mjs [<root>] [<scenario> …]     no scenario: all of them
//     node test/helpers/batch-check.mjs <root> --three <scenario> …  each in a process of its own, three
//                                                                    at a time, told in the order named
//
// Each scenario is a world of its own: a bare origin, a checkout, a fleet dir, a HOME, and pull
// requests that are real branches. What is asserted is what is left on the "remote" and what `gh`
// was really called with, not only what the command says of itself.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] || new URL('../..', import.meta.url).pathname);
const three = process.argv[3] === '--three';
const picked = process.argv.slice(three ? 4 : 3);
const flat = (s) => String(s).replace(/\n/g, '⏎');
const row = (name, want, got) => console.log(`${name}\x1f${flat(want)}\x1f${flat(got)}`);
const says = (name, text, ...parts) => row(name, 'yes', parts.every(p => text.includes(p)) ? 'yes' : `no: ${text.trim()}`);
// Several things read from one answer, in one row: `<which>: <value>` each, so a red one names its half.
const joined = (name, ...parts) => row(name, parts.map(([l, w]) => `${l}: ${w}`).join('; '), parts.map(([l, , g]) => `${l}: ${g}`).join('; '));
const has = (text, ...parts) => (parts.every(p => text.includes(p)) ? 'yes' : `no: ${text.trim()}`);
const silent = (name, text, ...parts) => row(name, 'yes', parts.some(p => text.includes(p)) ? `no: ${text.trim()}` : 'yes');

// The scenarios share nothing, and nearly all their time is git and node being started.
if (three) {
  const said = new Map(), queue = [...picked];
  const one = (name) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), root, name], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    c.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    c.on('close', (rc, sig) => {
      if (rc !== 0 || !out) { out += `scenario ${name} ran to its end\x1fyes\x1fno: it ended with ${sig || rc}, ${out ? 'after some rows' : 'and no row'}\n`; process.exitCode = 1; }
      said.set(name, out); done();
    });
  });
  await Promise.all([1, 2, 3].map(async () => { while (queue.length) await one(queue.shift()); }));
  for (const name of picked) process.stdout.write(said.get(name));
  await new Promise((done) => process.stdout.write('', done));
  process.exit();
}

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

// ── the merge line ──────────────────────────────────────────────────────────
// A world with the setting on. `tick` is run the way a timer would: from /, with no word of any
// session in its environment, so what it knows of the project it has from the line's own file.
function lined(prs, extra = {}, { on = true } = {}) {
  const m = world(prs, extra), set = (k, v = '') => write(`${m.fleet}/cf-acme-api.${k}`, v);
  if (on) set('merge-line');
  const env = { ...m.env }; for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_FLEET_SOCK', 'CLAUDE_FLEET_SLOT', 'CLAUDECODE']) delete env[k];
  const root_ = `${m.w}/home/.local/share/ghostfleet/lines`;
  const dirs = () => { try { return fs.readdirSync(root_).filter(d => fs.existsSync(`${root_}/${d}/line.json`)).map(d => `${root_}/${d}`); } catch { return []; } };
  const parse = (r) => ({ ...r, recs: r.out.split('\n').filter(Boolean).map(l => JSON.parse(l)) });
  const one = (o = {}) => parse(exec('bash', [`${root}/bin/fleet-batch`, 'tick'], { cwd: '/', env: { ...env, ...o } }));
  return Object.assign(m, {
    set_: set, unset: (k) => fs.rmSync(`${m.fleet}/cf-acme-api.${k}`, { force: true }), dirs, tick: one, tickEnv: env, parse,
    // No line at all reads as an empty one, so a program that has none is red row by row.
    L: () => (dirs()[0] ? JSON.parse(fs.readFileSync(`${dirs()[0]}/line.json`, 'utf8')) : { entries: [] }),
    waiting: () => m.L().entries.map(e => e.n).join(' '),
    add: (...n) => m.run(['add', ...n]),
    // The clock, moved by making what waits older: only those of `nums`, or all.
    age: (min, ...nums) => { const f = `${dirs()[0]}/line.json`, L = m.L(); if (!dirs()[0]) return; for (const e of L.entries) if (!nums.length || nums.includes(e.n)) e.added = new Date(Date.parse(e.added) - min * 60_000).toISOString(); fs.writeFileSync(f, JSON.stringify(L)); },
    // Ticks until the batch that runs has ended. -> every record of them
    over: (n = 14) => { const recs = []; for (let i = 0; i < n; i++) { recs.push(...one().recs); if (!m.L().batch) break; } return recs; },
    // Its own CI, which has answered: the same answer after a re-run, and for a red one.
    own: (n, says_, name = 'test') => m.set(x => { const id = 8000 + Number(n); x.prs[n].own = [{ name, run: id, says: says_ }]; x.runs[x.prs[n].last] = { id, attempt: 1 }; }),
    hold: (n) => (n ? write(`${m.w}/holds.json`, JSON.stringify({ holds: [{ repo: REPO, pr: n, words: 'after the demo' }] })) : fs.rmSync(`${m.w}/holds.json`)),
    pass: (n, sha = m.gh().prs[n].last, verdict = 'pass') => fs.appendFileSync((fs.mkdirSync(`${m.fleet}/cf-acme-api.reviews`, { recursive: true }), `${m.fleet}/cf-acme-api.reviews/acme~acme-api~${n}.tsv`), ['1', 'api-fix', '1', sha, '0', '-', '0', verdict, 'sonnet', 'medium', '-'].join('\t') + '\n'),
  });
}
const what = (recs) => recs.map(r => `${r.what} ${r.pr ?? '-'}`).sort().join(', ');
const FOUR = { 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' }, 14: { d: '1' } };
const DONE = { gh: { phase: 'done' } };

const scenarios = {
  async lineGreen() {
    const m = lined(FOUR), heads = Object.values(m.gh().prs).map(p => p.last);
    const a = m.add(11, '#12', 13, 14);
    row('line: four are added', '0|11 12 13 14', `${a.rc}|${m.waiting()}`);
    says('...and each is told its place', a.all, '✓ #11 Change 11', 'number 1', '✓ #14 Change 14', 'number 4');
    row('...adding pushes and merges nothing', `|${NOTHING}`, `${m.branches()}|${nothing(m)}`);
    row('...and adding one again at the same head keeps its place', '11 12 13 14', (m.add(11), m.waiting()));
    const t = m.tick();
    row('four start one batch at once', '0|1||0', `${t.rc}|${m.drafts().length}|${what(t.recs)}|${t.out.length}`);
    const d = m.drafts()[0] || { head: '' };
    row('...that holds all four, each at the head that was added', 'yes', heads.every(h => exec('git', ['-C', m.bare, 'merge-base', '--is-ancestor', h, d.head]).rc === 0) ? 'yes' : 'no');
    says('...line says what is being tested', m.run(['line']).all, 'being tested', '#11 #12 #13 #14', `/pull/${d.number}`);
    row('...a tick while its CI runs does nothing', `1|${NOTHING}`, (m.tick(), `${m.drafts().length}|${nothing(m)}`));
    m.phase('done');
    const e = m.tick();
    row('green: all four are merged, in the order of the line', '11 12 13 14', m.landed());
    row('...a record each, with its commit', 'merged 11, merged 12, merged 13, merged 14|yes', `${what(e.recs)}|${e.recs.every(r => r.commit === m.gh().prs[r.pr].merged && r.repo === REPO && r.base === 'staging' && r.by === 'master') ? 'yes' : JSON.stringify(e.recs)}`);
    row('...each at the head that was added, and never --admin', 'yes', m.calls('pr', 'merge').every((c, i) => c.args[c.args.indexOf('--match-head-commit') + 1] === heads[i] && !c.args.includes('--admin')) ? 'yes' : 'no');
    row('...the draft PR is closed, its branch gone, and the line empty', 'CLOSED||', `${m.drafts()[0].state}|${m.branches()}|${m.waiting()}`);
    row('...a record is said once', '', m.tick().out);
    row("...the checkout was not touched, and the line's own worktrees are gone", `${SPOTLESS}|0`, `${spotless(m)}|${(m.dirs()[0] ? fs.readdirSync(`${m.dirs()[0]}/trees`) : ['no line']).length}`);
  },
  lineWait() {
    const m = lined({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' } }, DONE);
    m.add(11, 12, 13); m.age(29);
    row('three wait: nothing starts before the 30 minutes are over', '0|11 12 13', (m.tick(), `${m.drafts().length}|${m.waiting()}`));
    says('...line says since when', m.run(['line']).all, 'waiting:', '#11 Change 11', '29 min ago');
    m.age(1); m.tick();
    row('...and then the three start', '1', m.drafts().length);
    m.over();
    row('...and merge', '11 12 13', m.landed());
    const s = lined({ 11: { a: '1' }, 12: { b: '1' } });
    s.set_('merge-line-size', '2\n'); s.add(11, 12); s.tick();
    row("how many start a batch is the project's to set", '1', s.drafts().length);
    const t = lined({ 11: { a: '1' }, 12: { b: '1' } });
    t.set_('merge-line-minutes', '5\n'); t.add(11, 12); t.age(5); t.tick();
    row('...and so is how long the oldest waits', '1', t.drafts().length);
  },
  lineRed() {
    const m = lined({ ...FOUR, 13: { 'bad-13': '1' } }, DONE);
    m.add(11, 12, 13, 14);
    const recs = m.over();
    row('line, red: the one that breaks it is returned by name, and nobody else', 'returned 13', what(recs));
    row('...with the names of the failed checks and the link to the run', 'test|yes', `${(recs[0]?.checks || []).join()}|${/^https:\/\/github.com\/acme\/acme-api\/actions\/runs\/\d+$/.test(recs[0]?.runs?.[0]) ? 'yes' : JSON.stringify(recs[0])}`);
    row('...nothing is merged yet, and the others are in front again', `${NOTHING}|11 12 14`, `${nothing(m)}|${m.waiting()}`);
    says('...line says what was sent back and why', m.run(['line']).all, 'sent back:', '#13 Change 13', 'is red with nothing else in the batch: test', '/actions/runs/');
    row('...nothing of it is left on the remote', '0|', `${m.drafts().filter(d => d.state === 'OPEN').length}|${m.branches()}`);
    m.age(30);
    row('...the other three merge in the next batch', 'merged 11, merged 12, merged 14|11 12 14', `${what(m.over())}|${m.landed()}`);
    // The second red of one PR.
    m.add(13); m.age(30); m.own(13, 'FAILURE');
    row('returned twice for a red check: it waits for a person', 'person 13', what([m.tick(), m.tick()].flatMap(t => t.recs)));
    says('...line says so', m.run(['line']).all, 'waiting for a person:', 'twice for a red check');
    const again = m.add(13);
    row('...and no session adds it again', '1||yes', `${again.rc}|${m.waiting()}|${again.all.includes('waits for a person') ? 'yes' : again.all}`);
  },
  lineMoved() {
    const m = lined(FOUR, DONE);
    m.add(11, 12, 13, 14);
    const was = m.gh().prs[12].last;
    m.git('fetch', '-q', 'origin'); m.push('feat/12', 'more');
    const t = m.tick();
    row('line: a head that moved after the add is returned', 'returned 12|yes', `${what(t.recs)}|${t.recs[0]?.why.includes(`#12 moved from ${was.slice(0, 7)}`) ? 'yes' : JSON.stringify(t.recs)}`);
    m.age(30); m.over();
    row('...and never merged, while the others are', '11 13 14', m.landed());
    const g = lined(FOUR);
    g.add(11, 12, 13, 14); g.tick(); g.git('fetch', '-q', 'origin'); g.push('feat/12', 'more'); g.phase('done');
    row('...one that moves while it is tested, too', 'returned 12', what(g.tick().recs));
    row('...and the others were not tested without it, so nothing is merged on that run', `${NOTHING}|`, `${nothing(g)}|${g.branches()}`);
    g.age(30); g.over();
    row('...they go in with the next', '11 13 14', g.landed());
    const back = g.add(12);
    row('...and it can be added again at its new head', '0|12', `${back.rc}|${g.waiting()}`);
  },
  lineHeld() {
    const m = lined(FOUR, DONE);
    m.add(11, 12, 13, 14); m.hold(12);
    m.over();
    row('line: a held one stays, and the others go in', '11 13 14|12', `${m.landed()}|${m.waiting()}`);
    says("...line says why, in the owner's words", m.run(['line']).all, '#12 Change 12', 'after the demo');
    m.hold(0); m.age(30); m.own(12, 'SUCCESS'); m.tick();
    row('...and once released it goes in', '11 13 14 12', m.landed());
    const g = lined(FOUR);
    g.add(11, 12, 13, 14); g.tick(); g.hold(12); g.phase('done');
    g.tick();
    row('a hold placed while it is tested: nothing is merged on that run', NOTHING, nothing(g));
    g.over();
    row('...the others are tested without it and go in, and it stays', '11 13 14|12', `${g.landed()}|${g.waiting()}`);
    const h = lined({ ...FOUR, 15: { e: '1' }, 16: { f: '1' } }, DONE);
    h.add(11, 12, 13, 14); h.hold(12); h.over(); h.age(60); h.tick(); h.add(15, 16); h.tick();
    row('one that is held for long does not make every later one go at once', '11 13 14|12 15 16|', `${h.landed()}|${h.waiting()}|${h.L().batch}`);
  },
  lineBaseRed() {
    const m = lined({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' }, 14: { d: '1' } }, { ...DONE, base: ['broken.txt'] });
    m.add(11, 12, 13, 14);
    const recs = m.over();
    row('line: a base that is red returns nobody, and says so once', 'base-red -|11 12 13 14', `${what(recs)}|${m.waiting()}`);
    const n = m.drafts().length, later = [m.tick(), m.tick()];
    row('...while it is red no other batch starts, and nothing more is said', `${n}||`, `${m.drafts().length}|${later.map(t => t.out).join('')}|${m.branches()}`);
    says('...line says that it waits, and for what', m.run(['line']).all, 'the line waits: staging itself is red on test');
    // A newer tip whose CI has not answered may be tried. Red on the same check once more is no news.
    m.git('fetch', '-q', 'origin'); m.push('staging', 'later'); m.set(x => { x.baseRuns = false; }); m.tick();
    const tried = Boolean(m.L().batch) || (m.tick(), Boolean(m.L().batch)); m.set(x => { x.baseRuns = true; });
    row('...a newer base with no answer yet is tried, and the same red is not said twice', 'true||11 12 13 14', `${tried}|${what(m.over())}|${m.waiting()}`);
    m.git('fetch', '-q', 'origin'); m.git('checkout', '-q', '-B', 'tmp', 'origin/staging'); m.git('rm', '-q', 'broken.txt'); m.git('commit', '-qm', 'mend'); m.git('push', '-q', 'origin', 'tmp:staging'); m.git('checkout', '-q', 'staging');
    m.over();
    row('...and when it is mended they go in', '11 12 13 14', m.landed());
  },
  lineGate() {
    const m = lined(FOUR, DONE);
    m.set_('review-gate');
    const r = m.add(11);
    row('line, the gate on: one without a PASS is refused by add', '1|0', `${r.rc}|${m.dirs().length}`);
    says("...in the guard's words", r.all, 'No review is recorded for this PR');
    m.pass(11, m.hub('rev-parse', 'staging'));
    row('...and one whose PASS is at an older head', '1|0', `${m.add(11).rc}|${m.dirs().length}`);
    for (const n of [11, 12, 13, 14]) m.pass(n);
    row('...with a PASS at its head it is added', '0|11 12 13 14', `${m.add(11, 12, 13, 14).rc}|${m.waiting()}`);
    m.pass(12, undefined, 'continue');
    m.over();
    row('...one that lost it after the add is not merged, and the others are', '11 13 14|12', `${m.landed()}|${m.waiting()}`);
    says('...line says why it waits', m.run(['line']).all, '#12', 'no passing review at its head');
    // Lost it while the batch ran: asked again before the merge.
    const g = lined(FOUR); g.set_('review-gate'); for (const n of [11, 12, 13, 14]) g.pass(n);
    g.add(11, 12, 13, 14); g.tick(); g.pass(13, undefined, 'continue'); g.phase('done'); g.tick();
    row('...nor one that lost it while it was tested', `${NOTHING}|11 12 13 14`, `${nothing(g)}|${g.waiting()}`);
  },
  async lineTwice() {
    const m = lined(FOUR, DONE);
    m.add(11, 12, 13, 14); m.phase('half');
    const go = () => new Promise(done => { const c = spawn('bash', [`${root}/bin/fleet-batch`, 'tick'], { cwd: '/', env: m.tickEnv, stdio: 'ignore' }); c.on('exit', done); });
    await Promise.all([go(), go(), go()]);
    row('ticks at the same moment start one batch', '1|1', `${m.drafts().length}|${m.branches().split(' ').filter(Boolean).length}`);
    const Line = await import(pathToFileURL(`${root}/lib/merge-line.mjs`)).catch(() => null), take = () => (Line ? Line.take(m.dirs()[0], 'tick') : null);
    m.phase('done');
    const free = take() || (() => {});
    const t = m.tick();
    row('a tick that finds another at the line leaves it alone, and ends well', `0|${NOTHING}`, `${t.rc}|${nothing(m)}`);
    row('...an add does not wait for that tick', '0', m.add(11).rc);
    free();
    m.set(x => { x.kill = 'merge 11'; });
    row('a tick killed between two merges', 'SIGKILL|11', `${m.tick().sig}|${m.landed()}`);
    const e = m.tick();
    row('...is finished by the next, with nothing merged twice', '11 12 13 14|11 12 13 14', `${m.merged()}|${m.landed()}`);
    row('...and the one nobody wrote down has its record', 'merged 11, merged 12, merged 13, merged 14', what(e.recs));
    row("...a lock whose number went to another program is not that program's", 'free', (() => {
      if (!Line) return 'no lock';
      const f = fs.readdirSync(m.dirs()[0]).find(x => x.startsWith('tick.lock.'));
      fs.writeFileSync(`${m.dirs()[0]}/${f}`, JSON.stringify({ pid: process.pid, born: 'Thu Jan  1 00:00:00 2015' }));
      const g = take(); if (!g) return 'held'; g(); return 'free';
    })());
    const k = lined(FOUR, { gh: { phase: 'done', kill: 'create' } });
    k.add(11, 12, 13, 14);
    row('a tick killed as it opened the draft PR', 'SIGKILL', k.tick().sig);
    k.over();
    row('...and the next goes on with that one, and opens no second', '1|11 12 13 14', `${k.drafts().length}|${k.landed()}`);
  },
  lineOff() {
    const m = lined(FOUR, DONE, { on: false });
    const r = m.add(11, 12, 13, 14);
    row('line, the setting off: add adds nothing', '1|0', `${r.rc}|${m.dirs().length}`);
    says('...and says how to turn it on', r.all, 'fleet-project set -s cf-acme-api merge-line on');
    m.set_('merge-line'); m.add(11, 12, 13, 14); m.unset('merge-line');
    const n = m.calls('pr', 'view').length, t = m.tick();
    row('...and tick does nothing, and asks nothing', `0||0|0|${NOTHING}`, `${t.rc}|${t.out}|${m.drafts().length}|${m.calls('pr', 'view').length - n}|${nothing(m)}`);
    says('...line says that it is off', m.run(['line']).all, 'the merge line is off');
    // Who may turn it on.
    write(`${m.w}/home/.config/ghostfleet/projects`, `acme-api\t${m.repo}\twork\n`);
    const wt = `${m.w}/api-fix`; m.git('worktree', 'add', '-q', '-b', 'api-fix', wt);
    const fp = (cwd, ...a) => exec('bash', [`${root}/bin/fleet-project`, ...a], { cwd, env: m.env });
    const no = fp(wt, 'set', 'acme-api', 'merge-line', 'on');
    row('a session in a linked worktree does not turn it on', '2|no', `${no.rc}|${fs.existsSync(`${m.fleet}/cf-acme-api.merge-line`) ? 'yes' : 'no'}`);
    const yes = fp(m.repo, 'set', 'acme-api', 'merge-line', 'on');
    row('...the lead does', '0|yes', `${yes.rc}|${fs.existsSync(`${m.fleet}/cf-acme-api.merge-line`) ? 'yes' : 'no'}`);
    fp(m.repo, 'set', 'acme-api', 'merge-line-size', '3');
    row('...a number that is none is refused, and what was set stays', '1|3', `${fp(m.repo, 'set', 'acme-api', 'merge-line-size', 'many').rc}|${exec('cat', [`${m.fleet}/cf-acme-api.merge-line-size`]).out.trim()}`);
    says('...get shows it', fp(m.repo, 'get', 'acme-api').all, 'merge-line      on ', 'starts at 3, or after 30 minutes');
  },
  lineWho() {
    const m = lined({ 11: { a: '1' }, 12: { b: '1' } }, DONE), wt = `${m.w}/api-fix`;
    m.git('fetch', '-q', 'origin'); m.git('worktree', 'add', '-q', '-B', 'feat/11', wt, 'origin/feat/11');
    const worker = { cwd: wt, env: { CLAUDE_FLEET_SLOT: 'api-fix' } };
    const r = m.run(['add', 11], worker);
    row('line, the gate off: a worker is refused', '1|0', `${r.rc}|${m.dirs().length}`);
    says('...and told to hand it to the lead', r.all, 'this session is a worker', 'Hand it to the lead');
    row('...also from the main checkout, by its project folder', '1|0', `${m.run(['add', 11], { env: { CLAUDE_FLEET_SLOT: 'api-fix', CLAUDE_PROJECT_DIR: wt } }).rc}|${m.dirs().length}`);
    row('...and the lead is not', '0|12', `${m.add(12).rc}|${m.waiting()}`);
    m.set_('review-gate'); m.pass(11); m.pass(12);
    row('the gate on: a worker adds its own', '0|12 11', `${m.run(['add', 11], worker).rc}|${m.waiting()}`);
    row("...and not another's, nor takes it out", '1 1|12 11', `${m.run(['add', 12], worker).rc} ${m.run(['out', 12], worker).rc}|${m.waiting()}`);
    m.age(30); m.over();
    row('...and what it added is merged, as the lead', '12 11', m.landed());
  },
  lineAlone() {
    const own = (says_) => [{ name: 'test', run: 8001, says: says_ }];
    const m = lined({ 11: { a: '1' } }, { pr: { 11: { own: own('') } } });
    m.add(11); m.age(29); m.tick();
    row('alone, before its time: it waits', NOTHING, nothing(m));
    m.age(1); m.tick();
    row('alone, its time up and a check still going: it waits', `${NOTHING}|11`, `${nothing(m)}|${m.waiting()}`);
    m.set(x => { x.prs[11].own = own('SUCCESS'); });
    const t = m.tick();
    row('...green: merged at the head that was added, with no batch', 'merged 11|11|0', `${what(t.recs)}|${m.landed()}|${m.drafts().length}`);
    const k = lined({ 11: { a: '1' } }, { gh: { kill: 'merge 11' }, pr: { 11: { own: own('SUCCESS') } } });
    k.add(11); k.age(30); k.tick();
    row('...and a tick killed right after that merge leaves its record to the next', 'merged 11|11', `${what(k.tick().recs)}|${k.merged()}`);
    const c = lined({ 11: { a: '1' } }, { gh: { required: [] } });
    c.add(11); c.age(30); const r = c.tick();
    row('one with no check at all waits', `0|${NOTHING}|11`, `${r.rc}|${nothing(c)}|${c.waiting()}`);
    says('...and line says why', c.run(['line']).all, 'it has no check at all');
    c.set(x => { x.prs[11].own = [{ name: 'lint', run: 8002, says: 'SUCCESS' }, { name: 'e2e', run: 8003, says: '' }]; }); c.tick();
    row('...nothing required and one of its checks still going: it waits', NOTHING, nothing(c));
    c.set(x => { x.prs[11].own[1].says = 'SUCCESS'; }); c.tick();
    row('...all of them passed: merged', '11', c.landed());
    const b = lined({ 11: { 'shared.txt': 'eleven\n' } }, { pr: { 11: { own: own('SUCCESS') } } });
    b.add(11); b.git('checkout', '-q', '-B', 'tmp', 'origin/staging'); write(`${b.repo}/shared.txt`, 'two\n'); b.git('commit', '-qam', 'shared'); b.git('push', '-q', 'origin', 'tmp:staging'); b.git('checkout', '-q', 'staging');
    b.age(30);
    row('one that conflicts is returned', `returned 11|${NOTHING}`, `${what(b.tick().recs)}|${nothing(b)}`);
    const f = lined({ 11: { a: '1' } }, { pr: { 11: { own: own('SUCCESS'), status: 'BLOCKED' } } });
    f.add(11); f.age(30); f.tick();
    row('one GitHub would block waits, and --admin is not reached for', `${NOTHING}|11`, `${nothing(f)}|${f.waiting()}`);
  },
  // Its own red, in a batch and alone: re-run once, then held against the base, as a batch's is.
  lineOwnRed() {
    const m = lined(FOUR, DONE);
    m.add(11, 12, 13, 14);
    m.own(12, 'FAILURE', 'pr-text');
    const t = m.tick();
    row("a check of its own that fails after the add: its failed jobs are re-run, and it is not in the batch", '|1|no', `${what(t.recs)}|${m.calls('run', 'rerun').length}|${(m.drafts()[0] || { body: '#12 at' }).body.includes('#12 at') ? 'yes' : 'no'}`);
    const recs = m.over();
    row('...still red after that, it is returned, and the others go in', 'merged 11, merged 13, merged 14, returned 12|11 13 14', `${what([...recs, ...m.tick().recs])}|${m.landed()}`);
    const a = lined({ 11: { a: '1' } }, { ...DONE, base: ['broken.txt'] });
    a.add(11); a.own(11, 'FAILURE'); a.age(30);
    row('alone and red on what the base is red on: not returned', 'base-red -|11', `${what([a.tick(), a.tick(), a.tick()].flatMap(t => t.recs))}|${a.waiting()}`);
  },
  lineFork() {
    const m = lined(FOUR, { ...DONE, pr: { 12: { fork: true } } });
    says('line: one from a fork is told that it waits for a person', m.add(11, 12, 13, 14).all, '#12', 'comes from a fork', 'waits for a person');
    const t = m.tick();
    row('...it leaves the line for a person, and nothing of it is run', 'person 12|no', `${what(t.recs)}|${m.drafts().some(d => d.body.includes('#12 at')) ? 'yes' : 'no'}`);
    m.age(30); m.over(); m.tick();
    row('...nor fetched, nor merged, while the others go in', '11 13 14|0', `${m.landed()}|${exec('git', ['-C', `${m.dirs()[0]}/clone`, 'cat-file', '-e', m.gh().prs[12].last]).rc === 0 ? 1 : 0}`);
    says('...line lists it', m.run(['line']).all, 'waiting for a person:', '#12 comes from a fork');
  },
  lineClash() {
    const m = lined({ 11: { 'left.txt': '1' }, 12: { 'right.txt': '1' } }, DONE);
    m.add(11, 12); m.age(30);
    const recs = m.over();
    row('line: two that fail only together are both returned', `returned 11, returned 12|${NOTHING}`, `${what(recs)}|${nothing(m)}`);
    row('...each told about the other', '12 11', recs.map(r => r.with?.join()).join(' '));
    m.git('fetch', '-q', 'origin'); m.push('feat/12', 'bad-12');
    m.add(11, 12); m.age(30);
    row('...a later red of one of them is its first', 'returned 12', what(m.over()));
  },
  lineClashFar() {
    const m = lined({ 11: { a: '1' }, 12: { 'left.txt': '1' }, 13: { 'right.txt': '1' }, 14: { d: '1' } }, DONE);
    m.add(11, 12, 13, 14);
    const recs = m.over(20);
    row('line: two that clash from different halves are found, and no other is returned', 'returned 12, returned 13', what(recs));
    m.age(30); m.over();
    row('...and the others go in', '11 14', m.landed());
  },
  lineBlind() {
    const m = lined(FOUR);
    m.add(11, 12, 13, 14);
    // The checkout's hooks, and those a person has set for every repository of theirs.
    const H = `${m.w}/hooks`; write(`${H}/pre-push`, `#!/bin/sh\necho ran >> "${m.w}/pushed"\n`, 0o755); m.git('config', 'core.hooksPath', H);
    write(`${m.w}/gitconfig`, `${fs.readFileSync(`${dir}/gitconfig`, 'utf8')}[core]\n hooksPath = ${H}\n`);
    const mine = { GIT_CONFIG_GLOBAL: `${m.w}/gitconfig` };
    fs.chmodSync(m.repo, 0o000);
    try {
      const shut = exec('ls', [m.repo]).rc !== 0;
      m.tick(mine); m.phase('done'); for (let i = 0; i < 4; i++) m.tick(mine);
      row("line, the project's folder unreadable: four still end merged", 'yes|11 12 13 14', `${shut || process.getuid() === 0 ? 'yes' : 'no'}|${m.landed()}`);
    } finally { fs.chmodSync(m.repo, 0o755); }
    row('...and no hook of the checkout ran', 'no', fs.existsSync(`${m.w}/pushed`) ? 'yes' : 'no');
  },
  lineOut() {
    const m = lined(FOUR);
    m.add(11, 12, 13, 14); m.tick();
    const o = m.run(['out', 12]);
    row('out takes one out', '0|11 13 14', `${o.rc}|${m.waiting()}`);
    m.phase('done'); m.tick();
    row('...while it is tested: nothing is merged on that run', NOTHING, nothing(m));
    m.age(30); m.over();
    row('...and the others go in without it', '11 13 14', m.landed());
    row('...one that is not there is said', '1', m.run(['out', 12]).rc);
    // What changes between two merges is asked again before each.
    const v = lined({ ...FOUR, 15: { e: '1' } }, { gh: { phase: 'done', moves: { 11: ['refs/heads/feat/12', 'refs/heads/feat/15'] } } });
    v.add(11, 12, 13, 14); const mv = [v.tick(), v.tick()].flatMap(t => t.recs);
    row('a head that moves between two merges: what is in stays in, and the rest is not merged on that run', 'merged 11, returned 12|11|13 14', `${what(mv)}|${v.landed()}|${v.waiting()}`);
    const q = lined(FOUR); q.add(11, 12, 13, 14); q.tick(); q.set(x => { x.prs[13].status = 'BLOCKED'; }); q.phase('done'); q.tick();
    row('one GitHub would block by the time it is green stops before the first merge', NOTHING, nothing(q));
    q.over();
    row('...and the others go in without it, with no --admin', '11 12 14|13|0', `${q.landed()}|${q.waiting()}|${q.calls('pr', 'merge').filter(c => c.args.includes('--admin')).length}`);
    const s = lined({ 11: { a: '1' }, 12: { b: '1' }, 13: { c: '1' }, 14: { d: '1' } }, { gh: { phase: 'done', stranger: 11 } });
    s.add(11, 12, 13, 14); s.over();
    row("line: somebody else's commit between two merges: the rest is tested again, then merged", '11 12 13 14|2', `${s.landed()}|${Object.keys(s.gh().runs).length}`);
  },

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
    joined('a PR GitHub would block stops the merge before the first one, not halfway, naming it and the way on',
      ['stopped', `1|${NOTHING}`, `${s.rc}|${nothing(m)}`], ['said', 'yes', has(s.all, '#12 (BLOCKED)', `fleet-batch step ${g.id} --admin`)]);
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
    const bare = { was: nothing(m), ...m.run(['step', g.id]) };
    joined('a check of its own that failed since: --admin merges nothing, and says so; without it the caller is not sent to --admin',
      ['with --admin', `1|${NOTHING}`, `${s.rc}|${bare.was}`],
      ['names the PR, the check and the way on', 'yes', has(s.all, '#12 has a failed check of its own: pr-text', 'merged: none. Not merged: #11 #12 #13', 'Fix it, or re-run it')],
      ['without --admin it says that', 'yes', has(bare.all, '#12 has a failed check of its own: pr-text')],
      ['and no word of --admin', 'yes', bare.all.includes(`step ${g.id} --admin`) ? `no: ${bare.all.trim()}` : 'yes']);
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
    joined('a check of its own that fails between two merges stops at that PR, saying which are in and which are not',
      ['stopped', '1|11|11', `${s.rc}|${h.landed()}|${h.merged()}`], ['said', 'yes', has(s.all, '#12 has a failed check of its own: pr-text', 'merged: #11 (', 'Not merged: #12 #13')]);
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
    joined('the gate on and no PASS: refused, nothing pushed, saying so', ['refused', REFUSED, refused(r)], ['said', 'yes', has(r.all, 'No review is recorded for this PR')]);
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
    joined('no guard to ask: refused, nothing pushed, saying so', ['refused', '1|', `${r.rc}|${m.branches()}`], ['said', 'yes', has(r.all, 'the merge guard could not be asked')]);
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
    row('...and before the merge line, which asks nobody again', 'confirm confirm ok', `${j('fleet-batch add 11')} ${j('fleet-batch tick')} ${j('fleet-batch line')}`);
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
    const ran = fs.existsSync(`${m.w}/pushed`) ? fs.readFileSync(`${m.w}/pushed`, 'utf8').trim() : 'never';
    write(`${m.w}/no-push`, '');
    const no = m.go(11, 12);
    joined('...its pre-push hook does run, in the checkout, and its no is a no, in its words',
      ['ran in', m.repo, ran], ['its no', '1|1', `${no.rc}|${m.drafts().length}`], ['in its words', 'yes', has(no.all, 'a withheld name', 'Nothing was merged')]);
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
