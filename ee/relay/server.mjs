#!/usr/bin/env node
// ee/relay/server.mjs — the relay: it signs machines in, routes a phone's socket to its
// machine's link, and keeps the limits (docs/relay.md §4, §5.1-§5.3, §10).
//
// IT HOLDS NOTHING WORTH STEALING AND DECIDES NOTHING WORTH FORGING. A machine signs in with an
// Ed25519 signature over a fresh challenge and this relay's own URL, checked against a public key
// enrolled at join (§5.1), so the database is a list of public keys and a copy of it signs in
// nobody. A phone's bytes are Noise messages between two ends that pinned each other's keys, and
// the relay copies each one whole without reading it (§5.3): it cannot tell a request from a
// keystroke, and anything it might change, drop or reorder fails decryption at the far end. What
// is left to it is availability, and the limits below are how it keeps that on a shared host.
//
// WHAT IT TOUCHES. One loopback port, behind the box's Caddy. It answers WebSocket upgrades on
// /relay/v1/machine and /relay/v1/phone and 404 to everything else: no page, no file, no cookie.
// It opens no outbound connection of any kind (the unit enforces that as well: IPAddressDeny=any),
// and test/relay asserts this file names no API that could. It writes only under its data
// directory, and nothing it writes holds a frame, a header, a User-Agent or a full address.
//
// THE ADDRESS a limit counts against. Behind Caddy every socket comes from loopback, so the
// client's address is read from X-Forwarded-For exactly as the Team server reads it (the same
// function: ee/team/server/proxy.mjs, right to left over the trusted proxies), and only when the
// operator said there is a proxy. Otherwise every client would be one address, and 16 sockets
// from anyone would lock everyone out.
import { isMain } from '../../lib/is-main.mjs';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { wsAccept, turnAway } from '../../lib/relay/ws.mjs';
import * as P from '../../lib/relay/protocol.mjs';
import { clientIp, trustedProxies } from '../team/server/proxy.mjs';
import * as S from './store.mjs';

// docs/relay.md §10. Every one can be changed for a test or a host (GFR_LIMITS, JSON), and the
// per-machine ones for one machine (relay-admin caps).
export const LIMITS = Object.freeze({
  streams: 8,                 // phone streams per machine, at once
  newPerMin: 30,              // new phone streams per machine, a minute
  addrSockets: 16,            // sockets per client address that have shown nothing yet, at once
  addrPerMin: 60,             // ...and new ones of those, a minute
  addrPhones: 64,             // phone sockets per client address, at once
  signIn: 10000,              // a link that has not signed in
  firstFrame: 10000,          // a phone socket with no first frame
  idle: 60000,                // a stream with no frame either way
  linkSilence: 75000,         // a link that sent nothing (it pings every 25 s)
  control: 10000,             // a control link (join, rotate, leave) with nothing to do
  slowReader: 1 << 20,        // bytes queued for one stream's reader before it closes
  rate: 4 << 20,              // bytes a second per machine, both ways together...
  burst: 16 << 20,            // ...with this much in hand
  month: 20 * 2 ** 30,        // bytes per machine per calendar month (UTC)
  sockets: 512,               // every socket the relay holds
  lines: 4096,                // ...and every connection, with those that never ask for a socket or are on their way out
  strange: 16 << 10,          // bytes a socket may send in all before it has shown a key or an id
  queued: 48 << 20,           // bytes on their way to all of them and not taken: the one with most is cut
  held: 16,                   // sockets held back for their rate, at once: the one that spent most is cut
  usageFlush: 30000,
  logDays: 14,
  logMost: 64 << 20,          // what a day's log may grow to (store.mjs Log)
  dbPoll: 1000,
  rotates: 3,                 // new link keys per machine, a minute
  // COMPUTERS THAT JOINED BY THEMSELVES (store.mjs maySignUp), which may be anybody's. Each has less than an
  // invited one, and all of them together have a part of this relay and never the whole: with their own four
  // phones each, a hundred of them would hold 500 of the 512 sockets.
  selfMax: 100,               // how many there are
  selfPerNet: 3,              // new ones from one network (/24, /48) in 24 hours
  selfNoPhone: 24 * 3600000,  // one that no phone has used is let go
  selfUnseen: 60 * 24 * 3600000,   // ...and one that nobody has seen
  selfStreams: 4,             // phone streams, at once, to one of them...
  selfPhones: 128,            // ...and to all of them
  selfMonth: 5 * 2 ** 30,     // bytes a calendar month for one of them: about nine hours of looking at it a day
  selfDay: 50 * 2 ** 30,      // bytes a day (UTC) for all of them
  selfRate: 16 << 20,         // bytes a second for all of them...
  selfBurst: 64 << 20,        // ...with this much in hand
  selfQueued: 32 << 20,       // of `queued`, what all of them may have
  selfHeld: 8,                // ...and of `held`
  selfFrame: 512,             // what a frame counts for in their rate at least, for one of a byte is work too
  selfLinks: 20,              // sign-ins of one of them, a minute
  selfSweep: 3600000,         // how often the list is looked through for places to give back
});
// What `relay-admin caps` may set for one machine, and what one has: its own, over what its kind has.
export const CAPS = Object.freeze(['streams', 'newPerMin', 'rate', 'burst', 'month']);
export const capsFor = (m, L = LIMITS) => ({ ...L, ...(m?.self ? { streams: L.selfStreams, month: L.selfMonth } : {}), ...(m?.caps || {}) });

const b64u = (b) => Buffer.from(b).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s), 'base64url');
const json = (m) => { try { return JSON.parse(m); } catch { return null; } };
// One timestamp list per key, trimmed to the last minute: how many in the last 60 s, and when
// the oldest of them leaves the window.
function window60(map, key, now) {
  const a = (map.get(key) || []).filter((t) => now - t < 60000);
  map.set(key, a);
  return a;
}

export function verifyLink(pub, url, challenge, sig) {
  try {
    const x = fromB64u(pub), s = fromB64u(sig);
    if (x.length !== 32 || s.length !== 64) return false;
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64u(x) }, format: 'jwk' });
    return crypto.verify(null, Buffer.from(P.linkMessage(url, challenge)), key, s);
  } catch { return false; }
}

export async function startRelay(opts = {}) {
  const dir = opts.data;
  if (!dir) throw new Error('the relay needs a data directory (--data or GFR_DATA)');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const L = { ...LIMITS, ...(opts.limits || {}) };
  const log = new S.Log(dir, { days: L.logDays, most: L.logMost });
  const proxies = trustedProxies(opts.trustedProxies || '');
  const trust = !!opts.trustProxy;
  let url = opts.url ? P.normalizeRelayUrl(opts.url) : null;
  // The addresses this relay had before. The one a machine joined at is inside its signature, so a
  // relay that moved to another host refused every machine it already had: "bad signature", with the
  // right key. They stay good for who is enrolled, and for nobody new: a join names the present one.
  const before = (opts.oldUrls || []).map((u) => P.normalizeRelayUrl(u));
  const signedHere = (pub, challenge, sig) => [url, ...before].some((u) => verifyLink(pub, u, challenge, sig));

  let db = S.readDb(dir), dbStamp = S.stampOf(S.files(dir).db);
  let usage = S.readUsage(dir), usageDirty = false;
  const live = new Map();               // machine id -> the link that carries its streams
  const all = new Set();                // every socket, for the 512 and for shutdown
  const addrOpen = new Map(), addrPhones = new Map(), addrNew = new Map(), linkNew = new Map(), machineNew = new Map(), rotateNew = new Map(), limitSaid = new Map();
  let stopping = false, swept = Date.now();

  const capsOf = (id) => capsFor(db.machines[id], L);
  const isOk = (id) => !!db.machines[id] && !db.machines[id].disabled && !db.machines[id].held;
  // One `limit` line per limit and key a minute: a client knocking at a limit is one fact, not
  // a thousand lines on a shared disk.
  function limitHit(which, fields) {
    const k = `${which}:${fields.machine || fields.net || ''}`, now = Date.now();
    if (now - (limitSaid.get(k) || 0) < 60000) return;
    limitSaid.set(k, now);
    log.write('limit', { which, ...fields });
  }
  function reload() {
    const st = S.stampOf(S.files(dir).db);
    if (st === dbStamp) return;
    try { db = S.readDb(dir); dbStamp = st; } catch (e) { process.stderr.write(`relay: ${e.message} — keeping the list it had\n`); return; }
    // A machine the admin removed or disabled is cut now, not at its next sign-in.
    for (const [id, link] of live) if (!isOk(id)) dropLink(link, !db.machines[id] ? 'removed' : db.machines[id].disabled ? 'disabled' : 'held');
  }
  function save(fn) { const r = S.updateDb(dir, fn); db = r.db; dbStamp = S.stampOf(S.files(dir).db); return r.value; }

  // ── those that joined by themselves, together ───────────────────────────────────────────────
  const itself = (id) => !!db.machines[id]?.self;
  const theirs = () => [...live.values()].filter((l) => itself(l.id)).flatMap((l) => [...l.streams.values()].map((st) => [l, st]));
  const spentToday = (now) => (usage.self?.day === S.dayOf(now) ? usage.self.bytes : 0);
  // The places nobody uses, given back. And those that are here are written down as seen, once a day: a line
  // may hold for longer than selfUnseen, and a relay that fell over never wrote when it ended.
  function sweep(now) {
    swept = now;
    const gone = S.letGo(db, (id) => live.has(id), L, now);
    const seen = [...live.keys()].filter((id) => itself(id) && !(now - Date.parse(db.machines[id].last_seen || 0) < 24 * 3600000) && !gone.includes(id));
    if (!gone.length && !seen.length) return;
    save((d) => {
      for (const id of gone) delete d.machines[id];
      for (const id of seen) if (d.machines[id]) d.machines[id].last_seen = new Date(now).toISOString();
    });
    for (const id of gone) { log.write('let_go', { machine: id }); buckets.delete(id); if (live.has(id)) dropLink(live.get(id), 'removed'); }
  }

  // ── what the sockets hold, in this program and under it ──────────────────────────────────────
  // WHAT THE OTHER END HAS NOT TAKEN. What Node has queued is the small part: under it the kernel keeps up to 4 MB
  // for each socket, says nothing of it, and counts it as this service's memory, which has an end (MemoryMax). So every
  // OWED bytes a ping goes along, which any WebSocket answers by itself: what was sent before the last one answered has
  // arrived. Its eight bytes are random, so that nobody answers one that they have not read.
  //   The sum is kept as it goes, so what one message costs does not grow with how many lines there are. Only when it is
  // over is every line looked at, and then one of them goes.
  //   A frame counts for FRAME more than its bytes: that is what one costs that waits, however small it is.
  const OWED = 64 * 1024, FRAME = 512;
  // The line of every machine and every phone that has a stream, until the kernel has let go of the socket, which is
  // later than the stream's end.
  const carried = new Map();
  // What waits for all of them, and of that what waits for those that joined by themselves.
  let owed = 0, lent = 0, looks = 0;
  const add = (o, n) => { owed += n; if (o.self) lent += n; };
  function watch(ws, link, st = null) {
    carried.set(ws, { link, st, self: itself(link.id), out: 0, asked: 0, took: 0, marks: new Map() });
    ws.known();
    ws.on('pong', (p) => took(ws, p.toString('latin1')));
    // A ping asks for bytes too, and either is a frame that is read: they are paid for like any other.
    ws.on('answered', (n) => sent(ws, n));
    ws.on('control', (n) => spend(link, n, st));
    ws.socket.once('close', () => gone(ws));
  }
  function sent(ws, n) {
    const o = carried.get(ws);
    if (!o) return;
    o.out += n + FRAME;
    if (o.out - o.asked < OWED) return;
    const k = crypto.randomBytes(8);
    add(o, o.out - o.asked); o.asked = o.out;
    o.marks.set(k.toString('latin1'), o.out); ws.ping(k);
    if (owed > L.queued || lent > L.selfQueued) crowded();
  }
  // One answer speaks for all that went before it, so the marks until then are done with, answered or not.
  function took(ws, k) {
    const o = carried.get(ws), at = o?.marks.get(k);
    if (at === undefined) return;
    add(o, o.took - at); o.took = at;
    for (const [m, n] of o.marks) { if (n > at) break; o.marks.delete(m); }
  }
  function gone(ws) {
    const o = carried.get(ws);
    if (!o) return;
    add(o, o.took - o.asked); carried.delete(ws);
  }
  function crowded() {
    looks++;
    const all = [...carried].sort(([, a], [, b]) => (b.asked - b.took) - (a.asked - a.took));
    const until = (some, over, which) => {
      for (const [ws, o] of some) {
        if (!over()) return;
        limitHit(which, { machine: o.link.id });
        gone(ws);
        cut(o.link, o.st, 'slow_reader');
      }
    };
    // Those that joined by themselves are asked for their own part first, so that a crowd of them never takes what the others have.
    until(all.filter(([, o]) => o.self), () => lent > L.selfQueued, 'self_queued');
    until(all.filter(([ws]) => carried.has(ws)), () => owed > L.queued, 'queued');
  }
  // A line that is ended without a word: it takes nothing, or it is being held back, so it would not read one.
  function cut(link, st, why) {
    if (st) endStream(link, st, why); else dropLink(link, why);
    (st || link).ws.terminate();
  }
  // Held back is not free either: what the sender had on its way waits in the kernel, some MB of it for each socket.
  // So few are held at once, and past that the one whose machine has spent the most is cut. One that is caught among
  // many that push has spent the least of them.
  const held = new Map();
  function hold(sock, link, st) {
    held.set(sock, { link, st });
    for (const s of held.keys()) if (s.destroyed) held.delete(s);
    const few = (which, most, name) => {
      for (;;) {
        const some = [...held].filter(which);
        if (some.length <= most) return;
        const [s, x] = some.sort((a, b) => (buckets.get(a[1].link.id)?.tokens ?? 0) - (buckets.get(b[1].link.id)?.tokens ?? 0))[0];
        held.delete(s);
        limitHit(name, { machine: x.link.id });
        cut(x.link, x.st, 'limit');
      }
    };
    few(([, x]) => itself(x.link.id), L.selfHeld, 'self_held');
    few(() => true, L.held, 'held');
  }

  // ── bandwidth: a token bucket per machine, both directions together ─────────────────────────
  // No frame costs less of the rate than LEAST: reading one is work, however little is in it. The month is what was sent.
  const buckets = new Map(), LEAST = 64;
  // How long until this much is there again: 0 while it is.
  function take(key, n, rate, burst, now) {
    const b = buckets.get(key) || { tokens: burst, at: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 1000) * rate) - n;
    b.at = now;
    buckets.set(key, b);
    return b.tokens < 0 ? Math.ceil((-b.tokens / rate) * 1000) : 0;
  }
  function spend(link, n, st = null) {
    const id = link.id, sock = (st || link).ws.socket;
    const c = capsOf(id), now = Date.now(), self = itself(id), cost = Math.max(n, self ? L.selfFrame : LEAST);
    const own = take(id, cost, c.rate, c.burst, now), all = self ? take('self', cost, L.selfRate, L.selfBurst, now) : 0;
    // Over: stop reading the socket the bytes came from until the bucket is back above zero.
    // That holds back the sender, through TCP, and costs what `hold` says.
    if ((own || all) && !sock.destroyed) {
      if (own) limitHit('rate', { machine: id });
      if (all) limitHit('self_rate', {});
      sock.pause();
      clearTimeout(sock.gfrResume);
      sock.gfrResume = setTimeout(() => { held.delete(sock); if (!sock.destroyed) sock.resume(); }, Math.max(own, all));
      hold(sock, link, st);
    }
    const m = S.monthOf(now);
    if (usage.month !== m) usage = { month: m, bytes: {} };
    if (self) {
      (usage.lent ||= {})[id] = true;
      usage.self = { day: S.dayOf(now), bytes: spentToday(now) + n };
      if (usage.self.bytes > L.selfDay) { limitHit('self_day', {}); for (const [l, st] of theirs()) endStream(l, st, 'limit'); }
    }
    usage.bytes[id] = (usage.bytes[id] || 0) + n;
    usageDirty = true;
    if (usage.bytes[id] > c.month) {
      limitHit('month', { machine: id });
      for (const s of [...link.streams.values()]) endStream(link, s, 'limit');
    }
  }
  // A machine that was taken off leaves no count behind. One that had joined by itself does, until the month is over:
  // it comes back as itself whenever it likes, and would have a new month each time.
  function flushUsage() {
    for (const id of Object.keys(usage.bytes)) if (!db.machines[id] && !usage.lent?.[id]) { delete usage.bytes[id]; usageDirty = true; }
    if (usageDirty) { usageDirty = false; try { S.writeUsage(dir, usage); } catch {} }
  }

  // ── streams ─────────────────────────────────────────────────────────────────────────────────
  // A stream ends once, whichever side ends it, and the log line says which and why.
  function endStream(link, st, why, { toMachine = true, toPhone = true } = {}) {
    if (st.ended) return;
    st.ended = true;
    link.streams.delete(st.sid);
    if (toMachine && link.ws.open) link.ws.send(P.closeFrame(st.sid, why));
    if (toPhone) st.ws.close(4000 + (P.WHY[why] || P.WHY.protocol), why);
    log.write('stream', { machine: link.id, opened: new Date(st.opened).toISOString(), up: st.up, down: st.down, why });
  }

  // ── a client address ────────────────────────────────────────────────────────────────────────
  // WHAT AN ADDRESS IS HELD TO IS WHAT HAS SHOWN NOTHING YET. An address is not a person: one server
  // can hold a space for each of many people, and a mobile operator puts many behind one. So a socket
  // gives its place back once it has shown what a stranger cannot: a machine its link key, a phone the
  // id of a machine that is connected. What holds it from there is the machine's own: the newest link
  // wins, so one key is one socket, and its phones have their number and their minute (LIMITS).
  //   Phones have a second number, of all of them at an address, since one id is enough to be let in.
  const more = (map, key) => map.set(key, (map.get(key) || 0) + 1);
  const less = (map, key) => { const n = (map.get(key) || 1) - 1; if (n > 0) map.set(key, n); else map.delete(key); };
  function placeAt(addr, kind, now) {
    const recent = window60(addrNew, addr, now);
    if ((addrOpen.get(addr) || 0) >= L.addrSockets || recent.length >= L.addrPerMin) return null;
    if (kind === 'phone' && (addrPhones.get(addr) || 0) >= L.addrPhones) return null;
    let open = false;
    return {
      take() { open = true; recent.push(now); more(addrOpen, addr); if (kind === 'phone') more(addrPhones, addr); },
      // `minute`: its mark in the minute goes back too.
      known(minute) {
        if (!open) return;
        open = false; less(addrOpen, addr);
        const a = addrNew.get(addr) || [], i = minute ? a.indexOf(now) : -1;
        if (i >= 0) a.splice(i, 1);
      },
      gone() { if (open) less(addrOpen, addr); open = false; if (kind === 'phone') less(addrPhones, addr); },
    };
  }

  // ── a machine's link ────────────────────────────────────────────────────────────────────────
  function dropLink(link, why) {
    if (link.down) return;
    link.down = true;
    const code = why === 'replaced' ? 4000 + P.WHY.replaced : why === 'disabled' || why === 'removed' ? 4010 : 4000 + P.WHY.relay_stopping;
    for (const st of [...link.streams.values()]) endStream(link, st, why === 'replaced' ? 'replaced' : why === 'stopping' ? 'relay_stopping' : 'machine_closed', { toMachine: false });
    if (why === 'replaced') link.ws.send(JSON.stringify({ t: 'replaced' }));
    if (why === 'disabled' || why === 'removed') link.ws.send(JSON.stringify({ t: 'disabled' }));
    link.ws.close(code, why);
    linkGone(link, why);
  }
  function linkGone(link, why) {
    if (!link.id || link.control) return;
    if (live.get(link.id) === link) live.delete(link.id);
    if (link.logged) return;
    link.logged = true;
    log.write('link_down', { machine: link.id, label: db.machines[link.id]?.label || '', why, up_s: Math.round((Date.now() - link.upAt) / 1000) });
    // Written once a minute at most: whoever holds one key could otherwise come and go for as long as they
    // liked, and each time the whole list is written while everybody else waits.
    const rec = db.machines[link.id];
    if (rec && !stopping && !(Date.now() - Date.parse(rec.last_seen || 0) < 60000)) { try { save((d) => { if (d.machines[link.id]) d.machines[link.id].last_seen = new Date().toISOString(); }); } catch {} }
  }
  function refuse(ws, link, reason, logReason, text) {
    log.write('link_refused', { reason: logReason || reason, net: link.net, ...(link.id ? { machine: link.id } : {}) });
    ws.send(JSON.stringify({ t: 'refused', reason, ...(text ? { text } : {}) }));
    ws.close(4011, reason);
  }
  // A refusal that is a limit's: limitHit has written its one line a minute.
  const noRoom = (ws, reason, text) => { ws.send(JSON.stringify({ t: 'refused', reason, text })); ws.close(4011, reason); };
  function onMachine(ws, addr, place) {
    const challenge = crypto.randomBytes(32);
    const link = { ws, net: S.netOf(addr), id: null, control: false, state: 'signin', streams: new Map(), nextSid: 1, upAt: 0, lastIn: Date.now() };
    ws.send(JSON.stringify({ t: 'challenge', challenge: b64u(challenge) }));
    let timer = setTimeout(() => { if (link.state === 'signin') refuse(ws, link, 'timeout', null, 'no sign-in within the time allowed'); }, L.signIn);
    const controlTimer = () => { clearTimeout(timer); timer = setTimeout(() => ws.close(1000, 'done'), L.control); };
    ws.socket.on('data', () => { link.lastIn = Date.now(); });
    ws.on('close', () => { clearTimeout(timer); if (link.state === 'live') { for (const st of [...link.streams.values()]) endStream(link, st, 'machine_closed', { toMachine: false }); linkGone(link, 'closed'); } });
    ws.on('message', (m, bin) => {
      if (link.state === 'signin') {
        const j = bin ? null : json(m);
        if (!j || j.v !== P.PROTOCOL_V) return refuse(ws, link, 'protocol', null, 'the relay speaks protocol 1');
        if (j.t === 'auth') {
          // The list as it is now, not as it was a second ago: a space that has just been started signs
          // in at once, and it may have been held right before (door.mjs).
          reload();
          const id = String(j.machine || ''), rec = P.ID_RE.test(id) ? db.machines[id] : null;
          link.id = P.ID_RE.test(id) ? id : null;
          // An unknown id and a bad signature get the same answer, so a stranger learns nothing
          // about which ids exist; the log keeps which it was.
          if (!rec) return refuse(ws, link, 'unknown', 'unknown_id', 'this relay does not know this machine or its link key');
          if (!signedHere(rec.pub, challenge, j.sig)) return refuse(ws, link, 'unknown', 'bad_signature', 'this relay does not know this machine or its link key');
          if (rec.disabled) return refuse(ws, link, 'disabled', null, 'this relay has disabled this machine');
          // A word of its own: told `disabled`, a machine asks again only after a minute.
          if (rec.held) return refuse(ws, link, 'held', null, 'this relay takes no link of this machine for the moment');
          if (rec.self && !j.control && window60(linkNew, id, Date.now()).length >= L.selfLinks) { limitHit('self_links', { machine: id }); return noRoom(ws, 'limit', 'this machine connects too often'); }
          clearTimeout(timer);
          ws.send(JSON.stringify({ t: 'ok', machine: id, label: rec.label || '' }));
          if (j.control) { link.control = true; link.state = 'control'; link.challenge = challenge; return controlTimer(); }
          const old = live.get(id);
          if (old) dropLink(old, 'replaced');
          link.state = 'live'; link.upAt = Date.now(); link.challenge = challenge;
          // Its minute goes back once a minute: that is a relay that started again and has everybody back
          // at once. A machine that comes more often than that is counted, or one key could dial without end.
          const ups = window60(linkNew, id, link.upAt);
          place.known(!ups.length);
          ups.push(link.upAt);
          live.set(id, link);
          watch(ws, link);
          log.write('link_up', { machine: id, label: rec.label || '', net: link.net });
          return;
        }
        if (j.t === 'join') {
          if (!verifyLink(j.link_pub, url, challenge, j.sig)) return refuse(ws, link, 'bad_signature', null, 'the join was not signed by the key it enrols');
          let out;
          try {
            out = save((d) => {
              const f = S.inviteFor(d, j.invite);
              if (f.why) return f;
              f.inv.used = new Date().toISOString();
              let id; do id = S.newMachineId(); while (d.machines[id]);
              d.machines[id] = { pub: b64u(fromB64u(j.link_pub)), label: f.inv.label || '', created: new Date().toISOString() };
              f.inv.machine = id;
              return { id, label: f.inv.label || '' };
            });
          } catch (e) { return refuse(ws, link, 'unavailable', 'store_failed', 'the relay could not save this machine'); }
          if (out.why) return refuse(ws, link, 'invite', out.why, 'that invite is unknown, used or expired');
          clearTimeout(timer);
          link.id = out.id; link.control = true; link.state = 'control'; link.challenge = challenge;
          log.write('join', { machine: out.id, label: out.label, net: link.net });
          ws.send(JSON.stringify({ t: 'ok', machine: out.id, label: out.label }));
          return controlTimer();
        }
        // A COMPUTER THAT JOINS BY ITSELF, with no invite (store.mjs maySignUp). It says its key and nothing
        // else: no name, and nothing of who it belongs to. Whether this relay takes none, is full, or has had
        // enough from that network today is one answer: which of them is for the log, not for a stranger.
        if (j.t === 'signup') {
          if (!verifyLink(j.link_pub, url, challenge, j.sig)) return refuse(ws, link, 'bad_signature', null, 'the sign-up was not signed by the key it enrols');
          const pub = b64u(fromB64u(j.link_pub));
          reload();
          let may = S.maySignUp(db, pub, link.net, L);
          if (may.why === 'full') { try { sweep(Date.now()); } catch {} may = S.maySignUp(db, pub, link.net, L); }
          if (may.id && !may.had) {
            try { may = save((d) => { const m = S.maySignUp(d, pub, link.net, L); if (m.id && !m.had) S.addByItself(d, m.id, pub, link.net); return m; }); }
            catch { return refuse(ws, link, 'unavailable', 'store_failed', 'the relay could not save this machine'); }
          }
          if (may.why === 'disabled') return refuse(ws, link, 'disabled', null, 'this relay has disabled this machine');
          if (may.why === 'held') return refuse(ws, link, 'held', null, 'this relay takes no link of this machine for the moment');
          if (may.why) { limitHit(`signup_${may.why}`, { net: link.net }); return noRoom(ws, 'no_room', 'this relay takes no new computers right now'); }
          clearTimeout(timer);
          link.id = may.id; link.control = true; link.state = 'control'; link.challenge = challenge;
          if (!may.had) log.write('signup', { machine: may.id, net: link.net });
          ws.send(JSON.stringify({ t: 'ok', machine: may.id, label: '' }));
          return controlTimer();
        }
        return refuse(ws, link, 'protocol', null, 'expected auth or join');
      }
      // Signed in: a control request (text), or a frame (binary) on a live link.
      if (!bin) {
        const j = json(m);
        if (j?.t === 'rotate') {
          const now = Date.now(), turns = window60(rotateNew, link.id, now);
          if (turns.length >= L.rotates) { limitHit('rotate', { machine: link.id }); ws.send(JSON.stringify({ t: 'refused', reason: 'limit' })); return; }
          turns.push(now);
          // The new key signs the same challenge this link signed in with: whoever holds the old
          // key (it signed in) and the new one (this) moves the enrolment. Phones notice nothing.
          if (!signedHere(j.link_pub, link.challenge, j.sig)) { ws.send(JSON.stringify({ t: 'refused', reason: 'bad_signature' })); return; }
          save((d) => { if (d.machines[link.id]) d.machines[link.id].pub = b64u(fromB64u(j.link_pub)); });
          log.write('rotate', { machine: link.id });
          ws.send(JSON.stringify({ t: 'rotated' }));
          if (link.control) controlTimer();
          return;
        }
        if (j?.t === 'leave') {
          save((d) => { delete d.machines[link.id]; });
          log.write('leave', { machine: link.id });
          ws.send(JSON.stringify({ t: 'left' }));
          const l = live.get(link.id);
          if (l && l !== link) dropLink(l, 'removed');
          return link.control ? ws.close(1000, 'left') : dropLink(link, 'removed');
        }
        return;
      }
      if (link.state !== 'live') return ws.close(4000 + P.WHY.protocol, 'protocol');
      const f = P.parseFrame(new Uint8Array(m.buffer, m.byteOffset, m.length));
      // OPEN is the relay's to send; a machine that sends one, or anything malformed, is broken.
      if (!f || f.type === P.OPEN) { for (const st of [...link.streams.values()]) endStream(link, st, 'protocol', { toMachine: false }); ws.close(4000 + P.WHY.protocol, 'protocol'); return; }
      const st = link.streams.get(f.stream);
      if (!st) return void spend(link, f.payload?.length || 0);      // a stream the relay already ended, and a frame like any other
      // The machine's reason goes to the phone as it gave it (a stream it refused is `limit`).
      if (f.type === P.CLOSE) return endStream(link, st, f.why, { toMachine: false });
      st.last = Date.now(); st.down += f.payload.length;
      // A phone it answers is one that holds its key: a stranger's first message is not (relay.md §6). Once.
      if (itself(link.id) && !db.machines[link.id].phone) { try { save((d) => { if (d.machines[link.id]) d.machines[link.id].phone = new Date().toISOString(); }); } catch {} }
      spend(link, f.payload.length);
      if (st.ended) return;
      st.ws.send(f.payload);
      sent(st.ws, f.payload.length);
      if (st.ended) return;
      if (st.ws.bufferedAmount > capsOf(link.id).slowReader) { limitHit('slow_reader', { machine: link.id }); endStream(link, st, 'slow_reader'); }
    });
  }

  // ── a phone's socket ────────────────────────────────────────────────────────────────────────
  function onPhone(ws, place) {
    let st = null, link = null;
    const timer = setTimeout(() => { if (!st) ws.close(4000 + P.WHY.protocol, 'no first frame'); }, L.firstFrame);
    // `limit` says which one, because the phone's words differ (relay.md §11): a full machine is
    // worth another try in a moment, and a spent month is not worth one until the 1st.
    const busy = (which, machine, secs) => { limitHit(which, { machine }); ws.send(JSON.stringify({ t: 'busy', retry_after: Math.max(1, Math.ceil(secs)), limit: which })); ws.close(4000 + P.WHY.limit, 'busy'); };
    ws.on('message', (m, bin) => {
      if (!st) {
        clearTimeout(timer);
        const j = bin ? null : json(m);
        if (!j || j.v !== P.PROTOCOL_V || !P.ID_RE.test(String(j.machine || ''))) return ws.close(4000 + P.WHY.protocol, 'protocol');
        const id = j.machine;
        link = isOk(id) ? live.get(id) : null;
        // Unknown, disabled and offline are one answer; only a machine that exists and is
        // allowed has a last_seen to give.
        if (!link) { ws.send(JSON.stringify({ t: 'offline', last_seen: isOk(id) ? db.machines[id].last_seen || null : null })); return ws.close(4000 + P.WHY.machine_closed, 'offline'); }
        const c = capsOf(id), now = Date.now();
        if ((usage.month === S.monthOf(now) ? usage.bytes[id] || 0 : 0) > c.month) return busy('month', id, (S.nextMonthStart(now) - now) / 1000);
        if (link.streams.size >= c.streams) return busy('streams', id, 5);
        if (itself(id)) {
          if (spentToday(now) > L.selfDay) return busy('self_day', id, (S.nextDayStart(now) - now) / 1000);
          if (theirs().length >= L.selfPhones) return busy('self_phones', id, 30);
        }
        const recent = window60(machineNew, id, now);
        if (recent.length >= c.newPerMin) return busy('new_streams', id, (recent[0] + 60000 - now) / 1000);
        recent.push(now);
        st = { sid: link.nextSid++, ws, opened: now, last: now, up: 0, down: 0, pending: 0, ended: false };
        link.streams.set(st.sid, st);
        watch(ws, link, st);
        place.known(true);                  // a machine takes `newPerMin` of them, from wherever they come
        ws.send(JSON.stringify({ t: 'ok' }));
        link.ws.send(P.frame(P.OPEN, st.sid));
        return;
      }
      if (st.ended) return;
      if (!bin || !m.length) return endStream(link, st, 'protocol');
      st.last = Date.now(); st.up += m.length;
      spend(link, m.length, st);
      if (st.ended) return;
      // What this stream has queued on the machine's link, counted per stream: the link is
      // shared, so its own buffer cannot say whose bytes are waiting.
      st.pending += m.length;
      link.ws.send(P.frame(P.DATA, st.sid, new Uint8Array(m.buffer, m.byteOffset, m.length)), () => { st.pending -= m.length; });
      sent(link.ws, m.length);
      if (st.ended) return;
      if (st.pending > capsOf(link.id).slowReader) { limitHit('slow_reader', { machine: link.id }); endStream(link, st, 'slow_reader'); }
    });
    ws.on('close', () => { clearTimeout(timer); if (st && !st.ended) endStream(link, st, 'phone_left', { toPhone: false }); });
  }

  // ── the listener ────────────────────────────────────────────────────────────────────────────
  const srv = http.createServer({ maxHeaderSize: 8192 }, (req, res) => { res.writeHead(404, { 'content-length': '0' }); res.end(); });
  srv.headersTimeout = 10000;
  srv.requestTimeout = 10000;
  srv.on('clientError', (e, sock) => { try { sock.destroy(); } catch {} });
  srv.maxConnections = L.lines;
  srv.on('upgrade', (req, sock, head) => {
    let path = '';
    try { path = new URL(req.url, 'http://relay.invalid').pathname; } catch {}
    const kind = path === P.PATH_MACHINE ? 'machine' : path === P.PATH_PHONE ? 'phone' : null;
    if (!kind || stopping) return turnAway(sock, 404, 'Not Found');
    const addr = clientIp(req, { trust, proxies });
    const now = Date.now();
    if (all.size >= L.sockets) { limitHit('sockets', {}); return turnAway(sock, 503, 'Service Unavailable'); }
    const place = placeAt(S.oneOf(addr), kind, now);
    if (!place) {
      limitHit('address', { net: S.netOf(addr) });
      return turnAway(sock, 429, 'Too Many Requests');
    }
    const ws = wsAccept(req, sock, head, { maxMessage: kind === 'machine' ? P.MAX_FRAME : P.MAX_NOISE, trial: L.strange });
    if (!ws) return;
    place.take();
    all.add(ws);
    ws.on('close', () => { all.delete(ws); place.gone(); });
    if (kind === 'machine') onMachine(ws, addr, place); else onPhone(ws, place);
  });

  // Idle streams, silent links, and the admin's writes.
  const tick = setInterval(() => {
    const now = Date.now();
    reload();
    for (const link of [...live.values()]) {
      if (now - link.lastIn > L.linkSilence) { link.ws.terminate(); continue; }
      for (const st of [...link.streams.values()]) if (now - st.last > L.idle) endStream(link, st, 'idle');
    }
    for (const m of [addrNew, linkNew, machineNew, rotateNew]) for (const [k, a] of m) if (!a.length || now - a[a.length - 1] >= 60000) m.delete(k);
    for (const [k, at] of limitSaid) if (now - at >= 60000) limitSaid.delete(k);
    if (now - swept >= L.selfSweep) try { sweep(now); } catch (e) { process.stderr.write(`relay: ${e.message} — the list keeps the places nobody uses\n`); }
  }, Math.max(20, Math.min(L.dbPoll, L.idle / 4)));
  tick.unref?.();
  const flusher = setInterval(flushUsage, L.usageFlush);
  flusher.unref?.();

  await new Promise((res, rej) => { srv.once('error', rej); srv.listen(opts.port ?? 8791, opts.bind || '127.0.0.1', () => { srv.off('error', rej); res(); }); });
  const port = srv.address().port;
  // A test relay may be started without a URL and learn it from its port.
  if (!url) url = P.normalizeRelayUrl(`http://127.0.0.1:${port}/relay`);
  log.write('start', { url });

  async function close() {
    if (stopping) return;
    stopping = true;
    clearInterval(tick); clearInterval(flusher);
    for (const link of [...live.values()]) dropLink(link, 'stopping');
    for (const ws of [...all]) ws.terminate();
    flushUsage();
    log.write('stop', {});
    await new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); });
  }
  return { url, port, dir, live, sockets: all, close, limits: L, server: srv, get db() { return db; }, get waits() { return { bytes: owed, lent, looks }; }, get carried() { return carried.size; } };
}

// ── the command line ────────────────────────────────────────────────────────────────────────
const USAGE = `usage: server.mjs --url <https://host/relay> --data <dir> [--port 8791] [--bind 127.0.0.1]
                  [--old-url <https://host/relay>]... [--trust-proxy] [--trusted-proxies <cidr,...>]
                  [--limits <json>]
--old-url is an address this relay had before: the machines that joined at it go on signing in.
Each flag may come from the environment instead: GFR_URL, GFR_DATA, GFR_PORT, GFR_BIND,
GFR_OLD_URLS (separated by commas), GFR_TRUST_PROXY=1, GFR_TRUSTED_PROXIES, GFR_LIMITS.`;
export function parseArgs(argv, env = process.env) {
  const o = {
    url: env.GFR_URL || '', oldUrls: (env.GFR_OLD_URLS || '').split(',').map((u) => u.trim()).filter(Boolean), data: env.GFR_DATA || '', port: env.GFR_PORT ? Number(env.GFR_PORT) : 8791,
    bind: env.GFR_BIND || '127.0.0.1', trustProxy: env.GFR_TRUST_PROXY === '1', trustedProxies: env.GFR_TRUSTED_PROXIES || '',
    limits: env.GFR_LIMITS ? JSON.parse(env.GFR_LIMITS) : {},
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--url') o.url = v();
    else if (a === '--old-url') o.oldUrls.push(v());
    else if (a === '--data') o.data = v();
    else if (a === '--port') o.port = Number(v());
    else if (a === '--bind') o.bind = v();
    else if (a === '--trust-proxy') o.trustProxy = true;
    else if (a === '--trusted-proxies') o.trustedProxies = v();
    else if (a === '--limits') o.limits = JSON.parse(v());
    else if (a === '-h' || a === '--help') { o.help = true; }
    else throw new Error(`unknown argument: ${a}`);
  }
  if (o.help) return o;
  if (!o.url) throw new Error('--url is required: the relay URL machines are given, https://<host>/relay');
  for (const u of [o.url, ...o.oldUrls]) P.normalizeRelayUrl(u);
  if (!o.data) throw new Error('--data is required');
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) throw new Error('--port is a port number');
  for (const k of Object.keys(o.limits)) if (!(k in LIMITS)) throw new Error(`--limits: unknown limit ${k}`);
  return o;
}

if (isMain(import.meta.url)) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { process.stderr.write(`${e.message}\n${USAGE}\n`); process.exit(2); }
  if (o.help) { process.stdout.write(USAGE + '\n'); process.exit(0); }
  const r = await startRelay(o);
  process.stdout.write(`relay: ${r.url} on ${o.bind}:${r.port}, data in ${r.dir}\n`);
  const stop = async () => { await r.close(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
