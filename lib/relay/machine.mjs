// lib/relay/machine.mjs — the machine's half of the relay: its link, the Noise responder, and the
// tunnel that carries a phone's requests into fleet-serve's own router (docs/relay.md §5, §6, §9).
//
// THE TUNNEL IS A LISTENER, NEVER A SOCKET. A request that arrives through the relay is handed to
// an http.Server that never listens on a port: each one is written into an in-memory stream pair
// and parsed by node's own HTTP code on both sides, so every route behaves exactly as it does on
// the other two listeners (bodies, status, headers, the terminal's upgrade). The stream it arrives
// on carries this tunnel's listener identity, and that is what fleet-serve reads. It is never
// re-sent to 127.0.0.1:<port>: the localhost listener grants local trust (the terminal, no
// passkey) to a loopback request that looks like a local browser, and a tunnel that forwarded to
// it would hand every paired phone that trust (relay.md §9). The suite sends a request shaped
// exactly like a local browser's through the tunnel and asserts it gets none.
//
// WHAT THE RELAY CAN DO TO THIS CODE: drop, delay, repeat, reorder, change or forge any frame, and
// open streams of its own. A forged or changed frame fails to decrypt and the stream closes; a
// stream it opens is a handshake from a key this machine does not know, which is counted and
// closed (relay.md §6.4, §10). Nothing it sends is parsed before Noise has authenticated it,
// except the frame header that says which stream it is for.
import crypto from 'node:crypto';
import http from 'node:http';
import { Duplex } from 'node:stream';
import { EventEmitter } from 'node:events';
import * as N from './noise.mjs';
import * as P from './protocol.mjs';
import * as R from './records.mjs';
import { wsConnect, inbox, Ws } from './ws.mjs';
import { Uplink } from './uplink.mjs';

const b64u = (u) => Buffer.from(u).toString('base64url');
const fromB64u = (s) => new Uint8Array(Buffer.from(String(s || ''), 'base64url'));

// The pilot's numbers (relay.md §5.5, §10), each overridable so the suite can run them in seconds.
export const DEFAULTS = Object.freeze({
  pingEvery: 25000,            // a WebSocket ping on the link, under common proxy idle timeouts
  linkSilence: 75000,          // nothing from the relay for this long: the link is dead
  signInWithin: 10000,
  backoffMin: 1000, backoffMax: 60000, jitter: 0.2,
  backoffForget: 30000,        // a line that held this long takes one doubling back
  heldEvery: 5000,             // asked again this often while the relay holds this machine for a moment
  backoffReset: 5 * 60000,     // ...and one whose place was taken takes them all back after this, and none before
  clockJump: 15000,            // the wall clock moved this much more than a timer did: we slept
  firstFrameWithin: 10000,     // an OPEN with no handshake message after it
  sessionSilence: 45000,       // no record from the phone (it pings every 15 s)
  sessionMax: 60 * 60000,
  failedHandshakes: 20, failWindow: 60000, pauseFor: 60000,
  streams: 32,                 // concurrent streams on one link, a backstop under the relay's 8
  requests: 16,                // concurrent requests in one tunnel
  requestBody: 16 * 1024 * 1024,
  idemFor: 10 * 60000, idemBody: 1024 * 1024, idemMax: 256,   // what a change did, a list for each phone
  refusedMax: 1024,            // changes a phone was told did not run, refused if they come after all
  changeAge: 45000,            // a change that names a beat older than this is not run
  changeWhole: 120000,         // ...nor one whose body is not whole this long after it began: the phone's own wait (carry.mjs WAIT)
  oldPhone: 10 * 60000,        // a phone that names no beat believes "it did not run" for 9 minutes (_unknown)
  linkLow: 64 * 1024, linkHighWater: 4 * 1024 * 1024,   // what is on its way to the relay at a time, at least and at most (uplink.mjs)
  phoneLow: 64 * 1024, phoneMost: 512 * 1024,   // ...and to a phone that says how much it has taken: well under the 1 MB at which the relay ends its stream (§10)
  sessionShare: 256 * 1024,    // what a session's long answers have waiting for their turn, between them
  sessionMost: 4 * 1024 * 1024, // ...and what a session may have waiting at all before it is closed
  byeWithin: 5000,             // a session is closed this long after it was to be told why, told or not
});

// ── the link key and what it signs ─────────────────────────────────────────
export const linkPub = (key) => crypto.createPublicKey(key).export({ format: 'jwk' }).x;
export const signLink = (key, url, challenge) => crypto.sign(null, Buffer.from(P.linkMessage(url, challenge)), key).toString('base64url');

// Open a link and sign in: `auth` for the daemon's link, `control` for a CLI that rotates or
// leaves without displacing the daemon's link, `join` with an invite, `signup` with none (the key is
// all it says: no name goes along). Resolves with the open
// socket and its inbox, still queueing: the relay may open a phone's stream in the same chunk
// as its `ok`, and that frame waits there for whoever takes the link over. Rejects with an
// Error whose `reason` is the relay's.
export async function signIn({ url, kind = 'auth', machine = null, invite = null, linkKey, timeout = DEFAULTS.signInWithin }) {
  const ws = await wsConnect(P.endpoint(url, 'machine'), { maxMessage: P.MAX_FRAME, timeout });
  const box = inbox(ws);
  const fail = (reason, text) => { box.detach(); ws.terminate(); const e = new Error(text || reason); e.reason = reason; throw e; };
  const first = await box.next(timeout);
  let ch;
  try { ch = JSON.parse(first && !first.bin ? first.m : ''); } catch {}
  if (!ch || ch.t !== 'challenge' || typeof ch.challenge !== 'string') return fail('protocol', 'the relay did not send a challenge');
  const challenge = fromB64u(ch.challenge);
  if (challenge.length !== 32) return fail('protocol', 'the relay sent a challenge that is not 32 bytes');
  const sig = signLink(linkKey, url, challenge);
  ws.send(JSON.stringify(kind === 'join' || kind === 'signup'
    ? { t: kind, v: P.PROTOCOL_V, ...(kind === 'join' ? { invite } : {}), link_pub: linkPub(linkKey), sig }
    : { t: 'auth', v: P.PROTOCOL_V, machine, sig, ...(kind === 'control' ? { control: true } : {}) }));
  const ans = await box.next(timeout);
  let r;
  try { r = JSON.parse(ans && !ans.bin ? ans.m : ''); } catch {}
  if (!r) return fail('protocol', 'the relay closed the link without an answer');
  if (r.t === 'refused') return fail(r.reason || 'refused', r.text || `the relay refused: ${r.reason}`);
  if (r.t !== 'ok' || !P.ID_RE.test(r.machine || '')) return fail('protocol', 'the relay answered something this machine does not understand');
  return { ws, inbox: box, machine: r.machine, label: String(r.label || ''), challenge };
}

// One request on a control link (signIn's result), one answer.
export async function controlCall(link, msg, want, timeout = DEFAULTS.signInWithin) {
  link.ws.send(JSON.stringify(msg));
  const a = await link.inbox.next(timeout);
  let r;
  try { r = JSON.parse(a && !a.bin ? a.m : ''); } catch {}
  if (!r || r.t !== want) { const e = new Error(r?.text || `the relay did not confirm ${msg.t}`); e.reason = r?.reason || 'protocol'; throw e; }
  return r;
}

// ── an in-memory socket pair, for the listener that is never a socket ──────
// A write is done once the other end has room for more, as on a socket. Done at once, a film that waited
// for the phone's connection was read whole into this process, and a terminal never knew it was too fast.
export function duplexPair() {
  const ends = [], waits = [null, null];              // waits[i]: a write that end i has no room for yet
  const room = (i) => { const cb = waits[i]; waits[i] = null; cb?.(); };
  const mk = (i) => new Duplex({
    read() { room(i); },
    write(chunk, _enc, cb) { const o = ends[1 - i]; if (o.destroyed) return cb(); waits[1 - i] = cb; if (o.push(chunk)) room(1 - i); },
    final(cb) { const o = ends[1 - i]; if (!o.destroyed) o.push(null); cb(); },
    destroy(err, cb) { room(i); const o = ends[1 - i]; if (o && !o.destroyed && !o.readableEnded) o.push(null); cb(err); },
  });
  ends.push(mk(0), mk(1));
  // What a request handler asks of the socket under it that only TCP answers. The terminal's
  // upgrade turns Nagle off on its socket; asked of this pair, that was a TypeError thrown from
  // inside the HTTP server's upgrade event, which nothing catches, so the first terminal a phone
  // opened through the relay took the whole daemon down with it. Nothing here buffers to
  // coalesce, and there is no idle peer to probe, so both are already true of this pair.
  for (const e of ends) { e.setNoDelay = () => e; e.setKeepAlive = () => e; }
  return ends;
}

// Headers a phone's request may not choose. The machine sets Host, Origin and Authorization
// itself; the hop-by-hop ones belong to the in-memory connection, not to the phone.
const DROP = new Set(['host', 'origin', 'authorization', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer',
  'upgrade', 'proxy-authorization', 'proxy-connection', 'content-length', 'expect', 'cookie']);
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
// The name a change was given by its phone, or null: undefined, tested as text, would pass for one.
const idemOf = (h) => (typeof h.idem === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(h.idem) ? h.idem : null);
const RES_DROP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'set-cookie']);

function cleanHeaders(h) {
  const out = {};
  if (!h || typeof h !== 'object' || Array.isArray(h)) return out;
  for (const [k0, v] of Object.entries(h)) {
    const k = String(k0).toLowerCase();
    if (!/^[a-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(k) || DROP.has(k)) continue;
    if (typeof v !== 'string' || v.length > 8192 || /[\r\n\0]/.test(v)) continue;
    out[k] = v;
  }
  return out;
}
// What this end says that carries the beat: its answers, and not the bytes of a body or a terminal.
// It is put in as the record leaves, for one that waited its turn would carry an old one (uplink.mjs).
const BEATS = new Set(['pong', 'auth_ok', 'auth_fail', 'need_passkey', 'paired', 'res']);
const okId = (id) => (typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(id)) || (Number.isSafeInteger(id) && id >= 0);

// ── one session: the tunnel ────────────────────────────────────────────────
export class Tunnel {
  constructor(link, stream, { device, pairing, pub, hash }) {
    this.link = link; this.stream = stream;
    this.device = device;            // { id, client } once known; null on a pairing tunnel until `pair`
    this.pairing = pairing;          // opened by the code, or by a device that has not made its passkey yet
    this.pub = pub; this.hash = hash;   // the handshake hash: names this session and nothing else
    this.token = null; this.registered = false;
    this.reqs = new Map(); this.wss = new Map();
    this.closed = false;
    this._ls = null;
  }
  // This tunnel's listener identity, stamped on every request it carries (fleet-serve scopeOf).
  // `session` is the Noise handshake hash: a challenge minted for one session is refused on any
  // other, so an assertion cannot be lifted from one tunnel into the next. (Not `bind`: that name
  // already means the listen address on every other listener.)
  get ls() {
    if (!this._ls || this._ls.device !== this.device?.id) {
      this._ls = Object.freeze({ relay: true, local: false, localhost: false,
        device: this.device ? this.device.id : null, client: this.device ? this.device.client : null, session: this.hash });
    }
    return this._ls;
  }
  send(header, body) { return this.link._sendRecord(this.stream, header, body); }
  close(why = 'machine_closed', bye = null) { this.link._closeStream(this.stream, why, bye); }
}

class Stream {
  constructor(id) { this.id = id; this.state = 'hs'; this.q = Promise.resolve(); this.session = null; this.tunnel = null;
    this.born = Date.now(); this.lastIn = Date.now(); this.timer = null;
    // What of it waits to go up (uplink.mjs), and under whose name: a phone's sessions share one turn.
    this.phone = `s${id}`; this.waiting = 0; this.ending = false;
    this.sent = 0; this.flow = null; }              // bytes of records since the handshake, and how far the phone says it is with them
}

// ── the link ────────────────────────────────────────────────────────────────
// hooks, all synchronous unless marked:
//   device(pubB64u) → { id, client, pending? } | null   a paired device, by its static key; `pending`
//                                                  for one whose passkey is still to come
//   deviceLive(id) → bool                          still paired: a revoke lands on the next record
//   pairing() → { psk } | null                     the open pairing window
//   async pair(tunnel, header) → { device, reply } | { reply, close }
//   resume(tunnel) → { reply }                     `pair` from a device that has already paired
//   async register(tunnel, header) → { reply }     async auth(tunnel, header) → { reply }
//   async assert(tunnel, header) → { reply }
//   signed(tunnel) → bool                          it carries a live sign-in, asked without using it
//   server: an http.Server that never listens     host(): the Host and Origin requests carry
//   status(state)                                  told whenever the link's state changes
export class RelayLink extends EventEmitter {
  constructor({ url, machine, linkKey, noise, backend, hooks, log = () => {}, limits = {} }) {
    super();
    Object.assign(this, { url, machine, linkKey, noise, backend, hooks, log });
    this.o = { ...DEFAULTS, ...limits };
    this.ws = null; this.streams = new Map();
    this.state = 'down'; this.since = Date.now(); this.lastError = ''; this.nextTry = 0;
    this.backoff = this.o.backoffMin; this.upAt = 0;
    this.fails = []; this.pausedUntil = 0;
    this.kept = new Map();                       // device id -> what it was told of its changes (_keptOf)
    this.boot = crypto.randomBytes(6).toString('base64url');
    this.tick = { t: 0, mono: performance.now(), wall: Date.now() };
    this.looked = null;                          // when `clock` last ran (_slept)
    this.up = new Uplink({ limits: this.o, beat: (h) => (BEATS.has(h.t) ? { ...h, beat: this._beat() } : h),
      failed: (s, e) => { this.log(`relay: could not send on stream ${s.id}: ${e.message}`); this._closeStream(s, 'protocol'); },
      flood: (s) => { this.log(`relay: ${s.tunnel?.device ? `device ${s.tunnel.device.id}` : `stream ${s.id}`} asks for more than it takes — its connection is closed`); this._closeStream(s, 'slow_reader'); } });
    this.stopped = true; this.timers = new Set();
  }
  _later(fn, ms) { const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms); t.unref?.(); this.timers.add(t); return t; }
  _status(state, extra = {}) {
    this.state = state; this.since = Date.now();
    Object.assign(this, extra);
    try { this.hooks.status?.(this.snapshot()); } catch {}
    this.emit('state', state);
  }
  snapshot() {
    return { state: this.state, since: this.since, error: this.lastError, next_try: this.nextTry,
      streams: [...this.streams.values()].filter((s) => s.state === 'open').length, url: this.url, machine: this.machine };
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this._connect();
    // A machine that slept wakes with a link the relay dropped long ago and a socket that has not
    // noticed. A timer that fires much later than it was set for is the sign: reconnect at once.
    const look = () => { this.looked = { mono: performance.now(), wall: Date.now() }; };
    look();
    this.clock = setInterval(() => { this._slept(); look(); }, 5000);
    this.clock.unref?.();
  }
  // ASKED OF EVERY RECORD TOO, before it is looked at. Its timer may run after what the relay had ready
  // for the moment this machine woke, and by then a phone's change may have outlived its refusal
  // (_unknown): told "it did not run", it ran. A session from before a sleep brings nothing more.
  _slept() {
    const k = this.looked;
    if (!k || Math.max(Date.now() - k.wall, performance.now() - k.mono) <= 5000 + this.o.clockJump) return false;
    this.looked = { mono: performance.now(), wall: Date.now() };
    this.log('relay: this machine just woke — reconnecting');
    this._drop('woke', 0);
    return true;
  }
  stop() {
    this.stopped = true;
    clearInterval(this.clock);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const s of [...this.streams.values()]) this._closeStream(s, 'machine_closed');
    try { this.ws?.close(1001, 'stopping'); } catch {}
    this.ws = null; this.up.open(null);
    this._status('stopped');
  }
  async _connect() {
    if (this.stopped) return;
    this._status('connecting');
    let s;
    try {
      s = await signIn({ url: this.url, kind: 'auth', machine: this.machine, linkKey: typeof this.linkKey === 'function' ? this.linkKey() : this.linkKey, timeout: this.o.signInWithin });
    } catch (e) {
      if (this.stopped) return;
      this.lastError = e.reason === 'unknown' || e.reason === 'disabled' ? 'refused — this machine is not on the relay\'s list. Ask whoever runs the relay.' : e.message;
      // A refusal is not a network blip: knocking every second would only fill the relay's log.
      // `held` is neither. The relay keeps this machine out while something is put right, and lets it in
      // again soon: with the doubling, one held for half a minute stayed away for another minute after it.
      const held = e.reason === 'held', saidHeld = this.heldSaid;
      this.heldSaid = held;
      const wait = ['unknown', 'disabled', 'bad_signature'].includes(e.reason) ? this.o.backoffMax : held ? this._jittered(this.o.heldEvery) : this._nextBackoff();
      this.refusedAs = e.reason === 'unknown' ? 'unknown' : '';      // the relay's word, for a place that was lent (fleet-serve relayLetGo)
      this.nextTry = Date.now() + wait;
      this._status(['unknown', 'disabled', 'bad_signature'].includes(e.reason) ? 'refused' : 'down');
      if (held) { if (!saidHeld) this.log(`relay: ${this.url} takes no link of this machine for the moment. Asking every ${Math.round(this.o.heldEvery / 1000)}s.`); }
      else this.log(this.state === 'refused' ? `relay: ${this.lastError}` : `relay: cannot reach ${this.url} (${e.message}) — retrying in ${Math.round(wait / 1000)}s`);
      this.waiting = this._later(() => this._connect(), wait);
      return;
    }
    this.refusedAs = '';
    if (this.stopped) { s.ws.terminate(); return; }
    this.heldSaid = false;
    this.ws = s.ws; this.up.open(s.ws); this.upAt = Date.now(); this.lastError = ''; this.nextTry = 0;
    this._status('up', { label: s.label });
    this.log(`relay: connected to ${this.url} as ${s.label || this.machine}`);
    const ws = s.ws;
    let lastIn = Date.now();
    ws.on('pong', (p) => { lastIn = Date.now(); if (this.ws === ws) this.up.pong(p); });
    const onMessage = (m, bin) => {
      if (this.ws !== ws) return;
      lastIn = Date.now();
      if (!bin) return this._control(m);
      const f = P.parseFrame(new Uint8Array(m.buffer, m.byteOffset, m.length));
      if (!f) { this.log('relay: a malformed frame from the relay — reconnecting'); return this._drop('protocol'); }
      this._frame(f);
    };
    const onClose = () => { if (this.ws === ws) this._drop(this.replaced ? 'replaced' : 'closed'); };
    // Take the link over from the sign-in's inbox with no gap between: what it still holds is
    // replayed first, in order, and a close it saw is acted on after.
    const { backlog, closed } = s.inbox.detach();
    ws.on('message', onMessage);
    ws.on('close', onClose);
    for (const x of backlog) onMessage(x.m, x.bin);
    if (closed) onClose();
    const ping = setInterval(() => {
      // A relay that goes on sending and takes nothing is as dead: it owes the pongs that say what arrived.
      if (Date.now() - lastIn > this.o.linkSilence || this.up.owed > this.o.linkSilence) { this.log(`relay: nothing from the relay for ${Math.round(this.o.linkSilence / 1000)}s — reconnecting`); clearInterval(ping); return this._drop('silent'); }
      ws.ping();
    }, this.o.pingEvery);
    ping.unref?.();
    ws.once('close', () => clearInterval(ping));
    this.replaced = false;
  }
  // Now, and not when the wait is over: whoever was refused has been let in since.
  again() {
    if (this.stopped || !this.refusedAs) return;
    this.refusedAs = '';
    clearTimeout(this.waiting); this.timers.delete(this.waiting);
    this._connect();
  }
  _nextBackoff() {
    const b = this.backoff;
    this.backoff = Math.min(this.o.backoffMax, this.backoff * 2);
    return this._jittered(b);
  }
  _jittered(ms) { return Math.max(50, Math.round(ms * (1 + (Math.random() * 2 - 1) * this.o.jitter))); }
  _drop(why, wait = null) {
    const ws = this.ws;
    this.ws = null; this.up.open(null);
    for (const s of [...this.streams.values()]) this._closeStream(s, 'machine_closed', null, false);
    if (ws) try { ws.terminate(); } catch {}
    if (this.stopped) return;
    // The wait is for a relay that drops every line it is given. On a poor line, cut each minute or so, it went up all the
    // same: at the fourth cut the computer was away for a minute with the relay there all the time. So the time a line
    // held counts against it. Not when another connection took the place: two computers with one key hold it for as long
    // as the other one waits, and would have taken it from each other every half minute.
    const held = this.upAt ? Math.max(0, Date.now() - this.upAt) : 0;
    const steps = why !== 'replaced' ? held / this.o.backoffForget : held >= this.o.backoffReset ? Infinity : 0;
    this.backoff = Math.max(this.o.backoffMin, this.backoff / 2 ** steps);
    this.upAt = 0;
    const w = wait ?? this._nextBackoff();
    this.nextTry = Date.now() + w;
    if (why === 'replaced') this.log(`relay: another connection took this machine's place at ${new Date().toISOString().slice(11, 16)}. If that was not this machine, run fleet-serve relay rotate.`);
    this.lastError = why === 'replaced' ? 'another connection took this machine\'s place' : why === 'disabled' ? 'the relay disabled this machine' : `link ${why}`;
    this._status('down');
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this._later(() => this._connect(), w);
  }
  _control(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (m.t === 'replaced') { this.replaced = true; return; }
    if (m.t === 'disabled') { this.log('relay: the relay disabled this machine'); this.lastError = 'disabled'; return; }
  }

  // ── frames ──────────────────────────────────────────────────────────────
  _sendFrame(type, id, payload) { return this.up.frame(type, id, payload); }
  _frame(f) {
    if (this._slept()) return;
    let s = this.streams.get(f.stream);
    if (f.type === P.OPEN) {
      if (s) return this._drop('protocol');        // stream ids are never reused on one link
      if (Date.now() < this.pausedUntil || this.streams.size >= this.o.streams) return this._sendFrame(P.CLOSE, f.stream, Uint8Array.of(P.WHY.limit));
      s = new Stream(f.stream);
      this.streams.set(f.stream, s);
      s.timer = this._streamTimer(s, this.o.firstFrameWithin, 'idle');
      return;
    }
    if (!s) return;                                 // a stream this end already closed
    if (f.type === P.CLOSE) return this._closeStream(s, f.why, null, false);
    s.lastIn = Date.now();
    s.q = s.q.then(() => this._data(s, f.payload)).catch((e) => {
      this._closeStream(s, 'protocol');
      if (e && !(e instanceof N.NoiseError) && !(e instanceof R.RecordError)) this.log(`relay: stream ${s.id}: ${e.message}`);
    });
  }
  _streamTimer(s, ms, why) {
    clearTimeout(s.timer);
    const t = setTimeout(() => this._closeStream(s, why), ms);
    t.unref?.();
    return t;
  }
  _failedHandshake(s, why) {
    const t = Date.now();
    this.fails = this.fails.filter((x) => t - x < this.o.failWindow);
    this.fails.push(t);
    if (this.fails.length > this.o.failedHandshakes && t >= this.pausedUntil) {
      this.pausedUntil = t + this.o.pauseFor;
      this.log(`relay: ${this.fails.length} failed handshakes in a minute — new phone connections paused for ${Math.round(this.o.pauseFor / 1000)}s`);
    }
    this._closeStream(s, 'machine_closed');
    this.emit('handshake_failed', why);
  }
  async _data(s, payload) {
    if (s.state === 'closed') return;
    if (s.state === 'hs') return this._handshake(s, payload);
    const pt = await s.session.open(payload);
    const { header, body } = R.decodeRecord(pt);
    // How much it has taken is said by a phone in a pocket too, and is nobody using it.
    if (header.t !== 'ping' || header.n !== R.TOOK) s.timer = this._streamTimer(s, this.o.sessionSilence, 'idle');
    await this._record(s.tunnel, header, body);
  }
  async _handshake(s, msg) {
    s.state = 'hs-busy';
    const prologue = N.prologueFor(this.machine);
    let hs = await N.Handshake.create({ backend: this.backend, pattern: 'IK', initiator: false, prologue, s: this.noise });
    let pairing = false;
    try { await hs.readMessage(msg); }
    catch {
      // Not a session from a key this machine holds. While a pairing window is open, it may be a
      // pairing: the same message under IKpsk2. The relay cannot tell the two apart (both are 96
      // bytes), and neither can this end until it tries.
      const w = this.hooks.pairing();
      if (!w) return this._failedHandshake(s, 'not a session with this machine\'s key');
      hs = await N.Handshake.create({ backend: this.backend, pattern: 'IKpsk2', initiator: false, prologue, s: this.noise, psk: w.psk });
      try { await hs.readMessage(msg); pairing = true; }
      catch { return this._failedHandshake(s, 'not a session or a pairing with this machine\'s key'); }
      // A TRY THAT ENDS WITHOUT PROVING THE CODE IS COUNTED NOWHERE. This message reads without the
      // code, so the relay can say one it wrote down: five tries used to close the window, and five
      // old first messages closed it on a phone whose code was good. The code has 128 bits, and no
      // number of tries finds it. The window closes by its time and by the first phone that is in.
    }
    const pub = b64u(hs.remoteStatic);
    let device = null;
    if (!pairing) device = this.hooks.device(pub);
    const m1 = await hs.writeMessage();
    if (s.state === 'closed') return;
    if (device) s.phone = `d${device.id}`;
    s.session = hs.result; s.state = 'open';
    if (!pairing && !device) {
      // A phone that holds this machine's key but is not one of its devices: removed, or paired
      // to a key this machine has since replaced. Tell it, in a record only this machine could
      // have sealed, so the phone can say "vm no longer knows this phone" rather than guess
      // (relay.md §11); then close. Still a failed handshake for the pause.
      this._sendFrame(P.DATA, s.id, m1);
      await this._sendRecord(s, { t: 'bye', reason: 'unknown_device' });
      return this._failedHandshake(s, 'a device this machine does not know');
    }
    s.tunnel = new Tunnel(this, s, { device, pairing: pairing || !!device?.pending, pub, hash: b64u(hs.result.hash) });
    this._sendFrame(P.DATA, s.id, m1);
    s.timer = this._streamTimer(s, this.o.sessionSilence, 'idle');
    s.maxTimer = setTimeout(() => this._closeStream(s, 'machine_closed', { t: 'bye', reason: 'session_max' }), this.o.sessionMax);
    s.maxTimer.unref?.();
  }
  // Resolves once it has gone to the socket, in its turn (uplink.mjs), or false if it never will.
  _sendRecord(s, header, body) { return this.up.add(s, header, body); }
  _closeStream(s, why = 'machine_closed', bye = null, tell = true) {
    if (s.state === 'closed') return;
    // It is being told why already, and closes when that has gone. A stream the other side ended does not wait.
    if (s.ending && tell && !this.stopped) return;
    const finish = () => {
      if (s.state === 'closed') return;
      s.state = 'closed';
      this.up.drop(s);
      clearTimeout(s.timer); clearTimeout(s.maxTimer);
      this.streams.delete(s.id);
      if (s.tunnel) {
        s.tunnel.closed = true;
        // A change the machine has whole is left to finish, so what it did is kept under its idem
        // and a phone that reconnects can ask (`recheck`). Cutting it here would record a run as
        // a 502 nobody can tell from "did not run". Anything else is let go.
        for (const r of s.tunnel.reqs.values()) if (!(r.idem && r.ended)) try { r.abort(); } catch {}
        for (const w of s.tunnel.wss.values()) try { w.terminate(); } catch {}
      }
      if (tell) this._sendFrame(P.CLOSE, s.id, Uint8Array.of(P.WHY[why] || P.WHY.protocol));
      this.emit('stream_closed', s.id, why);
      if (s.tunnel) this.emit('tunnel_closed', s.tunnel, why);
    };
    if (!bye || s.state !== 'open') return finish();
    const t = this._later(finish, this.o.byeWithin);
    this.up.last(s, bye).finally(() => { clearTimeout(t); this.timers.delete(t); finish(); });
  }
  holds(deviceId) { return [...this.streams.values()].some((s) => s.tunnel?.device?.id === deviceId); }
  closeDevice(deviceId, reason = 'revoked') {
    for (const s of [...this.streams.values()]) if (s.tunnel?.device?.id === deviceId) this._closeStream(s, 'machine_closed', { t: 'bye', reason });
  }
  // Every open session whose device is no longer paired, closed now rather than at its next
  // record: a revoke typed in another process lands within one look at the state.
  sweepDevices() {
    for (const s of [...this.streams.values()]) {
      const d = s.tunnel?.device;
      if (d && s.state === 'open' && !this.hooks.deviceLive(d.id)) this._closeStream(s, 'machine_closed', { t: 'bye', reason: 'revoked' });
    }
  }

  // ── the beat ────────────────────────────────────────────────────────────
  // HOW OLD A CHANGE IS, BY THIS COMPUTER'S CLOCK ALONE. The relay can hold a record back: the
  // silence that ends a session (sessionSilence) starts again at every record, so one that let a
  // few held pings through, one at a time, delivered the change behind them minutes later, to a
  // session still open. So every answer of this end carries a beat, which is this link and the
  // time on its own clock, and a change names the last one its phone saw. The relay can read,
  // make or change none of it (it is inside the session), and holding beats back only makes the
  // phone's changes older. The phone's clock is not asked.
  //   Time is the steady clock's, and the wall clock's step where it is more than a second ahead: the
  // steady one stops while some machines sleep. Never simply the larger of the two: the wall clock
  // moves in whole milliseconds, so read often, the larger ran nearly twice as fast as time does, and
  // a list six minutes old passed for one that reaches back ten (_unknown).
  _now() {
    const k = this.tick, mono = performance.now(), wall = Date.now();
    const steady = mono - k.mono, step = wall - k.wall;
    k.t += step - steady > 1000 ? step : steady; k.mono = mono; k.wall = wall;
    return k.t;
  }
  _beat() { return `${this.boot}.${Math.floor(this._now()).toString(36)}`; }
  // When a beat was said, or null for one this link never said (before a restart, or no beat at all).
  _said(beat) {
    const m = /^([A-Za-z0-9_-]{8})\.([0-9a-z]{1,10})$/.exec(typeof beat === 'string' ? beat : '');
    const at = m && m[1] === this.boot ? parseInt(m[2], 36) : NaN;
    return at <= this._now() ? at : null;
  }
  // A phone from before the beat names none, and what it sends is taken as it always was.
  _late(h) {
    if (h.beat === undefined) return false;
    const at = this._said(h.beat);
    return at === null || this._now() - at > this.o.changeAge;
  }

  // ── records ─────────────────────────────────────────────────────────────
  // An answer is not waited for here. It may be a while before its turn, and what the phone says next is
  // read meanwhile: a change behind a ping would grow old behind the pong.
  async _record(tun, h, body) {
    if (tun.closed || tun.stream.ending || this._slept()) return;
    // A revoke applies at once, to a session already open (relay.md §6.5).
    if (tun.device && !this.hooks.deviceLive(tun.device.id)) return tun.close('machine_closed', { t: 'bye', reason: 'revoked' });
    if (h.t === 'ping') {
      this.up.took(tun.stream, h.took);
      // It pings, and for as long as a silence may last nothing it was sent has reached it.
      if (tun.stream.flow?.stuck > this.o.sessionSilence) return this._closeStream(tun.stream, 'idle');
      return h.n === R.TOOK ? undefined : void tun.send({ t: 'pong', n: Number.isSafeInteger(h.n) ? h.n : 0 });
    }
    if (tun.pairing && !tun.device) {
      // The first record of a pairing proves the phone had the code: it decrypted under keys the
      // code is mixed into. Until `pair` there is no device, and nothing else is answered.
      if (h.t !== 'pair') return tun.close('protocol');
      const r = await this.hooks.pair(tun, h);
      if (r.device) { tun.device = r.device; }
      await tun.send(r.reply);
      if (r.close || !r.device) tun.close('machine_closed');
      return;
    }
    // A device with no passkey yet may finish pairing and do nothing else. It proved the code, or
    // it holds the key of the phone that did; neither is a sign-in.
    if (tun.pairing && !tun.registered && h.t !== 'pair' && h.t !== 'register') return tun.close('protocol');
    switch (h.t) {
      case 'pair': return void tun.send(this.hooks.resume(tun).reply);
      case 'register': { const r = await this.hooks.register(tun, h); return void tun.send(r.reply); }
      case 'auth': { const r = await this.hooks.auth(tun, h); return void tun.send(r.reply); }
      case 'assert': { const r = await this.hooks.assert(tun, h); return void tun.send(r.reply); }
      case 'req': return void this._req(tun, h, body);
      case 'data': return void this._reqData(tun, h, body);
      case 'ws': return this._wsOpen(tun, h);
      case 'wsmsg': {
        const w = tun.wss.get(h.id);
        if (!w) return;
        // What is typed runs as surely as a change does. Late, it is not typed and the terminal is
        // closed, for a key left out in the middle of a line would make another line of it.
        if (this._late(h)) { tun.wss.delete(h.id); w.close(1000); return void tun.send({ t: 'wsclose', id: h.id, code: 1006 }); }
        w.send(h.bin ? body : Buffer.from(body).toString('utf8'));
        return;
      }
      case 'wsclose': { const w = tun.wss.get(h.id); if (w) { tun.wss.delete(h.id); w.close(Number.isSafeInteger(h.code) && h.code >= 1000 && h.code < 5000 ? h.code : 1000); } return; }
      case 'recheck': return void this._recheck(tun, h);
      default: return tun.close('protocol');
    }
  }

  // ── requests, into the listener that is never a socket ─────────────────
  _connectTo(tun) {
    const [a, b] = duplexPair();
    b.relayLs = tun.ls;
    this.hooks.server.emit('connection', b);
    return a;
  }
  _headersFor(tun, h) {
    const hd = cleanHeaders(h.headers);
    const { host, origin } = this.hooks.host();
    hd.host = host;
    // Origin is a browser's word about which page asked. Inside the tunnel the device key says
    // who is asking, so the machine names its own origin and the phone's is not consulted.
    hd.origin = origin;
    if (tun.token) hd.authorization = `Bearer ${tun.token}`;
    return hd;
  }
  _req(tun, h, body) {
    if (!okId(h.id) || tun.reqs.has(h.id)) return tun.close('protocol');
    const method = String(h.method || '').toUpperCase();
    if (!METHODS.has(method) || typeof h.path !== 'string' || !h.path.startsWith('/') || h.path.startsWith('//') || h.path.length > 4096 || /[\s\0]/.test(h.path))
      return tun.send({ t: 'res', id: h.id, status: 400, headers: {}, end: true });
    if (tun.reqs.size >= this.o.requests) return tun.send({ t: 'res', id: h.id, status: 503, headers: { 'retry-after': '1' }, end: true });
    if (this._late(h)) return this._notRun(tun, h.id);
    this._sweepIdem();
    const list = tun.device && idemOf(h) ? this._keptOf(tun.device.id) : null;
    // Its phone asked, was told it did not run, and may have sent it again as another: it does not run now.
    if (list?.refused.has(h.idem)) return this._notRun(tun, h.id);
    const st = { id: h.id, bytes: 0, cr: null, list: null, idem: null, buf: null, whole: h.beat === undefined ? Infinity : this._now() + this.o.changeWhole,
      abort: () => { try { st.cr?.destroy(); } catch {} } };
    tun.reqs.set(h.id, st);
    const kept = list?.ran.get(h.idem);
    if (kept) {
      // A change sent again after a cut (relay.md §6.4): answered with what it did, run once.
      st.replay = true;
      const answer = async (k) => {
        tun.reqs.delete(h.id);
        if (!k) return tun.send({ t: 'res', id: h.id, status: 502, headers: {}, end: true });   // it never ran
        await this._sendStored(tun, h.id, k);
      };
      if (kept.done) { answer(kept); return; }
      kept.waiters.push(answer);
      return;
    }
    // Kept only for a phone that is signed in. One that is not is refused by every route that
    // changes anything, and 260 such refusals once pushed out what another phone's change had done.
    if (list && (this.hooks.signed?.(tun) ?? true)) {
      Object.assign(st, { list, idem: h.idem, buf: [] });
      list.ran.set(h.idem, { came: this._now(), at: 0, done: false, waiters: [], status: 0, headers: {}, body: null });
    }
    const hd = this._headersFor(tun, h);
    if (h.end) hd['content-length'] = String(body ? body.length : 0);
    const cr = http.request({ createConnection: () => this._connectTo(tun), method, path: h.path, headers: hd });
    st.cr = cr;
    cr.on('response', (res) => this._response(tun, st, res));
    cr.on('error', () => {
      if (tun.reqs.get(h.id) !== st) return;
      tun.reqs.delete(h.id);
      // Cut before its body was whole: the route never had a request to act on, so it did not run.
      if (st.idem && !st.ended) this._idemForget(st); else this._idemDone(st, 502, {}, null);
      tun.send({ t: 'res', id: h.id, status: 502, headers: {}, end: true });
    });
    // A phone that stops sending a body (it was told no, or gave up) says nothing more about it.
    if (!h.end && st.whole < Infinity) st.timer = this._later(() => { if (tun.reqs.get(h.id) === st && !st.ended) this._cut(tun, st); }, this.o.changeWhole);
    this._reqBody(tun, st, body, !!h.end);
  }
  _reqData(tun, h, body) {
    const st = tun.reqs.get(h.id);
    if (!st || st.replay) return;
    this._reqBody(tun, st, body, !!h.end);
  }
  // Refused before a route saw it whole. The header is what tells the phone it is this and not a route's answer.
  _notRun(tun, id) { return tun.send({ t: 'res', id, status: 408, headers: { 'x-relay-not-run': '1' }, end: true }); }
  _cut(tun, st) { tun.reqs.delete(st.id); st.abort(); this._idemForget(st); return this._notRun(tun, st.id); }
  _reqBody(tun, st, body, end) {
    if (this._now() > st.whole) return this._cut(tun, st);
    if (body && body.length) {
      st.bytes += body.length;
      if (st.bytes > this.o.requestBody) { tun.reqs.delete(st.id); st.abort(); this._idemForget(st); return tun.send({ t: 'res', id: st.id, status: 413, headers: {}, end: true }); }
      st.cr.write(Buffer.from(body));
    }
    if (end) { st.ended = true; clearTimeout(st.timer); this.timers.delete(st.timer); st.cr.end(); }
  }
  _response(tun, st, res) {
    const headers = {};
    // `x-relay-` is this file's to say. A route that passed one on from elsewhere would have the phone
    // told "it did not run" of a change that ran.
    for (const [k, v] of Object.entries(res.headers)) if (!RES_DROP.has(k) && !k.startsWith('x-relay-')) headers[k] = Array.isArray(v) ? v.join(', ') : String(v);
    tun.send({ t: 'res', id: st.id, status: res.statusCode, headers, end: false });
    let kept = st.buf ? 0 : -1;
    // The link is the phone's bandwidth: a response faster than its share of it waits at its route. Piece
    // by piece, for a route may hand over the whole of a photo as one; and then `end` comes while most of
    // it is still here, for a stream that is paused says that it has ended all the same.
    let feeding = false, ended = false;
    const feed = (d, at) => {
      for (; at < d.length; at += R.BODY_CHUNK) {
        if (this.up.full(tun.stream, st.id)) return this.up.room(tun.stream, st.id, () => feed(d, at));
        tun.send({ t: 'data', id: st.id, end: false }, d.subarray(at, at + R.BODY_CHUNK));
      }
      feeding = false;
      if (ended) done(); else res.resume();
    };
    const done = () => {
      tun.reqs.delete(st.id);
      tun.send({ t: 'data', id: st.id, end: true });
      this._idemDone(st, res.statusCode, headers, st.buf ? Buffer.concat(st.buf) : null);
    };
    res.on('data', (d) => {
      if (st.buf && kept >= 0) { kept += d.length; if (kept > this.o.idemBody) { st.buf = null; kept = -1; } else st.buf.push(d); }
      res.pause(); feeding = true;
      feed(d, 0);
    });
    res.on('end', () => { ended = true; if (!feeding) done(); });
    res.on('error', () => { tun.reqs.delete(st.id); this._idemDone(st, 502, {}, null); });
  }
  _idemDone(st, status, headers, body) {
    const k = st.list?.ran.get(st.idem);
    if (!k || k.done) return;
    Object.assign(k, { done: true, status, headers, body, at: this._now() });
    for (const w of k.waiters.splice(0)) w(k);
  }
  _idemForget(st) {
    const k = st.list?.ran.get(st.idem);
    if (!k || k.done) return;
    st.list.ran.delete(st.idem);
    for (const w of k.waiters.splice(0)) w(null);
  }
  // WHAT A PHONE'S CHANGES DID, A LIST FOR EACH PHONE, so no phone can push out what another sent.
  // `ran` holds every change of its own that came since `since` and began to run; `refused` those it
  // was told did not run, each until no session that could still carry it is left.
  _keptOf(id) {
    let list = this.kept.get(id);
    if (!list) this.kept.set(id, list = { since: -1, ran: new Map(), refused: new Map(), logged: -Infinity });
    return list;
  }
  // DID A CHANGE RUN? Asked by a phone whose connection dropped after it sent one and before the
  // answer came (relay.md §5.5, §11). It runs nothing. A change this end holds is answered with
  // `rechecked {ran: true}` and the stored answer, as a replay is (x-relay-replayed), once the run
  // has finished; one cut off partway through its body never ran, and that is certain.
  _recheck(tun, h) {
    if (!okId(h.id)) return tun.close('protocol');
    this._sweepIdem();
    const list = tun.device && idemOf(h) ? this._keptOf(tun.device.id) : null;
    const kept = list?.ran.get(h.idem);
    if (!kept) return this._unknown(tun, h, list);
    const answer = async (k) => {
      if (!k) return tun.send({ t: 'rechecked', id: h.id, ran: false, sure: true });
      await tun.send({ t: 'rechecked', id: h.id, ran: true, status: k.status });
      await this._sendStored(tun, h.id, k);
    };
    if (kept.done) return answer(kept);
    kept.waiters.push(answer);
  }
  // A CHANGE THIS END DOES NOT HOLD IS NOT, FOR THAT, ONE THAT DID NOT RUN. It may be on its way
  // still: the relay can keep the frame, cut the phone's side alone, let the phone ask, and deliver
  // it after the answer, to the session it was sent on. Or it ran, and this end has forgotten (it
  // restarted, or let its answer go). Told "it did not run", the person sends it again, and it runs
  // twice. So it is refused from here on for as long as such a session can live, and `sure` says
  // whether the list reaches back to the beat the change named. When it does not, or when no more
  // can be refused, the phone is told that nobody knows.
  //   A phone from before the beat (`beat` absent) knows no `sure`, and believes `ran: false` of any
  // change that left in the last 9 minutes. It is told so only when the list reaches back 10, and
  // otherwise gets no answer: in 2 minutes it says that this computer did not answer in time.
  _unknown(tun, h, list) {
    const shut = !!list && (list.refused.has(h.idem) || list.refused.size < this.o.refusedMax);
    if (shut) list.refused.set(h.idem, this._now() + this.o.sessionMax + 5 * 60000);
    if (h.beat !== undefined) {
      const at = this._said(h.beat);
      return tun.send({ t: 'rechecked', id: h.id, ran: false, sure: shut && at !== null && at > list.since });
    }
    if (shut && this._now() - Math.max(0, list.since) >= this.o.oldPhone) return tun.send({ t: 'rechecked', id: h.id, ran: false });
    // Once a minute for each phone: asked 1,500 times, it wrote 1,500 lines.
    const own = this._keptOf(tun.device.id), t = this._now();
    if (t - own.logged < 60000) return;
    own.logged = t;
    this.log(`relay: device ${tun.device.id} asked about a change this computer cannot vouch for, and its page is too old to be told so`);
  }
  async _sendStored(tun, id, k) {
    // A body too big to keep is not replayed: the change ran once, and the phone is told so
    // with a 409 and the original status rather than with a second run.
    if (!k.body) return tun.send({ t: 'res', id, status: 409, headers: { 'x-relay-replayed': String(k.status) }, end: true });
    await tun.send({ t: 'res', id, status: k.status, headers: { ...k.headers, 'x-relay-replayed': '1' }, end: false });
    for (let at = 0; at < k.body.length; at += R.BODY_CHUNK) await tun.send({ t: 'data', id, end: false }, k.body.subarray(at, at + R.BODY_CHUNK));
    return tun.send({ t: 'data', id, end: true });
  }
  _sweepIdem() {
    const t = this._now();
    for (const list of this.kept.values()) {
      const drop = (idem, k) => { list.ran.delete(idem); list.since = Math.max(list.since, k.came); };
      for (const [idem, k] of list.ran) if (k.done && t - k.at > this.o.idemFor) drop(idem, k);
      for (const [idem, k] of list.ran) { if (list.ran.size <= this.o.idemMax) break; if (k.done) drop(idem, k); }
      for (const [idem, until] of list.refused) if (t > until) list.refused.delete(idem);
    }
  }

  // ── the terminal's WebSocket, as records ───────────────────────────────
  _wsOpen(tun, h) {
    if (!okId(h.id) || tun.wss.has(h.id) || typeof h.path !== 'string' || !h.path.startsWith('/')) return tun.close('protocol');
    const key = crypto.randomBytes(16).toString('base64');
    const hd = { ...this._headersFor(tun, h), connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': key };
    const cr = http.request({ createConnection: () => this._connectTo(tun), method: 'GET', path: h.path, headers: hd });
    cr.on('upgrade', (res, sock, head) => {
      const w = new Ws(sock, { client: true, head, maxMessage: 1 << 20 });
      tun.wss.set(h.id, w);
      tun.send({ t: 'wsopen', id: h.id });
      w.on('message', (m, bin) => {
        if (tun.wss.get(h.id) !== w) return;                 // closed, and its phone told: that is the last of it
        tun.send({ t: 'wsmsg', id: h.id, bin }, bin ? new Uint8Array(m) : new TextEncoder().encode(m));
        // More than its share takes: the terminal is not read, and fleet-serve stops reading tmux (termBridge).
        if (this.up.full(tun.stream, h.id)) { sock.pause(); this.up.room(tun.stream, h.id, () => sock.resume()); }
      });
      w.on('close', (code) => { if (tun.wss.get(h.id) === w) { tun.wss.delete(h.id); tun.send({ t: 'wsclose', id: h.id, code }); } });
    });
    cr.on('response', (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => tun.send({ t: 'res', id: h.id, status: res.statusCode, headers: {}, end: true }, Buffer.concat(parts).subarray(0, 4096)));
    });
    cr.on('error', () => tun.send({ t: 'wsclose', id: h.id, code: 1011 }));
    cr.end();
  }
}
