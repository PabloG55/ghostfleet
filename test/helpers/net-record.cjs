// test/helpers/net-record.cjs — write down every address a node process connects to, and let none
// off this machine.
//
//     NODE_OPTIONS=--require=<this> NET_RECORD=<file> node …     (and every node it starts)
//
// One "host port" line per TCP connection asked for, BEFORE it is made and before a name is looked up,
// so a row can say where a daemon went rather than that nothing seemed to go wrong. Anything that is
// not loopback is refused here: a test that is wrong about an address reaches nobody.
//
// NET_FROM names a file, and while it holds an address, that is where a connection to this process
// says it came from. A test has only loopback to call from, and what a daemon does for a caller on a
// tailnet is otherwise code no row can reach. It changes what is REPORTED; nothing is sent there.
//
// NET_SKEW names a file too: the seconds this process's clock runs ahead, so a rule that waits a
// quarter of an hour can be seen on both sides of it. Read at most five times a second.
const net = require('node:net');
const fs = require('node:fs');
if (process.env.NET_SKEW) {
  const real = Date.now; let at = 0, skew = 0;
  Date.now = () => {
    const t = real();
    if (t - at > 200) { at = t; try { skew = Number(fs.readFileSync(process.env.NET_SKEW, 'utf8')) * 1000 || 0; } catch { skew = 0; } }
    return t + skew;
  };
}
const emit = net.Server.prototype.emit;
net.Server.prototype.emit = function (name, sock, ...rest) {
  // Asked each time, not once: a client keeps its connection open across the moment the file changes.
  if (name === 'connection' && process.env.NET_FROM) {
    const own = Object.getOwnPropertyDescriptor(net.Socket.prototype, 'remoteAddress').get;
    Object.defineProperty(sock, 'remoteAddress', { configurable: true, get() {
      try { return fs.readFileSync(process.env.NET_FROM, 'utf8').trim(); } catch { return own.call(this); }
    } });
  }
  return emit.call(this, name, sock, ...rest);
};
const LOOP = /^(?:localhost|127(?:\.\d+){3}|::1|\[::1\]|)$/;
const real = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const a = Array.isArray(args[0]) ? args[0][0] : args[0];
  const o = a && typeof a === 'object' ? a : { port: a, host: typeof args[1] === 'string' ? args[1] : '' };
  if (o.path) return real.apply(this, args);                       // a unix socket: this machine
  const host = String(o.host || o.hostname || '');
  try { fs.appendFileSync(process.env.NET_RECORD, `${host || 'localhost'} ${o.port}\n`); } catch {}
  if (LOOP.test(host)) return real.apply(this, args);
  process.nextTick(() => this.destroy(Object.assign(new Error(`net-record: ${host} is not this machine`), { code: 'ENETRECORD' })));
  return this;
};
