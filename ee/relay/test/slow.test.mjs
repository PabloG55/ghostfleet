// ee/relay/test/slow.test.mjs — a phone slower than its computer, and a computer slower than its phone,
// with the real relay between them (docs/relay.md §5.5, §10).
//
// The relay keeps no more than 1 MB for a reader that does not read, and then ends its stream. That is right
// of it, and it was what ended honest sessions: three megabytes printed in a terminal, to a phone at 300
// KB/s, took the line with them, and so did a photo of 6 MB to a computer that takes them in slowly. Neither
// end was told how far behind the other was. The phone says it now (lib/relay/tunnel.mjs), and a photo goes
// up no further than the computer has said it holds (lib/relay/carry.mjs `ahead`).
//   Here because these rows need the relay that ships: the suite's dumb one keeps whatever it is given.
//   Watched red: the code as it was, for every one of them; and the phone's word taken out alone, the
// computer's hearing of it, and the page's own limit on photos.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { startRelay } from '../server.mjs';
import * as S from '../store.mjs';
import { RelayLink, linkPub } from '../../../lib/relay/machine.mjs';
import { defaultBackend } from '../../../lib/relay/backend.mjs';
import { openTunnel } from '../../../lib/relay/tunnel.mjs';
import { carrier } from '../../../lib/relay/carry.mjs';
import { wsAccept } from '../../../lib/relay/ws.mjs';
import { LIMITS } from '../../../web/relay/src/loader.js';
import '../../../test/helpers/relay-phone.mjs';         // a WebSocket for node 20

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, f, ms = 10000) => { for (const end = Date.now() + ms; ;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error(`waited too long for ${what}`); await sleep(20); } };
const b64u = (u) => Buffer.from(u).toString('base64url');
const be = await defaultBackend();
const MB = 1e6;

// A line to `port` that takes `up` bytes a second towards the relay and `down` from it. 0 is as fast as it goes.
async function line(port, { up = 0, down = 0 }) {
  const s = net.createServer((a) => {
    const b = net.connect(port, '127.0.0.1'), timers = [];
    const pass = (from, to, rate) => {
      if (!rate) return void from.pipe(to);
      from.pause();
      let have = 0, last = performance.now();
      timers.push(setInterval(() => {
        const now = performance.now();
        have = Math.min(rate / 10, have + rate * (now - last) / 1000); last = now;
        for (let d; have >= 1 && (d = from.read(Math.min(from.readableLength, Math.floor(have))));) { have -= d.length; to.write(d); }
      }, 10));
    };
    pass(a, b, up); pass(b, a, down);
    const end = () => { timers.forEach(clearInterval); a.destroy(); b.destroy(); };
    for (const x of [a, b]) { x.on('close', end); x.on('error', end); }
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return s;
}

async function world(t, computer = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-slow-')), id = b64u(crypto.randomBytes(16)), noise = await be.generateKeyPair();
  const key = crypto.generateKeyPairSync('ed25519').privateKey, w = { ran: [], made: 0, lost: [] }, close = [];
  // Its address is its line's, and the line needs to know where the relay is: so the relay is asked for a port first.
  const free = await line(1, {}), port = free.address().port; free.close();
  const relay = await startRelay({ data: dir, port: 0, url: `http://127.0.0.1:${port}/relay`, limits: { dbPoll: 50 } });
  const wire = await line(relay.port, computer); await new Promise((r) => wire.close(r)); wire.listen(port, '127.0.0.1');
  S.updateDb(dir, (d) => { d.machines[id] = { pub: linkPub(key), label: 'acme-api', created: new Date().toISOString() }; });
  const server = http.createServer((req, res) => {
    if (req.url === '/all') return void res.end(Buffer.alloc(3 * MB, 'x'));      // in one piece, as a route hands over a file it has read
    let n = 0;
    req.on('data', (d) => { n += d.length; }).on('end', () => { w.ran.push([req.url, n]); res.end('{}'); });
  });
  // `cat` of 3 MB, or a program that prints for as long as somebody reads it.
  server.on('upgrade', (req, sock, head) => {
    const ws = wsAccept(req, sock, head), end = req.url === '/cat' ? 3 * MB : Infinity;
    let left = end;
    const more = () => {
      if (left <= 0 || sock.destroyed || w.over) return;
      const n = Math.min(left, 8000); left -= n; w.made += n; ws.send(Buffer.alloc(n, 'x'));
      if (sock.writableNeedDrain) sock.once('drain', more); else setImmediate(more);
    };
    more();
  });
  const link = new RelayLink({ url: relay.url, machine: id, linkKey: key, noise, backend: be, limits: { backoffMin: 50, backoffMax: 200 },
    hooks: { server, host: () => ({ host: 'client.invalid', origin: 'https://client.invalid' }), device: (pub) => ({ id: pub, client: 'c' }), deviceLive: () => true, pairing: () => null, signed: () => true } });
  await sleep(100); link.start();
  t.after(async () => { w.over = true; for (const f of close) f(); link.stop(); server.closeAllConnections(); server.close(); wire.close(); await relay.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await until('the link', () => link.state === 'up');
  w.phone = async (speed, o = {}) => {
    const mine = await line(relay.port, speed);
    const tun = await openTunnel({ relay: `http://127.0.0.1:${mine.address().port}/relay`, machine: id, pin: b64u(noise.pub), device: await be.generateKeyPair(), be, front: () => true });
    const gone = new Promise((r) => tun.onRecord((x) => { if (!x) { w.lost.push(tun.closed.code); r({ got: 'the line ended', ms: 0 }); } }));
    const c = carrier(tun, o); let n = 0;
    close.push(() => { c.close(); tun.close(); mine.close(); });
    return { ask: (method, url, body = null) => { const from = performance.now(); return Promise.race([gone, new Promise((r) => c.request({ id: `q${++n}`, method, path: url, body }, (res, error) => r({ got: error || res.status, n: res?.body.length, ms: performance.now() - from })))]); },
      open: (url) => { const x = { got: 0, closed: null }; c.open('t', url, { open() {}, message: (bin, b) => { x.got += b.length; }, close: (code) => { x.closed = code; } }); return x; } };
  };
  return w;
}

test('a phone at 300 KB/s: 3 MB printed in a terminal arrive, a program prints on without end, an answer of 3 MB comes whole, and a message pressed meanwhile runs', async (t) => {
  const w = await world(t), at = () => w.phone({ down: 300e3, up: 300e3 }), [a, b, c] = await Promise.all([at(), at(), at()]);
  const cat = a.open('/cat'), yes = b.open('/yes'), all = c.ask('GET', '/all');
  await sleep(2000);
  const said = await Promise.all([a, b, c].map((p) => p.ask('POST', '/send', new Uint8Array(20))));
  assert.deepEqual([said.map((x) => x.got), w.ran.length], [[200, 200, 200], 3]);
  assert.ok(Math.max(...said.map((x) => x.ms)) < 3000, `answered after ${said.map((x) => Math.round(x.ms))} ms`);
  await until('all that was printed', () => cat.got === 3 * MB, 20000);
  const whole = await all;
  assert.deepEqual([whole.got, whole.n], [200, 3 * MB]);
  // Read no faster than the phone takes it, and still going.
  const was = yes.got; await sleep(1000);
  assert.ok(yes.got > was + 100e3, `${yes.got - was} bytes in the last second`);
  assert.ok(w.made - cat.got - yes.got < 1.5 * MB, `${w.made} printed for the ${cat.got + yes.got} that arrived`);
  assert.deepEqual([w.lost, cat.closed, yes.closed], [[], null, null]);
});

test('a computer that takes in less than the phone sends: a photo of 6 MB arrives, from the page as from the app, and a message pressed meanwhile runs', async (t) => {
  const w = await world(t, { down: 1200e3 }), p = await w.phone({ up: 6000e3 }, { ahead: LIMITS.ahead });
  const photo = p.ask('POST', '/api/attach', new Uint8Array(6 * MB));
  await sleep(1500);
  const said = await p.ask('POST', '/send', new Uint8Array(20));
  assert.equal(said.got, 200); assert.ok(said.ms < 3000, `answered after ${Math.round(said.ms)} ms`);
  assert.equal((await photo).got, 200);
  assert.deepEqual([w.ran, w.lost], [[['/send', 20], ['/api/attach', 6 * MB]], []]);
  assert.match(fs.readFileSync(new URL('../../../web/relay/src/loader.js', import.meta.url), 'utf8'), /const link = carrier\(tun, \{[^\n]*ahead: LIMITS\.ahead \}\)/, 'and the page asks for it');
});
