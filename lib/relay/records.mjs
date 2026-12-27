// lib/relay/records.mjs — what crosses inside the tunnel, one record per Noise message
// (docs/relay.md §5.4). For the phone and the machine alike, so browser-safe: Uint8Array and
// TextEncoder, never Buffer.
//
// A record is a JSON header and an optional body of bytes, and it is padded to a multiple of 256
// bytes before it is sealed:
//
//     bytes 0-1   header length H, uint16 big-endian
//     bytes 2-3   body length B, uint16 big-endian
//     4 .. 4+H    the header, UTF-8 JSON, an object with a string `t`
//     .. +B       the body
//     ..          zeros, to the next multiple of 256
//
// WHY PADDED. The relay sees every Noise message's length. Unpadded, a 40-byte "list sessions"
// and a 900-byte prompt are told apart at a glance, and so is a stop from a read. Padding to
// 256 hides the difference between small records, which is most of them (relay.md §5.4). It
// does not hide timing, or the size of a large body, which crosses as many records.
//
// WHY THE PADDING IS CHECKED. Only the other end can write it (it is inside the AEAD), so a
// non-zero byte there is not the relay; it is a peer that does not speak this format, and the
// right answer to that is to stop, not to guess.
//
// The types, and which side sends them:
//   phone → machine   req {id, method, path, headers, idem?, beat?, end}  body: the first ≤32 KB
//                     data {id, end}                               body: the next ≤32 KB
//                     ws {id, path, headers} · wsmsg {id, bin, beat?} · wsclose {id, code, reason}
//                     recheck {id, idem, beat?}
//                     auth {token} · assert {id, client_data, authenticator_data, signature, purpose?}
//                     pair {name} · register {id, attestation, client_data}   (a pairing session)
//                     ping {n, took?}   `took`: how much of the machine's this phone has (TOOK)
//   machine → phone   res {id, status, headers, end} · data {id, end} · wsopen {id} · wsmsg · wsclose
//                     auth_ok {token?, expires_at, client} · need_passkey {challenge, allow, rp_id}
//                     auth_fail {text, needs?} · paired {device, challenge, rp_id, user}
//                     hello {v, machine, label} · pong {n} · bye {reason} · rechecked {id, ran, sure?}
//                     and `beat` on pong, res, auth_*, need_passkey and paired (machine.mjs, "the beat")
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

export const RECORD_VERSION = 1;
// A ping that only says how much its phone has taken (tunnel.mjs, uplink.mjs). It asks for no answer.
export const TOOK = -2;
export const BLOCK = 256;
export const BODY_CHUNK = 32 * 1024;
// One Noise message less its 16-byte tag, rounded DOWN to the block: a padded record must fit.
export const MAX_RECORD = Math.floor((65535 - 16) / BLOCK) * BLOCK;     // 65,280
const EMPTY = new Uint8Array(0);

export class RecordError extends Error {}

export function encodeRecord(header, body = EMPTY) {
  if (!header || typeof header.t !== 'string') throw new RecordError('a record needs a string `t`');
  const h = enc.encode(JSON.stringify(header));
  const b = body || EMPTY;
  if (b.length > 0xffff) throw new RecordError(`a record body is at most 65535 bytes (chunk it at ${BODY_CHUNK})`);
  const len = 4 + h.length + b.length;
  const padded = Math.ceil(len / BLOCK) * BLOCK;
  if (padded > MAX_RECORD) throw new RecordError(`this record is ${len} bytes, and at most ${MAX_RECORD} fit in one Noise message`);
  if (h.length > 0xffff) throw new RecordError('a record header longer than 65535 bytes');
  const out = new Uint8Array(padded);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, h.length, false);
  dv.setUint16(2, b.length, false);
  out.set(h, 4);
  out.set(b, 4 + h.length);
  return out;
}

export function decodeRecord(pt) {
  if (!(pt instanceof Uint8Array) || pt.length < BLOCK || pt.length % BLOCK !== 0 || pt.length > MAX_RECORD)
    throw new RecordError('a record is a non-empty multiple of 256 bytes');
  const dv = new DataView(pt.buffer, pt.byteOffset, pt.length);
  const H = dv.getUint16(0, false), B = dv.getUint16(2, false);
  if (4 + H + B > pt.length) throw new RecordError('a record whose lengths run past its end');
  for (let i = 4 + H + B; i < pt.length; i++) if (pt[i] !== 0) throw new RecordError('a record whose padding is not zeros');
  let header;
  try { header = JSON.parse(dec.decode(pt.subarray(4, 4 + H))); }
  catch { throw new RecordError('a record header that is not UTF-8 JSON'); }
  if (!header || typeof header !== 'object' || Array.isArray(header) || typeof header.t !== 'string')
    throw new RecordError('a record header that is not an object with a string `t`');
  return { header, body: pt.slice(4 + H, 4 + H + B) };
}

// A body in chunks: the first rides on the opening record, the rest on `data` records, and the
// last one says end. An empty body is one record with end set.
export function* chunked(first, body = EMPTY, extra = {}) {
  const b = body || EMPTY;
  if (b.length <= BODY_CHUNK) { yield [{ ...first, end: true }, b]; return; }
  yield [{ ...first, end: false }, b.subarray(0, BODY_CHUNK)];
  for (let at = BODY_CHUNK; at < b.length; at += BODY_CHUNK) {
    const end = at + BODY_CHUNK >= b.length;
    yield [{ t: 'data', id: first.id, end, ...extra }, b.subarray(at, Math.min(b.length, at + BODY_CHUNK))];
  }
}
