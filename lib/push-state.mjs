// lib/push-state.mjs — what fleet-serve's push watch knew when it last looked, kept over a restart
// (docs/mobile.md §9). fleet-serve looks, decides and sends; this holds one rule, one file, and when each
// machine was last read.
//
// THE RULE: a wait is news when it began after this machine last looked. How long it was not looking does not
// matter. Without the file every restart was a first look, and a first look is a baseline: what began to wait
// while fleet-serve was away never rang, and what has no baseline (a sign-in, a secret, a crashed ghost) rang
// again at every one.
//
// NOTHING HERE IS WHAT ANYBODY WROTE: names, status words, ids, sizes and times. An alert held at the desk is
// written down field by field for that reason, and a device by its digest, never its token.
import fs from 'node:fs';

export const VERSION = 1;
export const LONG = 600;          // after a longer gap only what still waits is news
export const AWAY = 60;           // so long without a look at a paired machine is a gap: a laptop that slept
export const REWRITE = 60;        // the file is written when what it says changes, and once in this many seconds
const SAME_WAIT = 10;             // a paired machine's times are good to a few seconds
const MOST = 500;                 // the newest marks of each kind; a login's is never taken back

// Did what waits now begin to since the last look (createLooks)? What was not there then did, when its record is
// not older than that look. A session that waited then too did only after a gap, and when its record is of a later
// wait: `was` is the time of the one before. ONLY FOR WHAT WAITS: Claude's reminder that it is idle writes a
// finished session's record again, so the time of that one says nothing about when it answered.
export const beganSince = (ts, last, was) => !!last && Number.isFinite(ts) && ts > 0 && (was === undefined ? ts >= last.since : last.gap && ts > was + SAME_WAIT);
// What a gap longer than LONG makes old: whatever does not wait for him.
export const passes = (ev) => ev.kind === 'answer' || (ev.kind === 'account' && !ev.orgStopped);
// The machine an event is about, '' for this one.
const before = (s) => String(s || '').slice(0, Math.max(0, String(s || '').indexOf('/')));
export const hostOf = (ev) => (ev.disk ? before(ev.disk) : ev.host || before(ev.secret ? ev.id : ev.orgStopped || (ev.login && ev.sock)));

// ── WHEN EACH MACHINE WAS LAST READ ─────────────────────────────────────────
// A look comes after a gap when it is the first since a restart, when the machine gave no answer to the last one,
// or when a paired one was not asked for a while. This machine has no gap of the last kind: while it sleeps so
// does all that runs on it. A machine never read has no last look at all, and the first is a baseline.
export function createLooks() {
  const at = new Map(), broken = new Set();
  return {
    at,
    clear() { at.clear(); broken.clear(); },
    resume(t) { for (const [h, was] of at) { at.set(h, Math.min(was, t)); broken.add(h); } },
    last(h, t) {
      const since = at.get(h), gap = broken.has(h) || (h !== '' && t - since > AWAY);
      return since === undefined ? null : { since, gap, long: gap && t - since > LONG };
    },
    read(h, t) { at.set(h, t); broken.delete(h); },
    silent(h) { if (at.has(h)) broken.add(h); },
    only(hosts) { for (const h of at.keys()) if (h && !hosts.has(h)) { at.delete(h); broken.delete(h); } },
  };
}

// ── THE FILE ────────────────────────────────────────────────────────────────
// `kept` is the watch's own maps and sets, by name:
//   maps    { name: Map(key -> word or number) }      sets    { name: Set(word) }
//   lists   { name: Map(key -> Set(word)) }           asks    (host) -> { seen, wait }, `hosts` the ones it has
//   events  { name: [{ ev, at, endpoint? }] }
const word = (v) => typeof v === 'string' && v.length <= 1000 && !/[\x00-\x1f\x7f]/.test(v);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const pick = (o, words, nums = [], flags = []) => Object.fromEntries([...words.filter(k => word(o[k])), ...nums.filter(k => num(o[k])), ...flags.filter(k => o[k] === true)].map(k => [k, o[k]]));
const plain = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const REQUEST = [['request', 'what', 'ghost', 'host', 'sock', 'only'], ['at'], ['missed']];
export function tidyEvent(ev) {
  if (!plain(ev) || !word(ev.kind)) return null;
  return {
    ...pick(ev, ['kind', 'project', 'session', 'sock', 'host', 'addr', 'server', 'id', 'tool', 'orgStopped', 'disk', 'ghostHold', 'ghostCrash', 'ghostSignin', 'ghostOpening', 'when', 'outcome', 'only'],
      ['pr', 'free', 'total'], ['undelivered', 'secret', 'login', 'permission', 'untold', 'ghost', 'told', 'missed']),
    ...(plain(ev.account) ? { account: { ...pick(ev.account, ['event', 'cause', 'limit', 'workers', 'profile', 'from', 'to', 'account'], ['pct', 'until', 'stopped']),
      ...(Array.isArray(ev.account.needs_login) ? { needs_login: ev.account.needs_login.filter(word).slice(0, 20) } : {}) } } : {}),
    ...(Array.isArray(ev.items) ? { items: ev.items.filter(plain).slice(0, 20).map(i => pick(i, ['kind', 'project', 'name'], ['bytes'])) } : {}),
    ...(plain(ev.ask) ? { ask: pick(ev.ask, ...REQUEST) } : {}), ...(plain(ev.request) ? { request: pick(ev.request, ...REQUEST) } : {}),
  };
}
// Both ways, `device` turns the endpoint of a device into its name in the file and back. One that is gone since
// takes what was for it alone with it.
function forDevice(ev, device) {
  const only = ev.only ?? ev.ask?.only;
  if (only === undefined) return ev;
  const d = device(only);
  return d ? { ...ev, ...(ev.only ? { only: d } : {}), ...(ev.ask?.only ? { ask: { ...ev.ask, only: d } } : {}) } : null;
}
const each = (o, f) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, f(v, k)]));
const eventsOut = (list, device) => list.flatMap(({ ev, at, endpoint }) => {
  const e = tidyEvent(ev), one = e && forDevice(e, device);
  return one ? [{ ev: one, at, ...(endpoint ? { to: device(endpoint) } : {}) }] : [];
});
export function pack({ maps, sets, lists, asks, hosts, events }, device) {
  return {
    v: VERSION, maps: each(maps, m => [...m]), sets: each(sets, s => [...s].slice(-MOST)), lists: each(lists, m => [...m].map(([k, s]) => [k, [...s]])),
    asks: hosts.map(h => { const { seen, wait } = asks(h); return { host: h, primed: !!seen.primed, seen: [...seen], wait: [...wait].map(([k, w]) => ({ k, w: eventsOut([w], device)[0] })).filter(x => x.w) }; }),
    events: each(events, list => eventsOut(list, device)),
  };
}
// ALL OF IT OR NOTHING: the maps are filled only after every part has been read, so a file that is torn, from a
// newer version or not one of ours throws and leaves a first look. A name it does not have is empty.
//   Time stood still for what waited to be sent: the ten minutes a held alert has are minutes at the desk.
export function unpack(text, kept, { t, device }) {
  let j; try { j = JSON.parse(text); } catch { throw new Error('it is not whole'); }     // not the parser's words: they quote it
  const fill = [];
  if (!plain(j)) throw new Error('it is not one of these files');
  if (j.v !== VERSION) throw new Error(`it is from another version (${num(j.v) ? j.v : 'unknown'})`);
  const need = (ok) => { if (!ok) throw new Error('part of it is not what this version writes'); };
  const rows = (v) => { need(v === undefined || Array.isArray(v)); return v || []; };
  const pairs = (v, ok) => rows(v).map((p) => { need(Array.isArray(p) && p.length === 2 && word(p[0]) && ok(p[1])); return p; });
  const into = (m, entries) => fill.push(() => { m.clear(); for (const [k, v] of entries) m.set(k, v); });
  const words = (v) => { const w = rows(v); need(w.every(word)); return w; };
  for (const [n, m] of Object.entries(kept.maps)) into(m, pairs(j.maps?.[n], v => word(v) || num(v)));
  for (const [n, s] of Object.entries(kept.sets)) { const w = words(j.sets?.[n]); fill.push(() => { s.clear(); for (const k of w) s.add(k); }); }
  for (const [n, m] of Object.entries(kept.lists)) into(m, pairs(j.lists?.[n], Array.isArray).map(([k, v]) => [k, new Set(words(v))]));
  const back = Math.max(0, t - (new Map(pairs(j.maps?.looked, num)).get('') ?? t));
  const events = (v) => rows(v).flatMap((h) => {
    need(plain(h) && num(h.at)); const e = tidyEvent(h.ev); need(e);
    const ev = forDevice(e, device), endpoint = h.to === undefined ? undefined : device(h.to);
    return ev && (h.to === undefined || endpoint) ? [{ ev, at: Math.min(t, h.at + back), ...(endpoint ? { endpoint } : {}) }] : [];
  });
  for (const a of rows(j.asks)) {
    need(plain(a) && word(a.host));
    const seen = pairs(a.seen, word), wait = rows(a.wait).flatMap((x) => { need(plain(x) && word(x.k)); const [w] = events([x.w]); return w ? [[x.k, w]] : []; });
    fill.push(() => { const to = kept.asks(a.host); into(to.seen, seen); into(to.wait, wait); to.seen.primed = a.primed === true; });
  }
  const out = each(kept.events, (_, n) => events(j.events?.[n]));
  for (let i = 0; i < fill.length; i++) fill[i]();                    // grows while it runs: a machine's two maps
  return { events: out, long: back > LONG };
}

export function save(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
