// test/helpers/stub-control.mjs — a stand-in for a ghost's browser's control socket
// (lib/ghost-browser.mjs serveControl, docs/ghosts/browser.md §5), for rows where fleet-serve fills
// into a browser that is not there. It listens where the real one does (lib/ghost-state.mjs SOCK_OF,
// with this launch's token in TOKEN_OF, 0600) and answers `fill` as the real one does: only for a
// ticket a row handed it, for that sign-in, that kind and that site; without a value it says whether
// the ticket is waited on, and with one it keeps the value, spends the ticket and answers the form
// it "filled" (`form`, which a row may change). Every other op is a bad-op, as the real one answers
// an op it does not know.
//
//   const ctl = stubControl(ST, stateDir);   await ctl.up;
//   const ticket = ctl.ticket(signin, 'password', origin);   // what the browser's tool would make
//   ...POST browser-fill with that ticket...
//   ctl.got(ticket)   the value the server set for it, or null; ctl.values() every value it set
//   ctl.bytes         every byte any connection sent it, a line with a bad token included
//   ctl.onAsked = fn  run when the server asks whether a ticket is waited on, before the answer:
//                     a row changes the world between the server's ask and its set
//
// The socket's path is the home's length plus 63 bytes, and a Mac holds 103: a row gives the server
// a short HOME, or this throws before anything listens.
import fs from 'node:fs';
import net from 'node:net';
import crypto from 'node:crypto';

export function stubControl(ST, state, { form = null } = {}) {
  const sock = ST.SOCK_OF(state), tok = ST.TOKEN_OF(state);
  if (Buffer.byteLength(sock) > ST.SOCK_MOST()) throw new Error(`the stand-in control socket's path is ${Buffer.byteLength(sock)} bytes: give the server a shorter HOME`);
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  fs.rmSync(sock, { force: true });
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tok, `${token}\n`, { mode: 0o600 });
  const tickets = new Map(), got = new Map(), ops = [], refused = [];
  const self = {
    form: form || { key: crypto.randomBytes(16).toString('hex'), passwords: 1, newPassword: false, typedPassword: false },
    ops, refused, bytes: 0, onAsked: null,
    ticket(signin, what, origin) { const t = crypto.randomBytes(16).toString('hex'); tickets.set(t, { signin, what, origin }); return t; },
    got: (t) => (got.has(t) ? got.get(t) : null),
    values: () => [...got.values()],
  };
  const answer = (m) => {
    if (m.op !== 'fill') return { ok: false, why: 'bad-op' };
    const k = typeof m.ticket === 'string' ? tickets.get(m.ticket) : null;
    if (!k || k.signin !== m.signin || k.what !== m.what) return { ok: false, why: 'ticket' };
    if (k.origin !== m.origin) return { ok: false, why: 'origin' };
    if (!Object.hasOwn(m, 'value')) { if (typeof self.onAsked === 'function') self.onAsked(m); return { ok: true, asked: true }; }
    tickets.delete(m.ticket);
    if (typeof m.value !== 'string') return { ok: false, why: 'failed' };
    got.set(m.ticket, m.value);
    return { ok: true, ...(m.what === 'username' ? {} : { form: { ...self.form } }) };
  };
  const srv = net.createServer((c) => {
    let buf = '';
    c.setEncoding('utf8');
    c.on('data', (d) => {
      self.bytes += Buffer.byteLength(d);
      buf += d;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      let m = {};
      try { m = JSON.parse(buf.slice(0, i)); } catch {}
      if (m.token !== token) { refused.push(m.op); c.end(`${JSON.stringify({ ok: false, why: 'bad-token' })}\n`); return; }
      // What was asked, without the value: a row reads these, and the value is kept apart.
      ops.push({ op: m.op, what: m.what, signin: m.signin, origin: m.origin, value: Object.hasOwn(m, 'value') });
      c.end(`${JSON.stringify(answer(m))}\n`);
    });
    c.on('error', () => {});
  });
  self.up = new Promise((r) => srv.listen(sock, () => { fs.chmodSync(sock, 0o600); r(); }));
  self.close = () => new Promise((r) => srv.close(() => { fs.rmSync(sock, { force: true }); fs.rmSync(tok, { force: true }); r(); }));
  return self;
}
