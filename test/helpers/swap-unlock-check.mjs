#!/usr/bin/env node
// test/helpers/swap-unlock-check.mjs — the app taking a new client costs no second Face ID.
//
//   node test/helpers/swap-unlock-check.mjs [source tree]     # rows on stdout, as the suite reads them
//   SWAP_UNLOCK_LOG=<file>    copy the daemon's request log there at the end, for a person to read
//   SWAP_UNLOCK_DEBUG=1       the proxy's view of every request and the page's events, on stderr
//
// THE REPORT: on the installed app, the first open after a deploy asked for Face ID, then about
// three seconds later asked again. The daemon's request log showed it two ways, on three days:
//   A. the unlock, the new worker taking control, the app reloading, resume() proving the kept
//      token with a 200 — and then every read 401, and a second assert. A read the new page made
//      before resume() had put the token back went out with no token at all; its 401 landed after
//      the restore, and api.js cleared whatever token it held when the answer arrived.
//   B. the reload landing while the first Face ID was still up: one assert in the log, two sheets
//      in the owner's hand. The swap reloaded as soon as nothing was being typed.
//
// SO THIS IS THE REAL THING, IN THE ORDER THE PHONE MET IT: a real fleet-serve run from a copy of
// the tree, the real client it serves, in headless Chrome at phone size, a real passkey signed by
// Chrome's virtual authenticator, and a real service-worker swap: a new sw.js written into the
// daemon's copy of web/ and an update() asked for, so the worker installs, takes control, and the
// page's own controllerchange handler is what reloads it. Between the browser and the daemon sits a
// proxy that can HOLD a kind of request, so "its 401 landed after the restore" is arranged, not
// hoped for. The Face ID SHEET is held too: the page's navigator.credentials.get() is wrapped so
// that the real assertion is made at once and handed back only when this file says the face has
// matched (or that the sheet was dismissed). What the sheet is in this file is that wrapper, and
// every count of sheets below is a count of calls to it.
//
// What it cannot be is an iPhone: a real Face ID sheet hiding and showing the page, and an
// installed iOS app's process rules (a kill from the app switcher empties sessionStorage, measured
// on the device and recorded in web/api.js). Here a kill is a reload whose new page starts with
// sessionStorage empty (relaunch(), below, says why it is not "clear it, then reload").
import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import { rmDir } from './reap.mjs';
import { spawn, execFileSync } from 'node:child_process';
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
const DEBUG = !!process.env.SWAP_UNLOCK_DEBUG;
const dbg = (...a) => { if (DEBUG) console.error(...a); };

let browser = null, proxy = null, daemon = null;
const T = fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'swap-unlock.'));
if (!process.env.TMUX_TMPDIR) { process.env.TMUX_TMPDIR = path.join(T, 'tx'); fs.mkdirSync(process.env.TMUX_TMPDIR, { mode: 0o700 }); }
const LOG = path.join(T, 'serve.log');
async function finish(code = 0) {
  try { await browser?.close(); } catch {}
  try { proxy?.closeAllConnections?.(); proxy?.close(); } catch {}
  if (daemon) { try { process.kill(daemon.pid, 'SIGKILL'); } catch {} }
  if (process.env.SWAP_UNLOCK_LOG) { try { fs.copyFileSync(LOG, process.env.SWAP_UNLOCK_LOG); } catch {} }
  console.log(rows.join('\n'));
  try { rmDir(T); } catch {}
  process.exit(code);
}
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); finish(1); });
process.on('unhandledRejection', (e) => { console.error(String(e && e.stack || e)); finish(1); });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const until = async (fn, ms = 15000, step = 50) => { const end = Date.now() + ms; do { const v = await fn().catch(() => false); if (v) return v; await sleep(step); } while (Date.now() < end); return false; };

// ── the daemon: a copy of the tree, a HOME of its own, nothing enrolled but this browser ──
const RT = path.join(T, 'rt');
for (const d of ['bin', 'mcp', 'lib', 'web']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
fs.mkdirSync(path.join(RT, 'mods', 'ghostfleet'), { recursive: true });
fs.cpSync(path.join(SRC, 'mods', 'ghostfleet', 'hooks'), path.join(RT, 'mods', 'ghostfleet', 'hooks'), { recursive: true });
const HOME = path.join(T, 'home');
fs.mkdirSync(path.join(HOME, '.config', 'ghostfleet'), { recursive: true });
fs.mkdirSync(path.join(HOME, '.claude', 'fleet'), { recursive: true });
fs.writeFileSync(path.join(HOME, '.config/ghostfleet/local-trust'), 'off\n');
// This owner chose the whole app: with nothing chosen it opens in Ghosts, and "unlocked" never draws.
fs.writeFileSync(path.join(HOME, '.config/ghostfleet/ui-mode'), 'ghostfleet\n');
fs.mkdirSync(path.join(T, 'scratch'), { recursive: true });
fs.writeFileSync(path.join(HOME, '.config/ghostfleet/projects'), `scratch\t${path.join(T, 'scratch')}\twork\n`);
const PORT = await freePort();
const BASE = `http://localhost:${PORT}`;
const CFG = path.join(T, 'serve.json');
const env = { ...process.env, HOME, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: CFG,
              GHOSTFLEET_SERVE_AUDIT: path.join(T, 'audit.jsonl') };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') && k !== 'CLAUDE_FLEET_AWAKE') delete env[k];
delete env.CLAUDE_CONFIG_DIR; delete env.TMUX_PANE;
const cli = (...args) => { try { return { code: 0, out: execFileSync('node', [path.join(RT, 'bin', 'fleet-serve.mjs'), ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }) }; }
                           catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }; } };
cli('init', '--bind', '127.0.0.1', '--port', String(PORT), '--rp-id', 'localhost', '--origin', BASE);

// ── the proxy the browser opens: the daemon, with one kind of request held on demand ──
const PX = await freePort();
const PXBASE = `http://localhost:${PX}`;
{
  const c = JSON.parse(fs.readFileSync(CFG, 'utf8'));
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  c.origins = [...new Set([...(c.origins || []), PXBASE])];
  fs.writeFileSync(CFG, JSON.stringify(c, null, 2));
}
// Every request the page made, in order: { n, method, path, bearer, at, end, status, held }.
const seen = [];
// `bare`: hold the reads a page makes with NO token (the adapter's first two, at load) until a read
// WITH one has been answered 200 on /api/projects (resume() proving the kept session), then a beat
// more, so their 401s land after the restore. `minted`: hold the first read of each of three paths
// carrying the next token the daemon mints, until released by hand. THREE, NOT ALL OF THEM: Chrome
// opens six connections to a host, and a proxy that sits on six requests leaves the page none for
// the lock's own challenge, so the next unlock waits behind reads that will never be answered and
// the check reads that as a lock that cannot be opened.
const hold = { bare: null, minted: null };
const BARE = new Set(['/api/automations', '/api/ghosts']);
// Two the screen guards (web/src/adapter.js: a refusal there can lock the app) and one it does not.
const MINTED = new Set(['/api/projects', '/api/usage', '/api/ghosts']);
proxy = http.createServer((req, res) => {
  const p = (req.url || '').split('?')[0];
  const auth = String(req.headers.authorization || '');
  const bearer = /^Bearer (.+)$/.exec(auth)?.[1] || '';
  const row = { n: seen.length, method: req.method, path: p, bearer: bearer === 'null' ? '' : bearer, at: Date.now(), end: 0, status: 0, held: '',
                doc: String(req.headers['x-gf-doc'] || '') };
  seen.push(row);
  const forward = () => {
    const up = http.request({ host: '127.0.0.1', port: PORT, method: req.method, path: req.url, headers: req.headers }, (ur) => {
      row.status = ur.statusCode;
      const parts = [];
      ur.on('data', (d) => parts.push(d));
      ur.on('end', () => {
        const buf = Buffer.concat(parts);
        res.on('finish', () => {
          row.end = Date.now();
          // Only a 200 asked AFTER a bare read was held: the app polls the list every few seconds,
          // and one from before the reload proves nothing about the new page's session.
          if (hold.bare && hold.bare.first >= 0 && row.n > hold.bare.first && row.bearer && p === '/api/projects' && row.status === 200) hold.bare.open();
          dbg(`px ${row.n} ${row.method} ${p} ${row.bearer ? 'T:' + row.bearer.slice(0, 6) : 'bare'} doc:${row.doc || '-'} -> ${row.status}${row.held ? ' (held: ' + row.held + ')' : ''}`);
        });
        // The token a passkey just minted, so its reads can be told from the next one's.
        if (p === '/api/auth/assert' && row.status === 200 && hold.minted && !hold.minted.token) {
          try { hold.minted.token = JSON.parse(buf.toString('utf8')).token || ''; } catch {}
        }
        res.writeHead(ur.statusCode, ur.headers); res.end(buf);
      });
    });
    up.on('error', () => { try { res.writeHead(502).end(); } catch {} });
    req.pipe(up);
  };
  if (hold.bare && !row.bearer && BARE.has(p)) {
    row.held = 'bare';
    if (hold.bare.first < 0) hold.bare.first = row.n;
    hold.bare.wait.then(forward);
    return;
  }
  if (hold.minted && hold.minted.token && row.bearer === hold.minted.token && MINTED.has(p) && !hold.minted.q.some(x => x.row.path === p)) {
    row.held = 'minted';
    hold.minted.q.push({ row, go: forward });
    return;
  }
  forward();
}).listen(PX, '127.0.0.1');
function armBare() {
  let open;
  const wait = new Promise((r) => { open = () => setTimeout(r, 300); });
  // Never held for ever: a tree that never proves a kept session still gets its answers.
  setTimeout(() => open(), 12000);
  hold.bare = { wait, open: () => open(), first: -1 };
}

// ── start it ──
daemon = spawn('node', [`--title=ghostfleet-test:${process.env.TMUX_TMPDIR}/fleet-serve.mjs`, path.join(RT, 'bin', 'fleet-serve.mjs')],
               { env, stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')] });
try { fs.appendFileSync(path.join(process.env.TMUX_TMPDIR, 'serve.pids'), `${daemon.pid}\n`); } catch {}
const up = await until(async () => (await request(BASE, 'GET', '/healthz')).status === 200, 8000, 100);
if (!up) { is('the daemon comes up', 'up', `down: ${fs.readFileSync(LOG, 'utf8').slice(0, 300)}`); await finish(1); }
const daemonLog = () => { try { return fs.readFileSync(LOG, 'utf8'); } catch { return ''; } };
// The daemon's own count, from its own request log: the line it writes for every request.
const asserts = () => (daemonLog().match(/ POST \/api\/auth\/assert -> 200 /g) || []).length;

const code = (cli('enroll', 'browser').out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
const pb = new Authenticator({ rpId: 'localhost', origin: PXBASE });
is('the browser\'s passkey enrols', 200, (await pb.enroll(PXBASE, code)).status);
const enrolAsserts = asserts();

// ── the browser ──
try {
  browser = await launch({ width: 390, height: 844, scale: 2, mobile: true });
} catch (e) {
  if (/no chrome/.test(String(e.message))) { rows.push(`#SKIP${US}a new client taking over, in a browser${US}no chrome`); await finish(0); }
  throw e;
}
const { call, evaluate } = browser;
// What the page did, in node's clock so it lines up with the proxy's: each new document, each
// controllerchange, each sheet and each signature handed back.
const ev = [];
browser.onEvent((m, p) => {
  if (m === 'Runtime.bindingCalled' && p.name === '__gfSwap') { ev.push({ at: Date.now(), what: p.payload }); dbg(`ev ${p.payload}`); }
  if (m === 'Runtime.exceptionThrown') console.error('page threw:', (p.exceptionDetails && (p.exceptionDetails.exception?.description || p.exceptionDetails.text) || '').split('\n')[0]);
});
await call('Runtime.addBinding', { name: '__gfSwap' });
await call('WebAuthn.enable', { enableUI: false });
const { authenticatorId } = await call('WebAuthn.addVirtualAuthenticator', { options: {
  protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
  isUserVerified: true, automaticPresenceSimulation: true } });
await call('WebAuthn.addCredential', { authenticatorId, credential: {
  credentialId: pb.credId.toString('base64'), isResidentCredential: false, rpId: 'localhost',
  privateKey: pb.priv.export({ format: 'der', type: 'pkcs8' }).toString('base64'), signCount: pb.counter } });
const verified = (v) => call('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: v });
const KEY = `gf.session:${PXBASE}`;
await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const ev = (k) => { try { window.__gfSwap(k); } catch {} };
  // THE KILL, landing (relaunch() below): this document is the new process, so it starts with
  // nothing in sessionStorage, whatever the page before it wrote there on its way out.
  try { if (localStorage.getItem('gf.test.killed')) { localStorage.removeItem('gf.test.killed'); sessionStorage.clear(); } } catch {}
  ev('doc');
  // WHICH PAGE SENT IT. Every fetch this document makes carries its id, so the proxy can tell a
  // read the relaunched page made from one the page it replaced made in the last moments before
  // it went (see the relaunch rows). The client reads with fetch alone, and the worker sends no
  // token, so an untagged row with a token is still counted, never excused.
  const doc = Math.random().toString(36).slice(2, 10);
  window.__gfDoc = doc;
  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    try {
      const h = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
      h.set('x-gf-doc', doc);
      init = { ...(init || {}), headers: h };
    } catch {}
    return realFetch.call(this, input, init);
  };
  try { if (!localStorage.getItem('gf.cred:${PXBASE}')) localStorage.setItem('gf.cred:${PXBASE}', ${JSON.stringify(pb.credentialId)}); } catch {}
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('controllerchange', () => ev('cc'));
  // THE SHEET. The real assertion is made at once; with gf.test.holdSheet set (spent by the first
  // call that sees it) it is handed to the page only when __releaseSheet() is called, which is the
  // face matching, or __releaseSheet(true), which is the sheet dismissed.
  const proto = Object.getPrototypeOf(navigator.credentials);
  const real = proto.get;
  proto.get = function (o) {
    ev('sheet');
    const p = real.call(this, o);
    let held = false;
    try { held = !!localStorage.getItem('gf.test.holdSheet'); localStorage.removeItem('gf.test.holdSheet'); } catch {}
    if (!held) return p.then((c) => { ev('signed'); return c; });
    return new Promise((resolve, reject) => {
      window.__releaseSheet = (dismiss) => {
        if (dismiss) { ev('dismissed'); reject(new DOMException('the sheet was dismissed', 'NotAllowedError')); }
        else p.then((c) => { ev('signed'); resolve(c); }, reject);
      };
    });
  };
})();` });

const count = (what, from = 0) => ev.slice(from).filter(e => e.what === what).length;
const firstAt = (what, from = 0) => ev.slice(from).find(e => e.what === what)?.at || 0;
const unlocked = () => evaluate(() => !!document.querySelector('.app .main') && !document.querySelector('.auth-card'));
const lockShown = () => evaluate(() => [...document.querySelectorAll('.auth-card button')].some(b => /^Unlock with/.test(b.textContent.trim())));
const stored = () => evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null')?.t || null; } catch { return null; } }, KEY);
// The unlock TAP. The lock fetches its challenge when it is drawn, and a tap before that lands
// says "tap again", which is the product working; so the tap is repeated until an assert goes out.
async function tapUnlock() {
  const from = seen.length;
  const state = () => evaluate(() => import('/passkey.js').then((pk) => JSON.stringify({
    card: document.querySelector('.auth-card')?.innerText.replace(/\s+/g, ' ').slice(0, 200) || null,
    unlocking: pk.unlocking(), prepared: pk.prepared(), preparing: pk.preparing(), busy: pk.busy(), pending: pk.pending(),
    disabled: [...document.querySelectorAll('.auth-card button')].map(b => b.textContent.trim() + (b.disabled ? ' (disabled)' : '')),
  })));
  if (DEBUG) dbg('tap: before', await state().catch(e => String(e)));
  const ok = await until(async () => {
    await evaluate(() => { [...document.querySelectorAll('.auth-card button')].find(b => /^Unlock with/.test(b.textContent.trim()))?.click(); return true; });
    await sleep(300);
    return seen.slice(from).some(r => r.path === '/api/auth/assert' && r.status === 200);
  }, 15000, 200);
  if (DEBUG && !ok) dbg('tap: failed', await state().catch(e => String(e)));
  return ok;
}
// A KILL FROM THE APP SWITCHER, AND A RELAUNCH. On the phone the old process is gone at once and
// the new one starts with sessionStorage empty. It used to be sessionStorage cleared by the old
// page and then a reload, which is not atomic: the old page lives until the reload commits, it is
// unlocked and polling, and every authenticated answer it gets moves the session's deadline
// (api.js slid()), which writes the token back into sessionStorage. The new page then restored it
// and resumed, with no lock to show. Measured by holding that window open past the app's next
// poll: the token was back after about 5 s, and the rows read exactly as a red Linux run did (no
// lock in 15 s, a token kept, 14 token reads from the relaunched page). A runner slow enough to
// commit the reload after a poll's answer had landed is all it took. So the old page now only sets
// a flag, and the NEW page empties sessionStorage before any script of the app runs (the injected
// script above), which nothing the old page does on its way out can undo.
async function relaunch(holdSheet = false) {
  await evaluate((hold) => { localStorage.setItem('gf.test.killed', '1'); if (hold) localStorage.setItem('gf.test.holdSheet', '1'); return true; }, holdSheet);
  await call('Page.reload', {});
}
// A NEW CLIENT, as a deploy makes one: sw.js changed on the daemon's disk, and the page told to
// look for an update (a phone looks on its own, on a navigation and on a timer). The worker then
// does what it always does — installs, skips waiting, claims — and the page gets controllerchange.
let swaps = 0;
const SW = path.join(RT, 'web', 'sw.js');
const SW0 = fs.readFileSync(SW, 'utf8');
async function newClient() {
  swaps++;
  const next = SW0.replace(/^const VERSION = '([^']+)';/m, (_, v) => `const VERSION = '${v}-swap${swaps}';`);
  if (next === SW0) throw new Error('sw.js no longer declares `const VERSION = \'…\';` where this check bumps it');
  fs.writeFileSync(SW, next);
  await evaluate(() => { navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {}); return true; });
}

// ── 1. the first open: one Face ID, and the worker takes the page ─────────────────────────
await call('Page.navigate', { url: `${PXBASE}/` });
is('first open: the passkey lets the app in by itself', true, !!(await until(unlocked, 20000)));
is('...and a service worker controls the page', true, !!(await until(() => evaluate(() => !!navigator.serviceWorker.controller), 15000)));
const A1 = asserts() - enrolAsserts;
is('...for one assert', 1, A1);

// ── 2. a kill and a relaunch starts locked (both directions: the fix keeps none of this open) ──
await verified(false);                         // the automatic attempt is refused, so the lock stays up to be looked at
{
  const s0 = seen.length, a0 = asserts(), t0 = Date.now();
  const before = await evaluate(() => window.__gfDoc || '');
  await relaunch();
  is('a kill and a relaunch starts at the lock', true, !!(await until(lockShown, 15000)));
  await sleep(800);
  is('...with no session kept', null, await stored());
  if (DEBUG) {
    dbg(`relaunch: s0=${s0}, the page before it doc:${before || '-'}, the page after it doc:${await evaluate(() => window.__gfDoc || '').catch(() => '?')}`);
    for (const r of seen.slice(s0)) dbg(`relaunch ${r.n} +${r.at - t0}ms ${r.method} ${r.path} ${r.bearer ? 'T:' + r.bearer.slice(0, 6) : 'bare'} -> ${r.status} from ${!r.doc ? 'no page' : r.doc === before ? 'THE PAGE BEFORE' : 'the relaunched page'}`);
    dbg(`relaunch: token reads answered 200: all ${seen.slice(s0).filter(r => r.bearer && r.status === 200).length}, the relaunched page's ${seen.slice(s0).filter(r => r.bearer && r.status === 200 && r.doc !== before).length}`);
  }
  // THE PAGE BEING KILLED IS STILL ALIVE when s0 is taken, unlocked, polling, its token in memory,
  // and it stays alive until the reload commits. A read it sends in that window is answered 200 and
  // lands in seen after s0, so counting every row read the dying page's last poll as the relaunched
  // one's: want 0, got 1, once on a CI runner and in none of six runs on a desk at rest. The window
  // is the round trips of the kill and the reload, 3 ms to the reload's first request here, wider
  // on a busy runner (and the same window is the one relaunch() closes for the token itself).
  // Held open on purpose for one poll it is exactly that: three token reads
  // answered 200 after s0, every one of them from the page before, none from the relaunched one.
  // So only the reads the page BEFORE did not send are counted (each fetch carries its page's id,
  // see above), and a relaunched page that kept its token is still red, however fast or slow the
  // machine: skipping the clear on purpose gave got 8, all of them the relaunched page's.
  is('...nothing read with a token', 0, seen.slice(s0).filter(r => r.bearer && r.status === 200 && r.doc !== before).length);
  is('...and no assert', a0, asserts());
}
await verified(true);

// ── 3. B: a new client takes control while the Face ID sheet is up ─────────────────────────
{
  const e0 = ev.length, a0 = asserts();
  await relaunch(true);
  is('B: a cold launch puts the sheet up by itself', true, !!(await until(async () => count('sheet', e0) >= 1, 15000)));
  const docs = count('doc', e0);
  await newClient();
  is('B: a new client takes control while the sheet is up', true, !!(await until(async () => count('cc', e0) >= 1, 20000)));
  await sleep(2000);
  is('B: ...and the app does not reload under the sheet', docs, count('doc', e0));
  await evaluate(() => { if (window.__releaseSheet) window.__releaseSheet(); return true; }).catch(() => {});
  const reloaded = await until(async () => count('doc', e0) > docs, 15000);
  is('B: ...it reloads once the face has matched', true, !!reloaded);
  const assertRow = seen.find(r => r.at >= (ev[e0]?.at || 0) && r.path === '/api/auth/assert' && r.status === 200);
  const docAt = ev.slice(e0).filter(e => e.what === 'doc')[docs]?.at || 0;
  is('B: ...after the assertion was answered, not before', true,
     assertRow && docAt ? docAt > assertRow.end : `assert ${assertRow ? 'answered at ' + assertRow.end : 'never answered'}, reload at ${docAt || 'never'}`);
  is('B: ...and lands unlocked', true, !!(await until(unlocked, 15000)));
  await sleep(1500);
  is('B: ONE sheet across the swap', 1, count('sheet', e0));
  is('B: ...and ONE assert in the daemon\'s own log', a0 + 1, asserts());
}

// ── 4. A: the reload with a live session, while a read made with no token is out ─────────────
{
  const e0 = ev.length, s0 = seen.length, a0 = asserts();
  const before = await stored();
  is('A: the app holds a session before the swap', true, !!before);
  armBare();
  await newClient();
  is('A: a new client takes control of the unlocked app', true, !!(await until(async () => count('cc', e0) >= 1, 20000)));
  is('A: ...and the app reloads at once, with nothing to wait for', true, !!(await until(async () => count('doc', e0) >= 1, 10000)));
  const bare = await until(async () => { const h = seen.slice(s0).filter(r => r.held === 'bare'); return h.length && h.every(r => r.end) ? h : false; }, 20000);
  const proved = seen.slice(s0).find(r => r.bearer && r.path === '/api/projects' && r.status === 200);
  is('A: the new page read something before its session was back, with no token', true, !!(bare && bare.length));
  is('A: ...its 401 landed after the kept session had been proved with a 200', true,
     bare && proved ? bare.every(r => r.status === 401 && r.end > proved.end) : `held ${bare ? bare.map(r => r.path + ' ' + r.status).join(',') : 'nothing'}, proved ${proved ? 'yes' : 'no'}`);
  hold.bare = null;
  const lastBare = bare ? Math.max(...bare.map(r => r.end)) : Date.now();
  const still = await until(async () => seen.slice(s0).some(r => r.bearer === before && r.status === 200 && r.at > lastBare), 12000);
  is('A: the app goes on reading with the session it kept', true, !!still);
  is('A: ...is still unlocked', true, await unlocked());
  // Compared, never printed: a row's want and got land in the suite's output.
  is('A: ...on the same session', true, (await stored()) === before);
  is('A: ...with no sheet and no assert', '0 sheets, 0 asserts', `${count('sheet', e0)} sheets, ${asserts() - a0} asserts`);
}

// ── 5. B, dismissed: the swap still waits, and goes once the sheet has gone ──────────────────
{
  const e0 = ev.length;
  await relaunch(true);
  await until(async () => count('sheet', e0) >= 1, 15000);
  const docs = count('doc', e0);
  await newClient();
  await until(async () => count('cc', e0) >= 1, 20000);
  await sleep(2000);
  is('B, dismissed: no reload while the sheet is up', docs, count('doc', e0));
  await evaluate(() => { if (window.__releaseSheet) window.__releaseSheet(true); return true; }).catch(() => {});
  is('B, dismissed: ...and it reloads once the sheet is dismissed', true, !!(await until(async () => count('doc', e0) > docs, 15000)));
  // The new page is a cold one with nothing to resume, and tries the sensor by itself: in again.
  await until(unlocked, 15000);
}

// ── 6. both directions: a 401 for the token the app HOLDS still clears it and locks ──────────
await verified(false);                         // nothing lets itself back in behind the lock
{
  const a0 = asserts();
  const t = await stored();
  is('the app holds a session', true, !!t);
  is('...which the daemon ends', 200, (await request(BASE, 'POST', '/api/auth/end', { headers: { authorization: `Bearer ${t}` } })).status);
  is('a 401 for the token the app holds locks it', true, !!(await until(lockShown, 15000)));
  is('...and clears that token', null, await stored());
  is('...and nothing let itself back in', a0, asserts());
}
await verified(true);

// ── 7. a 401 for a token that has since been REPLACED locks nothing ──────────────────────────
// A relock, then a new unlock, with reads from the session before still out: their 401s land on
// the new one. Arranged with the reads the app makes as it lands, held at the proxy.
{
  hold.minted = { token: '', q: [] };
  is('an unlock', true, !!(await tapUnlock()));
  const first = hold.minted.token;
  const q = await until(async () => (hold.minted.q.length >= MINTED.size ? hold.minted.q : false), 10000);
  is('...whose landing reads are held', true, !!q);
  is('...and the daemon ends that session', 200, (await request(BASE, 'POST', '/api/auth/end', { headers: { authorization: `Bearer ${first}` } })).status);
  // One of them answered: the session the app holds is dead, and the app locks for it.
  const i = hold.minted.q.findIndex(x => x.row.path === '/api/projects');
  const [one] = hold.minted.q.splice(i < 0 ? 0 : i, 1);
  one.go();
  is('...one of them is refused and the app locks', true, !!(await until(lockShown, 15000)));
  const late = hold.minted.q.splice(0);
  hold.minted = null;
  const a0 = asserts();
  is('a new unlock', true, !!(await tapUnlock()));
  is('...lands', true, !!(await until(unlocked, 15000)));
  const next = await stored();
  is('...on a new session', true, !!next && next !== first);
  // The rest of the old session's reads answer now, on the new one.
  for (const x of late) x.go();
  const answered = await until(async () => (late.every(x => x.row.end) ? true : false), 10000);
  is(`the old session's other ${late.length} reads are refused after the new unlock`, true,
     answered && late.every(x => x.row.status === 401) ? true : late.map(x => `${x.row.path} ${x.row.status}`).join(','));
  // Among them, reads the app locks on (web/src/adapter.js guard) and one it does not, so both the
  // client's own refusal and the screen's reaction to it are asked.
  is('...including one the app guards', true, late.some(x => ['/api/projects', '/api/usage'].includes(x.row.path)) || late.map(x => x.row.path).join(','));
  await sleep(2500);
  is('...and the app is still unlocked', true, await unlocked());
  is('...on the new session', true, (await stored()) === next);
  is('...with no further assert', a0 + 1, asserts());
}

await finish(0);
