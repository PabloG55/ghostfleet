#!/usr/bin/env node
// lib/know-warm-daemon.mjs — THE WARM PROCESS (lib/know-warm.mjs says why; docs/MEMORY.md "Warm
// model" says what runs and how to stop it). Started detached by lib/know-warm.mjs launch(), by the
// first hook or command that wants an answer by meaning and finds nobody listening; never inside
// that caller's budget.
//
//   one        a lock file holding the pid (O_EXCL; a dead holder's is taken over under a second
//              O_EXCL file, so two starters that both found it stale cannot both take it), and a
//              unix socket only the lock's holder binds, in a folder only this user can open
//   holds      the embedding model (three threads at most, as everywhere: lib/semantic.mjs THREADS),
//              each side's store of vectors (the other profiles', and a work profile's apart when
//              the switch names it), and where each in-scope event is in its log (memoryIndex)
//   answers    scores, event ids and byte offsets. Never a row's text: whether a row is shown is
//              the caller's lens, row by row
//   leaves     after CLAUDE_FLEET_WARM_IDLE_MIN minutes (30) with no question, when the switch is
//              turned off, when its own code changes (a sync of the code: the next caller starts the
//              new one), or on SIGTERM; and takes its socket, pid file and lock with it
//   in between embeds what has no vector yet, a small batch at a time, at low priority: never while
//              a question waits, never above the load ceiling, and resting four times as long as
//              each batch took. Only a question resets the idle clock, so the indexing never keeps
//              the model resident past it.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as W from './know-warm.mjs';
import * as S from './semantic.mjs';

const env = process.env;
const P = W.paths(env);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const num = (v, d) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : d; };
const IDLE_MS = W.idleMs(env);
const TICK_MS = Math.max(200, Math.min(30e3, IDLE_MS / 4));
// The idle-time indexing: a batch is at most this many texts and characters (a query waits for the
// batch in hand, so it is kept short), and follows a rest of at least PAUSE_MS and four times the
// batch's own time. Nothing runs while the 1-minute load average is above LOAD_MAX.
const BATCH = Math.max(1, num(env.CLAUDE_FLEET_WARM_BATCH, 8)), BATCH_CHARS = Math.max(2000, BATCH * 250);
const PAUSE_MS = num(env.CLAUDE_FLEET_WARM_PAUSE_MS, 2000);
const LOAD_MAX = num(env.CLAUDE_FLEET_WARM_LOAD_MAX, Math.max(2, os.cpus().length / 2));
// A question waits for the batch in hand; after one, the indexing rests at least this long.
const QUIET_MS = 2000;
const NICE = 10;

// ── a small log, bounded ──
const log = (s) => {
  try {
    const st = fs.statSync(P.log);
    if (st.size > 256 << 10) fs.renameSync(P.log, `${P.log}.1`);
  } catch {}
  try { fs.appendFileSync(P.log, `${new Date().toISOString()} ${process.pid} ${s}\n`); } catch {}
};
const off = () => /^(0|off|no|false)$/i.test(env.CLAUDE_FLEET_KNOW || '') || !W.switchOn(env);
if (off()) process.exit(0);
try { fs.mkdirSync(P.dir, { recursive: true, mode: 0o700 }); fs.chmodSync(P.dir, 0o700); } catch { process.exit(0); }

// ── the lock ──
const MINE = `${process.pid}\n`;
const readPid = (f) => { try { return Number(fs.readFileSync(f, 'utf8').trim()) || 0; } catch { return -1; } };
function create(f) { const fd = fs.openSync(f, 'wx', 0o600); try { fs.writeSync(fd, MINE); } finally { fs.closeSync(fd); } }
function takeLock() {
  try { create(P.lock); return true; } catch (e) { if (e.code !== 'EEXIST') return false; }
  const holder = readPid(P.lock);
  if (holder === -1) return false;
  // Empty: a starter between creating the file and writing its pid into it. Young, so it is alive.
  if (holder === 0) { try { if (Date.now() - fs.statSync(P.lock).mtimeMs < 5000) return false; } catch { return false; } }
  if (holder > 0 && W.isWarmPid(holder)) return false;
  // A dead holder's lock, taken over under a second O_EXCL file: of two starters that both read the
  // same dead pid, one creates it and the other leaves.
  const tk = `${P.lock}.take`;
  try { create(tk); } catch {
    try { if (Date.now() - fs.statSync(tk).mtimeMs > 30e3) fs.rmSync(tk, { force: true }); } catch {}
    return false;
  }
  try {
    if (readPid(P.lock) !== holder) return false;
    fs.rmSync(P.lock, { force: true });
    create(P.lock);
    return true;
  } catch { return false; } finally { try { fs.rmSync(tk, { force: true }); } catch {} }
}
if (!takeLock()) process.exit(0);
let bound = false;
let server = null;
const cleanup = () => {
  if (bound) { try { fs.rmSync(P.sock, { force: true }); } catch {} bound = false; }
  try { const s = JSON.parse(fs.readFileSync(P.pid, 'utf8')); if (s.pid === process.pid) fs.rmSync(P.pid, { force: true }); } catch {}
  if (readPid(P.lock) === process.pid) { try { fs.rmSync(P.lock, { force: true }); } catch {} }
};
const leave = (why, code = 0) => { log(`leaving: ${why}`); try { server && server.close(); } catch {} cleanup(); process.exit(code); };
process.on('exit', cleanup);
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => leave(sig));
process.on('uncaughtException', (e) => leave(`failed: ${e && e.stack ? e.stack : e}`, 1));
process.on('unhandledRejection', (e) => leave(`failed: ${e && e.stack ? e.stack : e}`, 1));

// ── the code it runs: a change to it is a new warm process, started by the next caller ──
const CODE = ['know-warm-daemon.mjs', 'know-warm.mjs', 'know-semantic.mjs', 'semantic.mjs', 'know.mjs'].map(f => path.join(HERE, f));
const codeStamp = () => CODE.map(f => { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }).join('|');
const CODE_AT = codeStamp();

try { os.setPriority(0, NICE); } catch {}
const t0 = Date.now();
const emb = await S.loadEmbedder({ env });
if (!emb) leave('the semantic runtime is not installed');
const tModel = Date.now() - t0;
// One store per side, opened when the index first names that side (lib/know-semantic.mjs storeDir).
const stores = new Map();
const storeOf = (side = '') => { let s = stores.get(side); if (!s) { s = W.vectorStore(env, emb, side); stores.set(side, s); } return s; };
const has = (h, side = '') => storeOf(side).has(h);
const vectors = () => { let n = 0; for (const s of stores.values()) n += s.rows(); return n; };
const index = W.memoryIndex(env);
await index.refresh(has);
// A side the switch no longer names is let go: its vectors are not ranked, and need not be held.
const drop = () => { const keep = new Set(index.stores()); for (const k of [...stores.keys()]) if (!keep.has(k)) stores.delete(k); };
drop();
log(`ready: model ${tModel}ms, ${vectors()} vectors, ${index.size()} events, in ${Date.now() - t0}ms`);

// ── the model, one user at a time: a question waits for the batch in hand, never behind a queue ──
let lane = Promise.resolve();
const withModel = (fn) => { const p = lane.then(fn, fn); lane = p.catch(() => {}); return p; };
let last = Date.now(), asked = 0, lastQ = 0;
let refreshing = null;
// Whether the last look changed anything: what is pending is counted again only then.
let changed = true;
const fresh = () => (refreshing ||= (async () => {
  try {
    let a = false;
    for (const s of stores.values()) a = s.sync() || a;
    const b = await index.refresh(has);
    if (b) drop();
    changed = changed || a || b;
  } finally { refreshing = null; }
})());

// ── answering ──
// Newline-delimited JSON, one connection per caller. `rank` embeds the questions and keeps their
// vectors on the connection; `score` uses them for the events a caller names; `ping` says what it
// holds. Nothing it answers carries text.
function serve(c) {
  let buf = '', qvs = null;
  c.setEncoding('utf8');
  c.on('error', () => {});
  const reply = (o) => { try { c.write(`${JSON.stringify({ v: W.V, ...o })}\n`); } catch {} };
  c.on('data', async (d) => {
    buf += d;
    if (buf.length > 1 << 20) { c.destroy(); return; }
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { reply({ ok: false, why: 'not json' }); continue; }
      if (!m || m.v !== W.V) { reply({ ok: false, why: `wire version ${m && m.v} is not ${W.V}` }); continue; }
      const t = Date.now();
      try {
        if (m.op === 'ping') { reply({ ok: true, pid: process.pid, vectors: vectors(), events: index.size(), idleMs: IDLE_MS, last }); continue; }
        if (m.op === 'rank') {
          last = t; lastQ = t; asked++;
          const q = (Array.isArray(m.q) ? m.q : []).slice(0, 16).map(x => String(x || '').slice(0, 2000));
          await fresh();
          qvs = q.length ? await withModel(async () => Promise.all(q.map(x => (x.trim() ? emb.embedQuery(x) : null)))) : [];
          const r = W.rankAll(storeOf, index, qvs.map(v => v || new Float32Array(emb.dim)), { top: Math.min(256, Number(m.top) || 48), floor: Number.isFinite(m.floor) ? m.floor : 0.3 });
          reply({ ok: true, r, files: index.files(), ms: Date.now() - t });
          continue;
        }
        if (m.op === 'score') {
          last = Date.now();
          if (!qvs) { reply({ ok: false, why: 'score before rank' }); continue; }
          reply({ ok: true, s: W.scoreIds(storeOf, index, qvs, Array.isArray(m.ids) ? m.ids : []), ms: Date.now() - t });
          continue;
        }
        reply({ ok: false, why: `unknown op ${m.op}` });
      } catch (e) { reply({ ok: false, why: String(e && e.message || e) }); }
    }
  });
}

// ── the socket: only the lock's holder gets here, so a socket file already there is a dead one's ──
try { fs.rmSync(P.sock, { force: true }); } catch {}
server = net.createServer(serve);
server.on('error', (e) => leave(`socket: ${e.message}`, 1));
const oldMask = process.umask(0o077);
await new Promise((ok) => server.listen(P.sock, ok));
process.umask(oldMask);
bound = true;
try { fs.chmodSync(P.sock, 0o600); } catch {}

let pending = 0;
const writePid = () => {
  const s = { pid: process.pid, started: t0, sock: P.sock, idleMin: IDLE_MS / 60e3, rss: process.memoryUsage().rss, vectors: vectors(), events: index.size(), pending, asked, last };
  try { S.atomic(P.pid, JSON.stringify(s)); } catch {}
};
writePid();

// ── the clock: leave, or embed a little ──
let busy = false, restUntil = 0;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    if (off()) return leave('the switch is off');
    if (Date.now() - last >= IDLE_MS) return leave(`idle for ${Math.round((Date.now() - last) / 1000)}s`);
    if (codeStamp() !== CODE_AT) return leave('its code changed');
    await fresh();
    const todo = changed || pending ? index.pending(has) : [];
    changed = false;
    pending = todo.length;
    const now = Date.now();
    if (todo.length && now >= restUntil && now - lastQ >= QUIET_MS && os.loadavg()[0] <= LOAD_MAX) {
      const part = [];
      let chars = 0;
      for (const it of todo) { if (part.length >= BATCH || (part.length && chars + it.text.length > BATCH_CHARS)) break; part.push(it); chars += it.text.length; }
      const b0 = Date.now();
      const vecs = await withModel(() => emb.embedDocs(part.map(x => ({ title: x.title, text: x.text }))));
      const took = Date.now() - b0;
      // Each vector into its own side's store, under that store's lock.
      const bySide = new Map();
      part.forEach((x, i) => { const l = bySide.get(x.store) || []; l.push({ h: x.h, v: vecs[i] }); bySide.set(x.store, l); });
      for (const [side, l] of bySide) if (storeOf(side).append(l)) pending -= l.length;
      restUntil = Date.now() + Math.max(PAUSE_MS, 4 * took);
      log(`embedded ${part.length} in ${took}ms, ${pending} left`);
    }
    writePid();
  } catch (e) {
    log(`tick: ${e && e.message || e}`);
  } finally { busy = false; }
}
setInterval(tick, Math.min(TICK_MS, Math.max(200, PAUSE_MS))).unref?.();
// The interval is unref'd so nothing but the server keeps the process alive: when the server
// closes on the way out, the process ends with it.
setTimeout(tick, 50);
