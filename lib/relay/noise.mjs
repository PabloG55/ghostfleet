// lib/relay/noise.mjs — Noise_IK and Noise_IKpsk2 over 25519, AES-256-GCM and SHA-256: the
// session and the pairing handshakes of docs/relay.md §6.2-§6.3. One file for both ends.
//
// WHY NOISE, AND WHY WRITTEN OUT HERE. The relay must be unable to read, change or replay
// anything (relay.md §1), and a hand-built key agreement followed by AES is where protocol
// bugs live. Noise is a small framework with a specification precise enough to have published
// test vectors, so this file is the specification transcribed, and the suite runs it against
// vectors three other implementations publish (test/fixtures/noise/vectors.json). Nothing here
// is clever on purpose: each function is the one of the same name in the Noise specification,
// revision 34, §5, and the two handshakes are its token lists, read by one interpreter.
//
// ONE FILE, TWO BACKENDS. The phone runs this on WebCrypto, which has X25519 on iOS 17 and
// later, Chrome 133 and Firefox 130. The machine runs node, whose crypto.subtle has had X25519
// under its standard name since 18.4 but not before, so defaultBackend() proves the WebCrypto
// backend with a known answer before it trusts it and falls back to node:crypto behind the same
// seven functions. The suite runs every vector through both.
//
// AES-GCM AND ITS NONCE. WebCrypto has no ChaCha20-Poly1305, so the cipher is AESGCM, whose
// Noise nonce is 32 zero bits and then the 64-bit counter BIG-endian (ChaChaPoly's is little-
// endian, which is the classic mistake when porting between them). Message 0 cannot tell the two
// apart, since a zero is a zero either way; the vectors carry two transport messages in each
// direction, so counter 1 is where a wrong byte order shows.
//
// WHAT THIS DOES NOT DO: rekey, fallback patterns, or any pattern but these two. A session ends
// long before 2^64 messages (relay.md §5.5: an hour at most), and the counter refuses to wrap.

const enc = new TextEncoder();
const EMPTY = new Uint8Array(0);
export const DHLEN = 32;
const HASHLEN = 32;
const TAGLEN = 16;
export const MAX_MESSAGE = 65535;
// 2^64-1 is reserved by the spec (§5.1); a counter that reaches it stops rather than wraps.
const MAX_NONCE = (1n << 64n) - 1n;

export const PROTOCOLS = Object.freeze({
  IK: 'Noise_IK_25519_AESGCM_SHA256',
  IKpsk2: 'Noise_IKpsk2_25519_AESGCM_SHA256',
});
// The spec's own notation (§7.5, §9.4): the pre-message is `<- s` for both, and psk2 puts the
// psk token at the end of the second message.
const MESSAGES = Object.freeze({
  IK: [['e', 'es', 's', 'ss'], ['e', 'ee', 'se']],
  IKpsk2: [['e', 'es', 's', 'ss'], ['e', 'ee', 'se', 'psk']],
});

export class NoiseError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export function concat(...parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
// Constant time in the length it is given: for comparing keys, where a timing difference would
// say how much of a guess was right.
export function equalBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

// ── backends ────────────────────────────────────────────────────────────────
// DER wrappers for a raw X25519 key (RFC 8410): the 32 bytes follow a fixed header.
const X25519_PKCS8 = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);
const X25519_SPKI = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00]);
// X25519(k, 9) is k's public key (RFC 7748 §6.1). WebCrypto will not derive a public key from an
// imported private one, so both backends compute it this way and agree by construction.
const BASEPOINT = (() => { const b = new Uint8Array(32); b[0] = 9; return b; })();

// WebCrypto: the phone's, and the machine's when node's subtle has X25519.
export function webcryptoBackend(subtle) {
  const be = {
    name: 'webcrypto',
    // A private key made here is non-extractable unless asked: the phone's device key is kept as
    // a CryptoKey that no script, ours included, can read back out (relay.md §6.1).
    async generateKeyPair({ extractable = false } = {}) {
      const kp = await subtle.generateKey({ name: 'X25519' }, extractable, ['deriveBits']);
      return { priv: kp.privateKey, pub: new Uint8Array(await subtle.exportKey('raw', kp.publicKey)) };
    },
    async keyPairFromPrivate(raw, { extractable = false } = {}) {
      if (raw.length !== DHLEN) throw new NoiseError('key', `an X25519 private key is ${DHLEN} bytes, not ${raw.length}`);
      const priv = await subtle.importKey('pkcs8', concat(X25519_PKCS8, raw), { name: 'X25519' }, extractable, ['deriveBits']);
      return { priv, pub: await be.dh(priv, BASEPOINT) };
    },
    async dh(priv, pub) {
      const peer = await subtle.importKey('raw', pub, { name: 'X25519' }, true, []);
      return new Uint8Array(await subtle.deriveBits({ name: 'X25519', public: peer }, priv, 256));
    },
    async sha256(data) { return new Uint8Array(await subtle.digest('SHA-256', data)); },
    async hmac(key, data) {
      const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      return new Uint8Array(await subtle.sign('HMAC', k, data));
    },
    aeadKey(k) { return subtle.importKey('raw', k, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']); },
    async seal(key, iv, ad, pt) {
      return new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: ad, tagLength: 128 }, key, pt));
    },
    async open(key, iv, ad, ct) {
      return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: ad, tagLength: 128 }, key, ct));
    },
  };
  return be;
}

// node:crypto, passed in rather than imported, so that a browser loading this file never
// resolves a node module.
export function nodeBackend(c) {
  const B = (u) => Buffer.from(u.buffer, u.byteOffset, u.length);
  const pubObj = (pub) => c.createPublicKey({ key: Buffer.concat([X25519_SPKI, B(pub)]), format: 'der', type: 'spki' });
  const be = {
    name: 'node:crypto',
    async generateKeyPair() {
      const { privateKey } = c.generateKeyPairSync('x25519');
      return { priv: privateKey, pub: await be.dh(privateKey, BASEPOINT) };
    },
    async keyPairFromPrivate(raw) {
      if (raw.length !== DHLEN) throw new NoiseError('key', `an X25519 private key is ${DHLEN} bytes, not ${raw.length}`);
      const priv = c.createPrivateKey({ key: Buffer.concat([X25519_PKCS8, B(raw)]), format: 'der', type: 'pkcs8' });
      return { priv, pub: await be.dh(priv, BASEPOINT) };
    },
    async dh(priv, pub) { return new Uint8Array(c.diffieHellman({ privateKey: priv, publicKey: pubObj(pub) })); },
    async sha256(data) { return new Uint8Array(c.createHash('sha256').update(data).digest()); },
    async hmac(key, data) { return new Uint8Array(c.createHmac('sha256', key).update(data).digest()); },
    async aeadKey(k) { return Uint8Array.from(k); },
    async seal(key, iv, ad, pt) {
      const ci = c.createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAGLEN });
      ci.setAAD(ad);
      return new Uint8Array(Buffer.concat([ci.update(pt), ci.final(), ci.getAuthTag()]));
    },
    async open(key, iv, ad, ct) {
      if (ct.length < TAGLEN) throw new Error('ciphertext shorter than its tag');
      const d = c.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAGLEN });
      d.setAAD(ad);
      d.setAuthTag(ct.subarray(ct.length - TAGLEN));
      return new Uint8Array(Buffer.concat([d.update(ct.subarray(0, ct.length - TAGLEN)), d.final()]));
    },
  };
  return be;
}

// RFC 7748 §6.1's Alice: a backend that gets this wrong gets nothing else right.
const KAT_PRIV = '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a';
const KAT_PUB = '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a';
export const fromHex = (h) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16));
export const toHex = (u) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');

export async function backendWorks(be) {
  try { return toHex((await be.keyPairFromPrivate(fromHex(KAT_PRIV))).pub) === KAT_PUB; } catch { return false; }
}
let chosen = null;
export async function defaultBackend() {
  if (chosen) return chosen;
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (subtle) {
    const w = webcryptoBackend(subtle);
    if (await backendWorks(w)) return (chosen = w);
  }
  // A variable, so a bundler building the phone's copy does not go looking for node:crypto.
  const mod = 'node:crypto';
  const c = await import(/* @vite-ignore */ mod);
  const n = nodeBackend(c.default || c);
  if (!(await backendWorks(n))) throw new NoiseError('backend', 'neither WebCrypto nor node:crypto computes X25519 correctly here');
  return (chosen = n);
}

// ── §5.1 CipherState ───────────────────────────────────────────────────────
// AESGCM's nonce (§12.3): 32 bits of zeros, then the counter as a big-endian uint64.
function aesgcmNonce(n) {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, n, false);
  return iv;
}
class CipherState {
  constructor(be) { this.be = be; this.k = null; this.key = null; this.n = 0n; }
  async initializeKey(k) { this.k = k; this.key = k ? await this.be.aeadKey(k) : null; this.n = 0n; }
  hasKey() { return this.k !== null; }
  async encryptWithAd(ad, pt) {
    if (!this.hasKey()) return pt;
    if (this.n >= MAX_NONCE) throw new NoiseError('nonce', 'this cipher has used every nonce it has');
    // The counter is claimed before the await, so two calls can never seal under one nonce.
    const iv = aesgcmNonce(this.n);
    this.n += 1n;
    return this.be.seal(this.key, iv, ad, pt);
  }
  async decryptWithAd(ad, ct) {
    if (!this.hasKey()) return ct;
    if (this.n >= MAX_NONCE) throw new NoiseError('nonce', 'this cipher has used every nonce it has');
    let pt;
    try { pt = await this.be.open(this.key, aesgcmNonce(this.n), ad, ct); }
    catch { throw new NoiseError('decrypt', 'a message did not authenticate'); }
    // Only a message that authenticated moves the counter (§5.1): a forged one changes nothing.
    this.n += 1n;
    return pt;
  }
}

// ── §5.2 SymmetricState ────────────────────────────────────────────────────
// HKDF as §4.3 defines it: HMAC-SHA256 chained, two or three outputs.
async function hkdf(be, ck, ikm, outputs) {
  const tk = await be.hmac(ck, ikm);
  const o1 = await be.hmac(tk, Uint8Array.of(0x01));
  const o2 = await be.hmac(tk, concat(o1, Uint8Array.of(0x02)));
  if (outputs === 2) return [o1, o2];
  const o3 = await be.hmac(tk, concat(o2, Uint8Array.of(0x03)));
  return [o1, o2, o3];
}
class SymmetricState {
  async initialize(be, protocolName) {
    this.be = be;
    const name = enc.encode(protocolName);
    // A name of HASHLEN bytes or fewer is used as h directly, padded with zeros; both of ours are
    // (28 and 32 bytes), so a hash here would be a different protocol.
    if (name.length <= HASHLEN) { this.h = new Uint8Array(HASHLEN); this.h.set(name); }
    else this.h = await be.sha256(name);
    this.ck = this.h;
    this.cs = new CipherState(be);
    await this.cs.initializeKey(null);
  }
  async mixKey(ikm) {
    const [ck, k] = await hkdf(this.be, this.ck, ikm, 2);
    this.ck = ck;
    await this.cs.initializeKey(k);
  }
  async mixHash(data) { this.h = await this.be.sha256(concat(this.h, data)); }
  async mixKeyAndHash(ikm) {
    const [ck, th, k] = await hkdf(this.be, this.ck, ikm, 3);
    this.ck = ck;
    await this.mixHash(th);
    await this.cs.initializeKey(k);
  }
  async encryptAndHash(pt) {
    const ct = await this.cs.encryptWithAd(this.h, pt);
    await this.mixHash(ct);
    return ct;
  }
  async decryptAndHash(ct) {
    const pt = await this.cs.decryptWithAd(this.h, ct);
    await this.mixHash(ct);
    return pt;
  }
  async split() {
    const [k1, k2] = await hkdf(this.be, this.ck, EMPTY, 2);
    const c1 = new CipherState(this.be), c2 = new CipherState(this.be);
    await c1.initializeKey(k1);
    await c2.initializeKey(k2);
    return [c1, c2];
  }
}

// ── §5.3 HandshakeState ────────────────────────────────────────────────────
// opts: backend, pattern ('IK' | 'IKpsk2'), initiator, prologue, s (this side's static key pair),
// rs (the responder's static public key: the initiator's pin), psk (32 bytes, IKpsk2 only), and
// e: a preset one-time key pair, which only the test vectors pass (§5.3 allows it "for testing").
export class Handshake {
  static async create(opts) {
    const hs = new Handshake();
    await hs._init(opts);
    return hs;
  }
  async _init({ backend, pattern, initiator, prologue = EMPTY, s, rs = null, psk = null, e = null }) {
    if (!MESSAGES[pattern]) throw new NoiseError('state', `unknown handshake pattern '${pattern}'`);
    if (!s || !s.pub || s.pub.length !== DHLEN) throw new NoiseError('state', 'a static key pair is required');
    if (initiator && (!rs || rs.length !== DHLEN)) throw new NoiseError('state', "IK's initiator must already hold the responder's static key");
    const isPsk = pattern === 'IKpsk2';
    if (isPsk && (!psk || psk.length !== 32)) throw new NoiseError('state', 'IKpsk2 needs a 32-byte pre-shared key');
    Object.assign(this, { be: backend, pattern, initiator, s, rs, re: null, e, psk: isPsk ? psk : null, i: 0, result: null });
    this.ss = new SymmetricState();
    await this.ss.initialize(backend, PROTOCOLS[pattern]);
    await this.ss.mixHash(prologue);
    // The pre-message `<- s`: the responder's static key, which the initiator holds already.
    await this.ss.mixHash(initiator ? rs : s.pub);
  }
  // Whose turn it is: the initiator writes message 0, the responder writes message 1.
  _mine() { return (this.i === 0) === this.initiator; }
  async _dh(priv, pub) {
    let out;
    try { out = await this.be.dh(priv, pub); }
    catch (e) { throw new NoiseError('dh', `the peer's key does not agree: ${e.message}`); }
    // An all-zero result means the other side sent a low-order point; refuse rather than mix a
    // key anyone could compute. WebCrypto refuses it too, and node may not, so both are held here.
    if (out.every((x) => x === 0)) throw new NoiseError('dh', 'the peer sent a key with no secret in it');
    return out;
  }
  async _token(t) {
    const I = this.initiator;
    switch (t) {
      case 'ee': return this.ss.mixKey(await this._dh(this.e.priv, this.re));
      case 'es': return this.ss.mixKey(I ? await this._dh(this.e.priv, this.rs) : await this._dh(this.s.priv, this.re));
      case 'se': return this.ss.mixKey(I ? await this._dh(this.s.priv, this.re) : await this._dh(this.e.priv, this.rs));
      case 'ss': return this.ss.mixKey(await this._dh(this.s.priv, this.rs));
      case 'psk': return this.ss.mixKeyAndHash(this.psk);
      default: throw new NoiseError('state', `unhandled token '${t}'`);
    }
  }
  async writeMessage(payload = EMPTY) {
    if (this.result || this.i > 1 || !this._mine()) throw new NoiseError('state', 'not this side\'s turn to write a handshake message');
    const out = [];
    for (const t of MESSAGES[this.pattern][this.i]) {
      if (t === 'e') {
        if (!this.e) this.e = await this.be.generateKeyPair();
        out.push(this.e.pub);
        await this.ss.mixHash(this.e.pub);
        // §9.2: in a psk handshake every `e` is also mixed into the key.
        if (this.psk) await this.ss.mixKey(this.e.pub);
      } else if (t === 's') {
        out.push(await this.ss.encryptAndHash(this.s.pub));
      } else await this._token(t);
    }
    out.push(await this.ss.encryptAndHash(payload));
    const msg = concat(...out);
    if (msg.length > MAX_MESSAGE) throw new NoiseError('length', 'a handshake message longer than a Noise message may be');
    await this._advance();
    return msg;
  }
  async readMessage(msg) {
    if (this.result || this.i > 1 || this._mine()) throw new NoiseError('state', 'not this side\'s turn to read a handshake message');
    if (!(msg instanceof Uint8Array) || msg.length > MAX_MESSAGE) throw new NoiseError('length', 'not a Noise message');
    let at = 0;
    const take = (n) => {
      if (at + n > msg.length) throw new NoiseError('length', 'a handshake message shorter than its pattern');
      const b = msg.subarray(at, at + n); at += n; return b;
    };
    for (const t of MESSAGES[this.pattern][this.i]) {
      if (t === 'e') {
        this.re = Uint8Array.from(take(DHLEN));
        await this.ss.mixHash(this.re);
        if (this.psk) await this.ss.mixKey(this.re);
      } else if (t === 's') {
        this.rs = Uint8Array.from(await this.ss.decryptAndHash(take(this.ss.cs.hasKey() ? DHLEN + TAGLEN : DHLEN)));
      } else await this._token(t);
    }
    // Every message of these two patterns is read with a key, so the payload has at least a tag.
    if (msg.length - at < TAGLEN) throw new NoiseError('length', 'a handshake message shorter than its pattern');
    const payload = await this.ss.decryptAndHash(msg.subarray(at));
    await this._advance();
    return payload;
  }
  async _advance() {
    this.i++;
    if (this.i < 2) return;
    const [c1, c2] = await this.ss.split();
    // §5.3: the initiator sends with the first and receives with the second; the responder the
    // other way round. Swapping them would have each side seal with the key the other seals with.
    const [send, recv] = this.initiator ? [c1, c2] : [c2, c1];
    this.result = new Session(send, recv, this.ss.h, this.rs);
  }
  // The other side's static public key: the machine reads the phone's device key here after
  // message 0; the phone already had the machine's.
  get remoteStatic() { return this.rs; }
  get handshakeHash() { return this.ss.h; }
}

// ── transport ──────────────────────────────────────────────────────────────
// One direction each, and in order. Calls are queued, so a caller that does not await one
// message before sealing the next still gets consecutive nonces in the order it asked.
//   A MESSAGE THAT FAILS ENDS THE SESSION. Noise leaves the counter where it was after a failure,
// which would let the next genuine message through; relay.md §6.4 wants a repeated, reordered or
// changed message to close the session, so every later open fails too and the caller closes.
export class Session {
  constructor(send, recv, hash, remoteStatic) {
    this._send = send; this._recv = recv;
    this.hash = hash; this.remoteStatic = remoteStatic;
    this.broken = null;
    this._sq = Promise.resolve(); this._rq = Promise.resolve();
  }
  seal(pt) {
    const run = async () => {
      if (this.broken) throw this.broken;
      if (pt.length + TAGLEN > MAX_MESSAGE) throw new NoiseError('length', 'a record longer than one Noise message');
      return this._send.encryptWithAd(EMPTY, pt);
    };
    const p = this._sq.then(run, run);
    this._sq = p.catch(() => {});
    return p;
  }
  open(ct) {
    const run = async () => {
      if (this.broken) throw this.broken;
      try {
        if (ct.length > MAX_MESSAGE) throw new NoiseError('length', 'longer than a Noise message');
        return await this._recv.decryptWithAd(EMPTY, ct);
      } catch (e) { this.broken = e instanceof NoiseError ? e : new NoiseError('decrypt', e.message); throw this.broken; }
    };
    const p = this._rq.then(run, run);
    this._rq = p.catch(() => {});
    return p;
  }
}

// ── the relay's use of it ──────────────────────────────────────────────────
// The prologue binds both ends to the protocol version and to the machine (relay.md §6.3): a
// phone the relay sent to the wrong machine, or a version the other side does not speak, fails
// the handshake rather than talking to it.
//   A NUL sits between the two, and neither can hold one (an id is base64url). Without it the
// bytes would not say where the tag ends: tag `…/1` with an id starting `2` and a later tag
// `…/12` with the rest of that id are one prologue, so two versions could agree by accident. It
// is free to fix while no phone has paired, and a break for every phone afterwards.
export const PROLOGUE_TAG = 'ghostfleet-relay/1';
export const prologueFor = (machineId) => enc.encode(`${PROLOGUE_TAG}\0${machineId}`);
// The pairing code is 128 random bits (relay.md §6.2); Noise wants a 32-byte psk, and the code
// is hashed under its own label so the same bytes could never be a key for anything else.
export async function pskFromCode(be, code) {
  return be.sha256(concat(enc.encode('ghostfleet-relay-pair/1'), code));
}
