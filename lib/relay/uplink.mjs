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
// WHAT WAITS IS BOUNDED TWICE. A long answer's route is stopped while its session's share is waiting
// (full, room). And a session with `sessionMost` waiting, which no honest one reaches, is closed.
import * as P from './protocol.mjs';
import * as R from './records.mjs';

const RECORD = 512;                // what a record costs beside its body, for what waits
const MARK = 16 * 1024;            // how often the relay is asked how far it has got
const SPAN = 250;                  // ms the pace is measured over: a line's first bytes go faster than it does
const AHEAD = 500;                 // ms of that pace let go at a time

class Turns {
  constructor() { this.all = new Map(); this.level = 0; }
  // Whoever is under `key`: `had` is what they have been given, and `n` how many records they have waiting.
  of(key, more) { let x = this.all.get(key); if (!x) this.all.set(key, x = { key, had: this.level, n: 0, ...more }); return x; }
  wait(x) { if (!x.n++) x.had = Math.max(x.had, this.level); }
  next() {
    let best = null;
    for (const x of this.all.values()) {
      if (x.n) { if (!best || x.had < best.had) best = x; }
      // Nothing waiting, and nothing owed; or one of so many that what it owes is not worth a look at it for each
      // record. New ones begin at the level, so a flood of short ones never moved it, and none of them ever went.
      else if (x.had <= this.level || this.all.size > 64) this.all.delete(x.key);
    }
    if (!best) this.all.clear();                                  // nobody waited while they had it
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
  open(ws) { this.ws = ws; this.out = 0; this.back = 0; this.marked = 0; this.marks = []; this.heard = []; this.pace = 0; this.idle = true; this.idleAt = 0; }

  // ── what waits ──────────────────────────────────────────────────────────
  _lane(s, id) {
    const phone = this.phones.of(s.phone, { lanes: new Turns() });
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
  // every 16 KB, and its pong says that all before it arrived. Half a second's worth at the pace measured
  // so is let go, never less than `linkLow`, never more than `linkHighWater`.
  get flying() { return this.out - this.back; }
  //   Whatever the limits say, it is more than goes by between two pings: with none on its way no pong ever comes.
  get most() { return Math.max(2 * MARK, Math.min(this.o.linkHighWater, Math.max(this.o.linkLow, this.pace * AHEAD))); }
  frame(type, id, payload) {
    if (!this.ws || !this.ws.open) return false;
    if (this.idle && !this.marks.length) this.heard = [{ at: performance.now(), back: this.back }];   // the pace is counted from here
    this.idle = false;
    this.out += P.HEADER + (payload?.length || 0);
    const sent = this.ws.send(P.frame(type, id, payload));
    if (this.out - this.marked >= MARK) {
      this.marked = this.out;
      this.marks.push({ to: this.out, at: performance.now() });
      this.ws.ping(Buffer.from(String(this.out)));
    }
    return sent;
  }
  pong(payload) {
    const i = this.marks.findIndex((m) => String(m.to) === String(payload));
    if (i < 0) return;
    const at = performance.now(), h = this.heard;
    this.back = this.marks.splice(0, i + 1)[i].to;
    h.push({ at, back: this.back });
    while (at - h[1].at >= SPAN) h.shift();
    const from = h[0], pace = (this.back - from.back) / (at - from.at);
    // Slower only by a time when there was always more to send: a quiet minute says nothing about the line.
    if (at - from.at >= SPAN && (pace > this.pace || this.idleAt < from.at)) this.pace = pace;
    this._go();
  }
  // How long the relay has owed a pong.
  get owed() { return this.marks.length ? performance.now() - this.marks[0].at : 0; }

  async _go() {
    if (this.going) return;
    this.going = true;
    try {
      while (this.ws?.open && this.flying < this.most) {
        const phone = this.phones.next(), lane = phone?.lanes.next();
        if (!lane) { this.idle = true; this.idleAt = performance.now(); break; }
        const { s } = lane, r = lane.q.shift();
        let sent = false;
        try {
          const plain = R.encodeRecord(this.beat(r.header), r.body);
          this.phones.served(phone, plain.length); phone.lanes.served(lane, plain.length);
          lane.bytes -= r.size; s.waiting -= r.size;
          const sealed = await s.session.seal(plain);
          if (s.state === 'open') sent = this.frame(P.DATA, s.id, sealed);
        } catch (e) { this.failed(s, e); }
        r.done(sent);
        if (lane.room.length && !this._over(s, lane)) for (const f of lane.room.splice(0)) f();
      }
    } finally { this.going = false; }
  }
}
