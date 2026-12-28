// lib/ghost-view.mjs — THE LIVE VIEW (docs/ghosts/browser.md §10): the owner watches a ghost's
// browser and uses it, from the phone or the desk, when the machine it runs on has no display to
// open a window on. The engine (lib/ghost-browser.mjs) streams the page as a screencast over its
// control socket; fleet-serve is that socket's one client, and this module is fleet-serve's half.
//
//   FRAMES ARE NEVER KEPT. A frame comes off the control socket, waits in at most one slot, and
//   goes out as one binary WebSocket message: never to disk, a log line or an audit row.
//   ONE FRAME IN FLIGHT. The owner's page answers each frame with {t:'ack'} once it has drawn
//   it, and until then a newer frame takes the one slot and the older is dropped. The engine acks
//   Chrome the moment a frame arrives (it has nothing of ours to wait on), so the dropping is done
//   here, at the slow end, and a phone on a weak link costs this process two frames, not a queue.
//   The slot rather than nothing: the screencast sends no frame while nothing changes, so a page
//   that went still right after a dropped frame would leave the owner looking at the one before.
//   And not only the page's word for it: a frame also waits while the socket's own buffer holds
//   more than SEND_BUDGET, so a page that acks without reading still gets nothing queued here.
//   WHAT THE OWNER TYPES IS NEVER KEPT EITHER. It may be a password. An input message is
//   checked, handed to the engine and forgotten; only how many there were is counted.
//   INPUT IS CHECKED HERE, before the engine sees it: a kind, a mouse inside the picture, a key
//   from a short list, at most TEXT_MAX bytes of text and no control characters.
import fs from 'node:fs';
import net from 'node:net';
import { VIEWPORT } from './ghost-browser.mjs';
import { SOCK_OF, TOKEN_OF } from './ghost-state.mjs';
import { wsFrame, FrameReader, OP, newest } from './web-term.mjs';

export const OPEN_PATH = '/api/ghosts/browser-view';     // POST {slug, host?} → { ticket }
export const WS_PATH = '/api/ghosts/browser-view/ws';    // ?slug=&ticket=
export const TEXT_MAX = 1024;            // bytes of UTF-8 in one text message
export const MESSAGE_MAX = 4096;         // one message from the page: 1 KB of text with its escapes
export const LINE_MAX = 4 << 20;         // one line from the control socket: a frame, in base64
export const SEND_BUDGET = 2 << 20;      // bytes the socket may hold before a frame waits instead
export const INPUT_MAX = 32;             // inputs the engine has not answered, before more are refused
export const STATE_MS = 2000;            // how often the engine is asked whether it is still shown
export const PING_MS = 30_000;
export const SLUG_OK = /^[a-z0-9][a-z0-9-]{0,62}$/;
// The keys the sheet's keyboard sends; a letter is text, not a key.
export const KEYS = ['enter', 'backspace', 'tab', 'shift+tab', 'escape', 'delete', 'up', 'down', 'left', 'right',
  'home', 'end', 'pageup', 'pagedown'];
const MOUSE = ['mousePressed', 'mouseReleased', 'mouseMoved', 'mouseWheel'];
// Why a close ended the view, as the page reads it: 4009 is "not shown", which the sheet draws
// as such and does not retry; 4003 is the session that opened it having ended.
export const CLOSE_NOT_SHOWN = 4009;
export const CLOSE_SESSION = 4003;
// 4010: a newer view of the same ghost took its one stream. The page says so and does not retry:
// two sheets that each came back would take it from each other in a loop.
export const CLOSE_TAKEN = 4010;
// THE ONE STREAM. The engine casts to one control connection at a time (framesOn replaces its sink),
// so the newest view to turn frames on is the one that sees the page, and the view it took from
// used to sit on its last picture saying "live". Here each engine's holder is kept, and the one a
// newer view takes from is told and closed. Keyed by the engine's control socket, the one thing that
// names an engine; and every view of a ghost is bridged on the ghost's own machine (a paired one is
// relayed to it), so this map sees them all.
const holding = new Map();   // control socket path → the bridge whose frames are on

const num = (v) => typeof v === 'number' && Number.isFinite(v);

// One input from the page, checked against the picture it was made on: { ev } for the engine,
// or { why }. `size` is the last frame's, in the page's own pixels (the screencast is not scaled).
export function checkInput(o, size = VIEWPORT) {
  if (!o || typeof o !== 'object') return { why: 'bad-input' };
  if (o.kind === 'mouse') {
    if (!MOUSE.includes(o.type)) return { why: 'bad-input' };
    if (!num(o.x) || !num(o.y)) return { why: 'bad-input' };
    if (o.x < 0 || o.y < 0 || o.x > size.width || o.y > size.height) return { why: 'out-of-view' };
    const ev = { op: 'input', kind: 'mouse', type: o.type, x: Math.round(o.x), y: Math.round(o.y) };
    if (o.type === 'mousePressed' || o.type === 'mouseReleased') {
      ev.button = 'left';
      ev.clickCount = Number.isInteger(o.clickCount) && o.clickCount >= 1 && o.clickCount <= 3 ? o.clickCount : 1;
    } else ev.button = 'none';
    if (o.type === 'mouseWheel') {
      const dx = o.deltaX ?? 0, dy = o.deltaY ?? 0;
      if (!num(dx) || !num(dy) || Math.abs(dx) > 5000 || Math.abs(dy) > 5000) return { why: 'bad-input' };
      ev.deltaX = Math.round(dx); ev.deltaY = Math.round(dy);
    }
    return { ev };
  }
  if (o.kind === 'key') {
    const k = typeof o.key === 'string' ? o.key.toLowerCase() : '';
    return KEYS.includes(k) ? { ev: { op: 'input', kind: 'key', key: k } } : { why: 'bad-key' };
  }
  if (o.kind === 'text') {
    if (typeof o.text !== 'string' || !o.text) return { why: 'bad-input' };
    if (Buffer.byteLength(o.text, 'utf8') > TEXT_MAX) return { why: 'too-long' };
    // Enter, Tab and Backspace are keys; a control character in text is not something typed.
    if (/[\u0000-\u001f\u007f]/.test(o.text)) return { why: 'bad-input' };
    return { ev: { op: 'input', kind: 'text', text: o.text } };
  }
  return { why: 'bad-input' };
}

// The one frame in flight, and the one slot behind it. `send(f)` puts a frame on the wire; `room()`
// says whether the socket can take one now. n.sent and n.dropped are counts, for the close line.
export function framePump(send, room = () => true) {
  let busy = false, waiting = null;
  const n = { sent: 0, dropped: 0 };
  const go = (f) => { busy = true; n.sent++; send(f); };
  const next = () => { if (!busy && waiting && room()) { const f = waiting; waiting = null; go(f); } };
  return {
    offer(f) {
      if (!busy && !waiting && room()) return go(f);
      if (waiting) n.dropped++;
      waiting = f;
      next();
    },
    ack() { busy = false; next(); },
    drained: next,                       // the socket's buffer emptied: a waiting frame may go
    held: () => (waiting ? waiting.jpeg.length : 0),
    clear() { if (waiting) n.dropped++; waiting = null; },
    n,
  };
}

// A client of the engine's control socket in a ghost's state folder (lib/ghost-state.mjs): answers in
// the order asked, frames to onFrame as { jpeg, w, h }. Every request carries the token of the
// engine's launch, read from its 0600 file when this client is made; without one there is nothing
// to ask. A request the engine does not answer in time ends the connection, since the answers that
// follow could no longer be told apart.
export function controlClient(state, { onFrame = () => {}, onEnd = () => {} } = {}) {
  let token = null;
  try { token = fs.readFileSync(TOKEN_OF(state), 'utf8').trim(); } catch {}
  const c = net.connect(SOCK_OF(state));
  const waiters = [];
  let parts = [], held = 0, ended = false;
  const end = (why) => {
    if (ended) return;
    ended = true;
    for (const w of waiters.splice(0)) w({ ok: false, why: 'gone' });
    parts = [];
    try { c.destroy(); } catch {}
    onEnd(why);
  };
  const ready = new Promise((res) => { c.once('connect', () => res(true)); c.once('error', () => res(false)); });
  c.on('data', (d) => {
    let at = 0;
    for (;;) {
      const i = d.indexOf(10, at);
      if (i < 0) {
        const rest = d.subarray(at);
        held += rest.length;
        if (held > LINE_MAX) return end('a line from the browser was too long');
        if (rest.length) parts.push(rest);
        return;
      }
      const piece = d.subarray(at, i);
      const line = parts.length ? Buffer.concat([...parts, piece]) : piece;
      parts = []; held = 0; at = i + 1;
      let m;
      try { m = JSON.parse(line.toString('utf8')); } catch { continue; }
      if (m && typeof m.frame === 'string') {
        onFrame({ jpeg: Buffer.from(m.frame, 'base64'), w: Number(m.w) || 0, h: Number(m.h) || 0 });
        continue;
      }
      const w = waiters.shift();
      if (w) w(m);
    }
  });
  c.on('error', () => end('the browser\'s control socket failed'));
  c.on('close', () => end('the browser\'s control socket closed'));
  const ask = async (o, ms = 15000) => {
    if (!(await ready) || ended || !token) return { ok: false, why: 'no-browser' };
    return new Promise((res) => {
      const t = setTimeout(() => { res({ ok: false, why: 'timeout' }); end('the browser did not answer'); }, ms);
      waiters.push((m) => { clearTimeout(t); res(m && typeof m === 'object' ? m : { ok: false, why: 'bad-answer' }); });
      try { c.write(`${JSON.stringify({ ...o, token })}\n`); } catch { end('the browser\'s control socket failed'); }
    });
  };
  return { ask, close: () => end('closed'), pending: () => waiters.length };
}

// What the engine says now, asked on a connection of its own: { ok, mode, … } or { ok: false, why }.
// `state` is the ghost's state folder (lib/ghost-state.mjs stateDir). No socket is no browser server
// running for that ghost (it starts with the ghost's session).
export async function stateOf(state, ms = 5000) {
  if (!state || !fs.existsSync(SOCK_OF(state))) return { ok: false, why: 'no-browser' };
  const c = controlClient(state);
  try { return await c.ask({ op: 'state' }, ms); } finally { c.close(); }
}

// The bridge: one owner's WebSocket and one control connection, until either goes.
//   page → here  {t:'ack'} · {t:'input', kind, …} (text frames only; binary is refused)
//   here → page  binary: a JPEG · {t:'hello', slug, mode, title, url, w, h} · {t:'size', w, h}
//                · {t:'page', title, url} · {t:'refused', why} · {t:'taken'} · {t:'closed', code, why}
// deps: { state, ip, log(line), audit({ result, output }), live() → the session still holds }.
export function viewBridge(sock, t, deps) {
  const { state, ip, log = () => {}, audit = () => {}, live = () => true } = deps;
  const born = Date.now();
  // queued: the most this socket ever held unsent, which is what a slow reader costs this process.
  let closed = false, opened = false, lastPong = Date.now(), inputs = 0, refusedIn = 0, queued = 0;
  let size = { width: VIEWPORT.width, height: VIEWPORT.height }, told = null, page = { title: '', url: '' };
  const reader = new FrameReader(MESSAGE_MAX);
  const write = (op, data) => { if (closed || sock.destroyed) return; try { sock.write(wsFrame(op, data)); } catch {} };
  const ctl = (o) => write(OP.text, JSON.stringify(o)), refused = newest(sock, (why) => ctl({ t: 'refused', why }));
  const pong = newest(sock, (data) => write(OP.pong, data));
  const pump = framePump((f) => {
    if (!told || told.w !== f.w || told.h !== f.h) { told = { w: f.w, h: f.h }; ctl({ t: 'size', w: f.w, h: f.h }); }
    write(OP.binary, f.jpeg);
    queued = Math.max(queued, sock.writableLength);
  }, () => sock.writableLength < SEND_BUDGET);
  sock.on('drain', () => pump.drained());
  const engine = SOCK_OF(state);
  const cc = controlClient(state, {
    onFrame: (f) => {
      if (closed) return;
      if (f.w > 0 && f.h > 0) size = { width: f.w, height: f.h };
      pump.offer(f);
    },
    onEnd: (why) => end(1011, why === 'closed' ? 'closed' : `the ghost's browser went away (${why})`),
  });
  const b = {
    client: t.client, slug: t.slug,
    end: (code, why) => end(code, why),
    take: () => { if (closed) return; ctl({ t: 'taken' }); end(CLOSE_TAKEN, 'taken by a newer view'); },
    stats: () => ({ ...pump.n, held: pump.held(), inputs }),
  };
  function end(code, why) {
    if (closed) return;
    ctl({ t: 'closed', code, why });
    const r = Buffer.from(why || '', 'utf8').subarray(0, 120);
    const p = Buffer.alloc(2 + r.length); p.writeUInt16BE(code, 0); r.copy(p, 2);
    write(OP.close, p);
    closed = true;
    if (holding.get(engine) === b) holding.delete(engine);
    pump.clear();
    clearInterval(tick);
    // FRAMES OFF, and the view stays: closing the sheet is not Hide. The engine also turns them
    // off when this connection closes; asking first means a slow close stops the cast at once.
    cc.ask({ op: 'frames', on: false }, 3000).finally(() => cc.close());
    try { sock.end(); } catch {}
    setTimeout(() => { try { sock.destroy(); } catch {} }, 2000).unref();
    const secs = Math.round((Date.now() - born) / 1000);
    log(`live view closed: '${t.client}' ghosts/${t.slug} after ${secs}s (frames ${pump.n.sent} shown, ${pump.n.dropped} dropped, at most ${Math.round(queued / 1024)} kB queued; ${inputs} inputs, ${refusedIn} refused) — ${why}`);
    // Two rows, or none: a view that never opened (not shown, refused) closed nothing.
    if (opened) audit({ result: 'closed', output: `the live view closed after ${secs}s — ${why}` });
    deps.onEnd?.(b);
  }

  (async () => {
    const st = await cc.ask({ op: 'state' });
    if (closed) return;
    if (!st.ok || st.mode !== 'view') return end(CLOSE_NOT_SHOWN, 'the ghost\'s browser is not shown');
    page = { title: String(st.title || ''), url: String(st.url || '') };
    ctl({ t: 'hello', slug: t.slug, mode: st.mode, title: page.title, url: page.url, w: size.width, h: size.height });
    const on = await cc.ask({ op: 'frames', on: true });
    if (closed) return;
    if (!on.ok) return end(on.why === 'not-view' ? CLOSE_NOT_SHOWN : 1011, on.why === 'not-view' ? 'the ghost\'s browser is not shown' : `the browser would not show its page (${on.why || 'no reason'})`);
    opened = true;
    // The engine now casts to this view alone: the one it took from is told, then closed. Its own
    // frames-off is harmless, as the engine turns off only the sink that asks.
    const was = holding.get(engine);
    holding.set(engine, b);
    if (was && was !== b) was.take();
    log(`live view open: '${t.client}' ghosts/${t.slug} from ${ip}`);
    audit({ result: 'ran', output: 'the live view opened' });
  })().catch(() => end(1011, 'the ghost\'s browser did not answer'));

  sock.on('data', (chunk) => {
    for (const m of reader.push(chunk)) {
      if (closed) return;
      if (m.error) return end(m.code, m.error);
      if (m.op === OP.close) return end(1000, 'closed by the browser');
      if (m.op === OP.ping) { pong(m.data); continue; }
      if (m.op === OP.pong) { lastPong = Date.now(); continue; }
      if (m.op !== OP.text) return end(1003, 'the live view takes text messages only');
      let o = null;
      try { o = JSON.parse(m.data.toString('utf8')); } catch {}
      if (!o || typeof o !== 'object') return end(1007, 'a message that is not JSON');
      if (o.t === 'ack') { pump.ack(); continue; }
      if (o.t !== 'input') continue;
      const { ev, why } = checkInput(o, size);
      if (!ev) { refusedIn++; refused(why); continue; }
      if (cc.pending() >= INPUT_MAX) { refusedIn++; refused('busy'); continue; }
      inputs++;
      cc.ask(ev).then((r) => {
        if (closed || r.ok) return;
        if (r.why === 'not-view') return end(CLOSE_NOT_SHOWN, 'the ghost\'s browser is not shown');
        refusedIn++;
        refused(String(r.why || 'failed').slice(0, 24));
      });
    }
  });
  sock.on('end', () => end(1006, 'the connection dropped'));
  sock.on('close', () => end(1006, 'the connection dropped'));
  sock.on('error', () => end(1006, 'the connection failed'));
  // Still shown, still the owner's, still there: asked every STATE_MS. Hidden from another device,
  // or the session that opened it revoked, ends it; a new page is told, by its title and address.
  const tick = setInterval(async () => {
    if (closed) return;
    if (!live()) return end(CLOSE_SESSION, 'the session that opened the live view has ended');
    if (Date.now() - lastPong > PING_MS * 2 + 5000) return end(1001, 'the browser stopped answering');
    if (Date.now() - lastPong > PING_MS) write(OP.ping, Buffer.alloc(0));
    if (cc.pending()) return;
    const st = await cc.ask({ op: 'state' });
    if (closed) return;
    if (!st.ok || st.mode !== 'view') return end(CLOSE_NOT_SHOWN, 'the ghost\'s browser is not shown');
    const now = { title: String(st.title || ''), url: String(st.url || '') };
    if (now.title !== page.title || now.url !== page.url) { page = now; ctl({ t: 'page', ...page }); }
  }, STATE_MS);
  tick.unref?.();
  return b;
}
