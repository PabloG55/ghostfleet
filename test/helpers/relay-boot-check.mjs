#!/usr/bin/env node
// test/helpers/relay-boot-check.mjs — the phone's bootstrap (web/relay/), built as it ships, in a
// real browser, against the real relay and two real machines (docs/relay.md §7, §8, §11, §15).
//
//     node test/helpers/relay-boot-check.mjs [<screenshot dir>]
//
// One "name <US> want <US> got" row per check, or a #SKIP row when there is no Chrome or vite.
//
// WHAT IS REAL. ee/relay/server.mjs is the relay. Each machine is bin/fleet-serve.mjs, joined to
// it by invite with `--client http://localhost:<site>`, and paired with `fleet-serve relay pair`.
// The page is scripts/build-relay.mjs's output, served as files under its own policy. The passkey
// is Chrome's virtual authenticator (with user verification), so the ceremony, the clientDataJSON
// and the machine's checks are the shipping ones. Nothing on the wire is built by this file.
//
// WHAT IS STAGED, AND WHY EACH IS HONEST:
//   - A TAP stands between the browser and the relay, a WebSocket proxy that forwards every
//     message and records each one's direction and length. It is where a hostile network sits,
//     so it is where the wrong key (message 1 replaced) and the flipped byte are made, and where
//     "nothing more was sent" is counted. The relay's own answers (offline, busy, the month) are
//     unauthenticated by design (§5.2), so the tap may also speak them.
//   - The second machine, `toolbox`, is fleet-serve with the /api/ui-doc route taken out (one
//     sed, asserted to match once): a machine older than this bootstrap, which is §11's "needs a
//     newer ghostfleet". It is otherwise the same daemon, so it pairs and signs in for real.
//   - The page runs as the installed iPhone app: an iPhone user agent and navigator.standalone.
//     iOS itself is the simulator's to prove (the PR says what was measured there). The landing
//     row runs the same page as Safari, with standalone false.
//   - navigator.credentials is wrapped to say NotAllowedError once on request (what WebKit says
//     when a call was not made from a tap), and to hand back an earlier assertion on request:
//     the replay row presents session A's signature in session B. The wrapper never makes a
//     signature; the virtual authenticator does.
//   - navigator.clipboard is the wrapper's too: what iOS's Paste would hand the page, and what the
//     landing's Copy wrote. That a tap in the installed app raises iOS's Paste and gets the
//     clipboard was measured on the simulator; the bytes are the browser's to carry.
//   - A cold launch of the installed app is a navigation to the address it was added with, link
//     and all (measured on iOS 26.5), so the relaunch row is a navigation to a link already used.
//   - THE BRIDGE (phase 2c). The frame runs the phone client itself (web/index.html, composed by
//     lib/relay/ui-doc.mjs), and `acme-api` has a fleet: a tmux server under this check's own
//     TMUX_TMPDIR with one session, `api-fix`, and the project's terminal tab is a real /bin/sh.
//     The session's agent is test/helpers/relay-agent.mjs, which answers a message by saying it
//     back: the send (fleet-send), the transcript read (fleet-read) and every byte between the
//     phone and them are the shipping ones; the model is the one thing that is not.
//   - What crosses the port is recorded by this page (MessagePort's postMessage and onmessage,
//     wrapped before the app runs), as is every challenge and signature the authenticator
//     handled: the "never holds a secret" rows search the one for the other.
//   - A frame that stops reading is a frame whose thread is busy: the check holds the frame's
//     thread while its terminal prints 1.5 MB, until the page has closed the stream, and then lets go.
//   - A third machine, `acme-web`, is there to be the other machine whose settings acme-api's
//     frame must not see.
//
// Watched red, one change at a time (the PR lists each): the readMessage failure taken as success,
// the decrypt failure read on, the other-machine refusal removed, the challenge's session binding
// removed on the machine, the used and the expired window's checks removed on the machine, an
// accept button added to the wrong-key sheet, a message sent after the wrong key, the landing's
// link not given back to the address, and the launch link acted on again.
//   The bridge's rows, each watched red the same way (the PR lists each): the document sent whole
// instead of in parts; the other-machine check at the port removed; the path check removed, for a
// request and for a stream (a URL or a host taken as a path); the session token handed to the
// frame at boot, and with an unlock; a setting with a secret's name kept; the port's settings cap
// removed; the stream cap raised past eight; the unacknowledged-byte limit removed; a change
// re-sent after a drop instead of asked about; the settings store keyed by nothing instead of by
// machine; the tunnel's socket without setNoDelay; a kept challenge used on a newer tunnel; and
// the refused sheet carrying the machine's own reason instead of §11's words.

import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch, sleep, SESSION_GONE } from '../../lib/browser.mjs';
import { wsAccept, wsConnect } from '../../lib/relay/ws.mjs';
import * as P from '../../lib/relay/protocol.mjs';
import { uiDoc } from '../../lib/relay/ui-doc.mjs';
import { PART, LIMITS } from '../../web/relay/src/loader.js';
import { TABLES } from '../../web/relay/src/words.js';
// The client's own words, so a label this check presses is read from the table the client draws it
// from, and the suite ties this group to the file (test/helpers/affected.mjs follows the import).
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.argv[2] ? path.resolve(process.argv[2]) : null;
const US = '\x1f';
// RELAY_CHECK_LANG=es runs the same flow on a phone set to Spanish, for the screenshots: the buttons
// it presses are found by their Spanish labels. Every sentence row below is English's, so those
// rows are red in that run and mean nothing; the shots are what it is for.
const ES = process.env.RELAY_CHECK_LANG === 'es';
const SPOKEN = {
  '‹ Computers': `‹ ${TABLES.es.W.back}`, 'Copy link': TABLES.es.W.install.copy, 'Copied': TABLES.es.W.install.copied,
  'Set up the unlock for acme-api': TABLES.es.W.makePasskey('acme-api'), 'Set up the unlock for acme-web': TABLES.es.W.makePasskey('acme-web'), 'Paste a pairing link': TABLES.es.W.paste.button,
  'Pair': TABLES.es.W.paste.go, 'Cancel': TABLES.es.W.cancel, 'Continue with Face ID': TABLES.es.W.confirm('Face ID'),
  'Unlock with Face ID': TABLES.es.W.unlock('Face ID'), 'Try again': TABLES.es.W.tryAgain, 'The link from the computer': 'El enlace del código QR de la computadora',
};
const L = (en) => (ES ? SPOKEN[en] ?? en : en);
const rows = [];
// A wait that ran out (until, below) is kept until the next row, and a row that is red names it:
// the line that waited and what it waited for. A wait may run out on a green run (several only
// settle, and the row after says what was found), so it is said only where a row is red. It used
// to be said nowhere: until() answered a bare false and the run went on, and three red rows in two
// days read as "the frame vanished" when the wait in front of each had never been met.
const waited = [];
const is = (name, want, got) => {
  const w = JSON.stringify(want), g = JSON.stringify(got);
  const why = w !== g && waited.length ? ` (${waited.join('; ')})`.replace(/[\x00-\x1f]+/g, ' ') : '';
  waited.length = 0;
  rows.push(name + US + w + US + g + why);
};
const skip = (what, why) => { rows.push('#SKIP' + US + what + US + why); };
const cleanups = [];
let ending = null;
const done = (code = 0) => (ending ||= (async () => {
  for (const f of cleanups.reverse()) { try { await f(); } catch {} }
  console.log(rows.join('\n'));
  process.exit(code);
})());
// A RUN ENDS BY ITSELF. Every wait here has an end, and there are some three hundred of them: on a computer that
// stood still they added up to more than twenty minutes with nothing said, since the rows are printed at the end.
// A run takes three to five minutes, on one and a half processors beside another check too.
const RUN_MAX = 15 * 60000;
let lastWait = 'before its first wait';
setTimeout(() => { is('the run reached its end', 'yes', `still going after ${RUN_MAX / 60000} minutes, ${lastWait}`); done(1); }, RUN_MAX).unref();
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); done(1); });
process.on('unhandledRejection', (e) => { console.error(String(e && e.stack || e)); done(1); });
// A kill is an end like any other: the servers it started go with it.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { done(sig === 'SIGINT' ? 130 : 143); });

// The lines of this file a wait was called from, nearest first: the frames past callers() and
// until() themselves. Taken before the wait's first await, so the stack is still the caller's.
const HERE = fileURLToPath(import.meta.url);
const callers = () => (new Error().stack || '').split('\n').filter((l) => l.includes(HERE))
  .map((l) => (l.match(/:(\d+):\d+\)?$/) || [])[1]).filter(Boolean).slice(2, 4);
// `what` names the wait for a red row (is, above); without it the condition's own source does.
const until = async (cond, ms = 15000, step = 100, what = '') => {
  const at = callers();
  lastWait = `in the wait at line ${at.join(' from ')}`;
  const t0 = Date.now();
  let v = await cond();
  while (!v && Date.now() - t0 < ms) { await sleep(step); v = await cond(); }
  if (!v) waited.push(`the wait at line ${at.join(' from ')} ran out in ${ms / 1000} s: ${what || String(cond).replace(/\s+/g, ' ').slice(0, 160)}`);
  return v;
};
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

let vite = true;
try { await import('vite'); } catch { vite = false; }
if (!vite) { skip('the bootstrap in a browser', 'vite is not installed'); await done(0); }
if (!fs.existsSync(path.join(ROOT, 'web', 'phone.css'))) {
  is('the phone client is built (its stylesheet is part of the machine\'s document)', 'web/phone.css', 'missing: run pnpm run build');
  await done(1);
}

// RELAY_BOOT_PARENT: where the run's directory is made. The suite names a directory of its own, so
// its leftover sweep can see a process this check leaves under it (test/helpers/leftovers.mjs).
const D = fs.mkdtempSync(path.join(process.env.RELAY_BOOT_PARENT || os.tmpdir(), 'relay-boot-'));
// RELAY_BOOT_KEEP=1 keeps it, with every machine's serve.log, for a run that needs reading after.
if (process.env.RELAY_BOOT_KEEP) process.stderr.write(`keeping ${D}\n`);
else cleanups.push(() => fs.rmSync(D, { recursive: true, force: true }));

// ── the relay ─────────────────────────────────────────────────────────────────────────────
const { startRelay } = await import('../../ee/relay/server.mjs');
const { run: admin } = await import('../../ee/relay/admin.mjs');
const RELAY_DATA = path.join(D, 'relay-data');
// Its limits on NEW connections are the one thing raised (ee/relay/test asks about those). One phone
// here makes in a minute what a person makes in a day, and the faster the runner, the more of them
// land in the same minute: 30 a machine answered `busy` to whichever row came 31st.
const relay = await startRelay({ data: RELAY_DATA, port: 0, limits: { dbPoll: 50, newPerMin: 600, addrPerMin: 1200 } });
cleanups.push(() => relay.close());

// ── the tap ───────────────────────────────────────────────────────────────────────────────
// Every phone socket the browser opens lands here and is piped to the relay's phone endpoint.
// conns[i] = { frames: [{dir, bin, len, text}], down, up, closed }.
function startTap(upstream) {
  // hold: ms to hold each record on its way down to the phone, in order (a later record never
  // overtakes a held one: the session's counters would read that as tampering).
  // gate: a promise; while it is set, every record on its way down waits for it, in order, and on
  // a connection that is cut meanwhile it never arrives (the drop row's answer, kept from the phone).
  const t = { conns: [], bin: null, text: null, refuse: false, hold: 0, gate: null };
  const srv = http.createServer((q, s) => { s.writeHead(404); s.end(); });
  srv.on('upgrade', async (req, sock, head) => {
    if (t.refuse || new URL(req.url, 'http://x').pathname !== P.PATH_PHONE) { sock.destroy(); return; }
    const down = wsAccept(req, sock, head, { maxMessage: P.MAX_FRAME });
    if (!down) return;
    const c = { frames: [], down, up: null, closed: null };
    t.conns.push(c);
    const early = [];
    const fwd = (dir, m, bin, to) => {
      if (!bin) {
        const text = String(m);
        c.frames.push({ dir, bin: false, text });
        const out = t.text ? t.text(dir, text, c) : text;
        if (out == null) return;
        return to.send(out);
      }
      const bytes = Uint8Array.from(m);
      const idx = c.frames.filter((f) => f.dir === dir && f.bin).length;
      c.frames.push({ dir, bin: true, len: bytes.length, idx });
      const out = t.bin ? t.bin(dir, idx, bytes, c) : bytes;
      if (out == null) return;
      if (dir !== 'down' || (!t.hold && !c.held && !t.gate)) return to.send(out);
      // The hold is read at a record's turn, so lifting it lifts it for what is already waiting, and
      // the chain ends when its last record has gone. It did neither: once anything had been held on
      // a connection, every later record on it waited one setTimeout, one after another, for as long
      // as the connection lived. The flood below goes down that connection in 2 KB records, so its
      // speed was this check's timer: 1.3 ms each here, and with 180 ms each it is a slow runner's red.
      const gate = t.gate;
      const last = (c.held || Promise.resolve()).then(() => gate).then(() => (t.hold ? sleep(t.hold) : null))
        .then(() => { if (down.open) to.send(out); }).catch(() => {}).then(() => { if (c.held === last) c.held = null; });
      c.held = last;
    };
    down.on('message', (m, bin) => (c.up ? fwd('up', m, bin, c.up) : early.push([m, bin])));
    down.on('close', (code) => { c.closed = c.closed || { by: 'phone', code }; try { c.up?.close(1000); } catch {} });
    try { c.up = await wsConnect(upstream, { maxMessage: P.MAX_FRAME }); }
    catch { down.close(1011, 'no relay'); return; }
    c.up.on('message', (m, bin) => fwd('down', m, bin, down));
    c.up.on('close', (code, reason) => { c.closed = c.closed || { by: 'relay', code }; if (down.open) down.close(code, reason); });
    for (const [m, bin] of early.splice(0)) fwd('up', m, bin, c.up);
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => {
    t.port = srv.address().port;
    t.url = `http://127.0.0.1:${t.port}/relay`;
    t.close = () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); });
    t.last = () => t.conns[t.conns.length - 1];
    t.count = (c, dir) => c.frames.filter((f) => f.dir === dir && f.bin).length;
    res(t);
  }));
}
const tap = await startTap(P.endpoint(relay.url, 'phone'));
cleanups.push(() => tap.close());

// ── the site, built as it ships ───────────────────────────────────────────────────────────
const { buildRelay } = await import('../../scripts/build-relay.mjs');
const SITE_DIR = path.join(D, 'site');
const relayOrigin = `ws://127.0.0.1:${new URL(relay.url).port}`;
const built = await buildRelay({ out: SITE_DIR, origins: `ws://127.0.0.1:${tap.port} ${relayOrigin}`, loopback: true });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json',
                '.png': 'image/png', '.woff2': 'font/woff2' };
const site = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]);
  const p = path.join(SITE_DIR, rel === '/' ? 'index.html' : rel.replace(/^\/+/, ''));
  if (!path.resolve(p).startsWith(SITE_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(p, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
cleanups.push(() => new Promise((r) => { site.closeAllConnections?.(); site.close(() => r()); }));
const SITE = `http://localhost:${site.address().port}`;

// ── the machines ──────────────────────────────────────────────────────────────────────────
// `old`: the same fleet-serve with the ui-doc route taken out, run from a tree of links to this
// checkout so every other file is the one that ships.
function oldTree() {
  const T = path.join(D, 'old-tree');
  fs.mkdirSync(path.join(T, 'bin'), { recursive: true });
  for (const e of fs.readdirSync(ROOT)) if (e !== 'bin' && e !== '.git') fs.symlinkSync(path.join(ROOT, e), path.join(T, e));
  for (const e of fs.readdirSync(path.join(ROOT, 'bin'))) if (e !== 'fleet-serve.mjs') fs.symlinkSync(path.join(ROOT, 'bin', e), path.join(T, 'bin', e));
  const src = fs.readFileSync(path.join(ROOT, 'bin', 'fleet-serve.mjs'), 'utf8');
  const ROUTE = "if (p === '/api/ui-doc' || p.startsWith('/api/ui-doc/')) {";
  const n = src.split(ROUTE).length - 1;
  fs.writeFileSync(path.join(T, 'bin', 'fleet-serve.mjs'), src.replace(ROUTE, 'if (false) {'));
  return { serve: path.join(T, 'bin', 'fleet-serve.mjs'), n };
}
// Every tmux server this check starts lives under a directory of its own, so it is reachable from
// here and from nowhere else (and never from the live fleet). A short path: a socket's name has
// to fit in sun_path.
const TMUXD = path.join(D, 't');
fs.mkdirSync(TMUXD, { recursive: true });
// THE CHECK OWNS WHAT IT STARTS. The phone client raises its Claude sign-in by itself on a machine
// whose Claude has no account (every machine here: a home of its own), and that starts a pane on
// the ghosts fleet's tmux server (`cf-ghosts`) under TMUXD, which nothing here ever named. Every
// socket under TMUXD is killed by its path when the check ends, however it ends (this runs last:
// the daemons are stopped first, so none can start another).
cleanups.push(async () => {
  let socks = [];
  try { for (const d of fs.readdirSync(TMUXD)) for (const f of fs.readdirSync(path.join(TMUXD, d))) socks.push(path.join(TMUXD, d, f)); } catch {}
  await Promise.all(socks.map((s) => new Promise((res) => execFile('tmux', ['-S', s, 'kill-server'], () => res()))));
});
// No real agent in a check: `claude` on the machines' PATH is a stub that says it is signed out (what
// raises the sheet), draws a ready composer (what the sign-in's pane waits for) and then waits, so a leak could never be a live Claude with permissions skipped.
const STUB = path.join(D, 'stub-bin');
fs.mkdirSync(STUB, { recursive: true });
const RULE = '─'.repeat(60);
fs.writeFileSync(path.join(STUB, 'claude'), `#!/bin/sh
[ "$1" = auth ] && { echo '{"loggedIn": false}'; exit 1; }
printf '%s\\n' ' Welcome' '' '${RULE}' '❯ ' '${RULE}'
exec sleep 3600
`, { mode: 0o755 });
const FLEET = { project: 'acme-api', session: 'api-fix', sid: '11111111-2222-3333-4444-555555555555' };
async function startMachine(name, { old = false, fleet = false, limits = null } = {}) {
  const M = path.join(D, name);
  fs.mkdirSync(path.join(M, 'home'), { recursive: true });
  // The machine's shell. A terminal tab is `$SHELL -l` (bin/fleet-tab), and a login shell reads
  // the system profile, whose prompt names the computer and the account running this check:
  // in a screenshot, that is this desk's name published. This one drops -l, so the prompt is
  // `$ ` wherever the check runs.
  const SH = path.join(M, 'sh');
  fs.writeFileSync(SH, '#!/bin/sh\nfor a; do shift; [ "$a" = -l ] || set -- "$@" "$a"; done\nPS1=\'$ \' ENV= exec /bin/sh "$@"\n', { mode: 0o755 });
  const env = { ...process.env, HOME: path.join(M, 'home'), GHOSTFLEET_SERVE_CONFIG: path.join(M, 'serve.json'),
    GHOSTFLEET_SERVE_AUDIT: path.join(M, 'audit.jsonl'), CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_RELAY_POLL_MS: '150',
    SHELL: SH, ENV: '', PS1: '$ ', GHOSTFLEET_SERVE_RETRY_MS: '100', TMUX_TMPDIR: TMUXD, PATH: `${STUB}:${process.env.PATH}` };
  for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_FLEET_SOCK', 'TMUX', 'TMUX_PANE', 'CLAUDE_CONFIG_DIR']) delete env[k];
  if (limits) env.GHOSTFLEET_RELAY_LIMITS = JSON.stringify(limits);
  let transcript = null;
  if (fleet) {
    // A fleet of one project and one session, as fleet-serve finds any: the projects file, the
    // fleet's tmux server (cf-<project>), and the session's record pointing at its transcript.
    const work = path.join(M, 'work');
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(path.join(M, 'home', '.config', 'ghostfleet'), { recursive: true });
    fs.writeFileSync(path.join(M, 'home', '.config', 'ghostfleet', 'projects'), `${FLEET.project}\t${work}\twork\n`);
    const tdir = path.join(M, 'home', '.claude', 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(tdir, { recursive: true });
    transcript = path.join(tdir, `${FLEET.sid}.jsonl`);
    fs.writeFileSync(transcript, '');
    const sock = `cf-${FLEET.project}`;
    await new Promise((res, rej) => execFile('tmux', ['-L', sock, '-f', '/dev/null', 'new-session', '-d', '-s', FLEET.session, '-x', '100', '-y', '30', '-c', work,
      `${process.execPath} ${path.join(ROOT, 'test', 'helpers', 'relay-agent.mjs')} '${transcript}' ${FLEET.sid}`], { env }, (e) => (e ? rej(e) : res())));
    cleanups.push(() => new Promise((res) => execFile('tmux', ['-L', sock, 'kill-server'], { env }, () => res())));
    fs.mkdirSync(path.join(M, 'home', '.claude', 'fleet'), { recursive: true });
    fs.writeFileSync(path.join(M, 'home', '.claude', 'fleet', `${FLEET.sid}.json`), JSON.stringify({ session_id: FLEET.sid, sock, slot: FLEET.session,
      status: 'idle', state: 'idle', ts: Math.floor(Date.now() / 1000), transcript, cwd: work }));
  }
  let serve = path.join(ROOT, 'bin', 'fleet-serve.mjs'), routes = 1;
  if (old) ({ serve, n: routes } = oldTree());
  const cli = (...args) => new Promise((res) => execFile(process.execPath, [serve, ...args], { env, encoding: 'utf8', timeout: 20000 },
    (err, stdout, stderr) => res({ code: err ? err.code ?? 1 : 0, out: stdout, err: stderr })));
  const out = [];
  admin(['--data', RELAY_DATA, 'invite', '--label', name], { env: {}, out: (s) => out.push(s) });
  const port = await freePort();
  const init = await cli('init', '--bind', '127.0.0.1', '--port', String(port));
  if (init.code) throw new Error(`${name}: init failed: ${init.err}`);
  const j = await cli('relay', 'join', relay.url, out[0], '--client', SITE);
  if (j.code) throw new Error(`${name}: join failed: ${j.err}`);
  // The reads one phone may make in a minute (fleet-serve's `rate`), raised as the relay's limit on new
  // connections is, and for the same reason: every opening reads the whole client again. The rows here
  // reach 240 in one window, and the machine then answers `rate limited` to whichever row is next.
  const CJ = path.join(M, 'serve.json');
  fs.writeFileSync(CJ, JSON.stringify({ ...readJson(CJ), rate: { read: 4000 } }), { mode: 0o600 });
  const RJ = path.join(M, 'relay', 'relay.json');
  const id = readJson(RJ).machine;
  const log = fs.openSync(path.join(M, 'serve.log'), 'w');
  const daemon = spawn(process.execPath, [serve], { env, stdio: ['ignore', log, log] });
  const stop = () => new Promise((res) => {
    if (daemon.exitCode !== null || daemon.signalCode) return res();
    daemon.once('exit', res); daemon.kill('SIGCONT'); daemon.kill('SIGTERM');
    setTimeout(() => { try { daemon.kill('SIGKILL'); } catch {} }, 8000).unref();
  });
  cleanups.push(stop);
  const up = await until(() => readJson(path.join(M, 'relay', 'status.json'))?.state === 'up' && relay.live.has(id), 20000);
  if (!up) throw new Error(`${name}: the link never came up (${fs.readFileSync(path.join(M, 'serve.log'), 'utf8').slice(-400)})`);
  // A pairing link, its relay pointed at the tap.
  const pair = async () => {
    const p = await cli('relay', 'pair', '--name', name);
    const raw = (p.out.match(/https?:\/\/\S+#\S+/) || [''])[0];
    const u = new URL(raw);
    const f = new URLSearchParams(u.hash.slice(1));
    const code = f.get('pair');
    f.set('r', tap.url);
    return { link: `${u.origin}/#${f}`, code, raw };
  };
  // A computer asleep: its processes stopped where they stand, its sockets still open at the far end.
  return { name, id, cli, pair, stop, asleep: () => daemon.kill('SIGSTOP'), wake: () => daemon.kill('SIGCONT'), relayJson: RJ, routes, devices: () => readJson(RJ)?.devices || [], transcript,
           log: () => { try { return fs.readFileSync(path.join(M, 'serve.log'), 'utf8'); } catch { return ''; } } };
}

let acme, tool, web;
try {
  acme = await startMachine('acme-api', { fleet: true });
  tool = await startMachine('toolbox', { old: true });
  // This one keeps no change's answer: of a change it ran, it knows as little as one that started again.
  web = await startMachine('acme-web', { limits: { idemFor: 0 } });
} catch (e) {
  is('both machines joined the relay', 'joined', String(e.message).slice(0, 300));
  await done(1);
}
is('the older machine is this fleet-serve less its ui-doc route (one match)', 1, tool.routes);

// ── the browser ───────────────────────────────────────────────────────────────────────────
let b;
try {
  // cspRow off: the frame's refused fetch below is deliberate, and this check asserts its own row
  // (that refusal, and no other). callMs: over FRAME_MS, so a frame that is silent is this check's to say.
  //   THE 2x IS THE SCREEN'S, NOT THE EMULATION'S (scale 0 is "no override" to the emulation). The
  // frame runs in a process of its own, and an emulated scale reaches such a frame differently in
  // each Chrome. 158 left it out: the frame drew at 1x inside a 2x page. 159 carries it in and
  // divides the frame's viewport by it: at 2x the client was laid out in 195x401 inside a 390x801
  // frame, the composer's textarea squeezed to 22 px under its own mic button, and every row that
  // types into it red, on every run with 159 and none with 158 (so on CI it came and went with the
  // runner image). A screen's own scale is shared by a page and its frames alike: with the switch,
  // 158.0.8127.107 and 159.0.8154.59 and .108 all lay the frame out 390x801 at 2x. The row after the
  // frame's first screen asks exactly that.
  b = await launch({ width: 390, height: 844, scale: 0, mobile: true, cspRow: false, callMs: 150000, args: ['--force-device-scale-factor=2', '--host-resolver-rules=MAP localhost 127.0.0.1', ...(ES ? ['--lang=es-MX'] : [])] });
} catch (e) {
  if (/no chrome/i.test(String(e && e.message))) { skip('the bootstrap in a browser', 'no chrome'); await done(0); }
  throw e;
}
cleanups.push(() => b.close());
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
await b.call('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone', ...(ES ? { acceptLanguage: 'es-MX' } : {}) });
if (ES) await b.call('Emulation.setLocaleOverride', { locale: 'es-MX' }).catch(() => {});
await b.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await b.call('WebAuthn.enable', { enableUI: false });
const { authenticatorId } = await b.call('WebAuthn.addVirtualAuthenticator', { options: {
  protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });

// The frame's own world. Chrome runs a sandboxed frame in a process of its own, so the page's
// session never sees its scripts: auto-attach hands over a session for each frame target, and
// the newest one is the frame on screen. (An in-process frame would show up as a context of the
// page instead; that path is kept so the check does not depend on which one this Chrome does.)
const frames = [];
const ctxs = new Map();
const consoleLines = [];                                         // the page's console, for a row that failed
// The first machine's frame runs at an eighth of this machine's speed until its first screen: a
// slow phone. The page once told the frame's own load from a navigation by TIME, and the macOS
// runner was slow enough to lose that race twice (loader.js mount); a frame this slow loses it on
// any machine, so the rows below hold the page to telling them apart some other way.
const SLOW = 8;
let slowNext = false;
b.onEvent((m, p) => {
  if (m === 'Target.attachedToTarget' && p.targetInfo?.type === 'iframe') {
    const s = b.session(p.sessionId);
    let left;
    const gone = new Promise((r) => { left = r; });
    frames.push({ id: p.targetInfo.targetId, sid: p.sessionId, s, gone, left });
    if (slowNext) { slowNext = false; s.call('Emulation.setCPUThrottlingRate', { rate: SLOW }).catch(() => {}); }
    s.call('Log.enable').catch(() => {});
    s.call('Runtime.runIfWaitingForDebugger').catch(() => {});
  } else if (m === 'Target.detachedFromTarget') {
    const i = frames.findIndex((f) => f.sid === p.sessionId);
    if (i >= 0) { frames[i].left(); frames.splice(i, 1); }
  } else if (m === 'Runtime.consoleAPICalled') {
    consoleLines.push(`${p.type}: ${(p.args || []).map((x) => x.value ?? x.description).join(' ').slice(0, 300)}`);
  } else if (m === 'Runtime.executionContextCreated') ctxs.set(p.context.id, p.context);
  else if (m === 'Runtime.executionContextDestroyed') ctxs.delete(p.executionContextId);
  else if (m === 'Runtime.executionContextsCleared') ctxs.clear();
});
await b.call('Runtime.enable');
await b.call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
// A call to the frame is answered, or says why not, within FRAME_MS. Chrome never answers an
// evaluate that was waiting on a frame when the frame's iframe was removed: measured, a sandboxed
// frame busy for 4 s and removed 800 ms into a call left that call unanswered until the deadline.
// On the macOS leg that was the page taking its frame down mid-call, and the run ended at lib/
// browser.mjs's 60 s with 39 rows and nothing said. A frame that went is an answer, and it is often given
// first as an error of the call: lib/browser.mjs's own, for a session that has gone, or Chrome's two, for a document
// that has. Let through, one of those ended a run after 159 rows.
//   ONE STILL THERE AND SILENT ENDS THE RUN, with a red row that says so. It used to be told and asked again,
// at 30 s a call, and nearly every row after asks the frame. FRAME_MS is over what a frame was measured to take:
// a computer out of memory stood still for 28 to 58 s, the whole of Chrome with it, and went on by itself.
const FRAME_MS = +process.env.RELAY_BOOT_FRAME_MS || 120000;
const WENT = [SESSION_GONE, 'Execution context was destroyed', 'Inspected target navigated or closed'];
async function frameCall(call, gone) {
  let t;
  const r = await Promise.race([call.catch((e) => { if (WENT.some((x) => String(e?.message).includes(x))) return { gone: true }; throw e; }),
    gone.then(() => ({ gone: true })),
    new Promise((res) => { t = setTimeout(() => res({ silent: true }), FRAME_MS); })]).finally(() => clearTimeout(t));
  if (r.gone) return { none: 'the frame went away while it was asked' };
  if (r.silent) throw new Error(`the frame did not answer a call in ${FRAME_MS / 1000} s, ${lastWait}`);
  return r;
}
async function frameEval(fn, ...args) {
  const expression = `(${fn})(${args.map((a) => JSON.stringify(a)).join(',')})`;
  let r;
  if (frames.length) {
    const f = frames[frames.length - 1];
    r = await frameCall(f.s.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }), f.gone);
  } else {
    const { frameTree } = await b.call('Page.getFrameTree');
    const child = (frameTree.childFrames || [])[0]?.frame;
    if (!child) return { none: 'no frame' };
    const ctx = [...ctxs.values()].find((c) => c.auxData?.frameId === child.id && c.auxData?.isDefault);
    if (!ctx) return { none: 'no context for the frame' };
    r = await frameCall(b.call('Runtime.evaluate', { expression, contextId: ctx.id, returnByValue: true, awaitPromise: true }), new Promise(() => {}));
  }
  if (r.none) return r;
  if (r.exceptionDetails) return { none: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result?.value;
}

// WHAT THE FRAME IS MADE TO SAY HAS TO HAVE BEEN SAID. A row that locks and then asks what the lock did
// read the same whether the lock had done nothing or had never been sent: the frame had stood still for
// 35 s, the answer to this call was thrown away, and the row said that the machine had opened with no
// Face ID. So a message that did not leave the frame is named by the next row that is red.
async function frameSays(msg) {
  const at = callers();
  const r = await frameEval((m) => { window.gfBridge.post(m); return true; }, msg);
  if (r !== true) waited.push(`the frame never said '${msg.t}' at line ${at.join(' from ')}: ${r?.none || JSON.stringify(r)}`);
  return r === true;
}

// Typing and keys, as the person's own: a tap where the element is on the screen (which is what
// moves the browser's focus into the frame; a script's focus() inside it does not), then CDP's
// input, which the browser hands to whatever has focus.
//   `within` is what takes the keys: the composer's textarea itself, or for the terminal its .xterm,
// whose hidden textarea is what the tap focuses. The frame answers in one call, so what it says is
// one moment's truth: 'aim' gives the point to tap, once the element is there, enabled, and the
// point at its centre is inside `within`, or says what is there instead; 'focus' says '' once
// `within` holds the focus, or what does.
const typeInto = (mode, q, w) => {
  const name = (n) => !n ? 'nothing' : n.tagName.toLowerCase() + (typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\s+/).join('.') : '')
    + (n.getAttribute && n.getAttribute('aria-label') ? `[${n.getAttribute('aria-label')}]` : '');
  const e = document.querySelector(q), host = document.querySelector(w);
  if (mode === 'focus') {
    if (!document.hasFocus()) return 'the page: the frame does not have it';
    return host && document.activeElement && host.contains(document.activeElement) ? '' : name(document.activeElement);
  }
  if (!e || !host) return `no ${e ? w : q} in the frame`;
  if (e.disabled || e.readOnly) return `${q} is ${e.disabled ? 'disabled' : 'read-only'}`;
  e.scrollIntoView({ block: 'center' });
  const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  const hit = document.elementFromPoint(x, y);
  if (!hit || !host.contains(hit)) return `${q}, ${Math.round(r.width)}x${Math.round(r.height)}, has ${name(hit)} at its centre (the frame is laid out ${innerWidth}x${innerHeight})`;
  return { x, y };
};
async function frameTapAt(r) {
  const f = await b.evaluate(() => { const x = document.querySelector('iframe.relay-frame').getBoundingClientRect(); return { x: x.left, y: x.top }; });
  const at = { x: f.x + r.x, y: f.y + r.y, button: 'left', clickCount: 1 };
  await b.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
  await b.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
  await sleep(120);
}
// The text goes in only once `within` has the focus, and each tap aims afresh: a chat still settling
// an answer in can move the box between measuring it and tapping it. Typed with the focus anywhere
// else, the text lands there (nowhere the row looks), and the row said only that the box was empty.
// That was the macOS runner's red, 12 rows on from the first empty box: the composer's textarea had
// been squeezed under its own mic button (the frame's scale, at launch above), every tap went to
// the button, and the text was typed regardless. Now the row after says what was in the way.
async function frameType(sel, text, within = sel) {
  const at = callers();
  const t0 = Date.now();
  let why = '';
  while (Date.now() - t0 < 5000) {
    const aim = await frameEval(typeInto, 'aim', sel, within);
    if (typeof aim?.x === 'number') {
      await frameTapAt(aim);
      const holder = await frameEval(typeInto, 'focus', sel, within);
      if (holder === '') { await b.call('Input.insertText', { text }); await sleep(80); return true; }
      why = `the tap at its centre left the focus on ${typeof holder === 'string' ? holder : JSON.stringify(holder)}`;
    } else why = typeof aim === 'string' ? aim : JSON.stringify(aim);
    await sleep(200);
  }
  waited.push(`the typing at line ${at.join(' from ')} typed nothing in 5 s: ${why}`);
  return false;
}
async function frameKey(key) {
  const k = { Enter: { code: 'Enter', vk: 13, text: '\r' } }[key];
  await b.call('Input.dispatchKeyEvent', { type: 'keyDown', key, code: k.code, windowsVirtualKeyCode: k.vk, text: k.text, unmodifiedText: k.text });
  await b.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: k.code, windowsVirtualKeyCode: k.vk });
  await sleep(80);
}
// RELAY_BOOT_STOP=<tag> ends the run at that point and prints what the frame had: a debugging aid.
async function debugStop(tag) {
  if (process.env.RELAY_BOOT_STOP !== tag) return;
  await shot(`debug-${tag}`);
  process.stderr.write(`DEBUG composer=${JSON.stringify(await frameEval(() => ({ v: document.querySelector('.composer textarea')?.value, msgs: [...document.querySelectorAll('.chat .msg')].map((m) => m.className + ': ' + m.textContent.slice(0, 80)) })))}\n`);
  process.stderr.write(`DEBUG console=\n${consoleLines.slice(-25).join('\n')}\n`);
  process.stderr.write(`DEBUG port=\n${(await b.evaluate(() => window.__gf.port.filter((x) => !/api\/(pane|grid|projects|secrets|session)\b/.test(x)).slice(-14))).map((x) => x.slice(0, 260)).join('\n')}\n`);
  throw new Error(`stopped at ${tag}`);
}
// What the page, the frame and the port were doing, on stderr (which turns "...without
// complaining" red with it): for a row the others rest on, a frame call nobody answered, and a run
// that stopped early, which is where a CDP call that timed out lands. Once per cause, and each
// read under its own deadline, since what is being described may be what is not answering.
const told = new Set();
async function tell(why) {
  if (told.has(why)) return;
  told.add(why);
  const q = (p) => Promise.race([Promise.resolve().then(p).catch((e) => `(${String(e?.message || e).slice(0, 100)})`), sleep(5000).then(() => '(no answer in 5 s)')]);
  const pg = await q(async () => JSON.stringify(await page()));
  const f = frames[frames.length - 1];
  const fr = f ? await q(async () => JSON.stringify((await f.s.call('Runtime.evaluate', { returnByValue: true,
    expression: 'document.readyState + " " + (document.body ? document.body.innerText : "").replace(/\\s+/g, " ").slice(0, 160)' })).result?.value))
    : `no frame target (${frames.length})`;
  const port = await q(async () => JSON.stringify((await b.evaluate(() => window.__gf.port.slice(-12))).map((x) => x.slice(0, 160))));
  process.stderr.write(`${why}: page ${pg}; frame ${fr}; port ${port}\n${consoleLines.slice(-20).join('\n')}\n`);
}
// A wait on the frame: only a real true counts (frameEval answers an object when there is no frame).
const frameTrue = async (fn, ...args) => (await frameEval(fn, ...args)) === true;
// THE MACHINE IS OPEN: its fleet is on the frame's screen, and the lock is not. The name by itself does
// not say so. The lock card names its machine, and this one is called what its project is called, so a
// search for the name was true on a locked machine: a row that then counted Face IDs counted before
// the one it had asked for was answered, and read 0 or 1 by who came first.
const fleetIn = () => frameTrue((p) => !document.querySelector('.auth') && document.body.innerText.includes(p), FLEET.project);
// What the frame shows, for a row that failed to say what it found instead.
// With no frame, frameEval says so as an object: show that, not "[object Object]".
const frameText = async () => { const t = await frameEval(() => document.body.innerText); return `found: ${(typeof t === 'string' ? t : JSON.stringify(t)).replace(/\s+/g, ' ').slice(0, 200)}`; };

// The page as the installed app (standalone) or as a Safari tab, with the credentials wrapper.
let scriptId = null;
async function as({ standalone }) {
  if (scriptId) await b.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId });
  ({ identifier: scriptId } = await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    if (window.top !== window) return;
    ${standalone ? "Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });" : ''}
    const G = window.__gf = { denyCreate: 0, denyGet: 0, holdGet: 0, sheet: null, capture: false, replay: false, creates: 0, clip: null, copied: null, reads: 0,
                              port: [], seen: [], fails: [], beatMs: 0, fired: 0, beats: new Set(), held: null, waits: new Map() };
    // The tunnel's 15-second ping (tunnel.mjs PING_EVERY), counted, and as often as a row asks
    // (beatMs, read when a connection is made).
    const si = window.setInterval, ci = window.clearInterval;
    window.setInterval = (f, ms, ...a) => {
      if (ms !== 15000) return si(f, ms, ...a);
      const id = si(() => { G.fired++; f(); }, G.beatMs || ms);
      G.beats.add(id); return id;
    };
    window.clearInterval = (id) => { G.beats.delete(id); return ci(id); };
    // How long the page waits for each thing it asks of a connection (tunnel.mjs openTunnel, 12 s):
    // giveUp() ends the waits there are now, as if that long had passed.
    const st = window.setTimeout, ct = window.clearTimeout;
    // The same for how long a frame may owe its first word (loader.js LIMITS.late) and an answer to its load
    // (LIMITS.alive): tooLate() and navigated().
    const kept = { 12000: G.waits, ${LIMITS.late}: G.lates = new Map(), ${LIMITS.alive}: G.loads = new Map() };
    window.setTimeout = (f, ms, ...a) => {
      const w = kept[ms];
      if (!w) return st(f, ms, ...a);
      const go = () => { ct(id); w.delete(id); f(...a); }, id = st(go, ms);
      w.set(id, go); return id;
    };
    window.clearTimeout = (id) => { for (const w of Object.values(kept)) w.delete(id); return ct(id); };
    const end = (w) => { const all = [...w.values()]; for (const go of all) go(); return all.length; };
    G.giveUp = () => end(G.waits); G.tooLate = () => end(G.lates); G.navigated = () => end(G.loads);
    // What waits for the page to be in front again (app.js front), counted the same way.
    G.vis = new Set();
    const al = document.addEventListener.bind(document), rl = document.removeEventListener.bind(document);
    document.addEventListener = (t, f, ...a) => { if (t === 'visibilitychange') G.vis.add(f); return al(t, f, ...a); };
    document.removeEventListener = (t, f, ...a) => { if (t === 'visibilitychange') G.vis.delete(f); return rl(t, f, ...a); };
    // Everything that crosses a MessagePort in either direction, as text (bytes as latin1), for the
    // rows that ask what the frame was given. The page's one port is the frame's.
    const asText = (d) => { try { return JSON.stringify(d, (k, v) => v instanceof ArrayBuffer ? new TextDecoder('latin1').decode(v)
      : ArrayBuffer.isView(v) ? new TextDecoder('latin1').decode(v) : (typeof CryptoKey === 'function' && v instanceof CryptoKey) ? '[CryptoKey]' : v); }
      catch (e) { return '[unserializable]'; } };
    const pm = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (m, t) { G.port.push('down ' + asText(m)); return pm.call(this, m, t); };
    const om = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
    Object.defineProperty(MessagePort.prototype, 'onmessage', { configurable: true, get() { return om.get.call(this); },
      set(f) { if (typeof f === 'function') G.asFrame = (d) => f.call(this, { data: d });
        // held: while it is an array, what the frame asks the machine waits in it (letGo sends it on).
        return om.set.call(this, typeof f === 'function' ? function (e) {
          G.port.push('up ' + asText(e.data));
          if (G.held && e.data?.t === 'req') { G.held.push(() => f.call(this, e)); return; }
          // heldAlive: the same for its answer to a load it was asked about.
          if (G.heldAlive && e.data?.t === 'alive') { G.heldAlive.push(() => f.call(this, e)); return; }
          return f.call(this, e); } : f); } });
    G.letGo = () => { const q = G.held || []; G.held = null; for (const go of q) go(); };
    G.answer = () => { const q = G.heldAlive || []; G.heldAlive = null; for (const go of q) go(); };
    // heldDoc: while it is an array, the document handed to the frame waits in it, as it does on a phone that
    // stands still: the page has done its part, and the frame has said nothing (handOver sends it on).
    G.handOver = () => { const q = G.heldDoc || []; G.heldDoc = null; for (const go of q) go(); };
    // ...and the one message that goes to the frame's window instead: the document and its boot.
    // The document is the client's own bytes, so it is recorded by its length.
    const cw = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { configurable: true, get() {
      const w = cw.get.call(this);
      return w && { postMessage(m, o, t) { G.port.push('down ' + asText(m && typeof m.doc === 'string' ? { ...m, doc: '[' + m.doc.length + ' chars]' } : m));
        if (G.heldDoc) { G.heldDoc.push(() => w.postMessage(m, o, t)); return; }
        return w.postMessage(m, o, t); } };
    } });
    // Every sheet the page raises, in order, with its words: a sheet replaced quickly is still seen.
    new MutationObserver(() => {
      const f = document.querySelector('[role=dialog][data-fail]');
      const v = f ? f.dataset.fail + ' ' + (f.querySelector('.modal-body')?.textContent || '').replace(/\\s+/g, ' ').trim() : '';
      if (v && G.fails[G.fails.length - 1] !== v) G.fails.push(v);
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-fail'] });
    // The clipboard, as iOS gives it to a page: read on a tap (the system's Paste), written on one.
    // clip null is a refusal; anything else is what the person copied.
    if (navigator.clipboard) {
      navigator.clipboard.readText = async () => { G.reads++; if (G.clip == null) throw new DOMException('not allowed', 'NotAllowedError'); return G.clip; };
      navigator.clipboard.writeText = async (t) => { G.copied = String(t); };
    }
    const c = navigator.credentials, oc = c.create.bind(c), og = c.get.bind(c);
    c.create = (o) => { G.creates++; if (G.denyCreate > 0) { G.denyCreate--; return Promise.reject(new DOMException('a tap is needed', 'NotAllowedError')); } return oc(o); };
    // capture: the authenticator signs this session's challenge, the result is kept byte for byte
    // in this tab's sessionStorage, and the page is told the person cancelled, so it is never
    // sent and its challenge is never spent. replay: the kept one is handed back instead of
    // asking the authenticator, in whatever session is asking.
    const B = (x) => (x ? btoa(String.fromCharCode(...new Uint8Array(x))) : null);
    const U = (x) => (x == null ? null : Uint8Array.from(atob(x), (ch) => ch.charCodeAt(0)).buffer);
    c.get = async (o) => {
      if (G.denyGet > 0) { G.denyGet--; throw new DOMException('a tap is needed', 'NotAllowedError'); }
      // holdGet: the sensor's sheet is up and stays up until the person closes it (G.sheet()).
      if (G.holdGet > 0) { G.holdGet--; await new Promise((_, no) => { G.sheet = () => { G.sheet = null; no(new DOMException('the person closed it', 'NotAllowedError')); }; }); }
      const kept = sessionStorage.getItem('__gf_assert');
      if (G.replay && kept) {
        const k = JSON.parse(kept);
        return { id: k.id, type: 'public-key', rawId: U(k.raw), response: { clientDataJSON: U(k.cd), authenticatorData: U(k.ad), signature: U(k.sig), userHandle: U(k.uh) } };
      }
      const r = await og(o);
      // What the authenticator was asked and what it signed, for the rows that look for either
      // anywhere the frame could have seen it.
      const b64u = (x) => B(x).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
      G.seen.push(b64u(o.publicKey.challenge), b64u(r.response.signature), B(r.response.signature), r.id);
      if (G.capture) {
        G.capture = false;
        sessionStorage.setItem('__gf_assert', JSON.stringify({ id: r.id, raw: B(r.rawId), cd: B(r.response.clientDataJSON),
          ad: B(r.response.authenticatorData), sig: B(r.response.signature), uh: B(r.response.userHandle) }));
        throw new DOMException('the person cancelled', 'NotAllowedError');
      }
      return r;
    };
  })();` }));
}
// Every navigation is a cold load, as a camera opening a QR is: a new document, so the page is
// what as() last set, and the link is read at start rather than from a hashchange.
const go = async (url) => {
  await b.call('Page.navigate', { url: 'about:blank' });
  await until(() => b.evaluate(() => location.href === 'about:blank'), 5000);
  await b.call('Page.navigate', { url });
  await until(() => b.evaluate((u) => location.href.startsWith(u) && document.readyState === 'complete', SITE), 10000);
  await until(() => b.evaluate(() => !!document.querySelector('#app > *')), 5000);
};
const page = () => b.evaluate(() => ({
  href: location.href,
  card: (document.querySelector('.auth-card')?.textContent || '').replace(/\s+/g, ' ').trim(),
  status: (document.querySelector('.relay-status')?.textContent || '').trim(),
  fail: document.querySelector('[role=dialog][data-fail]')?.dataset.fail || '',
  sheet: (document.querySelector('[role=dialog] .modal-body')?.textContent || '').replace(/\s+/g, ' ').trim(),
  sheetButtons: [...document.querySelectorAll('[role=dialog] button')].map((x) => x.textContent.trim() || x.getAttribute('aria-label')),
  buttons: [...document.querySelectorAll('button')].map((x) => x.textContent.trim() || x.getAttribute('aria-label')),
  // The list's rows, and only theirs: a machine's own screen carries data-machine too, with its
  // name in a <b> in the bar, so `[data-machine] b` counted one machine while no list was drawn.
  machines: [...document.querySelectorAll('.relay-machines [data-machine] b')].map((x) => x.textContent),
  frame: !!document.querySelector('iframe.relay-frame'),
  sandbox: document.querySelector('iframe.relay-frame')?.getAttribute('sandbox') ?? null,
}));
const click = (label) => b.evaluate((l) => {
  const x = [...document.querySelectorAll('button')].find((e) => (e.textContent.trim() || e.getAttribute('aria-label')) === l);
  if (!x || x.disabled) return false;
  x.click(); return true;
}, label);
const closeSheet = async () => { await b.evaluate(() => document.querySelector('[role=dialog] footer .btn:last-child')?.click()); await until(async () => !(await page()).fail, 3000); };
// At once, for a sheet that is up only while something is in flight.
const shotNow = async (name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};
const shot = async (name) => {
  if (!SHOTS) return;
  await sleep(350);                                              // the sheet's slide
  fs.mkdirSync(SHOTS, { recursive: true });
  const { data } = await b.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};
const idb = (what) => b.evaluate(async (w) => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('ghostfleet-relay'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = (store) => new Promise((res) => { const q = db.transaction(store).objectStore(store).getAll(); q.onsuccess = () => res(q.result); });
  const ms = await all('machines'), docs = await all('ui'), seen = await all('seen');
  const out = { machines: ms.map((m) => ({ id: m.id, name: m.name, token: !!m.token, ui_hash: m.ui_hash,
    priv: { isKey: m.device.priv instanceof CryptoKey, extractable: m.device.priv.extractable, alg: m.device.priv.algorithm?.name, usages: m.device.priv.usages },
    json: JSON.stringify(m, (k, v) => (v instanceof CryptoKey ? '[key]' : v instanceof Uint8Array ? '[bytes]' : v)) })),
    docs: docs.map((d) => d.hash), halves: seen.filter((x) => x.device).map((x) => `${x.device.priv instanceof CryptoKey ? 'a key' : 'bytes'} ${x.device.priv.extractable}`) };
  if (w === 'drop-tokens') {
    await new Promise((res) => { const tx = db.transaction('machines', 'readwrite'); for (const m of ms) tx.objectStore('machines').put({ ...m, token: null }); tx.oncomplete = res; });
  }
  db.close();
  return out;
}, what);
// A row is pressed on the LIST, and the list is drawn after a read of IndexedDB (app.js home) that
// ‹ Computers and a sheet's Close each start. Until that read lands, the screen is still the one
// being left: a machine's shell, or a step card with no rows at all. A row pressed in that gap was
// not there, nothing opened, and every row after it read "no frame" or no sheet: red three times
// in two days on CI, and red every time here with the list's read held back 300 ms. So the row is
// waited for, as a row of the list, and pressed once it is there.
const nameOf = (id) => [acme, tool, web].find((x) => x?.id === id)?.name || id;
const openRow = (id) => until(() => b.evaluate((i) => {
  const x = document.querySelector(`.relay-machines [data-machine="${i}"]`);
  if (!x) return false;
  x.click(); return true;
}, id), 10000, 50, `the list's row for ${nameOf(id)}, to open it`);
const backToList = async () => { await click(L('‹ Computers')); await until(async () => (await page()).machines.length > 0, 5000, 100, 'the list, after ‹ Computers'); };

// What the rows from the pairing on count and do: the ping's timers, what was raised, a connection
// cut as the relay cuts one, and the records on their way down held until the caller lets them go.
const beats = () => b.evaluate(() => ({ timers: window.__gf.beats.size, fired: window.__gf.fired }));
const raised = () => b.evaluate(() => window.__gf.fails.map((x) => x.split(' ')[0]).filter((x) => !/^(checking|ran_once|not_run|checked)$/.test(x)).join(' ') || 'nothing raised');
const cutConn = (c) => { try { c.down.close(4002, 'machine_closed'); } catch {} try { c.up.close(1000); } catch {} };
const holdBack = () => { let go_; tap.gate = new Promise((r) => { go_ = r; }); return () => { tap.gate = null; go_(); }; };
// The answer to the next change, and nothing from before that change went up. A change that finds the
// machine's last beat 20 s old asks for another first (tunnel.mjs fresh), so on a slow runner a gate set
// before it held that answer: the change never left, and the row blamed the page. A change is known by its
// length: it is more than one block, and a ping is one.
const isChange = (dir, bytes) => dir === 'up' && bytes.length > 16 + 256;
const holdAnswer = () => {
  let go_;
  const held = new Promise((r) => { go_ = r; });
  tap.bin = (dir, idx, bytes) => { if (isChange(dir, bytes)) tap.gate = held; return bytes; };
  return () => { tap.bin = null; tap.gate = null; go_(); };
};

// The sheet a machine whose Claude has no account raises by itself, once, and "Later" on it.
const LATER_IS = (l, how) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === l); return how === 'gone' ? !b : !!b && (how !== 'ready' || b.getAttribute('aria-disabled') !== 'true'); };
const signinSheet = async (l) => !!(await until(() => frameTrue(LATER_IS, l, 'up'), 15000));
const putOff = async (l) => {
  // As a reader would, once it takes a press (web/ui/ui.jsx useStill): a click before that starts its wait again.
  await until(() => frameTrue(LATER_IS, l, 'ready'), 5000);
  await frameEval((x) => { [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === x)?.click(); }, l);
  return !!(await until(() => frameTrue(LATER_IS, l, 'gone'), 5000));
};

try {
  // ── nothing paired ─────────────────────────────────────────────────────────────────────
  await as({ standalone: true });
  await go(`${SITE}/`);
  await until(async () => /No computers are paired/.test((await page()).card));
  const p0 = await page();
  is('with nothing paired, the page says so in §11\'s words', 'No computers are paired with this phone. Scan the QR code on a computer to add it.',
     (p0.card.match(/No computers are paired with this phone\. Scan the QR code on a computer to add it\./) || [p0.card])[0]);
  await shot('01-none');

  // ── the Safari landing ─────────────────────────────────────────────────────────────────
  const L0 = await acme.pair();
  await as({ standalone: false });
  await go(L0.link);
  await until(async () => /Add ghostfleet to your Home Screen/.test((await page()).card));
  const pl = await page();
  is('in a Safari tab the link does not pair: it says to add the app to the Home Screen', true, /Add ghostfleet to your Home Screen/.test(pl.card));
  // Measured on iOS 26.5: Add to Home Screen stores the address as it stands, and the installed
  // app's first launch opens it. So the landing gives the link back to the address it was read from.
  is('...and the link is back in the address, for Add to Home Screen to take', `#pair=${L0.code}`, (new URL(pl.href).hash.match(/^#pair=[A-Z2-7]+/) || ['none'])[0]);
  is('...and no handshake was tried from the tab', 0, tap.conns.length);
  is('...and a phone that already has the app can copy the link instead', true, await click(L('Copy link')));
  await until(async () => (await page()).buttons.includes(L('Copied')), 3000);
  is('...which copies this same link and says so', `${L0.code} Copied`,
     `${(await b.evaluate(() => window.__gf.copied || '')).match(/#pair=([A-Z2-7]+)/)?.[1] || 'nothing'} ${(await page()).buttons.includes(L('Copied')) ? 'Copied' : 'no answer'}`);
  await shot('02-safari-landing');
  await as({ standalone: true });

  // ── a wrong pinned key sends nothing, and offers nothing to accept ──────────────────────
  // The machine that answers is not the one the QR pinned: message 1 arrives, but not from the
  // holder of that key (the tap replaces it with bytes of the right length).
  const L1 = await acme.pair();
  tap.bin = (dir, idx, bytes) => (dir === 'down' && idx === 0 ? crypto.randomBytes(bytes.length) : bytes);
  await go(L1.link);
  await until(async () => (await page()).fail, 10000);
  await sleep(1200);                                             // anything it would send after
  const pw = await page();
  const cw = tap.last();
  tap.bin = null;
  is('a wrong key: the phone says this is not the machine it paired with', 'wrong_key', pw.fail);
  is('...in §11\'s words', 'This is not the acme-api you paired with. Its key does not match the one in the QR code, so nothing was sent. If ghostfleet was reinstalled on acme-api, open ghostfleet there and choose Connect a phone to pair again. If not, something between this phone and acme-api is pretending to be acme-api. Do not pair from a link anyone sends you.', pw.sheet);
  is('...and sent nothing after its first handshake message (96 bytes)', '1 message, 96 bytes', `${tap.count(cw, 'up')} message${tap.count(cw, 'up') === 1 ? '' : 's'}, ${cw.frames.filter((f) => f.dir === 'up' && f.bin).map((f) => f.len).join('+')} bytes`);
  is('...and closed the connection itself', 'phone', cw.closed?.by || 'still open');
  is('...and the warning\'s only buttons close it (no accept)', '["Close","Close"]', JSON.stringify(pw.sheetButtons));
  is('...and nothing on the page accepts a key', '', pw.buttons.filter((x) => /accept|trust|anyway|continue|use (this|the|its) key|pair anyway/i.test(x || '')).join(', '));
  is('...and nothing was kept', 0, (await idb()).machines.length);
  await shot('03-wrong-key');
  await closeSheet();

  // ── a valid code pairs; the passkey step on a tap ──────────────────────────────────────
  const L2 = await acme.pair();
  await go(`${SITE}/`);
  await b.evaluate(() => { window.__gf.denyCreate = 1; });
  await b.evaluate((l) => { location.href = l; }, L2.link);       // a fragment navigation: hashchange
  const stepShown = await until(async () => (await page()).buttons.includes(L('Set up the unlock for acme-api')), 10000);
  is('when the system wants a tap, the passkey step is one button', true, !!stepShown);
  await shot('04-passkey-step');
  await click(L('Set up the unlock for acme-api'));
  const listed = await until(async () => (await page()).machines.includes('acme-api'), 15000);
  is('a valid code pairs: the machine is listed', true, !!listed);
  const s1 = await idb();
  const m1 = s1.machines.find((m) => m.id === acme.id) || {};
  is('...and the machine holds one device for this phone', 1, acme.devices().filter((d) => !d.pending).length);
  is('...and the device key is a non-extractable X25519 CryptoKey', 'X25519 false', `${m1.priv?.alg} ${m1.priv?.extractable}`);
  is('...and the pairing code is kept nowhere on the page', false, (m1.json || '').includes(L2.code) || (await b.evaluate((c) => JSON.stringify(localStorage).includes(c) || location.href.includes(c), L2.code)));
  await shot('05-paired');

  // ── the installed app's cold launch reopens the link it was added with ─────────────────
  // (measured on iOS 26.5): once acted on, it opens on the list, and nothing is sent for it.
  const conns0 = tap.conns.length;
  await go(L2.link);
  await until(async () => (await page()).machines.includes('acme-api'), 10000);
  await sleep(800);
  const pr0 = await page();
  is('the app reopened with a link it already acted on: the list, with nothing raised', 'acme-api, no sheet', `${pr0.machines.join(' ')}, ${pr0.fail ? `sheet ${pr0.fail}` : 'no sheet'}`);
  is('...and no connection was made for it', conns0, tap.conns.length);
  is('...and the link left the address all the same', false, pr0.href.includes('pair='));

  // ── a used code and an expired one are refused ─────────────────────────────────────────
  // The used one arrives as a new link would (a fragment navigation), not as the launch link.
  await b.evaluate((l) => { location.href = l; }, L2.link);
  await until(async () => (await page()).fail, 10000);
  const pu = await page();
  is('the same code again is refused', 'code_spent', pu.fail);
  is('...in §11\'s words', 'That code has expired or was already used. On acme-api, open ghostfleet and choose Connect a phone, then scan the new code.', pu.sheet);
  await shot('06-code-spent');
  await closeSheet();
  const L3 = await acme.pair();
  const rj = readJson(acme.relayJson);
  rj.pair.exp = Math.floor(Date.now() / 1000) - 1;
  fs.writeFileSync(acme.relayJson, JSON.stringify(rj, null, 2));
  await go(L3.link);
  await until(async () => (await page()).fail, 10000);
  is('an expired code is refused', 'code_spent', (await page()).fail);
  await closeSheet();
  is('...and neither added a device', 1, acme.devices().length);

  // ── a second machine, pasted: a link opened once the app is installed goes to Safari ─────
  // (measured on iOS 26.5), so it is copied there and pasted here. First the clipboard holds
  // something else: the sheet opens for the link by hand, and shows none of what it read.
  const T1 = await tool.pair();
  await go(`${SITE}/`);
  await until(async () => (await page()).buttons.includes(L('Paste a pairing link')), 5000);
  await b.evaluate(() => { window.__gf.clip = 'a shopping list: bread, coffee'; });
  const c0 = tap.conns.length;
  await click(L('Paste a pairing link'));
  const ps = await until(async () => { const p = await page(); return p.sheet.includes(L('The link from the computer')) ? p : null; }, 5000);
  is('a clipboard with no link in it: a sheet takes the link by hand', true, !!ps);
  is('...and nothing it read is shown', false, ((await b.evaluate(() => document.body.innerText)) || '').includes('shopping'));
  is('...and nothing was sent', c0, tap.conns.length);
  await shot('06b-paste-sheet');
  await b.evaluate((l) => { const i = document.getElementById('relay-paste'); i.value = l; }, T1.link);
  await click(L('Pair'));
  const two = await until(async () => (await page()).machines.length === 2, 15000);
  is('the link pasted into the sheet pairs the second machine', true, !!two);
  is('the list holds both paired machines, by name', '["acme-api","toolbox"]', JSON.stringify(two ? (await page()).machines : (await page()).machines));

  // ── the passkey step, left and come back to ────────────────────────────────────────────
  // It waits for a person, with the code already spent, and the machine ends a session nobody speaks
  // on after 45 seconds. That end is made at the tap here, and no row waits for a clock. A third
  // machine, whose links arrive as a new one does.
  const SETUP = 'Set up the unlock for acme-web';
  const asksSetup = async () => ((await page()).buttons.includes(L(SETUP)) ? 'asks' : 'does not ask');
  const arrive = (l) => b.evaluate((x) => { location.href = x; }, l);
  const made = () => b.evaluate(() => window.__gf.creates);
  const halfway = () => web.devices().map((d) => `${d.id}${d.pending ? ' pending' : ''}`).join(', ') || 'none';
  // The system wants a tap: told so before the machine's answer lets the page try by itself.
  const stepOn = async (open) => {
    const n0 = tap.conns.length, lift = holdBack();
    await open();
    await until(() => tap.conns.length > n0, 10000, 20, 'the pairing to connect');
    await b.evaluate(() => { window.__gf.denyCreate = 1; });
    lift();
    return until(async () => (await asksSetup()) === 'asks', 10000, 50, 'the passkey step to be one button');
  };
  const sessionEnds = async () => {
    const c = tap.last();
    try { c.down.close(4003, 'idle'); } catch {}
    try { c.up.close(1000); } catch {}
    await until(async () => (await beats()).timers === 0, 10000, 20, 'the page to hear its session end');
  };
  const W0 = await web.pair();
  await stepOn(() => arrive(W0.link));
  const dev0 = halfway();
  await sessionEnds();
  is('a session that ends at the passkey step: the step stays, with nothing raised, and the machine keeps the phone\'s place', 'asks, nothing raised, kept',
     `${await asksSetup()}, ${await raised()}, ${/^\S+ pending$/.test(dev0) && halfway() === dev0 ? 'kept' : `${dev0} became ${halfway()}`}`);
  is('...the phone keeps its key for it, and not as bytes', '["a key false"]', JSON.stringify((await idb()).halves));
  // iOS closes an app it has no room for, and opens it again on the link it was added with.
  let n0 = tap.conns.length;
  await stepOn(() => go(W0.link));
  is('...the app opened again on the same link is back at the step, as the same phone', 'asks, nothing raised, 1 connection, the same',
     `${await asksSetup()}, ${await raised()}, ${tap.conns.length - n0} connection, ${halfway() === dev0 ? 'the same' : halfway()}`);
  // Its five minutes, over while the app is away.
  const lapsed = readJson(web.relayJson);
  for (const d of lapsed.devices) d.exp = Math.floor(Date.now() / 1000) - 1;
  fs.writeFileSync(`${web.relayJson}.next`, JSON.stringify(lapsed, null, 2), { mode: 0o600 }); fs.renameSync(`${web.relayJson}.next`, web.relayJson);
  await sessionEnds();
  await until(() => halfway() === 'none', 10000, 50, 'the machine to undo the pairing');
  let made0 = await made();
  await click(L(SETUP));
  await until(async () => (await page()).fail, 15000);
  const pto = await page();
  is('...and come back to too late, the tap says that pairing timed out, and asks nobody for a passkey', 'pair_timeout, 0 asked', `${pto.fail || 'nothing said'}, ${await made() - made0} asked`);
  is('...in §11\'s words', 'Pairing with acme-web timed out. On acme-web, open ghostfleet and choose Connect a phone, then scan the new code.', pto.sheet);
  await shot('06c-pair-timeout');
  await closeSheet();
  await until(async () => (await page()).machines.length === 2, 5000);
  is('...after which the phone keeps no key of it', '[]', JSON.stringify((await idb()).halves));
  n0 = tap.conns.length;
  await go(W0.link);
  await until(async () => (await page()).machines.length === 2, 10000);
  is('...and the link it opens on is one it has acted on: the list, and no connection', '2 machines, 0 connections, nothing raised', `${(await page()).machines.length} machines, ${tap.conns.length - n0} connections, ${await raised()}`);

  const W1 = await web.pair();
  await stepOn(() => arrive(W1.link));
  const dev1 = halfway();
  await sessionEnds();
  n0 = tap.conns.length; made0 = await made();
  await click(L(SETUP));
  const three = await until(async () => (await page()).machines.length === 3, 15000);
  is('a third machine pairs, its session ended at the passkey step: one tap finishes, with the same QR', 'paired, 1 connection, 1 passkey, nothing raised, the same phone',
     `${three ? 'paired' : 'not paired'}, ${tap.conns.length - n0} connection, ${await made() - made0} passkey, ${await raised()}, ${`${halfway()} pending` === dev1 ? 'the same phone' : `${dev1} became ${halfway()}`}`);
  is('...and is signed in, with no key left over', 'signed in, []', `${(await idb()).machines.find((m) => m.id === web.id)?.token ? 'signed in' : 'not signed in'}, ${JSON.stringify((await idb()).halves)}`);

  // Paired again, and this time the machine takes the passkey and its answer never gets home.
  const W2 = await web.pair();
  await stepOn(() => arrive(W2.link));
  const mutedConn = tap.last(), first = web.devices()[0]?.id || 'none';
  tap.bin = (dir, idx, bytes, c) => (dir === 'down' && c === mutedConn ? null : bytes);
  made0 = await made();
  await click(L(SETUP));
  await until(() => web.devices().some((d) => d.id !== first && !d.pending), 15000, 50, 'the machine to take the passkey');
  tap.bin = null;
  try { mutedConn.down.close(4003, 'idle'); } catch {}
  const told2 = await until(async () => { const p = await page(); return (p.machines.length === 3 || p.fail) && p; }, 15000, 50, 'the page to say how it went');
  is('the machine has the passkey and its answer is lost on the way: the phone asks again, and is paired', 'paired, 1 passkey, nothing raised',
     `${told2?.machines?.length === 3 ? 'paired' : 'not paired'}, ${await made() - made0} passkey, ${await raised()}`);
  await web.cli('relay', 'revoke', first);
  is('...as one phone, once the one it replaces is removed', 'one, passkey made', web.devices().length === 1 && !web.devices()[0].pending ? 'one, passkey made' : halfway());
  await debugStop('step');
  await shot('07-machines');

  // ── open a machine: the phone client itself, in the frame ─────────────────────────────
  const { hash: want, size: wantSize } = uiDoc(path.join(ROOT, 'web'));
  slowNext = true;                                               // SLOW, above
  await openRow(acme.id);
  const mounted = await until(async () => (await page()).frame, 15000);
  is('opening a paired machine mounts its document in a frame', true, !!mounted);
  // Every frame row below rests on this one, so when it fails, say what the page was doing instead.
  if (!mounted) await tell('the frame did not mount');
  // Every session token the page holds while the frame is up, not only the last one: the lock row
  // below is answered with a new token, and one handed over at mount would be missed by a search
  // for the newest alone. (Watched: a token put into the frame's boot passed that search.)
  const tokens = new Set();
  const noteToken = async () => {
    const t = await b.evaluate(async (id) => {
      const db = await new Promise((res) => { const r = indexedDB.open('ghostfleet-relay'); r.onsuccess = () => res(r.result); });
      const m = await new Promise((res) => { const q = db.transaction('machines').objectStore('machines').get(id); q.onsuccess = () => res(q.result); });
      db.close();
      return m?.token || '';
    }, acme.id);
    if (t) tokens.add(t);
  };
  await noteToken();
  is('...sandboxed with scripts only (no same-origin)', 'allow-scripts', (await page()).sandbox);
  const s2 = await idb();
  is('the document is kept in IndexedDB under the sha256 the machine named', want, s2.docs.join(','));
  // It crossed in parts, each a quarter of the relay's slow-reader limit (loader.js docBytes): the
  // whole client sent as one response was closed as a slow reader partway through, 30 ms in, in
  // runs that otherwise passed. Counted at the machine, which is where a part is either asked for
  // or not; the count is the document's size over PART, so one whole 200 is a different failure.
  const parts = [...acme.log().matchAll(/GET \/api\/ui-doc\/[0-9a-f]{64} -> (\d+)/g)].map((x) => x[1]);
  is('...fetched from the machine in parts the relay never holds a megabyte of, each a 206',
     `${Math.ceil(wantSize / PART)} x 206 (${wantSize} bytes)`, `${parts.length} x ${[...new Set(parts)].join(',')} (${wantSize} bytes)`);
  // NOTHING IS ASKED OF THE SLOW FRAME UNTIL IT HAS ANSWERED THE PAGE. Writing and starting the client is
  // one long task there, and until it ends no call to the frame is answered, however well it is doing.
  // On a macOS runner, at an eighth of that runner's speed, it outlasted FRAME_MS twice: the run was red
  // for a frame that did not answer in 30 s with every row green, its first screen among them. The
  // longer the client, the sooner it comes. So the wait is for the frame's own word: its load is asked
  // about over the port (the row on that is below), and the page, which is not slowed, sees the answer.
  // From there on a frame that is silent for FRAME_MS ends the run, as everywhere else.
  const alive = () => b.evaluate(() => {
    const ids = (dir) => window.__gf.port.filter((x) => x.startsWith(dir + ' ') && x.includes('"t":"alive"')).map((x) => JSON.parse(x.slice(dir.length + 1)).id);
    const q = ids('down'), a = ids('up');
    return { asked: q.length, answered: q.filter((i) => a.includes(i)).length };
  });
  const said = (x, x0 = { asked: 0, answered: 0 }) => `asked ${x.asked - x0.asked}, answered ${x.answered - x0.answered}`;
  // A frame that was taken down meanwhile ends the wait too: the row below says it is gone.
  await until(async () => (await alive()).answered > 0 || !(await page()).frame, 180000, 250, 'the slow frame to answer the page over its port');
  if (!(await alive()).answered) await tell('the slow frame never answered the page over its port');
  // Its first screen, on a machine whose owner has not chosen an app, is Ghosts with the way to the rest
  // in its menu: that row is there only for somebody with projects, so it is drawn from what the client
  // asked the machine through the port. Pressing it is a change, carried the same way.
  const firstScreen = await until(() => frameTrue(() => !!document.querySelector('.app.ghosts-only') && !!document.querySelector('.side .to-fleet')), 40000);
  is('the frame runs the phone client: its first screen is the machine\'s answer, through the port', true, !!firstScreen);
  // Every client row below rests on this one too. Red once on one leg, with the frame gone by the
  // next row and nothing printed: so a red here says what the page, the frame and the port were doing.
  if (!firstScreen) await tell('the client drew no first screen');
  // The frame's load after the handover is asked about over the port, by nonce, and the document
  // that was handed over answers (loader.js mount, frame.js): slow as it is, it is not taken for a
  // navigation. Each answer is counted against its own question.
  await until(async () => said(await alive()) === 'asked 1, answered 1', 10000);
  is('...and its load was asked about once over the port, and the document answered', 'asked 1, answered 1', said(await alive()));
  if (frames.length) await frames[frames.length - 1].s.call('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
  // Laid out at the size the page shows it, at the page's scale, as on a phone: every tap below aims
  // inside it. Under an emulated scale Chrome 159 laid it out at half that (launch, above), and the
  // first anyone heard of it was a composer that stayed empty; this row says it where it starts.
  const shown = await b.evaluate(() => { const r = document.querySelector('iframe.relay-frame')?.getBoundingClientRect(); return r ? `${Math.round(r.width)}x${Math.round(r.height)} at ${devicePixelRatio}x` : 'no frame'; });
  is('...laid out at the size the page shows it, at the page\'s scale', shown, await frameEval(() => `${innerWidth}x${innerHeight} at ${devicePixelRatio}x`));
  await frameEval(() => document.querySelector('.side .to-fleet')?.click());
  const board = await until(() => frameTrue((p) => !document.querySelector('.app.ghosts-only') && document.body.innerText.includes(p), FLEET.project), 20000);
  is('...and the fleet: the machine\'s project, on the client\'s own screen', true, !!board || await frameText());
  await shot('08a-fleet');
  // RELAY_BOOT_SILENT=1: a frame that never answers, for the row that asks how such a run ends (test/run.sh).
  if (process.env.RELAY_BOOT_SILENT) await frameEval(() => new Promise(() => {}));
  is('...in the phone client\'s faces, carried in the document', 'loaded loaded loaded',
     await frameEval(() => {
       const faces = ['Inter Variable', 'JetBrains Mono Variable', 'Silkscreen'];   // a face loads on first use: ask for each
       return Promise.all(faces.map((f) => document.fonts.load(`16px "${f}"`).catch(() => []))).then(() => faces
         .map((f) => ([...document.fonts].find((x) => x.family.replace(/"/g, '') === f) || { status: 'missing' }).status).join(' '));
     }));
  const fr = await frameEval(() => {
    const out = {};
    try { out.parent = !!parent.document; } catch { out.parent = 'blocked'; }
    out.origin = String(self.origin);
    out.storage = localStorage === window.localStorage && typeof localStorage.setItem === 'function' && Object.isFrozen(localStorage) ? 'the page\'s' : 'other';
    return out;
  });
  is('the frame cannot reach the page (an opaque origin); its storage is the page\'s, for this machine', '{"parent":"blocked","origin":"null","storage":"the page\'s"}', JSON.stringify(fr));
  const net0 = await frameEval(() => fetch('http://127.0.0.1:9/').then(() => 'fetched', () => 'refused'));
  is('...nor the network', 'refused', net0);

  // ── Claude's sign-in, raised by itself ──────────────────────────────────────────────────
  // Every machine here has a home of its own, so its Claude (the stub) reads signed out, and the
  // client raises its sign-in sheet before anything else, which starts the sign-in's own pane on
  // the ghosts fleet's tmux server. That is the process this check used to leave running; it is up
  // by now, and the sheet is put off ("Later") so the chat below is reachable.
  const LATER = (ES ? es : en)['claudeSignin.later'];
  const sheetUp = await signinSheet(LATER);
  is('a machine whose Claude has no account: the client raises its sign-in sheet by itself', true, sheetUp);
  is('...and Later puts it off', true, await putOff(LATER));
  // AND LETS GO OF THE START IT SENT. The stub never draws a sign-in, so the machine looks at it for
  // the whole SIGNIN_WAIT (45 s), and a request still out when the connection drops is one the page
  // asks the machine about and waits for (the drop below). Left out, it held that drop's "Checking
  // whether acme-api got it…" until the sign-in nobody was looking at had finished: red on all three
  // legs, as "...and then that it ran once". Answered or aborted, it is not out.
  const signinLeft = await until(() => b.evaluate(() => {
    const req = window.__gf.port.map((x) => (x.startsWith('up {') && x.includes('"t":"req"') && x.includes('"path":"/api/ghosts/signin"') ? JSON.parse(x.slice(3)) : null)).find(Boolean);
    if (!req) return 'never sent';
    const of = (dir, t) => window.__gf.port.some((x) => x.startsWith(`${dir} {`) && x.includes(`"t":"${t}"`) && x.includes(`"id":${JSON.stringify(req.id)}`));
    return of('up', 'abort') || of('down', 'res') ? 'not out' : null;
  }), 5000);
  is('...and lets go of the sign-in it started, so a drop never asks about it', 'not out', signinLeft || 'still out');
  // ── a session's chat: sent from the frame, answered by the machine ─────────────────────
  const turns = (text) => fs.readFileSync(acme.transcript, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } })
    .filter((r) => r.type === 'user' && String(r.message?.content || '').includes(text)).length;
  const openChat = async () => {
    await frameEval((h) => { location.hash = h; }, `#/p/${FLEET.project}/s/${FLEET.session}`);
    return until(() => frameTrue(() => !!document.querySelector('.composer textarea')), 15000);
  };
  // A message typed and sent with Enter, as a keyboard sends it; the box empties when the
  // client has taken it.
  const say = async (text) => {
    await frameType('.composer textarea', text);
    const typed = await until(() => frameTrue((t) => document.querySelector('.composer textarea')?.value === t, text), 3000);
    await frameKey('Enter');
    const taken = await until(() => frameTrue(() => document.querySelector('.composer textarea')?.value === ''), 5000);
    return typed && taken ? 'sent' : `not sent (${typed ? 'typed' : 'not typed'}: ${JSON.stringify(await frameEval(() => document.querySelector('.composer textarea')?.value))})`;
  };
  const answered = (text) => until(() => frameTrue((t) => [...document.querySelectorAll('.chat .msg')].some((m) => m.textContent.includes(t)), text), 25000);
  is('a session\'s chat opens in the frame', true, !!(await openChat()));
  const ASK = 'list the acme-api routes';
  is('...a message typed in it is taken by the client', 'sent', await say(ASK));
  is('...a message sent from it reaches the session, and the session\'s answer comes back', true, !!(await answered(`Heard: ${ASK}`)));
  is('...one turn, on the machine', 1, turns(ASK));
  await debugStop('chat');
  await shot('08b-chat');

  // ── a link in a message: the page asks before it opens anything ────────────────────────
  const LINKED = 'read [the acme-api docs](https://docs.example/acme-api)';
  is('...and a second one', 'sent', await say(LINKED));
  const link = await until(() => frameTrue(() => { const a = [...document.querySelectorAll('.chat a[href^="https://docs.example/"]')].pop(); if (!a) return false; a.click(); return true; }), 25000);
  const ls = await until(async () => { const p = await page(); return p.sheet.includes('docs.example') ? p : null; }, 5000);
  is('a link tapped in the frame is not followed there: the page shows it and asks', 'Open this link? https://docs.example/acme-api',
     ls ? `${await b.evaluate(() => document.querySelector('[role=dialog] h2')?.textContent || '')} ${await b.evaluate(() => document.querySelector('[role=dialog] code')?.textContent || '')}` : `no sheet (${!!link})`);
  is('...and the frame is where it was', true, await frameEval(() => location.hash.endsWith('/s/api-fix')));
  await shot('08c-link');
  await debugStop('link');
  await click(L('Cancel'));

  // ── a drop with a change on its way: asked about, never sent again ─────────────────────
  // The send's request crosses the port and goes out; before its answer can come back the
  // connection is cut. The page reconnects, asks the machine what it kept for that change, and
  // shows the answer it kept. The session's own transcript says how many times it ran.
  //   "Before its answer can come back" is made true, not timed: the machine's answers are kept at
  // the tap from before the send, and the cut waits for the machine's own log to say it answered.
  // It was a 150 ms sleep, on the word that fleet-send takes longer: on one leg it did not, the
  // answer was home before the cut, nothing was left to ask about, and there was no sheet to see.
  const ASK2 = 'run the acme-api migrations once';
  const cut = tap.last();
  const fails0 = await b.evaluate(() => window.__gf.fails.length);
  const verbs = () => (acme.log().match(/ POST \/api\/verb -> /g) || []).length;
  const verbs0 = verbs();
  const lift = holdAnswer();
  await frameType('.composer textarea', ASK2);
  await until(() => frameTrue((t) => document.querySelector('.composer textarea')?.value === t, ASK2), 3000);
  await frameKey('Enter');
  const went = await until(() => b.evaluate((a) => window.__gf.port.some((x) => x.startsWith('up ') && x.includes('"t":"req"') && x.includes(a)), ASK2), 5000);
  const ran = await until(() => verbs() > verbs0, 15000);        // the machine took it and answered; the answer is at the tap
  tap.hold = 1500;                                               // the machine's answers, slowed: long enough to see the sheet
  try { cut.down.close(1001, 'gone'); } catch {}
  try { cut.up.close(1000); } catch {}
  lift();
  // Shot after its slide, like every other sheet: the held answers keep it up for 1.5 s, and taken
  // the moment it appeared, its button was still below the screen's edge.
  const checkShot = until(async () => ((await page()).fail === 'checking' ? (await shot('08d-checking'), true) : false), 20000, 30);
  const settled = await until(async () => { const p = await page(); return ['ran_once', 'not_run', 'checked'].includes(p.fail) ? p : null; }, 25000);
  await checkShot;
  tap.hold = 0;
  const seenFails = await b.evaluate((n) => window.__gf.fails.slice(n), fails0);
  is('a drop with a change on its way: the request had crossed the port', true, !!went);
  is('...and the machine had answered it before the cut', true, !!ran);
  is('...the phone says it is checking, in §11\'s words', 'checking Checking whether acme-api got it… This phone asks; it does not send the change again.',
     seenFails.find((x) => x.startsWith('checking ')) || seenFails.join(' | ') || 'no sheet');
  is('...and then that it ran once', 'acme-api got it. It ran once.', settled?.sheet || seenFails.join(' | ') || 'no sheet');
  is('...the page stayed where it was: same frame, on a new connection', 'frame, new connection', `${(await page()).frame ? 'frame' : 'no frame'}, ${tap.last() !== cut ? 'new connection' : 'same connection'}`);
  // The answer the machine kept is the send's own (fleet_send's 200): delivered to the frame, it
  // is the client's message going from "Sending…" to accepted, never to failed or to a retry.
  const accepted = await until(() => frameEval((t) => { const m = [...document.querySelectorAll('.chat .msg.me')].find((x) => x.textContent.includes(t));
    return m && !m.classList.contains('sending') && !m.classList.contains('failed') ? 'accepted' : null; }, ASK2), 15000);
  is('...and the frame takes the answer the machine kept: the message is accepted', 'accepted',
     accepted || await frameEval((t) => [...document.querySelectorAll('.chat .msg.me')].filter((x) => x.textContent.includes(t)).map((x) => x.className).join(' | ') || 'not shown', ASK2));
  is('...and the session\'s reply to it follows', true, !!(await until(() => frameTrue((t) => [...document.querySelectorAll('.chat .msg')].some((m) => m.textContent.includes(t)), `Heard: ${ASK2}`), 45000)));
  await sleep(2500);                                             // anything sent again would have landed by now
  is('...and the machine ran it once: one turn for that message', 1, turns(ASK2));
  await shot('08e-ran-once');
  await closeSheet();

  // ── the terminal: keys in, output back ────────────────────────────────────────────────
  const termRows = () => frameEval(() => [...document.querySelectorAll('.tool-host .xterm-rows > div')].map((d) => d.textContent).join('\n'));
  const openTerm = async () => {
    await frameEval((h) => { location.hash = h; }, `#/p/${FLEET.project}`);
    await until(() => frameTrue(() => [...document.querySelectorAll('.page-tabs a')].some((a) => a.textContent.trim() === 'Terminal')), 10000);
    await frameEval(() => [...document.querySelectorAll('.page-tabs a')].find((a) => a.textContent.trim() === 'Terminal')?.click());
    return until(async () => /\$ *$/m.test(await termRows() || ''), 15000);
  };
  is('the project\'s terminal opens in the frame, on a shell', true, !!(await openTerm()));
  await frameType('.tool-host .xterm-screen', 'echo relay-$((6*7))', '.tool-host .xterm');
  await frameKey('Enter');
  const echoed = await until(async () => /^relay-42\s*$/m.test(await termRows() || ''), 10000);
  is('...keys typed in the frame reach the machine\'s shell, and its output comes back', true, !!echoed || await termRows());
  await shot('08f-terminal');

  // ── a stream the frame stops reading is closed, not kept for it ───────────────────────
  // The frame stops reading by being busy, and how long it is busy is not a time: it is held before
  // the flood's first byte, and let go when the page has closed the stream. The megabyte is counted
  // at the page (loader.js deliver, bytes handed over and not acknowledged), so any clock here is a
  // guess at how fast the machine's shell, its tmux and the tunnel move the flood. It was six
  // seconds, and then 45, and a runner moved 383 KB in the 45. So the hold is given up only on what
  // the flood itself says:
  //   - it all crossed and nothing was closed: the page is not counting;
  //   - no byte of it crossed for STALL_MS: it is stuck, and the row says after how many;
  //   - the stream was closed for another reason, which the row names.
  // HOLD_MAX is for a job that would otherwise run for hours, at under 4 KB/s; it is not a speed the
  // row expects. The flood waits for a file the check makes once the frame has said it is held:
  // started by the Enter, whatever the frame read before the hold landed was acknowledged, and a
  // flood fast enough could all have been. None of it is read now, so it need be little over 1 MB.
  //   A longer clock was never the answer: the machine ends a session after 45 s with no record from
  // the phone (lib/relay/machine.mjs sessionSilence), and a held frame makes none of its polls. What
  // keeps this one alive past that is the page's own ping (tunnel.mjs), on its real 15 seconds here.
  //   RELAY_BOOT_FLOOD_KBPS=20 trickles the flood at about that rate, as a runner slow to move it
  // does: under a megabyte in 45 s, which the 45 s hold was red with and this is green with. So is a page
  // that does not ping.
  const MB = 1024 * 1024, FLOOD = 1.5 * MB, STALL_MS = 30000, HOLD_MAX = 300000;
  const kbps = +process.env.RELAY_BOOT_FLOOD_KBPS || 0;
  const flood = 'until [ -e .flood ]; do sleep 0.1; done; ' + (kbps > 0
    ? `i=0; while [ $i -lt ${Math.ceil(FLOOD / 100 / kbps)} ]; do head -c ${kbps * 100} /dev/zero | tr '\\0' x; sleep 0.1; i=$((i+1)); done; echo flood-done`
    : `head -c ${FLOOD} /dev/zero | tr '\\0' x; echo flood-done`);
  await frameType('.tool-host .xterm-screen', flood, '.tool-host .xterm');
  await frameKey('Enter');
  // Chrome runs the sandboxed frame in a process of its own, which is what lets the page go on
  // reading the tunnel, and this check go on asking the page, while the frame's thread is held.
  // The loop is a task of the frame's own, not an evaluate left open: a CDP call is given up after
  // a while (callMs, at launch), and the hold read as over while the frame was still spinning. It runs
  // past HOLD_MAX so that it is still running when it is released, either way: Runtime.terminateExecution
  // with nothing running would end the frame's NEXT script instead. It says it has begun with an
  // ack for a stream that does not exist, which the page drops.
  const heldFrame = frames[frames.length - 1];
  let frameGone = false;
  if (heldFrame) {
    heldFrame.gone.then(() => { frameGone = true; });
    await frameEval((ms) => { setTimeout(() => {
      window.__held = 'released';                                // what it still says if the loop is ended from outside
      window.gfBridge.post({ t: 'ack', id: 'held', n: 0 });
      const t = Date.now(); while (Date.now() - t < ms) { /* the frame is busy: it reads nothing */ }
      window.__held = 'ran out';
    }, 0); return true; }, HOLD_MAX + 60000);
  }
  const isHeld = !!heldFrame && await until(() => b.evaluate(() => window.__gf.port.some((x) => x.startsWith('up ') && x.includes('"id":"held"'))), 15000, 50, 'the frame to say its thread is held');
  const fromPort = await b.evaluate(() => window.__gf.port.length);
  // What has crossed the port since the frame was held, and the close if there was one.
  const sinceHeld = () => b.evaluate((i) => {
    let n = 0, code = 0;
    for (const x of window.__gf.port.slice(i)) {
      if (x.startsWith('down {"t":"wsmsg"')) { try { n += String(JSON.parse(x.slice(5)).data || '').length; } catch {} }
      else if (x.startsWith('down {"t":"wsclose"')) { try { code = JSON.parse(x.slice(5)).code; } catch {} }
    }
    return { n, code };
  }, fromPort);
  const heldAt = Date.now();
  if (isHeld) fs.writeFileSync(path.join(D, FLEET.project, 'work', '.flood'), '');
  let slow = null, crossed = 0, movedAt = heldAt, gaveUp = isHeld ? '' : 'the frame was never held, so the flood was not started';
  while (!slow && !gaveUp) {
    // The port first and the sheet after it: the page raises the sheet before it closes the stream
    // (loader.js deliver), so a close with no sheet is its answer, not one read too early.
    const at = await sinceHeld(), p = await page();
    if (at.n > crossed) { crossed = at.n; movedAt = Date.now(); }
    if (p.fail === 'slow') slow = p;
    else if (frameGone) gaveUp = 'and the frame went away';
    else if (at.code) gaveUp = `and the stream was closed with ${at.code}`;
    else if (crossed >= FLOOD) gaveUp = 'which is all of it, and the page closed nothing';
    else if (Date.now() - movedAt > STALL_MS) gaveUp = `then none for ${STALL_MS / 1000} s: the flood is stuck, short of the limit`;
    else if (Date.now() - heldAt > HOLD_MAX) gaveUp = `and it was still crossing after ${HOLD_MAX / 60000} minutes`;
    else await sleep(100);
  }
  const heldFor = ((Date.now() - heldAt) / 1000).toFixed(1);
  if (slow) crossed = (await sinceHeld()).n;
  if (heldFrame && !frameGone) await heldFrame.s.call('Runtime.terminateExecution').catch(() => {});
  const holdEnd = !heldFrame ? 'there was no frame target to hold' : frameGone ? 'the frame went away' : await frameEval(() => window.__held || 'never began');
  is('a stream the frame stopped reading is closed at 1 MB, and the phone says so in §11\'s words',
     'acme-api sent more than this screen could keep up with. That screen was closed so it would not fill this phone. Open it again.',
     slow?.sheet || `${(await page()).sheet || 'no sheet'} (${crossed} bytes of the flood crossed the port in ${heldFor} s of holding the frame, ${gaveUp}; the hold: ${holdEnd})`);
  // Nothing was read since the hold, so what crossed is what was waiting: the last record that fits.
  is('...at the megabyte and not before it: what had crossed is within 64 KB under it', 'yes',
     crossed <= MB && crossed > MB - 65536 ? 'yes' : `${crossed} bytes`);
  is('...the frame\'s socket was closed with it, with the slow reader\'s code', true,
     await b.evaluate(() => window.__gf.port.some((x) => x.startsWith('down ') && x.includes('"t":"wsclose"') && x.includes('"code":4009'))));
  is('...and the frame was let go once it had been, rather than held for the rest of the bound', 'released', holdEnd);
  await shot('08g-slow');
  await closeSheet();
  await frameEval(() => { location.hash = '#/'; });
  await sleep(800);

  // ── the ninth stream is refused at the port ───────────────────────────────────────────
  const ninth = await frameEval(() => new Promise((res) => {
    const off = window.gfBridge.on((m) => { if (m.t === 'wsclose' && m.id === 'p9') { off(); res({ code: m.code, reason: m.reason }); } });
    for (let i = 1; i <= 9; i++) window.gfBridge.post({ t: 'ws', id: `p${i}`, path: '/api/term/ws?ticket=relay-probe' });
    setTimeout(() => res({ code: 'no answer' }), 5000);
  }));
  const ps9 = await until(async () => { const p = await page(); return p.fail === 'streams' ? p : null; }, 5000);
  is('a ninth stream to one machine is closed at the port, in §11\'s words',
     '4008 Too many screens to acme-api are open. This phone keeps at most eight open to one computer. Close one, then try again.', `${ninth.code} ${ninth.reason || ''}`.trim());
  is('...and the phone says so too', 'Too many screens to acme-api are open. This phone keeps at most eight open to one computer. Close one, then try again.', ps9?.sheet || 'no sheet');
  await shot('08h-streams');
  await closeSheet();

  // ── a destructive verb's passkey: the page's sheet, and a handle the frame can spend once ─
  await b.evaluate(() => { window.__gf.denyGet = 1; });         // the frame's tap does not count by the time it reaches the page
  const asking = frameEval(() => new Promise((res) => {
    const off = window.gfBridge.on((m) => { if (m.t === 'answer' && m.id === 'a1') { off(); res(m); } });
    window.gfBridge.post({ t: 'assert', id: 'a1', purpose: 'fleet_rename api-fix' });
    setTimeout(() => res({ ok: 'no answer' }), 20000);
  }));
  const confirmSheet = await until(async () => (await page()).buttons.includes(L('Continue with Face ID')), 10000);
  is('a destructive verb asked from the frame: when its tap does not count, the page asks on a sheet of its own', true, !!confirmSheet);
  await shot('08i-confirm');
  await click(L('Continue with Face ID'));
  const handed = await asking;
  is('...and the frame gets a handle, never the assertion', 'ok handle', `${handed.ok === true ? 'ok' : JSON.stringify(handed)} ${typeof handed.handle === 'string' && !('signature' in handed) && !('client_data' in handed) ? 'handle' : 'more'}`);
  // The verb itself is refused further in (renaming a session to its own name), so the gate is
  // read off the answer: a passkey refusal says `needs: passkey`; anything else got past it.
  const rename = (h) => frameEval((h) => new Promise((res) => {
    const id = `v${Math.random().toString(36).slice(2, 8)}`;
    const off = window.gfBridge.on((m) => {
      if (m.id !== id || m.t !== 'res') return;
      off();
      let j = {};
      try { j = JSON.parse(new TextDecoder().decode(m.body)); } catch {}
      res({ said: m.error ? `refused at the port (${m.error})` : j.needs === 'passkey' ? 'asked for a passkey' : 'past the passkey', text: String(j.text || m.error || '') });
    });
    window.gfBridge.post({ t: 'req', id, method: 'POST', path: '/api/verb', headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(JSON.stringify({ tool: 'fleet_rename', args: { project: 'acme-api', session: 'api-fix', new_name: 'api-fix' } })).buffer, ...(h ? { assert: h } : {}) });
    setTimeout(() => res({ said: 'no answer', text: '' }), 20000);
  }), h);
  const r1 = await rename(handed.handle);
  const r2 = await rename(handed.handle);
  is('...which the machine takes as that verb\'s passkey, once', 'past the passkey, then asked for a passkey',
     `${r1.said}${r1.said === 'past the passkey' ? '' : ` (${r1.text})`}, then ${r2.said}`);

  // ── the frame locks; the page unlocks it ──────────────────────────────────────────────
  await frameSays({ t: 'lock', id: 'l1' });
  const locked = await until(() => frameTrue(() => [...document.querySelectorAll('button')].some((x) => /^(Unlock with|Desbloquear con) /.test(x.textContent.trim()))), 15000);
  is('a session the machine no longer holds: the client shows its own lock, in the frame', true, !!locked || await frameText());
  // The card names the machine this frame belongs to, not the address the machine is served at
  // here, and has nothing to ask "which server?" of: no link, no field. (Outside a frame the same
  // card keeps both: test/helpers/phone-check.mjs clicks its "Which server?".)
  const card = await frameEval(() => ({
    origin: document.querySelector('.auth-card .gate-origin')?.textContent || '',
    links: [...document.querySelectorAll('.auth-card .link-btn')].map((x) => x.textContent.trim()),
    fields: document.querySelectorAll('.auth-card input, .auth-card select').length,
    which: /which server|qué servidor/i.test(document.querySelector('.auth-card')?.textContent || ''),
  }));
  await shot('08i-lock-card');
  is('the lock card in the frame names the machine, not an address', 'acme-api', card && card.origin);
  is('...and has no server to choose: no "Which server?", no link, no field', '{"links":[],"fields":0,"which":false}',
     JSON.stringify({ links: card && card.links, fields: card && card.fields, which: card && card.which }));
  await sleep(1200);                                             // past any automatic try
  await b.evaluate(() => { window.__gf.denyGet = 1; });
  await frameEval(() => [...document.querySelectorAll('button')].find((x) => /^(Unlock with|Desbloquear con) /.test(x.textContent.trim()))?.click());
  const unlockSheet = await until(async () => (await page()).buttons.includes(L('Unlock with Face ID')), 10000);
  is('...its unlock is the page\'s passkey: a sheet of the page\'s own when the tap does not carry', true, !!unlockSheet);
  await shot('08j-unlock');
  await click(L('Unlock with Face ID'));
  const back = await until(() => frameTrue(() => ![...document.querySelectorAll('button')].some((x) => /^(Unlock with|Desbloquear con) /.test(x.textContent.trim()))), 15000);
  is('...and the frame is unlocked again', true, !!back || await frameText());

  // ── Settings: what a tunnel may not ask for is not asked, and the sign-in stays ───────────
  // The machine refuses a tunnel what makes another lasting identity (relayRefused: the QR that
  // connects a phone, the connected apps). Settings used to ask for both on every opening. The
  // refusal was a 403, which web/api.js reads as a sign-in the machine no longer honours, so opening
  // Settings locked the app and cost a Face ID each time.
  //   What the frame asked and whether it locked are read off the port, from the tap on; what the
  // page drew is sampled at every frame from the first one Settings is on, so a line that comes in
  // late, or a page that grows under a finger, is seen and not only the settled screen.
  const W_ = ES ? es : en;
  const portMark = () => b.evaluate(() => window.__gf.port.length);
  const upSince = (n) => b.evaluate((k) => window.__gf.port.slice(k).filter((x) => x.startsWith('up {')).map((x) => JSON.parse(x.slice(3)))
    .map((m) => (m.t === 'req' ? `${m.method} ${m.path.split('?')[0]}` : m.t)), n);
  const faces = () => b.evaluate(() => window.__gf.seen.length / 4);
  const lockUp = () => frameTrue(() => !!document.querySelector('.auth-card'));
  const openSettings = () => frameEval((names) => new Promise((res) => {
    const seen = [], t0 = performance.now();
    const panel = (name) => [...document.querySelectorAll('.settings-body > section.panel')].find((p) => p.querySelector('h2')?.textContent.trim() === name);
    // Under a panel that is still being read the rest is laid out and not shown (ui.css data-reading), and innerText
    // of what is not shown is empty: its words are read off the elements then. That it is shown in the end is asked below.
    const words = (p) => (getComputedStyle(p).visibility === 'hidden' ? [...p.children].map((c) => c.textContent).join(' ') : p.innerText).replace(/\s+/g, ' ').trim();
    const look = () => {
      const now = names.map((n) => { const p = panel(n); return p ? `${words(p)} (${Math.round(p.getBoundingClientRect().height)} px)` : 'none'; }).join(' | ');
      if (document.querySelector('.settings-body') && seen[seen.length - 1] !== now) seen.push(now);
      if (performance.now() - t0 < 6000) requestAnimationFrame(look); else res(seen);
    };
    const link = document.querySelector('a[href="#/settings"]');
    if (link) link.click(); else location.hash = '#/settings';
    requestAnimationFrame(look);
  }), [W_['connect.title'], W_['pair.section']]);
  // Unlocked, and past it: the client goes to its first page as the unlock lands, which would take a
  // Settings opened a moment before it off the screen again.
  await until(fleetIn, 15000, 50, 'the fleet, after the unlock');
  const set0 = { port: await portMark(), faces: await faces() };
  const drawn = await openSettings();
  const upS = await upSince(set0.port);
  const onSettings = await frameTrue(() => !!document.querySelector('.settings-body'));
  is('Settings opened over the relay stays signed in: it is on the screen, nothing locked, and Face ID is given 0 times', 'Settings, locked 0, Face ID 0',
     `${onSettings ? 'Settings' : 'not Settings'}, locked ${upS.filter((x) => x === 'lock').length}, Face ID ${(await faces()) - set0.faces}`);
  // By the answers and not by a list of paths, so the next route a tunnel is refused counts too.
  const refusedS = await b.evaluate((k) => {
    const up = {}, no = [];
    for (const x of window.__gf.port.slice(k)) {
      const m = x.startsWith('up {') || x.startsWith('down {') ? JSON.parse(x.slice(x.indexOf('{'))) : {};
      if (m.t === 'req') up[m.id] = `${m.method} ${m.path.split('?')[0]}`;
      else if (m.t === 'res' && up[m.id] && [400, 401, 403].includes(m.status)) no.push(`${up[m.id]} ${m.status}`);
    }
    return [...new Set(no)].join(', ');
  }, set0.port);
  is('...it asked the machine for things, and for nothing a tunnel is refused', 'asked, none refused',
     `${upS.some((x) => x.startsWith('GET /api/')) ? 'asked' : 'asked nothing'}, ${refusedS || 'none refused'}`);
  const says = Array.isArray(drawn) ? drawn.map((x) => x.replace(/ \(\d+ px\)/g, '')) : [JSON.stringify(drawn)];
  is('...Connected apps and Phones each say, in one line, that it is done on the computer: no button, no error, nothing waiting',
     `${W_['connect.title']} ${W_['connect.onComputer']} | ${W_['pair.section']} ${W_['pair.onComputer']}, 0 controls, 2 shown`,
     `${says[says.length - 1]}, ${await frameEval((names) => [...document.querySelectorAll('.settings-body > section.panel')].filter((p) => names.includes(p.querySelector('h2')?.textContent.trim()))
       .reduce((n, p) => n + p.querySelectorAll('button, a, input, .err, [aria-busy=true], [class*=skel]').length, 0), [W_['connect.title'], W_['pair.section']])} controls, ${await frameEval((names) => [...document.querySelectorAll('.settings-body > section.panel')]
       .filter((p) => names.includes(p.querySelector('h2')?.textContent.trim()) && getComputedStyle(p).visibility === 'visible').length, [W_['connect.title'], W_['pair.section']])} shown`);
  is('...from the first frame Settings is on, at the height they keep', 1, Array.isArray(drawn) && drawn.length === 1 ? 1 : drawn);
  if (!onSettings) await tell('Settings did not stay on the screen');
  await shot('08k-settings');
  if (SHOTS) {                                                   // each of the two, where it is read
    for (const [n, name] of [['connect', W_['connect.title']], ['phones', W_['pair.section']]]) {
      await frameEval((x) => { [...document.querySelectorAll('.settings-body > section.panel')].find((p) => p.querySelector('h2')?.textContent.trim() === x)?.scrollIntoView({ block: 'center' }); return true; }, name);
      await shot(`08k-settings-${n}`);
    }
    // The app has one theme, dark, whatever the phone is set to: the same section on a light phone.
    const scheme = async (value) => {
      for (const s of [b, ...frames.map((f) => f.s)]) await s.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    };
    await scheme('light');
    process.stderr.write(`the frame on a light phone: ${await frameEval(() => `${matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'} asked, ${getComputedStyle(document.body).backgroundColor}`)}\n`);
    await shot('08k-settings-phones-light-phone');
    await scheme('');
  }
  // The other direction, from the same page: a sign-in the machine no longer holds answers a read
  // with a 401, and that locks here as it does everywhere, tunnel or not.
  const dead0 = { faces: await faces(), locks: (await upSince(0)).filter((x) => x === 'lock').length };
  await frameSays({ t: 'lock', id: 'lS' });
  const lockedS = await until(lockUp, 25000, 50, 'the lock, over Settings');
  const locksS = (await upSince(0)).filter((x) => x === 'lock').length - dead0.locks - 1;   // less the one posted above
  is('a sign-in the machine no longer holds still locks the app from Settings, by the app\'s own doing', 'the lock card, locked by the app 1, Face ID 0',
     `${lockedS ? 'the lock card' : 'no lock card'}, locked by the app ${locksS}, Face ID ${(await faces()) - dead0.faces}`);
  await sleep(1200);                                             // past any automatic try
  await frameEval(() => [...document.querySelectorAll('.auth-card button')].find((x) => /(Face|Touch) ID/.test(x.textContent))?.click());
  const inS = await until(fleetIn, 15000, 50, 'the fleet, after the unlock over Settings');
  is('...and one Face ID opens it again', 'in, Face ID 1', `${inS ? 'in' : 'not in'}, Face ID ${(await faces()) - dead0.faces}`);
  await debugStop('settings');

  // ── ONE FRAME, ONE MACHINE ────────────────────────────────────────────────────────────
  // Each probe is a path no client asks for, so the machine's own request log says which
  // reached it: a refused one reaches no tunnel, and the one for this machine reaches only it.
  const probe = (msg) => frameEval((m) => new Promise((res) => {
    const off = window.gfBridge.on((x) => { if (x.id === m.id && (x.t === 'res' || x.t === 'refused')) { off(); res({ status: x.status ?? null, refused: x.refused || x.reason || null }); } });
    window.gfBridge.post(m);
    setTimeout(() => res({ status: 'no answer' }), 8000);
  }), msg);
  const other = await probe({ t: 'req', id: 'x1', method: 'GET', path: '/api/probe-other-machine', machine: tool.id });
  const viaUrl = await probe({ t: 'req', id: 'x2', method: 'GET', url: 'http://127.0.0.1:9/api/probe-by-url', path: '/api/probe-by-url' });
  const viaHost = await probe({ t: 'req', id: 'x3', method: 'GET', path: '//relay.example/api/probe-by-host' });
  const own = await probe({ t: 'req', id: 'x4', method: 'GET', path: '/api/probe-own-machine', machine: acme.id });
  await sleep(800);
  const reached = (m) => ['probe-other-machine', 'probe-by-url', 'probe-by-host', 'probe-own-machine'].filter((x) => m.log().includes(`/api/${x} `));
  is('a request from the frame naming another machine is refused', 'other_machine', other.refused);
  is('...and so is one carrying a URL, and one naming a host', 'not_a_path not_a_path', `${viaUrl.refused} ${viaHost.refused}`);
  is('...and none of them reached a machine; the same request for its own machine reached only it',
     '{"acme-api":["probe-own-machine"],"toolbox":[],"acme-web":[]}', JSON.stringify({ 'acme-api': reached(acme), toolbox: reached(tool), 'acme-web': reached(web) }));
  is('...answered by that machine', 404, own.status);
  // What Settings no longer asks for is still not there to be had: the frame asking by itself is
  // refused by the machine, and as a 400, which no reader takes for a dead sign-in.
  const shut = [];
  for (const [i, x] of ['/api/relay/pair', '/api/connect/apps', '/api/phone-pair'].entries())
    shut.push((await probe({ t: 'req', id: `xr${i}`, method: 'GET', path: x, machine: acme.id })).status);
  is('the QR for a phone, the connected apps and the pairing window are still refused in a tunnel, and not as a dead sign-in',
     '400 400 400', shut.join(' '));
  is('...and the sign-in that asked is still good', 200, (await probe({ t: 'req', id: 'xr9', method: 'GET', path: '/api/pairs', machine: acme.id })).status);
  await debugStop('refused');
  // A stream is held to the same rule as a request: it is refused at the port, with the port's own
  // reason, rather than opened and closed by whatever answered it.
  const streamProbe = (msg) => frameEval((m) => new Promise((res) => {
    const off = window.gfBridge.on((x) => { if (x.id === m.id && (x.t === 'wsclose' || x.t === 'wsopen' || x.t === 'refused')) { off(); res(`${x.t} ${x.code ?? ''} ${/not an address/.test(x.reason || '') ? 'by the port' : 'by something else'}`); } });
    window.gfBridge.post(m);
    setTimeout(() => res('no answer'), 8000);
  }), msg);
  is('...and a stream carrying a URL, or naming a host, is refused at the port as well',
     'wsclose 1008 by the port | wsclose 1008 by the port',
     `${await streamProbe({ t: 'ws', id: 'xs1', url: 'ws://127.0.0.1:9/api/term', path: '/api/term' })} | ${await streamProbe({ t: 'ws', id: 'xs2', path: '//relay.example/api/term' })}`);

  // ── nothing secret crosses the port ───────────────────────────────────────────────────
  const held = await b.evaluate(async (id) => {
    const db = await new Promise((res) => { const r = indexedDB.open('ghostfleet-relay'); r.onsuccess = () => res(r.result); });
    const m = await new Promise((res) => { const q = db.transaction('machines').objectStore('machines').get(id); q.onsuccess = () => res(q.result); });
    db.close();
    return { token: m.token || '', cred: m.cred || '' };
  }, acme.id);
  const found = await b.evaluate((secrets) => {
    const all = window.__gf.port.join('\n');
    return { n: window.__gf.port.length, hits: secrets.filter(([, v]) => v && v.length >= 8 && all.includes(v)).map(([k]) => k),
             words: ['[CryptoKey]', 'Bearer ', '"authorization"', '"x-fleet-assertion"', 'client_data', 'authenticator_data', '"challenge"'].filter((w) => all.toLowerCase().includes(w.toLowerCase())) };
  }, [...[...tokens, held.token].map((t, i) => [`a session token the page held (#${i})`, t]), ['the credential id', held.cred], ...(await b.evaluate(() => window.__gf.seen)).map((v, i) => [`what the authenticator saw or made (#${i})`, v])]);
  is('nothing that crossed the port holds the session token, the credential, a challenge or a signature',
     'none', found.n > 50 ? ([...found.hits, ...found.words].join(', ') || 'none') : `only ${found.n} messages recorded`);
  is('...and the frame\'s own storage holds none of them either', 'none',
     await frameEval((s) => { const all = Object.keys(Object.assign({}, ...Array.from({ length: localStorage.length }, (_, i) => ({ [localStorage.key(i)]: 1 })))).map((k) => k + '=' + localStorage.getItem(k)).join('\n');
       return s.filter((v) => v && v.length >= 8 && all.includes(v)).length ? 'some' : 'none'; }, [...tokens, held.token, held.cred]));

  // ── settings are this machine's ───────────────────────────────────────────────────────
  await frameEval(() => { localStorage.setItem('gfw.relayProbe', 'kept for acme-api'); try { localStorage.setItem('gf.cred', 'not-a-credential'); } catch {} return true; });
  const keptNow = () => b.evaluate(async (id) => {
    const db = await new Promise((res) => { const r = indexedDB.open('ghostfleet-relay'); r.onsuccess = () => res(r.result); });
    const v = await new Promise((res) => { const q = db.transaction('settings').objectStore('settings').get(id); q.onsuccess = () => res(q.result); });
    db.close();
    return v?.kv || {};
  }, acme.id);
  // Kept once the page's write lands (loader.js save: both names cross the port together, and one
  // write 150 ms after the last carries whatever was kept of the two). It was a 600 ms sleep.
  const kept = (await until(async () => { const kv = await keptNow(); return kv['gfw.relayProbe'] ? kv : null; }, 5000)) || await keptNow();
  is('the frame\'s settings are kept by the page, for that machine', 'kept for acme-api', kept['gfw.relayProbe'] || 'not kept');
  is('...and a name that could hold a secret is not kept at all', '', Object.keys(kept).filter((k) => /(^|[.:_-])(session|token|cred|credential|secret|passkey|key|push)([.:_-]|$)/i.test(k)).join(', '));
  // A hostile document need not go through frame.js's Storage: it can post on the port itself. So
  // the page's own refusals are asked directly, past the frame's cap and its shim.
  const rawStore = (msg) => frameEval((x) => new Promise((res) => {
    const off = window.gfBridge.on((r) => { if (r.id === x.id) { off(); res(r.t === 'refused' ? r.reason : r.t); } });
    window.gfBridge.post(x);
    setTimeout(() => { off(); res('kept'); }, 1500);
  }), msg);
  is('...and a name that could hold one, posted straight to the port, is refused there', 'secret_name',
     await rawStore({ t: 'store', id: 'raw-secret', op: 'set', k: 'session', v: 'not-a-session' }));
  is('...as is a machine\'s settings past 1 MB', 'full',
     await rawStore({ t: 'store', id: 'raw-full', op: 'set', k: 'gfw.big', v: 'x'.repeat(1100 * 1024) }));
  await backToList();
  await openRow(web.id);
  await until(async () => (await page()).frame, 15000);
  await until(() => frameTrue(() => !!window.gfBridge && document.readyState === 'complete'), 15000);
  is('another machine\'s frame does not see them', 'acme-web: null',
     `${await frameEval(() => window.gfBridge.boot.machine.name).then((x) => (typeof x === 'string' ? x : JSON.stringify(x)))}: ${JSON.stringify(await frameEval(() => localStorage.getItem('gfw.relayProbe')))}`);
  await backToList();
  await openRow(acme.id);
  await until(async () => (await page()).frame, 15000);
  await until(() => frameTrue(() => !!window.gfBridge && document.readyState === 'complete'), 15000);
  is('...while acme-api\'s frame finds its own again', 'kept for acme-api', await frameEval(() => localStorage.getItem('gfw.relayProbe')));
  await until(fleetIn, 15000);

  // ── the frame asks for another machine: refused, and nothing crosses ───────────────────
  const conn = tap.last();
  const refused = await frameEval((other) => new Promise((res) => {
    const off = window.gfBridge.on((m) => { if (m.t === 'refused' || (m.t === 'pong' && m.n === 4242)) { off(); res(m); } });
    window.gfBridge.post({ t: 'ping', n: 4242, machine: other });
    setTimeout(() => res({ t: 'no answer' }), 3000);
  }), tool.id);
  is('a message of any kind naming another machine is refused', 'refused other_machine', refused.none ? JSON.stringify(refused) : `${refused.t} ${refused.reason || ''}`.trim());
  const ownPing = await frameEval((me) => new Promise((res) => {
    const off = window.gfBridge.on((m) => { if (m.n === 4243) { off(); res(m.t); } });
    window.gfBridge.post({ t: 'ping', n: 4243, machine: me });
    setTimeout(() => res('no answer'), 5000);
  }), acme.id);
  is('...while the same message naming its own machine crosses and comes back', 'pong', ownPing);
  await shot('08-machine');
  await debugStop('bridge');

  // ── a flipped byte closes the session ──────────────────────────────────────────────────
  tap.bin = (dir, idx, bytes, c) => { if (dir !== 'down' || c !== conn) return bytes; const x = Uint8Array.from(bytes); x[x.length >> 1] ^= 0x01; tap.bin = null; return x; };
  await frameEval(() => { window.gfBridge.post({ t: 'ping', n: 5000 }); return true; });
  await until(async () => (await page()).fail, 8000);
  const pt = await page();
  await until(() => conn.closed, 5000);                          // the tap hears the phone's close; it was a 600 ms sleep
  is('one flipped byte in a record closes the session', 'tampered', pt.fail);
  is('...the phone closed it', 'phone', conn.closed?.by || 'still open');
  is('...and the frame went with it', false, pt.frame);
  await shot('09-tampered');
  tap.bin = null;
  await closeSheet();

  // ── a card left waiting keeps its connection; a connection that ends shows nothing ───────
  // The unlock card says nothing to the computer until it is tapped, and the machine closes a
  // session that is silent for 45 s: the tap then ran Face ID and raised "closed the connection".
  // No row waits a length of time: they count the timer's beats, and what crossed the tap.
  const moreBeats = async (n) => { const f = (await beats()).fired; return until(async () => (await beats()).fired >= f + n, 15000, 50, `${n} more beats of the ping's timer`); };
  const asks = () => b.evaluate(() => window.__gf.seen.length / 4);
  const unlockCard = async () => {
    await idb('drop-tokens');
    await go(`${SITE}/`);
    await until(async () => (await page()).machines.length === 3);
    await b.evaluate(() => { window.__gf.beatMs = 150; window.__gf.denyGet = 1; });
    await openRow(acme.id);
    await until(async () => (await page()).buttons.includes(L('Unlock with Face ID')), 10000);
    return tap.last();
  };
  const quiet = await unlockCard();
  const up0 = tap.count(quiet, 'up'), down0 = tap.count(quiet, 'down');
  await until(() => tap.count(quiet, 'up') >= up0 + 3 && tap.count(quiet, 'down') >= down0 + 3, 15000, 50, 'three pings and three answers');
  is('the unlock card, left waiting, pings the computer and is answered, again and again', true,
     (tap.count(quiet, 'up') >= up0 + 3 && tap.count(quiet, 'down') >= down0 + 3) || `${tap.count(quiet, 'up') - up0} sent, ${tap.count(quiet, 'down') - down0} answered`);
  is('...on one timer', 1, (await beats()).timers);
  const waiting = await page();
  is('...and no ping unlocked it: the card still asks for Face ID', 'asks, no frame', `${waiting.buttons.includes(L('Unlock with Face ID')) ? 'asks' : 'does not ask'}, ${waiting.frame ? 'frame' : 'no frame'}`);
  await b.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); });
  await moreBeats(2);                                            // a ping being sealed as the page hid goes out first
  const hid0 = tap.count(quiet, 'up');
  await moreBeats(4);
  is('...with the page behind another, four beats send nothing', 0, tap.count(quiet, 'up') - hid0);
  await b.evaluate(() => { delete document.visibilityState; });
  is('...and in front again it goes on', true, !!(await until(() => tap.count(quiet, 'up') > hid0, 10000, 50, 'a ping once the page is in front')));

  cutConn(quiet);
  await until(async () => (await beats()).timers === 0, 10000, 50, 'the timer to go with its session');
  is('a session that ends takes its timer with it', 0, (await beats()).timers);
  await shot('09b-card-cut');
  const asked0 = await asks();
  is('...the card stays, with nothing raised over it', 'asks, nothing raised', `${(await page()).buttons.includes(L('Unlock with Face ID')) ? 'asks' : 'does not ask'}, ${await raised()}`);
  if (SHOTS) tap.hold = 700;                                     // long enough to see the card as it connects
  const tapped = await b.evaluate((l) => {
    // Its box and its words: the words have a height kept for them, so the box alone would miss a
    // line rewritten under the person's eyes.
    const at = () => {
      const c = document.querySelector('.auth-card'), r = c.getBoundingClientRect();
      return `${[r.top, r.height].map(Math.round).join(' ')} "${c.querySelector('.relay-status').textContent}"`;
    };
    const was = at();
    [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === l)?.click();
    const now = document.querySelectorAll('.auth-card .relay-slot button');
    return `${at() === was ? 'the card is as it was' : `the card went from ${was} to ${at()}`}, ${now.length === 1 && now[0].disabled ? 'its button is busy' : 'no busy button'}`;
  }, L('Unlock with Face ID'));
  await shotNow('09c-card-tapped');
  tap.hold = 0;
  is('...its next tap changes the button and nothing else', 'the card is as it was, its button is busy', tapped);
  await until(async () => (await page()).frame || (await page()).fail, 15000);
  is('...and connects again, asks for Face ID once, and opens the machine', 'frame, new connection, asked 1, nothing raised',
     `${(await page()).frame ? 'frame' : 'no frame'}, ${tap.last() !== quiet ? 'new connection' : 'same connection'}, asked ${(await asks()) - asked0}, ${await raised()}`);
  // The other thing a card outlives: its challenge, which the machine takes for two minutes.
  const old = await unlockCard();
  await b.evaluate(() => { const now = Date.now; Date.now = () => now() + 110000; });
  await click(L('Unlock with Face ID'));
  await until(async () => (await page()).frame || (await page()).fail, 15000);
  is('a card up for longer than its challenge is good for: the tap gets a new one first', 'frame, new connection, nothing raised',
     `${(await page()).frame ? 'frame' : 'no frame'}, ${tap.last() !== old ? 'new connection' : 'same connection'}, ${await raised()}`);

  // The computer's page is up, and the computer stops answering without closing anything.
  await until(fleetIn, 15000);
  const mute = tap.last();
  tap.bin = (dir, idx, bytes, c) => (dir === 'down' && c === mute ? null : bytes);
  await until(() => mute.closed && tap.last() !== mute && tap.count(tap.last(), 'down') > 1, 15000, 50, 'the phone to give up on the silent connection and make another');
  tap.bin = null;
  is('a computer that stops answering: the phone ends that session and makes another, the page still up', 'closed by phone, frame, new connection, nothing raised',
     `closed by ${mute.closed?.by || 'nobody'}, ${(await page()).frame ? 'frame' : 'no frame'}, ${tap.last() !== mute ? 'new connection' : 'same connection'}, ${await raised()}`);
  is('...on one timer still', 1, (await beats()).timers);
  // A computer going to sleep is let go by the relay in the middle of a try, which closes as a
  // machine without the pinned key does. Once is asked again; twice is believed.
  const cutTries = async (n) => {
    const from = tap.last(), n0 = tap.conns.length;
    let cuts = 0;
    tap.bin = (dir, idx, bytes, c) => { if (dir !== 'up' || idx !== 0 || c === from || cuts >= n) return bytes; cuts++; cutConn(c); return null; };
    cutConn(from);
    await until(async () => (await page()).fail === 'wrong_key' || (tap.conns.length > n0 + n && tap.count(tap.last(), 'down') > 1), 15000, 50, 'the reconnect to settle');
    const p = await page();
    tap.bin = null;
    return `cut ${cuts}, ${tap.conns.length - n0} tries, ${p.frame ? 'frame' : 'no frame'}, ${await raised()}`;
  };
  is('a try to reconnect that is cut before any answer is made again, not called another computer', 'cut 1, 2 tries, frame, nothing raised', await cutTries(1));
  await until(fleetIn, 15000);
  is('...and cut twice, it is what it looks like: not the computer this phone paired with', 'cut 2, 2 tries, no frame, wrong_key', await cutTries(2));
  await closeSheet();
  await until(async () => (await page()).machines.length === 3, 5000);
  is('...and back on the list no timer is left', 0, (await beats()).timers);

  // ── a computer that does not answer is not another computer ──────────────────────────────
  // acme-web asleep: stopped where it stands, its link still up as far as the relay knows.
  const opened = async (m) => {
    const n = tap.conns.length;
    await b.evaluate(() => { window.__gf.fails.length = 0; });
    await openRow(m.id);
    await until(() => tap.conns.length > n && tap.count(tap.last(), 'up') > 0, 10000, 20, 'the first handshake message to go');
    return n;
  };
  const sent = (n) => tap.conns.slice(n).map((c) => c.frames.filter((x) => x.dir === 'up' && x.bin).map((x) => x.len).join('+') || 'nothing').join(', then ');
  const saidOf = async () => { await until(async () => (await page()).fail, 15000, 50, 'the page to say something'); return page(); };
  web.asleep();
  let from1 = await opened(web);
  await b.evaluate(() => window.__gf.giveUp());                  // nobody has spoken for 12 seconds
  let ps1 = await saidOf();
  is('a computer that has just gone to sleep is said not to be answering', 'offline: acme-web isn\'t answering. It may be asleep, off or offline.', `${ps1.fail}: ${ps1.sheet}`);
  is('...and was sent the first handshake message, once', '96', sent(from1));
  await shot('09g-asleep');
  await closeSheet();
  await until(async () => (await page()).machines.length === 3, 5000);
  // The relay finds out in the middle of the next try, and lets go of the phone as it does.
  from1 = await opened(web);
  relay.live.get(web.id)?.ws.terminate();
  ps1 = await saidOf();
  is('...and let go by the relay in the middle of a try, the same, with when it was last there', true,
     /^acme-web isn't answering\. As far as ghostfleet can tell, it was last connected (a moment|\d+ minutes?) ago\. It may be asleep, off or offline\.$/.test(ps1.sheet) || `${ps1.fail}: ${ps1.sheet}`);
  is('...never as another computer', 'offline, closed by relay 4002, 96, then nothing', `${await raised()}, closed by ${tap.conns[from1].closed?.by} ${tap.conns[from1].closed?.code}, ${sent(from1)}`);
  await shot('09h-let-go');
  await closeSheet();
  web.wake();
  await until(() => relay.live.has(web.id), 20000, 100, 'acme-web to be back on the relay');
  await openRow(web.id);
  is('...and awake again, it opens', 'frame, nothing raised', (await until(async () => (await page()).frame, 15000)) ? `frame, ${(await raised()).replace('offline', 'nothing raised')}` : `no frame, ${await raised()}`);
  await backToList();
  // The other direction, which nothing above may soften: an answer that is not the pinned key's.
  tap.bin = (dir, idx, bytes) => (dir === 'down' && idx === 0 ? crypto.randomBytes(bytes.length) : bytes);
  from1 = await opened(web);
  ps1 = await saidOf();
  tap.bin = null;
  is('an answer made without the pinned key is another computer, said at the first one and not asked about', 'wrong_key, no frame, 96', `${await raised()}, ${ps1.frame ? 'frame' : 'no frame'}, ${sent(from1)}`);
  await closeSheet();
  await until(async () => (await page()).machines.length === 3, 5000);
  await debugStop('ping');

  // ── a page nobody is looking at keeps nobody signed in ───────────────────────────────────
  // The machine ends a hidden page's session at 45 s, and the page used to make another there and
  // then: each one presented the stored sign-in, which the machine takes as use, so an app left
  // open behind another stayed signed in for as long as it sat there. REALLY hidden, by a tab
  // opened in front, page and frame both. The 45 seconds are the tap's: whatever session is up is
  // ended at both ends, again and again. The sign-in's end is counted from the first of those cuts:
  // the machine hears nothing after it, so no answer the phone missed can have moved it further.
  const CFG = path.join(D, 'acme-api', 'serve.json'), TTL = readJson(CFG).session_ttl;
  const ttl = (s) => { fs.writeFileSync(`${CFG}.next`, JSON.stringify({ ...readJson(CFG), session_ttl: s }, null, 2), { mode: 0o600 }); fs.renameSync(`${CFG}.next`, CFG); };
  const hide = async () => {
    const tab = await b.newTab();
    await until(async () => (await b.evaluate(() => document.visibilityState)) === 'hidden' && (!(await page()).frame || (await frameEval(() => document.hidden)) === true), 10000, 50, 'the page and its frame to be hidden');
    return async () => {
      await b.call('Target.closeTarget', { targetId: tab.targetId }).catch(() => {});
      await until(() => b.evaluate(() => document.visibilityState === 'visible'), 10000, 20, 'the page to be in front again');
    };
  };
  const signedIn = async (s) => {
    ttl(s);
    await idb('drop-tokens');
    await go(`${SITE}/`);
    await until(async () => (await page()).machines.length === 3);
    await openRow(acme.id);
    // Longer than a frame was measured to stand still (FRAME_MS): what comes after this is about a page
    // that is open, and says something else about one that is not yet.
    await until(fleetIn, 90000, 100, 'the machine, signed in to');
    await openChat();
  };
  const awayPastEnd = async () => {
    if (!tap.last().closed) cutConn(tap.last());
    let at = Date.now();                                         // cuts a second apart: any faster and it is the relay's own limit that answers
    const end = at + readJson(CFG).session_ttl * 1000 + 1500;
    return until(() => {
      const c = tap.last();
      if (!c.closed && tap.count(c, 'down') > 1 && Date.now() - at > 1000) { at = Date.now(); cutConn(c); }
      return Date.now() > end;
    }, 40000, 50, 'the sign-in to run out');
  };
  const left = async () => `${(await beats()).timers} timer, ${await b.evaluate(() => window.__gf.vis.size)} listener`;
  // A message whose answer never gets home: kept at the tap until its connection is cut.
  const sentUnanswered = async (text) => {
    const v0 = verbs();
    const lift_ = holdAnswer();
    const sent = await say(text);
    const ran = await until(() => verbs() > v0, 20000, 100, 'the machine to take the message');
    return { how: `${sent}, ${ran ? 'ran' : 'did not run'}`, cut: () => { cutConn(tap.last()); lift_(); } };
  };
  const settledAs = () => until(async () => { const f = (await page()).fail; return f && f !== 'checking' ? f : null; }, 25000, 50, 'the page to say what became of the change');

  // What the page answered the frame, by the id the frame asked with; and a read the frame makes.
  const told = (id) => until(() => b.evaluate((k) => { const x = window.__gf.port.find((y) => y.startsWith('down ') && y.includes(k)); return x ? JSON.parse(x.slice(5)) : null; }, `"id":"${id}"`), 10000, 50, `the answer to ${id}`);
  const readAs = async (id) => {
    await frameEval((i) => { window.gfBridge.post({ t: 'req', id: i, method: 'GET', path: '/api/projects' }); return true; }, id);
    return (await told(id))?.status;
  };

  // Past the sign-in's end, with a change out when the connection went.
  await signedIn(6);
  const ASK3 = 'tidy the acme-api fixtures once';
  const out3 = await sentUnanswered(ASK3);
  const away3 = { conns: tap.conns.length, asks: await asks() };
  let show = await hide();
  out3.cut();
  await awayPastEnd();
  is('a page hidden past the end of its sign-in makes no connection while it is hidden', 'sent, ran, 0 connections, nothing raised',
     `${out3.how}, ${tap.conns.length - away3.conns} connections, ${await raised()}`);
  // The lock is up before the new connection is (its records are held at the tap until the page has
  // been told of the unlock), and the person does not wait for it.
  const lockCard = () => frameTrue(() => !!document.querySelector('.auth-card'));
  const upMsgs = (k) => b.evaluate((x) => window.__gf.port.filter((y) => y.startsWith('up ') && y.includes(x)).length, k);
  const unlocks3 = await upMsgs('"t":"unlock"');
  let lift3 = holdBack();
  await show();
  const locked3 = await until(lockCard, 5000, 20, 'the lock');
  const before3 = `asked ${(await asks()) - away3.asks}, ${tap.conns.length > away3.conns && tap.count(tap.last(), 'down') > 1 ? 'connected' : 'not connected yet'}`;
  await frameEval((r) => { [...document.querySelectorAll('.auth-card button')].find((x) => new RegExp(r).test(x.textContent))?.click(); return true; }, 'Face ID|Touch ID');
  await until(async () => (await upMsgs('"t":"unlock"')) > unlocks3, 10000, 20, 'the unlock to reach the page');
  lift3();
  const how3 = await settledAs();
  is('...in front again, the change that was out is asked about, not sent again: it ran once', 'ran_once, 1 turn', `${how3}, ${turns(ASK3)} turn`);
  await closeSheet();
  await until(async () => (await asks()) > away3.asks && !(await lockCard()) && await frameTrue(() => !!document.querySelector('.composer textarea')), 20000, 50, 'Face ID, and the chat behind it');
  is('...and the page is locked: a tap as it connects asks for Face ID, once, on the one connection it makes', 'locked, asked 0, not connected yet; then asked 1, 1 connection, nothing raised',
     `${locked3 ? 'locked' : 'not locked'}, ${before3}; then asked ${(await asks()) - away3.asks}, ${tap.conns.length - away3.conns} connection, ${await raised()}`);

  // The same, and the phone lets go of the hidden page meanwhile: opened again, it starts from the list.
  await signedIn(6);
  show = await hide();
  await awayPastEnd();
  await go(`${SITE}/`);
  await show();
  await until(async () => (await page()).machines.length === 3);
  await openRow(acme.id);
  await until(async () => (await page()).frame || (await page()).fail, 15000);
  is('a page thrown away while it was hidden, and opened after its sign-in ran out: Face ID is asked for', 'frame, asked 1', `${(await page()).frame ? 'frame' : 'no frame'}, asked ${await asks()}`);

  // ── the lock is for who is locked ──────────────────────────────────────────────────────
  // The client's page is up and has asked its first question, and the answer is not in: the machine
  // let this phone in, and has not said so to the page. What the frame asks is held at the port.
  await signedIn(TTL);
  await backToList();
  const waitingFrame = async () => {
    await b.evaluate(() => { window.__gf.held = []; });
    await openRow(acme.id);
    await until(() => b.evaluate(() => window.__gf.held?.length > 0), 20000, 20, 'the client\'s first question');
    return frameEval(() => `${document.querySelector('.auth-card') ? 'a lock card' : 'no lock card'}, ${document.querySelectorAll('button').length} buttons, "${document.body.innerText.trim()}"${document.querySelector('[aria-busy=true]') ? ', busy' : ''}`);
  };
  // What the lock is showing. A button that cannot be pressed is said as it is, with the card's words.
  const lockSays = () => frameEval(() => {
    const card = document.querySelector('.auth-card'), all = document.body.innerText.trim();
    if (!card) return `no lock card, "${all.slice(0, 200)}"`;
    const b = card.querySelector('.stack button');
    const ready = b && !b.disabled && /^Unlock with (Face|Touch) ID$/.test(b.textContent.trim());
    return `the lock card, ${ready ? 'an unlock button' : !b ? 'no button' : `"${b.textContent.trim()}" ${b.disabled ? 'disabled' : 'enabled'}`}, ${
      all === document.querySelector('.auth')?.innerText.trim() ? 'nothing else' : `and "${all.slice(0, 200)}"`}${ready ? '' : `; the card reads "${card.innerText.replace(/\s+/g, ' ').trim()}"`}`;
  });
  const lockReady = () => until(async () => (await lockSays()).startsWith('the lock card, an unlock button'), 10000, 50, 'the lock and its button');
  // The machine drops the sign-in while its answer to the client's first question is out: that answer is a 401.
  const refusedFrame = async (set) => {
    await waitingFrame();
    await b.evaluate((k) => { window.__gf[k] = 1; }, set);
    const up = tap.count(tap.last(), 'up'), dn = tap.count(tap.last(), 'down');
    await frameSays({ t: 'lock', id: 'lockL' });
    await until(() => tap.count(tap.last(), 'up') > up && tap.count(tap.last(), 'down') > dn, 10000, 20, 'the machine to lock');
    await b.evaluate(() => window.__gf.letGo());
  };
  const asksL = await asks();
  is('signed in, and the machine has not answered yet: no lock, and nothing of the machine\'s', 'no lock card, 0 buttons, "", busy', await waitingFrame());
  await shot('09f-asking');
  await b.evaluate(() => window.__gf.letGo());
  const inL = await until(fleetIn, 15000);
  is('...and its answer opens it, with no Face ID', 'in, asked 0', `${inL ? 'in' : 'not in'}, asked ${await asks() - asksL}`);
  await backToList();
  await refusedFrame('denyGet');
  // Its own attempt is over first: the card can have its button up before that, and a refusal still
  // to come would be the next opening's.
  await until(() => b.evaluate(() => window.__gf.denyGet === 0), 20000, 20, 'Face ID by itself, refused for want of a tap');
  await lockReady();
  is('...and a sign-in the machine refuses is locked: the card with its button, and nothing else on the screen', 'the lock card, an unlock button, nothing else', await lockSays());
  // The same with Face ID up over it, for as long as the person leaves it there. The card has been
  // painted, and has done what it does once by itself after that (two frames, each with its tasks),
  // before the sheet is closed: what the button says next is the sheet's doing and nothing else's.
  await backToList();
  const openings = (auto) => b.evaluate((a) => window.__gf.port.filter((y) => y.startsWith('up ') && y.includes('"t":"unlock"') && y.includes(`"auto":${a}`)).length, auto);
  const alone0 = await openings(true), taps0 = await openings(false);
  await refusedFrame('holdGet');
  const asksB = await asks();                                    // the list asked for one to get here; the lock's own is held
  await until(() => b.evaluate(() => !!window.__gf.sheet), 20000, 20, 'Face ID, by itself');
  await until(() => frameTrue(() => !!document.querySelector('.auth-card')), 10000, 20, 'the lock card under Face ID');
  await frameEval(async () => { for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); return true; });
  is('Face ID comes up by itself over the lock, and the button says so', 'the lock card, "Unlocking…" disabled, nothing else', String(await lockSays()).split(';')[0]);
  await shot('09f-face-id-up');
  await b.evaluate(() => window.__gf.sheet());
  await lockReady();
  is('...closed without a face, the button is there to press', 'the lock card, an unlock button, nothing else', await lockSays());
  await shot('09f-face-id-closed');
  // Everything the opening is made of, before the tap and after it. Before: the machine itself refuses
  // a read, nobody has given a face, and Face ID came up by itself the once. So a machine that was
  // open already, or that opens for any reason but the tap, is a red row here.
  const opening = async (id) => `a read answers ${await readAs(id)}, Face ID given ${await asks() - asksB}, asked for by itself ${await openings(true) - alone0}, by a tap ${await openings(false) - taps0}`;
  is('...with the machine still locked behind it', 'a read answers 401, Face ID given 0, asked for by itself 1, by a tap 0', await opening('before-tap'));
  await frameEval(() => { document.querySelector('.auth-card .stack button')?.click(); return true; });
  const inB = await until(fleetIn, 15000, 100, 'the fleet, after the tap');
  is('...and a tap on it asks for Face ID and opens the machine', 'in, a read answers 200, Face ID given 1, asked for by itself 1, by a tap 1', `${inB ? 'in' : 'not in'}, ${await opening('after-tap')}`);

  // A frame taken away while it is asked something is an answer (frameCall), whoever says so first.
  const unanswered = frameEval(() => new Promise(() => {}));
  await backToList();
  is('a frame that goes away while this check asks it something is an answer, and the run goes on', 'the frame went away while it was asked', (await unanswered).none);

  // ── a page that is late says so ──────────────────────────────────────────────────────────
  // The document is handed over and the frame says nothing: a phone that stands still. There was only an empty
  // screen then, with no words, and nothing that would ever have ended it.
  const lateSays = () => b.evaluate(() => { const x = document.querySelector('.relay-late'); return x ? x.textContent : 'no such line'; });
  const LATE = (ES ? TABLES.es : TABLES.en).W.late('acme-api');
  const lateFrame = async () => {
    await signedIn(TTL);
    await backToList();
    await b.evaluate(() => { window.__gf.heldDoc = []; });
    await openRow(acme.id);
    await until(() => b.evaluate(() => window.__gf.heldDoc?.length > 0), 20000, 20, 'the page to hand its document over');
  };
  await lateFrame();
  const early = await lateSays();
  await b.evaluate(() => window.__gf.tooLate());
  is('a frame that says nothing: the page says that it takes longer than usual, once that is so, and takes nothing down',
     `, then ${LATE}, frame, nothing raised`, `${early}, then ${await lateSays()}, ${(await page()).frame ? 'frame' : 'no frame'}, ${await raised()}`);
  await shot('09f-late');
  // Where a finger lands on the words is the frame under them.
  is('...over the frame and in the way of nothing', 'the frame', await b.evaluate(() => {
    const r = document.querySelector('.relay-body').getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return e?.className === 'relay-frame' ? 'the frame' : e?.className || 'nothing'; }));
  await b.evaluate(() => window.__gf.handOver());
  const lateIn = await until(fleetIn, 20000, 50, 'the fleet, from a frame that was late');
  is('...the words go when it speaks, and it opens', 'in, ""', `${lateIn ? 'in' : 'not in'}, ${JSON.stringify(await lateSays())}`);
  // Its load is asked about, and the answer is as late: longer than the ten seconds that once took it down.
  await backToList();
  await b.evaluate(() => { window.__gf.heldAlive = []; });
  await openRow(acme.id);
  await until(() => b.evaluate(() => window.__gf.heldAlive?.length > 0), 20000, 20, 'the answer to the frame\'s load');
  await sleep(11000);
  await b.evaluate(() => window.__gf.tooLate());
  const slowLoad = `${(await page()).frame ? 'frame' : 'no frame'}, ${await raised()}, ${await lateSays()}`;
  await b.evaluate(() => window.__gf.answer());
  is('a load answered after 11 s is no navigation: the frame stays, the page says that it is late, and then shows it', `frame, nothing raised, ${LATE}; then visible, ""`,
     `${slowLoad}; then ${await b.evaluate(() => { const f = document.querySelector('iframe.relay-frame'); return f ? f.style.visibility || 'visible' : 'no frame'; })}, ${JSON.stringify(await lateSays())}`);
  // Left while it is late: the way back works, and the words do not come after it.
  await lateFrame();
  await click(L('‹ Computers'));
  await until(async () => (await page()).machines.length === 3, 5000, 50, 'the list, from a machine that is late');
  is('...and left while it is late: the list, nothing raised, and no clock left', '3 machines, nothing raised, 0 clocks', `${(await page()).machines.length} machines, ${await raised()}, ${await b.evaluate(() => window.__gf.tooLate())} clocks`);

  // Back before the sign-in runs out: nothing to see, and nothing lost.
  await signedIn(TTL);
  const ASK4 = 'count the acme-api routes once', DRAFT = 'and while you are there';
  const out4 = await sentUnanswered(ASK4);
  await frameType('.composer textarea', DRAFT);
  await until(() => frameTrue((t) => document.querySelector('.composer textarea')?.value === t, DRAFT), 3000);
  await frameEval(() => { window.__same = location.hash; return true; });
  const away4 = { conns: tap.conns.length, asks: await asks() };
  show = await hide();
  out4.cut();
  await until(async () => (await beats()).timers === 0, 10000, 50, 'the page to hear its session end');
  is('a session that ends while the page is hidden: nothing raised, nothing sent, one listener waiting', '0 connections, 0 timer, 1 listener, nothing raised',
     `${tap.conns.length - away4.conns} connections, ${await left()}, ${await raised()}`);
  await show();
  const how4 = await settledAs();
  const read4 = await readAs('back4');
  is('...in front again it connects once and is still signed in, with no Face ID', '1 connection, a read answers 200, asked 0, nothing raised',
     `${tap.conns.length - away4.conns} connection, a read answers ${read4}, asked ${(await asks()) - away4.asks}, ${await raised()}`);
  is('...the change that was out ran once', 'sent, ran, ran_once, 1 turn', `${out4.how}, ${how4}, ${turns(ASK4)} turn`);
  is('...the page is where it was, with what was typed in it', `same page, "${DRAFT}"`,
     await frameEval(() => `${window.__same && window.__same === location.hash ? 'same page' : 'another page'}, "${document.querySelector('.composer textarea')?.value}"`));
  is('...and one timer is left, with nothing waiting', '1 timer, 0 listener', await left());
  await closeSheet();
  const front0 = tap.conns.length;
  cutConn(tap.last());
  await until(async () => tap.conns.length > front0 && tap.count(tap.last(), 'down') > 1 && (await beats()).timers === 1, 10000, 20, 'the page in front to connect again');
  is('a session that ends with the page in front is made again there and then', '1 connection, 1 timer, 0 listener, asked 0, nothing raised',
     `${tap.conns.length - front0} connection, ${await left()}, asked ${(await asks()) - away4.asks}, ${await raised()}`);

  // The third try is out when the page is hidden, and fails there: not the last of three any more.
  const tries0 = tap.conns.length, drop = (c) => { try { c.down.close(1001, 'gone'); } catch {} try { c.up.close(1000); } catch {} };
  let third = null;
  tap.bin = (dir, idx, bytes, c) => {
    if (dir !== 'up' || idx !== 0) return bytes;
    if (tap.conns.length - tries0 < 3) drop(c); else third = c;
    return null;
  };
  drop(tap.last());
  await until(() => third, 15000, 20, 'the third try');
  show = await hide();
  drop(third);
  await until(async () => (await page()).fail || await b.evaluate(() => window.__gf.vis.size === 1), 10000, 50, 'the page to wait');
  tap.bin = null;
  const hid3 = `${tap.conns.length - tries0} tries, ${await left()}, ${await raised()}`;
  await show();
  await until(async () => (tap.conns.length > tries0 + 3 && tap.count(tap.last(), 'down') > 1) || (await page()).fail, 15000, 50, 'the page to connect');
  is('the last try to reconnect fails with the page hidden: nothing is raised, and in front it tries again', '3 tries, 0 timer, 1 listener, nothing raised; then 4, frame, nothing raised',
     `${hid3}; then ${tap.conns.length - tries0}, ${(await page()).frame ? 'frame' : 'no frame'}, ${await raised()}`);

  // What the frame asks for while the connection is being made again waits for the new one.
  const midway = async (msg) => {
    const n0 = tap.conns.length, k = `"id":"${msg.id}"`;
    lift3 = holdBack();
    cutConn(tap.last());
    await until(() => tap.conns.length > n0 && tap.count(tap.last(), 'up') > 0, 10000, 20, 'the page to connect again');
    await frameSays(msg);
    await until(async () => (await upMsgs(k)) > 0, 10000, 20, 'the page to be told');
    lift3();
  };
  const asks9 = await asks();
  await midway({ t: 'unlock', id: 'unlock9', auto: true });
  const un9 = await told('unlock9');
  is('an unlock asked for as it reconnects, with the sign-in still good, opens on the new connection with no Face ID', 'opened, asked 0',
     `${un9?.exp > 0 ? 'opened' : JSON.stringify(un9)}, asked ${(await asks()) - asks9}`);
  // Locked: the new connection has already presented the sign-in that the lock drops.
  await midway({ t: 'lock', id: 'lock9' });
  await until(() => tap.count(tap.last(), 'down') > 2, 10000, 20, 'the new connection to be asked to lock');
  is('a page locked as it reconnects is locked on the new connection: a read is refused', 401, await readAs('after9'));
  await signedIn(TTL);

  // ── a lock ends the sign-in ─────────────────────────────────────────────────────────────
  // The connection is lost for good: every try to make it again is cut before it is answered, and
  // the sheet that says so is up. `lock` is when the frame locks: before that, while it is down, or never.
  const lostForGood = async (lock) => {
    await signedIn(TTL);
    const doLock = () => frameSays({ t: 'lock', id: 'lockE' });
    if (lock === 'before') {
      const dn = tap.count(tap.last(), 'down');
      await doLock();
      await until(() => tap.count(tap.last(), 'down') > dn, 10000, 20, 'the machine to lock');
    }
    const n0 = tap.conns.length;
    tap.bin = (dir, idx, bytes, c) => { if (dir === 'up' && idx === 0) { drop(c); return null; } return bytes; };
    drop(tap.last());
    if (lock === 'down') { await until(() => tap.conns.length > n0, 10000, 20, 'the first try to connect again'); await doLock(); }
    await until(async () => (await page()).fail, 20000, 50, 'the page to give up');
    tap.bin = null;
  };
  // Try again, with the sensor's sheet left up if it comes: what is on the screen under it, and then
  // what a face given on the card's button does.
  const tryAgain = async (shoot = false) => {
    const said = (await page()).fail, asks0 = await asks();
    await b.evaluate(() => { window.__gf.holdGet = 1; });
    await click(L('Try again'));
    await until(async () => (await b.evaluate(() => !!window.__gf.sheet)) || (await page()).frame, 20000, 20, 'Face ID, or the machine');
    const up = await b.evaluate(() => !!window.__gf.sheet);
    const under = `${said}; ${up ? `Face ID asked for over ${(await page()).status ? 'its card' : 'the list'}` : 'no Face ID'}, ${(await page()).frame || await b.evaluate(() => !!document.body.dataset.machine) ? 'the machine on screen' : 'nothing of the machine on screen'}`;
    if (up) {
      if (shoot) await shot('09g-lock-try-again');
      await b.evaluate(() => window.__gf.sheet());
      await until(async () => (await page()).buttons.includes(L('Unlock with Face ID')), 10000, 20, 'the card\'s button');
      if (shoot) await shot('09g-lock-try-again-closed');
      await click(L('Unlock with Face ID'));
    }
    await b.evaluate(() => { window.__gf.holdGet = 0; });
    const inn = await until(fleetIn, 20000, 50, 'the machine, opened again');
    return `${under}; then ${inn ? 'in' : 'not in'}, Face ID given ${await asks() - asks0}`;
  };
  await lostForGood('never');
  is('a connection lost for good and tried again, with no lock: still signed in', 'relay_down; no Face ID, the machine on screen; then in, Face ID given 0', await tryAgain());
  await lostForGood('before');
  is('...locked before it was lost: Face ID is asked for, and nothing of the machine is shown before it', 'relay_down; Face ID asked for over its card, nothing of the machine on screen; then in, Face ID given 1', await tryAgain(true));
  await lostForGood('down');
  is('...locked while it was down, which the machine never hears: the same', 'relay_down; Face ID asked for over its card, nothing of the machine on screen; then in, Face ID given 1', await tryAgain());
  await signedIn(TTL);

  // A LOCK THE PAGE HAS NOT HEARD YET when it takes the frame down. The page is kept busy, the lock waits
  // behind that, and the frame goes in the same task: as when the last try to connect again fails just
  // after a lock. What was on its way used to go with the port, and the phone kept the sign-in.
  //   A slow machine may hear the lock before the page is busy, or be busy for too short: then once more, longer.
  if (!frames.length) skip('a lock on its way as the frame is taken down', 'the frame runs in the page\'s own process here, and is as busy as the page');
  else {
    let said = false, heard = 1;
    for (const ms of [2000, 6000, 20000]) {
      const leaving = b.evaluate((l, busy) => {
        const end = performance.now() + busy;
        while (performance.now() < end);
        [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === l)?.click();
        return window.__gf.port.filter((x) => x.includes('"id":"lockF"')).length;
      }, L('‹ Computers'), ms);
      await sleep(300);
      said = await frameSays({ t: 'lock', id: 'lockF' });
      heard = await leaving;
      if (said && !heard) break;
      await signedIn(TTL);
      await b.evaluate(() => { window.__gf.port.length = 0; });
    }
    const keeps = async () => (await idb()).machines.find((x) => x.id === acme.id)?.token;
    await until(async () => (await keeps()) === false, 5000, 50, 'the sign-in to go');
    is('a lock the page has not heard when it takes the frame down: the sign-in goes all the same', 'said, not heard before, no sign-in kept',
       `${said ? 'said' : 'not said'}, ${heard ? 'heard' : 'not heard'} before, ${await keeps() ? 'a sign-in kept' : 'no sign-in kept'}`);
  }
  await signedIn(TTL);

  // Left for the list while its page waits: the wait goes with it.
  show = await hide();
  const gone0 = tap.conns.length;
  cutConn(tap.last());
  await until(() => b.evaluate(() => window.__gf.vis.size === 1), 10000, 50, 'the page to wait');
  await backToList();
  const gone = await left();
  await show();
  // Opened again with the client's page held back: a session that ends before there is a page.
  tap.bin = (dir, idx, bytes) => (dir === 'down' && idx > 1 ? null : bytes);
  await openRow(acme.id);
  await until(() => b.evaluate(() => !!document.body.dataset.machine), 10000, 50, 'the machine to let the phone in');
  is('a machine left while its page waited: nothing is left of it, and only the next tap connects', '0 timer, 0 listener, 1 connection', `${gone}, ${tap.conns.length - gone0} connection`);
  show = await hide();
  cutConn(tap.last());
  tap.bin = null;
  await until(async () => (await beats()).timers === 0, 10000, 50, 'the page to hear its session end');
  is('a session that ends while hidden, the client\'s page still on its way: nothing raised', 'no frame, nothing raised, 1 connection',
     `${(await page()).frame ? 'frame' : 'no frame'}, ${await raised()}, ${tap.conns.length - gone0} connection`);
  await show();
  await until(async () => (await page()).frame || (await page()).fail, 15000);
  is('...and in front again it opens', 'frame, nothing raised, 0 listener', `${(await page()).frame ? 'frame' : 'no frame'}, ${await raised()}, ${(await left()).split(', ')[1]}`);

  // The line cut with a change out, asked about after. acme-web keeps no change's answer, so of one it
  // ran it knows as little as a machine that started again: "it did not run" was its word for that
  // too, and the person who took it sent the change a second time. Of one stopped on its way it is
  // sure, for it holds every change since the beat that one named, and refuses it from then on.
  let putOffHere = false;
  const asked = async (arrives) => {
    await go(`${SITE}/`);
    await until(async () => (await page()).machines.length === 3);
    await openRow(web.id);
    await until(() => frameTrue(() => !!window.gfBridge && document.readyState === 'complete'), 20000);
    // Its Claude has no account either. Its sheet comes when the machine has read that, which on a slow
    // runner is before the change below: the sign-in it starts is a change too, out for up to 45 s, and
    // "Checking whether…" stood until that one was answered. Raised once on a device, so once here.
    if (!putOffHere) putOffHere = (await signinSheet(LATER)) && await putOff(LATER);
    const did = () => (web.log().match(/ POST \/api\/push\/unsubscribe -> /g) || []).length;
    const n0 = did(), c = tap.last();
    const lift_ = holdAnswer();
    // Stopped with all that goes up after it, and not before: see holdAnswer.
    let gone = false;
    if (!arrives) tap.bin = (dir, idx, bytes, on) => (on === c && (gone ||= isChange(dir, bytes)) && dir === 'up' ? null : bytes);
    // Longer than one block, whatever its headers.
    await frameEval(() => { window.gfBridge.post({ t: 'req', id: 'late1', method: 'POST', path: '/api/push/unsubscribe', headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ endpoint: `https://push.example/${'n'.repeat(300)}` })).buffer }); return 1; });
    await until(() => (arrives ? did() > n0 : gone), 15000, 50, 'the change to leave');
    cutConn(c); lift_();
    await settledAs();
    const p = await page();
    return `ran ${did() - n0}: ${p.fail} ${p.sheet}`;
  };
  is('a change that was stopped on its way: the machine is sure, and the phone says it did not run', 'ran 0: not_run acme-web did not get it. It did not run.', await asked(false));
  await shot('09d-not-run');
  is('...and one it ran and no longer holds: the phone says it is not known, not that it did not run',
     'ran 1: unsure acme-web can\'t say whether it got it. Check there before you send it again.', await asked(true));
  await shot('09e-unsure');
  await closeSheet();
  ttl(TTL);
  await debugStop('hidden');

  // ── unlock with the passkey; an assertion made in one session is refused in another ─────
  // Session A's challenge is signed and never presented, so it is still live on the machine when
  // session B presents it: only the challenge's binding to its session stands in the way. (One
  // that A had already spent would be refused for being spent, and prove nothing about B.)
  await idb('drop-tokens');
  await go(`${SITE}/`);
  await until(async () => (await page()).machines.length === 3);
  await b.evaluate(() => { window.__gf.denyGet = 1; window.__gf.beatMs = 3600000; });   // no ping among what session A sent, however slow the run
  await openRow(acme.id);
  const ub = await until(async () => (await page()).buttons.includes(L('Unlock with Face ID')), 10000);
  is('with no live token the machine asks for the passkey: "Unlock with Face ID"', true, !!ub);
  await shot('10-unlock');
  const connA = tap.last(), sentA = tap.count(connA, 'up');
  await b.evaluate(() => { window.__gf.capture = true; });
  await click(L('Unlock with Face ID'));
  await until(async () => (await page()).buttons.includes(L('Unlock with Face ID')), 10000);
  await sleep(500);
  is('session A: its challenge was signed and kept, and nothing was sent with it', `kept, ${sentA} sent`,
     `${(await b.evaluate(() => !!sessionStorage.getItem('__gf_assert'))) ? 'kept' : 'not kept'}, ${tap.count(connA, 'up')} sent`);
  await go(`${SITE}/`);                                          // session A ends; its challenge does not
  await until(async () => (await page()).machines.length === 3);
  await b.evaluate(() => { window.__gf.replay = true; });
  await openRow(acme.id);
  await until(async () => (await page()).fail, 10000);
  const pr = await page();
  is('session A\'s assertion, presented in session B, is refused', 'refused', pr.fail);
  // §11's words and nothing else: the machine's reason ("not one this listener issued", a counter, a
  // flag) is for the console. Said on the sheet it would read as advice, and it is the machine's.
  is('...in §11\'s words only', 'acme-api did not accept that unlock. Try again.', pr.sheet);
  is('...and nothing was opened with it', false, pr.frame);
  is('...and B was a session of its own', true, tap.last() !== connA);
  await shot('11-assertion-refused');
  await closeSheet();
  await b.evaluate(() => { window.__gf.replay = false; });
  const ub2 = await until(async () => (await page()).buttons.includes(L('Unlock with Face ID')), 10000);
  if (ub2) await click(L('Unlock with Face ID'));
  is('...while the passkey asked in B opens it', true, !!(await until(async () => (await page()).frame, 15000)));

  // ── the frame navigates itself: its new load is asked about, nobody can answer, it goes ─────
  // To frame.html: an address on the page's own origin, the only kind the page's frame-src 'self'
  // lets it reach. The document there has no port: it is asked like any load, and never answers.
  await until(fleetIn, 15000);
  const nav0 = await alive();
  await frameEval(() => { location.href = '/frame.html'; return true; });
  await until(async () => (await alive()).asked > nav0.asked, 10000);
  const hid = await b.evaluate(() => { const f = document.querySelector('iframe.relay-frame'); return f ? `${f.style.visibility || 'visible'}${f.inert ? ', inert' : ''}` : 'no frame'; });
  await shot('11b-navigating');
  await b.evaluate(() => window.__gf.navigated());               // its minute, over
  const pv = await until(async () => { const x = await page(); return x.fail ? x : null; }, 20000);
  is('a frame that navigates itself is taken down', 'closed, its page navigated, no frame',
     pv ? `${pv.fail}, ${/its page navigated/.test(pv.sheet) ? 'its page navigated' : pv.sheet}, ${pv.frame ? 'frame still up' : 'no frame'}` : 'no sheet');
  is('...its new load was asked about over the port, and nothing answered', 'asked 1, answered 0', said(await alive(), nav0));
  is('...and while it was asked, the frame was hidden and could not be tapped', 'hidden, inert', hid);
  await shot('11c-navigated');
  await closeSheet();
  await until(async () => (await page()).machines.length === 3, 5000);

  // ── §11, the rest ──────────────────────────────────────────────────────────────────────
  await openRow(tool.id);
  await until(async () => (await page()).fail, 15000);
  const po = await page();
  // Red once on one leg with nothing to say but "": the page had raised no sheet in 15 s, and every
  // step it takes to get there (the tunnel's 12 s, a record's 15, a request's 20) may outlast that.
  // So a red here waits on to see what the page does say, and names where it was.
  let late = '';
  if (!po.fail) {
    const end = await until(async () => (await page()).fail, 30000);
    const seen = await b.evaluate(() => window.__gf.fails.slice(-3));
    late = ` (none in 15 s; the card said "${po.card.slice(0, 120)}"; 30 s later: ${end ? (await page()).fail : 'still none'})`;
    process.stderr.write(`toolbox: no sheet in 15 s. card "${po.card}", buttons ${JSON.stringify(po.buttons)}, sheets ${JSON.stringify(seen)}; `
      + `console: ${consoleLines.slice(-8).join(' | ')}; toolbox: ${tool.log().slice(-400).replace(/\s+/g, ' ')}\n`);
  }
  is('a machine without the ui-doc route: "needs a newer ghostfleet"', 'too_old', po.fail || `none${late}`);
  is('...in §11\'s words', 'toolbox needs a newer ghostfleet before this phone can connect to it. Update it on toolbox.', po.sheet);
  await shot('12-too-old');
  await closeSheet();

  const answer = (json) => { tap.text = (dir, text, c) => { if (dir !== 'down') return text; tap.text = null; setTimeout(() => { try { c.down.close(4005, 'limit'); c.up.close(1000); } catch {} }, 50); return json; }; };
  answer('{"t":"busy","retry_after":30,"limit":"streams"}');
  await openRow(acme.id);
  await until(async () => (await page()).fail, 10000);
  const pb = await page();
  is('the relay says too many connections: §11\'s words, and it tries again by itself', 'Too many connections to acme-api right now. Trying again in 30 seconds.', pb.sheet);
  await shot('13-busy');
  await closeSheet();
  answer('{"t":"busy","retry_after":86400,"limit":"month"}');
  await openRow(acme.id);
  await until(async () => (await page()).fail, 10000);
  const pm = await page();
  is('the month\'s allowance is spent: §11\'s words', 'acme-api has used up this month\'s phone connections. It can connect to this phone again on the 1st.', pm.sheet);
  await shot('14-allowance');
  await closeSheet();

  tap.refuse = true;
  await openRow(acme.id);
  await until(async () => (await page()).fail, 15000);
  const pd = await page();
  tap.refuse = false;
  is('the relay cannot be reached: §11\'s words', 'Can\'t connect right now. Check this phone\'s internet. If it is online, the problem may be on ghostfleet\'s side. acme-api itself may be fine.', pd.sheet);
  await shot('15-relay-down');
  await closeSheet();

  // The same place at the relay and another identity behind it: it cannot read what this phone says,
  // and closes with no answer, as a sleeping one's connection ends. Asked twice, it is not sleeping.
  const link0 = relay.live.get(web.id);
  const rot = await web.cli('relay', 'rotate', '--identity');
  await until(() => relay.live.has(web.id) && relay.live.get(web.id) !== link0, 20000, 50, 'acme-web back with its new identity');
  const fromR = await opened(web);
  const pk2 = await saidOf();
  is('a computer with another identity where the paired one was: refused, and named as another computer', 'rotated 0, wrong_key, no frame, 96, then 96', `rotated ${rot.code}, ${await raised()}, ${pk2.frame ? 'frame' : 'no frame'}, ${sent(fromR)}`);
  is('...with no way on the page to take its key', '["Close","Close"]', JSON.stringify(pk2.sheetButtons));
  await shot('15b-other-identity');
  await closeSheet();

  const dev = acme.devices()[0]?.id;
  const rv = await acme.cli('relay', 'revoke', dev || 'none');
  is('fleet-serve relay revoke takes the phone out', 0, rv.code);
  await openRow(acme.id);
  await until(async () => (await page()).fail, 10000);
  const pf = await page();
  is('a machine that no longer knows this phone: §11\'s words', 'acme-api no longer knows this phone. It may have been removed from acme-api\'s phones. On acme-api, open ghostfleet and choose Connect a phone to pair again.', pf.sheet);
  await shot('16-forgotten');
  await closeSheet();

  await tool.stop();
  await until(() => !relay.live.has(tool.id), 10000);
  await openRow(tool.id);
  await until(async () => (await page()).fail, 10000);
  const pn = await page();
  is('a machine that is not connected: "as far as ghostfleet can tell", with when', true,
     /^toolbox isn't answering\. As far as ghostfleet can tell, it was last connected (a moment|\d+ minutes?) ago\. It may be asleep, off or offline\.$/.test(pn.sheet) || pn.sheet);
  await shot('17-offline');
  await closeSheet();
  is('the run reached its end', 'yes', 'yes');
} catch (e) {
  is('the run reached its end', 'yes', String(e && e.message || e).slice(0, 300));
  await tell(`the run stopped: ${String(e && e.message || e).slice(0, 160)}`);
}
const csp = b.cspViolations();
is('the frame\'s own policy refused its fetch', true, csp.some((v) => /127\.0\.0\.1:9\//.test(v)));
is('...and nothing else on the page or in the frame was refused', 'none', csp.filter((v) => !/127\.0\.0\.1:9\//.test(v)).join(' | ') || 'none');

await done(0);
