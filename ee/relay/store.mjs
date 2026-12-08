// ee/relay/store.mjs — what the relay keeps on disk, shared by the server and relay-admin
// (docs/relay.md §4, §5.1, §10).
//
//   <data>/relay.json   the enrolled machines (id, link public key, label, caps, disabled) and
//                       the open invites, each stored as its sha256 and nothing else
//   <data>/usage.json   bytes carried per machine this month, for the 20 GB cap
//   <data>/log/         one JSON line per event, a file per UTC day, kept 14 days
//
// NOTHING HERE IS A SECRET, and that is the design rather than a hope: a copy of this directory
// must let nobody sign in as any machine (§5.1). So a machine is a PUBLIC key, an invite is a
// HASH (the code is printed once and never written), and no file holds a client's full address.
// ee/relay/test asserts each of those against the files a real run leaves behind.
//
// TWO WRITERS. The server writes relay.json when a machine joins, rotates or leaves, and when a
// link goes down (last_seen); relay-admin writes it to invite, disable, enable, remove or cap.
// Each read-modify-write holds the lock, and the server notices the admin's writes by polling
// the file's stamp, so a disable reaches a live link within a second without a signal.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { writeAtomic, lockFile } from '../../lib/relay/state.mjs';
import { ID_RE } from '../../lib/relay/protocol.mjs';

export const DB_V = 1;
export const INVITE_TTL = 24 * 3600 * 1000;
export const files = (dir) => ({
  dir, db: path.join(dir, 'relay.json'), lock: path.join(dir, 'relay.lock'),
  usage: path.join(dir, 'usage.json'), logs: path.join(dir, 'log'),
});

// Run as root (relay-admin under sudo), a file written into the relay's directory would be
// root's and 0600, and the relay, which runs as its own user, could not read it again: the next
// restart would find no machines. So a write by root is handed to the directory's owner.
function ownLikeDir(file) {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  try { const st = fs.statSync(path.dirname(file)); fs.chownSync(file, st.uid, st.gid); } catch {}
}
function write(file, obj) { writeAtomic(file, JSON.stringify(obj, null, 2) + '\n'); ownLikeDir(file); }

export const emptyDb = () => ({ v: DB_V, machines: {}, invites: [] });
// Whole or not at all: every field decides who gets in, so a file in the wrong shape is an
// error to stop on, never a partial list to serve.
export function readDb(dir) {
  let raw;
  try { raw = fs.readFileSync(files(dir).db, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return emptyDb(); throw e; }
  const d = JSON.parse(raw);
  if (!d || d.v !== DB_V || typeof d.machines !== 'object' || !Array.isArray(d.invites))
    throw new Error(`${files(dir).db} is not a relay database this version understands`);
  for (const [id, m] of Object.entries(d.machines))
    if (!ID_RE.test(id) || typeof m?.pub !== 'string') throw new Error(`${files(dir).db}: machine ${id} is malformed`);
  return d;
}
// fn(db) changes db in place and returns a value; the changed db is written. Throwing from fn
// writes nothing.
export function updateDb(dir, fn) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const unlock = lockFile(files(dir).lock);
  try {
    const db = readDb(dir);
    const value = fn(db);
    write(files(dir).db, db);
    return { db, value };
  } finally { unlock(); }
}
export function stampOf(file) {
  try { const st = fs.statSync(file); return `${st.ino}:${st.mtimeMs}:${st.size}`; } catch { return 'none'; }
}

// ── invites ─────────────────────────────────────────────────────────────────────────────────
export const inviteHash = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');
// The code is pasted as a shell argument, and a leading '-' reads as a flag there:
// `fleet-serve relay join` refused one in 64 codes as no invite at all. Drawn again rather than
// edited, so a code is still 24 random bytes whose first character is one of 63 instead of 64.
export const newInviteCode = () => {
  for (;;) { const c = crypto.randomBytes(24).toString('base64url'); if (c[0] !== '-') return c; }
};
export const newMachineId = () => crypto.randomBytes(16).toString('base64url');
// The invite a code names, if it can still be used: why not, otherwise. Expired and used ones
// stay in the file until the next invite, so `list` can say what happened to them.
export function inviteFor(db, code, now = Date.now()) {
  const h = inviteHash(code);
  const inv = db.invites.find((i) => i.hash === h);
  if (!inv) return { why: 'invite_unknown' };
  if (inv.used) return { why: 'invite_used' };
  if (Date.parse(inv.expires) <= now) return { why: 'invite_expired' };
  return { inv };
}

// ── usage ───────────────────────────────────────────────────────────────────────────────────
export const monthOf = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);
export function nextMonthStart(t = Date.now()) {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}
export function readUsage(dir, month = monthOf()) {
  try {
    const u = JSON.parse(fs.readFileSync(files(dir).usage, 'utf8'));
    return u && u.month === month && typeof u.bytes === 'object' ? u : { month, bytes: {} };
  } catch { return { month, bytes: {} }; }
}
export const writeUsage = (dir, u) => write(files(dir).usage, u);

// ── addresses ───────────────────────────────────────────────────────────────────────────────
// What the log keeps of a client's address: its network, /24 or /48. The full address is used
// in memory, for the limits, and is never written (§10).
export function netOf(addr) {
  let a = String(addr || '').trim();
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(a)) a = a.slice(7);
  const k = net.isIP(a);
  if (k === 4) return `${a.split('.').slice(0, 3).join('.')}.0/24`;
  if (k !== 6) return 'unknown';
  const [l, r = ''] = a.toLowerCase().split('::');
  const left = l ? l.split(':') : [], right = a.includes('::') && r ? r.split(':') : [];
  const full = a.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${full.slice(0, 3).map((h) => h.replace(/^0+(?=.)/, '')).join(':')}::/48`;
}

// ── the log ─────────────────────────────────────────────────────────────────────────────────
// A file per UTC day; anything older than `days` is deleted when the day turns and at start.
export class Log {
  constructor(dir, { days = 14, now = () => Date.now() } = {}) {
    this.dir = files(dir).logs; this.days = days; this.now = now; this.day = '';
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }
  // A line that cannot be written (a full disk, a directory gone) is said once on stderr and
  // never thrown: the log is the relay's account of itself, not a reason to stop carrying.
  write(ev, fields = {}) {
    try {
      const t = this.now(), day = new Date(t).toISOString().slice(0, 10);
      if (day !== this.day) { this.day = day; this.prune(); }
      const f = path.join(this.dir, `${day}.jsonl`);
      const fresh = !fs.existsSync(f);
      fs.appendFileSync(f, JSON.stringify({ at: new Date(t).toISOString(), ev, ...fields }) + '\n', { mode: 0o600 });
      if (fresh) ownLikeDir(f);
      this.failed = false;
    } catch (e) {
      if (!this.failed) process.stderr.write(`relay: cannot write the log in ${this.dir}: ${e.message}\n`);
      this.failed = true;
    }
  }
  prune() {
    const cut = this.now() - this.days * 24 * 3600 * 1000;
    for (const n of fs.readdirSync(this.dir)) {
      const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(n);
      if (m && Date.parse(`${m[1]}T00:00:00Z`) + 24 * 3600 * 1000 <= cut) { try { fs.unlinkSync(path.join(this.dir, n)); } catch {} }
    }
  }
}
