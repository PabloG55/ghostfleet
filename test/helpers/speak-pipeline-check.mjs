#!/usr/bin/env node
// test/helpers/speak-pipeline-check.mjs — a reply read aloud end to end: web/ui/voice.js (the
// phone) against lib/speech.mjs (the machine), with a stand-in for Kokoro whose speed this file
// sets, slower and faster than real time.
//
//     node test/helpers/speak-pipeline-check.mjs     one "name <US> want <US> got" row per check
//
// THE FAILURE THESE PIN, from a phone two network hops from the machine: play on a long reply read
// a sentence or two, went silent for 6 to 22 s, read the next, went silent again. The machine's
// log had the shape of it: nearly every sentence was made only once the phone asked for it, and the
// phone asked only once the sentence before had ended. Three things did that, and each has a row:
//   - the phone planned a long reply a chunk at a time and never marked the next chunk as the same
//     reply, so each chunk's plan threw away the rest of the one playing; now the whole reply is
//     planned at the tap, as one plan, and the machine makes it in order from the start;
//   - each sentence's audio was fetched after the one before it ended; now the next ones are on
//     their way while one plays;
//   - a machine slower than the reply could only fall further behind; now the first sentence waits
//     until the rest can keep up, and after that nothing waits.
// And what the plan must still do: another reply supersedes this one's advance work, its look-ahead
// included, and a stop stops — the phone at once, and the machine with it.
//
// The stand-in runs as Kokoro's worker does — a separate process on the other end of the same
// pipe, one sentence at a time — and sleeps `rtf` × the sentence's audio before writing a WAV of
// that length. The device plays each WAV for exactly its length. Nothing here needs Kokoro.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-'));
const kdir = path.join(tmp, 'k');
fs.mkdirSync(kdir);
fs.writeFileSync(path.join(kdir, 'kokoro-v1.0.onnx'), 'model');
fs.writeFileSync(path.join(kdir, 'voices-v1.0.bin'), 'voices');
const SPEED = path.join(tmp, 'speed.json');
const THREADS = path.join(tmp, 'threads');
const worker = path.join(tmp, 'worker.mjs');
fs.writeFileSync(worker, `#!/usr/bin/env node
import fs from 'node:fs'; import readline from 'node:readline';
fs.writeFileSync(${JSON.stringify(THREADS)}, String(process.env.KOKORO_THREADS || ''));
const speed = () => { try { return JSON.parse(fs.readFileSync(${JSON.stringify(SPEED)}, 'utf8')); } catch { return { rtf: 0.2, msPerChar: 2 }; } };
console.log(JSON.stringify({ ready: true }));
for await (const l of readline.createInterface({ input: process.stdin })) {
  const j = JSON.parse(l), sp = speed(), audio = Math.round(j.text.length * sp.msPerChar), t0 = Date.now();
  await new Promise((r) => setTimeout(r, audio * sp.rtf));
  const bytes = audio * 48, b = Buffer.alloc(44 + bytes);     // 24 kHz, 16-bit, mono
  b.write('RIFF', 0); b.writeUInt32LE(36 + bytes, 4); b.write('WAVE', 8); b.write('data', 36); b.writeUInt32LE(bytes, 40);
  fs.writeFileSync(j.out + '.part', b); fs.renameSync(j.out + '.part', j.out);
  console.log(JSON.stringify({ id: j.id, ok: true, ms: Date.now() - t0, audio_ms: audio }));
}
`);
fs.chmodSync(worker, 0o755);
Object.assign(process.env, {
  CLAUDE_FLEET_KOKORO_DIR: kdir,
  CLAUDE_FLEET_KOKORO_PYTHON: worker,
  CLAUDE_FLEET_KOKORO_PINS: JSON.stringify({ model: { name: 'kokoro-v1.0.onnx', size: 5 }, voices: { name: 'voices-v1.0.bin', size: 6 } }),
  CLAUDE_FLEET_SPEECH_CACHE: path.join(tmp, 'cache'),
  CLAUDE_FLEET_SPEECH_HOLD_MAX_MS: '8000',
});
delete process.env.CLAUDE_FLEET_KOKORO;
delete process.env.CLAUDE_FLEET_KOKORO_THREADS;
const speed = (rtf, msPerChar) => fs.writeFileSync(SPEED, JSON.stringify({ rtf, msPerChar }));

const S = await import(new URL('../../lib/speech.mjs', import.meta.url).href);
// Run against a speech.mjs from before these fixes, the rows say what is missing rather than the
// helper dying on the first of them.
const queued = () => (S.queuedIds ? S.queuedIds() : []);
const planned = () => (S.planNow ? S.planNow().ids.length : 'no planNow() in lib/speech.mjs');

// ── the clock, and everything that happens, in one list ──────────────────────────────────
const t0 = performance.now();
const now = () => performance.now() - t0;
let ev = [];
const order = new Map();         // sentence id -> its place in the reply being read
let watchers = [];
const note = (what, id, extra = {}) => {
  const e = { t: now(), what, n: order.has(id) ? order.get(id) : -1, id, ...extra };
  ev.push(e);
  for (const w of watchers.slice()) w(e);
};
const when = (pred, ms = 6000) => new Promise((resolve) => {
  const w = (e) => { if (pred(e)) { watchers = watchers.filter(x => x !== w); resolve(e); } };
  watchers.push(w);
  setTimeout(() => { watchers = watchers.filter(x => x !== w); resolve(null); }, ms);
});
const made = (job, m) => { if (m.ok && !m.cached) note('made', job.it.id); };

// ── the device: one element, playing each WAV for its length ───────────────────────────
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.SpeechSynthesisUtterance = function (text) { this.text = text; };
const said = [];
globalThis.speechSynthesis = {
  speaking: false, pending: false, getVoices: () => [],
  speak(u) { said.push(u.text); setTimeout(() => u.onend && u.onend(), 1); },
  cancel() {},
};
const lengthOf = new Map();      // url -> ms of audio
const idOf = new Map();          // url -> sentence id
globalThis.Audio = class {
  constructor(src = '') { this.src = src; this.timer = null; }
  play() {
    clearTimeout(this.timer);
    const ms = lengthOf.get(this.src);
    if (ms == null) return Promise.resolve();          // the silent unlock
    const id = idOf.get(this.src);
    note('play', id);
    setTimeout(() => this.onplaying && this.onplaying(), 0);
    this.timer = setTimeout(() => { note('end', id); this.onended && this.onended(); }, ms);
    return Promise.resolve();
  }
  pause() { if (this.timer) { clearTimeout(this.timer); this.timer = null; note('paused', idOf.get(this.src)); } }
};
URL.createObjectURL = () => 'blob:silent';

// ── the adapter: the phone's, with the network a 10 ms hop each way ─────────────────────
const hop = () => new Promise(r => setTimeout(r, 10));
let posts = [], stops = [], refusedAhead = 0, urls = 0;
const machine = {
  voice: async () => ({ hear: { ready: true }, speak: { ready: true } }),
  speak: async (text, voice, o = {}) => {
    await hop();
    const items = S.plan(text);
    const plan = S.prefetch(items, made, { append: o.more === true, plan: o.plan || '', total: o.total || 0 });
    for (const it of items) if (!order.has(it.id)) order.set(it.id, order.size);
    posts.push({ more: o.more === true, plan, n: items.length });
    await hop();
    return { plan, sentences: items.map(({ id, text: x }) => ({ id, text: x })) };
  },
  speakAudio: async (id, plan = '') => {
    note('get', id);
    await hop();
    let r;
    try { r = await S.audio(id, made, { plan }); }
    catch (e) { if (e && e.superseded) { refusedAhead++; note('refused', id); } throw e; }
    await hop();
    note('got', id);
    const url = `blob:sentence-${++urls}`;
    lengthOf.set(url, (fs.statSync(r.path).size - 44) / 48);
    idOf.set(url, id);
    return url;
  },
  speakStop: (plan) => { stops.push(plan); if (S.cancel) S.cancel(plan); },
};

const V = await import(new URL('../../web/ui/voice.js', import.meta.url).href);
V.voiceBackend(machine);

// A reply of `n` sentences of about `len` characters each, all different (no cache hits across
// scenarios). 16 of ~90 is three of voice.js's chunks.
let replyNo = 0;
const reply = (n, len = 90) => {
  replyNo++;
  return Array.from({ length: n }, (_, i) => {
    const head = `Reply ${replyNo} sentence ${i + 1} says`;
    return `${head} ${'something worth hearing'.repeat(8)}`.slice(0, len - 1).replace(/\s+\S*$/, '') + '.';
  }).join(' ');
};
const fresh = () => { ev = []; order.clear(); posts = []; stops = []; refusedAhead = 0; said.length = 0; };
const read = (md) => new Promise((resolve) => { V.speak(md, resolve); setTimeout(resolve, 15000); });
const of = (what, n) => ev.findIndex(e => e.what === what && e.n === n);
const at = (what, n) => { const e = ev.find(x => x.what === what && x.n === n); return e ? e.t : NaN; };
const played = () => [...new Set(ev.filter(e => e.what === 'play').map(e => e.n))];
const gaps = (count) => Array.from({ length: count - 1 }, (_, k) => at('play', k + 1) - at('end', k));

// ── 1. faster than real time: the whole reply is planned and made ahead from the first tap ──
fresh();
speed(0.25, 2);
const LONG = reply(16);
let snapshot = null;
const firstPlay = when(e => e.what === 'play' && e.n === 0).then(() => {
  snapshot = { planned: planned(), queued: queued().length, made: ev.filter(e => e.what === 'made').length };
});
await read(LONG);
await firstPlay;
const total = order.size;
is('a long reply is three chunks, sixteen sentences', [3, 16], [posts.length, total]);
is('...planned as ONE plan: the first chunk starts it, each next is appended to it by its id',
   true, posts[0].more === false && posts.slice(1).every(p => p.more && p.plan === posts[0].plan));
is('...all of it, before the first sentence plays', total, snapshot && snapshot.planned);
is('...and all of it made or queued by then, none left for the phone to ask for', total,
   snapshot && snapshot.queued + snapshot.made + 1 >= total ? total : `${snapshot && snapshot.made} made + ${snapshot && snapshot.queued} queued`);
is('...every sentence played, in order', Array.from({ length: total }, (_, i) => i), played());
const late = Array.from({ length: total - 1 }, (_, k) => k + 1).filter(k => !(of('get', k) >= 0 && of('get', k) < of('end', k - 1)));
is('the phone asks for sentence k+1 before sentence k ends', [], late);
const madeLate = Array.from({ length: total }, (_, k) => k).filter(k => k >= 3 && of('made', k) > of('get', k));
is('...and each sentence was made before it was asked for (the first three are asked at once)', [], madeLate);
const fastGaps = gaps(total);
is('...so no sentence waits on another: the longest silence between two is under 40 ms', true, Math.max(...fastGaps) < 40);
// a hold re-checks every 150 ms, so anything under that is no hold at all
is('a machine that keeps up starts at once: no hold on the first sentence', true, at('got', 0) - at('made', 0) < 140);
is('the worker is given its thread count', S.workerThreads ? String(S.workerThreads()) : 'no workerThreads() in lib/speech.mjs', fs.readFileSync(THREADS, 'utf8'));

// ── 2. slower than real time: one wait before the first word, then no silence at all ──────
fresh();
speed(1.6, 2);
const SLOW = reply(7, 90);
await read(SLOW);
const n2 = order.size;
const slowGaps = gaps(n2);
is('slower than real time: every sentence played, in order', Array.from({ length: n2 }, (_, i) => i), played());
is('...the first sentence is held until the rest can keep up', true, at('got', 0) - at('made', 0) > 200);
is('...and after it, no sentence waits for synthesis: the longest silence is under 40 ms',
   true, Math.max(...slowGaps) < 40 ? true : `gaps ${slowGaps.map(Math.round).join(',')} ms`);

// ── 3. another reply supersedes this one's advance work, what it fetched ahead included ───
// A machine behind the reply, with the hold that would cover it switched off, so the first reply's
// look-ahead is still being made when the second is tapped.
fresh();
speed(1.6, 3);
process.env.CLAUDE_FLEET_SPEECH_HOLD_MAX_MS = '1';
const A = reply(10);
read(A);                                  // a read that is superseded never calls back
const aIds = () => [...order.entries()].filter(([, n]) => n < 10).map(([id]) => id);
await when(e => e.what === 'play' && e.n === 0);
const pendingAhead = ev.filter(e => e.what === 'get' && e.n >= 1 && of('got', e.n) < 0).length;
const switchAt = ev.length;
const B = reply(2, 60);
const bDone = read(B);
await hop(); await hop(); await hop();
const afterSwitch = () => ev.slice(switchAt);
const queuedA = queued().filter(id => aIds().includes(id)).length;
await bDone;
process.env.CLAUDE_FLEET_SPEECH_HOLD_MAX_MS = '8000';
const aMadeAfter = afterSwitch().filter(e => e.what === 'made' && e.n < 10).length;
is('a second reply, tapped while the first plays its first sentence, finds the next two of the first asked for and not yet made', 2, pendingAhead);
is('...and they are let go, not made: at most the one being made finishes', true, aMadeAfter <= 1 ? true : `${aMadeAfter} made`);
is('...answered as superseded', true, refusedAhead >= 1);
is('...nothing of the first reply is left queued', 0, queuedA);
is('...the first reply plays nothing more', [], afterSwitch().filter(e => e.what === 'play' && e.n < 10).map(e => e.n));
is('...and the second is read to its end', [10, 11], afterSwitch().filter(e => e.what === 'play').map(e => e.n));
is('...in the machine\'s voice, not the device\'s', [], said.filter(x => x.trim()));

// ── 4. stop stops: the phone at once, and the machine with it ───────────────────────────
fresh();
speed(0.9, 3);
const C = reply(10);
read(C);                                  // a read that is stopped never calls back
await when(e => e.what === 'play' && e.n === 1);
const stopAt = ev.length;
const tStop = now();
V.stopSpeaking();
await new Promise(r => setTimeout(r, 400));
const afterStop = ev.slice(stopAt);
is('stop silences the sentence playing at once', true, afterStop.some(e => e.what === 'paused' && e.n === 1 && e.t - tStop < 20));
is('...plays nothing after it', [], afterStop.filter(e => e.what === 'play').map(e => e.n));
is('...asks for nothing after it', [], afterStop.filter(e => e.what === 'get').map(e => e.n));
is('...tells the machine, naming the reply\'s plan', [posts[0].plan], stops);
is('...which has nothing of it left queued', 0, queued().length);
is('...and makes at most the one it was in the middle of', true, afterStop.filter(e => e.what === 'made').length <= 1);
is('...and the device\'s voice does not take over', [], said.filter(x => x.trim()));

// ── 5. a phone still on the client from before ─────────────────────────────────────────
// It plans a chunk at a time and does not say the reply's length, so each chunk is a plan of its
// own. Holding each one's first sentence would be a wait in the middle of the reply: it is not held.
fresh();
speed(1.6, 2);
const before = S.plan(reply(4, 90));
S.prefetch(before, made);                              // no total: the old client's request
for (const it of before) order.set(it.id, order.size);
// asked the moment the first sentence is made, while the rest are still to make
const wouldWait = when(e => e.what === 'made' && e.n === 0).then(() => S.behindMs ? S.behindMs({ items: before, chars: 0, total: 0 }) > 0 : 'no behindMs() in lib/speech.mjs');
await S.audio(before[0].id, made);
is('a plan that did not say its length is not held, on a machine slower than the reply', true,
   now() - at('made', 0) < 140 ? true : `answered ${Math.round(now() - at('made', 0))} ms after it was made`);
is('...the machine was slow enough that a held plan would have waited', true, await wouldWait);
if (S.cancel && S.planNow) S.cancel(S.planNow().id);

fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(rows.join('\n') + '\n');
process.exit(0);
