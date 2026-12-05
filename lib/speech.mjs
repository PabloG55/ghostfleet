// lib/speech.mjs — the phone's voice, synthesised on this machine with Kokoro.
//
// The phone used to read replies with the browser's speechSynthesis, which on iOS means
// the device's own voices: passable English, and Spanish that a Spanish speaker notices.
// Kokoro is an 82M-parameter TTS model run by onnxruntime, so this machine can do far
// better in both languages and the audio never leaves it.
//
// OPTIONAL, AND FOUND RATHER THAN CONFIGURED. Nothing here is a dependency: a machine
// without Kokoro answers 503 from /api/speak and the phone falls back to speechSynthesis,
// which is exactly what it did before this file existed. `fleet-jarvis voice --kokoro
// --install` sets it up (lib/kokoro-setup.mjs); docs/mobile.md has the same by hand.
//
//   where                  $CLAUDE_FLEET_KOKORO_DIR, else ~/.local/share/kokoro
//   what it must hold      kokoro-v1.0.onnx, voices-v1.0.bin, venv/bin/python
//   switched off           CLAUDE_FLEET_KOKORO=off
//
// THE UNIT IS THE SENTENCE, for two reasons that are the same reason. Language is chosen
// per sentence, because the owner writes in English and Spanish inside one message and a
// single voice for the whole reply reads half of it in the wrong accent. And latency is
// per sentence: the phone plays the first one while the rest are still being made, so the
// wait before speech starts is one sentence's synthesis, not the whole reply's.
//
// Node builtins only: this is on the import path of the daemon.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WORKER = path.join(HERE, 'kokoro-worker.py');

export const kokoroDir = () => process.env.CLAUDE_FLEET_KOKORO_DIR || path.join(os.homedir(), '.local', 'share', 'kokoro');
const cacheDir = () => process.env.CLAUDE_FLEET_SPEECH_CACHE || path.join(os.homedir(), '.cache', 'ghostfleet', 'speech');
export const files = (d = kokoroDir()) => ({
  model: path.join(d, 'kokoro-v1.0.onnx'),
  voices: path.join(d, 'voices-v1.0.bin'),
  // The venv's own interpreter, never the system one: onnxruntime ships wheels for a
  // narrower range of Pythons than a current macOS has, which is why the setup pins 3.12.
  python: process.env.CLAUDE_FLEET_KOKORO_PYTHON || path.join(d, 'venv', 'bin', 'python'),
});
// One voice per language, from Kokoro's own set. `lang` is the espeak code Kokoro
// phonemises with — the half that makes "Listo" sound like a word and not an acronym.
export const VOICES = {
  en: { voice: process.env.CLAUDE_FLEET_KOKORO_VOICE_EN || 'af_heart', lang: 'en-us' },
  es: { voice: process.env.CLAUDE_FLEET_KOKORO_VOICE_ES || 'ef_dora', lang: 'es' },
};
const SPEED = 1.05;

// ── can it speak ────────────────────────────────────────────────────────────
// THE MODEL FILES ARE PINNED BY SIZE AND SHA-256, from the kokoro-onnx `model-files-v1.0`
// release. The release publishes no digest of its own, so these are the bytes measured on a
// working install and then re-measured on a fresh download of the same URLs. The installer
// checks both; status() checks the size only, because it runs on the phone's poll and a
// 310 MB hash there is a second of the daemon's event loop. A size is still the check that
// matters for the failure that happens — a download cut short under the final name.
//   CLAUDE_FLEET_KOKORO_PINS replaces the table with JSON of the same shape. It exists for
// the suite, which installs from small local files and must not fetch 350 MB to do it.
export const RELEASE = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0';
export function pins() {
  if (process.env.CLAUDE_FLEET_KOKORO_PINS) { try { return JSON.parse(process.env.CLAUDE_FLEET_KOKORO_PINS); } catch {} }
  return {
    model:  { name: 'kokoro-v1.0.onnx', url: `${RELEASE}/kokoro-v1.0.onnx`, size: 325532387,
              sha256: '7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5' },
    voices: { name: 'voices-v1.0.bin', url: `${RELEASE}/voices-v1.0.bin`, size: 28214398,
              sha256: 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d' },
  };
}
// ESPEAK-NG CANNOT FIND ITS DATA PAST 151 BYTES OF PATH. Kokoro phonemises through the
// libespeak-ng that espeakng_loader bundles inside the venv, and that library keeps its data
// directory in a fixed buffer: measured on one fresh install cloned to paths of every length,
// a data path of 151 bytes speaks and 152 does not — the load falls back to the path the
// library was BUILT at (a CI runner's home), and every sentence fails with "phontab: No such
// file". Nothing about it looks like a length problem. The default dir is far inside the
// limit; a long $HOME or CLAUDE_FLEET_KOKORO_DIR is not, so it is checked before 350 MB are
// fetched into a place that cannot use them (lib/kokoro-setup.mjs), here on every status,
// and by the setup's probe against the venv's real path.
export const ESPEAK_PATH_MAX = 151;
export const ESPEAK_TAIL = path.join('venv', 'lib', 'python3.12', 'site-packages', 'espeakng_loader', 'espeak-ng-data');
export const espeakPathFits = (dir) => path.join(path.resolve(dir), ESPEAK_TAIL).length <= ESPEAK_PATH_MAX;
// The one command that fixes every state below, and what it costs. `why` is short because
// the phone shows it in a toast; `how` is the whole instruction.
export const KOKORO_FIX = 'fleet-jarvis voice --kokoro --install';
export const KOKORO_HOWTO = `${KOKORO_FIX}   (Kokoro, ~350 MB, optional: speech is made on this machine and never leaves it; without it the phone reads with its own voice)`;

// A worker that died at startup is remembered for a minute, so a broken venv costs one
// failed spawn per minute rather than one per sentence — and the reason is what the 503
// says, so the phone's fallback is explained rather than silent.
//   THREE STATES, not two, because they need different words: `missing` is a choice nobody
// has made yet, `broken` is something that was set up and no longer works — a truncated
// model, a venv whose Python was upgraded away — and the fix for both is the same command.
let broken = { at: 0, why: '' };
// `fix` is the command alone, for the phone's "voice is not set up" sheet to show as a line to
// copy; every state whose way out is the install carries it.
export function status() {
  const s = statusNow();
  return s.how === KOKORO_HOWTO ? { ...s, fix: KOKORO_FIX } : s;
}
function statusNow() {
  if (/^(off|0|no|false)$/i.test(process.env.CLAUDE_FLEET_KOKORO || '')) return { ready: false, state: 'off', why: 'Kokoro is switched off (CLAUDE_FLEET_KOKORO=off)', how: 'unset CLAUDE_FLEET_KOKORO' };
  const d = kokoroDir(), f = files(d), P = pins();
  const size = (k) => { try { const st = fs.statSync(f[k]); return st.isFile() ? st.size : -1; } catch { return -1; } };
  const have = { model: size('model'), voices: size('voices'), python: size('python') };
  const absent = Object.keys(have).filter(k => have[k] < 0);
  if (absent.length === 3) return { ready: false, state: 'missing', why: `Kokoro is not installed (looked in ${d}) — run: ${KOKORO_FIX}`, how: KOKORO_HOWTO };
  if (absent.length) return { ready: false, state: 'broken', why: `Kokoro in ${d} is incomplete (missing ${absent.map(k => path.relative(d, f[k])).join(', ')}) — run: ${KOKORO_FIX}`, how: KOKORO_HOWTO };
  const short = ['model', 'voices'].filter(k => P[k] && P[k].size && have[k] !== P[k].size);
  if (short.length) return { ready: false, state: 'broken', why: `Kokoro in ${d} has a damaged ${short.map(k => path.basename(f[k])).join(' and ')} (wrong size) — run: ${KOKORO_FIX}`, how: KOKORO_HOWTO };
  if (!espeakPathFits(d)) return { ready: false, state: 'broken', why: `Kokoro in ${d} cannot speak: the path is too long for espeak-ng (over ${ESPEAK_PATH_MAX} characters to its data) — set CLAUDE_FLEET_KOKORO_DIR to a shorter directory`, how: KOKORO_HOWTO };
  if (broken.why && Date.now() - broken.at < 60000) return { ready: false, state: 'broken', why: `${broken.why} — run: ${KOKORO_FIX}`, how: KOKORO_HOWTO };
  return { ready: true, state: 'installed', dir: d };
}

// ── what is said, and in which language ─────────────────────────────────────
// Split on sentence ends and on line breaks. A line break is a sentence end in a chat
// reply — a list item has no full stop, and reading two of them as one run-on sentence is
// how a bulleted reply comes out as a single breathless clause.
const ABBREV = /(?:\b(?:e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr|Sr|Sra|approx|p\.ej)\.)$/i;
export function sentences(text) {
  const out = [];
  for (const line of String(text || '').split(/\n+/)) {
    let buf = '';
    for (const piece of line.split(/(?<=[.!?…])\s+/)) {
      buf = buf ? `${buf} ${piece}` : piece;
      if (!ABBREV.test(buf)) { out.push(buf); buf = ''; }
    }
    if (buf) out.push(buf);
  }
  // A long sentence is split at a comma or semicolon near the middle: one 600-character
  // sentence is several seconds of synthesis before anything plays.
  const res = [];
  for (let s of out.map(x => x.trim()).filter(x => /[\p{L}\p{N}]/u.test(x))) {
    while (s.length > 260) {
      const cut = Math.max(s.lastIndexOf(', ', 220), s.lastIndexOf('; ', 220));
      if (cut < 80) break;
      res.push(s.slice(0, cut + 1)); s = s.slice(cut + 2);
    }
    res.push(s);
  }
  return res;
}
// Function words, not content words: they are what every sentence has, and the two lists
// barely overlap. The ones both languages share — "no", "a", "me", "he", "son" — are on
// neither list, because a word that votes for both decides nothing.
const ES = new Set(('el la los las de del que y en un una unos unas por para con es está están esta este '
  + 'esto eso ese estos estas son ser fue era hay pero como más muy ya también porque cuando donde lo le les '
  + 'su sus mi mis tu tus nos se sí si al sin sobre entre hasta desde todo todos nada algo bien gracias hola '
  + 'listo hecho ahora hoy mañana ayer tengo tienes tiene puedo puedes quiero voy vamos hacer hace dice así '
  + 'aquí cosa cosas otra otro mismo cada después antes siempre nunca qué cómo dónde cuál quién estoy estás').split(' '));
const EN = new Set(('the and to of you your is are was were be been it its on for with have has had this '
  + 'that these those what which who will would can could should do does did not but or if then than there '
  + 'their they we our i my an in at by from as so just all some any about into out up done here now today '
  + 'tomorrow yes okay please thanks need want get got make made run build test tests file branch merged '
  + 'it\'s i\'m don\'t that\'s there\'s').split(' '));
export function langOf(text, prev = 'en') {
  const t = String(text || '').toLowerCase();
  let es = 0, en = 0;
  // Written Spanish carries its own marks; English has none of these.
  es += 2 * (t.match(/[ñ¿¡]/g) || []).length + (t.match(/[áéíóú]/g) || []).length;
  for (const w of t.match(/[\p{L}']+/gu) || []) { if (ES.has(w)) es++; else if (EN.has(w)) en++; }
  // A tie — "OK.", "acme-api", "#42 merged" with one word each way — keeps the language
  // the reply was already in, so a fragment does not switch voices mid-paragraph.
  return es > en ? 'es' : en > es ? 'en' : prev;
}
// The cache key is everything that changes the audio: the text, the voice, the speed. A
// changed voice must not replay last week's file.
export function idFor(text, v) { return crypto.createHash('sha256').update(`${v.voice}\x1f${v.lang}\x1f${SPEED}\x1f${text}`).digest('hex').slice(0, 32); }
export function plan(text) {
  let prev = langOf(text);
  return sentences(text).map(s => {
    const lang = prev = langOf(s, prev);
    const v = VOICES[lang];
    return { id: idFor(s, v), text: s, lang, voice: v.voice, code: v.lang };
  });
}

// ── the worker, the queue and the cache ─────────────────────────────────────
// Ids the phone has been told about, so GET /api/speak/<id> can make a file it has not
// made yet. Bounded: a long-running daemon must not hold every sentence ever spoken.
const known = new Map();
function remember(it) { known.delete(it.id); known.set(it.id, it); if (known.size > 600) known.delete(known.keys().next().value); }
const wavPath = (id) => path.join(cacheDir(), `${id}.wav`);
export const validId = (id) => /^[0-9a-f]{32}$/.test(String(id || ''));
export function cached(id) { try { return fs.statSync(wavPath(id)).isFile() ? wavPath(id) : ''; } catch { return ''; } }

// THE WORKER'S THREADS, set rather than left to onnxruntime (kokoro-worker.py says why): half
// the cores, between 2 and 8. Measured with the same eight sentences on an 18-core machine
// at a load average of 11 to 17: 8 threads made speech as fast as onnxruntime's own 18
// spinning ones when nothing held it back (0.14 s per second of audio), and twice as fast
// under the scheduling a launchd daemon's children get (0.39 against 0.72) — where 2
// threads were slower again (0.59). CLAUDE_FLEET_KOKORO_THREADS overrides it.
export function workerThreads() {
  const n = Math.floor(Number(process.env.CLAUDE_FLEET_KOKORO_THREADS));
  if (n > 0) return n;
  const cores = (os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 4;
  return Math.max(2, Math.min(8, Math.floor(cores / 2)));
}

let W = null;            // { proc, ready: Promise, cur: job|null, buf }
let idleTimer = null;
const queue = [];        // jobs waiting: { it, prio, waiters: [{resolve, reject}] }
const running = new Map();   // id -> job, the queued and the one in flight
const IDLE_MS = 10 * 60 * 1000;
let writes = 0;

function startWorker() {
  const f = files();
  const proc = spawn(f.python, [WORKER, f.model, f.voices], { stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, KOKORO_THREADS: String(workerThreads()) } });
  const w = { proc, cur: null, buf: '', err: '' };
  w.ready = new Promise((resolve, reject) => { w.onReady = resolve; w.onFail = reject; });
  proc.stdout.on('data', (d) => {
    w.buf += d;
    let i;
    while ((i = w.buf.indexOf('\n')) >= 0) {
      const line = w.buf.slice(0, i); w.buf = w.buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.ready) { w.isReady = true; w.onReady(); continue; }
      const job = w.cur; w.cur = null;
      if (job && m.id === job.it.id) finish(job, m);
      pump();
    }
  });
  proc.stderr.on('data', (d) => { w.err = (w.err + d).slice(-2000); });
  const died = (why) => {
    if (W === w) W = null;
    // Before ready, the venv or the model is what is wrong: remember it and say it.
    w.onFail(new Error(why));
    if (w.cur) { const job = w.cur; w.cur = null; finish(job, { ok: false, error: why }); }
    pump();
  };
  proc.on('error', (e) => died(`Kokoro would not start: ${e.message}`));
  proc.on('exit', (code, sig) => died(`Kokoro exited (${sig || code}): ${(w.err.trim().split('\n').pop() || 'no output').slice(0, 200)}`));
  w.ready.catch((e) => { broken = { at: Date.now(), why: e.message }; });
  return w;
}
function finish(job, m) {
  running.delete(job.it.id);
  if (m.ok) {
    if (!m.cached) measure(job.it, m);
    if (++writes % 50 === 0) prune();
    for (const x of job.waiters) x.resolve({ path: wavPath(job.it.id), ms: m.ms, cached: false });
  } else {
    for (const x of job.waiters) x.reject(new Error(m.error || 'synthesis failed'));
  }
  job.done = true;
  if (job.log) job.log(job, m);
}
function pump() {
  clearTimeout(idleTimer);
  if (!queue.length) {
    if (W && !W.cur) idleTimer = setTimeout(() => { try { W && W.proc.stdin.end(); } catch {} }, IDLE_MS);
    return;
  }
  if (!W) {
    const w = W = startWorker();
    // Started and failed before saying ready: everything queued fails with the reason.
    w.ready.then(() => pump(), () => { for (const job of queue.splice(0)) finish(job, { ok: false, error: broken.why || 'Kokoro would not start' }); });
    return;
  }
  if (!W.isReady || W.cur) return;
  // The highest priority first, then oldest: a sentence the phone is WAITING on goes ahead
  // of ones fetched in advance.
  queue.sort((a, b) => b.prio - a.prio || a.seq - b.seq);
  const job = queue.shift();
  if (cached(job.it.id)) { finish(job, { ok: true, ms: 0, cached: true }); return pump(); }
  W.cur = job; job.started = Date.now();
  try { fs.mkdirSync(cacheDir(), { recursive: true }); } catch {}
  W.proc.stdin.write(JSON.stringify({ id: job.it.id, text: job.it.text, voice: job.it.voice, lang: job.it.code, speed: SPEED, out: wavPath(job.it.id) }) + '\n');
}
let seq = 0;
function enqueue(it, prio, log) {
  let job = running.get(it.id);
  if (job) { job.prio = Math.max(job.prio, prio); return job; }
  job = { it, prio, seq: ++seq, waiters: [], log };
  running.set(it.id, job); queue.push(job);
  pump();
  return job;
}

// HOW FAST THIS MACHINE MAKES SPEECH, NOW: seconds of synthesis per second of audio (`rtf`), and
// characters per second of audio (`cps`), each a moving average over the sentences it made. The
// same model ran at 0.14 and at 0.9 on one machine in one hour, as the load beside it came and
// went, so this is measured rather than configured. The first sentence of a reply decides from
// it whether playback can start at once (startWhenAhead, below), and it takes the SLOWER of the
// average and the last sentence: a machine that just got busy is believed at once, where an
// average alone would have taken three sentences to notice — and been heard as a gap in each.
const pace = { avg: 0, last: 0, cps: 0 };
function measure(it, m) {
  if (!(m.audio_ms > 0) || !(m.ms >= 0)) return;
  const rtf = m.ms / m.audio_ms, cps = it.text.length * 1000 / m.audio_ms;
  pace.avg = pace.avg ? pace.avg * 0.6 + rtf * 0.4 : rtf;
  pace.last = rtf;
  pace.cps = pace.cps ? pace.cps * 0.8 + cps * 0.2 : cps;
}
export const paceNow = () => ({ rtf: Math.max(pace.avg, pace.last), cps: pace.cps });

// THE PLAN: the sentences of the reply being read, in order, under one id. The phone plans a long
// reply chunk by chunk, and it plans ALL of them at the first tap: the first request starts a
// plan, and each next chunk is `append`ed to it, naming its id. So the worker makes the whole
// reply in order from the start, rather than one chunk ahead of what is playing.
//   It used to be one chunk ahead, and it was less than that: the phone never marked the next
// chunk `append`, so every chunk's plan superseded the one playing, and each sentence of it
// after the first was made only when the phone asked for it — seen from the phone as a pause
// of 6 to 22 s before nearly every sentence, the reply arriving in instalments.
let cur = { id: '', items: [], chars: 0, total: 0, held: false };
const newPlan = () => crypto.randomBytes(6).toString('hex');
// A NEW PLAN SUPERSEDES WHAT THE LAST ONE MADE IN ADVANCE. Tap play on one message, then on
// another, and the first one's remaining sentences are no longer wanted; leaving them queued would
// make the second wait behind audio nobody will hear. That includes what the phone asked for
// AHEAD, as part of the old plan (it fetches the next sentences while one plays): those requests
// are answered `superseded`, and a sentence nobody else waits on goes. A request that named no
// plan keeps its place, as every request did before plans had ids.
function supersede(want) {
  for (let i = queue.length - 1; i >= 0; i--) {
    const j = queue[i];
    const stale = j.waiters.filter(w => w.plan && w.plan !== cur.id);
    if (stale.length) {
      j.waiters = j.waiters.filter(w => !stale.includes(w));
      for (const w of stale) w.reject(Object.assign(new Error('superseded by another reply'), { superseded: true }));
    }
    if (!j.waiters.length && !want.has(j.it.id)) { queue.splice(i, 1); running.delete(j.it.id); }
  }
}
//   `plan` is the id the first chunk's answer carried. A continuation that names a plan which is no
// longer the current one — the reply was stopped, or another was tapped, while this chunk's request
// was on its way — is remembered (so its sentences can still be fetched) and not made ahead: it
// would otherwise queue a stopped reply behind the one now playing. `total` is the length of the
// whole reply in characters, so the first sentence can wait for chunks not planned yet.
export function prefetch(items, log, { append = false, plan = '', total = 0 } = {}) {
  if (append && plan && plan !== cur.id) { for (const it of items) remember(it); return ''; }
  if (!append) {
    cur.release && cur.release();
    cur = { id: newPlan(), items: [], chars: 0, total: Math.max(0, Number(total) || 0), held: false };
    supersede(new Set(items.map(i => i.id)));
  }
  for (const it of items) { cur.items.push(it); cur.chars += it.text.length + 1; }
  for (const it of items) { remember(it); if (!cached(it.id)) enqueue(it, 0, log); }
  return cur.id;
}
// STOP MEANS THE MACHINE STOPS TOO. With the whole reply planned at the first tap, a stop that
// only silenced the phone would leave minutes of synthesis running for nobody, on a machine whose
// other work it slows. Only the plan named is cancelled, so a stop that arrives after the next
// reply's plan (two requests can cross on the way) does not cancel that one.
export function cancel(plan) {
  if (!plan || plan !== cur.id) return false;
  cur.release && cur.release();
  cur = { id: '', items: [], chars: 0, total: 0, held: false };
  supersede(new Set());
  return true;
}
// What is waiting to be made, in order — for the suite, which has no other way to see that a
// plan superseded the last one or did not.
export const queuedIds = () => queue.map(j => j.it.id);
// The plan being read, for the suite: its id and its sentences' ids.
export const planNow = () => ({ id: cur.id, ids: cur.items.map(i => i.id) });

// START ONLY WHEN THE REST CAN KEEP UP. The first sentence of a plan is answered once playback
// that started now would never reach a sentence still being made: for every later sentence, the
// synthesis still to do up to it (at the measured rate, with a margin) must fit in the audio that
// plays before it. Checked again every HOLD_TICK_MS as the worker goes, so the wait is as short as
// the machine allows, and capped at HOLD_MAX_MS.
//   This is the least-bad answer when the machine is slower than the reply: the same seconds of
// waiting, once, before the first word — instead of a silence between sentences, which is what
// the owner heard as the reply stopping. And it matters on a fast machine too, for the reply that
// opens with a short sentence ("Done.") and goes on with a long one: half a second of audio
// cannot cover the long one's synthesis at any rate this hardware has.
//   Only a plan that said how long the whole reply is (`total`) is held. A client from before
// plans one chunk at a time without saying so, and every chunk is a new plan to it: holding each
// one's first sentence would put a wait in the middle of the reply, which is the thing this is for.
const HOLD_MAX_MS = () => Number(process.env.CLAUDE_FLEET_SPEECH_HOLD_MAX_MS) || 20000;
const HOLD_TICK_MS = 150;
const MARGIN = 1.15;
const CPS = 16;      // characters per second of audio, until one sentence has been measured
//   Pure but for its defaults, so the suite can ask it about a machine of any speed: `P` the plan
// ({ items, chars, total }), `made(id)` whether a sentence is already on disk, `doing` the one
// being made ({ id, started }), `now` the clock.
export function behindMs(P = cur, { rtf, cps } = paceNow(), now = Date.now(), made = (id) => !!cached(id),
                         doing = W && W.cur && W.cur.started ? { id: W.cur.it.id, started: W.cur.started } : null) {
  if (!rtf || !P.items.length) return 0;
  const r = rtf * MARGIN;
  const audioMs = (n) => n * 1000 / (cps || CPS);
  let todo = 0, played = audioMs(P.items[0].text.length), worst = -Infinity;
  const step = (chars, id) => {
    const a = audioMs(chars);
    if (!id || !made(id)) todo += doing && id === doing.id ? Math.max(0, r * a - (now - doing.started)) : r * a;
    worst = Math.max(worst, todo - played);
    played += a;
  };
  for (const it of P.items.slice(1)) step(it.text.length, it.id);
  // Chunks still on their way, as sentences of a typical length.
  for (let rest = P.total - P.chars; rest > 0; rest -= 120) step(Math.min(rest, 120), '');
  return worst;
}
function startWhenAhead(id) {
  const P = cur;
  if (P.held || !P.total || !P.items.length || P.items[0].id !== id) return Promise.resolve();
  P.held = true;
  const t0 = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (cur !== P || Date.now() - t0 >= HOLD_MAX_MS() || behindMs(P) <= 0) { P.release = null; return resolve(); }
      P.timer = setTimeout(check, HOLD_TICK_MS);
    };
    P.release = () => { clearTimeout(P.timer); P.release = null; resolve(); };
    check();
  });
}

// The audio for one sentence: the cached file, or made now at the front of the queue. `plan` is
// the plan the client asks for it as part of, when it says (see supersede).
export function audio(id, log, { plan = '' } = {}) {
  const hit = cached(id);
  if (hit) {
    const it = known.get(id);
    if (log && it) log({ it }, { ok: true, ms: 0, cached: true });
    return startWhenAhead(id).then(() => ({ path: hit, ms: 0, cached: true }));
  }
  const it = known.get(id);
  if (!it) return null;
  if (!status().ready) return Promise.reject(new Error(status().why));
  return new Promise((resolve, reject) => {
    const job = enqueue(it, 1, log);
    job.prio = 1;
    job.waiters.push({ resolve, reject, plan: String(plan || '') });
    pump();
  }).then((r) => startWhenAhead(id).then(() => r));
}
// A WHOLE REPLY MADE FOR A FILE, not for the phone's player: a connected app's spoken answer
// (lib/connect-audio.mjs) is one clip, so every sentence is wanted and none is wanted first.
// Through the same worker and queue as the phone's, so two callers never start two Kokoros; and
// with no plan, so it neither replaces the reply the phone is reading nor is superseded by the
// next one (supersede() leaves a waiter that named no plan alone). Behind anything the phone is
// waiting on, which is priority 1. Resolves the WAV paths in order, or rejects with the first
// sentence that failed.
export function synth(items, log) {
  if (!status().ready) return Promise.reject(new Error(status().why));
  return Promise.all(items.map((it) => {
    remember(it);
    const hit = cached(it.id);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const job = enqueue(it, 0, log);
      job.waiters.push({ resolve: (r) => resolve(r.path), reject, plan: '' });
      pump();
    });
  }));
}
// The cache is bounded by count, oldest first: a sentence replayed this week is worth
// keeping, one from a month ago is not, and the files are small enough that the count is
// the only limit that matters.
function prune(keep = Number(process.env.CLAUDE_FLEET_SPEECH_KEEP) || 500) {
  try {
    const d = cacheDir();
    const fs_ = fs.readdirSync(d).filter(f => f.endsWith('.wav')).map(f => ({ f, t: fs.statSync(path.join(d, f)).mtimeMs }));
    if (fs_.length <= keep) return;
    fs_.sort((a, b) => b.t - a.t);
    for (const x of fs_.slice(keep)) fs.rmSync(path.join(d, x.f), { force: true });
  } catch {}
}
