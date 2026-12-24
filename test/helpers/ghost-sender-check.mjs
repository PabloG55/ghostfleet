#!/usr/bin/env node
// WHOSE MESSAGE A SEND TO A GHOST IS (bin/fleet-send _label_for_ghost). The owner's next message lifts
// their Esc and ends a watch, and the ghost's hook reads whose it is from the text alone, so a send that
// arrives with no label is the owner's. A plain one from any session but a teammate's had none.
//
// Every row goes the whole way: the real fleet-send, a tmux session in a ghost's folder, a stand-in chat
// that takes the paste as Claude Code does and runs the hooks in the ghost's own settings on it, and then
// the files on disk. What is read is what the owner would meet: whether the Esc still holds (ghost-watch
// pauseOf), and whether the watch still wakes the ghost (ghosts.mjs watchPage). Both ways: an agent's send
// by each of its routes leaves both alone, the owner's by each of theirs ends both.
//
// GHOST_SENDER_SOURCE=<dir> runs another checkout's fleet-send and libraries, which is how these rows were
// seen red. Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// THREE OF THESE AT ONCE, EACH WITH A THIRD OF THE ROWS, and a home and tmux servers of its own: two sends
// running at once on one server share its paste buffer (`_fleet`), and one can take the other's words.
const PARTS = 3, part = process.env.GHOST_SENDER_PART;
if (part === undefined) {
  const outs = await Promise.all(Array.from({ length: PARTS }, (_, i) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, GHOST_SENDER_PART: String(i) }, stdio: ['ignore', 'pipe', 'inherit'] }); let out = '';
    c.stdout.on('data', d => { out += d; }); c.on('close', code => done({ code, out }));
  })));
  const all = outs.flatMap(o => o.out.split('\n').filter(Boolean).map(l => JSON.parse(l))).sort((a, b) => a[0] - b[0]);
  process.stdout.write(`${all.map(r => r[1]).join('\n')}\n`);
  process.exit(outs.some(o => o.code) ? 1 : 0);
}
const root = process.env.GHOST_SENDER_SOURCE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-snd-')));
reapTmux(tmp);
const HOME = path.join(tmp, 'home'), GH = path.join(tmp, 'ghosts'), PLAIN = path.join(tmp, 'plain'), GOT = path.join(tmp, 'got');
// What an agent leaves in the environment is a row's to set: this may itself be run from an agent's shell.
for (const k of Object.keys(process.env)) if (/^(CLAUDE_|GHOSTFLEET_)|^(CLAUDECODE|CODEX_THREAD_ID|TMUX|TMUX_PANE)$/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME, CLAUDE_FLEET_GHOSTS_HOME: GH, GHOSTFLEET_SERVE_CONFIG: path.join(HOME, 'serve.json'), TMUX_TMPDIR: path.join(tmp, 't'),
  CLAUDE_FLEET_SUBMIT_DELAY: '0.1', CLAUDE_FLEET_AWAKE: 'off', PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH || ''}` });
for (const d of [path.join(HOME, '.config/ghostfleet'), path.join(HOME, '.claude/fleet'), GH, PLAIN, GOT, path.join(tmp, 't')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(GH, '.ghostfleet-ghosts'), '');
fs.writeFileSync(path.join(HOME, '.config/ghostfleet/projects'), `ghosts\t${GH}\twork\tclaude\nacme\t${PLAIN}\twork\tclaude\n`);

const load = (f) => import(pathToFileURL(path.join(root, f)).href);
const G = await load('lib/ghosts.mjs'), GG = await load('lib/ghost-guard.mjs'), W = await load('lib/ghost-watch.mjs'), D = await load('mcp/fleet-dispatch.mjs');
const t = G.ghostsProject(), SOCK = t.sock, AWAY = 'cf-acme', FLEET = t.fleetDir;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end && !fn();) await sleep(50); return fn(); };
const tmux = (sock, ...a) => spawnSync('tmux', ['-u', '-L', sock, ...a], { encoding: 'utf8', timeout: 10000 });

// ── the chat ─────────────────────────────────────────────────────────────────────────────────────
// Bracketed paste, a box between two rules, Enter submits. A submitted prompt is written down whole and
// handed to every UserPromptSubmit hook in the folder's settings. `<slug>.busy` draws a running turn.
const CHAT = path.join(tmp, 'chat.mjs');
fs.writeFileSync(CHAT, `import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const me = path.basename(process.cwd()), slug = process.argv[2] || me, rule = '─'.repeat(60);
let box = '', pasting = false, busy = false; const said = [];
const draw = () => process.stdout.write('\\x1b[2J\\x1b[H Welcome back\\r\\n\\r\\n' + said.slice(-3).map(l => '> ' + l.split('\\n')[0].slice(0, 60) + '\\r\\n⏺ Noted.\\r\\n').join('')
  + (busy ? '✻ Working… (3s · esc to interrupt)\\r\\n' : '') + '\\r\\n' + rule + '\\r\\n❯ ' + box.replace(/\\n/g, '\\r\\n  ') + '\\r\\n' + rule);
process.stdin.setRawMode(true); process.stdin.setEncoding('utf8'); process.stdout.write('\\x1b[?2004h'); draw();
setInterval(() => { const b = fs.existsSync(${JSON.stringify(GOT)} + '/' + slug + '.busy'); if (b !== busy) { busy = b; draw(); } }, 100);
process.stdin.on('data', (d) => {
  for (const part of d.split(/(\\x1b\\[20[01]~|\\r)/)) {
    if (part === '\\x1b[200~') pasting = true; else if (part === '\\x1b[201~') pasting = false;
    else if (part === '\\r' && !pasting) {
      const prompt = box; box = ''; if (!prompt) continue;
      said.push(prompt); draw();
      let hooks = []; try { hooks = JSON.parse(fs.readFileSync('.claude/settings.json', 'utf8')).hooks.UserPromptSubmit; } catch {}
      for (const e of hooks) for (const k of e.hooks) spawnSync('sh', ['-c', k.command], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt }), stdio: ['pipe', 'ignore', 'ignore'] });
      fs.appendFileSync(${JSON.stringify(GOT)} + '/' + slug, JSON.stringify(prompt) + '\\n');
    } else box += part === '\\r' ? '\\n' : part;
  }
  draw();
});
`);
const session = (sock, name, cwd, ...cmd) => tmux(sock, 'new-session', '-d', '-x', '400', '-y', '50', '-s', name, '-c', cwd, ...(cmd.length ? cmd : [process.execPath, CHAT, name]));
const got = (name) => { try { return fs.readFileSync(path.join(GOT, name), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
// $TMUX as a process inside that session has it.
const inside = (sock, name) => ({ TMUX: tmux(sock, 'display-message', '-p', '-t', `=${name}:`, '#{socket_path},#{pid},#{session_id}').stdout.trim().replace('$', '') });

// ── a ghost with an Esc of the owner's on it and a watch running ─────────────────────────────────
const CREATED = 1700000000, NAMES = ['steady-heron', 'amber-otter', 'quiet-tern', 'sage-crane', 'dune-lark'];
let made = 0;
async function ghost({ up = true, setup = null } = {}) {
  const slug = `${NAMES[made % 5]}-${made += 1}`, dir = path.join(GH, slug);
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.ghost.json'), JSON.stringify({ name: 'Steady Heron', slug, created: CREATED, ...(setup ? { setup } : {}) }));
  for (const f of [GG.SCREEN_FILE, GG.COMPUTER_FILE]) {
    const p = path.join(GH, f); let j = {}; try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch {}
    fs.writeFileSync(p, JSON.stringify({ ...j, [slug]: { created: CREATED, at: 1, by: 'local' } }), { mode: 0o600 });
  }
  G.guardSettings(dir);
  const g = { slug, dir, caller: { sock: SOCK, slot: slug }, id: String(made).padStart(12, 'a') };
  await G.watchPage({ op: 'start', dir, tool: 'screen', id: g.id, minutes: 30, reason: 'the owner accepts the terms' }, { caller: g.caller });
  W.keepPause(dir, Date.now());
  if (up) { session(SOCK, slug, dir); await until(() => /❯/.test(tmux(SOCK, 'capture-pane', '-p', '-t', `=${slug}:`).stdout)); }
  await sleep(20);                                    // a mark is later than the Esc by its date
  return g;
}
const LABEL = /^\[fleet\] This request comes from another agent \(([^)\s]+)\), not a human/;
// What became of it: who the prompt says it is from, the Esc, the watch, and the mark on disk.
async function after(g, words = 'go on') {
  await until(() => got(g.slug).length);
  const p = got(g.slug)[0] ?? 'nothing arrived';
  const esc = W.pauseOf(g.dir) ? 'Esc holds' : 'Esc lifted';
  const fired = await G.watchPage({ op: 'fire', dir: g.dir, id: g.id, kind: 'address' }, { caller: g.caller, send: async () => ({ ok: true }) });
  return [p === words ? 'as typed' : p.endsWith(`\n\n${words}`) && LABEL.test(p) ? `from ${p.match(LABEL)[1]}` : p, esc, fired.sent ? 'watch goes on' : 'watch over', fs.existsSync(W.OWNER_FILE(g.dir)) ? 'marked' : 'no mark'];
}
const AGENT = (from) => [`from ${from}`, 'Esc holds', 'watch goes on', 'no mark'];
const OWNER = ['as typed', 'Esc lifted', 'watch over', 'marked'];

// ── the ways to run it ───────────────────────────────────────────────────────────────────────────
const SEND = path.join(root, 'bin/fleet-send');
// With no terminal, as an agent's shell and a daemon run it.
const run = (args, env = {}, file = SEND) => new Promise((done) => {
  const c = spawn(file, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = '';
  c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { err += d; }); c.on('close', code => done({ code, out, err }));
});
// With one: a pane of a tmux server that is no fleet's, or of a session on one (`at`).
let ttys = 0;
async function typed(args, { env = {}, at = null, name = `tty-${ttys += 1}` } = {}) {
  const sh = path.join(tmp, `${name}.sh`), over = path.join(tmp, `${name}.over`), q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const set = Object.entries(env).map(([k, v]) => `export ${k}=${q(v)}\n`).join('');
  fs.writeFileSync(sh, `#!/bin/bash\n${at ? '' : 'unset TMUX TMUX_PANE\n'}${set}${q(SEND)} ${args.map(q).join(' ')}\necho $? > ${q(over)}\nsleep 60\n`, { mode: 0o755 });
  session(at || 'terminal', name, PLAIN, sh);
  await until(() => fs.existsSync(over), 30000);
}
// The real MCP server, asked by the session it runs for.
const mcp = (tool, args, env) => new Promise((done) => {
  const c = spawn(process.execPath, [path.join(root, 'mcp/fleet-mcp.mjs')], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] }); let buf = '';
  c.stdout.on('data', (d) => { buf += d; if (buf.split('\n').some(l => { try { return JSON.parse(l).id === 2; } catch { return false; } })) { c.kill(); done(buf); } });
  c.on('close', () => done(buf));
  c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } })}\n`);
});

session(AWAY, 'w1', PLAIN); session(SOCK, 'w2', PLAIN); await sleep(300);
const W1 = inside(AWAY, 'w1'), W2 = inside(SOCK, 'w2'), AN = { CLAUDECODE: '1' };

// Every case has a ghost to itself.
const cases = [];
const row = (name, want, fn) => cases.push({ name, want, fn });
const to = (g, ...more) => ['-s', SOCK, ...more, '--', g.slug, 'go on'];

// ── an agent's ──
row('AN AGENT\'S PLAIN SEND TO A GHOST IS NOT THE OWNER\'S: it says which session sent it, lifts no Esc and ends no watch', AGENT('acme/w1'),
  async () => { const g = await ghost(); await run(to(g), { ...W1, ...AN }); return after(g); });
row('...nor by the fleet_send tool', AGENT('acme/w1'),
  async () => { const g = await ghost(); await mcp('fleet_send', { project: 'ghosts', session: g.slug, prompt: 'go on' }, W1); return after(g); });
row('...nor from a session on the ghosts\' own fleet that is no ghost', AGENT(`${SOCK.slice(3)}/w2`),
  async () => { const g = await ghost(); await run(to(g), W2); return after(g); });
row('...nor from the ghost itself', (g) => AGENT(`${SOCK.slice(3)}/${g.slug}`),
  async (g0) => { const g = await ghost(); g0.slug = g.slug; await run(to(g), { ...inside(SOCK, g.slug), ...AN }); return after(g); });
row('...nor from a program with a terminal, in a session\'s pane', AGENT('acme/w3'),
  async () => { const g = await ghost(); await typed(to(g), { at: AWAY, name: 'w3' }); return after(g); });
row('...nor from an agent in a plain terminal, outside any fleet', AGENT('unknown'),
  async () => { const g = await ghost(); await typed(to(g), { env: AN }); return after(g); });
row('...nor as a nudge', AGENT('acme/w1'),
  async () => { const g = await ghost(); await run(to(g, '--nudge'), W1); return after(g); });
row('A SENDER NOTHING TELLS APART IS NOT THE OWNER: a script or a daemon, with no terminal and no session', AGENT('unknown'),
  async () => { const g = await ghost(); await run(to(g)); return after(g); });
row('--owner from inside a session is not believed, and the sender is told so', [...AGENT('acme/w1'), true],
  async () => { const g = await ghost(); const r = await run(to(g, '--owner'), W1); return [...await after(g), /--owner is the owner's own words, and this runs in a session/.test(r.err)]; });
row('a skill\'s command from an agent arrives as its words, labelled: a skill starts a turn', ['from acme/w1', 'Esc holds', 'watch goes on', 'no mark'],
  async () => { const g = await ghost(); await run(['-s', SOCK, '--', g.slug, '/hello there'], W1); return after(g, '/hello there'); });
row('...and Claude Code\'s own command goes in bare, or it would not run', '/model sonnet',
  async () => { const g = await ghost(); await run(['-s', SOCK, '--', g.slug, '/model sonnet'], W1); await until(() => got(g.slug).length); return got(g.slug)[0]; });
row('...and so does the ledger\'s own Explain prompt, which it knows by its first words: nobody\'s message', ['[ghostfleet ledger: explain 4] go on', 'Esc holds', 'watch goes on', 'no mark'],
  async () => { const g = await ghost(); await run(['-s', SOCK, '--explain', '--', g.slug, '[ghostfleet ledger: explain 4] go on'], inside(SOCK, g.slug)); return after(g); });
const drained = async (g) => { fs.rmSync(path.join(GOT, `${g.slug}.busy`)); await until(() => !/esc to interrupt/.test(tmux(SOCK, 'capture-pane', '-p', '-t', `=${g.slug}:`).stdout)); await run(['-s', SOCK, '--dequeue', g.slug]); };
const working = async () => { const g = await ghost(); fs.writeFileSync(path.join(GOT, `${g.slug}.busy`), ''); await until(() => /esc to interrupt/.test(tmux(SOCK, 'capture-pane', '-p', '-t', `=${g.slug}:`).stdout)); return g; };
row('an agent\'s send held behind a turn is still the agent\'s when the hook delivers it', AGENT('acme/w1'),
  async () => { const g = await working(); await run(to(g, '--after-turn'), W1); await drained(g); return after(g); });
row('an agent\'s send kept because a sleeping ghost would not wake is kept with who sent it', [true, 'acme/w1'],
  async () => {
    const g = await ghost({ up: false });
    fs.writeFileSync(path.join(FLEET, `${SOCK}.${g.slug}.asleep`), `${Math.floor(Date.now() / 1000)}\t\t${g.dir}\t0\n`);
    await run(['-s', SOCK, '--now', '--anyway', '--', g.slug, 'go on'], { ...W1, CLAUDE_FLEET_SEND_REPORT: 'a scheduled prompt', CLAUDE_FLEET_WAKE_TIMEOUT: '1' });
    const f = fs.readdirSync(FLEET).find(x => x.startsWith(`${SOCK}.${g.slug}.queue.`) && x.endsWith('.unwoken'));
    const text = f ? Buffer.from(fs.readFileSync(path.join(FLEET, f), 'utf8').split('\x1f')[4], 'base64').toString() : '';
    return [!!f, text.match(LABEL)?.[1] ?? text];
  });

// ── the owner's ──
row('THE OWNER\'S OWN fleet-send, TYPED IN A PLAIN TERMINAL, IS THEIRS: as typed, the Esc lifted, the watch over', OWNER,
  async () => { const g = await ghost(); await typed(to(g)); return after(g); });
row('...and in a tab of a session, which is a person\'s shell', OWNER,
  async () => { const g = await ghost(); await typed(to(g), { at: AWAY, name: '_term-api-1' }); return after(g); });
row('...and held behind a turn first, though what delivers it then has no terminal', OWNER,
  async () => { const g = await working(); await typed(to(g, '--after-turn')); await drained(g); return after(g); });
row('...and typed straight into the ghost\'s own pane, as from the grid', OWNER,
  async () => { const g = await ghost(); tmux(SOCK, 'send-keys', '-t', g.slug, '-l', 'go on'); await sleep(100); tmux(SOCK, 'send-keys', '-t', g.slug, 'Enter'); return after(g); });
row('...and from the phone or the Ghosts screen, through the server\'s own call', OWNER,
  async () => { const g = await ghost(); await D.callToolAsync('fleet_send', { project: 'ghosts', session: g.slug, prompt: 'go on' }, { human: true }); return after(g); });
row('...and from a server that was itself started inside a session', OWNER,
  async () => { const g = await ghost(); await run(to(g, '--owner'), { TMUX: '', CLAUDE_FLEET_SLOT: 'w1', ...AN }); return after(g); });
row('...and from Telegram, with the reply address its daemon gives', OWNER,
  async () => { const g = await ghost(); await run(['-s', SOCK, '--owner', '--reply-to', 'telegram/1_2', '--reply-dir', FLEET, '--', g.slug, 'go on'], { TMUX: '' }); return after(g); });
row('...and an answer the ghost\'s own mod passes on, which runs in its session', OWNER,
  async () => { const g = await ghost(); await run(to(g, '--owner'), inside(SOCK, g.slug)); return after(g); });
row('...and what they made it to help with, held until it was signed in', OWNER,
  async () => { const g = await ghost({ setup: { step: 'done', role: 'go on' } }); await G.sendHeldRole?.(t, g.slug); return after(g); });
row('...and a message they scheduled, for a ghost that is up', OWNER,
  async () => { const g = await ghost(); await run([SOCK, g.slug, '0', 'go on'], {}, path.join(root, 'bin/fleet-schedule')); return after(g); });

// ── no ghost ──
// The same senders, to a session that is no ghost: exactly the words, on either side of this change.
row('A SEND TO A SESSION THAT IS NO GHOST IS BYTE FOR BYTE ITS WORDS, from each of these senders', Array(6).fill('Read it once now,\n\n  and `say` so $HOME'),
  async () => {
    const words = 'Read it once now,\n\n  and `say` so $HOME', out = [], runs = [
      (n) => run(['-s', SOCK, '--', n, words], { ...W1, ...AN }), (n) => run(['-s', SOCK, '--', n, words], W2), (n) => run(['-s', SOCK, '--', n, words]),
      (n) => run(['-s', SOCK, '--owner', '--', n, words], W1), (n) => run(['-s', SOCK, '--nudge', '--', n, words], W1), (n) => typed(['-s', SOCK, '--', n, words])];
    for (const [i, f] of runs.entries()) {
      const n = `plain-${i}`; session(SOCK, n, PLAIN); await until(() => /❯/.test(tmux(SOCK, 'capture-pane', '-p', '-t', `=${n}:`).stdout));
      await f(n); await until(() => got(n).length); out.push(got(n)[0] ?? 'nothing arrived');
    }
    return out;
  });

const rows = [];
for (const [i, c] of cases.entries()) {
  if (i % PARTS !== Number(part)) continue;
  const g0 = {}; let got;
  try { got = await c.fn(g0); } catch (e) { got = `threw: ${e.message}`; }
  rows.push(JSON.stringify([i, [c.name, JSON.stringify(typeof c.want === 'function' ? c.want(g0) : c.want), JSON.stringify(got)].join('\x1f')]));
}

for (const s of [SOCK, AWAY, 'terminal']) tmux(s, 'kill-server');
rmDir(tmp);
process.stdout.write(`${rows.join('\n')}\n`);
process.exit(0);
