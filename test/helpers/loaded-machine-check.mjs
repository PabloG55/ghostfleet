#!/usr/bin/env node
// loaded-machine-check — what fleet-serve does when a machine is overloaded: its own, and a paired one.
//
//     node test/helpers/loaded-machine-check.mjs own|paired [root]     # "name <US> want <US> got" rows
//
// Two halves with a daemon each and nothing in common, so the suite runs them at the same time:
// `own` is this machine loaded, `paired` the other one. `root` is a checkout whose bin/, mcp/, lib/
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
if (!['own', 'paired'].includes(HALF)) { console.error('usage: loaded-machine-check.mjs own|paired [root]'); process.exit(2); }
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
  const m = { key, hold: () => false, hits: [], projects: ['acme-web'] };
  m.srv = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    m.hits.push(p);
    if (m.hold(p)) return;                       // the connection stays open and nothing is said on it
    const json = (j) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (p === '/healthz') { res.writeHead(200); return res.end('ok\n'); }
    if (p === '/api/projects') return json({ home: '/home/x', projects: m.projects.map(n => ({ name: n, profile: 'work', path: `/home/x/${n}`, agent: 'claude', sock: `cf-${n}`, live: 1, sessions: { need: 0, working: 1, parked: 0, total: 1 } })) });
    if (p === '/api/waiting') return json({ ok: true, items: [{ project: 'acme-web', session: 'master', key: 'k', id: '1', state: 'question', text: `what ${key} asks`, at: 1, since: 1 }] });
    if (p === '/api/ghosts') return json({ ok: true, project: 'ghosts', ghosts: [{ slug: `${key}-ghost`, name: key }] });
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
fs.writeFileSync(path.join(home, '.config/ghostfleet/projects'), ['acme-api', 'toolbox'].map(n => { fs.mkdirSync(path.join(T, n)); return `${n}\t${path.join(T, n)}\twork`; }).join('\n') + '\n');
const env = { ...process.env, HOME: home, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SERVE_CONFIG: CFG,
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
  id: crypto.randomBytes(18).toString('base64url'), key: m.key, label: m.key, url: m.url, out: 'o'.repeat(43), in: 'i'.repeat(43), created: 1 })) }), { mode: 0o600 });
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

} else {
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
for (let i = 0; i < 100 && !goneAt; i++) { hosts = await get('/api/pairs'); if (online(hosts, 'asleep') === false) goneAt = Date.now(); else await sleep(100); }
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
r = await get('/api/projects');
is('once it answers, its new list is the one on the screen', 'true true', `${online(r, 'slow')} ${has(r, 'billing-svc@slow')}`);
is('...and the one that was gone is back with its projects', 'true true', `${online(r, 'asleep')} ${has(r, 'acme-web@asleep')}`);
const said = (re) => (logged().match(re) || []).length;
is('in the log the slow one never went offline, and the other did once', '0 1', `${said(/peer slow: offline/g)} ${said(/peer asleep: offline/g)}`);
}

await stopChild(kid);
for (const m of [slow, asleep, off]) { m.srv.close(); m.srv.closeAllConnections?.(); }
finish(0);
