// lib/know-warm-worker.mjs — the socket half of lib/know-warm.mjs ask(), on a thread of its own.
//
// The hook's reader is synchronous: it scans the log in one go, and while it does, nothing on its
// thread can read a socket. So this thread does: it connects, sends the questions, and writes each
// answer into a buffer the hook's thread shares, then wakes it. The hook's thread only ever waits,
// for as long as it chose, with Atomics.wait, and is never held by anything this thread does.
// Header slots (Int32): 0 events written (what a wait sleeps on), 1 the last answer's length,
// 2 failed (1: the connection broke or the answer was too long; 2: nothing was listening), 3 answers.
import net from 'node:net';
import { parentPort, workerData } from 'node:worker_threads';

const { sock, sab, req } = workerData;
const hdr = new Int32Array(sab, 0, 4);
const body = new Uint8Array(sab, 16);
const bump = () => { Atomics.add(hdr, 0, 1); Atomics.notify(hdr, 0); };
const fail = (code) => { if (!Atomics.load(hdr, 2)) Atomics.store(hdr, 2, code); bump(); };
const put = (line) => {
  const b = Buffer.from(line, 'utf8');
  if (b.length > body.length) return fail(1);
  body.set(b);
  Atomics.store(hdr, 1, b.length);
  Atomics.add(hdr, 3, 1);
  bump();
};
let buf = '';
const s = net.connect(sock);
s.setEncoding('utf8');
s.on('connect', () => s.write(`${JSON.stringify(req)}\n`));
s.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { put(buf.slice(0, i)); buf = buf.slice(i + 1); }
});
s.on('error', (e) => fail(e && (e.code === 'ECONNREFUSED' || e.code === 'ENOENT') ? 2 : 1));
s.on('close', () => { fail(1); parentPort.close(); });
parentPort.on('message', (m) => { try { s.write(`${JSON.stringify(m)}\n`); } catch { fail(1); } });
