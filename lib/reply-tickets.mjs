// lib/reply-tickets.mjs — an answer that comes back from the PAIRED machine, to the session that
// asked for it, once.
//
// THE ASK. A lead asked a session on the other machine a question — fleet_send with reply_to, to
// `toolbox@vm` — and the answer stayed in the answering pane. A local reply_to rides a marker the
// answering session's Stop hook reads (bin/fleet-send --reply-to): the asker's socket, session
// and fleet dir, all of which name things on ONE machine. Across machines none of them means
// anything at the far end, and nothing there could reach them if it did.
//
// THE SHAPE, AND WHY IT IS THIS ONE.
//   A ONE-USE TICKET, MADE BY THE ASKING MACHINE. When the ask leaves (mcp/fleet-remote.mjs), the
//     asker's machine records who asked — its socket, session and fleet dir — under a random id,
//     with the address it asked and an expiry, and the ask carries only that id. The answering
//     machine never learns where the asker's inbox is, and has nothing to name except the ticket.
//   THE SAME SIGNED HOP BACK. The answer returns as a signed request (lib/peers.mjs peerRequest)
//     to POST /api/pair/reply, so it passes the same signature, clock and replay checks every
//     paired call does. The ticket is the route's only authority: it is not a verb, it acts on
//     nothing, and it needs no `agents` switch — it hands back an answer this machine asked for.
//   ONLY THE SESSION THAT ASKED, ONLY ONCE. The asker's machine delivers when the ticket is one it
//     issued, to the pairing that answers, for the session the answer names, unexpired — and it
//     burns the ticket in the same step, by a rename only one caller can win. A ticket that was
//     used, expired, forged, or presented for another session is refused, and the audit log says
//     which.
//   THE SAME DELIVERY AS A LOCAL ANSWER. What reaches the asker is bin/fleet-relay-answer, the
//     relay the Stop hook runs for an asker on its own machine: the ANSWERED row, the wake line,
//     the composer guard, the debounce. The text is the same excerpt, cut here to REPLY_CAP as the
//     hook cuts a local one, again on arrival, because the sender is another machine's code.
//
// WHERE EACH HALF LIVES.
//   asker:     <dir of serve.json>/reply-tickets/<id>.json, 0600 in a 0700 dir — written by the
//              session's tool process, read and burned by the daemon, both running as the owner.
//              A burned ticket is renamed to <id>.used, so a second delivery is told "used", not
//              "never issued", until the sweep removes it.
//   answerer:  <target fleet dir>/paired-reply/<id>.json, written by that machine's daemon when
//              the ask arrives: which pairing to answer over, and who on the other side asked.
//              Read by bin/fleet-paired-reply.mjs, which the target's Stop hook starts.
//
// Node builtins only.
import fs from 'node:fs';
import path from 'node:path';
import * as P from './peers.mjs';

export const PAIRED = 'paired';                 // the reply-to "socket" of an asker on the paired machine
export const TICKET_OK = /^[A-Za-z0-9_-]{24,64}$/;
export const TICKET_TTL = 24 * 3600;            // a day: an answer later than that is a different question
// THE LOCAL RELAY'S EXCERPT, in characters (hooks/fleet-event.sh cuts `${r_txt:0:220}`): an inbox
// row's detail and a wake's one line. The full answer stays where it was written, for fleet_read.
export const REPLY_CAP = 220;

const now = () => Math.floor(Date.now() / 1000);
const ADDR_OK = /^[A-Za-z0-9._~-]{1,64}$/;

// One line, at most REPLY_CAP characters — code points, not bytes or UTF-16 units: a daemon under
// launchd has no locale, and a cut by bytes would slice an em dash in half.
export function capReply(text) {
  const flat = String(text ?? '').replace(/[\t\r\n]/g, ' ');
  return Array.from(flat).slice(0, REPLY_CAP).join('');
}

function writePrivate(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${P.rand(6)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
const gone = (e) => e && e.code === 'ENOENT';

// ── the asking machine ─────────────────────────────────────────────────────
export const ticketsDir = (config) => path.join(path.dirname(config), 'reply-tickets');

// A ticket for `me` (the asking session: fleet-dispatch self()), answerable only over `peer`.
// Returns the id. Throws when `me` is not a session an answer can be delivered to.
export function issueTicket(config, me, { peer, address, session }, { ttl = TICKET_TTL } = {}) {
  if (!me || !/^cf-[A-Za-z0-9._-]{1,64}$/.test(me.sock || '') || !ADDR_OK.test(me.sess || '') || !path.isAbsolute(me.dir || ''))
    throw new Error('reply_to needs this session to be inside a fleet ($TMUX names none) — its answer is delivered to a session by name');
  sweepTickets(config);
  const id = P.rand(18);
  const t = now();
  writePrivate(path.join(ticketsDir(config), `${id}.json`), {
    v: 1, id, peer: peer.id, key: peer.key, host: peer.label, address, session: String(session),
    sock: me.sock, sess: me.sess, dir: me.dir, created: t, exp: t + ttl });
  return id;
}

// The ask never left (refused, unreachable): a ticket nobody can answer is taken back.
export function dropTicket(config, id) {
  if (!TICKET_OK.test(String(id || ''))) return;
  try { fs.unlinkSync(path.join(ticketsDir(config), `${id}.json`)); } catch {}
}

// THE CHECK, AND THE BURN. `peerId` is the pairing the signed request verified under; `to` is the
// session the answer says it is for (`<socket>/<session>`, as the ask's signature named it).
// Returns { ok:true, t } — the ticket is spent — or { ok:false, code, error, t? }, where an
// expired ticket is spent too (and comes back with `expired` and its record, so the asker can be
// told an answer arrived too late) and every other refusal leaves the ticket as it was.
export function redeemTicket(config, id, { peerId, to }) {
  const sid = String(id ?? '');
  if (!TICKET_OK.test(sid)) return { ok: false, code: 400, error: 'that is not a reply ticket' };
  const dir = ticketsDir(config);
  const live = path.join(dir, `${sid}.json`), used = path.join(dir, `${sid}.used`);
  const t = readJson(live);
  if (!t) {
    if (fs.existsSync(used)) return { ok: false, code: 409, error: 'that reply ticket has already been used — an answer is delivered once' };
    return { ok: false, code: 403, error: 'that reply ticket was never issued on this machine' };
  }
  if (t.id !== sid || t.peer !== peerId)
    return { ok: false, code: 403, error: 'that reply ticket was issued for an ask to a different machine' };
  if (String(to ?? '') !== `${t.sock}/${t.sess}`)
    return { ok: false, code: 403, error: 'that reply names a session that did not ask for it' };
  const claim = () => { try { fs.renameSync(live, used); return true; } catch (e) { if (gone(e)) return false; throw e; } };
  if (!(Number(t.exp) > now())) {
    if (!claim()) return { ok: false, code: 409, error: 'that reply ticket has already been used — an answer is delivered once' };
    return { ok: false, code: 410, expired: true, t, error: 'that reply ticket expired before the answer came back' };
  }
  // Rename is atomic: of two deliveries racing on one ticket, exactly one finds the file.
  if (!claim()) return { ok: false, code: 409, error: 'that reply ticket has already been used — an answer is delivered once' };
  return { ok: true, t };
}

// Expired tickets are kept for another TTL after expiry, so an answer that arrives late is told
// "expired" (and the asker is told it came) rather than "never issued"; spent ones for a TTL.
export function sweepTickets(config, at = now()) {
  const dir = ticketsDir(config);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    const f = path.join(dir, n);
    try {
      if (n.endsWith('.json')) { const t = readJson(f); if (!t || !(Number(t.exp) + TICKET_TTL > at)) fs.unlinkSync(f); }
      else if (n.endsWith('.used') || n.endsWith('.tmp')) { if (fs.statSync(f).mtimeMs / 1000 + TICKET_TTL < at) fs.unlinkSync(f); }
    } catch {}
  }
}

// ── the answering machine ──────────────────────────────────────────────────
export const pendingDir = (fleetDir) => path.join(fleetDir, 'paired-reply');

// What the answer needs to find its way back, written when the ask arrives: the ticket, the
// pairing to sign with (by id, in the pairing file at `peers`), who asked, what was asked, and
// where to audit. Never a secret — the sender reads that from the pairing file itself.
export function writePending(fleetDir, rec) {
  if (!TICKET_OK.test(String(rec.ticket || ''))) throw new Error('not a reply ticket');
  sweepPending(fleetDir);
  const t = now();
  writePrivate(path.join(pendingDir(fleetDir), `${rec.ticket}.json`), { v: 1, ...rec, created: t, exp: t + TICKET_TTL });
}
export function readPending(fleetDir, ticket) {
  if (!TICKET_OK.test(String(ticket || ''))) return null;
  return readJson(path.join(pendingDir(fleetDir), `${ticket}.json`));
}
export function dropPending(fleetDir, ticket) {
  if (!TICKET_OK.test(String(ticket || ''))) return;
  try { fs.unlinkSync(path.join(pendingDir(fleetDir), `${ticket}.json`)); } catch {}
}
// TAKEN, not read: the one sender that renames it owns the answer, so two Stops cannot send twice.
export function takePending(fleetDir, ticket) {
  if (!TICKET_OK.test(String(ticket || ''))) return null;
  const f = path.join(pendingDir(fleetDir), `${ticket}.json`), mine = `${f}.sending.${process.pid}`;
  try { fs.renameSync(f, mine); } catch { return null; }
  const rec = readJson(mine);
  try { fs.unlinkSync(mine); } catch {}
  return rec && rec.ticket === ticket ? rec : null;
}
export function sweepPending(fleetDir, at = now()) {
  const dir = pendingDir(fleetDir);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    const f = path.join(dir, n);
    try { if (fs.statSync(f).mtimeMs / 1000 + TICKET_TTL < at) fs.unlinkSync(f); } catch {}
  }
}
