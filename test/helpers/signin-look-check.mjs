#!/usr/bin/env node
// test/helpers/signin-look-check.mjs — which sessions wait for a sign-in, and what it costs to know
// (lib/signin-look.mjs):
//
//     node test/helpers/signin-look-check.mjs [root]     one "name <US> want <US> got" row each
//
// Most of it is the look over a stand-in tmux that writes down every call, with a clock of its own. Then a
// real tmux, because all of it rests on one claim about tmux: the time of a window's last output moves when
// a pane prints. And a real fleet-serve, which has to answer somebody else while a pane read hangs.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request, Authenticator } from './serve-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
const is = (name, want, got) => console.log([name, JSON.stringify(want), JSON.stringify(got)].join('\x1f'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; for (;;) { let v; try { v = await fn(); } catch {} if (v) return v; if (Date.now() > end) return false; await sleep(40); } };
const lib = (n) => import(pathToFileURL(path.join(ROOT, n)).href);
const fixture = (n) => fs.readFileSync(path.join(HERE, '..', 'fixtures', n), 'utf8');

// Short, and not under $TMPDIR: a tmux socket's path has a limit of about a hundred characters.
const T = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || '/tmp', 'gfsl-')));
reapTmux(T);
const STUB = path.join(T, 'stub'), BIN = path.join(T, 'bin'), CALLS = path.join(STUB, 'calls'), realPath = process.env.PATH;
for (const d of [STUB, BIN]) fs.mkdirSync(d);
fs.writeFileSync(CALLS, '');
// <sock>.list is its list-sessions, <sock>.<session>.txt each pane. <sock>.hang never answers, `slow` takes 0.2 s.
fs.writeFileSync(path.join(BIN, 'tmux'), `#!/bin/sh
cd '${STUB}' || exit 9
shift; shift; sock=$1; shift
names=; for a in "$@"; do case $a in =*:) n=\${a#=}; names="$names \${n%:}";; esac; done
echo "s $sock $1$names" >> calls
[ -e "$sock.hang" ] && exec sleep 30
[ -e slow ] && sleep 0.2
rc=0
if [ ! -e "$sock.list" ]; then echo "no server running on $sock" >&2; rc=1
elif [ "$1" = list-sessions ]; then cat "$sock.list"
else while [ $# -gt 0 ]; do case $1 in
  capture-pane|display-message) cmd=$1;; -p|-J|';') ;;
  -t) shift; n=\${1#=}; n=\${n%:}; cat "$sock.$n.txt" 2>/dev/null || { rc=1; break; };;
  *) [ "$cmd" = display-message ] && echo "$1";; esac; shift; done
fi
echo "e $sock" >> calls; exit $rc
`, { mode: 0o755 });
process.env.PATH = `${BIN}:${realPath}`;
const calls = () => fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean);
const starts = (f = () => true) => calls().filter(l => l.startsWith('s ') && f(l)).map(l => l.slice(2));
const forget = () => fs.writeFileSync(CALLS, '');

const OUT = 'Not logged in · Please run /login\n❯ \n', IDLE = '❯ \n', ORG = fixture('claude-org-dialog-80col-no-blanks.txt');
const { createLook } = await lib('lib/signin-look.mjs'), { accountPrivacyFile } = await lib('lib/account-logins.mjs');
const FS = await lib('bin/fleet-serve.mjs');
const E = 1800000000;
let t = 0;                                                   // seconds, for the look's age and for its clock
const mk = (more = {}) => createLook({ now: () => t * 1000, clock: () => (E + t) * 1000, ...more });
const cfg = (p) => { const d = path.join(T, p); fs.mkdirSync(path.join(d, 'fleet'), { recursive: true }); return d; };
const proj = (name, profile = 'work') => ({ name, sock: `cf-${name}`, profile, cfg: cfg(profile) });
// A fleet's sessions: name -> { text, printed, pane, pid }.
const fleets = {};
const show = (sock) => fs.writeFileSync(path.join(STUB, `${sock}.list`), Object.entries(fleets[sock]).map(([n, s]) => `${n}\t${s.pane}\t${s.pid}\t${E + s.printed}\n`).join(''));
const say = (sock, session, text, printed = t, more = {}) => {
  const was = (fleets[sock] ||= {})[session] || { pane: `%${session.length}`, pid: 7 };
  fleets[sock][session] = { ...was, printed, ...more };
  fs.writeFileSync(path.join(STUB, `${sock}.${session}.txt`), text); show(sock);
};
const gone = (sock) => { delete fleets[sock]; for (const f of fs.readdirSync(STUB)) if (f.startsWith(`${sock}.`)) fs.rmSync(path.join(STUB, f)); };
const mark = (n, on) => (on ? fs.writeFileSync(path.join(STUB, n), '') : fs.rmSync(path.join(STUB, n), { force: true }));
const asking = (r) => r.needs.map(n => `${n.project}/${n.session}`);
const org = (r, profile = 'work') => { const p = r.stopped.find(x => x.profile === profile); return p ? [p.sessions.map(s => s.session), p.unread] : null; };

try {
  // ── what it costs ─────────────────────────────────────────────────────────
  { const all = Array.from({ length: 10 }, (_, k) => proj(`p${k}`)).concat(proj('ghosts'));
    for (let k = 0; k < 40; k++) say(`cf-p${k % 10}`, `s${k}`, IDLE, -500);
    say('cf-ghosts', 'amber-otter', IDLE, -500);
    const look = mk(); await look.ask(all, { fresh: true });
    is('the first look reads every pane, one process for each fleet', [11, 11, 41], [starts(l => / list/.test(l)).length, starts(l => / capture/.test(l)).length, starts(l => / capture/.test(l)).join(' ').split(' ').filter(w => /^(s\d+|amber-otter)$/.test(w)).length]);
    forget();
    for (t = 3; t <= 60; t += 3) { for (let k = 0; k < 5; k++) say(`cf-p${k}`, `s${k}`, '✻ Working… (3s)\n', t); await look.ask(all, { fresh: true }); }
    const n = starts();
    is('40 sessions, 5 of them working, asked every three seconds: processes in a minute', [66, 30, true], [n.filter(l => / list/.test(l)).length, n.filter(l => / capture/.test(l)).length, n.length < 150]);
    is('...and only the five that print are read again', ['s0', 's1', 's2', 's3', 's4'], [...new Set(n.filter(l => / capture/.test(l)).flatMap(l => l.split(' ').slice(2)))].sort()); }

  // ── which pane can have changed ───────────────────────────────────────────
  const A = proj('acme-api'), a = 'cf-acme-api'; t = 100;
  const reads = async (look, fn) => { fn(); forget(); t += 9; await look.ask([A], { fresh: true }); return starts(l => / capture/.test(l)).flatMap(l => l.split(' ').slice(2)); };
  { say(a, 'api-1', IDLE, 50); const look = mk(); await look.ask([A], { fresh: true });
    is('a pane that printed nothing is not read again', [], await reads(look, () => {}));
    is('one that printed is', ['api-1'], await reads(look, () => say(a, 'api-1', IDLE, t + 5)));
    is('...once', [], await reads(look, () => {}));
    is('one that printed in the second it was read in is read once more, and then no more', [['api-1'], ['api-1'], []], [await reads(look, () => say(a, 'api-1', IDLE, t + 9)), await reads(look, () => {}), await reads(look, () => {})]);
    is('another pane in front, and another process in it, are read', [['api-1'], ['api-1']], [await reads(look, () => say(a, 'api-1', IDLE, fleets[a]['api-1'].printed, { pane: '%9' })), await reads(look, () => say(a, 'api-1', IDLE, fleets[a]['api-1'].printed, { pid: 8 }))]);
    is('a time that went backwards is another time', ['api-1'], await reads(look, () => say(a, 'api-1', IDLE, 20)));
    fs.writeFileSync(path.join(A.cfg, 'fleet', `${a}.api-1.agent`), 'codex\n');
    is('a session of another agent is not read', [], await reads(look, () => say(a, 'api-1', OUT, t + 5)));
    fs.rmSync(path.join(A.cfg, 'fleet', `${a}.api-1.agent`)); gone(a); }

  // ── nothing is lost ───────────────────────────────────────────────────────
  // Asked every three seconds from a moment the look cannot choose, until the row is there.
  const told = async (text, ok) => { let worst = 0;
    for (let off = 0; off < 9; off++) { gone(a); say(a, 'api-1', IDLE, t - 50); const look = mk(); await look.ask([A], { fresh: true }); t += off + 0.5; say(a, 'api-1', text, Math.floor(t)); const from = t; t += 3 - (off + 0.5) % 3;
      for (let i = 0; i < 20 && !ok(await look.ask([A], { fresh: true })); i++) t += 3; worst = Math.max(worst, t - from); }
    return worst; };
  is('a session that loses its account is told within 15 s, whenever it happens', true, await told(OUT, r => asking(r).length === 1) <= 15);
  is('...and one that stops on the other-organization dialog', true, await told(ORG, r => org(r)?.[0].length === 1) <= 15);
  { gone(a); t += 100; say(a, 'api-1', OUT, t - 5); const look = mk(), seen = new Set(), rang = [];
    // It expires, is well for three seconds, and expires again.
    for (const text of [OUT, OUT, IDLE, OUT, OUT, IDLE, OUT]) { say(a, 'api-1', text, t); rang.push(FS.loginEventsFrom((await look.ask([A], { fresh: true })).needs, seen).length); t += 3; }
    is('an account that expires, recovers and expires again is told each time', [1, 0, 0, 1, 0, 0, 1], rang); }
  // One that ran out says so in its last answer and nowhere else, and is told apart: a ghost's keeper is sent to look at it.
  { const RAN = fixture('claude-login-expired-80col.txt'), later = fixture('claude-login-renewed-reopened-80col.txt');
    is('a session whose sign-in ran out is told within 15 s too', true, await told(RAN, r => asking(r).length === 1) <= 15);
    gone(a); t += 100; say(a, 'api-1', RAN, t - 5); say(a, 'docs', OUT, t - 5); say(a, 'w1', later, t - 5); const look = mk();
    is('...as one that ran out, which one that never signed in is not, nor one that only still shows the line', [['api-1', true], ['docs', null]],
       (await look.ask([A], { fresh: true })).needs.map(n => [n.session, n.ran ?? null]).sort()); }
  { gone(a); t += 100; say(a, 'api-1', OUT, t - 5); const look = mk(); await look.ask([A], { fresh: true }); const before = asking(await look.ask([A], { fresh: true })); say(a, 'api-1', IDLE, t); t += 3;
    is('one that is signed in again is off the list at the next ask', [['acme-api/api-1'], []], [before, asking(await look.ask([A], { fresh: true }))]); }

  // ── not read is not nothing, and gone is not slow ─────────────────────────
  { gone(a); t += 100; say(a, 'api-1', OUT, t - 5); say(a, 'docs', ORG, t - 5); say(a, 'w1', IDLE, t - 5);
    const look = mk({ patience: 400 }); await look.ask([A], { fresh: true });
    mark(`${a}.hang`, true); t += 9; const at = Date.now(), hung = await look.ask([A], { fresh: true }), took = Date.now() - at;
    is('a tmux that does not answer costs an ask its patience, keeps what was known, and the profile is unread', [true, ['acme-api/api-1'], [['docs'], true]], [took < 1500, asking(hung), org(hung)]);
    mark(`${a}.hang`, false); gone(a); }
  { t += 100; say(a, 'api-1', OUT, t - 5); say(a, 'docs', ORG, t - 5); const look = mk(); await look.ask([A], { fresh: true });
    gone(a); t += 3; const r = await look.ask([A], { fresh: true });
    is('a server that is gone takes its rows with it at once, and is not unread', [[], null], [asking(r), org(r)]); }
  { const slowRun = { n: 0 }; const late = createLook({ now: () => t * 1000, clock: () => (E + t) * 1000, patience: 300, tmux: async () => { slowRun.n++; return { err: { code: null, killed: true }, out: '' }; } });
    const first = await late.ask([A], { fresh: true }); t += 9; const at = Date.now(); await late.ask([A], { fresh: true });
    is('one that ran out of time is unread, with no rows of it known', [[], [[], true], true], [asking(first), org(first), Date.now() - at < 200]); }

  { t += 100; let how = 'well', out = 0; const look = mk({ patience: 200, tmux: async (sock, args) => { if (how === 'hangs') { out++; return new Promise(() => {}); }
      return how === 'late' ? { err: { code: null }, out: '' } : args[0] === 'list-sessions' ? { err: null, out: `api-1\t%5\t7\t${E + t}\n` } : { err: null, out: OUT + `\n${args.at(-1)}\n` }; } });
    const had = asking(await look.ask([A], { fresh: true })).length; how = 'late'; t += 3; await look.ask([A], { fresh: true }); how = 'hangs';
    for (let i = 0; i < 5; i++) { t += 3; await look.ask([A], { fresh: true }); }
    is('a server that hangs has one process waiting on it, however often it is asked', [1, 1], [had, out]); }

  // ── several panes in one process ──────────────────────────────────────────
  { t += 100; for (const s of ['api-1', 'api-2', 'docs']) say(a, s, IDLE, t - 5); const look = mk(); await look.ask([A], { fresh: true });
    const dir = path.join(A.cfg, 'fleet'), shut = accountPrivacyFile(dir, a, 'api-2'); fs.writeFileSync(shut, '');
    const during = await reads(look, () => { for (const s of ['api-1', 'api-2', 'docs']) say(a, s, OUT, t + 2); }), r = await look.ask([A], { fresh: true });
    is('a pane whose sign-in is being submitted is left out, the others are read, and its profile is unread', [['api-1', 'docs'], ['acme-api/api-1', 'acme-api/docs'], true], [during, asking(r), org(r)?.[1]]);
    fs.rmSync(shut);
    is('...and it is read as soon as it is free, though it printed nothing since', [['api-2'], 3], [await reads(look, () => {}), asking(await look.ask([A], { fresh: true })).length]);
    fs.writeFileSync(shut, ''); const still = [await reads(look, () => {}), org(await look.ask([A], { fresh: true }))]; fs.rmSync(shut);
    is('one that printed nothing is unread while its sign-in is submitted, and not after', [[], [[], true], [[], false]], [...still, [[], (await reads(look, () => {}), org(await look.ask([A], { fresh: true })))?.[1] ?? false]]);
    is('no lease is left behind', [], fs.readdirSync(dir).filter(f => f.endsWith('.readers')).flatMap(f => fs.readdirSync(path.join(dir, f))));
    gone(a);
    // One turn at a time, and a server that hangs has it: the healthy fleet's reading is in line behind it.
    const H = proj('hung'), leases = () => fs.readdirSync(dir).filter(f => f.endsWith('.readers')).flatMap(f => fs.readdirSync(path.join(dir, f))).length; let free, during2 = -1;
    const line = mk({ most: 1, tmux: async (sock, args) => { if (sock === H.sock) return new Promise(r => { free = () => r({ err: { code: 1 }, out: '' }); });
      if (args[0] === 'list-sessions') return { err: null, out: `api-1\t%5\t7\t${E + t}\n` }; during2 = leases(); return { err: { code: 1 }, out: '' }; } });
    const asked = line.ask([A, H], { fresh: true }); await until(() => free); await sleep(50); const inLine = leases(); free(); await asked;
    is('a reading that waits for its turn holds no pane, and one that has it does', [0, 1, 0], [inLine, during2, leases()]); }
  { t += 100; for (const s of ['api-1', 'api-2', 'docs']) say(a, s, IDLE, t - 5); const look = mk(); await look.ask([A], { fresh: true });
    for (const s of ['api-1', 'api-2', 'docs']) say(a, s, OUT, t + 2); fs.rmSync(path.join(STUB, `${a}.api-2.txt`)); t += 9; const r = await look.ask([A], { fresh: true });
    is('a pane that went away in between costs the others nothing', [['acme-api/api-1', 'acme-api/docs'], true], [asking(r), org(r)?.[1]]);
    fs.writeFileSync(path.join(STUB, `${a}.api-2.txt`), OUT); t += 3;
    is('...and a reading that failed is not remembered as one', 3, asking(await look.ask([A], { fresh: true })).length); gone(a); }

  // ── who asks ──────────────────────────────────────────────────────────────
  { const B = proj('toolbox', 'personal'), two = [A, B]; t += 100; say(a, 'api-1', OUT, t - 5); say('cf-toolbox', 'docs', OUT, t - 5); mark('slow', true);
    const look = mk(); forget(); const r = await Promise.all(Array.from({ length: 12 }, () => look.ask(two, { fresh: true })));
    is('twelve who ask at once share one look', [2, 2, 12], [starts(l => / list/.test(l)).length, starts(l => / capture/.test(l)).length, r.filter(x => asking(x).length === 2).length]);
    const both = await look.ask(two, { fresh: true }), one = await look.ask([A], { fresh: true });
    is('a reader shown one project has the rows of that one', [['acme-api/api-1', 'toolbox/docs'], ['acme-api/api-1'], []], [asking(both), asking(one), one.stopped]);
    const many = Array.from({ length: 12 }, (_, k) => proj(`q${k}`)); for (const p of many) say(p.sock, 's1', IDLE, t - 5);
    forget(); let gap = 0, last = Date.now(); const beat = setInterval(() => { gap = Math.max(gap, Date.now() - last); last = Date.now(); }, 5);
    await mk({ patience: 9000 }).ask(many, { fresh: true }); gap = Math.max(gap, Date.now() - last); clearInterval(beat);
    let out = 0, most = 0; for (const l of calls()) { out += l.startsWith('s ') ? 1 : -1; most = Math.max(most, out); }
    is('four processes at a time at most, and more than one', [true, true], [most <= 4, most > 1]);
    is('nothing in it holds the program that asks', true, gap < 150);
    mark('slow', false); for (const p of many) gone(p.sock); gone('cf-toolbox'); gone(a); }
  { t += 100; say(a, 'api-1', IDLE, t - 5); const look = mk(), lists = async (dt, how) => { t += dt; forget(); await look.ask([A], how); return starts(l => / list/.test(l)).length; };
    is('a screen that opens looks at once, however lately a push watch did, and shares the nine seconds after that', [1, 0, 1, 1, 1, 0], [await lists(0, {}), await lists(5, {}), await lists(5, {}), await lists(20, { fresh: true }), await lists(1, {}), await lists(1, {})]);
    look.due('cf-other'); const other = await lists(1, { fresh: true }); look.due(a); const mine = await lists(1, { fresh: true }); look.due(); 
    is('a write makes its own fleet due, and one that names none makes all', [0, 1, 1, 0], [other, mine, await lists(1, { fresh: true }), await lists(1, { fresh: true })]); gone(a); }

  // ── the claim about tmux ──────────────────────────────────────────────────
  process.env.PATH = realPath; const TX = path.join(T, 'tx'); fs.mkdirSync(TX, { mode: 0o700 }); process.env.TMUX_TMPDIR = TX; delete process.env.TMUX;
  { const tx = (...x) => spawnSync('tmux', ['-u', '-L', 'cf-real', '-f', '/dev/null', ...x], { encoding: 'utf8' }).stdout, R = proj('real');
    const printed = () => Number(tx('list-sessions', '-F', '#{window_activity}'));
    tx('new-session', '-d', '-s', 'api-1', '-x', '100', '-y', '20', 'cat'); await until(printed); await sleep(1200);
    const start = printed(); tx('capture-pane', '-p', '-t', 'api-1'); const captured = printed(); tx('send-keys', '-t', 'api-1', 'x'); const typed = await until(() => printed() > start);
    is('a real tmux moves the time when a pane prints, and not when it is captured', [true, true], [captured === start, typed]);
    const look = createLook(); let r = await look.ask([R], { fresh: true }); const before = asking(r).length; await sleep(1200);
    tx('send-keys', '-t', 'api-1', 'Enter', 'Not logged in · Please run /login', 'Enter'); const found = await until(async () => { look.due(); r = await look.ask([R], { fresh: true }); return asking(r).length; });
    is('...and the look finds a sign-in in a real pane', [0, 1], [before, found]); tx('kill-server'); }

  // ── a real fleet-serve answers while a pane read hangs ────────────────────
  { const dir = path.join(T, 'serve'), HOME = path.join(dir, 'home'), port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
    const base = `http://localhost:${port}`, put = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, x); };
    fs.mkdirSync(path.join(dir, 'acme-api'), { recursive: true }); put(path.join(HOME, '.config', 'ghostfleet', 'projects'), `acme-api\t${path.join(dir, 'acme-api')}\twork\n`); fs.mkdirSync(path.join(HOME, '.claude', 'fleet'), { recursive: true });
    put(path.join(dir, 'serve.json'), JSON.stringify({ bind: '127.0.0.1', port, rp_id: 'localhost', origins: [base], clients: [], rate: { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 } }));
    const env = { ...process.env, HOME, PATH: `${BIN}:${realPath}`, CLAUDE_FLEET_AWAKE: 'off', CLAUDE_FLEET_GHOSTS_HOME: path.join(dir, 'gh'), CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SERVE_CONFIG: path.join(dir, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(dir, 'audit') };
    for (const k of Object.keys(env)) if (['CLAUDE_FLEET_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDECODE'].includes(k)) delete env[k];
    const SERVE = path.join(ROOT, 'bin', 'fleet-serve.mjs'), kid = spawn(process.execPath, [SERVE], { env, stdio: 'ignore', cwd: T });
    try {
      await until(async () => (await request(base, 'GET', '/healthz')).status === 200, 20000);
      const phone = new Authenticator({ rpId: 'localhost', origin: base }), enroll = spawnSync(process.execPath, [SERVE, 'enroll', 'phone'], { env, encoding: 'utf8' });
      await phone.enroll(base, (enroll.stdout.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0]);
      say(a, 'api-1', OUT, 0); const first = await phone.api(base, 'GET', '/api/logins');
      is('control: the daemon lists the session that waits', ['api-1'], first.json?.items?.map(i => i.session));
      mark(`${a}.hang`, true); await sleep(2700); const from = Date.now(), slow = phone.api(base, 'GET', '/api/logins'); await sleep(150);
      const ok = (await request(base, 'GET', '/healthz')).status, other = Date.now() - from, late = await slow, took = Date.now() - from;
      is('while a pane read hangs the server answers somebody else, and that one too, with what it knew', [200, true, true, ['api-1']], [ok, other < 1000, took < 4000, late.json?.items?.map(i => i.session)]);
    } finally { kid.kill(); } }
} finally { process.env.PATH = realPath; await sleep(100); rmDir(T); }
process.exit(0);
