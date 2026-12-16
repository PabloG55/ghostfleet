// lib/otp-sms.mjs — A ONE-TIME CODE THAT CAME BY TEXT (docs/ghosts/browser.md §7).
//
// THREE PLACES A TEXT CAN BE, all asked at the moment a ghost's browser fills the code field:
//   THE INBOX      what the owner's iPhone posted to POST /api/sms through a gfsms_ door
//                  (bin/fleet-serve.mjs smsDoor; the doors are lib/connect-auth.mjs's). It is
//                  IN MEMORY ONLY: no file, no log line and no audit row holds a text or a code.
//                  An entry is kept until a fill takes it or for ten minutes, whichever is first.
//   THE MAC        this Mac's own Messages, read when the owner turned that on: the newest
//                  messages in chat.db, read with /usr/bin/sqlite3 -readonly and one fixed query.
//                  Messages itself is never written; a code taken from it is remembered here, in
//                  memory, so it is handed out once.
//   THE PAIRING    each paired machine's inbox and Mac, asked with a signed take that removes the
//                  code there (POST /api/sign-in-codes/take). fleet-serve hands this module the
//                  asking (configure({ askPeers })), since the peers and their keys are its own.
// smsCode asks all three every POLL_MS until a code turns up or the wait runs out; the first code
// wins. A text counts only if it came after the moment the code was asked for (less SLACK_MS for
// two clocks), from the sign-in's sender, and holds a code by the sign-in's pattern or the default
// rule (lib/otp-code.mjs). Which sign-in a text is for is WHO IS WAITING, below.
//
// Node builtins only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { findCode, textSenderIs } from './otp-code.mjs';
import * as connect from './connect-auth.mjs';

export const TTL_MS = 10 * 60 * 1000;
export const SLACK_MS = 5000;
export const POLL_MS = 3000;
export const DEFAULT_TIMEOUT = 120, MAX_TIMEOUT = 300;   // seconds
export const MAX_TEXT = 2048;                            // bytes of one text kept; the rest is cut
const MAX_ENTRIES = 64;
const fail = (status, text) => Object.assign(new Error(text), { status });

// Cut to `max` bytes of UTF-8 without splitting a character.
export function cutBytes(s, max = MAX_TEXT) {
  const b = Buffer.from(String(s ?? ''), 'utf8');
  if (b.length <= max) return String(s ?? '');
  let end = max;
  while (end > 0 && (b[end] & 0xc0) === 0x80) end--;
  return b.subarray(0, end).toString('utf8');
}

// ── the inbox ────────────────────────────────────────────────────────────────────────────────
// `now` is the clock, a function, so a test can move it ten minutes without waiting them.
export function makeInbox({ now = () => Date.now(), ttl = TTL_MS } = {}) {
  let entries = [];
  const prune = () => { const t = now(); entries = entries.filter(e => t - e.at < ttl && e.at <= t + SLACK_MS); };
  return {
    add({ text, from } = {}) {
      prune();
      const t = cutBytes(typeof text === 'string' ? text : '', MAX_TEXT);
      if (!t.trim()) return false;
      entries.push({ text: t, from: typeof from === 'string' ? from.slice(0, 128) : '', at: now() });
      if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
      return true;
    },
    // THE NEWEST CODE that came after `since` for this sign-in, removed as it is handed over: from
    // its sender (textSenderIs), or, when `alone`, see textsFor.
    take({ since = 0, from = '', pattern = '', alone = false } = {}) {
      prune();
      const after = Number(since) - SLACK_MS;
      const order = textsFor(entries.filter(e => e.at > after).sort((a, b) => b.at - a.at), from, alone);
      for (const e of order) {
        const code = findCode(e.text, pattern);
        if (!code) continue;
        entries = entries.filter(x => x !== e);
        return code;
      }
      return '';
    },
    size() { prune(); return entries.length; },
    clear() { entries = []; },
  };
}
let inbox = makeInbox();

// ── who is waiting ───────────────────────────────────────────────────────────────────────────
// WHICH SIGN-IN A TEXT IS FOR. A sign-in that names its sender takes only that sender's texts, and
// never a text that came with no sender: the iPhone's automation can post one without, and it may be
// another sign-in's code. A text with no sender, and any text for a sign-in that names none, is
// taken only while that sign-in is the ONLY one waiting for a texted code: with two waiting, nothing
// says whose it is, and handing it to the wrong one is the one thing a code must not do. Waiting
// sign-ins come first, newest text first; a text that is nobody's stays for its ten minutes.
//   WAITING is counted from the asks themselves, so it holds across the pairing with no record of
// its own: a wait asks every POLL_MS, here and on each paired machine, and a paired machine's signed
// take arrives at takeHere like this machine's own ask. Each distinct ask (its moment, sender and
// pattern) is one sign-in waiting, for as long as this machine's own wait runs, or for WAIT_LEASE_MS
// after a paired machine last asked: long enough to outlast a slow round of Messages and peers, at
// the cost of a text with no sender waiting that much longer after another sign-in got its code.
export const WAIT_LEASE_MS = 30 * 1000;
function textsFor(fresh, from, alone) {
  if (from) return fresh.filter(e => e.from && textSenderIs(e.from, from));
  return alone ? [...fresh.filter(e => e.from), ...fresh.filter(e => !e.from)] : [];
}
const waiting = new Map();   // ask -> until (ms), Infinity while this machine's own wait runs
const askOf = (q) => `${Number(q.since) || 0}\x1f${q.from || ''}\x1f${q.pattern || ''}`;
function asking(q, until) { const k = askOf(q); waiting.set(k, Math.max(waiting.get(k) || 0, until)); return k; }
export function waitsNow(t = Date.now()) {
  for (const [k, until] of waiting) if (until <= t) waiting.delete(k);
  return waiting.size;
}
// For the suite: every ask forgotten, as a new server would start.
export function forgetWaits() { waiting.clear(); }
export const theInbox = () => inbox;
// The door's one call: a text, kept in memory.
export const receive = ({ text, from } = {}) => inbox.add({ text, from });

// ── this Mac's Messages ──────────────────────────────────────────────────────────────────────
export const macHere = () => process.platform === 'darwin';
export const messagesDb = () => path.resolve(process.env.GHOSTFLEET_MESSAGES_DB || path.join(os.homedir(), 'Library', 'Messages', 'chat.db'));
const SQLITE = '/usr/bin/sqlite3';
const APPLE_EPOCH_S = 978307200n;              // 2001-01-01, where Messages counts from
const NOT_READABLE = 'fleet-serve cannot read Messages on this Mac: give it Full Disk Access in System Settings → Privacy & Security → Full Disk Access';

// CAN THE DATABASE BE OPENED: opened for reading and closed, nothing read. A Mac without Full Disk
// Access for this process refuses the open with EPERM, which is the case the owner can fix.
export function macProbe(db = messagesDb()) {
  try { fs.closeSync(fs.openSync(db, 'r')); return { fda: true }; }
  catch (e) {
    if (e.code === 'ENOENT') return { fda: false, text: 'this Mac has no Messages database (Messages has not been set up here)' };
    return { fda: false, text: NOT_READABLE };
  }
}

// An NSString out of a typedstream (an NSAttributedString archived by NSArchiver), which is where
// macOS keeps a message's text when the `text` column is empty. The class name, then a `+`, then
// the byte length (one byte, or 0x81 and two bytes, or 0x82 and four, little-endian), then UTF-8.
export function typedstreamText(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return '';
  let i = buf.indexOf('NSString'), skip = 8;
  const j = buf.indexOf('NSMutableString');
  if (j >= 0 && (i < 0 || j < i)) { i = j; skip = 15; }
  if (i < 0) return '';
  let k = buf.indexOf(0x2b, i + skip);
  if (k < 0 || k > i + skip + 16) return '';
  k++;
  if (k >= buf.length) return '';
  let n = buf[k++];
  if (n === 0x81) { if (k + 2 > buf.length) return ''; n = buf.readUInt16LE(k); k += 2; }
  else if (n === 0x82) { if (k + 4 > buf.length) return ''; n = buf.readUInt32LE(k); k += 4; }
  else if (n >= 0x80) return '';
  if (n <= 0 || k + n > buf.length) return '';
  return buf.subarray(k, k + n).toString('utf8');
}

// `since` (ms) as Messages counts: nanoseconds since 2001. Made here, from a number, and the only
// thing that varies in the query.
export function appleNanos(ms) {
  const n = Math.max(0, Math.floor(Number(ms) || 0));
  const ns = (BigInt(n) * 1000000n) - APPLE_EPOCH_S * 1000000000n;
  return ns < 0n ? 0n : ns;
}
function fromApple(v) {
  let d;
  try { d = BigInt(v); } catch { return NaN; }
  // Messages before macOS 10.13 stored seconds; since then, nanoseconds.
  return d > 100000000000n ? Number(d / 1000000n + APPLE_EPOCH_S * 1000n) : Number((d + APPLE_EPOCH_S) * 1000n);
}
// THE ONE QUERY. Every column comes back hex, so a text with a newline or the separator in it
// cannot shift a row; the number in it is the only part that changes, and it is a BigInt here.
const query = (sinceNs, limit) => `SELECT m.ROWID, hex(COALESCE(m.text, '')), hex(COALESCE(m.attributedBody, x'')), hex(COALESCE(h.id, '')), m.date
FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id
WHERE m.is_from_me = 0 AND (CASE WHEN m.date > 100000000000 THEN m.date ELSE m.date * 1000000000 END) > ${sinceNs.toString()}
ORDER BY m.date DESC LIMIT ${Math.max(1, Math.min(50, Math.floor(limit)))};`;

// The messages that came in after `since` (ms), newest first: { ok, rows: [{ id, text, from, at }] }
// or { ok: false, fda: false, text } in words the owner can act on.
export function readMac({ since = 0, db = messagesDb(), limit = 30, sqlite = SQLITE } = {}) {
  const probe = macProbe(db);
  if (!probe.fda) return Promise.resolve({ ok: false, fda: false, text: probe.text });
  const sinceNs = appleNanos(Number(since) - SLACK_MS);
  return new Promise((resolve) => {
    // -init /dev/null: the owner's ~/.sqliterc never changes how the rows come out.
    execFile(sqlite, ['-init', '/dev/null', '-readonly', '-batch', '-noheader', '-separator', '|', db, query(sinceNs, limit)],
      { timeout: 10000, maxBuffer: 8 * 1024 * 1024, env: { PATH: '/usr/bin:/bin', LANG: 'C' } },
      (err, stdout, stderr) => {
        if (err) {
          const denied = /authori[sz]ation denied|unable to open|not authorized|operation not permitted/i.test(String(stderr || err.message || ''));
          return resolve({ ok: false, fda: !denied, text: denied ? NOT_READABLE : 'Messages could not be read on this Mac' });
        }
        const rows = [];
        for (const line of String(stdout).split('\n')) {
          const f = line.trim().split('|');
          if (f.length !== 5 || !/^\d+$/.test(f[0])) continue;
          const hex = (h) => Buffer.from(/^[0-9A-Fa-f]*$/.test(h) && h.length % 2 === 0 ? h : '', 'hex');
          const text = hex(f[1]).toString('utf8') || typedstreamText(hex(f[2]));
          rows.push({ id: Number(f[0]), text, from: hex(f[3]).toString('utf8'), at: fromApple(f[4]) });
        }
        resolve({ ok: true, rows });
      });
  });
}
// Codes handed out from Messages, by message, for as long as an inbox entry would have lived.
const macTaken = new Map();
async function takeMac({ since, from, pattern, alone = false }) {
  if (!macHere() || !connect.smsMac().on) return '';
  const t = Date.now();
  for (const [id, at] of macTaken) if (t - at > TTL_MS) macTaken.delete(id);
  const r = await readMac({ since });
  if (!r.ok) return '';
  const after = Number(since) - SLACK_MS;
  const fresh = r.rows.filter(m => m.at > after && !macTaken.has(m.id));
  for (const m of textsFor(fresh, from, alone)) {
    const code = findCode(m.text, pattern);
    if (!code) continue;
    macTaken.set(m.id, t);
    return code;
  }
  return '';
}

// ── a take: this machine's inbox, then its Messages ──────────────────────────────────────────
// What a fill asks of this machine, and what a paired machine's signed take is answered with.
export async function takeHere({ since = 0, from = '', pattern = '' } = {}) {
  const q = { since: Number(since) || 0, from: typeof from === 'string' ? from.slice(0, 128) : '', pattern: typeof pattern === 'string' ? pattern.slice(0, 256) : '' };
  asking(q, Date.now() + WAIT_LEASE_MS);
  const alone = waitsNow() === 1;
  return inbox.take({ ...q, alone }) || await takeMac({ ...q, alone }).catch(() => '');
}

// ── the wait ─────────────────────────────────────────────────────────────────────────────────
// askPeers({ since, from, pattern }) → the first code a paired machine handed over, or ''.
let askPeers = null;
export function configure({ askPeers: f } = {}) { askPeers = typeof f === 'function' ? f : null; }

export async function smsCode({ from = '', pattern = '', since = Date.now(), timeout = DEFAULT_TIMEOUT, pollMs = POLL_MS } = {}) {
  const secs = Math.min(MAX_TIMEOUT, Math.max(1, Number.isFinite(Number(timeout)) ? Math.round(Number(timeout)) : DEFAULT_TIMEOUT));
  const start = Number.isFinite(Number(since)) && Number(since) > 0 ? Number(since) : Date.now();
  const deadline = Date.now() + secs * 1000;
  const q = { since: start, from: typeof from === 'string' ? from.slice(0, 128) : '', pattern: typeof pattern === 'string' ? pattern.slice(0, 256) : '' };
  const mine = asking(q, Infinity);
  try {
    for (;;) {
      const here = await takeHere(q);
      if (here) return here;
      if (askPeers) {
        let there = '';
        try { there = await askPeers(q); } catch {}
        if (typeof there === 'string' && there) return there;
      }
      const left = deadline - Date.now();
      if (left <= 0) break;
      await new Promise(r => setTimeout(r, Math.min(Math.max(50, Number(pollMs) || POLL_MS), left)));
    }
  } finally { waiting.delete(mine); }
  throw fail(504, `no code came by text in ${secs} second${secs === 1 ? '' : 's'}`);
}

// ── the owner's verbs (docs/ghosts/browser.md §9), under /api/ghosts/ ────────────────────────
// None is a PAIR_VERB: the doors, and whether this Mac's Messages is read, belong to the machine
// they are on. A ghost asking for any of them is refused by ownerOnly.
export const VERBS = ['sms', 'sms-token', 'sms-token-revoke', 'sms-mac'];
export function macState() {
  if (!macHere()) return { here: false, on: false, fda: false };
  const on = connect.smsMac().on === true;
  const p = macProbe();
  return { here: true, on, fda: p.fda, ...(p.fda ? {} : { text: p.text }) };
}
// ctx: { caller, ownerOnly, url } — `url` is the origin the phone reaches this server at; the
// door is `<url>/api/sms`.
export async function route(verb, body = {}, { caller = null, ownerOnly = () => {}, url = '' } = {}) {
  const u = String((typeof url === 'function' ? url() : url) || '').replace(/\/+$/, '');
  if (verb === 'sms') {
    ownerOnly(caller, 'sees the doors texts come in by');
    const tokens = connect.listSmsTokens().map(t => ({ id: t.id, at: t.created, last: t.last_used }));
    const mac = macState();
    return { subject: '-', json: { tokens, mac, url: u }, output: `${tokens.length} door${tokens.length === 1 ? '' : 's'} for texts; this Mac's Messages ${mac.here ? (mac.on ? 'read' : 'not read') : 'not here'}` };
  }
  if (verb === 'sms-token') {
    ownerOnly(caller, 'makes a door for texts');
    const { token, id } = connect.mintSmsToken();
    // The token is in the answer, once, and in no row: `output` says which door was made.
    return { subject: id, json: { id, token, url: u }, output: `a door for texts was made (${id})` };
  }
  if (verb === 'sms-token-revoke') {
    ownerOnly(caller, 'closes a door for texts');
    const id = String(body?.id || '');
    if (!connect.isSmsTokenId(id)) throw Object.assign(fail(400, 'which door? give its id, sm_ and sixteen hex digits'), { subject: '-' });
    if (!connect.revokeSmsToken(id)) throw Object.assign(fail(404, 'no such door for texts here'), { subject: id });
    return { subject: id, json: { id, revoked: true }, output: `the door for texts ${id} was closed` };
  }
  if (verb === 'sms-mac') {
    ownerOnly(caller, 'decides whether this Mac\'s Messages is read');
    if (typeof body?.on !== 'boolean') throw fail(400, 'on is true or false');
    if (!macHere()) throw fail(409, 'this machine is not a Mac, so it has no Messages to read');
    connect.setSmsMac(body.on);
    const mac = macState();
    return { subject: '-', json: { mac }, output: `this Mac's Messages is ${mac.on ? 'read for sign-in codes' : 'no longer read'}${mac.on && !mac.fda ? ' — but it cannot be opened yet: Full Disk Access' : ''}` };
  }
  throw fail(404, `no such endpoint: /api/ghosts/${verb}`);
}
