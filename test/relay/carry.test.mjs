// test/relay/carry.test.mjs — lib/relay/carry.mjs, tunnel.mjs and link.mjs as a client that is not a
// browser page uses them: no document, no address bar, no storage (docs/relay.md §5.5, §6.2, §6.4, §11).
// The page's own use of them is test/helpers/relay-boot-check.mjs's, in a real browser.
//   Watched red: a sent change carried again by attach(), a read not carried again, a `ran: false`
// believed with no `sure`, a new idem made for the recheck, an aborted change's stream of records let go, a stream's
// close not told to the machine, and a tunnel that pings while its app is behind another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { carrier } from '../../lib/relay/carry.mjs';
import { Tunnel } from '../../lib/relay/tunnel.mjs';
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
  const ws = Object.assign(new EventTarget(), { bufferedAmount: 1 << 20, sent: [], send(u) { this.sent.push(R.decodeRecord(u).header); }, close() {} });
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

test('a tunnel whose app says it is behind another sends no ping, with no document to ask', async () => {
  const was = [globalThis.setInterval, globalThis.clearInterval];
  let beat = null, front = false;
  globalThis.setInterval = (f) => { beat = f; return 1; };
  globalThis.clearInterval = () => {};
  try {
    const ws = Object.assign(new EventTarget(), { bufferedAmount: 0, sent: [], send(u) { this.sent.push(R.decodeRecord(u).header.t); }, close() {} });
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

test('a scanned link is read with no page around it, and one that lost a part is not', () => {
  const link = `https://connect.example/#pair=${'A'.repeat(26)}&v=1&r=relay.example%2Frelay&m=${'a'.repeat(22)}&k=${'B'.repeat(43)}&n=acme-api`;
  const L = fromText(link);
  assert.deepEqual([L.relay, L.machine, L.pin, L.name], ['relay.example/relay', 'a'.repeat(22), 'B'.repeat(43), 'acme-api']);
  assert.equal(linkHash(L), link.slice(link.indexOf('#')));
  for (const part of ['pair', 'v', 'r', 'm', 'k']) assert.equal(parse(link.slice(link.indexOf('#') + 1).split('&').filter((x) => !x.startsWith(`${part}=`)).join('&')).bad, true, part);
});
