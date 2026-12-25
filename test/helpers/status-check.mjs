#!/usr/bin/env node
// status-check — the Status page's readings and rules, with no server and no browser.
//
//     node test/helpers/status-check.mjs [root]     # "name <US> want <US> got" rows
//
// `root` is a checkout whose lib/ is asked; it defaults to this one. A copy with one line broken is
// how each row was watched red.
//
// GITHUB IS A STAND-IN, TWICE. The paging, the bound and the cache are driven through the reader's own
// `run`, on a clock this file moves, so a repo of thousands of pull requests costs nothing and what was
// ASKED is a list to count. The ways gh fails are driven through a real executable called `gh` on PATH,
// printing what the real one was seen to print and exiting as it exits: what tells signed out from no
// access is the shape of that answer, and an injected function would only prove this file agrees with itself.
import './isolated.mjs';
import { rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..'));
const lib = (f) => import(pathToFileURL(path.join(ROOT, 'lib', f)).href);
const T = fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'status-check.'));
const US = '\x1f', rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got === undefined ? null : got));
const finish = (code) => { console.log(rows.join('\n')); try { rmDir(T); } catch {} process.exit(code); };
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); finish(1); });
process.on('unhandledRejection', (e) => { console.error(String(e && e.stack || e)); finish(1); });

const G = await lib('gh-prs.mjs'), R = await lib('status-rows.mjs'), S = await lib('status.mjs');
const NOW = Date.UTC(2026, 2, 5, 12), MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
const iso = (ms) => new Date(ms).toISOString();
const settled = async (r) => { for (let i = 0; i < 400 && !r.idle(); i++) await new Promise(f => setTimeout(f, 5)); };

// ── a repo on the stand-in: `prs` merged ones, newest change first, a page of 100 at a time ──
function repo({ prs = [], open = [], main = 'SUCCESS', total, production = [], deployments = [] } = {}) {
  const asked = [];
  const run = async (name, cursor) => {
    asked.push(`${name}@${cursor || 0}`);
    const at = Number(cursor || 0), nodes = prs.slice(at, at + 100);
    return { repo: {
      ...(cursor ? {} : {
        defaultBranchRef: { name: 'main', target: { committedDate: iso(NOW - HOUR), statusCheckRollup: main && { state: main } } },
        open: { totalCount: total ?? open.length, nodes: open.map(([number, ci]) => ({ number, title: `change ${number}`, createdAt: iso(NOW - number * HOUR), commits: { nodes: [{ commit: { statusCheckRollup: ci && { state: ci } } }] } })) },
        production: { nodes: production }, deployments: { nodes: deployments } }),
      merged: { pageInfo: { hasNextPage: at + 100 < prs.length, endCursor: String(at + 100) }, nodes } } };
  };
  return { asked, run };
}
// n pull requests merged `every` ms apart, the newest `from` ago, each open for `took`.
const merged = (n, every, { from = 0, took = 2 * HOUR, first = 1 } = {}) => Array.from({ length: n }, (_, i) => {
  const at = NOW - from - i * every;
  return { number: first + n - i, createdAt: iso(at - took), mergedAt: iso(at), updatedAt: iso(at) };
});
const readAll = async (r, opt = {}) => (await G.readRepo('acme/api', { run: r.run, now: () => NOW, ...opt })).data;

// ── WHICH REPO ──────────────────────────────────────────────────────────────────────────
is('a GitHub remote is its owner and name, however it is spelled', 'acme/api acme/api acme/api acme/api acme/a.b',
   ['git@github.com:acme/api.git', 'https://github.com/acme/api', 'ssh://git@github.com/acme/api.git', 'ssh://git@ssh.github.com:443/acme/api.git', 'https://x@github.com/acme/a.b.git'].map(G.githubRepo).join(' '));
is('...through an ssh alias for a second account too', 'acme/api acme/api', ['git@github-work:acme/api.git', 'git@github.com-work:acme/api.git'].map(G.githubRepo).join(' '));
is('another forge is not GitHub, whatever its owner and name', '|||', ['git@gitlab.com:acme/api.git', 'https://github.example.com/acme/api', '/srv/git/acme/api.git', ''].map(G.githubRepo).join('|'));
{
  const main = path.join(T, 'acme-api'), wt = path.join(T, 'acme-api-fix'), home = path.join(T, 'home'), deep = path.join(home, 'notes', 'scratch');
  const cfg = (u) => `[core]\n\tbare = false\n[remote "upstream"]\n\turl = git@github.com:other/api.git\n[remote "origin"]\n\turl = ${u}\n\tfetch = +refs/heads/*\n`;
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'fix'), { recursive: true }); fs.mkdirSync(path.join(main, 'packages', 'web'), { recursive: true });
  fs.writeFileSync(path.join(main, '.git', 'config'), cfg('git@github.com:acme/api.git'));
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'fix', 'commondir'), '../..\n');
  fs.mkdirSync(wt); fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'fix')}\n`);
  fs.mkdirSync(path.join(home, '.git'), { recursive: true }); fs.writeFileSync(path.join(home, '.git', 'config'), cfg('git@github.com:you/dotfiles.git')); fs.mkdirSync(deep, { recursive: true });
  is('origin is read from the checkout, from a worktree of it and from a folder in it', 'acme/api acme/api acme/api', [main, wt, path.join(main, 'packages', 'web')].map(d => G.githubRepo(G.originOf(d, home))).join(' '));
  is('...and never from the home folder\'s own repo', '', G.originOf(deep, home));
}

// ── ONE READ, AND ITS BOUND ─────────────────────────────────────────────────────────────
{
  const r = repo({ prs: [...merged(130, HOUR, { from: HOUR }), ...merged(200, HOUR, { from: 60 * DAY })] });
  const d = await readAll(r), n = G.prNumbers(d, NOW);
  is('a read goes back eight weeks and stops there', 'acme/api@0 acme/api@100', r.asked.join(' '));
  is('...and counts what was merged inside them, no more', '130 exact', `${n.merged} ${n.more ? 'at least' : 'exact'}`);
  is('...by week, the last one ending now', '130 last', `${n.weeks.reduce((a, b) => a + b, 0)} ${n.weeks[7] > 0 && n.weeks.length === 8 ? 'last' : n.weeks}`);
}
{
  // 999 of them is a repo with 999 of them. The count that is short is the one that stopped with more to read.
  const all = await readAll(repo({ prs: merged(999, HOUR) }));
  is('a count just under ten pages is a count', '999 exact', `${G.prNumbers(all, NOW).merged} ${G.prNumbers(all, NOW).more ? 'at least' : 'exact'}`);
  const r = repo({ prs: merged(1000, HOUR) }), d = await readAll(r, { maxPages: 3 }), n = G.prNumbers(d, NOW);
  is('THE CAP: a read that stops at its page limit says at least', '300 at least', `${n.merged} ${n.more ? 'at least' : 'exact'}`);
  is('...after that many pages and not one more', 3, r.asked.length);
  // The bound is a moment: with the window past it, everything in the window was read.
  const later = NOW + 50 * DAY;
  is('...until the eight weeks no longer reach what was left unread', false, G.prNumbers(d, later).more);
  is('...and what has left the window is not counted, held or not', true, G.prNumbers(d, later).merged < 300 && G.prNumbers(d, later).merged > 0);
  is('...and the real limit is past a thousand', true, G.MAX_PAGES * G.PAGE > 1000);
}
{
  const open = [[7, 'SUCCESS'], [5, 'FAILURE'], [4, 'ERROR'], [3, 'PENDING'], [2, null]];
  const n = G.prNumbers(await readAll(repo({ open, total: 90, main: 'FAILURE' })), NOW);
  is('open ones are GitHub\'s own total, by what CI says of each', '90 red 2 running 1 green 1 none 1', `${n.open.total} red ${n.open.red} running ${n.open.running} green ${n.open.green} none ${n.open.none}`);
  is('...marked as more than were read, so the red ones are at least', true, n.open.more);
  is('...with the first red one named, and the main branch\'s own CI', '5 change 5 main red', `${n.open.first_red?.n} ${n.open.first_red?.title} ${n.main.name} ${n.main.ci}`);
  is('a branch with no checks has none, and is not green', 'none', G.prNumbers(await readAll(repo({ main: null })), NOW).main.ci);
}
{
  const prs = [3, 1, 40].map((h, i) => merged(1, 0, { from: i * HOUR, took: h * HOUR, first: i * 10 })[0]);
  is('how long one takes is the median, which one slow one does not move', 3 * 3600, G.prNumbers(await readAll(repo({ prs })), NOW).median);
  const none = G.prNumbers(await readAll(repo({})), NOW);
  is('a repo with none merged has 0 of them, and no time to merge', '0 null', `${none.merged} ${none.median}`);
  is('...and a repo not read has no numbers at all', null, G.prNumbers(null, NOW));
}
{
  const at = (h) => iso(NOW - h * HOUR), d = (environment, h, state) => ({ environment, createdAt: at(h), latestStatus: state && { state } });
  const f = async (o) => { const x = (await readAll(repo(o))).deploy; return x ? `${(NOW - x.at) / HOUR}h ${x.ok}` : 'none'; };
  is('the last deploy on GitHub is a production one, never a preview', '9h true', await f({ production: [d('Production', 9, 'INACTIVE')], deployments: [d('Preview', 1, 'SUCCESS')] }));
  is('...a production by another name too, and a failed one says so', '2h false', await f({ production: [d('Production', 9, 'SUCCESS')], deployments: [d('Production – web', 2, 'FAILURE')] }));
  is('...one still running is neither, and none is none', '1h null none', `${await f({ production: [d('production', 1, 'IN_PROGRESS')] })} ${await f({})}`);
}

// ── THE READER: ONE READ FOR EVERYBODY, EVERY FIVE MINUTES ──────────────────────────────
{
  let clock = NOW;
  const r = repo({ prs: merged(250, HOUR) }), gh = G.createReader({ run: r.run, now: () => clock });
  is('before anything is read a repo is being read, with nothing to show', 'reading null', (() => { gh.ask(['acme/api']); const g = gh.get('acme/api'); return `${g.state} ${g.data}`; })());
  gh.ask(['acme/api', 'acme/api']); gh.ask(['acme/api']);
  await settled(gh);
  is('three looks at once, two of them from other people, are one read', 3, r.asked.length);
  is('...and then it is there', 'ok 250', `${gh.get('acme/api').state} ${gh.get('acme/api').data.merged.size}`);
  clock += 5 * MIN - 1; gh.ask(['acme/api']); await settled(gh);
  is('a look inside five minutes asks GitHub nothing', 3, r.asked.length);
  clock += 1; gh.ask(['acme/api']); await settled(gh);
  is('...and the first one after them asks for one page, not for all of it again', 4, r.asked.length);
  is('...keeping every pull request it had', 250, gh.get('acme/api').data.merged.size);
  clock += 50 * DAY; gh.ask(['acme/api']); await settled(gh);
  is('...until it is out of the eight weeks, when it is let go', true, gh.get('acme/api').data.merged.size < 250);
}
{
  // A page that fails halfway leaves a hole. What came is shown as at least, and the next read starts over.
  let clock = NOW, broken = true;
  const r = repo({ prs: merged(250, HOUR) });
  const gh = G.createReader({ now: () => clock, run: (n, c, ms) => (c === '100' && broken ? { why: 'slow' } : r.run(n, c, ms)) });
  gh.ask(['acme/api']); await settled(gh);
  let g = gh.get('acme/api'), n = G.prNumbers(g.data, clock);
  is('a read cut short shows what came, as at least, and why', 'slow 100 at least', `${g.state} ${n.merged} ${n.more ? 'at least' : 'exact'}`);
  broken = false; clock += 5 * MIN; gh.ask(['acme/api']); await settled(gh);
  g = gh.get('acme/api'); n = G.prNumbers(g.data, clock);
  is('...and the next one reads all of it', 'ok 250 exact', `${g.state} ${n.merged} ${n.more ? 'at least' : 'exact'}`);
  broken = 'all'; const was = g.data.at;
  const bad = G.createReader({ now: () => clock, run: (nm, c, ms) => (broken === 'off' ? { why: 'slow' } : r.run(nm, c, ms)) });
  bad.ask(['acme/api']); await settled(bad); broken = 'off'; clock += 5 * MIN; bad.ask(['acme/api']); await settled(bad);
  g = bad.get('acme/api');
  is('a read that fails later keeps the last good one, with the age it has', 'slow 250 true', `${g.state} ${g.data.merged.size} ${g.data.at === was}`);
}
{
  let clock = NOW, why = 'login'; const asked = [];
  const r = repo({}), gh = G.createReader({ now: () => clock, atOnce: 1, run: async (n, c) => { asked.push(n); return why ? { why } : r.run(n, c); } });
  const three = ['acme/api', 'acme/web', 'acme/tools'];
  gh.ask(three); await settled(gh);
  is('gh signed out is asked once and not once per repo', 1, asked.length);
  is('...and every repo says so', 'login login login', three.map(x => gh.get(x).state).join(' '));
  why = ''; clock += 5 * MIN; gh.ask(three); await settled(gh);
  is('...until it is signed in again', 'ok ok ok', three.map(x => gh.get(x).state).join(' '));
  const one = G.createReader({ now: () => clock, atOnce: 1, run: async (n, c) => (n === 'acme/api' ? { why: 'access' } : r.run(n, c)) });
  one.ask(three); await settled(one);
  is('a repo this login cannot see is that repo\'s alone', 'access ok ok', three.map(x => one.get(x).state).join(' '));
}

// ── THE REAL gh'S WAYS OF SAYING NO ─────────────────────────────────────────────────────
{
  const bin = path.join(T, 'bin'), none = path.join(T, 'none'), args = path.join(T, 'args'); fs.mkdirSync(bin); fs.mkdirSync(none);
  const was = { PATH: process.env.PATH, T: process.env.CLAUDE_FLEET_GH_TIMEOUT };
  const says = async (body, ms = 8000) => { fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${args}'\n${body}\n`, { mode: 0o755 }); return G.ghRun('acme/2048', null, ms); };
  process.env.PATH = `${bin}:${was.PATH}`;
  is('signed out', 'login', (await says("echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4")).why);
  is('a token GitHub refused', 'login', (await says("echo '{\"message\":\"Bad credentials\",\"status\":\"401\"}'; echo 'gh: Bad credentials (HTTP 401)' >&2; exit 1")).why);
  is('the rate limit', 'limited', (await says("echo '{\"errors\":[{\"type\":\"RATE_LIMITED\",\"message\":\"API rate limit exceeded\"}]}'; echo 'gh: API rate limit exceeded' >&2; exit 1")).why);
  is('a repo this login cannot see', 'access', (await says("echo '{\"data\":{\"repository\":null},\"errors\":[{\"type\":\"NOT_FOUND\"}]}'; echo 'gh: Could not resolve to a Repository' >&2; exit 1")).why);
  is('no network', 'error', (await says("echo 'error connecting to api.github.com' >&2; exit 1")).why);
  is('an answer that is not one', 'error', (await says("echo 'hello'")).why);
  const t0 = Date.now(), slow = await says('trap "" TERM; exec sleep 30', 400);
  is('one that never answers is ended', 'slow true', `${slow.why} ${Date.now() - t0 < 8000}`);
  is('one that answers is read', 'main', (await says(`echo '{"data":{"repository":{"defaultBranchRef":{"name":"main"}}}}'`)).repo?.defaultBranchRef.name);
  const sent = fs.readFileSync(args, 'utf8');
  is('the question goes to github.com, with a repo called 2048 as a word', 'true true false', `${/--hostname\ngithub\.com\n/.test(sent)} ${/\n-f\nn=2048\n/.test(sent)} ${/\n-F\n/.test(sent)}`);
  process.env.PATH = none;
  is('no gh here', 'missing', (await G.ghRun('acme/api', null, 2000)).why);
  process.env.PATH = was.PATH;
}

// ── THE ORDER ───────────────────────────────────────────────────────────────────────────
const now = NOW / 1000, day = 86400;
const prs = (o = {}) => ({ at: now, merged: 0, more: false, weeks: Array(8).fill(0), median: null, last: null, main: { name: 'main', ci: 'green', at: 0 }, ...o,
  open: { total: 0, more: false, red: 0, running: 0, green: 0, none: 0, first: null, first_red: null, ...(o.open || {}) } });
const row = (project, o = {}) => ({ project, profile: 'work', repo: `acme/${project}`, github: 'ok', deploy: null, ...o,
  sessions: o.sessions === null ? null : { total: 1, working: [], need: [], last: 0, ...o.sessions }, waiting: { read: true, fresh: 0, older: 0, newest: null, ...o.waiting }, prs: o.prs === null ? null : prs(o.prs) });
const st = (o) => R.stateOf(row('x', o), now);
{
  const list = [
    row('quiet'), row('fine', { prs: { merged: 3 } }), row('old', { waiting: { older: 4 } }), row('pr', { prs: { open: { total: 1 } } }),
    row('work', { sessions: { working: ['w1'] } }), row('red-pr', { prs: { open: { total: 1, red: 1 } } }), row('red-main', { prs: { main: { name: 'main', ci: 'red', at: 0 } } }),
    row('asks', { waiting: { fresh: 1 } }), row('asks-more', { waiting: { fresh: 3 } }), row('blocked', { sessions: { need: ['w1'] } }),
  ];
  is('THE ORDER: waiting, red, working, open PR, old questions, up to date, quiet',
     'blocked:wait asks-more:wait asks:wait red-main:red red-pr:red work:work pr:pr old:old fine:ok quiet:quiet', R.sortRows(list, now).map(r => `${r.project}:${r.state}`).join(' '));
  is('...whatever order they came in', true, JSON.stringify(R.sortRows([...list].reverse(), now)) === JSON.stringify(R.sortRows(list, now)));
  is('what waits on the owner comes before a red one, and red before work', 'wait red', `${st({ waiting: { fresh: 1 }, prs: { open: { total: 1, red: 1 } } })} ${st({ sessions: { working: ['w'] }, prs: { open: { total: 1, red: 1 } } })}`);
  is('checks still running are not red', 'pr', st({ prs: { open: { total: 1, running: 1 } } }));
}
is('quiet is nothing in eight weeks: a commit, a session or a deploy in them is not quiet', 'ok ok ok quiet',
   [{ prs: { main: { name: 'main', ci: 'none', at: now - 50 * day } } }, { sessions: { last: now - 50 * day } }, { deploy: { at: now - 50 * day, ok: true } }, { sessions: { last: now - 57 * day } }].map(st).join(' '));
is('NOT MEASURED IS NOT QUIET: GitHub unread, or the sessions, keeps a project on the page', 'ok ok ok',
   [{ prs: null, github: 'login' }, { prs: null, github: 'reading' }, { sessions: null }].map(st).join(' '));
is('...and a project with no GitHub is quiet on its sessions alone', 'quiet', st({ prs: null, github: 'none', repo: '' }));

// ── THE STRIP ───────────────────────────────────────────────────────────────────────────
{
  const same = { repo: 'acme/api', prs: { open: { total: 3, red: 1 } } };
  const T1 = R.totals(R.sortRows([row('acme-api', same), row('acme-api@vm', same), row('acme-web', { prs: { open: { total: 2 } }, sessions: { working: ['a', 'b'] } }), row('toolbox', { waiting: { fresh: 2 } })], now));
  is('a project on two machines has its pull requests counted once', '5 open 1 red', `${T1.open} open ${T1.red} red`);
  is('...beside how many wait and how many work', '1 2', `${T1.waiting} ${T1.working}`);
  const none = R.totals(R.sortRows([row('acme-api', { prs: null, github: 'login', sessions: null, waiting: { read: null } })], now));
  is('nothing measured is null in the strip, never 0', 'null null null', `${none.waiting} ${none.working} ${none.open}`);
  const part = R.totals(R.sortRows([row('acme-api', { prs: { open: { total: 2 } } }), row('acme-web', { prs: null, github: 'slow', sessions: null }), row('scratch', { prs: null, github: 'none', repo: '' })], now));
  is('a total with a gap says how much of it was read', 'open 1 of 2, working 2 of 3', `open ${part.open_read} of ${part.open_of}, working ${part.working_read} of ${part.working_of}`);
}

// ── THIS MACHINE'S REPORT ───────────────────────────────────────────────────────────────
{
  const proj = (name, profile = 'work') => { const cfg = path.join(T, profile); fs.mkdirSync(path.join(cfg, 'fleet'), { recursive: true }); return { name, profile, cfg, path: path.join(T, name), sock: profile === 'work' ? `cf-${name}` : `cf-${profile}-${name}` }; };
  const list = [proj('acme-api'), proj('acme-web'), proj('acme-api', 'personal'), proj('scratch')];
  const log = path.join(T, 'work', 'fleet', 'know.jsonl'), put = (...e) => fs.appendFileSync(log, e.map(x => JSON.stringify({ v: 1, machine: 'laptop', profile: 'work', src: {}, ...x })).join('\n') + '\n');
  const H = (h) => NOW - h * HOUR;
  put({ id: 'a', t: H(9), kind: 'deploy', project: 'acme-api', f: { target: 'prod', ok: true } }, { id: 'b', t: H(5), kind: 'turn.end', project: 'acme-api', f: { deploys: [{ target: 'prod', ok: true }] } },
    { id: 'c', t: H(1), kind: 'turn.end', project: 'acme-api', f: { deploys: [] } }, { id: 'd', t: H(2), kind: 'deploy', project: 'acme-web', priv: 'private', f: { ok: true } });
  const dep = (sock) => { const d = S.lastDeploys(list).get(sock); return d ? `${(now - d.at) / 3600}h ${d.ok}` : 'none'; };
  is('the last deploy is the newest the fleet saw, recorded or run in a turn', '5h true', dep('cf-acme-api'));
  is('...of that profile\'s project, not of another\'s with its name', 'none', dep('cf-personal-acme-api'));
  is('...and one the memory keeps private is not on the page', 'none', dep('cf-acme-web'));
  put({ id: 'e', t: H(3), kind: 'deploy', project: 'acme-api', f: { ok: false } });
  is('...one written since is seen, and a failed one is failed', '3h false', dep('cf-acme-api'));
  // The log is read on from where the last read ended: a line already passed is not read again.
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace(String(H(9)), String(H(0)))); put({ id: 'g', t: H(8), kind: 'deploy', project: 'acme-api', f: { ok: true } });
  is('...reading on from there, not from the start of a log of megabytes', '3h false', dep('cf-acme-api'));
  put({ id: 'f', t: H(0), kind: 'forget', project: '', f: { target: 'e' } });
  is('...and one forgotten is gone', '5h true', dep('cf-acme-api'));
  fs.writeFileSync(path.join(T, 'work', 'fleet', 'cf-acme-api.know'), 'private\n');
  is('...and so is a project whose memory is private now', 'none', dep('cf-acme-api'));
  fs.rmSync(path.join(T, 'work', 'fleet', 'cf-acme-api.know'));

  const gh = { asked: [], ask(r) { this.asked.push(...r); }, get: (r) => (r === 'acme/api' ? { state: 'ok', data: { at: NOW - 4 * MIN, merged: new Map(), unread: 0, total: 0, open: [], main: null, deploy: { at: NOW - HOUR, ok: true } } } : { state: 'login', data: null }) };
  const digest = { at: now - 20, json: { projects: [{ name: 'acme-api', profile: 'work', sock: 'cf-acme-api', sessions: [{ name: 'w1', status: 'working', ts: now - 60 }, { name: 'w2', status: 'need-you', ts: now - 90 }] }, { name: 'acme-web', profile: 'work', sock: 'cf-acme-web', sessions: [] }] } };
  const items = [{ project: 'acme-api', profile: 'work', text: 'ship it?', since: now - day }, { project: 'acme-api', profile: 'work', text: 'an older one', since: now - 9 * day }, { project: 'acme-api', profile: 'personal', text: 'the other profile', since: now - day }];
  const rep = S.statusReport({ list, digest, items, led: new Set(['cf-acme-api', 'cf-acme-web']), gh, now, repoOf: (t) => ({ 'acme-api': 'acme/api', 'acme-web': 'acme/web' })[t.name] || '' });
  const by = (n, p = 'work') => rep.rows.find(r => r.project === n && r.profile === p);
  is('a row has its own sessions, by state', 'w1 w2 2', `${by('acme-api').sessions.working} ${by('acme-api').sessions.need} ${by('acme-api').sessions.total}`);
  is('...and its own questions, a fresh one apart from an old one, the newest quoted', '1 1 ship it?', `${by('acme-api').waiting.fresh} ${by('acme-api').waiting.older} ${by('acme-api').waiting.newest.text}`);
  is('...and the other profile\'s project of the same name has its own', '1 the other profile', `${by('acme-api', 'personal').waiting.fresh} ${by('acme-api', 'personal').waiting.newest.text}`);
  is('a project with no session has 0 of them; one the digest did not have was not read', '0 null', `${by('acme-web').sessions.total} ${by('scratch').sessions}`);
  is('a project with no lead has no list to read', 'true false', `${by('acme-web').waiting.read} ${by('scratch').waiting.read}`);
  is('GitHub\'s deploy is the last one when it is newer than the fleet\'s', 'github', by('acme-api').deploy.from);
  is('a repo that could not be read has no numbers and says why; no repo is not a failure', 'login null none null', `${by('acme-web').github} ${by('acme-web').prs} ${by('scratch').github} ${by('scratch').prs}`);
  is('only the repos of the projects listed are asked about', 'acme/api acme/web', [...new Set(gh.asked)].filter(Boolean).join(' '));
  is('each kind of number has its age here', `${now - 20} ${now} ${now - 240} login`, `${rep.read.sessions} ${rep.read.waiting} ${rep.read.github.at} ${rep.read.github.why}`);
  const blind = S.statusReport({ list, digest: null, items: [], led: null, gh, now, repoOf: () => '' });
  is('no digest and no ledger is not measured, on every row', 'null null | null null', `${blind.rows[0].sessions} ${blind.rows[0].waiting.read} | ${blind.read.sessions} ${blind.read.waiting}`);
}
{
  let clock = now;
  const o = { wait: 20, now: () => clock }, dig = (at) => ({ at, projects: [] });
  is('the digest is the one just read', now, (await S.digestSoon(Promise.resolve(dig(now)), o))?.at);
  const t0 = Date.now(), late = await S.digestSoon(new Promise(r => setTimeout(() => r(null), 3000).unref()), o);
  is('...a slow one is not waited for: the last answers, with its own age', `${now} true`, `${late?.at} ${Date.now() - t0 < 1500}`);
  is('...and so does one that failed', now, (await S.digestSoon(Promise.resolve(null), o))?.at);
  clock += 181;
  is('...for three minutes, and then the sessions were not read', null, await S.digestSoon(Promise.resolve(null), o));
}

// ── PAIRED MACHINES ─────────────────────────────────────────────────────────────────────
{
  const local = { at: now, rows: [row('acme-api')], read: { sessions: now } };
  const vm = (status, json) => ({ key: 'vm', label: 'vm', last_seen: now - 3 * 3600, status, json });
  const said = (m) => m.machines.map(x => `${x.label}:${x.state}`).join(' ');
  const theirs = { ok: true, rows: [row('acme-api', { waiting: { fresh: 1 } }), row('toolbox')], machines: [{ key: '', self: true, read: { sessions: now - 5 } }] };
  let m = R.mergeStatus(local, [vm(200, theirs)], 'laptop');
  is('a paired machine\'s projects join these, in one order, at their own address', 'acme-api@vm:vm acme-api:laptop toolbox@vm:vm', m.rows.map(r => `${r.project}:${r.host}`).join(' '));
  is('...with the ages it gave for its own numbers', now - 5, m.machines[1].read.sessions);
  is('...and no machine named as missing', 'laptop:ok vm:ok', said(m));
  is('AN OFFLINE ONE is away, and the page is this machine\'s rows', 'laptop:ok vm:away acme-api', `${said(m = R.mergeStatus(local, [vm(0, null)], 'laptop'))} ${m.rows.map(r => r.project)}`);
  is('...with when it was last seen', now - 3 * 3600, m.machines[1].last_seen);
  is('AN OLDER ONE that does not know the question is old, not away', 'laptop:ok vm:old', said(R.mergeStatus(local, [vm(403, { ok: false })], 'laptop')));
  is('...one that no longer accepts the pairing is away; one that failed, or answered something else, failed', 'vm:away vm:failed vm:failed vm:failed',
     [vm(401, {}), vm(500, {}), vm(200, { ok: true }), vm(200, { rows: [{ project: 'x', sessions: {} }] })].map(a => said(R.mergeStatus(local, [a], 'laptop')).split(' ')[1]).join(' '));
  is('with nothing paired no row names a machine', 'undefined 1', `${(m = R.mergeStatus(local, null, 'laptop')).rows[0].host} ${m.machines.length}`);
}
finish(0);
