#!/usr/bin/env node
// named-file-check — a file the person names that is on the paired machine (lib/named-files.mjs asks,
// lib/hand-over.mjs decides).
//
//     node test/helpers/named-file-check.mjs [root]     # "name <US> want <US> got" rows
//
// TWO HOSTS, paired as `fleet-serve pair` pairs them: a (the laptop) and b (the vm), each its own HOME,
// serve.json, pairing file, audit log and port. What puts words in a pane is the real fleet-send,
// fleet-schedule and fleet-answer on a real tmux session; what a key is, is a key typed into a real
// client attached to that session (a tmux in a tmux, so it arrives on a tty); the phone's half is the
// real hooks/fleet-event.sh. The terminal's half is the command the mod runs, called as it calls it:
// that the mod calls it, and for which prompts, is mods/ghostfleet/test/files.test.ts.
//
// "ASKED" IS COUNTED ON THE OTHER MACHINE: the rows its audit log gained. A message that fetches nothing
// has to be one the other machine never heard of, not one whose answer was thrown away.
//
// The daemons are this script's children, killed by the pids it captured; the tmux servers live under
// the run's own $TMUX_TMPDIR.
import './isolated.mjs';
import './no-real-claude.mjs';
import { rmDir } from './reap.mjs';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from './serve-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
const US = '\x1f';
const rows = [], began = Date.now();
const is = (name, want, got) => {
  rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
  if (process.env.NAMED_FILE_WATCH) process.stderr.write(`${((Date.now() - began) / 1000).toFixed(1)}s ${JSON.stringify(want) === JSON.stringify(got) ? 'ok ' : 'RED'} ${name}${JSON.stringify(want) === JSON.stringify(got) ? '' : `\n   want ${JSON.stringify(want)}\n   got  ${JSON.stringify(got)}`}\n`);
};
const kids = [], servers = new Set();
const T = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'named.')));
if (!process.env.TMUX_TMPDIR) { process.env.TMUX_TMPDIR = path.join(T, 'tx'); fs.mkdirSync(process.env.TMUX_TMPDIR, { mode: 0o700 }); }
const TX = (sock, ...a) => { servers.add(sock); try { return execFileSync('tmux', ['-u', '-f', '/dev/null', '-L', sock, ...a], { encoding: 'utf8', env: { ...process.env, TMUX: '' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }); } catch { return null; } };
function finish(code = 0) {
  for (const k of kids) { try { process.kill(k.pid, 'SIGKILL'); } catch {} }
  for (const s of servers) TX(s, 'kill-server');
  console.log(rows.join('\n'));
  try { rmDir(T); } catch {}
  process.exit(code);
}
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); finish(1); });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (f, n = 50) => { for (let i = 0; i < n; i++) { const v = f(); if (v) return v; await sleep(100); } return f(); };
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);

const RT = path.join(T, 'rt');
for (const d of ['bin', 'mcp', 'lib', 'hooks']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
fs.mkdirSync(path.join(RT, 'mods', 'ghostfleet'), { recursive: true });
fs.cpSync(path.join(SRC, 'mods', 'ghostfleet', 'hooks'), path.join(RT, 'mods', 'ghostfleet', 'hooks'), { recursive: true });
const NF = path.join(RT, 'lib', 'named-files.mjs');
if (!fs.existsSync(NF)) { is('this tree fetches a file the person names', true, false); finish(0); }
const P = await import(path.join(RT, 'lib', 'peers.mjs'));
const H = await import(path.join(RT, 'lib', 'hand-over.mjs'));

// A composer drawn once, so fleet-send sees its words are not in the box and does not wait 8 s for each.
// The panes are tall for the same reason: what is pasted is echoed below it, and must not scroll it away.
const COMPOSER = path.join(T, 'composer');
fs.writeFileSync(COMPOSER, '#!/bin/sh\nprintf "────────────\\n❯ \\n────────────\\n"\nexec sleep 600\n', { mode: 0o755 });

async function host(id, project, others = []) {
  const dir = path.join(T, id), home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.config', 'ghostfleet'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config/ghostfleet/local-trust'), 'off\n');
  const fleet = path.join(home, '.claude', 'fleet');
  fs.mkdirSync(fleet, { recursive: true });
  for (const p of [project, ...others]) fs.mkdirSync(path.join(dir, p), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'ghostfleet', 'projects'), [project, ...others].map(p => `${p}\t${path.join(dir, p)}\twork\n`).join(''));
  const port = await freePort(), sock = `cf-${project}`;
  const h = { id, dir, home, port, sock, fleet, slot: 'w1', base: `http://localhost:${port}`, log: path.join(dir, 'log'),
              cfg: path.join(dir, 'conf', 'serve.json'), audit: path.join(dir, 'conf', 'audit.jsonl'), peers: path.join(dir, 'conf', 'serve-peers.json') };
  fs.mkdirSync(path.join(dir, 'conf'));
  h.env = { ...process.env, HOME: home, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: h.cfg, GHOSTFLEET_SERVE_AUDIT: h.audit,
            CLAUDE_FLEET_NOTIFIER: 'off', CLAUDE_FLEET_SUBMIT_DELAY: '0.05', CLAUDE_FLEET_KNOW: 'off' };
  for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_FLEET_SOCK', 'CLAUDE_FLEET_SLOT', 'CLAUDE_FLEET_SCOPE', 'CLAUDE_FLEET_ROOT', 'TMUX_PANE', 'CLAUDE_JOB_DIR']) delete h.env[k];
  h.cli = (...args) => { const r = spawnSync('node', [path.join(RT, 'bin', 'fleet-serve.mjs'), ...args], { env: h.env, encoding: 'utf8', timeout: 30000 }); return { code: r.status, out: r.stdout + r.stderr }; };
  h.cli('init', '--bind', '127.0.0.1', '--port', String(port));
  const c = JSON.parse(fs.readFileSync(h.cfg, 'utf8'));
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(h.cfg, JSON.stringify(c, null, 2));
  TX(sock, 'new-session', '-d', '-s', 'w1', '-x', '100', '-y', '300', COMPOSER);
  TX(sock, 'new-session', '-d', '-s', 'nobody', '-x', '100', '-y', '300', COMPOSER);
  // The person's terminal: a client attached to w1, inside a pane keys can be typed into.
  TX(`eye-${id}`, 'new-session', '-d', '-s', 'eye', '-x', '100', '-y', '300', `exec env -u TMUX tmux -u -L ${sock} attach -t '=w1'`);   // quoted: zsh reads a bare =w1 as a command
  return h;
}
async function start(h) {
  const k = spawn('node', [`--title=ghostfleet-test:${process.env.TMUX_TMPDIR}/fleet-serve.mjs`, path.join(RT, 'bin', 'fleet-serve.mjs')],
                  { env: h.env, stdio: ['ignore', fs.openSync(h.log, 'a'), fs.openSync(h.log, 'a')] });
  kids.push(k); h.kid = k;
  try { fs.appendFileSync(path.join(process.env.TMUX_TMPDIR, 'serve.pids'), `${k.pid}\n`); } catch {}
  for (let i = 0; i < 80; i++) {
    const r = await request(h.base, 'GET', '/healthz').catch(() => null);
    if (r && r.status === 200) return true;
    if (k.exitCode !== null) break;
    await sleep(100);
  }
  return false;
}
const A = await host('a', 'acme-api'), B = await host('b', 'toolbox', ['billing-svc']), C = await host('c', 'scratch');
for (const h of [A, B, C]) if (!(await until(() => (TX(h.sock, 'list-clients', '-t', '=w1') || '').trim()))) { is('a terminal is attached to each session', 'yes', `none on ${h.id}: ${TX(`eye-${h.id}`, 'capture-pane', '-p', '-t', 'eye')}`); finish(1); }
if (!(await start(A)) || !(await start(B))) { is('both daemons come up', 'up', fs.readFileSync(A.log, 'utf8').slice(0, 300) + fs.readFileSync(B.log, 'utf8').slice(0, 300)); finish(1); }
const code = (A.cli('pair', '--as', 'laptop').out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
is('the two machines pair', 0, B.cli('pair', A.base, code, '--as', 'vm').code);
const audit = (h) => { try { return fs.readFileSync(h.audit, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const asked = (h) => audit(h).filter(r => r.verb === 'hand-over').length;
const other = (h) => (h === A ? B : A);
const marks = (h, slot = 'w1') => (TX(h.sock, 'show-options', '-t', slot) || '').split('\n').filter(l => l.startsWith('@fleet_sent_')).map(l => l.split(' ')[0]);
const clear = (h, slot = 'w1') => { for (const m of marks(h, slot)) TX(h.sock, 'set-option', '-u', '-t', slot, m); };

// ── the files ───────────────────────────────────────────────────────────────────────
const put = (h, rel, body) => { const f = path.join(h.home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
const QUOTE = crypto.randomBytes(70000);
put(B, 'Downloads/quote.pdf', QUOTE);

// ── the three ways words arrive ─────────────────────────────────────────────────────
let conv = 0;
const newConv = () => `sess-${++conv}`;
async function key(h) {
  TX(`eye-${h.id}`, 'send-keys', '-t', 'eye', 'x');
  await sleep(60);
}
// What the mod does for a prompt from the box (register.js namedFiles). `press`: somebody hit Enter.
async function box(h, text, { press = true, slot = 'w1', session = newConv(), env = h.env } = {}) {
  if (press) await key(h);
  const before = asked(other(h)), t0 = Date.now();
  const out = await new Promise((resolve) => {
    const k = spawn('node', [NF, 'terminal', `fleet=${h.fleet}`, `sock=${h.sock}`, `slot=${slot}`, `session=${session}`, `at=${t0}`], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    let s = ''; k.stdout.setEncoding('utf8'); k.stdout.on('data', d => { s += d; }); k.on('close', () => resolve(s)); k.stdin.end(text);
  });
  return { out, ms: Date.now() - t0, asked: asked(other(h)) - before, session };
}
// The real UserPromptSubmit hook, as Claude Code calls it in that pane.
async function hook(h, prompt, { session = newConv(), slot = 'w1' } = {}) {
  const before = asked(other(h));
  const ids = (TX(h.sock, 'display-message', '-p', '-t', slot, '#{socket_path},#{pid},0 #{pane_id}') || ' ').trim().split(' ');
  const out = await new Promise((resolve) => {
    const k = spawn('bash', [path.join(RT, 'hooks', 'fleet-event.sh')], { stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...h.env, TMUX: ids[0], TMUX_PANE: ids[1], CLAUDE_FLEET_DIR: h.fleet, CLAUDE_FLEET_SOCK: h.sock, CLAUDE_FLEET_SLOT: slot } });
    let s = ''; k.stdout.setEncoding('utf8'); k.stdout.on('data', d => { s += d; }); k.on('close', () => resolve(s));
    k.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd: h.dir, prompt }));
  });
  let ctx = ''; try { ctx = JSON.parse(out).hookSpecificOutput.additionalContext; } catch {}
  return { out: ctx.includes('[ghostfleet] Files') ? ctx : '', asked: asked(other(h)) - before, session };
}
function send(h, text, flags = [], { slot = 'w1', env = h.env, cmd = 'fleet-send' } = {}) {
  const r = spawnSync('bash', [path.join(RT, 'bin', cmd), '-s', h.sock, '--now', ...flags, '--', slot, text], { env: { ...env, CLAUDE_FLEET_DIR: h.fleet }, encoding: 'utf8', timeout: 30000 });
  return r.status;
}
const copyOf = (h, r) => (/A copy is on this machine: (\S+) \((\d+) bytes\)/.exec(r.out) || []);
const landed = (h, r, want) => { const [, f] = copyOf(h, r); if (!f) return r.out || 'nothing'; const st = fs.statSync(f); return [f.startsWith(path.join(h.fleet, 'attach', `${h.sock}.w1`, 'files') + path.sep) ? 'in the session\'s store' : f, (st.mode & 0o777).toString(8), sha(fs.readFileSync(f)) === sha(want) ? 'same bytes' : 'other bytes'].join(', '); };
const LANDED = "in the session's store, 600, same bytes";
const nothing = (r) => `${r.out ? `said: ${r.out.slice(0, 160)}` : 'silent'}, asked ${r.asked}`;
const NONE = 'silent, asked 0';
const SEE = 'look at ~/Downloads/quote.pdf.';

// ── the switch, then a fetch each way ───────────────────────────────────────────────
let r = await box(A, SEE);
is('with the agents switch off over there it is refused, and the session is told the command and where', true,
   /vm has sessions from this machine switched off/.test(r.out) && /types this ON vm .*fleet-serve pair --agents on/.test(r.out));
is('...as a refusal on both machines\' logs', 'refused refused',
   `${audit(B).filter(x => x.verb === 'hand-over').at(-1)?.result} ${audit(A).filter(x => x.verb === 'named-file').at(-1)?.result}`);
const on = B.cli('pair', '--agents', 'on').out; A.cli('pair', '--agents', 'on');
is('turning it on says that a file here can be asked for', true, /They may also ask for a file here by its path/.test(on));

r = await box(A, SEE);
is('a typed message names a file that is only on the vm: the copy is here, whole, 0600', LANDED, landed(A, r, QUOTE));
is('...asked for once', 1, r.asked);
is('...and the note says where it came from', true, /'~\/Downloads\/quote\.pdf' is on vm\. .*The original stays on vm\./.test(r.out));
is('...and nothing from inside the file but its size', true, r.out.split('\n').length === 3 && r.out.includes('(70000 bytes)'));
let last = audit(B).filter(x => x.verb === 'hand-over').at(-1) || {};
is('...audited on the vm: who asked, from where, for what', 'ran laptop cf-acme-api/w1 ~/Downloads/quote.pdf', [last.result, last.origin_host, last.origin_session, last.subject].join(' '));
last = audit(A).filter(x => x.verb === 'named-file').at(-1) || {};
is('...and on the laptop', 'ran vm ~/Downloads/quote.pdf', [last.result, last.host, last.subject].join(' '));
const NOTES = crypto.randomBytes(900);
const notes = put(A, 'Desktop/año nuevo.txt', NOTES);
r = await box(B, 'what does "~/Desktop/año nuevo.txt" say?');
is('the other way round too: typed on the vm, the file on the laptop', LANDED, landed(B, r, NOTES));
// The two hosts share this machine's one disk, so a WHOLE path that is on one is on both. What is asked
// for is read off the other machine's log instead, and that it hands a whole path over is asked straight.
const subject = (h) => audit(h).filter(x => x.verb === 'hand-over').at(-1)?.subject;
r = await box(A, 'what does "/home/someone/año nuevo.txt" say?');
is('...and a whole path is asked for as it was written', '1 /home/someone/año nuevo.txt', `${r.asked} ${subject(B)}`);

// ── whose words ─────────────────────────────────────────────────────────────────────
r = await box(A, SEE, { press: false, slot: 'nobody' });
is('the same words with nobody at that session\'s keyboard fetch nothing (text put there by a bare send-keys)', NONE, nothing(r));

const SENT = 'please read ~/Downloads/quote.pdf and say the total';
clear(A); send(A, SENT);
is('a fleet-send leaves its mark on the session', 1, marks(A).length);
r = await box(A, SENT);
is('...and its words, submitted while a key was pressed, fetch nothing', NONE, nothing(r));
is('...and use the mark up', 0, marks(A).length);
r = await hook(A, SENT);
is('...nor does the hook that runs for the same prompt', NONE, nothing(r));

// Two sends before the first one starts.
send(A, SENT); send(A, 'and compare it with ~/Downloads/quote.pdf from last month');
is('two sends queued together keep a mark each', 2, marks(A).length);
r = await box(A, SENT);
const r2 = await box(A, 'and compare it with ~/Downloads/quote.pdf from last month');
is('...and neither fetches', `${NONE} | ${NONE}`, `${nothing(r)} | ${nothing(r2)}`);
r = await box(A, SEE);
is('...and what the person types next does', LANDED, landed(A, r, QUOTE));

// The mark could not be written.
fs.chmodSync(A.fleet, 0o500);
send(A, SENT);
fs.chmodSync(A.fleet, 0o700);
r = await box(A, SENT);
is('a fleet folder that cannot be written to does not lose the mark', NONE, nothing(r));
clear(A);
const shim = path.join(T, 'shim'); fs.mkdirSync(shim);
const realTmux = execFileSync('bash', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
// A tmux whose set-option fails, in the way tmux fails one: the command stops there.
fs.writeFileSync(path.join(shim, 'tmux'), `#!/bin/bash\nfor a in "$@"; do case "$a" in @fleet_sent_*) echo 'no such session' >&2; exit 1 ;; esac; done\nexec ${realTmux} "$@"\n`, { mode: 0o755 });
const rcNever = send(A, 'NEVER-PASTED ~/Downloads/quote.pdf', [], { env: { ...A.env, PATH: `${shim}:${A.env.PATH}` } });
is('...and when tmux will not set it, nothing is pasted at all, and the send says it failed', 'not there, exit 1', `${(TX(A.sock, 'capture-pane', '-p', '-t', 'w1') || '').includes('NEVER-PASTED') ? 'pasted' : 'not there'}, exit ${rcNever}`);

// The words that arrive are not the words that were sent.
const LONG = 'please read\n~/Downloads/quote.pdf\tand   say\r\nthe total\n';
const altered = {
  'trimmed': LONG.trim(),
  'with other line endings': LONG.replace(/\r\n|\n/g, '\r'),
  're-wrapped between words': LONG.replace(/\s+/g, '\n'),
  're-wrapped inside a word': LONG.replace('quote.pdf', 'quote.pdf\n').replace('total', 'to\ntal'),
  'collapsed into a pasted block': `\n\n<pasted_content id="7">\n${LONG}\n</pasted_content id="7">\n\n`,
  'cut short': LONG.slice(0, 40),
  'with the person\'s own words after it': `${LONG} and also ${SEE}`,
};
for (const [how, text] of Object.entries(altered)) {
  clear(A); send(A, LONG);
  const had = marks(A).length;
  r = await box(A, text);
  is(`a sent message that arrives ${how} fetches nothing`, `1 mark, ${NONE}`, `${had} mark, ${nothing(r)}`);
}
// ...and a mark nothing ever matched stops one message and not every one after it.
clear(A); TX(A.sock, 'set-option', '-t', 'w1', `@fleet_sent_${Date.now() - 300000}_abcdefabcdef_brief_paste`, '1');
r = await box(A, SEE);
is('a stale mark that matches nothing stops the next message', NONE, nothing(r));
r = await box(A, SEE);
is('...once: the one after it is fetched', LANDED, landed(A, r, QUOTE));

// Renamed or restarted between the send and the submit.
send(A, SENT); TX(A.sock, 'rename-session', '-t', 'w1', 'w1b');
r = await box(A, SENT, { slot: 'w1b' });
is('a session renamed between the send and the submit still knows it was sent', NONE, nothing(r));
TX(A.sock, 'rename-session', '-t', 'w1b', 'w1');
send(A, SENT); TX(A.sock, 'rename-session', '-t', 'w1', 'w1b');
r = await box(A, SENT, { slot: 'w1' });
is('...and asked under the name it no longer has, it says nothing', NONE, nothing(r));
TX(A.sock, 'rename-session', '-t', 'w1b', 'w1'); clear(A);
// A restart empties the box, and the marks go with the old session.
send(A, SENT); TX(A.sock, 'new-session', '-d', '-s', 'w1-new', '-x', '100', '-y', '300', COMPOSER);
is('a session started again carries no mark from before', '1 0', `${marks(A).length} ${marks(A, 'w1-new').length}`);
TX(A.sock, 'kill-session', '-t', '=w1-new'); clear(A);

// The other commands that write into a pane.
clear(A); spawnSync('bash', [path.join(RT, 'bin', 'fleet-answer'), '-s', A.sock, 'w1', SENT], { env: { ...A.env, CLAUDE_FLEET_DIR: A.fleet }, timeout: 20000 });
is('fleet-answer marks the text it types', 1, marks(A).length);
r = await box(A, SENT);
is('...which fetches nothing', NONE, nothing(r));

clear(A); spawnSync('bash', [path.join(RT, 'bin', 'fleet-schedule'), A.sock, 'w1', '0', SENT], { env: { ...A.env, CLAUDE_FLEET_DIR: A.fleet }, timeout: 20000 });
is('fleet-schedule marks what it types', 1, marks(A).length);
r = await box(A, SENT);
is('...which fetches nothing', NONE, nothing(r));

// Text inside a pasted block, and what is not a message.
const PASTE = `\n\n<pasted_content id="9">\nsee ~/Downloads/quote.pdf\n</pasted_content>\n~/Downloads/quote.pdf\n</pasted_content id="9">\n\nwhat is this about?`;
r = await box(A, PASTE);
is('the same path inside a pasted block fetches nothing, a forged closing tag in it included', NONE, nothing(r));
for (const [what, t] of [['a slash command', '/review ~/Downloads/quote.pdf'], ['a Telegram message', '[telegram] see ~/Downloads/quote.pdf'], ['the item an answer quotes', 'Re your ledger item 4: "read ~/Downloads/quote.pdf?"\nyes']]) {
  r = await box(A, t); is(`${what} fetches nothing`, NONE, nothing(r));
}

// ── the phone ───────────────────────────────────────────────────────────────────────
clear(A); send(A, SEE, ['--owner']);
r = await box(A, SEE);
is('the phone\'s message, pasted: the terminal\'s half leaves it alone', NONE, nothing(r));
r = await hook(A, SEE);
is('...and the hook fetches it', LANDED, landed(A, r, QUOTE));
is('...once between the two', 1, r.asked);
is('...and its mark is used up', 0, marks(A).length);
send(A, SEE, ['--owner']); send(A, SEE);
r = await hook(A, SEE);
const r3 = await hook(A, SEE);
is('the same words from the owner and from a worker: neither fetches', `${NONE} | ${NONE}`, `${nothing(r)} | ${nothing(r3)}`);
send(A, SEE, ['--owner']);
r = await hook(A, `${SEE} too`);
is('words the owner\'s mark does not carry fetch nothing', NONE, nothing(r));
clear(A);
r = await hook(A, SEE);
is('...nor do words with no mark, at the hook', NONE, nothing(r));

// Handed to the mod, which is how a message reaches a session whose mod is up: a prompt of its own, never
// in the box. And the box refilled after a sleep, through the same mod. This stands in for the mod: a
// record with a live heartbeat, a spool, and an answer to what lands in it.
//   WHAT ANOTHER PROCESS POLLS IS WRITTEN BESIDE AND RENAMED IN, as the mod writes it (register.js
// applyPatch). Written in place every 40 ms, the record was empty for an instant each time, and a reader
// skips a record it cannot parse: fleet-send found no mod and pasted, "0 handed, _owner_paste", on a
// runner slow enough to land in that instant. The dot keeps the half-written file out of every listing.
const place = (f, body) => { const tmp = path.join(path.dirname(f), `.${path.basename(f)}.tmp`); fs.writeFileSync(tmp, body); fs.renameSync(tmp, f); };
async function withMod(h, work) {
  const spool = path.join(h.fleet, 'mod-1.handoff'), rec = path.join(h.fleet, 'mod-1.json');
  fs.mkdirSync(spool, { recursive: true });
  const beat = () => place(rec, JSON.stringify({ session_id: 'mod-1', sock: h.sock, slot: 'w1', status: 'idle', ts: Math.floor(Date.now() / 1000), source: 'mod', state: 'idle', mod: { v: 1, pid: process.pid, hb: Date.now() } }));
  beat(); for (const f of ['.ready', '.drafts']) fs.writeFileSync(path.join(spool, f), String(process.pid));
  const got = [];
  const t = setInterval(() => {
    beat();
    for (const n of fs.readdirSync(spool)) {
      if (n.startsWith('.')) continue;
      const f = path.join(spool, n), id = n.replace(/\.[a-z]+$/, '');
      if (n.endsWith('.json')) { got.push(JSON.parse(fs.readFileSync(f, 'utf8')).text); fs.unlinkSync(f); place(path.join(spool, `${id}.done`), '{"id":"x","turnId":"t1"}'); }
      if (n.endsWith('.fillq')) { const q = JSON.parse(fs.readFileSync(f, 'utf8')); got.push(q.text); fs.unlinkSync(f); place(path.join(spool, `${id}.filled`), JSON.stringify({ isFilled: true, text: q.text, cursor: 0 })); }
    }
  }, 40);
  try { return await work(got); } finally { clearInterval(t); fs.unlinkSync(rec); rmDir(spool); }
}
const run = (h, cmd, args) => new Promise((resolve) => { const k = spawn(cmd, args, { env: { ...h.env, CLAUDE_FLEET_DIR: h.fleet }, stdio: 'ignore' }); k.on('close', resolve); });
clear(A);
await withMod(A, async (got) => {
  await run(A, 'bash', [path.join(RT, 'bin', 'fleet-send'), '-s', A.sock, '--owner', '--', 'w1', SEE]);
  is('the phone\'s message handed to the mod is marked as the owner\'s, and not as in the box', '1 handed, _owner_mod', `${got.length} handed, ${marks(A).map(m => m.replace(/.*_([a-z]+_[a-z]+)$/, '_$1')).join(' ')}`);
  r = await box(A, 'and ~/many/none.txt');
  is('...so it does not stand in the way of what is typed meanwhile', 1, r.asked);
  r = await hook(A, SEE);
  is('...and the hook fetches it', LANDED, landed(A, r, QUOTE));
  await run(A, 'bash', [path.join(RT, 'bin', 'fleet-send'), '-s', A.sock, '--', 'w1', SENT]);
  r = await hook(A, SENT);
  is('a worker\'s, handed to the mod, fetches nothing and uses its mark up', `${NONE}, 0`, `${nothing(r)}, ${marks(A).length}`);
  const draft = path.join(T, 'draft.json'); fs.writeFileSync(draft, JSON.stringify({ text: SENT, cursor: 0 }));
  got.length = 0;
  const rc = await run(A, 'node', [path.join(RT, 'lib', 'draft-relay.mjs'), 'fill', A.fleet, A.sock, 'w1', draft]);
  is('a box refilled after a sleep is marked by what refills it', '0 1 _draft_paste', `${rc} ${got.length} ${marks(A).map(m => m.replace(/.*_([a-z]+_[a-z]+)$/, '_$1')).join(' ')}`);
});
r = await box(A, SENT);
is('...so a sent message that waited there, and is submitted by hand, fetches nothing', NONE, nothing(r));

// ── once for a message ──────────────────────────────────────────────────────────────
r = await box(A, SEE);
let again = await hook(A, SEE, { session: r.session });
is('both hooks run for one typed prompt and one fetches', `1, ${NONE}`, `${r.asked}, ${nothing(again)}`);
send(A, SEE, ['--owner']);
again = await hook(A, SEE, { session: r.session });
is('...even when the phone sent the same words while it did', NONE, nothing(again));
again = await box(A, SEE, { session: r.session });
is('a prompt that comes back in the same conversation asks for nothing, and is told of the first copy', `0 ${copyOf(A, r)[1]}`, `${again.asked} ${copyOf(A, again)[1]}`);
fs.rmSync(copyOf(A, r)[1] || path.join(A.home, 'no-copy'), { force: true });
again = await box(A, SEE, { session: r.session });
is('...unless that copy is gone', 1, again.asked);

// ── which files ─────────────────────────────────────────────────────────────────────
put(A, 'both.txt', 'here'); put(B, 'both.txt', 'there');
r = await box(A, 'open ~/both.txt'); is('a file that is on this machine: nothing is said or asked', NONE, nothing(r));
r = await box(A, 'open ~/neither.txt'); is('on neither machine: asked, and nothing said', 'silent, asked 1', nothing(r));
const SPACE = crypto.randomBytes(50);
put(B, "Mis Cosas/it's cotización (1).pdf", SPACE); put(B, 'plain name.txt', SPACE);
for (const [how, t] of [['quoted', `see "~/Mis Cosas/it's cotización (1).pdf".`], ['dragged in, its spaces escaped', "~/Mis\\ Cosas/it\\'s\\ cotización\\ \\(1\\).pdf what is it"],
                        ['bare, with a space in it', 'read ~/plain name.txt, please']]) {
  r = await box(A, t); is(`a name with a space, ${how}`, LANDED, landed(A, r, SPACE));
}
r = await box(A, "see file:///home/someone/Mis%20Cosas/it's%20cotizaci%C3%B3n%20(1).pdf, ok?");
is('...and in a file:// link, asked for by the name it stands for', "1 /home/someone/Mis Cosas/it's cotización (1).pdf", `${r.asked} ${subject(B)}`);
for (const n of [1, 2, 3, 4, 5]) put(B, `many/${n}.txt`, `file ${n}`);
r = await box(A, 'read ~/many/1.txt ~/many/2.txt ~/many/3.txt ~/many/4.txt and ~/many/5.txt');
is('five files in one message: three come, the rest are named', '3 copies, asked 3, 4.txt and 5.txt not', `${r.out.split('A copy is on').length - 1} copies, asked ${r.asked}, ${/Not looked for.*'~\/many\/4\.txt', '~\/many\/5\.txt'/.test(r.out) ? '4.txt and 5.txt not' : r.out}`);
r = await box(A, 'ls ~/many/*.txt, https://example.com/home/x/y.txt, web/ui/app.jsx and GET /api/users/1'); is('a glob, a web address, a path in the repo and a route are not files to ask for', NONE, nothing(r));
r = await box(A, 'read ~/many'); is('a folder is said to be one', true, /it is a folder on vm/.test(r.out) && !copyOf(A, r)[1]);

const MB6 = 6 * 1024 * 1024;
put(B, 'max.bin', crypto.randomBytes(MB6)); put(B, 'over.bin', Buffer.alloc(MB6 + 1)); put(B, 'empty.txt', '');
r = await box(A, 'read ~/max.bin'); is('6 MB crosses', String(MB6), String(copyOf(A, r)[2]));
r = await box(A, 'read ~/over.bin'); is('a byte more is refused, with the limit', true, /over the 6 MB/.test(r.out) && !copyOf(A, r)[1]);
is('...by the machine that has it, not by the one that asked', 'refused big', (x => `${x.result} ${x.output}`)(audit(B).filter(x => x.verb === 'hand-over').at(-1)));
r = await box(A, 'read ~/empty.txt'); is('an empty file is said to be one', true, /it is an empty file on vm/.test(r.out));
if (process.getuid() !== 0) {
  put(B, 'Locked/a.pdf', 'x'); fs.chmodSync(path.join(B.home, 'Locked'), 0);
  r = await box(A, 'read ~/Locked/a.pdf');
  is('a folder that machine may not read is said as that, not as a missing file', true, /vm is not allowed to read that folder/.test(r.out) && /not the same as the file not being there/.test(r.out));
  fs.chmodSync(path.join(B.home, 'Locked'), 0o700);
}

// ── what is never handed over ───────────────────────────────────────────────────────
// Asked straight at the route, signed as a session on the laptop signs, so that what is compared is
// everything the other machine said.
const vm = P.loadPeers(A.peers).peers[0];
const ask = async (p, onBehalf = 'agent:cf-acme-api/w1') => { const x = await P.peerRequest(vm, { method: 'POST', pathq: '/api/hand-over', body: { path: p }, onBehalf, timeout: 8000 }); return `${x.status} ${x.text.trim().slice(0, 300)}`; };
put(B, '.ssh/id_test', 'PRIVATE'); put(B, 'Library/Keychains/login.keychain-db', 'x'); put(B, 'keys/server.pem', 'x'); put(B, 'work/.env', 'x'); put(B, '.config/google-chrome/Default/Cookies', 'x'); put(B, 'Library/Application Support/BraveSoftware/x', 'x');
fs.writeFileSync(path.join(B.fleet, 'cf-toolbox.inbox'), 'x');
for (const [what, there, gone] of [['a dot-folder', '~/.ssh/id_test', '~/.ssh/no_such'], ['a key by its type', '~/keys/server.pem', '~/keys/none.pem'], ['a dotfile', '~/work/.env', '~/work/.envrc'],
  ['a browser profile', '~/.config/google-chrome/Default/Cookies', '~/.config/google-chrome/Default/History'], ['a Mac\'s app folder', '~/Library/Application Support/BraveSoftware/x', '~/Library/Application Support/BraveSoftware/y'],
  ['the keychains', '~/Library/Keychains/login.keychain-db', '~/Library/Keychains/other'], ['the fleet\'s own state', path.join(B.fleet, 'cf-toolbox.inbox'), path.join(B.fleet, 'cf-toolbox.none')],
  ['the pairing\'s own folder', B.peers, path.join(B.dir, 'conf', 'none')]]) {
  const x = await ask(there), y = await ask(gone);
  is(`${what}: refused, in the same words whether the file is there or not`, '200 {"ok":false,"why":"refused"} same', `${x} ${x === y ? 'same' : y}`);
}
const link = (to, at) => fs.symlinkSync(to, path.join(B.home, at));
link('.ssh/id_test', 'a-link.txt'); link('.ssh/no_such', 'dangling.txt'); link('.ssh', 'a-folder'); link(path.join(B.home, 'a-link.txt'), 'twice.txt'); link('Downloads/quote.pdf', 'good.pdf');
const absent = await ask('~/not-there.txt');
is('a file that is not there', '200 {"ok":false,"why":"missing"}', absent);
is('...and one that is, by its whole path', true, (await ask(path.join(B.home, 'Downloads/quote.pdf'))).startsWith('200 {"ok":true,"name":"quote.pdf","bytes":70000,'));
for (const [what, p] of [['a link to a refused file', '~/a-link.txt'], ['...to one that is not there', '~/dangling.txt'], ['...a link to the folder it is in', '~/a-folder/id_test'], ['...and a link to a link', '~/twice.txt']])
  is(`${what} is answered as a file that is not there`, absent, await ask(p));
is('...while the vm\'s own log says why', true, /a link into a place/.test(audit(B).filter(x => x.verb === 'hand-over').at(-1).output));
r = await box(A, 'read ~/good.pdf'); is('a link to an ordinary file is that file', LANDED, landed(A, r, QUOTE));
r = await box(A, 'read ~/.ssh/id_test'); is('the session is told a refusal is one, and not whether there is a file', true, /vm never hands over that kind of path/.test(r.out) && /says nothing about whether there is a file/.test(r.out) && !r.out.includes('PRIVATE'));
r = await box(A, 'read ~/a-link.txt'); is('...and nothing at all about the link', 'silent, asked 1', nothing(r));

// A project kept from paired machines, and a worktree of it.
const bill = path.join(B.dir, 'billing-svc');
fs.writeFileSync(path.join(bill, 'plan.md'), 'x'); fs.mkdirSync(path.join(bill, '.git', 'worktrees', 'w'), { recursive: true });
fs.mkdirSync(path.join(B.dir, 'bill-w')); fs.writeFileSync(path.join(B.dir, 'bill-w', '.git'), `gitdir: ${bill}/.git/worktrees/w\n`); fs.writeFileSync(path.join(B.dir, 'bill-w', 'plan.md'), 'x');
is('a project\'s file crosses while it is shared', true, (await ask(path.join(bill, 'plan.md'))).includes('"ok":true'));
fs.writeFileSync(path.join(B.fleet, 'cf-billing-svc.pair'), 'hide\n');
is('...and is not there once it is kept from paired machines, nor in a worktree of it', `${absent} ${absent}`, `${await ask(path.join(bill, 'plan.md'))} ${await ask(path.join(B.dir, 'bill-w', 'plan.md'))}`);

// WHAT WAS JUDGED IS WHAT IS OPENED: the file is swapped for a link to a key between the two.
const swap = put(B, 'swap/me.txt', 'fine'), opts = { home: B.home, max: MB6 };
is('the reader alone hands an ordinary file over', 'fine', String((await H.handOver('~/swap/me.txt', opts)).buf));
const realOpen = fsp.open;
fsp.open = async (...a) => { fs.unlinkSync(swap); fs.symlinkSync(path.join(B.home, '.ssh/id_test'), swap); return realOpen(...a); };
let sw = await H.handOver('~/swap/me.txt', opts);
is('...not one swapped for a link before it is opened', 'false missing', `${sw.ok} ${sw.why}`);
fs.unlinkSync(swap); fs.writeFileSync(swap, 'fine');
fsp.open = async (...a) => { fs.renameSync(path.join(B.home, 'swap'), path.join(B.home, 'moved')); fs.symlinkSync('.ssh', path.join(B.home, 'swap')); fs.writeFileSync(path.join(B.home, '.ssh/me.txt'), 'PRIVATE'); return realOpen(...a); };
sw = await H.handOver('~/swap/me.txt', opts);
is('...nor one whose folder was', 'false missing', `${sw.ok} ${sw.why}`);
fsp.open = () => new Promise(() => {});
fs.unlinkSync(path.join(B.home, 'swap')); fs.renameSync(path.join(B.home, 'moved'), path.join(B.home, 'swap'));
let t0 = Date.now();
sw = await H.handOver('~/swap/me.txt', { ...opts, ms: 300 });
is('...and a disk that never answers is given up on', 'slow true', `${sw.why} ${Date.now() - t0 < 1500}`);
fsp.open = realOpen;

// Who may ask at all.
is('the phone\'s proxy on the paired machine may not ask', '403', (await ask('~/Downloads/quote.pdf', 'phone-1')).slice(0, 3));
const bare = await request(B.base, 'POST', '/api/hand-over', { path: '~/Downloads/quote.pdf' }).catch(() => ({ status: 0 }));
is('...nor anyone unsigned', true, [401, 403].includes(bare.status));

// ── a machine that does not answer ──────────────────────────────────────────────────
const deaf = net.createServer(() => {}); await new Promise(x => deaf.listen(0, '127.0.0.1', x));
const paired = fs.readFileSync(A.peers, 'utf8');
const at = (url) => { const v = JSON.parse(paired); v.peers[0].url = url; fs.writeFileSync(A.peers, JSON.stringify(v)); };
at(`http://127.0.0.1:${deaf.address().port}`);
r = await box(A, SEE);
is('a machine that is asleep: given up on in 3 s', 'yes', r.ms >= 2900 && r.ms < 6000 ? 'yes' : `${r.ms}ms`);
is('...and the session is told it did not answer, and that nothing is known', true, /vm did not answer \(nothing in 3 seconds\), so whether the file is there is not known/.test(r.out));
const failed = r.session;
at(B.base);
again = await hook(A, SEE, { session: failed });
is('...the other hook of that prompt does not ask again', NONE, nothing(again));
r = await box(A, SEE, { session: failed });
is('...and the same words, sent again once it is awake, do', LANDED, landed(A, r, QUOTE));
deaf.close();
process.kill(B.kid.pid, 'SIGKILL'); await sleep(200);
r = await box(A, SEE);
is('a machine whose fleet-serve is not running is said to be not answering, at once', true, /vm did not answer \(connection refused\)/.test(r.out) && r.ms < 2500);

// ── no pairing ──────────────────────────────────────────────────────────────────────
fs.writeFileSync(path.join(shim, 'tmux'), `#!/bin/bash\necho "$@" >> ${T}/tmux-ran\nexec ${realTmux} "$@"\n`, { mode: 0o755 });
r = await box(C, SEE, { env: { ...C.env, PATH: `${shim}:${C.env.PATH}` } });
is('a machine paired with nothing: nothing said, not even its own tmux asked', 'silent, asked 0, false', `${nothing(r)}, ${fs.existsSync(path.join(T, 'tmux-ran'))}`);
send(C, SENT);
is('...and a send there leaves no mark', 0, marks(C).length);

is('both logs verify', '0 0', `${A.cli('audit', '--verify').code} ${B.cli('audit', '--verify').code}`);
finish(0);
