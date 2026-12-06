// A software authenticator for the passkey rows: a real ES256 (or RS256) key made here, and the
// real WebAuthn structures a browser would hand the server, signed with it. Nothing is mocked on
// the server's side: it parses CBOR, checks the origin, the rp id hash, the flags, the counter
// and the signature exactly as it would for a phone.
import crypto from 'node:crypto';

const b64u = (b) => Buffer.from(b).toString('base64url');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();

// The CBOR WebAuthn uses: unsigned and negative ints, byte and text strings, maps.
function head(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
  const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
}
export function cbor(v) {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const s = Buffer.from(v, 'utf8'); return Buffer.concat([head(3, s.length), s]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  if (v && typeof v === 'object') return cbor(new Map(Object.entries(v)));
  throw new Error(`cbor: cannot encode ${typeof v}`);
}

export function authenticator({ alg = -7, uv = true, up = true } = {}) {
  const { privateKey, publicKey } = alg === -257
    ? crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
    : crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = crypto.randomBytes(32);
  let counter = 0, handle = null;
  const cose = alg === -257
    ? new Map([[1, 3], [3, -257], [-1, Buffer.from(jwk.n, 'base64url')], [-2, Buffer.from(jwk.e, 'base64url')]])
    : new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]);
  const flags = (extra) => (up ? 0x01 : 0) | (uv ? 0x04 : 0) | extra;
  const authData = (rpId, count, attested) => {
    const c = Buffer.alloc(4); c.writeUInt32BE(count >>> 0);
    const base = Buffer.concat([sha256(rpId), Buffer.from([flags(attested ? 0x40 : 0)]), c]);
    if (!attested) return base;
    const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
    return Buffer.concat([base, Buffer.alloc(16), len, credId, cbor(cose)]);
  };
  const clientData = (type, challenge, origin, extra = {}) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...extra }));
  const signer = (data) => crypto.sign('sha256', data, alg === -257 ? { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING } : privateKey);
  return {
    id: b64u(credId),
    get counter() { return counter; }, set counter(n) { counter = n; },
    // navigator.credentials.create(), answered. `rpId` and `origin` default to the options'.
    create(options, { origin, rpId = options.rp.id, clientExtra } = {}) {
      handle = options.user.id;
      const cd = clientData('webauthn.create', options.challenge, origin, clientExtra);
      const att = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData(rpId, counter, true)]]));
      return { id: b64u(credId), client_data: b64u(cd), attestation: b64u(att) };
    },
    // navigator.credentials.get(), answered. Each call advances the counter unless `count` says.
    get(options, { origin, rpId = options.rpId, count, clientExtra } = {}) {
      if (count === undefined) counter += 1; else counter = count;
      const ad = authData(rpId, counter, false);
      const cd = clientData('webauthn.get', options.challenge, origin, clientExtra);
      return { id: b64u(credId), client_data: b64u(cd), authenticator_data: b64u(ad),
               signature: b64u(signer(Buffer.concat([ad, sha256(cd)]))), user_handle: handle };
    },
  };
}
