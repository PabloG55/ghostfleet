// test/relay/link.test.mjs — lib/relay/machine.mjs against a hostile relay, with a node phone.
//
// The machine's link, its Noise responder and its tunnel, driven end to end through the dumb test
// router (test/helpers/relay-router.mjs) with the router turned against them: it flips bytes,
// replays, reorders, and routes the phone to a machine that does not hold the pinned key. The
// hooks here are stubs and the server behind the tunnel is an echo that counts what it ran, so a
// failure is the transport's own; fleet-serve's half is fleet-serve.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import * as N from '../../lib/relay/noise.mjs';
import { defaultBackend } from '../../lib/relay/backend.mjs';
import * as P from '../../lib/relay/protocol.mjs';
import * as R from '../../lib/relay/records.mjs';
import { RelayLink } from '../../lib/relay/machine.mjs';
import { openTunnel } from '../../lib/relay/tunnel.mjs';
import { carrier } from '../../lib/relay/carry.mjs';
import { wsConnect, wsAccept, inbox } from '../../lib/relay/ws.mjs';
import { startRouter } from '../helpers/relay-router.mjs';
import { TestPhone, PhoneTunnel } from '../helpers/relay-phone.mjs';

const b64u = (u) => Buffer.from(u).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(20); } return fn(); }

const be = await defaultBackend();
const router = await startRouter();
test.after(() => router.close());
// A test that fails mid-way must not leave the router hostile for the next one.
test.afterEach(() => { router.tap = null; router.route = null; });

// One machine: a noise key, a link, a device table, a pairing window and an echo server.
async function machine({ id = crypto.randomBytes(16).toString('base64url'), limits = {} } = {}) {
  const m = { id, devices: new Map(), ran: [], typed: [], window: null, log: [], signed: () => true };
  m.noise = await be.generateKeyPair();
  m.server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      m.ran.push({ method: req.method, url: req.url, ls: req.socket.relayLs, headers: req.headers, body: Buffer.concat(parts).toString() });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/forged') { res.setHeader('x-relay-not-run', '1'); res.setHeader('X-Relay-Replayed', '1'); }
      const big = /big=(\d+)/.exec(req.url);
      if (big) { res.end(Buffer.alloc(Number(big[1]), 0x61)); return; }
      res.end(JSON.stringify({ n: m.ran.length, ls: req.socket.relayLs, host: req.headers.host, origin: req.headers.origin, auth: req.headers.authorization || null, body: Buffer.concat(parts).toString() }));
    });
  });
  m.server.on('upgrade', (req, sock, head) => { const ws = wsAccept(req, sock, head); ws?.on('message', (x) => m.typed.push(String(x))); });
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  // Started again, it is the same computer with nothing in its memory.
  m.begin = async () => {
  m.link?.stop();
  await until(() => !router.machines.has(id));
  m.link = new RelayLink({ url: router.url, machine: id, linkKey: privateKey, noise: m.noise, backend: be, log: (l) => m.log.push(l),
    limits: { backoffMin: 50, backoffMax: 200, ...limits },
    hooks: {
      device: (pub) => m.devices.get(pub) || null,
      signed: (tun) => m.signed(tun),
      deviceLive: (did) => [...m.devices.values()].some((d) => d.id === did),
      pairing: () => (m.window && m.window.exp > Date.now() ? m.window : null),
      pair: async (tun, h) => {
        if (!m.window || m.window.exp <= Date.now()) return { reply: { t: 'bye', reason: 'pair_closed' }, close: true };
        m.window = null;
        const d = { id: `d${m.devices.size + 1}`, client: `relay-d${m.devices.size + 1}`, name: h.name };
        m.devices.set(tun.pub, d);
        return { device: d, reply: { t: 'paired', device: d.id, challenge: 'c', rp_id: 'client.invalid' } };
      },
      register: async () => ({ reply: { t: 'auth_ok', token: 'tok', expires_at: 0 } }),
      auth: async (tun, h) => { if (h.token === 'good') { tun.token = 'good'; return { reply: { t: 'auth_ok' } }; } return { reply: { t: 'need_passkey', challenge: 'x' } }; },
      assert: async () => ({ reply: { t: 'auth_fail', text: 'no' } }),
      server: m.server,
      host: () => ({ host: 'client.invalid', origin: 'https://client.invalid' }),
    } });
  m.link.start();
  await until(() => router.machines.has(id));
  };
  await m.begin();
  return m;
}
async function phoneFor(m) {
  const ph = await TestPhone.create({ backend: be });
  m.devices.set(b64u(ph.device.pub), { id: `d${m.devices.size + 1}`, client: `relay-d${m.devices.size + 1}` });
  return ph;
}
const pin = (m) => b64u(m.noise.pub);
const connect = (ph, m, extra = {}) => ph.connect({ relayUrl: router.url, machine: m.id, pin: pin(m), ...extra });

test('an honest relay carries a request into the listener, stamped with the tunnel\'s identity', async () => {
  const m = await machine(), ph = await phoneFor(m);
  const t = await connect(ph, m);
  const r = await t.request('POST', '/api/x', { body: { a: 1 }, headers: { host: 'localhost:8787', origin: 'http://localhost:8787', 'x-forwarded-for': '127.0.0.1' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ls.relay, true);
  assert.equal(r.json.ls.localhost, false);
  assert.equal(r.json.ls.device, m.devices.get(b64u(ph.device.pub)).id);
  // The phone named Host and Origin; the machine set its own.
  assert.equal(r.json.host, 'client.invalid');
  assert.equal(r.json.origin, 'https://client.invalid');
  assert.equal(r.json.body, '{"a":1}');
  t.close();
  m.link.stop();
});

test('a body larger than one record crosses in chunks, both ways', async () => {
  const m = await machine(), ph = await phoneFor(m);
  const t = await connect(ph, m);
  const big = 'b'.repeat(200 * 1024);
  const r = await t.request('POST', '/echo', { body: big, headers: { 'content-type': 'text/plain' } });
  assert.equal(r.json.body.length, big.length);
  // Handed over by its route in one piece, and more than a session may have waiting (sessionMost).
  assert.equal((await t.request('GET', '/a?big=6000000')).buf.length, 6000000);
  const d = await t.request('GET', '/x?big=300000');
  assert.equal(d.buf.length, 300000);
  t.close(); m.link.stop();
});

test('every Noise message the relay sees is a multiple of 256 plus the 16-byte tag', async () => {
  const m = await machine(), ph = await phoneFor(m);
  const before = router.frames.length;
  const t = await connect(ph, m);
  await t.request('GET', '/a');
  await t.request('POST', '/b', { body: { prompt: 'a much longer prompt '.repeat(20) } });
  const lens = router.frames.slice(before).filter((f) => f.dir === 'up' || f.dir === 'down').map((f) => f.len);
  assert.equal(lens[0], 96); assert.equal(lens[1], 48);
  for (const l of lens.slice(2)) assert.equal((l - 16) % 256, 0, `a ${l}-byte message`);
  t.close(); m.link.stop();
});

test('a relay that flips one byte of a DATA frame closes the session, in either direction', async () => {
  for (const dir of ['up', 'down']) {
    const m = await machine(), ph = await phoneFor(m);
    const t = await connect(ph, m);
    assert.equal((await t.request('GET', '/before')).status, 200);
    const ran = m.ran.length;
    router.tap = (d, s, p) => { if (d === dir) { p[p.length - 20] ^= 0x01; } return p; };
    await assert.rejects(t.request('GET', '/after', { ms: 3000 }), { code: 'closed' });
    router.tap = null;
    // Up: the changed request never ran. Down: it ran, and the phone refused the changed answer.
    assert.equal(m.ran.length, dir === 'up' ? ran : ran + 1, dir === 'up' ? 'the changed request did not run' : 'the request ran once');
    if (dir === 'up') assert.ok(await until(() => router.frames.some((f) => f.dir === 'close-down')), 'the machine closed the stream');
    m.link.stop();
  }
});

test('a replayed or reordered session message closes the session, and the replay runs nothing', async () => {
  for (const mangle of ['replay', 'reorder']) {
    const m = await machine(), ph = await phoneFor(m);
    const t = await connect(ph, m);
    let held = null;
    router.tap = (d, s, p, i) => {
      if (d !== 'up') return p;
      // i counts this stream's messages in this direction: 0 is the handshake, 1 the first record.
      if (mangle === 'replay' && i === 1) return [p, Uint8Array.from(p)];      // the first record, twice
      if (mangle === 'reorder' && i === 1) { held = p; return null; }        // hold the first record...
      if (mangle === 'reorder' && i === 2) return [p, held];                 // ...and send it after the second
      return p;
    };
    const a = t.request('GET', '/one', { ms: 3000 }).catch((e) => e);
    const b = mangle === 'reorder' ? t.request('GET', '/two', { ms: 3000 }).catch((e) => e) : null;
    await a; await b;
    router.tap = null;
    if (mangle === 'replay') assert.equal(m.ran.filter((x) => x.url === '/one').length, 1, 'the replayed request ran once');
    else assert.equal(m.ran.filter((x) => x.url === '/one' || x.url === '/two').length, 0, 'neither request ran');
    await assert.rejects(t.request('GET', '/later', { ms: 2000 }), { code: 'closed' });
    m.link.stop();
  }
});

test('a replayed first message gives no session: a recording of a whole session, sent again, runs nothing', async () => {
  const m = await machine(), ph = await phoneFor(m);
  const start = router.frames.length;
  const t = await connect(ph, m);
  await t.request('POST', '/api/verb', { body: { tool: 'fleet_send', args: { text: 'once' } } });
  const recorded = router.frames.slice(start).filter((f) => f.dir === 'up').map((f) => f.bytes);
  t.close();
  const ran = m.ran.length;
  // The replayer is the relay: it has every byte the phone sent, and nothing else.
  const { wsConnect, nextMessage } = await import('../../lib/relay/ws.mjs');
  const ws = await wsConnect(P.endpoint(router.url, 'phone'));
  ws.send(JSON.stringify({ v: 1, machine: m.id }));
  await nextMessage(ws);
  ws.send(recorded[0]);
  const m1 = await nextMessage(ws);
  assert.ok(m1 && m1.bin && m1.m.length === 48, 'the machine answers message 0 with a fresh message 1');
  for (const r of recorded.slice(1)) ws.send(r);
  const closed = await new Promise((res) => { ws.on('close', (code) => res(code)); setTimeout(() => res(null), 3000); });
  assert.ok(closed, 'the machine closed the replayed stream');
  assert.equal(m.ran.length, ran, 'the replayed request did not run');
  m.link.stop();
});

test('a machine that does not hold the pinned key is refused: the phone sends nothing after message 0', async () => {
  const real = await machine(), other = await machine();
  const ph = await phoneFor(real);
  other.devices = real.devices;                        // even one that would accept this phone
  // Routed to another honest machine: it cannot read message 0 (es and ss need the pinned key's
  // private half) and closes the stream without a word. The relay answering in the machine's
  // place: it cannot build a message 1 either (se needs the phone's static key, which travels
  // encrypted under es), so its best is 48 bytes of its own, and they do not decrypt under the
  // pin. Either way the phone stops after message 0.
  for (const impostor of [false, true]) {
    router.route = () => other.id;
    if (impostor) router.tap = (d, s, p, i) => {
      if (d !== 'up' || i !== 0) return p;
      setImmediate(() => router.machines.get(other.id).streams.get(s)?.send(crypto.randomBytes(48)));
      return null;                                   // the machine never sees message 0
    };
    const before = router.frames.length;
    await assert.rejects(connect(ph, real), { code: impostor ? 'key_mismatch' : 'no_answer' });
    router.route = null; router.tap = null;
    await sleep(100);
    const ups = router.frames.slice(before).filter((f) => f.dir === 'up');
    assert.equal(ups.length, 1, 'only message 0 crossed');
    assert.equal(ups[0].len, 96);
  }
  assert.equal(other.ran.length, 0);
  // And there is no way to go on with that key: neither class has any method that takes one.
  const methods = (C) => Object.getOwnPropertyNames(C.prototype).join(' ');
  assert.doesNotMatch(methods(TestPhone) + ' ' + methods(PhoneTunnel), /trust|accept|pinAnyway|override|repin/i);
  real.link.stop(); other.link.stop();
});

test('an unknown device is closed after the handshake fails, and counts toward the pause', async () => {
  const m = await machine({ limits: { failedHandshakes: 3, pauseFor: 1500 } });
  const stranger = await TestPhone.create({ backend: be });
  // A stranger that has the machine's key (from a QR, say) but is not a device: the machine says
  // so in a record the stranger can authenticate, then closes.
  const t0 = await connect(stranger, m);
  assert.equal((await t0.next((h) => h.t === 'bye')).header.reason, 'unknown_device');
  for (let i = 0; i < 3; i++) { const t = await connect(stranger, m); await t.next((h) => h.t === 'bye'); }
  assert.ok(m.log.some((l) => /failed handshakes in a minute — new phone connections paused/.test(l)), m.log.join('\n'));
  // While paused, even a known phone is refused at OPEN...
  const ph = await phoneFor(m);
  await assert.rejects(connect(ph, m), (e) => ['no_answer', 'relay_closed'].includes(e.code));
  // ...and after the pause it connects.
  await sleep(1600);
  const t = await connect(ph, m);
  assert.equal((await t.request('GET', '/ok')).status, 200);
  t.close(); m.link.stop();
});

test('pairing: the right code pairs once; a wrong code, a used one and an expired one are refused', async () => {
  const m = await machine();
  const code = crypto.randomBytes(16);
  m.window = { psk: await N.pskFromCode(be, code), exp: Date.now() + 5000 };
  const wrong = await TestPhone.create({ backend: be });
  await assert.rejects(connect(wrong, m, { code: P.codeText(crypto.randomBytes(16)) }), { code: 'pair_refused' });
  const ph = await TestPhone.create({ backend: be });
  const t = await connect(ph, m, { code: P.codeText(code) });
  const r = await t.pair('a phone');
  assert.equal(r.t, 'auth_ok');
  assert.ok(m.devices.has(b64u(ph.device.pub)));
  t.close();
  // Used: the window is gone, so the same code is no longer a pairing at all.
  const again = await TestPhone.create({ backend: be });
  await assert.rejects(connect(again, m, { code: P.codeText(code) }), (e) => ['no_answer', 'pair_refused'].includes(e.code));
  // Expired.
  const code2 = crypto.randomBytes(16);
  m.window = { psk: await N.pskFromCode(be, code2), exp: Date.now() - 1 };
  await assert.rejects(connect(again, m, { code: P.codeText(code2) }), (e) => ['no_answer', 'pair_refused'].includes(e.code));
  // And the paired phone now connects with IK, no code.
  const t2 = await connect(ph, m);
  assert.equal((await t2.request('GET', '/x')).status, 200);
  t2.close(); m.link.stop();
});

test('a pairing session answers nothing before `pair`: the code proves a phone may pair, not that it may ask', async () => {
  const m = await machine();
  const code = crypto.randomBytes(16);
  m.window = { psk: await N.pskFromCode(be, code), exp: Date.now() + 5000 };
  const ph = await TestPhone.create({ backend: be });
  const t = await connect(ph, m, { code: P.codeText(code) });
  await t.send({ t: 'req', id: 'r1', method: 'GET', path: '/before-pair', headers: {}, end: true });
  await assert.rejects(t.next((h) => h.t === 'res'), { code: 'closed' });
  assert.equal(m.ran.length, 0, 'the request did not reach the listener');
  assert.equal(m.devices.size, 0, 'and nothing was paired');
  m.link.stop();
});

test('a change sent again with the same idem after a cut is answered from the store, and runs once', async () => {
  const m = await machine(), ph = await phoneFor(m);
  const t = await connect(ph, m);
  // The relay cuts the connection just after the request crosses, before any answer comes back.
  router.tap = (d, s, p) => (d === 'down' && s === router.frames.at(-1).stream ? null : p);
  const idem = b64u(crypto.randomBytes(12));
  await assert.rejects(t.request('POST', '/api/verb', { body: { tool: 'fleet_stop' }, idem, ms: 1000 }), { code: 'timeout' });
  router.tap = null;
  t.close();
  await until(() => m.ran.some((x) => x.url === '/api/verb'));
  const t2 = await connect(ph, m);
  const r = await t2.request('POST', '/api/verb', { body: { tool: 'fleet_stop' }, idem });
  assert.equal(r.headers['x-relay-replayed'], '1');
  assert.equal(m.ran.filter((x) => x.url === '/api/verb').length, 1, 'it ran once');
  // Another device's request with the same idem is not answered from this one's store.
  const other = await phoneFor(m);
  const t3 = await connect(other, m);
  const r3 = await t3.request('POST', '/api/verb', { body: { tool: 'fleet_stop' }, idem });
  assert.equal(r3.headers['x-relay-replayed'], undefined);
  t2.close(); t3.close(); m.link.stop();
});

// ── what a hostile relay can make of a change (docs/relay.md §5.5, §6.4) ──────────────────────
// Sent by the phone's own client, tunnel.mjs and carry.mjs, which the page and the app run. TestPhone
// above is a client from before the beat, and stands for one where that is what is asked about.
const told = async (p) => { const [res, error] = await p; return error || `${res.status}${res.headers['x-relay-replayed'] ? ' kept' : ''}`; };
async function client(ph, m) {
  const p = { how: [] };
  const dial = async () => {
    p.tun = await openTunnel({ relay: router.url, machine: m.id, pin: pin(m), device: ph.device, be, front: () => true });
    p.sid = router.frames.at(-1).stream;
    await p.tun.send({ t: 'auth', token: 'good' });
    await p.tun.next((h) => h.t === 'auth_ok');
  };
  await dial();
  p.c = carrier(p.tun, { checking: () => ({ done: (how) => p.how.push(how) }) });
  let n = 0;
  p.post = (path, body = '{}') => new Promise((r) => p.c.request({ id: `x${++n}`, method: 'POST', path, body: Buffer.from(body) }, (...a) => r(a)));
  p.again = async () => { p.c.dropped(); await dial(); p.c.attach(p.tun); };
  p.end = () => { p.c.close(); p.tun.close(); };
  return p;
}
// The relay keeps what crosses in one direction of one stream from now on, and may let it go later.
function hold(dir, sid, pass = 0) {
  const kept = [];
  router.tap = (d, s, b) => { if (d !== dir || s !== sid || pass-- > 0) return b; kept.push(b); return null; };
  return { kept, go: (m, b = kept.shift()) => router.machines.get(m.id).ws.send(P.frame(P.DATA, sid, b)) };
}
// ...and lets go of a phone without a word to the computer, which goes on holding that session open.
function cutPhone(m, sid) { const l = router.machines.get(m.id), ws = l.streams.get(sid); l.streams.delete(sid); ws.terminate(); }
const runs = (m, url) => m.ran.filter((x) => x.url === url).length;

test('a change the relay kept back while the phone asked about it does not run afterwards: sent again, it runs once', async () => {
  const m = await machine(), a = await client(await phoneFor(m), m), first = a.sid;
  const h = hold('up', first), out = told(a.post('/api/send'));
  await until(() => h.kept.length);
  router.tap = null;
  cutPhone(m, first);
  await a.again();
  assert.deepEqual([await out, a.how, runs(m, '/api/send')], ['it did not run', ['not_run'], 0]);
  h.go(m);                                                    // on the session it was sent on, still open
  await until(() => router.frames.some((f) => f.dir === 'up' && f.stream === a.sid));
  await sleep(150);
  assert.equal(runs(m, '/api/send'), 0, 'what the phone was told stays true');
  assert.equal(await told(a.post('/api/send')), '200');
  assert.equal(runs(m, '/api/send'), 1);
  a.end(); m.link.stop();
});

test('a change that ran is said to have run; once the computer started again, nobody knows', async () => {
  for (const [restart, want] of [[false, ['200 kept', ['ran_once'], 1]], [true, ['not known whether it ran', ['unsure'], 1]]]) {
    const m = await machine(), a = await client(await phoneFor(m), m);
    hold('down', a.sid);
    const out = told(a.post('/api/send'));
    await until(() => runs(m, '/api/send'));
    router.tap = null;
    if (restart) await m.begin();
    a.tun.close();
    await a.again();
    assert.deepEqual([await out, a.how, runs(m, '/api/send')], want, restart ? 'started again' : 'the control');
    a.end(); m.link.stop();
  }
});

test('no phone pushes out what another\'s change did, nor one that is not signed in; past its own list, nobody knows', async () => {
  for (const [who, signed, want] of [['another', true, 'ran_once'], ['same', false, 'ran_once'], ['same', true, 'unsure']]) {
    const m = await machine({ limits: { idemMax: 4 } }), ph = await phoneFor(m), a = await client(ph, m);
    hold('down', a.sid);
    const out = told(a.post('/api/send'));
    await until(() => runs(m, '/api/send'));
    router.tap = null;
    a.tun.close();
    const b = await client(who === 'same' ? ph : await phoneFor(m), m);
    m.signed = () => signed;
    for (let i = 0; i < 8; i++) assert.equal(await told(b.post('/api/other')), '200');
    await a.again();
    await out;
    assert.deepEqual(a.how, [want], `${who} phone, ${signed ? 'signed in' : 'locked'}`);
    a.end(); b.end(); m.link.stop();
  }
});

test('a change held behind pings let through one at a time is too old to run, though its session never went silent', async () => {
  const m = await machine({ limits: { sessionSilence: 1000, changeAge: 700 } }), a = await client(await phoneFor(m), m);
  const h = hold('up', a.sid);
  for (let i = 0; i < 4; i++) await a.tun.send({ t: 'ping', n: 100 + i });
  const out = told(a.post('/api/send'));
  await until(() => h.kept.length === 5);
  router.tap = null;
  while (h.kept.length) { await sleep(300); h.go(m); }
  assert.deepEqual([await out, a.how, a.tun.closed, runs(m, '/api/send')], ['it did not run', ['not_run'], null, 0]);
  assert.equal(await told(a.post('/api/send')), '200', 'the control: the same session, and nothing held');
  a.end(); m.link.stop();
});

test('a change whose body is not whole in time does not run', async () => {
  const m = await machine({ limits: { changeWhole: 400 } }), a = await client(await phoneFor(m), m), big = 'a'.repeat(40000);
  const h = hold('up', a.sid, 1), out = told(a.post('/api/attach', big));
  await until(() => h.kept.length);
  router.tap = null;
  await sleep(500);
  h.go(m);
  assert.deepEqual([await out, runs(m, '/api/attach')], ['it did not run', 0]);
  assert.equal(await told(a.post('/api/attach', big)), '200', 'the control: the same body at once');
  a.end(); m.link.stop();
});

test('what is typed in a terminal and kept back is not typed later: the terminal closes', async () => {
  const m = await machine({ limits: { changeAge: 300 } }), a = await client(await phoneFor(m), m), ends = [];
  await new Promise((r) => a.c.open('t', '/api/term', { open: r, message() {}, close: (code) => ends.push(code) }));
  a.c.send('t', Buffer.from('ls'));
  await until(() => m.typed.length);
  const h = hold('up', a.sid);
  a.c.send('t', Buffer.from(' && rm x'));
  await until(() => h.kept.length);
  router.tap = null;
  await sleep(400);
  h.go(m);
  await until(() => ends.length);
  assert.deepEqual([m.typed, ends], [['ls'], [1006]]);
  a.end(); m.link.stop();
});

test('a phone from before the beat is not told "it did not run" on a list that does not reach back far enough', async () => {
  const m = await machine({ limits: { oldPhone: 1500 } }), ph = await phoneFor(m);
  const old = await connect(ph, m), t = await connect(ph, m), idem = b64u(crypto.randomBytes(12));
  await t.send({ t: 'recheck', id: 'c1', idem });
  await assert.rejects(t.next((h) => h.t === 'rechecked', 400), { code: 'timeout' });
  // Asked about, it does not run any more, whatever the phone was told.
  assert.equal((await old.request('POST', '/api/send', { idem })).status, 408);
  assert.equal(runs(m, '/api/send'), 0);
  await sleep(1500);
  await t.send({ t: 'recheck', id: 'c2', idem: b64u(crypto.randomBytes(12)) });
  assert.equal((await t.next((h) => h.t === 'rechecked')).header.ran, false);
  old.close(); t.close(); m.link.stop();
});

test('a computer that can refuse no more changes says it is not sure, and the ones it refused stay refused', async () => {
  const m = await machine({ limits: { refusedMax: 2 } }), a = await client(await phoneFor(m), m);
  const ask = async (idem, beat = a.tun.beat) => { await a.tun.send({ t: 'recheck', id: idem, idem, beat }); return (await a.tun.next((h) => h.t === 'rechecked' && h.id === idem)).header.sure; };
  assert.deepEqual([await ask('change-1'), await ask('change-2'), await ask('change-3'), await ask('change-1')], [true, true, false, true]);
  // A beat this computer never said, and none at all from a client that knows of them.
  assert.deepEqual([await ask('change-1', 'AAAAAAAA.1'), await ask('change-1', '')], [false, false]);
  a.end(); m.link.stop();
});

test('a route cannot say that a change did not run, nor that its answer was kept: only the computer\'s end does', async () => {
  const m = await machine(), a = await client(await phoneFor(m), m);
  assert.deepEqual([await told(a.post('/forged')), a.how, runs(m, '/forged')], ['200', [], 1]);
  a.end(); m.link.stop();
});

test('the computer\'s clock goes at the steady one\'s pace however often it is read, and counts a sleep', async () => {
  const m = await machine(), wall = Date.now, t = m.link._now(), from = performance.now();
  while (performance.now() - from < 300) m.link._now();
  const pace = (m.link._now() - t) / (performance.now() - from);
  assert.ok(pace > 0.98 && pace < 1.02, `${pace.toFixed(2)} times as fast`);
  const before = m.link._now();
  try { Date.now = () => wall() + 60000; assert.ok(m.link._now() - before >= 60000, 'a minute asleep'); } finally { Date.now = wall; }
  const after = m.link._now();
  assert.ok(after >= before + 60000 && after < before + 61000, 'set back, it does not go back');
  m.link.stop();
});

test('a change that arrives as the computer wakes from a sleep does not run, though its refusal ran out meanwhile', async () => {
  for (const [who, clock] of [['old', 'wall'], ['old', 'both'], ['new', 'wall']]) {
    const m = await machine(), ph = await phoneFor(m), wall = Date.now, mono = performance.now;
    m.link.tick.t = 11 * 60000;                                // on for more than the ten minutes an older page is told after
    const idem = b64u(crypto.randomBytes(12)), a = who === 'new' ? await client(ph, m) : await connect(ph, m), sid = router.frames.at(-1).stream, h = hold('up', sid);
    const out = who === 'new' ? told(a.post('/api/send')) : a.request('POST', '/api/send', { idem }).catch(() => {});
    await until(() => h.kept.length);
    router.tap = null;
    cutPhone(m, sid);
    let b = a;
    if (who === 'new') { await a.again(); assert.equal(await out, 'it did not run'); }
    else {
      b = await connect(ph, m);
      await b.send({ t: 'recheck', id: 'c1', idem });
      assert.equal((await b.next((x) => x.t === 'rechecked')).header.ran, false);
    }
    try {
      Date.now = () => wall() + 66 * 60000;
      if (clock === 'both') performance.now = () => mono.call(performance) + 66 * 60000;
      h.go(m);
      await until(() => m.log.some((l) => /just woke/.test(l)), 1000);
      await sleep(100);
      assert.deepEqual([runs(m, '/api/send'), m.log.filter((l) => /just woke/.test(l)).length], [0, 1], `${who} page, ${clock}`);
    } finally { Date.now = wall; performance.now = mono; }
    (b.end ?? b.close).call(b); m.link.stop();
  }
});

test('a phone that asks about changes nobody can vouch for writes one line a minute, not one each', async () => {
  const m = await machine(), a = await connect(await phoneFor(m), m), b = await connect(await phoneFor(m), m);
  for (let i = 0; i < 200; i++) for (const t of [a, b]) await t.send({ t: 'recheck', id: `c${i}`, idem: `change-${i}` });
  for (const t of [a, b]) { await t.send({ t: 'ping', n: 1 }); await t.next((h) => h.t === 'pong'); }
  assert.equal(m.log.filter((l) => /cannot vouch/.test(l)).length, 2);
  a.close(); b.close(); m.link.stop();
});

test('a body that stops halfway does not hold its place: the change is refused when its time is over', async () => {
  const m = await machine({ limits: { changeWhole: 300, requests: 1 } }), a = await client(await phoneFor(m), m);
  let res = null;
  a.tun.claim((h) => h.id === 'r1', (r) => { res = r.header; });
  await a.tun.send({ t: 'req', id: 'r1', method: 'POST', path: '/api/attach', headers: {}, idem: 'change-half', beat: a.tun.beat, end: false }, Buffer.alloc(10));
  await until(() => res);
  assert.deepEqual([res.status, res.headers['x-relay-not-run']], [408, '1']);
  assert.equal(await told(a.post('/api/send')), '200', 'and there is room for the next');
  assert.equal(runs(m, '/api/attach'), 0);
  a.end(); m.link.stop();
});

test('the relay cannot use up a pairing window with first messages it wrote down, of this window or of others', async () => {
  const m = await machine(), code = crypto.randomBytes(16);
  m.window = { psk: await N.pskFromCode(be, code), exp: Date.now() + 20000 };
  // Seven phones that began to pair, with this code or with one of another day: the message reads without it.
  const kept = [];
  for (let i = 0; i < 7; i++) {
    router.tap = (d, s, b) => { if (d === 'up') { kept.push(b); return null; } return b; };
    await assert.rejects(connect(await TestPhone.create({ backend: be }), m, { code: P.codeText(i ? crypto.randomBytes(16) : code), timeout: 100 }), { code: 'no_answer' });
  }
  router.tap = null;
  let answered = 0;
  for (const first of [...kept, kept[0], kept[0]]) {
    const ws = await wsConnect(P.endpoint(router.url, 'phone')), box = inbox(ws);
    ws.send(JSON.stringify({ v: P.PROTOCOL_V, machine: m.id }));
    await box.next(2000);
    ws.send(Buffer.from(first));
    if ((await box.next(2000))?.bin) answered++;
    ws.close(1000);
    await until(() => m.link.streams.size === 0);
  }
  assert.equal(answered, 9);
  const ph = await TestPhone.create({ backend: be }), t = await connect(ph, m, { code: P.codeText(code) });
  assert.equal((await t.pair('a phone')).t, 'auth_ok');
  t.close(); m.link.stop();
});

// The silence is the one clock here, and `kept` is the older of the two sessions: when it is still
// open as `quiet` is closed, it has outlived the same silence.
test('a ping holds a session open past the silence that ends one without it, and signs nothing in', async () => {
  const m = await machine({ limits: { sessionSilence: 1500 } }), ph = await phoneFor(m), ph2 = await phoneFor(m);
  const kept = await connect(ph, m), quiet = await connect(ph2, m);
  let n = 0;
  await until(async () => {
    await kept.send({ t: 'ping', n: ++n });
    assert.equal((await kept.next((h) => h.t === 'pong')).header.n, n, 'each ping is answered by its own number');
    return quiet.closed;
  }, 15000);
  assert.ok(quiet.closed, 'the session with nothing said on it is closed');
  assert.equal(kept.closed, null, 'the one that pinged is not');
  assert.equal((await kept.request('GET', '/after')).json.auth, null, '...and its pings gave it no token');
  kept.close(); m.link.stop();
});

test('how much a phone has taken is said on a ping: it is not answered, keeps no session open, and a phone that takes nothing is let go', async () => {
  const m = await machine({ limits: { sessionSilence: 400 } }), told = [];
  for (const says of [(tun) => ({ n: R.TOOK, took: tun.has }), () => ({ n: 7 }), (tun) => ({ n: 7, took: tun.has })]) {
    const { tun } = await client(await phoneFor(m), m); tun.counts = false; tun.has = 0;
    let pongs = 0; tun.onRecord((r) => { if (r?.header.t === 'pong') pongs++; });
    // Its tunnel has said that it counts. An answer larger than the smallest window, and then it pings for as long as three silences last.
    await tun.send({ t: 'req', id: 'r1', method: 'GET', path: '/x?big=200000', headers: {}, end: true });
    const from = Date.now(); while (!tun.closed && Date.now() - from < 1200) { await sleep(60); tun.has = tun.taken; if (!tun.closed) await tun.send({ t: 'ping', ...says(tun) }).catch(() => {}); }
    told.push([!!tun.closed, pongs > 0]); tun.close();
  }
  assert.deepEqual(told, [[true, false], [true, false], [false, true]], 'which was let go, and which had an answer');
  m.link.stop();
});

test('a revoked device\'s open session is closed at its next record', async () => {
  const m = await machine(), ph = await phoneFor(m);
  const t = await connect(ph, m);
  assert.equal((await t.request('GET', '/a')).status, 200);
  m.devices.clear();
  await assert.rejects(t.request('GET', '/b', { ms: 3000 }), { code: 'closed' });
  assert.ok(!m.ran.some((x) => x.url === '/b'));
  m.link.stop();
});

// What the computer waits after each cut, on a line that held so long each time.
function waits(held, cuts, why = 'closed', before = 0) {
  const link = new RelayLink({ url: 'ws://127.0.0.1:1', machine: 'm', hooks: {}, limits: { jitter: 0 } }), out = [];
  link.stopped = false; link._connect = () => {}; link._later = (_f, ms) => out.push(ms); if (before) link.backoff = before;
  for (let i = 0; i < cuts; i++) { link.upAt = Date.now() - held; link._drop(why); }
  return out.map((ms) => Math.round(ms / 1000));
}
test('a poor line is made again at once each time; one that dies as it is made still waits up to a minute', () => {
  assert.deepEqual(waits(0, 8), [1, 2, 4, 8, 16, 32, 60, 60]);
  assert.deepEqual(waits(45000, 8), Array(8).fill(1), 'cut every 45 seconds: four of those were a minute away');
  assert.deepEqual(waits(30000, 40), Array(40).fill(1), 'and so is one that holds half a minute');
  // What was piled up while nothing could be reached goes with the time the line then holds.
  assert.equal(waits(60000, 1, 'closed', 60000)[0], 15); assert.equal(waits(3 * 60000, 1, 'closed', 60000)[0], 1);
  // Shorter than that and it climbs, but slower than one that never held, and not as far.
  const short = waits(15000, 30); assert.ok(short.every((w, i) => !i || w >= short[i - 1]) && short[3] < 5, String(short)); assert.equal(short.at(-1), 42);
  assert.equal(waits(-3600e3, 1)[0], 1, 'a clock that was set back in the meantime adds nothing'); assert.equal(waits(-3600e3, 2)[1], 2);
});
test('two computers with one key do not take the place from each other more often than they did', () => {
  // Each holds it for as long as the other waits, so forgetting for that would have settled at every half minute.
  assert.deepEqual(waits(60000, 3, 'replaced', 60000), [60, 60, 60]); assert.equal(waits(5 * 60000, 1, 'replaced', 60000)[0], 1);
});
test('over a real relay: cut six times, the computer is back as fast as the first time', async () => {
  const m = await machine({ limits: { backoffMax: 60000, backoffForget: 50, jitter: 0 } }), was = [];
  for (let i = 0; i < 6; i++) {
    await until(() => m.link.state === 'up'); await new Promise((r) => setTimeout(r, 80));
    const down = new Promise((r) => m.link.once('state', r)); router.machines.get(m.id).ws.terminate(); assert.equal(await down, 'down'); was.push(m.link.nextTry - m.link.since);
  }
  assert.ok(was.every((ms) => ms <= 60), String(was)); await until(() => m.link.state === 'up'); m.link.stop();
});

test('a computer the relay holds for a moment asks at an even pace, says it once, and is in as soon as it may be', async () => {
  const m = await machine({ limits: { backoffMax: 60000, heldEvery: 120, jitter: 0 } }), was = [], see = (s) => { if (s === 'down') was.push(m.link.nextTry - m.link.since); };
  await until(() => m.link.state === 'up');
  router.held = true; const from = router.asked;
  try {
    m.link.on('state', see); router.machines.get(m.id).ws.terminate();
    await until(() => router.asked >= from + 9, 6000);
  } finally { router.held = false; m.link.off('state', see); }
  assert.ok(was.slice(1).every((ms) => ms <= 125), `no longer after each refusal: ${was}`);
  await until(() => m.link.state === 'up', 1000);
  assert.equal(m.log.filter((l) => /takes no link of this machine for the moment/.test(l)).length, 1); assert.ok(!m.log.some((l) => /cannot reach/.test(l)));
  m.link.stop();
});

test('the newest link wins, and the replaced one says so and comes back', async () => {
  const m = await machine();
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const intruder = new RelayLink({ url: router.url, machine: m.id, linkKey: privateKey, noise: await be.generateKeyPair(), backend: be, hooks: { status() {} }, limits: { backoffMin: 5000 } });
  intruder.start();
  await until(() => m.log.some((l) => /another connection took this machine's place/.test(l)));
  intruder.stop();
  await until(() => router.machines.get(m.id)?.ws && m.link.state === 'up', 3000);
  assert.equal(m.link.state, 'up');
  m.link.stop();
});
