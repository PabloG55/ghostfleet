#!/usr/bin/env node
// THE LIVE VIEW OF A GHOST'S BROWSER, end to end on a throwaway machine (lib/ghost-view.mjs, its
// routes in bin/fleet-serve.mjs, web/ui/browser-view.jsx; docs/ghosts/browser.md §10): a real
// fleet-serve on a HOME of its own, a phone enrolled in it with a synthetic passkey, the ghost's
// real browser tool (mcp/ghost-browser.mjs, headless Chrome or Chromium) asking a stand-in server
// that counts every check, on the stand-in site (stub-portal.mjs).
//
// What it holds: frames come only while the browser is shown as the view, and the route refuses
// otherwise; the owner's click and text reach the page and the form is sent what they typed, with
// nothing asked of the check for it; the socket is the terminal's in its gates (a configured Origin,
// a ticket spent once) and is the owner's alone (not a ghost's, not a connected app's); a reader that
// does not keep up is dropped frames, and what this process holds for it stays small; and neither
// a frame nor a typed word reaches the server's log or the audit. Then the sheet, in a browser of
// its own once the ghost's is closed (one at a time): it shows the browser only from the owner's
// press, maps a tap and a drag and the keys onto the page, moves nothing between its states, and
// keeps nothing typed after it closes.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows; #SKIP
// is a question this machine cannot answer (no browser to run), with why. argv: a SHORT folder for
// the run (a unix socket's path has a length limit, and a Mac's temp folder is long), and,
// optionally, a folder for the sheet's photographs at 390pt, dark and light.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { request, Authenticator } from './serve-client.mjs';
import { start as portal, reserveStubPorts } from './stub-portal.mjs';
import * as GB from '../../lib/ghost-browser.mjs';
import * as GS from '../../lib/ghost-state.mjs';
import * as CA from '../../lib/connect-auth.mjs';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const SHOTS = process.argv[3] || '';
const made = fs.mkdtempSync(path.join(under, 'gv-'));
const tmp = fs.realpathSync(made);
reapTmux(tmp);
// The browsers' state root (lib/ghost-state.mjs) is the account's home's and nothing else's: this
// process, the engine it starts and the server alike get the run's own HOME (below), so it is never
// the real one. XDG_DATA_HOME is taken out of all three, because the rows near the end set it on one
// side at a time.
delete process.env.XDG_DATA_HOME;
const REAL_HOME = os.homedir();
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const skipRow = (n, why) => rows.push(['#SKIP', n, why].join('\x1f'));
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const until = async (fn, ms = 10000, step = 50) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(step); } };

// Right in the folder the suite gave (<that folder>/h), because a control socket's path is the home
// plus 63 bytes and a Mac holds 103; spelled as given, not resolved, for the same reason (on a Mac
// /tmp is /private/tmp, 8 bytes more). The browser is still the one the account has.
const HOME = path.join(under === os.tmpdir() ? made : under, 'h'), CFG = path.join(HOME, '.config/ghostfleet'), GH = path.join(tmp, 'g');
fs.mkdirSync(HOME, { recursive: true });
process.env.HOME = HOME;
await reserveStubPorts();
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const pw = [path.join(REAL_HOME, '.cache', 'ms-playwright'), path.join(REAL_HOME, 'Library', 'Caches', 'ms-playwright')].find(c => fs.existsSync(c));
  if (pw) process.env.PLAYWRIGHT_BROWSERS_PATH = pw;
}
if (!process.env.GHOSTFLEET_BROWSER && !GB.findBrowser().ok) { const f = GB.findBrowser({ home: REAL_HOME }); if (f.ok) process.env.GHOSTFLEET_BROWSER = f.path; }
const CONNECT = path.join(CFG, 'connect');
// THIS process's too, not only the server's: lib/connect-auth.mjs reads the variable when it is
// called, and a connected app registered in-process below would otherwise be written to the
// connect folder of whoever runs the suite.
process.env.GHOSTFLEET_CONNECT_DIR = CONNECT;
const AUDIT = path.join(tmp, 'audit.jsonl'), SLOG = path.join(tmp, 'serve.log'), CONFIG = path.join(tmp, 'serve.json');
const HERON = 'steady-heron', heronDir = path.join(GH, HERON);
const R = crypto.randomBytes(5).toString('hex');
// What the owner types, through the socket and through the sheet: unique to this run, so finding
// it anywhere is finding this run's.
const TYPED = `owner-typed-${R}`, CANARY = `sheet-typed-${R}`;

// ── the words ────────────────────────────────────────────────────────────────────────────────
{
  const src = read(path.join(root, 'web/ui/browser-view.jsx'));
  const used = new Set([...src.matchAll(/'(browserView\.[\w.]+)'/g)].map(m => m[1]));
  for (const p of ['connecting', 'live', 'reconnecting', 'hidden', 'failed', 'busy', 'taken']) used.add(`browserView.state.${p}`);
  for (const p of ['hidden', 'failed', 'busy', 'taken']) used.add(`browserView.over.${p}`);
  const ek = Object.keys(en).filter(k => k.startsWith('browserView.')), sk = Object.keys(es).filter(k => k.startsWith('browserView.'));
  is('the live view\'s words: each one the sheet uses is in English and in Spanish, the two have the same keys, and no Spanish line is the English one',
     [true, [], [], [], []], [used.size >= 20, [...used].filter(k => !en[k]), [...used].filter(k => !es[k]),
       [...ek.filter(k => !sk.includes(k)), ...sk.filter(k => !ek.includes(k))], ek.filter(k => es[k] === en[k])]);
}

// ── the engine's one cast, with the browser stubbed: what it asks Chrome to do ──────────────────
// The real browser rows below only see a cast that starts; a start Chrome refuses cannot be had
// from it on demand. So the engine is given a stand-in connection that refuses the first start,
// and the row counts what it was asked.
{
  const calls = [];
  let refuse = 1;
  const eng = new GB.GhostBrowser({ dir: path.join(tmp, 'cast'), check: () => ({}) });
  eng.mode = 'view';
  eng.b = { cdp: { send: async (m) => { calls.push(m); if (m === 'Page.startScreencast' && refuse-- > 0) throw new Error('refused'); return {}; } } };
  eng.pages.set('t1', { targetId: 't1', sessionId: 's1' }); eng.current = 't1';
  const starts = () => calls.filter(m => m === 'Page.startScreencast').length;
  const a = () => {}, b = () => {}, c = () => {};
  const first = await eng.framesOn(a).then(() => 'ok', () => 'threw');
  await eng.framesOn(b); const afterB = starts();
  await eng.framesOn(c); const afterC = starts();
  await eng.framesOff(b); const stopsAfterOld = calls.filter(m => m === 'Page.stopScreencast').length;
  const sinkKept = eng.sink === c;
  await eng.framesOff(c); const stops = calls.filter(m => m === 'Page.stopScreencast').length;
  await eng.framesOn(a); eng.reset(); eng.b = { cdp: { send: async (m) => { calls.push(m); return {}; } } };
  eng.mode = 'view'; eng.pages.set('t1', { targetId: 't1', sessionId: 's1' }); eng.current = 't1';
  const before = starts(); await eng.framesOn(b);
  is('the engine: a start Chrome refused is tried again by the next view, a newer view takes the running cast without starting it again, an older view\'s off leaves it, and a reset forgets it',
     ['threw', 2, 2, 0, true, 1, 1], [first, afterB, afterC, stopsAfterOld, sinkKept, stops, starts() - before]);
}

// ── the stand-in fleet the ghost's tool asks, counting every check ──────────────────────────────
const asked = [];
const standin = http.createServer((req, res) => {
  let b = '';
  req.on('data', d => { b += d; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(b); } catch {}
    const reply = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/api/ghosts/browser-check') {
      asked.push(body);
      const t = body.target || {};
      if (body.did) return reply({ verdict: 'allow', ports: [] });
      if ((body.action === 'click' || body.action === 'key') && t.form && /\/form$/.test(t.form.action || '') && (t.submits || body.key === 'enter'))
        return reply({ verdict: 'hold', reason: 'The owner was asked about "Send report" and has not said yes. Nothing was done.', ports: [] });
      return reply({ verdict: 'allow', ports: [] });
    }
    if (req.url === '/api/ghosts/browser-signins') return reply({ signins: [] });
    res.writeHead(404); res.end('{}');
  });
});

// The ghost's browser tool, over stdio as a session drives it (ghost-browser-check.mjs mcp()).
function mcp(dir, serve, more = {}) {
  const e = { ...process.env, CLAUDE_FLEET_SOCK: 'fleet-test', CLAUDE_FLEET_SLOT: path.basename(dir), ...more };
  const p = spawn(process.execPath, [path.join(root, 'mcp/ghost-browser.mjs'), '--dir', dir, '--serve', serve], { env: e, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', id = 0, err = '';
  const waits = new Map();
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); }
    }
  });
  p.stderr.on('data', (d) => { err += d; });
  const exited = new Promise(r => p.on('exit', (c, s) => r(c ?? s)));
  const rpc = (method, params, ms = 90000) => new Promise((res) => {
    const i = ++id;
    const t = setTimeout(() => { waits.delete(i); res({ timeout: true }); }, ms);
    waits.set(i, (m) => { clearTimeout(t); res(m); });
    p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, method, params })}\n`);
  });
  const call = async (name, args = {}) => {
    const m = await rpc('tools/call', { name, arguments: args });
    if (m.timeout) return { text: `(no answer to ${name})`, error: true };
    const c = m.result?.content || [];
    return { text: c.filter(x => x.type === 'text').map(x => x.text).join('\n'), error: !!m.result?.isError };
  };
  const end = async () => { p.stdin.end(); const t = setTimeout(() => p.kill('SIGKILL'), 40000); const c = await exited; clearTimeout(t); return c; };
  return { rpc, call, end, err: () => err };
}
// The engine's control socket, standing in for the owner's Show and Hide (browser-show and
// browser-hide, the server's own client of it), with the launch's token read when it asks.
function control(state) {
  const c = net.connect(GS.SOCK_OF(state));
  let buf = '';
  const waiters = [];
  c.setEncoding('utf8');
  c.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (m.frame) continue;
      const w = waiters.shift(); if (w) w(m);
    }
  });
  c.on('error', () => {});
  const ready = new Promise((res) => { c.once('connect', () => res(true)); c.once('error', () => res(false)); });
  const ask = async (o, ms = 60000) => {
    if (!(await ready)) return { error: 'no connection' };
    const token = read(GS.TOKEN_OF(state)).trim();
    return new Promise((res) => { const t = setTimeout(() => res({ timeout: true }), ms); waiters.push((m) => { clearTimeout(t); res(m); }); c.write(`${JSON.stringify({ ...o, token })}\n`); });
  };
  return { ask, close: () => c.destroy() };
}

// A WebSocket client by hand (term-probe.mjs wsOpen), so the Origin can be anything and the reading
// can stop. `ack`: answer each frame as the sheet does once it has drawn it. `paused`: read nothing
// after the handshake, as a phone on a stalled line.
function wsOpen(at, route, { origin, host, ack = true } = {}) {
  const U = new URL(at);
  return new Promise((resolve) => {
    const key = crypto.randomBytes(16).toString('base64');
    const s = net.connect(Number(U.port), U.hostname);
    let buf = Buffer.alloc(0), head = null;
    const ws = { status: 0, msgs: [], frames: 0, bytes: 0, first: null, closed: false, closeCode: 0, sock: s,
      send(op, data) {
        const p = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
        const mask = crypto.randomBytes(4);
        let len;
        if (p.length < 126) len = Buffer.from([0x80 | p.length]);
        else if (p.length < 65536) { len = Buffer.alloc(3); len[0] = 0x80 | 126; len.writeUInt16BE(p.length, 1); }
        else { len = Buffer.alloc(9); len[0] = 0x80 | 127; len.writeBigUInt64BE(BigInt(p.length), 1); }
        const m = Buffer.from(p); for (let i = 0; i < m.length; i++) m[i] ^= mask[i & 3];
        try { s.write(Buffer.concat([Buffer.from([0x80 | op]), len, mask, m])); } catch {}
      },
      ctl(o) { this.send(1, JSON.stringify(o)); },
      input(o) { this.ctl({ t: 'input', ...o }); },
      close() { this.send(8, Buffer.from([0x03, 0xe8])); setTimeout(() => s.destroy(), 300); },
      pause() { s.pause(); },
    };
    s.on('connect', () => s.write(`GET ${route} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n${origin ? `Origin: ${origin}\r\n` : ''}\r\n`));
    s.on('error', () => { if (!head) resolve(ws); });
    s.on('close', () => { ws.closed = true; if (!head) resolve(ws); });
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!head) {
        const e = buf.indexOf('\r\n\r\n');
        if (e < 0) return;
        head = buf.subarray(0, e).toString('latin1');
        ws.status = Number(head.split(' ')[1]) || 0;
        buf = ws.status === 101 ? buf.subarray(e + 4) : Buffer.alloc(0);
        resolve(ws);
      }
      if (ws.status !== 101) return;
      for (;;) {
        if (buf.length < 2) return;
        const op = buf[0] & 0x0f;
        let len = buf[1] & 0x7f, at2 = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at2 = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at2 = 10; }
        if (buf.length < at2 + len) return;
        const data = buf.subarray(at2, at2 + len); buf = buf.subarray(at2 + len);
        if (op === 1) { try { ws.msgs.push(JSON.parse(data.toString('utf8'))); } catch {} }
        else if (op === 2) { ws.frames++; ws.bytes += data.length; if (!ws.first) ws.first = Buffer.from(data); if (ack) ws.ctl({ t: 'ack' }); }
        else if (op === 8) ws.closeCode = data.length >= 2 ? data.readUInt16BE(0) : 0;
        else if (op === 9) ws.send(10, data);
      }
    });
  });
}

const found = GB.findBrowser();
let serve = null, m = null, site = null, ctl = null, b = null, srv = null;
const sockets = [];
try {
  if (!found.ok) skipRow('Ghosts: the live view, run for real', 'no chrome or chromium on this machine');
  else {
    // ── the throwaway machine ───────────────────────────────────────────────────────────────
    for (const d of [CFG, CONNECT, path.join(heronDir, '.claude')]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(CFG, 'projects'), `ghosts\t${GH}\twork\n`);
    fs.writeFileSync(path.join(CFG, 'local-trust'), 'on\n');
    fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), 'This folder holds ghosts (ghostfleet). Each one is a folder with a .ghost.json.\n');
    fs.writeFileSync(path.join(heronDir, '.ghost.json'), JSON.stringify({ slug: HERON, name: 'Steady Heron', created: 1797000000, color: 'teal' }));
    fs.writeFileSync(path.join(GH, '.ghostfleet-browser.json'), JSON.stringify({ [HERON]: { created: 1797000000, at: 1, by: 'local' } }));
    await new Promise(r => standin.listen(0, '127.0.0.1', r));
    const standinFile = path.join(tmp, 'standin.json');
    fs.writeFileSync(standinFile, JSON.stringify({ port: standin.address().port }));
    site = await portal({});

    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') || k === 'CLAUDECODE') delete env[k];
    delete env.CLAUDE_CONFIG_DIR; delete env.GHOSTFLEET_SECRET_KEYCHAIN;
    Object.assign(env, { HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: CONFIG, GHOSTFLEET_SERVE_AUDIT: AUDIT,
      CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_CONNECT_DIR: CONNECT });
    const free = net.createServer();
    await new Promise(r => free.listen(0, '127.0.0.1', r));
    const port = free.address().port;
    await new Promise(r => free.close(r));
    const base = `http://localhost:${port}`, at = `http://127.0.0.1:${port}`, host = `localhost:${port}`;
    fs.writeFileSync(CONFIG, JSON.stringify({ bind: '127.0.0.1', port, rp_id: 'localhost', origins: [base], rate: { window: 60, read: 4000, write: 4000, auth: 100 } }));
    const logFd = fs.openSync(SLOG, 'w');
    serve = spawn(process.execPath, [path.join(root, 'bin/fleet-serve.mjs')], { env, stdio: ['ignore', logFd, logFd], cwd: tmp });
    fs.closeSync(logFd);
    const local = (method, route, body, headers = {}) => request(at, method, route, { body, headers: { host, origin: base, ...headers } });
    if (!(await until(async () => { try { return (await local('GET', '/healthz')).status === 200; } catch { return false; } }, 15000, 100)))
      throw new Error('the throwaway fleet-serve never answered');
    // The owner's phone: enrolled, signed in with a passkey.
    const code = execFileSync(process.execPath, [path.join(root, 'bin/fleet-serve.mjs'), 'enroll', 'phone'], { env, encoding: 'utf8' }).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)[0];
    const phone = new Authenticator({ rpId: 'localhost', origin: base });
    await phone.enroll(at, code);
    const openView = () => phone.api(at, 'POST', '/api/ghosts/browser-view', { slug: HERON });
    const route = (ticket, slug = HERON) => `/api/ghosts/browser-view/ws?slug=${slug}${ticket ? `&ticket=${encodeURIComponent(ticket)}` : ''}`;
    const ws = async (ticket, o = {}) => { const w = await wsOpen(at, route(ticket), { origin: base, host, ...o }); if (w.status === 101) sockets.push(w); return w; };

    // ── the ghost's browser, headless, on the form ─────────────────────────────────────────
    m = mcp(heronDir, standinFile);
    await m.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'suite', version: '1' } });
    await m.call('open', { url: `${site.base}/form?big=1` });
    // The one path, from its three callers: the engine made its socket where ghost-state says for
    // this ghost's slug and the time it was made, and the server's routes below reach it only by
    // reading the same place from its own list (bin/fleet-serve.mjs viewDir, lib/ghosts.mjs
    // controlCall), on a HOME of the server's own.
    const heronState = GS.stateDir(HERON, 1797000000);
    await until(() => fs.existsSync(GS.SOCK_OF(heronState)), 10000);
    is('the engine\'s control socket and token are in the state folder of the ghost\'s slug and the time it was made, not in its folder',
       [true, true, false, false], [fs.existsSync(GS.SOCK_OF(heronState)), fs.existsSync(GS.TOKEN_OF(heronState)), fs.existsSync(path.join(heronDir, '.browser', 'control.sock')), heronState.startsWith(`${heronDir}/`)]);
    ctl = control(heronState);
    const headless = await openView();
    is('headless: the owner\'s open is refused, 409 not-view, and no ticket is given', [409, 'not-view', 'headless', false],
       [headless.status, headless.json?.why, headless.json?.mode, 'ticket' in (headless.json || {})]);
    const bare = await ws('');
    is('… and a socket with no ticket is refused', 401, bare.status);

    // ── shown as the view: frames, and the owner's hands ───────────────────────────────────
    let s = await ctl.ask({ op: 'show', how: 'view' });
    const t1 = await openView();
    is('shown as the view: the owner\'s open gives a ticket, with the page it is on', [true, 200, true, 'Report'], [s.ok, t1.status, typeof t1.json?.ticket === 'string', t1.json?.title]);
    const v1 = await ws(t1.json?.ticket);
    await until(() => v1.frames > 0 && v1.msgs.some(x => x.t === 'hello'), 15000);
    const hello = v1.msgs.find(x => x.t === 'hello') || {};
    is('… the socket opens, says hello with the mode and the page and its size, and frames come as binary JPEGs', [101, 'view', 'Report', 1280, 900, true],
       [v1.status, hello.mode, hello.title, hello.w, hello.h, !!v1.first && v1.first.subarray(0, 2).toString('hex') === 'ffd8']);
    const checks0 = asked.length;
    // The field is the band from y 150 to 450 and the button the one from 500 to 800 (/form?big=1).
    const click = (x, y) => { v1.input({ kind: 'mouse', type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); v1.input({ kind: 'mouse', type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); };
    click(640, 300);
    await sleep(200);
    v1.input({ kind: 'text', text: TYPED });
    await sleep(200);
    click(640, 650);
    await until(() => site.notes().length > 0, 10000);
    // The page after the submit is /form, without ?big=1. Its address, not its title: the engine's
    // state can carry the address as the title until its own next read of the page.
    const moved = () => v1.msgs.some(x => x.t === 'page' && /\/form$/.test(x.url));
    await until(moved, 8000);
    is('the owner\'s click and text reach the page: /form is sent the note they typed, and the sheet is told the page moved', [[TYPED], true],
       [site.notes(), moved()]);
    is('… and the stand-in check was asked nothing for the owner\'s submit', 0, asked.length - checks0);
    const nr = v1.msgs.filter(x => x.t === 'refused').length;
    v1.input({ kind: 'mouse', type: 'mousePressed', x: 4000, y: 10, button: 'left', clickCount: 1 });
    v1.input({ kind: 'text', text: 'x'.repeat(1100) });
    v1.input({ kind: 'key', key: 'f12' });
    v1.input({ kind: 'text', text: 'line\nbreak' });
    await until(() => v1.msgs.filter(x => x.t === 'refused').length >= nr + 4, 5000);
    is('input off the page, text over 1 KB, a key it does not know and a control character are each refused in words', ['out-of-view', 'too-long', 'bad-key', 'bad-input'],
       v1.msgs.filter(x => x.t === 'refused').slice(nr).map(x => x.why));
    const frameSlice = v1.first ? v1.first.toString('base64').slice(200, 260) : 'no-frame';
    v1.close();

    // ── the gates: the terminal's, and the owner's alone ────────────────────────────────────
    const t2 = (await openView()).json?.ticket;
    const noOrigin = await ws(t2, { origin: '' });
    const foreign = await ws(t2, { origin: 'https://evil.example' });
    // THIS ONE CLOSES BEFORE ITS VIEW OPENS, which the audit row near the end is about: a view that
    // never opened writes neither of its two rows. A view opens when the engine answers its request
    // for frames, so a close sent as soon as the socket was up was a race, and a slow runner lost it:
    // all seven sockets opened, and the row had nothing left to be about ([false,7,7]). The server
    // reaches the engine by this path alone, so a gate stands on it for this one view and keeps that
    // request until the server has logged the close.
    const engineSock = GS.SOCK_OF(heronState), behind = `${engineSock}.e`;
    let letGo = null;
    fs.renameSync(engineSock, behind);
    const gate = net.createServer((c) => {
      const e = net.connect(behind);
      for (const x of [c, e]) { x.on('error', () => {}); x.on('close', () => { c.destroy(); e.destroy(); }); }
      e.pipe(c);
      c.on('data', (d) => { if (!letGo && /"op":"frames","on":true/.test(String(d))) letGo = () => e.write(d); else e.write(d); });
    });
    await new Promise(r => gate.listen(engineSock, r));
    const sameTicket = await ws(t2);
    is('a socket with no Origin is refused, and one from an origin not configured; the same ticket with the configured Origin opens', [403, 403, 101],
       [noOrigin.status, foreign.status, sameTicket.status]);
    await until(() => letGo, 10000);
    const nEarly = read(SLOG).split('\n').filter(l => /live view closed:/.test(l)).length;
    sameTicket.close();
    const closedEarly = await until(() => read(SLOG).split('\n').filter(l => /live view closed:/.test(l)).length > nEarly, 10000);
    if (letGo) letGo();
    gate.close(); try { fs.unlinkSync(engineSock); } catch {}
    fs.renameSync(behind, engineSock);
    is('a view closed while the engine had yet to send it a frame: it had asked for them, and it is closed', [true, true], [!!letGo, closedEarly]);
    const reused = await ws(t2);
    is('… and a ticket opens one socket: the second try with it is refused', 401, reused.status);
    const ghostCaller = await local('POST', '/api/ghosts/browser-view', { slug: HERON, by: { sock: 'cf-ghosts', slot: HERON } });
    const ownerHere = await local('POST', '/api/ghosts/browser-view', { slug: HERON });
    is('a ghost\'s own caller (local trust, `by` set) is refused; the owner at this machine is given a ticket', [403, false, 200, true],
       [ghostCaller.status, 'ticket' in (ghostCaller.json || {}), ownerHere.status, typeof ownerHere.json?.ticket === 'string']);
    // This run's own folder or its own HOME (which sits beside it, for the socket's length).
    if (![tmp, HOME].some(r => CA.connectDir().startsWith(`${r}${path.sep}`))) throw new Error(`refusing to register a test app outside this run: ${CA.connectDir()}`);
    CA.addClient({ id: 'acme-app', name: 'Acme app', redirect: 'http://localhost/callback' });
    const app = CA.mintToken({ client: 'acme-app', agent: { sock: 'cf-ghosts', session: HERON, profile: 'work' } });
    // Sent as the phone sends its own (not over local trust, which outranks any bearer): the two
    // differ in the bearer alone.
    const asApp = await request(at, 'POST', '/api/ghosts/browser-view', { body: { slug: HERON }, headers: { ...phone.headers(), authorization: `Bearer ${app.token}` } });
    const asPhone = await openView();
    is('a connected app\'s token is refused, and gets no ticket; the owner\'s phone, the same request with its own token, is given one', [401, false, 200],
       [asApp.status, 'ticket' in (asApp.json || {}), asPhone.status]);
    const otherGhost = await phone.api(at, 'POST', '/api/ghosts/browser-view', { slug: 'amber-otter' });
    is('a ghost that is not here is not found', 404, otherGhost.status);

    // ── a reader that does not keep up ──────────────────────────────────────────────────────
    s = await ctl.ask({ op: 'hide' });
    const held0 = asked.length;
    const g1 = await m.call('open', { url: `${site.base}/form` });
    const tree = await m.call('tree');
    const line = String(tree.text).split('\n').find(x => /button "Send report"/.test(x)) || '';
    const ref = (/\[(e\d+)/.exec(line) || [])[1];
    const g2 = ref ? await m.call('click', { ref }) : { text: 'no ref', error: true };
    is('control: given back, the ghost\'s own press on Send report is asked, and held (so the count above counts)', [true, false, true, true],
       [s.ok && s.mode === 'headless', g1.error, asked.length > held0, g2.error && /has not said yes/.test(g2.text)]);
    await m.call('open', { url: `${site.base}/ticking` });
    s = await ctl.ask({ op: 'show', how: 'view' });
    // One at a time: the engine streams to one view, and a second takes the stream from the first
    // (the row after these), so each reader here is alone.
    const stat = (l) => { const x = /frames (\d+) shown, (\d+) dropped, at most (\d+) kB queued/.exec(l || ''); return x ? { shown: +x[1], dropped: +x[2], kb: +x[3] } : { shown: -1, dropped: -1, kb: -1 }; };
    const closes = () => read(SLOG).split('\n').filter(l => /live view closed:/.test(l));
    const reader = async (o, during) => {
      const n = closes().length;
      const w = await ws((await openView()).json?.ticket, o);
      await until(() => w.msgs.some(x => x.t === 'hello'), 8000);
      await during(w);
      w.close();
      await until(() => closes().length > n, 6000);
      return stat(closes()[n]);
    };
    const sk = await reader({}, () => sleep(3000));
    const sn = await reader({ ack: false }, () => sleep(3000));
    // Acks without reading: each lets one more frame go, into a socket nobody reads.
    const ss = await reader({ ack: false }, async (w) => {
      w.pause();
      const blind = setInterval(() => w.ctl({ t: 'ack' }), 15);
      await sleep(5000);
      clearInterval(blind);
    });
    is('a reader that keeps up is sent frame after frame (the page draws new noise on every one)', true, sk.shown >= 10);
    is('a reader that never answers is sent one frame, and the rest are dropped', [true, true], [sn.shown <= 1, sn.dropped >= 10]);
    is('a reader that answers but never reads: frames are dropped, and what waits unsent for it stays under the 2 MB budget and a frame', [true, true],
       [ss.dropped >= 10, ss.kb >= 0 && ss.kb <= 2048 + 1024]);

    // What it asks for without end and never reads: pings, and input that is refused.
    const deafTo = async (one, n, answer) => {
      let took = 0;
      await reader({ ack: false }, async (w) => {
        w.sock.removeAllListeners('data'); w.sock.on('data', () => {}); w.pause(); const was = w.sock.bytesRead;   // counted, not read
        await new Promise((r) => w.sock.write(Buffer.concat(Array(n).fill(one)), r));
        w.sock.resume(); await sleep(1500); took = w.sock.bytesRead - was;
      });
      return [took > 0, took < n * answer / 2];
    };
    const raw = (op, s) => { const p = Buffer.from(s); return Buffer.concat([Buffer.from([0x80 | op, 0x80 | p.length, 0, 0, 0, 0]), p]); };
    is('a reader that asks without end and never reads: one answer waits for it, not each of them, for pings and for refused input', [[true, true], [true, true]],
       [await deafTo(raw(9, Buffer.alloc(125)), 320000, 127), await deafTo(raw(1, '{"t":"input","kind":"x"}'), 800000, 34)]);

    // ── two views of one ghost: the newer takes the one stream, and the older is told ────────
    // The engine casts to one connection, so the second view starves the first; before 4010 the
    // first kept its socket and its last picture and went on saying live.
    const nTaken = closes().length;
    const va = await ws((await openView()).json?.ticket);
    await until(() => va.frames > 0, 8000);
    const vb = await ws((await openView()).json?.ticket);
    await until(() => vb.frames > 0 && va.closed, 8000);
    const vbAt = vb.frames;
    await sleep(1500);
    await until(() => closes().length > nTaken, 4000);
    const takenAudit = read(AUDIT).split('\n').some(l => /"closed"/.test(l) && /taken by a newer view/.test(l));
    is('two views of one ghost: the older is told it was taken and closed 4010, the newer goes on getting frames, and the log and the audit say why',
       [true, 4010, true, true, true], [va.msgs.some(x => x.t === 'taken'), va.closeCode, vb.frames > vbAt + 5, /taken by a newer view/.test(closes()[nTaken] || ''), takenAudit]);
    const nB = closes().length;
    vb.close();
    await until(() => closes().length > nB, 6000);

    // ── nothing it showed or took is written down ───────────────────────────────────────────
    await sleep(500);
    const logText = read(SLOG), auditText = read(AUDIT);
    const auditRows = auditText.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }).filter(r => r.verb === 'ghost_browser_view');
    is('the typed text and the frames\' bytes are in no line of the server\'s log and no audit row', [false, false, false, false],
       [logText.includes(TYPED), auditText.includes(TYPED), logText.includes(frameSlice), auditText.includes(frameSlice)]);
    // A view opened once its frames came on (the server logs it); one refused, or closed before
    // that, closed nothing.
    const openedViews = logText.split('\n').filter(l => /live view open:/.test(l)).length;
    is('… while the audit has a view\'s two rows, opened and closed, for each view that opened, and none for one refused or closed first', [true, openedViews, openedViews],
       [openedViews >= 4 && openedViews < sockets.length, auditRows.filter(r => r.result === 'ran').length, auditRows.filter(r => r.result === 'closed').length]);

    await ctl.ask({ op: 'hide' });
    ctl.close(); ctl = null;
    const code0 = await m.end(); m = null;
    is('the ghost\'s browser tool ends cleanly when its session does', 0, code0);

    // ── ONE ROOT, whatever XDG_DATA_HOME says on either side ─────────────────────────────────
    // The engine and the server each ask lib/ghost-state.mjs for the ghost's state folder, in
    // environments of their own (a service and a login session are started with different
    // variables). Set on one side only, it must change nothing: the engine's socket is where the
    // server looks, and the server's state op (the roster's mode, lib/ghosts.mjs controlCall)
    // reaches the engine. And nothing of OURS is made under it: on Linux the browser (or GLib and
    // GTK inside it) keeps files of its own under XDG_DATA_HOME, which are not ours to forbid, and
    // a Mac's Chrome ignores the variable, so "nothing at all" passed on a Mac and was red on
    // Linux. Each row has a folder of its own, so neither reads what the other's run left, and a
    // failure names what it found there, names only, so the next red says what made them.
    const fresh = (name) => { const d = path.join(made, name); fs.mkdirSync(d, { recursive: true }); return d; };
    const oursUnder = (xdg) => {
      const top = fs.readdirSync(xdg).sort();
      let ours = top.includes('ghostfleet');
      const walk = (d, depth) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          if (ours) return;
          if (e.name === 'control.sock' || e.name === 'control.token') ours = true;
          else if (e.isDirectory() && depth < 6) walk(path.join(d, e.name), depth + 1);
        }
      };
      walk(xdg, 0);
      return ours ? { 'ours under XDG_DATA_HOME, which holds': top } : false;
    };
    const modeNow = async () => { try { return ((await local('GET', '/api/ghosts')).json?.ghosts || []).find(g => g.slug === HERON)?.browser?.mode || null; } catch { return null; } };
    const sideBySide = async (more, xdg) => {
      m = mcp(heronDir, standinFile, more);
      await m.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'suite', version: '1' } });
      await m.call('open', { url: `${site.base}/form` });
      const up = !!(await until(() => fs.existsSync(GS.SOCK_OF(heronState)), 10000));
      const mode = (await until(async () => ((await modeNow()) === 'headless' ? 'headless' : null), 6000, 200)) || await modeNow();
      const stray = oursUnder(xdg);
      const code = await m.end(); m = null;
      return [up, mode, stray, code];
    };
    const XDG_E = fresh('xdg-engine'), XDG_S = fresh('xdg-serve');
    is('XDG_DATA_HOME set for the ghost\'s browser tool only: its socket is in the state folder the server computes, the server\'s state op reaches it, and no ghostfleet folder, socket or token is made under XDG_DATA_HOME',
       [true, 'headless', false, 0], await sideBySide({ XDG_DATA_HOME: XDG_E }, XDG_E));
    serve.kill('SIGTERM');
    await until(() => serve.exitCode !== null || serve.signalCode !== null, 5000);
    const logFd2 = fs.openSync(SLOG, 'a');
    serve = spawn(process.execPath, [path.join(root, 'bin/fleet-serve.mjs')], { env: { ...env, XDG_DATA_HOME: XDG_S }, stdio: ['ignore', logFd2, logFd2], cwd: tmp });
    fs.closeSync(logFd2);
    const again = await until(async () => { try { return (await local('GET', '/healthz')).status === 200; } catch { return false; } }, 15000, 100);
    is('…and set for the server only, restarted with it: the same', [true, true, 'headless', false, 0], [!!again, ...(await sideBySide({}, XDG_S))]);
  }
} catch (e) {
  is('the live view\'s run went to the end', 'no error', String(e && e.stack || e));
} finally {
  for (const w of sockets) { try { w.sock.destroy(); } catch {} }
  try { ctl?.close(); } catch {}
  if (m) await m.end().catch(() => {});
  if (serve && serve.exitCode === null) { serve.kill('SIGTERM'); await until(() => serve.exitCode !== null || serve.signalCode !== null, 5000); if (serve.exitCode === null && serve.signalCode === null) serve.kill('SIGKILL'); }
  try { await site?.close(); } catch {}
  try { standin.close(); } catch {}
}

// ── the sheet, in a browser of its own (the ghost's is closed above: one at a time) ───────────
const HARNESS = `
import {render} from 'preact';
import {useState} from 'preact/hooks';
import ${JSON.stringify(path.join(root, 'brand/tokens.css'))};
import ${JSON.stringify(path.join(root, 'web/ui/ui.css'))};
import ${JSON.stringify(path.join(root, 'web/ui/skin.css'))};
import {FleetProvider} from ${JSON.stringify(path.join(root, 'web/ui/adapter.jsx'))};
import {setLangSource} from ${JSON.stringify(path.join(root, 'web/ui/i18n.js'))};
import {BrowserView} from ${JSON.stringify(path.join(root, 'web/ui/browser-view.jsx'))};
import * as api from ${JSON.stringify(path.join(root, 'web/api.js'))};
const q = new URLSearchParams(location.search);
setLangSource(() => q.get('lang') || 'en');
window.calls = []; window.sent = [];
const log = (...a) => window.calls.push(a);
// live: shown, and a frame comes. hidden: not shown until a browser-show. drop: the first line
// drops after its hello, and by the time it is tried again the browser is no longer shown.
// taken: the first line goes live, then a newer view takes it: {t:'taken'}, and the line drops with
// no code (as if the 4010 were lost on the way). bare: the 4010 alone, with no word before it. Each
// is one of the sheet's two ways to know, so each has its own row. A second line is an ordinary one.
// fixture: api.js's own fixture mode, the canned frame and all; its open refuses until its own
// browser-show, as the server's does, so it is opened pressed.
const mode = q.get('mode') || 'live', first = Number(q.get('first') || 0);
let shown = mode !== 'hidden', opens = 0;
class Sock {
  constructor(kind) {
    this.readyState = 0;
    setTimeout(async () => {
      if (this.readyState !== 0) return;
      this.readyState = 1; this.onopen?.({});
      this.onmessage?.({ data: JSON.stringify({ t: 'hello', slug: 'steady-heron', mode: 'view', title: 'Report', url: 'https://portal.example.com/form', w: 1280, h: 900 }) });
      if (kind === 'drop') { this.readyState = 3; this.onclose?.({ code: 1006 }); return; }
      const b = await (await fetch('./fixtures/browser-view.png')).arrayBuffer();
      if (this.readyState === 1) this.onmessage?.({ data: b });
      if (kind === 'taken' || kind === 'bare') setTimeout(() => {
        if (this.readyState !== 1) return;
        if (kind === 'taken') this.onmessage?.({ data: JSON.stringify({ t: 'taken' }) });
        this.readyState = 3; this.onclose?.({ code: kind === 'taken' ? 1006 : 4010 });
      }, 300);
    }, 20 + first);
  }
  send(m) { window.sent.push(m); }
  close() { this.readyState = 3; }
}
const adapter = {
  ghostViewOpen: async (body) => {
    log('ghostViewOpen', body); opens++;
    if (mode === 'fixture') return api.ghostViewOpen(body);
    if (!shown || (mode === 'drop' && opens > 1)) throw Object.assign(new Error('not shown'), { status: 409, why: 'not-view', mode: 'headless' });
    return { ok: true, ticket: 't' + opens, title: 'Report', url: 'https://portal.example.com/form' };
  },
  ghostViewSocket: (ticket, slug) => { log('ghostViewSocket', slug); return mode === 'fixture' ? api.ghostViewSocket(ticket, slug) : new Sock(ticket === 't1' && ['drop', 'taken', 'bare'].includes(mode) ? mode : ''); },
  ghostVerb: async (verb, body) => { log('ghostVerb', verb, body); if (mode === 'fixture') return api.ghostVerb(verb, body); if (verb === 'browser-show') shown = true; return { mode: verb === 'browser-hide' ? 'headless' : 'view' }; },
};
function App() {
  const [open, setOpen] = useState(true);
  return <FleetProvider adapter={adapter}>{open
    ? <BrowserView g={{ slug: 'steady-heron', name: 'Steady Heron' }} pressed={q.get('pressed') === '1'} onClose={() => { log('closed'); setOpen(false); }} />
    : <p id="closed">closed</p>}</FleetProvider>;
}
render(<App />, document.getElementById('app'));
`;
try {
  if (!found.ok) skipRow('Ghosts: the live view\'s sheet, in a browser', 'no chrome or chromium on this machine');
  else {
    const scratch = path.join(tmp, 'sheet'), siteDir = path.join(scratch, 'site');
    fs.mkdirSync(scratch, { recursive: true });
    const entry = path.join(scratch, 'harness.jsx');
    fs.writeFileSync(entry, HARNESS);
    await build({ configFile: false, root, logLevel: 'error', resolve: { dedupe: ['preact'] }, esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
      build: { outDir: siteDir, emptyOutDir: true, minify: false, lib: { entry, formats: ['es'], fileName: () => 'harness.js' }, rollupOptions: { output: { assetFileNames: '[name][extname]' } } } });
    fs.mkdirSync(path.join(siteDir, 'fixtures'), { recursive: true });
    // The demo's own fixtures: the canned frame, and the roster and browser state its open asks.
    for (const f of ['browser-view.png', 'ghosts.json', 'ghost-logins.json']) fs.copyFileSync(path.join(root, 'web/fixtures', f), path.join(siteDir, 'fixtures', f));
    const css = fs.readdirSync(siteDir).filter(n => n.endsWith('.css'));
    fs.writeFileSync(path.join(siteDir, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>The live view</title>${css.map(n => `<link rel="stylesheet" href="./${n}">`).join('')}<body><main id="app"></main><script type="module" src="./harness.js"></script></body></html>`);
    srv = await serveDir(siteDir);
    b = await wholeApp(launch({ width: 390, height: 844, scale: 1, mobile: true }));
    const ev = (fn, ...a) => b.evaluate(fn, ...a);
    await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const open = async (q) => {
      await b.call('Page.navigate', { url: `${srv.base}/?${q}&n=${Date.now()}` });
      await until(() => ev(() => !!document.querySelector('.bv-body')), 8000);
    };
    const phase = () => ev(() => document.querySelector('.bv-body')?.dataset.phase || '');
    const live = () => until(() => ev(() => document.querySelector('.bv-body')?.dataset.phase === 'live' && document.querySelector('.bv-pic')?.naturalWidth > 0), 8000);
    const shows = () => ev(() => window.calls.filter(c => c[0] === 'ghostVerb' && c[1] === 'browser-show').map(c => c[2]));
    const sent = async () => (await ev(() => window.sent.slice())).map(x => JSON.parse(x)).filter(o => o.t === 'input');

    // Who may show it.
    await open('mode=hidden&pressed=0');
    await until(async () => (await phase()) === 'hidden', 5000);
    const hideThere = () => ev(() => !!document.querySelector('.bv-hide'));
    is('mounted without a press, on a browser that is not shown: no browser-show is sent, and it says so, with Show and no Hide', [[], 'hidden', ['Show it here'], false],
       [await shows(), await phase(), await ev(() => [...document.querySelectorAll('.bv-over button')].map(x => x.textContent.trim())), await hideThere()]);
    await ev(() => document.querySelector('.bv-over button').click());
    await live();
    is('… and that Show is the press: one browser-show, how view, then it is live, with Hide', [[{ slug: HERON, how: 'view' }], 'live', true], [await shows(), await phase(), await hideThere()]);
    await open('mode=hidden&pressed=1');
    await live();
    is('mounted from the owner\'s press, on a browser not yet shown: one browser-show, how view, then live', [[{ slug: HERON, how: 'view' }], 'live'], [await shows(), await phase()]);
    await open('mode=drop&pressed=1');
    await until(async () => (await phase()) === 'hidden', 8000);
    is('a dropped line is tried again and never shows: when the browser is no longer shown it says so, with no browser-show sent', [[], 'hidden', true],
       [await shows(), await phase(), (await ev(() => window.calls.filter(c => c[0] === 'ghostViewOpen').length)) >= 2]);

    // Taken: a newer view of this ghost took its one stream. Said in words, with Open here; never a
    // reconnect of its own, or two sheets would take it from each other in a loop.
    const opensNow = () => ev(() => window.calls.filter(c => c[0] === 'ghostViewOpen').length);
    for (const [m, how] of [['taken', 'told, then the line drops with no code'], ['bare', 'a 4010 close with no word before it']]) {
      await open(`mode=${m}`);
      await until(async () => (await phase()) === 'taken', 5000);
      await sleep(2500);   // past the first reconnect's second, and most of the next
      is(`taken (${how}): it says so in words, with Open here, keeps Hide, and opens nothing more without a press`,
         ['taken', en['browserView.over.taken'].replace('{name}', 'Steady Heron'), en['browserView.state.taken'], en['browserView.openHere'], true, 1, []],
         [await phase(), await ev(() => document.querySelector('.bv-over p')?.textContent), await ev(() => document.querySelector('.bv-state')?.textContent),
          await ev(() => document.querySelector('.bv-over button')?.textContent.trim()), await hideThere(), await opensNow(), await shows()]);
    }
    await ev(() => document.querySelector('.bv-over button').click());
    await live();
    is('Open here takes the stream back: one more open, no browser-show, and live again', [2, [], 'live'], [await opensNow(), await shows(), await phase()]);

    // Nothing moves between its states.
    await open('mode=live&first=900');
    const box = () => ev(() => { const r = (s) => { const x = document.querySelector(s).getBoundingClientRect(); return [Math.round(x.top), Math.round(x.height), Math.round(x.width)]; };
      return { p: document.querySelector('.bv-body').dataset.phase, frame: r('.bv-frame'), foot: r('.bv-foot'), kept: r('.bv-kept'), pic: getComputedStyle(document.querySelector('.bv-pic')).display }; });
    const before = await box();
    await live();
    const after = await box();
    is('nothing moves when it goes live: the picture\'s box and the lines under it are where they were while connecting',
       ['connecting', before.frame, before.foot, before.kept], [before.p, after.frame, after.foot, after.kept]);
    is('… and while connecting no empty picture is drawn in the box (no broken-image mark, no alt text)', 'none', before.pic);
    // A phone's sheet is the whole width: the desk's cap on the dialog once held it 33pt short of the
    // right edge, a strip of backdrop beside a picture that needs every point it can get.
    const edges = () => ev(() => { const m = document.querySelector('.modal').getBoundingClientRect(); return [Math.round(m.left), Math.round(innerWidth - m.right), Math.round(innerHeight - m.bottom)]; });
    try { await until(async () => JSON.stringify(await edges()) === '[0,0,0]', 3000); } catch {}
    is('on the phone the sheet reaches both edges and the bottom (left, right and bottom gaps)', [0, 0, 0], await edges());

    // The picture: a tap, a drag.
    await open('mode=live');
    await live();
    const rect = await ev(() => { const r = document.querySelector('.bv-pic').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
    await ev(() => { window.sent.length = 0; });
    for (const type of ['mousePressed', 'mouseReleased']) await b.call('Input.dispatchMouseEvent', { type, x: cx, y: cy, button: 'left', clickCount: 1 });
    await sleep(150);
    is('a tap at the picture\'s centre is a press and a release at the page\'s centre', [['mousePressed', 640, 450], ['mouseReleased', 640, 450]],
       (await sent()).map(o => [o.type, o.x, o.y]));
    await open('mode=live');
    await live();
    await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await ev(() => { window.sent.length = 0; });
    await b.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy }] });
    for (let i = 1; i <= 6; i++) { await b.call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx, y: cy - i * 20 }] }); await sleep(30); }
    await b.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(150);
    await b.call('Emulation.setTouchEmulationEnabled', { enabled: false });
    const drag = await sent();
    is('a drag up the picture scrolls the page down, and presses nothing', [true, true, 0],
       [drag.some(o => o.type === 'mouseWheel'), drag.filter(o => o.type === 'mouseWheel').reduce((a, o) => a + o.deltaY, 0) > 0, drag.filter(o => o.type === 'mousePressed').length]);

    // The keys.
    await open('mode=live');
    await live();
    await ev(() => { window.sent.length = 0; document.querySelector('.bv-kbd').click(); });
    const focused = await ev(() => !!document.activeElement?.classList.contains('bv-type'));
    await b.call('Input.insertText', { text: 'héllo' });
    for (const [key, vk, mod] of [['Enter', 13, 0], ['Backspace', 8, 0], ['Tab', 9, 8]]) {
      await b.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: vk, modifiers: mod });
      await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: vk, modifiers: mod });
    }
    await sleep(150);
    is('the keyboard: its button puts the keys on the page; text goes as text, and Enter, Backspace and Shift-Tab as keys',
       [true, ['text:héllo', 'key:enter', 'key:backspace', 'key:shift+tab']],
       [focused, (await sent()).map(o => (o.kind === 'text' ? `text:${o.text}` : `key:${o.key}`))]);

    // What is typed is kept nowhere.
    await open('mode=live');
    await live();
    await ev(() => document.querySelector('.bv-kbd').click());
    await b.call('Input.insertText', { text: CANARY });
    await sleep(100);
    const fieldNow = await ev(() => document.querySelector('.bv-type').value);
    const reached = (await ev(() => window.sent.join('\n'))).includes(CANARY);
    await ev(() => document.querySelector('.modal .x').click());
    await until(() => ev(() => !!document.getElementById('closed')), 5000);
    const where = await ev(async (c) => {
      const idb = [];
      for (const d of (indexedDB.databases ? await indexedDB.databases() : [])) {
        const db = await new Promise(r => { const o = indexedDB.open(d.name); o.onsuccess = () => r(o.result); o.onerror = () => r(null); });
        if (!db) continue;
        for (const s of db.objectStoreNames) idb.push(await new Promise(r => { const g = db.transaction(s).objectStore(s).getAll(); g.onsuccess = () => r(JSON.stringify(g.result)); g.onerror = () => r(''); }));
        db.close();
      }
      return { local: JSON.stringify(Object.entries(localStorage)).includes(c), session: JSON.stringify(Object.entries(sessionStorage)).includes(c),
        idb: idb.join('').includes(c), cookie: document.cookie.includes(c), page: document.documentElement.outerHTML.includes(c),
        calls: JSON.stringify(window.calls).includes(c), field: !!document.querySelector('.bv-type') };
    }, CANARY);
    is('what the owner types reaches the socket, the field is empty the moment it is sent, and once the sheet is closed it is in no storage, cookie, page or call',
       [true, '', { local: false, session: false, idb: false, cookie: false, page: false, calls: false, field: false }], [reached, fieldNow, where]);

    // Fixture mode: api.js's own, against a page with no fleet behind it.
    await open('mode=fixture&pressed=1');
    await live();
    const fx = await ev(() => { const i = document.querySelector('.bv-pic'), r = i.getBoundingClientRect(); return { n: [i.naturalWidth, i.naturalHeight], ratio: r.width / r.height, title: document.querySelector('.bv-title').textContent, url: document.querySelector('.bv-url').textContent }; });
    is('fixture mode: the canned frame of the stub portal, drawn whole at its own aspect ratio, with its title and address', [[1280, 900], true, 'Report', 'https://portal.example.com/form'],
       [fx.n, Math.abs(fx.ratio - 1280 / 900) < 0.01, fx.title, fx.url]);

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      const shot = async (name) => {
        for (const scheme of ['dark', 'light']) {
          await b.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: scheme }] });
          await sleep(150);
          const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(SHOTS, `390-${scheme}-${name}.png`), Buffer.from(data, 'base64'));
        }
      };
      await shot('browser-view-live');
      await open('mode=fixture&pressed=1&lang=es'); await live(); await shot('browser-view-live-es');
      await open('mode=hidden&pressed=0'); await until(async () => (await phase()) === 'hidden', 5000); await shot('browser-view-not-shown');
      await open('mode=live&first=60000'); await sleep(300); await shot('browser-view-connecting');
      await open('mode=taken'); await until(async () => (await phase()) === 'taken', 5000); await shot('browser-view-taken');
      await open('mode=taken&lang=es'); await until(async () => (await phase()) === 'taken', 5000); await shot('browser-view-taken-es');
      await b.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await open('mode=fixture&pressed=1'); await live();
      const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, 'desk-dark-browser-view-live.png'), Buffer.from(data, 'base64'));
    }
  }
} catch (e) {
  is('the sheet\'s run went to the end', 'no error', String(e && e.stack || e));
} finally {
  if (b) await b.close().catch(() => {});
  try { srv?.close(); } catch {}
}

console.log(rows.join('\n'));
rmDir(tmp);
fs.rmSync(HOME, { recursive: true, force: true });
process.exit(0);
