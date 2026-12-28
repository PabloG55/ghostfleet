// lib/browser.mjs — a headless Chrome, and the smallest client that can drive one.
//
// Lifted OUT of the phone client's first browser check rather than copied beside it,
// including a hand-rolled WebSocket written because the global one arrived in node 22 and
// this package targets node >= 18 (CI pins 20 on purpose, to keep testing the floor).
//
// It is the one copy now. The check it was lifted from kept its own while it carried 502
// assertions, so the two were not converged in the change that added `bin/fleet-look.mjs`;
// that check went with the client it drove, and its successor, test/helpers/phone-check.mjs,
// drives the browser through this module like every other check.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { contentSecurityPolicy } from './csp.mjs';

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// How long to let each stage take. GRACE is generous because the measurements behind this
// file were taken on a machine at load average 30, where a browser that shuts down in
// 200ms idle takes very much longer — and the cost of being too impatient is falling back
// to a kill, which is exactly what this is trying to stop being the normal path.
const GRACE_MS = 3000;         // for Chrome to answer Browser.close and go
const KILL_MS = 2000;          // for the group to die after SIGKILL
const REMOVE_TRIES = 5;
// LONGER THAN THE RECREATION WINDOW, and the first version was not. A straggler was measured
// putting `Default` back about 200ms after the directory was removed; with a 120ms pause the
// check ran BEFORE that and read "gone", returned happy, and the directory reappeared a
// moment later. Four of four paths leaked that way while every process count said zero — a
// check that samples inside the window it is trying to rule out is not a check.
const REMOVE_PAUSE_MS = 400;

// ── is there a Chrome ─────────────────────────────────────────────────────
export function findChrome() {
  const named = process.env.CHROME || process.env.CHROME_PATH;
  // AN EXPLICIT CHROME THAT IS NOT THERE IS AN ERROR, not a hint. The first version put
  // $CHROME at the head of a candidate list and fell through when it did not exist, so
  // setting it to a wrong path silently ran a DIFFERENT browser — the caller believes it
  // is measuring the build it named and is measuring another one. Found by writing the
  // test for "no chrome": the case could not be simulated, because there was no way to
  // turn Chrome off. That it was untestable was the symptom.
  if (named && !isFile(named)) return null;
  const tries = [named, ...CHROME_PATHS].filter(Boolean);
  for (const t of tries) if (isFile(t)) return t;
  return null;
}
// Where a Chrome or a Chromium usually is, on a Mac and on Linux. lib/ghost-browser.mjs starts from
// this same list and looks further (Edge, PATH, the Playwright caches), so the two cannot drift apart.
export const CHROME_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/opt/google/chrome/chrome',
];
export const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

function wsConnect(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(Number(u.port), u.hostname, () => {
      sock.write(`GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
        `Host: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    sock.on('error', reject);
    let buf = Buffer.alloc(0), open = false, frag = Buffer.alloc(0);
    const onText = [], onClose = [];
    // A socket that ends before the handshake would leave this promise pending forever; one
    // that ends after it tells whoever is still waiting on a reply (see connect).
    sock.on('close', () => { if (!open) reject(new Error('the debugging socket closed before the handshake')); for (const f of onClose) f(); });
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!open) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buf.slice(0, end).toString('latin1');
        if (!/^HTTP\/1\.1 101/.test(head)) { reject(new Error('handshake refused: ' + head.split('\r\n')[0])); return; }
        buf = buf.slice(end + 4); open = true;
        resolve(api);
      }
      // Frames, for as long as a whole one is in the buffer.
      for (;;) {
        if (buf.length < 2) return;
        const fin = (buf[0] & 0x80) !== 0, opcode = buf[0] & 0x0f;
        let len = buf[1] & 0x7f, at = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
        if (buf.length < at + len) return;                       // the rest is still in flight
        const payload = buf.slice(at, at + len);
        buf = buf.slice(at + len);
        if (opcode === 0x9) { sock.write(frame(payload, 0xa)); continue; }   // ping -> pong
        if (opcode === 0x8) { try { sock.end(); } catch {} return; }         // close
        if (opcode === 0x1 || opcode === 0x0) {
          frag = Buffer.concat([frag, payload]);
          if (fin) { const text = frag.toString('utf8'); frag = Buffer.alloc(0); for (const f of onText) f(text); }
        }
      }
    });
    // A client frame is always masked; the mask is four random bytes XORed over the body.
    function frame(payload, opcode = 0x1) {
      const mask = crypto.randomBytes(4);
      const body = Buffer.from(payload);
      for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
      const n = body.length;
      const head = n < 126 ? Buffer.from([0x80 | opcode, 0x80 | n])
        : n < 65536 ? Buffer.concat([Buffer.from([0x80 | opcode, 0xfe]), u16(n)])
        : Buffer.concat([Buffer.from([0x80 | opcode, 0xff]), u64(n)]);
      return Buffer.concat([head, mask, body]);
    }
    const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
    const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
    const api = {
      onMessage: (f) => onText.push(f),
      onClose: (f) => onClose.push(f),
      send: (text) => sock.write(frame(Buffer.from(text, 'utf8'))),
      close: () => { try { sock.end(); } catch {} },
    };
  });
}

// NO ANSWER IS AN ANSWER TOO. A CDP reply was awaited with no deadline, so a Chrome that
// stopped answering — a wedged renderer, a browser that died with the socket half-open —
// left the caller awaiting forever: no error, no row, and on the macOS CI leg a job that
// sat silent inside a fleet-look group until the 30-minute timeout cancelled it, with a
// Chrome and a node still alive at the cancel. So every call has a deadline and fails
// NAMING the method, and a socket that closes fails everything still waiting on it. A
// minute is far above any single call here (the slowest are screenshots of a tall page);
// what it bounds is the call that is never coming back.
const CALL_MS = 60000;
export async function connect(wsUrl, callMs = CALL_MS) {
  return cdpOver(await wsConnect(wsUrl), callMs);
}
// THE SAME CLIENT OVER ANY WIRE. `ws` is any { onMessage(fn), onClose(fn), send(text), close() }: the
// WebSocket above is one, and --remote-debugging-pipe (lib/ghost-browser.mjs) is the other, whose
// messages are the same JSON split by a NUL byte instead of a frame. One copy of the deadline, the
// event dispatch and the fail-on-close below, rather than a second client that forgets one of them.
export const SESSION_GONE = 'its page or frame went before it answered';
export function cdpOver(ws, callMs = CALL_MS) {
  let id = 0; const waits = new Map();
  // A call made after the wire is gone fails at once, naming its method, instead of waiting out its
  // deadline for an answer nothing can send.
  let gone = false;
  // EVENTS WERE BEING DROPPED ON THE FLOOR, and silently: a CDP message with no `id` is an
  // event, this router only matched replies, so every Network.* / Page.* notification
  // arrived and was discarded. Nothing failed — a caller that enabled a domain simply
  // never heard from it, which reads as "the domain does not work" rather than as a
  // missing subscription. One line of dispatch is the difference between a screenshot and
  // a screenshot that can say WHICH REQUESTS the page made to look like that.
  const evs = new Set();
  ws.onMessage(data => {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); return; }
    // A listener that throws must not take the socket down with it: the reader loop is
    // shared by every reply still in flight.
    if (m.method) for (const fn of evs) { try { fn(m.method, m.params || {}, m.sessionId); } catch {} }
    // A SESSION THAT HAS GONE ANSWERS NOTHING, so what was still asked of it fails now, naming its
    // method. Each of those calls used to wait its whole deadline: a page that swaps the frames of
    // another site takes one away just as it is being read, and that one read cost 30 s.
    if (m.method === 'Target.detachedFromTarget' && m.params?.sessionId) {
      for (const [i, f] of waits) if (f.sid === m.params.sessionId) { waits.delete(i); f({ error: { message: `${f.method}: ${SESSION_GONE}` } }); }
    }
  });
  // `heard(result)`: called the moment a successful answer is read, before any message read after
  // it is handled. A .then() on the promise runs later than that: messages that arrive together
  // are all handled first, events included, so a caller that has to know which events came before
  // the answer (lib/ghost-browser.mjs pageWindow) cannot learn it from the promise.
  // `ms`: a deadline of its own, Infinity for a call whose answer matters however late it comes. One that
  // is never answered still ends when its session or the browser goes.
  const send = (method, params = {}, sessionId, heard, ms = callMs) => new Promise((res, rej) => {
    if (gone) { rej(new Error(`${method}: the browser is gone`)); return; }
    const i = ++id;
    // unref: the deadline alone must not hold a process open. While Chrome is there the
    // socket does that, and once it is gone the close below has already answered.
    const t = ms === Infinity ? null : setTimeout(() => { waits.delete(i); rej(new Error(`${method}: no answer from Chrome in ${ms / 1000}s`)); }, ms);
    t?.unref();
    waits.set(i, Object.assign(m => {
      clearTimeout(t);
      if (m.error) { rej(new Error(JSON.stringify(m.error))); return; }
      if (heard) { try { heard(m.result); } catch {} }
      res(m.result);
    }, { sid: sessionId || null, method }));
    ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const closed = [];
  ws.onClose(() => {
    gone = true;
    for (const [i, f] of waits) { waits.delete(i); f({ error: { message: 'the debugging socket closed with this call unanswered' } }); }
    for (const f of closed) { try { f(); } catch {} }
  });
  // Returns its own remover rather than taking one: a caller that has to keep the exact
  // function reference to unsubscribe usually does not, and a leaked listener on a
  // long-lived socket is a slow leak nobody attributes here.
  const onEvent = (fn) => { evs.add(fn); return () => evs.delete(fn); };
  return { send, onEvent, onClose: (fn) => closed.push(fn), gone: () => gone, close: () => ws.close() };
}
// ── WHAT A CHROME ACTUALLY IS, AND WHY KILLING IT DOES NOT ────────────────
// MEASURED on this profile: TEN processes, all carrying `--user-data-dir=<profile>` — one
// browser and nine renderer/GPU/utility helpers. `chrome.kill()` signals the one we
// spawned. The other nine are not its children in any sense the kernel will act on, they
// do not notice, and they still hold the profile open.
//
// AND THE PROFILE REMOVAL DOES NOT FAIL, WHICH IS WHY THIS HID FOR SO LONG. The obvious
// theory is that rmSync throws ENOTEMPTY into a swallowing catch. It does not throw at
// all: POSIX unlink removes a directory entry regardless of who holds the file open, so
// rmSync SUCCEEDS, reports nothing, and 200ms later the surviving helpers have recreated
// the directory — measured, coming back first with `Default`, then `Local State`,
// `first_party_sets.db` and the rest as they carry on writing. There is no error anywhere
// to catch or report. The leftover is not a failed removal, it is a successful removal of
// a directory that then came back, and no amount of retrying a doomed rmSync fixes that.
// The processes have to be dead FIRST. That is the whole shape of what follows.
//
// Which is also why the SIGKILL fallback goes to the process GROUP: a SIGKILLed process
// cannot execute another instruction, so it cannot recreate anything, and the rmSync after
// a group kill is safe in a way the rmSync after a top-level kill never was.
// ON LINUX THE GROUP IS NOT PROVABLY THE WHOLE BROWSER, and a SIGKILL is not yet an exit: a
// CI runner counted one process still alive a second after the group had been killed. So the
// pids are also read from /proc before the kill (the group's members and every descendant,
// whichever group each is in), killed one by one, and waited for. A process that had already
// re-parented away from the browser and left its group is not findable this way.
//
// One copy, for every browser this package starts: launch() below, whose profile is thrown away,
// and a ghost's own (lib/ghost-browser.mjs), whose profile stays. `pid` leads its own group
// (spawned detached, or started by the Mac's `open`, which gives an app a group of its own);
// `exited()` says whether that pid is still the browser's; `killSelf` ends the leader when the
// group cannot be signalled (the group is gone already, or no permission).
export function processTree({ pid, exited = () => false, killSelf = () => {} }) {
  const procStat = (p) => {
    try {
      const s = fs.readFileSync(`/proc/${p}/stat`, 'utf8');
      const [state, ppid, pgrp] = s.slice(s.lastIndexOf(')') + 2).split(' ');
      return { pid: p, state, ppid: Number(ppid), pgrp: Number(pgrp) };
    } catch { return null; }
  };
  const procs = () => {
    if (process.platform !== 'linux' || !pid) return [];
    const all = fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map((n) => procStat(Number(n))).filter(Boolean);
    // Once the browser has been reaped its pid may be someone else's, so only the group counts.
    const reaped = exited();
    const mine = new Set(all.filter((p) => p.pgrp === pid || (!reaped && p.pid === pid)).map((p) => p.pid));
    for (let grew = true; grew;) {
      grew = false;
      for (const p of all) if (!mine.has(p.pid) && mine.has(p.ppid)) { mine.add(p.pid); grew = true; }
    }
    return [...mine];
  };
  // Synchronous, because the signal and `exit` paths have no later turn to wait in. A zombie
  // has already exited, and the browser stays one until this process gets to reap it.
  const waitGone = (pids, ms) => {
    const t0 = Date.now(), nap = new Int32Array(new SharedArrayBuffer(4));
    const alive = (p) => { const st = procStat(p); return !!st && st.state !== 'Z' && st.state !== 'X'; };
    while (pids.some(alive) && Date.now() - t0 < ms) Atomics.wait(nap, 0, 0, 20);
  };
  const kill = () => {
    if (!pid) return;
    const mine = procs();
    // Negative pid = the whole process group, which detached: true gave Chrome to itself.
    try { process.kill(-pid, 'SIGKILL'); }
    catch { try { killSelf(); } catch {} }      // group gone already, or no permission
    for (const p of mine) { try { process.kill(p, 'SIGKILL'); } catch {} }
    waitGone(mine, 2000);
  };
  return { kill, procs };
}

// REMOVE, AND CHECK IT STAYED REMOVED. A single attempt cannot tell "gone" from "gone and put
// back", and those are the two outcomes this exists to separate. Re-checking after a pause is the
// only thing that can, and a path that came back means something is still writing: `kill` ends it
// before the next try. Present means the entry itself, read with lstat: a profile's SingletonLock is
// a link to a name that is not a file (`<host>-<pid>`), which existsSync reports as absent while
// the link is still there. Returns the paths still there after every try, and the last error.
export const present = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
export async function removeStaying(paths, kill = () => {}) {
  let last = null, left = paths.filter(present);
  for (let i = 0; i < REMOVE_TRIES; i++) {
    for (const p of paths) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { last = e; } }
    await sleep(REMOVE_PAUSE_MS);
    left = paths.filter(present);
    if (!left.length) return { left, last };   // and it stayed gone
    kill();                                    // something is still writing: end it
  }
  return { left, last };
}

// ── a browser, with its own profile and its own debugging port ────────────
// Port 0 and a fresh profile, for the reason the suite already documents about ports:
// two workers photographing at once must not land on each other, and a shared profile is
// the same trap wearing a different name.
//
// It THROWS rather than exiting. A library that calls process.exit decides its caller's
// error handling for it — the suite wants a skip-with-a-reason, fleet-look wants a
// message on stderr, and only the caller knows which.
// `args` are extra Chrome switches, appended — the one caller that needs them drives the
// phone client's conversation mode, and a microphone in headless Chrome is a switch
// (--use-fake-device-for-media-stream, --use-file-for-fake-audio-capture=<wav>).
// The browser's own temp folder: inside its profile, so it is removed with it (launch, below).
const tmpOf = (profile) => path.join(profile, 'tmp');

// ── A CHROME THAT NEVER ANSWERED ITS FIRST PAGE IS STARTED AGAIN, ONCE ────
// On macOS CI runners a new Chrome now and then stops for good a moment after it starts: its port is
// up, Target.createTarget and attachToTarget are answered, and the next call (Page.enable or
// Runtime.enable) never is. Eight times in about 2100 macOS shards, in six different groups, on two
// runner images, and not once in the Linux logs read beside them. Green runs are nowhere near the
// limit: they open a browser and do all their work in seconds. In the one log whose lines time it, it
// was the BROWSER that had stopped and not the page: launch to exit took 67.1s, the 60s deadline and
// the 6.5s closeOnce() spends on a browser that answers nothing (measured by stopping one; a stopped
// page costs 0.5s). What it is stuck in is not known, so this survives it and does not fix it.
//   THE LINE IS launch() ITSELF. Until it returns, no caller has asked this browser anything, so a
// new one cannot hide an answer anybody got. Nothing past that line is ever redone here: a browser
// that goes silent later fails, and so does a call that is answered with an error, a browser that
// dies, and a second Chrome that is silent too.
//   IT IS SAID EVERY TIME, never quietly: on stderr, or in the file $CF_BROWSER_LOG names, which is
// the suite's (test/run.sh prints it under the group it happened in and counts it at the end).
export async function launch(opts = {}) {
  try { return await startOne(opts); }
  catch (e) {
    if (!e || !e.silent) throw e;
    const line = `${path.basename(process.argv[1] || 'node')}: Chrome never answered its first page (${e.message}); ${e.silent}. Started a new one, once.`;
    const log = process.env.CF_BROWSER_LOG;
    try { if (log) fs.appendFileSync(log, line + '\n'); else process.stderr.write(line + '\n'); } catch {}
    return startOne(opts);
  }
}
// What a silent browser's main thread is in, innermost call first: the one thing that can say WHY, and
// it is gone once the process is killed. macOS's own `sample` reads it from outside, so the browser
// need not answer. Only for the suite (it takes seconds, and its reader is whoever reads the CI log).
async function stuckIn(pid, dir) {
  if (process.platform !== 'darwin' || !process.env.CF_BROWSER_LOG) return '';
  const file = path.join(dir, 'sample.txt');
  await new Promise((res) => execFile('/usr/bin/sample', [String(pid), '1', '-file', file], { timeout: 20000 }, () => res()));
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch {}
  // The call graph: one frame a line, deeper to the right, the busiest branch first.
  const frames = [];
  let deep = -1;
  for (const l of lines.slice(lines.findIndex((x) => /main-thread/.test(x)) + 1)) {
    const m = l.match(/^([\s+!:|]*)\d+ (.+?) {2}\(in (.+?)\)/);
    if (!m || m[1].length <= deep) break;
    deep = m[1].length; frames.push(`${m[2]} (${m[3]})`);
  }
  return frames.slice(-8).reverse().join(' < ');
}
async function startOne({ width = 1280, height = 800, scale = 2, mobile = false, args = [], callMs = CALL_MS, replaceStuckPage = false, cspRow = true } = {}) {
  const chromePath = findChrome();
  if (!chromePath) throw new Error('no chrome: not found in the usual places (set CHROME=<path>)');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-browser-'));
  fs.mkdirSync(tmpOf(profile), { mode: 0o700 });
  let chromeErr = '';
  // detached, so Chrome leads its OWN process group. Without it the only group available is
  // node's, and killing that kills the caller. See killTree below for what the group buys.
  // --use-mock-keychain/--password-store=basic: a fresh profile otherwise asks the macOS
  // keychain for a store, and that raises a modal on the owner's screen mid-run.
  const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars',
    '--use-mock-keychain', '--password-store=basic',
    // MUTED, ALWAYS. A headless browser still plays sound to the machine's speakers, and a
    // run that drove the phone client's voice read its replies aloud on the owner's desk.
    // Muting leaves Web Audio running — the clock advances, an analyser still reads levels
    // — so nothing a test measures changes; only the room stops hearing it.
    '--mute-audio',
    // ...but the CLOCK is still the sound card's. Web Audio renders when the output device
    // asks for the next buffer, so a machine whose device is not pulling — measured on a dev
    // Mac: an AudioContext that said "running" and advanced 5 ms in 800 — has a page whose
    // audio never plays out, and every row that waits for an answer to be read waits
    // forever. CI's runners pull, so it was red on one desk and green everywhere else. This
    // swaps the device for Chrome's own timer-driven sink: 805 ms in 800, on the same Mac in
    // the same minute. It also makes "never on the speakers" true by construction rather
    // than by a mute switch.
    '--disable-audio-output',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', ...args, 'about:blank'],
    // ITS TEMP FOLDER IS INSIDE ITS PROFILE, so whatever it leaves there goes when the profile
    // goes. Chrome writes files of its own to TMPDIR (a fetch it downloads to disk is
    // `com.google.Chrome.chrome_url_fetcher_*`, measured on Linux), and deletes them when it is
    // done with them; a Chrome killed in the middle never is. The profile is removed after the
    // kill (closeOnce), and TMPDIR was not part of it: a launch that was stopped while Chrome was
    // still starting left one such file behind on a Linux runner, in a folder the caller was told
    // was its own.
    { stdio: ['ignore', 'ignore', 'pipe'], detached: true, env: { ...process.env, TMPDIR: tmpOf(profile) } });
  chrome.stderr.on('data', (d) => { chromeErr += String(d); });
  chrome.on('error', (e) => { chromeErr += String((e && e.message) || e); });

  const tree = processTree({ pid: chrome.pid, exited: () => chrome.exitCode !== null || chrome.signalCode !== null,
                             killSelf: () => chrome.kill('SIGKILL') });
  const killTree = tree.kill;

  // A SYNCHRONOUS LAST RESORT, and it is not belt-and-braces for its own sake. close() has
  // to be async — asking Chrome to shut down means waiting for it to do so — and an async
  // close has one failure mode: a caller that forgets to await it before process.exit().
  // That is not hypothetical, it is the bug this file is being edited for, in a new costume.
  // An `exit` handler runs on EVERY exit including process.exit(), and both halves of the
  // hard path are synchronous, so the worst a missed await can now cost is the graceful
  // shutdown — never a leaked process and never a leftover directory.
  let shut = false;
  const hardClose = () => {
    if (shut) return; shut = true;
    killTree();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  };
  process.on('exit', hardClose);
  // A SIGNAL IS NOT AN EXIT: node runs no `exit` handler when SIGTERM or SIGINT ends it, and
  // Chrome, detached into its own group, receives neither. A caller killed by a timeout left a
  // headless Chrome running for good, one for every attempt. So the same hard path runs on the
  // signal, and the signal is then raised again, unless the caller listens for it itself and so
  // decides how the process ends.
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'].map((sig) => {
    const on = () => { hardClose(); if (!process.listenerCount(sig)) process.kill(process.pid, sig); };
    process.once(sig, on);
    return [sig, on];
  });

  let ws = null;                 // BEFORE close, because close's body reads it
  let closing = null;
  const exited = () => chrome.exitCode !== null || chrome.signalCode !== null;
  const waitExit = async (ms) => {
    const t0 = Date.now();
    while (!exited() && Date.now() - t0 < ms) await sleep(25);
    return exited();
  };

  const closeOnce = async () => {
    // 1. ASK. Browser.close makes Chrome run its own shutdown, which is the only thing in
    //    this file that reaches the other nine processes by their own cooperation rather
    //    than by force. Raced against a timeout because Chrome frequently exits WITHOUT
    //    answering — the reply and the socket die together — so awaiting the reply alone
    //    hangs forever on the successful path.
    if (ws) {
      try { await Promise.race([ws.send('Browser.close'), sleep(GRACE_MS)]); } catch {}
      try { ws.close(); } catch {}
    }
    // 2. VERIFY, rather than assume the ask landed.
    if (!(await waitExit(GRACE_MS))) { killTree(); await waitExit(KILL_MS); }
    // 2b. SWEEP THE GROUP EVEN WHEN THE ASK WORKED. This is not "kill harder" replacing the
    //     ask — the ask is what shut Chrome down, and by construction this can only reach a
    //     process that OUTLIVED that clean shutdown, which is precisely a process the ask
    //     failed to take with it. A process group outlives its leader while any member is
    //     left, so `-pid` still addresses the stragglers after the browser itself has gone,
    //     and SIGKILL is what makes the removal below safe: a killed process cannot come
    //     back to recreate what was just removed.
    killTree();
    // 2c. AND NOBODY READS ITS STDERR ANY MORE. Chrome's crash handler has that pipe too, in a process
    //     group of its own that no kill above reaches. After a Chrome that lived 20 s it stayed for half a
    //     minute to three, and the open pipe kept the caller's process there with it, long after its last row.
    chrome.stderr.destroy();
    // 3. REMOVE, AND CHECK IT STAYED REMOVED. A single attempt cannot tell "gone" from
    //    "gone and put back", and those are the two outcomes this whole function exists to
    //    separate. Re-checking after a pause is the only thing that can.
    shut = true;                                   // the hard path has nothing left to do
    process.removeListener('exit', hardClose);
    for (const [sig, on] of signals) process.removeListener(sig, on);
    const { left, last } = await removeStaying([profile], killTree);
    if (!left.length) return;                      // and it stayed gone
    // NOT SWALLOWED. If it is still there, something outlived every ask and every kill, and
    // the caller is the only one who can decide what that means. Silence is what let 145 of
    // these accumulate unattributed.
    process.emitWarning(`fleet browser profile survived cleanup: ${profile}` +
      (last ? ` (last error ${last.code || last.message})` : ' (removed, then recreated)'),
      'BrowserCleanupWarning');
  };
  // Memoised: close() is called twice on some paths (a caller's finally after an explicit
  // close), and a second Browser.close on a dead socket would throw where the first
  // succeeded. Returning the SAME promise also means a second await waits for the first
  // call's work rather than racing it.
  const close = () => (closing ||= closeOnce());
  // Chrome writes the port it chose into the profile; polling for that file is the only
  // way to learn it when you asked for 0. Thirty seconds, not ten — a runner starting
  // Chrome under load is slower than a laptop starting it idle.
  let devtools = '';
  for (let i = 0; i < 600 && !devtools; i++) {
    try {
      const [port, pathPart] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
      if (port && pathPart) devtools = `ws://127.0.0.1:${port.trim()}${pathPart.trim()}`;
    } catch {}
    if (!devtools) await sleep(50);
  }
  if (!devtools) { await close(); throw new Error('no chrome: did not start in 30s ' + chromeErr.split('\n')[0].slice(0, 120)); }

  // NOT `let ws` again: the holder is declared above close() on purpose. Re-declaring it
  // here would shadow it, close() would read a forever-null outer one, and the two failure
  // paths either side of this line would silently skip the graceful shutdown.
  try { ws = await connect(devtools, callMs); }
  catch (e) { await close(); throw new Error('no chrome: ' + String((e && e.message) || e)); }
  // ONE TAB, OR MORE THAN ONE IN THE SAME BROWSER. A second tab is a second target with its
  // own session, and it shares the first's profile — its localStorage above all — which is
  // the point of asking for one: two tabs of one origin are what overwrite each other.
  const open = async () => {
    const { targetId } = await ws.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await ws.send('Target.attachToTarget', { targetId, flatten: true });
    const call = (m, p = {}) => ws.send(m, p, sessionId);
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Log.enable');
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
    return { call, evaluate: evaluator(call), sessionId, targetId };
  };
  // EVERY POLICY VIOLATION OF THE RUN, from every tab and every navigation. The browser reports a
  // refused load as a Log entry of source "security" naming the blocked URL, and a refused image
  // is otherwise invisible: the page just draws without it. cspViolations() returns them all, and
  // the library ends every run on one row that asks for none (hookCspRow above).
  const violations = [];
  if (cspRow) hookCspRow();
  ws.onEvent((m, p) => {
    if (m === 'Log.entryAdded' && p.entry && /Content Security Policy|Content-Security-Policy/i.test(p.entry.text || ''))
      { const v = String(p.entry.text).replace(/\s+/g, ' ').slice(0, 220) + (p.entry.url ? ' @ ' + p.entry.url : ''); violations.push(v); if (cspRow) RUN_VIOLATIONS.push(v); }
  });
  // THE FIRST TAB IS STILL THE LAUNCH, and a launch that fails ends the browser it started, as the
  // two failures above do. This one did not: a first tab whose opening failed (any of open()'s
  // calls unanswered in its deadline) threw out of launch() with Chrome running and nothing left to
  // stop it. The caller never got a `close`, and Chrome's child handle and debugging socket kept
  // the caller's process alive for good: its rows printed, its finally ran, and it never exited.
  // Reproduced by a launch whose every call has a 0ms deadline: thrown, then still running 20s
  // later with eleven Chrome processes on its profile. A macOS CI job was left in exactly that state
  // when its 45-minute timeout cancelled it: a Chrome and a node still alive, and nothing else
  // the node had started.
  //   A first tab that was not ANSWERED is marked `silent`, with what is known of the browser, for
  // launch() above to start another. Whether the browser itself still answers is asked first, and one
  // that does not is killed: asking it to close would only wait out two more deadlines.
  let cur;
  try { cur = await open(); }
  catch (e) {
    if (/: no answer from Chrome in /.test(String(e && e.message))) {
      const version = await Promise.race([ws.send('Browser.getVersion').then((v) => v.product, () => ''), sleep(2000).then(() => '')]);
      const at = version ? '' : await stuckIn(chrome.pid, profile);
      if (!version) killTree();
      const told = chromeErr.split('\n').filter((l) => l.trim() && !/^DevTools listening/.test(l)).join(' / ').slice(0, 300);
      e.silent = (version ? `the browser itself still answers (${version}), the page does not` : 'the browser itself is silent too') +
        (at ? `, its main thread in ${at}` : '') + (told ? `; it had written: ${told}` : '');
    }
    await close(); throw e;
  }
  // A PAGE THAT STOPS ANSWERING WHILE ITS BROWSER STILL DOES. Measured on a loaded machine
  // (load 20+, a full suite beside other runs): a trivial Runtime.evaluate, right after a
  // navigation, was never answered — 60s, then a red row — while Target.getTargets and the
  // HTTP /json/version on the same Chrome answered at once, and a rerun on a quiet machine
  // passed with no change. The renderer, not the socket and not the browser, had gone quiet,
  // and nothing the test asked of the page could have made it so. `replaceStuckPage` is the
  // opt-in for exactly that and for nothing else: when an evaluate is not ANSWERED, the stuck
  // target is closed, a fresh one gets the emulation the old one had and the URL it was last
  // sent to, and that ONE evaluate runs once more, recorded in `retries` so the caller can
  // print it. A page that answers — with a value, a throw, or the wrong thing — is never
  // retried, and neither is a second silence: it stays the red row it always was.
  const sticky = [];            // [method, params] to replay on a replacement page
  let lastUrl = 'about:blank';
  const retries = [];
  const call = (m, p = {}) => {
    if (replaceStuckPage) {
      if (/^Emulation\./.test(m)) { const at = sticky.findIndex(x => x[0] === m); if (at >= 0) sticky.splice(at, 1); sticky.push([m, p]); }
      else if (m === 'Page.addScriptToEvaluateOnNewDocument') sticky.push([m, p]);
      else if (m === 'Page.navigate' && p && p.url) lastUrl = p.url;
    }
    return cur.call(m, p);
  };
  const replace = async () => {
    try { await Promise.race([ws.send('Target.closeTarget', { targetId: cur.targetId }), sleep(5000)]); } catch {}
    cur = await open();
    for (const [m, p] of sticky) { try { await cur.call(m, p); } catch {} }
    if (lastUrl !== 'about:blank') {
      await cur.call('Page.navigate', { url: lastUrl });
      const t0 = Date.now();
      let ready = false;
      while (!ready && Date.now() - t0 < 15000) {
        try { ready = (await cur.evaluate(() => document.readyState)) === 'complete'; } catch { ready = false; }
        if (!ready) await sleep(100);
      }
    }
  };
  const evaluate = async (fn, ...args) => {
    try { return await cur.evaluate(fn, ...args); }
    catch (e) {
      const msg = String((e && e.message) || e);
      if (!replaceStuckPage || !/^Runtime\.evaluate: no answer from Chrome in/.test(msg)) throw e;
      retries.push(msg + ' (page ' + lastUrl.replace(/^https?:\/\/[^/]+/, '') + ')');
      await replace();
      return await cur.evaluate(fn, ...args);
    }
  };
  // pid: the browser's own, for a caller that has to address THIS Chrome and no other —
  // the suite stops it on purpose to prove a silent browser is a red row, not a hang.
  // newTab(): { call, evaluate, sessionId } for another tab; events of every tab arrive on
  // onEvent, with the sessionId they came from as the third argument.
  // session(id): { call, evaluate } on a target the caller attached itself, which is how a
  // sandboxed frame is reached: Chrome runs one in its own process, so its scripts never show up
  // among the page's contexts and only an auto-attached session can evaluate in it.
  const session = (sid) => { const c = (m, p = {}) => ws.send(m, p, sid); return { call: c, evaluate: evaluator(c) }; };
  return { call, evaluate, close, chromePath, pid: chrome.pid, onEvent: ws.onEvent, newTab: open, session, retries, cspViolations: () => violations.slice(),
           viewport: (w, h) => call('Emulation.setDeviceMetricsOverride',
             { width: w, height: h, deviceScaleFactor: scale, mobile }) };
}

function evaluator(call) {
  return async (fn, ...args) => {
    const src = `(${fn.toString()})(${args.map(a => JSON.stringify(a)).join(',')})`;
    const r = await call('Runtime.evaluate', { expression: src, returnByValue: true, awaitPromise: true });
    // THE MESSAGE IS NOT IN `.text`. CDP's exceptionDetails.text is a fixed prefix —
    // measured on Chrome 153 by throwing `new TypeError('DELIBERATE canary')` on purpose,
    // it is the literal string "Uncaught" and nothing else, for every error there is. The
    // thrown value's own message lives in exception.description (first line
    // "TypeError: DELIBERATE canary", then the stack).
    //   Reading only `.text` therefore reported EVERY page error in this repo as the one
    // word "Uncaught". Seen live: test/helpers/stepper-check.mjs printing
    // `stepper-check ran  want=yes  got=no: Uncaught`, a row that names a failure and says
    // nothing whatever about it — and the word appears in none of our source, so the first
    // move is always to go looking for a string that was never there. Prefer the
    // description, fall back to `.text`, and keep the stack out of the message so a row
    // stays one line.
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      const desc = d.exception && typeof d.exception.description === 'string'
        ? d.exception.description.split('\n')[0] : '';
      const where = d.lineNumber != null ? ` (line ${d.lineNumber + 1})` : '';
      throw new Error(desc || d.text ? `${desc || d.text}${desc ? where : ''}` : 'evaluate threw');
    }
    return r.result && r.result.value;
  };
}

// ROUND THE SERVICE WORKER: what this tab asks for comes from the server and not from a worker's
// cache. `target` is anything with a `call`: what launch() gives, a newTab(), a session(). `on` false
// puts the worker back.
//   TWO CALLS, AND THE FIRST IS THE ONE THAT IS FORGOTTEN. While the Network domain is off Chrome
// takes the second, answers it with no error and bypasses nothing. Five checks made only the second
// and read their pages through the worker without knowing it. So both are made here, and a check
// that makes the second itself is a red row in the suite.
export async function bypassWorker(target, on = true) {
  await target.call('Network.enable');
  await target.call('Network.setBypassServiceWorker', { bypass: on });
}

// WHAT A SCENARIO'S WINDOW HAS STORED WHEN IT OPENS: `keep`, and nothing of an earlier scenario's. The
// source of an init script, for a check that has one browser, and a window and a server for each scenario.
//   A PORT COMES ROUND AGAIN. Storage is kept by address, and a server that lets the system pick its port
// is handed one that an earlier server of the run had, now and then. Two checks wrote `keep` once per
// address, so that a reload would not undo what the page had stored since: the scenario on such a port
// then opened with the earlier one's, and a page that should have been in Spanish was in English, once in
// many runs. So "once" is asked of the window: a new one starts afresh, and a reload keeps what it has.
export const opensWith = (keep) => `if (!sessionStorage.getItem('opened')) {
  localStorage.clear(); sessionStorage.setItem('opened', '1');
  for (const [k, v] of Object.entries(${JSON.stringify(keep)})) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
}`;

// THE LAST ROW OF EVERY BROWSER CHECK, WRITTEN BY THE LIBRARY. Every violation of every browser a
// process launched is gathered here, and one row — the suite's own "name<US>want<US>got" — is
// written when the process exits, after the check's own rows: no refused load in the whole run, and
// the blocked URL when there was one. It lives here, not in each check, because the failure it
// catches is a check that forgot to ask: a refused image is invisible to everything else (the page
// just draws without it), and forty files each remembering to count is forty chances to forget.
// A check that REFUSES things on purpose (csp-images) launches with cspRow: false and asserts its
// own refusals.
const RUN_VIOLATIONS = [];
let cspRowHooked = false;
function hookCspRow() {
  if (cspRowHooked) return; cspRowHooked = true;
  process.on('exit', () => {
    const got = RUN_VIOLATIONS.length ? RUN_VIOLATIONS.join(' | ') : 'none';
    try { fs.writeSync(1, ['the run had no Content-Security-Policy violation', JSON.stringify('none'), JSON.stringify(got)].join('\x1f') + '\n'); } catch {}
  });
}

// ── a static server on a port the OS picks ────────────────────────────────
// The same port-0 discipline: a fixed one measures whatever else is listening.
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
  '.mp4': 'video/mp4' };
// `csp: false` is for fleet-look, which photographs ANY html file it is handed (inline script and
// all); every server of the client's own web/ keeps the policy.
export async function serveDir(root, indexFile = 'index.html', { csp = true } = {}) {
  const server = http.createServer((req, res) => {
    // The daemon's own policy, byte for byte (lib/csp.mjs): a page served here is refused what the
    // real one is refused, so a check that draws something the policy blocks goes red.
    if (csp) res.setHeader('content-security-policy', contentSecurityPolicy());
    const rel = decodeURIComponent((req.url || '/').split('?')[0]);
    const p = path.join(root, rel === '/' ? indexFile : rel.replace(/^\/+/, ''));
    if (!path.resolve(p).startsWith(path.resolve(root))) { res.writeHead(403); return res.end(); }
    fs.readFile(p, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => { try { server.close(); } catch {} } };
}
