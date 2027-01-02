#!/usr/bin/env node
// test/helpers/startup-check.mjs — how fast the phone gets from the passkey to the fleet, and what it
// keeps while locked.
//
//   node test/helpers/startup-check.mjs [source tree]     # rows on stdout, as the suite reads them
//
// THE PATH IT TIMES is the one a phone takes: the client, served by the daemon it talks to ("vm"),
// which reaches the fleets on a paired machine ("mac") with one signed hop. Both daemons are real and
// run from a copy of the tree; the fleets are real tmux servers under this run's $TMUX_TMPDIR; the
// passkey is a real one, signed by Chrome's virtual authenticator. Between the browser and the vm sits
// a small proxy that can HOLD one kind of request, so a row can say "with every grid read slow" or
// "with the list itself slow" and mean it, the same way against any tree.
//
// What was slow, and what each row proves:
//   - The list was a read of the projects, then a grid read per project on the paired machine, six at
//     a time, and the page waited for the last. Now it is one read carrying every row's sessions. Row:
//     with grid reads held, the list paints within LIST_MS of the unlock, and no grid read comes first.
//   - The first list after an unlock is the slowest read the app makes. Now the list this phone saw
//     last is painted at once, sealed on the device under a key only a live session is given. Rows:
//     with the list's own read held, a cold relaunch paints within CACHED_MS of the unlock, says how
//     old it is, and gives way to the fresh list, which drops the marker.
//   - The lock stays whole: before the passkey, no fleet name is in the page or in any storage, and
//     the stored copy is ciphertext. The key is per client, refused without a session, and dropped
//     with a revoke.
//   - The phone may offer whichever agents are installed, a list the daemon kept for a minute in
//     a cache that was made anew by every request. Row: three list reads run fleet-agent once each
//     way (4 runs with two agents), not three times (12).
// Every budget is a fixed number against a hold several times larger: a tree that waits on the held
// read cannot meet it, and one that does not wait has seconds to spare on a slow runner.
import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import { rmDir } from './reap.mjs';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Authenticator, request } from './serve-client.mjs';
import { launch } from '../../lib/browser.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const HOLD_MS = 6000;       // how long a held request is kept back
const LIST_MS = 3000;       // unlock → the list, with every grid read held
const CACHED_MS = 1500;     // unlock → last time's list, with the list's own read held

const kids = [];
const socks = [];
let browser = null, proxy = null;
const T = fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'startup.'));
if (!process.env.TMUX_TMPDIR) { process.env.TMUX_TMPDIR = path.join(T, 'tx'); fs.mkdirSync(process.env.TMUX_TMPDIR, { mode: 0o700 }); }
async function finish(code = 0) {
  try { await browser?.close(); } catch {}
  try { proxy?.close(); } catch {}
  for (const k of kids) { try { process.kill(k.pid, 'SIGKILL'); } catch {} }
  for (const s of socks) { try { execFileSync('tmux', ['-L', s, 'kill-server'], { stdio: 'ignore' }); } catch {} }
  console.log(rows.join('\n'));
  try { rmDir(T); } catch {}
  process.exit(code);
}
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); finish(1); });
process.on('unhandledRejection', (e) => { console.error(String(e && e.stack || e)); finish(1); });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const until = async (fn, ms = 15000, step = 50) => { const end = Date.now() + ms; do { const v = await fn().catch(() => false); if (v) return v; await sleep(step); } while (Date.now() < end); return false; };

// ── the runtime, with a fleet-agent that counts its runs ──
const RT = path.join(T, 'rt');
for (const d of ['bin', 'mcp', 'lib', 'web']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
fs.mkdirSync(path.join(RT, 'mods', 'ghostfleet'), { recursive: true });
fs.cpSync(path.join(SRC, 'mods', 'ghostfleet', 'hooks'), path.join(RT, 'mods', 'ghostfleet', 'hooks'), { recursive: true });
fs.writeFileSync(path.join(RT, 'bin', 'fleet-agent'), `#!/bin/sh
[ -n "$STARTUP_AGENT_RUNS" ] && echo "$*" >> "$STARTUP_AGENT_RUNS"
case "$1" in installed|list) printf 'claude\\ncodex\\n' ;; esac
exit 0
`, { mode: 0o755 });

const NAMES = ['acme-api', 'acme-web', 'toolbox', 'billing-svc', 'scratch', 'api-2', 'web-1', 'docs-pass'];
async function host(id, projects) {
  const dir = path.join(T, id), home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.config', 'ghostfleet'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config/ghostfleet/local-trust'), 'off\n');
  // This owner chose the whole app. With no ui-mode it opens in Ghosts (lib/ui-mode.mjs), which has no list of
  // projects: nothing this file times would ever paint, and every row would read "took forever".
  fs.writeFileSync(path.join(home, '.config/ghostfleet/ui-mode'), 'ghostfleet\n');
  const fleet = path.join(home, '.claude', 'fleet');
  fs.mkdirSync(fleet, { recursive: true });
  const lines = [];
  for (const [name] of projects) { fs.mkdirSync(path.join(dir, name), { recursive: true }); lines.push(`${name}\t${path.join(dir, name)}\twork`); }
  fs.writeFileSync(path.join(home, '.config', 'ghostfleet', 'projects'), lines.join('\n') + '\n');
  const port = await freePort();
  const h = { id, dir, home, fleet, port, base: `http://localhost:${port}`, log: path.join(dir, 'log'), cfg: path.join(dir, 'serve.json'),
              runs: path.join(dir, 'agent-runs') };
  h.env = { ...process.env, HOME: home, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: h.cfg,
            GHOSTFLEET_SERVE_AUDIT: path.join(dir, 'audit.jsonl'), STARTUP_AGENT_RUNS: h.runs };
  for (const k of Object.keys(h.env)) if (k.startsWith('CLAUDE_FLEET_') && k !== 'CLAUDE_FLEET_AWAKE') delete h.env[k];
  delete h.env.CLAUDE_CONFIG_DIR; delete h.env.TMUX_PANE;
  h.cli = (...args) => { try { return { code: 0, out: execFileSync('node', [path.join(RT, 'bin', 'fleet-serve.mjs'), ...args], { env: h.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }) }; }
                          catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }; } };
  h.cli('init', '--bind', '127.0.0.1', '--port', String(port), '--rp-id', 'localhost', '--origin', h.base);
  const c = JSON.parse(fs.readFileSync(h.cfg, 'utf8'));
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(h.cfg, JSON.stringify(c, null, 2));
  // Each session a real tmux session and the status record its hook would have written.
  h.session = (project, slot, status) => {
    const sock = `cf-${project}`;
    if (!socks.includes(sock)) socks.push(sock);
    execFileSync('tmux', ['-L', sock, '-f', '/dev/null', 'new-session', '-d', '-s', slot, '-c', path.join(dir, project), 'sleep 600'], { env: h.env, stdio: 'ignore' });
    const pane = execFileSync('tmux', ['-u', '-L', sock, 'display-message', '-p', '-t', slot, '#{pane_id}@#{pid}'], { env: h.env, encoding: 'utf8' }).trim();
    const sid = crypto.randomUUID();
    fs.writeFileSync(path.join(fleet, `${sid}.json`), JSON.stringify({ session_id: sid, sock, slot, status, ts: Math.floor(Date.now() / 1000) - 60, cwd: path.join(dir, project), pane }) + '\n');
  };
  return h;
}
async function start(h) {
  const k = spawn('node', [`--title=ghostfleet-test:${process.env.TMUX_TMPDIR || T}/fleet-serve.mjs`, path.join(RT, 'bin', 'fleet-serve.mjs')],
                  { env: h.env, stdio: ['ignore', fs.openSync(h.log, 'a'), fs.openSync(h.log, 'a')] });
  kids.push(k);
  if (process.env.TMUX_TMPDIR) try { fs.appendFileSync(path.join(process.env.TMUX_TMPDIR, 'serve.pids'), `${k.pid}\n`); } catch {}
  for (let i = 0; i < 80; i++) {
    const r = await request(h.base, 'GET', '/healthz').catch(() => null);
    if (r && r.status === 200) return true;
    if (k.exitCode !== null) break;
    await sleep(100);
  }
  return false;
}

const MAC = await host('mac', [['acme-api'], ['acme-web'], ['toolbox'], ['billing-svc']]);
const VM = await host('vm', [['scratch']]);
MAC.session('acme-api', 'master', 'working'); MAC.session('acme-api', 'api-2', 'need-you');
MAC.session('acme-web', 'master', 'ready'); MAC.session('acme-web', 'web-1', 'working');
MAC.session('toolbox', 'master', 'idle'); MAC.session('billing-svc', 'master', 'ready');
VM.session('scratch', 'master', 'idle');

// ── the proxy the browser opens: the vm, with one kind of request held on demand ──
const PX = await freePort();
const PXBASE = `http://localhost:${PX}`;
const hold = { grid: 0, projects: 0 };
let listOut = 0;                         // list reads the page has sent and not yet had back
proxy = http.createServer((req, res) => {
  const p = (req.url || '').split('?')[0];
  const ms = p === '/api/grid' ? hold.grid : p === '/api/projects' ? hold.projects : 0;
  if (p === '/api/projects') { listOut++; res.on('close', () => { listOut--; }); }
  setTimeout(() => {
    const up = http.request({ host: '127.0.0.1', port: VM.port, method: req.method, path: req.url, headers: req.headers }, (ur) => {
      res.writeHead(ur.statusCode, ur.headers); ur.pipe(res);
    });
    up.on('error', () => { try { res.writeHead(502).end(); } catch {} });
    req.pipe(up);
  }, ms);
}).listen(PX, '127.0.0.1');
{
  const c = JSON.parse(fs.readFileSync(VM.cfg, 'utf8'));
  c.origins = [...new Set([...(c.origins || []), PXBASE])];
  fs.writeFileSync(VM.cfg, JSON.stringify(c, null, 2));
}

// One enrolment window at a time: a code is taken and used before the next is asked for.
// What `fleet-serve enroll` said when it printed no code is kept, for the row that uses it.
const noCode = {};
const code = (h, id) => {
  const r = h.cli('enroll', id);
  const m = r.out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/);
  if (!m) noCode[id] = `exit ${r.code}: ${r.out.replace(/\s+/g, ' ').trim().slice(0, 160)}`;
  return m ? m[0] : '';
};
// AN ENROLMENT'S ANSWER, as a row reports it: the status alone when it worked, and what the daemon
// said when it did not. A Linux run once reported all three enrolments as a bare 403 and nothing
// else, and a 403 here has more causes than a run can tell apart from its status: the register's
// own refusals (enrolRefusal: wrong, closed, used, expired, enrolled), an Origin or a Host this
// listener does not answer to, and a code the terminal never printed.
const enrolled = (r, id) => r.status === 200 ? 200
  : `${r.status} ${r.json?.reason || ''} ${String(r.json?.text || r.text || '').replace(/\s+/g, ' ').slice(0, 160)}${noCode[id] ? ` · no code: ${noCode[id]}` : ''}`.replace(/ +/g, ' ').trim();
if (!(await start(MAC)) || !(await start(VM))) {
  is('both daemons come up', 'up', `down: ${fs.readFileSync(MAC.log, 'utf8').slice(0, 300)} | ${fs.readFileSync(VM.log, 'utf8').slice(0, 300)}`);
  await finish(1);
}
const pcode = (MAC.cli('pair', '--as', 'laptop').out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
is('startup: the two hosts pair', 0, VM.cli('pair', MAC.base, pcode, '--as', 'mac').code);

// ── the daemon half ──
const pv = new Authenticator({ rpId: 'localhost', origin: VM.base });
const po = new Authenticator({ rpId: 'localhost', origin: VM.base });
is('startup: a phone enrols', 200, enrolled(await pv.enroll(VM.base, code(VM, 'phone')), 'phone'));
is('...and another device', 200, enrolled(await po.enroll(VM.base, code(VM, 'other')), 'other'));

fs.rmSync(VM.runs, { force: true });
for (let i = 0; i < 3; i++) await pv.api(VM.base, 'GET', '/api/projects?rollup=0');
const runs = (() => { try { return fs.readFileSync(VM.runs, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } })();
is('startup: three list reads ask fleet-agent for its agents once (4 runs with two agents; 12 is once per read)', 4, runs);

const one = await pv.api(VM.base, 'GET', '/api/projects?rollup=0&sessions=1');
const row = (one.json?.projects || []).find(p => p.name === 'acme-api@laptop' && p.host_key);
is('startup: one list read carries a paired machine\'s sessions with its rows', 'api-2,master',
   row ? (row.session_list || []).map(s => s.name).sort().join(',') : `no paired acme-api row: ${one.status}`);
const own = (one.json?.projects || []).find(p => p.name === 'scratch' && !p.host_key);
is('...and this machine\'s own', 'master', own ? (own.session_list || []).map(s => s.name).join(',') : 'no scratch row');

const k1 = await pv.api(VM.base, 'GET', '/api/list-key');
is('startup: an enrolled phone is given a key to seal its list with', '200 32',
   `${k1.status} ${k1.json?.key ? Buffer.from(k1.json.key, 'base64url').length : 'no key'}`);
is('...the same one when it asks again', k1.json?.key || 'a key', (await pv.api(VM.base, 'GET', '/api/list-key')).json?.key || 'none');
const k2 = await po.api(VM.base, 'GET', '/api/list-key');
is('...another device gets its own', true, !!(k2.json?.key && k1.json?.key && k2.json.key !== k1.json.key));
is('...and nobody without a live session gets one', 401, (await request(VM.base, 'GET', '/api/list-key')).status);
VM.cli('revoke', 'other');
const other = (JSON.parse(fs.readFileSync(VM.cfg, 'utf8')).clients || []).find(c => c.id === 'other');
is('...a revoke drops the key with the passkey', 'revoked, no key', other ? `${other.revoked ? 'revoked' : 'live'}, ${other.list_key ? 'a key' : 'no key'}` : 'no record');

// ── the browser half ──
const cBrowser = code(VM, 'browser');
const pb = new Authenticator({ rpId: 'localhost', origin: PXBASE });
is('startup: the browser\'s passkey enrols', 200, enrolled(await pb.enroll(PXBASE, cBrowser), 'browser'));
try {
  browser = await launch({ width: 390, height: 844, scale: 2, mobile: true });
} catch (e) {
  if (/no chrome/.test(String(e.message))) { rows.push(`#SKIP${US}the phone's start, in a browser${US}no chrome`); await finish(0); }
  throw e;
}
const { call, evaluate } = browser;
browser.onEvent((m, p) => {
  if (m === 'Runtime.exceptionThrown') console.error('page threw:', (p.exceptionDetails && (p.exceptionDetails.exception?.description || p.exceptionDetails.text) || '').split('\n')[0]);
});
await call('WebAuthn.enable', { enableUI: false });
const { authenticatorId } = await call('WebAuthn.addVirtualAuthenticator', { options: {
  protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
  isUserVerified: true, automaticPresenceSimulation: true } });
await call('WebAuthn.addCredential', { authenticatorId, credential: {
  credentialId: pb.credId.toString('base64'), isResidentCredential: false, rpId: 'localhost',
  privateKey: pb.priv.export({ format: 'der', type: 'pkcs8' }).toString('base64'), signCount: pb.counter } });
const verified = (v) => call('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: v });
// The page's own clock: when the lock gave way, when a session first showed (any link to one, so the
// row holds whatever draws the fleet), and when a "last time's list" marker did.
await call('Page.addScriptToEvaluateOnNewDocument', { source: `
  try { if (!localStorage.getItem('gf.cred:${PXBASE}')) localStorage.setItem('gf.cred:${PXBASE}', ${JSON.stringify(pb.credentialId)}); } catch {}
  window.__st = {};
  const mark = (k) => { if (!(k in window.__st)) window.__st[k] = performance.now(); };
  const look = () => {
    if (!document.querySelector('.app .main')) return;
    mark('unlocked');
    if (document.querySelector('.app a[href*="/s/"]')) mark('list');
    if (document.querySelector('[data-refreshing]')) mark('cached');
  };
  new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true });
  // Every passkey ask the page makes, and how many have had their answer (tapUnlock, below).
  window.__gets = { asked: 0, answered: 0 };
  const get = navigator.credentials.get.bind(navigator.credentials);
  const answered = () => { window.__gets.answered++; };
  navigator.credentials.get = (o) => { window.__gets.asked++; const p = get(o); p.then(answered, answered); return p; };
` });
// Stills, for a person to look at: written only when STARTUP_SHOTS names a directory.
const shot = async (name) => {
  if (!process.env.STARTUP_SHOTS) return;
  const r = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(process.env.STARTUP_SHOTS, name), Buffer.from(r.data, 'base64'));
};
const st = () => evaluate(() => window.__st || {});
const sessionLinks = () => evaluate(() => new Set([...document.querySelectorAll('.app a[href*="/s/"]')].map(a => a.getAttribute('href'))).size);
const gridsBefore = (t) => evaluate((t) => performance.getEntriesByType('resource').filter(e => /\/api\/grid\b/.test(e.name) && e.startTime < t).length, t);
const sealed = () => evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('gf.list')).map(k => localStorage.getItem(k)));
const lockShown = () => until(() => evaluate(() => [...document.querySelectorAll('.auth-card button')].some(b => /^Unlock with/.test(b.textContent.trim()))), 15000);
// THE TAP COMES AFTER THE PAGE'S OWN TRY. A cold launch makes one automatic attempt at the passkey
// (passkey.js autoUnlock), and with the sensor saying no, it is refused. Until that answer reaches
// the page, the button is drawn ready, but a tap on it is handed the ceremony already out (open(): one
// at a time) and does nothing. The refusal lands, and the lock waits for a tap that already came. The
// desk stayed at the lock for the whole of its four rows: two read nothing and went red as a missing
// line, two passed on the lock screen, and the group ran 16 s long. Reproduced by having the page
// hear every answer 300 ms late: red 5 runs of 5, 16 s long each time. Throttling the page's CPU does
// not reach it, because the window is the authenticator's, not the page's: at 40x the page is slower
// to START its try, the sensor is on by then, and the try lets itself in. So the sensor is turned on
// only once every ask the page has made has its answer, which also makes the try's refusal certain.
// Waiting for the button is not enough: it is drawn the same, ready, while the try is out.
const tapUnlock = async () => {
  const tried = await until(async () => { const g = await evaluate(() => window.__gets); return g.asked > 0 && g.answered === g.asked; }, 15000);
  await verified(true);
  await evaluate(() => { window.__st = {}; [...document.querySelectorAll('.auth-card button')].find(b => /^Unlock with/.test(b.textContent.trim()))?.click(); });
  return !!tried;
};

// Launch 1: nothing kept, every grid read held.
hold.grid = HOLD_MS;
await call('Page.navigate', { url: `${PXBASE}/` });
const s1 = await until(async () => { const s = await st(); return s.list ? s : false; }, HOLD_MS + 15000);
const t1 = s1 ? Math.round(s1.list - s1.unlocked) : null;
is(`startup: with every grid read held ${HOLD_MS} ms, the list paints within ${LIST_MS} ms of the unlock`, true,
   t1 !== null && t1 <= LIST_MS ? true : `took ${t1 === null ? 'forever' : t1 + ' ms'}`);
is('...and no grid read went out before it', 0, s1 ? await gridsBefore(s1.list) : 'no list');
hold.grid = 0;
const blobs = await until(async () => { const b = await sealed(); return b.length ? b : false; }, 8000);
is('startup: the list it showed is kept on the device', 1, blobs ? blobs.length : 0);
const blob = blobs ? blobs[0] : '';
is('...as ciphertext only', 'ct,iv,v', (() => { try { return Object.keys(JSON.parse(blob)).sort().join(','); } catch { return 'not json'; } })());
is('...with no fleet name in it', '', NAMES.filter(n => blob.includes(n)).join(' '));
const firstCount = await sessionLinks();

// Between launches the fleet moves on: a session the kept list never saw.
MAC.session('toolbox', 'docs-pass', 'need-you');

// Launch 2, cold: the session is gone (iOS drops it with the app), the list's own read is held, and
// the sensor says no until the lock has been looked at.
await verified(false);
hold.projects = HOLD_MS;
await evaluate(() => { sessionStorage.clear(); });
await call('Page.reload', { ignoreCache: false });
const locked = await lockShown();
is('startup: a cold relaunch stops at the lock', true, !!locked);
await sleep(400);
const exposed = await evaluate(async (names) => {
  const where = [];
  const txt = document.body.innerText + ' ' + document.title;
  const ls = Object.keys(localStorage).map(k => k + '=' + localStorage.getItem(k)).join('\n');
  const ss = Object.keys(sessionStorage).map(k => k + '=' + sessionStorage.getItem(k)).join('\n');
  for (const n of names) {
    if (txt.includes(n)) where.push('page:' + n);
    if (ls.includes(n)) where.push('localStorage:' + n);
    if (ss.includes(n)) where.push('sessionStorage:' + n);
  }
  return where.join(' ');
}, NAMES);
// The shell's own files are precached, and its demo fixtures use the same placeholder names as this
// world; an answer from the daemon is what must not be there.
const kept = await evaluate(async () => {
  const out = [];
  try { for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) if (new URL(r.url).pathname.startsWith('/api/')) out.push(new URL(r.url).pathname); } catch {}
  return [...new Set(out)].sort().join(' ');
});
is('startup: before the passkey, no fleet name is in the page, localStorage or sessionStorage', '', exposed);
is('...and no answer from the daemon is kept in Cache Storage', '', kept);
await tapUnlock();
const s2 = await until(async () => { const s = await st(); return s.list ? s : false; }, HOLD_MS + 15000);
const t2 = s2 ? Math.round(s2.list - s2.unlocked) : null;
is(`startup: with the list's read held ${HOLD_MS} ms, a cold relaunch paints last time's list within ${CACHED_MS} ms of the unlock`, true,
   t2 !== null && t2 <= CACHED_MS ? true : `took ${t2 === null ? 'forever' : t2 + ' ms'}`);
if (process.env.STARTUP_SHOTS) { await call('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2, mobile: true }); await sleep(300); }
await shot('phone-393-asof.png');
// How the line is set, so the desk's can be held to the phone's.
const setIn = (q) => evaluate((q) => { const m = document.querySelector(q); if (!m) return 'no line'; const c = getComputedStyle(m); return [c.color, c.fontFamily, c.fontSize, c.fontWeight, c.textTransform, c.letterSpacing].join(' '); }, q);
const phoneSet = await setIn('.topbar [data-refreshing]');
const shown = await sessionLinks();
is('...the list it kept, not a new one', firstCount, shown);
is('...said to be last time\'s, in the top bar', true, await evaluate(() => {
  const m = document.querySelector('[data-refreshing]');
  return !!m && !!m.closest('.topbar') && /as of/.test(m.textContent);
}));
is('...and the menu\'s copy, which is the desk\'s, is not drawn at phone width', 'none',
   await evaluate(() => { const m = document.querySelector('.app > .side [data-refreshing]'); return !m ? 'no copy in the menu' : m.getClientRects().length ? 'drawn' : 'none'; }));
hold.projects = 0;
const fresh = await until(async () => (await sessionLinks()) === firstCount + 1 && !(await evaluate(() => !!document.querySelector('[data-refreshing]'))), HOLD_MS + 10000);
is('startup: the fresh list replaces it, with the session it never saw, and the marker goes', true, !!fresh);
await shot('phone-393-fresh.png');

// THE DESK HAS NO TOP BAR (it is display:none past 900px), so the line that dates last time's list
// went unseen there and an old list read as the live one. Launch 3: the same cold relaunch at 1440,
// with the fleet unchanged, so anything that moves when the fresh list lands moved because of the
// line and not because of the data.
await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await sleep(1000);
await verified(false);                   // or the lock lets itself in, and the held read lands unwatched
// Under the 6 s after which the page says that the computer isn't answering (web/src/phone.jsx SILENT_MS): held for
// that long, the bar came for the moment before the answer, the sea under it was fitted anew, and a boat had moved
// 23 px that the line had nothing to do with (6 of 12 runs).
hold.projects = 5000;
await evaluate(() => { sessionStorage.clear(); });
await call('Page.reload', { ignoreCache: false });
const locked3 = await lockShown();
const tapped3 = await tapUnlock();
const s3 = await until(async () => { const s = await st(); return s.list ? s : false; }, HOLD_MS + 15000);
// The lines a person can see: laid out, inside the window, and the thing on top at its own middle.
const seen = () => evaluate(() => [...document.querySelectorAll('[data-refreshing]')].filter((m) => {
  const r = m.getBoundingClientRect();
  if (!r.width || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return false;
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return !!top && (m === top || m.contains(top));
}).map(m => m.textContent.trim()).join(' | '));
const places = () => evaluate(() => {
  const at = (q) => { const e = document.querySelector(q); if (!e) return `no ${q}`; const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(','); };
  return `row ${at('.main a[href*="/s/"]')} · sidebar ${at('.app > .side')} · first project ${at('.side-list a.nav')} · main ${at('.app > .main')} · page ${at('.main > .page')}`;
});
await sleep(2000);                       // the rest of the page has landed; the list's read is still out
const during = await places();
const said = await seen();
// A missing line is several different failures, and only one of them is the desk's: say which it was.
const readsOut = listOut;
const atLock = !s3 && await evaluate(() => !document.querySelector('.app .main'));
const why = !locked3 ? 'the relaunch never showed the lock'
  : atLock ? `still at the lock after the tap${tapped3 ? '' : ', made before the page\'s own try had its answer'}`
  : !s3 ? 'unlocked, and no list was drawn'
  : !readsOut ? 'the list\'s read had already landed, so there was no last time\'s list left to date' : '';
is('startup, 1440: while the read is out the desk says the list is last time\'s', true, /^as of [^|]*$/.test(said) ? true : `saw "${said}"${why ? ` (${why})` : ''}`);
is('...set as the phone sets it, not as the heading beside it', phoneSet, await setIn('.app > .side [data-refreshing]'));
await shot('desk-1440-asof.png');
hold.projects = 0;
const gone = await until(async () => !(await evaluate(() => !!document.querySelector('[data-refreshing]'))), HOLD_MS + 10000);
is('...until the fresh list lands, when the line goes', true, !!gone);
await sleep(500);
const after = await places();
await shot('desk-1440-fresh.png');
is('...and nothing moved when it left', during, after);
if (process.env.STARTUP_SHOTS) fs.writeFileSync(path.join(process.env.STARTUP_SHOTS, 'desk-places.txt'), `during ${during}\nafter  ${after}\n`);
await finish(0);
