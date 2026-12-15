// lib/know-warm.mjs — the fleet's memory, searched by MEANING inside a hook's second (docs/MEMORY.md,
// "Warm model").
//
// THE FAILURE THIS IS FOR. The recall at every owner prompt and the look before a lead asks him
// (lib/know-recall.mjs, lib/know-who.mjs) matched WORDS. "memoria", meant as the fleet's memory,
// found rows about a container's RAM; an answer another project holds in another language shares no
// word with the ask; and a word every project says (a phone's name) is no evidence of anything. An
// embedding finds all three. But a hook runs a fresh node with a second to spend, and loading the
// model costs most of that second and ~600 MB, every prompt.
//
// So ONE process per machine and user keeps the model loaded, and a hook ASKS it:
//   client()   in the hook: null when the switch is off, the runtime is missing, or nothing is
//              listening yet (and then it starts one, detached, and the hook answers by words as
//              it always did). Never loads the model.
//   ask()      sends the questions BEFORE the hook's word scan and collects the answer after it,
//              through a worker thread and a shared buffer, so the scan and the embedding run at
//              the same time, and a hung process costs the hook only what is left of DEADLINE_MS
//              once its own scan is done: on the real log, nothing.
//   the warm process (lib/know-warm-daemon.mjs) holds the model, the vectors and where each event
//              is in its log; it answers SCORES, event ids and byte offsets, never a row's text.
//              Whether a row is shown, marked, counted or hidden is the caller's lens, row by row,
//              exactly as for a word match (lib/know.mjs reach). So is its side: one warm process
//              holds a work profile's vectors beside the others' when the switch names it, and a
//              caller drops every row not on its own side (lib/know-semantic.mjs admits).
// It leaves after IDLE_MIN minutes with no question, and spends its quiet time embedding what is
// not embedded yet, a small batch at a time, at low priority.
//
// Single instance: a lock file holding the pid, and a unix socket, both under the semantic cache
// dir in a folder only this user can open. Never a TCP port.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import * as K from './know.mjs';
import * as S from './semantic.mjs';
import { scope, isWork, bodyOf, storeDir, topicsOf } from './know-semantic.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FEATURE = 'know-warm';
export const DAEMON = path.join(HERE, 'know-warm-daemon.mjs');
const WORKER = path.join(HERE, 'know-warm-worker.mjs');
// The wire's version: a hook and a warm process from two different syncs of the code each refuse
// the other's answer rather than misread it, and the hook answers by words. 2: an answer can name
// a work profile's events, which only a caller that tests each row's side (lib/know-recall.mjs
// search, lib/know-semantic.mjs admits) may be handed.
export const V = 2;

// ── settings ───────────────────────────────────────────────────────────────
const num = (v, d) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : d; };
// Minutes with no question before the warm process leaves and gives its memory back. Decimals are
// allowed, so the suite can make it seconds.
export const idleMs = (env = process.env) => num(env.CLAUDE_FLEET_WARM_IDLE_MIN, 30) * 60e3;
// How long a caller waits for the answer, counted from when it asked; and the latest point in the
// caller's own life it will wait to, whatever it asked when. The hooks kill a reader at 1000 ms
// from outside (hooks/fleet-event.sh), node takes ~50 ms to start, and what is left after the wait
// is the picking and the printing.
export const deadlineMs = (env = process.env) => num(env.CLAUDE_FLEET_WARM_DEADLINE_MS, 400);
export const latestMs = (env = process.env) => num(env.CLAUDE_FLEET_WARM_LATEST_MS, 750);
const SCORE_MS = 100;
// A start is launched at most this often: every hook on a cold machine would otherwise fork one.
const START_EVERY_MS = 15e3;
// After a question that went unanswered, the next ones skip the warm process for this long: a hung
// one costs one turn a minute its leftover deadline, not every turn.
const SLOW_SKIP_MS = 60e3;
// A unix socket's path is a fixed-size field (104 bytes on macOS, 108 on Linux): a longer one
// cannot be bound, so the warm path is off for such a cache dir and the hooks answer by words.
const SOCK_MAX = 100;
// The answer's size: the shared buffer the worker writes it into.
const BODY = 4 << 20;

export const warmDir = (env = process.env) => path.join(S.cacheDir(env), 'warm');
export function paths(env = process.env) {
  const d = warmDir(env);
  return { dir: d, sock: path.join(d, 'sock'), lock: path.join(d, 'lock'), pid: path.join(d, 'pid'), start: path.join(d, 'start'), slow: path.join(d, 'slow'), log: path.join(d, 'log') };
}
// The switch, read the way lib/experimental.mjs reads it (a file that says `on`), with the env the
// caller was given: off with no file, so an install never runs a model nobody turned on.
export function switchOn(env = process.env) {
  const dir = env.CLAUDE_FLEET_EXPERIMENTAL_DIR || path.join(env.HOME || os.homedir(), '.config', 'ghostfleet');
  try { return fs.readFileSync(path.join(dir, `${FEATURE}.enabled`), 'utf8').trim() === 'on'; } catch { return false; }
}
// The runtime is there, by a stat and not by loading it: a hook must not pay for a require.
export const available = (env = process.env) => !!env.CLAUDE_FLEET_SEMANTIC_STUB || fs.existsSync(path.join(S.semanticHome(env), 'package.json'));
const knowOff = (env) => /^(0|off|no|false)$/i.test(env.CLAUDE_FLEET_KNOW || '');
const recent = (f, ms) => { try { return Date.now() - fs.statSync(f).mtimeMs < ms; } catch { return false; } };

// ── starting one ───────────────────────────────────────────────────────────
// What the warm process is given of the caller's environment: where things live, and nothing of
// the session that happened to start it. It is the machine's and the user's, not that session's,
// so CLAUDE_FLEET_DIR, CLAUDE_CONFIG_DIR, CLAUDECODE and the session's slot stay behind, and so do
// the caller's NODE_OPTIONS and every credential in its environment.
const KEEP_ENV = /^(HOME|USER|LOGNAME|PATH|TMPDIR|LANG|LC_[A-Z_]+|XDG_[A-Z_]+|CLAUDE_FLEET_(SEMANTIC|WARM)_[A-Z_]+|CLAUDE_FLEET_EXPERIMENTAL_DIR|CLAUDE_FLEET_KNOW_MACHINE|GHOSTFLEET_SERVE_CONFIG)$/;
export function daemonEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (KEEP_ENV.test(k) && typeof v === 'string') out[k] = v;
  return out;
}
// Launch a warm process, detached, in its own session, with its output nowhere: the caller does not
// wait for it, and a hook's watchdog that kills the caller cannot reach it. At most once per
// START_EVERY_MS from all callers together; two that race both launch, and the lock lets one live.
export function launch(env = process.env) {
  if (knowOff(env) || !switchOn(env) || !available(env)) return false;
  const P = paths(env);
  if (Buffer.byteLength(P.sock) > SOCK_MAX) return false;
  try { fs.mkdirSync(P.dir, { recursive: true, mode: 0o700 }); } catch { return false; }
  if (recent(P.start, START_EVERY_MS)) return false;
  try { fs.writeFileSync(P.start, `${Date.now()}\n`); } catch { return false; }
  try {
    // Its folder in its argv: the one thing a test run that was killed can find it by afterwards
    // (test/run.sh kill_serves_in), and what tells two users' warm processes apart in `ps`.
    const c = spawn(process.execPath, ['--no-warnings', DAEMON, P.dir], { detached: true, stdio: 'ignore', cwd: P.dir, env: daemonEnv(env) });
    c.on('error', () => {});
    c.unref();
    return true;
  } catch { return false; }
}

// ── asking it ──────────────────────────────────────────────────────────────
// null: ask nothing, answer by words. A client is cheap to make: a file read and two stats.
// `deadline` and `latest` (ms) are for a caller with no hook's budget: a command run by hand.
export function client({ env = process.env, deadline, latest } = {}) {
  if (knowOff(env) || !switchOn(env) || !available(env)) return null;
  const P = paths(env);
  if (Buffer.byteLength(P.sock) > SOCK_MAX) return null;
  if (recent(P.slow, SLOW_SKIP_MS)) return null;
  if (!fs.existsSync(P.sock)) { launch(env); return { cold: true, ask: () => null }; }
  const own = { ...(deadline !== undefined ? { deadline } : {}), ...(latest !== undefined ? { latest } : {}) };
  return { cold: false, ask: (queries, opts) => ask(P, env, queries, { ...opts, ...own }) };
}

// The shared buffer's header, in Int32 slots: how many events the worker has written (it is what a
// wait sleeps on), how long the last answer is, whether the connection failed, and how many answers.
const H_EV = 0, H_LEN = 1, H_FAIL = 2, H_ANS = 3;
// One question set: { result() → answer | null, score(ids) → [[score|null]] | null, close() }.
// `queries` are texts; the answer is { r: [{ hits: [[score, [[id, file, off, len], …]], …] }, …],
// files: [path…] }, file indexes into `files`. Any failure, timeout or mismatch is null, and the
// caller answers by words.
function ask(P, env, queries, { top = 48, floor = 0.3, deadline = deadlineMs(env), latest = latestMs(env) } = {}) {
  const t0 = performance.now();
  const sab = new SharedArrayBuffer(16 + BODY);
  const hdr = new Int32Array(sab, 0, 4);
  let w;
  try {
    w = new Worker(WORKER, { workerData: { sock: P.sock, sab, req: { v: V, op: 'rank', q: queries.map(q => S.cut(String(q), 2000)), top, floor } }, stdout: true, stderr: true });
    w.unref();
    w.on('error', () => {});
  } catch { return null; }
  const decoder = new TextDecoder();
  // Wait for answer number `n`, at most until `until` (performance.now() time).
  const wait = (n, until) => {
    for (;;) {
      if (Atomics.load(hdr, H_ANS) >= n) {
        try { return JSON.parse(decoder.decode(new Uint8Array(sab, 16, Atomics.load(hdr, H_LEN)).slice())); } catch { return null; }
      }
      if (Atomics.load(hdr, H_FAIL)) return null;
      const left = until - performance.now();
      if (left <= 0) return undefined;
      Atomics.wait(hdr, H_EV, Atomics.load(hdr, H_EV), left);
    }
  };
  const life = () => latest - process.uptime() * 1000;
  let first = null, done = false, n = 1;
  const close = () => { if (!done) { done = true; try { w.terminate(); } catch {} } };
  return {
    // The answer to the questions asked, or null. Called after the caller's own scan, so most of
    // the deadline has usually gone by already and this returns at once.
    result() {
      if (first !== null || done) return first || null;
      const until = performance.now() + Math.min(t0 + deadline - performance.now(), life());
      const a = wait(1, until);
      if (a === undefined) {
        // Unanswered in time: the next minute's callers skip it (see SLOW_SKIP_MS).
        try { fs.writeFileSync(P.slow, `${Date.now()}\n`); } catch {}
        close();
        return (first = null);
      }
      if (!a || a.v !== V || !a.ok || !Array.isArray(a.r) || a.r.length !== queries.length) {
        // Nothing listening on a socket that is there: a warm process that died. Start another.
        if (Atomics.load(hdr, H_FAIL) === 2) launch(env);
        close();
        return (first = null);
      }
      return (first = a);
    },
    // The scores of these events (by id, per question) against the questions already asked: the
    // word matches, so a caller can tell one that means the same thing from one that only shares
    // a word. Short: the warm process kept the questions' vectors.
    score(ids) {
      if (!first || done) return null;
      try { w.postMessage({ v: V, op: 'score', ids }); } catch { return null; }
      const until = performance.now() + Math.min(SCORE_MS, life());
      // Each answer is counted: the buffer holds the last one, and this waits for the next.
      const a = wait(++n, until);
      if (a === undefined) { close(); return null; }
      if (!a || a.v !== V || !a.ok || !Array.isArray(a.s)) return null;
      return a.s;
    },
    close,
  };
}

// ── what the warm process indexes ──────────────────────────────────────────
// Every in-scope event with something to embed, on every side, as lib/know-semantic.mjs memoryItems
// reads them for the index, and through the same doors (a work profile's folder is opened for its
// own log alone, a paired machine labelled work is never read, a work event outside its own log
// and any other event whose own profile is out of scope are dropped), but kept with WHERE it is:
// the file, the byte offset and the length, so a caller can read the line itself and put it through
// its own lens. Each item names its `store`, the side whose vectors it is in. Incremental: a file
// that grew is read from where it ended, one that shrank or was replaced is read again.
//   The text is kept only while it has no vector: it is what the idle time embeds. A line on the
// map is also indexed by each of its topics (lib/know-semantic.mjs topicsOf): several items, one
// event, and an event scores what its best item scores.
export function memoryIndex(env = process.env) {
  const files = new Map();       // file → { machine, store, ino, end, items: Map(id → [item…]), gone: Set }
  let byStore = new Map(), byId = new Map(), dirty = true;
  const sc = () => scope(env);
  // `has(h, store)`: whether that side's store holds a vector for the hash.
  async function refresh(has = () => false) {
    const s = sc();
    const inScope = (p) => s.profiles.includes(p) && !isWork(p);
    const peers = await K.pairedPeers(env);
    const paired = new Set(peers.filter(p => !isWork(p.label) && !isWork(p.key)).map(p => p.key));
    const want = new Map();
    for (const d of K.allFleetDirs(env)) {
      const fp = K.profileOf(d, env);
      // A work profile's own log, and nothing else in its folder: the paired machines' caches
      // there are theirs, not this machine's work.
      if (isWork(fp)) { if (s.work.includes(fp)) want.set(path.join(d, K.LOG), { machine: '', store: fp }); continue; }
      if (!inScope(fp)) continue;
      want.set(path.join(d, K.LOG), { machine: '', store: '' });
      let names = [];
      try { names = fs.readdirSync(path.join(d, K.PEERS_DIR)); } catch {}
      for (const n of names) {
        const key = n.endsWith('.jsonl') ? n.slice(0, -'.jsonl'.length) : '';
        if (key && paired.has(key)) want.set(path.join(d, K.PEERS_DIR, n), { machine: key, store: '' });
      }
    }
    for (const f of [...files.keys()]) if (!want.has(f)) { files.delete(f); dirty = true; }
    const lens = K.lensFor(K.OWNER, { env, peers: [...paired] });
    for (const [file, { machine, store }] of want) {
      let st; try { st = fs.statSync(file); } catch { if (files.delete(file)) dirty = true; continue; }
      let F = files.get(file);
      if (!F || F.ino !== st.ino || st.size < F.end) { F = { machine, store, ino: st.ino, end: 0, items: new Map(), gone: new Set() }; files.set(file, F); dirty = true; }
      if (st.size === F.end) continue;
      F.end = K.scanLog(file, F.end, (e, off, len) => {
        if (e.kind === K.FORGET) { const t = e.f && e.f.target; if (t) { F.gone.add(t); if (F.items.delete(t)) dirty = true; } return; }
        if (K.TELEMETRY.has(e.kind) || e.kind === K.MARK || F.gone.has(e.id) || F.items.has(e.id)) return;
        // In the work log, work alone; anywhere else, nothing that says work.
        if (store ? e.profile !== store : (isWork(e.profile) || !inScope(e.profile))) return;
        const text = bodyOf(e);
        if (!text) return;
        if (lens.event(machine ? { ...e, machine } : e) === 'hide') return;
        const list = [text, ...topicsOf(e)].map((x) => {
          const h = S.sha(`${e.project}\n${x}`);
          return { id: e.id, h, t: e.t, off, len, title: e.project, store, ...(has(h, store) ? {} : { text: x }) };
        });
        F.items.set(e.id, list);
        dirty = true;
      });
    }
    if (dirty) {
      byStore = new Map(); byId = new Map();
      let fi = 0;
      for (const [file, F] of files) {
        let byHash = byStore.get(F.store);
        if (!byHash) byStore.set(F.store, (byHash = new Map()));
        for (const list of F.items.values()) {
          if (!byId.has(list[0].id)) byId.set(list[0].id, list);
          for (const it of list) {
            it.file = file; it.fi = fi;
            const l = byHash.get(it.h);
            if (l) l.push(it); else byHash.set(it.h, [it]);
          }
        }
        fi++;
      }
      for (const m of byStore.values()) for (const l of m.values()) l.sort((a, b) => b.t - a.t);
      dirty = false;
      return true;
    }
    return false;
  }
  return {
    refresh,
    files: () => [...files.keys()],
    // Each side's items by hash: store ('' or a work profile) → hash → items, newest first.
    byStore: () => byStore,
    stores: () => [...byStore.keys()],
    byId: () => byId,
    size: () => byId.size,
    // The texts that still need a vector, one per side and hash, shortest first.
    pending(has) {
      const out = [];
      for (const [store, byHash] of byStore) {
        for (const [h, l] of byHash) {
          if (has(h, store)) { for (const it of l) delete it.text; continue; }
          const it = l.find(x => x.text);
          if (it) out.push({ h, store, title: it.title, text: it.text });
        }
      }
      return out.sort((a, b) => a.text.length - b.text.length);
    },
  };
}

// ── the vectors, held ──────────────────────────────────────────────────────
// lib/semantic.mjs's store, read once into one matrix that grows in place as the idle time adds to
// it. Another writer (`fleet-know index`, a `find --semantic`) is seen by the index file changing,
// and only then is the matrix read again. Appending does not read the store back: a first version
// did, and a warm process grew by ~200 MB a batch, 1.3 GB to 1.9 GB in three batches. One per side
// (lib/know-semantic.mjs storeDir): `side` is '' or a work profile.
const GROW = 1024;
export function vectorStore(env, emb, side = '') {
  const dir = storeDir(env, side), dim = emb.dim;
  const fMeta = path.join(dir, 'vectors.json'), fVec = path.join(dir, 'vectors.f32');
  let hashes = [], row = new Map(), mat = new Float32Array(0), n = 0, stamp = '';
  const stampOf = () => { try { const s = fs.statSync(fMeta); return `${s.ino}:${s.size}:${s.mtimeMs}`; } catch { return ''; } };
  const readMeta = () => { try { const m = JSON.parse(fs.readFileSync(fMeta, 'utf8')); return m && m.key === emb.key && m.dim === dim && Array.isArray(m.hashes) ? m : null; } catch { return null; } };
  function load() {
    stamp = stampOf();
    hashes = []; row = new Map(); mat = new Float32Array(0); n = 0;
    const meta = readMeta();
    if (!meta) return;
    let fd;
    try {
      fd = fs.openSync(fVec, 'r');
      const rows = Math.min(meta.hashes.length, Math.floor(fs.fstatSync(fd).size / 4 / dim));
      mat = new Float32Array((rows + GROW) * dim);
      // Straight into the matrix: no second copy of 76 MB on the way in.
      const bytes = new Uint8Array(mat.buffer, 0, rows * dim * 4);
      for (let at = 0; at < bytes.length;) { const r = fs.readSync(fd, bytes, at, Math.min(1 << 24, bytes.length - at), at); if (!r) break; at += r; }
      n = rows;
      hashes = meta.hashes.slice(0, rows);
    } catch { hashes = []; mat = new Float32Array(0); n = 0; } finally { if (fd !== undefined) fs.closeSync(fd); }
    hashes.forEach((h, i) => row.set(h, i));
  }
  const put = (h, v) => {
    if (row.has(h)) return;
    if ((n + 1) * dim > mat.length) { const m = new Float32Array((n + GROW) * dim); m.set(mat.subarray(0, n * dim)); mat = m; }
    mat.set(v, n * dim); row.set(h, n); hashes.push(h); n++;
  };
  load();
  return {
    dim,
    has: (h) => row.has(h),
    rows: () => n,
    hashAt: (i) => hashes[i],
    rowOf: (h) => row.get(h),
    mat: () => mat,
    // Read again when another writer changed the index. Returns whether it did.
    sync() { if (stampOf() === stamp) return false; load(); return true; },
    // Append these vectors ([{ h, v }]) to the store on disk, under its lock, and here: the same
    // writes lib/semantic.mjs save() makes (the vectors file cut back to what the index names, the
    // rows appended, the index rewritten). false when the lock is held: the batch is tried later.
    append(fresh) {
      let ok = false;
      S.withLock(dir, () => {
        if (stampOf() !== stamp) load();
        const add = fresh.filter(x => !row.has(x.h) && x.v && x.v.length === dim);
        if (!add.length) { ok = true; return; }
        fs.mkdirSync(dir, { recursive: true });
        const want = n * dim * 4;
        try { if (fs.statSync(fVec).size !== want) fs.truncateSync(fVec, want); } catch { if (want) return; }
        const out = new Float32Array(add.length * dim);
        add.forEach((x, i) => out.set(x.v, i * dim));
        fs.appendFileSync(fVec, Buffer.from(out.buffer));
        for (const x of add) put(x.h, x.v);
        S.atomic(fMeta, JSON.stringify({ key: emb.key, dim, hashes }));
        stamp = stampOf();
        ok = true;
      }, () => {});
      return ok;
    },
  };
}

// Every question against every row of every side's store, in one pass over each matrix (a row is
// read once for all the questions): ~9 ms a question on 25k rows of 768. Each question's best `top`
// distinct texts at or above `floor`, that an indexed event still carries, newest events first, at
// most EVENTS a text. Every side together: which of them a caller may be shown is its own test,
// row by row (lib/know-semantic.mjs admits). `storeOf(side)` is the daemon's store for a side.
const EVENTS = 3;
export function rankAll(storeOf, index, qvs, { top = 48, floor = 0.3 } = {}) {
  const Q = qvs.length;
  const best = qvs.map(() => []);
  for (const [side, byHash] of index.byStore()) {
    const store = storeOf(side);
    const mat = store.mat(), dim = store.dim, R = store.rows();
    for (let r = 0, o = 0; r < R; r++, o += dim) {
      const l = byHash.get(store.hashAt(r));
      if (!l) continue;
      for (let k = 0; k < Q; k++) {
        const q = qvs[k];
        let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
        for (let i = 0; i < dim; i += 4) { s0 += mat[o + i] * q[i]; s1 += mat[o + i + 1] * q[i + 1]; s2 += mat[o + i + 2] * q[i + 2]; s3 += mat[o + i + 3] * q[i + 3]; }
        const s = s0 + s1 + s2 + s3;
        if (s >= floor) best[k].push([s, l]);
      }
    }
  }
  return best.map((l) => {
    l.sort((a, b) => b[0] - a[0]);
    return { n: l.length, hits: l.slice(0, top).map(([s, items]) => [S.round(s), items.slice(0, EVENTS).map(it => [it.id, it.fi, it.off, it.len])]) };
  });
}
// The score of each named event against question k's vector (its best item's); null for one with
// no vector yet.
export function scoreIds(storeOf, index, qvs, ids) {
  const byId = index.byId();
  return ids.map((list, k) => (Array.isArray(list) && qvs[k] ? list.map((id) => {
    let best = null;
    for (const it of byId.get(id) || []) {
      const store = storeOf(it.store || '');
      const r = store.rowOf(it.h);
      if (r === undefined) continue;
      const mat = store.mat(), dim = store.dim, q = qvs[k];
      let s = 0;
      for (let i = 0, o = r * dim; i < dim; i++) s += mat[o + i] * q[i];
      if (best === null || s > best) best = s;
    }
    return best === null ? null : S.round(best);
  }) : []));
}

// ── what is running ────────────────────────────────────────────────────────
// The pid file is JSON: { pid, started, sock, idleMin, rss, vectors, pending, last }. Rewritten by
// the warm process on each tick, so `fleet-know warm` reads it without asking the process anything.
export function status(env = process.env) {
  const P = paths(env);
  let s = null;
  try { s = JSON.parse(fs.readFileSync(P.pid, 'utf8')); } catch {}
  const alive = !!(s && s.pid && isWarmPid(s.pid));
  return { on: switchOn(env), available: available(env), dir: P.dir, sock: fs.existsSync(P.sock), alive, ...(s || {}) };
}
// Is this pid a warm process? By its command line, so a pid the system gave to something else
// after the warm process died is never taken for it.
export function isWarmPid(pid) {
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  if (r.status !== 0 && !r.stdout) return r.error ? true : false;
  return /know-warm-daemon\.mjs/.test(r.stdout || '');
}
// Stop the warm process: by the pid its pid file names, and only when that pid is still a warm
// process. Never by a pattern.
export function stop(env = process.env) {
  const s = status(env);
  if (!s.pid || !s.alive) return { stopped: false, why: 'no warm process is running' };
  try { process.kill(s.pid, 'SIGTERM'); } catch (e) { return { stopped: false, why: e.message }; }
  return { stopped: true, pid: s.pid };
}
