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
// A FILE crosses the same way (fleet_send_file): the bytes go to the vm's /api/attach as kind 'file'
// and the vm session is sent the path it landed at. Asserted byte for byte, refused while the switch
// is off, refused over the cap on BOTH sides (before signing on the laptop, at the route on the vm),
// and from the shell too (bin/fleet-send-file, which is the tool's own dispatch).
//
// ...AND OPENED THERE, when asked (`open`). NO WINDOW IS EVER OPENED: both hosts have
// GHOSTFLEET_OPENER_FILE from birth, which says what machine they are and names a stand-in opener
// that writes down what it was handed. What may open, and the machines that cannot, are
// open-there-check's; here it is the crossing: asked for or not, the switch, the two facts told
// apart, both audits, a daemon that keeps answering, and a peer too old to know the word.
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
import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import { rmDir } from './reap.mjs';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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
  try { rmDir(T); } catch {}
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
rec="$(basename "$0")"
for a in "$@"; do rec="$rec [$a]"; done
printf '%s {scope=%s root=%s}\\n' "$rec" "\${CLAUDE_FLEET_SCOPE:-}" "\${CLAUDE_FLEET_ROOT:-}" >> "$MH_RAN"
${act}
echo "STUB $(basename "$0") ok on $MH_HOST"
`;
const W = (name, body) => fs.writeFileSync(path.join(RT, 'bin', name), body, { mode: 0o755 });
// A send TYPES into the session's pane, as the real one does: its arguments end in
// \`-- <session> <prompt>\`.
// One session is always refused, as a finished worker is, so the row about a file that lands and a
// send that does not has something to read.
// With MH_RAN.unsure there it warns as the real one does when no turn was seen to start: its own
// line, read out of bin/fleet-send, on stderr and with exit 0.
const UNSURE = (/^ *SENT_OUT=unconfirmed\n *(echo "fleet-send: → .*" >&2)$/m.exec(fs.readFileSync(path.join(SRC, 'bin', 'fleet-send'), 'utf8')) || [])[1] || 'echo "no such line in fleet-send" >&2';
W('fleet-send', stub(`[ -e "$MH_RAN.unsure" ] && { SESSION=master; ${UNSURE}; }
case " $* " in *" shipped "*) echo "fleet-send: shipped already finished its task"; exit 1 ;; esac
if [ -n "\${CLAUDE_FLEET_SOCK:-}" ]; then
  while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
  [ "\${1:-}" = -- ] && shift
  [ $# -ge 2 ] && tmux -f /dev/null -L "$CLAUDE_FLEET_SOCK" has-session -t "=$1" 2>/dev/null && tmux -f /dev/null -L "$CLAUDE_FLEET_SOCK" send-keys -t "$1" -l "$2"
fi`));
// A spawn opens a session named after the worker on the project's own fleet server.
W('fleet-spawn', stub(`[ -n "\${CLAUDE_FLEET_SOCK:-}" ] && [ -n "\${1:-}" ] && tmux -f /dev/null -L "$CLAUDE_FLEET_SOCK" new-session -d -s "$1" -x 80 -y 10 "printf 'worker $1 up on $MH_HOST\\\\n'; exec cat"`));
// A list is the fleet server's own sessions.
W('fleet-list', stub(`[ "\${1:-}" = -s ] && tmux -f /dev/null -L "$2" list-sessions -F 'session #{session_name}' 2>/dev/null`));
// ...except for a session called not-here, which the REAL fleet-read is asked about, so the row
// about "no such session on this machine" reads the words that command really prints.
fs.renameSync(path.join(RT, 'bin', 'fleet-read'), path.join(RT, 'bin', 'fleet-read.real'));
W('fleet-read', stub(`case " $* " in *" not-here "*) exec "$(dirname "$0")/fleet-read.real" "$@" ;; esac
echo "last message on $MH_HOST: the worker is halfway"`));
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
  // This host's screen: a Mac with its owner at it, whose opener is a stand-in.
  h.opened = path.join(dir, 'opened'); h.facts = path.join(dir, 'opener.json');
  const standIn = (name) => { const f = path.join(dir, name);
    fs.writeFileSync(f, `#!/bin/sh\nrec="${name}"; for a in "$@"; do rec="$rec [$a]"; done\nprintf '%s\\n' "$rec" >> '${h.opened}'\n[ "${name}" = opener ] && [ -e '${dir}/hang' ] && exec sleep 30\nexit 0\n`, { mode: 0o755 }); return f; };
  h.mac = { platform: 'darwin', signedIn: true, opener: standIn('opener'), marker: standIn('marker') };
  h.is = (more = {}) => fs.writeFileSync(h.facts, JSON.stringify({ ...h.mac, ...more }));
  h.opens = () => fs.readFileSync(h.opened, 'utf8').split('\n').filter(l => l.startsWith('opener '));
  h.is(); fs.writeFileSync(h.opened, '');
  h.env = { ...process.env, HOME: home, GHOSTFLEET_OPENER_FILE: h.facts, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: h.cfg,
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
function lead(h, sock, sess = 'master', argv = []) {
  const env = { ...h.env, TMUX: `${process.env.TMUX_TMPDIR}/${sock},1,`, CLAUDE_FLEET_SLOT: sess };
  const p = spawn('node', [path.join(RT, 'mcp', 'fleet-mcp.mjs'), ...argv], { env, stdio: ['pipe', 'pipe', 'pipe'] });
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

// A request signed by hand, for what no tool would send: a stolen secret, a replay, another's name.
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
   /switched off/.test(o.text) && /fleet-serve pair --agents on laptop/.test(o.text) && /type this ON vm \(the other machine, not here\)/.test(o.text));
// THE WORDS ARE READ ON THE LAPTOP. "(this machine)" beside the vm's name told the laptop's session
// to run it where it was standing, which is the one place it does nothing.
is('...and never calls the vm "this machine" to a session on the laptop', false, /\(this machine\)/.test(o.text));
await sleep(300);
is('...and nothing reached the vm\'s pane', true, screen('cf-toolbox') === before && !screen('cf-toolbox').includes('SWITCHED-OFF-SEND'));
o = await lapLead.call('fleet_spawn', { project: 'toolbox@vm', name: 'w-off', prompt: 'never' });
is('switch off: a spawn is refused, naming the switch', true, o.isError && /fleet-serve pair --agents on laptop/.test(o.text));
o = await lapLead.call('fleet_interrupt', { project: 'toolbox@vm', session: 'w1' });
is('switch off: an interrupt is refused, naming the switch', true, o.isError && /fleet-serve pair --agents on laptop/.test(o.text));
is('...none of the three ran on the vm', 0, ranLines(B, /^fleet-(send|spawn|pause)/).length);
// A FILE is an act like a send: refused with the same words, and nothing stored on the vm.
const FILES_B = path.join(B.fleet, 'attach', 'cf-toolbox.w1', 'files');
const SRCF = path.join(T, 'report.xlsx');
fs.writeFileSync(SRCF, crypto.randomBytes(200 * 1024));
o = await lapLead.call('fleet_send_file', { project: 'toolbox@vm', session: 'w1', path: SRCF });
is('switch off: a file is refused, naming the switch and where to type it', true,
   o.isError && /fleet-serve pair --agents on laptop/.test(o.text) && /type this ON vm/.test(o.text));
is('...and nothing was stored on the vm', false, fs.existsSync(FILES_B) && fs.readdirSync(FILES_B).length > 0);
is('...and no worker was started there', null, TX('cf-toolbox', 'has-session', '-t', '=w-off'));
o = await lapLead.call('fleet_read', { project: 'toolbox@vm', session: 'w1' });
is('switch off: the read still works', true, !o.isError && /the worker is halfway/.test(o.text));
const refusedOnB = audit(B).filter(x => x.result === 'refused' && x.origin_session === 'cf-acme-api/master').map(x => x.verb).sort().join(' ');
is('the vm audits each refused act, with the session that asked', 'attach fleet_interrupt fleet_send fleet_spawn', refusedOnB);
const PDF = path.join(T, 'quote.pdf');
fs.writeFileSync(PDF, '%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n');
o = await lapLead.call('fleet_send_file', { project: 'toolbox@vm', session: 'w1', path: PDF, open: true });
is('switch off: a file to be opened there is refused, and is neither stored nor opened', 'true false 0',
   `${o.isError && /fleet-serve pair --agents on laptop/.test(o.text)} ${fs.existsSync(FILES_B) && fs.readdirSync(FILES_B).length > 0} ${B.opens().length}`);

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
o = await lapLead.call('fleet_spawn', { project: 'toolbox@vm', name: 'w2', prompt: 'audit the toolbox', why: 'asked from the laptop', effort: 'high', kind: 'verify' });
is('switch on: a spawn runs on the vm', true, !o.isError && o.text.startsWith('on vm (toolbox@vm):'));
is('...in toolbox\'s own checkout, with its thinking level and no passkey', 1, ranLines(B, new RegExp(`^fleet-spawn \\[w2\\] \\[--effort\\] \\[high\\] \\[--kind\\] \\[verify\\] \\[--prompt\\] \\[audit the toolbox\\] \\[--why\\] \\[asked from the laptop\\] \\{scope=toolbox root=${B.dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/toolbox\\}`)).length);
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

// ── a FILE for a session on the peer (fleet_send_file) ───────────────────────────────
// A spreadsheet that could not cross: the bytes go to the vm over the pairing, land in w1's file
// store there, and w1 is SENT the path. Byte for byte, and the path is the vm's.
clearRan();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
o = await lapLead.call('fleet_send_file', { project: 'toolbox@vm', session: 'w1', path: SRCF, prompt: 'check the totals in this sheet', why: 'the laptop lead needs the totals' });
const storedAt = (o.text.match(/the file: (\S+) on vm/) || [])[1] || '';
is('switch on: a file is handed to a session on the vm', true, !o.isError && o.text.startsWith('on vm (toolbox@vm):') ? true : o.text.slice(0, 400));
is('...stored in that session\'s file store on the vm', true, storedAt.startsWith(FILES_B + path.sep) && storedAt.endsWith('.xlsx'));
is('...with the same bytes it had on the laptop', sha(fs.readFileSync(SRCF)), fs.existsSync(storedAt) ? sha(fs.readFileSync(storedAt)) : 'no file');
is('...readable by the owner alone', '600', fs.existsSync(storedAt) ? (fs.statSync(storedAt).mode & 0o777).toString(8) : 'no file');
// The whole of the vm's log, not a line of it: the prompt has line breaks, and the stub writes them.
const ranB = fs.readFileSync(B.ran, 'utf8');
const fileSend = ranB.slice(ranB.lastIndexOf('fleet-send '));
is('...and the vm session is sent its prompt and the path there', true,
   fileSend.includes('[check the totals in this sheet') && fileSend.includes(`file from laptop (cf-acme-api/master): ${storedAt} — 'report.xlsx', ${200 * 1024} bytes`));
is('...with the reason, and not as the owner speaking', true, /\[--why\] \[the laptop lead needs the totals\]/.test(fileSend) && !/\[--owner\]/.test(fileSend));
is('...which lands in the vm\'s pane', true, await (async () => { for (let i = 0; i < 30; i++) { if ((TX('cf-toolbox', 'capture-pane', '-p', '-J', '-t', 'w1') || '').includes(path.basename(storedAt))) return true; await sleep(100); } return false; })());
is('...and nothing ran on the laptop', 0, ranLines(A, /./).length);
is('the vm audits the file as an attach, naming the machine and the session that sent it', 1,
   audit(B).filter(x => x.verb === 'attach' && x.result === 'ran' && x.origin_host === 'laptop' && x.origin_session === 'cf-acme-api/master' && x.subject === 'w1' && / a file/.test(x.output || '')).length);
is('the laptop audits it, with where it went', 1,
   audit(A).filter(x => x.verb === 'fleet_send_file' && x.result === 'ran' && x.project === 'toolbox@vm' && x.output === `stored at ${storedAt}`).length);

// ── ...and opened on the peer's screen, when asked ────────────────────────────────────
o = await lapLead.call('fleet_send_file', { project: 'toolbox@vm', session: 'w1', path: PDF });
is('a PDF sent without asking for it is stored and never opened, and the answer has no word about it', 'true false 0', `${!o.isError && /the file: \S+\.pdf on vm/.test(o.text)} ${/opened/.test(o.text)} ${fs.readFileSync(B.opened, 'utf8').length}`);
clearRan();
const sendOpen = (file, more = {}) => lapLead.call('fleet_send_file', { project: 'toolbox@vm', session: 'w1', path: file, open: true, ...more });
const atOf = (t) => (t.match(/(?:the file: |the file is on vm at )(\S+?)(?: on vm|, but)/) || [])[1] || '';
const attachRow = (at) => audit(B).filter(x => x.verb === 'attach' && x.result === 'ran' && String(x.output).startsWith(`${path.basename(at)} `)).pop()?.output || '';
const fileRow = (at) => audit(A).filter(x => x.verb === 'fleet_send_file' && x.result === 'ran' && String(x.output).startsWith(`stored at ${at}`)).pop() || {};
o = await sendOpen(PDF, { prompt: 'the quote for Friday' });
const pdfAt = atOf(o.text);
is('asked to open it: the vm opens it once, in the background, at the path this send stored it', `opener [-g] [${pdfAt}]`, B.opens().join(' | '));
is('...marked as downloaded first', true, new RegExp(`^marker \\[-w\\] \\[com\\.apple\\.quarantine\\] .*\\[${pdfAt}\\]\nopener `).test(fs.readFileSync(B.opened, 'utf8')));
is('...the answer says where it is and, apart from that, that the opener took it', true,
   !o.isError && pdfAt.startsWith(FILES_B + path.sep) && pdfAt.endsWith('.pdf') && /\nopened on vm: yes\. Its system's opener took the file/.test(o.text) ? true : o.text);
is('...the session there is told, so that it does not open it a second time', true, /already been opened on this machine's screen, as asked: do not open it again/.test(fs.readFileSync(B.ran, 'utf8')));
is('...and both machines audit that it was opened', 'true true true', `${attachRow(pdfAt).endsWith('a file, opened')} ${fileRow(pdfAt).output === `stored at ${pdfAt}, opened`} ${fileRow(pdfAt).args?.open}`);
is('...nothing was opened on the laptop', 0, A.opens().length);
o = await sendOpen(PDF, { prompt: 'the quote for Friday' });
is('the same send again stores it and does not open it twice', 'true true 1', `${!o.isError && atOf(o.text) !== pdfAt && fs.existsSync(atOf(o.text))} ${/opened on vm: NO\. the same file was already opened on vm \d+ s ago/.test(o.text)} ${B.opens().length}`);
// REFUSED BY TYPE, AND DELIVERED ALL THE SAME.
const PAGE = path.join(T, 'page.html'), SCRIPT = path.join(T, 'invoice.pdf');
fs.writeFileSync(PAGE, '<!doctype html><script>1</script>'); fs.writeFileSync(SCRIPT, '#!/bin/sh\ntouch x\n');
for (const [what, file, re] of [['a web page', PAGE, /opened on vm: NO\. vm does not open \.html files \(it opens pdf, /],
                                ['a script renamed to .pdf', SCRIPT, /opened on vm: NO\. its name says \.pdf and its contents are not that/]]) {
  o = await sendOpen(file);
  const at = atOf(o.text);
  is(`${what} is stored on the vm, not opened, and the answer says both`, 'true true true 1',
     `${!o.isError && at.startsWith(FILES_B + path.sep)} ${fs.existsSync(at) && sha(fs.readFileSync(at)) === sha(fs.readFileSync(file))} ${re.test(o.text)} ${B.opens().length}`);
  is('...and so do both audits', 'true true', `${/a file, not opened: /.test(attachRow(at))} ${/, not opened: /.test(fileRow(at).output)}`);
}
// A MACHINE THAT CANNOT. Nothing is tried, and it reads as that and not as a failure to send.
for (const [what, facts, re] of [['a Linux vm with no desktop', { platform: 'linux' }, /opened on vm: NO\. vm has no screen/],
                                 ['a Mac nobody is signed in at', { signedIn: false }, /opened on vm: NO\. nobody is signed in at vm's screen/],
                                 ['a Linux desktop', { platform: 'linux', desktop: true }, /opened on vm: NO\. vm runs Linux, .*taking the screen/]]) {
  B.is(facts);
  fs.writeFileSync(PDF, `%PDF-1.7\n% ${what}\n`);
  o = await sendOpen(PDF);
  is(`${what} is said as such, with the file delivered`, 'true true 1', `${!o.isError && fs.existsSync(atOf(o.text))} ${re.test(o.text)} ${B.opens().length}`);
}
B.is();
o = await sendOpen(PDF);
is('...and the same file is opened on the next send, once somebody is', 'true 2', `${/opened on vm: yes/.test(o.text)} ${B.opens().length}`);
// AN OPENER THAT HANGS holds this one answer, for its limit, and nothing else in the daemon.
B.is({ limit: 2000 }); fs.writeFileSync(path.join(B.dir, 'hang'), '');
fs.writeFileSync(PDF, '%PDF-1.7\n% hangs\n');
const hung = sendOpen(PDF);
for (let i = 0; i < 100 && B.opens().length < 3; i++) await sleep(20);
const asked = Date.now(), alive = await request(B.base, 'GET', '/healthz');
is('while the opener hangs, the vm still answers', '200 true', `${alive.status} ${Date.now() - asked < 1000}`);
o = await hung;
is('...and the send comes back with the file there and an open it does not claim', 'true true', `${!o.isError && fs.existsSync(atOf(o.text))} ${/opened on vm: NO\. vm's opener gave no answer in 2 s, so whether it opened is not known/.test(o.text)}`);
fs.rmSync(path.join(B.dir, 'hang')); B.is();
// A SEND THAT IS REFUSED AFTER THE FILE LANDED has the two facts too.
fs.writeFileSync(PDF, '%PDF-1.7\n% told nobody\n');
o = await sendOpen(PDF, { session: 'shipped' });
is('the file opened and the session could not be told: the answer has all three', true, o.isError && /already finished its task/.test(o.text) && fs.existsSync(atOf(o.text)) && /\nopened on vm: yes/.test(o.text) ? true : o.text);
let was = B.opens().length;
o = await sendOpen(PDF, { open: 'yes' });
is('open takes true or false, and is held to it before anything is sent', `true ${was}`, `${o.isError && /'open' must be true or false/.test(o.text)} ${B.opens().length}`);
// ONLY A SESSION OF THE PAIRED MACHINE. The phone's proxy may put a file here and not have it opened,
// and a path in the request is nothing: what opens is what this request stored.
const openBody = (more = {}) => ({ project: 'toolbox', session: 'w1', kind: 'file', name: 'x.pdf', data: Buffer.from(`%PDF-1.7 ${crypto.randomBytes(4).toString('hex')}`).toString('base64'), open: true, ...more });
let sg = await signed(vmOnA.out, 'POST', '/api/attach', openBody(), 'phone');
is('the phone\'s proxy cannot have a file opened: it is stored, and that is all', `201 false true ${was}`, `${sg.res.status} ${sg.res.json?.open?.opened} ${/only a paired machine's session/.test(sg.res.json?.open?.why || '')} ${B.opens().length}`);
sg = await signed(vmOnA.out, 'POST', '/api/attach', openBody({ path: '/etc/hosts', file: '/etc/hosts' }), AG);
is('a path in the request opens nothing: the stored copy is what opens', `201 opener [-g] [${sg.res.json?.path}]`, `${sg.res.status} ${B.opens().pop()}`);
sg = await signed(vmOnA.out, 'POST', '/api/attach', openBody({ open: 'true' }), AG);
is('...and only `open: true` asks', 'false', String('open' in (sg.res.json || { open: 1 })));
// THE CLI.
fs.writeFileSync(PDF, '%PDF-1.7\n% from the shell\n');
was = B.opens().length;
c = (() => { try { return { code: 0, out: execFileSync(path.join(RT, 'bin', 'fleet-send-file'), ['toolbox@vm', 'w1', 'quote.pdf', '--open', 'have a look'],
                                       { env: lapLead.env, cwd: T, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }) }; }
             catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }; } })();
is('fleet-send-file --open does the same, and its last line says so', `0 true ${was + 1}`, `${c.code} ${/^opened on vm: yes/.test(c.out.trim().split('\n').pop())} ${B.opens().length}`);
// AN OLDER GHOSTFLEET on the other machine stores the file and answers in the words it always had
// (the 201 of the daemon before `open`). Silence about opening is said as an old machine, never as yes.
{
  const old = http.createServer((q, s) => { const parts = []; q.on('data', d => parts.push(d)); q.on('end', () => {
    const at = q.url === '/api/attach';
    s.writeHead(at ? 201 : 200, { 'content-type': 'application/json' });
    s.end(JSON.stringify(at ? { ok: true, path: '/home/dev/files/0123456789abcdef.pdf', bytes: 20, kind: 'file', dropped: 0 } : { ok: true, text: 'sent' })); }); });
  await new Promise(done => old.listen(0, '127.0.0.1', done));
  const kept = fs.readFileSync(A.peers, 'utf8'), v = JSON.parse(kept);
  v.peers[0].url = `http://localhost:${old.address().port}`;
  fs.writeFileSync(A.peers, JSON.stringify(v));
  o = await sendOpen(PDF);
  fs.writeFileSync(A.peers, kept); old.closeAllConnections?.(); old.close();
  is('an older ghostfleet there: the file went, and the answer says it is too old to open it', 'true true false',
     `${!o.isError && /the file: \/home\/dev\/files\/0123456789abcdef\.pdf on vm/.test(o.text)} ${/opened on vm: NO\. vm's ghostfleet is too old to open a file/.test(o.text)} ${/opened on vm: yes/.test(o.text)}`);
}

// OVER THE CAP: refused on the laptop before a byte is read or signed, saying why and what instead.
const BIG = path.join(T, 'dataset.csv');
fs.writeFileSync(BIG, Buffer.alloc(6 * 1024 * 1024 + 1, 0x61));
const attachesBefore = audit(B).filter(x => x.verb === 'attach').length;
clearRan();
o = await lapLead.call('fleet_send_file', { project: 'toolbox@vm', session: 'w1', path: BIG });
is('a file over 6 MB is refused', true, o.isError);
is('...saying the cap, why it is that, and what to do instead', true,
   /over the 6 MB limit \(6291457 bytes; the most is 6291456\)/.test(o.text) && /up to 6 MB/.test(o.text) && /one signed request/.test(o.text) && /photo/.test(o.text) && /Nothing was sent/.test(o.text) && /git/.test(o.text));
is('...before anything reached the vm', '0 0', `${audit(B).filter(x => x.verb === 'attach').length - attachesBefore} ${ranLines(B, /./).length}`);
// What else is refused here, before signing: a relative path, a folder, a session on THIS machine.
o = await lapLead.call('fleet_send_file', { project: 'toolbox@vm', session: 'w1', path: 'report.xlsx' });
is('a relative path is refused: the tool reads an absolute one', true, o.isError && /must be an absolute path/.test(o.text));
o = await lapLead.call('fleet_send_file', { project: 'toolbox@vm', session: 'w1', path: T });
is('a folder is refused, saying to archive it first', true, o.isError && /is not a file/.test(o.text) && /tar or zip/.test(o.text));
o = await lapLead.call('fleet_send_file', { project: 'acme-api', session: 'master', path: SRCF });
is('a file for a session on this machine is not copied: send it the path', true, o.isError && /fleet_send it the path/.test(o.text));
// A send that is refused AFTER the file landed says where the file is, so it is not lost.
o = await lapLead.call('fleet_send_file', { project: 'toolbox@vm', session: 'w1', path: SRCF, after_turn: 'yes' });
is('a bad send argument is refused before the file is sent', true, o.isError && /'after_turn' must be true or false/.test(o.text));

// THE CLI is the tool's own dispatch: a relative path from the shell, and the same landing.
clearRan();
c = (() => { try { return { code: 0, out: execFileSync(path.join(RT, 'bin', 'fleet-send-file'), ['toolbox@vm', 'w1', 'report.xlsx', 'from', 'the', 'shell'],
                                       { env: lapLead.env, cwd: T, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }) }; }
             catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }; } })();
const cliAt = (c.out.match(/the file: (\S+) on vm/) || [])[1] || '';
is('fleet-send-file hands the same file over from a shell', true, c.code === 0 && cliAt.startsWith(FILES_B + path.sep) ? true : c.out.slice(0, 300));
is('...byte for byte', sha(fs.readFileSync(SRCF)), fs.existsSync(cliAt) ? sha(fs.readFileSync(cliAt)) : 'no file');
is('...and tells the session, with the words given', true, (ranLines(B, /^fleet-send /).pop() || '').includes('[from the shell'));
c = (() => { try { execFileSync(path.join(RT, 'bin', 'fleet-send-file'), ['toolbox@vm', 'w1', BIG], { env: lapLead.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }); return { code: 0, out: '' }; }
             catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }; } })();
is('...and refuses the one over the cap, exiting 1 with the reason', true, c.code === 1 && /^fleet-send-file: .*up to 6 MB/.test(c.out));

// ── a session that is not on this machine: the answer points at the other one ──────────
o = await lapLead.call('fleet_send', { project: 'nosuch', session: 'w1', prompt: 'x' });
is('an unknown project, on a paired machine, says how the other machine is reached', true,
   o.isError && /unknown project 'nosuch'/.test(o.text) && /<name>@<machine>/.test(o.text) && /SendMessage reaches this machine only/.test(o.text));
o = await lapLead.call('fleet_read', { project: 'acme-api', session: 'not-here' });
is('a session this machine does not have says the same', true, /no such session/.test(o.text) && /fleet_send_file/.test(o.text) && /<name>@<machine>/.test(o.text));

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
// THE VM HOLDS THE CAP ITSELF: a session's tools that skipped the laptop's check still meet it.
const overBody = { project: 'toolbox', session: 'w1', kind: 'file', name: 'big.bin', data: Buffer.alloc(6 * 1024 * 1024 + 1, 0x62).toString('base64') };
s = await signed(vmOnA.out, 'POST', '/api/attach', overBody, AG);
is('the vm refuses an over-cap file itself, saying why', true, s.res.status === 413 && /over the 6 MB limit/.test(s.res.json?.text || '') && /signed request/.test(s.res.json?.text || ''));
// ...and a session's attach is a file: the phone's photo route is not a session's to take.
s = await signed(vmOnA.out, 'POST', '/api/attach', { project: 'toolbox', session: 'w1', data: crypto.randomBytes(64).toString('base64') }, AG);
is('a session cannot send a photo, only a file', true, s.res.status === 403 && /a photo is the phone's to send/.test(s.res.json?.text || ''));

// ── both directions, each with its own switch ───────────────────────────────────────
clearRan();
o = await vmLead.call('fleet_list', { project: 'acme-api@laptop' });
is('the vm\'s lead reads the laptop: fleet_list acme-api@laptop ran on the laptop', 1, ranLines(A, /^fleet-list \[-s\] \[cf-acme-api\] \{scope=acme-api /).length);
is('...labelled', true, o.text.startsWith('on laptop (acme-api@laptop):'));
o = await vmLead.call('fleet_send', { project: 'acme-api@laptop', session: 'master', prompt: 'from the vm' });
is('...but its send is refused: the laptop has not switched it on', true, o.isError && /fleet-serve pair --agents on vm/.test(o.text));

// ── both machines audit every call ───────────────────────────────────────────────────
const lapRows = audit(A).filter(x => x.via === 'tool');
// The sends that named a handed-over file are counted with the file, above.
const fileSendRow = (x) => /file from laptop/.test(JSON.stringify(x));
const vmRows = audit(B).filter(x => x.via === 'pair' && x.origin_session === 'cf-acme-api/master');
// The plain send: the reply_to one above is audited too, with its ticket, and is counted apart.
is('the laptop audits its session\'s send to the vm', 1,
   lapRows.filter(x => x.client === AG && x.verb === 'fleet_send' && x.project === 'toolbox@vm' && x.host === 'vm' && x.result === 'ran' && !x.args?.reply_ticket && !fileSendRow(x)).length);
is('...and the one that asked for a reply, by its ticket', 1,
   lapRows.filter(x => x.verb === 'fleet_send' && x.result === 'ran' && /^[A-Za-z0-9_-]{24,64}$/.test(x.args?.reply_ticket || '')).length);
is('...and its spawn and its read', 'yes yes', `${lapRows.some(x => x.verb === 'fleet_spawn' && x.result === 'ran') ? 'yes' : 'no'} ${lapRows.some(x => x.verb === 'fleet_read' && x.project === 'toolbox@vm') ? 'yes' : 'no'}`);
is('...and the refusals it was given', true, lapRows.some(x => x.verb === 'fleet_send' && x.result === 'refused'));
is('the vm audits the same send, naming the machine and the session', 1,
   vmRows.filter(x => x.verb === 'fleet_send' && x.origin_host === 'laptop' && x.origin_client === AG && x.subject === 'w1' && x.result === 'ran' && !x.ticket && !fileSendRow(x)).length);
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

// ── Jarvis, through the pairing: one profile there too ───────────────────────────────
// Last, because it gives the vm a personal project nobody above expects. Jarvis lives on the
// laptop, held to the personal profile; the vm's toolbox and acme-api are work's.
fs.mkdirSync(path.join(B.dir, 'scratch'), { recursive: true });
fs.mkdirSync(path.join(B.home, '.claude-personal', 'fleet'), { recursive: true });
fs.writeFileSync(path.join(B.home, '.config', 'ghostfleet', 'projects.personal'), `scratch\t${path.join(B.dir, 'scratch')}\tpersonal\n`);
fs.mkdirSync(path.join(A.home, '.claude-personal', 'fleet'), { recursive: true });
const jconf = path.join(A.home, '.config', 'ghostfleet');
fs.writeFileSync(path.join(jconf, 'jarvis'), `name=jarvis\nprofile=personal\nscope=personal\nsock=cf-personal-jarvis\ncfg=${path.join(A.home, '.claude-personal')}\npath=${A.dir}\n`);
fs.writeFileSync(path.join(jconf, 'jarvis.enabled'), 'on\n');
fs.writeFileSync(path.join(jconf, 'jarvis-personal.heard'), JSON.stringify({ ts: Date.now(), src: 'owner', text: 'ask scratch on the vm to rotate the logs' }) + '\n');
const jarvis = lead(A, 'cf-personal-jarvis', 'master', ['--jarvis', 'personal']);
const no = (x) => x.isError && /^error: refused: /.test(x.text);
const tellIt = (project) => jarvis.call('fleet_tell_lead', { project, words: 'rotate the logs', done: 'the old ones are gone' });
o = await jarvis.call('fleet_projects');
is('Jarvis lists the vm\'s projects on its own profile and no other', 'scratch@vm', (o.text.match(/\S+@vm/g) || []).join(' '));
is('...nor the laptop\'s', false, /acme-api|toolbox/.test(o.text));
clearRan();
const crossed = [];
for (const p of ['toolbox@vm', 'acme-api@vm', 'billing-svc@vm', 'nowhere@vm', 'scratch@elsewhere'])
  for (const x of [await jarvis.call('fleet_list', { project: p }), await tellIt(p)]) if (!no(x)) crossed.push(`${p}: ${x.text}`);
is('Jarvis is refused another profile\'s project on the vm, a hidden one, and one no machine lists', '', crossed.join(' | ').slice(0, 300));
is('...and nothing ran on either machine', '', ranLines(A, /./).concat(ranLines(B, /./)).join(' | '));
is('...nor may it use a tool there that it does not have here', true, no(await jarvis.call('fleet_spawn', { project: 'scratch@vm', name: 'w9' })) && no(await jarvis.call('fleet_read', { project: 'scratch@vm', session: 'master' })));
is('a project of its profile there is not written to unread', true, /read scratch@vm first/.test((await tellIt('scratch@vm')).text));
o = await jarvis.call('fleet_list', { project: 'scratch@vm' });
is('...and is read', false, !!o.isError);
clearRan();
o = await tellIt('scratch@vm');
is('...and then written to, its lead and nobody else', 'Sent to scratch@vm 1', `${o.text.slice(0, 18)} ${ranLines(B, /^fleet-send .*\[-s\] \[cf-personal-scratch\].*\[master\] \[From Jarvis, the agent/).length}`);
is('...not marked as the owner speaking', 0, ranLines(B, /\[--owner\]|\[--human-approved\]/).length);
// NO TURN SEEN TO START, THERE. The warning is on the vm's stderr with exit 0, so it crosses as a
// field of its own: Jarvis is told, and nobody else's answer changes by a letter.
const alsoSaid = (text) => fs.appendFileSync(path.join(jconf, 'jarvis-personal.heard'), JSON.stringify({ ts: Date.now(), src: 'owner', text }) + '\n');
const tellVm = (words) => jarvis.call('fleet_tell_lead', { project: 'scratch@vm', words, done: 'it is done' });
const plainSend = () => lapLead.call('fleet_send', { project: 'toolbox@vm', session: 'w1', prompt: 'the same words' });
const phoneSend = async () => (await signed(vmOnA.out, 'POST', '/api/verb', { tool: 'fleet_send', args: { project: 'toolbox', session: 'w1', prompt: 'from the phone' } }, 'phone')).res;
const sure = [await plainSend(), await phoneSend()];
fs.writeFileSync(`${B.ran}.unsure`, '');
alsoSaid('ask scratch on the vm to prune the old images');
o = await tellVm('prune the old images');
is('a message to the vm that nobody saw read is answered as not confirmed',
   "Not confirmed: the message for scratch@vm's lead was handed over, but nothing showed that it was read, so it may not have arrived. Do not send it again. Tell the owner in one line that you could not confirm it and that they should look at scratch@vm's lead, and end your turn.", o.text);
is('...and is not an error', false, o.isError);
o = await tellVm('prune the old images');
is('...and the same words sent again are refused', true, no(o));
const unsure = [await plainSend(), await phoneSend()];
is('...while a lead\'s own fleet_send to the vm answers as it did', JSON.stringify(sure[0]), JSON.stringify(unsure[0]));
is('...and so does the phone\'s, with no new field', `200 ${JSON.stringify(sure[1].json)}`, `${unsure[1].status} ${JSON.stringify(unsure[1].json)}`);
// A VM FROM BEFORE THE FIELD: the same daemon, still warning, with the field taken out on the way.
{
  const old = http.createServer((q, s) => { const parts = []; q.on('data', d => parts.push(d)); q.on('end', () => {
    const up = http.request(`${B.base}${q.url}`, { method: q.method, headers: { ...q.headers, host: new URL(B.base).host } }, (r) => { const got = []; r.on('data', d => got.push(d)); r.on('end', () => {
      let out = Buffer.concat(got);
      try { const { not_confirmed, ...rest } = JSON.parse(out); if (not_confirmed) dropped++; out = Buffer.from(JSON.stringify(rest)); } catch {}
      s.writeHead(r.statusCode, { 'content-type': 'application/json' }); s.end(out); }); });
    up.on('error', () => s.destroy()); up.end(Buffer.concat(parts)); }); });
  let dropped = 0;
  await new Promise(done => old.listen(0, '127.0.0.1', done));
  const kept = fs.readFileSync(A.peers, 'utf8'), v = JSON.parse(kept);
  v.peers[0].url = `http://localhost:${old.address().port}`;
  fs.writeFileSync(A.peers, JSON.stringify(v));
  alsoSaid('ask scratch on the vm to empty the scratch folder');
  o = await tellVm('empty the scratch folder');
  fs.writeFileSync(A.peers, kept); old.closeAllConnections?.(); old.close();
  is('a vm too old to say so still gets "Sent to"', 'false true 1', `${o.isError} ${/^Sent to scratch@vm's lead/.test(o.text)} ${dropped}`);
}
fs.rmSync(`${B.ran}.unsure`);

// ── a machine that does not answer ──────────────────────────────────────────────────
try { process.kill(B.kid.pid, 'SIGKILL'); } catch {}
for (let i = 0; i < 50 && B.kid.exitCode === null && B.kid.signalCode === null; i++) await sleep(50);
o = await lapLead.call('fleet_list', { project: 'toolbox@vm' });
is('with the vm down, a call to it says so and that nothing ran there', true, o.isError && /vm did not answer/.test(o.text) && /nothing ran there/.test(o.text));
is('...and Jarvis takes a project whose profile it cannot ask for as somebody else\'s', true, await (async () => { const x = await jarvis.call('fleet_list', { project: 'scratch@vm' }); return no(x) && /could not be checked/.test(x.text); })());
o = await lapLead.call('fleet_projects');
is('...and fleet_projects keeps this machine\'s rows and says the vm was not reached', true,
   /^acme-api +laptop /m.test(o.text) && !/@vm/.test(o.text) && /vm did not answer/.test(o.text));

finish(0);
