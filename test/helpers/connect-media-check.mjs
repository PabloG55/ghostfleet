// A connected app's photos and voice notes (docs/CONNECT.md §4), end to end on scratch servers:
// POST /api/connect/attachments into lib/attach.mjs's store, the ids a turn names and who may
// name them, POST /api/connect/hear through the one function behind /api/voice/hear, and both
// through a paired box (§6). Real fleet-serve processes on their own ports, a fake HOME each,
// tmux servers under this run's TMUX_TMPDIR. The transcriber is a STUB whisper-cli that writes
// a marker word and logs each run it makes: what is proved here is the route and the queue, not
// the model. No live daemon, profile, fleet or token is read or written.
//
//   node test/helpers/connect-media-check.mjs local|pair
// prints one row per assertion, `name \x1f want \x1f got` (JSON), for test/run.sh to judge.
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
const HEAR_CAP = 60 * 32000 + 4096;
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
async function host(name, projects, { whisper = null } = {}) {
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
    ...(whisper ? { CLAUDE_FLEET_WHISPER_BIN: whisper.bin, CLAUDE_FLEET_WHISPER_MODEL: whisper.model } : { CLAUDE_FLEET_WHISPER_BIN: path.join(T, 'no-whisper') }) };
  cli('fleet-serve', ['init', '--bind', '127.0.0.1', '--port', String(p)], e);
  const c = json(e.GHOSTFLEET_SERVE_CONFIG); c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(e.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c));
  return { name, dir, home, tmp, env: e, base: `http://localhost:${p}`, origin: c.origins[0], config: e.GHOSTFLEET_SERVE_CONFIG,
           store: e.GHOSTFLEET_CONNECT_DIR, log: path.join(dir, 'serve.log'), audit: e.GHOSTFLEET_SERVE_AUDIT,
           attach: path.join(home, '.claude/fleet/attach') };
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
async function connected(phone, base, agent) {
  const k = pkce();
  const r = await phone.api(base, 'POST', '/api/connect/authorize', { client_id: 'toolbox', redirect_uri: REDIRECT, response_type: 'code',
    code_challenge: k.challenge, code_challenge_method: 'S256', state: k.state, agent });
  const code = r.json?.redirect ? new URL(r.json.redirect).searchParams.get('code') : '';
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
    // Revoked: the files go with the token, and a NEW token of the same app cannot reach them.
    const kept = json(recOf(TID, JID))?.path || '/';
    cli('fleet-connect', ['revoke', TID], h.env);
    const tok3 = (await connected(phone, h.base, agent)).access_token;
    is('after revoke, its photos are deleted from the store and the index', [false, false], [fs.existsSync(kept), fs.existsSync(path.join(h.store, 'attachments', TID))]);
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
    const long = await hear(h.base, tok2, wav(60.1));
    is('a note over 60 s that fits the byte cap is 413 by its length', [413, 'too_large', HEAR_CAP, true],
       [long.status, long.json?.error?.code, long.json?.error?.limit_bytes, /60 s/.test(long.json?.error?.message || '')]);
    const huge = await hear(h.base, tok2, wav(62));
    is('a body over a minute of WAV is 413 too_large', [413, 'too_large', HEAR_CAP], [huge.status, huge.json?.error?.code, huge.json?.error?.limit_bytes]);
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
    const nb = await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(59), contentType: 'audio/wav' });
    is('...and so is a 59 s note, heard there', [200, true], [nb.status, (nb.json?.text || '').includes(WORD)]);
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

    // THE FORWARD TIMEOUT grows with the body (attachForwardTimeout), and a note's adds the
    // time whisper is given for it, so neither is cut off at the turn's 40 s.
    const S0 = await import(pathToFileURL(path.join(RT, 'bin/fleet-serve.mjs')));
    const S = { attachForwardTimeout: S0.attachForwardTimeout, connectForwardTimeout: S0.connectForwardTimeout || (() => null) };
    const J = await import(pathToFileURL(path.join(RT, 'lib/jarvis.mjs')));
    const b64of6 = Math.ceil(MB6 / 3) * 4, note = wav(60);
    is('the hop waits 40 s for a turn, the photo\'s own time for a photo, transfer plus hearing for a note',
       [40000, 40000, S.attachForwardTimeout(b64of6), S.attachForwardTimeout(Math.ceil(note.length / 3) * 4) + J.hearTimeout(note), true],
       [S.connectForwardTimeout('/api/connect/turns', {}), S.connectForwardTimeout('/api/connect/attachments', { data: PNG }),
        S.connectForwardTimeout('/api/connect/attachments', { data: 'A'.repeat(b64of6) }), S.connectForwardTimeout('/api/connect/hear', note),
        S.connectForwardTimeout('/api/connect/hear', note) > 120000]);

    // THE BOX ENFORCES THE CAPS ITSELF. With the agent's machine gone, an oversize photo or note
    // is still 413 (decided at the box), while one that fits is 503 agent_offline (forwarded).
    ah.kid.kill('SIGTERM'); await until(() => ah.kid.exitCode !== null || ah.kid.signalCode !== null, 5000);
    const off = await request(box.base, 'POST', via('/api/connect/attachments'), { headers: auth(tok), body: { kind: 'photo', mime: 'image/png', data: PNG } });
    is('with the agent\'s machine down, a photo that fits is 503 agent_offline', [503, 'agent_offline'], err(off));
    const b6 = await request(box.base, 'POST', via('/api/connect/attachments'), { headers: auth(tok), body: { kind: 'photo', mime: 'image/png', data: bigPng(MB6) } });
    is('...one over 6 MB decoded is 413 at the box', [413, 'too_large', MB6], [b6.status, b6.json?.error?.code, b6.json?.error?.limit_bytes]);
    const b9 = await request(box.base, 'POST', via('/api/connect/attachments'), { headers: auth(tok), body: Buffer.alloc(MB9 + 1024, 0x20), contentType: 'application/json' });
    is('...a body over 9 MB is 413 at the box', [413, 'too_large', MB9], [b9.status, b9.json?.error?.code, b9.json?.error?.limit_bytes]);
    const l6 = await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(60.1), contentType: 'audio/wav' });
    is('...a note over 60 s is 413 at the box', [413, 'too_large', HEAR_CAP], [l6.status, l6.json?.error?.code, l6.json?.error?.limit_bytes]);
    const l7 = await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(62), contentType: 'audio/wav' });
    is('...and so is a body over a minute of WAV', [413, 'too_large'], err(l7));
    const n1 = await request(box.base, 'POST', via('/api/connect/hear'), { headers: auth(tok), body: wav(1), contentType: 'audio/wav' });
    is('...while a note that fits is forwarded, and finds the machine down: 503 agent_offline', [503, 'agent_offline'], err(n1));
  } else throw new Error(`unknown connect media check '${mode}'`);
} catch (e) { console.error(`connect-media-check: ${e.name}: ${e.message}\n${e.stack}`); bad = true; }
finally {
  for (const k of kids) { try { k.kill('SIGTERM'); } catch {} }
  for (const s of socks) { try { tmux(s, 'kill-server'); } catch {} }
  await sleep(300);
  for (const k of kids) if (k.exitCode === null && k.signalCode === null) { try { k.kill('SIGKILL'); } catch {} }
  console.log(rows.join('\n'));
  fs.rmSync(T, { recursive: true, force: true });
}
process.exitCode = bad ? 1 : 0;
