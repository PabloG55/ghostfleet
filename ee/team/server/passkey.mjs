// server/passkey.mjs — WebAuthn for the Team server in spaces mode (docs/ghosts-team.md §5):
// a person signs up with a passkey from an invite and signs in with it, and there is no
// password anywhere. Node built-ins only, like the rest of this server.
//
// THE VERIFICATION IS bin/fleet-serve.mjs's, ported rather than imported. That file is the
// phone's server, with its own listeners and its own config, and importing from it would run
// it. The CBOR subset, authData parsing, COSE -> JWK and the signature check are the same
// lines; what differs is that there is ONE relying party here (the host of GFW_PUBLIC_ORIGIN,
// which is what Caddy serves) and that user verification is REQUIRED, not only presence: the
// passkey is the whole sign-in, with no password behind it, so "somebody touched the key" is
// not enough and "the owner unlocked it" is what is asked.
//
// WHAT IS DELIBERATELY NOT VERIFIED: the attestation statement, for fleet-serve's reason. Which
// vendor made the authenticator is not a question anything here asks; whose key it is, is
// answered by the invite the registration came with.
//
// Challenges live in memory: single use, five minutes, and each one names what it may be used
// for (a sign-in, or the sign-up of one invite), so a sign-in challenge cannot finish a sign-up
// and the reverse.
import crypto from 'node:crypto';

export const CHALLENGE_TTL = 300;
const b64u = (b) => Buffer.from(b).toString('base64url');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();

function cborRead(b, r) {
  if (r.i >= b.length) throw new Error('cbor: truncated');
  const ib = b[r.i++], mt = ib >> 5, ai = ib & 31;
  let len;
  if (ai < 24) len = ai;
  else if (ai === 24) len = b[r.i++];
  else if (ai === 25) { len = b.readUInt16BE(r.i); r.i += 2; }
  else if (ai === 26) { len = b.readUInt32BE(r.i); r.i += 4; }
  else if (ai === 27) { len = Number(b.readBigUInt64BE(r.i)); r.i += 8; }
  else throw new Error('cbor: indefinite lengths are not used by WebAuthn');
  switch (mt) {
    case 0: return len;
    case 1: return -1 - len;
    case 2: { if (r.i + len > b.length) throw new Error('cbor: truncated'); const s = b.subarray(r.i, r.i + len); r.i += len; return s; }
    case 3: { if (r.i + len > b.length) throw new Error('cbor: truncated'); const s = b.toString('utf8', r.i, r.i + len); r.i += len; return s; }
    case 4: { if (len > 64) throw new Error('cbor: array too long'); const a = []; for (let k = 0; k < len; k++) a.push(cborRead(b, r)); return a; }
    case 5: { if (len > 64) throw new Error('cbor: map too long'); const m = new Map(); for (let k = 0; k < len; k++) { const key = cborRead(b, r); m.set(key, cborRead(b, r)); } return m; }
    case 6: return cborRead(b, r);
    case 7:
      if (len === 20) return false;
      if (len === 21) return true;
      if (len === 22) return null;
      throw new Error('cbor: unsupported simple/float value');
    default: throw new Error('cbor: bad major type');
  }
}
export function cborDecode(buf) { const r = { i: 0 }; const value = cborRead(buf, r); return { value, end: r.i }; }

// authData: rpIdHash(32) flags(1) signCount(4) [aaguid(16) credIdLen(2) credId COSEKey]
export function parseAuthData(b) {
  if (b.length < 37) throw new Error('authenticatorData too short');
  const out = { rpIdHash: b.subarray(0, 32), flags: b[32], signCount: b.readUInt32BE(33) };
  out.up = !!(out.flags & 0x01); out.uv = !!(out.flags & 0x04); out.at = !!(out.flags & 0x40);
  if (out.at) {
    if (b.length < 55) throw new Error('attested credential data truncated');
    const idLen = b.readUInt16BE(53);
    if (b.length < 55 + idLen) throw new Error('attested credential data truncated');
    out.credId = b.subarray(55, 55 + idLen);
    out.cose = cborDecode(b.subarray(55 + idLen)).value;
  }
  return out;
}
export function coseToJwk(cose) {
  if (!(cose instanceof Map)) throw new Error('credential public key is not a COSE map');
  const g = (k) => cose.get(k);
  const kty = g(1), alg = g(3);
  if (kty === 2) {
    if (g(-1) !== 1) throw new Error('unsupported EC curve (only P-256)');
    return { jwk: { kty: 'EC', crv: 'P-256', x: b64u(g(-2)), y: b64u(g(-3)) }, alg: alg ?? -7 };
  }
  if (kty === 3) return { jwk: { kty: 'RSA', n: b64u(g(-1)), e: b64u(g(-2)) }, alg: alg ?? -257 };
  throw new Error('unsupported key type');
}
// ES256 and RS256: what platform authenticators make, and what navigator.credentials.create
// is asked for (pubKeyCredParams below), in that order of preference.
export const ALGS = [-7, -257];
function verifySig(jwk, alg, data, sig) {
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const v = crypto.createVerify('sha256');
  v.update(data);
  return v.verify(alg === -257 ? { key, padding: crypto.constants.RSA_PKCS1_PADDING } : key, sig);
}
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

// `origin` is GFW_PUBLIC_ORIGIN; the rp id is its host. `clock` returns seconds.
export function createPasskeys({ origin, clock = () => Math.floor(Date.now() / 1000), rpName = 'Ghosts' }) {
  let u;
  try { u = new URL(String(origin || '')); } catch { throw new Error('GFW_PUBLIC_ORIGIN is not an address (https://ghosts.acme.example)'); }
  if (u.origin !== String(origin).replace(/\/+$/, '')) throw new Error('GFW_PUBLIC_ORIGIN is an origin only: scheme, host and port, no path');
  if (u.protocol !== 'https:' && u.hostname !== 'localhost') throw new Error('GFW_PUBLIC_ORIGIN must be https (WebAuthn accepts plain http only on localhost)');
  const ORIGIN = u.origin, RP_ID = u.hostname;
  const rpHash = sha256(RP_ID);
  const challenges = new Map();     // challenge -> { exp, purpose, data }

  function sweep() { const t = clock(); for (const [k, v] of challenges) if (v.exp <= t) challenges.delete(k); }
  function issue(purpose, data = null) {
    sweep();
    const challenge = b64u(crypto.randomBytes(32));
    challenges.set(challenge, { exp: clock() + CHALLENGE_TTL, purpose, data });
    // Unauthenticated to ask for: bound the table rather than let it grow.
    if (challenges.size > 1024) for (const k of challenges.keys()) { challenges.delete(k); if (challenges.size <= 512) break; }
    return challenge;
  }
  // Consumed whatever happens next: a replayed ceremony is exactly what a copy of the traffic
  // would send, so a challenge is never good twice, not even after a refusal.
  function take(challenge, purpose) {
    const c = challenges.get(challenge);
    if (!c) return null;
    challenges.delete(challenge);
    if (c.exp <= clock() || c.purpose !== purpose) return null;
    return c;
  }

  function clientData(raw, type, purpose) {
    let cd;
    try { cd = JSON.parse(raw.toString('utf8')); } catch { return { error: 'clientDataJSON is not JSON' }; }
    if (!cd || cd.type !== type) return { error: `clientData type is not ${type}` };
    if (cd.origin !== ORIGIN) return { error: 'the passkey was used on another address than this server\'s' };
    if (cd.crossOrigin === true) return { error: 'cross-origin ceremony refused' };
    if (typeof cd.challenge !== 'string') return { error: 'no challenge in clientDataJSON' };
    const ch = take(cd.challenge, purpose);
    if (!ch) return { error: 'that challenge was not issued here, has expired, or was already used' };
    return { ch };
  }
  const buf = (s) => Buffer.from(String(s || ''), 'base64url');

  return {
    rpId: RP_ID, origin: ORIGIN,
    // What navigator.credentials.create() is given. `purpose` binds the challenge to one invite.
    creation({ purpose, userHandle, name, displayName, exclude = [] }) {
      return {
        challenge: issue(purpose, { userHandle }), rp: { id: RP_ID, name: rpName },
        user: { id: userHandle, name, displayName },
        pubKeyCredParams: ALGS.map(alg => ({ type: 'public-key', alg })),
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        attestation: 'none', timeout: CHALLENGE_TTL * 1000,
        excludeCredentials: exclude.map(id => ({ type: 'public-key', id })),
      };
    },
    // What navigator.credentials.get() is given: no credential list, so the authenticator offers
    // the passkeys it holds for this rp id and nobody types a name.
    // For something that a sign-in is not enough for, `purpose` names it, and `ids` are the person's
    // own passkeys: the answer to one purpose is refused for another.
    request(purpose = 'signin', ids = []) {
      return { challenge: issue(purpose), rpId: RP_ID, userVerification: 'required', timeout: CHALLENGE_TTL * 1000, allowCredentials: ids.map(id => ({ type: 'public-key', id })) };
    },
    // body: {id, client_data, attestation} (base64url). Returns {cred, userHandle} or {error}.
    verifyRegistration(body, purpose) {
      for (const k of ['id', 'client_data', 'attestation'])
        if (typeof body?.[k] !== 'string' || !body[k]) return { error: `registration is missing '${k}'` };
      const raw = buf(body.client_data);
      const cd = clientData(raw, 'webauthn.create', purpose);
      if (cd.error) return cd;
      let ad, key;
      try {
        const { value } = cborDecode(buf(body.attestation));
        const authData = value instanceof Map ? value.get('authData') : null;
        if (!Buffer.isBuffer(authData)) return { error: 'attestationObject has no authData' };
        ad = parseAuthData(authData);
        if (!ad.at || !ad.cose) return { error: 'no attested credential data' };
        key = coseToJwk(ad.cose);
      } catch (e) { return { error: `attestation could not be parsed: ${e.message}` }; }
      if (!same(ad.rpIdHash, rpHash)) return { error: 'the passkey was made for another site than this server\'s' };
      if (!ad.up) return { error: 'user-presence flag is not set' };
      if (!ad.uv) return { error: 'the passkey did not verify its owner (fingerprint, face or device PIN)' };
      if (!ALGS.includes(key.alg)) return { error: 'algorithm not supported (ES256 or RS256)' };
      if (b64u(ad.credId) !== body.id) return { error: "the credential id does not match the authenticator's own" };
      return { cred: { id: b64u(ad.credId), jwk: key.jwk, alg: key.alg, counter: ad.signCount, rp: RP_ID }, userHandle: cd.ch.data?.userHandle || null };
    },
    // body: {id, client_data, authenticator_data, signature, user_handle?}. `find(credId)` gives
    // the stored credential or null. On success the counter is advanced IN the returned cred;
    // the caller saves it.
    verifyAssertion(body, find, purpose = 'signin') {
      for (const k of ['id', 'client_data', 'authenticator_data', 'signature'])
        if (typeof body?.[k] !== 'string' || !body[k]) return { error: `assertion is missing '${k}'` };
      const cred = find(body.id);
      if (!cred) return { error: 'that passkey is not known here' };
      if (!ALGS.includes(cred.alg)) return { error: 'credential algorithm not supported' };
      if (cred.rp !== RP_ID) return { error: 'that passkey was made for another address' };
      if (body.user_handle && cred.handle && body.user_handle !== cred.handle) return { error: 'the passkey answered for another person' };
      const raw = buf(body.client_data);
      const cd = clientData(raw, 'webauthn.get', purpose);
      if (cd.error) return cd;
      const adRaw = buf(body.authenticator_data);
      let ad;
      try { ad = parseAuthData(adRaw); } catch (e) { return { error: e.message }; }
      if (!same(ad.rpIdHash, rpHash)) return { error: 'the authenticator signed for another site than this server\'s' };
      if (!ad.up) return { error: 'user-presence flag is not set' };
      if (!ad.uv) return { error: 'the passkey did not verify its owner (fingerprint, face or device PIN)' };
      let ok = false;
      try { ok = verifySig(cred.jwk, cred.alg, Buffer.concat([adRaw, sha256(raw)]), buf(body.signature)); }
      catch { return { error: 'signature check failed' }; }
      if (!ok) return { error: 'signature does not verify' };
      // A counter that goes backwards (or stands still) means two authenticators answer for one
      // credential: a clone. Synced passkeys keep it at zero, and WebAuthn says to skip the check
      // then rather than lock the person out.
      if (ad.signCount > 0 || cred.counter > 0) {
        if (ad.signCount <= cred.counter) return { error: 'the passkey\'s signature counter went backwards (a copied credential?)' };
        cred.counter = ad.signCount;
      }
      return { cred };
    },
  };
}
