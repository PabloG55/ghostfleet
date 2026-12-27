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

export const WAIT = 120000;             // a request with no answer at all
export const LEAVE = 45000;             // from the press until it leaves, as long as the machine gives it from there
// Since `x`. A clock may stop while the phone sleeps, and the other may be set back: whichever says more.
const now = () => ({ wall: Date.now(), mono: performance.now() });
const since = (x) => Math.max(Date.now() - x.wall, performance.now() - x.mono);

const enc = new TextEncoder();
export const token16 = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// `checking(n)` is told that n changes are being asked about, and may return { done(how) }, told once
// for each: ran_once, not_run, unsure or timeout.
export function carrier(tun, { checking = () => null } = {}) {
  let cur = tun;                                  // requests go over this; a reconnect replaces it
  const reqs = new Map();                         // the caller's id -> request
  const streams = new Map();                      // the caller's id -> stream
  let tn = 0;

  // ── requests ────────────────────────────────────────────────────────────
  // `tell(res, error)` is called once, with { status, headers, body } or with an error, and not at all
  // for one that was aborted. The id is the caller's, and not one it has out already (has()).
  function request({ id, method, path, headers = {}, body = null }, tell) {
    const change = !(method === 'GET' || method === 'HEAD' || method === 'OPTIONS');
    const r = { id, method, path, headers, body, change, idem: change ? token16() : null, beat: '', tell,
                pressed: now(), sent: false, done: false, aborted: false, tid: null, off: null, timer: null };
    reqs.set(id, r);
    carry(r);
  }
  // Over the tunnel held now. Its records are claimed as they arrive (tunnel.mjs claim), so they
  // never pile up in the tunnel's inbox, whoever stops waiting for them.
  function carry(r) {
    const t = cur, tid = `b${++tn}`;
    r.tid = tid; r.sent = false;
    const parts = [];
    let res = null;
    r.off?.();
    r.off = t.claim((h) => h.id === r.tid && (h.t === 'res' || h.t === 'data'), (rec) => {
      const h = rec.header;
      if (h.t === 'res') res = { status: h.status, headers: h.headers || {} };
      if (rec.body?.length) parts.push(rec.body);
      if (!h.end) return;
      if (r.change && res?.headers['x-relay-not-run']) return notRun(r);
      finish(r, { ...(res || { status: 502, headers: {} }), body: concat(...parts) });
    });
    clearTimeout(r.timer);
    r.timer = setTimeout(() => finish(r, null, 'no answer in time'), WAIT);
    (async () => {
      if (r.change) {
        const wait = t.fresh();
        if (wait) await wait;
        // Let go, given up on or carried again over another tunnel while it waited: it does not go out here.
        if (r.done || r.tid !== tid) return;
        if (since(r.pressed) > LEAVE) return notRun(r);
        r.beat = t.beat;
      }
      let first = true;
      for (const [hd, part] of R.chunked({ t: 'req', id: tid, method: r.method, path: r.path, headers: r.headers, ...(r.idem ? { idem: r.idem } : {}), ...(r.beat ? { beat: r.beat } : {}) }, r.body || new Uint8Array(0))) {
        if (!first) await t.room();
        // Answered already (refused, most often) or given up on: the rest of its body is for nobody.
        if (r.done || r.tid !== tid) return;
        await t.send(hd, part);
        // Once a record of it is on the wire the machine may have it: from here a change is asked
        // about after a drop (recheck), never sent again.
        if (first) { r.sent = true; first = false; }
      }
    })().catch(() => {});                          // the tunnel ended: dropped()/attach() decide
  }
  function notRun(r) { if (!r.aborted) checking(1)?.done('not_run'); finish(r, null, 'it did not run'); }
  function finish(r, res, error = '') {
    if (r.done) return;
    r.done = true;
    clearTimeout(r.timer); r.off?.(); r.off = null;
    if (reqs.get(r.id) === r) reqs.delete(r.id);
    if (r.aborted) return;
    r.tell(res, error);
  }
  function abort(id) {
    const r = reqs.get(id);
    if (!r) return;
    // A read is let go. A change that has gone out is let finish: its answer is still the
    // machine's record of what it did, only nobody here is waiting for it any more.
    r.aborted = true;
    reqs.delete(r.id);
    if (!r.change || !r.sent) { r.done = true; clearTimeout(r.timer); r.off?.(); }
  }

  // ── after a drop: the tunnel is gone, and then (maybe) a new one ─────────
  function dropped() {
    for (const s of [...streams.values()]) endStream(s, 1006, '', false);
    for (const r of reqs.values()) { clearTimeout(r.timer); r.timer = null; r.off?.(); r.off = null; }
  }
  function attach(t) {
    cur = t;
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
    const parts = [];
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
      if (rec.body?.length) parts.push(rec.body);
      if (h.end) { sheet?.done('ran_once'); finish(r, { ...(res || { status: 502, headers: {} }), body: concat(...parts) }); }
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
    if (h.t === 'wsmsg') { if (h.end === false) { s.parts = [rec.body]; s.bin = !!h.bin; return; } return s.on.message(!!h.bin, rec.body); }
    if (h.t === 'data') {
      if (!s.parts) return;
      s.parts.push(rec.body);
      if (h.end) { const b = concat(...s.parts); s.parts = null; s.on.message(s.bin, b); }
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
    s.off?.();
    if (tellMachine && !s.tun.closed) say(s, { t: 'wsclose', code: code >= 4000 ? 1008 : code });
    s.on.close(code, reason);
  }
  // Closed from this end: the machine is told too.
  function end(id, code = 1000, reason = '') { const s = streams.get(id); if (s) endStream(s, code, reason, true); }

  // Everything let go: the streams closed at the machine, and no request answered.
  function close() {
    for (const s of [...streams.values()]) endStream(s, 1001, '', true);
    for (const r of reqs.values()) { clearTimeout(r.timer); r.off?.(); }
    reqs.clear();
  }

  return {
    request, abort, open, send, end, dropped, attach, close,
    has: (id) => reqs.has(id), streaming: (id) => streams.has(id),
    get requests() { return reqs.size; }, get streams() { return streams.size; }, get tunnel() { return cur; },
  };
}
