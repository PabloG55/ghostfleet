// test/relay/noise-mutants.test.mjs — the vectors, watched going red.
//
// Each row below is one fault that a port of Noise has been known to ship with, applied as a text
// change to a COPY of lib/relay/noise.mjs. The copy is imported and run through every vector, and
// the row passes only when some vector FAILS on it. So a green noise.test.mjs means something: a
// wrong nonce, a reused key or a missing MixKey cannot pass the vectors, because this file shows
// each of them failing them.
//
// The search text must occur exactly once in the real file. When the real file changes shape,
// the row fails and names the text it could not find, instead of quietly mutating nothing and
// "catching" a fault that was never introduced.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NOISE_SRC, VECTORS, runVector, vectorName } from './vectors.mjs';

const SRC = fs.readFileSync(NOISE_SRC, 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-noise-mutants-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// [what it is, which of the three questions it answers, search, replacement, which vectors must fail]
const MUTANTS = [
  ['the nonce counter written little-endian (ChaChaPoly\'s order)', 'wrong nonce',
    'setBigUint64(4, n, false)', 'setBigUint64(4, n, true)', 'any'],
  ['the nonce written in the first eight bytes instead of the last eight', 'wrong nonce',
    'setBigUint64(4, n, false)', 'setBigUint64(0, n, false)', 'any'],
  ['the sending counter never advances: one key, one nonce, every message', 'reused key',
    "    const iv = aesgcmNonce(this.n);\n    this.n += 1n;\n", "    const iv = aesgcmNonce(this.n);\n", 'any'],
  ['the receiving counter never advances', 'wrong nonce',
    "    // Only a message that authenticated moves the counter (§5.1): a forged one changes nothing.\n    this.n += 1n;\n", '', 'any'],
  ['initiator and responder split the keys the same way round', 'reused key',
    'this.initiator ? [c1, c2] : [c2, c1]', '[c1, c2]', 'any'],
  ['one key for both directions', 'reused key',
    'this.initiator ? [c1, c2] : [c2, c1]', 'this.initiator ? [c1, c1] : [c1, c1]', 'any'],
  ['the handshake hash left out of the AEAD\'s associated data', 'missing MixHash',
    'const ct = await this.cs.encryptWithAd(this.h, pt);', 'const ct = await this.cs.encryptWithAd(new Uint8Array(0), pt);', 'any'],
  ['the ciphertext not mixed into h after it is sent', 'missing MixHash',
    "    const ct = await this.cs.encryptWithAd(this.h, pt);\n    await this.mixHash(ct);\n", "    const ct = await this.cs.encryptWithAd(this.h, pt);\n", 'any'],
  ['es not mixed into the key', 'missing MixKey',
    "case 'es': return this.ss.mixKey(", "case 'es': return void (", 'any'],
  ['ss not mixed into the key', 'missing MixKey',
    "case 'ss': return this.ss.mixKey(", "case 'ss': return void (", 'any'],
  ['ee not mixed into the key: no forward secrecy', 'missing MixKey',
    "case 'ee': return this.ss.mixKey(", "case 'ee': return void (", 'any'],
  ['se not mixed into the key', 'missing MixKey',
    "case 'se': return this.ss.mixKey(", "case 'se': return void (", 'any'],
  ['the sending side does not mix e into the key in a psk handshake', 'missing MixKey',
    '        if (this.psk) await this.ss.mixKey(this.e.pub);\n', '', 'IKpsk2'],
  ['the reading side does not mix e into the key in a psk handshake', 'missing MixKey',
    '        if (this.psk) await this.ss.mixKey(this.re);\n', '', 'IKpsk2'],
  ['the psk mixed with MixKey instead of MixKeyAndHash', 'missing MixHash',
    "case 'psk': return this.ss.mixKeyAndHash(this.psk);", "case 'psk': return this.ss.mixKey(this.psk);", 'IKpsk2'],
  ['the psk never mixed at all', 'missing MixKey',
    "case 'psk': return this.ss.mixKeyAndHash(this.psk);", "case 'psk': return;", 'IKpsk2'],
  ['the prologue not mixed into h', 'missing MixHash',
    '    await this.ss.mixHash(prologue);\n', '', 'any'],
  ['the pre-message static key not mixed into h', 'missing MixHash',
    '    await this.ss.mixHash(initiator ? rs : s.pub);\n', '', 'any'],
  ['the protocol name hashed though it fits in h', 'wrong protocol',
    'if (name.length <= HASHLEN) {', 'if (false) {', 'any'],
  ['HKDF\'s two outputs swapped', 'reused key',
    'if (outputs === 2) return [o1, o2];', 'if (outputs === 2) return [o2, o1];', 'any'],
  ['HKDF\'s second output not chained from the first', 'wrong KDF',
    'const o2 = await be.hmac(tk, concat(o1, Uint8Array.of(0x02)));', 'const o2 = await be.hmac(tk, Uint8Array.of(0x02));', 'any'],
];

let n = 0;
async function load(src) {
  const f = path.join(dir, `noise-${++n}.mjs`);
  fs.writeFileSync(f, src);
  return import(pathToFileURL(f).href);
}

test('the unmutated copy passes every vector (so a failure below is the fault, not the copying)', async () => {
  const N = await load(SRC);
  for (const e of VECTORS) await runVector(N, N.nodeBackend(crypto), e.vector);
});

for (const [what, catches, from, to, which] of MUTANTS) {
  test(`caught: ${what} [${catches}]`, async () => {
    const at = SRC.split(from).length - 1;
    assert.equal(at, 1, `the text this row breaks occurs ${at} times in lib/relay/noise.mjs, not once: ${JSON.stringify(from)}`);
    const N = await load(SRC.replace(from, to));
    const failed = [];
    for (const e of VECTORS) {
      try { await runVector(N, N.nodeBackend(crypto), e.vector); }
      catch (err) { failed.push(`${vectorName(e)}: ${err.message.split('\n')[0]}`); }
    }
    if (which === 'any') assert.ok(failed.length > 0, 'no vector failed with this fault in place');
    else assert.ok(failed.some((f) => f.startsWith(`Noise_${which}_`)), `no ${which} vector failed with this fault in place`);
  });
}
