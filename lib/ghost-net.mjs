// lib/ghost-net.mjs — where a ghost's browser may connect: never this machine or its network.
//
// WHY A PROXY. The engine pauses every request a page makes (lib/ghost-browser.mjs refusalOf), but
// two things got past that layer when it was measured. A WebSocket is never paused: Fetch does not
// see its handshake, and Network.setBlockedURLs does not stop it. And a NAME is judged before it
// resolves: a name that answers 127.0.0.1, or a LAN address, looked like any other site. The
// address a request reached is known only once its answer is back, after its body has gone.
// So the engine runs this SOCKS5 proxy and Chrome sends every connection through it
// (--proxy-server=socks5://, with --proxy-bypass-list=<-loopback> so loopback goes through too).
// Chrome hands a socks5 proxy the NAME and the port, for http, https, ws and wss alike. The proxy
// resolves the name itself, refuses it if any address it answers is this machine or its network,
// and connects to the address it checked. A name that answers a public address on one lookup and
// 127.0.0.1 on the next is refused on the lookup that would reach this machine. And no request
// byte has left by then: the browser sends nothing until the proxy says the connection is made.
import dns from 'node:dns';
import net from 'node:net';
import os from 'node:os';

// The suite's way through: ports of 127.0.0.1 and ::1 that its stub sites listen on. Set only by the
// process that launches the engine, and only in test/ (a sweep row says so). Ports, never "off".
export const STUB_ENV = 'GHOSTFLEET_BROWSER_STUB_PORTS';
export const stubPorts = (env = process.env) => String(env[STUB_ENV] || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0 && n < 65536);

// ── addresses ──────────────────────────────────────────────────────────────────────────────────
const v4n = (s) => s.split('.').reduce((n, x) => n * 256 + Number(x), 0);
// [first octet, second, prefix length]: this host (0/8), private (10/8, 172.16/12, 192.168/16), shared
// (CGNAT, 100.64/10, where a tailnet lives), loopback, link-local, benchmarking (198.18/15: a fake-IP
// DNS tool answers every name from it, then resolves the name itself), multicast and reserved.
const V4 = [[0, 0, 8], [10, 0, 8], [100, 64, 10], [127, 0, 8], [169, 254, 16], [172, 16, 12], [192, 168, 16], [198, 18, 15], [224, 0, 4], [240, 0, 4]]
  .map(([a, b, bits]) => [(a * 256 + b) * 65536, 2 ** (32 - bits)]);
const v4Blocked = (s) => { const n = v4n(s); return V4.some(([a, size]) => n >= a && n < a + size); };
// An IPv6 address as its eight 16-bit words (a dotted v4 tail, :: and a zone all read), or null.
function v6words(s) {
  s = String(s).replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!net.isIPv6(s)) return null;
  s = s.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) => `${(a * 256 + +b).toString(16)}:${(c * 256 + +d).toString(16)}`);
  const [h, t] = s.split('::');
  const head = h ? h.split(':') : [], tail = t === undefined ? [] : t ? t.split(':') : [];
  const w = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].map(x => parseInt(x, 16));
  return w.length === 8 && w.every(x => x >= 0 && x <= 0xffff) ? w : null;
}
const v4of = (a, b) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
// The v4 addresses an IPv6 one carries and reaches: v4-mapped, v4-compatible, NAT64 (well-known and
// local-use) and 6to4. Reached, because a connect to it lands on that v4 address. A list, because the
// local-use prefix 64:ff9b:1::/48 may be used at any RFC 6052 length, and nothing in the address says
// which: /48, /56, /64 and /96 put the v4 in different bits (skipping the u octet, bits 64-71), so
// every one of them is read and the caller refuses if any is blocked.
function v4inside(w) {
  const zero = (i, j) => w.slice(i, j).every(x => x === 0);
  if (zero(0, 5) && (w[5] === 0xffff || w[5] === 0)) return [v4of(w[6], w[7])];
  if (zero(0, 4) && w[4] === 0xffff && w[5] === 0) return [v4of(w[6], w[7])];
  if (w[0] === 0x64 && w[1] === 0xff9b && zero(2, 6)) return [v4of(w[6], w[7])];
  if (w[0] === 0x64 && w[1] === 0xff9b && w[2] === 1) {
    const b = w.flatMap(x => [x >> 8, x & 255]);
    return [[6, 7, 9, 10], [7, 9, 10, 11], [9, 10, 11, 12], [12, 13, 14, 15]].map(at => at.map(i => b[i]).join('.'));
  }
  if (w[0] === 0x2002) return [v4of(w[1], w[2])];
  return [];
}
const key = (ip) => { const w = v6words(ip); return w ? w.join(':') : String(ip); };
// THIS MACHINE: every address on any of its interfaces (a server's public address and a tailnet's
// included: its services on 0.0.0.0 answer there too), and its own names. Read when asked, so an
// interface that comes up later is in the next answer.
export function ownOf({ ifaces = os.networkInterfaces(), hostname = os.hostname() } = {}) {
  const addrs = new Set();
  for (const list of Object.values(ifaces || {})) for (const a of list || []) if (a && a.address) addrs.add(key(a.address));
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  const base = h.replace(/\.local$/, '');
  return { addrs, names: new Set(base ? [base, `${base}.local`, h] : []) };
}
let live = null;
export const ownHere = () => (live && Date.now() - live.at < 5000 ? live : (live = { ...ownOf(), at: Date.now() }));
// Whether an address is this machine or its network: loopback, private, link-local, shared (CGNAT),
// unspecified, multicast and reserved, the IPv6 ones (::1, ::, fc00::/7, fe80::/10, fec0::/10,
// ff00::/8), any v6 spelling of a v4 one of those, and every address of this machine's own.
export function addressBlocked(ip, own = ownHere()) {
  const s = String(ip).replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (own.addrs.has(key(s))) return true;
  if (net.isIPv4(s)) return v4Blocked(s);
  const w = v6words(s);
  if (!w) return false;
  if (w.slice(0, 7).every(x => x === 0) && w[7] <= 1) return true;
  if ((w[0] & 0xfe00) === 0xfc00 || (w[0] & 0xffc0) === 0xfe80 || (w[0] & 0xffc0) === 0xfec0 || (w[0] & 0xff00) === 0xff00) return true;
  if (w[0] === 0x2001 && w[1] === 0) return true; // Teredo: carries a server's v4 and an obfuscated client's, either may be private
  return v4inside(w).some(v4 => own.addrs.has(v4) || v4Blocked(v4));
}
const loopbackAddr = (ip) => {
  const s = String(ip).replace(/^\[|\]$/g, ''), w = v6words(s);
  if (w && w.slice(0, 7).every(x => x === 0) && w[7] === 1) return true;
  const v4s = net.isIPv4(s) ? [s] : w ? v4inside(w) : [];
  return v4s.some(v4 => v4.startsWith('127.'));
};
// A host as a URL gives it (canonical: brackets on v6, numbers made dotted), judged before any
// lookup: an address, localhost and *.localhost, *.local (mDNS: the LAN), *.internal, and this
// machine's own names. A name that RESOLVES to one of these is the proxy's to refuse.
export function hostBlocked(host, own = ownHere()) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (net.isIP(h.replace(/^\[|\]$/g, ''))) return addressBlocked(h, own);
  return h === 'localhost' || /\.(localhost|local|internal)$/.test(h) || own.names.has(h);
}
// A loopback name or address on one of the suite's stub ports: the one way through.
export const stubbed = (host, port, stub = []) => stub.includes(Number(port)) &&
  (/^(localhost|.+\.localhost)\.?$/i.test(String(host)) || loopbackAddr(host));

// ── the proxy ──────────────────────────────────────────────────────────────────────────────────
const lookupAll = (h) => dns.promises.lookup(h, { all: true, verbatim: true }).then(a => a.map(x => x.address));
// own(): this machine (ownHere). stub: the suite's ports. fleet(): ports never let through, stub or
// not. lookup(name) → addresses. refused({ host, port }) is told of each refusal; nothing else is.
// Every answer of a lookup is kept for KEEP_MS, so the engine's own check (check, before a press's
// write is asked of the server) and the proxy's connect see the same addresses.
const KEEP_MS = 30000, HANDSHAKE_MS = 10000;
export async function startProxy({ own = ownHere, stub = [], fleet = () => [], lookup = lookupAll, refused = () => {}, connect = net.connect } = {}) {
  const kept = new Map();
  const resolve = async (h) => {
    const bare = h.replace(/^\[|\]$/g, '');
    if (net.isIP(bare)) return [bare];
    const k = kept.get(h);
    if (k && Date.now() - k.at < KEEP_MS) return k.addrs;
    const addrs = await lookup(h);
    kept.set(h, { at: Date.now(), addrs });
    if (kept.size > 500) kept.delete(kept.keys().next().value);
    return addrs;
  };
  let srv;
  // { addrs } to connect to, or { why: 'local' | 'unresolved' }.
  const check = async (host, port) => {
    const o = own(), through = (a) => stubbed(a, port, stub) && !fleet().includes(Number(port)) && Number(port) !== srv.address().port;
    if (hostBlocked(host, o) && !through(host)) return { why: 'local' };
    let addrs;
    try { addrs = await resolve(host); } catch { return { why: 'unresolved' }; }
    if (!addrs.length) return { why: 'unresolved' };
    return addrs.some(a => addressBlocked(a, o) && !through(a)) ? { why: 'local' } : { addrs };
  };
  srv = net.createServer((c) => {
    c.on('error', () => {});
    c.setTimeout(HANDSHAKE_MS, () => c.destroy());
    let buf = Buffer.alloc(0), step = 'hello';
    const reply = (code) => c.write(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));
    const onData = async (d) => {
      buf = Buffer.concat([buf, d]);
      if (step === 'hello') {
        if (buf.length < 2 || buf.length < 2 + buf[1]) return;
        if (buf[0] !== 5) return c.destroy();
        const methods = buf.subarray(2, 2 + buf[1]);
        buf = buf.subarray(2 + buf[1]);
        if (!methods.includes(0)) { c.end(Buffer.from([5, 0xff])); return; }
        c.write(Buffer.from([5, 0])); step = 'ask';
      }
      if (step !== 'ask' || buf.length < 5) return;
      const atyp = buf[3], len = atyp === 1 ? 4 : atyp === 4 ? 16 : atyp === 3 ? 1 + buf[4] : -1;
      if (len < 0 || buf[0] !== 5) { reply(8); return c.end(); }
      if (buf.length < 4 + len + 2) return;
      const a = buf.subarray(4, 4 + len);
      const host = atyp === 1 ? [...a].join('.') : atyp === 3 ? a.subarray(1).toString('latin1') : `[${[...Array(8)].map((_, i) => a.readUInt16BE(i * 2).toString(16)).join(':')}]`;
      const port = buf.readUInt16BE(4 + len), rest = buf.subarray(4 + len + 2);
      step = 'wait'; c.off('data', onData); c.pause();
      if (buf[1] !== 1) { reply(7); return c.end(); }
      const ok = await check(host, port);
      if (!ok.addrs) { if (ok.why === 'local') refused({ host, port }); reply(ok.why === 'local' ? 2 : 4); return c.end(); }
      for (const ip of ok.addrs) {
        const up = await new Promise((res) => { const s = connect({ host: ip, port }); s.once('connect', () => res(s)); s.once('error', () => res(null)); });
        if (!up) continue;
        c.setTimeout(0);
        up.on('error', () => c.destroy()); c.on('close', () => up.destroy()); up.on('close', () => c.destroy());
        reply(0);
        if (rest.length) up.write(rest);
        c.pipe(up); up.pipe(c); c.resume();
        return;
      }
      reply(5); c.end();
    };
    c.on('data', onData);
  });
  await new Promise((res, rej) => { srv.once('error', rej); srv.listen(0, '127.0.0.1', res); });
  srv.unref();
  return { port: srv.address().port, check, close: () => new Promise(r => srv.close(() => r())) };
}
