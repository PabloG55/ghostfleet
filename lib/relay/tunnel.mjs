// lib/relay/tunnel.mjs — one connection from this phone to one machine, through its relay
// (docs/relay.md §5.2, §6.2-§6.3, §6.6). The phone's page and the phone app both run this file; what
// a browser gives and an app does not is a default the app passes its own of: `be`, the cryptography,
// and `front`, whether the person has it open.
//
// THE CRYPTOGRAPHY IS noise.mjs AND records.mjs THEMSELVES, bundled, never a copy: the
// machine's end runs the same files, and the suite proves them against published Noise vectors
// (test/relay/noise.test.mjs). This file only opens the socket, says which machine, runs the
// handshake with the key this phone pinned from the QR, and then reads and writes records.
//
// A WRONG KEY STOPS HERE AND HAS NO OTHER PATH. A message 1 that does not decrypt under the pinned
// key, or a machine that twice closes without answering message 0 (it could not read it, so it does
// not hold that key), throws `wrong_key` after message 0 and before anything else is sent. Nothing in
// this file, or in the app above it, takes a key that the QR did not give (relay.md §6.6, §11).
// test/helpers/relay-boot-check.mjs counts the phone's frames at a hostile relay to prove it.
//
// WHY TWICE. A close with no answer is two things that look the same from here: a machine that
// cannot read message 0, and the relay letting go of a computer that fell asleep before it could.
// Taken for the first, a sleeping computer was called somebody else's. So it is asked once more,
// with the same key, before anybody is told anything: asleep, the relay now knows and says so
// (`offline`); without the key, the machine closes again. An answer that does not decrypt is not
// doubted and not asked about: whoever sent it is not the machine.
import * as N from './noise.mjs';
import * as R from './records.mjs';
import * as P from './protocol.mjs';

export class TunnelError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}

export const backend = () => N.webcryptoBackend(crypto.subtle);

const enc = new TextEncoder(), dec = new TextDecoder();
export const b64u = {
  enc(u) { let s = ''; for (const b of new Uint8Array(u)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec(s) {
    const t = String(s).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  },
};

// The QR's `r` is the relay's URL without https:// (lib/relay/state.mjs relayAddress); a test
// relay on http keeps its scheme.
export const relayBase = (r) => (/^https?:\/\//i.test(r) ? r : `https://${r}`);
export function socketUrl(r) { return P.endpoint(relayBase(r), 'phone'); }
export const socketOrigin = (r) => { const u = new URL(socketUrl(r)); return `${u.protocol}//${u.host}`; };

// Everything a socket says before the Tunnel takes it over, kept in order from its first byte:
// the machine may send a record right behind its handshake answer.
function inbox(ws) {
  const q = [], waiters = [];
  let opened = false, closed = null;
  const wake = () => { for (const w of waiters.splice(0)) w(); };
  const onMsg = (e) => { q.push({ m: e.data, bin: typeof e.data !== 'string' }); wake(); };
  const onOpen = () => { opened = true; wake(); };
  const onClose = (e) => { closed = { code: e.code || 0, reason: e.reason || '' }; wake(); };
  const onErr = () => { if (!closed) closed = { code: 0, reason: 'error' }; wake(); };
  ws.addEventListener('message', onMsg); ws.addEventListener('open', onOpen);
  ws.addEventListener('close', onClose); ws.addEventListener('error', onErr);
  const wait = (cond, ms) => new Promise((resolve) => {
    if (cond()) return resolve(true);
    const t = setTimeout(() => resolve(cond()), ms);
    const check = () => { if (cond()) { clearTimeout(t); resolve(true); } else if (closed) { clearTimeout(t); resolve(false); } else waiters.push(check); };
    waiters.push(check);
  });
  return {
    get closed() { return closed; },
    async open(ms) { return (await wait(() => opened, ms)) && !closed; },
    async next(ms) { return (await wait(() => q.length > 0, ms)) ? q.shift() : null; },
    detach() {
      ws.removeEventListener('message', onMsg); ws.removeEventListener('open', onOpen);
      ws.removeEventListener('close', onClose); ws.removeEventListener('error', onErr);
      return { backlog: q.splice(0), closed };
    },
  };
}

// Open a tunnel: `device` is this phone's key pair ({priv: CryptoKey, pub}), `pin` the machine's
// key from the QR (base64url), `code` the QR's pairing code when this is a pairing.
export async function openTunnel(o) {
  try { return await dial(o); }
  catch (e) { if (!e?.info?.unanswered) throw e; }
  return dial(o);
}
async function dial({ relay, machine, pin, device, code = null, be = backend(), front = inFront, timeout = 12000 }) {
  const bytes = code ? P.codeBytes(code) : null;
  if (code && !bytes) throw new TunnelError('bad_link');
  let ws;
  try { ws = new WebSocket(socketUrl(relay)); } catch { throw new TunnelError('relay_down'); }
  ws.binaryType = 'arraybuffer';
  const box = inbox(ws);
  const drop = (err) => { box.detach(); try { ws.close(); } catch {} return err; };
  if (!(await box.open(timeout))) throw drop(new TunnelError('relay_down'));

  ws.send(JSON.stringify({ v: P.PROTOCOL_V, machine }));
  const first = await box.next(timeout);
  let a = null;
  try { a = first && !first.bin ? JSON.parse(first.m) : null; } catch {}
  if (!a) throw drop(new TunnelError('relay_down'));
  // The relay's word, which nothing authenticates (relay.md §5.2): shown as "the relay says".
  if (a.t === 'offline') throw drop(new TunnelError('offline', { last_seen: a.last_seen || null }));
  if (a.t === 'busy') throw drop(new TunnelError(a.limit === 'month' ? 'allowance' : 'busy', { retry_after: a.retry_after }));
  if (a.t !== 'ok') throw drop(new TunnelError('relay_down'));

  let hs;
  try {
    hs = await N.Handshake.create({
      backend: be, pattern: code ? 'IKpsk2' : 'IK', initiator: true, prologue: N.prologueFor(machine),
      s: device, rs: b64u.dec(pin), psk: code ? await N.pskFromCode(be, bytes) : null,
    });
    ws.send(await hs.writeMessage());
  } catch (e) {
    // A link whose key agrees on nothing (a point of small order) is not a link, and whatever went
    // wrong here, the socket goes with it: nothing else ever closed one that got this far.
    throw drop(e?.code === 'dh' ? new TunnelError('bad_link') : e);
  }
  const m1 = await box.next(timeout);
  if (!m1 || !m1.bin) {
    // No message 1. A machine that cannot read message 0 closes the stream at once (lib/relay/
    // machine.mjs _failedHandshake): for a session that is a machine without the pinned key, and
    // for a pairing a code that is no longer open. A limit says so with its own close. And a
    // connection still open on which nobody spoke is a computer that is not answering: the relay
    // took this phone and passed message 0 on, and has not yet noticed the machine is asleep.
    const why = box.closed?.code;
    if (!box.closed) throw drop(new TunnelError('offline'));
    if (why === 4000 + P.WHY.limit) throw drop(new TunnelError('busy', { retry_after: 30 }));
    if (why === 4000 + P.WHY.machine_closed) throw drop(new TunnelError(code ? 'code_spent' : 'wrong_key', { unanswered: true }));
    throw drop(new TunnelError('relay_down'));
  }
  try { await hs.readMessage(new Uint8Array(m1.m)); }
  catch {
    // Whoever answered does not hold the key the QR named. Stop: nothing more is sent.
    throw drop(new TunnelError('wrong_key'));
  }
  return new Tunnel(ws, hs.result, box.detach(), { machine, front });
}

// THE PING (docs/relay.md §5.5). The machine ends a session it has heard nothing on for 45 seconds,
// and a card waiting for a tap says nothing: the unlock card and the pairing step lost theirs while
// the person was reading them, and the tap ran Face ID and then failed. So a tunnel pings for as
// long as it is open, whatever screen is up, and only while the page is in front: a phone in a
// pocket is not using its session, and the connection is made again when the app comes back.
//
// A PING IS NOT A REQUEST. The machine answers it before it looks at any token, so it keeps the
// connection and never the sign-in: the 15 minutes run out under it, and Face ID is asked for.
//
// THREE UNANSWERED, NOT ONE, END THE SESSION HERE: the machine's own 45 seconds, counted from this
// end. A computer that went to sleep looks connected to the relay for up to 75 seconds more, and a
// phone that gave up at the first silence would spend every try to reconnect inside that time and
// blame its own internet. It ends as `closed`, as the machine's silence does, so whatever mends or
// words that end does the same for this one.
export const PING_EVERY = 15000;
const UNANSWERED = 3;
// THE COMPUTER'S BEAT (lib/relay/machine.mjs): a mark from its clock on everything it answers. A
// change names the last one seen here, and the computer does not run one that names a beat more than
// 45 seconds old. So before a change goes out over a tunnel that has been quiet this long (the page
// was behind another), a new beat is asked for. This clock only saves an honest change from being
// refused; which changes are too old is for the computer's own clock.
const FRESH = 20000;
const FRESH_N = -1;                // that ping's number
// How much a tunnel lets wait at the socket before it says more. A beat grows old in that queue: with
// three photos handed over at once, the third's was from before the first had left.
const ROOM = 256 * 1024;
// HOW MUCH THIS PHONE HAS TAKEN, said to the computer after every 16 KB, so that no more is on its way than
// the phone's line carries in half a second (lib/relay/uplink.mjs): the relay ends a phone for which 1 MB
// waits. It is a count of the bytes of every record since the handshake, on a ping with a number of its own
// (records.mjs TOOK). A computer that knows it answers nothing. One from before answers as it does any ping,
// and is not told again. It is said at the start too, for the first answer may be the long one, and on every
// other ping (send): the computer lets go of a phone that pings and has taken nothing for as long as a
// silence may last, and the last few KB are told by nothing else.
const TELL = 16 * 1024, TELL_EVERY = 50;
const PING_N = 0;                  // the timer's own number; a frame's pings (web/relay/src/loader.js) carry theirs
export const inFront = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';

// WHAT NOBODY WAITS FOR IS NOT KEPT. An answer to a request, or a stream's record, is claimed
// (carry.mjs) or belongs to a request() below. One that comes after its asker let go is somebody's
// session, and it stayed here, decrypted, for as long as the tunnel did, a lock included. The rest
// say nothing of whom they answer, so they wait to be asked for, and the oldest makes room.
const ASKED = new Set(['res', 'data', 'wsopen', 'wsmsg', 'wsclose']);
const KEPT = 64;

// A `bye` from the machine, as the app's words name it.
const BYE = { unknown_device: 'forgotten', revoked: 'forgotten', pair_closed: 'code_spent' };

export class Tunnel {
  constructor(ws, session, { backlog = [], closed = null }, { machine, front = inFront }) {
    this.ws = ws; this.session = session; this.machine = machine; this.front = front;
    this.inbox = []; this.waiters = []; this.closed = null; this.n = 0;
    this.q = Promise.resolve();
    this.listeners = new Set();
    this.claims = new Set();
    this.mine = new Set();                         // the ids of request()s that are out
    // Before the backlog below, which may end the tunnel at once: _end is what stops the timer.
    this.unanswered = 0; this.unsent = 0;
    this.beat = ''; this.beatAt = 0; this.asking = null;
    this.taken = 0; this.told = 0; this.telling = false; this.counts = true;
    this.claim((h) => h.t === 'pong' && h.n === R.TOOK, () => { this.counts = false; });
    this.claim((h) => h.t === 'pong' && h.n === PING_N, () => {});
    this.timer = setInterval(() => this._ping(), PING_EVERY);
    const onMessage = (data, bin) => {
      if (!bin) return this._end('protocol');
      this.q = this.q.then(async () => {
        if (this.closed) return;
        let rec;
        // ONE BYTE CHANGED ANYWHERE AFTER THE HANDSHAKE AND THE SESSION IS OVER. The Noise session
        // refuses it (and every message after it), and this end closes the socket rather than
        // reading on: a relay that can flip bits gets one closed connection out of it, nothing more.
        const sealed = new Uint8Array(data);
        try { rec = R.decodeRecord(await session.open(sealed)); }
        catch { return this._end('tampered'); }
        this.taken += sealed.length;
        this.unanswered = 0;                                      // any record is the machine, there
        if (typeof rec.header.beat === 'string') { this.beat = rec.header.beat; this.beatAt = Date.now(); }
        if (rec.header.t === 'bye') return this._end(BYE[rec.header.reason] || 'closed', rec.header.reason);
        // A record somebody claimed (a client's requests and streams, carry.mjs) goes to them
        // and is not kept: nothing would ever take it out of the inbox, and a terminal's output
        // would pile up there for as long as the session lasts.
        let claimed = false;
        for (const c of this.claims) if (c.pred(rec.header)) { claimed = true; try { c.f(rec); } catch {} break; }
        if (!claimed) this._keep(rec);
        for (const f of this.listeners) try { f(rec); } catch {}
        this._wake();
        if (this.taken - this.told >= TELL) this._tell();
      });
    };
    ws.addEventListener('message', (e) => onMessage(e.data, typeof e.data !== 'string'));
    ws.addEventListener('close', () => { this.q.then(() => this._end('closed')); });
    if (!closed) this._tell();
    for (const x of backlog) onMessage(x.m, x.bin);
    if (closed) this.q.then(() => this._end('closed'));
  }
  _keep(rec) {
    if (this.mine.has(rec.header.id)) return void this.inbox.push(rec);
    if (ASKED.has(rec.header.t)) return;
    this.inbox.push({ header: rec.header, body: new Uint8Array(0) });
    const rest = this.inbox.filter((r) => !this.mine.has(r.header.id));
    if (rest.length > KEPT) this.inbox.splice(this.inbox.indexOf(rest[0]), 1);
  }
  // What came and was never asked for goes: a sign-in's answer has the session's token in it.
  forget() { this.inbox = this.inbox.filter((r) => r.header.t === 'pong' || this.mine.has(r.header.id)); }
  _wake() { for (const w of this.waiters.splice(0)) w(); }
  _end(code, reason = '') {
    if (this.closed) return;
    this.closed = { code, reason };
    clearInterval(this.timer);
    try { this.ws.close(1000); } catch {}
    this._wake();
    for (const f of this.listeners) try { f(null); } catch {}
  }
  _tell() {
    if (this.telling || !this.counts || this.closed) return;
    this.telling = true;
    this.send({ t: 'ping', n: R.TOOK }).catch(() => {});
    setTimeout(() => { this.telling = false; if (this.taken - this.told >= TELL) this._tell(); }, TELL_EVERY);
  }
  _ping() {
    // A photo still going out holds the ping, and so its pong, behind it: bytes leaving are the
    // connection working, and the machine hears them as records.
    const unsent = this.ws.bufferedAmount || 0, leaving = unsent < this.unsent;
    this.unsent = unsent;
    if (leaving || !this.front()) this.unanswered = 0;
    if (!this.front()) return;
    if (this.unanswered >= UNANSWERED) return this._end('closed', 'silent');
    this.unanswered++;
    this.send({ t: 'ping', n: PING_N }).catch(() => {});
  }
  // Until a change sent now would name a beat that is not old, and until there is room for it at the
  // socket. A computer from before beats says none, and is not asked for one. A tunnel that ends
  // meanwhile ends the wait, and what is sent on it next throws, as always.
  //   Null when there is nothing to wait for: a read asked for right after a change does not pass it.
  fresh() {
    const old = () => !!this.beat && Date.now() - this.beatAt >= FRESH;
    const ask = () => (this.asking ||= this.ping(FRESH_N, 120000).catch(() => {}).finally(() => { this.asking = null; }));
    const full = this.room();
    return full ? full.then(() => (old() ? ask() : null)) : old() ? ask() : null;
  }
  // Only a browser says how much is waiting; elsewhere there is always room (null, as above).
  room() {
    const full = () => !this.closed && this.ws.bufferedAmount > ROOM;
    return full() ? (async () => { while (full()) await new Promise((r) => setTimeout(r, 25)); })() : null;
  }
  onRecord(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  // Every later record `pred` accepts is handed to `f` as it arrives instead of being kept for
  // next(). Returns the function that lets go.
  claim(pred, f) { const c = { pred, f }; this.claims.add(c); return () => this.claims.delete(c); }
  async send(header, body) {
    if (this.closed) throw new TunnelError(this.closed.code);
    if (header.t === 'ping' && this.counts) { this.told = this.taken; header = { ...header, took: this.taken }; }
    const sealed = await this.session.seal(R.encodeRecord(header, body));
    if (this.closed) throw new TunnelError(this.closed.code);
    this.ws.send(sealed);
  }
  // The next record that matches, or a TunnelError naming why the tunnel ended first.
  async next(pred = () => true, ms = 15000) {
    const end = Date.now() + ms;
    for (;;) {
      const i = this.inbox.findIndex((r) => pred(r.header));
      if (i >= 0) return this.inbox.splice(i, 1)[0];
      // `bye`, not `reason`: what the machine said is a code for the console, and the sheet shows
      // only words written for a person (§11's, or a machine's auth_fail sentence).
      if (this.closed) throw new TunnelError(this.closed.code, { bye: this.closed.reason });
      const left = end - Date.now();
      if (left <= 0) throw new TunnelError('timeout');
      await new Promise((res) => { const t = setTimeout(res, left); this.waiters.push(() => { clearTimeout(t); res(); }); });
    }
  }
  // An HTTP request to the machine, as records (relay.md §5.4). The machine adds this tunnel's
  // session token itself; the phone never puts one in a header.
  async request(method, path, { headers = {}, body = null, ms = 20000 } = {}) {
    const id = `r${++this.n}`;
    const b = body == null ? new Uint8Array(0) : typeof body === 'string' ? enc.encode(body) : body instanceof Uint8Array ? body : enc.encode(JSON.stringify(body));
    const hd = { ...(body != null && typeof body === 'object' && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}), ...headers };
    const parts = [];
    let res;
    this.mine.add(id);
    try {
      for (const [h, part] of R.chunked({ t: 'req', id, method, path, headers: hd }, b)) await this.send(h, part);
      res = await this.next((h) => h.t === 'res' && h.id === id, ms);
      parts.push(res.body);
      let done = !!res.header.end;
      while (!done) { const d = await this.next((h) => h.t === 'data' && h.id === id, ms); parts.push(d.body); done = !!d.header.end; }
    } finally { this.mine.delete(id); this.inbox = this.inbox.filter((r) => r.header.id !== id); }
    const bytes = N.concat(...parts);
    const text = () => dec.decode(bytes);
    return { status: res.header.status, headers: res.header.headers || {}, bytes, text, json() { try { return JSON.parse(text()); } catch { return null; } } };
  }
  // One ping a caller waits on (a frame's, web/relay/src/loader.js), and how long it took. Not the timer's.
  async ping(n, ms = 10000) {
    const t0 = performance.now();
    await this.send({ t: 'ping', n });
    await this.next((h) => h.t === 'pong' && h.n === n, ms);
    return Math.round(performance.now() - t0);
  }
  close() { this._end('closed', 'phone'); }
}
