// lib/relay/state.mjs — what a machine keeps about its relay, on disk (docs/relay.md §6.1).
//
//   <dir>/noise.key     the machine's identity: 32 raw bytes, base64url. What every phone pins.
//   <dir>/link.key      Ed25519, PEM. Signs this machine in at the relay and nothing else.
//   <dir>/relay.json    the relay's URL, this machine's id there, the bootstrap's origin, the
//                       paired devices, and the pairing window when one is open
//   <dir>/status.json   the daemon's word on its link, for `fleet-serve relay status`
//
// <dir> is `relay/` beside serve.json, 0700, every file 0600.
//
// TWO WRITERS. The daemon writes relay.json when a phone pairs or a pairing attempt fails; the
// CLI writes it to open a window, revoke a device or leave. Each read-modify-write holds a lock
// file, so a revoke typed while a phone is pairing cannot be undone by the pairing's write of the
// copy it read a moment before.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pairLink as qrPairLink } from '../pair-qr.mjs';
import { codeText } from './protocol.mjs';

export const RELAY_V = 1;
export const PAIR_TTL = 300;          // five minutes (relay.md §6.2)
export const PAIR_FAILS = 5;          // five failed attempts close the window
const b64u = (u) => Buffer.from(u).toString('base64url');

export const relayDirFor = (configFile) => path.join(path.dirname(configFile), 'relay');
export const files = (dir) => ({
  dir, json: path.join(dir, 'relay.json'), noise: path.join(dir, 'noise.key'),
  link: path.join(dir, 'link.key'), status: path.join(dir, 'status.json'), lock: path.join(dir, 'relay.lock'),
});

export function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try { fs.chmodSync(path.dirname(file), 0o700); } catch {}
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ── relay.json ──────────────────────────────────────────────────────────────
// Read whole or not at all: a file that does not parse, or parses into the wrong shape, is
// reported as broken rather than half-used, since every field in it decides who gets in.
export function readRelay(dir) {
  let raw;
  try { raw = fs.readFileSync(files(dir).json, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const r = JSON.parse(raw);
  if (!r || r.v !== RELAY_V || typeof r.url !== 'string' || typeof r.machine !== 'string' || !Array.isArray(r.devices))
    throw new Error(`${files(dir).json} is not a relay file this version understands`);
  return r;
}
export const writeRelay = (dir, r) => writeAtomic(files(dir).json, JSON.stringify(r, null, 2) + '\n');

// The lock: O_EXCL on a file, taken again if its holder is gone (a pid that no longer runs) or
// it is older than ten seconds, which no read-modify-write here comes near. A holder that runs
// as another user answers EPERM, not ESRCH, and so counts as alive: the relay's admin CLI run
// by root beside the relay's own user (ee/relay) waits for it rather than taking it.
const lock = (dir) => lockFile(files(dir).lock);
export function lockFile(f) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  for (let i = 0; i < 400; i++) {
    try { const fd = fs.openSync(f, 'wx', 0o600); fs.writeSync(fd, String(process.pid)); fs.closeSync(fd); return () => { try { fs.unlinkSync(f); } catch {} }; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let stale = false;
      try {
        const st = fs.statSync(f), pid = Number(fs.readFileSync(f, 'utf8'));
        stale = Date.now() - st.mtimeMs > 10000;
        if (!stale && pid > 0) { try { process.kill(pid, 0); } catch (k) { stale = k.code === 'ESRCH'; } }
      } catch {}
      if (stale) { try { fs.unlinkSync(f); } catch {} continue; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  throw new Error(`${f} is held and never let go`);
}
// fn gets the current relay.json (or null) and returns the one to write, or undefined to write
// nothing. Whatever fn returns besides is handed back.
export function updateRelay(dir, fn) {
  const unlock = lock(dir);
  try {
    const cur = readRelay(dir);
    const out = fn(cur);
    if (out && out.write !== undefined) { if (out.write === null) { try { fs.unlinkSync(files(dir).json); } catch {} } else writeRelay(dir, out.write); }
    return out ? out.value : undefined;
  } finally { unlock(); }
}

// ── keys ────────────────────────────────────────────────────────────────────
// noise.key is 32 random bytes and nothing else: any 32 bytes are an X25519 private key once
// clamped, and the raw form is what both backends import.
export function readNoise(dir) {
  try { const b = Buffer.from(fs.readFileSync(files(dir).noise, 'utf8').trim(), 'base64url'); return b.length === 32 ? new Uint8Array(b) : null; }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
export function newNoise(dir) { const raw = crypto.randomBytes(32); writeAtomic(files(dir).noise, b64u(raw) + '\n'); return new Uint8Array(raw); }
export function readLinkKey(dir) {
  try { return crypto.createPrivateKey(fs.readFileSync(files(dir).link, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
export const newLinkKey = () => crypto.generateKeyPairSync('ed25519').privateKey;
export const writeLinkKey = (dir, key) => writeAtomic(files(dir).link, key.export({ type: 'pkcs8', format: 'pem' }));
export function ensureKeys(dir) {
  const noise = readNoise(dir) || newNoise(dir);
  let link = readLinkKey(dir);
  if (!link) { link = newLinkKey(); writeLinkKey(dir, link); }
  return { noise, link };
}

// ── status, written by the daemon ───────────────────────────────────────────
export const writeStatus = (dir, s) => { try { writeAtomic(files(dir).status, JSON.stringify({ ...s, pid: process.pid, at: Date.now() }) + '\n'); } catch {} };
export function readStatus(dir) { try { return JSON.parse(fs.readFileSync(files(dir).status, 'utf8')); } catch { return null; } }

// ── the pairing window and its link ─────────────────────────────────────────
// The code is never stored, only the pre-shared key it makes (noise.mjs pskFromCode), which
// opens exactly what the code opens for exactly as long: five minutes, one pairing.
export function newPairCode() { return crypto.randomBytes(16); }
export function pskOf(code) { return crypto.createHash('sha256').update(Buffer.concat([Buffer.from('ghostfleet-relay-pair/1'), Buffer.from(code)])).digest(); }

// relay.md §6.2. The link is lib/pair-qr.mjs's, as every pairing QR's is: an address of kind
// `relay` whose url is the bootstrap's origin, the code under pair-qr's own key, and what the
// bootstrap needs to find and pin the machine as params beside it. Everything after `#` is for
// the phone alone: a browser sends a fragment to no server. `r` is the relay without its scheme
// when that is https, which is the only one a real relay has; a test's http:// relay keeps its
// scheme so nothing reads it as https.
export function relayAddress({ client_origin, url, machine, pub, name }) {
  const r = url.startsWith('https://') ? url.slice('https://'.length) : url;
  return { kind: 'relay', url: client_origin, params: { v: '1', r, m: machine, k: b64u(pub), n: name || '' } };
}
export const pairLink = (o) => qrPairLink(relayAddress(o), codeText(o.code));

// The bootstrap's origin: https://<host>, nothing after it. http only for a test's loopback.
export function checkClientOrigin(s) {
  let u;
  try { u = new URL(String(s)); } catch { return { error: `'${s}' is not a URL like https://<client-host>` }; }
  const local = u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  if (u.protocol !== 'https:' && !local) return { error: `the client origin is https://<client-host>, not ${u.protocol}//…` };
  if (u.pathname !== '/' || u.search || u.hash || u.username) return { error: 'the client origin is a scheme and a host, with nothing after it' };
  return { value: u.origin, host: u.host, rp_id: u.hostname };
}
