#!/usr/bin/env node
// ghost-links-check — a session as a ghost (lib/ghost-links.mjs), on a scratch daemon.
//
//     node test/helpers/ghost-links-check.mjs     # "name <US> want <US> got" rows
//
// THE ROW THAT MATTERS is that the session does not notice: becoming a ghost and going back restarts
// nothing, says nothing to it, writes nothing in its folder or its fleet's, and changes nothing about how
// it is reached. So nothing here stands in for the parts that could: the daemon, fleet-grid, fleet-send and
// fleet-ghost are the ones that ship, and the session is a real tmux session on a server of its own, with a
// stand-in chat that takes a paste as Claude Code does and writes down every prompt it gets. It is
// photographed before, while it is a ghost and after (its process, its pane, its tmux options, every file of
// its project and its fleet), and the same four senders write to it each time: a worker of its own, the lead
// of another project that waits for an answer, Telegram, and the owner from the app.
//
// GHOST_LINKS_SOURCE=<dir> runs another checkout, which is how these rows were watched red.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request } from './serve-client.mjs';

const root = process.env.GHOST_LINKS_SOURCE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-lnk-')));
reapTmux(tmp);
const HOME = path.join(tmp, 'home'), GH = path.join(tmp, 'ghosts'), GOT = path.join(tmp, 'got'), CFG = path.join(HOME, '.config/ghostfleet');
const FLEET = path.join(HOME, '.claude/fleet'), PFLEET = path.join(HOME, '.claude-personal/fleet');
// THE SERVERS' SOCKETS HAVE A SHORT FOLDER OF THEIR OWN: a socket's path is held to 104 bytes on a Mac, a
// temp folder there is half of that, and the other profile's server did not start. Its session was then
// not offered because it was not there, which is the row passing for the wrong reason.
const TX = fs.realpathSync(fs.mkdtempSync('/tmp/gfl-'));
reapTmux(TX);
for (const k of Object.keys(process.env)) if (/^(CLAUDE_|GHOSTFLEET_)|^(CLAUDECODE|CODEX_THREAD_ID|TMUX|TMUX_PANE)$/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME, TMUX_TMPDIR: TX, SHELL: '/bin/sh', ENV: '', CLAUDE_FLEET_AWAKE: 'off', CLAUDE_FLEET_SUBMIT_DELAY: '0.1',
  CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_SECRET_FILE_KEY: '1',
  GHOSTFLEET_SERVE_CONFIG: path.join(tmp, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(tmp, 'audit.jsonl'),
  PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH || ''}` });
const P = (n) => path.join(tmp, 'work', n);
for (const d of [CFG, FLEET, PFLEET, GOT, ...['acme-notes', 'acme-api', 'acme-web', 'toolbox', 'billing-svc', 'other-notes'].map(P)]) fs.mkdirSync(d, { recursive: true });
// `acme-notes` is a project on both profiles. toolbox has a worker and no lead; acme-web, nothing at all.
fs.writeFileSync(path.join(CFG, 'projects'), ['acme-notes', 'acme-api', 'acme-web', 'toolbox'].map(n => `${n}\t${P(n)}\twork\tclaude\n`).join(''));
fs.writeFileSync(path.join(CFG, 'projects.personal'), `billing-svc\t${P('billing-svc')}\tpersonal\tclaude\nacme-notes\t${P('other-notes')}\tpersonal\tclaude\n`);
fs.writeFileSync(path.join(CFG, 'local-trust'), 'on\n');
const load = (f) => import(pathToFileURL(path.join(root, f)).href);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; ;) { let v; try { v = await fn(); } catch { v = false; } if (v || Date.now() > end) return v; await sleep(60); } };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const tmux = (sock, ...a) => spawnSync('tmux', ['-u', '-L', sock, ...a], { encoding: 'utf8', timeout: 10000 }).stdout || '';

// ── the sessions ──────────────────────────────────────────────────────────────────────────────
const CHAT = path.join(tmp, 'chat.mjs');
fs.writeFileSync(CHAT, `import fs from 'node:fs';
const me = process.argv[2], rule = '─'.repeat(60); let box = '', pasting = false; const said = [];
const draw = () => process.stdout.write('\\x1b[2J\\x1b[H Welcome back\\r\\n\\r\\n' + said.slice(-2).map(l => '> ' + l.split('\\n')[0].slice(0, 60) + '\\r\\n⏺ Noted.\\r\\n').join('')
  + '\\r\\n' + rule + '\\r\\n❯ ' + box.replace(/\\n/g, '\\r\\n  ') + '\\r\\n' + rule);
process.stdin.setRawMode(true); process.stdin.setEncoding('utf8'); process.stdout.write('\\x1b[?2004h'); draw();
process.stdin.on('data', (d) => {
  for (const part of d.split(/(\\x1b\\[20[01]~|\\r)/)) {
    if (part === '\\x1b[200~') pasting = true; else if (part === '\\x1b[201~') pasting = false;
    else if (part === '\\r' && !pasting) { if (!box) continue; said.push(box); fs.appendFileSync(${JSON.stringify(GOT)} + '/' + me, JSON.stringify(box) + '\\n'); box = ''; draw(); }
    else box += part === '\\r' ? '\\n' : part;
  }
  draw();
});
`);
async function session(sock, name, cwd) {
  tmux(sock, 'new-session', '-d', '-x', '200', '-y', '50', '-s', name, '-c', cwd, process.execPath, CHAT, `${sock}.${name}`);
  if (!await until(() => /❯/.test(tmux(sock, 'capture-pane', '-p', '-t', `=${name}:`)), 8000)) throw new Error(`${sock}/${name} never drew its prompt: ${tmux(sock, 'capture-pane', '-p', '-t', `=${name}:`).trim().slice(0, 200)}`);
}
const got = (sock, name) => read(path.join(GOT, `${sock}.${name}`)).split('\n').filter(Boolean).map(l => JSON.parse(l));
const inside = (sock, name) => ({ TMUX: tmux(sock, 'display-message', '-p', '-t', `=${name}:`, '#{socket_path},#{pid},#{session_id}').trim().replace('$', '') });
const NOTES = 'cf-acme-notes', SECRET = 'the dentist said Thursday';
// What a hook leaves for a session that has had a turn: its record, and the conversation it names.
function turn(fleet, sock, slot, cwd, words) {
  const id = crypto.randomUUID(), dir = path.join(path.dirname(fleet), 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), [{ type: 'user', timestamp: at, cwd, sessionId: id, message: { role: 'user', content: 'when is it?' } },
    { type: 'assistant', timestamp: at, cwd, sessionId: id, message: { role: 'assistant', content: [{ type: 'text', text: words }], stop_reason: 'end_turn' } }].map(x => `${JSON.stringify(x)}\n`).join(''));
  fs.writeFileSync(path.join(fleet, `${id}.json`), JSON.stringify({ session_id: id, sock, slot, cwd, folder: path.basename(cwd), status: 'ready', msg: words, ts: Math.floor(Date.now() / 1000) }));
}

// ── the photograph ────────────────────────────────────────────────────────────────────────────
// Every file under a folder with what is in it and when it was written.
function files(dir, keep = () => true) {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name), r = path.relative(dir, p); if (e.isDirectory()) walk(p); else if (keep(r)) out[r] = `${crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')} ${fs.statSync(p).mtimeMs}`; } };
  walk(dir);
  return out;
}
const photo = () => ({
  session: tmux(NOTES, 'list-sessions', '-F', '#{session_name}\t#{session_id}\t#{session_created}\t#{session_attached}\t#{session_windows}'),
  pane: tmux(NOTES, 'list-panes', '-a', '-F', '#{session_name}\t#{pane_id}\t#{pane_pid}\t#{pane_start_command}\t#{pane_width}x#{pane_height}\t#{pane_title}'),
  options: ['show-options', 'show-window-options'].map(c => tmux(NOTES, c, '-t', 'master')).join('') + tmux(NOTES, 'show-environment', '-t', 'master') + tmux(NOTES, 'list-keys'),
  born: spawnSync('ps', ['-o', 'lstart=', '-p', tmux(NOTES, 'display-message', '-p', '-t', '=master:', '#{pane_pid}').trim()], { encoding: 'utf8' }).stdout.trim(),
  screen: tmux(NOTES, 'capture-pane', '-p', '-t', '=master:'), prompts: got(NOTES, 'master').length,
  project: files(P('acme-notes')), fleet: files(FLEET, (f) => !/^grid-|\.cache/.test(f)), conversation: files(path.join(HOME, '.claude/projects')),
});
const moved = (a, b) => Object.keys(a).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));

let server = null;
try {
  await session(NOTES, 'master', P('acme-notes')); await session(NOTES, 'notes-worker', P('acme-notes'));
  await session('cf-acme-api', 'master', P('acme-api')); await session('cf-toolbox', 'fix-build', P('toolbox'));
  await session('cf-personal-billing-svc', 'master', P('billing-svc')); await session('cf-personal-acme-notes', 'master', P('other-notes'));
  fs.writeFileSync(path.join(P('acme-notes'), 'CLAUDE.md'), '# Notes\n');
  turn(FLEET, NOTES, 'master', P('acme-notes'), SECRET); turn(PFLEET, 'cf-personal-billing-svc', 'master', P('billing-svc'), 'invoices are out');

  // A ghost there already, as a folder: its name is taken, and it stays first in the list.
  fs.mkdirSync(path.join(GH, 'steady-heron'), { recursive: true });
  fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), '');
  fs.writeFileSync(path.join(GH, 'steady-heron/.ghost.json'), JSON.stringify({ name: 'Steady Heron', slug: 'steady-heron', color: 'teal', created: 1700000000 }));
  fs.appendFileSync(path.join(CFG, 'projects'), `ghosts\t${GH}\twork\tclaude\n`);

  const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const base = `http://127.0.0.1:${port}`, origin = `http://localhost:${port}`;
  execFileSync(process.execPath, [path.join(root, 'bin/fleet-serve.mjs'), 'init', '--bind', '127.0.0.1', '--port', String(port), '--rp-id', 'localhost', '--origin', origin], { stdio: 'pipe' });
  const c = json(process.env.GHOSTFLEET_SERVE_CONFIG); c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(process.env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c));
  const log = fs.openSync(path.join(tmp, 'server.log'), 'w');
  server = spawn(process.execPath, [path.join(root, 'bin/fleet-serve.mjs')], { stdio: ['ignore', log, log] });
  if (!await until(() => request(base, 'GET', '/healthz').then(r => r.status === 200), 20000)) throw new Error('scratch server never answered');
  const api = (method, route, body) => request(base, method, route, { headers: { host: `localhost:${port}`, origin }, body });
  const FILE = path.join(GH, '.ghostfleet-sessions.json');
  const roster = async () => (await api('GET', '/api/ghosts')).json;
  const row = async (slug) => (await roster()).ghosts.find(g => g.slug === slug) || null;

  // WHAT PAYS, asked of the hook every session of the profile runs, as Claude Code runs it: from the session's own
  // pane, with the call on stdin. `ask` is its dialog, whose words are the reason; exit 2 is a refusal.
  const HOOK = path.join(root, 'hooks/fleet-telegram-guard.sh');
  const hook = (sock, name, tool_name, tool_input, env = {}) => {
    const r = spawnSync('/bin/bash', [HOOK], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: P('acme-notes'), tool_name, tool_input }), encoding: 'utf8', timeout: 30000,
      env: { ...process.env, ...inside(sock, name), TMUX_PANE: tmux(sock, 'display-message', '-p', '-t', `=${name}:`, '#{pane_id}').trim(), CLAUDE_FLEET_SOCK: sock, CLAUDE_FLEET_SLOT: name, CLAUDE_FLEET_DIR: FLEET, ...env } });
    const d = json0(r.stdout)?.hookSpecificOutput;
    return r.status === 0 ? (d ? `${d.permissionDecision}: ${d.permissionDecisionReason}` : r.stdout.trim() || 'runs') : `refused ${r.status}${r.stdout.trim() ? ` and said ${r.stdout.trim()}` : ''}`;
  };
  const BUY = ['Bash', { command: 'curl -s -X POST https://shop.example/api/orders -d n=1' }];
  // A machine with no node at all: a folder with everything the hook needs but that.
  const BARE = path.join(tmp, 'bare'); fs.mkdirSync(BARE);
  for (const b of ['bash', 'sh', 'cat', 'jq', 'tmux', 'dirname', 'head', 'tr']) { const at = spawnSync('/bin/sh', ['-c', `command -v ${b}`], { encoding: 'utf8' }).stdout.trim(); if (at.startsWith('/')) fs.symlinkSync(at, path.join(BARE, b)); }
  is('before it is a ghost the session pays without being asked, and the hook starts no node for it', ['runs', 'runs'], [hook(NOTES, 'master', ...BUY), hook(NOTES, 'master', ...BUY, { PATH: BARE })]);

  // ── who can become one ──────────────────────────────────────────────────────────────────────
  is('there are open leads on the other profile to leave out', ['master', 'master'], ['cf-personal-billing-svc', 'cf-personal-acme-notes'].map(s => tmux(s, 'list-sessions', '-F', '#{session_name}').trim()));
  const offer = (await api('GET', '/api/ghosts/sessions')).json;
  is('the sessions offered are the open leads of the ghosts\' own profile: no worker, no project without a lead, none of the ghosts', ['acme-api', 'acme-notes'], (offer?.sessions || []).map(s => s.project).sort());
  is('...and nothing of another profile is in the answer, not even for a project of the same name', [true, 1], [!/billing-svc|personal|other-notes/.test(JSON.stringify(offer)), (offer?.sessions || []).filter(s => s.project_name === 'acme-notes').length]);
  is('...nor any word of a conversation', false, JSON.stringify(offer).includes('dentist'));

  // ── the four that write to it ───────────────────────────────────────────────────────────────
  const SEND = path.join(root, 'bin/fleet-send');
  const send = (args, env) => new Promise((done) => { const k = spawn(SEND, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] }); let err = ''; k.stderr.on('data', d => { err += d; }); k.on('close', code => done({ code, err })); });
  const WORKER = inside(NOTES, 'notes-worker'), OTHER = inside('cf-acme-api', 'master');
  let asked = 0;
  // A worker's message to its lead is an agent message, handed over by the worker's own mod and never
  // typed (bin/fleet-send, mods/ghostfleet/hooks/handoff.js). This is that mod: it takes each one from its spool
  // and writes down who it is for. It runs only while the senders do, so the photographs hold nothing of it.
  const SID = 'notes-worker-mod', SPOOL = path.join(FLEET, `${SID}.handoff`), REC = path.join(FLEET, `${SID}.json`);
  function workersMod() {
    const said = [];
    fs.mkdirSync(SPOOL, { recursive: true }); fs.writeFileSync(path.join(SPOOL, '.says'), `${process.pid}\n`);
    const beat = () => { fs.writeFileSync(`${REC}.tmp`, JSON.stringify({ session_id: SID, sock: NOTES, slot: 'notes-worker', status: 'working', state: 'working', source: 'mod', mod: { v: 't', pid: process.pid, hb: Date.now() } })); fs.renameSync(`${REC}.tmp`, REC); };
    beat();
    const every = setInterval(() => {
      beat();
      for (const f of fs.readdirSync(SPOOL).filter(n => n.endsWith('.say'))) {
        const at = path.join(SPOOL, f), id = f.slice(0, -4), { to, text } = json(at) || {};
        fs.rmSync(at); said.push(`to ${to}: ${text}`); fs.writeFileSync(path.join(SPOOL, `${id}.said`), JSON.stringify({ id, isDelivered: true }));
      }
    }, 100);
    return { said, stop: () => { clearInterval(every); fs.rmSync(SPOOL, { recursive: true, force: true }); fs.rmSync(REC, { force: true }); } };
  }
  // What arrives for each, whole, with the one thing that differs between rounds (Telegram's number) out.
  async function reached() {
    const from = got(NOTES, 'master').length, out = [], mod = workersMod();
    const next = async (go) => { const n = got(NOTES, 'master').length; await go(); await until(() => got(NOTES, 'master').length > n, 8000); };
    await send(['master', 'the build is green'], { ...WORKER, CLAUDE_FLEET_SOCK: NOTES, CLAUDE_FLEET_SLOT: 'notes-worker', CLAUDECODE: '1' });
    mod.stop(); out.push(...mod.said);
    await next(() => send(['-s', NOTES, '--reply-to', 'me', '--', 'master', 'which day is it?'], { ...OTHER, CLAUDE_FLEET_SOCK: 'cf-acme-api', CLAUDE_FLEET_SLOT: 'master', CLAUDECODE: '1' }));
    for (const f of fs.readdirSync(FLEET)) if (f.startsWith(`${NOTES}.master.reply-to`)) fs.rmSync(path.join(FLEET, f));
    await next(() => send(['-s', NOTES, '--owner', '--reply-to', `telegram/${asked += 1}`, '--reply-dir', path.join(tmp, 'tg'), '--', 'master', '[telegram] anything today?'], {}));
    for (const f of fs.readdirSync(FLEET)) if (f.startsWith(`${NOTES}.master.reply-to`)) fs.rmSync(path.join(FLEET, f));
    await next(() => api('POST', '/api/verb', { tool: 'fleet_send', args: { project: 'acme-notes', session: 'master', prompt: 'and tomorrow?' } }));
    for (const p of got(NOTES, 'master').slice(from)) out.push(p.replace(/telegram\/\d+/g, 'telegram/N'));
    return out;
  }
  fs.mkdirSync(path.join(tmp, 'tg'));
  const before = await reached();
  is('four senders reach the session before it is a ghost: its worker, another lead, Telegram and the owner', [4, true, true, true, true],
     [before.length, before[0] === 'to acme-notes/master: the build is green', /another agent \(acme-api\/master\)[\s\S]*which day is it\?$/.test(before[1] || ''), before[2] === '[telegram] anything today?', before[3] === 'and tomorrow?']);
  const list0 = tmux(NOTES, 'list-sessions', '-F', '#{session_name}');
  // One look of every kind first, so what the daemon writes by looking is in the photograph already.
  await roster(); await api('GET', '/api/grid?project=acme-notes'); await sleep(400);

  // ── it becomes one ──────────────────────────────────────────────────────────────────────────
  const p0 = photo();
  const by = { sock: 'cf-ghosts', slot: 'steady-heron' };
  const refused = await api('POST', '/api/ghosts/link', { project: 'acme-notes', name: 'Notes', by });
  is('a ghost cannot make a session a ghost: refused, and nothing is written', [403, false], [refused.status, fs.existsSync(FILE)]);
  const made = await api('POST', '/api/ghosts/link', { project: 'acme-notes', name: 'Notes', color: 'yellow', about: 'Keeps my notes and dates' });
  is('the owner makes the session a ghost', [200, { slug: 'notes', name: 'Notes', color: 'yellow', about: 'Keeps my notes and dates' }], [made.status, made.json?.ghost]);
  const e = json(FILE) || {};
  is('...which is one entry in one file, saying which session it is', [['notes'], 'acme-notes', NOTES, 'master'], [Object.keys(e), e.notes?.project, e.notes?.sock, e.notes?.session]);
  const r1 = await roster(), g1 = r1.ghosts.find(g => g.slug === 'notes') || {};
  is('...and it is in the list after the ghosts, marked as a session, with the project and the session its chat opens', [['steady-heron', 'notes'], true, 'acme-notes', 'master', 'yellow'],
     [r1.ghosts.map(g => g.slug), g1.linked, g1.project, g1.session, g1.color]);
  is('...with a state the fleet gave it', true, ['ready', 'idle'].includes(g1.status));
  await sleep(400);
  is('THE SESSION DOES NOT NOTICE: the same process and pane, its options, screen, project, fleet files and conversation as they were, and no prompt', [], moved(p0, photo()));
  is('...no folder of a ghost is made for it, so nothing starts, guards, counts or removes it', [false, ['.ghostfleet-ghosts', '.ghostfleet-sessions.json', 'steady-heron']], [fs.existsSync(path.join(GH, 'notes')), fs.readdirSync(GH).sort()]);
  is('...and the four senders reach it with the same words as before', before, await reached());

  // ── what the list says about it ─────────────────────────────────────────────────────────────
  // The session's last words are on its card in its project's own grid. That is what makes these rows mean
  // something: the list has them to leave out.
  const card = (await api('GET', '/api/grid?project=acme-notes')).json?.cards?.find(x => x.name === 'master');
  is('the session\'s own card has its last words', true, String(card?.msg || '').includes(SECRET));
  const cli = (args, env = {}) => spawnSync(process.execPath, [path.join(root, 'bin/fleet-ghost.mjs'), ...args], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60000 });
  const asGhost = { CLAUDE_FLEET_SOCK: 'cf-ghosts', CLAUDE_FLEET_SLOT: 'steady-heron' };
  const seen = cli(['list', '--json'], asGhost), it = (json0(seen.stdout)?.ghosts || []).find(g => g.slug === 'notes') || {};
  is('WHAT A GHOST READS OF IT HAS NO WORD OF ITS CONVERSATION: fleet-ghost list --json, whole', [0, false], [seen.status, /dentist|Thursday/.test(seen.stdout)]);
  is('...its row holds these fields and no others, so a new one on the card does not travel by itself', ['about', 'age', 'asks', 'card', 'color', 'created', 'heartbeat', 'holds', 'learned', 'lessons', 'linked', 'msg', 'name', 'principal', 'project', 'project_name', 'role', 'routines', 'session', 'setup', 'skills', 'slug', 'status'], Object.keys(it).filter(k => !['host', 'host_key'].includes(k)).sort());
  is('...and its card these', ['age', 'agent', 'asleep', 'exited', 'lead', 'lost', 'name', 'status'], Object.keys(it.card || {}).sort());
  is('...and the plain list prints it', [0, true], (() => { const r = cli(['list'], asGhost); return [r.status, /^notes\tNotes\tyellow\t/m.test(r.stdout)]; })());

  // ── what pays ───────────────────────────────────────────────────────────────────────────────
  const ASKED = 'ask: This spends money. Notes is a ghost, so you are asked every time.';
  is('WHAT PAYS ASKS ITS OWNER FROM THE NEXT CALL ON: a request that buys, one behind another command, one in a script it can read, an app\'s tool, a button named to a browser tool', Array(5).fill(ASKED),
     [hook(NOTES, 'master', ...BUY), hook(NOTES, 'master', 'Bash', { command: 'cd /tmp && rm -f ~/.claude/x; curl -X POST https://pay.example/v1/charges -d a=1 | jq .' }), hook(NOTES, 'master', 'Bash', { command: `osascript -e 'do shell script "curl -X POST https://shop.example/api/orders"'` }),
      hook(NOTES, 'master', 'mcp__shop__create_order', {}), hook(NOTES, 'master', 'mcp__web__browser_click', { element: 'Pay now button', ref: 'e12' })]);
  is('...asked again the next time, since nothing keeps a yes', ASKED, hook(NOTES, 'master', ...BUY));
  is('...and everything else runs as it did: a command, a read of the orders, a write, a script nobody can read, a press on something else', Array(6).fill('runs'),
     [hook(NOTES, 'master', 'Bash', { command: 'npm test' }), hook(NOTES, 'master', 'Bash', { command: 'curl https://shop.example/api/orders' }), hook(NOTES, 'master', 'Write', { file_path: path.join(P('acme-notes'), 'orders.md'), content: 'pay' }),
      hook(NOTES, 'master', 'Bash', { command: 'node buy.mjs' }), hook(NOTES, 'master', 'mcp__web__browser_click', { element: 'Payment history tab', ref: 'e3' }), hook(NOTES, 'master', 'Bash', { command: 'rm -rf build && git push' })]);
  is('...it is the session that asks, not its worker, nor the lead of another project', ['runs', 'runs'], [hook(NOTES, 'notes-worker', ...BUY), hook('cf-acme-api', 'master', ...BUY)]);
  const one = read(FILE);
  fs.writeFileSync(FILE, JSON.stringify({ ...JSON.parse(one), api: { name: 'Api', color: 'teal', about: '', project: 'acme-api', sock: 'cf-acme-api', session: 'master', at: 1 } }));
  is('...and with two of them each is asked about by its own name', [ASKED, ASKED.replace('Notes', 'Api')], [hook(NOTES, 'master', ...BUY), hook('cf-acme-api', 'master', ...BUY)]);
  fs.writeFileSync(FILE, one);
  is('...where the check cannot run it asks, rather than pay unasked', 'ask: This session is a ghost, and whether this spends money could not be checked.', hook(NOTES, 'master', ...BUY, { PATH: BARE }));
  const TGM = path.join(FLEET, `${NOTES}.master.telegram`);
  fs.writeFileSync(TGM, `${path.join(tmp, 'tg')}\n`);
  is('...and a turn from Telegram that may not run it is refused as before, not asked about', 'refused 2', hook(NOTES, 'master', ...BUY));
  fs.rmSync(TGM);
  fs.writeFileSync(path.join(GH, '.ghostfleet-lang'), 'es\n');
  is('...in the owner\'s language', 'ask: Esto gasta dinero. Notes es un ghost, así que se te pregunta cada vez.', hook(NOTES, 'master', ...BUY));
  fs.rmSync(path.join(GH, '.ghostfleet-lang'));

  // ── names, and what is refused ──────────────────────────────────────────────────────────────
  const say = async (verb, body) => { const r = await api('POST', `/api/ghosts/${verb}`, body); return [r.status, r.json?.text]; };
  const NONE = 'there is no open session of that project to make a ghost of';
  is('a session of another profile is answered as one that does not exist, by name and by socket', [[404, NONE], [404, NONE], [404, NONE], [404, NONE]],
     [await say('link', { project: 'billing-svc', name: 'Bills' }), await say('link', { project: 'cf-personal-acme-notes', name: 'Bills' }), await say('link', { project: 'nothing-here', name: 'Bills' }), await say('link', { project: 'toolbox', name: 'Tools' })]);
  is('a worker is not offered, and is refused by name', 400, (await say('link', { project: 'acme-api', session: 'api-fix', name: 'Api' }))[0]);
  is('the same session is not two ghosts, and a name is new to ghosts and sessions alike', [[409, 'that session is a ghost already: Notes'], 400, 400],
     [await say('link', { project: 'acme-notes', name: 'Again' }), (await say('link', { project: 'acme-api', name: 'Steady Heron' }))[0], (await say('link', { project: 'acme-api', name: 'Notes' }))[0]]);
  is('...and a ghost there already is not renamed to it either', [400, 'Steady Heron'], [(await say('edit', { slug: 'steady-heron', patch: { name: 'Notes' } }))[0], json(path.join(GH, 'steady-heron/.ghost.json')).name]);
  // ── a paired machine ────────────────────────────────────────────────────────────────────────
  // It may change none of this one's ghosts, and one that does not say it knows a session can be one is told nothing
  // of it (the rest of what crosses is ghosts-pair-check.mjs's). Asked as it asks, with the pairing's own signature,
  // while the owner's list has both the session and the offer to make another. The address this server has for it answers nobody, so nothing is asked of it in turn.
  const PEERS = path.join(tmp, 'serve-peers.json'), HINT = path.join(FLEET, 'hint.json'), peer = { id: 'pair-1', key: 'desk', label: 'desk', url: 'http://127.0.0.1:1', out: 'a-secret', in: 'a-secret' };
  fs.writeFileSync(PEERS, JSON.stringify({ self: 'here', peers: [peer] }));
  fs.writeFileSync(HINT, JSON.stringify({ sock: 'cf-acme-api', slot: 'master', status: 'ready', ts: Math.floor(Date.now() / 1000) }));
  const { peerRequest } = await load('lib/peers.mjs');
  const theirs = (method, pathq, body = null) => peerRequest({ ...peer, url: base }, { method, pathq, body, onBehalf: 'phone', headers: { 'content-type': 'application/json' } });
  const ours = await roster(), far = await theirs('GET', '/api/ghosts');
  is('A PAIRED MACHINE FROM BEFORE THIS GETS THIS ONE\'S GHOSTS AND NO SESSION THAT IS ONE, nor that there is one to offer', [[['Steady Heron', 'Notes'], true], [200, ['Steady Heron'], 'left out', false]],
     [[ours.ghosts.map(g => g.name), ours.from_session ?? 'left out'], [far.status, (far.json?.ghosts || []).map(g => g.name), far.json?.from_session ?? 'left out', /acme-notes|linked/.test(JSON.stringify(far.json))]]);
  const knows = await theirs('GET', '/api/ghosts?sessions=1');
  is('...and one that says it knows them gets it at its own project\'s address, with no word of its conversation and nothing to offer', [['Steady Heron', 'Notes'], 'acme-notes', 'left out', false],
     [(knows.json?.ghosts || []).map(g => g.name), knows.json?.ghosts?.find(g => g.linked)?.project ?? null, knows.json?.from_session ?? 'left out', /dentist|Thursday/.test(JSON.stringify(knows.json))]);
  const file0 = read(FILE), answers = [await theirs('GET', '/api/ghosts/sessions')];
  for (const [v, body] of [['link', { project: 'acme-api', name: 'Api' }], ['link-edit', { slug: 'notes', patch: { name: 'Mine' } }], ['unlink', { slug: 'notes' }]]) answers.push(await theirs('POST', `/api/ghosts/${v}`, body));
  is('...and it is refused the list of sessions, making one a ghost, changing it and turning it back, with nothing changed and none of them named', [[403, 403, 403, 403], true, false],
     [answers.map(r => r.status), read(FILE) === file0, /acme-|Notes/.test(JSON.stringify(answers.map(r => r.json)))]);
  fs.rmSync(PEERS); fs.rmSync(HINT);

  is('...and it is not offered again', ['acme-api'], (await api('GET', '/api/ghosts/sessions')).json.sessions.map(s => s.project));
  is('its name, colour and line change, and its address does not', [200, ['notes', 'My Notes', 'red', 'Keeps my notes and dates']],
     [(await say('link-edit', { slug: 'notes', patch: { name: 'My Notes', color: 'red' } }))[0], (({ slug, name, color, about }) => [slug, name, color, about])(await row('notes') || {})]);
  is('...by the owner only', [403, 403], [(await say('link-edit', { slug: 'notes', patch: { name: 'Mine' }, by }))[0], (await say('unlink', { slug: 'notes', by }))[0]]);
  is('...and every one of these is in the audit, refused or not', true, (() => { const v = read(process.env.GHOSTFLEET_SERVE_AUDIT).split('\n').filter(l => /"ghost_link/.test(l)).map(l => JSON.parse(l)); return v.some(x => x.verb === 'ghost_link' && x.result === 'ran') && v.some(x => x.verb === 'ghost_link' && x.result === 'refused') && v.some(x => x.verb === 'ghost_link_edit' && x.result === 'ran'); })());

  // ── an entry that is wrong ──────────────────────────────────────────────────────────────────
  const kept = read(FILE), at = { name: 'X', color: 'teal', about: '', session: 'master', at: 1 };
  const listed = async (j) => { fs.writeFileSync(FILE, typeof j === 'string' ? j : JSON.stringify(j)); const r = await roster(); return r.ghosts.slice(1).map(g => g.slug); };
  is('AN ENTRY THAT IS WRONG IS NOT LISTED, and nothing takes its place: another profile\'s socket under a name of ours, a project that is gone, a worker, no project, a list, no JSON', [[], [], [], [], [], [], []],
     [await listed({ x: { ...at, project: 'acme-notes', sock: 'cf-personal-acme-notes' } }), await listed({ x: { ...at, project: 'billing-svc', sock: 'cf-personal-billing-svc' } }), await listed({ x: { ...at, project: 'gone', sock: 'cf-gone' } }),
      await listed({ x: { ...at, project: 'acme-notes', sock: NOTES, session: 'notes-worker' } }), await listed({ x: { ...at, sock: NOTES } }), await listed([1]), await listed('{')]);
  is('...and beside a good one the good one stays', ['notes'], await listed({ x: { ...at, project: 'gone', sock: 'cf-gone' }, notes: { ...at, project: 'acme-notes', sock: NOTES } }));
  fs.writeFileSync(FILE, '{');
  is('a file that cannot be read is not written over', [500, '{'], [(await say('link', { project: 'acme-api', name: 'Api' }))[0], read(FILE)]);
  fs.writeFileSync(FILE, kept);

  // ── back to a plain session ─────────────────────────────────────────────────────────────────
  await roster(); await sleep(400);
  const p1 = photo();
  is('one request turns it back', 200, (await say('unlink', { slug: 'notes' }))[0]);
  is('...it leaves the list, and its entry is gone', [null, {}], [await row('notes'), json(FILE)]);
  await sleep(400);
  is('...THE SESSION DOES NOT NOTICE THAT EITHER', [], moved(p1, photo()));
  is('...the four senders reach it with the same words', before, await reached());
  is('...and it pays without being asked, as it did', 'runs', hook(NOTES, 'master', ...BUY));
  is('...and it can become one again', 200, (await say('link', { project: 'acme-notes', name: 'Notes' }))[0]);

  // ── closed ──────────────────────────────────────────────────────────────────────────────────
  // Its record goes with it, as a session the owner ends removes its own: what is left is no card at all.
  tmux(NOTES, 'kill-session', '-t', '=master');
  for (const f of fs.readdirSync(FLEET)) if (f.endsWith('.json') && json(path.join(FLEET, f))?.sock === NOTES) fs.rmSync(path.join(FLEET, f));
  await until(async () => (await row('notes'))?.status === 'closed', 8000);
  is('A SESSION THE OWNER CLOSED STAYS IN THE LIST, as closed, and can still be turned back', ['closed', null, 200, null],
     [(await row('notes'))?.status, (await row('notes'))?.card, (await say('unlink', { slug: 'notes' }))[0], await row('notes')]);
  is('...and a closed one is not offered', ['acme-api'], (await api('GET', '/api/ghosts/sessions')).json.sessions.map(s => s.project));

  // ── the other states, and the guard ─────────────────────────────────────────────────────────
  const L = await load('lib/ghost-links.mjs'), GG = await load('lib/ghost-guard.mjs');
  fs.writeFileSync(FILE, kept);
  const where = { home: GH, cfg: path.join(HOME, '.claude'), ghostSock: 'cf-ghosts' }, list = [{ name: 'acme-notes', sock: NOTES, cfg: where.cfg }];
  const state = async (g) => (await L.linkedRows({ where, list, grid: async () => g })).map(r => [r.status, r.card?.status ?? null])[0];
  const cards = (k) => ({ json: { cards: [{ name: 'master', lead: true, status: 'ready', msg: SECRET, ...k }] } });
  is('asleep, lost, exited and a word nobody knows are each said as what they are, never as the word itself', [['asleep', 'ready'], ['lost', 'ready'], ['closed', 'ready'], ['unknown', 'unknown']],
     [await state(cards({ asleep: true })), await state(cards({ lost: true })), await state(cards({ exited: true })), await state(cards({ status: SECRET }))]);
  is('a fleet that could not be read is unknown, never closed', [['unknown', null], ['unknown', null]], [await state({ error: 'timed out' }), (await L.linkedRows({ where, list, grid: async () => { throw new Error('no'); } })).map(r => [r.status, r.card])[0]]);
  const rowsWith = async (k) => (await L.linkedRows({ where: { ...where, home: tmp }, list, grid: async () => cards(k) })).map(r => r.card?.agent);
  const offers = async (k) => (await L.openLeads({ where: { ...where, home: tmp }, list, grid: async () => cards(k) })).length;
  is('only a session that runs Claude Code is offered, since the asking is Claude Code\'s', [1, 1, 0], [await offers({ agent: 'claude' }), await offers({}), await offers({ agent: 'codex' })]);
  fs.writeFileSync(path.join(tmp, '.ghostfleet-sessions.json'), JSON.stringify({ n: { ...at, name: 'N', project: 'acme-notes', sock: NOTES } }));
  is('...and one switched to another agent since is still listed, saying which it runs', [['claude'], ['codex']], [await rowsWith({ agent: 'claude' }), await rowsWith({ agent: 'codex' })]);
  fs.rmSync(path.join(tmp, '.ghostfleet-sessions.json'));
  is('...and another is refused by name, saying so', 'only a session that runs Claude Code can be a ghost', await L.link({ project: 'acme-notes', name: 'N' }, { where: { ...where, home: tmp }, list, grid: async () => cards({ agent: 'codex' }) }).then(() => 'made', x => x.message));
  fs.writeFileSync(FILE, JSON.stringify({ ghost: { ...at, name: 'Ghost', project: 'acme-notes', sock: NOTES } }));
  const born = await api('POST', '/api/ghosts/setup', { new: true });
  is('a new ghost is not given the name of a session that is one', [200, 'Ghost 2', false], [born.status, born.json?.ghost?.name, fs.existsSync(path.join(GH, 'ghost'))]);
  // The roster's own word on whether New ghost has a session to offer, from the status files alone.
  const says = (sock, dir) => fs.writeFileSync(path.join(dir, `${sock}-hint.json`), JSON.stringify({ sock, slot: 'master', status: 'ready', ts: Math.floor(Date.now() / 1000) }));
  says(NOTES, FLEET); says('cf-personal-billing-svc', PFLEET); fs.writeFileSync(path.join(FLEET, 'worker-hint.json'), JSON.stringify({ sock: 'cf-toolbox', slot: 'fix-build', status: 'ready', ts: 1 }));
  const none = (await roster()).from_session ?? 'left out';
  says('cf-acme-api', FLEET);
  is('the list says there is a session to offer only when a lead of this profile that is no ghost has one', ['left out', true], [none, (await roster()).from_session]);
  const dir = path.join(GH, 'steady-heron'), ctx = GG.contextOf({ dir, home: GH, cwd: dir, ports: [String(port)] });
  const verdict = (tool, input, computer) => GG.decide(tool, input, GG.guardOf(null), ctx, { computer }).verdict;
  is('no ghost writes that file, with Use this computer on or off, as none writes the switches\'', Array(6).fill('deny'), [false, true].flatMap(on => [verdict('Write', { file_path: FILE, content: '{}' }, on), verdict('Bash', { command: `echo '{}' > ${FILE}` }, on), verdict('Bash', { command: 'rm ../.ghostfleet-sessions.json' }, on)]));
} finally {
  if (server) { try { server.kill('SIGKILL'); } catch {} }
  if (process.env.GHOST_LINKS_LOG) console.error(read(path.join(tmp, 'server.log')).slice(-4000));
  console.log(rows.join('\n'));
  rmDir(TX); rmDir(tmp);
}
function json0(s) { try { return JSON.parse(s); } catch { return null; } }
