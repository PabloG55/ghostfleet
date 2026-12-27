// test/helpers/relay-router.mjs — a deliberately dumb relay, for the core's tests.
//
// The core cannot depend on ee/ (docs/relay.md §13), so the machine and the phone are tested
// through this: it speaks the frame protocol of lib/relay/protocol.mjs and nothing more. It
// checks no signature, keeps no limit and holds nothing, which is exactly the relay the design
// says the machine and the phone must survive. On top of that it is a HOSTILE relay on request:
// `tap` sees every Noise message in each direction and may change, drop, repeat or reorder it,
// `route` may send a phone to another machine, and `frames` records every message's direction,
// stream and length, so a test can assert what one end did NOT send.
//
// ee/relay has its own tests against the real relay; this one is a fixture.
import http from 'node:http';
import crypto from 'node:crypto';
import { wsAccept } from '../../lib/relay/ws.mjs';
import * as P from '../../lib/relay/protocol.mjs';

export async function startRouter() {
  const machines = new Map();          // id -> { ws, streams: Map<sid, phoneWs> }
  const r = { frames: [], tap: null, route: null, machines, logs: [], held: false, asked: 0 };
  let next = 1;
  const srv = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  srv.on('upgrade', (req, sock, head) => {
    const path = new URL(req.url, 'http://x').pathname;
    const ws = wsAccept(req, sock, head, { maxMessage: P.MAX_FRAME });
    if (!ws) return;
    if (path === P.PATH_MACHINE) return machine(ws);
    if (path === P.PATH_PHONE) return phone(ws);
    ws.close(4004, 'no such endpoint');
  });
  function machine(ws) {
    const challenge = crypto.randomBytes(32);
    let me = null;
    ws.send(JSON.stringify({ t: 'challenge', challenge: challenge.toString('base64url') }));
    ws.on('message', (m, bin) => {
      if (!bin) {
        let j; try { j = JSON.parse(m); } catch { return; }
        if (j.t === 'join') { const id = crypto.randomBytes(16).toString('base64url'); r.joined = j; return ws.send(JSON.stringify({ t: 'ok', machine: id, label: 'laptop' })); }
        if (j.t === 'auth' && !me) {
          r.asked++;
          if (r.held) { ws.send(JSON.stringify({ t: 'refused', reason: 'held', text: 'not for the moment' })); return ws.close(4011, 'held'); }
          me = { id: j.machine, ws, streams: new Map() };
          const old = machines.get(j.machine);
          if (old && !j.control) { old.ws.send(JSON.stringify({ t: 'replaced' })); old.ws.close(4006, 'replaced'); }
          if (!j.control) machines.set(j.machine, me);
          return ws.send(JSON.stringify({ t: 'ok', machine: j.machine, label: 'laptop' }));
        }
        if (j.t === 'rotate') return ws.send(JSON.stringify({ t: 'rotated' }));
        if (j.t === 'leave') return ws.send(JSON.stringify({ t: 'left' }));
        return;
      }
      const f = P.parseFrame(new Uint8Array(m));
      if (!f || !me) return;
      const p = me.streams.get(f.stream);
      if (!p) return;
      if (f.type === P.CLOSE) { me.streams.delete(f.stream); r.frames.push({ dir: 'close-down', stream: f.stream, why: f.why }); return p.close(4000 + P.WHY[f.why], f.why); }
      deliver('down', f.stream, f.payload, (x) => p.send(x));
    });
    ws.on('close', () => { if (me && machines.get(me.id) === me) { machines.delete(me.id); for (const p of me.streams.values()) p.close(4002, 'machine_closed'); } });
  }
  function phone(ws) {
    let sid = 0, m = null;
    ws.on('message', (msg, bin) => {
      if (!sid) {
        let j; try { j = JSON.parse(bin ? '' : msg); } catch {}
        const want = r.route ? r.route(j?.machine) : j?.machine;
        m = machines.get(want);
        if (!m) { ws.send(JSON.stringify({ t: 'offline', last_seen: null })); return ws.close(4001, 'offline'); }
        sid = next++;
        m.streams.set(sid, ws);
        ws.send(JSON.stringify({ t: 'ok' }));
        m.ws.send(P.frame(P.OPEN, sid));
        return;
      }
      if (!bin) return;
      deliver('up', sid, new Uint8Array(msg), (x) => m.ws.send(P.frame(P.DATA, sid, x)));
    });
    ws.on('close', () => { if (sid && m && m.streams.get(sid) === ws) { m.streams.delete(sid); m.ws.send(P.closeFrame(sid, 'phone_left')); } });
  }
  // Every Noise message passes the tap, which returns what to send in its place: the message, a
  // changed copy, null to drop it, or an array to send several (a replay, a reorder).
  function deliver(dir, stream, payload, send) {
    const copy = Uint8Array.from(payload);
    r.frames.push({ dir, stream, len: copy.length, bytes: copy });
    let out = r.tap ? r.tap(dir, stream, copy, r.frames.filter((f) => f.dir === dir && f.stream === stream).length - 1) : copy;
    if (out == null) return;
    for (const x of Array.isArray(out) ? out : [out]) send(x);
  }
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  r.port = srv.address().port;
  r.url = `http://127.0.0.1:${r.port}/relay`;
  r.close = () => new Promise((res) => { for (const m of machines.values()) m.ws.terminate(); srv.closeAllConnections?.(); srv.close(() => res()); });
  r.frameCount = (dir, stream) => r.frames.filter((f) => f.dir === dir && (stream == null || f.stream === stream)).length;
  return r;
}
