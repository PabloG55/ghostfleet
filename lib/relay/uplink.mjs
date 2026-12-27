// lib/relay/uplink.mjs — the machine's way up to the relay, which all its phones share: what waits for
// it, what goes next, and how much is let go at a time (docs/relay.md §5.5).
//
// WHY THERE IS A QUEUE HERE AT ALL. Everything used to be sealed as it came and handed to the socket. A
// film on a computer with 60 KB/s up put ten megabytes there, and the machine's beat (machine.mjs), which
// a phone's next change has to name, stood behind them for minutes: it was too old when it got to the
// phone, and 15 of 19 honest messages were refused. So little is let go at a time, and the rest waits
// here, where it can still be put in order.
//
// THE ORDER IS CHOSEN BEFORE A RECORD IS SEALED, never after: a sealed one has its number, and one that
// overtook another would end the session as tampered with. The beat is put in at the same moment, so it
// says when the record left and not when it began to wait.
//
// TURNS ARE COUNTED IN BYTES, among phones and then among what one phone is being told. Whoever has had
// least goes next, and one that had nothing waiting starts level with whoever is being served. So a short
// answer goes before the next piece of a long one, and a phone that asks for as much as it can get has
// its share and no more, locked or not, whichever of its sessions it asks on.
//   What belongs to one request or one terminal is a lane, and a lane keeps its order: `res` before its
// `data`, `rechecked` before the stored answer, and a terminal's `wsopen`, output and `wsclose`.
//
// EACH SESSION HAS A WINDOW TOO, for the phone may be the slow one. What has arrived at the relay has not
// arrived at the phone, and the relay ends a stream that a megabyte waits for: three megabytes printed in a
// terminal took the line from a phone at 300 KB/s. The phone says how much it has taken (`took`,
// tunnel.mjs), and no more than half a second's worth of its session is on its way past that. A session
// whose window is shut is passed over, and nobody waits for it. One that never says it has no window.
//
// WHAT WAITS IS BOUNDED TWICE. A long answer's route is stopped while its session's share is waiting
// (full, room). And a session with `sessionMost` waiting, which no honest one reaches, is closed.
import * as P from './protocol.mjs';
import * as R from './records.mjs';

const RECORD = 512;                // what a record costs beside its body, for what waits
const MARK = 16 * 1024;            // how often the relay is asked how far it has got
const SPAN = 250;                  // ms the pace is measured over at least: a line's first bytes go faster than it does
const AHEAD = 500;                 // ms of that pace let go at a time, beside what the way there and back takes

// How much is on its way somewhere, and how much may be. Half a second's worth at the pace measured, and
// what goes by while a word comes back (the shortest time it ever took): never less than `low`, never more
// than `high`. Whatever those say, it is more than goes by between two marks, or no word would ever come.
class Flow {
  constructor(low, high, out = 0) {
    Object.assign(this, { low, high, out, back: 0, marked: out, marks: [], heard: [], pace: 0, near: 0, idle: true, idleAt: 0, moved: performance.now() });
  }
  get flying() { return this.out - this.back; }
  get most() { return Math.max(2 * MARK, Math.min(this.high, Math.max(this.low, this.pace * (AHEAD + this.near)))); }
  // `n` bytes leave. Says whether to ask how far they have got.
  sent(n) {
    const at = performance.now();
    if (!this.flying) this.moved = at;
    if (this.idle && this.flying < MARK) this.heard = [];         // the pace is counted from its first word: before that is the way there
    this.idle = false;
    this.out += n;
    if (this.out - this.marked < MARK) return false;
    this.marked = this.out;
    this.marks.push({ to: this.out, at });
    return true;
  }
  // Everything up to `to` has arrived.
  got(to) {
    const at = performance.now(), h = this.heard;
    if (to > this.back) this.moved = at;
    while (this.marks.length && this.marks[0].to <= to) { const took = at - this.marks.shift().at; this.near = this.near ? Math.min(this.near, took) : took; }
    this.back = to;
    h.push({ at, back: to });
    // ...and over the way there and back at least. What goes at once is heard of at once, and then nothing for
    // as long as that takes: measured over less, a far line looks like its own silence.
    const span = Math.max(SPAN, this.near);
    while (h.length > 2 && at - h[1].at >= span) h.shift();
    const from = h[0], pace = (to - from.back) / (at - from.at);
    // Slower only by a time when there was always more to send: a quiet minute says nothing about the line.
    if (at - from.at >= span && (pace > this.pace || this.idleAt < from.at)) this.pace = pace;
  }
  nothing() { this.idle = true; this.idleAt = performance.now(); }
  // How long something has been on its way with none of it arriving.
  get stuck() { return this.flying ? performance.now() - this.moved : 0; }
}

class Turns {
  constructor() { this.all = new Map(); this.level = 0; }
  // Whoever is under `key`: `had` is what they have been given, and `n` how many records they have waiting.
  of(key, more) { let x = this.all.get(key); if (!x) this.all.set(key, x = { key, had: this.level, n: 0, ...more }); return x; }
  wait(x) { if (!x.n++) x.had = Math.max(x.had, this.level); }
  // `may(x)`: whether anything of it may go now. One that may not is passed over, and comes back level with
  // whoever is being served: a phone that said nothing for a while, and then all of it at once, was so far
  // behind in the count that nobody else had a turn for minutes.
  next(may) {
    let best = null, some = false;
    for (const x of this.all.values()) {
      if (x.n) {
        some = true;
        if (!may(x)) { x.shut = true; continue; }
        if (x.shut) { x.shut = false; x.had = Math.max(x.had, this.level); }
        if (!best || x.had < best.had) best = x;
      }
      // Nothing waiting, and nothing owed; or one of so many that what it owes is not worth a look at it for each
      // record. New ones begin at the level, so a flood of short ones never moved it, and none of them ever went.
      else if (x.had <= this.level || this.all.size > 64) this.all.delete(x.key);
    }
    if (!some) this.all.clear();                                  // nobody waited while they had it
    return best;
  }
  served(x, bytes) { x.n--; this.level = Math.max(this.level, x.had); x.had += bytes; }
}

export class Uplink {
  // beat(header) → the header as it leaves; failed(stream, error); flood(stream): it has too much waiting.
  constructor({ limits, beat, failed, flood }) {
    Object.assign(this, { o: limits, beat, failed, flood });
    this.phones = new Turns();
    this.going = false;
    this.open(null);
  }
  // Over this socket from now on, or none. Whatever waited was for streams that ended with the old one.
  open(ws) { this.ws = ws; this.flow = new Flow(this.o.linkLow, this.o.linkHighWater); }

  // ── what waits ──────────────────────────────────────────────────────────
  _lane(s, id) {
    const phone = this.phones.of(s.phone, { lanes: new Turns(), sessions: new Map() });      // sessions: how many records each has waiting
    return [phone, phone.lanes.of(`${s.id} ${typeof id} ${id}`, { s, q: [], bytes: 0, room: [] })];
  }
  // Resolves once the record has gone to the socket (true), or never will (false).
  add(s, header, body) {
    if (s.state !== 'open' || s.ending) return Promise.resolve(false);
    const parts = body && body.length > R.BODY_CHUNK ? [...R.chunked(header, body)] : [[header, body]];
    let last;
    for (const [h, b] of parts) last = this._put(s, h, b);
    if (s.waiting > this.o.sessionMost) this.flood(s);
    this._go();
    return last;
  }
  _put(s, header, body) {
    const [phone, lane] = this._lane(s, header.id);
    const size = RECORD + (body?.length || 0);
    phone.lanes.wait(lane); this.phones.wait(phone);
    phone.sessions.set(s, (phone.sessions.get(s) || 0) + 1);
    lane.bytes += size; s.waiting += size;
    return new Promise((done) => lane.q.push({ header, body, size, done }));
  }
  // The last thing a session is told, before all that still waits for it, which is let go: a phone that
  // comes back asks for its reads again, and asks what became of a change (_recheck).
  last(s, header) {
    s.ending = true;
    this.drop(s);
    const [phone, lane] = this._lane(s, undefined);
    phone.had = Math.min(phone.had, this.phones.level); lane.had = Math.min(lane.had, phone.lanes.level);
    const gone = this._put(s, header);
    this._go();
    return gone;
  }
  // A stream that ended: nothing more of it goes, and whoever feeds it is told to go on.
  drop(s) {
    const phone = this.phones.all.get(s.phone);
    phone?.sessions.delete(s);
    for (const lane of phone ? [...phone.lanes.all.values()] : []) {
      if (lane.s !== s) continue;
      phone.n -= lane.n; lane.n = 0; lane.bytes = 0;
      for (const r of lane.q.splice(0)) r.done(false);
      for (const f of lane.room.splice(0)) f();
    }
    s.waiting = 0;
  }
  // Whether this answer is to wait at its route, and `f` once it is not: its session's share is taken, and
  // something of its own is in line. One with nothing in line is never held up by the others.
  full(s, id) {
    if (s.state !== 'open' || s.ending) return false;
    return this._over(s, this._lane(s, id)[1]);
  }
  _over(s, lane) { return lane.bytes > 0 && s.waiting >= this.o.sessionShare; }
  room(s, id, f) { if (this.full(s, id)) this._lane(s, id)[1].room.push(f); else f(); }

  // ── what goes ───────────────────────────────────────────────────────────
  // HOW MUCH IS LET GO is what the relay has not said it has, not what this process still holds: the
  // system's own buffers, and a home router's, take megabytes more and say nothing. A ping goes along
  // every 16 KB, and its pong says that all before it arrived.
  frame(type, id, payload) {
    if (!this.ws || !this.ws.open) return false;
    const ask = this.flow.sent(P.HEADER + (payload?.length || 0)), sent = this.ws.send(P.frame(type, id, payload));
    if (ask) this.ws.ping(Buffer.from(String(this.flow.out)));
    return sent;
  }
  pong(payload) {
    const m = this.flow.marks.find((x) => String(x.to) === String(payload));
    if (!m) return;
    this.flow.got(m.to);
    this._go();
  }
  // How long the relay has owed a pong.
  get owed() { return this.flow.marks.length ? performance.now() - this.flow.marks[0].at : 0; }

  // THE PHONE'S WORD: `n` bytes of this session's records, since the handshake, are with it. Its number is
  // its own to write, so one that is no number, goes back, or is more than was ever sent is passed over. One
  // too high within that costs the phone its own line and nobody else anything.
  took(s, n) {
    if (!Number.isSafeInteger(n) || n < (s.flow?.back ?? 0) || n > s.sent) return;
    s.flow ||= new Flow(this.o.phoneLow, this.o.phoneMost, s.sent);
    s.flow.got(n);
    this._go();
  }
  // Whether anything of this session may go. Why it ends always may.
  _open(s) { return s.ending || !s.flow || s.flow.flying < s.flow.most; }

  async _go() {
    if (this.going) return;
    this.going = true;
    try {
      while (this.ws?.open && this.flow.flying < this.flow.most) {
        const phone = this.phones.next((x) => { for (const [s, n] of x.sessions) if (n && this._open(s)) return true; return false; });
        const lane = phone?.lanes.next((x) => this._open(x.s));
        if (!lane) { this.flow.nothing(); break; }                // that may go: this line was not what held it
        const { s } = lane, r = lane.q.shift();
        let sent = false;
        try {
          const plain = R.encodeRecord(this.beat(r.header), r.body);
          this.phones.served(phone, plain.length); phone.lanes.served(lane, plain.length);
          lane.bytes -= r.size; s.waiting -= r.size;
          const more = phone.sessions.get(s) - 1;
          if (more) phone.sessions.set(s, more); else phone.sessions.delete(s);
          const sealed = await s.session.seal(plain);
          if (s.state === 'open') sent = this.frame(P.DATA, s.id, sealed);
          if (sent !== false) { s.sent += sealed.length; s.flow?.sent(sealed.length); if (!phone.sessions.has(s)) s.flow?.nothing(); }
        } catch (e) { this.failed(s, e); }
        r.done(sent);
        if (lane.room.length && !this._over(s, lane)) for (const f of lane.room.splice(0)) f();
      }
    } finally { this.going = false; }
  }
}
