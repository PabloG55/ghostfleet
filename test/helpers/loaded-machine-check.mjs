#!/usr/bin/env node
// loaded-machine-check — what fleet-serve does when a machine is overloaded: its own, and a paired one.
//
//     node test/helpers/loaded-machine-check.mjs own|paired|asleep|waking|late|kept [root]     # "name <US> want <US> got" rows
//
// Parts with a daemon each and nothing in common, so the suite runs them at the same time: `own` is this
// machine loaded, `paired` the other one. The other four are what a paired machine costs the lists of this
// one: `asleep` takes connections and never answers, `waking` is that but for ten seconds in each minute,
// `late` answers, in 3 s or in 1.2, and `kept` is who may be shown what it said before. `root` is a checkout whose bin/, mcp/, lib/
// and mods/ are run; it defaults to this one. Pointing it at a `git archive` of staging is how the
// rows were watched red.
//
// NOTHING HERE IS LOAD. An overloaded machine is scripted, so a row fails for its own reason and not
// because the runner was busy:
//   - fleet-digest and fleet-grid are stubs that print what a file says, and the digest's file holds
//     the very text the dispatch hands over when the real one hits its limit;
//   - a spawn the system refuses for want of memory is THROWN by child_process at the call. A module
//     loaded before the daemon throws the same for the commands named in a file;
//   - the paired machines are servers in this process. `slow` answers everything but the reads it is
//     told to hold, `asleep` stops answering anything, `off` closes its port;
//   - the daemon's clock can be moved on, so "the last good answer is ninety seconds old" costs
//     nothing. Its timers are real, so a read that runs out of time takes the time it takes.
import './isolated.mjs';
import { rmDir } from './reap.mjs';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Authenticator, request } from './serve-client.mjs';
import { serveUp, exited, stopChild } from './serve-up.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HALF = process.argv[2];
if (!['own', 'paired', 'asleep', 'waking', 'late', 'kept'].includes(HALF)) { console.error('usage: loaded-machine-check.mjs own|paired|asleep|waking|late|kept [root]'); process.exit(2); }
const SRC = path.resolve(process.argv[3] || path.join(HERE, '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const T = fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'loaded.'));
if (!process.env.TMUX_TMPDIR) { process.env.TMUX_TMPDIR = path.join(T, 'tx'); fs.mkdirSync(process.env.TMUX_TMPDIR, { mode: 0o700 }); }
let kid = null;
function finish(code = 0) {
  try { if (kid) process.kill(kid.pid, 'SIGKILL'); } catch {}
  console.log(rows.join('\n'));
  try { rmDir(T); } catch {}
  process.exit(code);
}
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); finish(1); });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── the runtime: this checkout's daemon over scripted commands ───────────────────────
const RT = path.join(T, 'rt'), SAY = path.join(T, 'say');
fs.mkdirSync(SAY);
const say = (what, text) => fs.writeFileSync(path.join(SAY, what), text);
for (const d of ['bin', 'mcp', 'lib']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
fs.mkdirSync(path.join(RT, 'web'), { recursive: true });
fs.cpSync(path.join(SRC, 'web', 'index.html'), path.join(RT, 'web', 'index.html'));
fs.mkdirSync(path.join(RT, 'mods', 'ghostfleet'), { recursive: true });
fs.cpSync(path.join(SRC, 'mods', 'ghostfleet', 'hooks'), path.join(RT, 'mods', 'ghostfleet', 'hooks'), { recursive: true });
fs.writeFileSync(path.join(RT, 'bin', 'fleet-digest'), '#!/bin/sh\ncat "$LM_SAY/digest"\n', { mode: 0o755 });
fs.writeFileSync(path.join(RT, 'bin', 'fleet-update'), '#!/bin/sh\ncat "$LM_SAY/update"\n', { mode: 0o755 });
fs.writeFileSync(path.join(RT, 'bin', 'fleet-tab'), '#!/bin/sh\necho _term-acme-api\n', { mode: 0o755 });
// The grid answers AFTER the digest, as on a real machine with a few fleets: the list asks for the
// digest first and gets to it last, and what comes in between is what this is about.
fs.writeFileSync(path.join(RT, 'bin', 'fleet-grid.mjs'), `#!/usr/bin/env node
import fs from 'node:fs';
if (!process.argv.includes('--json')) { process.stderr.write('stub grid: refusing to be interactive\\n'); process.exit(2); }
setTimeout(() => process.stdout.write(fs.readFileSync(process.env.LM_SAY + '/grid', 'utf8'), () => process.exit(0)), 700);
`, { mode: 0o755 });
const BEFORE = path.join(T, 'before.cjs');
fs.writeFileSync(BEFORE, `
const cp = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
const said = (f) => { try { return fs.readFileSync(path.join(process.env.LM_SAY, f), 'utf8').trim(); } catch { return ''; } };
const clock = Date.now.bind(Date);
Date.now = () => clock() + (Number(said('clock')) || 0);
for (const k of ['execFile', 'spawn']) {
  const was = cp[k];
  cp[k] = function (file, ...a) {
    if (said('no-memory').split(' ').includes(path.basename(String(file)))) throw Object.assign(new Error('spawn ENOMEM'), { code: 'ENOMEM', errno: -12, syscall: 'spawn' });
    return was.call(this, file, ...a);
  };
  Object.defineProperties(cp[k], Object.getOwnPropertyDescriptors(was));
}
require('node:module').syncBuiltinESMExports();
`);
const GRID = JSON.stringify({ project: 'x', counts: {}, cards: [{ name: 'w1', status: 'working' }], free_worktrees: [] });
const DIGEST = JSON.stringify({ projects: ['acme-api', 'toolbox'].map(n => ({ name: n, profile: 'work', sock: `cf-${n}`, sessions: [{ name: 'w1', status: 'working', ts: 1 }] })) });
say('grid', GRID); say('digest', DIGEST); say('no-memory', ''); say('clock', '0');
// Checked long ago, so the next read refreshes it behind the answer instead of waiting for it.
say('update', 'kind=git\ncurrent=1\nlatest=1\nbehind=0\navailable=0\nwhy=uptodate\nchecked=1\n');

// ── the paired machines ──────────────────────────────────────────────────────────────
async function machine(key) {
  const m = { key, id: crypto.randomBytes(18).toString('base64url'), hold: () => false, hits: [], times: [], projects: ['acme-web'], delay: 0, say: () => null };
  m.srv = http.createServer(async (req, res) => {
    const p = req.url.split('?')[0], who = String(req.headers['x-fleet-on-behalf'] || '');
    m.hits.push(p); m.times.push({ p, who, at: Date.now() });
    req.resume();
    if (m.hold(p)) return;                       // the connection stays open and nothing is said on it
    const own = m.say(p, who, req.url);       // read when it is asked, and sent when it is ready
    const wait = typeof m.delay === 'function' ? m.delay(req.method, req.url) : m.delay;
    if (wait) await sleep(wait);
    const json = (j) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (own) { res.writeHead(own.status || 200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(own.json)); }
    if (p === '/healthz') { res.writeHead(200); return res.end('ok\n'); }
    if (p === '/api/projects') return json({ home: '/home/x', projects: m.projects.map(n => ({ name: n, profile: 'work', path: `/home/x/${n}`, agent: 'claude', sock: `cf-${n}`, live: 1, sessions: { need: 0, working: 1, parked: 0, total: 1 } })) });
    if (p === '/api/waiting') return json({ ok: true, items: [{ project: 'acme-web', session: 'master', key: 'k', id: '1', state: 'question', text: `what ${key} asks`, at: 1, since: 1 }] });
    if (p === '/api/ghosts') return json({ ok: true, project: 'ghosts', ghosts: [{ slug: `${key}-ghost`, name: key }] });
    if (p === '/api/secrets') return json({ ok: true, pending: [{ id: 's1', name: 'API_KEY', why: 'a deploy', session: 'w1', sock: 'cf-acme-web', at: 1, status: 'pending' }], secrets: [] });
    if (p === '/api/logins') return json({ ok: true, items: [{ id: 'l1', kind: 'mcp', project: 'acme-web', session: 'w1', sock: 'cf-acme-web', status: 'pending' }], stopped: [], disk: [] });
    if (p === '/api/usage') return json({ ok: true, enabled: true, profiles: [{ profile: 'work', accounts: [] }] });
    if (p === '/api/status') return json({ ok: true, at: 1, machines: [{ key: '', self: true, state: 'ok', read: {} }], rows: [{ project: 'acme-web', profile: 'work', repo: '', sessions: { total: 1, working: ['w1'], need: [], last: 1 }, waiting: { read: true, fresh: 0, older: 0, newest: null }, github: 'none', prs: null, deploy: null }] });
    if (p === '/api/shots') return json({ ok: true, groups: [{ key: 'g', project: 'acme-web', profile: 'work', branch: 'b', latest: { id: 'r', at: '2026-01-01T00:00:00Z', state: { cls: 'ok', label: 'ok' } }, earlier: [] }] });
    return json({ ok: true });
  });
  await new Promise(r => m.srv.listen(0, '127.0.0.1', r));
  m.url = `http://localhost:${m.srv.address().port}`;
  m.asked = (p) => m.hits.filter(x => x === p).length;
  return m;
}
const slow = await machine('slow'), asleep = await machine('asleep'), off = await machine('off');

// ── the daemon ───────────────────────────────────────────────────────────────────────
const home = path.join(T, 'home'), LOG = path.join(T, 'log'), CFG = path.join(T, 'serve.json');
fs.mkdirSync(path.join(home, '.config', 'ghostfleet'), { recursive: true });
fs.mkdirSync(path.join(home, '.claude', 'fleet'), { recursive: true });
fs.writeFileSync(path.join(home, '.config/ghostfleet/local-trust'), 'off\n');
const SWITCHES = path.join(T, 'switches');
fs.mkdirSync(SWITCHES); fs.writeFileSync(path.join(SWITCHES, 'shots.enabled'), 'on\n');
fs.writeFileSync(path.join(home, '.config/ghostfleet/projects'), ['acme-api', 'toolbox'].map(n => { fs.mkdirSync(path.join(T, n)); return `${n}\t${path.join(T, n)}\twork`; }).join('\n') + '\n');
const env = { ...process.env, HOME: home, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SERVE_CONFIG: CFG, CLAUDE_FLEET_EXPERIMENTAL_DIR: SWITCHES,
              GHOSTFLEET_SERVE_AUDIT: path.join(T, 'audit.jsonl'), GHOSTFLEET_AT_MAC_FILE: path.join(T, 'no-keyboard.json'), LM_SAY: SAY };
for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_FLEET_SOCK']) delete env[k];
const FS = path.join(RT, 'bin', 'fleet-serve.mjs');
const cli = (...a) => execFileSync(process.execPath, [FS, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
const healthz = (port) => request(`http://localhost:${port}`, 'GET', '/healthz').then(r => r.status === 200, () => false);
let port = 0;
const launch = (p, out) => {
  const k = spawn(process.execPath, [`--title=ghostfleet-test:${process.env.TMUX_TMPDIR}/fleet-serve.mjs`, '--require', BEFORE, FS], { env, stdio: ['ignore', out, out] });
  try { fs.appendFileSync(path.join(process.env.TMUX_TMPDIR, 'serve.pids'), `${k.pid}\n`); } catch {}
  return k;
};
({ port, child: kid } = await serveUp({ log: LOG, up: healthz, start: launch, configure: (p) => {
  fs.rmSync(CFG, { force: true });
  cli('init', '--bind', '127.0.0.1', '--port', String(p));
  const c = JSON.parse(fs.readFileSync(CFG, 'utf8'));
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(CFG, JSON.stringify(c, null, 2));
} }));
const base = `http://localhost:${port}`;
const pairs = (list) => fs.writeFileSync(path.join(T, 'serve-peers.json'), JSON.stringify({ self: 'here', peers: list.map(m => ({
  id: m.id, key: m.key, label: m.key, url: m.url, out: 'o'.repeat(43), in: 'i'.repeat(43), created: 1 })) }), { mode: 0o600 });
const phone = new Authenticator({ rpId: 'localhost', origin: base });
await phone.enroll(base, (cli('enroll', 'phone').match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0]);
const get = (p) => phone.api(base, 'GET', p).catch(e => ({ status: 0, json: null, text: e.message }));
const logged = () => fs.readFileSync(LOG, 'utf8');
// Whether the daemon outlived what was just done to it, and one to go on with when it did not, so
// that each row is about its own failure. A dying process gets a moment to finish dying.
async function survived() {
  await sleep(300);
  if (!exited(kid) && await healthz(port)) return 'yes';
  const how = `no: exit ${kid.exitCode ?? kid.signalCode}`;
  const out = fs.openSync(LOG, 'a'); kid = launch(port, out); fs.closeSync(out);
  for (let i = 0; i < 100 && !(await healthz(port)); i++) await sleep(100);
  return how;
}
const lists = (r) => (r.json?.projects || []).map(p => `${p.name}:${(p.session_list || []).map(s => s.name).join('+') || 'none'}`).join(' ');

let r;
if (HALF === 'own') {
// ── this machine is loaded, and the server stays up ──────────────────────────────────
r = await get('/api/projects?sessions=1');
is('the project list carries each row\'s sessions, from the digest', '200 acme-api:w1 toolbox:w1', `${r.status} ${lists(r)}`);
await sleep(2700);                               // past the moment one digest is kept for (GRID_TTL_MS)
say('digest', 'error: fleet-digest timed out after 30000ms');
r = await get('/api/projects?sessions=1');
is('a digest that ran out of time: the list still comes, its rows without their sessions', '200 acme-api:none toolbox:none', `${r.status} ${lists(r)}`);
is('...the server is still up', 'yes', await survived());
is('...and its log says what the digest said', true, /rows go out without their sessions: error: fleet-digest timed out after 30000ms/.test(logged()));
say('digest', DIGEST);
await sleep(2700);
r = await get('/api/projects?sessions=1');
is('...and the next digest that comes is used', '200 acme-api:w1 toolbox:w1', `${r.status} ${lists(r)}`);

await sleep(2700);
say('grid', 'null');
r = await get('/api/projects');
is('a grid that prints data which is no grid: the list still comes, without that count', '200 null null', `${r.status} ${(r.json?.projects || []).map(p => JSON.stringify(p.sessions)).join(' ')}`);
is('...and the server is still up', 'yes', await survived());
say('grid', GRID);

const first = await get('/api/update');
say('no-memory', 'fleet-update');
r = await get('/api/update');
is('an update check the system has no memory to start, behind an answer already given: the server is still up', '200 uptodate, 200, yes',
   `${first.status} ${first.json?.check?.why}, ${r.status}, ${await survived()}`);
say('no-memory', '');
r = await get('/api/update');
is('...and the read after it answers too, saying the check could not run, as for any that fails', '200 check', `${r.status} ${r.json?.check?.why}`);

// The browser's WebSocket, as far as it matters here: what became of the connection.
const upgrade = (ticket) => new Promise((resolve) => {
  const q = http.request({ hostname: '127.0.0.1', port, path: `/api/term/ws?ticket=${ticket}`, headers: { host: `localhost:${port}`, origin: base,
    connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64') } });
  const t = setTimeout(() => { q.destroy(); resolve('left open'); }, 5000);
  const end = (how) => { clearTimeout(t); resolve(how); };
  q.on('upgrade', (_res, sock) => { sock.on('error', () => {}); sock.on('close', () => end('closed')); sock.resume(); });
  q.on('response', (res) => { res.resume(); end(`HTTP ${res.statusCode}`); });
  q.on('error', () => end('closed'));
  q.end();
});
const openTerm = () => phone.api(base, 'POST', '/api/term/open', { project: 'acme-api' }).catch(e => ({ status: 0, text: e.message }));
r = await openTerm();
say('no-memory', 'tmux');
is('a terminal whose tmux the system has no memory to start: its connection closes, and the server is still up', '200 closed yes',
   `${r.status} ${await upgrade(r.json?.ticket)} ${await survived()}`);
say('no-memory', '');
// Four is how many a device may have open. Ones that never started hold none of those places.
for (let i = 0; i < 4; i++) { const o = await openTerm(); say('no-memory', 'tmux'); await upgrade(o.json?.ticket); say('no-memory', ''); await survived(); }
is('...and after four more that could not start, one can still be opened', 200, (await openTerm()).status);

} else if (HALF === 'paired') {
// ── a paired machine is loaded, and is not shown as gone ─────────────────────────────
pairs([slow, asleep, off]);
const online = (r, k) => ((r.json?.hosts || []).find(h => h.key === k) || {}).online;
const has = (r, n) => (r.json?.projects || []).some(p => p.name === n);
const timed = async (p) => { const t0 = Date.now(), x = await get(p); return { ...x, ms: Date.now() - t0 }; };
r = await get('/api/projects');
const before = [slow, asleep, off].map(m => online(r, m.key)).join(' ');
await get('/api/ghosts');
const heldAt = Date.now();
slow.hold = (p) => ['/api/projects', '/api/grid', '/api/ghosts'].includes(p); slow.hits = [];
asleep.hold = () => true;
off.srv.close(); off.srv.closeAllConnections?.();
const tap = get('/api/grid?project=acme-web@slow');         // 15 s of its own, waited for at the end
r = await get('/api/projects');
is('three machines there, then one too slow for its list: it is still there, and so are its projects', 'true true true, true true', `${before}, ${online(r, 'slow')} ${has(r, 'acme-web@slow')}`);
is('...and one that refuses the connection is gone in the same answer', false, online(r, 'off'));
let hosts = r, goneAt = 0;
// Looked for as long as the row below allows: the list is back long before its question runs out of time.
while (!goneAt && Date.now() - heldAt < 14500) { hosts = await get('/api/pairs'); if (online(hosts, 'asleep') === false) goneAt = Date.now(); else await sleep(100); }
is('one that answers nothing at all is gone a few seconds after the list ran out of time on it', 'yes', goneAt && goneAt - heldAt < 14500 ? 'yes' : `no: ${goneAt ? goneAt - heldAt : 'never'}`);
is('...with the slow one, asked the same question by then, still there', true, online(hosts, 'slow'));
is('...which was one cheap question, not its list again', '1 yes', `${slow.asked('/api/projects')} ${slow.asked('/healthz') >= 1 ? 'yes' : 'no'}`);
r = await timed('/api/projects');
is('the next list waits for neither of them', 'yes', r.ms < 3000 ? 'yes' : `no: ${r.ms} ms`);
is('...says the same of each', 'true false false', ['slow', 'asleep', 'off'].map(k => online(r, k)).join(' '));
is('...keeps the slow one\'s projects, and does not ask it for them again yet', 'true 1', `${has(r, 'acme-web@slow')} ${slow.asked('/api/projects')}`);
r = await timed('/api/waiting');
is('what the slow one can still answer is still asked of it', 'what slow asks', (r.json?.items || []).map(i => i.text).join());
is('...so the queue names only the two that are gone', 'asleep off', (r.json?.away || []).map(h => h.key).sort().join(' '));

// Ninety seconds on, still slow: past the minute the last good answer used to be good for.
say('clock', '90000');
let g;
[r, g] = await Promise.all([get('/api/projects'), get('/api/ghosts')]);
is('ninety seconds on and still too slow: still there, its projects still on the screen', 'true true', `${online(r, 'slow')} ${has(r, 'acme-web@slow')}`);
is('...and its ghosts', 'slow-ghost', (g.json?.ghosts || []).filter(x => x.host_key === 'slow').map(x => x.slug).join());
is('...while the one that is gone has its heading and nothing under it', 'false false', `${online(r, 'asleep')} ${has(r, 'acme-web@asleep')}`);
r = await tap;
is('a tap that ran out of time says that, not that the machine is offline', '502 false true', `${r.status} ${r.json?.offline} ${/^slow did not answer this in time \(no answer in 15000ms\)/.test(r.json?.text || '')}`);
r = await get('/api/grid?project=acme-web@off');
is('...and one on a machine that is gone says offline', '502 true true', `${r.status} ${r.json?.offline} ${/^off is offline \(connection refused\)/.test(r.json?.text || '')}`);

// Both come back: a kept answer gives way to a new one, and a gone machine is there again.
slow.hold = asleep.hold = () => false; slow.projects = ['acme-web', 'billing-svc'];
say('clock', '120000');
const backAt = Date.now();
r = await get('/api/projects');
is('once it answers, its new list is the one on the screen', 'true true', `${online(r, 'slow')} ${has(r, 'billing-svc@slow')}`);
// Within fifteen seconds of polling and not in that very read: a read does not wait for a machine known to be
// away. It starts the look that finds it back, and the next one has its projects. Waiting here is what held up
// every list, for its whole limit, each time a sleeping laptop was asked again.
const isBack = () => online(r, 'asleep') === true && has(r, 'acme-web@asleep');
while (!isBack() && Date.now() - backAt < 15000) { await sleep(1000); r = await get('/api/projects'); }
is('...and the one that was gone is back with its projects', 'true true', `${online(r, 'asleep')} ${has(r, 'acme-web@asleep')}`);
const said = (re) => (logged().match(re) || []).length;
is('in the log the slow one never went offline, and the other did once', '0 1', `${said(/peer slow: offline/g)} ${said(/peer asleep: offline/g)}`);

} else {
// ── what a paired machine that is asleep, waking or late costs the lists of this one ─────────────
// Every read that asks it too, at the client's own pace (web/ui), and what of its rows an answer has.
const KINDS = {
  projects: ['/api/projects?rollup=0&sessions=1', 5000, (j, k) => j.projects?.some(x => x.host_key === k)],
  ghosts:   ['/api/ghosts', 4000, (j, k) => j.ghosts?.some(x => x.host_key === k)],
  waiting:  ['/api/waiting', 5000, (j, k) => j.items?.some(x => x.host === k)],
  secrets:  ['/api/secrets', 5000, (j, k) => j.pending?.some(x => x.host_key === k)],
  logins:   ['/api/logins', 5000, (j, k) => j.items?.some(x => x.host_key === k)],
  reviews:  ['/api/shots', 5000, (j, k) => j.groups?.some(x => x.host_key === k)],
  status:   ['/api/status', 20000, (j, k) => j.rows?.some(x => x.host_key === k)],
  usage:    ['/api/usage', 45000, (j, k) => j.profiles?.some(x => x.profile.startsWith(`${k} · `))],
};
const timed = async (kind, c = phone) => { const at = Date.now(), x = await c.api(base, 'GET', KINDS[kind][0]).catch(e => ({ status: 0, json: null, text: e.message })); return { kind, at, ms: Date.now() - at, status: x.status, json: x.json || {} }; };
const each = (f) => Promise.all(Object.keys(KINDS).map(f));
// For so long, every kind at once. A kind is asked again when its period is over, as usePoll does.
// `from`: the kinds whose first read is later than the rest, by so many ms.
async function poll(ms, from = {}) {
  const end = Date.now() + ms, got = {};
  await Promise.all(Object.keys(KINDS).map(async (kind) => {
    got[kind] = [];
    for (let next = Date.now() + (from[kind] || 0); next < end; next = Math.max(next + KINDS[kind][1], Date.now())) { await sleep(next - Date.now()); got[kind].push(await timed(kind)); }
  }));
  return got;
}
// What a kind takes on this server with nothing paired, the longest of three: the lane may be loaded.
const alone = {};
pairs([]);
for (let i = 0; i < 3; i++) for (const x of await each(k => timed(k))) alone[x.kind] = Math.max(alone[x.kind] || 0, x.ms);
const over = (x) => x.ms - alone[x.kind];
const long = (xs, ms) => xs.filter(x => x.status !== 200 || over(x) >= ms).map(x => `${x.status} ${over(x)} ms`).join(', ') || 'none';
const list = (v) => (Array.isArray(v) ? v : []);
// `missing` is how Reviews says it: a line that the machine did not answer.
const offline = (x, k) => list(x.json.missing).some(m => m.host_key === k) || list(x.json.hosts).some(h => h.key === k && h.online === false) || list(x.json.away).some(h => h.key === k) || list(x.json.machines).some(m => m.key === k && m.state === 'away');

if (HALF === 'asleep') {
  asleep.hold = () => true;
  pairs([asleep]);
  const got = await poll(62000);
  for (const [kind, xs] of Object.entries(got)) {
    is(`${kind}, with a paired machine that takes connections and never answers: the first read is there in 3.5 s`, 'none', long(xs.slice(0, 1), 3500));
    is(`...and each after it in under 1.6 s, over a minute (${xs.length > 1 ? 'asked again' : 'NEVER asked again'})`, 'none', long(xs.slice(1), 1600));
  }
  is('...it is shown as away, and named so in the queue, on the status page and in Reviews', 'true true true true', ['projects', 'waiting', 'status', 'reviews'].map(k => offline(got[k].at(-1), 'asleep')).join(' '));
  const looks = () => asleep.times.filter(x => x.p === '/healthz').map(x => x.at);
  const gaps = looks().slice(1).map((x, i) => x - looks()[i]);
  is('...it is looked at while it is away, and at most once in ten seconds', 'yes', gaps.length >= 3 && Math.min(...gaps) >= 9000 ? 'yes' : `no: ${gaps}`);
  is('...and asked nothing else', 'none', [...new Set(asleep.times.filter(x => x.at > looks()[0] + 4500 && x.p !== '/healthz').map(x => x.p))].join() || 'none');
  await sleep(6500);                             // the one look the last read may have set
  const n = asleep.hits.length;
  await sleep(12000);
  is('...and with no client open, nothing at all', 0, asleep.hits.length - n);

} else if (HALF === 'waking') {
  const t0 = Date.now();
  asleep.hold = () => (Date.now() - t0) % 60000 >= 10000;
  pairs([asleep]);
  // The accounts are read every 45 s: from the start that is never just after it fell asleep, which is when a
  // read can still be held up by it.
  const got = await poll(125000, { usage: 12000 });
  // It is up at 0, 60 and 120 s: a comeback is two of those, and the first is the first read.
  for (const [kind, xs] of Object.entries(got)) {
    const by = [0, 1, 2].map(i => xs.filter(x => Math.floor((x.at - t0) / 60000) === i && over(x) >= 1600).length);
    is(`${kind}, with one that is up for 10 s in every 60: at most one read over 1.6 s each time it comes back, and none over 3.5 s`, 'yes none', `${by.every(n => n <= 1) ? 'yes' : `no: ${by}`} ${long(xs, 3500)}`);
  }

} else if (HALF === 'late') {
  slow.delay = 3000;
  pairs([slow]);
  const got = await poll(56000);
  for (const [kind, xs] of Object.entries(got)) is(`${kind}, with a paired machine that answers in 3 s: its rows are there from the second read on`, 'yes', xs.length > 1 && xs.slice(1).every(x => KINDS[kind][2](x.json, 'slow')) ? 'yes' : `no: ${xs.map(x => (KINDS[kind][2](x.json, 'slow') ? 1 : 0)).join('')}`);
  const all = Object.values(got).flat();
  // Under the 3 s it takes to answer: a read that waits for all of it is red here.
  is('...no read is held up for it: the first is there in 2.7 s, each after it in under 1.6 s', 'none', all.filter(x => over(x) >= (x === got[x.kind][0] ? 2700 : 1600)).map(x => `${x.kind} ${over(x)} ms`).join() || 'none');
  is('...and none says it is offline or away', 'none', all.filter(x => offline(x, 'slow')).map(x => x.kind).join() || 'none');
  await sleep(4000);                             // whatever was out is in
  const n = slow.asked('/api/waiting'), one = timed('waiting');
  await sleep(1200);
  await Promise.all([one, timed('waiting')]);
  is('...nor is it sent a question while the same one is out', 1, slow.asked('/api/waiting') - n);

  // A tap takes away what was kept of its reviews, so the next read has nothing to show and does not wait 3 s.
  const tap = await phone.verb(base, 'fleet_send', { project: 'acme-web@slow', session: 'master', prompt: 'yes' });
  const after = await timed('reviews');
  is('...and after a tap its reviews are late once more, and Reviews does not say it did not answer', '200 late not named', `${tap.status} ${KINDS.reviews[2](after.json, 'slow') ? 'there' : 'late'} ${offline(after, 'slow') ? 'named' : 'not named'}`);

  // Nothing kept and never asked: the first list of all waits long enough for one that is merely not quick.
  off.delay = 1200;
  pairs([off]);
  const first = await each(k => timed(k));
  is('with one that answers in 1.2 s the very first list of each kind has its rows', 'none without', `${first.filter(x => !KINDS[x.kind][2](x.json, 'off')).map(x => x.kind).join() || 'none'} without`);

  // It comes back just after a look at it has begun, which is the longest there is to wait for the next.
  asleep.hold = () => true;
  pairs([asleep]);
  let x = await timed('projects');
  for (let i = 0; i < 40 && !offline(x, 'asleep'); i++) { await sleep(500); x = await timed('projects'); }
  const was = offline(x, 'asleep'), looks = asleep.asked('/healthz');
  for (let i = 0; i < 300 && asleep.asked('/healthz') === looks; i++) { if (i % 20 === 0) await timed('projects'); await sleep(50); }
  asleep.hold = () => false;
  const t = Date.now(); let back = 0;
  while (!back && Date.now() - t < 30000) { await sleep(2000); x = await timed('projects'); if (!offline(x, 'asleep') && KINDS.projects[2](x.json, 'asleep')) back = Date.now() - t; }
  is('one that was away and comes back is online with its projects within 15 s, with no tap', 'true yes', `${was} ${back && back <= 15000 ? 'yes' : `no: ${back || 'never'}`}`);

} else {
  // `slow` gives the phone one thing more than the tablet, as a machine does that narrows what it says.
  const roster = (who, more) => ({ '/api/projects': { projects: [['toolbox', 1], ['billing-svc', more]].filter(x => x[1]).map(([name]) => ({ name, profile: 'work', path: '/x', sock: `cf-${name}`, live: 1, session_list: [] })) },
    '/api/ghosts': { ok: true, project: 'ghosts', ghosts: [['toolbox', 1], ['billing-svc', more]].filter(x => x[1]).map(([slug]) => ({ slug, name: slug, status: 'need-you', asks: [{ id: 'a1', at: 1, text: `ask of ${slug}` }], holds: [] })) },
    '/api/waiting': { ok: true, items: [['toolbox', 1], ['billing-svc', more]].filter(x => x[1]).map(([project]) => ({ project, session: 'master', id: '1', text: `waits in ${project}`, at: 1, since: 1 })) } });
  let phoneSees = true, tabletSees = false;
  slow.say = (p, who) => { const j = roster(who, who === 'phone' ? phoneSees : tabletSees)[p]; return j ? { json: j } : null; };
  pairs([slow]);
  const three = ['projects', 'ghosts', 'waiting'];
  const enroll = async (id, ...more) => { const c = new Authenticator({ rpId: 'localhost', origin: base }); await c.enroll(base, (cli('enroll', id, ...more).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0]); return c; };
  let tablet = await enroll('tablet');
  const sees = async (c, list = three) => { const out = []; for (const k of list) { const x = await timed(k, c); const text = JSON.stringify(x.json); out.push(`${x.status}:${/billing-svc/.test(text) ? 'both' : /toolbox@slow|waits in toolbox|ask of toolbox/.test(text) ? 'one' : 'neither'}`); } return out.join(' '); };
  is('two clients of one machine, and a paired one that gives each its own: each has that', '200:both 200:both 200:both, 200:one 200:one 200:one', `${await sees(phone)}, ${await sees(tablet)}`);
  const silent = () => { slow.hold = (p) => p !== '/healthz' && !p.startsWith('/api/ghosts/') && p !== '/api/verb'; };
  silent();
  is('...then it is silent, and what each is shown is its own from before', '200:both 200:both 200:both, 200:one 200:one 200:one', `${await sees(phone)}, ${await sees(tablet)}`);
  const desk = await enroll('desk');
  is('...and one it never answered is shown nothing of it', '200:neither 200:neither 200:neither', await sees(desk));

  // The same name, let in again: its record here is another one.
  cli('revoke', 'tablet');
  await sleep(2100);                             // a session from the second of the revoke, or before it, is not good
  tablet = await enroll('tablet', '--add');
  is('a client taken out and let in again is shown nothing from before', '200:neither 200:neither 200:neither', await sees(tablet));
  // Narrowed on the other machine, which says so with its next answer.
  await sleep(1500); say('clock', '60000');      // past the rest of what just ran out of time
  slow.hold = () => false; phoneSees = false;
  const now1 = await sees(phone); silent();
  is('a client the paired machine shows less from now on: less, and less again when it is silent', '200:one 200:one 200:one, 200:one 200:one 200:one', `${now1}, ${await sees(phone)}`);
  say('clock', '120000');
  slow.hold = () => false; slow.say = (p) => (['/api/projects', '/api/ghosts', '/api/waiting'].includes(p) ? { status: 403, json: { ok: false } } : null);
  await sees(phone); silent();
  is('...and one it refuses altogether: nothing', '200:neither 200:neither 200:neither', await sees(phone));

  // A tap. The lists it was in are silent after it, so whatever is shown is from before.
  say('clock', '180000');
  slow.hold = () => false; phoneSees = true; slow.say = (p, who) => { const j = roster(who, true)[p]; return j ? { json: j } : null; };
  const shown = async () => { const w = await timed('waiting'), g = await timed('ghosts'); return `${(w.json.items || []).filter(i => i.host === 'slow').length} ${(g.json.ghosts || []).filter(x => x.host_key === 'slow').map(x => `${x.slug}:${x.asks.filter(a => !a.answered).length}`).join(' ')}`; };
  const before = await shown();
  // Asked for just before the tap and answered after it: it still has the request in it.
  slow.delay = (method) => (method === 'GET' ? 1200 : 0);
  const crossing = Promise.all([timed('waiting'), timed('ghosts')]);
  await sleep(300);
  const taps = [await phone.api(base, 'POST', '/api/ghosts/ask-answer', { host: 'slow', slug: 'toolbox', id: 'a1', text: 'yes' }),
                await phone.verb(base, 'fleet_send', { project: 'toolbox@slow', session: 'master', prompt: 'yes' })];
  await crossing; await sleep(1500);
  slow.delay = 0; silent();
  is('a request answered in a tap is not shown again from before, and the ghosts are still there', '2 toolbox:1 billing-svc:1, 200 200, 0 toolbox:0 billing-svc:1', `${before}, ${taps.map(x => x.status).join(' ')}, ${await shown()}`);

  // A sign-in finished there is a tap too, by any of the three verbs, and it is not a ghost's request. From here
  // on the machine is late and not silent, so that no read is left to rest.
  slow.hold = () => false;
  const late = () => { slow.delay = (method) => (method === 'GET' ? 3000 : 0); };
  const pending = async () => ((await timed('logins')).json.items || []).filter(i => i.host_key === 'slow').length;
  const signIn = async (tool, crossing) => {
    slow.delay = 0;
    const open = await pending();
    slow.delay = (method) => (method === 'GET' ? 1200 : 0);
    const out = crossing ? pending() : null;
    await sleep(300);
    const t = await phone.verb(base, tool, { project: 'acme-web@slow', ...(tool.endsWith('_start') ? { session: 'w1' } : { id: 'l1' }) }, tool.endsWith('_finish') ? await phone.fresh(base, 'finish login') : null);
    await out; await sleep(1500);                // what was asked before the tap is in
    late();
    const after = await pending();
    await sleep(3200);
    return `${open} ${t.status} ${after}`;
  };
  for (const tool of ['fleet_login_finish', 'fleet_account_login_start', 'fleet_account_login_finish']) {
    is(`${tool} on the paired machine: the sign-in is not shown again from before`, '1 200 0', await signIn(tool, false));
    is('...nor from a list asked for before the tap and answered after it', '1 200 0', await signIn(tool, true));
  }
  slow.delay = 0; await timed('ghosts');
  await phone.verb(base, 'fleet_login_finish', { project: 'acme-web@slow', id: 'l1' }, await phone.fresh(base, 'finish login'));
  late();
  is('...and the ghosts of that machine still wait for what they waited for', 'toolbox:1 billing-svc:1', (await shown()).replace(/^\d+ /, ''));
  await sleep(3200);

  // The project list is asked for in two ways. What one of them was told is not to outlive what the other is told.
  const WAYS = ['/api/projects?rollup=0&sessions=1', '/api/projects?rollup=0'];
  const rowsOf = async (way) => ((await get(WAYS[way])).json?.projects || []).filter(x => x.host_key === 'slow').map(x => `${x.name.split('@')[0]}${x.session_list ? '+sessions' : ''}`).join(' ');
  const answer = (who, url) => { const j = roster(who, phoneSees)['/api/projects']; return { json: url.includes('sessions=1') ? j : { projects: j.projects.map(({ session_list, ...x }) => x) } }; };
  slow.say = (p, who, url) => (p === '/api/projects' ? answer(who, url) : null);
  for (const [told, other] of [[0, 1], [1, 0]]) {
    slow.delay = 0; phoneSees = true;
    const wide = [await rowsOf(told), await rowsOf(other)].map(x => x.split(' ').length);
    phoneSees = false; await rowsOf(told); late();
    is(`a client shown less, told so by the list ${told ? 'without' : 'with'} sessions: the other way of asking shows no more, and with its sessions if it had them`, '2 2, toolbox+sessions', `${wide.join(' ')}, ${await rowsOf(0)}`);
    is('...the one without them neither', 'toolbox', (await rowsOf(1)).replace('+sessions', ''));
    await sleep(3500);
  }
  // The wide answer was asked for first and comes in last.
  slow.delay = (method, url) => (method === 'GET' && !url.includes('sessions=1') ? 1500 : 0); phoneSees = true;
  const wide = rowsOf(1);
  await sleep(700); phoneSees = false; await rowsOf(0);
  await wide; await sleep(1500); late();
  is('...nor when the wider answer was asked for before the narrower one and came in after it', 'toolbox toolbox', `${await rowsOf(0)} ${await rowsOf(1)}`.replaceAll('+sessions', ''));
  await sleep(3500);
  // Refused, with a wide answer from before the refusal still on its way.
  slow.delay = (method, url) => (method === 'GET' && !url.includes('sessions=1') ? 1500 : 0); phoneSees = true;
  const last = rowsOf(1);
  await sleep(700);
  slow.say = (p) => (p === '/api/projects' ? { status: 403, json: { ok: false } } : null);
  await rowsOf(0); await last; await sleep(1500); late();
  is('...nor when it was refused meanwhile', '', `${await rowsOf(0)}${await rowsOf(1)}`);
  await sleep(3500);
  slow.delay = 0; phoneSees = true; slow.say = (p, who) => { const j = roster(who, true)[p]; return j ? { json: j } : null; };
  await sees(phone); silent();

  // Unpaired and paired again under the same name is another machine as far as anything kept goes.
  slow.id = crypto.randomBytes(18).toString('base64url');
  pairs([slow]);
  is('a machine that is unpaired and paired again under its old name shows nothing from before', '200:neither 200:neither 200:neither', await sees(phone));
}
}

await stopChild(kid);
for (const m of [slow, asleep, off]) { m.srv.close(); m.srv.closeAllConnections?.(); }
finish(0);
