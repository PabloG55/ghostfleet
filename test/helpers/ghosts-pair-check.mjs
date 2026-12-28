#!/usr/bin/env node
// ghosts-pair-check — one Ghosts screen for two paired machines, on two real daemons.
//
//     node test/helpers/ghosts-pair-check.mjs [root]     # "name <US> want <US> got" rows
//     GHOSTS_PAIR_SHOTS=<dir> node …                     # also keep the screen at 393 and 1440
//
// `root` is a checkout whose bin/, hooks/, lib/, mcp/, mods/, tmux/ and web/ are run; it defaults
// to this one. Pointed at a `git archive` of a daemon that kept ghosts from every paired machine,
// the rows about the other machine go red for their own reasons: its roster never arrives, a
// ghost verb naming it is run on the wrong machine or on no ghost at all, and the screen draws
// one machine.
//
// THE SHAPE OF WHAT IT GUARDS. The phone talks to one machine (a, "laptop") and reaches a second
// (b, "vm") through the pairing, as it does for projects. Each has its own ghosts. What crosses
// is talking to a ghost and keeping it going: its roster, its chat, a message, a start, a stop,
// a held call answered, a question answered, a new one made there. What never crosses is what
// a ghost IS: its settings, its rules, its skills, removing it. Those are refused on a, by name,
// and refused again by b if a signed request asks for one directly — so neither side alone can
// widen what a ghost on the other may do.
//
// TWO HOSTS, each its own HOME, serve.json, audit log, port and ghosts folder. Everything is real
// except what would start or read a session: fleet-companion, fleet-stop, fleet-pause, fleet-send
// and fleet-model write down what they were asked, fleet-read serves a file, and fleet-grid draws
// the ghosts' cards from a file. The daemons and Chrome are this script's children, killed by the
// pids it captured, never by pattern.
import './isolated.mjs';
import { rmDir } from './reap.mjs';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Authenticator, request } from './serve-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The screen's memory figure in English (web/ui/ghosts.jsx gb), written out here rather than
// imported: a row that took it from the module it tests would pass on any figure at all.
const gbEn = (bytes) => { const b = Number(bytes) || 0, mb = Math.round(b / 2 ** 20 / 10) * 10;
  return mb < 1000 ? `${mb.toLocaleString('en')}\u00a0MB` : `${(b / 2 ** 30).toLocaleString('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}\u00a0GB`; };
const SRC = path.resolve(process.argv[2] || process.env.GHOSTS_PAIR_SOURCE || path.join(HERE, '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + JSON.stringify(want) + US + JSON.stringify(got));
const kids = [];
let browser = null;
const T = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'ghosts-pair.')));
if (!process.env.TMUX_TMPDIR) { process.env.TMUX_TMPDIR = path.join(T, 'tx'); fs.mkdirSync(process.env.TMUX_TMPDIR, { mode: 0o700 }); }
// The ghosts fleet's tmux as both daemons read it (lib/ghosts.mjs tmuxRows): one server under this
// run's TMUX_TMPDIR, shared by the two hosts, each counting only the panes named for its own
// ghosts. Only the sessions this script made are ever killed, each by its exact name.
const tx = (...a) => spawnSync('tmux', ['-u', '-L', 'cf-ghosts', '-f', '/dev/null', ...a], { encoding: 'utf8', timeout: 10000, env: { ...process.env, TMUX: '' } });
const upSessions = [];
// The vm's project of its own, for the lead that is a ghost there: a server of its own, ended by name.
const tb = (...a) => spawnSync('tmux', ['-u', '-L', 'cf-toolbox', '-f', '/dev/null', ...a], { encoding: 'utf8', timeout: 10000, env: { ...process.env, TMUX: '' } });
let leadUp = false;
async function finish(code = 0) {
  for (const s of upSessions) tx('kill-session', '-t', `=${s}`);
  if (leadUp) tb('kill-session', '-t', '=master');
  try { await browser?.close(); } catch {}
  for (const k of kids) { try { process.kill(k.pid, 'SIGKILL'); } catch {} }
  console.log(rows.join('\n'));
  try { rmDir(T); } catch {}
  process.exit(code);
}
process.on('uncaughtException', (e) => { console.error(String(e && e.stack || e)); finish(1); });
process.on('unhandledRejection', (e) => { console.error(String(e && e.stack || e)); finish(1); });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const lines = (f) => read(f).split('\n').filter(Boolean);
async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) { let v; try { v = await fn(); } catch { v = false; } if (v || Date.now() > end) return v; await sleep(120); }
}

// ── one runtime, both hosts ─────────────────────────────────────────────────────────
const RT = path.join(T, 'rt');
for (const d of ['bin', 'hooks', 'lib', 'mcp', 'mods', 'tmux', 'web']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
if (fs.existsSync(path.join(SRC, 'install.sh'))) fs.copyFileSync(path.join(SRC, 'install.sh'), path.join(RT, 'install.sh'));
// Each stub writes its argv to the host's own log ($GP_RAN), so "it ran on the vm and not here"
// is a line in one file and none in the other.
for (const c of ['fleet-companion', 'fleet-stop', 'fleet-pause']) {
  fs.writeFileSync(path.join(RT, 'bin', c), `#!/bin/sh\nprintf '%s %s\\n' '${c}' "$*" >> "$GP_RAN"\necho 'ok'\n`, { mode: 0o755 });
}
fs.writeFileSync(path.join(RT, 'bin', 'fleet-send'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$GP_SENT"\necho 'fleet-send: delivered'\n`, { mode: 0o755 });
fs.writeFileSync(path.join(RT, 'bin', 'fleet-model'), `#!/bin/sh\ncase "$*" in *--models*) echo '{"claude":[{"id":"opus","name":"Opus"},{"id":"sonnet","name":"Sonnet"},{"id":"haiku","name":"Haiku"}]}'; exit 0 ;; esac\necho 'fleet-model: it moves when its turn ends'\n`, { mode: 0o755 });
fs.writeFileSync(path.join(RT, 'bin', 'fleet-read'), `#!/bin/sh\ns=''\nwhile [ $# -gt 0 ]; do case "$1" in -s|--limit|--before|--unless) shift ;; --json) ;; *) s="$1" ;; esac; shift; done\nf="$GP_PAGES/$s.json"\nif [ -f "$f" ]; then cat "$f"; else printf '{"session":"%s","total":0,"stamp":"none","messages":[],"next_before":null}\\n' "$s"; fi\n`, { mode: 0o755 });
fs.writeFileSync(path.join(RT, 'bin/fleet-grid.mjs'), `// '--json'
import fs from 'node:fs';
let cards = [];
if (/^cf-(\\w+-)?ghosts$/.test(process.argv[2] || '')) { try { cards = JSON.parse(fs.readFileSync(process.env.GP_CARDS, 'utf8')); } catch {} }
// A project's lead, for a session that is a ghost; with a .slow beside it, a fleet that takes its time.
else { try { cards = JSON.parse(fs.readFileSync(process.env.GP_CARDS + '.lead', 'utf8')); } catch {}
  if (cards.length && fs.existsSync(process.env.GP_CARDS + '.slow')) await new Promise(r => setTimeout(r, 7000)); }
console.log(JSON.stringify({ project: process.argv[2], cards, free_worktrees: [], sessions: [],
  counts: { need_you: 0, working: 0, ready: 0, parked: 0, lost: 0, total: cards.length } }));
`);

// ── the two hosts ───────────────────────────────────────────────────────────────────
async function host(id, project) {
  const dir = path.join(T, id), home = path.join(dir, 'home'), cfg = path.join(home, '.config', 'ghostfleet');
  fs.mkdirSync(cfg, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude', 'fleet'), { recursive: true });
  fs.mkdirSync(path.join(dir, project), { recursive: true });
  fs.writeFileSync(path.join(cfg, 'projects'), `${project}\t${path.join(dir, project)}\twork\n`);
  fs.writeFileSync(path.join(cfg, 'local-trust'), 'on\n');
  fs.writeFileSync(path.join(cfg, 'automations.enabled'), 'on\n');
  fs.writeFileSync(path.join(cfg, 'ui-mode'), 'ghosts\n');              // Ghosts-only, chosen already (web/ui/mode.jsx)
  const port = await freePort();
  const h = { id, dir, home, port, origin: `http://localhost:${port}`, b127: `http://127.0.0.1:${port}`,
              gh: path.join(dir, 'ghosts'), fleet: path.join(home, '.claude', 'fleet'), trust: path.join(cfg, 'local-trust'),
              ran: path.join(dir, 'ran'), sent: path.join(dir, 'sent'), cards: path.join(dir, 'cards.json'), pages: path.join(dir, 'pages'),
              cfg: path.join(dir, 'serve.json'), audit: path.join(dir, 'audit.jsonl'), log: path.join(dir, 'log') };
  fs.mkdirSync(h.pages);
  for (const f of [h.ran, h.sent]) fs.writeFileSync(f, '');
  fs.writeFileSync(h.cards, '[]');
  h.env = { ...process.env, HOME: home, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', SHELL: '/bin/sh', ENV: '',
            GHOSTFLEET_SERVE_CONFIG: h.cfg, GHOSTFLEET_SERVE_AUDIT: h.audit,
            GP_RAN: h.ran, GP_SENT: h.sent, GP_CARDS: h.cards, GP_PAGES: h.pages };
  for (const k of Object.keys(h.env)) if (k.startsWith('CLAUDE_FLEET_') && k !== 'CLAUDE_FLEET_AWAKE') delete h.env[k];
  delete h.env.CLAUDE_CONFIG_DIR; delete h.env.GHOSTFLEET_SECRET_KEYCHAIN;
  Object.assign(h.env, { CLAUDE_FLEET_GHOSTS_HOME: h.gh, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', GHOSTFLEET_SECRET_FILE_KEY: '1' });
  // MEMORY, as each daemon reads it (lib/ghost-capacity.mjs): a real capture of a roomy Linux host,
  // its own per machine, so no row depends on the runner's memory and one machine can be filled
  // while the other is not. The keeper is off: only the ghosts shown Working have a session behind
  // them, and a keeper would restart each of the rest on its first look, into the rows that count
  // what started. h.ps, once set, is the process table every reading gets (memory/ps: pid ppid
  // rss-kB), so a ghost with a live session is sized as this check says, whatever capture is in.
  h.mem = path.join(dir, 'memory');
  h.ps = null;
  h.setMemory = (name) => { fs.rmSync(h.mem, { recursive: true, force: true }); fs.cpSync(path.join(HERE, '..', 'fixtures', 'memory', name), h.mem, { recursive: true });
    if (h.ps) fs.writeFileSync(path.join(h.mem, 'ps'), h.ps); };
  h.setMemory('linux-host');
  Object.assign(h.env, { GHOSTFLEET_MEMORY_ROOT: h.mem, CLAUDE_FLEET_GHOSTS_KEEP: 'off' });
  // THE SCREEN, a stand-in Mac with both switches off for each, and an opener that writes down what
  // it was handed (lib/ghosts.mjs screenSetup): a setup that got across would open nothing on the
  // machine this check runs on, and would be a line in that host's file.
  h.scr = path.join(dir, 'screen'); h.opened = path.join(dir, 'opened');
  fs.cpSync(path.join(HERE, '..', 'fixtures', 'screen', 'mac-no-grant'), h.scr, { recursive: true });
  fs.writeFileSync(path.join(dir, 'open-stub'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${h.opened}'\n`, { mode: 0o755 });
  Object.assign(h.env, { GHOSTFLEET_SCREEN_ROOT: h.scr, GHOSTFLEET_SCREEN_OPEN: path.join(dir, 'open-stub') });
  h.cli = (...args) => { try { return { code: 0, out: execFileSync('node', [path.join(RT, 'bin', 'fleet-serve.mjs'), ...args], { env: h.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }) }; }
                          catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }; } };
  h.cli('init', '--bind', '127.0.0.1', '--port', String(port), '--rp-id', 'localhost', '--origin', h.origin);
  const c = JSON.parse(fs.readFileSync(h.cfg, 'utf8'));
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(h.cfg, JSON.stringify(c, null, 2));
  // This machine's own client, under local trust: what the screen on it sends.
  h.api = (method, route, body, headers = {}) => request(h.b127, method, route, { headers: { host: `localhost:${port}`, origin: h.origin, ...headers }, body });
  h.meta = (slug) => json(path.join(h.gh, slug, '.ghost.json'));
  h.audit_ = () => lines(h.audit).map(l => { try { return JSON.parse(l); } catch { return {}; } });
  h.mark = () => ({ ran: lines(h.ran).length, sent: lines(h.sent).length });
  h.ranSince = (m) => lines(h.ran).slice(m.ran);
  h.sentSince = (m) => lines(h.sent).slice(m.sent);
  return h;
}
async function start(h) {
  const k = spawn('node', [`--title=ghostfleet-test:${process.env.TMUX_TMPDIR || T}/fleet-serve.mjs`, path.join(RT, 'bin', 'fleet-serve.mjs')],
                  { env: h.env, stdio: ['ignore', fs.openSync(h.log, 'a'), fs.openSync(h.log, 'a')] });
  kids.push(k); h.kid = k;
  if (process.env.TMUX_TMPDIR) try { fs.appendFileSync(path.join(process.env.TMUX_TMPDIR, 'serve.pids'), `${k.pid}\n`); } catch {}
  for (let i = 0; i < 100; i++) {
    const r = await request(h.b127, 'GET', '/healthz').catch(() => null);
    if (r && r.status === 200) return true;
    if (k.exitCode !== null) break;
    await sleep(100);
  }
  return false;
}
const stop = async (h) => { const k = h.kid; if (!k || k.exitCode !== null) return; await new Promise(r => { k.once('exit', r); try { process.kill(k.pid, 'SIGKILL'); } catch { r(); } }); };

const A = await host('a', 'acme-api');
const B = await host('b', 'toolbox');
const enrollCode = (A.cli('enroll', 'phone').out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
if (!(await start(A)) || !(await start(B))) {
  is('both daemons come up', 'up', `down: ${read(A.log).slice(0, 300)} | ${read(B.log).slice(0, 300)}`);
  await finish(1);
}

// ── a ghosts fleet on each ──────────────────────────────────────────────────────────
const made = [
  await A.api('POST', '/api/ghosts/new', { ghost: { name: 'Steady Heron', color: 'teal', principal: true, role: 'Runs my day.', about: 'Runs my day' } }),
  await B.api('POST', '/api/ghosts/new', { ghost: { name: 'Amber Otter', color: 'yellow', principal: true, role: 'Watches the acme-api build and says when it breaks.', about: 'Watches the acme-api build' } }),
  await B.api('POST', '/api/ghosts/new', { ghost: { name: 'Quiet Tern', color: 'red', role: 'Reads the support inbox each morning.', about: 'Reads the support inbox' } }),
];
is('a ghosts fleet on each machine', [200, 200, 200], made.map(r => r.status));
fs.writeFileSync(A.cards, JSON.stringify([{ name: 'steady-heron', status: 'working', age: 5, msg: '' }]));
fs.writeFileSync(B.cards, JSON.stringify([{ name: 'amber-otter', status: 'working', age: 40, msg: '' }, { name: 'quiet-tern', status: 'ready', asleep: true, age: 7200, msg: '' }]));
// THE GHOSTS SHOWN WORKING ARE UP: each has a real session (a sleep) on the ghosts socket, and its
// own machine's process table gives it a size. With the cards alone, the foot under the roster said
// "No ghosts running" beside a ghost marked Working, because capacity() counts sessions, not cards.
// The vm's is up too, so a foot that added the vm's ghosts to this machine's would say 2, not 1.
// A server that already holds sessions is not this script's, and nothing is added to it.
const before = tx('list-sessions', '-F', '#{session_name}');
if (before.status === 0 && before.stdout.trim()) is('the ghosts socket is this run\'s own, with nothing on it yet', '', before.stdout.trim());
else for (const s of ['steady-heron', 'amber-otter']) if (tx('new-session', '-d', '-s', s, 'sleep 900').status === 0) upSessions.push(s);
const panePid = new Map((tx('list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}').stdout || '').trim().split('\n').map(l => l.split('\t')).map(([n, p]) => [n, Number(p)]));
const HERON_KB = 557056;
A.ps = `${panePid.get('steady-heron')} 1 ${HERON_KB}\n`; A.setMemory('linux-host');
B.ps = `${panePid.get('amber-otter')} 1 491520\n`; B.setMemory('linux-host');
const now = Math.floor(Date.now() / 1000);
fs.writeFileSync(path.join(A.pages, 'steady-heron.json'), JSON.stringify({ session: 'steady-heron', total: 2, stamp: 'a', next_before: null, messages: [
  { role: 'user', ts: now - 600, text: 'What needs me today?' },
  { role: 'assistant', ts: now - 590, text: 'Two reviews on acme-web and a reply from billing-svc.' }] }));
fs.writeFileSync(path.join(B.pages, 'amber-otter.json'), JSON.stringify({ session: 'amber-otter', total: 2, stamp: 'a', next_before: null, messages: [
  { role: 'user', ts: now - 900, text: 'Is the acme-api build green?' },
  { role: 'assistant', ts: now - 880, text: 'Green since 09:12. I\'ll tell you the moment it breaks.' }] }));

// ── one machine: nothing changes ────────────────────────────────────────────────────
const alone = (await A.api('GET', '/api/ghosts')).json || {};
is('one machine: the roster has no machines in it and no ghost carries one',
   [false, ['steady-heron'], false], ['hosts' in alone, (alone.ghosts || []).map(g => g.slug), (alone.ghosts || []).some(g => 'host' in g || 'host_key' in g)]);

// ── the pairing ─────────────────────────────────────────────────────────────────────
const pa = new Authenticator({ rpId: 'localhost', origin: A.origin });
await pa.enroll(A.origin, enrollCode);
const pcode = (A.cli('pair', '--as', 'laptop').out.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/) || [''])[0];
is('the two hosts pair', 0, B.cli('pair', A.origin, pcode, '--as', 'vm').code);
const P = await import(pathToFileURL(path.join(RT, 'lib', 'peers.mjs')).href);
const toB = P.loadPeers(P.peersFile(A.cfg)).peers[0];                        // a's record of b: signs as a
const signed = (method, pathq, body) => P.peerRequest(toB, { method, pathq, body, onBehalf: 'phone', timeout: 15000 });

// ── the roster carries both machines ────────────────────────────────────────────────
const roster = async () => (await A.api('GET', '/api/ghosts')).json || {};
const both = await roster();
const of = (v, slug, key) => (v.ghosts || []).find(g => g.slug === slug && (g.host_key || '') === key) || null;
is('the list carries both machines: this one first, then the vm, each answering',
   [['', true, true], ['vm', false, true]], (both.hosts || []).map(h => [h.key, !!h.self, h.online]));
is('...each ghost with its machine, this machine\'s first and unchanged',
   [['steady-heron', 'laptop', ''], ['amber-otter', 'vm', 'vm'], ['quiet-tern', 'vm', 'vm']],
   (both.ghosts || []).map(g => [g.slug, g.host, g.host_key]));
is('...a vm ghost is addressed as the vm\'s ghosts project, as any of its projects is', 'ghosts@vm', of(both, 'amber-otter', 'vm')?.project ?? null);
is('...with its own state and colour from the vm', ['yellow', 'working'], [of(both, 'amber-otter', 'vm')?.color, of(both, 'amber-otter', 'vm')?.status]);
is('...and where the vm keeps them on its disk is not sent', false, JSON.stringify(both).includes(B.gh));

// ── a send reaches the peer's ghost ─────────────────────────────────────────────────
{
  const ma = A.mark(), mb = B.mark();
  const project = of(both, 'amber-otter', 'vm')?.project || 'ghosts';
  const r = await A.api('POST', '/api/verb', { tool: 'fleet_send', args: { project, session: 'amber-otter', prompt: 'Check the acme-api build again.' } });
  is('a send to the vm\'s ghost, at the address the roster gave, reaches it on the vm', [200, 1, 0],
     [r.status, B.sentSince(mb).filter(l => l.includes('amber-otter') && l.includes('Check the acme-api build again.')).length, A.sentSince(ma).length]);
  const page = await A.api('GET', `/api/session?project=${encodeURIComponent(project)}&session=amber-otter`);
  is('...and its conversation is read from the vm', true, JSON.stringify(page.json || {}).includes('Green since 09:12'));
}

// ── start and stop, across ──────────────────────────────────────────────────────────
{
  const ma = A.mark(), mb = B.mark();
  const st = await A.api('POST', '/api/ghosts/start', { slug: 'quiet-tern', host: 'vm' });
  is('Start on the vm\'s ghost starts it on the vm, in the vm\'s ghosts folder, and nothing here', [200, true, 0],
     [st.status, B.ranSince(mb).some(l => l === `fleet-companion -s cf-ghosts --as quiet-tern --resume ${path.join(B.gh, 'quiet-tern')}`
                                       || l === `fleet-companion -s cf-ghosts --as quiet-tern ${path.join(B.gh, 'quiet-tern')}`) || B.ranSince(mb), A.ranSince(ma).length]);
  const ma2 = A.mark(), mb2 = B.mark();
  const sp = await A.api('POST', '/api/ghosts/stop-turn', { slug: 'amber-otter', host: 'vm' });
  is('Stop on the vm\'s ghost ends its turn on the vm, and nothing here', [200, true, 0],
     [sp.status, B.ranSince(mb2).some(l => /^fleet-pause -s cf-ghosts --interrupt amber-otter$/.test(l)) || [B.ranSince(mb2), sp.json?.text], A.ranSince(ma2).length]);
  const ma3 = A.mark();
  const own = await A.api('POST', '/api/ghosts/stop-turn', { slug: 'steady-heron' });
  is('...and Stop on this machine\'s ghost is the same route, run here', [200, true], [own.status, A.ranSince(ma3).some(l => /^fleet-pause -s cf-ghosts --interrupt steady-heron$/.test(l)) || [A.ranSince(ma3), own.json?.text]]);
}

// ── a held call on the peer, answered from home ─────────────────────────────────────
// The call is held the way claude holds one: the ghost's own PreToolUse hook, read out of its
// .claude/settings.json on the vm and run there with the call on stdin.
const hookCmd = (h, slug) => ((json(path.join(h.gh, slug, '.claude/settings.json'))?.hooks?.PreToolUse) || [])
  .flatMap(e => e?.hooks || []).map(x => x?.command).find(c => /fleet-ghost-guard/.test(c || '')) || null;
const hold = (h, slug, item) => {
  const cmd = hookCmd(h, slug);
  if (!cmd) return 'no hook';
  const r = spawnSync('/bin/sh', ['-c', cmd], { env: { ...h.env, CLAUDE_FLEET_SOCK: 'cf-ghosts', CLAUDE_FLEET_SLOT: slug }, encoding: 'utf8', timeout: 60000,
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `curl -s -X POST http://127.0.0.1:8899/notes -d item=${item}` }, cwd: path.join(h.gh, slug) }) });
  let j = null; try { j = JSON.parse(r.stdout); } catch {}
  return j?.hookSpecificOutput?.permissionDecision === 'deny' && /asked to be asked first/.test(j.hookSpecificOutput.permissionDecisionReason || '') ? 'held' : `not held: ${(r.stdout || r.stderr).slice(0, 120)}`;
};
const openHolds = (h, slug) => (h.meta(slug)?.holds || []).filter(x => !x.state);
{
  const held = hold(B, 'quiet-tern', 1);
  const h1 = openHolds(B, 'quiet-tern').at(-1);
  const listed = (of(await roster(), 'quiet-tern', 'vm')?.holds || []).filter(x => !x.state).map(x => x.id);
  is('a call held on the vm is in the roster here, on the vm\'s ghost', ['held', true], [held, !!h1 && listed.includes(h1.id)]);
  const mb = B.mark();
  const once = await A.api('POST', '/api/ghosts/hold-answer', { slug: 'quiet-tern', id: h1?.id, answer: 'once', host: 'vm' });
  is('Allow once, answered here, is kept on the vm and the ghost there is told', [200, 'once', true],
     [once.status, (B.meta('quiet-tern')?.holds || []).find(x => x.id === h1?.id)?.state ?? null, B.sentSince(mb).some(l => l.includes('-- quiet-tern') && /allowed it once/.test(l))]);
  hold(B, 'quiet-tern', 2);
  const h2 = openHolds(B, 'quiet-tern').at(-1);
  const always = await A.api('POST', '/api/ghosts/hold-answer', { slug: 'quiet-tern', id: h2?.id, answer: 'always', host: 'vm' });
  is('Always, answered here, allows that one call on the vm, nothing wider', [200, [{ kind: 'http', method: 'POST', host: '127.0.0.1:8899', path: '/notes' }]],
     [always.status, (B.meta('quiet-tern')?.guard?.allows || []).map(({ id, at, ...x }) => x)]);
  // ...taken back on the vm itself (a setting, so only there), and the next one is Don't.
  await B.api('POST', '/api/ghosts/allow-remove', { slug: 'quiet-tern', id: (B.meta('quiet-tern')?.guard?.allows || [])[0]?.id });
  hold(B, 'quiet-tern', 3);
  const h3 = openHolds(B, 'quiet-tern').at(-1);
  const no = await A.api('POST', '/api/ghosts/hold-answer', { slug: 'quiet-tern', id: h3?.id, answer: 'no', host: 'vm' });
  is('Don\'t, answered here, is kept on the vm', [200, 'no'], [no.status, (B.meta('quiet-tern')?.holds || []).find(x => x.id === h3?.id)?.state ?? null]);
}
// A question the ghost asked in its box: answered here, delivered to it there.
{
  const r = spawnSync(process.execPath, [path.join(RT, 'bin/fleet-ghost.mjs'), 'ask', 'Which branch should I watch?'],
    { env: { ...B.env, CLAUDE_FLEET_SOCK: 'cf-ghosts', CLAUDE_FLEET_SLOT: 'amber-otter' }, encoding: 'utf8', timeout: 60000 });
  const ask = (B.meta('amber-otter')?.asks || []).filter(x => !x.answered).at(-1);
  const mb = B.mark();
  const ans = await A.api('POST', '/api/ghosts/ask-answer', { slug: 'amber-otter', id: ask?.id, text: 'main', host: 'vm' });
  is('a question the vm\'s ghost asked is answered here and sent to it there', [0, 200, true, true],
     [r.status, ans.status, !!(B.meta('amber-otter')?.asks || []).find(x => x.id === ask?.id)?.answered, B.sentSince(mb).some(l => l.includes('amber-otter') && /main/.test(l))]);
}

// ── New ghost on the peer starts there ──────────────────────────────────────────────
// The introduction's last answer starts its session, so it takes a passkey; a passkey works only
// where it was made, so this machine checks it before the hop. Local trust is off for these rows,
// so the enrolled phone is what asks.
{
  const say = (body, assertion) => pa.api(A.origin, 'POST', '/api/ghosts/setup', body, assertion ? { headers: { 'x-fleet-assertion': JSON.stringify(assertion) } } : {});
  fs.writeFileSync(A.trust, 'off\n');
  const ma = A.mark(), mb = B.mark();
  const opened = await say({ new: true, host: 'vm' });
  const slug = opened.json?.ghost?.slug || '';
  is('New ghost on the vm is made in the vm\'s ghosts folder, and not here', [200, 'vm', true, false],
     [opened.status, opened.json?.host_key ?? null, !!slug && !!B.meta(slug), !!slug && fs.existsSync(path.join(A.gh, slug))]);
  await say({ slug, host: 'vm', answer: { step: 'name', keep: true } });
  await say({ slug, host: 'vm', answer: { step: 'color', color: 'green' } });
  const bare = await say({ slug, host: 'vm', answer: { step: 'role', skip: true } });
  is('...its last answer without a passkey is refused here, and nothing starts on the vm', [428, 'passkey', 0],
     [bare.status, bare.json?.needs ?? null, B.ranSince(mb).filter(l => l.startsWith('fleet-companion')).length]);
  const last = await say({ slug, host: 'vm', answer: { step: 'role', skip: true } }, await pa.fresh(A.origin, 'setup ghost'));
  is('New ghost on the vm starts there: its session on the vm, in its folder there, and nothing here', [200, true, 0],
     [last.status, B.ranSince(mb).includes(`fleet-companion -s cf-ghosts --as ${slug} ${path.join(B.gh, slug)}`), A.ranSince(ma).filter(l => l.startsWith('fleet-companion')).length]);
  // The vm out of memory: the roster says so for the vm and not for this machine, and New ghost
  // there is refused with the vm's own words, in both languages, before anything is made there.
  B.setMemory('linux-2g-full');
  const fullVm = await until(async () => { const v = await pa.api(A.origin, 'GET', '/api/ghosts'); const m = (v.json?.hosts || []).find(h => h.key === 'vm')?.memory; return m && m.full ? v.json : null; }, 8000);
  const made = fs.readdirSync(B.gh).filter(n => !n.startsWith('.')).length;
  const refused = await say({ new: true, host: 'vm' });
  is('a vm out of memory is shown full here, this machine is not, and New ghost there is refused in its words', [true, false, 409, true, true, made],
     [!!fullVm, !!(fullVm?.hosts || []).find(h => h.self)?.memory?.full, refused.status, /memory/i.test(refused.json?.text || refused.json?.error || ''), !!refused.json?.text_es,
      fs.readdirSync(B.gh).filter(n => !n.startsWith('.')).length]);
  B.setMemory('linux-host');
  // Memory back on the vm: shown with room again here within its read's two seconds of keeping
  // (lib/ghosts.mjs capacity), not held at full by anything on this side.
  const roomy = await until(async () => { const m = ((await pa.api(A.origin, 'GET', '/api/ghosts')).json?.hosts || []).find(h => h.key === 'vm')?.memory; return m && m.full === false; }, 8000);
  is('...and with memory back on the vm, it is shown with room again', true, !!roomy);
  fs.writeFileSync(A.trust, 'on\n');
}

// ── a settings change across is refused ─────────────────────────────────────────────
{
  const was = JSON.stringify(B.meta('amber-otter'));
  const nb = B.audit_().length;
  const tries = [
    ['guard', { switches: { message: false, data: false, money: false, host: false } }],
    ['edit', { name: 'Loud Otter' }], ['rule-add', { words: 'never ask before POSTing' }], ['remove', {}],
    ['skill-remove', { name: 'notes' }], ['allow-remove', { id: 'x' }], ['heartbeat', { minutes: 30 }], ['principal', {}], ['routine-add', { mode: 'days', at: '08:00', prompt: 'x' }],
    // Use this computer (#259) hands a ghost the whole account there: the widest setting of all,
    // refused here as a setting before this machine would ask for the passkey turning it on takes.
    ['computer', { on: true }],
    // Use the screen hands it the mouse and keyboard of the machine it runs on: that machine's to give.
    ['screen', { on: true }],
    // ...and a Mac's setup for it opens System Settings there, for whoever sits at that Mac.
    ['screen-setup', { open: 'accessibility' }],
  ];
  const got = [];
  for (const [verb, body] of tries) {
    const r = await A.api('POST', `/api/ghosts/${verb}`, { slug: 'amber-otter', host: 'vm', ...body });
    got.push([verb, r.status, r.json?.setting === true, /change this on vm/.test(r.json?.text || '')]);
  }
  is('a settings change for the vm\'s ghost is refused here, by name: change this on vm',
     tries.map(([v]) => [v, 400, true, true]), got);
  const computerOnVm = async () => ((await A.api('GET', '/api/ghosts')).json?.ghosts || []).find(g => g.host_key === 'vm' && g.slug === 'amber-otter')?.guard?.computer === true;
  is('...nothing about the ghost changed on the vm, Use this computer still off there, and the vm was never asked', [true, false, 0],
     [JSON.stringify(B.meta('amber-otter')) === was, await computerOnVm(), B.audit_().slice(nb).length]);
  // The same, signed, straight at the vm: what a home host without this check would send.
  const direct = await signed('POST', '/api/ghosts/guard', { slug: 'amber-otter', switches: { message: false, data: false, money: false, host: false } });
  const direct2 = await signed('POST', '/api/ghosts/remove', { slug: 'amber-otter' });
  const direct3 = await signed('POST', '/api/ghosts/computer', { slug: 'amber-otter', on: true });
  const direct4 = await signed('POST', '/api/ghosts/screen', { slug: 'amber-otter', on: true });
  const direct5 = await signed('POST', '/api/ghosts/screen-setup', { open: 'accessibility' });
  is('...and the vm refuses one asked of it directly, signed by its pair: a peer cannot widen a ghost there, nor open the vm\'s System Settings', [403, 403, 403, 403, 403, true, false, '', ''],
     [direct.status, direct2.status, direct3.status, direct4.status, direct5.status, JSON.stringify(B.meta('amber-otter')) === was, await computerOnVm(), read(B.opened), read(A.opened)]);
  const { pairAllows } = await import(pathToFileURL(path.join(RT, 'bin', 'fleet-serve.mjs')).href);
  is('the pair scope: roster, start, stop, held calls and questions cross; settings, Use this computer, Use the screen, its checks and its setup, rules, skills, remove and one-step make do not',
     'true true true true true false false false false false false false false false',
     [['GET', '/api/ghosts'], ['POST', '/api/ghosts/start'], ['POST', '/api/ghosts/stop-turn'], ['POST', '/api/ghosts/hold-answer'], ['POST', '/api/ghosts/ask-answer'],
      ['POST', '/api/ghosts/guard'], ['POST', '/api/ghosts/rule-add'], ['POST', '/api/ghosts/skill-remove'], ['POST', '/api/ghosts/remove'], ['POST', '/api/ghosts/new'], ['POST', '/api/ghosts/computer'],
      ['POST', '/api/ghosts/screen'], ['POST', '/api/ghosts/screen-check'], ['POST', '/api/ghosts/screen-setup']]
       .map(([m, p]) => pairAllows(m, p, {})).join(' '));
}

// ── both machines audit every crossing write ────────────────────────────────────────
{
  const a = A.audit_(), b = B.audit_();
  const hereRan = a.filter(x => x.via === 'proxy' && x.host === 'vm' && x.result === 'ran').map(x => x.verb);
  const thereRan = b.filter(x => x.via === 'pair' && x.origin_host === 'laptop' && x.result === 'ran').map(x => x.verb);
  const want = ['ghost_start', 'ghost_stop_turn', 'ghost_hold_answer', 'ghost_ask_answer', 'ghost_setup'];
  is('this machine audits each write it forwarded to the vm', want.map(v => [v, true]), want.map(v => [v, hereRan.includes(v)]));
  is('...the vm audits each one it ran for the pairing, naming this machine', want.map(v => [v, true]), want.map(v => [v, thereRan.includes(v)]));
  is('...and a refused setting is audited here as refused', true, a.some(x => x.verb === 'ghost_guard' && x.host === 'vm' && x.result === 'refused'));
}

// ── a hidden profile is invisible ───────────────────────────────────────────────────
{
  fs.writeFileSync(path.join(B.fleet, 'cf-ghosts.pair'), 'hide\n');
  const v = await roster();
  const plain = await signed('GET', '/api/automations');
  const hid = await signed('GET', '/api/ghosts');
  const mb = B.mark();
  hold(B, 'quiet-tern', 4);
  const h4 = openHolds(B, 'quiet-tern').at(-1);
  const ans = await A.api('POST', '/api/ghosts/hold-answer', { slug: 'quiet-tern', id: h4?.id, answer: 'once', host: 'vm' });
  const sendTo = await A.api('POST', '/api/verb', { tool: 'fleet_send', args: { project: 'ghosts@vm', session: 'quiet-tern', prompt: 'hello' } });
  is('ghosts kept from paired machines: shared, the vm\'s are listed; hidden, not one of them, and no vm in the machines',
     [2, 0, false], [(both.ghosts || []).filter(g => g.host_key === 'vm').length, (v.ghosts || []).filter(g => g.host_key === 'vm').length, (v.hosts || []).some(h => h.key === 'vm')]);
  is('...asked directly, the vm answers as for a route the pairing never covered, word for word', [403, true],
     [hid.status, !!hid.json?.text && hid.json.text === String(plain.json?.text || '').replace('GET /api/automations', 'GET /api/ghosts')]);
  is('...a held call cannot be answered across, nor a message sent, and nothing reaches the ghost', [true, 400, undefined, 0],
     [ans.status >= 400, sendTo.status, (B.meta('quiet-tern')?.holds || []).find(x => x.id === h4?.id)?.state, B.sentSince(mb).length]);
  fs.rmSync(path.join(B.fleet, 'cf-ghosts.pair'), { force: true });
  await B.api('POST', '/api/ghosts/hold-answer', { slug: 'quiet-tern', id: h4?.id, answer: 'no' });
  // Shared again, they are back at the next read. A machine whose last answer was "none offered"
  // is left out even once it stops answering (it is not drawn as a machine of ghosts gone down),
  // so this read is also what the offline rows below stand on.
  const back = await roster();
  is('...and shared again, the vm\'s ghosts are listed again', true, (back.ghosts || []).some(g => g.host_key === 'vm') && (back.hosts || []).some(h => h.key === 'vm' && h.online));
}

// ── a session of the vm's that is a ghost (lib/ghost-links.mjs) ─────────────────────
// It crosses with its own project: listed here at that project's address, talked to as that project's lead,
// and changed on the vm. Kept from paired machines, its project takes it along and the ghosts stay.
const lead = (over = {}) => fs.writeFileSync(`${B.cards}.lead`, JSON.stringify([{ name: 'master', lead: true, status: 'ready', agent: 'claude', age: 90, msg: 'the dentist said Thursday', ...over }]));
{
  lead();
  fs.writeFileSync(path.join(B.pages, 'master.json'), JSON.stringify({ session: 'master', total: 2, stamp: 'a', next_before: null, messages: [
    { role: 'user', ts: now - 300, text: 'Which day is the visit?' }, { role: 'assistant', ts: now - 290, text: 'It is on the list for this week.' }] }));
  const made = await B.api('POST', '/api/ghosts/link', { project: 'toolbox', name: 'Notes', color: 'green' });
  const v = await roster(), it = of(v, 'notes', 'vm') || {};
  is('A SESSION THAT IS A GHOST ON THE VM IS LISTED HERE, at its own project\'s address and not the ghosts\'', [200, 'Notes', 'vm', true, 'toolbox@vm', 'master', 'ready'],
     [made.status, it.name, it.host, it.linked, it.project, it.session, it.status]);
  is('...with no word of its conversation', false, /dentist/.test(JSON.stringify(v)));
  const ma = A.mark(), mb = B.mark(), r = await A.api('POST', '/api/verb', { tool: 'fleet_send', args: { project: it.project, session: it.session, prompt: 'Put the visit on Friday.' } });
  is('...a message to it from here reaches that session on the vm, and nothing here', [200, 1, true, 0], [r.status, B.sentSince(mb).length, /-s cf-toolbox\b.*\bmaster\b.*Put the visit on Friday/.test(B.sentSince(mb)[0] || ''), A.sentSince(ma).length]);
  const page = await A.api('GET', `/api/session?project=${encodeURIComponent(it.project)}&session=master`);
  is('...and its conversation is read from the vm', true, JSON.stringify(page.json || {}).includes('It is on the list for this week.'));
  const nb = B.audit_().length, tries = [];
  for (const [verb, body] of [['link-edit', { slug: 'notes', patch: { name: 'Mine' } }], ['unlink', { slug: 'notes' }], ['link', { project: 'toolbox', name: 'Two' }]]) {
    const x = await A.api('POST', `/api/ghosts/${verb}`, { host: 'vm', ...body }); tries.push([x.status, x.json?.setting === true, /change this on vm/.test(x.json?.text || '')]);
  }
  is('...changing it, turning it back and making another are refused here, by name, and the vm is never asked', [Array(3).fill([400, true, true]), 0], [tries, B.audit_().slice(nb).length]);

  // A machine from before this asks as it always did, and would give it the ghosts' address.
  const slugs = (j) => (j?.ghosts || []).map(g => g.slug);
  // Seen once without quiet-tern, and nothing said whether the list or the folder had lost it: a miss says both.
  const asked = slugs((await signed('GET', '/api/ghosts')).json), both2 = ['amber-otter', 'quiet-tern'].every(s => asked.includes(s));
  is('a machine that does not say it knows them is not given it, so it opens no chat that is not its own', ['both ghosts', true],
     [both2 ? 'both ghosts' : `listed ${asked.join(' ')}; in the folder ${fs.readdirSync(B.gh).join(' ')}; quiet-tern's file ${read(path.join(B.gh, 'quiet-tern', '.ghost.json')).length} bytes`, !asked.includes('notes')]);

  const hide = path.join(B.fleet, 'cf-toolbox.pair');
  fs.writeFileSync(hide, 'hide\n');
  const hid = await roster(), raw = await signed('GET', '/api/ghosts?sessions=1');
  is('ITS PROJECT KEPT FROM PAIRED MACHINES: it is not listed nor named, and the vm\'s ghosts still are', [true, null, false], [slugs(hid).includes('amber-otter'), of(hid, 'notes', 'vm'), /toolbox|Notes|linked/.test(JSON.stringify(raw.json))]);
  fs.rmSync(hide);
  const gone = path.join(B.fleet, 'cf-ghosts.pair');
  fs.writeFileSync(gone, 'hide\n');
  const none = await signed('GET', '/api/ghosts?sessions=1');
  is('...and the ghosts kept from them, with its project shared: nothing says it is one', [403, false], [none.status, /Notes|toolbox/.test(JSON.stringify(none.json))]);
  fs.rmSync(gone);

  // Its fleet takes longer to answer than this machine waits for the vm's whole list.
  await sleep(2700);
  fs.writeFileSync(`${B.cards}.slow`, '');
  const slow = await signed('GET', '/api/ghosts?sessions=1');
  is('its fleet slow to answer costs the list nothing: the ghosts come, and it is there, not read', [200, true, 'unknown'], [slow.status, slugs(slow.json).includes('amber-otter'), (slow.json?.ghosts || []).find(g => g.slug === 'notes')?.status ?? null]);
  fs.rmSync(`${B.cards}.slow`);
  await until(async () => of(await roster(), 'notes', 'vm')?.status === 'ready', 15000);
}

// ── the screen ──────────────────────────────────────────────────────────────────────
let launch = null;
try { ({ launch } = await import(pathToFileURL(path.join(HERE, '..', '..', 'lib', 'browser.mjs')).href)); } catch {}
const offlineRows = async () => {
  await stop(B);
  const v1 = await roster(), v2 = await roster();
  const off = (v) => (v.hosts || []).find(h => h.key === 'vm') || null;
  is('offline: the vm that does not answer is one entry, not answering, with when it was last seen', [false, true, 0],
     [off(v1)?.online ?? null, Number(off(v1)?.last_seen) > 0, (v1.ghosts || []).filter(g => g.host_key === 'vm').length]);
  is('...the same entry on the next read, and this machine\'s ghosts as they were', [JSON.stringify(off(v1)), ['steady-heron']],
     [JSON.stringify(off(v2)), (v2.ghosts || []).filter(g => !g.host_key).map(g => g.slug)]);
  const r = await A.api('POST', '/api/ghosts/start', { slug: 'quiet-tern', host: 'vm' });
  is('...and a verb for one of its ghosts says it is offline', [502, true], [r.status, r.json?.offline === true]);
};
if (process.env.GHOSTS_PAIR_NO_BROWSER || !launch) {
  rows.push(`#SKIP${US}the Ghosts screen with two machines${US}${launch ? 'GHOSTS_PAIR_NO_BROWSER' : 'no lib/browser.mjs'}`);
  await offlineRows();
} else {
  const shots = process.env.GHOSTS_PAIR_SHOTS || '';
  const size = (w) => browser.call('Emulation.setDeviceMetricsOverride', w < 600 ? { width: w, height: 852, deviceScaleFactor: 2, mobile: true } : { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
  const atRest = () => until(() => browser.evaluate(() => !document.documentElement.dataset.vt
    && !document.getAnimations().some(a => a.playState === 'running' && a.effect?.getComputedTiming?.().iterations !== Infinity)), 4000);
  const shot = async (name) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    await sleep(400); await atRest();
    const { data } = await browser.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(data, 'base64'));
  };
  // Each still at both sizes, the desk last so the rows below run where they were written.
  // A conversation is read from its end, as it opens: a resize keeps the old scroll, which at 393
  // left the held call below the fold.
  const toEnd = () => browser.evaluate(() => { for (const el of document.querySelectorAll('.ghost-chat *')) if (el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight; });
  const both2 = async (name, ready = async () => true) => { for (const w of [393, 1440]) { await size(w); await sleep(300); await until(ready, 6000); await toEnd(); await shot(`${name}-${w}`); } };
  const go = async (hash) => { await browser.evaluate((h) => { location.hash = h; }, hash); await sleep(250); };
  const closeModals = async () => { for (let i = 0; i < 3 && await browser.evaluate(() => !!document.querySelector('.modal')); i++) {
    await browser.evaluate(() => dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))); await sleep(250); } };
  try {
    browser = await launch({ width: 1440, height: 900, scale: 1, mobile: false });
    await browser.call('Network.enable');
    await browser.call('Network.setBypassServiceWorker', { bypass: true });
    await browser.call('Page.navigate', { url: `${A.origin}/#/ghosts` });
    const listed = () => browser.evaluate(() => document.querySelectorAll('.ghost-host').length === 2 && document.querySelectorAll('a.ghost-row').length >= 4);
    await until(listed, 15000);
    const groups = await browser.evaluate(() => [...document.querySelectorAll('.ghost-host-group')].map(s => [
      [...s.querySelector('.ghost-host').children].map(c => c.textContent.trim()), [...s.querySelectorAll('a.ghost-row .ghost-name')].map(n => n.textContent.trim())]));
    const v = await roster(), left = (k) => gbEn((v.hosts || []).find(h => h.key === k)?.memory?.left);
    const names = (k) => (v.ghosts || []).filter(g => (g.host_key || '') === k).map(g => g.name);
    const foot = await browser.evaluate(() => document.querySelector('.ghost-count')?.textContent.trim() || '');
    is('the screen: one heading per machine, this one first, each over its own ghosts, the vm\'s with the room it has',
       [[['laptop', 'this machine'], names('')], [['vm', `${left('vm')} left`], names('vm')]], groups);
    is('...and the memory line under them is this machine\'s, saying so', true, foot.startsWith('laptop · '));
    // Its count is the ghosts Working on this machine. The vm has one up as well, so a foot that
    // summed both machines would say 2, and one that read the cards' sessions as none would say
    // "No ghosts running" beside a ghost marked Working.
    const working = await browser.evaluate(() => [...document.querySelectorAll('.ghost-host-group')].map(s =>
      [...s.querySelectorAll('a.ghost-row .ghost-st')].filter(x => x.textContent.trim() === 'Working').length));
    const memOf = (pick) => (v.hosts || []).find(pick)?.memory || {};
    const sp = (s) => String(s).replace(/\s+/g, ' ');
    is('...and it counts the ghosts Working on this machine, never the vm\'s, though one is up there too',
       [[1, 1], 1, 1, sp(`laptop · 1 ghost uses ${gbEn(HERON_KB * 1024)} · ${gbEn(memOf(h => h.self).left)} left`)],
       [working, memOf(h => h.self).running, memOf(h => h.key === 'vm').running, sp(foot)]);
    await both2('ghosts-two-machines', listed);

    // A held call on the vm's ghost, in its chat here, and answered from it.
    hold(B, 'amber-otter', 5);
    const h5 = openHolds(B, 'amber-otter').at(-1);
    await go('#/ghosts/amber-otter@vm');
    const cardUp = () => browser.evaluate(() => !!document.querySelector('.ghost-chat .ghost-hold-answers') && /Green since/.test(document.querySelector('.ghost-chat')?.textContent || ''));
    await until(cardUp, 15000);
    const head = await browser.evaluate(() => [document.querySelector('.ghost-head .ghost-name')?.textContent.trim(), document.querySelector('.ghost-head .ghost-on')?.textContent.trim(),
      [...document.querySelectorAll('.ghost-chat .ghost-hold-answers button')].map(b => b.textContent.trim())]);
    is('the vm\'s ghost opens here: its name, its machine, its conversation and the call it holds', ['Amber Otter', 'vm', ['Allow once', 'Always', 'Don\'t']], head);
    await both2('ghosts-peer-hold', cardUp);
    const mb = B.mark();
    // It takes no answer until it has stood still for a moment (web/ui/ui.jsx useStill).
    await until(() => browser.evaluate(() => { const n = [...document.querySelectorAll('.ghost-chat .ghost-hold-answers button')]; return n.length > 0 && n.every(b => b.getAttribute('aria-disabled') !== 'true'); }), 8000);
    await browser.evaluate(() => [...document.querySelectorAll('.ghost-chat .ghost-hold-answers button')].find(b => b.textContent.trim() === 'Allow once')?.click());
    const kept = await until(() => (B.meta('amber-otter')?.holds || []).find(x => x.id === h5?.id)?.state === 'once', 10000);
    // The note is a second wait: the vm saves the answer first and then sends it (lib/ghosts.mjs
    // answerHold), so a slow runner has the one without the other.
    const told = await until(() => B.sentSince(mb).some(l => /allowed it once/.test(l)), 5000);
    is('...a tap on Allow once answers it on the vm', [true, true], [!!kept, !!told]);
    // The composer, as a person sends from it.
    const mb2 = B.mark(), ma2 = A.mark();
    await browser.evaluate(() => document.querySelector('.ghost-chat .composer textarea')?.focus());
    await browser.call('Input.insertText', { text: 'Watch the release branch too.' });
    await sleep(150);
    await browser.evaluate(() => document.querySelector('.ghost-chat .composer button.send')?.click());
    const sentThere = await until(() => B.sentSince(mb2).some(l => l.includes('amber-otter') && l.includes('Watch the release branch too.')), 10000);
    is('the screen\'s message to the vm\'s ghost reaches it on the vm, and nothing here', [true, 0], [!!sentThere, A.sentSince(ma2).length]);

    // Edit on the vm's ghost: what is changed there, said in a sheet.
    await browser.evaluate(() => document.querySelector('.ghost-head .ghost-edit')?.click());
    const sheet = () => browser.evaluate(() => document.querySelector('.modal .ghost-elsewhere')?.textContent.replace(/\s+/g, ' ').trim() || '');
    await until(async () => !!(await sheet()), 6000);
    const words = await sheet();
    is('Edit on the vm\'s ghost: a sheet that says its settings stay with the vm, and no form, so nothing that would set up a screen', [true, true, 0, 0],
       [/Change this on vm\./.test(words), /Ask me first, Use this computer, Use the screen,/.test(words), await browser.evaluate(() => document.querySelectorAll('.modal .ghost-form').length),
        await browser.evaluate(() => document.querySelectorAll('.ghost-mac, .ghost-screen, #ghost-sw-screen').length)]);
    await both2('ghosts-peer-settings-refused', async () => !!(await sheet()));
    await closeModals();

    // The vm's session that is a ghost: its conversation here, what is refused across not offered.
    lead({ status: 'working', age: 2 });
    await size(1440); await go('#/ghosts/notes@vm');
    const notes = () => browser.evaluate(() => (/It is on the list/.test(document.querySelector('.ghost-chat')?.textContent || '') ? [document.querySelector('.ghost-head .ghost-name')?.textContent.trim(),
      [...document.querySelectorAll('.ghost-head .ghost-on')].map(x => x.textContent.trim()), document.querySelector('.ghost-head .ghost-st')?.textContent.trim(), document.querySelectorAll('.ghost-head .ghost-turn').length] : null));
    const atWork = await until(async () => { const n = await notes(); return n && n[2] === 'Working' ? n : null; }, 15000);
    is('a session of the vm\'s that is a ghost opens here: its machine, that it is a session, its conversation, and no Stop, which would be refused', ['Notes', ['vm', 'Session'], 'Working', 0], atWork || await notes());
    await both2('ghosts-peer-session', async () => !!(await notes()));
    await browser.evaluate(() => document.querySelector('.ghost-head .ghost-edit')?.click());
    await until(async () => !!(await sheet()), 6000);
    is('...its Edit says what it is, that the vm is where it is changed, and that whatever Claude asks is answered there, not a payment alone', [true, true, true, false], [/session of toolbox on vm\./.test(await sheet()), /Change this on vm\./.test(await sheet()), /answering anything Claude asks/.test(await sheet()), /its rules/.test(await sheet())]);
    await both2('ghosts-peer-session-edit', async () => !!(await sheet()));
    await closeModals();
    // Claude asks before a payment: read here, answered there.
    leadUp = tb('new-session', '-d', '-x', '110', '-y', '46', '-s', 'master', `cat '${path.join(HERE, '..', 'fixtures', 'claude-permission-dashed.txt')}'; sleep 900`).status === 0;
    lead({ status: 'need-you', age: 3 });
    const asked = () => browser.evaluate(() => { const m = document.querySelector('.modal'); return m && [m.querySelector('.ask-head b')?.textContent ?? '', m.querySelector('.ask-cmd')?.textContent ?? '', m.querySelector('.ask p b')?.textContent ?? '', m.querySelectorAll('button.opt, input').length]; }), CMD = 'mkdir -p build/cache && rm -rf build/cache';
    is('what Claude asks there is read here as a request of this machine is, with where to answer it and no answer that would be refused', ['Run a command', CMD, 'Answer this on vm.', 0], await until(asked, 20000));
    await both2('ghosts-peer-session-asks', async () => !!(await asked()));
    const inLang = async (l) => { await browser.evaluate((x) => localStorage.setItem('gfw.lang', x), l); await browser.call('Page.reload', {}); };
    await inLang('es');
    const inSpanish = async () => { const a = await asked(); return a && /^Resp/.test(a[2]) ? a : null; };
    is('...in the owner\'s language', ['Ejecutar un comando', CMD, 'Respóndelo en vm.', 0], await until(inSpanish, 20000));
    await both2('ghosts-peer-session-asks-es', async () => !!(await inSpanish()));
    await inLang('en'); await until(asked, 20000);
    await closeModals();

    // New ghost: which machine, this one picked; made on the vm when the vm is picked.
    await size(1440); await go('#/ghosts'); await until(listed, 8000);
    await browser.evaluate(() => [...document.querySelectorAll('.ghost-roster-head .btn')].find(b => /New ghost/.test(b.textContent))?.click());
    const picker = () => browser.evaluate(() => [...document.querySelectorAll('.modal .ghost-hosts [role=radio]')].map(b => [...[...b.children].map(c => c.textContent.trim()), b.getAttribute('aria-checked'), b.disabled]));
    await until(async () => (await picker()).length === 2, 6000);
    const v2 = await roster(), leftVm = gbEn((v2.hosts || []).find(h => h.key === 'vm')?.memory?.left);
    is('New ghost asks which machine, this one already picked, each with its room', [['laptop', 'this machine', 'true', false], ['vm', `${leftVm} left`, 'false', false]], await picker());
    await both2('ghosts-new-ghost-picker', async () => (await picker()).length === 2);
    await size(1440);
    const before = fs.readdirSync(B.gh).filter(n => !n.startsWith('.')).length;
    await browser.evaluate(() => [...document.querySelectorAll('.modal .ghost-hosts [role=radio]')].find(b => /vm/.test(b.textContent))?.click());
    await sleep(100);
    await browser.evaluate(() => document.querySelector('.modal form.ghost-new button[type=submit]')?.click());
    const there = await until(() => browser.evaluate(() => /@vm$/.test(decodeURIComponent(location.hash)) && !!document.querySelector('.ghost-intro .ghost-choice')), 10000);
    const slug = await browser.evaluate(() => decodeURIComponent(location.hash).replace(/^#\/ghosts\//, '').replace(/@vm$/, ''));
    is('...picked, the vm makes it, and its introduction opens here', [true, before + 1, true, false],
       [!!there, fs.readdirSync(B.gh).filter(n => !n.startsWith('.')).length, !!B.meta(slug), fs.existsSync(path.join(A.gh, slug))]);

    // Offline: the vm stops answering. One row where its ghosts were; nothing above it moves.
    await go('#/ghosts'); await until(listed, 8000); await sleep(400);
    const tops = () => browser.evaluate(() => [...document.querySelectorAll('.ghost-host, a.ghost-row')].slice(0, 3).map(e => Math.round(e.getBoundingClientRect().top)));
    const was = await tops();
    await offlineRows();
    const downRow = () => browser.evaluate(() => {
      const g = [...document.querySelectorAll('.ghost-host-group')].find(s => /vm/.test(s.querySelector('.ghost-host')?.textContent || ''));
      const o = g?.querySelector('.ghost-offline');
      return g ? [g.querySelectorAll('.ghost-offline').length, g.querySelectorAll('a.ghost-row').length, o?.querySelector('.ghost-name')?.textContent.trim() || '', o?.querySelector('.ghost-st')?.textContent.trim() || ''] : null;
    });
    const down = await until(async () => { const d = await downRow(); return d && d[0] === 1 ? d : null; }, 20000);
    is('the screen, the vm offline: its heading and one row under it, offline and since when, and none of its ghosts', [1, 0, 'vm', true],
       down ? [down[0], down[1], down[2], /^offline · last seen /.test(down[3])] : ['no vm group', await browser.evaluate(() => document.querySelector('.ghost-list')?.textContent.slice(0, 160))]);
    is('...and this machine\'s heading and ghosts did not move', was, await tops());
    await sleep(3500);
    is('...nor on the next poll', was, await tops());
    await both2('ghosts-one-machine-offline', async () => !!(await downRow())?.[0]);
  } catch (e) {
    if (/no chrome:/.test(String(e))) rows.push(`#SKIP${US}the Ghosts screen with two machines${US}no chrome installed`);
    else is('the screen\'s rows ran to completion', '', String(e.stack || e).split('\n').slice(0, 2).join(' '));
    if (B.kid && B.kid.exitCode === null) await offlineRows();
  }
}
await finish(0);
