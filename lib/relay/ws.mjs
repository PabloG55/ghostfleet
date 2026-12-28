// lib/relay/ws.mjs — RFC 6455 WebSocket, both ends, on node's own http, https and sockets.
//
// The machine dials the relay and keeps one socket open; the relay accepts machines and phones;
// the suite's test router and test phone do both. ghostfleet has no runtime dependency, and node
// before 22 has no WebSocket client, so this is the protocol written out once: the opening
// handshake, framing with the client's mask, fragments, ping and pong, and the closing handshake.
// The phone's own copy (phase 2b) uses the browser's WebSocket instead.
//
// LIMITS ARE THE CALLER'S, AND THEY ARE CHECKED BEFORE THE BYTES ARRIVE. A frame's length is in
// its header, so a message over `maxMessage` is refused when the header is read, not after a
// gigabyte has been buffered to find out (relay.md §10: a frame is at most 65,540 bytes).
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const acceptKey = (key) => crypto.createHash('sha1').update(key + GUID).digest('base64');
const utf8 = new TextDecoder('utf-8', { fatal: true });

// The most pieces one message may come in. A browser sends one of ours in one or two.
const PIECES = 1024;
// How long an end that said goodbye, or was told no, may stay on the line.
const LINGER = 2000;

export class Ws extends EventEmitter {
  // client: this end masks what it sends and expects nothing masked back; a server the reverse.
  //   `trial`: what the other end may send in all, of any kind, until known() says that it has shown who it is.
  constructor(socket, { client = false, maxMessage = 1 << 20, head = null, trial = Infinity } = {}) {
    super();
    this.socket = socket; this.client = client; this.maxMessage = maxMessage;
    this.buf = Buffer.alloc(0);
    this.frags = null; this.fragOp = 0; this.fragLen = 0;
    this.closeSent = false; this.closed = false; this.left = trial;
    this.closeCode = 1006; this.closeReason = '';
    socket.setNoDelay?.(true);
    socket.on('data', (d) => this._feed(d));
    socket.on('error', (e) => { this.emit('socketError', e); this._done(); });
    socket.on('close', () => this._done());
    socket.on('end', () => { if (this.client) try { socket.end(); } catch {} else this._drop(); });
    if (head && head.length) setImmediate(() => this._feed(head));
  }
  get bufferedAmount() { return this.socket.writableLength || 0; }
  get open() { return !this.closed && !this.closeSent; }
  known() { this.left = Infinity; }

  _feed(d) {
    if (this.closed) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (!this.closed) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0, rsv = b[0] & 0x70, op = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f, at = 2;
      if (rsv) return this._fail(1002, 'reserved bits set');
      if (masked === this.client) return this._fail(1002, this.client ? 'a server frame was masked' : 'a client frame was not masked');
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); at = 4; }
      else if (len === 127) {
        if (b.length < 10) return;
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(this.maxMessage)) return this._fail(1009, 'message too big');
        len = Number(big); at = 10;
      }
      const control = op >= 0x8;
      if (control && (!fin || len > 125)) return this._fail(1002, 'a control frame must be whole and short');
      if (!control && (op === 0 ? this.frags === null : this.frags !== null)) return this._fail(1002, 'fragments out of order');
      if (!control && op !== 0 && op !== 1 && op !== 2) return this._fail(1002, `unknown opcode ${op}`);
      if (op > 0xa || (control && op !== 0x8 && op !== 0x9 && op !== 0xa)) return this._fail(1002, `unknown opcode ${op}`);
      if (!control && (this.frags ? this.fragLen : 0) + len > this.maxMessage) return this._fail(1009, 'message too big');
      const need = at + (masked ? 4 : 0) + len;
      if (need > this.left) return this._fail(1008, 'more than is taken from a stranger');
      if (b.length < need) return;
      this.left -= need;
      let payload = b.subarray(at + (masked ? 4 : 0), need);
      if (masked) {
        const m = b.subarray(at, at + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3];
      }
      this.buf = b.subarray(need);
      if (control) { this.emit('control', need); this._control(op, Buffer.from(payload)); }
      else if (!fin) {
        if (op !== 0) { this.frags = []; this.fragOp = op; this.fragLen = 0; }
        if (this.frags.length >= PIECES) return this._fail(1008, 'a message in too many pieces');
        this.frags.push(Buffer.from(payload)); this.fragLen += payload.length;
      } else if (op === 0) {
        this.frags.push(Buffer.from(payload));
        const whole = Buffer.concat(this.frags), kind = this.fragOp;
        this.frags = null; this.fragLen = 0;
        this._message(kind, whole);
      } else this._message(op, Buffer.from(payload));
    }
  }
  _message(op, data) {
    if (op === 1) {
      let s;
      try { s = utf8.decode(data); } catch { return this._fail(1007, 'text that is not UTF-8'); }
      this.emit('message', s, false);
    } else this.emit('message', data, true);
  }
  _control(op, p) {
    if (op === 0x9) { this._write(0xa, p); return void this.emit('answered', p.length); }
    if (op === 0xa) return this.emit('pong', p);
    // close: answer it once, then end.
    const code = p.length >= 2 ? p.readUInt16BE(0) : 1005;
    let reason = '';
    try { reason = p.length > 2 ? utf8.decode(p.subarray(2)) : ''; } catch {}
    this.closeCode = code; this.closeReason = reason;
    if (!this.closeSent) { this.closeSent = true; this._write(0x8, p.length >= 2 ? p.subarray(0, 2) : Buffer.alloc(0)); }
    try { this.socket.end(); } catch {}
    this._done();
  }
  // `cb`, when given, runs once this frame has left for the kernel (or could not): the relay
  // counts what each stream has queued on a shared link by it, which writableLength cannot
  // tell apart.
  _write(op, payload, cb) {
    if (this.closed || this.socket.destroyed) { if (cb) queueMicrotask(() => cb(new Error('closed'))); return false; }
    const len = payload.length;
    const hl = len < 126 ? 2 : len < 65536 ? 4 : 10;
    const head = Buffer.alloc(hl + (this.client ? 4 : 0));
    head[0] = 0x80 | op;
    if (len < 126) head[1] = len;
    else if (len < 65536) { head[1] = 126; head.writeUInt16BE(len, 2); }
    else { head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
    let body = payload;
    if (this.client) {
      head[1] |= 0x80;
      const m = crypto.randomBytes(4);
      m.copy(head, hl);
      body = Buffer.from(payload);
      for (let i = 0; i < body.length; i++) body[i] ^= m[i & 3];
    }
    try { this.socket.cork(); this.socket.write(head); this.socket.write(body, cb); this.socket.uncork(); return true; }
    catch { if (cb) queueMicrotask(() => cb(new Error('closed'))); return false; }
  }
  // A string goes as text, anything else as binary.
  send(data, cb) {
    if (!this.open) { if (cb) queueMicrotask(() => cb(new Error('closed'))); return false; }
    if (typeof data === 'string') return this._write(0x1, Buffer.from(data, 'utf8'), cb);
    return this._write(0x2, Buffer.from(data.buffer ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : data), cb);
  }
  ping(p = Buffer.alloc(0)) { return this.open && this._write(0x9, p); }
  close(code = 1000, reason = '') {
    if (this.closed) return;
    if (!this.closeSent) {
      this.closeSent = true;
      const r = Buffer.from(String(reason).slice(0, 100), 'utf8').subarray(0, 123);
      const p = Buffer.alloc(2 + r.length); p.writeUInt16BE(code, 0); r.copy(p, 2);
      this.closeCode = code; this.closeReason = String(reason);
      this._write(0x8, p);
    }
    // The other side answers and hangs up; one that never does is cut off.
    const t = setTimeout(() => this.terminate(), 2000); t.unref?.();
  }
  terminate() { this._drop(); this._done(); }
  // CLOSING IS NOT LETTING GO. The system keeps a closed socket for minutes when the other end has not taken all that
  // was written to it, bytes and all, and by then it is nobody's. So a server resets it: when the time to say goodbye
  // is over, and when the other end has hung up and wants nothing any more.
  //   A reset while the socket is saying its own goodbye is refused (EINVAL), and Node then never closes it at all. So
  // it comes before that one, or a turn after it.
  _drop() {
    const s = this.socket;
    if (s.destroyed) return;
    try {
      if (this.client || !s.resetAndDestroy) return void s.destroy();
      if (s.writableEnded && !s.writableFinished && !s.writableLength) return void setImmediate(() => this._drop());
      s.resetAndDestroy();
    } catch {}
  }
  // Told why, and what it sends from here on is read and thrown away. A server gives it the time of a goodbye.
  _fail(code, why) {
    this.emit('protocolError', why); this.close(code, why); this.closed = true;
    try { if (this.client) this.socket.destroy(); else this.socket.end(); } catch {}
    this._done();
  }
  _done() {
    if (this._ended) return;
    this._ended = true; this.closed = true; this.buf = Buffer.alloc(0); this.frags = null;
    // Whoever stays on a line that is over has LINGER to go by themselves.
    if (!this.client && !this.socket.destroyed) {
      const t = setTimeout(() => this._drop(), LINGER); t.unref?.();
      this.socket.once('close', () => clearTimeout(t));
    }
    this.emit('close', this.closeCode, this.closeReason);
  }
}

// A request that is no socket of ours: one answer, and the line is over. The http server no longer looks after one that
// asked for an upgrade, so its errors and its end are ours.
export function turnAway(socket, code, text) {
  socket.on('error', () => {});
  try { socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); socket.destroySoon(); } catch {}
}

// The server half of the opening handshake. Answers 400 and returns null for anything that is
// not a version-13 WebSocket upgrade.
export function wsAccept(req, socket, head, opts = {}) {
  const key = req.headers['sec-websocket-key'];
  const ok = req.method === 'GET' && /\bwebsocket\b/i.test(req.headers.upgrade || '') &&
    /\bupgrade\b/i.test(req.headers.connection || '') && req.headers['sec-websocket-version'] === '13' &&
    typeof key === 'string' && Buffer.from(key, 'base64').length === 16;
  if (!ok) { turnAway(socket, 400, 'Bad Request'); return null; }
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
  return new Ws(socket, { client: false, head, ...opts });
}

// The client half: resolves with an open Ws, or rejects with the reason, including the status
// of a refused upgrade, so a 404 from a misconfigured proxy reads as one.
export function wsConnect(url, { headers = {}, timeout = 15000, maxMessage = 1 << 20, createConnection } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const secure = u.protocol === 'wss:';
    if (!secure && u.protocol !== 'ws:') return reject(new Error(`not a WebSocket URL: ${u.protocol}`));
    const key = crypto.randomBytes(16).toString('base64');
    const mod = secure ? https : http;
    const req = mod.request({
      hostname: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || (secure ? 443 : 80), path: u.pathname + u.search,
      method: 'GET', ...(createConnection ? { createConnection } : {}),
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key, ...headers },
    });
    const t = setTimeout(() => { req.destroy(new Error(`no answer from ${u.host} within ${Math.round(timeout / 1000)}s`)); }, timeout);
    req.on('upgrade', (res, socket, head) => {
      clearTimeout(t);
      if (res.headers['sec-websocket-accept'] !== acceptKey(key)) { socket.destroy(); return reject(new Error('the server answered the upgrade with the wrong key')); }
      resolve(new Ws(socket, { client: true, maxMessage, head }));
    });
    req.on('response', (res) => {
      clearTimeout(t);
      res.resume();
      const e = new Error(`${u.host} refused the WebSocket upgrade: HTTP ${res.statusCode}`);
      e.status = res.statusCode;
      reject(e);
    });
    req.on('error', (e) => { clearTimeout(t); reject(e); });
    req.end();
  });
}

// A queue of everything the socket says, from the moment it is made, for a protocol that reads
// one message, awaits something, and reads the next. nextMessage() alone loses what lands in
// that await: it takes its message and lets go of the socket, and _feed() delivers every
// message one TCP chunk holds in the same tick, so a second message that rode in with the first
// reaches nobody. Measured here: a machine's answer to the handshake and the record after it
// arrived together, the phone was still in its key agreement, and the record was gone.
// detach() hands back whatever is still queued. The caller attaches its own listeners and
// replays it synchronously, so nothing can land in between.
export function inbox(ws) {
  const q = [], waiters = [];
  let closed = null;
  const flush = () => { while (waiters.length && (q.length || closed)) waiters.shift()(q.length ? q.shift() : null); };
  const on = (m, bin) => { q.push({ m, bin }); flush(); };
  const off = (code, reason) => { closed = { code, reason }; flush(); };
  ws.on('message', on); ws.on('close', off);
  return {
    next(ms = 10000) {
      return new Promise((resolve) => {
        if (q.length || closed) return resolve(q.length ? q.shift() : null);
        const w = (v) => { clearTimeout(t); resolve(v); };
        const t = setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); resolve(null); }, ms);
        waiters.push(w);
      });
    },
    detach() { ws.off('message', on); ws.off('close', off); for (const w of waiters.splice(0)) w(null); return { backlog: q.splice(0), closed }; },
  };
}

// The next message, or null when the socket closes first or `ms` passes. Only where nothing
// else can arrive before the next call; anywhere else, inbox().
export function nextMessage(ws, ms = 10000) {
  return new Promise((resolve) => {
    const done = (v) => { clearTimeout(t); ws.off('message', on); ws.off('close', off); resolve(v); };
    const on = (m, bin) => done({ m, bin });
    const off = () => done(null);
    const t = setTimeout(() => done(null), ms);
    ws.on('message', on); ws.on('close', off);
  });
}
