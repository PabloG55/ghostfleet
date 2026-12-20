// The peer of a Linux loopback socket must belong to this daemon's uid. Match the
// client's whole TCP tuple, not just its ephemeral port (which another address can use).
// Measured in Linux Docker over IPv4 and IPv6: a uid-0 client of a uid-0 daemon is
// trusted; a uid-65534 client is refused. Removing the uid check lets that second user in.
// A Mac asks the same question of lsof, below: peerUids().
import fs from 'node:fs';
import net from 'node:net';
import { spawn } from 'node:child_process';

function addressHex(addr, v6) {
  addr = addr.replace(/%.*/, '');
  if (!v6 && addr.startsWith('::ffff:') && net.isIPv4(addr.slice(7))) addr = addr.slice(7);
  if (net.isIPv4(addr)) {
    if (v6) addr = '::ffff:' + addr;
    else return addr.split('.').reverse().map(x => Number(x).toString(16).padStart(2, '0')).join('').toUpperCase();
  }
  if (!v6) return null;
  if (addr.includes('.')) {
    const i = addr.lastIndexOf(':');
    const n = addr.slice(i + 1).split('.').map(Number);
    addr = addr.slice(0, i + 1) + ((n[0] << 8) | n[1]).toString(16) + ':' + ((n[2] << 8) | n[3]).toString(16);
  }
  const [left, right] = addr.split('::');
  const a = left ? left.split(':') : [], b = right ? right.split(':') : [];
  const parts = right !== undefined ? [...a, ...Array(8 - a.length - b.length).fill('0'), ...b] : a;
  if (parts.length !== 8) return null;
  const bytes = Buffer.from(parts.map(x => x.padStart(4, '0')).join(''), 'hex');
  for (let i = 0; i < 16; i += 4) bytes.subarray(i, i + 4).reverse();
  return bytes.toString('hex').toUpperCase();
}
export function connectingUid(socket) {
  for (const v6 of [false, true]) {
    const client = addressHex(socket.remoteAddress, v6), server = addressHex(socket.localAddress, v6);
    if (!client || !server) continue;
    const endpoint = (addr, port) => `${addr}:${port.toString(16).padStart(4, '0').toUpperCase()}`;
    let lines;
    try { lines = fs.readFileSync(v6 ? '/proc/net/tcp6' : '/proc/net/tcp', 'utf8').trim().split('\n').slice(1); } catch { continue; }
    for (const line of lines) {
      const cols = line.trim().split(/\s+/);
      if (cols[1] === endpoint(client, socket.remotePort) && cols[2] === endpoint(server, socket.localPort) && cols[3] === '01' && /^\d+$/.test(cols[7])) return Number(cols[7]);
    }
  }
  return null; // An unreadable proc table is not evidence of ownership.
}

// ── a Mac ────────────────────────────────────────────────────────────────────
// The same question on macOS, which has no /proc. Without it every account on the machine had
// the owner's local trust, and a family Mac with an account each is this product's normal case.
//
// WHY lsof, MEASURED on macOS 27 as an ordinary user. netstat -anv lists no TCP socket at all,
// not even this account's: the pcblist sysctl it reads answers with its 48-byte header and no
// rows, so its pid column is not there to read. lsof reads each process's descriptors and sees
// this account's processes only: beside 199 root processes and 40-odd system accounts, its TCP
// listing named one uid, ours. So another account's connection does not read as another uid
// here, it reads as NO MATCH, and no match is refused. Run as root, lsof sees every process and
// the uid it reports is compared all the same: nothing about root is special.
//
// - THE CLIENT END, BY ITS WHOLE TUPLE AND IN ITS DIRECTION. The server's own accepted socket is
//   in this very process, so it always reads as this uid, and lsof lists it beside the client's
//   as `server->client`. Only `client->server` (lsof's name is local->foreign) is the caller's;
//   a match on the server's end would say yes to everyone.
// - ONE CHILD, AND ONE FOR A BURST. A page load opens about six connections at once. A child
//   starts GATHER_MS after the first lookup that finds none running, and every lookup asked
//   before it starts shares it. So does one asked while it runs, for a socket accepted before it
//   started; any other waits for the next child, which starts once this one is done. Measured,
//   a burst of six new connections to a scratch server: starting at once with neither rule took
//   two children in 7 bursts of 10; with the second rule, 4 of 30, each for a socket accepted
//   after the child had started; with both, 30 of 30 took one. -b and -O: without them lsof
//   forks a helper of its own on every run (seen in the process table), and with them a run
//   took 60ms instead of 95ms.
// - BOUNDED, AND NEVER WAITED ON SYNCHRONOUSLY. A child still running at PEER_UID_TIMEOUT_MS is
//   killed by its pid and its whole batch reads as unknown. An answer is kept per socket, so a
//   kept-alive request asks nothing; an unknown is not kept, so that socket's next request asks
//   again. Empty output is unknown too: the server's own end is always there to list, so lsof
//   printing nothing at all means lsof failed, not that nobody matched.
// A child's answer holds only for a socket accepted before the child started (accepted(), which
// the listener calls on each connection, numbers them): the client end was there for lsof to
// find, and while the server holds its end, an ESTABLISHED socket with that whole tuple can only
// be that connection's client. One asked before the child started was accepted before it too.
const LSOF = '/usr/sbin/lsof';
export const PEER_UID_TIMEOUT_MS = 2000;
const GATHER_MS = 3;
const OUTPUT_MAX = 1 << 20;

const bare = (a) => {
  a = String(a || '').replace(/^\[|\]$/g, '').replace(/%.*/, '').toLowerCase();
  return a.startsWith('::ffff:') && net.isIPv4(a.slice(7)) ? a.slice(7) : a;
};
const tupleOf = (s) => {
  const t = { client: bare(s.remoteAddress), clientPort: s.remotePort, server: bare(s.localAddress), serverPort: s.localPort };
  return t.client && t.server && t.clientPort > 0 && t.serverPort > 0 ? t : null;
};

// `lsof -Fpun`: `p<pid>` opens a process, `u<uid>` is its uid, and `n<local>-><foreign>` names
// one of its sockets. The uid of every process holding the client end of `t`, or null: when none
// does, when one of them has no readable uid, or when they disagree.
export function clientEndUid(text, t) {
  const want = `${t.client} ${t.clientPort} ${t.server} ${t.serverPort}`;
  const uids = new Set();
  let uid = null, unreadable = false;
  for (const line of String(text).split('\n')) {
    const k = line[0], v = line.slice(1).trim();
    if (k === 'p') uid = null;
    else if (k === 'u') uid = /^\d+$/.test(v) ? Number(v) : null;
    else if (k === 'n') {
      const m = /^(.+):(\d+)->(.+):(\d+)$/.exec(v);
      if (!m || `${bare(m[1])} ${Number(m[2])} ${bare(m[3])} ${Number(m[4])}` !== want) continue;
      if (uid === null) unreadable = true; else uids.add(uid);
    }
  }
  return !unreadable && uids.size === 1 ? [...uids][0] : null;
}

// One lookup service: lookup(socket) starts the question, or joins the one already asked, and
// returns a promise to await before known(socket) is read, or null when there is nothing to wait
// for. known(socket) is the client end's uid, or null for unknown. `lsof` and `timeout` are for
// the suite's stubs.
export function peerUids({ lsof = LSOF, timeout = PEER_UID_TIMEOUT_MS } = {}) {
  const answers = new WeakMap();      // socket -> { uid }, or the promise while it is asked
  const order = new WeakMap();        // socket -> its number in the order it was accepted
  const stats = { spawned: 0, killed: 0 };
  let waiting = [], running = null, queued = false, acceptedSoFar = 0;
  const selector = (t) => `-iTCP@${net.isIPv6(t.server) ? `[${t.server}]` : t.server}:${t.serverPort}`;
  const next = () => { if (!queued && !running && waiting.length) { queued = true; setTimeout(start, GATHER_MS); } };
  function start() {
    queued = false;
    if (running || !waiting.length) return;
    const batch = waiting; waiting = [];
    const at = new Set(batch.map(b => selector(b.t)));
    let out = '', done = false, child = null, timer = null;
    // null: unknown for the whole batch, and not kept.
    const settle = (text) => {
      if (done) return;
      done = true; running = null; clearTimeout(timer);
      for (const b of batch) {
        if (text === null) answers.delete(b.socket); else answers.set(b.socket, { uid: clientEndUid(text, b.t) });
        b.resolve();
      }
      next();
    };
    running = { batch, at, upTo: acceptedSoFar };
    try { child = spawn(lsof, ['-n', '-P', '-w', '-b', '-O', '-Fpun', '-sTCP:ESTABLISHED', ...at], { stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch { return settle(null); }
    if (child.pid) stats.spawned++;
    const kill = () => { if (done) return; stats.killed++; try { process.kill(child.pid, 'SIGKILL'); } catch {} settle(null); };
    timer = setTimeout(kill, timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; if (out.length > OUTPUT_MAX) kill(); });
    child.on('error', () => settle(null));                   // no lsof to run
    child.on('close', (code, signal) => settle(signal || !out.trim() ? null : out));
  }
  return {
    stats,
    accepted(socket) { order.set(socket, ++acceptedSoFar); },
    known(socket) { const a = answers.get(socket); return a && !(a instanceof Promise) ? a.uid : null; },
    lookup(socket) {
      const a = answers.get(socket);
      if (a) return a instanceof Promise ? a : null;
      const t = tupleOf(socket);
      if (!t) return null;
      const n = order.get(socket);
      const joins = running && n !== undefined && n <= running.upTo && running.at.has(selector(t));
      const p = new Promise((resolve) => (joins ? running.batch : waiting).push({ socket, t, resolve }));
      answers.set(socket, p);
      next();
      return p;
    },
  };
}
const mac = peerUids();
export const peerUidLookup = (socket) => mac.lookup(socket);
export const peerUidKnown = (socket) => mac.known(socket);
export const peerUidAccepted = (socket) => mac.accepted(socket);
