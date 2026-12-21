#!/usr/bin/env node
// paired-reply-check — an answer that comes back from the PAIRED machine (lib/reply-tickets.mjs).
//
//     node test/helpers/paired-reply-check.mjs [root]     # "name <US> want <US> got" rows
//
// `root` is a checkout whose bin/, mcp/, lib/, hooks/ and mods/ are run; it defaults to this one.
//
// THE ASK: a lead on one machine asks a session on the other with fleet_send reply_to, and gets
// the answer back in ITSELF, as a local reply_to does — once, and only it. Two fleet-serves on
// loopback, paired exactly as `fleet-serve pair` pairs them (the pair-tools-check setup: each its
// own HOME, serve.json, pairing file, audit log and port). The ASKING side is the real stdio MCP
// server run as a lead session; the ANSWERING side's turn ends by running the real
// hooks/fleet-event.sh Stop, which starts the real bin/fleet-paired-reply.mjs, which signs the
// answer back to the asking daemon's real /api/pair/reply, which runs the real
// bin/fleet-relay-answer into the asking session's fleet.
//
// Stubbed: the fleet commands a daemon or the relay would run in a terminal. fleet-send logs its
// argv, writes the reply address as the real one does when it is given one (the target's fleet
// dir, `<sock>.<session>.reply-to`, \x1f-separated), and TYPES its prompt into the session's real
// tmux pane — so "the answer reached the asking session" is a line on that session's screen.
//
// Daemons and MCP servers are this script's children, killed by the pids it captured — never by
// pattern — and the tmux servers live under the run's own $TMUX_TMPDIR.
import './no-real-claude.mjs';   // by hand, the machine's claude is off PATH as under the suite
import { rmDir } from './reap.mjs';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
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
const T = fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'paired-reply.'));
if (!process.env.TMUX_TMPDIR) { process.env.TMUX_TMPDIR = path.join(T, 'tx'); fs.mkdirSync(process.env.TMUX_TMPDIR, { mode: 0o700 }); }
const TX = (sock, ...a) => { try { return execFileSync('tmux', ['-u', '-f', '/dev/null', '-L', sock, ...a], { encoding: 'utf8', env: { ...process.env, TMUX: '' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }); } catch { return null; } };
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
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; for (;;) { const v = fn(); if (v || Date.now() > end) return v; await sleep(100); } };

// ── one runtime, both hosts ─────────────────────────────────────────────────────────
const RT = path.join(T, 'rt');
for (const d of ['bin', 'mcp', 'lib', 'hooks']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
fs.mkdirSync(path.join(RT, 'mods', 'ghostfleet'), { recursive: true });
fs.cpSync(path.join(SRC, 'mods', 'ghostfleet', 'hooks'), path.join(RT, 'mods', 'ghostfleet', 'hooks'), { recursive: true });
const W = (name, body) => fs.writeFileSync(path.join(RT, 'bin', name), body, { mode: 0o755 });
// ONE APPEND PER COMMAND. A relay's wake runs this same stub DETACHED, so it can still be logging
// when the next ask's runs: measured 6 ms apart, both right behind a Stop hook that had just
// returned. Logged an argument at a time, the two shredded into one line —
// `fleet-sendfleet-send [-s] [-s] [cf-billing-svc] [cf-toolbox] [lead] [--reply-to] ...` — so
// `ask` found no ticket, and the row posted an empty one and read the laptop's 400 for "not a
// reply ticket" as a refusal of a real answer. Built first and written once, a line lands whole.
const stub = (act = '') => `#!/bin/sh
rec="$(basename "$0")"
for a in "$@"; do rec="$rec [$a]"; done
printf '%s\\n' "$rec" >> "$MH_RAN"
${act}
echo "STUB $(basename "$0") ok on $MH_HOST"
`;
W('fleet-send', stub(`sock="\${CLAUDE_FLEET_SOCK:-}"; rto=""; rdir=""
while [ $# -gt 0 ]; do
  case "$1" in
    -s) sock="$2"; shift 2 ;;
    --reply-to) rto="$2"; shift 2 ;;
    --reply-dir) rdir="$2"; shift 2 ;;
    --why) shift 2 ;;
    --) shift; break ;;
    -*) shift ;;
    *) break ;;
  esac
done
sess="\${1:-}"; msg="\${2:-}"
if [ -n "$rto" ] && [ -n "\${CLAUDE_FLEET_DIR:-}" ]; then
  printf '%s\\037%s\\037%s\\n' "\${rto%%/*}" "\${rto#*/}" "$rdir" > "$CLAUDE_FLEET_DIR/$sock.$sess.reply-to"
  rm -f "$CLAUDE_FLEET_DIR/$sock.$sess.reply-to.armed"
fi
[ -n "$sock" ] && [ -n "$sess" ] && tmux -f /dev/null -L "$sock" has-session -t "=$sess" 2>/dev/null && tmux -f /dev/null -L "$sock" send-keys -t "$sess" -l "$msg"`));
for (const c of ['fleet-list', 'fleet-read', 'fleet-pause', 'fleet-resume', 'fleet-stop', 'fleet-worktrees', 'fleet-answer', 'fleet-hibernate', 'fleet-spawn']) W(c, stub());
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
  for (const name of projects) { fs.mkdirSync(path.join(dir, name), { recursive: true }); lines.push(`${name}\t${path.join(dir, name)}\twork`); }
  fs.writeFileSync(path.join(home, '.config', 'ghostfleet', 'projects'), lines.join('\n') + '\n');
  const port = await freePort();
  const h = { id, dir, home, port, base: `http://localhost:${port}`, ran: path.join(dir, 'ran'), log: path.join(dir, 'log'),
              fleet: path.join(home, '.claude', 'fleet'), cfg: path.join(dir, 'serve.json'), audit: path.join(dir, 'audit.jsonl'),
              peers: path.join(dir, 'serve-peers.json'), tickets: path.join(dir, 'reply-tickets') };
  // NOTIFY_DEBOUNCE=0: every delivery here is its own, and the relay's per-asker debounce would
  // otherwise make the second one's wake depend on how fast this file runs.
  h.env = { ...process.env, HOME: home, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', GHOSTFLEET_SERVE_CONFIG: h.cfg,
            GHOSTFLEET_SERVE_AUDIT: h.audit, MH_RAN: h.ran, MH_HOST: id, CLAUDE_FLEET_NOTIFIER: 'off',
            CLAUDE_FLEET_KNOW: 'off', CLAUDE_FLEET_NOTIFY_DEBOUNCE: '0' };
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
// a: the laptop, with acme-api. b: the vm, with toolbox and billing-svc.
const A = await host('a', ['acme-api']);
const B = await host('b', ['toolbox', 'billing-svc']);
if (!(await start(A)) || !(await start(B))) {
  is('both daemons come up', 'up', `down: ${fs.readFileSync(A.log, 'utf8').slice(0, 200)} | ${fs.readFileSync(B.log, 'utf8').slice(0, 200)}`);
  finish(1);
}
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const audit = (h) => { try { return fs.readFileSync(h.audit, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const inbox = (h, sock) => { try { return fs.readFileSync(path.join(h.fleet, `${sock}.inbox`), 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')); } catch { return []; } };
// The detail as a reader sees it. The relay's extraction ends every answer with the space its
// last newline became (hooks/fleet-event.sh, `tr '\n\r\t' '   '`) — a local row has it too, and
// the cap rows compare the two raw, so this only spares the other rows from spelling it.
const said = (r) => (r ? r.slice(1).map((x, i) => (i === 2 ? x.replace(/ $/, '') : x)).join('|') : 'no row');
const ranLines = (h, re) => fs.readFileSync(h.ran, 'utf8').split('\n').filter(l => re.test(l));

let c = A.cli('pair', '--as', 'laptop');
const pcode = (c.out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
c = B.cli('pair', A.base, pcode, '--as', 'vm');
is('the two machines pair', 0, c.code);
const vmOnA = (readJson(A.peers).peers || [])[0] || {}, lapOnB = (readJson(B.peers).peers || [])[0] || {};
const SECRETS = [vmOnA.out, vmOnA.in, lapOnB.out, lapOnB.in].filter(Boolean);
// Each machine lets the other's sessions act on it: the send is what carries the ask.
is('each machine lets the other\'s sessions send', '0 0', `${B.cli('pair', '--agents', 'on').code} ${A.cli('pair', '--agents', 'on').code}`);

// ── the panes ──────────────────────────────────────────────────────────────────────
// An ASKER is a lead at an empty composer — the box the relay's guard looks for before it types
// a wake into it (lib/input-state.sh). An ANSWERER is any pane the stub can type the ask into.
const RULE = '─'.repeat(40);
const asker = (sock, sess) => TX(sock, 'new-session', '-d', '-s', sess, '-x', '120', '-y', '20', `printf '%s\\n' '${RULE}' '❯ ' '${RULE}'; exec cat`);
const answerer = (sock, sess) => TX(sock, 'new-session', '-d', '-s', sess, '-x', '120', '-y', '20', `printf 'answerer %s up\\n' '${sess}'; exec cat`);
const screen = (sock, s) => TX(sock, 'capture-pane', '-p', '-J', '-t', s) || '';
asker('cf-acme-api', 'lead'); answerer('cf-toolbox', 'w1');
asker('cf-billing-svc', 'lead'); answerer('cf-acme-api', 'w1');
is('the asking and answering panes are up on both machines', true,
   !!(await until(() => screen('cf-acme-api', 'lead').includes('❯') && screen('cf-toolbox', 'w1').includes('answerer w1 up')
                      && screen('cf-billing-svc', 'lead').includes('❯') && screen('cf-acme-api', 'w1').includes('answerer w1 up'))));

// ── the lead sessions: the real stdio MCP server, as a session in a fleet runs it ─────────
function lead(h, sock, sess) {
  const env = { ...h.env, TMUX: `${process.env.TMUX_TMPDIR}/${sock},1,`, CLAUDE_FLEET_SLOT: sess, CLAUDE_FLEET_DIR: h.fleet };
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
      resolve({ isError: !!r.isError, text: (r.content && r.content[0] && r.content[0].text) || JSON.stringify(m.error || m) });
    });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
  return { call };
}
const lapLead = lead(A, 'cf-acme-api', 'lead');
const vmLead = lead(B, 'cf-billing-svc', 'lead');

// ── the answering session's turn: the real Stop hook ─────────────────────────────────────
// The ask's prompt starts a turn (UserPromptSubmit arms the address at the transcript's length),
// the turn writes its final message, and its Stop relays it — the order a real turn has.
const transcripts = new Map();
function hook(h, sock, slot, event, extraEnv = {}) {
  const key = `${h.id}/${sock}/${slot}`;
  if (!transcripts.has(key)) { const f = path.join(h.dir, `${sock}.${slot}.jsonl`); fs.writeFileSync(f, ''); transcripts.set(key, f); }
  const env = { ...h.env, CLAUDE_FLEET_DIR: h.fleet, CLAUDE_FLEET_SOCK: sock, CLAUDE_FLEET_SLOT: slot,
                PATH: `${path.join(RT, 'bin')}:${process.env.PATH}`, ...extraEnv };
  delete env.TMUX;
  const t0 = Date.now();
  const r = spawnSync('bash', [path.join(RT, 'hooks', 'fleet-event.sh')], { env, encoding: 'utf8', timeout: 60000,
    input: JSON.stringify({ hook_event_name: event, session_id: `sid-${slot}`, cwd: h.dir, transcript_path: transcripts.get(key) }) });
  return { ms: Date.now() - t0, code: r.status };
}
function turn(h, sock, slot, answer, extraEnv = {}) {
  hook(h, sock, slot, 'UserPromptSubmit', extraEnv);
  fs.appendFileSync(transcripts.get(`${h.id}/${sock}/${slot}`),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] } }) + '\n');
  return hook(h, sock, slot, 'Stop', extraEnv);
}
const ticketOf = (line) => (line.match(/\[--reply-to\] \[paired\/([A-Za-z0-9_-]+)\]/) || [])[1] || '';
const ask = async (L, project, prompt) => {
  const before = fs.readFileSync(project.endsWith('@vm') ? B.ran : A.ran, 'utf8').split('\n').length;
  const o = await L.call('fleet_send', { project, session: 'w1', prompt, reply_to: true });
  // The ask's own line: the hook's nudges go through the same stub, and carry no ticket.
  const line = fs.readFileSync(project.endsWith('@vm') ? B.ran : A.ran, 'utf8').split('\n').slice(before - 1).find(l => /^fleet-send .*\[--reply-to\] \[paired\//.test(l)) || '';
  return { o, line, ticket: ticketOf(line) };
};

// ── 1. the answer comes back to the session that asked ───────────────────────────────
let q = await ask(lapLead, 'toolbox@vm', 'what does the toolbox report say?');
const TK1 = q.ticket;
is('an ask with reply_to to toolbox@vm is sent', true, !q.o.isError && q.o.text.startsWith('on vm (toolbox@vm):'));
is('...and says the answer comes back here, once', true, /its answer comes back to this session when that turn ends, once/.test(q.o.text));
is('...carrying a one-use ticket as its return address, never the asker\'s', true, TK1.length >= 24 && !/cf-acme-api|reply-tickets/.test(q.line));
is('...a ticket the laptop issued and keeps, private to the owner', '600', (() => { try { return (fs.statSync(path.join(A.tickets, `${TK1}.json`)).mode & 0o777).toString(8); } catch { return 'none'; } })());
const pend = readJson(path.join(B.fleet, 'paired-reply', `${TK1}.json`));
is('the vm writes down where the answer goes: the pairing, and the session the signature named', 'the laptop|cf-acme-api/lead',
   `${pend.peer && pend.peer === lapOnB.id ? 'the laptop' : 'wrong pairing'}|${pend.to}`);
let h = turn(B, 'cf-toolbox', 'w1', 'the toolbox report is green: 14 checks, 0 failures');
let row = await until(() => inbox(A, 'cf-acme-api').find(r => r[1] === 'toolbox@vm/w1'));
is('the answer lands in the asking session\'s inbox, as a local answer does', 'toolbox@vm/w1|answered|the toolbox report is green: 14 checks, 0 failures',
   said(row));
is('...and on its screen: the wake a local answer gets', true,
   !!(await until(() => screen('cf-acme-api', 'lead').includes('[fleet] toolbox@vm/w1 answered your request: the toolbox report is green'))));
is('...saying where the whole reply is', true, /fleet_read with project "toolbox@vm" and session "w1"/.test(screen('cf-acme-api', 'lead')));
is('the ticket is spent', 'used', fs.existsSync(path.join(A.tickets, `${TK1}.used`)) && !fs.existsSync(path.join(A.tickets, `${TK1}.json`)) ? 'used' : 'live');
is('...the vm\'s record of it is gone, and so is the address the turn held', 'gone gone',
   `${fs.existsSync(path.join(B.fleet, 'paired-reply', `${TK1}.json`)) ? 'kept' : 'gone'} ${fs.existsSync(path.join(B.fleet, 'cf-toolbox.w1.reply-to')) ? 'kept' : 'gone'}`);
const lapDel = audit(A).filter(x => x.verb === 'reply' && x.ticket === TK1);
const vmDel = await until(() => audit(B).filter(x => x.verb === 'reply' && x.ticket === TK1).length && audit(B).filter(x => x.verb === 'reply' && x.ticket === TK1));
is('both machines audit it by its ticket: the laptop delivered, the vm sent', 'delivered|delivered',
   `${lapDel.map(x => x.result).join(',')}|${(vmDel || []).map(x => x.result).join(',')}`);
is('...the laptop naming the session on the vm that answered', 'vm cf-toolbox/w1', `${lapDel[0]?.origin_host} ${lapDel[0]?.origin_session}`);
is('...and neither log holds the answer\'s text', false, [...lapDel, ...(vmDel || [])].some(x => JSON.stringify(x).includes('14 checks')));

// ── signed requests made by hand, as the vm would make them ─────────────────────────────
const reply = async (body, { secret = lapOnB.out, pid = lapOnB.id, onBehalf = 'agent:cf-toolbox/w1' } = {}) => {
  const data = Buffer.from(JSON.stringify(body));
  const ts = Math.floor(Date.now() / 1000), nonce = crypto.randomBytes(18).toString('base64url');
  const canon = ['ghostfleet-pair-v1', pid, 'POST', '/api/pair/reply', String(ts), nonce, onBehalf || '-',
                 crypto.createHash('sha256').update(data).digest('hex')].join('\n');
  return request(A.base, 'POST', '/api/pair/reply', { body, headers: { 'x-fleet-pair': pid, 'x-fleet-pair-ts': String(ts), 'x-fleet-pair-nonce': nonce,
    'x-fleet-pair-sig': crypto.createHmac('sha256', secret).update(canon).digest('hex'), ...(onBehalf ? { 'x-fleet-on-behalf': onBehalf } : {}) } });
};
const rowsNow = () => inbox(A, 'cf-acme-api').length;

// ── 2. once ─────────────────────────────────────────────────────────────────────────
let n0 = rowsNow();
let r = await reply({ ticket: TK1, to: 'cf-acme-api/lead', text: 'SECOND-DELIVERY' });
is('a second delivery with the same ticket is refused', 409, r.status);
is('...saying it was used', true, /already been used/.test(r.json?.text || ''));
await sleep(300);
is('...and nothing more reaches the asker', true, rowsNow() === n0 && !screen('cf-acme-api', 'lead').includes('SECOND-DELIVERY'));

// ── 3. forged ───────────────────────────────────────────────────────────────────────
r = await reply({ ticket: crypto.randomBytes(18).toString('base64url'), to: 'cf-acme-api/lead', text: 'FORGED-TICKET' });
is('a ticket the laptop never issued is refused', 403, r.status);
is('...as never issued', true, /never issued/.test(r.json?.text || ''));
r = await reply({ ticket: 'x', to: 'cf-acme-api/lead', text: 'FORGED-TICKET' });
is('...and so is one that is not a ticket at all', 400, r.status);
r = await reply({ ticket: TK1, to: 'cf-acme-api/lead', text: 'FORGED-TICKET' }, { secret: 'x'.repeat(43) });
is('a reply signed with the wrong secret is refused before any ticket is looked at', 401, r.status);
r = await request(A.base, 'POST', '/api/pair/reply', { body: { ticket: TK1, to: 'cf-acme-api/lead', text: 'FORGED-TICKET' } });
is('...and an unsigned one is not even a paired request', 401, r.status);
await sleep(300);
is('none of them reached the asker', true, rowsNow() === n0 && !screen('cf-acme-api', 'lead').includes('FORGED-TICKET'));

// ── 4. only the session that asked ───────────────────────────────────────────────────
q = await ask(lapLead, 'toolbox@vm', 'second question');
const TK2 = q.ticket;
r = await reply({ ticket: TK2, to: 'cf-acme-api/w9', text: 'WRONG-SESSION' });
is('a reply to a session that never asked is refused', 403, r.status);
is('...in those words', true, /a session that did not ask/.test(r.json?.text || ''));
r = await reply({ ticket: TK2, to: 'cf-acme-api/lead', text: 'WRONG-PAIRING' }, { pid: 'not-a-pairing' });
is('...as is one over a pairing the laptop does not have', 401, r.status);
await sleep(300);
is('...nothing reached any pane or inbox', true, rowsNow() === n0 && !/WRONG-SESSION|WRONG-PAIRING/.test(screen('cf-acme-api', 'lead')));
is('...and the ticket was not spent by them: it is still owed its answer', true, fs.existsSync(path.join(A.tickets, `${TK2}.json`)));
h = turn(B, 'cf-toolbox', 'w1', 'second answer, still owed');
is('...which the real answer then delivers', true,
   !!(await until(() => inbox(A, 'cf-acme-api').some(x => x[1] === 'toolbox@vm/w1' && said(x).endsWith('|second answer, still owed')))));
const refusedOnA = audit(A).filter(x => x.verb === 'reply' && x.result === 'refused').map(x => x.output);
is('the laptop audits each refusal, saying why', 'used never-issued not-a-ticket wrong-session',
   ['already been used', 'never issued', 'not a reply ticket', 'did not ask'].map((w, i) => refusedOnA.some(o => o.includes(w)) ? ['used', 'never-issued', 'not-a-ticket', 'wrong-session'][i] : 'missing').join(' '));

// ── 5. expired ──────────────────────────────────────────────────────────────────────
q = await ask(lapLead, 'toolbox@vm', 'a question answered a day late');
const TK3 = q.ticket;
const tf = path.join(A.tickets, `${TK3}.json`);
if (fs.existsSync(tf)) fs.writeFileSync(tf, JSON.stringify({ ...readJson(tf), exp: Math.floor(Date.now() / 1000) - 60 }) + '\n', { mode: 0o600 });
n0 = rowsNow();
h = turn(B, 'cf-toolbox', 'w1', 'LATE-ANSWER-TEXT');
const vmLate = await until(() => audit(B).find(x => x.verb === 'reply' && x.ticket === TK3));
is('an expired ticket is refused: the vm is told so', 'refused', vmLate?.result);
is('...in words that say expired', true, /expired/.test(vmLate?.output || ''));
row = inbox(A, 'cf-acme-api').slice(n0).find(x => x[1] === 'toolbox@vm/w1');
is('...the asker\'s inbox says an answer came too late, and where to read it', true,
   !!row && /came back after its reply ticket had expired/.test(row[3]) && /fleet_read on toolbox@vm, session w1/.test(row[3]));
is('...without the answer\'s text, and with no wake', true, !!row && !row[3].includes('LATE-ANSWER-TEXT') && !screen('cf-acme-api', 'lead').includes('LATE-ANSWER-TEXT'));
is('...and the ticket is spent', true, fs.existsSync(path.join(A.tickets, `${TK3}.used`)) && !fs.existsSync(tf));

// ── 6. the cap: the excerpt a local answer gets ─────────────────────────────────────────
// The same 600-character answer, with characters that are several bytes each, answered once to
// the laptop and once to a session on the vm's own machine: the two must be the same 220.
const LONG = Array.from({ length: 60 }, (_, i) => `é${i % 10}—x${'ab'.slice(i % 2)}·`).join(' ').padEnd(600, 'ñ');
q = await ask(lapLead, 'toolbox@vm', 'a long answer, please');
const TK4 = q.ticket;
h = turn(B, 'cf-toolbox', 'w1', LONG);
const paired = await until(() => inbox(A, 'cf-acme-api').find(x => x[1] === 'toolbox@vm/w1' && x[3].startsWith('é0')));
fs.writeFileSync(path.join(B.fleet, 'cf-toolbox.w1.reply-to'), `cf-billing-svc${US}lead${US}${B.fleet}\n`);
h = turn(B, 'cf-toolbox', 'w1', LONG);
const local = await until(() => inbox(B, 'cf-billing-svc').find(x => x[1] === 'toolbox/w1' && x[3].startsWith('é0')));
is('an answer longer than the cap is cut as a local one is: the same text', true, !!paired && !!local && paired[3] === local[3]);
is('...220 characters, none of them cut in half', '220 no', `${paired ? Array.from(paired[3]).length : 0} ${paired && paired[3].includes('�') ? 'yes' : 'no'}`);
r = await (async () => { q = await ask(lapLead, 'toolbox@vm', 'one more'); return reply({ ticket: q.ticket, to: 'cf-acme-api/lead', text: 'Ω'.repeat(5000) }); })();
const huge = await until(() => inbox(A, 'cf-acme-api').find(x => x[1] === 'toolbox@vm/w1' && x[3].startsWith('Ω')));
// A refusal says which: "400 0" alone read as the laptop refusing the body, not the row's own empty ticket.
is('...and a peer that sends more than the cap is cut on arrival too', '200 220',
   `${r.status}${r.status === 200 ? '' : ` (${r.json?.text || 'no text'}; ${q.ticket ? 'with the ask\'s ticket' : 'no ticket was read from the ask'})`} ${huge ? Array.from(huge[3]).length : 0}`);
fs.rmSync(path.join(B.fleet, 'paired-reply', `${q.ticket}.json`), { force: true });

// ── 7. the other direction: the vm asks the laptop ──────────────────────────────────────
q = await ask(vmLead, 'acme-api@laptop', 'the laptop side, please');
is('the vm\'s lead asks acme-api@laptop with reply_to', true, !q.o.isError && q.o.text.startsWith('on laptop (acme-api@laptop):') && q.ticket.length >= 24);
h = turn(A, 'cf-acme-api', 'w1', 'the laptop side is fine');
is('...and its answer comes back to the vm\'s lead', 'acme-api@laptop/w1|answered|the laptop side is fine',
   said(await until(() => inbox(B, 'cf-billing-svc').find(x => x[1] === 'acme-api@laptop/w1'))));
is('...onto its screen', true, !!(await until(() => screen('cf-billing-svc', 'lead').includes('[fleet] acme-api@laptop/w1 answered your request: the laptop side is fine'))));

// ── 8. the asking machine is down when the answer is ready ───────────────────────────────
q = await ask(lapLead, 'toolbox@vm', 'asked just before the laptop went away');
const TK5 = q.ticket;
try { process.kill(A.kid.pid, 'SIGKILL'); } catch {}
for (let i = 0; i < 50 && A.kid.exitCode === null && A.kid.signalCode === null; i++) await sleep(50);
const WIN = 6;
h = turn(B, 'cf-toolbox', 'w1', 'nobody is there to take this', { CLAUDE_FLEET_PAIRED_REPLY_WINDOW: String(WIN), CLAUDE_FLEET_PAIRED_REPLY_BACKOFF: '0.5' });
// Asked the moment the hook returns: a hook that waited for its sender would come back only
// after the sender had settled, with the row below already written.
const settledAtReturn = audit(B).some(x => x.verb === 'reply' && x.ticket === TK5);
if (process.env.PRR_DEBUG) process.stderr.write(`stop hook with the laptop down: ${h.ms}ms\n`);
is('with the laptop down, the Stop hook returns while its answer is still being retried', 'returned, still trying',
   `${h.code === 0 ? 'returned' : `exit ${h.code}`}, ${settledAtReturn ? 'already settled' : 'still trying'}`);
const t0 = Date.now();
const gaveUp = await until(() => audit(B).find(x => x.verb === 'reply' && x.ticket === TK5), 20000);
is('...the vm tries again over its window, then gives up', 'gave up', gaveUp?.result);
is('...after more than one try, within the window', true, /over [2-9]\d* tries/.test(gaveUp?.output || '') && Date.now() - t0 < (WIN + 8) * 1000);
is('...saying the answer stays readable with fleet_read', true, /fleet_read/.test(gaveUp?.output || ''));
is('...and nothing is left owed on the vm', false, fs.existsSync(path.join(B.fleet, 'paired-reply', `${TK5}.json`)));

// ── the audit chains, and the secret ───────────────────────────────────────────────────
is('both chains verify', 'yes yes', [A, B].map(x => /chain intact/.test(x.cli('audit', '--verify').out) ? 'yes' : 'no').join(' '));
const surfaces = [fs.readFileSync(A.audit, 'utf8'), fs.readFileSync(B.audit, 'utf8'), fs.readFileSync(A.log, 'utf8'), fs.readFileSync(B.log, 'utf8'),
                  fs.readFileSync(A.ran, 'utf8'), fs.readFileSync(B.ran, 'utf8'), screen('cf-acme-api', 'lead'), screen('cf-toolbox', 'w1')];
is('the pairing secret is in no audit row, log line, command line or pane', 0, SECRETS.filter(x => surfaces.some(t => t.includes(x))).length);
is('no ticket is shown in the answering pane', false, [TK1, TK2, TK3, TK4, TK5].some(t => screen('cf-toolbox', 'w1').includes(t)));

finish(0);
