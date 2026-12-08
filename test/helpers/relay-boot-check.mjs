#!/usr/bin/env node
// test/helpers/relay-boot-check.mjs — the phone's bootstrap (web/relay/), built as it ships, in a
// real browser, against the real relay and two real machines (docs/relay.md §7, §8, §11, §15).
//
//     node test/helpers/relay-boot-check.mjs [<screenshot dir>]
//
// One "name <US> want <US> got" row per check, or a #SKIP row when there is no Chrome or vite.
//
// WHAT IS REAL. ee/relay/server.mjs is the relay. Each machine is bin/fleet-serve.mjs, joined to
// it by invite with `--client http://localhost:<site>`, and paired with `fleet-serve relay pair`.
// The page is scripts/build-relay.mjs's output, served as files under its own policy. The passkey
// is Chrome's virtual authenticator (with user verification), so the ceremony, the clientDataJSON
// and the machine's checks are the shipping ones. Nothing on the wire is built by this file.
//
// WHAT IS STAGED, AND WHY EACH IS HONEST:
//   - A TAP stands between the browser and the relay, a WebSocket proxy that forwards every
//     message and records each one's direction and length. It is where a hostile network sits,
//     so it is where the wrong key (message 1 replaced) and the flipped byte are made, and where
//     "nothing more was sent" is counted. The relay's own answers (offline, busy, the month) are
//     unauthenticated by design (§5.2), so the tap may also speak them.
//   - The second machine, `toolbox`, is fleet-serve with the /api/ui-doc route taken out (one
//     sed, asserted to match once): a machine older than this bootstrap, which is §11's "needs a
//     newer ghostfleet". It is otherwise the same daemon, so it pairs and signs in for real.
//   - The page runs as the installed iPhone app: an iPhone user agent and navigator.standalone.
//     iOS itself is the simulator's to prove (the PR says what was measured there). The landing
//     row runs the same page as Safari, with standalone false.
//   - navigator.credentials is wrapped to say NotAllowedError once on request (what WebKit says
//     when a call was not made from a tap), and to hand back an earlier assertion on request:
//     the replay row presents session A's signature in session B. The wrapper never makes a
//     signature; the virtual authenticator does.
//   - navigator.clipboard is the wrapper's too: what iOS's Paste would hand the page, and what the
//     landing's Copy wrote. That a tap in the installed app raises iOS's Paste and gets the
//     clipboard was measured on the simulator; the bytes are the browser's to carry.
//   - A cold launch of the installed app is a navigation to the address it was added with, link
//     and all (measured on iOS 26.5), so the relaunch row is a navigation to a link already used.
//
// Watched red, one change at a time (the PR lists each): the readMessage failure taken as success,
// the decrypt failure read on, the other-machine refusal removed, the challenge's session binding
// removed on the machine, the used and the expired window's checks removed on the machine, an
// accept button added to the wrong-key sheet, a message sent after the wrong key, the landing's
// link not given back to the address, and the launch link acted on again.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from '../../lib/browser.mjs';
import { wsAccept, wsConnect } from '../../lib/relay/ws.mjs';
import * as P from '../../lib/relay/protocol.mjs';
import { uiDoc } from '../../lib/relay/ui-doc.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.argv[2] ? path.resolve(process.argv[2]) : null;
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const skip = (what, why) => { rows.push('#SKIP' + US + what + US + why); };
const cleanups = [];
const done = async (code = 0) => {
  for (const f of cleanups.reverse()) { try { await f(); } catch {} }
  console.log(rows.join('\n'));
  process.exit(code);
};
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); done(1); });
process.on('unhandledRejection', (e) => { console.error(String(e && e.stack || e)); done(1); });

const until = async (cond, ms = 15000, step = 100) => {
  const t0 = Date.now();
  let v = await cond();
  while (!v && Date.now() - t0 < ms) { await sleep(step); v = await cond(); }
  return v;
};
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

let vite = true;
try { await import('vite'); } catch { vite = false; }
if (!vite) { skip('the bootstrap in a browser', 'vite is not installed'); await done(0); }
if (!fs.existsSync(path.join(ROOT, 'web', 'phone.css'))) {
  is('the phone client is built (its stylesheet is part of the machine\'s document)', 'web/phone.css', 'missing: run pnpm run build');
  await done(1);
}

const D = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-boot-'));
cleanups.push(() => fs.rmSync(D, { recursive: true, force: true }));

// ── the relay ─────────────────────────────────────────────────────────────────────────────
const { startRelay } = await import('../../ee/relay/server.mjs');
const { run: admin } = await import('../../ee/relay/admin.mjs');
const RELAY_DATA = path.join(D, 'relay-data');
const relay = await startRelay({ data: RELAY_DATA, port: 0, limits: { dbPoll: 50 } });
cleanups.push(() => relay.close());

// ── the tap ───────────────────────────────────────────────────────────────────────────────
// Every phone socket the browser opens lands here and is piped to the relay's phone endpoint.
// conns[i] = { frames: [{dir, bin, len, text}], down, up, closed }.
function startTap(upstream) {
  const t = { conns: [], bin: null, text: null, refuse: false };
  const srv = http.createServer((q, s) => { s.writeHead(404); s.end(); });
  srv.on('upgrade', async (req, sock, head) => {
    if (t.refuse || new URL(req.url, 'http://x').pathname !== P.PATH_PHONE) { sock.destroy(); return; }
    const down = wsAccept(req, sock, head, { maxMessage: P.MAX_FRAME });
    if (!down) return;
    const c = { frames: [], down, up: null, closed: null };
    t.conns.push(c);
    const early = [];
    const fwd = (dir, m, bin, to) => {
      if (!bin) {
        const text = String(m);
        c.frames.push({ dir, bin: false, text });
        const out = t.text ? t.text(dir, text, c) : text;
        if (out == null) return;
        return to.send(out);
      }
      const bytes = Uint8Array.from(m);
      const idx = c.frames.filter((f) => f.dir === dir && f.bin).length;
      c.frames.push({ dir, bin: true, len: bytes.length, idx });
      const out = t.bin ? t.bin(dir, idx, bytes, c) : bytes;
      if (out != null) to.send(out);
    };
    down.on('message', (m, bin) => (c.up ? fwd('up', m, bin, c.up) : early.push([m, bin])));
    down.on('close', (code) => { c.closed = c.closed || { by: 'phone', code }; try { c.up?.close(1000); } catch {} });
    try { c.up = await wsConnect(upstream, { maxMessage: P.MAX_FRAME }); }
    catch { down.close(1011, 'no relay'); return; }
    c.up.on('message', (m, bin) => fwd('down', m, bin, down));
    c.up.on('close', (code, reason) => { c.closed = c.closed || { by: 'relay', code }; if (down.open) down.close(code, reason); });
    for (const [m, bin] of early.splice(0)) fwd('up', m, bin, c.up);
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => {
    t.port = srv.address().port;
    t.url = `http://127.0.0.1:${t.port}/relay`;
    t.close = () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); });
    t.last = () => t.conns[t.conns.length - 1];
    t.count = (c, dir) => c.frames.filter((f) => f.dir === dir && f.bin).length;
    res(t);
  }));
}
const tap = await startTap(P.endpoint(relay.url, 'phone'));
cleanups.push(() => tap.close());

// ── the site, built as it ships ───────────────────────────────────────────────────────────
const { buildRelay } = await import('../../scripts/build-relay.mjs');
const SITE_DIR = path.join(D, 'site');
const relayOrigin = `ws://127.0.0.1:${new URL(relay.url).port}`;
const built = await buildRelay({ out: SITE_DIR, origins: `ws://127.0.0.1:${tap.port} ${relayOrigin}`, loopback: true });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json',
                '.png': 'image/png', '.woff2': 'font/woff2' };
const site = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]);
  const p = path.join(SITE_DIR, rel === '/' ? 'index.html' : rel.replace(/^\/+/, ''));
  if (!path.resolve(p).startsWith(SITE_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(p, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
cleanups.push(() => new Promise((r) => { site.closeAllConnections?.(); site.close(() => r()); }));
const SITE = `http://localhost:${site.address().port}`;

// ── the machines ──────────────────────────────────────────────────────────────────────────
// `old`: the same fleet-serve with the ui-doc route taken out, run from a tree of links to this
// checkout so every other file is the one that ships.
function oldTree() {
  const T = path.join(D, 'old-tree');
  fs.mkdirSync(path.join(T, 'bin'), { recursive: true });
  for (const e of fs.readdirSync(ROOT)) if (e !== 'bin' && e !== '.git') fs.symlinkSync(path.join(ROOT, e), path.join(T, e));
  for (const e of fs.readdirSync(path.join(ROOT, 'bin'))) if (e !== 'fleet-serve.mjs') fs.symlinkSync(path.join(ROOT, 'bin', e), path.join(T, 'bin', e));
  const src = fs.readFileSync(path.join(ROOT, 'bin', 'fleet-serve.mjs'), 'utf8');
  const ROUTE = "if (p === '/api/ui-doc' || p.startsWith('/api/ui-doc/')) {";
  const n = src.split(ROUTE).length - 1;
  fs.writeFileSync(path.join(T, 'bin', 'fleet-serve.mjs'), src.replace(ROUTE, 'if (false) {'));
  return { serve: path.join(T, 'bin', 'fleet-serve.mjs'), n };
}
async function startMachine(name, { old = false } = {}) {
  const M = path.join(D, name);
  fs.mkdirSync(path.join(M, 'home'), { recursive: true });
  const env = { ...process.env, HOME: path.join(M, 'home'), GHOSTFLEET_SERVE_CONFIG: path.join(M, 'serve.json'),
    GHOSTFLEET_SERVE_AUDIT: path.join(M, 'audit.jsonl'), CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_RELAY_POLL_MS: '150',
    SHELL: '/bin/sh', GHOSTFLEET_SERVE_RETRY_MS: '100' };
  for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_FLEET_SOCK', 'TMUX', 'TMUX_PANE']) delete env[k];
  let serve = path.join(ROOT, 'bin', 'fleet-serve.mjs'), routes = 1;
  if (old) ({ serve, n: routes } = oldTree());
  const cli = (...args) => new Promise((res) => execFile(process.execPath, [serve, ...args], { env, encoding: 'utf8', timeout: 20000 },
    (err, stdout, stderr) => res({ code: err ? err.code ?? 1 : 0, out: stdout, err: stderr })));
  const out = [];
  admin(['--data', RELAY_DATA, 'invite', '--label', name], { env: {}, out: (s) => out.push(s) });
  const port = await freePort();
  const init = await cli('init', '--bind', '127.0.0.1', '--port', String(port));
  if (init.code) throw new Error(`${name}: init failed: ${init.err}`);
  const j = await cli('relay', 'join', relay.url, out[0], '--client', SITE);
  if (j.code) throw new Error(`${name}: join failed: ${j.err}`);
  const RJ = path.join(M, 'relay', 'relay.json');
  const id = readJson(RJ).machine;
  const log = fs.openSync(path.join(M, 'serve.log'), 'w');
  const daemon = spawn(process.execPath, [serve], { env, stdio: ['ignore', log, log] });
  const stop = () => new Promise((res) => {
    if (daemon.exitCode !== null || daemon.signalCode) return res();
    daemon.once('exit', res); daemon.kill('SIGTERM');
    setTimeout(() => { try { daemon.kill('SIGKILL'); } catch {} }, 8000).unref();
  });
  cleanups.push(stop);
  const up = await until(() => readJson(path.join(M, 'relay', 'status.json'))?.state === 'up' && relay.live.has(id), 20000);
  if (!up) throw new Error(`${name}: the link never came up (${fs.readFileSync(path.join(M, 'serve.log'), 'utf8').slice(-400)})`);
  // A pairing link, its relay pointed at the tap.
  const pair = async () => {
    const p = await cli('relay', 'pair', '--name', name);
    const raw = (p.out.match(/https?:\/\/\S+#\S+/) || [''])[0];
    const u = new URL(raw);
    const f = new URLSearchParams(u.hash.slice(1));
    const code = f.get('pair');
    f.set('r', tap.url);
    return { link: `${u.origin}/#${f}`, code, raw };
  };
  return { name, id, cli, pair, stop, relayJson: RJ, routes, devices: () => readJson(RJ)?.devices || [] };
}

let acme, tool;
try {
  acme = await startMachine('acme-api');
  tool = await startMachine('toolbox', { old: true });
} catch (e) {
  is('both machines joined the relay', 'joined', String(e.message).slice(0, 300));
  await done(1);
}
is('the older machine is this fleet-serve less its ui-doc route (one match)', 1, tool.routes);

// ── the browser ───────────────────────────────────────────────────────────────────────────
let b;
try {
  // cspRow off: the frame's refused fetch below is deliberate, and this check asserts its own row
  // (that refusal, and no other).
  b = await launch({ width: 390, height: 844, scale: 2, mobile: true, cspRow: false, args: ['--host-resolver-rules=MAP localhost 127.0.0.1'] });
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) { skip('the bootstrap in a browser', 'no chrome'); await done(0); }
  throw e;
}
cleanups.push(() => b.close());
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
await b.call('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone' });
await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await b.call('WebAuthn.enable', { enableUI: false });
const { authenticatorId } = await b.call('WebAuthn.addVirtualAuthenticator', { options: {
  protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });

// The frame's own world. Chrome runs a sandboxed frame in a process of its own, so the page's
// session never sees its scripts: auto-attach hands over a session for each frame target, and
// the newest one is the frame on screen. (An in-process frame would show up as a context of the
// page instead; that path is kept so the check does not depend on which one this Chrome does.)
const frames = [];
const ctxs = new Map();
b.onEvent((m, p) => {
  if (m === 'Target.attachedToTarget' && p.targetInfo?.type === 'iframe') {
    const s = b.session(p.sessionId);
    frames.push({ id: p.targetInfo.targetId, sid: p.sessionId, s });
    s.call('Log.enable').catch(() => {});
    s.call('Runtime.runIfWaitingForDebugger').catch(() => {});
  } else if (m === 'Target.detachedFromTarget') {
    const i = frames.findIndex((f) => f.sid === p.sessionId);
    if (i >= 0) frames.splice(i, 1);
  } else if (m === 'Runtime.executionContextCreated') ctxs.set(p.context.id, p.context);
  else if (m === 'Runtime.executionContextDestroyed') ctxs.delete(p.executionContextId);
  else if (m === 'Runtime.executionContextsCleared') ctxs.clear();
});
await b.call('Runtime.enable');
await b.call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
async function frameEval(fn, ...args) {
  const expression = `(${fn})(${args.map((a) => JSON.stringify(a)).join(',')})`;
  let r;
  if (frames.length) {
    r = await frames[frames.length - 1].s.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  } else {
    const { frameTree } = await b.call('Page.getFrameTree');
    const child = (frameTree.childFrames || [])[0]?.frame;
    if (!child) return { none: 'no frame' };
    const ctx = [...ctxs.values()].find((c) => c.auxData?.frameId === child.id && c.auxData?.isDefault);
    if (!ctx) return { none: 'no context for the frame' };
    r = await b.call('Runtime.evaluate', { expression, contextId: ctx.id, returnByValue: true, awaitPromise: true });
  }
  if (r.exceptionDetails) return { none: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result?.value;
}

// The page as the installed app (standalone) or as a Safari tab, with the credentials wrapper.
let scriptId = null;
async function as({ standalone }) {
  if (scriptId) await b.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId });
  ({ identifier: scriptId } = await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    if (window.top !== window) return;
    ${standalone ? "Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });" : ''}
    const G = window.__gf = { denyCreate: 0, denyGet: 0, capture: false, replay: false, creates: 0, clip: null, copied: null, reads: 0 };
    // The clipboard, as iOS gives it to a page: read on a tap (the system's Paste), written on one.
    // clip null is a refusal; anything else is what the person copied.
    if (navigator.clipboard) {
      navigator.clipboard.readText = async () => { G.reads++; if (G.clip == null) throw new DOMException('not allowed', 'NotAllowedError'); return G.clip; };
      navigator.clipboard.writeText = async (t) => { G.copied = String(t); };
    }
    const c = navigator.credentials, oc = c.create.bind(c), og = c.get.bind(c);
    c.create = (o) => { G.creates++; if (G.denyCreate > 0) { G.denyCreate--; return Promise.reject(new DOMException('a tap is needed', 'NotAllowedError')); } return oc(o); };
    // capture: the authenticator signs this session's challenge, the result is kept byte for byte
    // in this tab's sessionStorage, and the page is told the person cancelled, so it is never
    // sent and its challenge is never spent. replay: the kept one is handed back instead of
    // asking the authenticator, in whatever session is asking.
    const B = (x) => (x ? btoa(String.fromCharCode(...new Uint8Array(x))) : null);
    const U = (x) => (x == null ? null : Uint8Array.from(atob(x), (ch) => ch.charCodeAt(0)).buffer);
    c.get = async (o) => {
      if (G.denyGet > 0) { G.denyGet--; throw new DOMException('a tap is needed', 'NotAllowedError'); }
      const kept = sessionStorage.getItem('__gf_assert');
      if (G.replay && kept) {
        const k = JSON.parse(kept);
        return { id: k.id, type: 'public-key', rawId: U(k.raw), response: { clientDataJSON: U(k.cd), authenticatorData: U(k.ad), signature: U(k.sig), userHandle: U(k.uh) } };
      }
      const r = await og(o);
      if (G.capture) {
        G.capture = false;
        sessionStorage.setItem('__gf_assert', JSON.stringify({ id: r.id, raw: B(r.rawId), cd: B(r.response.clientDataJSON),
          ad: B(r.response.authenticatorData), sig: B(r.response.signature), uh: B(r.response.userHandle) }));
        throw new DOMException('the person cancelled', 'NotAllowedError');
      }
      return r;
    };
  })();` }));
}
// Every navigation is a cold load, as a camera opening a QR is: a new document, so the page is
// what as() last set, and the link is read at start rather than from a hashchange.
const go = async (url) => {
  await b.call('Page.navigate', { url: 'about:blank' });
  await until(() => b.evaluate(() => location.href === 'about:blank'), 5000);
  await b.call('Page.navigate', { url });
  await until(() => b.evaluate((u) => location.href.startsWith(u) && document.readyState === 'complete', SITE), 10000);
  await until(() => b.evaluate(() => !!document.querySelector('#app > *')), 5000);
};
const page = () => b.evaluate(() => ({
  href: location.href,
  card: (document.querySelector('.auth-card')?.textContent || '').replace(/\s+/g, ' ').trim(),
  status: (document.querySelector('.relay-status')?.textContent || '').trim(),
  fail: document.querySelector('[role=dialog][data-fail]')?.dataset.fail || '',
  sheet: (document.querySelector('[role=dialog] .modal-body')?.textContent || '').replace(/\s+/g, ' ').trim(),
  sheetButtons: [...document.querySelectorAll('[role=dialog] button')].map((x) => x.textContent.trim() || x.getAttribute('aria-label')),
  buttons: [...document.querySelectorAll('button')].map((x) => x.textContent.trim() || x.getAttribute('aria-label')),
  machines: [...document.querySelectorAll('[data-machine] b')].map((x) => x.textContent),
  frame: !!document.querySelector('iframe.relay-frame'),
  sandbox: document.querySelector('iframe.relay-frame')?.getAttribute('sandbox') ?? null,
}));
const click = (label) => b.evaluate((l) => {
  const x = [...document.querySelectorAll('button')].find((e) => (e.textContent.trim() || e.getAttribute('aria-label')) === l);
  if (!x || x.disabled) return false;
  x.click(); return true;
}, label);
const closeSheet = async () => { await b.evaluate(() => document.querySelector('[role=dialog] footer .btn:last-child')?.click()); await until(async () => !(await page()).fail, 3000); };
const shot = async (name) => {
  if (!SHOTS) return;
  await sleep(350);                                              // the sheet's slide
  fs.mkdirSync(SHOTS, { recursive: true });
  const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};
const idb = (what) => b.evaluate(async (w) => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('ghostfleet-relay'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (store) => new Promise((res) => { const q = db.transaction(store).objectStore(store).getAll(); q.onsuccess = () => res(q.result); });
  const ms = await all('machines'), docs = await all('ui');
  const out = { machines: ms.map((m) => ({ id: m.id, name: m.name, token: !!m.token, ui_hash: m.ui_hash,
    priv: { isKey: m.device.priv instanceof CryptoKey, extractable: m.device.priv.extractable, alg: m.device.priv.algorithm?.name, usages: m.device.priv.usages },
    json: JSON.stringify(m, (k, v) => (v instanceof CryptoKey ? '[key]' : v instanceof Uint8Array ? '[bytes]' : v)) })),
    docs: docs.map((d) => d.hash) };
  if (w === 'drop-tokens') {
    await new Promise((res) => { const tx = db.transaction('machines', 'readwrite'); for (const m of ms) tx.objectStore('machines').put({ ...m, token: null }); tx.oncomplete = res; });
  }
  db.close();
  return out;
}, what);
const openRow = (id) => b.evaluate((i) => { const x = document.querySelector(`[data-machine="${i}"]`); if (!x) return false; x.click(); return true; }, id);
const backToList = async () => { await click('‹ Machines'); await until(async () => (await page()).machines.length > 0, 5000); };

try {
  // ── nothing paired ─────────────────────────────────────────────────────────────────────
  await as({ standalone: true });
  await go(`${SITE}/`);
  await until(async () => /No machines are paired/.test((await page()).card));
  const p0 = await page();
  is('with nothing paired, the page says so in §11\'s words', 'No machines are paired on this phone. Scan the QR on a machine to add it.',
     (p0.card.match(/No machines are paired on this phone\. Scan the QR on a machine to add it\./) || [p0.card])[0]);
  await shot('01-none');

  // ── the Safari landing ─────────────────────────────────────────────────────────────────
  const L0 = await acme.pair();
  await as({ standalone: false });
  await go(L0.link);
  await until(async () => /Add ghostfleet to your Home Screen/.test((await page()).card));
  const pl = await page();
  is('in a Safari tab the link does not pair: it says to add the app to the Home Screen', true, /Add ghostfleet to your Home Screen/.test(pl.card));
  // Measured on iOS 26.5: Add to Home Screen stores the address as it stands, and the installed
  // app's first launch opens it. So the landing gives the link back to the address it was read from.
  is('...and the link is back in the address, for Add to Home Screen to take', `#pair=${L0.code}`, (new URL(pl.href).hash.match(/^#pair=[A-Z2-7]+/) || ['none'])[0]);
  is('...and no handshake was tried from the tab', 0, tap.conns.length);
  is('...and a phone that already has the app can copy the link instead', true, await click('Copy link'));
  await until(async () => (await page()).buttons.includes('Copied'), 3000);
  is('...which copies this same link and says so', `${L0.code} Copied`,
     `${(await b.evaluate(() => window.__gf.copied || '')).match(/#pair=([A-Z2-7]+)/)?.[1] || 'nothing'} ${(await page()).buttons.includes('Copied') ? 'Copied' : 'no answer'}`);
  await shot('02-safari-landing');
  await as({ standalone: true });

  // ── a wrong pinned key sends nothing, and offers nothing to accept ──────────────────────
  // The machine that answers is not the one the QR pinned: message 1 arrives, but not from the
  // holder of that key (the tap replaces it with bytes of the right length).
  const L1 = await acme.pair();
  tap.bin = (dir, idx, bytes) => (dir === 'down' && idx === 0 ? crypto.randomBytes(bytes.length) : bytes);
  await go(L1.link);
  await until(async () => (await page()).fail, 10000);
  await sleep(1200);                                             // anything it would send after
  const pw = await page();
  const cw = tap.last();
  tap.bin = null;
  is('a wrong key: the phone says this is not the machine it paired with', 'wrong_key', pw.fail);
  is('...in §11\'s words', 'This is not the acme-api you paired with. Its key does not match the one in the QR code, so nothing was sent. If ghostfleet was reinstalled on acme-api, pair again from acme-api\'s screen. If not, something between this phone and acme-api is pretending to be acme-api. Do not pair from a link anyone sends you.', pw.sheet);
  is('...and sent nothing after its first handshake message (96 bytes)', '1 message, 96 bytes', `${tap.count(cw, 'up')} message${tap.count(cw, 'up') === 1 ? '' : 's'}, ${cw.frames.filter((f) => f.dir === 'up' && f.bin).map((f) => f.len).join('+')} bytes`);
  is('...and closed the connection itself', 'phone', cw.closed?.by || 'still open');
  is('...and the warning\'s only buttons close it (no accept)', '["Close","Close"]', JSON.stringify(pw.sheetButtons));
  is('...and nothing on the page accepts a key', '', pw.buttons.filter((x) => /accept|trust|anyway|continue|use (this|the|its) key|pair anyway/i.test(x || '')).join(', '));
  is('...and nothing was kept', 0, (await idb()).machines.length);
  await shot('03-wrong-key');
  await closeSheet();

  // ── a valid code pairs; the passkey step on a tap ──────────────────────────────────────
  const L2 = await acme.pair();
  await go(`${SITE}/`);
  await b.evaluate(() => { window.__gf.denyCreate = 1; });
  await b.evaluate((l) => { location.href = l; }, L2.link);       // a fragment navigation: hashchange
  const stepShown = await until(async () => (await page()).buttons.includes('Make a passkey for acme-api'), 10000);
  is('when the system wants a tap, the passkey step is one button', true, !!stepShown);
  await shot('04-passkey-step');
  await click('Make a passkey for acme-api');
  const listed = await until(async () => (await page()).machines.includes('acme-api'), 15000);
  is('a valid code pairs: the machine is listed', true, !!listed);
  const s1 = await idb();
  const m1 = s1.machines.find((m) => m.id === acme.id) || {};
  is('...and the machine holds one device for this phone', 1, acme.devices().filter((d) => !d.pending).length);
  is('...and the device key is a non-extractable X25519 CryptoKey', 'X25519 false', `${m1.priv?.alg} ${m1.priv?.extractable}`);
  is('...and the pairing code is kept nowhere on the page', false, (m1.json || '').includes(L2.code) || (await b.evaluate((c) => JSON.stringify(localStorage).includes(c) || location.href.includes(c), L2.code)));
  await shot('05-paired');

  // ── the installed app's cold launch reopens the link it was added with ─────────────────
  // (measured on iOS 26.5): once acted on, it opens on the list, and nothing is sent for it.
  const conns0 = tap.conns.length;
  await go(L2.link);
  await until(async () => (await page()).machines.includes('acme-api'), 10000);
  await sleep(800);
  const pr0 = await page();
  is('the app reopened with a link it already acted on: the list, with nothing raised', 'acme-api, no sheet', `${pr0.machines.join(' ')}, ${pr0.fail ? `sheet ${pr0.fail}` : 'no sheet'}`);
  is('...and no connection was made for it', conns0, tap.conns.length);
  is('...and the link left the address all the same', false, pr0.href.includes('pair='));

  // ── a used code and an expired one are refused ─────────────────────────────────────────
  // The used one arrives as a new link would (a fragment navigation), not as the launch link.
  await b.evaluate((l) => { location.href = l; }, L2.link);
  await until(async () => (await page()).fail, 10000);
  const pu = await page();
  is('the same code again is refused', 'code_spent', pu.fail);
  is('...in §11\'s words', 'That code has expired or was already used. Show a new one on acme-api (fleet-serve relay pair) and scan it.', pu.sheet);
  await shot('06-code-spent');
  await closeSheet();
  const L3 = await acme.pair();
  const rj = readJson(acme.relayJson);
  rj.pair.exp = Math.floor(Date.now() / 1000) - 1;
  fs.writeFileSync(acme.relayJson, JSON.stringify(rj, null, 2));
  await go(L3.link);
  await until(async () => (await page()).fail, 10000);
  is('an expired code is refused', 'code_spent', (await page()).fail);
  await closeSheet();
  is('...and neither added a device', 1, acme.devices().length);

  // ── a second machine, pasted: a link opened once the app is installed goes to Safari ─────
  // (measured on iOS 26.5), so it is copied there and pasted here. First the clipboard holds
  // something else: the sheet opens for the link by hand, and shows none of what it read.
  const T1 = await tool.pair();
  await go(`${SITE}/`);
  await until(async () => (await page()).buttons.includes('Paste a pairing link'), 5000);
  await b.evaluate(() => { window.__gf.clip = 'a shopping list: bread, coffee'; });
  const c0 = tap.conns.length;
  await click('Paste a pairing link');
  const ps = await until(async () => { const p = await page(); return p.sheet.includes('The link from the machine') ? p : null; }, 5000);
  is('a clipboard with no link in it: a sheet takes the link by hand', true, !!ps);
  is('...and nothing it read is shown', false, ((await b.evaluate(() => document.body.innerText)) || '').includes('shopping'));
  is('...and nothing was sent', c0, tap.conns.length);
  await shot('06b-paste-sheet');
  await b.evaluate((l) => { const i = document.getElementById('relay-paste'); i.value = l; }, T1.link);
  await click('Pair');
  const two = await until(async () => (await page()).machines.length === 2, 15000);
  is('the link pasted into the sheet pairs the second machine', true, !!two);
  is('the list holds both paired machines, by name', '["acme-api","toolbox"]', JSON.stringify(two ? (await page()).machines : (await page()).machines));
  await shot('07-machines');

  // ── open a machine: its document in the frame, a ping through the port ─────────────────
  const want = uiDoc(path.join(ROOT, 'web')).hash;
  await openRow(acme.id);
  const mounted = await until(async () => (await page()).frame, 15000);
  is('opening a paired machine mounts its document in a frame', true, !!mounted);
  is('...sandboxed with scripts only (no same-origin)', 'allow-scripts', (await page()).sandbox);
  const pong = await until(async () => { const r = await frameEval(() => document.getElementById('rtt')?.textContent || ''); return /^\d+ ms$/.test(r) ? r : null; }, 15000);
  is('the frame got its port, and a ping crossed to the machine and back', true, !!pong);
  is('...and the frame shows that machine\'s name', 'Connected to acme-api', await frameEval(() => document.getElementById('title').textContent));
  const s2 = await idb();
  is('the document is kept in IndexedDB under the sha256 the machine named', want, s2.docs.join(','));
  const fr = await frameEval(() => {
    const out = {};
    try { out.parent = !!parent.document; } catch { out.parent = 'blocked'; }
    try { localStorage.length; out.storage = 'open'; } catch { out.storage = 'blocked'; }
    out.origin = String(self.origin);
    return out;
  });
  is('...in the phone client\'s faces, carried in the document', 'loaded loaded loaded',
     await frameEval(() => {
       const faces = ['Inter Variable', 'JetBrains Mono Variable', 'Silkscreen'];   // a face loads on first use: ask for each
       return Promise.all(faces.map((f) => document.fonts.load(`16px "${f}"`).catch(() => []))).then(() => faces
         .map((f) => ([...document.fonts].find((x) => x.family.replace(/"/g, '') === f) || { status: 'missing' }).status).join(' '));
     }));
  is('the frame cannot reach the page or storage (an opaque origin)', '{"parent":"blocked","storage":"blocked","origin":"null"}', JSON.stringify(fr));
  const net0 = await frameEval(() => fetch('http://127.0.0.1:9/').then(() => 'fetched', () => 'refused'));
  is('...nor the network', 'refused', net0);
  await shot('08-machine');

  // ── the frame asks for another machine: refused, and nothing crosses ───────────────────
  const conn = tap.last();
  const before = tap.count(conn, 'up');
  const refused = await frameEval((other) => new Promise((res) => {
    const off = window.gfBridge.on((m) => { if (m.t === 'refused' || m.t === 'pong') { off(); res(m); } });
    window.gfBridge.post({ t: 'ping', n: 4242, machine: other });
    setTimeout(() => res({ t: 'no answer' }), 3000);
  }), tool.id);
  await sleep(800);
  is('a message from the frame naming another machine is refused', '{"t":"refused","id":4242,"reason":"other_machine"}', JSON.stringify(refused));
  is('...and nothing crossed to any tunnel for it', before, tap.count(conn, 'up'));
  const own = await frameEval((me) => new Promise((res) => {
    const off = window.gfBridge.on((m) => { if (m.n === 4243) { off(); res(m.t); } });
    window.gfBridge.post({ t: 'ping', n: 4243, machine: me });
    setTimeout(() => res('no answer'), 5000);
  }), acme.id);
  is('...while the same message naming its own machine crosses and comes back', 'pong', own);
  is('...as one more message up', before + 1, tap.count(conn, 'up'));

  // ── a flipped byte closes the session ──────────────────────────────────────────────────
  tap.bin = (dir, idx, bytes, c) => { if (dir !== 'down' || c !== conn) return bytes; const x = Uint8Array.from(bytes); x[x.length >> 1] ^= 0x01; tap.bin = null; return x; };
  await frameEval(() => { window.gfBridge.post({ t: 'ping', n: 5000 }); return true; });
  await until(async () => (await page()).fail, 8000);
  const pt = await page();
  await sleep(600);
  is('one flipped byte in a record closes the session', 'tampered', pt.fail);
  is('...the phone closed it', 'phone', conn.closed?.by || 'still open');
  is('...and the frame went with it', false, pt.frame);
  await shot('09-tampered');
  tap.bin = null;
  await closeSheet();

  // ── unlock with the passkey; an assertion made in one session is refused in another ─────
  // Session A's challenge is signed and never presented, so it is still live on the machine when
  // session B presents it: only the challenge's binding to its session stands in the way. (One
  // that A had already spent would be refused for being spent, and prove nothing about B.)
  await idb('drop-tokens');
  await go(`${SITE}/`);
  await until(async () => (await page()).machines.length === 2);
  await b.evaluate(() => { window.__gf.denyGet = 1; });
  await openRow(acme.id);
  const ub = await until(async () => (await page()).buttons.includes('Unlock with Face ID'), 10000);
  is('with no live token the machine asks for the passkey: "Unlock with Face ID"', true, !!ub);
  await shot('10-unlock');
  const connA = tap.last(), sentA = tap.count(connA, 'up');
  await b.evaluate(() => { window.__gf.capture = true; });
  await click('Unlock with Face ID');
  await until(async () => (await page()).buttons.includes('Unlock with Face ID'), 10000);
  await sleep(500);
  is('session A: its challenge was signed and kept, and nothing was sent with it', `kept, ${sentA} sent`,
     `${(await b.evaluate(() => !!sessionStorage.getItem('__gf_assert'))) ? 'kept' : 'not kept'}, ${tap.count(connA, 'up')} sent`);
  await go(`${SITE}/`);                                          // session A ends; its challenge does not
  await until(async () => (await page()).machines.length === 2);
  await b.evaluate(() => { window.__gf.replay = true; });
  await openRow(acme.id);
  await until(async () => (await page()).fail, 10000);
  const pr = await page();
  is('session A\'s assertion, presented in session B, is refused', 'refused', pr.fail);
  is('...and nothing was opened with it', false, pr.frame);
  is('...and B was a session of its own', true, tap.last() !== connA);
  await shot('11-assertion-refused');
  await closeSheet();
  await b.evaluate(() => { window.__gf.replay = false; });
  const ub2 = await until(async () => (await page()).buttons.includes('Unlock with Face ID'), 10000);
  if (ub2) await click('Unlock with Face ID');
  is('...while the passkey asked in B opens it', true, !!(await until(async () => (await page()).frame, 15000)));
  await backToList();

  // ── §11, the rest ──────────────────────────────────────────────────────────────────────
  await openRow(tool.id);
  await until(async () => (await page()).fail, 15000);
  const po = await page();
  is('a machine without the ui-doc route: "needs a newer ghostfleet"', 'too_old', po.fail);
  is('...in §11\'s words', 'toolbox needs a newer ghostfleet before it can be reached through the relay. Update it on toolbox.', po.sheet);
  await shot('12-too-old');
  await closeSheet();

  const answer = (json) => { tap.text = (dir, text, c) => { if (dir !== 'down') return text; tap.text = null; setTimeout(() => { try { c.down.close(4005, 'limit'); c.up.close(1000); } catch {} }, 50); return json; }; };
  answer('{"t":"busy","retry_after":30,"limit":"streams"}');
  await openRow(acme.id);
  await until(async () => (await page()).fail, 10000);
  const pb = await page();
  is('the relay says too many connections: §11\'s words, and it tries again by itself', 'Too many connections to acme-api right now. Trying again in 30 seconds.', pb.sheet);
  await shot('13-busy');
  await closeSheet();
  answer('{"t":"busy","retry_after":86400,"limit":"month"}');
  await openRow(acme.id);
  await until(async () => (await page()).fail, 10000);
  const pm = await page();
  is('the month\'s allowance is spent: §11\'s words', 'acme-api has used this month\'s relay allowance. It can be reached through the relay again on the 1st.', pm.sheet);
  await shot('14-allowance');
  await closeSheet();

  tap.refuse = true;
  await openRow(acme.id);
  await until(async () => (await page()).fail, 15000);
  const pd = await page();
  tap.refuse = false;
  is('the relay cannot be reached: §11\'s words', 'Can\'t reach the relay. Check this phone\'s connection. If the phone is online, the relay may be down. acme-api itself may be fine.', pd.sheet);
  await shot('15-relay-down');
  await closeSheet();

  const dev = acme.devices()[0]?.id;
  const rv = await acme.cli('relay', 'revoke', dev || 'none');
  is('fleet-serve relay revoke takes the phone out', 0, rv.code);
  await openRow(acme.id);
  await until(async () => (await page()).fail, 10000);
  const pf = await page();
  is('a machine that no longer knows this phone: §11\'s words', 'acme-api no longer knows this phone. It may have been removed from acme-api\'s devices. Pair again from acme-api\'s screen.', pf.sheet);
  await shot('16-forgotten');
  await closeSheet();

  await tool.stop();
  await until(() => !relay.live.has(tool.id), 10000);
  await openRow(tool.id);
  await until(async () => (await page()).fail, 10000);
  const pn = await page();
  is('a machine that is not connected: "the relay says", with when', true,
     /^toolbox is not reachable\. The relay says toolbox was last connected (a moment|\d+ minutes?) ago\. toolbox may be asleep, offline, or not running fleet-serve\.$/.test(pn.sheet) || pn.sheet);
  await shot('17-offline');
  await closeSheet();
  is('the run reached its end', 'yes', 'yes');
} catch (e) {
  is('the run reached its end', 'yes', String(e && e.message || e).slice(0, 300));
}
const csp = b.cspViolations();
is('the frame\'s own policy refused its fetch', true, csp.some((v) => /127\.0\.0\.1:9\//.test(v)));
is('...and nothing else on the page or in the frame was refused', 'none', csp.filter((v) => !/127\.0\.0\.1:9\//.test(v)).join(' | ') || 'none');

await done(0);
