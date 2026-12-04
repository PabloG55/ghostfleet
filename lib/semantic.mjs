// lib/semantic.mjs — search by MEANING, on this machine: a local embedding model, an index of
// vectors beside it, and a ranked answer. bin/fleet-find asks it about a folder of markdown, and
// `fleet-know find` asks it about the fleet's memory (lib/know-semantic.mjs).
//
// WHY THIS EXISTS. Every reader here matched WORDS. A question about "the gym app" missed the
// items that name the app, and a question asked in one language missed a note written in the
// other, which is most of them for an owner who writes both. An embedding puts a question and a
// passage that mean the same thing near each other whatever words they use.
//
// NOTHING LEAVES THE MACHINE. The model runs here, on the CPU, through transformers.js (ONNX).
// The one download is the model's weights, once, from Hugging Face, at a pinned revision; after
// that a load is local-only and never asks the network. No LLM is in the loop: this embeds and
// ranks, and never writes, summarises or invents anything.
//
// AN OPTIONAL DEPENDENCY, kept out of package.json on purpose. The runtime is ~480 MB of native
// binaries, and ghostfleet installs and runs exactly as before without it. It lives in its own
// npm prefix (semanticHome(), `fleet-find --install`), so neither the package nor a checkout's
// node_modules ever holds it. When it is missing, HOWTO is the one line that says what to run.
//
// THE INDEX lives under the cache dir, outside every repo, and is keyed by the hash of the text
// that was embedded: an unchanged passage is never embedded twice, the same text in two places
// costs one vector, and anything whose text changed simply has a new hash. See openStore().
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const home = () => process.env.HOME || os.homedir();
// Where the optional runtime is installed (an npm prefix), and where the index and the model's
// weights are cached. Both outside any repo; both overridable, which is how the suite points them
// at a temp dir and can never reach the real ones.
export const semanticHome = (env = process.env) => env.CLAUDE_FLEET_SEMANTIC_HOME
  || path.join(env.XDG_DATA_HOME || path.join(home(), '.local', 'share'), 'ghostfleet', 'semantic');
export const cacheDir = (env = process.env) => env.CLAUDE_FLEET_SEMANTIC_CACHE
  || path.join(env.XDG_CACHE_HOME || path.join(home(), '.cache'), 'ghostfleet', 'semantic');

// EmbeddingGemma: ~300M parameters, trained on 100+ languages, 768 dimensions. q4 is the ~200 MB
// build. Measured with the thread cap below: it peaked at ~570 MB resident while embedding, where
// q8 (~310 MB) ran ~1.5x faster and peaked at ~1.7 GB — on a machine that runs a live fleet beside
// it, memory is the scarcer of the two. Pinned by revision, so a re-upload upstream cannot change
// what an existing index's vectors mean.
export const MODEL = {
  id: 'onnx-community/embeddinggemma-300m-ONNX',
  revision: '5090578d9565bb06545b4552f76e6bc2c93e4a66',
  dtype: 'q4',
  dim: 768,
  // The model was trained with these prompts; a query and a passage embedded without them land
  // measurably further apart.
  query: 'task: search result | query: ',
  doc: (title, text) => `title: ${title || 'none'} | text: ${text}`,
  maxTokens: 512,
};
export const RUNTIME = { pkg: '@huggingface/transformers', version: '4.3.2' };
// INTRA-OP THREADS, capped. ONNX's default is every core, and an index build is minutes of full
// load: on a machine whose other cores run a fleet, that is every session stalling at once.
export const THREADS = 3;
export const HOWTO = `semantic search is not installed: run  fleet-find --install  (the local model runtime, ~480 MB, from npm, into ${semanticHome().replace(home(), '~')}; the model's weights, ~200 MB, download on first use; nothing you search leaves this machine)`;
// Exit code for "the optional part is not here": 3, as lib/kokoro-setup.mjs and
// lib/whisper-setup.mjs use for a missing prerequisite.
export const NOT_INSTALLED = 3;

// ── names that are NEVER read ─────────────────────────────────────────────
// The work account's digests that the mail and chat bridges write beside the owner's notes. They
// are refused by NAME, in whatever folder is passed and however they are reached — a symlink
// named anything at all is judged by what it points at too — because a folder search that
// starts one level up from the notes would otherwise walk straight into them.
export const NEVER_READ = new Set(['.mail-work-digest.json', '.chat-work-digest.json']);
export function neverRead(file) {
  if (NEVER_READ.has(path.basename(file))) return true;
  try { return NEVER_READ.has(path.basename(fs.realpathSync(file))); } catch { return false; }
}

export const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 20);
export function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}
export function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

// ── the embedder ──────────────────────────────────────────────────────────
// { key, dim, embedDocs([{title, text}]) → Float32Array[], embedQuery(text) → Float32Array }, or
// null when the runtime is not installed (the caller prints HOWTO).
//
// CLAUDE_FLEET_SEMANTIC_STUB swaps in a deterministic stand-in, for the suite: it must prove the
// plumbing without downloading a model, and a test that needs the network is a test that lies on
// a train. `hash` is a bag of words; a path names a JSON map of word → concept, so "alquiler" and
// "rent" can be made to mean the same thing and a cross-language ranking can be asserted.
export async function loadEmbedder({ env = process.env, progress = () => {} } = {}) {
  const stub = env.CLAUDE_FLEET_SEMANTIC_STUB;
  if (stub) return stubEmbedder(stub);
  const T = loadRuntime(env);
  if (!T) return null;
  T.env.cacheDir = path.join(cacheDir(env), 'models');
  // transformers.js refuses to run with local AND remote both off, and "local" means a folder of
  // model files it would otherwise look for beside the package: point it at one nothing writes.
  T.env.allowLocalModels = true;
  T.env.localModelPath = path.join(cacheDir(env), 'models', 'none');
  T.env.allowRemoteModels = true;
  const load = (id, opts) => Promise.all([
    T.AutoTokenizer.from_pretrained(id, opts),
    T.AutoModel.from_pretrained(id, { ...opts, dtype: MODEL.dtype, session_options: { intraOpNumThreads: THREADS, interOpNumThreads: 1 } }),
  ]);
  // ONCE DOWNLOADED, LOADED BY PATH, NEVER BY NAME. Asked for a model by its Hugging Face name,
  // transformers.js 4.3.2 checks the tokenizer's files with a HEAD request to the repo's `main`
  // branch before it reads anything — whatever revision was pinned, and with local_files_only
  // set too, since that check drops the options it was handed. Offline, the same check finds
  // nothing at `main` in the cache and the tokenizer does not load at all. A folder path is not
  // a model name, so there is no URL for it to ask: the cache's copy of the pinned revision is
  // read straight off the disk, and a machine that has the weights never touches the network.
  const local = path.join(T.env.cacheDir, MODEL.id, MODEL.revision);
  const files = ['config.json', 'tokenizer.json', 'tokenizer_config.json', `onnx/model_${MODEL.dtype}.onnx`, `onnx/model_${MODEL.dtype}.onnx_data`];
  let tok, model;
  if (files.every(f => fs.existsSync(path.join(local, f)))) [tok, model] = await load(local, { local_files_only: true });
  else {
    progress(`downloading the embedding model (${MODEL.id}, ~200 MB, once) into ${T.env.cacheDir}`);
    [tok, model] = await load(MODEL.id, { revision: MODEL.revision });
  }
  const run = async (texts) => {
    const inp = await tok(texts, { padding: true, truncation: true, max_length: MODEL.maxTokens });
    const out = await model(inp);
    const rows = out.sentence_embedding.tolist();
    return rows.map(r => normalize(r));
  };
  return {
    key: `${MODEL.id}@${MODEL.revision.slice(0, 12)}:${MODEL.dtype}`,
    dim: MODEL.dim,
    embedDocs: (docs) => run(docs.map(d => MODEL.doc(d.title, d.text))),
    embedQuery: async (q) => (await run([MODEL.query + q]))[0],
  };
}
// The runtime, from its own prefix and nowhere else: not the checkout's node_modules (a worktree's
// is a symlink to another checkout's), not a global install. One place to install it, one place
// to remove it, and an answer to "is it installed" that does not depend on where you stand.
export function loadRuntime(env = process.env) {
  const pkg = path.join(semanticHome(env), 'package.json');
  if (!fs.existsSync(pkg)) return null;
  try { return createRequire(pkg)(RUNTIME.pkg); } catch { return null; }
}

const STOP = new Set('a an and are as at be by de del el en es for from i in is it la las los me mi mis my of on or the to un una what where which with y'.split(' '));
export const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export function stubEmbedder(spec) {
  let map = {};
  if (spec !== 'hash') { try { map = JSON.parse(fs.readFileSync(spec, 'utf8')); } catch (e) { throw new Error(`CLAUDE_FLEET_SEMANTIC_STUB: cannot read ${spec}: ${e.message}`); } }
  const concepts = Object.fromEntries(Object.entries(map).map(([k, v]) => [fold(k), fold(v)]));
  // A word's bucket is its sha1's: FNV's low bits put two unrelated words of a five-line fixture in
  // one bucket, and the wrong note ranked first.
  const dim = 256;
  const vec = (text) => {
    const v = new Float32Array(dim);
    for (const w of fold(text).split(/[^a-z0-9]+/)) {
      if (w.length < 2 || STOP.has(w)) continue;
      const c = concepts[w] || w;
      v[crypto.createHash('sha1').update(c).digest().readUInt32BE(0) % dim] += 1;
    }
    return normalize(v);
  };
  return { key: `stub:${spec === 'hash' ? 'hash' : sha(JSON.stringify(concepts))}`, dim, stub: true,
    embedDocs: async (docs) => docs.map(d => vec(`${d.title || ''} ${d.text}`)),
    embedQuery: async (q) => vec(q) };
}

// ── the store ─────────────────────────────────────────────────────────────
// One per corpus: <dir>/vectors.f32 (row-major float32, `dim` per row) and <dir>/vectors.json
// ({ key, dim, hashes: [row 0's text hash, row 1's, …] }). New vectors are APPENDED, so adding the
// last hour's events writes kilobytes, not the whole index; the json is rewritten atomically after
// the append, and is the authority on how many rows are real — a crash between the two leaves
// trailing bytes that the next append cuts off. A different model (or a stub) is a different key,
// and a store made by another key is started again rather than mixed: two models' vectors are not
// comparable.
export function openStore(dir, emb) {
  fs.mkdirSync(dir, { recursive: true });
  const fMeta = path.join(dir, 'vectors.json'), fVec = path.join(dir, 'vectors.f32');
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(fMeta, 'utf8')); } catch {}
  if (!meta || meta.key !== emb.key || meta.dim !== emb.dim || !Array.isArray(meta.hashes)) meta = { key: emb.key, dim: emb.dim, hashes: [] };
  let buf = new Float32Array(0);
  if (meta.hashes.length) {
    try {
      const b = fs.readFileSync(fVec);
      const rows = Math.min(meta.hashes.length, Math.floor(b.length / 4 / meta.dim));
      buf = new Float32Array(b.buffer, b.byteOffset, rows * meta.dim);
      meta.hashes.length = rows;
    } catch { meta.hashes = []; }
  }
  const row = new Map(meta.hashes.map((h, i) => [h, i]));
  const added = new Map();   // hash → vector, added since open, in order
  return {
    dir,
    size: () => row.size + added.size,
    has: (h) => row.has(h) || added.has(h),
    get(h) {
      const i = row.get(h);
      if (i !== undefined) return buf.subarray(i * meta.dim, (i + 1) * meta.dim);
      return added.get(h) || null;
    },
    add(h, v) { if (!row.has(h)) added.set(h, v); },
    // `live`, when given, is every hash something still points at. When fewer than `minLive` of the
    // rows are live (70% unless asked) — files removed, sections rewritten, events forgotten — the store is rewritten with
    // only those, so what was dropped from the corpus is dropped from the disk too.
    save({ live, minLive = 0.7 } = {}) {
      const fresh = [...added];
      const total = row.size + fresh.length;
      const liveN = live ? meta.hashes.filter(h => live.has(h)).length + fresh.filter(x => live.has(x[0])).length : total;
      if (live && total && liveN / total < minLive) {
        const keep = [];
        for (const h of meta.hashes) if (live.has(h)) keep.push([h, this.get(h)]);
        for (const x of fresh) if (live.has(x[0])) keep.push(x);
        const out = new Float32Array(keep.length * meta.dim);
        keep.forEach(([, v], i) => out.set(v, i * meta.dim));
        atomic(fVec, Buffer.from(out.buffer));
        atomic(fMeta, JSON.stringify({ key: meta.key, dim: meta.dim, hashes: keep.map(x => x[0]) }));
        return { compacted: total - keep.length };
      }
      if (!fresh.length) return { compacted: 0 };
      const want = meta.hashes.length * meta.dim * 4;
      try { if (fs.statSync(fVec).size !== want) fs.truncateSync(fVec, want); } catch { if (want) throw new Error(`index ${fVec} is missing its vectors`); }
      const out = new Float32Array(fresh.length * meta.dim);
      fresh.forEach(([, v], i) => out.set(v, i * meta.dim));
      fs.appendFileSync(fVec, Buffer.from(out.buffer));
      atomic(fMeta, JSON.stringify({ key: meta.key, dim: meta.dim, hashes: meta.hashes.concat(fresh.map(x => x[0])) }));
      return { compacted: 0 };
    },
  };
}
export function atomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
// ONE WRITER PER STORE. Two queries at once would both append and then each rewrite the json with
// only its own rows. The second waits for nothing: it searches what is already embedded and says
// how many items it left for later. A lock whose holder is dead is taken over.
export function withLock(dir, fn, onBusy) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'lock');
  const take = () => { const fd = fs.openSync(f, 'wx'); fs.writeSync(fd, String(process.pid)); fs.closeSync(fd); };
  try { take(); } catch {
    let pid = 0; try { pid = Number(fs.readFileSync(f, 'utf8')) || 0; } catch {}
    let alive = false; try { if (pid) { process.kill(pid, 0); alive = true; } } catch (e) { alive = e.code === 'EPERM'; }
    if (alive) return onBusy();
    try { fs.rmSync(f, { force: true }); take(); } catch { return onBusy(); }
  }
  const release = () => { try { fs.rmSync(f, { force: true }); } catch {} };
  try {
    const r = fn();
    if (r && typeof r.then === 'function') return r.finally(release);
    release();
    return r;
  } catch (e) { release(); throw e; }
}

// Embed every item whose hash the store does not hold yet, shortest first (a batch is padded to
// its longest text, so sorting by length is most of the speed), at most `budget` of them. Items
// are { h, title, text }. Returns { embedded, pending }.
//   A BATCH IS CAPPED BY TEXT, not by count. Measured on 160 of the longest sections of a real
// notes folder: 16 to a batch took 23.7s and peaked at 1.2 GB resident, 4 took 25.0s and peaked
// at 0.8 GB — the memory is the padded batch's, and the speed is the same. Short texts still go
// many at a time, where batching is what makes them fast.
export const BATCH_CHARS = 6000, BATCH_MAX = 32;
export async function fill(store, emb, items, { budget = Infinity, progress = () => {} } = {}) {
  const want = new Map();
  for (const it of items) if (!store.has(it.h) && !want.has(it.h)) want.set(it.h, it);
  const todo = [...want.values()].sort((a, b) => a.text.length - b.text.length);
  const n = Math.min(todo.length, budget);
  let done = 0, last = 0;
  for (let i = 0; i < n;) {
    let j = i + 1, chars = todo[i].text.length;
    while (j < n && j - i < BATCH_MAX && chars + todo[j].text.length <= BATCH_CHARS) chars += todo[j++].text.length;
    const part = todo.slice(i, j);
    i = j;
    const vecs = await emb.embedDocs(part.map(x => ({ title: x.title, text: x.text })));
    part.forEach((x, j) => store.add(x.h, vecs[j]));
    done += part.length;
    if (Date.now() - last > 5000) { last = Date.now(); progress(`embedded ${done}/${n}`); }
  }
  return { embedded: done, pending: todo.length - done };
}
// Score every item that has a vector; one row per distinct text (the newest item that carries
// it, by the caller's `t`), best first.
export function rank(store, items, qv, { top = 10, floor = -Infinity } = {}) {
  const best = new Map();
  for (const it of items) {
    const v = store.get(it.h);
    if (!v) continue;
    const prev = best.get(it.h);
    if (prev && (prev.it.t || 0) >= (it.t || 0)) continue;
    best.set(it.h, { it, score: prev ? prev.score : dot(qv, v) });
  }
  return [...best.values()].filter(x => x.score >= floor).sort((a, b) => b.score - a.score).slice(0, top);
}
export const round = (x) => Math.round(x * 1000) / 1000;

// ── markdown: a folder of notes, chunked at its headings ──────────────────
const SKIP_DIRS = new Set(['node_modules', '.git']);
// Every .md/.markdown file under `root`, as paths relative to it. Dot-directories and
// node_modules are skipped; a symlinked FILE is followed, and judged by both names (neverRead).
export function walkMarkdown(root) {
  const out = [];
  const visit = (rel) => {
    let ents; try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const d of ents) {
      const r = rel ? path.join(rel, d.name) : d.name, abs = path.join(root, r);
      if (neverRead(abs)) continue;
      if (d.isDirectory()) { if (!SKIP_DIRS.has(d.name) && !d.name.startsWith('.')) visit(r); continue; }
      if (!/\.(md|markdown)$/i.test(d.name)) continue;
      if (d.isFile()) { out.push(r); continue; }
      if (d.isSymbolicLink()) { try { if (fs.statSync(abs).isFile()) out.push(r); } catch {} }
    }
  };
  visit('');
  return out.sort();
}
// A file's sections: one per ATX heading (a `#` inside a fenced block is code, not a heading),
// each with the trail of headings above it, the line it starts on, and its text. A section longer
// than WINDOW is cut at paragraph breaks into several, all under the same heading: the model reads
// 512 tokens, and the tail of a long section would otherwise never be seen.
// `[private]` in a section — or in a heading above it — marks it, and the mark goes with every
// window cut from it.
export const WINDOW = 1500;
export function chunkMarkdown(src) {
  const lines = String(src).replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let trail = [], cur = { trail: [], line: 1, body: [] }, fence = '';
  const close = () => { if (cur.body.join('\n').trim() || cur.trail.length) sections.push(cur); };
  lines.forEach((l, i) => {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(l);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = ''; }
    const h = !fence && !f && /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (!h) { cur.body.push(l); return; }
    close();
    const lvl = h[1].length;
    trail = trail.slice(0, lvl - 1);
    while (trail.length < lvl - 1) trail.push('');
    trail[lvl - 1] = h[2];
    cur = { trail: trail.filter(Boolean), line: i + 1, body: [] };
  });
  close();
  const out = [];
  for (const s of sections) {
    const heading = s.trail.join(' › ');
    const body = s.body.join('\n').trim();
    const priv = /\[private\]/i.test(heading) || /\[private\]/i.test(body);
    for (const part of windows(body)) out.push({ heading, line: s.line, text: part, private: priv });
    if (!body && heading) out.push({ heading, line: s.line, text: '', private: priv });
  }
  return out;
}
function windows(body) {
  if (body.length <= WINDOW) return body ? [body] : [];
  const paras = body.split(/\n\s*\n/), out = [];
  let acc = '';
  for (const p of paras) {
    if (acc && acc.length + p.length + 2 > WINDOW) { out.push(acc); acc = ''; }
    if (p.length > WINDOW) { for (let i = 0; i < p.length;) { const c = cut(p.slice(i), WINDOW); out.push(c); i += c.length; } continue; }
    acc = acc ? `${acc}\n\n${p}` : p;
  }
  if (acc) out.push(acc);
  return out;
}
// The first n UTF-16 units of s, but never between the two halves of a surrogate pair. An emoji
// cut in half is a lone surrogate, which JSON.stringify writes as a bare \udXXX escape that jq
// refuses: one such row, found on the first live run, made a whole --json answer unparseable.
export const cut = (s, n) => s.slice(0, s.length > n && /[\uD800-\uDBFF]/.test(s[n - 1]) ? n - 1 : n);
export const snippetOf = (text, n = 200) => {
  const s = String(text).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${cut(s, n)}…` : s;
};

// The folder's corpus: walk it, reuse what is unchanged (same mtime and size, or same content),
// chunk what changed, drop what is gone. Returns the items and what the refresh did.
export function mdCorpusDir(root, env = process.env) {
  return path.join(cacheDir(env), 'md', sha(root).slice(0, 16));
}
export function refreshMarkdown(root, dir) {
  const fItems = path.join(dir, 'items.json');
  let prev = {};
  try { const j = JSON.parse(fs.readFileSync(fItems, 'utf8')); if (j && j.root === root) prev = j.files || {}; } catch {}
  const files = {};
  let changed = 0, reused = 0;
  for (const rel of walkMarkdown(root)) {
    const abs = path.join(root, rel);
    let st; try { st = fs.statSync(abs); } catch { continue; }
    const p = prev[rel];
    if (p && p.mtime === st.mtimeMs && p.size === st.size) { files[rel] = p; reused++; continue; }
    let src; try { src = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const fh = sha(src);
    if (p && p.sha === fh) { files[rel] = { ...p, mtime: st.mtimeMs, size: st.size }; reused++; continue; }
    const title = rel.replace(/\.(md|markdown)$/i, '');
    files[rel] = { mtime: st.mtimeMs, size: st.size, sha: fh, chunks: chunkMarkdown(src).map(c => ({
      heading: c.heading, line: c.line, private: c.private || undefined,
      h: sha(`${title}\n${c.heading}\n${c.text}`), snippet: snippetOf(c.text || c.heading),
      // The text itself is not kept: it is re-read from the file only when it must be embedded.
    })) };
    changed++;
  }
  const dropped = Object.keys(prev).filter(r => !files[r]).length;
  return { files, changed, reused, dropped, save: () => atomic(fItems, JSON.stringify({ root, files })) };
}
// The texts a refresh needs embedded, read back from the files that changed.
export function mdItems(root, files) {
  const items = [];
  for (const [rel, f] of Object.entries(files)) {
    const title = rel.replace(/\.(md|markdown)$/i, '');
    for (const c of f.chunks) items.push({ h: c.h, rel, title: `${title}${c.heading ? ` › ${c.heading}` : ''}`, heading: c.heading, line: c.line, private: !!c.private, snippet: c.snippet, t: 0 });
  }
  return items;
}
export function mdTexts(root, files, want) {
  const out = new Map();
  for (const [rel, f] of Object.entries(files)) {
    if (!f.chunks.some(c => want.has(c.h))) continue;
    let src; try { src = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { continue; }
    const title = rel.replace(/\.(md|markdown)$/i, '');
    for (const c of chunkMarkdown(src)) {
      const h = sha(`${title}\n${c.heading}\n${c.text}`);
      if (want.has(h)) out.set(h, c.text || c.heading);
    }
  }
  return out;
}

// ── installing the optional part ──────────────────────────────────────────
// npm into its own prefix, with scripts off: onnxruntime-node ships its CPU binaries in the
// package, and the only thing its install script fetches is a GPU provider this never uses.
export function install({ env = process.env, log = (s) => process.stderr.write(s + '\n') } = {}) {
  const dir = semanticHome(env);
  fs.mkdirSync(dir, { recursive: true });
  const pkg = path.join(dir, 'package.json');
  if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, JSON.stringify({ name: 'ghostfleet-semantic', private: true, description: 'the optional local embedding runtime for fleet-find and fleet-know find --semantic' }, null, 2) + '\n');
  log(`installing ${RUNTIME.pkg}@${RUNTIME.version} into ${dir}`);
  const r = spawnSync('npm', ['install', '--prefix', dir, '--no-audit', '--no-fund', '--ignore-scripts', '--omit=dev', `${RUNTIME.pkg}@${RUNTIME.version}`],
    { stdio: ['ignore', 'inherit', 'inherit'], shell: process.platform === 'win32' });
  if (r.error) return { ok: false, why: r.error.code === 'ENOENT' ? 'npm is not on PATH' : r.error.message };
  if (r.status !== 0) return { ok: false, why: `npm exited ${r.status}` };
  return { ok: true, dir };
}
