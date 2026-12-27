// test/relay/uplink.test.mjs — the machine's way up to the relay, shared by its phones (lib/relay/
// uplink.mjs, docs/relay.md §5.5): what goes next, how much at a time, and what waits.
//
// The first row is the fault as it was met, with its real numbers: a computer with 60 KB/s up, 45
// seconds for a change, and no attacker. It takes most of a minute, in a file of its own so that it
// takes it beside the others. The rest ask the queue itself, over a socket that only writes down.
//   Watched red: the code as it was (2 of 8 messages ran for each phone, and a terminal was read whole);
// and each taken out alone: turns between phones, turns at all, the order within a lane, a lane for each
// answer, a bye that waits or is not the last, the beat put in when the record is queued, the pongs not
// counted, the pace taken from the first bytes, never lowered or lowered by a quiet minute, a session's
// share and its most, a write said to be done at once, a terminal that is never stopped, what has had its
// turn kept for ever, and a limit under what goes by between two pings.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { Readable } from 'node:stream';
import * as P from '../../lib/relay/protocol.mjs';
import * as R from '../../lib/relay/records.mjs';
import { defaultBackend } from '../../lib/relay/backend.mjs';
import { RelayLink, DEFAULTS } from '../../lib/relay/machine.mjs';
import { Uplink } from '../../lib/relay/uplink.mjs';
import { openTunnel } from '../../lib/relay/tunnel.mjs';
import { carrier } from '../../lib/relay/carry.mjs';
import { wsAccept } from '../../lib/relay/ws.mjs';
import { startRouter } from '../helpers/relay-router.mjs';
import '../helpers/relay-phone.mjs';                    // a WebSocket for node 20

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(20); } return fn(); }
const b64u = (u) => Buffer.from(u).toString('base64url');
const be = await defaultBackend();

// A computer behind a line that takes `rate` bytes a second up, with its own relay. A film is 12 MB, a
// page that needs no sign-in 345 KB, and `made` is how much of a film its route has been asked for.
async function computer(t, rate) {
  const router = await startRouter(), id = b64u(crypto.randomBytes(16)), noise = await be.generateKeyPair(), phones = [], c = { ran: [], made: 0, router };
  const pipe = net.createServer((a) => {
    const b = net.connect(router.port, '127.0.0.1');
    b.pipe(a); a.pause();
    let have = 0;
    const drip = setInterval(() => {
      have = Math.min(rate / 5, have + rate / 50);
      for (let d; have >= 1 && (d = a.read(Math.min(a.readableLength, Math.floor(have))));) { have -= d.length; b.write(d); }
    }, 20);
    const end = () => { clearInterval(drip); a.destroy(); b.destroy(); };
    for (const s of [a, b]) { s.on('close', end); s.on('error', end); }
  });
  await new Promise((r) => pipe.listen(0, '127.0.0.1', r));
  const server = http.createServer((req, res) => {
    if (req.url === '/film') return void Readable.from((function* () { while (c.made < 12e6) { c.made += 65536; yield Buffer.alloc(65536); } })(), { objectMode: false }).pipe(res);
    if (req.url === '/page') return void res.end(Buffer.alloc(345000));
    req.resume().on('end', () => { c.ran.push(req.headers['x-n']); res.end('{}'); });
  });
  // A terminal running something that never stops writing, for as long as somebody reads it.
  server.on('upgrade', (req, sock, head) => {
    const ws = wsAccept(req, sock, head), more = () => { while (!sock.destroyed && c.made < 8e6) { c.made += 16384; ws.send(Buffer.alloc(16384)); if (sock.writableNeedDrain) return void sock.once('drain', more); } };
    more();
  });
  const link = new RelayLink({ url: router.url.replace(`:${router.port}/`, `:${pipe.address().port}/`), machine: id, linkKey: crypto.generateKeyPairSync('ed25519').privateKey, noise, backend: be,
    hooks: { server, host: () => ({ host: 'client.invalid', origin: 'https://client.invalid' }), device: (pub) => ({ id: pub, client: 'c' }), deviceLive: () => true, pairing: () => null, signed: (tun) => !!tun.token,
      async auth(tun, h) { tun.token = h.token || null; return { reply: { t: h.token ? 'auth_ok' : 'need_passkey' } }; } } });
  link.start();
  await until(() => link.state === 'up');
  c.link = link;
  c.phone = async (token) => {
    const tun = await openTunnel({ relay: router.url, machine: id, pin: b64u(noise.pub), device: await be.generateKeyPair(), be, front: () => true });
    await tun.send({ t: 'auth', token });
    await tun.next((h) => h.t === (token ? 'auth_ok' : 'need_passkey'));
    const p = carrier(tun);
    let n = 0;
    phones.push({ end: () => { p.close(); tun.close(); } });
    return { ask: (path, name) => new Promise((r) => p.request({ id: `q${++n}`, method: name ? 'POST' : 'GET', path, headers: { 'x-n': name || '' } }, (res, error) => r(error || res.status))), open: (on) => p.open('t', '/term', on) };
  };
  t.after(async () => { for (const p of phones) p.end(); link.stop(); server.closeAllConnections(); server.close(); pipe.close(); await router.close(); });
  return c;
}

test('60 KB/s up, and a film of 12 MB, or a locked phone that loads all it can: every message runs', async (t) => {
  const [film, beside] = await Promise.all([computer(t, 60000), computer(t, 60000)]);
  const mine = await film.phone('good'), hers = await beside.phone('good'), locked = await beside.phone(null);
  mine.ask('/film');
  let on = true;
  for (let i = 0; i < 12; i++) (async () => { while (on) await locked.ask('/page'); })();
  const out = [], from = performance.now(), slow = [];
  for (const at of [4, 14, 24, 34, 42, 45, 48, 51]) {
    await sleep(at * 1000 - (performance.now() - from));
    for (const p of [mine, hers]) { const then = performance.now(); out.push(p.ask('/send', String(at)).then((r) => { slow.push(performance.now() - then); return r; })); }
  }
  const told = await Promise.race([Promise.all(out), sleep(8000)]);
  on = false;
  assert.deepEqual([told, film.ran.length, beside.ran.length], [Array(16).fill(200), 8, 8]);
  assert.ok(Math.max(...slow) < 6000, `the slowest was answered in ${Math.round(Math.max(...slow))} ms`);
  assert.ok(film.made < 6e6, `${film.made} bytes of the film were read for the 3 MB that crossed`);
});

test('a terminal that writes faster than the line takes it is read no faster, and goes on', async (t) => {
  const c = await computer(t, 400000), p = await c.phone('good');
  let got = 0;
  p.open({ open() {}, message: (bin, b) => { got += b.length; }, close() {} });
  await until(() => got > 200000);
  assert.ok(c.made - got < 1e6, `${c.made} bytes written for the ${got} that crossed`);
  assert.equal(await p.ask('/send', 'typed'), 200);
  const at = got;
  await until(() => got > at + 200000);
  assert.ok(got > at + 200000 && c.made < 3e6, `${got} bytes crossed, ${c.made} written`);
});

// ── the queue alone ─────────────────────────────────────────────────────────
// `up` over a socket that writes down what it is given, in place of the relay; `pong()` is the relay
// saying it has everything.
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
function queue(limits = {}) {
  const got = [], pings = [], flooded = [];
  const ws = { open: true, send(u) { const f = P.parseFrame(new Uint8Array(u)); got.push({ s: f.stream, n: f.payload.length, ...R.decodeRecord(f.payload).header }); return true; }, ping(p) { pings.push(p); return true; } };
  let beat = 0;
  const up = new Uplink({ limits: { ...DEFAULTS, ...limits }, beat: (h) => (h.t === 'pong' ? { ...h, beat: ++beat } : h), failed: (s, e) => { throw e; }, flood: (s) => { flooded.push(s.id); s.state = 'closed'; up.drop(s); } });
  up.open(ws);
  let sid = 0;
  const session = (phone) => ({ id: ++sid, phone, state: 'open', waiting: 0, ending: false, session: { seal: async (x) => x } });
  const pong = async () => { if (pings.length) up.pong(pings.splice(0).at(-1)); await settle(); };
  const all = async () => { for (let n = -1; n !== got.length;) { n = got.length; await pong(); } };
  const upTo = async (n) => { for (let i = 0; i < 3000 && got.length < n; i++) await pong(); assert.ok(got.length >= n, `${got.length} of ${n} records went`); };
  return { up, got, session, pong, all, upTo, flooded, pings };
}
const piece = new Uint8Array(R.BODY_CHUNK);
const film = (q, s, id, n) => { q.up.add(s, { t: 'res', id, status: 200, headers: {} }); for (let i = 0; i < n; i++) q.up.add(s, { t: 'data', id, i }, piece); };
const bytes = (got, f) => got.filter(f).reduce((a, x) => a + x.n, 0);

test('what is let go is what the relay has not said it has, and a short answer goes before the next piece of a long one', async () => {
  const q = queue(), a = q.session('a');
  film(q, a, 'film', 40);
  await settle();
  const first = q.got.length;
  assert.ok(first <= 4, `${first} records went before a word from the relay`);
  q.up.add(a, { t: 'res', id: 'send', status: 200, headers: {}, end: true });
  q.up.add(a, { t: 'pong', n: 0 });
  await settle();
  assert.equal(q.got.length, first, 'and no more until it answers');
  await q.pong();
  assert.deepEqual(q.got.slice(first, first + 2).map((h) => h.id ?? h.t).sort(), ['pong', 'send']);
  assert.equal(q.got.find((h) => h.t === 'pong').beat, 1);
  await q.all();
  assert.deepEqual(q.got.filter((h) => h.t === 'data').map((h) => h.i), [...Array(40).keys()], 'the long one is whole, and in its order');
});

test('the beat is of when a record leaves, not of when it began to wait', async () => {
  let clock = 1;
  const q = queue(), a = q.session('a');
  q.up.beat = (h) => (h.t === 'pong' ? { ...h, beat: clock } : h);
  film(q, a, 'film', 4);
  await settle();
  q.up.add(a, { t: 'pong', n: 0 });
  clock = 2;
  await q.pong();
  assert.equal(q.got.find((h) => h.t === 'pong').beat, 2);
});

test('phones take turns by bytes, whatever each asks for and on however many sessions', async () => {
  const q = queue(), a = q.session('a'), b = [q.session('b'), q.session('b'), q.session('b')];
  for (const s of b) for (const id of ['1', '2', '3']) film(q, s, id, 30);
  await settle();
  film(q, a, 'film', 60);
  const from = q.got.length;
  await q.upTo(from + 60);
  const now = q.got.slice(from), mine = bytes(now, (h) => h.s === a.id), theirs = bytes(now, (h) => h.s !== a.id);
  assert.ok(Math.abs(mine - theirs) < 3 * R.BODY_CHUNK, `${mine} bytes to one, ${theirs} to the other`);
  for (const s of b) assert.ok(bytes(now, (h) => h.s === s.id) > theirs / 6, 'and the sessions of one take turns too');
  // A flood of short answers has its share as well, and not the front of the line.
  const c = q.session('c'), at = q.got.length;
  for (let i = 0; i < 2000; i++) q.up.add(c, { t: 'pong', n: i });
  await q.upTo(at + 600);
  assert.ok(bytes(q.got.slice(at), (h) => h.s === a.id) > bytes(q.got.slice(at), (h) => h.s === c.id) / 2);
});

test('what belongs to one request or one terminal keeps its order, among other things that are said', async () => {
  const q = queue(), a = q.session('a');
  film(q, a, 'film', 20);
  const want = [];
  const say = (h, body) => { want.push(h.i); q.up.add(a, { ...h, id: 'term' }, body); };
  say({ t: 'wsopen', i: 0 });
  for (let i = 1; i < 30; i++) say({ t: 'wsmsg', bin: true, i }, new Uint8Array(i % 3 ? 10 : 20000));
  say({ t: 'wsclose', i: 30 });
  q.up.add(a, { t: 'rechecked', id: 'c1', ran: true }); film(q, a, 'c1', 3);
  // One message longer than a record goes as several.
  q.up.add(a, { t: 'wsmsg', id: 'long' }, new Uint8Array(R.BODY_CHUNK * 2 + 5)); q.up.add(a, { t: 'wsclose', id: 'long' });
  await q.all();
  assert.deepEqual(q.got.filter((h) => h.id === 'term').map((h) => h.i), want);
  assert.deepEqual(q.got.filter((h) => h.id === 'c1').map((h) => h.t), ['rechecked', 'res', 'data', 'data', 'data']);
  assert.deepEqual(q.got.filter((h) => h.id === 'long').map((h) => [h.t, h.end]), [['wsmsg', false], ['data', false], ['data', true], ['wsclose', undefined]]);
});

test('a bye goes next, and nothing of its session goes after it', async () => {
  const q = queue(), a = q.session('a'), b = q.session('b');
  film(q, b, 'film', 20);
  film(q, a, 'film', 20);
  await settle();
  const lost = q.up.add(a, { t: 'pong', n: 1 }), at = q.got.length, gone = q.up.last(a, { t: 'bye', reason: 'revoked' });
  assert.equal(await q.up.add(a, { t: 'pong', n: 2 }), false);
  await q.pong();
  assert.deepEqual([await gone, await lost], [true, false]);
  assert.equal(q.got[at].t, 'bye');
  await q.all();
  assert.equal(q.got.filter((h) => h.s === a.id).at(-1).t, 'bye');
  assert.equal(q.got.filter((h) => h.s === b.id && h.t === 'data').length, 20, 'the other session has all of its own');
});

test('a phone that asks under new ids without end leaves nothing behind for each', async () => {
  const q = queue({ linkHighWater: 64 * 1024 }), a = q.session('a');
  let n = 0, most = 0;
  // A line's worth of short answers at a time, and always some that wait: it is never empty.
  for (let i = 0; i < 40; i++) {
    for (let k = 0; k < 120; k++) q.up.add(a, { t: 'res', id: `q${n++}`, status: 401, headers: { x: 'x'.repeat(500) }, end: true });
    await q.pong();
    assert.ok(a.waiting > 0);
    most = Math.max(most, q.up.phones.all.get('a').lanes.all.size - a.waiting / 512);
  }
  assert.ok(n > 4000 && most <= 256, `${n} questions, and ${most} kept with nothing waiting`);
  await q.all();
  assert.equal(q.got.length, n, 'and each has its answer');
});

test('no limit is so low that the line stands still for good', async () => {
  const q = queue({ linkLow: 1, linkHighWater: 1 }), a = q.session('a');
  film(q, a, 'film', 20);
  await settle();
  await q.all();
  assert.equal(q.got.filter((h) => h.t === 'data').length, 20);
});

test('a line\'s pace is what it does for a while: not its first bytes, and less when it does less', async () => {
  const q = queue({ sessionMost: Infinity }), a = q.session('a');
  let t = 0;
  const real = performance.now;
  performance.now = () => t;
  try {
    film(q, a, 'film', 2000);
    await settle();
    // The first 64 KB arrive at once, as a home router lets them.
    t += 1; await q.pong();
    assert.equal(q.up.most, DEFAULTS.linkLow);
    const run = async (kbs, secs) => { for (const end = t + secs * 1000; t < end;) { t += Math.max(1, q.up.flying / kbs); await q.pong(); } };
    await run(2000, 3);
    assert.ok(q.up.most > 700e3 && q.up.most < 1300e3, `half a second of 2 MB/s: ${q.up.most}`);
    await run(300, 6);
    assert.ok(q.up.most > 100e3 && q.up.most < 200e3, `half a second of 300 KB/s: ${q.up.most}`);
    q.up.drop(a);
    t += q.up.flying / 300; await q.pong();
    const most = q.up.most;
    for (let i = 0; i < 60; i++) { q.up.add(a, { t: 'data', id: 'x' }, new Uint8Array(9000)); t += 1000; await q.pong(); }
    assert.equal(q.up.most, most, 'a minute of little to say does not make it slower');
  } finally { performance.now = real; }
});

test('a long answer waits at its route, and a session that leaves too much waiting is closed', async () => {
  const q = queue({ sessionMost: 1 << 20 }), a = q.session('a');
  let went = 0;
  const feed = (id) => { while (!q.up.full(a, id) && went < 400) { went++; q.up.add(a, { t: 'data', id }, piece); } if (went < 400) q.up.room(a, id, () => feed(id)); };
  for (let i = 0; i < 16; i++) feed(`r${i}`);
  await settle();
  assert.ok(a.waiting <= DEFAULTS.sessionShare + 16 * (piece.length + 512), `${a.waiting} bytes wait`);
  await q.all();
  assert.deepEqual([went, bytes(q.got, () => true) >= 400 * piece.length, q.flooded], [400, true, []], 'and all of it goes in the end');
  for (let i = 0; i < 4000; i++) q.up.add(a, { t: 'pong', n: i });
  assert.deepEqual([q.flooded, a.waiting], [[a.id], 0]);
});
