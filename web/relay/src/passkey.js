// web/relay/src/passkey.js — the passkey ceremonies of docs/relay.md §8, with the MACHINE verifying.
//
// The relying party is this app's own host (<client-host>): the machine joined its relay with
// `--client https://<client-host>`, mints its challenges for that rp id, and checks every
// signature itself (bin/fleet-serve.mjs relayHooks register/assert, verifyRegistration and
// verifyAssertion). Nothing here decides whether a passkey is good; it only asks the
// authenticator and carries the answer to the machine inside the tunnel. Each challenge is bound
// to the tunnel it was issued in (its handshake hash), so an answer carried to another session
// is refused there (relay-boot-check.mjs proves it).
//
// User verification is REQUIRED: over the relay the passkey is the factor beside the device key,
// and a touch alone proves only that somebody holds the phone (relay.md §7).
import { b64u } from '../../../lib/relay/tunnel.mjs';

export const available = () => typeof window.PublicKeyCredential === 'function' && !!navigator.credentials;

export class PasskeyError extends Error {
  constructor(code, cause) { super(code); this.code = code; this.cause = cause; }
}
// NotAllowedError is what WebKit says when the call was not made from a tap, and also when the
// person cancelled: either way the app shows its button and waits (the phone client's rule,
// web/src/lock.jsx). Everything else is a failure worth naming.
const wrap = (e) => new PasskeyError(e?.name === 'NotAllowedError' ? 'not_allowed' : e?.name === 'SecurityError' ? 'other_host' : 'failed', e);

// Called with a challenge that is already in hand, so that on a tap nothing awaits the network
// before the authenticator is asked: iOS honours the tap only while it is still current.
export function create({ challenge, rpId, user, label }) {
  return navigator.credentials.create({ publicKey: {
    rp: { id: rpId, name: 'ghostfleet' },
    // The machine's handle for this phone (its serve.json client), and the machine's name as the
    // label the phone's passkey list shows.
    user: { id: new TextEncoder().encode(user.id), name: label, displayName: label },
    challenge: b64u.dec(challenge),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
    attestation: 'none',
    timeout: 120000,
  } }).then((c) => {
    if (!c) throw new PasskeyError('failed');
    return { t: 'register', id: c.id, attestation: b64u.enc(c.response.attestationObject), client_data: b64u.enc(c.response.clientDataJSON) };
  }, (e) => { throw wrap(e); });
}

export function get({ challenge, rpId, allow = [] }) {
  return navigator.credentials.get({ publicKey: {
    challenge: b64u.dec(challenge),
    rpId,
    allowCredentials: allow.map((id) => ({ type: 'public-key', id: b64u.dec(id) })),
    userVerification: 'required',
    timeout: 120000,
  } }).then((c) => {
    if (!c) throw new PasskeyError('failed');
    return { t: 'assert', id: c.id, client_data: b64u.enc(c.response.clientDataJSON),
             authenticator_data: b64u.enc(c.response.authenticatorData), signature: b64u.enc(c.response.signature) };
  }, (e) => { throw wrap(e); });
}
