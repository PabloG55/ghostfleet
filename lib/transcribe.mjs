// lib/transcribe.mjs — speech to words on this machine, the one way every path that hears does
// it: a Telegram voice note (bin/fleet-telegram.mjs, when no transcribe-cmd is set), the phone
// and the desk (lib/jarvis.mjs), and `fleet-transcribe <file>` for anything else — a
// transcribe-cmd included. Nothing here sends audio or words anywhere; whisper.cpp runs here.
//
// WHY IT IS ONE PLACE. A three-minute voice note came back right up to a point, then as one
// short phrase repeated thirteen times, and then nothing: everything said after it was gone,
// and nothing said so. Both paths built their own whisper-cli argv with the same defaults, so
// a fix in one would have left the other looping.
//
// WHAT WAS MEASURED, on five synthetic notes (2:21 to 3:30, Spanish with English sentences,
// pauses of 2 to 45 s) under three noise floors — fifteen runs, 186 spoken sentences:
//   - `-nt` is not "print no timestamps". It DECODES without timestamp tokens, so whisper.cpp
//     moves a whole 30 s window per decode and whatever a window's decode left out is gone.
//     That command kept 156 of 186 sentences, and one run ended in "no" x13 with its last
//     30 s lost — the shape above.
//   - Decoding with timestamps but nothing else looped worse: "gracias" x34 over a 40 s
//     silence, a whole sentence x41.
//   - Silero VAD (whisper.cpp's --vad) stopped every loop: 0 in 45 runs.
//   - `-l auto` decides the language ONCE, from the first 30 s. English said later in a note
//     that began in Spanish was dropped or translated — seven of sixteen sentences in one.
//     Cutting the audio at pauses into chunks of at most 28 s, each its own file with its own
//     detection, kept 178 of 186 with VAD and 173 without it, with no loop either way. What it
//     still loses is an English sentence inside a chunk that is otherwise Spanish.
//   - One chunk per utterance kept all 186, at 2.3x the time on a Mac and 3.5x on a CPU: a
//     3.5-minute note took 174 s, near fleet-telegram's three-minute limit. Not used.
//   - `-mc 0` changed nothing once the audio was chunked, and it also drops an initial
//     --prompt (the phone's vocabulary). `-et`/`-lpt` stopped no loop. Neither is used.
// Time for a four-minute note: 3.7-4.1 s before and 3.9-4.0 s after on an M-series Mac; on its CPU
// alone, 81 s before and 82 s after at the same 4 threads. All chunks go to ONE whisper-cli, so the
// model loads once; it is the encoder's 30 s window per chunk that costs, not the chunking.
//
// AND A GUARD, because a loop can still happen and a transcribe-cmd can be anything. loopGuard()
// keeps one copy of a phrase repeated past what anyone says on purpose, and puts a mark where it
// was, in the note's language, so the session asks for the rest instead of losing it.
//
// Node builtins only: this is on the import path of the daemons.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';

export const RATE = 16000;
// THE LONGEST VOICE NOTE, in seconds, on every route that takes one as a recording: ten minutes,
// where the phone's recorder stops (web/ui/voice.js NOTE_MAX_MS, held to this by the suite) and
// what Telegram's 20 MB download holds of 16 kHz mono. A connected app's /api/connect/hear is
// sized from it (lib/connect-media.mjs HEAR_MAX_S): it was a minute of its own, so a note the
// phone and Telegram both took was refused from an app.
export const NOTE_MAX_S = 600;
// At most this much audio in one chunk: whisper reads 30 s at a time, and a chunk that fits in
// one window is decoded once, with nothing carried over from the chunk before it.
export const CHUNK_MAX_S = 28;
// The Silero model whisper.cpp's --vad reads, fetched into the whisper model directory by
// `fleet-jarvis voice --install` (lib/whisper-setup.mjs fetchVad). Pinned by size and hash.
export const VAD = {
  name: 'ggml-silero-v6.2.0.bin',
  url: 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin',
  bytes: 885098,
  sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987',
};

// ── audio in ─────────────────────────────────────────────────────────────────
// 16 kHz mono 16-bit PCM from a WAV this code can read as it is, or null. Anything else (an Ogg
// from Telegram, a 48 kHz WAV) goes through ffmpeg first.
export function readPcm(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') return null;
  let fmt = null, at = 12;
  while (at + 8 <= buf.length) {
    const id = buf.toString('latin1', at, at + 4), len = buf.readUInt32LE(at + 4), body = at + 8;
    if (id === 'fmt ' && len >= 16) fmt = { tag: buf.readUInt16LE(body), ch: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    if (id === 'data') {
      if (!fmt || fmt.tag !== 1 || fmt.ch !== 1 || fmt.rate !== RATE || fmt.bits !== 16) return null;
      const end = Math.min(buf.length, body + len), n = Math.floor((end - body) / 2);
      const pcm = new Int16Array(n);
      for (let i = 0; i < n; i++) pcm[i] = buf.readInt16LE(body + 2 * i);
      return pcm;
    }
    at = body + len + (len & 1);
  }
  return null;
}
export function wavOf(pcm) {
  const n = pcm.length * 2, b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, n).copy(b, 44);
  return b;
}
const isExec = (f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } };
// Found by path as well as PATH: launchd starts a daemon with no Homebrew on its PATH.
export function ffmpegBin() {
  if (process.env.CLAUDE_FLEET_FFMPEG) return isExec(process.env.CLAUDE_FLEET_FFMPEG) ? process.env.CLAUDE_FLEET_FFMPEG : '';
  for (const d of (process.env.PATH || '').split(path.delimiter)) if (d && isExec(path.join(d, 'ffmpeg'))) return path.join(d, 'ffmpeg');
  for (const f of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']) if (isExec(f)) return f;
  return '';
}
const FF_ARGS = (f) => ['-nostdin', '-loglevel', 'error', '-i', f, '-ar', String(RATE), '-ac', '1', '-f', 's16le', '-'];
const pcmOfRaw = (raw) => { const n = Math.floor(raw.length / 2), pcm = new Int16Array(n); for (let i = 0; i < n; i++) pcm[i] = raw.readInt16LE(2 * i); return pcm; };
const NO_FFMPEG = 'no ffmpeg';
function decodeSync(file) {
  const ff = ffmpegBin(); if (!ff) return { error: NO_FFMPEG };
  const r = spawnSync(ff, FF_ARGS(file), { maxBuffer: 1 << 30 });
  return r.status === 0 ? { pcm: pcmOfRaw(r.stdout) } : { error: `ffmpeg could not read it: ${String(r.stderr || '').trim().split('\n').pop() || `exit ${r.status}`}` };
}
function decodeAsync(file) {
  const ff = ffmpegBin(); if (!ff) return Promise.resolve({ error: NO_FFMPEG });
  return new Promise((done) => {
    const out = [], err = [];
    const p = spawn(ff, FF_ARGS(file), { stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => err.push(d));
    p.on('error', (e) => done({ error: `ffmpeg could not run: ${e.code || e.message}` }));
    p.on('close', (code) => done(code === 0 ? { pcm: pcmOfRaw(Buffer.concat(out)) }
      : { error: `ffmpeg could not read it: ${Buffer.concat(err).toString().trim().split('\n').pop() || `exit ${code}`}` }));
  });
}

// ── where to cut ─────────────────────────────────────────────────────────────
// Speech by frame energy, judged against the note's own levels rather than a fixed dB: the
// threshold sits a quarter of the way from its quiet floor (10th percentile of 30 ms frames) to
// its loud speech (95th). A quarter and not a half because the costly mistake is cutting a soft
// word, not keeping a little noise — the VAD inside each chunk still drops what is not speech.
// Pauses under 0.4 s are part of the speech; each stretch is padded 240 ms either side; a stretch
// longer than a chunk is cut at its quietest frame in the last 5 s before the limit. Then the
// stretches are packed into chunks of at most CHUNK_MAX_S, 0.5 s of silence between them, and
// every longer pause — the stretch whisper used to fill with "gracias" — is left out.
const FRAME = 480;                         // 30 ms
export function planChunks(pcm, { max = CHUNK_MAX_S } = {}) {
  const dur = pcm.length / RATE;
  if (dur <= max) return [{ at: 0, spans: [[0, dur]] }];
  const nF = Math.floor(pcm.length / FRAME);
  const db = new Float64Array(nF);
  for (let f = 0; f < nF; f++) {
    let s = 0; for (let i = f * FRAME; i < (f + 1) * FRAME; i++) s += pcm[i] * pcm[i];
    db[f] = 10 * Math.log10(s / FRAME / (32768 * 32768) + 1e-10);
  }
  const sorted = Float64Array.from(db).sort();
  const q = (x) => sorted[Math.min(sorted.length - 1, Math.floor(x * sorted.length))];
  const floor = Math.max(-80, q(0.1)), loud = q(0.95);
  const thr = floor + 0.25 * (loud - floor);
  const regions = [];
  let cur = null;
  for (let f = 0; f < nF; f++) {
    if (db[f] <= thr) continue;
    if (cur && f - cur[1] <= 13) cur[1] = f; else { cur = [f, f]; regions.push(cur); }
  }
  const PAD = 8, maxF = Math.floor(max * RATE / FRAME), lookF = Math.floor(5 * RATE / FRAME);
  const spans = [];
  for (const [a, b] of regions) {
    if (b - a < 5) continue;                // under 150 ms: a click, not a word
    let s = Math.max(0, a - PAD); const e = Math.min(nF, b + 1 + PAD);
    while (e - s > maxF) {
      let cut = s + maxF, low = Infinity;
      for (let f = s + maxF - lookF; f < s + maxF; f++) if (db[f] < low) { low = db[f]; cut = f; }
      spans.push([s, cut]); s = cut;
    }
    spans.push([s, e]);
  }
  const chunks = [];
  let ch = null, len = 0;
  for (const [a, b] of spans) {
    const s = a * FRAME / RATE, e = b >= nF ? dur : b * FRAME / RATE;   // the tail a frame does not fill is kept
    if (ch && len + 0.5 + (e - s) <= max) { ch.spans.push([s, e]); len += 0.5 + (e - s); }
    else { ch = { at: s, spans: [[s, e]] }; len = e - s; chunks.push(ch); }
  }
  return chunks;
}
function chunkPcm(pcm, chunk) {
  const gap = Math.floor(RATE / 2), parts = [];
  let n = 0;
  chunk.spans.forEach(([s, e], i) => {
    const a = Math.max(0, Math.floor(s * RATE)), b = Math.min(pcm.length, Math.floor(e * RATE));
    if (i) n += gap;
    parts.push([n, a, b]); n += b - a;
  });
  const out = new Int16Array(n);
  for (const [at, a, b] of parts) out.set(pcm.subarray(a, b), at);
  return out;
}

// ── the loop guard ───────────────────────────────────────────────────────────
// HOW MANY TIMES IS A LOOP. Measured loops: "no" x13, "gracias" x34 (one word); "no solo en
// inglés" x5 (four words); a seven-word sentence x41; and the note that started this, "y eso es"
// x13. Said on purpose: "no, no, no" in the same notes, and "te dije que no. No, no, no, no, no,
// no, no." — eight in a row, which a limit of eight cut. So a phrase is a loop when it repeats
// back to back at least
//   10 times as one word       eight is still somebody talking; the loops ran 13 and 34
//   5 times at two to five     no one says "vamos a ver" five times running
//   3 times at six or more     a whole sentence three times over is the decoder, not the owner
// One copy is kept — the phrase was said at least once — and the rest is cut, with a mark.
const LIMIT = (n) => (n === 1 ? 10 : n <= 5 ? 5 : 3);
const MAX_N = 12;
// "Roughly where", when all there is to go on is the text (a transcribe-cmd): its length before
// the cut at 15 characters a second, which is speech measured WITHOUT its pauses. So the estimate
// errs early — a note has pauses, and the transcriber that looped may have dropped words before
// it too (one did: a cut near 2:55 read as 1:13 at a slower rate). Early sends the owner back to
// words he already said; late would skip the ones that were lost. fleet-transcribe does better:
// it knows which chunk looped, and where that chunk sits in the note.
export const CHARS_PER_S = 15;
const fold = (w) => w.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
// Common words, already folded (no accents), that say which language a note is in.
const ES = new Set('que de el la los las y en es por con una un lo se para pero eso esto esta como mas del al me mi te le muy ya tambien porque cuando todo hay asi bueno'.split(' '));
const EN = new Set('the and is to of it that you in for this with be are have i was on my so but what just do can will about if we they there'.split(' '));
export function noteLang(text) {
  let es = 0, en = 0;
  for (const w of String(text).split(/\s+/)) { const f = fold(w); if (ES.has(f)) es++; else if (EN.has(f)) en++; }
  return es > en ? 'es' : 'en';
}
export const mmss = (s) => { const t = Math.max(0, Math.round(s)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
// The mark, and what recognises one: a transcript that already carries it (fleet-transcribe as a
// transcribe-cmd marks its own) needs no second, and fleet-telegram tells the session to ask.
export const cutMark = (lang, at, phrase) => lang === 'es'
  ? `[transcripción posiblemente cortada desde ~${mmss(at)}: «${phrase}» se repetía]`
  : `[transcript possibly cut off from ~${mmss(at)}: "${phrase}" kept repeating]`;
export const CUT_RE = /\[(?:transcripción posiblemente cortada desde|transcript possibly cut off from) ~\d+:\d\d/;

// loopGuard(text, {at, cap, lang}) -> {text, cuts}. `at` is where this text starts in the audio,
// in seconds; `cap` is the latest a cut can be (the chunk's end, the note's length).
export function loopGuard(text, { at = 0, cap = Infinity, lang = '' } = {}) {
  const src = String(text || '');
  const toks = [];
  for (const m of src.matchAll(/\S+/g)) { const f = fold(m[0]); if (f) toks.push({ f, s: m.index, e: m.index + m[0].length }); }
  const cuts = [], keep = [];
  let from = 0, i = 0;
  while (i < toks.length) {
    let hit = null;
    for (let n = 1; n <= MAX_N && i + n * 2 <= toks.length && !hit; n++) {
      const same = (j, k) => { for (let x = 0; x < n; x++) if (toks[j + x].f !== toks[k + x].f) return false; return true; };
      let k = 1;
      while (i + (k + 1) * n <= toks.length && same(i, i + k * n)) k++;
      if (k >= LIMIT(n)) {
        let end = i + k * n, p = 0;             // a last copy cut short is part of the run
        while (end + p < toks.length && p < n - 1 && toks[end + p].f === toks[i + p].f) p++;
        if (end + p === toks.length) end += p;
        hit = { n, k, end };
      }
    }
    if (!hit) { i++; continue; }
    const before = src.slice(0, toks[i + hit.n - 1].e);
    const l = lang || noteLang(before);
    const when = Math.min(cap, at + before.replace(/\s+/g, ' ').length / CHARS_PER_S);
    const phrase = src.slice(toks[i].s, toks[i + hit.n - 1].e).replace(/[.,;:!?…¿¡]+$/u, '');
    keep.push(src.slice(from, toks[i + hit.n - 1].e), cutMark(l, when, phrase));
    cuts.push({ at: when, phrase, times: hit.k });
    from = hit.end < toks.length ? toks[hit.end].s : src.length;
    i = hit.end;
  }
  if (!cuts.length) return { text: src, cuts };
  keep.push(src.slice(from));
  return { text: keep.join(' ').replace(/\s+/g, ' ').trim(), cuts };
}

// ── the run ──────────────────────────────────────────────────────────────────
// The options every caller gets. No `-nt` (see above): -otxt writes the words without times
// whatever the decode does. --vad when the Silero model is here.
export function whisperArgs({ model, files, outs, lang = 'auto', threads, prompt = '', vad = '' }) {
  const args = ['-m', model];
  files.forEach((f) => args.push('-f', f));
  args.push('-np', '-otxt');
  outs.forEach((o) => args.push('-of', o));
  args.push('-l', lang);
  if (threads) args.push('-t', String(threads));
  if (vad) args.push('--vad', '-vm', vad);
  if (prompt) args.push('--prompt', String(prompt).slice(0, 400));
  return args;
}
// What whisper writes for "nothing was said" is not words.
const NON_SPEECH = /\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE)\]|\((?:silence|music|noise|inaudible)\)/gi;
const seen = new Set();
const logOnce = (log, line) => { if (!seen.has(line)) { seen.add(line); log(line); } };
const defaultLog = (line) => process.stderr.write(`fleet-transcribe: ${line}\n`);

// Everything up to the whisper run, sync: the PCM is in hand by now. Returns the run's plan.
// With no PCM — audio only ffmpeg could read, and no ffmpeg here — the file goes to whisper-cli
// whole, as every caller used to send it: whisper reads WAV, MP3 and FLAC itself, and one long
// file with the VAD is still better than no words.
function plan(pcm, o, raw = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-hear-'));
  fs.chmodSync(dir, 0o700);
  const chunks = pcm ? planChunks(pcm) : [{ at: 0, spans: [[0, Infinity]] }];
  const files = [], outs = [];
  chunks.forEach((c, i) => {
    const f = path.join(dir, `c${String(i).padStart(3, '0')}${pcm ? '.wav' : path.extname(raw.name || '') || '.wav'}`);
    fs.writeFileSync(f, pcm ? wavOf(chunkPcm(pcm, c)) : raw.buf, { mode: 0o600 });
    files.push(f); outs.push(path.join(dir, `c${String(i).padStart(3, '0')}`));
    c.end = c.spans.at(-1)[1];
  });
  if (!pcm) o.log('no ffmpeg here, so the audio went to whisper-cli whole: not cut at its pauses, and an Ogg or MP4 it cannot read');
  const vad = o.vad || '';
  if (!vad) logOnce(o.log, `no VAD model${o.vadWhere ? ` in ${o.vadWhere}` : ''}, so silence inside a chunk is not skipped and a loop is likelier — fleet-jarvis voice --install fetches it (~1 MB)`);
  const base = { model: o.model, files, outs, lang: o.lang, threads: o.threads, prompt: o.prompt };
  return { dir, chunks, outs, args: whisperArgs({ ...base, vad }), plain: vad ? whisperArgs(base) : null, secs: pcm ? pcm.length / RATE : 120 };
}
function collect(p, err, o) {
  try {
    if (err) return { error: `whisper failed: ${String(err.stderr || err.message || '').split('\n').filter(Boolean).pop() || 'no output'}`.slice(0, 240) };
    const parts = [], cuts = [];
    let wrote = 0;
    p.chunks.forEach((c, i) => {
      let t = '';
      try { t = fs.readFileSync(`${p.outs[i]}.txt`, 'utf8'); wrote++; } catch { return; }
      t = t.replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
      if (!t) return;
      const g = loopGuard(t, { at: c.at, cap: c.end });
      parts.push(g.text); cuts.push(...g.cuts);
    });
    if (!wrote && p.chunks.length) return { error: 'whisper wrote no transcript' };
    // Once more over the whole, for a run that straddles two chunks — five copies closing one and
    // six opening the next is eleven in a row and neither chunk's. Where it is can then only be
    // estimated from the text.
    const whole = loopGuard(parts.join(' ').replace(/\s+/g, ' ').trim(), { cap: p.secs });
    cuts.push(...whole.cuts);
    // When and how often, never the words: a log is a surface too.
    for (const c of cuts) o.log(`a phrase repeated ${c.times} times was cut back to one at ~${mmss(c.at)}`);
    return { text: whole.text, chunks: p.chunks.length, vad: !p.usedPlain && Boolean(o.vad), cuts, secs: p.secs };
  } finally { try { fs.rmSync(p.dir, { recursive: true, force: true }); } catch {} }
}
const opts = (o) => ({ lang: 'auto', prompt: '', vad: '', log: defaultLog, ...o });
const runTimeout = (o, secs) => o.timeout || 60000 + Math.round(secs * 1000);
// The audio as bytes and, when it is 16 kHz mono PCM already, as samples; ffmpeg is for the rest.
function audioOf(o) {
  let buf = o.buf;
  if (!buf) { try { buf = fs.readFileSync(o.file); } catch (e) { return { error: e.message }; } }
  return { buf, name: o.file || '', file: o.file || '', pcm: readPcm(buf) };
}
// ffmpeg reads a path: a buffer with none is written to a private temp file for it, and removed.
function withFile(a, decode) {
  if (a.file) return decode(a.file);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-hear-'));
  fs.chmodSync(tmp, 0o700);
  const f = path.join(tmp, 'in');
  fs.writeFileSync(f, a.buf, { mode: 0o600 });
  const clean = () => fs.rmSync(tmp, { recursive: true, force: true });
  const r = decode(f);
  if (r && typeof r.then === 'function') return r.finally(clean);
  clean(); return r;
}

// transcribe({buf | file, bin, model, vad, lang, threads, prompt, timeout, log}) -> Promise<{text} | {error}>
export async function transcribe(input) {
  const o = opts(input);
  const a = audioOf(o);
  if (a.error) return a;
  let pcm = a.pcm, raw = null;
  if (!pcm) {
    const d = await withFile(a, decodeAsync);
    if (d.error === NO_FFMPEG) raw = a; else if (d.error) return d; else pcm = d.pcm;
  }
  const p = plan(pcm, o, raw);
  if (!p.chunks.length) return collect(p, null, o);
  const run = (args) => new Promise((done) => execFile(o.bin, args, { timeout: runTimeout(o, p.secs), encoding: 'utf8', maxBuffer: 1 << 24 },
    (err, _out, stderr) => done(err ? Object.assign(err, { stderr }) : null)));
  let err = await run(p.args);
  // A whisper.cpp older than --vad, or a VAD model it cannot load: the words still matter more.
  if (err && p.plain && !err.killed) { o.log(`whisper-cli refused --vad (${String(err.stderr || err.message).trim().split('\n').pop()}); ran it without`); p.usedPlain = true; err = await run(p.plain); }
  return collect(p, err, o);
}
export function transcribeSync(input) {
  const o = opts(input);
  const a = audioOf(o);
  if (a.error) return a;
  let pcm = a.pcm, raw = null;
  if (!pcm) {
    const d = withFile(a, decodeSync);
    if (d.error === NO_FFMPEG) raw = a; else if (d.error) return d; else pcm = d.pcm;
  }
  const p = plan(pcm, o, raw);
  if (!p.chunks.length) return collect(p, null, o);
  const run = (args) => { try { execFileSync(o.bin, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: runTimeout(o, p.secs) }); return null; } catch (e) { return e; } };
  let err = run(p.args);
  if (err && p.plain && !(err.signal && err.code === 'ETIMEDOUT')) { o.log(`whisper-cli refused --vad (${String(err.stderr || err.message).trim().split('\n').pop()}); ran it without`); p.usedPlain = true; err = run(p.plain); }
  return collect(p, err, o);
}
