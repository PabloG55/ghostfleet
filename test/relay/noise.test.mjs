// test/relay/noise.test.mjs — lib/relay/noise.mjs against published vectors, on both backends,
// and the session's own rules: one failure ends it, and nothing the relay replays is accepted.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as N from '../../lib/relay/noise.mjs';
import { defaultBackend } from '../../lib/relay/backend.mjs';
import { VECTORS, runVector, vectorName } from './vectors.mjs';

const node = N.nodeBackend(crypto);
const web = N.webcryptoBackend(globalThis.crypto.subtle);
const webOk = await N.backendWorks(web);
const backends = [node, ...(webOk ? [web] : [])];

test('the vector file holds IK and IKpsk2, from more than one implementation', () => {
  const names = new Set(VECTORS.map((e) => e.vector.protocol_name || e.vector.name));
  assert.ok(names.has('Noise_IK_25519_AESGCM_SHA256'));
  assert.ok(names.has('Noise_IKpsk2_25519_AESGCM_SHA256'));
  assert.ok(new Set(VECTORS.map((e) => e.source.url.split('/')[4])).size >= 3, 'three independent sources');
  // Two transport messages in each direction at least, or a wrong nonce byte order passes: at
  // counter 0 big- and little-endian are the same twelve bytes.
  for (const e of VECTORS) assert.ok(e.vector.messages.length >= 4, vectorName(e));
  assert.ok(VECTORS.some((e) => e.vector.messages.length >= 6), 'some vector reaches counter 1 in both directions');
});

for (const be of backends) {
  for (const e of VECTORS) {
    test(`${vectorName(e)} on ${be.name}`, async () => {
      assert.ok((await runVector(N, be, e.vector)) >= 4);
    });
  }
}

test('node\'s WebCrypto backend is tested too, where this node has X25519 in subtle', { skip: webOk ? false : 'no X25519 in this node\'s crypto.subtle: defaultBackend falls back to node:crypto' }, async () => {
  assert.equal((await defaultBackend()).name, 'webcrypto');
});

// A real handshake with fresh keys, as the relay will run it, for the session rules below.
async function pair(be = node, { pattern = 'IK', psk = null, rpsk = null, prologue = N.prologueFor('m1'), rprologue = prologue } = {}) {
  const phone = await be.generateKeyPair(), machine = await be.generateKeyPair();
  const ini = await N.Handshake.create({ backend: be, pattern, initiator: true, prologue, s: phone, rs: machine.pub, psk });
  const rsp = await N.Handshake.create({ backend: be, pattern, initiator: false, prologue: rprologue, s: machine, psk: rpsk ?? psk });
  return { phone, machine, ini, rsp };
}
async function finish(p) {
  const m0 = await p.ini.writeMessage();
  await p.rsp.readMessage(m0);
  const m1 = await p.rsp.writeMessage();
  await p.ini.readMessage(m1);
  return { a: p.ini.result, b: p.rsp.result, m0, m1 };
}
const bytes = (s) => new TextEncoder().encode(s);

test('the relay\'s handshake is 96 bytes then 48, the same for pairing and for a session', async () => {
  const a = await finish(await pair());
  assert.equal(a.m0.length, 96); assert.equal(a.m1.length, 48);
  const psk = crypto.randomBytes(32);
  const b = await finish(await pair(node, { pattern: 'IKpsk2', psk }));
  assert.equal(b.m0.length, 96); assert.equal(b.m1.length, 48);
  assert.ok(N.equalBytes(a.a.hash, a.b.hash) && N.equalBytes(b.a.hash, b.b.hash));
});

test('the responder learns the initiator\'s static key from message 0, and only from it', async () => {
  const p = await pair();
  await p.rsp.readMessage(await p.ini.writeMessage());
  assert.ok(N.equalBytes(p.rsp.remoteStatic, p.phone.pub));
});

test('a changed byte, a replay, a reorder and a drop each end the session; the honest order works', async () => {
  const run = async (mangle) => {
    const { a, b } = await finish(await pair());
    const ms = [];
    for (let i = 0; i < 3; i++) ms.push(await a.seal(bytes(`record ${i}`)));
    const got = [];
    try { for (const m of mangle(ms)) got.push(new TextDecoder().decode(await b.open(m))); }
    catch (e) { return { got, err: e.code, after: await b.open(ms[ms.length - 1]).then(() => 'opened', (x) => x.code) }; }
    return { got, err: null };
  };
  assert.deepEqual((await run((m) => m)).got, ['record 0', 'record 1', 'record 2']);
  const flip = await run((m) => { const x = Uint8Array.from(m[1]); x[5] ^= 1; return [m[0], x, m[2]]; });
  assert.deepEqual([flip.got, flip.err, flip.after], [['record 0'], 'decrypt', 'decrypt']);
  const replay = await run((m) => [m[0], m[0], m[1]]);
  assert.deepEqual([replay.got, replay.err, replay.after], [['record 0'], 'decrypt', 'decrypt']);
  const reorder = await run((m) => [m[1], m[0], m[2]]);
  assert.deepEqual([reorder.got, reorder.err], [[], 'decrypt']);
  const drop = await run((m) => [m[0], m[2]]);
  assert.deepEqual([drop.got, drop.err], [['record 0'], 'decrypt']);
});

test('a session message from another session does not open', async () => {
  const one = await finish(await pair()), two = await finish(await pair());
  await assert.rejects(two.b.open(await one.a.seal(bytes('x'))), { code: 'decrypt' });
});

test('a wrong pin fails the phone at message 1 and gives it no session', async () => {
  const be = node;
  const phone = await be.generateKeyPair(), real = await be.generateKeyPair(), other = await be.generateKeyPair();
  const ini = await N.Handshake.create({ backend: be, pattern: 'IK', initiator: true, prologue: N.prologueFor('m'), s: phone, rs: real.pub });
  const rsp = await N.Handshake.create({ backend: be, pattern: 'IK', initiator: false, prologue: N.prologueFor('m'), s: other });
  // The impostor cannot even read message 0: es and ss need the real machine's private key.
  await assert.rejects(rsp.readMessage(await ini.writeMessage()), { code: 'decrypt' });
  assert.equal(ini.result, null);
});

test('a different prologue (another machine id, another version) fails the handshake', async () => {
  const p = await pair(node, { prologue: N.prologueFor('m1'), rprologue: N.prologueFor('m2') });
  await assert.rejects(p.rsp.readMessage(await p.ini.writeMessage()), { code: 'decrypt' });
});

test('IKpsk2 with the wrong code: the machine reads message 0, and the phone cannot read message 1', async () => {
  const p = await pair(node, { pattern: 'IKpsk2', psk: crypto.randomBytes(32), rpsk: crypto.randomBytes(32) });
  await p.rsp.readMessage(await p.ini.writeMessage());       // the psk is not in message 0
  await assert.rejects(p.ini.readMessage(await p.rsp.writeMessage()), { code: 'decrypt' });
});

test('the prologue is the tag, a NUL, then the machine id: the bytes say where the tag ends', async () => {
  // Pinned bytes: the bootstrap will build its own copy, and it has to make these.
  assert.deepEqual([...N.prologueFor('m1')], [...Buffer.from('ghostfleet-relay/1\x00m1')]);
  // An id that starts with a digit is where a bare concatenation reads as a longer tag.
  const p = N.prologueFor('2abcdefghijklmnopqrstu');
  assert.equal(p.indexOf(0), N.PROLOGUE_TAG.length);
  assert.equal(p.lastIndexOf(0), N.PROLOGUE_TAG.length, 'one NUL, at the boundary');
});

test('an IKpsk2 message 0 is not an IK message 0, and the reverse', async () => {
  const psk = crypto.randomBytes(32);
  const be = node;
  const phone = await be.generateKeyPair(), machine = await be.generateKeyPair();
  const pro = N.prologueFor('m');
  const pairing = await N.Handshake.create({ backend: be, pattern: 'IKpsk2', initiator: true, prologue: pro, s: phone, rs: machine.pub, psk });
  const asIK = await N.Handshake.create({ backend: be, pattern: 'IK', initiator: false, prologue: pro, s: machine });
  await assert.rejects(asIK.readMessage(await pairing.writeMessage()), { code: 'decrypt' });
  const session = await N.Handshake.create({ backend: be, pattern: 'IK', initiator: true, prologue: pro, s: phone, rs: machine.pub });
  const asPsk = await N.Handshake.create({ backend: be, pattern: 'IKpsk2', initiator: false, prologue: pro, s: machine, psk });
  await assert.rejects(asPsk.readMessage(await session.writeMessage()), { code: 'decrypt' });
});

test('a low-order point is refused rather than mixed', async () => {
  const p = await pair();
  const m0 = Uint8Array.from(await p.ini.writeMessage());
  m0.fill(0, 0, 32);                                         // e = the all-zero point
  await assert.rejects(p.rsp.readMessage(m0), { code: 'dh' });
});

test('a handshake message cut short, or read out of turn, is refused', async () => {
  const p = await pair();
  const m0 = await p.ini.writeMessage();
  await assert.rejects(p.rsp.readMessage(m0.subarray(0, 95)), { code: 'length' });
  await assert.rejects(p.rsp.readMessage(new Uint8Array(0)), { code: 'length' });
  const q = await pair();
  await assert.rejects(q.ini.readMessage(new Uint8Array(48)), { code: 'state' });
  await assert.rejects(q.rsp.writeMessage(), { code: 'state' });
});

test('concurrent seals get consecutive nonces in the order they were asked for', async () => {
  const { a, b } = await finish(await pair(web.name === 'webcrypto' && webOk ? web : node));
  const ms = await Promise.all([0, 1, 2, 3, 4].map((i) => a.seal(bytes(`r${i}`))));
  for (let i = 0; i < 5; i++) assert.equal(new TextDecoder().decode(await b.open(ms[i])), `r${i}`);
});

test('a record too long for one Noise message is refused before it is sealed', async () => {
  const { a } = await finish(await pair());
  await assert.rejects(a.seal(new Uint8Array(65535 - 15)), { code: 'length' });
  assert.equal((await a.seal(new Uint8Array(65535 - 16))).length, 65535);
});

test('pskFromCode is labelled: the same code is not the same key under another use', async () => {
  const code = crypto.randomBytes(16);
  const k = await N.pskFromCode(node, code);
  assert.equal(k.length, 32);
  assert.notEqual(Buffer.from(k).toString('hex'), crypto.createHash('sha256').update(code).digest('hex'));
  if (webOk) assert.ok(N.equalBytes(k, await N.pskFromCode(web, code)));
});
