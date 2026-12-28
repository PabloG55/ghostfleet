// lib/relay/carry.mjs — a client's requests and streams over its tunnel, and what becomes of them when
// the tunnel drops and another takes its place (docs/relay.md §5.4, §6.4, §11).
//
// Used by the phone's page (web/relay/src/loader.js, for its frame) and by the phone app. What a
// request may say, and how many there may be, is the caller's to decide before it gets here.
//
// A CHANGE IS SENT ONCE. It carries an idem made here (relay.md §6.4). If the tunnel drops after it went
// out and before its answer, the machine is asked what it kept (`recheck`), and the change is never sent
// again (§11, "Checking whether vm got it…"). A read is sent again, and so is a change none of which left.
//
// "IT DID NOT RUN" IS SAID ONLY ON THE MACHINE'S WORD THAT IT IS SURE (`sure`, machine.mjs _unknown). Not
// holding a change is no such word: the relay may be holding it, and deliver it once the person has been
// told and has sent it again; or it ran, and the machine restarted. A machine from before `sure` says only
// that it holds nothing, so every change it does not hold is one that nobody knows about.
//
// A CHANGE SAYS HOW OLD IT IS, by the last beat of the machine's clock seen here (tunnel.mjs). One held
// back too long is refused there (`x-relay-not-run`), which is certain too. What is typed says the same.
//   That age begins when the change leaves. One that could not leave, because there was no line, is held
// to the same limit here, from the press: a minute later it would do what the person has stopped
// expecting. It never left, so that it did not run is certain, and this phone's own clock will do.
import * as R from './records.mjs';
import { concat } from './noise.mjs';
import { Flow } from './flow.mjs';

export const WAIT = 120000;             // a request with no answer at all
export const LEAVE = 45000;             // from the press until it leaves, as long as the machine gives it from there
// Since `x`. A clock may stop while the phone sleeps, and the other may be set back: whichever says more.
export const now = () => ({ wall: Date.now(), mono: performance.now() });
const since = (x) => Math.max(Date.now() - x.wall, performance.now() - x.mono);

const UPLOAD = '/api/attach';            // what may go late: it does nothing in a session by itself
const LOW = 64 * 1024;                   // of a long body that may be ahead at the least (`ahead`)
const MARKS = 2 ** 32;                   // above any number a timer or a frame gives its own pings (tunnel.mjs)

const enc = new TextEncoder();
const chance = (n) => crypto.getRandomValues(new Uint8Array(n));
export const token16 = (random = chance) => btoa(String.fromCharCode(...random(16))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// `checking(n)` is told that n changes are being asked about, and may return { done(how) }, told once
// for each: ran_once, not_run, unsure or timeout.
//   `ahead` is how many bytes of a body may leave, at the most, before the machine has said it holds the ones
// before them; 0 sends all of it at once. The relay ends a phone that has more than a megabyte waiting for its
// computer, and a photo sent whole over a phone's fast line to a computer's slow one is that. The
// machine's word is its answer to a ping sent behind them, which it gives in the order things came. On a slow
// line it is less than that, half a second's worth (flow.mjs): what is pressed meanwhile waits behind it, and
// so does the phone's own word of what it has taken, for which every answer to it waits (tunnel.mjs).
// With it, long bodies also go one after another: three photos handed over at once would each have
// gone that far ahead, and the third's beat (tunnel.mjs) would be from before the first had left.
//   `most` is how many bytes one answer, or one message of a stream, may be put together from. They
// are counted as they come: what a header says of them is the machine's to write.
//   `room` is { held, most }: what all of them together may hold, and hold now. The caller's own, for what it
// puts together itself is counted in it too.
//   `random(n)` is n bytes nobody can guess, from a phone that has no `crypto` of a browser's.
export function carrier(tun, { checking = () => null, ahead = 0, most = Infinity, room = { held: 0, most: Infinity }, random = chance } = {}) {
  let cur = tun;                                  // requests go over this; a reconnect replaces it
  const reqs = new Map();                         // the caller's id -> request
  const streams = new Map();                      // the caller's id -> stream
  let tn = 0, marks = 0;
  const road = () => ({ turn: Promise.resolve(), line: new Set(), flow: new Flow(LOW, ahead), go: null });
  let long = road();                               // the tunnel's: what waits on one that ended waits for ever
  // The parts of one answer or message. add() is false once they are too many, or too much with all the others,
  // and nothing of them is kept. all() and drop() end it: what it held is no longer counted.
  const pile = () => {
    let parts = [], n = 0;
    const drop = () => { room.held -= n; n = 0; parts = []; };
    return {
      add(b) { const k = b?.length || 0; n += k; room.held += k; if (n > most || room.held > room.most) { drop(); return false; } if (k) parts.push(b); return true; },
      all: () => { const whole = concat(...parts); drop(); return whole; }, drop,
    };
  };
  const TOO_MUCH = () => ({ status: 502, headers: {}, body: new Uint8Array(0) });

  // ── requests ────────────────────────────────────────────────────────────
  // `tell(res, error)` is called once, with { status, headers, body } or with an error, and not at all
  // for one that was aborted. The id is the caller's, and not one it has out already (has()).
  //   `pressed` is when the person did it, for a caller that had it waiting before it came here. `moving()`
  // is called as an upload, or the line it stands in, goes on: a caller with a time of its own starts it again.
  function request({ id, method, path, headers = {}, body = null, pressed = now(), moving = null }, tell) {
    const change = !(method === 'GET' || method === 'HEAD' || method === 'OPTIONS');
    const r = { id, method, path, headers, body, change, idem: change ? token16(random) : null, beat: '', tell,
                pressed, moving, sent: false, done: false, aborted: false, tid: null, off: null, timer: null };
    reqs.set(id, r);
    carry(r);
  }
  // Over the tunnel held now. Its records are claimed as they arrive (tunnel.mjs claim), so they
  // never pile up in the tunnel's inbox, whoever stops waiting for them.
  function carry(r) {
    const t = cur, tid = `b${++tn}`;
    r.tid = tid; r.sent = false;
    r.parts?.drop();
    const parts = r.parts = pile();
    let res = null;
    r.off?.();
    r.off = t.claim((h) => h.id === r.tid && (h.t === 'res' || h.t === 'data'), (rec) => {
      const h = rec.header;
      if (h.t === 'res') res = { status: h.status, headers: h.headers || {} };
      if (!r.aborted && !parts.add(rec.body)) return finish(r, TOO_MUCH());
      if (!h.end) return;
      if (r.change && res?.headers['x-relay-not-run']) return notRun(r);
      finish(r, { ...(res || { status: 502, headers: {} }), body: parts.all() });
    });
    arm(r);
    const w = ahead && r.body?.length > R.BODY_CHUNK ? long : null;
    // Until less is on its way than may be. Whoever's turn it is asks, so nobody else waits for `go`.
    const way = async () => { while (w.flow.flying >= w.flow.most) await new Promise((yes) => { w.go = yes; }); };
    let off = null;
    (async () => {
      if (w) { const before = w.turn; w.turn = new Promise((yes) => { off = yes; }); w.line.add(r); await before; await way(); w.line.delete(r); }
      if (r.change && !r.done) { const wait = t.fresh(); if (wait) await wait; }
      // Let go, given up on or carried again over another tunnel while it waited: it does not go out here.
      if (r.done || r.tid !== tid) return;
      if (r.change) { if (since(r.pressed) > LEAVE) return notRun(r); r.beat = t.beat; }
      let first = true;
      for (const [hd, part] of R.chunked({ t: 'req', id: tid, method: r.method, path: r.path, headers: r.headers, ...(r.idem ? { idem: r.idem } : {}), ...(r.beat ? { beat: r.beat } : {}) }, r.body || new Uint8Array(0))) {
        if (!first) { if (w) await way(); await t.room(); }
        // Answered already (refused, most often) or given up on: the rest of its body is for nobody.
        if (r.done || r.tid !== tid) return;
        await t.send(hd, part);
        if (w) {
          if (w.flow.sent(part.length)) { const to = w.flow.out; held(t).then(() => { w.flow.got(to); w.go?.(); }); }
          if (!r.aborted) r.moving?.();
          moved(w);
        }
        // Once a record of it is on the wire the machine may have it: from here a change is asked
        // about after a drop (recheck), never sent again.
        if (first) { r.sent = true; first = false; }
      }
    })().catch(() => {}).finally(() => { if (w && !w.line.size) w.flow.nothing(); off?.(); });   // the tunnel ended: dropped()/attach() decide
  }
  function arm(r) { clearTimeout(r.timer); r.timer = setTimeout(() => finish(r, null, 'no answer in time'), WAIT); }
  // AN UPLOAD BEHIND ANOTHER DOES NOT GROW OLD WHILE THE LINE MOVES: it waits for this phone and not for a
  // connection, and the fifth photo of five would be refused for being the fifth. One that is too old
  // already stays so: the line stood still that long, or the phone slept.
  //   Nothing else is spared. A long message, or a voice note that will send itself, is held to its press
  // wherever it stands: a photo that is late is a file more on the computer, and those do something.
  function moved(w) {
    for (const x of w.line) {
      if (x.done) continue;
      if (since(x.pressed) > LEAVE) notRun(x);
      else if (x.path === UPLOAD) { x.pressed = now(); arm(x); x.moving?.(); }
    }
  }
  // Resolves when the machine has everything sent on `t` before now. Never, if the tunnel ends first: the
  // body behind it is then dropped()'s and attach()'s to decide about.
  function held(t) {
    const n = MARKS + ++marks;
    return new Promise((yes) => { const off = t.claim((h) => h.t === 'pong' && h.n === n, () => { off(); yes(); }); t.send({ t: 'ping', n }).catch(() => {}); });
  }
  function notRun(r) { if (!r.aborted) checking(1)?.done('not_run'); finish(r, null, 'it did not run'); }
  function finish(r, res, error = '') {
    if (r.done) return;
    r.done = true;
    clearTimeout(r.timer); r.off?.(); r.off = null; r.parts?.drop();
    if (reqs.get(r.id) === r) reqs.delete(r.id);
    if (r.aborted) return;
    r.tell(res, error);
  }
  function abort(id) {
    const r = reqs.get(id);
    if (!r) return;
    // A read is let go. A change that has gone out is let finish: its answer is still the
    // machine's record of what it did, only nobody here is waiting for it any more. So what came of it is
    // let go of now, and what still comes is not kept: it held the room of all the others for another WAIT.
    r.aborted = true;
    reqs.delete(r.id);
    r.parts?.drop();
    if (!r.change || !r.sent) { r.done = true; clearTimeout(r.timer); r.off?.(); }
  }

  // ── after a drop: the tunnel is gone, and then (maybe) a new one ─────────
  function dropped() {
    for (const s of [...streams.values()]) endStream(s, 1006, '', false);
    for (const r of reqs.values()) { clearTimeout(r.timer); r.timer = null; r.off?.(); r.off = null; r.parts?.drop(); }
  }
  function attach(t) {
    cur = t; long = road();
    const pending = [...reqs.values()].filter((r) => !r.done);
    const asked = pending.filter((r) => r.change && r.sent);
    // A read is sent again; so is a change none of which ever left, if it was pressed just now (carry).
    for (const r of pending) if (!(r.change && r.sent)) carry(r);
    if (!asked.length) return;
    const sheet = checking(asked.length);
    for (const r of asked) recheck(r, sheet);
  }
  // "Checking whether vm got it…": the machine answers from what it kept for this idem, and runs
  // nothing (machine.mjs _recheck). It ran: the answer it stored is the caller's answer. It did not, or
  // nobody knows: the caller is told which, and the client's own draft is still there to send deliberately.
  function recheck(r, sheet) {
    const t = cur, id = `c${++tn}`;
    r.parts?.drop();
    const parts = r.parts = pile();
    let res = null;
    r.off = t.claim((h) => h.id === id && (h.t === 'rechecked' || h.t === 'res' || h.t === 'data'), (rec) => {
      const h = rec.header;
      if (h.t === 'rechecked') {
        if (h.ran) return;
        sheet?.done(h.sure === true ? 'not_run' : 'unsure');
        finish(r, null, h.sure === true ? 'it did not run' : 'not known whether it ran');
        return;
      }
      if (h.t === 'res') res = { status: h.status, headers: h.headers || {} };
      const all = r.aborted || parts.add(rec.body);
      if (h.end || !all) { sheet?.done('ran_once'); finish(r, all ? { ...(res || { status: 502, headers: {} }), body: parts.all() } : TOO_MUCH()); }
    });
    clearTimeout(r.timer);
    r.timer = setTimeout(() => { sheet?.done('timeout'); finish(r, null, 'no answer in time'); }, WAIT);
    // The beat it was sent with, not a new one: the machine looks whether what it kept reaches back to it.
    t.send({ t: 'recheck', id, idem: r.idem, beat: r.beat }).catch(() => {});
  }

  // ── streams ─────────────────────────────────────────────────────────────
  // `on` is { open(), message(bin, bytes), close(code, reason) }; close is the last thing it is told.
  function open(id, path, on) {
    const t = cur;
    const s = { id, wid: `w${++tn}`, tun: t, open: false, parts: null, bin: false, off: null, on, q: Promise.resolve() };
    streams.set(id, s);
    s.off = t.claim((h) => h.id === s.wid && (h.t === 'wsopen' || h.t === 'wsmsg' || h.t === 'data' || h.t === 'wsclose' || h.t === 'res'), (rec) => fromMachine(s, rec));
    t.send({ t: 'ws', id: s.wid, path }).catch(() => endStream(s, 1006, '', false));
  }
  function fromMachine(s, rec) {
    const h = rec.header;
    if (h.t === 'wsopen') { s.open = true; return s.on.open(); }
    // A message over 32 KB arrives as `wsmsg {end: false}` and its `data` (machine.mjs _sendRecord).
    // Any piece that finds no room ends the stream, the first one too: without it the rest was shown as the whole.
    const keep = () => s.parts.add(rec.body) || void endStream(s, 1009, 'that message is too big for this phone', true);
    if (h.t === 'wsmsg') {
      if (h.end !== false) return s.on.message(!!h.bin, rec.body);
      s.parts?.drop(); s.parts = pile(); s.bin = !!h.bin; keep();
      return;
    }
    if (h.t === 'data') {
      if (!s.parts || !keep()) return;
      if (h.end) { const b = s.parts.all(); s.parts = null; s.on.message(s.bin, b); }
      return;
    }
    // The upgrade was refused (`res`), or the machine closed the socket.
    return endStream(s, h.t === 'wsclose' ? Number(h.code) || 1006 : 1006, '', false);
  }
  // Everything a stream says, in the order it was said: the first may wait for a beat (tunnel.mjs fresh).
  function say(s, header, body) {
    s.q = s.q.then(async () => { await s.tun.fresh(); await s.tun.send({ ...header, id: s.wid, ...(s.tun.beat ? { beat: s.tun.beat } : {}) }, body); }).catch(() => {});
  }
  // Bytes, or a text message.
  function send(id, data) {
    const s = streams.get(id);
    if (!s || !s.open) return;
    if (typeof data !== 'string') {
      // Bytes typed into a terminal are a stream: a long paste goes as several records.
      let at = 0;
      do { say(s, { t: 'wsmsg', bin: true }, data.subarray(at, at + R.BODY_CHUNK)); at += R.BODY_CHUNK; }
      while (at < data.length);
      return;
    }
    const b = enc.encode(data);
    // A text message is one control message (the terminal's resize): it cannot be split.
    if (b.length > R.BODY_CHUNK) return endStream(s, 1009, 'that message is too big for the relay', true);
    say(s, { t: 'wsmsg', bin: false }, b);
  }
  function endStream(s, code, reason, tellMachine) {
    if (streams.get(s.id) !== s) return;
    streams.delete(s.id);
    s.off?.(); s.parts?.drop();
    if (tellMachine && !s.tun.closed) say(s, { t: 'wsclose', code: code >= 4000 ? 1008 : code });
    s.on.close(code, reason);
  }
  // Closed from this end: the machine is told too.
  function end(id, code = 1000, reason = '') { const s = streams.get(id); if (s) endStream(s, code, reason, true); }

  // Everything let go: the streams closed at the machine, and no request answered.
  function close() {
    for (const s of [...streams.values()]) endStream(s, 1001, '', true);
    for (const r of reqs.values()) { clearTimeout(r.timer); r.off?.(); r.parts?.drop(); }
    reqs.clear();
  }

  return {
    request, abort, open, send, end, dropped, attach, close,
    has: (id) => reqs.has(id), streaming: (id) => streams.has(id),
    get requests() { return reqs.size; }, get streams() { return streams.size; }, get tunnel() { return cur; },
  };
}
