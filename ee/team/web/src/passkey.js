// The two WebAuthn ceremonies of spaces mode, from the browser's side: a passkey made when an
// invite is used, and a passkey asked for at sign-in. server/passkey.mjs makes the options and
// checks the answers; every byte field travels as base64url, both ways, under the names it uses.
//
// Nothing here decides anything. The server issued the challenge, will refuse an answer for
// another origin or rp id, and counts the signatures; this file only moves bytes between the
// server's JSON and the browser's ArrayBuffers.

const enc = (buf) => {
  let s = '';
  for (const x of new Uint8Array(buf)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const dec = (str) => {
  const s = atob(String(str).replace(/-/g, '+').replace(/_/g, '/'));
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
};
const ids = (list) => (list || []).map(c => ({ ...c, id: dec(c.id) }));

// A browser without WebAuthn, or a page over plain http that is not localhost, has no
// navigator.credentials to ask: the screens say so instead of offering a button that cannot work.
export const canPasskey = () => typeof window !== 'undefined' && window.isSecureContext === true
  && typeof window.PublicKeyCredential === 'function' && !!navigator.credentials;

export async function createPasskey(o) {
  const cred = await navigator.credentials.create({ publicKey: {
    ...o, challenge: dec(o.challenge), user: { ...o.user, id: dec(o.user.id) }, excludeCredentials: ids(o.excludeCredentials),
  } });
  return { id: cred.id, client_data: enc(cred.response.clientDataJSON), attestation: enc(cred.response.attestationObject) };
}

export async function getPasskey(o) {
  const cred = await navigator.credentials.get({ publicKey: { ...o, challenge: dec(o.challenge), allowCredentials: ids(o.allowCredentials) } });
  const r = cred.response;
  return { id: cred.id, client_data: enc(r.clientDataJSON), authenticator_data: enc(r.authenticatorData),
           signature: enc(r.signature), user_handle: r.userHandle ? enc(r.userHandle) : null };
}

// What a refused ceremony means to the person: they closed the prompt or it timed out (the
// browser does not say which, on purpose), or this device already holds a passkey for them.
export function passkeyWords(e, t) {
  if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return t('spaces.passkey.cancelled');
  if (e?.name === 'InvalidStateError') return t('spaces.passkey.exists');
  return e?.message || String(e);
}
