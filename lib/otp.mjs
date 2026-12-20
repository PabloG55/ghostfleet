// lib/otp.mjs — ONE-TIME CODES MADE HERE: TOTP (RFC 6238) on HOTP (RFC 4226), the otpauth:// URI
// an authenticator app's QR code carries, and the base32 (RFC 4648) its seed is written in.
//
// A sign-in's TOTP seed is a secret ref (lib/ghost-signins.mjs), resolved at fill time and turned
// into a code here, on this machine; the seed never leaves the process that resolved it. The
// defaults are the ones every authenticator assumes when a URI says nothing: 30 s, 6 digits, SHA-1.
//
// Node builtins only.
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const ALGORITHMS = ['SHA1', 'SHA256', 'SHA512'];
// The shortest seed taken: 80 bits, what most services issue. RFC 4226 asks for 128; a shorter
// one is refused, which is also what keeps a seed from ever reading as a code (codeOrSeed).
export const MIN_SEED_BYTES = 10;

const fail = (text) => Object.assign(new Error(text), { status: 400 });

// Base32 as authenticators write it: case and spaces do not matter, `=` padding is optional.
export function base32Decode(text) {
  if (typeof text !== 'string') throw fail('a seed is base32 text');
  const s = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw fail('a seed is base32: the letters A to Z and the digits 2 to 7');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}
export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

const algo = (a) => {
  const n = String(a || 'SHA1').toUpperCase().replace(/-/g, '');
  if (!ALGORITHMS.includes(n)) throw fail(`the algorithm is one of ${ALGORITHMS.join(', ')}`);
  return n;
};
const keyOf = (key) => (Buffer.isBuffer(key) ? key : base32Decode(key));

// RFC 4226 §5.3: the HMAC of the 8-byte counter, its dynamic truncation, and the low digits.
export function hotp(key, counter, { digits = 6, algorithm = 'SHA1' } = {}) {
  if (!Number.isInteger(digits) || digits < 6 || digits > 10) throw fail('a code is 6 to 10 digits');
  const c = Buffer.alloc(8);
  c.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac(algo(algorithm).toLowerCase(), keyOf(key)).update(c).digest();
  const o = h[h.length - 1] & 0x0f;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

// RFC 6238 §4: the counter is the number of whole periods since the epoch. `now` is milliseconds.
export function totp(key, { period = 30, digits = 6, algorithm = 'SHA1', now = Date.now() } = {}) {
  if (!Number.isInteger(period) || period < 1 || period > 300) throw fail('a period is 1 to 300 seconds');
  return hotp(key, Math.floor(now / 1000 / period), { digits, algorithm });
}

// otpauth://totp/<issuer>:<account>?secret=…&issuer=…&algorithm=…&digits=…&period=…
// (the format authenticator apps read from a QR code). HOTP is refused: a counter that has to be
// kept in step is a different thing to fill, and no sign-in here asks for one.
export function parseOtpauth(uri) {
  let u;
  try { u = new URL(String(uri)); } catch { throw fail('that is not an otpauth:// address'); }
  if (u.protocol !== 'otpauth:') throw fail('that is not an otpauth:// address');
  if (u.hostname.toLowerCase() !== 'totp') throw fail('only time-based codes (otpauth://totp/…) are taken');
  const q = u.searchParams;
  const secret = (q.get('secret') || '').replace(/[\s=]/g, '').toUpperCase();
  if (!secret) throw fail('the otpauth:// address has no secret');
  if (base32Decode(secret).length < MIN_SEED_BYTES) throw fail(`a seed is at least ${MIN_SEED_BYTES * 8} bits (16 base32 letters)`);
  const int = (name, dflt, lo, hi) => {
    if (!q.has(name)) return dflt;
    const n = Number(q.get(name));
    if (!Number.isInteger(n) || n < lo || n > hi) throw fail(`${name} in the otpauth:// address is ${lo} to ${hi}`);
    return n;
  };
  const label = decodeURIComponent(u.pathname.replace(/^\//, ''));
  return { secret, period: int('period', 30, 1, 300), digits: int('digits', 6, 6, 10), algorithm: algo(q.get('algorithm') || 'SHA1'),
           issuer: q.get('issuer') || (label.includes(':') ? label.split(':')[0] : ''), label };
}

// A seed as the owner pastes it: an otpauth:// address, or the bare base32 text a site shows
// under its QR code. Validated whole, so a typo is refused when it is saved, not at a sign-in.
export function seedOf(text) {
  const s = String(text || '').trim();
  if (/^otpauth:/i.test(s)) return parseOtpauth(s);
  const key = base32Decode(s);
  if (key.length < MIN_SEED_BYTES) throw fail(`a seed is at least ${MIN_SEED_BYTES * 8} bits (16 base32 letters)`);
  return { secret: base32Encode(key), period: 30, digits: 6, algorithm: 'SHA1', issuer: '', label: '' };
}

// What a source hands back for a TOTP ref: a code it made itself (Bitwarden's `bw get totp`,
// 1Password's `?attribute=otp`), or a seed for this to make one from. A code is 6–10 digits; a
// seed is an otpauth:// address or at least 16 base32 letters, so the two never read alike.
export function codeOrSeed(text, now = Date.now()) {
  const s = String(text || '').trim();
  if (/^\d{6,10}$/.test(s)) return s;
  const seed = seedOf(s);
  return totp(seed.secret, { period: seed.period, digits: seed.digits, algorithm: seed.algorithm, now });
}
