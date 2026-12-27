// lib/paired-push.mjs — what a machine tells the one paired with it, so that a phone subscribed on
// either rings for both (docs/mobile.md §9). Pure: fleet-serve reads the fleet, asks and sends.
//
// IT CROSSES AS STATE, NOT AS EVENTS. The machine with the subscription runs the rules it has over these
// rows as over its own (pushEvents, waitingEvents, askEvents), so there is no second set of them, and the
// other machine keeps nothing about who has been told what.
//
// WHAT CROSSES IS THAT SOMETHING WAITS, NEVER WHAT. A project's name, a session's name, a status word; for
// a lead's items and a permission dialog, a digest that says "the same one" and nothing else. How long it has
// waited goes as seconds, not as a time, so the two clocks need not agree (`ago`, lib/push-state.mjs).
import crypto from 'node:crypto';

export const MOST = { sessions: 500, leads: 100, items: 100, asks: 100, devices: 40 };
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url').slice(0, 16);

// ── what goes ───────────────────────────────────────────────────────────────
//   rows    lib/fleet-scan.mjs scanStatus()      shown   [{ sock, name }], the projects that machine may see
//   held    heldScan(): { rows, socks }          asks    collectAsks(), each with `lead`, leadWake()'s word
// Nothing to say is null, so the caller leaves the field out: a machine whose projects are all private
// and one where nothing runs read the same.
//   NOT READ IS NOT NOTHING. What a machine could not read is named in `unread`, one word for each half, and
// the other machine then keeps what it knew of that half, as it does for one that does not answer. Never whose
// or why, and said whether or not anything there is private, or the word itself would tell.
export const HALVES = ['push', 'asks', 'ghosts'];
export function outgoing({ rows = [], shown = [], ghostSock = '', held = { rows: [], socks: new Set() }, asks = [], now: t = 0 }) {
  const ago = (at) => (t && at > 0 ? Math.max(0, Math.floor(t - at)) : null);
  const name = new Map(shown.map(t => [t.sock, t.name]));
  const sessions = rows.filter(r => name.has(r.sock)).slice(0, MOST.sessions)
    .map(r => ({ project: name.get(r.sock), sock: r.sock, slot: r.slot, status: r.status, ...(r.status === 'need-you' && ago(r.began || r.ts) !== null ? { ago: ago(r.began || r.ts) } : {}), ...(r.turn ? { turn: r.turn } : {}), ...(ghostSock && r.sock === ghostSock ? { ghost: true } : {}) }));
  const waits = (r) => r.state === 'waiting' || r.state === 'question';
  // Every lead, one with nothing waiting too: its first item is news only to somebody who saw it had none.
  const leads = [...held.socks].filter(s => name.has(s)).slice(0, MOST.leads)
    .map((s) => { const own = held.rows.filter(r => r.sock === s && waits(r)).slice(0, MOST.items); return { project: name.get(s), sock: s, items: own.map(r => digest(r.key)), ago: own.map(r => ago(r.since / 1000)) }; });
  const dialogs = asks.filter(a => name.has(a.sock)).slice(0, MOST.asks)
    .map(a => ({ project: name.get(a.sock), sock: a.sock, slot: a.session, id: digest(a.prompt.fingerprint), lead: a.lead || '' }));
  return sessions.length + leads.length + dialogs.length ? { sessions, leads, asks: dialogs } : null;
}

// ── what comes in ───────────────────────────────────────────────────────────
// Another machine's word, field by field. A row that is not exactly one is dropped, never mended.
//   A socket is prefixed with the machine's key, so no row there can stand for one here: every project
// has a session called `master`.
const list = (v, n) => (Array.isArray(v) ? v : []).slice(0, n).filter(r => r && typeof r === 'object');
const text = (v) => typeof v === 'string' && /^[^\x00-\x1f\x7f]{1,100}$/.test(v);
const word = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v);
const place = (r) => text(r.project) && text(r.sock) && !r.sock.includes('/');
const TURNS = new Set(['resume', 'resumed', 'heartbeat', 'heartbeat-ok']);
//   `t` is when the answer came, so a wait is never taken for older than it is.
export function incoming(j, host, t = 0) {
  const at = (r) => ({ host, sock: `${host}/${r.sock}`, project: `${r.project} on ${host}`, addr: `${r.project}@${host}` });
  const since = (ago, unit = 1) => (Number.isInteger(ago) && ago >= 0 && t ? (t - ago) * unit : undefined);
  const rows = list(j?.sessions, MOST.sessions).filter(r => place(r) && text(r.slot) && word(r.status))
    .map(r => ({ ...at(r), slot: r.slot, status: r.status, ts: since(r.ago), ...(TURNS.has(r.turn) ? { turn: r.turn } : {}), ...(r.ghost === true ? { ghost: true } : {}) }));
  const leads = list(j?.leads, MOST.leads).filter(r => place(r) && Array.isArray(r.items));
  const asks = list(j?.asks, MOST.asks).filter(r => place(r) && text(r.slot) && word(r.id))
    .map(r => ({ ...at(r), session: r.slot, prompt: { fingerprint: r.id }, lead: r.lead === 'landed' || r.lead === 'none' ? r.lead : '' }));
  return { rows, asks, held: { socks: new Set(leads.map(r => at(r).sock)),
    rows: leads.flatMap(r => r.items.slice(0, MOST.items).map((key, i) => ({ ...at(r), key, state: 'waiting', since: since(r.ago?.[i], 1000) })).filter(i => word(i.key))) } };
}

// How long a reading of a pane that waits is good for, `ts` being when its record last changed: twenty seconds
// for a minute (a dialog may be drawn a moment after its record), then five minutes. This look runs every
// three seconds all day, and each reading is a process.
export const goodFor = (ts, t) => (t - ts < 60 ? 20 : 300);
export const cleanUnread = (v) => new Set((Array.isArray(v) ? v : []).slice(0, 10).filter(w => HALVES.includes(w)));

// ── NO DOUBLE RING, AND NEVER NONE ──────────────────────────────────────────
// A phone may be subscribed on both machines. Each says which devices it rings ITSELF, and the other
// leaves those out for that machine's events. A mistake here is silence, so a machine names a device only
// for what it would really send it: `app` only while Apple takes its pushes, a device not at all after a
// send that failed, and `workers` as that device's switch stands THERE. In doubt he is told twice.
//   Two subscriptions are one phone by the app's own token, or by the tailnet address both came from. Two
// apps with different tokens are two phones whatever their address says. With neither, nothing can tell.
export const deviceMark = (from) => (from ? digest(`from:${from}`) : '');
export const cleanDevices = (v) => list(v, MOST.devices).map(d => ({ app: word(d.app) ? d.app : '', from: word(d.from) ? d.from : '', workers: d.workers === true })).filter(d => d.app || d.from);
export const sameDevice = (a, b) => (a.app && b.app ? a.app === b.app : !!a.from && a.from === b.from);

// WHAT WAS LEFT TO THE OTHER MACHINE IS LOOKED AT AGAIN FOR A WHILE. It named the device, then its send
// failed: its next answer no longer names it, and this machine sends the event after all. A machine that
// does not answer has said nothing, and one missed answer must not ring everything twice: only one still
// silent when the time is up is taken for one that may never have sent it.
export const TRUST = 120;
//   left  [{ ev, endpoint, at }]    done(l) -> boolean    covered(l) -> true, false, or null for a silent
// machine                           returns { left, send }
export function recheck(left, { now: t, covered, done }) {
  const keep = [], send = [];
  for (const l of left) {
    if (done(l)) continue;
    const named = covered(l), over = t - l.at > TRUST;
    if (over ? named === null : named === false) send.push(l); else if (!over) keep.push(l);
  }
  return { left: keep, send };
}
