// Passkeys for spaces mode (server/passkey.mjs), against a software authenticator that builds the
// same CBOR, authData and signatures a phone does (helpers/webauthn-soft.mjs). Each refusal row
// changes ONE thing from a ceremony the first row shows passing, so a refusal cannot be a
// ceremony that was broken some other way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPasskeys, CHALLENGE_TTL } from '../server/passkey.mjs';
import { authenticator } from './helpers/webauthn-soft.mjs';

const ORIGIN = 'https://ghosts.acme.example';
function rig() {
  let now = 1_800_000_000;
  const keys = createPasskeys({ origin: ORIGIN, clock: () => now });
  const creds = {};
  const register = (auth, over = {}) => {
    const o = keys.creation({ purpose: 'join:abc', userHandle: 'h-1', name: 'Sam Rivera', displayName: 'Sam Rivera' });
    const v = keys.verifyRegistration(auth.create(o, { origin: ORIGIN, ...over }), over.purpose || 'join:abc');
    if (v.cred) creds[v.cred.id] = { ...v.cred, user: 'sam-rivera', handle: v.userHandle };
    return v;
  };
  const signIn = (auth, over = {}) => keys.verifyAssertion(auth.get(keys.request(), { origin: ORIGIN, ...over }), (id) => creds[id] || null);
  return { keys, creds, register, signIn, tick: (s) => { now += s; } };
}

test('ES256: a passkey registers, signs in, and its counter moves forward', () => {
  const r = rig(), a = authenticator();
  const reg = r.register(a);
  assert.equal(reg.error, undefined, reg.error);
  assert.equal(reg.cred.alg, -7);
  assert.equal(reg.cred.rp, 'ghosts.acme.example');
  assert.equal(reg.userHandle, 'h-1');
  const one = r.signIn(a);
  assert.equal(one.error, undefined, one.error);
  assert.equal(r.creds[a.id].counter, 1);
  assert.equal(r.signIn(a).error, undefined);
  assert.equal(r.creds[a.id].counter, 2);
});

test('RS256 registers and signs in too', () => {
  const r = rig(), a = authenticator({ alg: -257 });
  assert.equal(r.register(a).error, undefined);
  assert.equal(r.signIn(a).error, undefined);
});

test('the options ask for user verification, a resident key, and ES256 before RS256', () => {
  const { keys } = rig();
  const c = keys.creation({ purpose: 'join:x', userHandle: 'h', name: 'n', displayName: 'n' });
  assert.equal(c.rp.id, 'ghosts.acme.example');
  assert.equal(c.authenticatorSelection.userVerification, 'required');
  assert.equal(c.authenticatorSelection.residentKey, 'required');
  assert.deepEqual(c.pubKeyCredParams.map(p => p.alg), [-7, -257]);
  const g = keys.request();
  assert.equal(g.userVerification, 'required');
  assert.deepEqual(g.allowCredentials, [], 'a discoverable sign-in names no credential');
});

test('another origin is refused, at sign-up and at sign-in', () => {
  const r = rig(), a = authenticator();
  assert.match(r.register(a, { origin: 'https://ghosts.acme.example.evil.example' }).error, /another address/);
  assert.equal(r.register(a).error, undefined);
  assert.match(r.signIn(a, { origin: 'http://ghosts.acme.example' }).error, /another address/);
});

test('a passkey made for another rp id is refused, at sign-up and at sign-in', () => {
  const r = rig(), a = authenticator();
  assert.match(r.register(a, { rpId: 'acme.example' }).error, /another site/);
  assert.equal(r.register(a).error, undefined);
  assert.match(r.signIn(a, { rpId: 'evil.example' }).error, /another site/);
});

test('a challenge is good once, and for five minutes', () => {
  const r = rig(), a = authenticator();
  assert.equal(r.register(a).error, undefined);
  const opts = r.keys.request();
  const first = a.get(opts, { origin: ORIGIN });
  assert.equal(r.keys.verifyAssertion(first, id => r.creds[id]).error, undefined);
  const again = a.get(opts, { origin: ORIGIN });          // a fresh signature over the SAME challenge
  assert.match(r.keys.verifyAssertion(again, id => r.creds[id]).error, /already used|not issued|expired/);

  const late = r.keys.request();
  r.tick(CHALLENGE_TTL + 1);
  assert.match(r.keys.verifyAssertion(a.get(late, { origin: ORIGIN }), id => r.creds[id]).error, /expired|not issued/);
  const inTime = r.keys.request();
  r.tick(CHALLENGE_TTL - 5);
  assert.equal(r.keys.verifyAssertion(a.get(inTime, { origin: ORIGIN }), id => r.creds[id]).error, undefined);
});

test("a challenge is good only for what it was issued for", () => {
  const r = rig(), a = authenticator();
  // Issued for one invite, used for another.
  assert.match(r.register(a, { purpose: 'join:other' }).error, /not issued|already used|expired/);
  // A sign-in challenge cannot finish a sign-up.
  const b = authenticator();
  const g = r.keys.request();
  const forged = b.create({ challenge: g.challenge, rp: { id: 'ghosts.acme.example' }, user: { id: 'h' } }, { origin: ORIGIN });
  assert.match(r.keys.verifyRegistration(forged, 'join:abc').error, /not issued|already used|expired/);
});

test('a signature counter that goes backwards or stands still is refused', () => {
  const r = rig(), a = authenticator();
  assert.equal(r.register(a).error, undefined);
  assert.equal(r.signIn(a, { count: 5 }).error, undefined);
  assert.equal(r.creds[a.id].counter, 5);
  assert.match(r.signIn(a, { count: 3 }).error, /counter/);
  assert.match(r.signIn(a, { count: 5 }).error, /counter/);
  assert.equal(r.creds[a.id].counter, 5, 'a refused assertion does not move the stored counter');
  assert.equal(r.signIn(a, { count: 6 }).error, undefined);
});

test('a synced passkey that always says 0 is not locked out', () => {
  const r = rig(), a = authenticator();
  assert.equal(r.register(a).error, undefined);
  assert.equal(r.signIn(a, { count: 0 }).error, undefined);
  assert.equal(r.signIn(a, { count: 0 }).error, undefined);
});

test('presence without verification is refused: the passkey is the whole sign-in', () => {
  const r = rig();
  assert.match(r.register(authenticator({ uv: false })).error, /verify its owner/);
  const a = authenticator();
  assert.equal(r.register(a).error, undefined);
  const noUv = authenticator({ uv: false });
  // Same credential id and key are not reachable from another authenticator, so sign with a
  // registered one and clear the UV bit in its authData: the signature no longer matches either,
  // and the flags are checked first.
  const opts = r.keys.request();
  const body = a.get(opts, { origin: ORIGIN });
  const ad = Buffer.from(body.authenticator_data, 'base64url'); ad[32] &= ~0x04;
  body.authenticator_data = ad.toString('base64url');
  assert.match(r.keys.verifyAssertion(body, id => r.creds[id]).error, /verify its owner/);
  assert.ok(noUv);
});

test('a forged signature, an unknown credential and a cross-origin frame are refused', () => {
  const r = rig(), a = authenticator();
  assert.equal(r.register(a).error, undefined);
  const body = a.get(r.keys.request(), { origin: ORIGIN });
  const sig = Buffer.from(body.signature, 'base64url'); sig[sig.length - 1] ^= 1;
  assert.match(r.keys.verifyAssertion({ ...body, signature: sig.toString('base64url') }, id => r.creds[id]).error, /signature/);
  assert.match(r.signIn(authenticator()).error, /not known/);
  assert.match(r.signIn(a, { clientExtra: { crossOrigin: true } }).error, /cross-origin/);
});

test('the public address must be an https origin (http only on localhost)', () => {
  assert.throws(() => createPasskeys({ origin: 'http://ghosts.acme.example' }), /https/);
  assert.throws(() => createPasskeys({ origin: 'https://ghosts.acme.example/app' }), /origin only/);
  assert.throws(() => createPasskeys({ origin: '' }), /not an address/);
  assert.equal(createPasskeys({ origin: 'http://localhost:8790' }).rpId, 'localhost');
});
