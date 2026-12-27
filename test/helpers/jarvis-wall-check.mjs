#!/usr/bin/env node
// jarvis-wall-check — what Jarvis may reach and do, asked of the server that runs its calls.
//
//     node test/helpers/jarvis-wall-check.mjs [root]     # "name <US> want <US> got" rows
//
// `root` is a checkout whose bin/, mcp/, lib/, hooks/ and mods/ are run; it defaults to this one.
//
// A HOME of its own with projects on two profiles, a real tmux server for each fleet, and the real
// MCP server started the way bin/claude-here starts Jarvis's (`--jarvis <profile>`). Every command
// that changes something is a stub that writes its name down, so "refused" is read twice: in the
// answer, and in the file that stayed empty. The commands that read are the real ones, and so is
// fleet-send: what a lead sees is read off a lead's own pane.
//
// Every tool the ordinary server has is tried, read from its own list, so one added tomorrow is
// tried too without anybody remembering this file.
import './isolated.mjs';
import { rmDir } from './reap.mjs';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(process.argv[2] || path.join(HERE, '..', '..'));
const US = '\x1f';
const rows = [];
const is = (name, want, got) => rows.push(name + US + String(want) + US + String(got).replace(/\s*\n\s*/g, ' / '));
const yes = (v) => (v ? 'yes' : 'no');
const T = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), 'jwall.')));
if (!process.env.TMUX_TMPDIR) { process.env.TMUX_TMPDIR = path.join(T, 'tx'); fs.mkdirSync(process.env.TMUX_TMPDIR, { mode: 0o700 }); }
for (const k of Object.keys(process.env)) if (/^CLAUDE_|^TMUX$|^TMUX_PANE$/.test(k)) delete process.env[k];
const HOME = path.join(T, 'home'), CONF = path.join(HOME, '.config', 'ghostfleet'), RAN = path.join(T, 'ran');
const env = { ...process.env, HOME, CLAUDE_FLEET_NOTIFIER: 'off', RAN };
const tx = (sock, ...a) => { try { return execFileSync('tmux', ['-u', '-f', '/dev/null', '-L', sock, ...a], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 }); } catch { return ''; } };
const SOCKS = ['cf-personal-jarvis', 'cf-personal-acme-api', 'cf-billing-svc', 'cf-toolbox'], LATER = 'cf-personal-toolbox';
const kids = [];
function finish(code = 0) {
  for (const k of kids) { try { process.kill(k.pid, 'SIGKILL'); } catch {} }
  for (const s of [...SOCKS, LATER]) tx(s, 'kill-server');
  console.log(rows.join('\n'));
  try { rmDir(T); } catch {}
  process.exit(code);
}
process.on('uncaughtException', (e) => { console.error(String((e && e.stack) || e)); finish(1); });
process.on('unhandledRejection', (e) => { console.error(String((e && e.stack) || e)); finish(1); });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── the runtime: what reads and what sends is real, everything else writes its name down ────────
const RT = path.join(T, 'rt');
for (const d of ['bin', 'mcp', 'lib', 'hooks', 'tmux']) fs.cpSync(path.join(SRC, d), path.join(RT, d), { recursive: true });
fs.cpSync(path.join(SRC, 'mods', 'ghostfleet', 'hooks'), path.join(RT, 'mods', 'ghostfleet', 'hooks'), { recursive: true });
const REAL = /^(fleet-digest|fleet-list|fleet-ledger|fleet-know|fleet-inbox|fleet-send|fleet-agent|fleet-jarvis)(\.mjs)?$|^fleet-grid\.mjs$/;
for (const f of fs.readdirSync(path.join(RT, 'bin')))
  if (!REAL.test(f) && !f.endsWith('.mjs')) { fs.rmSync(path.join(RT, 'bin', f)); fs.writeFileSync(path.join(RT, 'bin', f), '#!/bin/sh\necho "$(basename "$0") $*" >> "$RAN"\necho stub\n', { mode: 0o755 }); }
fs.writeFileSync(RAN, '');
// The memory's own look at a cached PR list is a read, and it is not what these rows are about.
const ran = () => fs.readFileSync(RAN, 'utf8').split('\n').filter(l => l && !/^fleet-merged --prs --cached /.test(l)).join('\n');

// ── two profiles ────────────────────────────────────────────────────────────────────────────────
// `toolbox` is on both. `scratch` (personal) and `personal-scratch` (work) derive one socket.
// `docs` is in the personal file with a profile nobody can read.
fs.mkdirSync(CONF, { recursive: true });
for (const d of ['.claude', '.claude-personal']) fs.mkdirSync(path.join(HOME, d, 'fleet'), { recursive: true });
const repo = (n) => { const p = path.join(T, 'p', n); fs.mkdirSync(p, { recursive: true }); return p; };
const row = (n, prof) => `${n}\t${repo(`${prof}-${n}`)}\t${prof}\n`;
fs.writeFileSync(path.join(CONF, 'projects'), row('billing-svc', 'work') + row('toolbox', 'work') + row('personal-scratch', 'work'));
fs.writeFileSync(path.join(CONF, 'projects.personal'), row('acme-api', 'personal') + row('toolbox', 'personal') + row('scratch', 'personal')
  + `docs\t${repo('docs')}\tper sonal!\n` + row('jarvis', 'personal'));
const now = Math.floor(Date.now() / 1000);
fs.writeFileSync(path.join(HOME, '.claude', 'fleet', 'cf-billing-svc.inbox'), `${now - 60}\tw1\tneed-you\tthe quokka invoice needs a yes\n`);
fs.writeFileSync(path.join(HOME, '.claude-personal', 'fleet', 'cf-personal-acme-api.inbox'), `${now - 60}\tw1\tneed-you\tAllow npm test?\n`);
const MARK = path.join(CONF, 'jarvis'), SW = path.join(CONF, 'jarvis.enabled');
const marker = (scope, profile = 'personal') => fs.writeFileSync(MARK, `name=jarvis\nprofile=${profile}\n${scope === null ? '' : `scope=${scope}\n`}sock=cf-personal-jarvis\ncfg=${path.join(HOME, '.claude-personal')}\npath=${repo('personal-jarvis')}\n`);
marker('personal'); fs.writeFileSync(SW, 'on\n');

// ── the panes ───────────────────────────────────────────────────────────────────────────────────
// What is drawn under the box is the terminal's own echo of what was typed, and nothing else: with `cat`
// writing each line back as well, two writers drew the message at once and cut into each other's lines.
// Two copies also pushed the box's rules off the screen, so fleet-send could not see that its send had landed.
//   THE ROWS READ WHAT THE LEAD RECEIVED, NOT THAT SCREEN. On macOS a terminal holds about 1 KB of echo
// that nobody has read yet and drops the rest, and tmux reads none while it is still writing a paste. So
// a message past 1 KB has a hole in the middle on screen, with its end in place: 25 pastes of the 1421
// bytes below, and not one was whole on screen, while the reader got every byte of all 25. How far the
// hole goes depends on how fast the reader empties the terminal, and on a runner it once reached the
// line of what done means. The reader writes down what it is given instead.
const GOT = (s) => path.join(T, `received.${s}`);
const composer = (s) => `printf "────────────────────────────\\n❯ \\n────────────────────────────\\n"; exec cat > '${GOT(s)}'`;
for (const s of SOCKS) tx(s, 'new-session', '-d', '-s', 'master', '-x', '110', '-y', '45', s === 'cf-personal-jarvis' ? 'sleep 600' : composer(s));
tx('cf-personal-jarvis', 'new-session', '-d', '-s', 'helper', 'sleep 600');
const inside = (sock, sess) => ({ ...env, CLAUDE_CONFIG_DIR: path.join(HOME, '.claude-personal'), CLAUDE_FLEET_DIR: path.join(HOME, '.claude-personal', 'fleet'),
  CLAUDE_FLEET_SOCK: sock, CLAUDE_FLEET_SLOT: sess, TMUX_PANE: tx(sock, 'display-message', '-p', '-t', sess, '#{pane_id}').trim(),
  TMUX: tx(sock, 'display-message', '-p', '-t', sess, '#{socket_path},#{pid},#{session_id}').trim().replace(/,\$/, ',') });
is('the fleets are up', 'yes', yes(SOCKS.every(s => tx(s, 'has-session', '-t', '=master') === '' && inside(s, 'master').TMUX)));

function server(argv, sock = 'cf-personal-jarvis', sess = 'master') {
  const p = spawn(process.execPath, [path.join(RT, 'mcp', 'fleet-mcp.mjs'), ...argv], { env: inside(sock, sess), stdio: ['pipe', 'pipe', 'inherit'] });
  kids.push(p);
  let buf = '', id = 1; const waiting = new Map();
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); waiting.delete(m.id); } });
  const ask = (method, params) => new Promise((resolve) => { const i = id++; const t = setTimeout(() => resolve({ result: { content: [{ text: '(no answer in time)' }] } }), 40000);
    waiting.set(i, (m) => { clearTimeout(t); resolve(m); }); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
  return { list: async () => (await ask('tools/list', {})).result.tools,
    call: async (name, args = {}) => { const r = (await ask('tools/call', { name, arguments: args })).result || {}; return { no: r.isError === true && /refused/.test(r.content[0].text), err: r.isError === true, text: String(r.content?.[0]?.text ?? '') }; },
    stop: () => { try { process.kill(p.pid, 'SIGKILL'); } catch {} } };
}
const J = server(['--jarvis', 'personal']), plainOne = server([], 'cf-personal-acme-api');

// ── what it is offered, and everything it is not ────────────────────────────────────────────────
const every = await plainOne.list(), mine = await J.list();
is('Jarvis is offered seven tools', 'fleet_digest fleet_inbox fleet_know fleet_ledger fleet_list fleet_projects fleet_tell_lead', mine.map(t => t.name).sort().join(' '));
is('...the hand-off is nobody else\'s', 'no', yes(every.some(t => t.name === 'fleet_tell_lead')));
const args = { project: 'acme-api', session: 'w1', name: 'w1', prompt: 'go', text: '1', path: '/tmp/x', to: 'w2', model: 'opus', agent: 'claude' };
const got = { ran: [], quiet: [] };
const others = every.map(t => t.name).filter(n => !mine.some(t => t.name === n));
for (const n of others) { const r = await J.call(n, args); if (!r.no) got.ran.push(n); }
is('every other tool the fleet has is refused', '', got.ran.join(' '));
is('...which is all the ones that act', 'yes', yes(['fleet_spawn', 'fleet_stop', 'fleet_answer', 'fleet_send', 'fleet_pause', 'fleet_resume', 'fleet_rename', 'fleet_worktree_remove', 'fleet_project_add', 'fleet_project_remove', 'fleet_project_model', 'fleet_model', 'fleet_read', 'fleet_interrupt'].every(n => others.includes(n))));
is('...and one that does not exist yet', 'yes', yes((await J.call('fleet_merge', args)).no));
is('...and nothing ran', '', ran());
await plainOne.call('fleet_stop', { session: 'w1' });
is('(the same call from a lead does run)', 'yes', yes(/fleet-stop/.test(ran())));
fs.writeFileSync(RAN, '');
for (const [what, n, a] of [['settling somebody\'s ledger item', 'fleet_ledger', { project: 'acme-api', verb: 'answer', session: 'master' }], ['marking a decision', 'fleet_know', { mark: 'k1', as: 'plain' }],
  ['describing a project', 'fleet_know', { describe: 'acme-api', text: 'x' }], ['another fleet\'s inbox', 'fleet_inbox', { project: 'acme-api' }], ['a message with a flag of its own', 'fleet_tell_lead', { project: 'acme-api', words: 'x', done: 'y', session: 'w1' }]])
  is(`an allowed tool, used for ${what}, is refused`, 'yes', yes((await J.call(n, a)).no));

// ── one profile ─────────────────────────────────────────────────────────────────────────────────
const TOUCH = [['fleet_list', p => ({ project: p })], ['fleet_ledger', p => ({ project: p })], ['fleet_know', p => ({ about: p })], ['fleet_know', p => ({ rules: p })], ['fleet_know', p => ({ history: p })], ['fleet_tell_lead', p => ({ project: p, words: 'fix the login', done: 'it works' })]];
for (const [what, p] of [['by name', 'billing-svc'], ['by socket', 'cf-billing-svc'], ['by the socket of a name both profiles have', 'cf-toolbox'], ['with no list naming it', 'nowhere'], ['with a profile that cannot be read', 'docs'], ['on a socket two profiles share', 'scratch'], ['spelled as a target', '=billing-svc'], ['as a path', '../billing-svc']]) {
  const out = []; for (const [n, f] of TOUCH) if (!(await J.call(n, f(p))).no) out.push(`${n} ${JSON.stringify(f(p))}`);
  is(`a project ${what} is refused by every tool`, '', out.join(' '));
}
is('...and so is another profile written into the name', 'yes', yes((await J.call('fleet_know', { about: 'toolbox/work' })).no));
is('...and Jarvis itself', 'yes', yes((await J.call('fleet_tell_lead', { project: 'jarvis', words: 'x y', done: 'y' })).no));
let r = await J.call('fleet_list', { project: 'acme-api' });
is('its own project answers', 'yes', yes(!r.err && /master/.test(r.text)));
r = await J.call('fleet_list', { project: 'toolbox' });
is('a name both profiles have is its own profile\'s', 'no', yes(r.no));
r = await J.call('fleet_projects');
is('the project list is one profile', 'acme-api scratch toolbox', r.text.split('\n').slice(1).map(l => l.split(/\s+/)[0]).filter(Boolean).sort().join(' '));
is('...with no other profile\'s path in it', 'no', yes(/work-|billing/.test(r.text)));
r = await J.call('fleet_digest', { peek: true });
is('the summary has its own project\'s need', 'yes', yes(/Allow npm test/.test(r.text)));
is('...and not a word of the other profile\'s', 'no', yes(/quokka|billing/.test(r.text)));
const whole = await plainOne.call('fleet_digest', { peek: true });
is('(which a lead\'s own summary does have)', 'yes', yes(/quokka/.test(whole.text)));

// ── the memory ──────────────────────────────────────────────────────────────────────────────────
const K = await import(pathToFileURL(path.join(RT, 'lib', 'know.mjs')).href);
const know = (profile, dir, project, sock, text) => { if (!K.append(path.join(HOME, dir, 'fleet'), K.makeEvent({ t: Date.now() - 60000, kind: 'decision', machine: 'laptop', profile, project,
  src: { via: 'fleet-know', by: 'terminal', sock }, f: { text, source: 'stated' } }))) throw new Error('could not write a memory row'); };
know('work', '.claude', 'billing-svc', 'cf-billing-svc', 'the narwhal rate is twelve');
know('personal', '.claude-personal', 'acme-api', 'cf-personal-acme-api', 'the ocelot button stays blue');
const find = async (s, q) => (await s.call('fleet_know', { find: q })).text;
is('a search finds its own profile\'s decision', 'yes', yes(/ocelot button stays blue/.test(await find(J, 'ocelot'))));
is('...and nothing of the other\'s', 'no', yes(/rate is twelve/.test(await find(J, 'narwhal'))));
// PROFILES THAT SHARE. The memory already keeps profiles apart, so the rows above would hold with no
// wall at all. The owner can open one to another, though, and that is said of its sessions, not of
// Jarvis: with both kinds of sharing on, a lead on this profile reads the other's and Jarvis does not.
const asLead = (sock, dir, ...a) => { const e = { ...inside(sock, 'master'), CLAUDE_CONFIG_DIR: path.join(HOME, dir), CLAUDE_FLEET_DIR: path.join(HOME, dir, 'fleet') };
  const r = spawnSync(process.execPath, [path.join(RT, 'bin', 'fleet-know.mjs'), ...a], { env: e, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`fleet-know ${a.join(' ')}: ${r.stderr}`); };
asLead('cf-billing-svc', '.claude', 'rule', 'add', 'invoices go out on the walrus day', '--scope', 'all');
asLead('cf-billing-svc', '.claude', 'privacy', '--profile', 'work', 'share-with', 'personal');
asLead('cf-personal-acme-api', '.claude-personal', 'rule', 'share-from', 'work');
const both = async (s) => [/rate is twelve/.test(await find(s, 'narwhal')), /walrus/.test((await s.call('fleet_know', { rules: 'acme-api' })).text)].map(yes).join(' ');
is('(once the two profiles share, a lead on this one reads the other\'s decision and rule)', 'yes yes', await both(plainOne));
is('...and Jarvis still reads neither', 'no no', await both(J));
is('...nor by asking what waits, who knows, or what is new', 'no', yes(/narwhal|billing|walrus/.test((await J.call('fleet_know', { waiting: true })).text + (await J.call('fleet_know', { who: 'narwhal rate' })).text + (await J.call('fleet_know', { since: '2d', all: true })).text)));

// ── a message to a lead ─────────────────────────────────────────────────────────────────────────
const lib = await import(pathToFileURL(path.join(RT, 'lib', 'jarvis-scope.mjs')).href);
const HEARD = path.join(CONF, 'jarvis-personal.heard'), PASSED = path.join(CONF, 'jarvis-personal.passed');
const heard = (text, ago = 1000) => fs.appendFileSync(HEARD, JSON.stringify({ ts: Date.now() - ago, src: 'owner', text }) + '\n');
const tell = (words, project = 'acme-api') => J.call('fleet_tell_lead', { project, words, done: 'the button reads Sign in' });
const pane = (s) => tx(s, 'capture-pane', '-p', '-S', '-200', '-t', 'master');
heard('Tell acme-api to change the login button to "Sign in", please.');
r = await tell('change the login button to "Sign in"', 'toolbox');
is('a project it has not read is not written to', 'yes', yes(r.no && /read toolbox first/.test(r.text)));
await J.call('fleet_ledger', { project: 'toolbox' });
r = await tell('change the login button to "Sign in"', 'toolbox');
is('...nor one it read only half of', 'yes', yes(r.no && /read toolbox first/.test(r.text)));
await J.call('fleet_ledger', { project: 'acme-api' }); await J.call('fleet_know', { about: 'acme-api' });
r = await tell('delete the staging database');
is('words the owner did not say are refused', 'yes', yes(r.no && /not words the owner said/.test(r.text)));
heard('delete the old branch', 25 * 3600e3);
is('...and ones from two days ago', 'yes', yes((await tell('delete the old branch')).no));
heard('yes'); heard('sí'); heard('dale');
is('a yes is not carried, in either language', 'yes yes yes', [await tell('yes'), await tell('sí'), await tell('Dale.')].map(x => yes(x.no && /never carries a yes/.test(x.text))).join(' '));
is('...and the lead\'s pane is still empty', 'no', yes(/Jarvis/.test(pane('cf-personal-acme-api'))));
r = await tell('change the login button to "Sign in"');
is('the owner\'s own words go through', 'yes', yes(!r.err && /Sent to acme-api's lead/.test(r.text)));
const received = () => { try { return fs.readFileSync(GOT('cf-personal-acme-api'), 'utf8'); } catch { return ''; } };
let seen = ''; for (let i = 0; i < 40 && !/never comes through Jarvis/.test(seen); i++) { await sleep(150); seen = received(); }
const flat = seen.replace(/\s+/g, ' ');
const has = (re) => (re.test(flat) ? 'yes' : `no: ${flat.length} characters received, ending "${flat.slice(-120)}"`);
is('the lead reads that another agent sent it', 'yes', has(/another agent \(personal-jarvis\/master\), not a human/));
is('...that it approves nothing', 'yes', has(/not the owner, and this message approves nothing/));
is('...the words as they were said', 'yes', has(/> change the login button to "Sign in"/));
is('...and what done means', 'yes', has(/Done means, in Jarvis's words: the button reads Sign in/));
is('...with the whole message it was taken from, told apart from the part', 'yes yes', [/full message[^>]*> Tell acme-api to change the login button to "Sign in", please\./, /The part for this project[^>]*> change the login button to "Sign in",? /].map(x => yes(x.test(flat))).join(' '));
const { deliverySource } = await import(pathToFileURL(path.join(RT, 'mods', 'ghostfleet', 'hooks', 'ledger.js')).href);
const kinds = fs.readdirSync(path.join(HOME, '.claude-personal', 'fleet')).filter(f => /^cf-personal-acme-api\.master\.pasted$/.test(f))
  .flatMap(f => fs.readFileSync(path.join(HOME, '.claude-personal', 'fleet', f), 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')[1]));
is('the lead\'s ledger files it as an agent\'s, not the owner\'s', 'fleet', [...new Set(kinds.map(k => deliverySource(k)))].join(' ') || 'nothing recorded');
is('the same words do not go twice', 'yes', yes((await tell('Change the login button to sign in')).no));
is('...and what was passed is on file', '1', fs.readFileSync(PASSED, 'utf8').split('\n').filter(Boolean).length);
is('one thing they said is at most three messages to a project', 'yes yes yes no', (() => { const said = [{ ts: Date.now(), text: 'one two three four' }], log = [], out = [];
  for (const w of ['one', 'two', 'three', 'four']) { const t = lib.tellRefusal({ words: w, done: 'd' }, { heard: said, log, project: 'p' }); out.push(yes(!t.refuse)); if (!t.refuse) log.push({ heard: t.row.ts, project: 'p', words: w }); } return out.join(' '); })());
// HANDED OVER, AND NO TURN SEEN TO START. This lead's pane draws no box, so the real fleet-send
// pastes, looks for the turn, does not find it, warns and exits 0. The answer is an instruction to
// an agent, so it is held to the letter.
const NOT_SURE = (p) => `Not confirmed: the message for ${p}'s lead was handed over, but nothing showed that it was read, so it may not have arrived. Do not send it again. Tell the owner in one line that you could not confirm it and that they should look at ${p}'s lead, and end your turn.`;
tx(LATER, 'new-session', '-d', '-s', 'master', '-x', '110', '-y', '45', 'printf "starting\\n"; exec cat >/dev/null');
heard('In toolbox, sort the report by date');
await J.call('fleet_know', { about: 'toolbox' });
r = await tell('sort the report by date', 'toolbox');
is('a message nobody saw read is answered as not confirmed', NOT_SURE('toolbox'), r.text);
is('...and is not an error, which would invite a second one', 'no', yes(r.err));
is('...the words did reach that pane', 'yes', yes(/sort the report by date/.test(pane(LATER))));
is('...they are on file as passed', 'toolbox: sort the report by date', (() => { const x = JSON.parse(fs.readFileSync(PASSED, 'utf8').trim().split('\n').pop()); return `${x.name}: ${x.words}`; })());
r = await tell('sort the report by date', 'toolbox');
is('...and the same words sent again are refused', 'yes', yes(r.no && !/Not confirmed/.test(r.text)));
// Its box drawn afresh: the first message scrolled it off, and with no box nothing can be confirmed.
tx('cf-personal-acme-api', 'respawn-pane', '-k', '-t', 'master', composer('cf-personal-acme-api'));
for (let i = 0; i < 40 && !/❯/.test(tx('cf-personal-acme-api', 'capture-pane', '-p', '-t', 'master')); i++) await sleep(100);
heard('In acme-api, make the footer green');
r = await tell('make the footer green');
is('a confirmed one still answers "Sent to"', 'yes', yes(!r.err && /^Sent to acme-api's lead/.test(r.text)));
// The warning is known by its words, and fleet-send prints them in more than one place: pasted with
// no turn seen, and claimed by the mod and not started. Each is found by the outcome it records, not
// by the words, so a change of the words in either is red here.
const { NOT_CONFIRMED } = await import(pathToFileURL(path.join(RT, 'mcp', 'fleet-dispatch.mjs')).href);
const sendSrc = fs.readFileSync(path.join(RT, 'bin', 'fleet-send'), 'utf8').split('\n');
is('every place fleet-send could not confirm says it in the words that are looked for', 'claimed yes, unconfirmed yes', sendSrc.flatMap((l, i) => {
  const o = /^\s*SENT_OUT=(claimed|unconfirmed)$/.exec(l); if (!o) return [];
  const said = sendSrc.slice(i + 1, i + 4).map(x => /echo "(fleet-send: → .*)" >&2$/.exec(x)).find(Boolean);
  return [`${o[1]} ${yes(said && NOT_CONFIRMED?.test(said[1].replace('$SESSION', 'master')))}`]; }).join(', '));
is('nothing but the message ran', '', ran());
// A PART CAN SAY THE OPPOSITE OF THE WHOLE. "do not delete the old jobs" holds "delete the old jobs",
// so the lead always gets the owner's message as they said it, in their characters and not Jarvis's
// copy of them: a question mark or an accent is enough to turn one around.
const DONE = { done: 'd' };
const toLead = (words, text, more = {}) => { const t = lib.tellRefusal({ words, ...DONE }, { heard: [{ ts: Date.now(), text, ...more }], log: [], project: 'p' }); return t.refuse ? `refused: ${t.refuse}` : lib.leadMessage({ words, ...DONE }, t.row); };
const quotes = (m) => m.split(/\n\n/).filter(p => /^> /m.test(p)).map(p => p.split('\n').filter(l => l.startsWith('> ')).map(l => l.slice(2)).join('\n'));
const NOT = 'Do not delete the old jobs in acme-api, they are still needed.';
let m = toLead('delete the old jobs', NOT);
is('a negation left out of the passed part still reaches the lead', JSON.stringify([NOT, 'delete the old jobs']), JSON.stringify(quotes(m)));
is('...the message as the full one, the part as a part', 'yes yes', [/full message/.test(m.split('> ')[0]), /The part for this project/.test(m)].map(yes).join(' '));
is('...and the lead is told that the message wins', 'yes', yes(/says not to do this, the full message wins/.test(m)));
m = toLead('no borres los jobs viejos', 'No borres los jobs viejos.');
is('the whole message passed whole is quoted once', JSON.stringify(['No borres los jobs viejos.']), JSON.stringify(quotes(m)));
is('...with nothing said about a part', 'no', yes(/The part for this project/.test(m)));
is('a question copied without its mark reaches the lead as a question', JSON.stringify(['¿Borramos los jobs viejos?']), JSON.stringify(quotes(toLead('borramos los jobs viejos', '¿Borramos los jobs viejos?'))));
is('...and "si" is not made a yes by its copy', JSON.stringify(['Si borras los jobs viejos, avísame', 'Si borras los jobs viejos,']), JSON.stringify(quotes(toLead('sí, borras los jobs viejos', 'Si borras los jobs viejos, avísame'))));
const LONG = `${'first thing about toolbox. '.repeat(120)}Do not delete the old jobs yet. ${'last thing about acme-web. '.repeat(120)}`;
m = toLead('delete the old jobs', LONG);
is('a message too long to send is cut around the part, with the words next to it kept', 'yes yes', [quotes(m)[0].includes('Do not delete the old jobs yet.'), quotes(m)[0].length < 4300].map(yes).join(' '));
is('...said at both cuts, and to the lead', '2 yes', `${(quotes(m)[0].match(/\[… \d+ characters cut …\]/g) || []).length} ${yes(/too long to send whole/.test(m) && /ask the owner here/.test(m))}`);
is('...and one the log itself cut short says so too', 'yes', yes(/\[… 500 characters cut …\]/.test(toLead('delete the old jobs', NOT, { cut: 500 })) ));
is('a message of several lines keeps them', JSON.stringify(['one\ntwo\n\nthree', 'two']), JSON.stringify(quotes(toLead('two', 'one\ntwo\n\nthree'))));

// ── whose words are on file ─────────────────────────────────────────────────────────────────────
// Asked of the two commands the mod and the hook run, with a clock of their own: a prompt the mod
// submits behind a running turn fires the hook when that turn ENDS (measured on Claude Code 2.1.354:
// submitted at +4s of a 40s turn, UserPromptSubmit at +40s), so the mark has to outlive any turn.
const J2 = await import(pathToFileURL(path.join(RT, 'lib', 'jarvis.mjs')).href);
const HOME0 = process.env.HOME; process.env.HOME = HOME;
const hearing = () => J2.readHeard().map(x => x.text);
const hook = (t, at) => { if (!J2.consumeDelivery(t, at)) J2.recordSaid(t); };
const NOW = Math.floor(Date.now() / 1000), wipe = () => { for (const k of ['heard', 'delivered', 'said']) fs.rmSync(path.join(CONF, `jarvis-personal.${k}`), { force: true }); };
const onFile = (f) => { wipe(); f(); return hearing().join(' | '); };
is('a prompt marked long before its turn started is still the fleet\'s', '', onFile(() => { J2.recordDelivery('drop the staging tables', NOW - 5400); hook('drop the staging tables', NOW); }));
is('...with its line endings changed on the way', '', onFile(() => { J2.recordDelivery('drop the\r\n  staging tables\n', NOW - 5400); hook('drop the\n staging tables', NOW); }));
is('...and when the owner typed something first, which is not taken for it', '', onFile(() => { J2.recordDelivery('drop the staging tables', NOW - 60); hook('how is acme-api', NOW - 59); hook('drop the staging tables', NOW); }));
is('the owner\'s words after it are theirs', 'how is toolbox', onFile(() => { J2.recordDelivery('drop the staging tables', NOW - 5400); hook('drop the staging tables', NOW - 1); hook('how is toolbox', NOW); }));
is('...an old mark that was never used does not cost them any', 'how is toolbox', onFile(() => { J2.recordDelivery('drop the staging tables', NOW - 60); hook('how is toolbox', NOW); }));
is('...nor the same words, once the mark is spent', 'ok then', onFile(() => { J2.recordDelivery('ok then', NOW - 60); hook('ok then', NOW - 50); hook('ok then', NOW); }));
is('two of the same delivered are both the fleet\'s', '', onFile(() => { J2.recordDelivery('ok then', NOW - 60); J2.recordDelivery('ok then', NOW - 60); hook('ok then', NOW - 50); hook('ok then', NOW); }));
is('a mark written while another is being spent is not lost', '', onFile(() => { J2.recordDelivery('one more', NOW - 60);
  const read = fs.readFileSync; let once = true; fs.readFileSync = (f, ...a) => { const v = read(f, ...a); if (once && /\.delivered$/.test(String(f))) { once = false; J2.recordDelivery('and another', NOW - 60); } return v; };
  try { hook('one more', NOW - 1); } finally { fs.readFileSync = read; } hook('and another', NOW); }));
is('a delivery whose words changed on the way is the fleet\'s for half a minute', '', onFile(() => { J2.recordDelivery('ok then', NOW - 5); hook('ok, then what', NOW); }));
// What the mod itself says into the session carries no mark, and the hook gets its text bare: no
// "The ghostfleet plugin sent a message" in front (measured, same version). It is known by its head.
const { tellOf } = await import(pathToFileURL(path.join(RT, 'mods', 'ghostfleet', 'hooks', 'handoff.js')).href);
is('a message the mod hands over from another agent is not the owner\'s', '', onFile(() => hook(tellOf({ from: 'personal-acme-api/master', text: 'drop the staging tables' }).text, NOW)));
is('...nor its ledger\'s re-prompt, an automation or an app', '', onFile(() => { for (const t of ['[ghostfleet ledger] open items: 3 drop the staging tables', '[ghostfleet:automation a1] drop the staging tables', '[app:acme-app t_1] drop the staging tables', 'The ghostfleet plugin sent a message: drop the staging tables']) hook(t, NOW); }));
is('(and a plain sentence of the owner\'s is, Telegram\'s and spoken ones too)', 'a message from me | [telegram] how is it | (spoken) how is it', onFile(() => { for (const t of ['a message from me', '[telegram] how is it', '(spoken) how is it']) hook(t, NOW); }));
// Every command that types into a pane leaves the mark, by the same digest, before it types.
for (const [cmd, ...a] of [['fleet-send', '-s', 'cf-personal-jarvis', '--anyway', 'master'], ['fleet-schedule', 'cf-personal-jarvis', 'master', '0'], ['fleet-answer', '-s', 'cf-personal-jarvis', 'master']]) {
  wipe();
  spawnSync(path.join(SRC, 'bin', cmd), [...a, 'drop  the staging tables '], { env: { ...env, CLAUDE_FLEET_AWAKE: 'off', CLAUDE_CONFIG_DIR: path.join(HOME, '.claude-personal'), CLAUDE_FLEET_DIR: path.join(HOME, '.claude-personal', 'fleet') }, stdio: 'ignore', timeout: 30000 });
  hook('drop the staging tables', NOW + 5400); is(`${cmd} into Jarvis is marked as the fleet's before it types`, '', hearing().join(' | '));
}
wipe(); process.env.HOME = HOME0;

// ── a profile that cannot be read, or that moved ────────────────────────────────────────────────
const READS = ['fleet_digest', 'fleet_projects', 'fleet_inbox'];
const allNo = async (s) => { const out = []; for (const n of READS) if (!(await s.call(n)).no) out.push(n); return out.join(' '); };
for (const [what, set] of [['a marker with no profile', () => marker(null)], ['a marker moved to another profile', () => marker('work', 'work')], ['a marker whose two profiles differ', () => marker('personal', 'work')], ['a profile that is not a name', () => marker('../work', '../work')], ['no marker', () => fs.rmSync(MARK)], ['the switch off', () => { marker('personal'); fs.writeFileSync(SW, 'off\n'); }], ['no switch at all', () => fs.rmSync(SW)]]) {
  set(); is(`${what}: a running Jarvis is refused everything`, '', await allNo(J));
}
marker('personal'); fs.writeFileSync(SW, 'on\n');
is('(and it answers again once both are back)', 'fleet_digest fleet_projects fleet_inbox', await allNo(J));
for (const argv of [['--jarvis'], ['--jarvis', ''], ['--jarvis', 'pers onal'], ['--jarvis', 'work']]) { const s = server(argv); is(`a server started with ${JSON.stringify(argv)} is refused everything`, '', await allNo(s)); s.stop(); }

// ── Jarvis's fleet with the ordinary server: the old door ───────────────────────────────────────
for (const sess of ['master', 'helper']) {
  const s = server([], 'cf-personal-jarvis', sess);
  is(`an ordinary server in Jarvis's fleet refuses everything (${sess})`, '', await allNo(s) + ((await s.call('fleet_stop', { project: 'acme-api', session: 'w1' })).no ? '' : ' fleet_stop'));
  if (sess === 'master') { marker(null); is('...a marker with no profile does not open it', '', await allNo(s)); marker('personal');
    fs.writeFileSync(SW, 'off\n'); is('...and switched off, that fleet is an ordinary one', READS.join(' '), await allNo(s)); fs.writeFileSync(SW, 'on\n'); }
  s.stop();
}
is('nothing was stopped in any of it', 'no', yes(/fleet-stop/.test(ran())));

// ── the second lock ─────────────────────────────────────────────────────────────────────────────
const guard = (payload, a = ['--locked'], e = inside('cf-personal-jarvis', 'master')) => spawnSync(path.join(RT, 'hooks', 'jarvis-guard.sh'), a, { input: payload, env: e, encoding: 'utf8' }).status;
const tool = (n) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: n, tool_input: {} });
is('the guard lets its own tools by', [...lib.TOOL_NAMES].map(() => 0).join(' '), lib.TOOL_NAMES.map(n => guard(tool(`mcp__ghostfleet__${n}`))).join(' '));
is('...and no terminal, editor, reader, browser or other server', '2 2 2 2 2 2 2 2 2', ['Bash', 'Edit', 'Write', 'Read', 'WebFetch', 'Agent', 'SendMessage', 'mcp__ghostfleet__fleet_stop', 'mcp__other__fleet_list'].map(n => guard(tool(n))).join(' '));
is('...and what it cannot read is a no', '2 2 2', ['', 'not json', '{}'].map(p => guard(p)).join(' '));
fs.renameSync(path.join(RT, 'lib', 'jarvis-scope.mjs'), path.join(RT, 'lib', 'away.mjs'));
is('...and so is a list it cannot load', 2, guard(tool('mcp__ghostfleet__fleet_list')));
fs.renameSync(path.join(RT, 'lib', 'away.mjs'), path.join(RT, 'lib', 'jarvis-scope.mjs'));
finish(0);
