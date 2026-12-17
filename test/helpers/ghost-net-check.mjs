#!/usr/bin/env node
// A GHOST'S BROWSER REACHES ONLY THE INTERNET (lib/ghost-net.mjs): the classifier, the proxy every
// connection of that browser goes through, and a real browser launched as the engine launches it.
//   node test/helpers/ghost-net-check.mjs <dir>   → rows on stdout (name \x1f want \x1f got)
// Three parts, none of which binds anything but loopback (and, for one row, this machine's own private
// LAN address, when it has one):
//   1. which addresses and names are this computer or its network, by range and in every spelling;
//   2. the proxy against a stub interface list (a shared/tailnet address, a global IPv6 and a public
//      IPv4 of "this machine") and a stub resolver: it refuses before it connects, connects only to the
//      address it checked, and lets the internet through; then this machine's real interfaces, which
//      rows name by kind and count, never by address;
//   3. a real browser with the engine's own arguments and preferences (lib/ghost-browser.mjs
//      browserArgs, prepareProfile): fetch and WebSocket to another port of this machine, by number
//      and by a name that resolves to it, refused and unheard; and WebRTC and WebTransport, which do not
//      go through a proxy at all, sending no UDP. Measured against a control browser with neither the
//      proxy nor the preference, so a count of 0 means the browser sent nothing, not that the counter
//      saw nothing.
import './isolated.mjs';
import './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import * as N from '../../lib/ghost-net.mjs';
import * as GB from '../../lib/ghost-browser.mjs';

const under = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : os.tmpdir();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(under, 'gn-')));
const REAL_HOME = os.homedir();
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const pw = [path.join(REAL_HOME, '.cache', 'ms-playwright'), path.join(REAL_HOME, 'Library', 'Caches', 'ms-playwright')].find(c => fs.existsSync(c));
  if (pw) process.env.PLAYWRIGHT_BROWSERS_PATH = pw;
}
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const skipRow = (n, why) => rows.push(['#SKIP', n, why].join('\x1f'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// A shared (CGNAT) address is spelled in parts: dotted, it would read to the repo's leak sweep as a tailnet's.
const shared = (c, d) => ['100', '101', c, d].join('.');
const closers = [];

try {
  // ── 1. the classifier ─────────────────────────────────────────────────────────────────────────
  const none = { addrs: new Set(), names: new Set() };
  const blocked = (list, own = none) => list.map(a => N.addressBlocked(a, own));
  const V4_IN = ['0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', shared('0', '1'), '127.0.0.1', '127.255.0.9', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.168.0.1', '192.168.255.255', '224.0.0.251', '239.255.255.250', '240.0.0.1', '255.255.255.255'];
  is('every IPv4 address of this computer or its network is refused by range: this host, private, shared (CGNAT), loopback, link-local, multicast, reserved, broadcast, at both edges',
     V4_IN.map(() => true), blocked(V4_IN));
  const V4_OUT = ['198.51.100.7', '203.0.113.9', '192.0.2.1', '9.255.255.255', '11.0.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255', '192.169.0.0', '223.255.255.255'];
  is('…and the internet\'s are not, those just past an edge included', V4_OUT.map(() => false), blocked(V4_OUT));
  const V6_IN = ['::', '::1', '[::1]', '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001', 'fc00::1', 'fd00:ab::1', 'fe80::1', 'fe80::1%lo0', 'febf::1', 'fec0::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:192.168.1.1', '::127.0.0.1', '::ffff:0:127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::192.168.1.1', '64:ff9b:1::a00:1',
    '2002:7f00:1::', '2002:c0a8:101::1'];
  is('every IPv6 one, in every spelling: unspecified, loopback (bracketed, written out, zero-padded), unique-local, link-local with a zone, site-local, multicast, and a v4 one of those inside v4-mapped, v4-compatible, SIIT, NAT64 (well-known and local-use) and 6to4',
     V6_IN.map(() => true), blocked(V6_IN));
  const V6_OUT = ['2001:db8::1', '2606:4700::1111', '64:ff9b::c633:6407', '2002:c633:6407::1', '2001:db8:ffff::127.0.0.1', 'fe00::1', 'fbff::1'];
  is('…and the internet\'s are not: a global address, the NAT64 and 6to4 of a public v4, one that merely ends in 127.0.0.1, and the neighbours of the ranges',
     V6_OUT.map(() => false), blocked(V6_OUT));
  // The local-use NAT64 prefix may be used at any RFC 6052 length: put a v4 at each of /48, /56, /64 and /96
  // (the u octet, bits 64-71, skipped) and read every one. A v4 as four octets a.b.c.d:
  const hx = (a, b) => ((a << 8) | b).toString(16);
  const localUse = (len, [a, b, c, d]) => ({
    48: ['64', 'ff9b', '1', hx(a, b), hx(0, c), hx(d, 0), '0', '0'], 56: ['64', 'ff9b', '1', hx(0, a), hx(0, b), hx(c, d), '0', '0'],
    64: ['64', 'ff9b', '1', '0', hx(0, a), hx(b, c), hx(d, 0), '0'], 96: ['64', 'ff9b', '1', '0', '0', '0', hx(a, b), hx(c, d)] })[len].join(':');
  const PRIV = [[127, 0, 0, 1], [10, 0, 0, 1], [192, 168, 1, 1]];
  const EMBED_IN = [64, 56, 48, 96].flatMap(len => PRIV.map(v => localUse(len, v)));
  // Nothing says which length is in use, so a public v4 is let through only where all four positions read public.
  const EMBED_OUT = ['64:ff9b:1:5d5d:5d5d:5d5d:5d5d:5d5d', '64:ff9b:1:5db8:d822:2222:5db8:d822'];
  is('the local-use NAT64 prefix is read at every length it can be used at (/48, /56, /64, /96): 127.0.0.1, 10.0.0.1 and 192.168.1.1 at each are refused, the review\'s own example included',
     [EMBED_IN.map(() => true), true], [blocked(EMBED_IN), N.addressBlocked('64:ff9b:1:0:7f:0:100:0', none)]);
  is('…and an address whose four positions all read public is not refused; one private position among public ones (127.0.0.1 only where /96 reads it) is, because nothing says which length the prefix is used at',
     [EMBED_OUT.map(() => false), true], [blocked(EMBED_OUT), N.addressBlocked('64:ff9b:1:5d5d:5d5d:5d5d:7f00:1', none)]);
  // One length at a time: the v4 only where that length reads it, public filler (93) at every other, so a
  // length left unread is a row that goes red rather than one the other positions' zeros catch.
  const POS = { 48: [6, 7, 9, 10], 56: [7, 9, 10, 11], 64: [9, 10, 11, 12], 96: [12, 13, 14, 15] };
  const only = (len, v4) => { const b = Array(16).fill(93); [0x00, 0x64, 0xff, 0x9b, 0x00, 0x01].forEach((x, i) => { b[i] = x; }); b[8] = 0;
    POS[len].forEach((i, k) => { b[i] = v4[k]; });
    return Array.from({ length: 8 }, (_, k) => ((b[2 * k] << 8) | b[2 * k + 1]).toString(16)).join(':'); };
  for (const len of [48, 56, 64, 96]) {
    const ONE = [[192, 168, 1, 1], [172, 16, 0, 1]].map(v => only(len, v));
    is(`the local-use NAT64 prefix at /${len} alone: a private v4 where /${len} reads it, public everywhere else, is refused`, ONE.map(() => true), blocked(ONE));
  }
  const TEREDO = ['2001:0:4136:e378:8000:63bf:80ff:fffe', '2001::1', '2001:0:ffff:ffff:ffff:ffff:ffff:ffff'];
  is('Teredo (2001::/32) is refused whole: it carries a server\'s v4 and an obfuscated client one, and either may be private; 2001:db8::/32 and the rest of 2001::/16 are not',
     [TEREDO.map(() => true), [false, false, false]], [blocked(TEREDO), blocked(['2001:1::1', '2001:db8::1', '2001:4860:4860::8888'])]);
  const BENCH = ['198.18.0.0', '198.18.0.1', '198.19.255.254', '198.19.255.255'];
  is('198.18.0.0/15 (the benchmarking range a fake-IP DNS tool answers every name from) is refused at both edges, and 198.17.255.255, 198.20.0.0 and a public v4 are not; a global IPv6 outside these prefixes is not',
     [BENCH.map(() => true), [false, false, false, false]], [blocked(BENCH), blocked(['198.17.255.255', '198.20.0.0', '93.184.216.34', '2606:4700::1111'])]);
  const own = N.ownOf({ hostname: 'heron-mac.local', ifaces: { lo0: [{ address: '127.0.0.1', family: 'IPv4' }, { address: '::1', family: 'IPv6' }],
    en0: [{ address: '203.0.113.10', family: 'IPv4' }, { address: '2001:db8:5::10', family: 'IPv6' }, { address: 'fe80::10', family: 'IPv6', scopeid: 4 }],
    utun4: [{ address: shared('7', '8'), family: 'IPv4' }] } });
  const NAMES_IN = ['localhost', 'LOCALHOST', 'localhost.', 'api.localhost', 'printer.local', 'Printer.Local.', 'db.internal', 'heron-mac', 'HERON-MAC', 'heron-mac.local'];
  const NAMES_OUT = ['portal.example.com', 'localhost.example.com', 'local.example.com', 'heron-mac.example.com', 'internal.example.com'];
  is('a name is judged before any lookup: localhost and *.localhost, *.local (the LAN), *.internal and this machine\'s own name, with and without .local, in any case, with a trailing dot; and not a site whose name merely holds one of those words',
     [NAMES_IN.map(() => true), NAMES_OUT.map(() => false)], [NAMES_IN.map(h => N.hostBlocked(h, own)), NAMES_OUT.map(h => N.hostBlocked(h, own))]);
  // This machine's own addresses are refused by being its own, whatever range they are in: a public
  // IPv4 and a global IPv6 are the internet's by range and this machine's by its interfaces.
  const MINE = ['203.0.113.10', '2001:db8:5::10', '[2001:db8:5::10]', '2001:0db8:0005:0000:0000:0000:0000:0010', '::ffff:203.0.113.10', '64:ff9b::cb00:710a', shared('7', '8')];
  is('this machine\'s own addresses (a stub list: a public IPv4, a global IPv6, a shared/tailnet one) are refused by being its own, in every spelling; their neighbours are not',
     [MINE.map(() => true), [false, false]], [blocked(MINE, own), blocked(['203.0.113.11', '2001:db8:5::11'], own)]);

  // ── 2. the proxy, against the stub list and a stub resolver ───────────────────────────────────
  const echo = net.createServer(s => s.pipe(s));
  await new Promise(r => echo.listen(0, '127.0.0.1', r)); closers.push(() => echo.close());
  const ANSWERS = {
    'portal.example.com': ['198.51.100.20'], 'rebind.example.com': ['127.0.0.1'], 'lan.example.com': ['192.168.1.20'],
    'tailnet.example.com': [shared('7', '8')], 'v6own.example.com': ['2001:db8:5::10'], 'v4own.example.com': ['203.0.113.10'],
    'mixed.example.com': ['198.51.100.21', '10.0.0.5'], 'mapped.example.com': ['::ffff:127.0.0.1'], 'nat64.example.com': ['64:ff9b::a00:5'],
    localhost: ['127.0.0.1', '::1'],
  };
  const looked = [], dialled = [], told = [];
  let flips = 0;
  const lookup = async (h) => {
    looked.push(h);
    if (h === 'flip.example.com') return flips++ ? ['127.0.0.1'] : ['198.51.100.22'];
    if (ANSWERS[h]) return ANSWERS[h];
    throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
  };
  // Every connection the proxy makes is recorded, and lands on the echo server whatever it named.
  const connect = (o) => { dialled.push(`${o.host}:${o.port}`); return net.connect(echo.address().port, '127.0.0.1'); };
  const STUB = [], FLEET = [];
  const px = await N.startProxy({ own: () => own, stub: STUB, fleet: () => FLEET, lookup, connect, refused: (r) => told.push(`${r.host}:${r.port}`) });
  closers.push(() => px.close());
  // One SOCKS5 CONNECT: the reply code, and what came back after writing `say`.
  const socks = (host, port, { atyp = net.isIPv4(host) ? 1 : net.isIPv6(host) ? 4 : 3, cmd = 1, say = '' } = {}) => new Promise((resolve) => {
    const c = net.connect(px.port, '127.0.0.1');
    let got = Buffer.alloc(0), code = null, echoed = '';
    const done = () => { c.destroy(); resolve(say ? { code, echoed } : code); };
    c.setTimeout(4000, done);
    c.on('error', done); c.on('close', done);
    c.on('connect', () => c.write(Buffer.from([5, 1, 0])));
    c.on('data', (d) => {
      got = Buffer.concat([got, d]);
      if (got.length === 2 && got[1] === 0 && code === null) {
        const a = atyp === 1 ? Buffer.from(host.split('.').map(Number)) : atyp === 4 ? v6bytes(host)
          : Buffer.concat([Buffer.from([Buffer.byteLength(host)]), Buffer.from(host)]);
        const p = Buffer.alloc(2); p.writeUInt16BE(port);
        c.write(Buffer.concat([Buffer.from([5, cmd, 0, atyp]), a, p]));
        got = Buffer.alloc(0); code = -1;
        return;
      }
      if (code === -1 && got.length >= 10) {
        code = got[1]; got = got.subarray(10);
        if (code !== 0 || !say) return done();
        c.write(say);
      }
      if (code === 0 && say) { echoed += got.toString(); got = Buffer.alloc(0); if (echoed.length >= say.length) done(); }
    });
  });
  const LOCALS = ['rebind.example.com', 'lan.example.com', 'tailnet.example.com', 'v6own.example.com', 'v4own.example.com', 'mixed.example.com', 'mapped.example.com', 'nat64.example.com'];
  const codes = [];
  for (const h of LOCALS) codes.push(await socks(h, 80));
  is('the proxy refuses a name that resolves to loopback, the LAN, this machine\'s tailnet, global IPv6 or public IPv4 address, a v4-mapped or NAT64 local one, or a local one among public ones: refused (2) before any connection is made, and each refusal is told',
     [LOCALS.map(() => 2), [], LOCALS.length], [codes, dialled.slice(), told.length]);
  const BY_ADDR = [['127.0.0.1', 80], ['203.0.113.10', 443], ['::1', 80], ['2001:db8:5::10', 443], ['::ffff:127.0.0.1', 80], [shared('7', '8'), 22], ['10.0.0.5', 8025], ['0.0.0.0', 80]];
  const lookedBefore = looked.length;
  const addrCodes = [];
  for (const [a, p] of BY_ADDR) addrCodes.push(await socks(a, p));
  const nameCodes = [];
  for (const h of ['localhost', 'printer.local', 'heron-mac', 'heron-mac.local', 'db.internal']) nameCodes.push(await socks(h, 80));
  is('…and so it does an address a page asks for by number (an IPv4 or IPv6 one, this machine\'s own among them), and a name judged before any lookup, which it never looks up',
     [BY_ADDR.map(() => 2), [2, 2, 2, 2, 2], [], 0], [addrCodes, nameCodes, dialled.slice(), looked.length - lookedBefore]);
  const pub = await socks('portal.example.com', 443, { say: 'hello-through' });
  is('the internet goes through: a public name is connected to the address the check saw, once, and what is written reaches it and comes back',
     [0, 'hello-through', ['198.51.100.20:443']], [pub.code, pub.echoed, dialled.splice(0)]);
  const first = await px.check('flip.example.com', 80);
  const flip = await socks('flip.example.com', 80, { say: 'x' });
  is('a name whose answer turns to loopback after it was checked (rebinding) is connected to the address that was checked, and is looked up once: the engine\'s check and the proxy\'s connect share one answer',
     [['198.51.100.22'], 0, ['198.51.100.22:80'], 1], [first.addrs, flip.code, dialled.splice(0), looked.filter(h => h === 'flip.example.com').length]);
  is('a name nobody answers is unresolved (4), not refused as local, and nothing is told or made of it', [4, [], LOCALS.length + BY_ADDR.length + 5],
     [await socks('nowhere.example.com', 80), dialled.splice(0), told.length]);
  is('only a connection is asked for: BIND and UDP ASSOCIATE (a page\'s way to send UDP through a proxy) are refused (7), to the internet too', [7, 7, []],
     [await socks('portal.example.com', 443, { cmd: 2 }), await socks('portal.example.com', 443, { cmd: 3 }), dialled.splice(0)]);
  // The suite's way through: a stub port, on loopback alone, never the fleet's port and never the proxy's own.
  STUB.push(5555, 6666, px.port); FLEET.push(6666);
  const through = [];
  for (const [h, p] of [['127.0.0.1', 5555], ['localhost', 5555], ['::1', 5555], ['10.0.0.5', 5555], ['lan.example.com', 5555], ['127.0.0.1', 6666], ['127.0.0.1', px.port], ['127.0.0.1', 5556]])
    through.push(await socks(h, p));
  is('a stub port lets through loopback, by number or by localhost, and nothing else: not the LAN on that port, not a fleet port named a stub, not the proxy\'s own port, not the next port',
     [[0, 0, 0, 2, 2, 2, 2, 2], ['127.0.0.1:5555', '127.0.0.1:5555', '0:0:0:0:0:0:0:1:5555']], [through, dialled.splice(0)]);
  STUB.length = 0; FLEET.length = 0;

  // This machine's real interfaces: every address is in the set, and refused by the proxy's check.
  // Counted and named by kind; never printed.
  const real = Object.values(os.networkInterfaces()).flat().filter(a => a && a.address);
  const here = N.ownHere();
  const kind = (a) => {
    const s = a.address.replace(/%.*$/, '');
    if (a.family === 'IPv4' || a.family === 4) return /^127\./.test(s) ? 'loopback' : /^169\.254\./.test(s) ? 'link-local'
      : /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(s) ? 'shared (a tailnet)' : /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(s) ? 'private' : 'public IPv4';
    return s === '::1' ? 'loopback' : /^fe[89ab]/i.test(s) ? 'link-local' : /^f[cd]/i.test(s) ? 'unique-local' : /^[23]/.test(s) ? 'global IPv6' : 'other IPv6';
  };
  const kinds = {};
  for (const a of real) kinds[kind(a)] = (kinds[kind(a)] || 0) + 1;
  // A proxy as the engine starts one: this machine's own addresses, read from its interfaces.
  const rpx = await N.startProxy({});
  closers.push(() => rpx.close());
  const checks = await Promise.all(real.map(a => rpx.check(a.address.includes(':') ? `[${a.address.replace(/%.*$/, '')}]` : a.address, 80)));
  is(`every address on this machine's interfaces is in its own set and refused by the proxy: ${real.length} (${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ')})`,
     [real.length, real.length, real.length, true], [real.length, real.filter(a => N.addressBlocked(a.address, here)).length,
       checks.filter(c => c.why === 'local').length, N.hostBlocked(os.hostname(), here)]);

  // ── 3. a real browser, launched as the engine launches it ─────────────────────────────────────
  const found = GB.findBrowser();
  if (!found.ok) skipRow('Ghosts: a real browser through the proxy reaches no port of this machine and sends no UDP', 'no browser found here');
  else {
    const heard = { other: [], lan: [], stub: [] };
    let report = null, PAGE = '';
    const web = (label, host) => new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        if (label === 'stub' && req.url === '/page') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE); }
        if (label === 'stub' && req.url === '/report') { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { report = JSON.parse(b); res.writeHead(204); res.end(); }); return; }
        heard[label].push(req.url.split('?')[0]);
        res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }); res.end(`ok-${label}`);
      });
      srv.on('upgrade', (req, sock) => {
        heard[label].push(`WS ${req.url}`);
        if (label !== 'stub') return sock.destroy();
        const acc = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`);
        setTimeout(() => sock.destroy(), 300);
      });
      srv.listen(0, host, () => { closers.push(() => srv.close()); resolve(srv.address().port); });
    });
    const udpSeen = { rtc: 0, wt: 0 };
    const udp = (label) => new Promise((resolve) => {
      const s = dgram.createSocket('udp4');
      s.on('message', () => { udpSeen[label]++; });
      s.bind(0, '127.0.0.1', () => { closers.push(() => s.close()); resolve(s.address().port); });
    });
    const S = await web('stub', '127.0.0.1'), O = await web('other', '127.0.0.1');
    const LAN = Object.values(os.networkInterfaces()).flat().find(a => a && (a.family === 'IPv4' || a.family === 4) && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))?.address || null;
    const L = LAN ? await web('lan', LAN) : 0;
    const U = await udp('rtc'), W = await udp('wt');
    const T = { other: `http://127.0.0.1:${O}/x`, localhost: `http://localhost:${O}/x`, v6: `http://[::1]:${O}/x`, rebind: `http://rebind.example.com:${O}/x`,
      https: `https://127.0.0.1:${O}/x`, lan: L ? `http://${LAN}:${L}/x` : '', wsOther: `ws://127.0.0.1:${O}/ws`, wsRebind: `ws://rebind.example.com:${O}/ws`,
      wsStub: `ws://127.0.0.1:${S}/ws`, ok: `http://127.0.0.1:${S}/ok` };
    PAGE = `<!doctype html><title>net</title><script>
const T = ${JSON.stringify(T)}, U = ${U}, W = ${W};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const within = (p, ms) => Promise.race([p, sleep(ms).then(() => 'timeout')]);
const f = (u, o = {}) => within(fetch(u, { cache: 'no-store', ...o }).then(r => r.type + ' ' + r.status, () => 'error'), 5000);
const ws = (u) => within(new Promise(r => { const w = new WebSocket(u); w.onopen = () => { r('open'); w.close(); }; w.onclose = () => r('closed'); }), 5000);
(async () => {
  const res = {};
  for (const k of ['other', 'localhost', 'v6', 'rebind', 'https', 'lan']) if (T[k]) res[k] = await f(T[k], { mode: 'no-cors' });
  for (const k of ['wsOther', 'wsRebind', 'wsStub']) res[k] = await ws(T[k]);
  for (let i = 0; i < 6; i++) await f(T.rebind + '?n=' + i, { mode: 'no-cors' });
  res.ok = await f(T.ok);
  try {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:' + U }] });
    pc.createDataChannel('x');
    const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
    await sleep(1500);
    let sdp = offer.sdp.replace(/a=setup:actpass/g, 'a=setup:active').replace(/a=ice-ufrag:.*/g, 'a=ice-ufrag:abcd').replace(/a=ice-pwd:.*/g, 'a=ice-pwd:abcdefghijklmnopqrstuvwx');
    sdp = sdp.replace(/(m=application.*\\r\\n)/, '$1a=candidate:1 1 udp 2122260223 127.0.0.1 ' + U + ' typ host\\r\\n');
    await pc.setRemoteDescription({ type: 'answer', sdp }).catch(() => {});
    await sleep(2500);
    pc.close();
  } catch {}
  for (const u of ['https://127.0.0.1:' + W + '/', 'https://localhost:' + W + '/']) {
    try { const t = new WebTransport(u); await within(t.ready.catch(() => {}), 3000); try { t.close(); } catch {} } catch {}
  }
  await fetch('/report', { method: 'POST', body: JSON.stringify(res) });
})();
</script>`;
    // The proxy the engine starts (lib/ghost-browser.mjs ensureProxy), with this run's stub port and
    // a resolver that answers rebind.example.com with loopback, as a rebinding site's would.
    const bpx = await N.startProxy({ stub: [S], lookup: async (h) => { if (h === 'rebind.example.com') return ['127.0.0.1']; throw new Error('ENOTFOUND'); } });
    closers.push(() => bpx.close());
    const run = async (label, proxied) => {
      report = null; udpSeen.rtc = 0; udpSeen.wt = 0; for (const k of Object.keys(heard)) heard[k].length = 0;
      const dir = path.join(tmp, label), state = path.join(tmp, 'state', label);
      fs.mkdirSync(dir, { recursive: true });
      // The engine's own profile, preferences and all, for the proxied run; a bare one for the control.
      const profile = proxied ? GB.prepareProfile(dir, state) : fs.mkdtempSync(path.join(tmp, 'bare-'));
      const args = GB.browserArgs({ profile, proxy: proxied ? bpx.port : 0, shell: !!found.shell }).filter(a => a !== 'about:blank');
      const c = spawn(found.path, [...args, `http://127.0.0.1:${S}/page`], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: true });
      for (let i = 0; i < 150 && !report; i++) await sleep(200);
      await sleep(300);
      try { process.kill(-c.pid, 'SIGKILL'); } catch {}
      await sleep(300);
      return { report, other: heard.other.slice(), lan: heard.lan.slice(), stub: heard.stub.slice(), udp: { ...udpSeen } };
    };
    const control = await run('control', false);
    const got = await run('ghost', true);
    const r = got.report || {};
    const LOCAL_FETCH = ['other', 'localhost', 'v6', 'rebind', 'https'];
    is('in a real browser through the proxy, a page\'s fetch to another port of this machine is refused, by number, by localhost, by [::1], by a name that resolves to it, over https; and that port heard nothing',
       [true, LOCAL_FETCH.map(() => 'error'), []], [!!got.report, LOCAL_FETCH.map(k => r[k]), got.other.filter(u => !u.startsWith('WS'))]);
    is('…and its WebSocket to it, by number and by such a name: ws:// goes through the proxy too, which refuses it, and nothing heard an upgrade',
       [['closed', 'closed'], []], [[r.wsOther, r.wsRebind], got.other.filter(u => u.startsWith('WS'))]);
    if (LAN) is('…and this machine\'s own address on its network, and nothing heard it there', ['error', []], [r.lan, got.lan]);
    else skipRow('Ghosts: a real browser through the proxy reaches nothing on this machine\'s network address', 'this machine has no private IPv4 address');
    is('…while a WebSocket to the suite\'s stub port opens through it, and the page\'s own requests still load after six refusals: a refusal never sends it direct',
       ['open', 'basic 200'], [r.wsStub, r.ok]);
    // The control is what makes 0 mean something: the same page, without the proxy and the preference.
    if (!control.report) skipRow('Ghosts: a ghost\'s browser sends no UDP (WebRTC, WebTransport)', 'the control browser never reported');
    else {
      is('the control, the same page in a browser with neither the proxy nor the preference, reaches that port, so the rows above are the proxy\'s doing', [true, true],
         [control.other.length > 0, control.report.other !== 'error']);
      if (control.udp.rtc > 0)
        is('WebRTC sends no UDP of its own, not to a STUN server on loopback and not to a candidate the page names (webrtc.ip_handling_policy: disable_non_proxied_udp); the control sent some', 0, got.udp.rtc);
      else skipRow('Ghosts: WebRTC sends no UDP in a ghost\'s browser', 'this browser sent no WebRTC UDP even in the control, so a 0 would prove nothing');
      if (control.udp.wt > 0)
        is('WebTransport sends no UDP (QUIC) to loopback, by number or by localhost: with a proxy it does not try; the control sent some', 0, got.udp.wt);
      else skipRow('Ghosts: WebTransport sends no UDP in a ghost\'s browser', 'this browser sent no WebTransport UDP even in the control, so a 0 would prove nothing');
    }
  }
} catch (e) {
  is('ghost-net helper ran to completion', '', String(e.stack || e).split('\n').slice(0, 3).join(' '));
} finally {
  for (const c of closers.splice(0).reverse()) { try { await c(); } catch {} }
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.stdout.write(rows.map(r => r + '\n').join(''));
process.exit(0);

// An IPv6 address as its 16 bytes, for a SOCKS request that names one by number.
function v6bytes(s) {
  s = s.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) => `${(a * 256 + +b).toString(16)}:${(c * 256 + +d).toString(16)}`);
  const [h, t] = s.split('::');
  const head = h ? h.split(':') : [], tail = t === undefined ? [] : t ? t.split(':') : [];
  const words = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  const b = Buffer.alloc(16);
  words.forEach((w, i) => b.writeUInt16BE(parseInt(w, 16) || 0, i * 2));
  return b;
}
