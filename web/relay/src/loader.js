// web/relay/src/loader.js — a machine's UI, mounted in a sandboxed frame that has one way out
// (docs/relay.md §7).
//
// THE DOCUMENT. The machine names its current UI by sha256 (GET /api/ui-doc, through the tunnel;
// lib/relay/ui-doc.mjs). A copy kept in IndexedDB under that name is used only when the machine
// names it again, and checked against the name before it is used; any other copy is fetched by its
// name and checked before it is kept. So nothing is ever mounted that this machine did not name in
// this session, and a copy altered in storage is refetched rather than run.
//   It crosses in parts (PART, below), one at a time: the relay closes a phone's stream once more
// than a megabyte of it is queued for a reader slower than the machine (relay.md §10), and a
// document that is the whole phone client is two. Sent whole, it was closed as a slow reader 30 ms
// in, on loopback, in runs that otherwise passed; a phone on a slower link than its machine's would
// meet it every time.
//
// THE FRAME. `sandbox="allow-scripts"`, never allow-same-origin: the document runs with an opaque
// origin, so it has no storage, no cookies and no reach into this page (its parent's DOM, IndexedDB
// and keys are another origin's to it). frame.html's own policy gives it no network at all
// (connect-src 'none', images and fonts from data: only), and this page's frame-src 'self' refuses
// it any navigation off this origin. What it has is ONE MessagePort, handed over with the document,
// and this page answers on that port only: a message posted to this window is not read.
//
// THE BRIDGE (phase 2c): the phone client runs in the frame, and web/api.js carries what it would
// have fetched over that port. This file is the other end, and the boundary:
//   - ONE FRAME, ONE MACHINE. A request is a PATH and a method, carried over this frame's own
//     tunnel. Nothing the frame sends can choose a tunnel, a host or a machine: a message that
//     names another machine, or a request that names a URL or a host, is refused here and reaches
//     no tunnel. (relay-boot-check.mjs sends both and watches the tunnel.)
//   - THE MACHINE ADDS THE SESSION TOKEN (machine.mjs _headersFor), so the frame never holds one;
//     an Authorization, a Cookie or an assertion header the frame wrote is dropped here. A
//     destructive verb's assertion is made by this page (app.js) and handed to the request by an
//     opaque handle, so the frame never sees a challenge or a signature either.
//   - A CHANGE carries an idem this page makes (relay.md §6.4). If the tunnel drops after it went
//     out and before its answer, the page reconnects and asks the machine what it kept
//     (`recheck`), and never sends the change again (§11, "Checking whether vm got it…").
//   - STREAMS (the terminal's WebSocket) within the relay's limits (§10): at most eight open, and
//     one the frame stops reading is closed at 1 MB unacknowledged rather than buffered without
//     bound. Both say so in §11's words, on the stream and in a sheet.
//   - SETTINGS: the frame's localStorage (frame.js) is kept here per machine, capped, and refused
//     any name that could hold a secret; a machine's frame is seeded with its own and no other's.
import { getDoc, putDoc, patchMachine, putSettings } from './store.js';
import { TunnelError } from './tunnel.js';
import { language } from './words.js';
import * as R from '../../../lib/relay/records.mjs';

const HASH_RE = /^[0-9a-f]{64}$/;
async function sha256hex(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(d, (x) => x.toString(16).padStart(2, '0')).join('');
}

export async function uiDocument(tun, m) {
  const r = await tun.request('GET', '/api/ui-doc');
  // A machine from before this route answers its catch-all 404 (relay.md §11, "needs a newer
  // ghostfleet"); anything else that is not a 200 is a failure of its own.
  if (r.status === 404) throw new TunnelError('too_old');
  if (r.status !== 200) throw new TunnelError('ui_failed', { text: r.json()?.text || `HTTP ${r.status}` });
  const hash = r.json()?.hash;
  if (!HASH_RE.test(hash || '')) throw new TunnelError('ui_failed', { text: 'the machine did not name its document' });
  const kept = await getDoc(hash);
  if (kept && typeof kept.text === 'string' && (await sha256hex(new TextEncoder().encode(kept.text))) === hash) {
    if (m.ui_hash !== hash) await patchMachine(m.id, { ui_hash: hash });
    return { hash, text: kept.text, cached: true };
  }
  const bytes = await docBytes(tun, hash);
  if ((await sha256hex(bytes)) !== hash) throw new TunnelError('ui_failed', { text: 'the document did not match the name the machine gave it' });
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  await putDoc(hash, text);
  await patchMachine(m.id, { ui_hash: hash });
  return { hash, text, cached: false };
}

// A quarter of the relay's slow-reader limit, so a part never comes near it even with the frame's
// own traffic queued on the same stream; and the most a document may be, so a machine that names
// a size cannot make this page hold an unbounded one.
export const PART = 256 * 1024;
export const DOC_MAX = 32 * 1024 * 1024;
const RANGE_RE = /^bytes (\d+)-(\d+)\/(\d+)$/;
export async function docBytes(tun, hash) {
  const parts = [];
  let total = null;
  for (let at = 0; ;) {
    const d = await tun.request('GET', `/api/ui-doc/${hash}`, { headers: { range: `bytes=${at}-${at + PART - 1}` }, ms: 60000 });
    // A machine from before parts answers the whole document; its document was small enough.
    if (d.status === 200 && at === 0) return d.bytes;
    if (d.status !== 206) throw new TunnelError('ui_failed', { text: d.json()?.text || `HTTP ${d.status}` });
    const m = RANGE_RE.exec(d.headers['content-range'] || '');
    const [a, b, size] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [];
    // Each part has to be the one asked for, as long as it says, and of the same document as the
    // first, or the next offset is a guess. DOC_MAX bounds what a machine can make this page hold.
    if (!m || a !== at || b < a || b - a + 1 !== d.bytes.length || b >= size || size > DOC_MAX || (total !== null && size !== total)) {
      throw new TunnelError('ui_failed', { text: 'the machine sent a part of its document that was not the one asked for' });
    }
    parts.push(d.bytes);
    total = size;
    at = b + 1;
    if (at === size) break;
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// The bridge's limits. `streams` and `slow` are the relay's own (§10), held at the port so a
// frame meets them here, in words, instead of as a relay that drops it.
export const LIMITS = Object.freeze({
  requests: 16,                  // in flight at once, as the machine allows a tunnel (machine.mjs)
  streams: 8,                    // open at once
  slow: 1024 * 1024,             // bytes handed to the frame and not yet acknowledged, per stream
  body: 16 * 1024 * 1024,        // a request's body, as the machine allows
  settings: 1024 * 1024,         // characters of names and values kept per machine (frame.js CAP)
  wait: 120000,                  // a request with no answer at all
  kept: 9 * 60000,               // how long the machine's word on a change is good: it keeps one 10 minutes (machine.mjs idemFor)
  handle: 100000,                // an assertion made for a request, before its challenge lapses
  alive: 10000,                  // a load of the frame unanswered for this long was a navigation (mount)
});
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
// What the frame may not say for itself. The machine sets host, origin and authorization anyway
// (machine.mjs _headersFor); dropping them here as well means none of them crosses the relay.
const DROP = new Set(['authorization', 'cookie', 'host', 'origin', 'referer', 'x-fleet-assertion', 'connection', 'upgrade',
  'content-length', 'transfer-encoding', 'te', 'keep-alive', 'x-session-expires']);
// A settings name that could hold a session, a key or a credential. The client keeps none of these
// in the frame (web/api.js, web/passkey.js); this is where that stays true of the next client too.
export const SECRET_NAME = /(^|[.:_-])(session|token|cred|credential|secret|passkey|key|push)([.:_-]|$)/i;
const okId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id);
const okPath = (p) => typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') && p.length <= 4096 && !/[\s\0\\]/.test(p);
const enc = new TextEncoder(), dec = new TextDecoder();
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const token16 = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const kvSize = (kv) => Object.entries(kv).reduce((n, [k, v]) => n + k.length + v.length, 0);

// Mount `text` for machine `m` over tunnel `tun` inside `host`. Returns { frame, close, attach, dropped }.
// `onGone(why)` is told when the frame is taken down for a reason of its own (it navigated).
// `boot` is what the frame starts with: { unlocked, exp, settings }, and the page's language. `ui` is the page's half of what
// the frame asks for (app.js): unlock, assertion, prepare, lock, slid, limit, checking, openLink.
export function mount(host, { text, m, tun, boot = {}, ui = {}, onGone, log = () => {} }) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  // The one capability delegated: writing what the page shows to the clipboard, on a tap (the
  // terminal's copy). Reading the clipboard, the microphone and the rest are not.
  frame.setAttribute('allow', 'clipboard-write');
  frame.setAttribute('title', m.name);
  frame.className = 'relay-frame';
  const ch = new MessageChannel();
  const port = ch.port1;
  // boot -> (frame.html loaded) up: the document and the port are handed over. Every load after
  // that is ASKED about, over the port, with a nonce: the document that was handed over answers
  // (frame.js), and one the frame navigated to cannot, since the port never leaves this page
  // again. A load nobody answers in LIMITS.alive was a navigation, and the frame is taken down.
  //   It used to be told apart by TIME: the document's own load was expected within a second (of
  // the handover, then of the document saying it had loaded), and a later one was a navigation.
  // But the frame element's load comes only after the document's own load handlers have run, and
  // the client boots in them: on the macOS runner that outlasted the second twice, and the page
  // took its own frame down before the client drew anything (a 20x CPU throttle does it on any
  // machine). Asking cannot take a slow document for a navigation, and a navigation can never
  // answer. Until a load is answered the frame is hidden and inert, so whatever the frame
  // navigated to is never seen or tapped while the wait runs out. The document's own load costs
  // it the moment its answer takes. An engine that fires no load for a written document is never
  // asked.
  let state = 'boot', closed = false;
  const asked = new Map();                        // nonce -> the timer that takes the frame down
  let cur = tun;                                  // requests go over this; a reconnect replaces it
  const reqs = new Map();                         // the frame's id -> request
  const streams = new Map();                      // the frame's id -> stream
  const handles = new Map();                      // assertion handle -> { header, exp }
  let tn = 0, pings = 0;
  let kv = {};
  for (const [k, v] of Object.entries(boot.settings || {})) if (typeof v === 'string' && !SECRET_NAME.test(k)) kv[k] = v;
  let saving = null;
  const save = (now = false) => {
    clearTimeout(saving);
    const write = () => putSettings(m.id, kv).catch((e) => log('settings:', e?.message || e));
    if (now) return write();
    saving = setTimeout(write, 150);
  };

  const close = (why = 'closed') => {
    if (closed) return;
    closed = true;
    for (const t of asked.values()) clearTimeout(t);
    asked.clear();
    if (saving) save(true);
    for (const s of [...streams.values()]) endStream(s, 1001, '', true);
    for (const r of reqs.values()) { clearTimeout(r.timer); r.off?.(); }
    reqs.clear();
    try { port.close(); } catch {}
    frame.remove();
    if (why !== 'closed') onGone?.(why);
  };
  frame.addEventListener('load', () => {
    if (closed) return;
    if (state === 'boot') {
      state = 'up';
      // `lang` is the language this page speaks, so the client inside does not pick one of its own
      // from the same phone and arrive at a different answer (web/ui/lang.js reads it).
      frame.contentWindow.postMessage({ t: 'gf-doc', doc: text, boot: {
        machine: { id: m.id, name: m.name }, unlocked: !!boot.unlocked, exp: Number(boot.exp) || 0, lang: language(), settings: kv } }, '*', [ch.port2]);
      return;
    }
    const id = token16();
    frame.style.visibility = 'hidden';
    frame.inert = true;
    asked.set(id, setTimeout(() => {
      if (closed) return;
      log('the frame navigated away; it was taken down');
      close('navigated');
    }, LIMITS.alive));
    post({ t: 'alive', id });
  });

  const post = (msg, transfer = []) => { if (!closed) port.postMessage(msg, transfer); };
  const refuse = (d, reason) => post({ t: 'refused', id: okId(d.id) ? d.id : null, reason });

  // ── requests ────────────────────────────────────────────────────────────
  function request(d) {
    if (!okId(d.id) || reqs.has(d.id)) return refuse(d, 'bad_id');
    // A path on this machine and nothing else: no URL, no host, nothing to route by.
    if (d.url !== undefined || d.host !== undefined || !okPath(d.path)) {
      log(`refused a request from ${m.name}'s frame that was not a path on ${m.name}`);
      return post({ t: 'res', id: d.id, error: 'refused: the relay carries a path on this machine, not an address', refused: 'not_a_path' });
    }
    const method = String(d.method || 'GET').toUpperCase();
    if (!METHODS.has(method)) return post({ t: 'res', id: d.id, error: 'refused: not a method this machine answers', refused: 'method' });
    if (reqs.size >= LIMITS.requests) return post({ t: 'res', id: d.id, status: 503, headers: { 'retry-after': '1' }, body: new ArrayBuffer(0) });
    const headers = {};
    if (d.headers && typeof d.headers === 'object' && !Array.isArray(d.headers)) {
      for (const [k, v] of Object.entries(d.headers)) {
        const n = String(k).toLowerCase();
        if (typeof v !== 'string' || v.length > 8192 || !/^[a-z0-9-]{1,64}$/.test(n)) continue;
        if (DROP.has(n) || n.startsWith('sec-') || n.startsWith('proxy-') || n.startsWith('x-relay-')) continue;
        headers[n] = v;
      }
    }
    if (d.assert !== undefined) {
      const a = typeof d.assert === 'string' ? handles.get(d.assert) : null;
      if (typeof d.assert === 'string') handles.delete(d.assert);
      if (a && a.exp > Date.now()) headers['x-fleet-assertion'] = a.header;
    }
    const body = d.body instanceof ArrayBuffer ? new Uint8Array(d.body) : null;
    if (body && body.length > LIMITS.body) return post({ t: 'res', id: d.id, status: 413, headers: {}, body: new ArrayBuffer(0) });
    const change = !(method === 'GET' || method === 'HEAD' || method === 'OPTIONS');
    const r = { id: d.id, method, path: d.path, headers, body, change, idem: change ? token16() : null,
                sent: false, left: 0, done: false, aborted: false, tid: null, off: null, timer: null };
    reqs.set(d.id, r);
    carry(r);
  }
  // Over the tunnel this page holds now. Its records are claimed as they arrive (tunnel.js claim),
  // so they never pile up in the tunnel's inbox, whoever stops waiting for them.
  function carry(r) {
    const t = cur;
    r.tid = `b${++tn}`; r.sent = false;
    const parts = [];
    let res = null;
    r.off?.();
    r.off = t.claim((h) => h.id === r.tid && (h.t === 'res' || h.t === 'data'), (rec) => {
      const h = rec.header;
      if (h.t === 'res') res = { status: h.status, headers: h.headers || {} };
      if (rec.body?.length) parts.push(rec.body);
      if (h.end) finish(r, { ...(res || { status: 502, headers: {} }), body: concat(parts) });
    });
    clearTimeout(r.timer);
    r.timer = setTimeout(() => finish(r, null, 'no answer in time'), LIMITS.wait);
    (async () => {
      let first = true;
      for (const [hd, part] of R.chunked({ t: 'req', id: r.tid, method: r.method, path: r.path, headers: r.headers, ...(r.idem ? { idem: r.idem } : {}) }, r.body || new Uint8Array(0))) {
        await t.send(hd, part);
        // Once a record of it is on the wire the machine may have it: from here a change is asked
        // about after a drop (recheck), never sent again.
        if (first) { r.sent = true; r.left = Date.now(); first = false; }
      }
    })().catch(() => {});                          // the tunnel ended: dropped()/attach() decide
  }
  function finish(r, res, error = '') {
    if (r.done) return;
    r.done = true;
    clearTimeout(r.timer); r.off?.(); r.off = null;
    if (reqs.get(r.id) === r) reqs.delete(r.id);
    if (r.aborted) return;
    if (error) return post({ t: 'res', id: r.id, error });
    const x = Number(res.headers['x-session-expires']);
    if (Number.isFinite(x) && x > 0) ui.slid?.(x);
    const buf = res.body.slice().buffer;
    post({ t: 'res', id: r.id, status: res.status, headers: res.headers, body: buf }, [buf]);
  }
  function abort(d) {
    const r = reqs.get(d.id);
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
    // A read is sent again; so is a change none of which ever left.
    for (const r of pending) if (!(r.change && r.sent)) carry(r);
    if (!asked.length) return;
    const sheet = ui.checking?.(asked.length);
    for (const r of asked) recheck(r, sheet);
  }
  // "Checking whether vm got it…": the machine answers from what it kept for this idem, and runs
  // nothing (machine.mjs _recheck). It ran: the answer it stored is the frame's answer. It did not:
  // the frame is told so, and the client's own draft is still there to send deliberately.
  function recheck(r, sheet) {
    const t = cur, id = `c${++tn}`;
    const parts = [];
    let res = null;
    r.off = t.claim((h) => h.id === id && (h.t === 'rechecked' || h.t === 'res' || h.t === 'data'), (rec) => {
      const h = rec.header;
      if (h.t === 'rechecked') {
        if (h.ran) return;
        // The machine forgets what it kept after 10 minutes, and then says `ran: false` of a change
        // that ran. Whoever comes back later than that is told it is not known, not that it did not
        // run: sent again on that word, it would run twice.
        const known = Date.now() - r.left < LIMITS.kept;
        sheet?.done(known ? 'not_run' : 'unsure');
        finish(r, null, known ? 'it did not run' : 'not known whether it ran');
        return;
      }
      if (h.t === 'res') res = { status: h.status, headers: h.headers || {} };
      if (rec.body?.length) parts.push(rec.body);
      if (h.end) { sheet?.done('ran_once'); finish(r, { ...(res || { status: 502, headers: {} }), body: concat(parts) }); }
    });
    clearTimeout(r.timer);
    r.timer = setTimeout(() => { sheet?.done('timeout'); finish(r, null, 'no answer in time'); }, LIMITS.wait);
    t.send({ t: 'recheck', id, idem: r.idem }).catch(() => {});
  }

  // ── streams ─────────────────────────────────────────────────────────────
  function openStream(d) {
    if (!okId(d.id) || streams.has(d.id)) return refuse(d, 'bad_id');
    if (d.url !== undefined || d.host !== undefined || !okPath(d.path)) {
      log(`refused a stream from ${m.name}'s frame that was not a path on ${m.name}`);
      return post({ t: 'wsclose', id: d.id, code: 1008, reason: 'refused: the relay carries a path on this machine, not an address' });
    }
    if (streams.size >= LIMITS.streams) {
      const f = ui.limit?.('streams');
      return post({ t: 'wsclose', id: d.id, code: 4008, reason: f ? `${f.title} ${f.text}` : 'too many streams' });
    }
    const t = cur;
    const s = { id: d.id, wid: `w${++tn}`, tun: t, open: false, n: 0, out: 0, sizes: new Map(), parts: null, bin: false, off: null };
    streams.set(d.id, s);
    s.off = t.claim((h) => h.id === s.wid && (h.t === 'wsopen' || h.t === 'wsmsg' || h.t === 'data' || h.t === 'wsclose' || h.t === 'res'), (rec) => fromMachine(s, rec));
    t.send({ t: 'ws', id: s.wid, path: d.path }).catch(() => endStream(s, 1006, '', false));
  }
  function fromMachine(s, rec) {
    const h = rec.header;
    if (h.t === 'wsopen') { s.open = true; return post({ t: 'wsopen', id: s.id }); }
    // A message over 32 KB arrives as `wsmsg {end: false}` and its `data` (machine.mjs _sendRecord).
    if (h.t === 'wsmsg') { if (h.end === false) { s.parts = [rec.body]; s.bin = !!h.bin; return; } return deliver(s, !!h.bin, rec.body); }
    if (h.t === 'data') {
      if (!s.parts) return;
      s.parts.push(rec.body);
      if (h.end) { const b = concat(s.parts); s.parts = null; deliver(s, s.bin, b); }
      return;
    }
    // The upgrade was refused (`res`), or the machine closed the socket.
    return endStream(s, h.t === 'wsclose' ? Number(h.code) || 1006 : 1006, '', false);
  }
  function deliver(s, bin, bytes) {
    const n = ++s.n;
    s.sizes.set(n, bytes.length);
    s.out += bytes.length;
    if (s.out > LIMITS.slow) {
      // The frame stopped reading: closed, both ways, rather than kept for it without bound.
      log(`${m.name}: closed a stream its page had stopped reading (${s.out} bytes waiting)`);
      const f = ui.limit?.('slow');
      return endStream(s, 4009, f ? `${f.title} ${f.text}` : 'the page stopped reading', true);
    }
    const data = bin ? bytes.slice().buffer : dec.decode(bytes);
    post({ t: 'wsmsg', id: s.id, n, bin, data }, bin ? [data] : []);
  }
  function ack(d) {
    const s = streams.get(d.id);
    if (!s) return;
    const size = s.sizes.get(d.n);
    if (size === undefined) return;                // only what was handed over can be acknowledged
    s.sizes.delete(d.n);
    s.out -= size;
  }
  function toMachine(d) {
    const s = streams.get(d.id);
    if (!s || !s.open) return;
    if (d.bin) {
      if (!(d.data instanceof ArrayBuffer)) return;
      // Bytes typed into a terminal are a stream: a long paste goes as several records.
      const b = new Uint8Array(d.data);
      let at = 0;
      do { s.tun.send({ t: 'wsmsg', id: s.wid, bin: true }, b.subarray(at, at + R.BODY_CHUNK)).catch(() => {}); at += R.BODY_CHUNK; }
      while (at < b.length);
      return;
    }
    if (typeof d.data !== 'string') return;
    const b = enc.encode(d.data);
    // A text message is one control message (the terminal's resize): it cannot be split.
    if (b.length > R.BODY_CHUNK) return endStream(s, 1009, 'that message is too big for the relay', true);
    s.tun.send({ t: 'wsmsg', id: s.wid, bin: false }, b).catch(() => {});
  }
  function endStream(s, code, reason, tellMachine) {
    if (streams.get(s.id) !== s) return;
    streams.delete(s.id);
    s.off?.();
    if (tellMachine && !s.tun.closed) s.tun.send({ t: 'wsclose', id: s.wid, code: code >= 4000 ? 1008 : code }).catch(() => {});
    post({ t: 'wsclose', id: s.id, code, reason });
  }

  // ── settings ────────────────────────────────────────────────────────────
  function storeOp(d) {
    if (d.op === 'clear') { kv = {}; return save(); }
    const k = typeof d.k === 'string' ? d.k : '';
    if (!k || k.length > 256) return refuse(d, 'bad_name');
    if (SECRET_NAME.test(k)) {
      log(`${m.name}: did not keep "${k}": a name that could hold a secret`);
      return refuse(d, 'secret_name');
    }
    if (d.op === 'remove') { delete kv[k]; return save(); }
    if (d.op !== 'set' || typeof d.v !== 'string') return refuse(d, 'bad_value');
    const next = { ...kv, [k]: d.v };
    if (kvSize(next) > LIMITS.settings) return refuse(d, 'full');
    kv = next;
    save();
  }

  // ── what the page does for the frame ────────────────────────────────────
  async function answer(d, run) {
    let a;
    try { a = { ok: true, ...(await run()) }; }
    catch (e) { a = { ok: false, name: String(e?.name || 'Error'), message: String(e?.message || '') }; }
    post({ t: 'answer', id: d.id, ...a });
  }
  const unlock = (d) => answer(d, async () => ({ exp: Number(await ui.unlock({ auto: d.auto === true })) || 0 }));
  // The assertion stays here: the frame gets a handle that only its next request can spend.
  const assertion = (d) => answer(d, async () => {
    const header = await ui.assertion(String(d.purpose || 'action').slice(0, 40));
    for (const [k, v] of handles) if (v.exp <= Date.now()) handles.delete(k);
    const handle = token16();
    handles.set(handle, { header, exp: Date.now() + LIMITS.handle });
    return { handle };
  });

  port.onmessage = (e) => {
    const d = e.data;
    if (!d || typeof d !== 'object' || typeof d.t !== 'string') return post({ t: 'refused', id: null, reason: 'not a message' });
    // ONE FRAME, ONE MACHINE. A frame may name the machine it belongs to, and nothing else: a
    // message for any other is answered here and reaches no tunnel at all.
    if (d.machine !== undefined && d.machine !== m.id) {
      log(`refused a message from ${m.name}'s frame for another machine`);
      return post({ t: d.t === 'req' ? 'res' : 'refused', id: okId(d.id) ? d.id : null, error: 'refused: another machine', reason: 'other_machine', refused: 'other_machine' });
    }
    switch (d.t) {
      case 'hello': return post({ t: 'hello', machine: { id: m.id, name: m.name } });
      case 'ping': {
        const n = Number.isSafeInteger(d.n) ? d.n : ++pings;
        cur.ping(n).then((ms) => post({ t: 'pong', n, ms }), (err) => post({ t: 'error', n, code: err.code || 'failed' }));
        return;
      }
      case 'req': return request(d);
      case 'abort': return abort(d);
      case 'ws': return openStream(d);
      case 'wsmsg': return toMachine(d);
      case 'wsclose': { const s = streams.get(d.id); if (s) endStream(s, Number.isInteger(d.code) ? d.code : 1000, '', true); return; }
      case 'ack': return ack(d);
      case 'store': return storeOp(d);
      case 'unlock': return okId(d.id) ? unlock(d) : refuse(d, 'bad_id');
      case 'assert': return okId(d.id) ? assertion(d) : refuse(d, 'bad_id');
      // The answer to a load asked about (above): only a nonce this page asked with clears anything.
      case 'alive': {
        const t = typeof d.id === 'string' ? asked.get(d.id) : undefined;
        if (!t) return;
        clearTimeout(t);
        asked.delete(d.id);
        if (!asked.size) { frame.style.visibility = ''; frame.inert = false; }
        return;
      }
      case 'prepare': ui.prepare?.(); return;
      case 'lock': ui.lock?.(); return;
      case 'open': {
        let u = null;
        try { u = new URL(String(d.url)); } catch {}
        if (u && (u.protocol === 'https:' || u.protocol === 'http:')) ui.openLink?.(u.href);
        return;
      }
      default: return refuse(d, 'unsupported');
    }
  };
  frame.src = 'frame.html';
  host.append(frame);
  return { frame, close, attach, dropped, get tunnel() { return cur; } };
}
