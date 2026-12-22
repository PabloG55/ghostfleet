// A connected app's photos and voice notes (docs/CONNECT.md §4), end to end on scratch servers:
// POST /api/connect/attachments into lib/attach.mjs's store, the ids a turn names and who may
// name them, POST /api/connect/hear through the one function behind /api/voice/hear, and both
// through a paired box (§6). Real fleet-serve processes on their own ports, a fake HOME each,
// tmux servers under this run's TMUX_TMPDIR. The transcriber is a STUB whisper-cli that writes
// a marker word and logs each run it makes: what is proved here is the route and the queue, not
// the model. No live daemon, profile, fleet or token is read or written.
//
// The voice modes are a voice turn's spoken answer (§4): the owner's speak_cmd (a stub that writes
// a real Ogg/Opus) or the built-in Kokoro (a stub worker), the clip transcoded to AAC, and
// GET /api/connect/audio/:id on the machine and through the box.
//
//   node test/helpers/connect-media-check.mjs local|pair|voice|voice-pair
// prints one row per assertion, `name \x1f want \x1f got` (JSON), for test/run.sh to judge.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { request, Authenticator } from './serve-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(process.env.GHOSTFLEET_CONNECT_TEST_ROOT || path.join(HERE, '../..'));
const mode = process.argv[2];
const T = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'cmedia.')));
reapTmux(T);
const RT = path.join(T, 'runtime'), kids = [], socks = [], rows = [];
let bad = false;
const is = (name, want, got) => { rows.push(`${name}\x1f${JSON.stringify(want)}\x1f${JSON.stringify(got)}`); if (JSON.stringify(want) !== JSON.stringify(got)) bad = true; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(50); } return false; };
const read = (f, d = '') => { try { return fs.readFileSync(f, 'utf8'); } catch { return d; } };
const json = f => { try { return JSON.parse(read(f)); } catch { return null; } };
const port = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const files = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]); } catch { return []; } };
const holds = (dir, needle) => files(dir).filter(f => { try { return fs.readFileSync(f).includes(needle); } catch { return false; } }).map(f => path.relative(dir, f));
const b64u = (b) => Buffer.from(b).toString('base64url');

const REDIRECT = 'toolbox://connect/done';
// Two pixels each, made once with magick and cwebp; constants so no runner needs either.
const JPG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJABmGP/2Q==';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQMAAABIeJ9nAAAAA1BMVEUwgMAj9oKxAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC';
const WEBP = 'UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAdQwMIUuP+BiOh/AAA=';
const MB6 = 6 * 1024 * 1024, MB9 = 9 * 1024 * 1024;
// Ten minutes of 16 kHz mono 16-bit, and a WAV header's room: lib/transcribe.mjs NOTE_MAX_S.
const HEAR_S = 600, HEAR_CAP = HEAR_S * 32000 + 4096;
// A PNG's magic in front of `n` bytes, as base64: decodes to n + 8 bytes.
const bigPng = (n) => Buffer.concat([Buffer.from(PNG, 'base64').subarray(0, 8), Buffer.alloc(n)]).toString('base64');

// A real PNG of noise, `side` pixels square: about 3 x side^2 bytes, since noise does not
// compress. For a photo bigger than the 1 MB a signed request is otherwise held to.
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function noisePng(side) {
  const chunk = (type, data) => { const t = Buffer.from(type), len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(side, 0); ihdr.writeUInt32BE(side, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = []; for (let y = 0; y < side; y++) rows.push(Buffer.from([0]), crypto.randomBytes(side * 3));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}

// A RIFF/WAVE of `secs`, a 440 Hz tone so a chunker hears something, with `mark` written into
// the samples: bytes no transcript, log or temp file may hold afterwards.
function wav(secs, { rate = 16000, channels = 1, bits = 16, mark = null } = {}) {
  const n = Math.round(secs * rate) * channels * (bits / 8);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * bits / 8, 28);
  h.writeUInt16LE(channels * bits / 8, 32); h.writeUInt16LE(bits, 34); h.write('data', 36); h.writeUInt32LE(n, 40);
  const d = Buffer.alloc(n);
  if (bits === 16) for (let i = 0; i + 1 < n; i += 2) d.writeInt16LE(Math.round(8000 * Math.sin((i / 2) * 2 * Math.PI * 440 / rate)), i);
  if (mark) mark.copy(d, 2000);
  return Buffer.concat([h, d]);
}

let env;
function cli(file, args, e = env) { return execFileSync(path.join(RT, 'bin', file), args, { env: e, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }); }
function tmux(sock, ...args) { return execFileSync('tmux', ['-L', sock, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
function fleet(sock, ...sessions) {
  for (const s of sessions) tmux(sock, 'new-session', '-d', '-x', '120', '-y', '30', '-s', s, 'sleep 900');
  socks.push(sock);
}
// A host; with `whisper`, the stub transcriber is this machine's. Its TMPDIR is its own, so
// what the transcriber leaves behind can be looked for.
async function host(name, projects, { whisper = null, extra = {} } = {}) {
  const dir = path.join(T, name), home = path.join(dir, 'home'), p = await port();
  const cfgDir = path.join(home, '.config/ghostfleet'), tmp = path.join(T, `tmp-${name}`);
  fs.mkdirSync(cfgDir, { recursive: true }); fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'local-trust'), 'off\n');
  const lines = [];
  for (const [proj, profile] of projects) { const d = path.join(dir, proj); fs.mkdirSync(d, { recursive: true }); lines.push(`${proj}\t${d}\t${profile}`); }
  fs.writeFileSync(path.join(cfgDir, 'projects'), lines.join('\n') + '\n');
  const e = { ...env, HOME: home, TMPDIR: tmp, GHOSTFLEET_SERVE_CONFIG: path.join(dir, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(dir, 'audit.jsonl'),
    GHOSTFLEET_AT_MAC_FILE: path.join(dir, 'no-keyboard.json'), GHOSTFLEET_CONNECT_DIR: path.join(cfgDir, 'connect'),
    // Turns stay queued: what is proved here is what a POST takes, not the delivery.
    GHOSTFLEET_CONNECT_DISPATCH: 'off',
    ...(whisper ? { CLAUDE_FLEET_WHISPER_BIN: whisper.bin, CLAUDE_FLEET_WHISPER_MODEL: whisper.model } : { CLAUDE_FLEET_WHISPER_BIN: path.join(T, 'no-whisper') }),
    // Kokoro is nowhere unless a row puts it somewhere: the built-in voice is the suite's stub or none.
    CLAUDE_FLEET_KOKORO_DIR: path.join(T, 'no-kokoro'), CLAUDE_FLEET_SPEECH_CACHE: path.join(dir, 'speech'), ...extra };
  cli('fleet-serve', ['init', '--bind', '127.0.0.1', '--port', String(p)], e);
  const c = json(e.GHOSTFLEET_SERVE_CONFIG); c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(e.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c));
  return { name, dir, home, tmp, env: e, base: `http://localhost:${p}`, origin: c.origins[0], config: e.GHOSTFLEET_SERVE_CONFIG,
           store: e.GHOSTFLEET_CONNECT_DIR, log: path.join(dir, 'serve.log'), audit: e.GHOSTFLEET_SERVE_AUDIT,
           // The session's own profile's store, and where every profile's photos went before.
           attach: path.join(home, '.claude-personal/fleet/attach'), oldAttach: path.join(home, '.claude/fleet/attach'), telegram: path.join(cfgDir, 'telegram') };
}
async function start(h) {
  const fd = fs.openSync(h.log, 'a');
  h.kid = spawn('node', [path.join(RT, 'bin/fleet-serve.mjs')], { env: h.env, stdio: ['ignore', fd, fd] }); fs.closeSync(fd); kids.push(h.kid);
  if (!(await until(async () => (await request(h.base, 'GET', '/healthz').catch(() => ({}))).status === 200))) throw new Error(`scratch fleet-serve ${h.name} did not start`);
}
async function phoneOn(h) {
  const code = cli('fleet-serve', ['enroll', 'phone'], h.env).match(/[A-Z0-9]{5}-[A-Z0-9]{5}/)?.[0];
  if (!code) throw new Error('no enrolment code');
  const a = new Authenticator({ rpId: 'localhost', origin: h.base });
  const r = await a.enroll(h.base, code);
  if (r.status !== 200 || !a.token) throw new Error(`enrolment refused: ${r.status} ${r.text}`);
  return a;
}
function pkce() { const verifier = b64u(crypto.randomBytes(32)); return { verifier, challenge: b64u(crypto.createHash('sha256').update(verifier).digest()), state: b64u(crypto.randomBytes(16)) }; }
// AN APP IS CONNECTED TO WHAT THE PICKER OFFERS, so the picker is asked first, as the app's
// page asks it before anyone can tap a session. Asked the moment both daemons answered /healthz,
// authorize can refuse a session the picker would offer a moment later. The paired host's
// registry answer did not come back with it, or did not come back at all (and a host that
// failed one fan-out read is skipped for the next 10 s). The refusal was a 400 nobody read: the
// next line sent an empty code, and what CI reported was the token endpoint's "malformed code",
// in a run of under a second with no row reached. A redirect that still does not come is now
// reported in authorize's own words.
async function connected(phone, base, agent) {
  const k = pkce();
  const q = { client_id: 'toolbox', redirect_uri: REDIRECT, response_type: 'code', code_challenge: k.challenge, code_challenge_method: 'S256', state: k.state };
  let pick = null;
  const offered = await until(async () => {
    pick = await phone.api(base, 'GET', `/api/connect/authorize?${new URLSearchParams({ ...q, all: '1' })}`);
    return (pick.json?.sessions || []).some(s => s.host === (agent.host || '') && s.sock === agent.sock && s.session === agent.session);
  }, 30000);
  if (!offered) throw new Error(`the picker never offered ${agent.host || 'this host'}/${agent.session}: ${pick?.status} ${pick?.text}`);
  const r = await phone.api(base, 'POST', '/api/connect/authorize', { ...q, agent });
  if (!r.json?.redirect) throw new Error(`authorize gave no redirect: ${r.status} ${r.text}`);
  const code = new URL(r.json.redirect).searchParams.get('code');
  const x = await request(base, 'POST', '/api/connect/token',
    { body: { grant_type: 'authorization_code', code, code_verifier: k.verifier, client_id: 'toolbox', redirect_uri: REDIRECT } });
  if (!x.json?.access_token) throw new Error(`no token: ${x.status} ${x.text}`);
  return x.json;
}
const auth = (tok) => (tok ? { authorization: `Bearer ${tok}` } : {});
const err = (r) => r.json?.error ? [r.status, r.json.error.code] : [r.status, r.json?.text ? 'text' : null];
const photo = (base, tok, body) => request(base, 'POST', '/api/connect/attachments', { headers: auth(tok), body });
const hear = (base, tok, buf) => request(base, 'POST', '/api/connect/hear', { headers: auth(tok), body: buf, contentType: 'audio/wav' });
const turn = (base, tok, body) => request(base, 'POST', '/api/connect/turns', { headers: auth(tok), body: { client_msg_id: crypto.randomUUID(), ...body } });
const turns = async (base, tok) => ((await request(base, 'GET', '/api/connect/turns', { headers: auth(tok) })).json?.turns || []).length;

// THE STUB TRANSCRIBER: whisper-cli's arguments, a marker word for every -of, and a line per
// run in `runs` saying when it started and ended and how big its input was, so two runs that
// overlapped can be told from two that queued. `slow` holds each run that many seconds.
function stubWhisper(word) {
  const d = path.join(T, 'whisper'); fs.mkdirSync(d, { recursive: true });
  const bin = path.join(d, 'whisper-cli'), model = path.join(d, 'ggml-stub.bin');
  fs.writeFileSync(model, '');
  fs.writeFileSync(path.join(d, 'say'), `${word}\n`);
  fs.writeFileSync(bin, `#!/bin/sh
C='${d}'
f=; p=
for a in "$@"; do case "$p" in -f) f="$a" ;; esac; p="$a"; done
n=$(wc -c < "$f" | tr -d ' ')
echo "start $n" >> "$C/runs"
s=$(cat "$C/slow" 2>/dev/null); [ -n "$s" ] && sleep "$s"
p=
for a in "$@"; do case "$p" in -of) cat "$C/say" > "$a.txt" ;; esac; p="$a"; done
echo "end $n" >> "$C/runs"
`, { mode: 0o755 });
  return { dir: d, bin, model, runs: () => read(path.join(d, 'runs')).split('\n').filter(Boolean),
           slow: (s) => (s ? fs.writeFileSync(path.join(d, 'slow'), String(s)) : fs.rmSync(path.join(d, 'slow'), { force: true })),
           say: (w) => fs.writeFileSync(path.join(d, 'say'), `${w}\n`) };
}



// ── a voice turn's spoken answer (docs/CONNECT.md §4) ──────────────────────────────────
// A REAL OGG/OPUS, ONE SECOND OF A 330 Hz TONE AT 8 kbps, made once with ffmpeg's libopus and
// kept here: what the owner's speak_cmd writes for Telegram, so the transcoder reads the real
// format and this suite needs no Opus encoder.
const OGG = 'T2dnUwACAAAAAAAAAAAAAAAAAAAAAAIotXIBE09wdXNIZWFkAQE4AYC7AAAAAABPZ2dTAAAAAAAAAAAAAAAAAAABAAAASZW+VAEuT3B1c1RhZ3MGAAAAZmZtcGVnAQAAABQAAABlbmNvZGVyPUxhdmMgbGlib3B1c09nZ1MAAIC7AAAAAAAAAAAAAAIAAADNmDV1MhkSEA4NEREREQ8PDw4OEA0PEQ4ODQ4RDgwNEw0TDQsLCwsMDQsLCwsLCwsLCgsLCwsLCIKINV1Bf8zUxq2VeO2y3X8QbMN3CWC1iAigsdlKl0ox+csl4kDOoo+TYAicjJbMnTI7Rc4dlKGSOzAInIyWzJ0yOjZKhS1tGgicjJbMnTJMUOip3tAInIyWzJ0zbzeNKkSdVf20KwicjJbMnTNvN5rAZlCsiBGACJyMlsydMjtFziCUSvW3MxAInIyWzJ0yO0WFSAD29822mAicjJbMnTJMUOoVdEt5PAicjJbMnTNvLxBZ1tGUKAicjJbMnTNvN5rI6V8zLgicjJbMnTI7Rc39o8VACJyMlsydMjo2e2XUrMMInIyWzJ0yTFDpmvkHNlccCJyMlsydM28vED8fwAicjJbMnTNvN6aj09MPmgicjJbMnTI7Rc4KJu0zXQ2gCJyMlsydMjo2H1rBOawInIyWzJ0yTFEASTnDQAicjJbMnTNvLxDTwSAInIyWzJ0yOkYJdgbgYAictzjApstK1jISx4u/rA5ACJ1fk205Hr+MzwC0dCAInV+TbTQdIgF1pvMInV+TbTQdIgGnGnbgCJ1V6BtXypsYd/FgYqXJTyPGeAidX5NtOR6CNrrfUvQInVXoG1fKmxh31js9liagvj/ICJ1fk205HoI2uu5vYAg3bJQYNggHyM2YCDghuAo+CwSQfN8IOCG4Cj3pvlHIwAg4IbgKPgr+GhJSCDghuAo+F4OndP5ICDghuAo+F4LoHjCbgAg4IbgKPgsErdK3CDghuAo96Z06QkYIOCG4Cj4LBQkfjgg4IbgKPgrdZONVCDghuAo+F2104MAIOCG4Cj4K6ex9Fwg4IbgKPem8GeSACDghuAo+Cu16igEIOCG4Cj4K0FV2CDghuAo+F3PqhL8IOCG4Cj4dvuoVIAg4IbgKPcipzDQwCDghuAo+CwVM5ckIOCG4Cj4K52AfsU9nZ1MABLi8AAAAAAAAAAAAAAMAAAD6TZA/AREIBhsApjyxJF85Tj5D3d8sxA==';
// The owner's speaker, as the Telegram config holds it, written into the HOST'S OWN fake HOME
// through the file the one loader reads (lib/voice.mjs settings): '' for none.
function speaker(h, cmd) {
  fs.mkdirSync(h.telegram, { recursive: true });
  fs.writeFileSync(path.join(h.telegram, 'config.json'), JSON.stringify(cmd ? { speak_cmd: cmd } : {}));
}
// A speak_cmd that writes the Ogg above, after `wait` seconds, and keeps what it was asked to
// say in `said` (outside every host dir, so the rows about the host's files stay honest).
const stubSpeak = (wait = 0) => `${wait ? `sleep ${wait}; ` : ''}cat > '${T}/said'; cp '${T}/voice.ogg' "$1"`;
// THE HOOK'S HALF OF A TURN, written as the Stop hook writes it: the answer beside the turn.
function answer(h, tid, id, text) {
  const f = path.join(h.store, 'turns', tid, `${id}.reply.json`);
  fs.writeFileSync(`${f}.tmp`, JSON.stringify({ state: 'answered', text, at: Math.floor(Date.now() / 1000) }));
  fs.renameSync(`${f}.tmp`, f);
}
// The turn once it is over, through whichever base and prefix the app uses.
async function over(base, tok, id, prefix = '') {
  let t = null;
  for (let i = 0; i < 12; i++) {
    t = (await request(base, 'GET', `${prefix}/api/connect/turns/${id}?wait=10`, { headers: auth(tok) })).json?.turn || t;
    if (t && ['answered', 'failed'].includes(t.state)) return t;
  }
  return t;
}
// What a player reads from the clip: ffprobe where there is one, afinfo on a Mac without it.
function probe(buf) {
  const f = path.join(T, `probe-${crypto.randomBytes(4).toString('hex')}.m4a`);
  fs.writeFileSync(f, buf);
  try {
    try {
      const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels:format=duration', '-of', 'json', f], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }));
      return { codec: j.streams?.[0]?.codec_name, channels: j.streams?.[0]?.channels, s: Math.round(Number(j.format?.duration) * 10) / 10 };
    } catch (e) { if (e.code !== 'ENOENT') return { error: 'ffprobe could not read it' }; }
    const o = execFileSync('afinfo', [f], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
    return { codec: /\baac\b/.test(o) ? 'aac' : 'other', channels: Number((o.match(/(\d+) ch,/) || [])[1]),
             s: Math.round(Number((o.match(/estimated duration: ([\d.]+)/) || [])[1]) * 10) / 10 };
  } catch { return { error: 'no ffprobe and no afinfo' }; } finally { fs.rmSync(f, { force: true }); }
}
// THE BUILT-IN VOICE'S STAND-IN: Kokoro's worker on the same pipe (lib/speech.mjs), writing each
// sentence as a 24 kHz mono 16-bit WAV of a tone, 40 ms a character, and logging what it was
// given. The model files are there at the stand-in pins, so status() says ready.
function stubKokoro() {
  const d = path.join(T, 'kokoro'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'kokoro-v1.0.onnx'), 'model'); fs.writeFileSync(path.join(d, 'voices-v1.0.bin'), 'voices');
  const log = path.join(T, 'kokoro.log'), worker = path.join(d, 'worker.mjs');
  fs.writeFileSync(worker, `#!/usr/bin/env node
import fs from 'node:fs'; import readline from 'node:readline';
console.log(JSON.stringify({ ready: true }));
for await (const l of readline.createInterface({ input: process.stdin })) {
  const j = JSON.parse(l), n = j.text.length * 40 * 24, d = Buffer.alloc(n * 2), h = Buffer.alloc(44);
  for (let i = 0; i < n; i++) d.writeInt16LE(Math.round(6000 * Math.sin(i * 2 * Math.PI * 220 / 24000)), i * 2);
  h.write('RIFF', 0); h.writeUInt32LE(36 + d.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(d.length, 40);
  fs.writeFileSync(j.out + '.part', Buffer.concat([h, d])); fs.renameSync(j.out + '.part', j.out);
  fs.appendFileSync(${JSON.stringify(log)}, j.voice + ' ' + j.text.length + '\\n');
  console.log(JSON.stringify({ id: j.id, ok: true, ms: 1, audio_ms: j.text.length * 40 }));
}
`, { mode: 0o755 });
  return { env: { CLAUDE_FLEET_KOKORO_DIR: d, CLAUDE_FLEET_KOKORO_PYTHON: worker,
                  CLAUDE_FLEET_KOKORO_PINS: JSON.stringify({ model: { name: 'kokoro-v1.0.onnx', size: 5 }, voices: { name: 'voices-v1.0.bin', size: 6 } }) },
           runs: () => read(log).split('\n').filter(Boolean) };
}

try {
  for (const d of ['bin', 'mcp', 'lib', 'hooks', 'mods', 'web', 'tmux']) if (fs.existsSync(path.join(SRC, d))) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
  env = { ...process.env, TMUX: '', PATH: `${RT}/bin:${process.env.PATH}`, CLAUDE_FLEET_NOTIFIER: 'off', CLAUDE_FLEET_AWAKE: 'off' };
  for (const key of Object.keys(env)) if (/^(CLAUDE_|CODEX_|GHOSTFLEET_|XDG_)/.test(key) && !['CLAUDE_FLEET_NOTIFIER', 'CLAUDE_FLEET_AWAKE'].includes(key)) delete env[key];
  delete env.CLAUDECODE;
  env.TMUX_TMPDIR = path.join(T, 'tmux'); fs.mkdirSync(env.TMUX_TMPDIR, { mode: 0o700 });
  const WORD = `quillmark${crypto.randomBytes(4).toString('hex')}`;
  const W = stubWhisper(WORD);

  if (mode === 'local') {
    const h = await host('billing-svc', [['acme-web', 'personal']], { whisper: W });
    fleet('cf-personal-acme-web', 'master', 'api-fix');
    cli('fleet-connect', ['client', 'add', 'toolbox', '--name', 'Toolbox', '--redirect', REDIRECT], h.env);
    await start(h);
    const phone = await phoneOn(h);
    const agent = { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' };
    const x = await connected(phone, h.base, agent), tok = x.access_token, tid = () => json(path.join(h.store, 'tokens.json')).tokens.find(t => t.agent.session === 'api-fix')?.id;
    const TID = tid();
    const dirOf = path.join(h.attach, 'cf-personal-acme-web.api-fix');
    const recOf = (t, id) => path.join(h.store, 'attachments', t, `${id}.json`);

    // ── POST /api/connect/attachments ──
    const t0 = Date.now();
    const j = await photo(h.base, tok, { kind: 'photo', mime: 'image/jpeg', data: JPG });
    const life = Date.parse(j.json?.expires_at || '') - t0;
    is('a JPEG is 201 with an att_ id, its stored size and a 24 h life', [201, true, Buffer.from(JPG, 'base64').length, true],
       [j.status, /^att_[A-Za-z0-9_-]{22}$/.test(j.json?.id || ''), j.json?.bytes, life > 24 * 3600e3 - 60e3 && life <= 24 * 3600e3 + 5e3]);
    const JID = j.json?.id;
    const jrec = json(recOf(TID, JID));
    is('...stored by lib/attach.mjs in the session\'s attachment dir, where the phone\'s go', [dirOf, true],
       [path.dirname(jrec?.path || ''), fs.existsSync(jrec?.path || '/nonexistent')]);
    is('...under the session\'s own profile, and nothing in the server\'s default one', false, fs.existsSync(h.oldAttach));
    is('...and the app is given no path', false, JSON.stringify(j.json).includes(dirOf));
    is('...audited as a mutation, by size, never by content', ['connect_attach', 'api-fix', true],
       (() => { const r = read(h.audit).split('\n').filter(Boolean).map(l => JSON.parse(l)).find(r => r.verb === 'connect_attach'); return [r?.verb, r?.subject, /\d+ bytes/.test(r?.output || '')]; })());
    is('a PNG is 201', 201, (await photo(h.base, tok, { kind: 'photo', mime: 'image/png', data: PNG })).status);
    const wp = await photo(h.base, tok, { kind: 'photo', mime: 'image/webp', data: WEBP });
    is('a WebP is 201, kept as a .webp', [201, '.webp'], [wp.status, path.extname(json(recOf(TID, wp.json?.id))?.path || '')]);
    is('kind other than photo is 400 bad_request', [400, 'bad_request'], err(await photo(h.base, tok, { kind: 'video', mime: 'image/png', data: PNG })));
    is('a mime not listed is 415 bad_type', [415, 'bad_type'], err(await photo(h.base, tok, { kind: 'photo', mime: 'image/gif', data: PNG })));
    is('bytes that are not the declared type are 415 bad_type (sniffed)', [415, 'bad_type'], err(await photo(h.base, tok, { kind: 'photo', mime: 'image/jpeg', data: PNG })));
    is('markup sent as a photo is 415 bad_type', [415, 'bad_type'],
       err(await photo(h.base, tok, { kind: 'photo', mime: 'image/png', data: Buffer.from('<svg onload=x>').toString('base64') })));
    is('a data: prefix is 400 bad_request', [400, 'bad_request'], err(await photo(h.base, tok, { kind: 'photo', mime: 'image/png', data: `data:image/png;base64,${PNG}` })));
    const over6 = await photo(h.base, tok, { kind: 'photo', mime: 'image/png', data: bigPng(MB6) });
    is('a photo over 6 MB decoded is 413 too_large, naming the cap in limit_bytes', [413, 'too_large', MB6, true],
       [over6.status, over6.json?.error?.code, over6.json?.error?.limit_bytes, /6 MB/.test(over6.json?.error?.message || '')]);
    const over9 = await request(h.base, 'POST', '/api/connect/attachments', { headers: auth(tok), body: Buffer.alloc(MB9 + 1024, 0x20), contentType: 'application/json' });
    is('a body over 9 MB is 413 too_large, limit_bytes the 9 MB', [413, 'too_large', MB9], [over9.status, over9.json?.error?.code, over9.json?.error?.limit_bytes]);
    is('no token is 401 auth_revoked', [401, 'auth_revoked'], err(await photo(h.base, '', { kind: 'photo', mime: 'image/png', data: PNG })));
    is('GET is 405', 405, (await request(h.base, 'GET', '/api/connect/attachments', { headers: auth(tok) })).status);

    // ── the ids a turn names ──
    const n0 = await turns(h.base, tok);
    const ok = await turn(h.base, tok, { text: '', attachments: [JID] });
    is('a turn with a photo and no words is taken', [202, 'queued'], [ok.status, ok.json?.turn?.state]);
    is('...and with neither it is 400', [400, 'bad_request'], err(await turn(h.base, tok, { text: '', attachments: [] })));
    is('five ids are 400 bad_request', [400, 'bad_request'], err(await turn(h.base, tok, { text: 'x', attachments: [JID, JID, JID, JID, JID] })));
    const n1 = await turns(h.base, tok);
    const unk = await turn(h.base, tok, { text: 'look', attachments: [JID, 'att_AAAAAAAAAAAAAAAAAAAAAA'] });
    is('an unknown id is 410 attachment_expired, and nothing is queued', [410, 'attachment_expired', n1], [unk.status, unk.json?.error?.code, await turns(h.base, tok)]);
    is('...the one turn before it was queued once', n0 + 1, n1);
    // Another token of the SAME app, for the same session.
    const tok2 = (await connected(phone, h.base, agent)).access_token;
    is('another token of the same app is 410 for this token\'s id', [410, 'attachment_expired'], err(await turn(h.base, tok2, { text: 'x', attachments: [JID] })));
    // 24 hours on: the record says so.
    const p2 = await photo(h.base, tok, { kind: 'photo', mime: 'image/png', data: PNG }), EID = p2.json?.id;
    // Null-safe from here on: a tree without the route stores nothing, and its rows must still be
    // reached and judged red rather than end the run.
    const erec = json(recOf(TID, EID)) || {};
    try { fs.writeFileSync(recOf(TID, EID), JSON.stringify({ ...erec, created: erec.created - 25 * 3600e3, expires: Date.now() - 3600e3 })); } catch {}
    is('an id past its 24 h is 410, and its file is deleted', [410, 'attachment_expired', false, false],
       [...err(await turn(h.base, tok, { text: 'x', attachments: [EID] })), fs.existsSync(erec.path || '/'), fs.existsSync(recOf(TID, EID))]);
    // The quota took the file.
    const p3 = await photo(h.base, tok, { kind: 'photo', mime: 'image/png', data: PNG }), QID = p3.json?.id;
    fs.rmSync(json(recOf(TID, QID))?.path || path.join(T, 'none'), { force: true });
    is('an id whose file the quota dropped is 410', [410, 'attachment_expired'], err(await turn(h.base, tok, { text: 'x', attachments: [QID] })));
    // WHERE A RECORD'S FILE MAY BE (lib/connect-media.mjs storedPath). `plant` writes a file and a
    // record of this token's that names it, as an earlier version or a bad edit would have left it.
    const plant = (dir, agentOf, { past = false } = {}) => {
      const id = `att_${b64u(crypto.randomBytes(16))}`, f = path.join(dir, `${crypto.randomBytes(8).toString('hex')}.png`);
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, Buffer.from(PNG, 'base64'));
      fs.mkdirSync(path.dirname(recOf(TID, id)), { recursive: true });
      fs.writeFileSync(recOf(TID, id), JSON.stringify({ id, token: TID, agent: agentOf, path: f, bytes: 1, created: Date.now(), expires: Date.now() + (past ? -1000 : 3600e3) }));
      return { id, f };
    };
    const ME = { sock: 'cf-personal-acme-web', session: 'api-fix' }, MINE = { ...ME, profile: 'personal' };
    const oldDir = path.join(h.oldAttach, 'cf-personal-acme-web.api-fix');
    const old = plant(oldDir, ME);
    is('a photo an earlier version stored in the default profile is still taken by a turn', 202, (await turn(h.base, tok, { text: 'x', attachments: [old.id] })).status);
    const oldPast = plant(oldDir, ME, { past: true });
    is('...and is deleted from there at its 24 h, the live one beside it left', [410, false, true],
       [(await turn(h.base, tok, { text: 'x', attachments: [oldPast.id] })).status, fs.existsSync(oldPast.f), fs.existsSync(old.f)]);
    // Another session's file, by its path: in the other profile, in this one, and in a profile whose
    // name walks. None is handed to a turn, and none is deleted when the record's time is up.
    for (const [what, dir, who] of [
      ['a session of the other profile', path.join(h.oldAttach, 'cf-acme-api.master'), MINE],
      ['a session of the other profile, in a record that says it is of that profile', path.join(h.oldAttach, 'cf-acme-api.master'), { ...ME, profile: 'work' }],
      ['this session\'s old folder, in a record of this profile', oldDir, MINE],
      ['another session of this profile', path.join(h.attach, 'cf-personal-acme-web.master'), MINE],
      ['a profile whose name is a path', oldDir, { ...ME, profile: 'x/../.claude' }],
    ]) {
      const live = plant(dir, who), past = plant(dir, who, { past: true });
      is(`a record naming a file of ${what} is 410, and that file is never deleted`, [410, 410, true, true],
         [(await turn(h.base, tok, { text: 'x', attachments: [live.id] })).status, (await turn(h.base, tok, { text: 'x', attachments: [past.id] })).status,
          fs.existsSync(live.f), fs.existsSync(past.f)]);
      for (const x of [live, past]) { fs.rmSync(x.f, { force: true }); fs.rmSync(recOf(TID, x.id), { force: true }); }
    }
    // RENAMED: fleet-rename moves the session's whole folder. The record outlives the move, so the
    // photo still goes at its time, from the new folder, and nothing else in it does.
    const mv = await photo(h.base, tok, { kind: 'photo', mime: 'image/png', data: PNG }), MID = mv.json?.id, mrec = json(recOf(TID, MID)) || {};
    const newDir = path.join(h.attach, 'cf-personal-acme-web.api-fix-2'), moved = path.join(newDir, path.basename(mrec.path || 'none'));
    try { fs.renameSync(dirOf, newDir); } catch {}
    const stays = path.join(newDir, 'ffffffffffffffff.png'); fs.mkdirSync(newDir, { recursive: true }); fs.writeFileSync(stays, 'x');
    is('a photo whose session was renamed is no turn\'s under the old name', 410, (await turn(h.base, tok, { text: 'x', attachments: [MID] })).status);
    is('...and is still there with its record until its time', [true, true], [fs.existsSync(moved), fs.existsSync(recOf(TID, MID))]);
    try { fs.writeFileSync(recOf(TID, MID), JSON.stringify({ ...mrec, expires: Date.now() - 1000 })); } catch {}
    await turn(h.base, tok, { text: 'x', attachments: [MID] });
    is('...when it is deleted from the new folder, and only it', [false, false, true], [fs.existsSync(moved), fs.existsSync(recOf(TID, MID)), fs.existsSync(stays)]);
    fs.rmSync(stays, { force: true });
    try { fs.renameSync(newDir, dirOf); } catch {}
    // Revoked: the files go with the token, and a NEW token of the same app cannot reach them.
    const kept = json(recOf(TID, JID))?.path || '/';
    cli('fleet-connect', ['revoke', TID], h.env);
    const tok3 = (await connected(phone, h.base, agent)).access_token;
    is('after revoke, its photos are deleted from the store and the index', [false, false], [fs.existsSync(kept), fs.existsSync(path.join(h.store, 'attachments', TID))]);
    is('...and the one stored in the default profile before with them', false, fs.existsSync(old.f));
    is('...and a new token of the same app is 410 for the old id', [410, 'attachment_expired'], err(await turn(h.base, tok3, { text: 'x', attachments: [JID] })));
    // Signed out by the app itself.
    const so = await photo(h.base, tok3, { kind: 'photo', mime: 'image/png', data: PNG });
    const T3 = (json(path.join(h.store, 'tokens.json'))?.tokens || []).find(t => fs.existsSync(recOf(t.id, so.json?.id)))?.id;
    const soPath = T3 ? json(recOf(T3, so.json?.id))?.path : undefined;
    const del = await request(h.base, 'DELETE', '/api/connect/token', { headers: auth(tok3) });
    is('after the app signs out, its photos are deleted too', [204, false], [del.status, fs.existsSync(soPath || '/nonexistent')]);

    // ── POST /api/connect/hear ──
    const MARK = crypto.randomBytes(48);
    const before = W.runs().length;
    const hv = await hear(h.base, tok2, wav(1, { mark: MARK }));
    is('a 16 kHz mono 16-bit WAV is 200 with the words', [200, WORD], [hv.status, hv.json?.text]);
    is('...heard by one whisper run', ['start', 'end'], W.runs().slice(before).map(l => l.split(' ')[0]));
    W.say('[BLANK_AUDIO]');
    const quiet = await hear(h.base, tok2, wav(1));
    W.say(WORD);
    is('nothing heard is 200 with ""', [200, ''], [quiet.status, quiet.json?.text]);
    is('8 kHz is 415 bad_type', [415, 'bad_type'], err(await hear(h.base, tok2, wav(1, { rate: 8000 }))));
    is('stereo is 415 bad_type', [415, 'bad_type'], err(await hear(h.base, tok2, wav(1, { channels: 2 }))));
    is('8-bit is 415 bad_type', [415, 'bad_type'], err(await hear(h.base, tok2, wav(1, { bits: 8 }))));
    is('bytes that are not a WAV are 415 bad_type', [415, 'bad_type'], err(await hear(h.base, tok2, Buffer.from('{"not":"audio"}'.repeat(10)))));
    const ten = await hear(h.base, tok2, wav(HEAR_S));
    // One word heard in ten minutes is what heard() flags as possibly cut off: the word is there.
    is('a note of exactly ten minutes is 200, heard', [200, true], [ten.status, (ten.json?.text || '').includes(WORD)]);
    const long = await hear(h.base, tok2, wav(HEAR_S + 0.1));
    is('a note over 600 s that fits the byte cap is 413 by its length', [413, 'too_large', HEAR_CAP, true],
       [long.status, long.json?.error?.code, long.json?.error?.limit_bytes, /600 s/.test(long.json?.error?.message || '')]);
    const huge = await hear(h.base, tok2, wav(HEAR_S + 1));
    is('a body of 601 s of WAV is 413 too_large', [413, 'too_large', HEAR_CAP], [huge.status, huge.json?.error?.code, huge.json?.error?.limit_bytes]);
    is('no token is 401 auth_revoked', [401, 'auth_revoked'], err(await hear(h.base, '', wav(1))));
    is('GET is 405', 405, (await request(h.base, 'GET', '/api/connect/hear', { headers: auth(tok2) })).status);
    // One at a time per token: the second while the first is being heard.
    W.slow(2);
    const first = hear(h.base, tok2, wav(1));
    await until(() => W.runs().filter(l => l.startsWith('start')).length > W.runs().filter(l => l.startsWith('end')).length, 5000);
    const second = await hear(h.base, tok2, wav(1));
    const tok4 = (await connected(phone, h.base, agent)).access_token;
    const other = hear(h.base, tok4, wav(1));
    is('a second note from the same token while one is heard is 429 rate_limited, retryable', [429, 'rate_limited', true],
       [second.status, second.json?.error?.code, second.json?.error?.retryable]);
    const [f1, o1] = await Promise.all([first, other]);
    is('...the first is heard, and another token\'s note at the same time is too', [200, 200], [f1.status, o1.status]);
    W.slow(0);

    // NOTHING KEPT: the words and the audio's own bytes are nowhere under the host (its fleet
    // dir, connect dir, serve log, audit) or its temp dir, and whisper's temp dirs are gone.
    is('after a hear, the words are in no file of the host or its temp dir', [[], []], [holds(h.dir, WORD), holds(h.tmp, WORD)]);
    is('...nor the audio\'s bytes', [[], []], [holds(h.dir, MARK), holds(h.tmp, MARK)]);
    is('...and no transcriber temp dir is left', [], fs.readdirSync(h.tmp).filter(n => n.startsWith('gf-hear-')));

    // THE SAME FUNCTION AS THE PHONE'S. A note from the app sent while the phone's is being
    // heard waits for it: one queue, one whisper run each, never two at once.
    W.slow(2);
    const mark0 = W.runs().length;
    const ph = phone.api(h.base, 'POST', '/api/voice/hear', wav(1), { contentType: 'audio/wav' });
    await until(() => W.runs().length > mark0, 5000);
    const ap = await hear(h.base, tok4, wav(2));
    const pr = await ph;
    W.slow(0);
    const seq = W.runs().slice(mark0).map(l => l.split(' ')[0] + ' ' + (Number(l.split(' ')[1]) < 50000 ? 'phone' : 'app'));
    is('the phone\'s /api/voice/hear and the app\'s hear share one queue and one whisper call', [200, 200, ['start phone', 'end phone', 'start app', 'end app']],
       [pr.status, ap.status, seq]);
    // ...and in the source: one transcribeAsync call site, reached from both routes through heard().
    const src = read(path.join(RT, 'bin/fleet-serve.mjs'));
    const fn = (name) => (src.match(new RegExp(`\\nasync function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`)) || [''])[0];
    is('fleet-serve has one transcriber call, and both hear routes go through heard()', [1, true, true, 0],
       [(src.match(/transcribeAsync\(/g) || []).length, /await heard\(body\)/.test(fn('hear')), /await heard\(wav\)/.test(fn('connectHear')),
        (fn('connectHear').match(/jarvis\.\w+\(|transcribeAsync|execFile|spawn\(/g) || []).length]);

    // No transcriber on this machine: 503 no_transcriber, not retryable.
    const nw = await host('scratch', [['acme-web', 'personal']]);
    cli('fleet-connect', ['client', 'add', 'toolbox', '--name', 'Toolbox', '--redirect', REDIRECT], nw.env);
    await start(nw);
    const tokN = (await connected(await phoneOn(nw), nw.base, agent)).access_token;
    const no = await hear(nw.base, tokN, wav(1));
    is('with no whisper here, 503 no_transcriber, not retryable', [503, 'no_transcriber', false], [no.status, no.json?.error?.code, no.json?.error?.retryable]);
  } else if (mode === 'pair') {
    // The phone signs in on the box; the agent and its whisper are on the paired machine.
    const box = await host('scratch', [['scratch', 'personal']]);
    const ah = await host('billing-svc', [['acme-web', 'personal']], { whisper: W });
    fleet('cf-personal-acme-web', 'master', 'api-fix');
    cli('fleet-connect', ['client', 'add', 'toolbox', '--name', 'Toolbox', '--redirect', REDIRECT], ah.env);
    const P = await import(pathToFileURL(path.join(RT, 'lib/peers.mjs')));
    const shared = { id: crypto.randomUUID(), created: Math.floor(Date.now() / 1000) };
    const boxToAh = crypto.randomBytes(32).toString('hex'), ahToBox = crypto.randomBytes(32).toString('hex');
    P.savePeers(P.peersFile(box.config), { self: 'scratch', peers: [{ ...shared, key: 'billing-svc', label: 'billing-svc', url: ah.base, out: boxToAh, in: ahToBox }] });
    P.savePeers(P.peersFile(ah.config), { self: 'billing-svc', peers: [{ ...shared, key: 'scratch', label: 'scratch', url: box.base, out: ahToBox, in: boxToAh }] });
    await start(box); await start(ah);
    const phone = await phoneOn(box);
    const x = await connected(phone, box.base, { host: 'billing-svc', sock: 'cf-personal-acme-web', session: 'api-fix' });
    const tok = x.access_token, B = x.base_url;
    is('the app is addressed through the box', `${box.origin}/host/billing-svc`, B);
    const via = (p) => `/host/billing-svc${p}`;

    const pv = await request(box.base, 'POST', via('/api/connect/attachments'), { headers: auth(tok), body: { kind: 'photo', mime: 'image/png', data: PNG } });
    const TID = json(path.join(ah.store, 'tokens.json')).tokens[0]?.id;
    const rec = json(path.join(ah.store, 'attachments', TID || '-', `${pv.json?.id}.json`));
    is('a photo through the box is 201, stored on the agent\'s machine', [201, true], [pv.status, fs.existsSync(rec?.path || '/nonexistent')]);
    is('...and the box keeps no copy and no record', [[], [], false],
       [holds(box.dir, Buffer.from(PNG, 'base64')), holds(box.dir, PNG), fs.existsSync(path.join(box.store, 'attachments'))]);
    const tv = await request(box.base, 'POST', via('/api/connect/turns'), { headers: auth(tok), body: { client_msg_id: crypto.randomUUID(), text: '', attachments: [pv.json?.id] } });
    is('...and a turn through the box may name it', 202, tv.status);
    is('a type the agent\'s machine refuses comes back through the box as 415 bad_type', [415, 'bad_type'],
       err(await request(box.base, 'POST', via('/api/connect/attachments'), { headers: auth(tok), body: { kind: 'photo', mime: 'image/jpeg', data: PNG } })));
    // OVER THE 1 MB a signed request is held to: the hop's own cap is sized for these two.
    const big = noisePng(820);
    const pb = await request(box.base, 'POST', via('/api/connect/attachments'), { headers: auth(tok), body: { kind: 'photo', mime: 'image/png', data: big.toString('base64') } });
    is('a 2 MB photo through the box is 201: the signed hop carries it', [true, 201], [big.length > 2e6, pb.status]);
    const nb = await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(HEAR_S), contentType: 'audio/wav' });
    is('...and so is a ten-minute note, 25.6 MB as base64, heard there', [200, true], [nb.status, (nb.json?.text || '').includes(WORD)]);
    const hv = await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(1), contentType: 'audio/wav' });
    is('a voice note through the box is heard on the agent\'s machine', [200, WORD], [hv.status, hv.json?.text]);
    is('...and the box keeps neither the words nor the audio', [[], []], [holds(box.dir, WORD), holds(box.tmp, WORD)]);
    is('8 kHz through the box is 415 bad_type, from the agent\'s machine', [415, 'bad_type'],
       err(await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(1, { rate: 8000 }), contentType: 'audio/wav' })));

    // ONE SIGNED HOP, and each route's own cap behind it.
    const peerBox = P.loadPeers(P.peersFile(box.config)).peers[0];
    const hop = (envelope) => P.peerRequest(peerBox, { method: 'POST', pathq: '/api/connect/hop', body: { query: '', bearer: tok, ...envelope }, onBehalf: 'connect', timeout: 30000 });
    const sp = await hop({ method: 'POST', path: '/api/connect/attachments', body: { kind: 'photo', mime: 'image/png', data: PNG } });
    is('a signed hop carrying a photo is served on the agent\'s machine', 201, sp.status);
    is('a hop that names another host is refused, not forwarded', 403,
       (await hop({ method: 'POST', path: '/host/scratch/api/connect/attachments', body: { kind: 'photo', mime: 'image/png', data: PNG } })).status);
    const fat = await hop({ method: 'POST', path: '/api/connect/turns', body: { client_msg_id: crypto.randomUUID(), text: 'x', context: { pad: 'y'.repeat(40 * 1024) } } });
    is('a turn carried by the hop is still held to 32 KB', [413, 'too_large', 32 * 1024], [fat.status, fat.json?.error?.code, fat.json?.error?.limit_bytes]);
    const stranger = await request(ah.base, 'POST', '/api/connect/hop', { body: { method: 'POST', path: '/api/connect/attachments', bearer: tok, body: { data: 'A'.repeat(2 * 1024 * 1024) } },
      headers: { 'x-fleet-pair': crypto.randomUUID(), 'x-fleet-pair-ts': String(Math.floor(Date.now() / 1000)), 'x-fleet-pair-nonce': b64u(crypto.randomBytes(18)), 'x-fleet-pair-sig': crypto.randomBytes(32).toString('hex') } });
    is('a big hop from a pairing the machine does not hold is held to 1 MB', 413, stranger.status);
    // THE NOTE-SIZED HOP CARRIES A NOTE AND NOTHING ELSE. It asks for its cap in the signed path;
    // every other hop keeps the photo's, and every other signed request its 1 MB.
    is('another signed path that says for=hear is still held to 1 MB', 413,
       (await P.peerRequest(peerBox, { method: 'POST', pathq: '/api/connect/revoke?for=hear', body: { pad: 'y'.repeat(2 * 1024 * 1024) }, onBehalf: 'connect', timeout: 30000 })).status);
    // A REFUSED BODY IS DRAINED, so the connection it came on is good for the next request. Node
    // keeps that socket alive, and the request below goes out on it: with the rest of the 2 MB
    // left paused on the server, it was never read and waited out its whole timeout (status 0).
    const hopFor = (envelope, q = '?for=hear', timeout = 30000) => P.peerRequest(peerBox, { method: 'POST', pathq: `/api/connect/hop${q}`, body: { query: '', bearer: tok, ...envelope }, onBehalf: 'connect', timeout });
    const t0 = Date.now();
    is('...and the next signed request on that kept-alive connection is answered: a hop sized for a note that carries a turn is 400',
       [400, 'bad_request', true],
       [...err(await hopFor({ method: 'POST', path: '/api/connect/turns', body: { client_msg_id: crypto.randomUUID(), text: 'x' } }, '?for=hear', 8000)), Date.now() - t0 < 5000]);
    const note12 = wav(400).toString('base64');
    is('...and one that carries a photo-route body of 12 MB is refused too', true,
       [400, 413].includes((await hopFor({ method: 'POST', path: '/api/connect/attachments', body: { kind: 'photo', mime: 'image/png', data: note12 } })).status));
    is('a hop that does not ask for the note\'s cap is held to the photo\'s (9 MB and the envelope)', 413,
       (await hopFor({ method: 'POST', path: '/api/connect/hear', body: { wav: note12 } }, '')).status);


    // THE FORWARD TIMEOUT grows with the body (attachForwardTimeout), and a note's adds the
    // time whisper is given for it, so neither is cut off at the turn's 40 s.
    const S0 = await import(pathToFileURL(path.join(RT, 'bin/fleet-serve.mjs')));
    const S = { attachForwardTimeout: S0.attachForwardTimeout, connectForwardTimeout: S0.connectForwardTimeout || (() => null) };
    const J = await import(pathToFileURL(path.join(RT, 'lib/jarvis.mjs')));
    const b64of6 = Math.ceil(MB6 / 3) * 4, note = wav(HEAR_S);
    is('the hop waits 40 s for a turn, the photo\'s own time for a photo, transfer plus hearing for a note',
       [40000, 40000, S.attachForwardTimeout(b64of6), S.attachForwardTimeout(Math.ceil(note.length / 3) * 4) + J.hearTimeout(note), true],
       [S.connectForwardTimeout('/api/connect/turns', {}), S.connectForwardTimeout('/api/connect/attachments', { data: PNG }),
        S.connectForwardTimeout('/api/connect/attachments', { data: 'A'.repeat(b64of6) }), S.connectForwardTimeout('/api/connect/hear', note),
        S.connectForwardTimeout('/api/connect/hear', note) > 120000]);
    // ...and that ceiling is bounded: a ten-minute note gets its transfer and whisper's own
    // budget, about 13 minutes, and never the request timeout's 20 (srv.requestTimeout).
    is('a ten-minute note\'s hop waits under the 20 minutes a request may take', true,
       S.connectForwardTimeout('/api/connect/hear', note) < 20 * 60 * 1000);

    // THE BOX ENFORCES THE CAPS ITSELF. With the agent's machine gone, an oversize photo or note
    // is still 413 (decided at the box), while one that fits is 503 agent_offline (forwarded).
    ah.kid.kill('SIGTERM'); await until(() => ah.kid.exitCode !== null || ah.kid.signalCode !== null, 5000);
    const off = await request(box.base, 'POST', via('/api/connect/attachments'), { headers: auth(tok), body: { kind: 'photo', mime: 'image/png', data: PNG } });
    is('with the agent\'s machine down, a photo that fits is 503 agent_offline', [503, 'agent_offline'], err(off));
    const b6 = await request(box.base, 'POST', via('/api/connect/attachments'), { headers: auth(tok), body: { kind: 'photo', mime: 'image/png', data: bigPng(MB6) } });
    is('...one over 6 MB decoded is 413 at the box', [413, 'too_large', MB6], [b6.status, b6.json?.error?.code, b6.json?.error?.limit_bytes]);
    const b9 = await request(box.base, 'POST', via('/api/connect/attachments'), { headers: auth(tok), body: Buffer.alloc(MB9 + 1024, 0x20), contentType: 'application/json' });
    is('...a body over 9 MB is 413 at the box', [413, 'too_large', MB9], [b9.status, b9.json?.error?.code, b9.json?.error?.limit_bytes]);
    const l6 = await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(HEAR_S + 0.1), contentType: 'audio/wav' });
    is('...a note over 600 s is 413 at the box', [413, 'too_large', HEAR_CAP], [l6.status, l6.json?.error?.code, l6.json?.error?.limit_bytes]);
    const l7 = await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(HEAR_S + 1), contentType: 'audio/wav' });
    is('...and so is a body of 601 s of WAV', [413, 'too_large'], err(l7));
    const l8 = await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(HEAR_S), contentType: 'audio/wav' });
    is('...while ten minutes passes the box and is forwarded: 503 agent_offline', [503, 'agent_offline'], err(l8));
    const n1 = await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(1), contentType: 'audio/wav' });
    is('...while a note that fits is forwarded, and finds the machine down: 503 agent_offline', [503, 'agent_offline'], err(n1));
  } else if (mode === 'voice') {
    // A VOICE TURN ANSWERED OUT LOUD, on the agent's own machine. `hold` keeps the dispatcher
    // from handing anything to a session (there is none to answer): the rows write the answer
    // where the Stop hook writes it, and everything from there is the server's own.
    fs.writeFileSync(path.join(T, 'voice.ogg'), Buffer.from(OGG, 'base64'));
    const K = stubKokoro();
    const VOICE = { GHOSTFLEET_CONNECT_DISPATCH: 'hold', GHOSTFLEET_CONNECT_TICK_MS: '200', GHOSTFLEET_TELEGRAM_SPEAK_TIMEOUT: '4' };
    const h = await host('billing-svc', [['acme-web', 'personal']], { extra: { ...VOICE, ...K.env } });
    fleet('cf-personal-acme-web', 'master', 'api-fix');
    cli('fleet-connect', ['client', 'add', 'toolbox', '--name', 'Toolbox', '--redirect', REDIRECT], h.env);
    await start(h);
    const phone = await phoneOn(h);
    const agent = { host: '', sock: 'cf-personal-acme-web', session: 'api-fix' };
    const ids = (hh) => (json(path.join(hh.store, 'tokens.json'))?.tokens || []).map(t => t.id);
    const mint = async (hh, ph) => { const b = ids(hh), tk = (await connected(ph, hh.base, agent)).access_token; return { tok: tk, tid: ids(hh).find(i => !b.includes(i)) }; };
    const rec = (hh, tid, id) => json(path.join(hh.store, 'turns', tid || '-', `${id}.json`)) || {};
    const clip = (base, tok, id, headers = {}, prefix = '') => request(base, 'GET', `${prefix}/api/connect/audio/${id}`, { headers: { ...auth(tok), ...headers } });
    const stored = (hh, tid, id) => { try { return fs.readFileSync(path.join(hh.store, 'audio', tid, `${id}.m4a`)); } catch { return Buffer.alloc(0); } };
    const tlog = () => read(path.join(h.store, 'turns', 'log'));
    const A = await mint(h, phone);

    // ── the field ──
    for (const [label, v] of [['"yes"', 'yes'], ['1', 1], ['null', null]])
      is(`voice ${label} is 400 bad_request: it is true or false`, [400, 'bad_request'], err(await turn(h.base, A.tok, { text: 'x', voice: v })));
    const plain = await turn(h.base, A.tok, { text: 'no voice here', voice: false }), PID = plain.json?.turn?.id;
    is('voice false is taken, and the record does not say voice', [202, false], [plain.status, 'voice' in rec(h, A.tid, PID)]);
    answer(h, A.tid, PID, 'Plain answer.');
    const pt = await over(h.base, A.tok, PID);
    is('a turn without voice is answered as it always was: the text, and no audio field', ['answered', ['created_at', 'id', 'reply', 'state'], ['created_at', 'text']],
       [pt?.state, Object.keys(pt || {}).sort(), Object.keys(pt?.reply || {}).sort()]);

    // ── spoken by the owner's speak_cmd ──
    speaker(h, stubSpeak(1.5));
    const v = await turn(h.base, A.tok, { text: 'how is the deploy', voice: true }), VID = v.json?.turn?.id;
    is('voice true is 202 queued, and the record keeps it', [202, 'queued', true], [v.status, v.json?.turn?.state, rec(h, A.tid, VID).voice]);
    const SAY = 'Deploy finished on acme-web. Logs are at https://example.com/run/42 if you need them.';
    answer(h, A.tid, VID, SAY);
    let sp = null;
    await until(async () => (sp = (await request(h.base, 'GET', `/api/connect/turns/${VID}`, { headers: auth(A.tok) })).json?.turn)?.state === 'speaking', 5000);
    is('answered, a voice turn is speaking: its text already in the reply, no audio yet', ['speaking', SAY, false],
       [sp?.state, sp?.reply?.text, 'audio' in (sp?.reply || {})]);
    const vt = await over(h.base, A.tok, VID), au = vt?.reply?.audio || {};
    is('...then answered: the text and its audio (id, audio/mp4, the length spoken, the size)', ['answered', SAY, true, 'audio/mp4', true, true, false],
       [vt?.state, vt?.reply?.text, /^au_[0-9a-f]{32}$/.test(au.id || ''), au.mime, au.duration_ms >= 950 && au.duration_ms <= 1050, au.bytes > 1000, 'audio_error' in (vt?.reply || {})]);
    is('the speaker was given the words and not the link', [true, false], [read(path.join(T, 'said')).includes('Deploy finished'), read(path.join(T, 'said')).includes('example.com')]);
    is('the turns log says who spoke it, never the words', [true, false], [/spoken by speak-cmd/.test(tlog()), tlog().includes('Deploy finished')]);

    // ── the clip ──
    const disk = stored(h, A.tid, au.id);
    const g = await clip(h.base, A.tok, au.id);
    is('GET /api/connect/audio/:id is the clip: 200 audio/mp4, its length, ranges, the stored bytes', [200, 'audio/mp4', String(au.bytes), 'bytes', true],
       [g.status, g.headers['content-type'], g.headers['content-length'], g.headers['accept-ranges'], disk.length === au.bytes && g.buf.equals(disk)]);
    const pg = probe(g.buf);
    is('...and a player reads it: AAC, one channel, the second spoken', ['aac', 1, true], [pg.codec, pg.channels, Math.abs(pg.s - 1) <= 0.2]);
    const r1 = await clip(h.base, A.tok, au.id, { range: 'bytes=0-99' });
    is('Range bytes=0-99 is 206 with those 100 bytes', [206, `bytes 0-99/${au.bytes}`, '100', true],
       [r1.status, r1.headers['content-range'], r1.headers['content-length'], r1.buf.equals(disk.subarray(0, 100))]);
    const r2 = await clip(h.base, A.tok, au.id, { range: 'bytes=-10' });
    is('...a suffix range is the last bytes', [206, true], [r2.status, r2.buf.equals(disk.subarray(-10))]);
    const r3 = await clip(h.base, A.tok, au.id, { range: `bytes=${au.bytes}-` });
    is('...and a range past the end is 416, naming the size', [416, `bytes */${au.bytes}`], [r3.status, r3.headers['content-range']]);
    const B = await mint(h, phone);
    const other = await clip(h.base, B.tok, au.id), never = await clip(h.base, A.tok, `au_${'0'.repeat(32)}`);
    is('another token of the same app gets 404 audio_gone, the very answer an unknown id gets', [[404, 'audio_gone'], true], [err(other), other.text === never.text]);
    is('no token is 401 auth_revoked', [401, 'auth_revoked'], err(await clip(h.base, '', au.id)));
    is('POST is 405', 405, (await request(h.base, 'POST', `/api/connect/audio/${au.id}`, { headers: auth(A.tok), body: {} })).status);

    // ── the built-in voice, with no speak_cmd ──
    speaker(h, '');
    const kk = await turn(h.base, A.tok, { text: 'and the checks', voice: true });
    answer(h, A.tid, kk.json?.turn?.id, 'All three checks passed. Nothing else needs you today.');
    const kt = await over(h.base, A.tok, kk.json?.turn?.id), ka = kt?.reply?.audio || {};
    const kp = probe(ka.id ? (await clip(h.base, A.tok, ka.id)).buf : Buffer.alloc(0));
    is('with no speak_cmd the built-in voice speaks it: Kokoro, a run a sentence, its English voice, AAC mono',
       ['answered', true, ['af_heart', 'af_heart'], true, 'aac', 1],
       [kt?.state, /^au_/.test(ka.id || ''), K.runs().map(l => l.split(' ')[0]), /spoken by kokoro/.test(tlog()), kp.codec, kp.channels]);
    is('...its length is the sentences\' own', K.runs().reduce((a, l) => a + Number(l.split(' ')[1]) * 40, 0), ka.duration_ms);

    // ── when it cannot be spoken, the text still arrives ──
    const failing = async (cmd, words) => {
      speaker(h, cmd);
      const t = await turn(h.base, A.tok, { text: 'again', voice: true });
      answer(h, A.tid, t.json?.turn?.id, words);
      const o = await over(h.base, A.tok, t.json?.turn?.id);
      return [o?.state, o?.reply?.text, o?.reply?.audio, o?.reply?.audio_error];
    };
    is('a speaker that fails: answered, audio null, audio_error speak_failed, the text intact',
       ['answered', 'One row is red.', null, 'speak_failed'], await failing('exit 3', 'One row is red.'));
    is('a speaker that writes something other than an Ogg: speak_failed',
       ['answered', 'Two rows are red.', null, 'speak_failed'], await failing('printf nope > "$1"', 'Two rows are red.'));
    is('a speaker that hangs past its time: speak_timeout',
       ['answered', 'Still running.', null, 'speak_timeout'], await failing('sleep 30', 'Still running.'));

    // ── revoked: unreachable at once, and deleted ──
    cli('fleet-connect', ['revoke', A.tid], h.env);
    is('revoked, its clip is 401 auth_revoked at once, and its audio is gone from the store', [[401, 'auth_revoked'], false],
       [err(await clip(h.base, A.tok, au.id)), fs.existsSync(path.join(h.store, 'audio', A.tid))]);

    // ── a machine with no speaker, and one with no transcoder ──
    const n = await host('scratch', [['acme-web', 'personal']], { extra: { ...VOICE, CLAUDE_FLEET_AFCONVERT: '', CLAUDE_FLEET_FFMPEG: path.join(T, 'no-ffmpeg') } });
    cli('fleet-connect', ['client', 'add', 'toolbox', '--name', 'Toolbox', '--redirect', REDIRECT], n.env);
    await start(n);
    const N = await mint(n, await phoneOn(n));
    const nothing = async (cmd, words) => {
      speaker(n, cmd);
      const t = await turn(n.base, N.tok, { text: 'again', voice: true });
      answer(n, N.tid, t.json?.turn?.id, words);
      const o = await over(n.base, N.tok, t.json?.turn?.id);
      return [o?.state, o?.reply?.text, o?.reply?.audio, o?.reply?.audio_error];
    };
    is('no speak_cmd and no Kokoro: answered, audio null, audio_error no_speaker', ['answered', 'Done.', null, 'no_speaker'], await nothing('', 'Done.'));
    is('a speaker and no transcoder: no_transcoder, not a crash', ['answered', 'Done again.', null, 'no_transcoder'], await nothing(stubSpeak(), 'Done again.'));
    is('...and the server is still up', 200, (await request(n.base, 'GET', '/healthz')).status);
  } else if (mode === 'voice-pair') {
    // THE SAME, WITH THE APP ON THE BOX: the answer is spoken on the agent's machine, and the clip
    // reaches the app through the signed hop (§6), bytes, ranges and refusals alike.
    fs.writeFileSync(path.join(T, 'voice.ogg'), Buffer.from(OGG, 'base64'));
    const box = await host('scratch', [['scratch', 'personal']]);
    const ah = await host('billing-svc', [['acme-web', 'personal']], { extra: { GHOSTFLEET_CONNECT_DISPATCH: 'hold', GHOSTFLEET_CONNECT_TICK_MS: '200' } });
    fleet('cf-personal-acme-web', 'master', 'api-fix');
    cli('fleet-connect', ['client', 'add', 'toolbox', '--name', 'Toolbox', '--redirect', REDIRECT], ah.env);
    const P = await import(pathToFileURL(path.join(RT, 'lib/peers.mjs')));
    const shared = { id: crypto.randomUUID(), created: Math.floor(Date.now() / 1000) };
    const boxToAh = crypto.randomBytes(32).toString('hex'), ahToBox = crypto.randomBytes(32).toString('hex');
    P.savePeers(P.peersFile(box.config), { self: 'scratch', peers: [{ ...shared, key: 'billing-svc', label: 'billing-svc', url: ah.base, out: boxToAh, in: ahToBox }] });
    P.savePeers(P.peersFile(ah.config), { self: 'billing-svc', peers: [{ ...shared, key: 'scratch', label: 'scratch', url: box.base, out: ahToBox, in: boxToAh }] });
    await start(box); await start(ah);
    const phone = await phoneOn(box);
    const agent = { host: 'billing-svc', sock: 'cf-personal-acme-web', session: 'api-fix' };
    const ids = () => (json(path.join(ah.store, 'tokens.json'))?.tokens || []).map(t => t.id);
    const mint = async () => { const b = ids(), tk = (await connected(phone, box.base, agent)).access_token; return { tok: tk, tid: ids().find(i => !b.includes(i)) }; };
    const V = '/host/billing-svc';
    const vturn = (tok, body) => request(box.base, 'POST', `${V}/api/connect/turns`, { headers: auth(tok), body: { client_msg_id: crypto.randomUUID(), ...body } });
    const clip = (tok, id, headers = {}) => request(box.base, 'GET', `${V}/api/connect/audio/${id}`, { headers: { ...auth(tok), ...headers } });
    const A = await mint();
    speaker(ah, stubSpeak());

    is('voice "yes" through the box is 400 bad_request, from the agent\'s machine', [400, 'bad_request'], err(await vturn(A.tok, { text: 'x', voice: 'yes' })));
    const v = await vturn(A.tok, { text: 'how is the deploy', voice: true }), VID = v.json?.turn?.id;
    is('a voice turn through the box is 202', [202, 'queued'], [v.status, v.json?.turn?.state]);
    const SAY = 'Deploy finished on acme-web.';
    answer(ah, A.tid, VID, SAY);
    const vt = await over(box.base, A.tok, VID, V), au = vt?.reply?.audio || {};
    is('...answered through the box with its text and audio', ['answered', SAY, true, 'audio/mp4'], [vt?.state, vt?.reply?.text, /^au_[0-9a-f]{32}$/.test(au.id || ''), au.mime]);
    let disk = Buffer.alloc(0);
    try { disk = fs.readFileSync(path.join(ah.store, 'audio', A.tid, `${au.id}.m4a`)); } catch {}
    const g = await clip(A.tok, au.id);
    is('the clip through the box: 200 audio/mp4, its length, the agent\'s stored bytes exactly', [200, 'audio/mp4', String(au.bytes), 'bytes', true],
       [g.status, g.headers['content-type'], g.headers['content-length'], g.headers['accept-ranges'], disk.length > 0 && g.buf.equals(disk)]);
    const pg = probe(g.buf);
    is('...and a player reads it: AAC, one channel, the second spoken', ['aac', 1, true], [pg.codec, pg.channels, Math.abs(pg.s - 1) <= 0.2]);
    const r1 = await clip(A.tok, au.id, { range: 'bytes=10-59' });
    is('Range through the box is 206 with those bytes', [206, `bytes 10-59/${au.bytes}`, '50', true],
       [r1.status, r1.headers['content-range'], r1.headers['content-length'], r1.buf.equals(disk.subarray(10, 60))]);
    const r3 = await clip(A.tok, au.id, { range: `bytes=${au.bytes + 5}-` });
    is('...and past the end, 416 naming the size', [416, `bytes */${au.bytes}`], [r3.status, r3.headers['content-range']]);
    const B = await mint();
    const other = await clip(B.tok, au.id), never = await clip(A.tok, `au_${'0'.repeat(32)}`);
    is('another token through the box gets 404 audio_gone, the very answer an unknown id gets', [[404, 'audio_gone'], true], [err(other), other.text === never.text]);
    is('the box keeps no copy of the clip and no audio store', [[], false], [disk.length ? holds(box.dir, disk.subarray(0, 4096)) : ['no clip'], fs.existsSync(path.join(box.store, 'audio'))]);
    speaker(ah, 'exit 3');
    const f = await vturn(A.tok, { text: 'again', voice: true });
    answer(ah, A.tid, f.json?.turn?.id, 'One row is red.');
    const ft = await over(box.base, A.tok, f.json?.turn?.id, V);
    is('a speaker that fails, through the box: audio null, speak_failed, the text intact', ['answered', 'One row is red.', null, 'speak_failed'],
       [ft?.state, ft?.reply?.text, ft?.reply?.audio, ft?.reply?.audio_error]);
    cli('fleet-connect', ['revoke', A.tid], ah.env);
    is('revoked on the agent\'s machine, the clip through the box is 401 auth_revoked at once', [401, 'auth_revoked'], err(await clip(A.tok, au.id)));
  } else throw new Error(`unknown connect media check '${mode}'`);
} catch (e) { console.error(`connect-media-check: ${e.name}: ${e.message}\n${e.stack}`); bad = true; }
finally {
  for (const k of kids) { try { k.kill('SIGTERM'); } catch {} }
  for (const s of socks) { try { tmux(s, 'kill-server'); } catch {} }
  await sleep(300);
  for (const k of kids) if (k.exitCode === null && k.signalCode === null) { try { k.kill('SIGKILL'); } catch {} }
  console.log(rows.join('\n'));
  rmDir(T);
}
process.exitCode = bad ? 1 : 0;
