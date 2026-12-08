// test/relay/pair-link.test.mjs — the relay's pairing link: lib/pair-qr.mjs's pairLink with an
// address of kind `relay`, and the code written so that pairLink carries it intact.
//
// pairLink keeps only the letters and digits of a code and upper-cases them (that is right for
// the enrolment code it was written for). A relay code is 128 random bits, so whatever spells it
// has to come through that unchanged, and the rows here ask it of the real pairLink, not of a copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as P from '../../lib/relay/protocol.mjs';
import * as RS from '../../lib/relay/state.mjs';
import { pairLink as qrPairLink, CODE_KEY } from '../../lib/pair-qr.mjs';
import { qrMatrix } from '../../lib/qr.mjs';

const enc = new TextEncoder();
const frag = (link) => new URLSearchParams(new URL(link).hash.slice(1));
const base = { client_origin: 'https://relay-client.example', url: 'https://relay.example/relay', machine: 'A'.repeat(22), pub: new Uint8Array(32).fill(7), name: 'acme-api' };

test('the code is base32 as RFC 4648 writes it (its own test vectors, without padding)', () => {
  for (const [s, want] of [['', ''], ['f', 'MY'], ['fo', 'MZXQ'], ['foo', 'MZXW6'], ['foob', 'MZXW6YQ'], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI']])
    assert.equal(P.codeText(enc.encode(s)), want, JSON.stringify(s));
});

test('a code reads back as its 16 bytes, and nothing else reads as a code', () => {
  for (let i = 0; i < 300; i++) {
    const b = crypto.randomBytes(16);
    const t = P.codeText(b);
    assert.match(t, /^[A-Z2-7]{26}$/);
    assert.deepEqual(P.codeBytes(t), Uint8Array.from(b));
    assert.deepEqual(P.codeBytes(t.toLowerCase()), Uint8Array.from(b), 'typed in lower case');
  }
  const t = P.codeText(crypto.randomBytes(16));
  assert.equal(P.codeBytes(t.slice(0, 25)), null, 'a character short');
  assert.equal(P.codeBytes(t + 'A'), null, 'a character long');
  assert.equal(P.codeBytes(t.slice(0, 25) + '1'), null, 'a 1 is not base32');
  assert.equal(P.codeBytes(t.slice(0, 24) + '-' + t[25]), null, 'nor is a -');
  // 26 characters are 130 bits; the last two are not the code's, and a second spelling of one
  // code would be a second code that opens the same window.
  const last = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(t[25]);
  assert.equal(P.codeBytes(t.slice(0, 25) + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[last | 1]), null, 'trailing bits set');
  assert.equal(P.codeBytes(null), null);
});

test('the link is pairLink with an address of kind relay: the code under pairLink\'s key, the rest beside it', () => {
  const a = RS.relayAddress(base);
  assert.equal(a.kind, 'relay');
  assert.equal(a.url, base.client_origin);
  for (let i = 0; i < 300; i++) {
    const code = crypto.randomBytes(16);
    const link = RS.pairLink({ ...base, code });
    assert.equal(link, qrPairLink(a, P.codeText(code)), 'the same bytes as pair-qr.mjs makes');
    assert.ok(link.startsWith(`${base.client_origin}/#${CODE_KEY}=`));
    const f = frag(link);
    assert.deepEqual(P.codeBytes(f.get(CODE_KEY)), Uint8Array.from(code), 'the code survives pairLink');
    assert.deepEqual({ v: f.get('v'), r: f.get('r'), m: f.get('m'), k: f.get('k'), n: f.get('n') },
      { v: '1', r: 'relay.example/relay', m: base.machine, k: Buffer.from(base.pub).toString('base64url'), n: 'acme-api' });
  }
  // A test's http:// relay keeps its scheme, so nothing reads it as https.
  assert.equal(frag(RS.pairLink({ ...base, url: 'http://127.0.0.1:9/relay', code: crypto.randomBytes(16) })).get('r'), 'http://127.0.0.1:9/relay');
});

test('why not base64url: pairLink would drop its - and _ and upper-case the rest, and pair nothing', () => {
  // Bytes whose base64url has a lower-case letter, a - and a _.
  const b = Uint8Array.from([0xfb, 0xff, 0xbf, ...Array(13).fill(0x61)]);
  const b64 = Buffer.from(b).toString('base64url');
  assert.match(b64, /[-_]/);
  assert.notEqual(frag(qrPairLink(RS.relayAddress(base), b64)).get(CODE_KEY), b64);
  assert.equal(frag(qrPairLink(RS.relayAddress(base), P.codeText(b))).get(CODE_KEY), P.codeText(b));
});

test('the longest link a pairing window makes still fits a QR', () => {
  // 63-character labels (a DNS label's most) in both hosts, a port, and the 32-character name
  // relayOpenPair allows, spaces included.
  const host = (s) => `${s.repeat(63)}.example`;
  const link = RS.pairLink({ client_origin: `https://${host('c')}`, url: `https://${host('r')}:8443/relay`, machine: 'Z'.repeat(22),
    pub: new Uint8Array(32).fill(255), name: 'a b c d e f g h i j k l m n o p ', code: crypto.randomBytes(16) });
  assert.doesNotThrow(() => qrMatrix(link), `${link.length} characters`);
});
