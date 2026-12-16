#!/usr/bin/env node
// pair-tools-check — a session's fleet tools, aimed at the PAIRED machine (mcp/fleet-remote.mjs).
//
//     node test/helpers/pair-tools-check.mjs [root]     # "name <US> want <US> got" rows
//
// `root` is a checkout whose bin/, mcp/, lib/ and mods/ are run; it defaults to this one. Pointed
// at a `git archive` of a tree without the feature, the rows about it go red for their own reasons
// (an address is an unknown project, nothing crosses, nothing is audited) rather than because the
// harness broke.
//
// THE ASK: the master on one machine works the other. Two fleet-serves on loopback, paired
// exactly as `fleet-serve pair` pairs them, each its own HOME, serve.json, pairing file, audit log
// and port. The CALLING side is the real stdio MCP server (mcp/fleet-mcp.mjs) run as a lead
// session on the laptop would run it: the laptop's environment, and a $TMUX naming its fleet and
// a slot naming the session. Nothing about the call is faked on the way: the tool process reads
// the pairing secret itself, signs, and the vm's daemon decides.
//
// TWO HOSTS: a (the laptop: acme-api) and b (the vm: acme-api, toolbox, and billing-svc hidden
// from paired machines). acme-api is on BOTH, which is what "a bare name is this machine" has to
// survive. The fleet commands are stubs that write their argv into that host's own file — a send
// also types into a REAL tmux pane, a spawn opens a real session on that fleet's server, a list
// lists that server — so "the send landed on the vm" is a line on the vm's screen and its absence
// from the laptop's file. fleet-inbox is the REAL one, because what is asserted about it is the
// "seen" mark it keeps.
//
// The daemons and MCP servers are this script's children, killed by the pids it captured — never
// by pattern — and the tmux servers live under the run's own $TMUX_TMPDIR.
import './reap.mjs';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from './serve-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const kids = [];
const T = fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'pair-tools.'));
if (!process.env.TMUX_TMPDIR) { process.env.TMUX_TMPDIR = path.join(T, 'tx'); fs.mkdirSync(process.env.TMUX_TMPDIR, { mode: 0o700 }); }
const TX = (sock, ...a) => { try { return execFileSync('tmux', ['-f', '/dev/null', '-L', sock, ...a], { encoding: 'utf8', env: { ...process.env, TMUX: '' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }); } catch { return null; } };
const SOCKS = ['cf-toolbox', 'cf-billing-svc', 'cf-acme-api'];
function finish(code = 0) {
  for (const k of kids) { try { process.kill(k.pid, 'SIGKILL'); } catch {} }
  for (const s of SOCKS) TX(s, 'kill-server');
  console.log(rows.join('\n'));
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); finish(1); });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

// ── one runtime, both hosts ─────────────────────────────────────────────────────────
const RT = path.join(T, 'rt');
for (const d of ['bin', 'mcp', 'lib']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
fs.mkdirSync(path.join(RT, 'mods', 'ghostfleet'), { recursive: true });
fs.cpSync(path.join(SRC, 'mods', 'ghostfleet', 'hooks'), path.join(RT, 'mods', 'ghostfleet', 'hooks'), { recursive: true });
// Every stub logs `<name> [arg]… {scope= root=}` into its host's file, then does what the real
// command would do to the one thing a row looks at.
const stub = (act = '') => `#!/bin/sh
printf '%s' "$(basename "$0")" >> "$MH_RAN"
for a in "$@"; do printf ' [%s]' "$a" >> "$MH_RAN"; done
printf ' {scope=%s root=%s}\\n' "\${CLAUDE_FLEET_SCOPE:-}" "\${CLAUDE_FLEET_ROOT:-}" >> "$MH_RAN"
${act}
echo "STUB $(basename "$0") ok on $MH_HOST"
`;
const W = (name, body) => fs.writeFileSync(path.join(RT, 'bin', name), body, { mode: 0o755 });
// A send TYPES into the session's pane, as the real one does: its arguments end in
// \`-- <session> <prompt>\`.
W('fleet-send', stub(`if [ -n "\${CLAUDE_FLEET_SOCK:-}" ]; then
  while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
  [ "\${1:-}" = -- ] && shift
  [ $# -ge 2 ] && tmux -f /dev/null -L "$CLAUDE_FLEET_SOCK" has-session -t "=$1" 2>/dev/null && tmux -f /dev/null -L "$CLAUDE_FLEET_SOCK" send-keys -t "$1" -l "$2"
fi`));
// A spawn opens a session named after the worker on the project's own fleet server.
W('fleet-spawn', stub(`[ -n "\${CLAUDE_FLEET_SOCK:-}" ] && [ -n "\${1:-}" ] && tmux -f /dev/null -L "$CLAUDE_FLEET_SOCK" new-session -d -s "$1" -x 80 -y 10 "printf 'worker $1 up on $MH_HOST\\\\n'; exec cat"`));
// A list is the fleet server's own sessions.
W('fleet-list', stub(`[ "\${1:-}" = -s ] && tmux -f /dev/null -L "$2" list-sessions -F 'session #{session_name}' 2>/dev/null`));
W('fleet-read', stub(`echo "last message on $MH_HOST: the worker is halfway"`));
for (const c of ['fleet-pause', 'fleet-resume', 'fleet-stop', 'fleet-rename', 'fleet-worktrees', 'fleet-answer', 'fleet-clean', 'fleet-hibernate']) W(c, stub());
W('fleet-grid.mjs', `#!/usr/bin/env node
if (process.argv.includes('--json')) process.stdout.write(JSON.stringify({ project: process.env.CLAUDE_FLEET_SCOPE || '', cards: [], counts: {}, free_worktrees: [] }) + '\\n', () => process.exit(0));
else if (process.argv.includes('--checkouts')) process.stdout.write('{"roots":[],"checkouts":[]}\\n', () => process.exit(0));
else { process.stderr.write('stub grid: refusing to be interactive\\n'); process.exit(2); }
`);

// ── the two hosts ───────────────────────────────────────────────────────────────────
async function host(id, projects) {
  const dir = path.join(T, id), home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.config', 'ghostfleet'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config/ghostfleet/local-trust'), 'off\n');
  fs.mkdirSync(path.join(home, '.claude', 'fleet'), { recursive: true });
  const lines = [];
  for (const [name, prof] of projects) { fs.mkdirSync(path.join(dir, name), { recursive: true }); lines.push(`${name}\t${path.join(dir, name)}\t${prof}`); }
  fs.writeFileSync(path.join(home, '.config', 'ghostfleet', 'projects'), lines.join('\n') + '\n');
  const port = await freePort();
  const h = { id, dir, home, port, base: `http://localhost:${port}`, ran: path.join(dir, 'ran'), log: path.join(dir, 'log'),
              fleet: path.join(home, '.claude', 'fleet'),
              cfg: path.join(dir, 'serve.json'), audit: path.join(dir, 'audit.jsonl'), peers: path.join(dir, 'serve-peers.json') };
  h.env = { ...process.env, HOME: home, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: h.cfg,
            GHOSTFLEET_SERVE_AUDIT: h.audit, MH_RAN: h.ran, MH_HOST: id, CLAUDE_FLEET_NOTIFIER: 'off' };
  for (const k of ['CLAUDE_FLEET_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_FLEET_SOCK', 'CLAUDE_FLEET_SLOT', 'CLAUDE_FLEET_SCOPE', 'CLAUDE_FLEET_ROOT', 'TMUX_PANE']) delete h.env[k];
  fs.writeFileSync(h.ran, '');
  h.cli = (...args) => { try { return { code: 0, out: execFileSync('node', [path.join(RT, 'bin', 'fleet-serve.mjs'), ...args], { env: h.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }) }; }
                          catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }; } };
  h.cli('init', '--bind', '127.0.0.1', '--port', String(port));
  const c = JSON.parse(fs.readFileSync(h.cfg, 'utf8'));
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(h.cfg, JSON.stringify(c, null, 2));
  return h;
}
async function start(h) {
  const k = spawn('node', [`--title=ghostfleet-test:${process.env.TMUX_TMPDIR || T}/fleet-serve.mjs`, path.join(RT, 'bin', 'fleet-serve.mjs')],
                  { env: h.env, stdio: ['ignore', fs.openSync(h.log, 'a'), fs.openSync(h.log, 'a')] });
  kids.push(k); h.kid = k;
  if (process.env.TMUX_TMPDIR) try { fs.appendFileSync(path.join(process.env.TMUX_TMPDIR, 'serve.pids'), `${k.pid}\n`); } catch {}
  for (let i = 0; i < 80; i++) {
    const r = await request(h.base, 'GET', '/healthz').catch(() => null);
    if (r && r.status === 200) return true;
    if (k.exitCode !== null) break;
    await sleep(100);
  }
  return false;
}
const A = await host('a', [['acme-api', 'work']]);
const B = await host('b', [['acme-api', 'work'], ['toolbox', 'work'], ['billing-svc', 'work']]);
if (!(await start(A)) || !(await start(B))) {
  is('both daemons come up', 'up', `down: ${fs.readFileSync(A.log, 'utf8').slice(0, 200)} | ${fs.readFileSync(B.log, 'utf8').slice(0, 200)}`);
  finish(1);
}
const audit = (h) => { try { return fs.readFileSync(h.audit, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const ranLines = (h, re) => fs.readFileSync(h.ran, 'utf8').split('\n').filter(l => re.test(l));
const clearRan = () => { fs.writeFileSync(A.ran, ''); fs.writeFileSync(B.ran, ''); };

// Paired exactly as the owner pairs them: the laptop prints a code, the vm joins with it.
let c = A.cli('pair', '--as', 'laptop');
const pcode = (c.out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
c = B.cli('pair', A.base, pcode, '--as', 'vm');
is('the two machines pair', 0, c.code);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const vmOnA = (readJson(A.peers).peers || [])[0] || {}, lapOnB = (readJson(B.peers).peers || [])[0] || {};
const SECRETS = [vmOnA.out, vmOnA.in, lapOnB.out, lapOnB.in].filter(Boolean);

// billing-svc is kept from paired machines, by the vm's own command for it.
c = (() => { try { return { code: 0, out: execFileSync('bash', [path.join(RT, 'bin', 'fleet-project'), 'set', 'billing-svc', 'pair', 'hide'], { env: B.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }) }; }
             catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }; } })();
if (!fs.existsSync(path.join(B.fleet, 'cf-billing-svc.pair'))) fs.writeFileSync(path.join(B.fleet, 'cf-billing-svc.pair'), 'hide\n');

// THE PANES on the vm: a worker in toolbox (shared) and one in billing-svc (hidden).
const PANES = { 'cf-toolbox': 'toolbox pane on the vm', 'cf-billing-svc': 'billing pane: hidden' };
for (const [sock, text] of Object.entries(PANES)) TX(sock, 'new-session', '-d', '-s', 'w1', '-x', '120', '-y', '12', `printf '%s\\n' '${text}'; exec cat`);
const screen = (sock, s = 'w1') => TX(sock, 'capture-pane', '-p', '-t', s) || '';
for (let i = 0; i < 30 && !Object.entries(PANES).every(([k, v]) => screen(k).includes(v)); i++) await sleep(100);
const waitFor = async (sock, text, s = 'w1') => { for (let i = 0; i < 30 && !screen(sock, s).includes(text); i++) await sleep(100); return screen(sock, s).includes(text); };
is('the vm has a live pane in a shared and in a hidden project', 'yes yes', Object.entries(PANES).map(([k, v]) => screen(k).includes(v) ? 'yes' : 'no').join(' '));

// The vm's inbox for toolbox: one done its own lead has not read yet.
fs.writeFileSync(path.join(B.fleet, 'cf-toolbox.inbox'), `${Math.floor(Date.now() / 1000) - 60}\tw1\tdone\tthe toolbox report is ready\n`);
const seenFile = path.join(B.fleet, 'cf-toolbox.inbox.seen');

// ── the lead sessions: the real stdio MCP server, as a session in a fleet runs it ─────────
// $TMUX names the fleet's socket and the slot names the session (fleet-dispatch self()), which
// is the identity that rides in the signature.
const transcript = [];
function lead(h, sock, sess = 'master') {
  const env = { ...h.env, TMUX: `${process.env.TMUX_TMPDIR}/${sock},1,`, CLAUDE_FLEET_SLOT: sess };
  const p = spawn('node', [path.join(RT, 'mcp', 'fleet-mcp.mjs')], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  kids.push(p);
  let buf = '', id = 1;
  const waiting = new Map();
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); }
    }
  });
  const call = (name, args = {}, timeout = 60000) => new Promise((resolve) => {
    const i = id++;
    const t = setTimeout(() => { waiting.delete(i); resolve({ isError: true, text: '(no answer in time)' }); }, timeout);
    waiting.set(i, (m) => {
      clearTimeout(t);
      const r = m.result || {};
      const out = { isError: !!r.isError, text: (r.content && r.content[0] && r.content[0].text) || JSON.stringify(m.error || m) };
      transcript.push(out.text);
      resolve(out);
    });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
  return { call, env };
}
const lapLead = lead(A, 'cf-acme-api');
const vmLead = lead(B, 'cf-toolbox');

// ── the merged project list ──────────────────────────────────────────────────────────
let o = await lapLead.call('fleet_projects');
const projRows = o.text.split('\n').slice(1).map(l => l.trim().split(/\s+/).slice(0, 2).join(' ')).filter(Boolean);
is('fleet_projects lists both machines, each row with its machine and the address the tools take',
   'acme-api laptop|acme-api@vm vm|toolbox@vm vm', projRows.join('|'));
is('...under a MACHINE column', true, /^PROJECT +MACHINE +PROFILE +FLEET +SESSIONS +PATH$/.test(o.text.split('\n')[0]));
is('...and a project the vm keeps from paired machines is not in it', false, o.text.includes('billing-svc'));

// ── a read of name@peer: no switch needed ───────────────────────────────────────────
clearRan();
o = await lapLead.call('fleet_read', { project: 'toolbox@vm', session: 'w1', n: 2 });
is('fleet_read toolbox@vm answers from the vm', 'ok', !o.isError && /last message on b: the worker is halfway/.test(o.text) ? 'ok' : o.text.slice(0, 300));
is('...labelled with the machine and the address', 'on vm (toolbox@vm):', o.text.split('\n')[0]);
is('...it ran on the vm, in toolbox, with the session and count asked for', 1, ranLines(B, /^fleet-read \[-s\] \[cf-toolbox\] \[w1\] \[2\] \{scope=toolbox /).length);
is('...and nothing ran on the laptop', 0, ranLines(A, /./).length);
// THE NAME ON BOTH MACHINES: acme-api@vm is the vm's acme-api, never the laptop's.
clearRan();
o = await lapLead.call('fleet_read', { project: 'acme-api@vm', session: 'w1' });
is('acme-api@vm reads the vm\'s acme-api, though the laptop has one too', 'b 0',
   `${(o.text.match(/last message on (\w+)/) || [])[1] || o.text.slice(0, 200)} ${ranLines(A, /./).length}`);
o = await lapLead.call('fleet_list', { project: 'toolbox@vm' });
is('fleet_list toolbox@vm lists the vm\'s fleet', true, !o.isError && /session w1/.test(o.text) && o.text.startsWith('on vm (toolbox@vm):'));

// ── a bare name is this machine — the vm has an acme-api too ─────────────────────────
clearRan();
o = await lapLead.call('fleet_list', { project: 'acme-api' });
is('a bare name still means this machine: fleet_list acme-api ran on the laptop', 1, ranLines(A, /^fleet-list \[-s\] \[cf-acme-api\] \{scope=acme-api /).length);
is('...and not on the vm', 0, ranLines(B, /./).length);
is('...and is not labelled as another machine\'s', false, /^on /.test(o.text));

// ── the switch is OFF by default: reads cross, acts do not ───────────────────────────
c = B.cli('pairs');
is('fleet-serve pairs on the vm: the laptop\'s sessions may read, not act', true, /^laptop\s+laptop\s+\S+\s+read\s/m.test(c.out));
clearRan();
const before = screen('cf-toolbox');
o = await lapLead.call('fleet_send', { project: 'toolbox@vm', session: 'w1', prompt: 'SWITCHED-OFF-SEND' });
is('switch off: a send to the vm is refused', true, o.isError);
is('...in words that name the switch, the machine to run it on and the pairing', true,
   /switched off/.test(o.text) && /fleet-serve pair --agents on laptop/.test(o.text) && /'vm' \(this machine\)/.test(o.text));
await sleep(300);
is('...and nothing reached the vm\'s pane', true, screen('cf-toolbox') === before && !screen('cf-toolbox').includes('SWITCHED-OFF-SEND'));
o = await lapLead.call('fleet_spawn', { project: 'toolbox@vm', name: 'w-off', prompt: 'never' });
is('switch off: a spawn is refused, naming the switch', true, o.isError && /fleet-serve pair --agents on laptop/.test(o.text));
o = await lapLead.call('fleet_interrupt', { project: 'toolbox@vm', session: 'w1' });
is('switch off: an interrupt is refused, naming the switch', true, o.isError && /fleet-serve pair --agents on laptop/.test(o.text));
is('...none of the three ran on the vm', 0, ranLines(B, /^fleet-(send|spawn|pause)/).length);
is('...and no worker was started there', null, TX('cf-toolbox', 'has-session', '-t', '=w-off'));
o = await lapLead.call('fleet_read', { project: 'toolbox@vm', session: 'w1' });
is('switch off: the read still works', true, !o.isError && /the worker is halfway/.test(o.text));
const refusedOnB = audit(B).filter(x => x.result === 'refused' && x.origin_session === 'cf-acme-api/master').map(x => x.verb).sort().join(' ');
is('the vm audits each refused act, with the session that asked', 'fleet_interrupt fleet_send fleet_spawn', refusedOnB);

// ── the switch, on the machine being acted on ────────────────────────────────────────
c = A.cli('pair', '--agents', 'maybe');
is('pair --agents takes on or off', 2, c.code);
c = B.cli('pair', '--agents', 'on');
is('pair --agents on, with one pairing, needs no host named', 0, c.code);
is('...and says what it allows', true, /sessions on 'laptop' may now send, interrupt and spawn on 'vm'/.test(c.out));
is('...stored on that pairing only', 'true undefined', `${(readJson(B.peers).peers || [])[0]?.agents} ${(readJson(A.peers).peers || [])[0]?.agents}`);
is('...and audited on the vm', 1, audit(B).filter(x => x.verb === 'pair_agents' && x.subject === 'laptop' && x.args?.agents === 'on').length);
is('fleet-serve pairs now says act', true, /^laptop\s+laptop\s+\S+\s+act\s/m.test(B.cli('pairs').out));

// ── a send that lands in the peer's pane ─────────────────────────────────────────────
clearRan();
o = await lapLead.call('fleet_send', { project: 'toolbox@vm', session: 'w1', prompt: 'please run the toolbox report', why: 'the laptop lead needs it' });
is('switch on: the send runs on the vm', true, !o.isError && o.text.startsWith('on vm (toolbox@vm):'));
is('...and lands in the vm\'s pane', true, await waitFor('cf-toolbox', 'please run the toolbox report'));
const sendLine = ranLines(B, /^fleet-send /)[0] || '';
is('...with its reason', true, /\[--why\] \[the laptop lead needs it\]/.test(sendLine));
is('...NOT marked as the owner speaking: a lead on the other machine wrote it', false, /\[--owner\]/.test(sendLine));
is('...and nothing ran on the laptop', 0, ranLines(A, /./).length);

// ── a spawn that starts a worker on the peer ─────────────────────────────────────────
clearRan();
o = await lapLead.call('fleet_spawn', { project: 'toolbox@vm', name: 'w2', prompt: 'audit the toolbox', why: 'asked from the laptop', kind: 'verify' });
is('switch on: a spawn runs on the vm', true, !o.isError && o.text.startsWith('on vm (toolbox@vm):'));
is('...in toolbox\'s own checkout, with no passkey', 1, ranLines(B, new RegExp(`^fleet-spawn \\[w2\\] \\[--kind\\] \\[verify\\] \\[--prompt\\] \\[audit the toolbox\\] \\[--why\\] \\[asked from the laptop\\] \\{scope=toolbox root=${B.dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/toolbox\\}`)).length);
is('...and the worker is up on the vm\'s fleet', true, await waitFor('cf-toolbox', 'worker w2 up on b', 'w2'));
o = await lapLead.call('fleet_list', { project: 'toolbox@vm' });
is('...where fleet_list toolbox@vm sees it', true, /session w2/.test(o.text));
is('the vm records why there was no passkey: the switch', 'agents-switch', (audit(B).filter(x => x.verb === 'fleet_spawn' && x.result === 'ran').pop() || {}).confirmed);
o = await lapLead.call('fleet_spawn', { project: 'toolbox@vm', name: 'w3', reuse: 'w1' });
is('choosing a folder does not cross: reuse is refused before anything is signed', true, o.isError && /'reuse' does not cross to vm/.test(o.text));

// ── interrupt ───────────────────────────────────────────────────────────────────────
clearRan();
o = await lapLead.call('fleet_interrupt', { project: 'toolbox@vm', session: 'w1' });
is('switch on: an interrupt runs on the vm', 1, ranLines(B, /^fleet-pause \[-s\] \[cf-toolbox\] \[--interrupt\] \[w1\] \{scope=toolbox /).length);

// ── the peer's inbox is read, not drained ────────────────────────────────────────────
const seenBefore = fs.existsSync(seenFile) ? fs.readFileSync(seenFile, 'utf8') : 'none';
o = await lapLead.call('fleet_inbox', { project: 'toolbox@vm' });
is('fleet_inbox toolbox@vm shows the vm\'s new item, labelled', true, !o.isError && o.text.startsWith('on vm (toolbox@vm):') && /the toolbox report is ready/.test(o.text));
is('...and leaves it unseen for the vm\'s own lead', seenBefore, fs.existsSync(seenFile) ? fs.readFileSync(seenFile, 'utf8') : 'none');
c = (() => { try { return execFileSync('bash', [path.join(RT, 'bin', 'fleet-inbox'), '-s', 'cf-toolbox'], { env: B.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }); } catch (e) { return String(e.stdout || ''); } })();
// "new" is everything after the vm lead's own seen mark, so the done is still in it — beside the
// rows this file's own sends and spawn added, which say who did them.
const fresh = c.split('\n').slice(c.split('\n').findIndex(l => /^inbox — \d+ new:$/.test(l)));
is('...which still finds it new', true, /^inbox — \d+ new:$/.test(fresh[0] || '') && fresh.some(l => /DONE +the toolbox report is ready/.test(l)));
is('...and in it, what the other machine\'s session did here, said as that', true,
   fresh.some(l => /^\d\d:\d\d +w1 +REMOTE +send session=w1 .* · from laptop\/agent:cf-acme-api\/master@/.test(l)));

// ── a hidden project does not exist for these tools ──────────────────────────────────
const shape = (t, name) => t.split(name).join('<name>');
const hid = await lapLead.call('fleet_read', { project: 'billing-svc@vm', session: 'w1' });
const none = await lapLead.call('fleet_read', { project: 'nosuch@vm', session: 'w1' });
is('hidden: a read of billing-svc@vm is refused', true, hid.isError);
is('...in the words a project the vm never had gets', shape(none.text, 'nosuch'), shape(hid.text, 'billing-svc'));
const hidSend = await lapLead.call('fleet_send', { project: 'billing-svc@vm', session: 'w1', prompt: 'HIDDEN-SEND' });
const noneSend = await lapLead.call('fleet_send', { project: 'nosuch@vm', session: 'w1', prompt: 'HIDDEN-SEND' });
is('hidden: a send to it is refused, as one to a project that never was', shape(noneSend.text, 'nosuch'), shape(hidSend.text, 'billing-svc'));
await sleep(300);
is('...and the hidden pane is untouched', true, screen('cf-billing-svc').includes(PANES['cf-billing-svc']) && !screen('cf-billing-svc').includes('HIDDEN-SEND'));
const hidSpawn = await lapLead.call('fleet_spawn', { project: 'billing-svc@vm', name: 'w9' });
is('hidden: a spawn into it is refused', true, hidSpawn.isError && /unknown project/.test(hidSpawn.text));
is('...and no worker started there', null, TX('cf-billing-svc', 'has-session', '-t', '=w9'));

// ── what does not cross, by name ─────────────────────────────────────────────────────
o = await lapLead.call('fleet_stop', { project: 'toolbox@vm', session: 'w1' });
is('fleet_stop with an address is refused by name, before anything is signed', true, o.isError && /fleet_stop does not cross to another machine/.test(o.text));
// A reply crosses as a one-use ticket (lib/reply-tickets.mjs; paired-reply-check proves the way back).
clearRan();
o = await lapLead.call('fleet_send', { project: 'toolbox@vm', session: 'w1', prompt: 'x', reply_to: true });
const askLine = ranLines(B, /^fleet-send /).pop() || '';
is('a send asking for a reply across carries a one-use ticket, never the asker\'s address', true,
   !o.isError && /\[--reply-to\] \[paired\/[A-Za-z0-9_-]{24,64}\]/.test(askLine) && !/cf-acme-api/.test(askLine));

// ── forged, replayed and borrowed signatures ─────────────────────────────────────────
const signed = async (secret, method, pathq, body, onBehalf, tamper = {}) => {
  const data = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  const ts = Math.floor(Date.now() / 1000), nonce = crypto.randomBytes(18).toString('base64url');
  const canon = ['ghostfleet-pair-v1', lapOnB.id || '-', method, pathq, String(ts), nonce, onBehalf || '-',
                 crypto.createHash('sha256').update(data).digest('hex')].join('\n');
  const h = { 'x-fleet-pair': lapOnB.id || '-', 'x-fleet-pair-ts': String(ts), 'x-fleet-pair-nonce': nonce,
              'x-fleet-pair-sig': crypto.createHmac('sha256', secret || '-').update(canon).digest('hex'), 'x-fleet-on-behalf': onBehalf, ...tamper };
  const opts = { headers: h };
  if (body !== undefined) opts.body = body;
  return { headers: h, body, res: await request(B.base, method, pathq, opts) };
};
const AG = 'agent:cf-acme-api/master';
const FORGED = 'FORGED-SEND';
const sendBody = { tool: 'fleet_send', args: { project: 'toolbox', session: 'w1', prompt: FORGED } };
let s = await signed('x'.repeat(43), 'POST', '/api/verb', sendBody, AG);
is('a session\'s send signed with the wrong secret is refused', 401, s.res.status);
s = await signed(vmOnA.out, 'POST', '/api/verb', { tool: 'fleet_list', args: { project: 'toolbox' } }, AG);
is('a correctly signed session\'s read is served', 200, s.res.status);
const replay = await request(B.base, 'POST', '/api/verb', { headers: s.headers, body: s.body });
is('...and the same request again is refused as a replay', 401, replay.status);
s = await signed(vmOnA.out, 'POST', '/api/verb', sendBody, AG, { 'x-fleet-on-behalf': 'phone' });
is('signed as a session, sent as the phone: refused', 401, s.res.status);
s = await signed(vmOnA.out, 'POST', '/api/verb', sendBody, 'phone', { 'x-fleet-on-behalf': AG });
is('signed as the phone, sent as a session: refused', 401, s.res.status);
s = await signed(vmOnA.out, 'POST', '/api/verb', sendBody, 'agent:../etc/x');
is('a session name that is not one is refused before anything runs', 401, s.res.status);
await sleep(300);
is('...none of them typed into the vm\'s pane', false, screen('cf-toolbox').includes(FORGED));
// The phone's proxy keeps its own list: a spawn is not something it gains because a session may.
s = await signed(vmOnA.out, 'POST', '/api/verb', { tool: 'fleet_spawn', args: { project: 'toolbox', name: 'w-phone' } }, 'phone');
is('the phone\'s proxy still cannot spawn across, switch or no switch', 403, s.res.status);
// ...and a session's list is its own: what the phone's proxy may (a photo, a wake) it may not.
s = await signed(vmOnA.out, 'POST', '/api/verb', { tool: 'fleet_wake', args: { project: 'toolbox', session: 'w1' } }, AG);
is('a session cannot use what only the phone\'s proxy may (a wake)', true, s.res.status === 403 && /does not cross to another machine for a session's tools/.test(s.res.json?.text || ''));
s = await signed(vmOnA.out, 'POST', '/api/verb', { tool: 'fleet_spawn', args: { project: 'toolbox', name: 'w-reuse', reuse: 'w1' } }, AG);
is('the vm itself refuses a session\'s spawn that names a folder', true, s.res.status === 403 && /choosing a folder does not cross/.test(s.res.json?.text || ''));

// ── both directions, each with its own switch ───────────────────────────────────────
clearRan();
o = await vmLead.call('fleet_list', { project: 'acme-api@laptop' });
is('the vm\'s lead reads the laptop: fleet_list acme-api@laptop ran on the laptop', 1, ranLines(A, /^fleet-list \[-s\] \[cf-acme-api\] \{scope=acme-api /).length);
is('...labelled', true, o.text.startsWith('on laptop (acme-api@laptop):'));
o = await vmLead.call('fleet_send', { project: 'acme-api@laptop', session: 'master', prompt: 'from the vm' });
is('...but its send is refused: the laptop has not switched it on', true, o.isError && /fleet-serve pair --agents on vm/.test(o.text));

// ── both machines audit every call ───────────────────────────────────────────────────
const lapRows = audit(A).filter(x => x.via === 'tool');
const vmRows = audit(B).filter(x => x.via === 'pair' && x.origin_session === 'cf-acme-api/master');
// The plain send: the reply_to one above is audited too, with its ticket, and is counted apart.
is('the laptop audits its session\'s send to the vm', 1,
   lapRows.filter(x => x.client === AG && x.verb === 'fleet_send' && x.project === 'toolbox@vm' && x.host === 'vm' && x.result === 'ran' && !x.args?.reply_ticket).length);
is('...and the one that asked for a reply, by its ticket', 1,
   lapRows.filter(x => x.verb === 'fleet_send' && x.result === 'ran' && /^[A-Za-z0-9_-]{24,64}$/.test(x.args?.reply_ticket || '')).length);
is('...and its spawn and its read', 'yes yes', `${lapRows.some(x => x.verb === 'fleet_spawn' && x.result === 'ran') ? 'yes' : 'no'} ${lapRows.some(x => x.verb === 'fleet_read' && x.project === 'toolbox@vm') ? 'yes' : 'no'}`);
is('...and the refusals it was given', true, lapRows.some(x => x.verb === 'fleet_send' && x.result === 'refused'));
is('the vm audits the same send, naming the machine and the session', 1,
   vmRows.filter(x => x.verb === 'fleet_send' && x.origin_host === 'laptop' && x.origin_client === AG && x.subject === 'w1' && x.result === 'ran' && !x.ticket).length);
is('...and the one that asked for a reply, by the same ticket', 1,
   vmRows.filter(x => x.verb === 'fleet_send' && x.result === 'ran' && x.ticket && x.ticket === lapRows.find(y => y.args?.reply_ticket)?.args.reply_ticket).length);
is('...and the session\'s reads too', true, vmRows.some(x => x.verb === 'fleet_read' && x.result === 'ran') && vmRows.some(x => x.verb === 'GET /api/projects'));
is('...a read keeps its size, not the conversation', false, vmRows.some(x => x.verb === 'fleet_read' && /halfway/.test(String(x.output))));
is('both chains verify: the tool and the daemon write one log on each machine', 'yes yes',
   [A, B].map(h => /chain intact/.test(h.cli('audit', '--verify').out) ? 'yes' : 'no').join(' '));

// ── the secret stays where it is kept ───────────────────────────────────────────────
const surfaces = [transcript.join('\n'), fs.readFileSync(A.audit, 'utf8'), fs.readFileSync(B.audit, 'utf8'),
                  fs.readFileSync(A.log, 'utf8'), fs.readFileSync(B.log, 'utf8'), fs.readFileSync(A.ran, 'utf8'), fs.readFileSync(B.ran, 'utf8')];
is('the pairing secret is in no answer, audit row, log line or command line', 0, SECRETS.filter(x => surfaces.some(t => t.includes(x))).length);

// ── a client that closes its pipe right after a crossing call still gets the answer ──
{
  const p = spawn('node', [path.join(RT, 'mcp', 'fleet-mcp.mjs')], { env: lapLead.env, stdio: ['pipe', 'pipe', 'ignore'] });
  kids.push(p);
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'fleet_read', arguments: { project: 'toolbox@vm', session: 'w1' } } }) + '\n');
  for (let i = 0; i < 100 && p.exitCode === null; i++) await sleep(100);
  is('a pipe closed right after a crossing call: the answer is written before the server exits', true, /on vm \(toolbox@vm\)/.test(out));
}

// ── a machine that does not answer ──────────────────────────────────────────────────
try { process.kill(B.kid.pid, 'SIGKILL'); } catch {}
for (let i = 0; i < 50 && B.kid.exitCode === null && B.kid.signalCode === null; i++) await sleep(50);
o = await lapLead.call('fleet_list', { project: 'toolbox@vm' });
is('with the vm down, a call to it says so and that nothing ran there', true, o.isError && /vm did not answer/.test(o.text) && /nothing ran there/.test(o.text));
o = await lapLead.call('fleet_projects');
is('...and fleet_projects keeps this machine\'s rows and says the vm was not reached', true,
   /^acme-api +laptop /m.test(o.text) && !/@vm/.test(o.text) && /vm did not answer/.test(o.text));

finish(0);
