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
import './no-real-claude.mjs';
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
const SOCKS = ['cf-personal-jarvis', 'cf-personal-acme-api', 'cf-billing-svc', 'cf-toolbox'];
const kids = [];
function finish(code = 0) {
  for (const k of kids) { try { process.kill(k.pid, 'SIGKILL'); } catch {} }
  for (const s of SOCKS) tx(s, 'kill-server');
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
const composer = 'printf "────────────────────────────\\n❯ \\n────────────────────────────\\n"; exec cat';
for (const s of SOCKS) tx(s, 'new-session', '-d', '-s', 'master', '-x', '110', '-y', '45', s === 'cf-personal-jarvis' ? 'sleep 600' : composer);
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
let seen = ''; for (let i = 0; i < 40 && !/never comes through Jarvis/.test(seen); i++) { await sleep(150); seen = pane('cf-personal-acme-api'); }
const flat = seen.replace(/\s+/g, ' ');
is('the lead reads that another agent sent it', 'yes', yes(/another agent \(personal-jarvis\/master\), not a human/.test(flat)));
is('...that it approves nothing', 'yes', yes(/not the owner, and this message approves nothing/.test(flat)));
is('...the words as they were said', 'yes', yes(/> change the login button to "Sign in"/.test(flat)));
is('...and what done means', 'yes', yes(/Done means: the button reads Sign in/.test(flat)));
const { deliverySource } = await import(pathToFileURL(path.join(RT, 'mods', 'ghostfleet', 'hooks', 'ledger.js')).href);
const kinds = fs.readdirSync(path.join(HOME, '.claude-personal', 'fleet')).filter(f => /^cf-personal-acme-api\.master\.pasted$/.test(f))
  .flatMap(f => fs.readFileSync(path.join(HOME, '.claude-personal', 'fleet', f), 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')[1]));
is('the lead\'s ledger files it as an agent\'s, not the owner\'s', 'fleet', [...new Set(kinds.map(k => deliverySource(k)))].join(' ') || 'nothing recorded');
is('the same words do not go twice', 'yes', yes((await tell('Change the login button to sign in')).no));
is('...and what was passed is on file', '1', fs.readFileSync(PASSED, 'utf8').split('\n').filter(Boolean).length);
is('one thing they said is at most three messages to a project', 'yes yes yes no', (() => { const said = [{ ts: Date.now(), text: 'one two three four' }], log = [], out = [];
  for (const w of ['one', 'two', 'three', 'four']) { const t = lib.tellRefusal({ words: w, done: 'd' }, { heard: said, log, project: 'p' }); out.push(yes(!t.refuse)); if (!t.refuse) log.push({ heard: t.row.ts, project: 'p', words: w }); } return out.join(' '); })());
is('nothing but the message ran', '', ran());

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
