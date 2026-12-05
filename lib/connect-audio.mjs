// lib/connect-audio.mjs — a connected app's voice turn answered out loud (docs/CONNECT.md §4).
//
// "If I send audio, it should answer with audio; the same setting as Telegram." So the voice is
// Telegram's, from the same place (lib/speak-reply.mjs): the owner's `speak_cmd` when one is set,
// run the same way under the same caps. With none, it is the voice the phone already reads replies
// in, this machine's Kokoro (lib/speech.mjs), through the same worker and queue. Either way the
// answer leaves as ONE clip the app can play everywhere it runs: AAC, mono, in an .m4a — what an
// iPhone and an Android phone both play natively, which the Ogg/Opus a speak_cmd writes for
// Telegram is not on every one of them.
//
// THE TRANSCODER. afconvert on a Mac, which reads Ogg/Opus on a current macOS and is always
// there; ffmpeg anywhere else, and on a Mac whose afconvert cannot read what it was given.
// Neither is a failure the turn shares: the text still arrives, with `audio_error` saying why
// the clip did not (§7). The clip is then READ BACK, not trusted: its container is parsed here
// for an AAC track, one channel and a duration, so a transcoder that exits 0 having written
// nothing playable is a failure and not a clip of silence the app plays as success.
//
// Nothing here logs the words. The turns log says which speaker ran, the length and the size.
//
// Node builtins only: ghostfleet is a zero-dependency package.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { SPEAK_MAX_BYTES, oggProblem, runSpeak, speakCmd, speakSecs, voiceParts } from './speak-reply.mjs';
import * as speech from './speech.mjs';
import { ffmpegBin } from './transcribe.mjs';
import { storeAudio } from './connect-media.mjs';

// What `reply.audio_error` may say (§7). Each is a fact about this machine or this answer; none
// is about the app, so none of them affects the token or the turn's text.
export const AUDIO_ERRORS = ['no_speaker', 'speak_failed', 'no_transcoder', 'audio_too_large', 'speak_timeout'];
const TRANSCODE_S = 60;
// THE WHOLE JOB'S BOUND: the speaker's own three minutes, the transcoder's minute, and half a
// minute of slack. A turn shows `speaking` for at most this long after its answer arrived.
export const speakBoundMs = () => Number(process.env.GHOSTFLEET_CONNECT_SPEAK_MS) || (speakSecs() + TRANSCODE_S + 30) * 1000;

const isExec = (f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } };
// In the order they are tried. CLAUDE_FLEET_AFCONVERT moves (or, pointed at nothing, removes)
// afconvert the way CLAUDE_FLEET_FFMPEG already moves ffmpeg, so a Mac can run the path a Linux
// box takes, and the suite can run one with neither.
export function transcoders() {
  const list = [];
  if (process.platform === 'darwin') {
    const af = process.env.CLAUDE_FLEET_AFCONVERT ?? '/usr/bin/afconvert';
    if (af && isExec(af)) list.push({ name: 'afconvert', bin: af, args: (src, out) => ['-f', 'm4af', '-d', 'aac', '-c', '1', src, out] });
  }
  const ff = ffmpegBin();
  if (ff) list.push({ name: 'ffmpeg', bin: ff, args: (src, out) => ['-nostdin', '-v', 'error', '-y', '-i', src, '-vn', '-ac', '1', '-c:a', 'aac', '-b:a', '48k', '-movflags', '+faststart', '-f', 'ipod', out] });
  return list;
}

function run(bin, args, { signal, secs }) {
  return new Promise((done) => {
    let why = '';
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore'] });
    const end = (reason) => { if (!why) why = reason; try { p.kill('SIGKILL'); } catch {} };
    const tm = setTimeout(() => end('timeout'), secs * 1000);
    const onStop = () => end('stopped');
    if (signal?.aborted) onStop(); else signal?.addEventListener?.('abort', onStop, { once: true });
    p.on('error', (e) => { clearTimeout(tm); done(why || `could not run: ${e.code || 'error'}`); });
    p.on('exit', (code, sig) => { clearTimeout(tm); signal?.removeEventListener?.('abort', onStop); done(why || (code === 0 ? '' : `exit ${code ?? sig}`)); });
  });
}

// ── reading the clip back ──────────────────────────────────────────────────────────────
// The boxes of an ISO-BMFF file between `at` and `end`: [{ type, body, end }].
function boxes(buf, at, end) {
  const out = [];
  while (at + 8 <= end) {
    let size = buf.readUInt32BE(at), hdr = 8;
    const type = buf.toString('latin1', at + 4, at + 8);
    if (size === 1 && at + 16 <= end) { size = Number(buf.readBigUInt64BE(at + 8)); hdr = 16; }
    else if (size === 0) size = end - at;
    if (size < hdr || at + size > end) break;
    out.push({ type, body: at + hdr, end: at + size });
    at += size;
  }
  return out;
}
const child = (buf, box, type) => (box ? boxes(buf, box.body, box.end).find(b => b.type === type) : undefined);
// { aac, channels, duration_ms } of an .m4a, or null when it is not one. The duration is the
// movie header's; the track is the first sample entry of the first track.
export function m4aInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
  try {
    const top = boxes(buf, 0, buf.length);
    if (top[0]?.type !== 'ftyp') return null;
    const moov = top.find(b => b.type === 'moov');
    const mvhd = child(buf, moov, 'mvhd');
    if (!mvhd) return null;
    const v1 = buf[mvhd.body] === 1;
    const scale = buf.readUInt32BE(mvhd.body + (v1 ? 20 : 12));
    const dur = v1 ? Number(buf.readBigUInt64BE(mvhd.body + 24)) : buf.readUInt32BE(mvhd.body + 16);
    const stsd = child(buf, child(buf, child(buf, child(buf, child(buf, moov, 'trak'), 'mdia'), 'minf'), 'stbl'), 'stsd');
    // stsd is a full box: version and flags, an entry count, then the sample entries.
    const e = stsd ? boxes(buf, stsd.body + 8, stsd.end)[0] : null;
    if (!e || !scale || e.type !== 'mp4a') return null;
    const asc = audioConfig(buf, e);
    return { aac: !!asc && asc.oti === 0x40, channels: asc ? asc.channels : 0, duration_ms: Math.round(dur / scale * 1000) };
  } catch { return null; }
}
// THE CHANNELS ARE THE DECODER'S CONFIG, NOT THE SAMPLE ENTRY'S. afconvert writes 2 into the
// mp4a entry's channel count for a mono clip (measured: the entry said 2 where afinfo and ffprobe
// both said 1 ch), because for AAC that field is a placeholder. What a player obeys is the
// AudioSpecificConfig inside esds: object type, sampling index, then the channel configuration.
function audioConfig(buf, entry) {
  // The sample entry's own fields are 28 bytes; its child boxes follow.
  const esds = boxes(buf, entry.body + 28, entry.end).find(b => b.type === 'esds');
  if (!esds) return null;
  let at = esds.body + 4;                                   // past version and flags
  const desc = () => {
    const tag = buf[at++];
    let len = 0;
    for (let i = 0; i < 4; i++) { const b = buf[at++]; len = (len << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
    return { tag, len };
  };
  if (desc().tag !== 0x03) return null;                     // ES_Descriptor
  at += 2;                                                  // ES_ID
  const fl = buf[at++];
  if (fl & 0x80) at += 2;
  if (fl & 0x40) at += 1 + buf[at];
  if (fl & 0x20) at += 2;
  if (desc().tag !== 0x04) return null;                     // DecoderConfigDescriptor
  const oti = buf[at];
  at += 13;
  if (desc().tag !== 0x05) return null;                     // DecoderSpecificInfo: the AudioSpecificConfig
  let bit = at * 8;
  const take = (n) => { let v = 0; for (let i = 0; i < n; i++, bit++) v = (v << 1) | ((buf[bit >> 3] >> (7 - (bit & 7))) & 1); return v; };
  let aot = take(5);
  if (aot === 31) aot = 32 + take(6);
  if (take(4) === 15) take(24);
  return { oti, aot, channels: take(4) };
}

// THE LENGTH IS THE SOURCE'S. An AAC clip carries the encoder's priming and its last frame's
// padding: the same 3.000 s of speech read as 3.115 s from afconvert's .m4a by ffprobe and by the
// movie header, and as 3.000 s by afinfo. So `duration_ms` is what was spoken — the PCM's length,
// or the Ogg's last granule — and the clip's own length only has to agree with it.
export function oggDurationMs(buf) {
  if (!Buffer.isBuffer(buf) || buf.toString('latin1', 0, 4) !== 'OggS') return 0;
  const last = buf.lastIndexOf('OggS', buf.length - 27, 'latin1');
  if (last < 0 || last + 14 > buf.length) return 0;
  const granule = Number(buf.readBigInt64LE(last + 6));
  const body = 27 + buf[26];                                 // the first page's payload: the codec's id header
  if (buf.toString('latin1', body, body + 8) === 'OpusHead') return Math.max(0, Math.round((granule - buf.readUInt16LE(body + 10)) / 48));
  if (buf.toString('latin1', body + 1, body + 7) === 'vorbis') { const rate = buf.readUInt32LE(body + 12); return rate ? Math.round(granule / rate * 1000) : 0; }
  return 0;
}
const wavDurationMs = (buf) => { const p = pcmOf(buf); return p ? Math.round(p.data.length / (p.fmt.rate * p.fmt.channels * p.fmt.bits / 8) * 1000) : 0; };
const agrees = (clip, spoken) => !spoken || Math.abs(clip - spoken) <= 500 + spoken * 0.05;

// ── WAVs to one ────────────────────────────────────────────────────────────────────────
// Kokoro writes one WAV per sentence (24 kHz mono 16-bit, lib/kokoro-worker.py). The clip is the
// sentences in order, so their PCM is joined under one header; a sentence in another format is
// refused rather than played at the wrong speed.
function pcmOf(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') return null;
  let fmt = null;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('latin1', at, at + 4), size = buf.readUInt32LE(at + 4), body = at + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    else if (id === 'data') return fmt && { fmt, data: buf.subarray(body, Math.min(buf.length, body + size)) };
    at = body + size + (size % 2);
  }
  return null;
}
export function joinWavs(bufs) {
  const parts = bufs.map(pcmOf);
  if (!parts.length || parts.some(p => !p || p.fmt.format !== 1)) return null;
  const f = parts[0].fmt;
  if (parts.some(p => p.fmt.rate !== f.rate || p.fmt.channels !== f.channels || p.fmt.bits !== f.bits)) return null;
  const data = Buffer.concat(parts.map(p => p.data)), h = Buffer.alloc(44), align = f.channels * f.bits / 8;
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(f.channels, 22); h.writeUInt32LE(f.rate, 24); h.writeUInt32LE(f.rate * align, 28);
  h.writeUInt16LE(align, 32); h.writeUInt16LE(f.bits, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// ── the job ───────────────────────────────────────────────────────────────────────────
const bounded = (p, ms, signal) => new Promise((resolve, reject) => {
  const tm = setTimeout(() => reject(Object.assign(new Error(`not made within ${Math.round(ms / 1000)}s`), { timeout: true })), ms);
  const onStop = () => { clearTimeout(tm); reject(Object.assign(new Error('stopped'), { timeout: true })); };
  if (signal?.aborted) onStop(); else signal?.addEventListener?.('abort', onStop, { once: true });
  p.then((v) => { clearTimeout(tm); resolve(v); }, (e) => { clearTimeout(tm); reject(e); });
});

// The answer `text` of turn `turn`, spoken and kept for token `tid`. Resolves { audio, via } with
// the reply's `audio` object, or { error, why } with a code from AUDIO_ERRORS and a reason for
// the log (never the words). `signal` is the bound: aborted, it ends as speak_timeout.
export async function speakReply({ tid, turn, text, signal = null } = {}) {
  const { speech: words } = voiceParts(text);
  if (!words) return { error: 'speak_failed', why: 'nothing in the answer can be said (it was only links)' };
  let tmp = '';
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-connect-speak-'));
    let src, via;
    const cmd = speakCmd();
    if (cmd) {
      via = 'speak-cmd';
      src = path.join(tmp, 'voice.ogg');
      const bad = await runSpeak(cmd, src, words, { signal, secs: speakSecs() });
      if (bad) return { error: /^(timed out|stopped)/.test(bad) ? 'speak_timeout' : 'speak_failed', why: `speak-cmd failed: ${bad}`, via };
      const ogg = oggProblem(src);
      if (ogg.why) return { error: ogg.big ? 'audio_too_large' : 'speak_failed', why: `speak-cmd failed: ${ogg.why}`, via };
    } else {
      const st = speech.status();
      if (!st.ready) return { error: 'no_speaker', why: `no speak-cmd is set and ${st.why}` };
      via = 'kokoro';
      const items = speech.plan(words);
      if (!items.length) return { error: 'speak_failed', why: 'Kokoro found nothing to say', via };
      let wavs;
      try { wavs = await bounded(speech.synth(items), speakSecs() * 1000, signal); }
      catch (e) { return { error: e.timeout ? 'speak_timeout' : 'speak_failed', why: `Kokoro: ${e.message}`, via }; }
      const joined = joinWavs(wavs.map((f) => { try { return fs.readFileSync(f); } catch { return null; } }));
      if (!joined) return { error: 'speak_failed', why: 'Kokoro wrote sentences that cannot be joined', via };
      src = path.join(tmp, 'voice.wav');
      fs.writeFileSync(src, joined, { mode: 0o600 });
    }
    const tools = transcoders();
    if (!tools.length) return { error: 'no_transcoder', why: process.platform === 'darwin' ? 'neither afconvert nor ffmpeg is here' : 'no ffmpeg on this machine', via };
    const out = path.join(tmp, 'voice.m4a');
    let made = '', tried = [];
    for (const t of tools) {
      try { fs.rmSync(out, { force: true }); } catch {}
      const bad = await run(t.bin, t.args(src, out), { signal, secs: TRANSCODE_S });
      if (bad === 'stopped' || bad === 'timeout') return { error: 'speak_timeout', why: `${t.name}: ${bad === 'timeout' ? `over ${TRANSCODE_S}s` : 'stopped'}`, via };
      if (!bad) { made = t.name; break; }
      tried.push(`${t.name} ${bad}`);
    }
    if (!made) return { error: 'speak_failed', why: `the transcoder could not read it (${tried.join(', ')})`, via };
    let size = 0;
    try { size = fs.statSync(out).size; } catch {}
    if (size > SPEAK_MAX_BYTES) return { error: 'audio_too_large', why: `the clip is ${Math.round(size / 1048576)} MB, over 50 MB`, via };
    const buf = size ? fs.readFileSync(out) : Buffer.alloc(0);
    const info = m4aInfo(buf);
    if (!info || !info.aac || info.channels !== 1 || !(info.duration_ms > 0))
      return { error: 'speak_failed', why: `${made} wrote no playable mono AAC`, via };
    let spoken = 0;
    try { const s = fs.readFileSync(src); spoken = via === 'kokoro' ? wavDurationMs(s) : oggDurationMs(s); } catch {}
    if (!agrees(info.duration_ms, spoken))
      return { error: 'speak_failed', why: `${made} wrote ${info.duration_ms} ms of the ${spoken} ms spoken`, via };
    const rec = storeAudio({ tid, turn, buf, durationMs: spoken || info.duration_ms });
    if (!rec) return { error: 'speak_failed', why: 'the app was disconnected while its answer was spoken', via };
    return { audio: { id: rec.id, mime: rec.mime, duration_ms: rec.duration_ms, bytes: rec.bytes }, via, made };
  } catch (e) {
    return { error: 'speak_failed', why: e.message };
  } finally { if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} } }
}
