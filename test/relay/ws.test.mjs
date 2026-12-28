// test/relay/ws.test.mjs — the WebSocket under the relay (lib/relay/ws.mjs), frame by frame.
//
// The relay, the machine's link and the test phone all speak through this one implementation,
// so its refusals are the relay's: a frame too big is refused at its header, before its body is
// buffered; a client that does not mask, a server that does, a control frame in pieces and text
// that is not UTF-8 each close the socket. And its delivery is the link's: two messages that
// arrive in one TCP chunk are emitted in one synchronous pass, which is what an inbox exists for.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { wsAccept, wsConnect, turnAway, inbox, nextMessage } from '../../lib/relay/ws.mjs';

// A hand-built frame, as a misbehaving peer would send it.
function frame(op, payload, { fin = true, mask = true, len = null, rsv = 0 } = {}) {
  const p = Buffer.from(payload);
  const n = len ?? p.length;
  const hl = n < 126 ? 2 : n < 65536 ? 4 : 10;
  const h = Buffer.alloc(hl + (mask ? 4 : 0));
  h[0] = (fin ? 0x80 : 0) | rsv | op;
  if (n < 126) h[1] = n; else if (n < 65536) { h[1] = 126; h.writeUInt16BE(n, 2); } else { h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
  if (!mask) return Buffer.concat([h, p]);
  h[1] |= 0x80;
  const m = crypto.randomBytes(4); m.copy(h, hl);
  const b = Buffer.from(p); for (let i = 0; i < b.length; i++) b[i] ^= m[i & 3];
  return Buffer.concat([h, b]);
}

// A server whose accepted sockets the test can watch, and a raw TCP client that has done the
// upgrade by hand: the raw side is the misbehaving peer.
async function server(opts = {}) {
  const got = [];
  const srv = http.createServer((q, s) => { s.writeHead(404); s.end(); });
  srv.on('upgrade', (req, sock, head) => { const ws = wsAccept(req, sock, head, opts); if (ws) got.push(ws); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, got, port: srv.address().port, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }) };
}
async function rawClient(port) {
  const s = net.connect(port, '127.0.0.1');
  await new Promise((r) => s.once('connect', r));
  s.write(`GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\n\r\n`);
  await new Promise((r) => { let b = ''; const on = (d) => { b += d; if (b.includes('\r\n\r\n')) { s.off('data', on); r(); } }; s.on('data', on); });
  return s;
}
const closedWith = (ws) => new Promise((r) => ws.once('close', (code, reason) => r({ code, reason })));
const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); } };

test('two messages in one TCP chunk: an inbox keeps both, a one-shot reader loses the second', async () => {
  const S = await server();
  const c = await rawClient(S.port);
  await until(() => S.got.length === 1);
  const ws = S.got[0];
  // The one-shot way: wait for a message, then (after an await) ask for the next.
  const first = nextMessage(ws, 500);
  c.write(Buffer.concat([frame(1, 'one'), frame(1, 'two')]));
  assert.equal((await first).m, 'one');
  assert.equal(await nextMessage(ws, 300), null, 'the second was emitted while nobody was listening');
  // The inbox way, from the moment the socket exists.
  const box = inbox(ws);
  c.write(Buffer.concat([frame(1, 'three'), frame(1, 'four')]));
  assert.equal((await box.next(1000)).m, 'three');
  assert.equal((await box.next(1000)).m, 'four');
  // detach() hands over what is still queued, in order, and stops queueing.
  c.write(Buffer.concat([frame(1, 'five'), frame(2, Buffer.from([1, 2]))]));
  await new Promise((r) => setTimeout(r, 100));
  const { backlog } = box.detach();
  assert.deepEqual(backlog.map((x) => x.bin ? [...x.m] : x.m), ['five', [1, 2]]);
  c.destroy(); await S.close();
});

test('fragments are joined, and a frame split across chunks waits for its bytes', async () => {
  const S = await server();
  const c = await rawClient(S.port);
  await until(() => S.got.length === 1);
  const box = inbox(S.got[0]);
  c.write(frame(1, 'hel', { fin: false }));
  c.write(frame(9, 'ping'));                          // a control frame between fragments is allowed
  c.write(frame(0, 'lo', { fin: true }));
  assert.equal((await box.next(1000)).m, 'hello');
  const f = frame(2, Buffer.alloc(300, 7));
  c.write(f.subarray(0, 3)); await new Promise((r) => setTimeout(r, 30));
  c.write(f.subarray(3, 200)); await new Promise((r) => setTimeout(r, 30));
  c.write(f.subarray(200));
  const m = await box.next(1000);
  assert.equal(m.bin, true);
  assert.equal(m.m.length, 300);
  c.destroy(); await S.close();
});

test('a frame bigger than the limit is refused at its header, before its body arrives', async () => {
  const S = await server({ maxMessage: 1000 });
  const c = await rawClient(S.port);
  await until(() => S.got.length === 1);
  const ws = S.got[0];
  const closed = closedWith(ws);
  let proto = '';
  ws.on('protocolError', (w) => { proto = w; });
  // Only the header of a 10 MB frame: no body ever follows, so a refusal now is a refusal at the header.
  c.write(frame(2, Buffer.alloc(0), { len: 10 * 1024 * 1024 }).subarray(0, 14));
  await closed;
  assert.equal(proto, 'message too big');
  // ...and a message just under it is fine on a fresh socket.
  const c2 = await rawClient(S.port);
  await until(() => S.got.length === 2);
  const box = inbox(S.got[1]);
  c2.write(frame(2, Buffer.alloc(1000)));
  assert.equal((await box.next(1000)).m.length, 1000);
  // Fragments count too: two of 600 are one message of 1,200.
  const c3 = await rawClient(S.port);
  await until(() => S.got.length === 3);
  const ws3 = S.got[2]; const closed3 = closedWith(ws3); let p3 = '';
  ws3.on('protocolError', (w) => { p3 = w; });
  c3.write(frame(2, Buffer.alloc(600), { fin: false })); c3.write(frame(0, Buffer.alloc(600)));
  await closed3;
  assert.equal(p3, 'message too big');
  c.destroy(); c2.destroy(); c3.destroy(); await S.close();
});

test('a server refuses an unmasked client frame; a client refuses a masked server frame', async () => {
  const S = await server();
  const c = await rawClient(S.port);
  await until(() => S.got.length === 1);
  let p = ''; S.got[0].on('protocolError', (w) => { p = w; });
  const closed = closedWith(S.got[0]);
  c.write(frame(1, 'x', { mask: false }));
  await closed;
  assert.equal(p, 'a client frame was not masked');
  // The other side: a raw server that masks what it sends.
  const raw = net.createServer((sock) => {
    sock.once('data', (d) => {
      const key = /Sec-WebSocket-Key: (\S+)/i.exec(String(d))[1];
      const acc = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`);
      sock.write(frame(1, 'x', { mask: true }));
    });
  });
  await new Promise((r) => raw.listen(0, '127.0.0.1', r));
  const ws = await wsConnect(`ws://127.0.0.1:${raw.address().port}/`);
  let q = ''; ws.on('protocolError', (w) => { q = w; });
  await closedWith(ws);
  assert.equal(q, 'a server frame was masked');
  c.destroy(); await S.close(); raw.close();
});

test('a message may come in a thousand pieces, and not in any number of them', async () => {
  const S = await server(), c = await rawClient(S.port);
  await until(() => S.got.length === 1);
  const ws = S.got[0], got = []; ws.on('message', (m) => got.push(m)); let why = ''; ws.on('protocolError', (w) => { why = w; });
  const pieces = (n, end) => Buffer.concat([frame(1, 'a', { fin: false }), ...Array.from({ length: n - 2 }, () => frame(0, 'b', { fin: false })), ...(end ? [frame(0, 'c')] : [])]);
  c.write(pieces(1000, true));
  await until(() => got.length === 1);
  assert.equal(got[0].length, 1000);
  const closed = closedWith(ws); c.on('error', () => {});
  c.write(pieces(1100, false));
  assert.equal((await closed).code, 1008); assert.equal(why, 'a message in too many pieces');
  c.destroy(); await S.close();
});

test('a request that is turned away gets its answer, and what goes wrong on that line after it is nobody\'s fault', async () => {
  let broken = false;
  const srv = http.createServer().on('upgrade', (req, sock) => { turnAway(sock, 404, 'Not Found'); if (broken) sock.destroy(new Error('the other end is gone')); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  await assert.rejects(wsConnect(`ws://127.0.0.1:${srv.address().port}/`), /404/);
  broken = true;
  await assert.rejects(wsConnect(`ws://127.0.0.1:${srv.address().port}/`));
  await new Promise((r) => srv.close(r));                 // both lines are gone, or this never ends
});

test('a line that is dropped in the moment it says its own goodbye is gone all the same', async () => {
  const S = await server(), c = await rawClient(S.port); c.on('error', () => {});
  await until(() => S.got.length === 1);
  const ws = S.got[0], wrong = []; let gone = false;
  ws.on('socketError', (e) => wrong.push(e.code)); ws.socket.on('close', () => { gone = true; });
  ws.on('close', () => ws.terminate());                  // its goodbye was handed over just now, and is not out yet
  c.write(frame(8, Buffer.from([3, 232])));
  await until(() => gone, 1500);                         // sooner than the two seconds of one that stays
  assert.deepEqual(wrong, []);
  c.destroy(); await S.close();
});

test('a server that is told how much to take from a stranger takes that much of anything, until it knows who it is', async () => {
  const S = await server({ trial: 1000 });
  for (const known of [false, true]) {
    const n = S.got.length, c = await rawClient(S.port); c.on('error', () => {}); c.resume();
    await until(() => S.got.length === n + 1);
    const ws = S.got[n]; let read = 0; ws.on('control', (k) => { read += k; });
    if (known) ws.known();
    for (let i = 0; i < 40; i++) c.write(frame(9, 'x'.repeat(44)));           // 50 bytes each
    if (known) { await until(() => read === 2000); assert.equal(ws.open, true); }
    else { await until(() => ws.closed); assert.equal(read, 1000); assert.equal(ws.closeCode, 1008); }
    c.destroy();
  }
  await S.close();
});

test('text that is not UTF-8, a fragmented control frame and reserved bits each close the socket', async () => {
  const S = await server();
  const cases = [
    [frame(1, Buffer.from([0xc3, 0x28])), 'text that is not UTF-8'],
    [frame(9, 'p', { fin: false }), 'a control frame must be whole and short'],
    [frame(1, 'x', { rsv: 0x40 }), 'reserved bits set'],
    [frame(0, 'x'), 'fragments out of order'],
    [frame(3, 'x'), 'unknown opcode 3'],
  ];
  for (const [bytes, why] of cases) {
    const n = S.got.length;
    const c = await rawClient(S.port);
    await until(() => S.got.length === n + 1);
    const ws = S.got[n]; let p = ''; ws.on('protocolError', (w) => { p = w; });
    const closed = closedWith(ws);
    c.write(bytes);
    await closed;
    assert.equal(p, why);
    c.destroy();
  }
  await S.close();
});

test('a ping is answered with a pong carrying its bytes; a close is echoed with its code', async () => {
  const S = await server();
  const c = await rawClient(S.port);
  await until(() => S.got.length === 1);
  const seen = [];
  c.on('data', (d) => seen.push(d));
  c.write(frame(9, 'abc'));
  await until(() => Buffer.concat(seen).length >= 5);
  const b = Buffer.concat(seen);
  assert.equal(b[0], 0x8a, 'a final pong');
  assert.equal(b[1], 3, 'unmasked, from the server');
  assert.equal(b.subarray(2, 5).toString(), 'abc');
  const closed = closedWith(S.got[0]);
  const cp = Buffer.alloc(2); cp.writeUInt16BE(4006, 0);
  c.write(frame(8, Buffer.concat([cp, Buffer.from('replaced')])));
  const r = await closed;
  assert.equal(r.code, 4006);
  assert.equal(r.reason, 'replaced');
  c.destroy(); await S.close();
});

test('the node client and server agree: masking, a 70 KB message, text and binary', async () => {
  const S = await server({ maxMessage: 1 << 20 });
  const ws = await wsConnect(`ws://127.0.0.1:${S.port}/`, { maxMessage: 1 << 20 });
  await until(() => S.got.length === 1);
  const box = inbox(S.got[0]);
  const big = crypto.randomBytes(70 * 1024);
  ws.send('héllo'); ws.send(big);
  assert.equal((await box.next(1000)).m, 'héllo');
  assert.ok((await box.next(1000)).m.equals(big));
  ws.close(1000); await S.close();
});
