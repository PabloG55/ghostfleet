// test/helpers/relay-phone.mjs — a phone, in node, for the relay's tests.
//
// It does what the bootstrap will do (docs/relay.md §5.2, §6.2-§6.3, §8), with the same library
// (lib/relay/noise.mjs and records.mjs) and a software passkey (serve-client.mjs's
// Authenticator), so the machine is tested against the protocol rather than against a
// convenience: it opens the phone socket, names the machine, runs IK with the pinned key (or
// IKpsk2 with a pairing code), and then speaks records.
//
// ITS REFUSAL IS THE BOOTSTRAP'S, AND IT HAS NO OTHER PATH. A message 1 that does not decrypt
// under the pin rejects connect() with code 'key_mismatch', closes the socket, and sends nothing
// more: there is no method here that accepts a key it was not given, as there will be no button
// in the bootstrap (relay.md §6.6). The suite asserts both: that nothing crossed after message 0,
// and that this class has no such method.
import crypto from 'node:crypto';
import * as N from '../../lib/relay/noise.mjs';
import { defaultBackend } from '../../lib/relay/backend.mjs';
import * as R from '../../lib/relay/records.mjs';
import * as P from '../../lib/relay/protocol.mjs';
import { wsConnect, inbox } from '../../lib/relay/ws.mjs';
import { Authenticator } from './serve-client.mjs';

const b64u = (u) => Buffer.from(u).toString('base64url');
const fromB64u = (s) => new Uint8Array(Buffer.from(String(s), 'base64url'));

// The browser's WebSocket, which the phone's own client is written on (lib/relay/tunnel.mjs). Node 20 has
// none, and CI runs it.
globalThis.WebSocket ??= class extends EventTarget {          // node 20 has none
  constructor(url) {
    super();
    const say = (type, more = {}) => this.dispatchEvent(Object.assign(new Event(type), more));
    wsConnect(url, { maxMessage: P.MAX_NOISE }).then((ws) => {
      this.ws = ws;
      ws.on('message', (m, bin) => say('message', { data: bin ? Uint8Array.from(m).buffer : m }));
      ws.on('close', (code, reason) => say('close', { code, reason }));
      say('open');
    }, () => say('close', { code: 1006, reason: '' }));
  }
  get bufferedAmount() { return this.ws?.bufferedAmount || 0; }
  send(x) { this.ws.send(typeof x === 'string' ? x : Buffer.from(x)); }
  close(code) { this.ws?.close(code); }
};

export class PhoneError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }

export class TestPhone {
  static async create({ backend = null, rpId = 'client.invalid', origin = `https://${rpId}` } = {}) {
    const p = new TestPhone();
    p.be = backend || await defaultBackend();
    p.device = await p.be.generateKeyPair();          // non-extractable where the backend can say so
    p.passkey = new Authenticator({ rpId, origin });
    return p;
  }
  // The QR's link, parsed as the bootstrap will parse it.
  static parseLink(link) {
    const f = new URLSearchParams(new URL(link).hash.slice(1));
    return { v: f.get('v'), relay: f.get('r'), machine: f.get('m'), pin: f.get('k'), code: f.get('pair'), name: f.get('n'), host: new URL(link).host };
  }
  async connect({ relayUrl, machine, pin, code = null, timeout = 8000 }) {
    // `code` is the QR's text (protocol.mjs codeText). One that does not decode pairs nothing, and
    // is refused here before anything reaches the relay.
    const bytes = code ? P.codeBytes(code) : null;
    if (code && !bytes) throw new PhoneError('bad_code', `'${code}' is not a pairing code`);
    const ws = await wsConnect(P.endpoint(relayUrl, 'phone'), { maxMessage: P.MAX_NOISE, timeout });
    // Queue from the first byte: the machine may send a record right behind its handshake
    // answer, and it must not land while this end is still in its key agreement.
    const box = inbox(ws);
    ws.send(JSON.stringify({ v: P.PROTOCOL_V, machine }));
    const ans = await box.next(timeout);
    let a = null;
    try { a = JSON.parse(ans && !ans.bin ? ans.m : ''); } catch {}
    if (!a || a.t !== 'ok') { box.detach(); ws.terminate(); throw new PhoneError(a?.t || 'relay_closed', JSON.stringify(a)); }
    const pattern = code ? 'IKpsk2' : 'IK';
    const psk = code ? await N.pskFromCode(this.be, bytes) : null;
    const hs = await N.Handshake.create({ backend: this.be, pattern, initiator: true, prologue: N.prologueFor(machine), s: this.device, rs: fromB64u(pin), psk });
    ws.send(await hs.writeMessage());
    const m1 = await box.next(timeout);
    if (!m1 || !m1.bin) { box.detach(); ws.terminate(); throw new PhoneError('no_answer', 'the machine did not answer the handshake'); }
    try { await hs.readMessage(new Uint8Array(m1.m)); }
    catch {
      // The machine that answered does not hold the pinned key, or (pairing) the code was wrong.
      // Stop here. Nothing else is sent, and there is no way to continue with this key.
      box.detach(); ws.terminate();
      throw new PhoneError(code ? 'pair_refused' : 'key_mismatch', 'the machine that answered does not hold the key this phone pinned');
    }
    return new PhoneTunnel(ws, hs.result, this, box.detach());
  }
}

export class PhoneTunnel {
  constructor(ws, session, phone, { backlog = [], closed = null } = {}) {
    this.ws = ws; this.session = session; this.phone = phone;
    this.inbox = []; this.waiters = []; this.closed = null; this.n = 0;
    this.q = Promise.resolve();
    const onMessage = (m, bin) => {
      if (!bin) return;
      this.q = this.q.then(async () => {
        if (this.closed?.why === 'decrypt') return;
        try { const rec = R.decodeRecord(await session.open(new Uint8Array(m))); this._push(rec); }
        catch (e) { this.closed = { why: 'decrypt', code: e.code }; ws.terminate(); this._wake(); }
      });
    };
    const onClose = (code, reason) => { this.q.then(() => { if (!this.closed) this.closed = { why: reason || 'closed', code }; this._wake(); }); };
    ws.on('message', onMessage);
    ws.on('close', onClose);
    for (const x of backlog) onMessage(x.m, x.bin);
    if (closed) onClose(closed.code, closed.reason);
  }
  _push(rec) { this.inbox.push(rec); this._wake(); }
  _wake() { for (const w of this.waiters.splice(0)) w(); }
  async send(header, body) {
    if (this.closed) throw new PhoneError('closed', JSON.stringify(this.closed));
    this.ws.send(await this.session.seal(R.encodeRecord(header, body)));
  }
  // The next record matching `pred`, or a PhoneError when the tunnel closes first.
  async next(pred = () => true, ms = 8000) {
    const end = Date.now() + ms;
    for (;;) {
      const i = this.inbox.findIndex((r) => pred(r.header));
      if (i >= 0) return this.inbox.splice(i, 1)[0];
      if (this.closed) throw new PhoneError('closed', JSON.stringify(this.closed));
      const left = end - Date.now();
      if (left <= 0) throw new PhoneError('timeout', 'no such record arrived');
      await new Promise((res) => { const t = setTimeout(res, left); this.waiters.push(() => { clearTimeout(t); res(); }); });
    }
  }
  async request(method, path, { headers = {}, body = null, idem = null, ms = 15000 } = {}) {
    const id = `r${++this.n}`;
    const b = body == null ? new Uint8Array(0) : typeof body === 'string' ? new TextEncoder().encode(body) : Buffer.isBuffer(body) ? new Uint8Array(body) : new TextEncoder().encode(JSON.stringify(body));
    const hd = { ...(body != null && typeof body === 'object' && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}), ...headers };
    for (const [h, part] of R.chunked({ t: 'req', id, method, path, headers: hd, ...(idem ? { idem } : {}) }, b)) await this.send(h, part);
    const res = await this.next((h) => h.t === 'res' && h.id === id, ms);
    const parts = [res.body];
    let end = !!res.header.end;
    while (!end) { const d = await this.next((h) => h.t === 'data' && h.id === id, ms); parts.push(d.body); end = !!d.header.end; }
    const buf = Buffer.concat(parts.map((x) => Buffer.from(x)));
    let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch {}
    return { status: res.header.status, headers: res.header.headers, buf, text: buf.toString('utf8'), json };
  }
  // The unlock (relay.md §8): a stored token first, then a passkey on the challenge this session got.
  async unlock({ token = null, tamper = null } = {}) {
    await this.send({ t: 'auth', token: token || '' });
    const r = await this.next((h) => ['auth_ok', 'need_passkey', 'auth_fail'].includes(h.t));
    if (r.header.t !== 'need_passkey') return r.header;
    return this.assert(r.header.challenge, tamper);
  }
  async assert(challenge, tamper = null) {
    const g = this.phone.passkey.getResult(challenge);
    const rec = { t: 'assert', id: b64u(g.rawId), client_data: b64u(g.clientDataJSON), authenticator_data: b64u(g.authenticatorData), signature: b64u(g.signature) };
    await this.send(tamper ? tamper(rec, g) : rec);
    return (await this.next((h) => h.t === 'auth_ok' || h.t === 'auth_fail')).header;
  }
  // The first records of a pairing: name this phone, then make the passkey on the same session. In
  // two halves, because a person may leave between them and come back on another session.
  async offer(name = 'test phone') {
    await this.send({ t: 'pair', name });
    return (await this.next((h) => h.t === 'paired' || h.t === 'bye' || h.t === 'auth_fail')).header;
  }
  async register(challenge) {
    const c = this.phone.passkey.createResult(challenge);
    await this.send({ t: 'register', id: b64u(c.rawId), attestation: b64u(c.attestationObject), client_data: b64u(c.clientDataJSON) });
    return (await this.next((h) => h.t === 'auth_ok' || h.t === 'auth_fail')).header;
  }
  async pair(name = 'test phone') {
    const p = await this.offer(name);
    if (p.t !== 'paired') return p;
    return { ...await this.register(p.challenge), device: p.device };
  }
  close() { try { this.ws.close(1000); } catch {} }
}
