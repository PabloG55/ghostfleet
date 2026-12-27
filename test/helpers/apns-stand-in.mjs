// test/helpers/apns-stand-in.mjs — a stand-in for Apple's push service, on this machine: HTTP/2 over
// TLS with a certificate from a throwaway CA. Nothing in the suite reaches Apple (lib/apns.mjs
// apnsAddress), so this is what answers.
//
//   startApns({ dir })  → { url, ca, pushes, sessions, answer, refuseNext, freeze(), close() }
//   makeKey(file)       → a P-256 key as Apple hands one out (PKCS#8 PEM), 0600, and its public half
//   checkJwt(auth, pub) → what the bearer token says, and whether that key signed it
//
// `answer(push)` says what one push gets, and may be replaced at any time:
//   { status, reason }     an answer, the reason as Apple's JSON
//   'drop'                 the request is read, and the connection cut with no answer
//   'silent'               the request is read, and nothing ever comes back
//   'refuse'               the stream is refused (REFUSED_STREAM): not looked at
//   'goaway'               the connection is ended and this stream named as not handled
// `refuseNext` cuts that many connections as they are made. `freeze()` makes every connection open
// now carry nothing more either way without closing, which is what a laptop that slept is left with.
// THE TOKEN IS VERIFIED HERE, not by the code that made it: two halves written from the page.
import http2 from 'node:http2';
import crypto from 'node:crypto';
import net from 'node:net';
import fs from 'node:fs';
import { makeCa } from './imap-stub.mjs';

export function makeKey(file, { curve = 'prime256v1' } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: curve });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  fs.writeFileSync(file, pem, { mode: 0o600 }); fs.chmodSync(file, 0o600);
  // What must never be seen anywhere else: the PEM's own middle, and the private number.
  return { pub: publicKey, secrets: [pem.split('\n')[1], privateKey.export({ format: 'jwk' }).d] };
}
export function checkJwt(auth, pub) {
  const m = /^bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(auth || '');
  if (!m) return { sig: 'malformed' };
  const part = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
  const raw = Buffer.from(m[3], 'base64url');
  return { head: part(m[1]), claims: part(m[2]),
           sig: raw.length === 64 && crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, raw) ? 'verified' : 'BAD' };
}

export async function startApns({ dir }) {
  const ca = makeCa(dir, { names: ['DNS:localhost', 'IP:127.0.0.1'], cn: 'ghostfleet apns stand-in' });
  const me = { ca: ca.ca, pushes: [], sessions: 0, answer: () => ({ status: 200 }), refuseNext: 0 };
  const srv = http2.createSecureServer({ key: fs.readFileSync(ca.key), cert: fs.readFileSync(ca.cert), minVersion: 'TLSv1.2' });
  srv.on('sessionError', () => {});
  srv.on('session', (s) => { s.n = ++me.sessions; s.on('error', () => {}); });
  srv.on('stream', (stream, h) => {
    let body = '';
    stream.on('error', () => {});
    stream.setEncoding('utf8');
    stream.on('data', d => { body += d; });
    stream.on('end', () => {
      const push = { at: Date.now(), session: stream.session?.n, method: h[':method'], path: h[':path'], device: h[':path'].split('/').pop(),
                     headers: Object.fromEntries(Object.entries(h).filter(([k]) => !k.startsWith(':'))), hidden: [...(h[http2.sensitiveHeaders] || [])].sort(), body };
      const a = me.answer(push);
      push.answered = typeof a === 'string' ? a : a.status;
      me.pushes.push(push);
      if (a === 'silent') return;
      // Cut at the relay below: Node 20 throws when a session's own socket is asked to do anything.
      if (a === 'drop') { const from = stream.session.socket.remotePort; for (const p of pairs) if (p.b.localPort === from) p.a.destroy(); return; }
      if (a === 'refuse') return void stream.close(http2.constants.NGHTTP2_REFUSED_STREAM);
      if (a === 'goaway') return void stream.session.goaway(0, stream.id - 2, Buffer.from('{"reason":"Shutdown"}'));
      stream.respond({ ':status': a.status, 'apns-id': h['apns-id'], ...(a.reason ? { 'content-type': 'application/json' } : {}) });
      stream.end(a.reason ? JSON.stringify({ reason: a.reason }) : '');
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  // The door in front: a plain TCP relay, so a connection can be cut before a byte of TLS, or go dead.
  const pairs = new Set();
  const door = net.createServer((a) => {
    a.on('error', () => {});
    if (me.refuseNext > 0) { me.refuseNext--; return void a.destroy(); }
    const b = net.connect(srv.address().port, '127.0.0.1'), p = { a, b, dead: false };
    pairs.add(p);
    b.on('error', () => {});
    a.on('data', d => { if (!p.dead) b.write(d); }); b.on('data', d => { if (!p.dead) a.write(d); });
    a.on('close', () => { pairs.delete(p); b.destroy(); }); b.on('close', () => { if (!p.dead) a.destroy(); });
  });
  await new Promise(r => door.listen(0, '127.0.0.1', r));
  me.port = door.address().port;
  me.url = `https://127.0.0.1:${me.port}`;
  me.freeze = () => { for (const p of pairs) p.dead = true; };
  me.close = () => { for (const p of pairs) { p.a.destroy(); p.b.destroy(); } door.close(); srv.close(); };
  return me;
}
