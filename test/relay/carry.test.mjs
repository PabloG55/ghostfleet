// test/relay/carry.test.mjs — lib/relay/carry.mjs, tunnel.mjs and link.mjs as a client that is not a
// browser page uses them: no document, no address bar, no storage (docs/relay.md §5.5, §6.2, §6.4, §11).
// The page's own use of them is test/helpers/relay-boot-check.mjs's, in a real browser.
//   Watched red: a sent change carried again by attach(), a read not carried again, a `ran: false`
// believed with no `sure`, a new idem made for the recheck, an aborted change's stream of records let go, a stream's
// close not told to the machine, and a tunnel that pings while its app is behind another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { carrier } from '../../lib/relay/carry.mjs';
import { openTunnel, Tunnel } from '../../lib/relay/tunnel.mjs';
import { parse, fromText, linkHash } from '../../lib/relay/link.mjs';
import * as R from '../../lib/relay/records.mjs';

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
// A tunnel that keeps what it is sent and is told what the machine says.
function fake() {
  const claims = new Set(), sent = [];
  return {
    sent, closed: null, beat: 'aaaaaaaa.1', fresh: () => null, room: () => null,
    async send(h, body) { if (this.closed) throw new Error('closed'); sent.push({ ...h, body }); },
    claim(pred, f) { const c = { pred, f }; claims.add(c); return () => claims.delete(c); },
    says(header, body = new Uint8Array(0)) { for (const c of [...claims]) if (c.pred(header)) { c.f({ header, body }); return true; } return false; },
    of: (t) => sent.filter((h) => h.t === t),
  };
}
const text = (s) => new TextEncoder().encode(s);
const words = (u) => new TextDecoder().decode(u);

test('a change cut off after it left is asked about under its own idem, and never sent again', async () => {
  const a = fake(), b = Object.assign(fake(), { beat: 'aaaaaaaa.2' }), told = [], asked = [];
  const c = carrier(a, { checking: (n) => { asked.push(n); return { done: (how) => asked.push(how) }; } });
  c.request({ id: '1', method: 'POST', path: '/api/send', body: text('hi') }, (res, err) => told.push([res && words(res.body), err]));
  c.request({ id: '2', method: 'GET', path: '/api/fleet' }, (res, err) => told.push([res && words(res.body), err]));
  await settle();
  const idem = a.of('req')[0].idem;
  assert.match(idem, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(a.of('req')[1].idem, undefined, 'a read carries none');
  a.closed = { code: 'closed' };
  c.dropped();
  c.attach(b);
  await settle();
  assert.deepEqual(b.of('req').map((h) => h.path), ['/api/fleet'], 'the read goes again, the change does not');
  assert.deepEqual(b.of('recheck').map((h) => [h.idem, h.beat]), [[idem, 'aaaaaaaa.1']], 'with the beat it was sent with');
  const id = b.of('recheck')[0].id;
  b.says({ t: 'rechecked', id, ran: true });
  b.says({ t: 'res', id, status: 200, headers: {}, end: false }, text('do'));
  b.says({ t: 'data', id, end: true }, text('ne'));
  assert.deepEqual(told, [['done', '']]);
  assert.deepEqual(asked, [1, 'ran_once']);
  c.close();                                      // the read is still out, and its two minutes with it
  assert.equal(c.requests, 0);
});

test('a change did not run only when the machine is sure; a machine that cannot say so leaves it unknown', async () => {
  for (const [says, how, words] of [[{ sure: true }, 'not_run', 'it did not run'], [{ sure: false }, 'unsure', 'not known whether it ran'], [{}, 'unsure', 'not known whether it ran']]) {
    const a = fake(), b = fake(), told = [], asked = [];
    const c = carrier(a, { checking: () => ({ done: (x) => asked.push(x) }) });
    c.request({ id: '1', method: 'POST', path: '/api/send' }, (res, err) => told.push([res, err]));
    await settle();
    c.dropped();
    c.attach(b);
    await settle();
    b.says({ t: 'rechecked', id: b.of('recheck')[0].id, ran: false, ...says });
    assert.deepEqual([told, asked], [[[null, words]], [how]]);
  }
});

test('a change waits for room at the socket and for a beat that is not old, and goes with the new one', async () => {
  const ws = Object.assign(new EventTarget(), { bufferedAmount: 1 << 20, sent: [], send(u) { const h = R.decodeRecord(u).header; if (h.n !== R.TOOK) this.sent.push(h); }, close() {} });
  const t = new Tunnel(ws, { seal: async (u) => u, open: async (u) => u }, {}, { machine: 'm', front: () => true });
  const says = async (h) => { ws.dispatchEvent(Object.assign(new Event('message'), { data: R.encodeRecord(h).buffer })); await settle(); };
  const c = carrier(t), now = Date.now;
  try {
    await says({ t: 'pong', n: 0, beat: 'aaaaaaaa.1' });
    c.request({ id: '1', method: 'POST', path: '/api/send' }, () => {});
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(ws.sent, [], 'a megabyte is waiting at the socket');
    ws.bufferedAmount = 0;
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(ws.sent.map((h) => [h.t, h.beat]), [['req', 'aaaaaaaa.1']]);
    // The page was behind another for half a minute.
    Date.now = () => now() + 30000;
    c.request({ id: '2', method: 'POST', path: '/api/send' }, () => {});
    c.request({ id: '3', method: 'POST', path: '/api/send' }, () => {});
    c.request({ id: '4', method: 'POST', path: '/api/send' }, () => {});
    await settle();
    c.abort('4');
    assert.deepEqual(ws.sent.slice(1).map((h) => h.t), ['ping'], 'one question for them all, and none of them before its answer');
    await says({ t: 'pong', n: ws.sent[1].n, beat: 'aaaaaaaa.2' });
    assert.deepEqual(ws.sent.slice(2).map((h) => [h.t, h.beat]), [['req', 'aaaaaaaa.2'], ['req', 'aaaaaaaa.2']], 'the one let go meanwhile is not sent');
  } finally { Date.now = now; c.close(); t.close(); }
});

test('a change none of which left is sent on the new tunnel, and an aborted one is told to nobody', async () => {
  const a = fake(), b = fake(), told = [];
  a.closed = { code: 'closed' };
  const c = carrier(a);
  c.request({ id: '1', method: 'POST', path: '/api/send' }, () => told.push('1'));
  await settle();
  c.dropped();
  c.attach(b);
  await settle();
  assert.equal(b.of('req').length, 1);
  assert.equal(b.of('recheck').length, 0);
  c.abort('1');
  assert.equal(c.requests, 0);
  assert.equal(b.says({ t: 'res', id: b.of('req')[0].id, status: 200, headers: {}, end: true }), true, 'its answer is still taken off the tunnel');
  assert.deepEqual(told, []);
});

test('a change pressed too long ago to leave now is not sent, and its phone is told so, by its own clock', async () => {
  const wall = Date.now, mono = performance.now;
  // A phone that slept may have stopped one clock, and somebody may have set the other back.
  for (const [ms, both, want] of [[46000, 'wall', 0], [46000, 'mono', 0], [44000, 'wall', 1]]) {
    const a = fake(), b = fake(), told = [], asked = [];
    a.closed = { code: 'closed' };
    const c = carrier(a, { checking: (n) => ({ done: (how) => asked.push([n, how]) }) });
    c.request({ id: '1', method: 'POST', path: '/api/send' }, (res, err) => told.push(err));
    c.request({ id: '2', method: 'GET', path: '/api/fleet' }, () => {});
    await settle();
    c.dropped();
    try {
      if (both === 'wall') Date.now = () => wall() + ms; else { performance.now = () => mono.call(performance) + ms; Date.now = () => wall() - 3600000; }
      c.attach(b);
      await settle();
      assert.deepEqual([b.of('req').map((h) => h.path), told, asked], want ? [['/api/send', '/api/fleet'], [], []] : [['/api/fleet'], ['it did not run'], [[1, 'not_run']]], `${ms} ms, ${both}`);
    } finally { Date.now = wall; performance.now = mono; c.close(); }
  }
  // There is a line, and no room on it for as long: it does not leave after that either.
  const t = fake(), told = [];
  let go;
  t.fresh = () => new Promise((r) => { go = r; });
  const c = carrier(t);
  c.request({ id: '1', method: 'POST', path: '/api/send' }, (res, err) => told.push(err));
  try { Date.now = () => wall() + 46000; go(); await settle(); assert.deepEqual([t.sent, told], [[], ['it did not run']]); } finally { Date.now = wall; }
});

test('a photo that was answered, or given up on, sends no more of itself', async () => {
  const a = fake(), told = [];
  let room = [];
  a.room = () => new Promise((r) => room.push(r));
  const c = carrier(a), go = async () => { for (const r of room.splice(0)) r(); await settle(); };
  c.request({ id: '1', method: 'POST', path: '/api/attach', body: new Uint8Array(20 * R.BODY_CHUNK) }, (res, err) => told.push(err));
  await settle(); await go();
  const out = () => a.sent.length;
  assert.equal(out(), 2);
  a.says({ t: 'res', id: a.of('req')[0].id, status: 408, headers: { 'x-relay-not-run': '1' }, end: true });
  await go(); await go();
  assert.deepEqual([told, out()], [['it did not run'], 2]);
});

test('a stream: opened, a long message put together, a long paste cut up, and its close told to the machine', async () => {
  const a = fake(), got = [];
  const c = carrier(a);
  c.open('t', '/api/term', { open: () => got.push('open'), message: (bin, b) => got.push([bin, b.length]), close: (code) => got.push(code) });
  await settle();
  const id = a.of('ws')[0].id;
  c.send('t', text('early'));
  assert.equal(a.of('wsmsg').length, 0, 'nothing before it is open');
  a.says({ t: 'wsopen', id });
  a.says({ t: 'wsmsg', id, bin: true, end: false }, new Uint8Array(10));
  a.says({ t: 'data', id, end: true }, new Uint8Array(5));
  c.send('t', new Uint8Array(R.BODY_CHUNK + 1));
  await settle();
  assert.deepEqual(a.of('wsmsg').map((h) => h.body.length), [R.BODY_CHUNK, 1]);
  c.end('t');
  await settle();
  assert.deepEqual(a.of('wsclose').map((h) => h.code), [1000]);
  assert.deepEqual(got, ['open', [true, 15], 1000]);
  assert.equal(c.streams, 0);
});

test('a tunnel says how much it has taken: at its start, after every 16 KB, no more than twenty times a second, and on each ping', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const step = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  const open = async (front = true) => {
    const ws = Object.assign(new EventTarget(), { bufferedAmount: 0, sent: [], send(u) { this.sent.push(R.decodeRecord(u).header); }, close() {} });
    const tun = new Tunnel(ws, { seal: async (u) => u, open: async (u) => u }, {}, { machine: 'm', front: () => front }); let all = 0;
    const says = async (h, body) => { const data = R.encodeRecord(h, body); all += data.length; ws.dispatchEvent(Object.assign(new Event('message'), { data: data.slice().buffer })); await step(); };
    await step(); return { ws, tun, says, all: () => all, took: () => ws.sent.filter((h) => h.n === R.TOOK).map((h) => h.took) };
  };
  const a = await open(false), k = (n) => new Uint8Array(n * 1024);
  assert.deepEqual(a.ws.sent, [{ t: 'ping', n: R.TOOK, took: 0 }], 'before anything else, for the first answer may be the long one');
  t.mock.timers.tick(50); await a.says({ t: 'data', id: 'x' }, k(15)); assert.equal(a.took().length, 1);
  await a.says({ t: 'data', id: 'x' }, k(1)); assert.deepEqual(a.took(), [0, a.all()], 'also of what nobody claimed');
  const at = a.all(); for (let i = 0; i < 5; i++) await a.says({ t: 'data', id: 'x' }, k(32));
  assert.deepEqual(a.took(), [0, at]); t.mock.timers.tick(50); await step(); assert.deepEqual(a.took(), [0, at, a.all()], 'the rest a moment later, with nothing more coming');
  t.mock.timers.tick(50); await step(); assert.equal(a.took().length, 3);
  // Every other ping says it too, so that the last few KB are told: the one of every 15 seconds, and one that
  // somebody waits on, which is all that goes from a page that is hidden and still sending a photo.
  const b = await open(); await b.says({ t: 'data', id: 'x' }, k(3)); t.mock.timers.tick(15000); await step(); assert.deepEqual(b.ws.sent.at(-1), { t: 'ping', n: 0, took: b.all() });
  await a.says({ t: 'data', id: 'x' }, k(3)); a.tun.send({ t: 'ping', n: 2 ** 32 + 1 }); await step(); assert.deepEqual(a.ws.sent.at(-1), { t: 'ping', n: 2 ** 32 + 1, took: a.all() });
  // A computer from before this answers it as any ping. It is told no more, and nothing is kept of its answer.
  const c = await open(); await c.says({ t: 'pong', n: R.TOOK }); for (let i = 0; i < 5; i++) { await c.says({ t: 'data', id: 'x' }, k(32)); t.mock.timers.tick(50); }
  t.mock.timers.tick(15000); await step(); assert.deepEqual([c.took(), c.ws.sent.at(-1), c.tun.inbox.length], [[0], { t: 'ping', n: 0 }, 0]);
  for (const x of [a, b, c]) x.tun.close();
});

test('a tunnel whose app says it is behind another sends no ping, with no document to ask', async () => {
  const was = [globalThis.setInterval, globalThis.clearInterval];
  let beat = null, front = false;
  globalThis.setInterval = (f) => { beat = f; return 1; };
  globalThis.clearInterval = () => {};
  try {
    const ws = Object.assign(new EventTarget(), { bufferedAmount: 0, sent: [], send(u) { const h = R.decodeRecord(u).header; if (h.n !== R.TOOK) this.sent.push(h.t); }, close() {} });
    const t = new Tunnel(ws, { seal: async (u) => u, open: async (u) => u }, {}, { machine: 'm', front: () => front });
    for (let i = 0; i < 6; i++) beat();
    await settle();
    assert.deepEqual([ws.sent, t.closed], [[], null]);
    front = true;
    beat();
    await settle();
    assert.deepEqual(ws.sent, ['ping']);
  } finally { [globalThis.setInterval, globalThis.clearInterval] = was; }
});

test('a tunnel keeps nothing of an answer nobody waits for, and only so many of the rest', async () => {
  const ws = Object.assign(new EventTarget(), { bufferedAmount: 0, send() {}, close() {} });
  const t = new Tunnel(ws, { seal: async (u) => u, open: async (u) => u }, {}, { machine: 'm', front: () => true });
  const says = async (h, body) => { ws.dispatchEvent(Object.assign(new Event('message'), { data: R.encodeRecord(h, body) })); await settle(); };
  try {
    const out = t.request('GET', '/api/x', { ms: 60000 }); await settle();
    await says({ t: 'res', id: 'b9', status: 200, headers: {} }, text('somebody\'s session')); await says({ t: 'data', id: 'b9', end: true }, text('the rest of it'));
    await says({ t: 'wsmsg', id: 'w1', bin: true }, text('what a terminal shows')); assert.equal(t.inbox.length, 0);
    await says({ t: 'res', id: 'r1', status: 200, headers: {} }, text('its ')); await says({ t: 'data', id: 'r1', end: true }, text('own'));
    assert.equal((await out).text(), 'its own', 'one that is waited for is had');
    for (let i = 0; i < 200; i++) await says({ t: 'auth_ok', token: `t${i}` }, text('with a body')); assert.equal(t.inbox.length, 64); assert.equal(t.inbox.at(-1).header.token, 't199', 'the newest stay'); assert.equal(t.inbox.reduce((n, r) => n + r.body.length, 0), 0);
    await says({ t: 'pong', n: 7 }); t.forget(); assert.deepEqual(t.inbox.map((r) => r.header.t), ['pong'], 'and none with a token after a lock');
  } finally { t.close(); }
});

test('a link whose key agrees on nothing is a bad link, and no socket is left open for it', async () => {
  const had = globalThis.WebSocket, made = [];
  globalThis.WebSocket = class extends EventTarget { constructor() { super(); this.shut = false; made.push(this); queueMicrotask(() => this.dispatchEvent(new Event('open'))); } send(m) { if (typeof m === 'string') queueMicrotask(() => this.dispatchEvent(Object.assign(new Event('message'), { data: '{"t":"ok"}' }))); } close() { this.shut = true; } };
  try {
    const N = await import('../../lib/relay/noise.mjs'), be = N.nodeBackend((await import('node:crypto')).default), device = await be.generateKeyPair(), zero = Buffer.alloc(32).toString('base64url');
    await assert.rejects(openTunnel({ relay: 'relay.example', machine: 'A'.repeat(22), pin: zero, device, be, front: () => true, timeout: 500 }), { code: 'bad_link' });
    assert.deepEqual(made.map((w) => w.shut), [true]);
  } finally { globalThis.WebSocket = had; }
});

test('a computer\'s name loses what nobody can see in it, and keeps what they can', () => {
  const L = { code: 'AAAAA-AAAAA', relay: 'r', machine: 'm', pin: 'k' }, name = (n) => parse(linkHash({ ...L, name: n })).name;
  for (const [n, is] of [['a\u202Epotpal\u2028b\u200b', 'apotpalb'], ['\u2066lap\u2069top\u200f', 'laptop'], ['x\x00\x1b[31m\x85y', 'x[31my'], ['\u{e0041}\u3164', 'this machine'], ['  ', 'this machine'], ['El computador de la señora Núñez', 'El computador de la señora Núñez'], ['دفتر', 'دفتر'], ['家のPC', '家のPC'], ['Studio 🎛', 'Studio 🎛'], ['🎛'.repeat(50), '🎛'.repeat(40)]]) assert.equal(name(n), is, JSON.stringify(n));
});

test('a scanned link is read with no page around it, and one that lost a part is not', () => {
  const link = `https://connect.example/#pair=${'A'.repeat(26)}&v=1&r=relay.example%2Frelay&m=${'a'.repeat(22)}&k=${'B'.repeat(43)}&n=acme-api`;
  const L = fromText(link);
  assert.deepEqual([L.relay, L.machine, L.pin, L.name], ['relay.example/relay', 'a'.repeat(22), 'B'.repeat(43), 'acme-api']);
  assert.equal(linkHash(L), link.slice(link.indexOf('#')));
  for (const part of ['pair', 'v', 'r', 'm', 'k']) assert.equal(parse(link.slice(link.indexOf('#') + 1).split('&').filter((x) => !x.startsWith(`${part}=`)).join('&')).bad, true, part);
});

test('a long body goes no further ahead of the machine than it was told to, and all at once where it was not', async () => {
  const MB = 1024 * 1024, body = new Uint8Array(2 * MB).map((_, i) => i * 7), out = (t) => t.sent.filter((h) => h.body).reduce((n, h) => n + h.body.length, 0);
  const all = fake(), once = carrier(all); once.request({ id: '1', method: 'POST', path: '/api/attach', body }, () => {}); await settle();
  const at = [out(all), all.of('ping').length]; once.close(); assert.deepEqual(at, [2 * MB, 0]);
  // Over a line of `kbs` KB a second, `far` ms there and back: the furthest it was ahead, once a second has gone by, and how long it took.
  const real = performance.now, over = async (kbs, far, size) => {
    let t = 0, free = 0, said = 0, most = 0; performance.now = () => t;
    const a = fake(), long = new Uint8Array(size).map((_, i) => i * 7), c = carrier(a, { ahead: MB }), words = []; c.request({ id: '1', method: 'POST', path: '/api/attach', body: long }, () => {});
    try {
      for (let held = 0, seen = 0, gone = 0; held < size;) {
        await settle(); for (const h of a.sent.slice(seen)) { if (h.body) { gone += h.body.length; free = Math.max(free, t) + h.body.length / 1024 / kbs * 1000; } else words.push([free + far, h.n, gone]); } seen = a.sent.length;
        if (t > 1000) most = Math.max(most, gone - held); if (!words.length) break; const [at, n, to] = words.shift(); t = Math.max(t, at); held = to; said++; a.says({ t: 'pong', n });
      }
      assert.equal(out(a), size, 'and all of it went'); assert.deepEqual(new Uint8Array(await new Blob(a.sent.filter((h) => h.body).map((h) => h.body)).arrayBuffer()), long, 'in order');
      for (const p of a.of('ping')) assert.ok(p.n >= 2 ** 32, 'no number that a timer gives its own');
      return [most / 1024, t / 1000];
    } finally { performance.now = real; c.close(); }
  };
  const [fast, quick] = await over(4000, 40, 12 * MB), [slow] = await over(60, 40, 2 * MB), [mid] = await over(300, 40, 4 * MB), [, distant] = await over(4000, 600, 12 * MB);
  assert.ok(fast > 900 && fast <= 1024 + 32, `${fast} KB ahead on a fast line`); assert.ok(quick < 4, `${quick} s for 12 MB at 4 MB/s`);
  assert.ok(slow <= 96, `${slow} KB at 60 KB/s: what is pressed meanwhile waits a second and a half, and not four`); assert.ok(mid > 128 && mid < 240, `${mid} KB at 300 KB/s`);
  assert.ok(distant < 14, `${distant} s with 600 ms there and back`);
});

test('photos handed over at once go one after another, and together no further ahead than one', async () => {
  const KB = 1024, body = (n) => new Uint8Array(400 * KB).fill(n), a = fake(), c = carrier(a, { ahead: 256 * KB });
  for (const n of [1, 2, 3]) c.request({ id: String(n), method: 'POST', path: '/api/attach', body: body(n) }, () => {});
  c.request({ id: 'said', method: 'POST', path: '/api/send', body: new Uint8Array(10) }, () => {}); await settle();
  assert.ok(a.of('req').some((h) => h.path === '/api/send'), 'what is short does not wait for them');
  const sizes = () => a.sent.filter((h) => h.body?.length > 10 || h.t === 'ping'); let held = 0, said = 0, most = 0;
  for (let i = 0; i < 40 && held < 1200 * KB; i++) {
    await settle(); let out = 0, at = 0; for (const h of sizes()) { if (h.t === 'ping') { if (at++ < said) held = out; } else out += h.body.length; }
    most = Math.max(most, out - held); const p = a.of('ping'); if (p[said]) a.says({ t: 'pong', n: p[said++].n }); else if (out === 1200 * KB) break;
  }
  const order = a.sent.filter((h) => h.body?.length > 10).map((h) => h.body[0]);
  assert.equal(order.length * 32 * KB >= 1200 * KB, true, 'all three went'); assert.deepEqual(order, [...order].sort(), 'none begins before the one ahead of it has left');
  assert.ok(most <= (256 + 32) * KB, `${most / KB} KB ahead`); assert.ok(most > 32 * KB, 'and not one part at a time'); c.close();
});

test('a photo behind another grows old only while the line stands still', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const parts = 8, body = new Uint8Array(parts * R.BODY_CHUNK);
  const two = () => {
    const a = fake(), said = [], c = carrier(a, { ahead: 2 * R.BODY_CHUNK }), went = { 1: 0, 2: 0 }; let heard = 0;
    for (const id of ['1', '2']) c.request({ id, method: 'POST', path: '/api/attach', body, moving: () => { went[id]++; } }, (res, error) => said.push([id, res?.status ?? error]));
    // `ms` go by, and then the machine says that it holds what came, and answers a photo it has whole.
    const step = async (ms) => {
      t.mock.timers.tick(ms); const p = a.of('ping'); if (p[heard]) a.says({ t: 'pong', n: p[heard++].n });
      for (const q of a.of('req')) if (a.sent.filter((h) => h.id === q.id).length === parts) a.says({ t: 'res', id: q.id, status: 200, end: true });
      await settle();
    };
    return { a, said, c, step, went };
  };
  // Twelve seconds a part: the second's turn comes after a minute and a half, and it is through after three.
  const slow = two(); await settle();
  for (let i = 0; i < 24 && slow.said.length < 2; i++) await slow.step(12000);
  assert.deepEqual(slow.said, [['1', 200], ['2', 200]]); slow.c.close();
  assert.deepEqual(slow.went, { 1: parts, 2: 2 * parts }, 'and whoever counts its time is told of each part, its own or not');
  // The first has left whole and the line stands still with the end of it: the second, whose turn it is, is not found young now and sent later.
  const still = two(); while (still.a.sent.filter((h) => h.body).length < parts) await still.step(10); await still.step(46000); for (let i = 0; i < 6; i++) await still.step(10);
  assert.deepEqual([still.said, still.a.of('req').length], [[['1', 200], ['2', 'it did not run']], 1]); still.c.close();
  // A long message, or a voice note, behind the same photo: 45 seconds after its press it is over, and said so then.
  const with_ = two(); let at = 0; await settle();
  with_.c.request({ id: 'm', method: 'POST', path: '/api/verb', body }, (res, error) => { at = Date.now(); with_.said.push(['m', res?.status ?? error]); });
  const pressed = Date.now(); for (let i = 0; i < 24 && with_.said.length < 3; i++) await with_.step(12000);
  assert.deepEqual([with_.said, at - pressed, with_.a.of('req').map((h) => h.path)], [[['m', 'it did not run'], ['1', 200], ['2', 200]], 48000, ['/api/attach', '/api/attach']]); with_.c.close();
  // The phone slept in the middle of the first: nobody expects the second any more.
  const slept = two(); await settle(); await slept.step(1000); await slept.step(46000);
  for (let i = 0; i < 24 && slept.said.length < 2; i++) await slept.step(1000);
  assert.deepEqual([slept.said, slept.a.of('req').length], [[['2', 'it did not run'], ['1', 200]], 1]); slept.c.close();
});

test('photos that waited on a line that ended go on the next', async () => {
  const body = new Uint8Array(200 * 1024), a = fake(), c = carrier(a, { ahead: 64 * 1024 }), said = [];
  for (const id of ['1', '2']) c.request({ id, method: 'POST', path: '/api/attach', body }, (res, error) => said.push([id, error]));
  await settle(); assert.equal(a.of('req').length, 1); c.dropped(); const b = fake(); c.attach(b); await settle();
  assert.equal(b.of('recheck').length, 1, 'the one that had left is asked about'); assert.equal(b.of('req').length, 1, 'the one that had not goes'); c.close();
});

test('an answer and a message are counted as they come: past the most they may be nothing of them is kept', async () => {
  const MB = 1024 * 1024, part = new Uint8Array(32 * 1024), a = fake(), c = carrier(a, { most: MB }), got = [];
  c.request({ id: '1', method: 'GET', path: '/x' }, (res, error) => got.push([res?.status, res?.body.length, error]));
  c.request({ id: '2', method: 'POST', path: '/x' }, (res, error) => got.push([res?.status, res?.body.length, error])); await settle();
  const [one, two] = a.of('req').map((h) => h.id); a.says({ t: 'res', id: one, status: 200, headers: {} });
  for (let i = 0; i < 31; i++) a.says({ t: 'data', id: one }, part); assert.equal(got.length, 0);
  a.says({ t: 'data', id: one, end: true }, part); assert.deepEqual(got.pop(), [200, MB, ''], 'as much as it may be');
  a.says({ t: 'res', id: two, status: 200, headers: {} }); for (let i = 0; i < 40; i++) a.says({ t: 'data', id: two }, part); assert.deepEqual(got, [[502, 0, '']], 'and one part more');
  const shut = []; c.open('s', '/ws', { open() {}, message() { shut.push('said'); }, close: (code) => shut.push(code) }); await settle(); const id = a.of('ws')[0].id;
  a.says({ t: 'wsopen', id }); a.says({ t: 'wsmsg', id, bin: true, end: false }, part); for (let i = 0; i < 40; i++) a.says({ t: 'data', id }, part); assert.deepEqual(shut, [1009]); c.close();
});

test('what is put together at the same time has one limit between it, and is counted only as long as it is held', async () => {
  const KB = 1024, part = new Uint8Array(32 * KB), a = fake(), room = { held: 0, most: 256 * KB }, c = carrier(a, { room }), got = [], tell = (id) => (res) => got.push([id, res?.status, res?.body.length]);
  for (const id of ['1', '2', '3']) c.request({ id, method: 'GET', path: '/x' }, tell(id)); await settle(); const [one, two, three] = a.of('req').map((h) => h.id), more = (id, n, end = false) => { for (let i = 0; i < n; i++) a.says({ t: 'data', id, ...(end && i === n - 1 ? { end } : {}) }, part); };
  more(one, 4); more(two, 4); assert.equal(room.held, 256 * KB); more(three, 1); assert.deepEqual(got.splice(0), [['3', 502, 0]], 'the one it is too much with is refused, and the others go on');
  more(one, 0); a.says({ t: 'data', id: one, end: true }); assert.deepEqual(got.splice(0), [['1', 502, 128 * KB]]); assert.equal(room.held, 128 * KB, 'one that is whole is no longer counted');
  c.abort('2'); assert.equal(room.held, 0, 'nor one that was let go of');
  c.request({ id: '4', method: 'GET', path: '/x' }, tell('4')); await settle(); more(a.of('req').at(-1).id, 3); c.dropped(); const b = fake(); c.attach(b); await settle(); assert.equal(room.held, 0, 'nor what came over a line that ended');
  c.open('s', '/ws', { open() {}, message() {}, close() {} }); await settle(); const id = b.of('ws')[0].id; b.says({ t: 'wsopen', id }); b.says({ t: 'wsmsg', id, bin: true, end: false }, part); b.says({ t: 'data', id }, part);
  assert.equal(room.held, 64 * KB, 'a long message of a terminal is counted with them'); b.says({ t: 'data', id, end: true }, part); assert.equal(room.held, 0); b.says({ t: 'wsmsg', id, bin: true, end: false }, part); c.end('s'); assert.equal(room.held, 0); c.close(); assert.equal(room.held, 0);
});

test('a long message of a terminal whose beginning found no room is not shown without it: the terminal closes and says why', async () => {
  const KB = 1024, part = new Uint8Array(32 * KB), a = fake(), room = { held: 0, most: 64 * KB }, c = carrier(a, { room }), heard = [];
  c.request({ id: '1', method: 'GET', path: '/x' }, () => {}); c.open('s', '/ws', { open() {}, message: (_bin, b) => heard.push(b.length), close: (code, why) => heard.push([code, why]) }); await settle();
  const one = a.of('req')[0].id, id = a.of('ws')[0].id; a.says({ t: 'wsopen', id }); a.says({ t: 'data', id: one }, part); a.says({ t: 'data', id: one }, part); assert.equal(room.held, 64 * KB, 'full');
  // Room again a moment later: two of its three pieces were shown as the whole of it.
  a.says({ t: 'wsmsg', id, bin: true, end: false }, part); c.abort('1'); a.says({ t: 'data', id }, part); a.says({ t: 'data', id, end: true }, part);
  assert.deepEqual(heard, [[1009, 'that message is too big for this phone']]); await settle(); assert.equal(a.of('wsclose').length, 1, 'and the computer is told'); assert.equal(room.held, 0); c.close();
});
test('a change that left and that nobody waits for any more holds nothing, whatever still comes of its answer', async () => {
  const KB = 1024, part = new Uint8Array(32 * KB), a = fake(), room = { held: 0, most: 256 * KB }, sheet = [], c = carrier(a, { room, checking: () => ({ done: (how) => sheet.push(how) }) }), got = [], more = (t, id, n) => { for (let i = 0; i < n; i++) t.says({ t: 'data', id }, part); };
  c.request({ id: '1', method: 'POST', path: '/x' }, () => got.push('1')); await settle(); const one = a.of('req')[0].id; more(a, one, 8); assert.equal(room.held, 256 * KB);
  c.abort('1'); assert.equal(room.held, 0, 'at once, not when its time is over'); more(a, one, 5); assert.equal(room.held, 0, 'nor is the rest of it counted'); more(a, one, 20);
  c.request({ id: '2', method: 'GET', path: '/y' }, (res) => got.push([res.status, res.body.length])); await settle(); const two = a.of('req')[1].id; a.says({ t: 'res', id: two, status: 200, headers: {} }); more(a, two, 7); a.says({ t: 'data', id: two, end: true }, part); assert.deepEqual(got, [[200, 256 * KB]], 'and others have the whole of the room');
  a.says({ t: 'data', id: one, end: true }, part); assert.equal(got.length, 1, 'nobody is told of it');
  // The same for one that is being asked about after a cut, and what it asked is still answered.
  c.request({ id: '3', method: 'POST', path: '/x' }, () => got.push('3')); await settle(); c.dropped(); const b = fake(); c.attach(b); await settle(); const id = b.of('recheck')[0].id; b.says({ t: 'rechecked', id, ran: true }); b.says({ t: 'res', id, status: 200, headers: {} }); more(b, id, 4); assert.equal(room.held, 128 * KB);
  c.abort('3'); assert.equal(room.held, 0); more(b, id, 12); assert.equal(room.held, 0); assert.deepEqual(sheet, []); b.says({ t: 'data', id, end: true }, part); assert.deepEqual([sheet, got.length, room.held], [['ran_once'], 1, 0]); c.close();
});

test('a phone without a browser\'s crypto gives the bytes for an idem itself', async () => {
  const a = fake(), had = Object.getOwnPropertyDescriptor(globalThis, 'crypto'); let asked = 0;
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
  const c = carrier(a, { random: (n) => { asked = n; return new Uint8Array(n).fill(255); } });
  try { c.request({ id: '1', method: 'POST', path: '/api/send' }, () => {}); } finally { Object.defineProperty(globalThis, 'crypto', had); }
  await settle(); assert.equal(asked, 16); assert.equal(a.of('req')[0].idem, `${'_'.repeat(21)}w`); c.close();
});
