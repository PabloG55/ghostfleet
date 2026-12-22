// lib/connect-media.mjs — a connected app's photos and voice notes (docs/CONNECT.md §4).
//
// NO SECOND STORE AND NO SECOND TRANSCRIBER. A photo an app uploads is stored by lib/attach.mjs's
// storePhoto, in the attachment dir of the session its token talks to, under the caps, the
// converter and the quota the phone's /api/attach already has. A voice note is heard by the one
// function behind /api/voice/hear in bin/fleet-serve.mjs: its queue and its whisper call. What
// this file adds is only what an app needs and the phone does not:
//   - AN ID FOR A STORED PHOTO, BOUND TO THE TOKEN THAT UPLOADED IT. A turn names the photo by
//     that id, so the app never learns a path on this machine, and only the same token can use
//     it: <connect dir>/attachments/<token id>/<att id>.json, one small record each, holding the
//     path the store chose. Another token's id is looked for in that token's own folder only, so
//     it reads exactly as an id that never existed, and nobody can probe for ids.
//   - ITS LIFE. 24 hours from the upload; or until the token is revoked or signs out
//     (lib/connect-auth.mjs calls dropAttachments); or earlier, when the session's quota drops
//     the file to make room, oldest first, as it always has. A record whose file is gone is gone.
//   - A VOICE TURN'S SPOKEN ANSWER, kept like a photo and bound to its token the same way (the
//     clip itself is made by lib/connect-audio.mjs).
//   - THE CONTRACT'S REFUSALS, in the §7 shape: what a photo request and a WAV must look like,
//     checked by the same functions on the agent's machine and on a box that forwards (§6), so
//     the two cannot disagree about a cap.
//
// Node builtins only: ghostfleet is a zero-dependency package.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ATTACH_MAX_BYTES, attachDir, defaultFleetDir, sessionNameOk, sniffImage, storePhoto } from './attach.mjs';
import { appError, connectDir, tokenById } from './connect-auth.mjs';
import { cfgFor, fleetDirFor } from './projects.mjs';
import { NOTE_MAX_S } from './transcribe.mjs';

export const ATTACH_TTL_MS = 24 * 3600 * 1000;
export const ATTACH_PER_TURN = 4;
// The mimes an app may declare, and what the bytes must then sniff as. HEIC covers the HEIF
// brands sniffImage reads as one.
export const PHOTO_MIMES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/webp': 'webp' };
export const ATTACH_ID_RE = /^att_[A-Za-z0-9_-]{22}$/;
const TOKEN_ID_RE = /^tk_[0-9a-f]{16}$/;

// A VOICE NOTE IS 16 kHz MONO 16-BIT PCM, at most ten minutes (lib/transcribe.mjs NOTE_MAX_S, the
// phone's own limit): 32000 bytes a second. The body cap is that plus room for a header with
// extra chunks, so a body over it is over the limit — about 19.2 MB of WAV.
export const HEAR_MAX_S = NOTE_MAX_S;
export const HEAR_BYTES_PER_S = 16000 * 2;
export const HEAR_BODY_CAP = HEAR_MAX_S * HEAR_BYTES_PER_S + 4096;

const fail = (status, code, message, opts = {}) => ({ status, json: appError(code, message, opts) });
const tooLarge = (message, limit) => fail(413, 'too_large', message, { limit_bytes: limit });
// ONE ANSWER FOR EVERY WAY AN ID CAN BE NO GOOD: unknown, expired, deleted, or another token's.
const expired = () => fail(410, 'attachment_expired', 'an attachment is unknown, expired or deleted; upload it again, then resend the turn');

// ── a photo request ────────────────────────────────────────────────────────────────────
// The decoded length a base64 string will have, without decoding it: a box that forwards
// checks the 6 MB cap on this, and so does the agent's machine before it allocates anything.
export function decodedLength(b64) {
  const s = String(b64 || '').replace(/\s+/g, '');
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(s.length * 3 / 4) - pad);
}
const MB = (n) => Math.round(n / 1048576);

// The size cap alone: what a box checks before it forwards a photo (§6). '' when it fits.
export function photoSizeProblem(body) {
  const data = body && typeof body === 'object' ? body.data : undefined;
  if (typeof data === 'string' && decodedLength(data) > ATTACH_MAX_BYTES)
    return tooLarge(`that photo is over ${MB(ATTACH_MAX_BYTES)} MB decoded; downscale it`, ATTACH_MAX_BYTES);
  return null;
}

// The request's shape, the order the contract's table reads in: a kind other than photo, a mime
// not listed, then the size. Returns { problem } or { kind, buf }.
export function readPhotoRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { problem: fail(400, 'bad_request', 'the body is a JSON object') };
  if (body.kind !== 'photo') return { problem: fail(400, 'bad_request', "kind must be 'photo'") };
  const want = PHOTO_MIMES[body.mime];
  if (!want) return { problem: fail(415, 'bad_type', `mime must be one of ${Object.keys(PHOTO_MIMES).join(', ')}`) };
  if (typeof body.data !== 'string' || !body.data) return { problem: fail(400, 'bad_request', 'data is the photo in base64') };
  const s = body.data.replace(/\s+/g, '');
  // Strict: Buffer.from(…, 'base64') skips what it cannot read, so a `data:` prefix would decode
  // into bytes nobody sent and be refused later as the wrong type, which says the wrong thing.
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 === 1)
    return { problem: fail(400, 'bad_request', 'data is plain base64, with no data: prefix') };
  const big = photoSizeProblem({ data: s });
  if (big) return { problem: big };
  return { kind: want, buf: Buffer.from(s, 'base64') };
}

// ── the index: id -> the file the store wrote ───────────────────────────────────────────
const indexDir = () => path.join(connectDir(), 'attachments');
const tokenIndex = (tid) => path.join(indexDir(), tid);
const recFile = (tid, id) => path.join(tokenIndex(tid), `${id}.json`);
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// WHAT MAY BE DELETED IS ONLY WHAT THE STORE WROTE FOR THIS TOKEN'S SESSION: a file directly in
// that session's attachment dir, under a name storePhoto generates. A record is data on disk,
// and a record that said `~/notes` must not become an unlink of it.
//   WHICH FLEET DIR IS THE RECORD'S PROFILE'S, the session's own, written beside the path when the
// photo was stored: a project taken off the list still has its photos deleted on time. A record
// with no profile is from before that, when every photo went to the server's default fleet dir,
// and is looked for there and nowhere else. The profile is one path component, by shape.
const STORED_NAME = /^[0-9a-f]{16}\.(?:jpg|png|webp|heic)$/;
const SOCK_OK = /^cf-[A-Za-z0-9._~-]+$/;
const PROFILE_OK = /^[^/\0]*$/;
const profileDir = (profile) => fleetDirFor({ cfg: cfgFor(profile) });
function storedPath(rec, agent) {
  const p = typeof rec?.path === 'string' ? rec.path : '';
  if (!p || !agent || !STORED_NAME.test(path.basename(p))) return '';
  if (!SOCK_OK.test(String(agent.sock)) || !sessionNameOk(String(agent.session))) return '';
  const profile = rec.agent?.profile;
  if (profile !== undefined && !(typeof profile === 'string' && PROFILE_OK.test(profile))) return '';
  const fleetDir = profile === undefined ? defaultFleetDir() : profileDir(profile);
  return path.dirname(p) === attachDir(agent.sock, agent.session, fleetDir) ? p : '';
}
// WHERE A RECORD'S FILE IS NOW, for deleting it and for nothing else. fleet-rename moves a
// session's whole attachment dir to its new name, and the record keeps the old one: read as "the
// quota took it", the photo would outlive its 24 hours and its token under the new name. The name
// is 16 random hex digits, so the same name in another session dir of the same socket is the same
// file. A turn never gets this answer: resolveAttachments takes the stored path or refuses.
function fileNow(rec) {
  const p = storedPath(rec, rec?.agent);
  if (!p || isFile(p)) return p;
  const root = path.dirname(path.dirname(p));
  let dirs = [];
  try { dirs = fs.readdirSync(root).filter(d => d.startsWith(`${rec.agent.sock}.`)); } catch {}
  return dirs.map(d => path.join(root, d, path.basename(p))).find(isFile) || '';
}
// A regular file, still there, not a link: what the turn's scope may name (§9).
function isFile(p) {
  try { return fs.lstatSync(p).isFile(); } catch { return false; }
}
function forget(tid, rec, { file = true } = {}) {
  if (file) { const p = fileNow(rec); if (p) { try { fs.unlinkSync(p); } catch {} } }
  try { fs.unlinkSync(recFile(tid, rec.id)); } catch {}
}
function records(tid) {
  let names = [];
  try { names = fs.readdirSync(tokenIndex(tid)).filter(n => n.endsWith('.json') && ATTACH_ID_RE.test(n.slice(0, -5))); } catch {}
  return names.map(n => read(path.join(tokenIndex(tid), n))).filter(r => r && ATTACH_ID_RE.test(String(r.id)));
}

// A token that is revoked or signed out takes its photos with it (lib/connect-auth.mjs calls this
// for each token it removes). Returns how many records went.
export function dropAttachments(tid) {
  if (!TOKEN_ID_RE.test(String(tid || ''))) return 0;
  const all = records(tid);
  for (const r of all) forget(tid, r);
  try { fs.rmSync(tokenIndex(tid), { recursive: true, force: true }); } catch {}
  return all.length;
}

// Expiry, a token that is no longer live, and a file the quota already took. Run on every upload
// and every turn that names one, and by fleet-serve on a timer, so a photo nobody asks about
// again still goes at its time. Returns how many records went.
export function sweepAttachments(now = Date.now()) {
  let tids = [];
  try { tids = fs.readdirSync(indexDir()).filter(n => TOKEN_ID_RE.test(n)); } catch { return 0; }
  let n = 0;
  for (const tid of tids) {
    if (!tokenById(tid)) { n += dropAttachments(tid); continue; }
    for (const r of records(tid)) {
      if (now > Number(r.expires)) { forget(tid, r); n++; }
      else if (!isFile(r.path) && !fileNow(r)) { forget(tid, r, { file: false }); n++; }
    }
  }
  return n;
}

// POST /api/connect/attachments, on the agent's machine, after the bearer was checked. Returns
// { status, json } and, when it stored one, `stored` for the caller's log and audit (the path
// stays on this machine: the app gets an id). `profile` is the session's, from the registered
// project; it picks the folder and goes in the record, so the two cannot name different places.
export function postAttachment({ body, token, profile = token?.agent?.profile || '', now = Date.now() } = {}) {
  if (!token || !TOKEN_ID_RE.test(String(token.id || ''))) return fail(401, 'auth_revoked', 'this app is not connected any more');
  const req = readPhotoRequest(body);
  if (req.problem) return req.problem;
  // SNIFFED, NEVER DECLARED, and it must be what was declared: a PNG sent as image/jpeg is
  // refused rather than stored under a name that says otherwise.
  const got = sniffImage(req.buf);
  if (got !== req.kind)
    return fail(415, 'bad_type', got === 'markup' ? 'that is markup, not a photo'
      : `the data is not ${body.mime}${got ? ` (it reads as ${got})` : ''}; the type is read from the bytes`);
  const st = storePhoto({ buf: req.buf, sock: token.agent.sock, session: token.agent.session, fleetDir: profileDir(profile) });
  if (!st.ok) {
    if (st.status === 413) return tooLarge(st.text, ATTACH_MAX_BYTES);
    // 501 is a HEIC on a machine with no converter: fixed by sending another encoding.
    if (st.status === 415 || st.status === 501) return fail(415, 'bad_type', st.text);
    if (st.status === 400) return fail(400, 'bad_request', st.text);
    return fail(500, 'bad_request', st.text);
  }
  const id = `att_${crypto.randomBytes(16).toString('base64url')}`;
  const rec = { id, token: token.id, agent: { sock: token.agent.sock, session: token.agent.session, profile },
                path: st.path, bytes: st.bytes, created: now, expires: now + ATTACH_TTL_MS };
  try {
    fs.mkdirSync(tokenIndex(token.id), { recursive: true, mode: 0o700 });
    fs.writeFileSync(recFile(token.id, id), JSON.stringify(rec) + '\n', { flag: 'wx', mode: 0o600 });
  } catch (e) {
    try { fs.unlinkSync(st.path); } catch {}
    return fail(500, 'bad_request', `could not record it: ${e.message}`);
  }
  sweepAttachments(now);
  return { status: 201, json: { id, bytes: st.bytes, expires_at: new Date(rec.expires).toISOString() },
           stored: { path: st.path, bytes: st.bytes, from: st.from, dropped: st.dropped } };
}

// A turn's `attachments`: 0 to 4 ids, each this token's, unexpired and still on disk. Returns
// { paths } in the order given, or { problem }. Nothing is queued when there is a problem.
export function resolveAttachments(token, ids, now = Date.now()) {
  if (ids === undefined || ids === null) return { paths: [] };
  if (!Array.isArray(ids) || !ids.every(x => typeof x === 'string'))
    return { problem: fail(400, 'bad_request', 'attachments is a list of attachment ids') };
  if (ids.length > ATTACH_PER_TURN) return { problem: fail(400, 'bad_request', `a turn carries at most ${ATTACH_PER_TURN} attachments`) };
  sweepAttachments(now);
  const paths = [];
  for (const id of [...new Set(ids)]) {
    if (!ATTACH_ID_RE.test(id) || !TOKEN_ID_RE.test(String(token?.id || ''))) return { problem: expired() };
    const rec = read(recFile(token.id, id));
    if (!rec || rec.id !== id || rec.token !== token.id || !(now <= Number(rec.expires))) return { problem: expired() };
    const p = storedPath(rec, token.agent);
    if (!p || !isFile(p)) return { problem: expired() };
    paths.push(p);
  }
  return { paths };
}
// What a turn's hand-over asks again: the files it was queued with are still there.
export const filesPresent = (paths) => Array.isArray(paths) && paths.every(isFile);

// ── a voice note ───────────────────────────────────────────────────────────────────────
// 16 kHz mono 16-bit PCM in a RIFF/WAVE, at most HEAR_MAX_S. Returns null, or the §7 refusal.
// `sizeOnly` is a box's question (§6): the length, and nothing about the type, which the agent's
// machine answers.
export function wavProblem(buf, { sizeOnly = false } = {}) {
  const bad = (why) => (sizeOnly ? null : fail(415, 'bad_type', `${why}; send 16 kHz mono 16-bit PCM WAV`));
  if (!Buffer.isBuffer(buf) || buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE')
    return bad('that is not a WAV file');
  let fmt = null, dataAt = -1, dataSize = 0;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('latin1', at, at + 4), size = buf.readUInt32LE(at + 4), body = at + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= buf.length) {
      let format = buf.readUInt16LE(body);
      // WAVE_FORMAT_EXTENSIBLE names its real format in the first two bytes of its sub-format.
      if (format === 0xfffe && size >= 40 && body + 26 <= buf.length) format = buf.readUInt16LE(body + 24);
      fmt = { format, channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') { dataAt = body; dataSize = size; break; }
    at = body + size + (size % 2);
  }
  if (!fmt || dataAt < 0) return bad('that WAV has no format or no audio in it');
  if (fmt.format !== 1 || fmt.channels !== 1 || fmt.rate !== 16000 || fmt.bits !== 16)
    return bad(`that WAV is ${fmt.format === 1 ? 'PCM' : `format ${fmt.format}`}, ${fmt.rate} Hz, ${fmt.channels} channel${fmt.channels === 1 ? '' : 's'}, ${fmt.bits}-bit`);
  // A streaming writer leaves the size 0 or 0xFFFFFFFF; what is in the body is what counts.
  const present = buf.length - dataAt;
  const bytes = dataSize > 0 && dataSize <= present ? dataSize : present;
  if (bytes / HEAR_BYTES_PER_S > HEAR_MAX_S)
    return tooLarge(`a voice note is at most ${HEAR_MAX_S} s; this one is ${Math.round(bytes / HEAR_BYTES_PER_S)} s`, HEAR_BODY_CAP);
  return null;
}

// ── a spoken answer ────────────────────────────────────────────────────────────────────
// A voice turn's reply as a clip (lib/connect-audio.mjs makes it): AAC in an .m4a, kept here
// under the SAME life as a photo — 24 hours, or until the token is revoked or signs out
// (dropAudio, beside dropAttachments in lib/connect-auth.mjs), swept by the same timer — and
// bound to the token whose turn it answered, in that token's own folder:
//   <connect dir>/audio/<token id>/<au id>.m4a  and  <au id>.json
// so another token's id is looked for where it cannot be, and reads as one that never existed.
export const AUDIO_MIME = 'audio/mp4';
export const AUDIO_TTL_MS = ATTACH_TTL_MS;
export const AUDIO_ID_RE = /^au_[0-9a-f]{32}$/;
const audioDir = () => path.join(connectDir(), 'audio');
const audioIndex = (tid) => path.join(audioDir(), tid);
const audioRec = (tid, id) => path.join(audioIndex(tid), `${id}.json`);
const audioFile = (tid, id) => path.join(audioIndex(tid), `${id}.m4a`);
// ONE ANSWER FOR EVERY WAY AN ID CAN BE NO GOOD, as for a photo: unknown, expired, deleted, or
// another token's. A 404 rather than a photo's 410, because nothing the app sends can bring it
// back; the turn's text is still there.
const audioGone = () => fail(404, 'audio_gone', 'that audio is unknown, expired (24 h) or deleted; the reply\'s text is in the turn');
function forgetAudio(tid, id) {
  if (!AUDIO_ID_RE.test(String(id))) return;
  try { fs.unlinkSync(audioFile(tid, id)); } catch {}
  try { fs.unlinkSync(audioRec(tid, id)); } catch {}
}

// The clip a speaker made, kept for this token. `buf` is the .m4a. Returns the record, or null
// when the token went away while it was being spoken: nothing is written for a token that is gone.
export function storeAudio({ tid, turn, buf, durationMs, now = Date.now() }) {
  if (!TOKEN_ID_RE.test(String(tid || '')) || !tokenById(tid)) return null;
  const id = `au_${crypto.randomBytes(16).toString('hex')}`;
  const rec = { id, token: tid, turn: String(turn || ''), mime: AUDIO_MIME, bytes: buf.length, duration_ms: Math.round(durationMs),
                created: now, expires: now + AUDIO_TTL_MS };
  fs.mkdirSync(audioIndex(tid), { recursive: true, mode: 0o700 });
  fs.writeFileSync(audioFile(tid, id), buf, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(audioRec(tid, id), JSON.stringify(rec) + '\n', { flag: 'wx', mode: 0o600 });
  // Revoked between the look above and the write: the drop may have run before the folder came
  // back, so the folder goes again rather than outliving its token.
  if (!tokenById(tid)) { dropAudio(tid); return null; }
  return rec;
}

export function dropAudio(tid) {
  if (!TOKEN_ID_RE.test(String(tid || ''))) return 0;
  let n = 0;
  try { n = fs.readdirSync(audioIndex(tid)).filter(f => f.endsWith('.m4a')).length; } catch {}
  try { fs.rmSync(audioIndex(tid), { recursive: true, force: true }); } catch {}
  return n;
}

export function sweepAudio(now = Date.now()) {
  let tids = [];
  try { tids = fs.readdirSync(audioDir()).filter(n => TOKEN_ID_RE.test(n)); } catch { return 0; }
  let n = 0;
  for (const tid of tids) {
    if (!tokenById(tid)) { n += dropAudio(tid); continue; }
    let names = [];
    try { names = fs.readdirSync(audioIndex(tid)); } catch {}
    for (const f of names) {
      const id = f.replace(/\.(json|m4a)$/, '');
      if (!AUDIO_ID_RE.test(id)) continue;
      const rec = f.endsWith('.json') ? read(path.join(audioIndex(tid), f)) : read(audioRec(tid, id));
      // A record past its time, a record whose clip is gone, a clip whose record is gone.
      if (!rec || !(now <= Number(rec.expires)) || !fs.existsSync(audioFile(tid, id))) { forgetAudio(tid, id); n++; }
    }
  }
  return n;
}

// A Range header against `size` bytes: null for none, { start, end } for one range, or 'bad' for
// one that cannot be served (416). One range only, as lib/shots.mjs serveFile reads them: a
// player asks for one at a time, and `bytes=0-1` is the probe iOS sends before it plays at all.
export function rangeOf(header, size) {
  if (header == null || header === '') return null;
  const rg = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!rg || !(rg[1] || rg[2])) return 'bad';
  const a = rg[1] ? Number(rg[1]) : Math.max(0, size - Number(rg[2]));
  const z = rg[1] && rg[2] ? Math.min(Number(rg[2]), size - 1) : size - 1;
  if (a >= size || a > z || (!rg[1] && Number(rg[2]) === 0)) return 'bad';
  return { start: a, end: z };
}

// GET /api/connect/audio/:id, after the bearer was checked. Returns { status, json } for a refusal
// and { status, binary: { buf, headers } } for the bytes: the whole clip, or a 206 for a range.
export function serveAudio({ token, id, range = '', now = Date.now() } = {}) {
  if (!token || !TOKEN_ID_RE.test(String(token.id || ''))) return fail(401, 'auth_revoked', 'this app is not connected any more');
  if (!AUDIO_ID_RE.test(String(id || ''))) return audioGone();
  const rec = read(audioRec(token.id, id));
  if (!rec || rec.id !== id || rec.token !== token.id) return audioGone();
  if (!(now <= Number(rec.expires))) { forgetAudio(token.id, id); return audioGone(); }
  let buf;
  try { buf = fs.readFileSync(audioFile(token.id, id)); } catch { forgetAudio(token.id, id); return audioGone(); }
  // Private, and never kept by anything between: revoking the token has to end it at once.
  const base = { 'content-type': AUDIO_MIME, 'accept-ranges': 'bytes', 'cache-control': 'private, no-store' };
  const r = rangeOf(range, buf.length);
  if (r === 'bad') return { status: 416, binary: { buf: Buffer.alloc(0), headers: { ...base, 'content-range': `bytes */${buf.length}` } } };
  if (r) return { status: 206, binary: { buf: buf.subarray(r.start, r.end + 1), headers: { ...base, 'content-range': `bytes ${r.start}-${r.end}/${buf.length}` } } };
  return { status: 200, binary: { buf, headers: base } };
}
