// lib/relay/protocol.mjs — what the relay itself reads: the machine link's frames, the phone's
// first frame and the relay's answers, and the text a machine signs to sign in (docs/relay.md
// §5.1-§5.3). The machine, the relay and the suite's test router all speak it from here, so there
// is one definition of a frame and the three cannot drift apart.
//
// THE RELAY PARSES AS LITTLE AS THIS. A frame is a type, a stream id and a payload it copies
// without reading; every byte it parses is a byte it could get wrong, and nothing it could parse
// would be trusted by either end anyway (relay.md §5.3).
const enc = new TextEncoder();

export const PATH_MACHINE = '/relay/v1/machine';
export const PATH_PHONE = '/relay/v1/phone';
export const LINK_TAG = 'ghostfleet-relay-link/1';
export const PROTOCOL_V = 1;

export const OPEN = 1, DATA = 2, CLOSE = 3;
export const HEADER = 5;
export const MAX_NOISE = 65535;
export const MAX_FRAME = HEADER + MAX_NOISE;               // 65,540 (relay.md §10)
// Why a stream closed, the one byte a CLOSE carries (relay.md §5.3).
export const WHY = Object.freeze({
  phone_left: 1, machine_closed: 2, idle: 3, slow_reader: 4, limit: 5, replaced: 6, protocol: 7, relay_stopping: 8,
});
export const WHY_NAME = Object.freeze(Object.fromEntries(Object.entries(WHY).map(([k, v]) => [v, k])));

export function frame(type, stream, payload = null) {
  const p = payload || new Uint8Array(0);
  if (p.length > MAX_NOISE) throw new Error(`a frame carries at most ${MAX_NOISE} bytes`);
  const out = new Uint8Array(HEADER + p.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, stream >>> 0, false);
  out.set(p, HEADER);
  return out;
}
export const closeFrame = (stream, why) => frame(CLOSE, stream, Uint8Array.of(WHY[why] || WHY.protocol));

// null for anything that is not a well-formed frame; the caller closes the link.
export function parseFrame(buf) {
  if (!(buf instanceof Uint8Array) || buf.length < HEADER || buf.length > MAX_FRAME) return null;
  const type = buf[0];
  const stream = new DataView(buf.buffer, buf.byteOffset, buf.length).getUint32(1, false);
  const payload = buf.subarray(HEADER);
  if (type === OPEN) return payload.length === 0 ? { type, stream, payload } : null;
  if (type === DATA) return payload.length > 0 ? { type, stream, payload } : null;
  if (type === CLOSE) return payload.length === 1 ? { type, stream, why: WHY_NAME[payload[0]] || 'protocol' } : null;
  return null;
}

// What a machine's link key signs: the tag, the relay's URL as the machine has it configured, and
// the relay's challenge. The URL is in it so a signature made for one relay cannot be replayed at
// another; the challenge is fresh each time, so one cannot be replayed at the same relay.
export function linkMessage(relayUrl, challenge) {
  const u = enc.encode(normalizeRelayUrl(relayUrl));
  const t = enc.encode(LINK_TAG);
  const out = new Uint8Array(t.length + 1 + u.length + 1 + challenge.length);
  out.set(t, 0); out[t.length] = 0;
  out.set(u, t.length + 1); out[t.length + 1 + u.length] = 0;
  out.set(challenge, t.length + 2 + u.length);
  return out;
}
// One spelling per relay: scheme and host lower-cased, no trailing slash, no query or fragment.
// The relay checks against its own configured URL, normalized the same way, so a machine that
// typed a trailing slash still signs in.
export function normalizeRelayUrl(s) {
  const u = new URL(String(s));
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`a relay URL is https:// (or http:// for a test), not ${u.protocol}`);
  if (u.username || u.password) throw new Error('a relay URL carries no credentials');
  return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
}
// The two WebSocket endpoints under a relay URL: https://<host>/relay → wss://<host>/relay/v1/…
export function endpoint(relayUrl, which) {
  const u = new URL(normalizeRelayUrl(relayUrl));
  const base = u.pathname.replace(/\/relay$/, '');
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = base + (which === 'machine' ? PATH_MACHINE : PATH_PHONE);
  return u.toString();
}
// A machine id: 128 random bits, base64url, 22 characters.
export const ID_RE = /^[A-Za-z0-9_-]{22}$/;

// The pairing code as the QR carries it: its 16 random bytes in base32 (RFC 4648, no padding),
// 26 characters of A-Z and 2-7. The link is lib/pair-qr.mjs's pairLink, which keeps only
// [A-Za-z0-9] of a code and upper-cases it, and base32 is what passes through that unchanged; a
// base64url code would lose its - and _ and every lower-case letter, and pair nothing. The psk
// is still made from the 16 bytes (noise.mjs pskFromCode), so the code is the same 128 bits.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const PAIR_CODE_BYTES = 16;
export function codeText(bytes) {
  let out = '', val = 0, bits = 0;
  for (const b of bytes) {
    val = ((val << 8) | b) & 0xffff; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
// The bytes back, or null for anything that is not a canonical code of exactly 16 bytes: a
// stray character, a wrong length, or trailing bits that are not zero (two spellings of one code).
export function codeBytes(text) {
  const s = String(text ?? '').toUpperCase();
  if (s.length !== Math.ceil(PAIR_CODE_BYTES * 8 / 5) || !/^[A-Z2-7]+$/.test(s)) return null;
  const out = [];
  let val = 0, bits = 0;
  for (const ch of s) {
    val = ((val << 5) | B32.indexOf(ch)) & 0xffff; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  if (val & ((1 << bits) - 1)) return null;
  return Uint8Array.from(out);
}
