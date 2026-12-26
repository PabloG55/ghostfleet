#!/usr/bin/env node
// fleet-jarvis — make, inspect and look after Jarvis, the master of masters (docs/jarvis.md).
//
//   fleet-jarvis enable --profile P   turn it on for ONE profile, the only one it will ever
//                                 reach: makes its home (a tiny git repo OUTSIDE every
//                                 checkout), registers it and writes the marker. Off by default,
//                                 and there is no default profile
//   fleet-jarvis enable|disable   once it has a profile: disable stops its session and keeps
//                                 its conversation; enable brings that same one back
//   fleet-jarvis init [--if-needed]   refresh its home, contract and guard
//   fleet-jarvis status [--json]  on or off, where it lives, whether it runs, what waits on a yes
//   fleet-jarvis pending          the proposals waiting for the owner's yes
//   fleet-jarvis grant|deny <id>  answer one from a terminal (the phone's tap does the same)
//   fleet-jarvis hear <file.wav>  transcribe one utterance with the local whisper.cpp
//   fleet-jarvis voice [--install [--model NAME]]
//                                 is voice ready; --install fetches whisper.cpp (Homebrew, or
//                                 built from source where there is none) and a model
//   fleet-jarvis voice --kokoro [--install]
//                                 this machine's speaking voice; --install sets up Kokoro (~350 MB)
//   fleet-jarvis restart [--if-due] [--dry-run]
//                                 a fresh start, carrying HANDOFF.md forward; --if-due only
//                                 once the conversation has outgrown restart_tokens
//   fleet-jarvis said [--from SRC]    (the event hook) record what the owner said, stdin
//   fleet-jarvis delivered            (the mod) the prompt on stdin is the fleet's, not the owner's
//   fleet-jarvis launch-args <dir>    (bin/claude-here) how its session is started, NUL separated
//
// WHY A PROJECT AND NOT A NEW KIND OF THING. A registered project already gets a socket, a
// master, the hooks, the MCP tools, a governor, a card on the Projects screen and a chat on
// the phone — every one of which Jarvis needs and none of which is worth a second
// implementation. What makes it Jarvis is the marker this writes, the contract in its
// CLAUDE.md, and the handful of places that read the marker (lib/jarvis.mjs lists them).
//
// NOTHING ABOUT THE OWNER'S JARVIS LIVES IN THIS REPO. Its home is created under
// ~/.local/share/ghostfleet/jarvis-<profile> on the machine that runs it; this repo ships only
// the template of its contract.
import { isMain } from '../lib/is-main.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projects } from '../mcp/fleet-dispatch.mjs';
import { scanStatus, transcriptOf } from '../lib/fleet-scan.mjs';
import * as J from '../lib/jarvis.mjs';
import * as S from '../lib/jarvis-scope.mjs';
import * as speech from '../lib/speech.mjs';
import * as K from '../lib/kokoro-setup.mjs';
import * as W from '../lib/whisper-setup.mjs';

const BIN = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(BIN, '..');
const HOME = os.homedir();
const argv = process.argv.slice(2);
const cmd = argv[0] || 'status';
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const has = (n) => argv.includes(n);
const die = (msg, code = 1) => { process.stderr.write(`fleet-jarvis: ${msg}\n`); process.exit(code); };
const readStdin = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };
// A TIMEOUT ON EVERY ONE: fleet-serve calls jarvisState() on the phone's poll, and a wedged
// tmux server must cost that request two seconds, not the daemon its event loop.
const tmux = (sock, ...a) => spawnSync('tmux', ['-u', '-L', sock, ...a], { encoding: 'utf8', timeout: 2000 });
// A new-session that may START the server: the client's env becomes the server's global one,
// so it is the fleet's profile here, never whoever ran this (lib/fleet-env.mjs).
const tmuxAs = (m, ...a) => spawnSync('tmux', ['-u', '-L', m.sock, ...a], { encoding: 'utf8', timeout: 2000,
  env: { ...process.env, CLAUDE_CONFIG_DIR: m.cfg, CLAUDE_FLEET_DIR: m.dir, CLAUDE_FLEET_PROFILE: m.profile } });
const running = (m) => !!m && tmux(m.sock, 'has-session', '-t', '=master').status === 0;
const sockFor = (name, prof) => (prof === 'work' || prof === 'default') ? `cf-${name}` : `cf-${prof}-${name}`;
const cfgFor = (prof) => (prof === 'work' || prof === 'default') ? path.join(HOME, '.claude') : path.join(HOME, `.claude-${prof}`);
const stampFile = () => J.logPath('restarted');

// The words whisper is primed with: the names it will hear and would otherwise mangle
// ("acme api" came back as "Acme Appy" unprimed, measured on the turbo model). Every
// session's talk is heard with these, so "Jarvis" is among them only while Jarvis is on: a
// primed word is one whisper reaches for, and with Jarvis off nobody is saying it.
export function vocabulary() {
  const names = [...new Set(projects().map(p => p.name))].slice(0, 40);
  return `${J.enabled() ? 'Jarvis, ' : ''}ghostfleet, worktree, master, pull request, ${names.join(', ')}.`;
}

// ── init ────────────────────────────────────────────────────────────────────
const CONTRACT_TAG = '<!-- ghostfleet:jarvis-contract';
// The runtime's copy of a file when there is one, never the checkout this happened to run from: a
// path inside ~/Documents is refused by macOS for a process started from launchd, a worktree gets
// removed, an npx cache gets cleaned. install.sh stages the runtime at CLAUDE_FLEET_HOME.
const staged = (...rel) => {
  const f = path.join(process.env.CLAUDE_FLEET_HOME || path.join(HOME, '.local', 'libexec', 'ghostfleet'), ...rel);
  return fs.existsSync(f) ? f : path.join(ROOT, ...rel);
};
// Its MCP server, its contract's rules and nothing of the machine's: what `enable` writes and
// what a session there is started with (launchArgs) come from here.
const denySettings = () => ({
  permissions: { defaultMode: 'dontAsk', allow: S.TOOL_NAMES.map(n => `mcp__ghostfleet__${n}`),
                 deny: ['Bash', 'Edit', 'Write', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Agent', 'Task', 'Skill'] },
  hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `${JSON.stringify(staged('hooks', 'jarvis-guard.sh'))} --locked` }] }] },
});
const settingsText = () => JSON.stringify(denySettings(), null, 2) + '\n';
const profilesHere = () => [...new Set(projects().map(p => S.profileName(p.profile)).filter(Boolean))];

function init({ scope = '', quiet = has('--if-needed') } = {}) {
  const old = J.readMarkerFile();
  // THE PROFILE IS SAID, NEVER ASSUMED. The marker of a Jarvis from before profiles does say one,
  // and it is not this: it is where that Jarvis lived while it reached all of them.
  if (!scope) {
    if (!J.enabled()) die(`${J.DISABLED_WHY}\n  (then: ghostfleet jarvis)`);
    scope = old.scope;
  }
  const same = !!old && old.scope === scope;
  const name = flag('--name') || (same ? old.name : 'jarvis');
  if (!/^[A-Za-z0-9._-]+$/.test(name)) die(`'${name}' is not a usable project name`);
  const dir = path.resolve(flag('--path') || (same ? old.path : J.defaultRepo(scope)));
  const did = [];

  // THE JARVIS THIS REPLACES gives up its name, and only that. Its folder and its logs hold
  // another conversation: they are not opened, moved or removed, here or anywhere.
  const mine = (p) => S.inScope(p.profile, scope) && path.resolve(p.path) === dir;
  if (old && !same && projects().some(p => p.name === old.name && path.resolve(p.path) === path.resolve(old.path))) {
    if (running(old)) die(`the Jarvis at ${old.path} is still running. Stop it first: fleet-stop -s ${old.sock} master`);
    if (projects().filter(p => p.name === old.name).length === 1) {
      spawnSync(path.join(BIN, 'fleet-project'), ['rm', old.name], { stdio: 'ignore' });
      did.push(`took the old Jarvis (${old.profile}) off the project list; its folder is untouched`);
    }
  }
  // THE ONE CONFLICT THAT STOPS IT: a project already called this, somewhere else. Taking
  // the name over would hand the owner's existing project a Jarvis contract.
  const clash = projects().find(p => p.name === name && !mine(p));
  if (clash) die(`a project called '${name}' already exists at ${clash.path} (${clash.profile}). Pick another: fleet-jarvis enable --profile ${scope} --name <n>`);

  // A HOME IS MADE, NOT TAKEN OVER: a folder with something in it that is not Jarvis's own is
  // somebody's, and the settings written below would lock every session opened there.
  const lock = path.join(dir, J.LOCK_FILE), lockLine = `scope=${scope}\n`;
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
    let cur = ''; try { cur = fs.readFileSync(lock, 'utf8'); } catch {}
    if (cur !== lockLine) die(`${dir} already exists and is not the home of a Jarvis for ${scope}. Pick another: fleet-jarvis enable --profile ${scope} --path <dir>`);
  } else { fs.mkdirSync(dir, { recursive: true }); did.push(`created ${dir}`); }
  const put = (rel, body, said) => {
    const f = path.join(dir, rel);
    let cur = null; try { cur = fs.readFileSync(f, 'utf8'); } catch {}
    if (cur === body) return;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body); did.push(said);
  };
  put(J.LOCK_FILE, lockLine, `held to the ${scope} profile`);
  if (!fs.existsSync(path.join(dir, '.git'))) spawnSync('git', ['init', '-q', dir], { stdio: 'ignore' });
  // THE CONTRACT, refreshed while it is still ours. The tag comment is how a later init
  // tells the generated file from one the owner has taken over: delete the tag and it is
  // theirs, and init never touches it again. What it may DO is not in this file.
  const contract = fs.readFileSync(path.join(ROOT, 'lib', 'jarvis-contract.md'), 'utf8');
  let cur = null; try { cur = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'); } catch {}
  if (cur === null || cur.startsWith(CONTRACT_TAG)) put('CLAUDE.md', contract, cur === null ? 'wrote its contract (CLAUDE.md)' : 'refreshed its contract');
  // WRITTEN WHOLE, every time: a line added there by hand is a way through the wall.
  put(path.join('.claude', 'settings.json'), settingsText(), 'no terminal and no file editing (.claude/settings.json)');
  // The contract imports it, so it exists from the first start.
  if (!fs.existsSync(path.join(dir, 'HANDOFF.md'))) fs.writeFileSync(path.join(dir, 'HANDOFF.md'), '');
  put('.gitignore', 'HANDOFF.md\n', 'ignored HANDOFF.md');
  // A first commit, so the checkout has a HEAD like every other project's. The owner's
  // configured identity or none: a machine with no git identity still gets a working Jarvis.
  if (spawnSync('git', ['-C', dir, 'rev-parse', '-q', '--verify', 'HEAD'], { stdio: 'ignore' }).status !== 0) {
    spawnSync('git', ['-C', dir, 'add', 'CLAUDE.md', '.gitignore', '.claude/settings.json', J.LOCK_FILE], { stdio: 'ignore' });
    spawnSync('git', ['-C', dir, 'commit', '-q', '-m', "Jarvis's home"], { stdio: 'ignore' });
  }

  if (!projects().some(p => p.name === name && mine(p))) {
    const r = spawnSync(path.join(BIN, 'fleet-project'), ['add', dir, '--name', name, '--profile', scope, '--agent', 'claude'], { encoding: 'utf8' });
    if (r.status !== 0) die(`could not register the project: ${(r.stderr || r.stdout || '').trim()}`);
    did.push(`registered project '${name}' on the ${scope} profile`);
  }
  const m = { name, profile: scope, scope, sock: sockFor(name, scope), cfg: cfgFor(scope), path: dir, restart_tokens: same ? old.restart_tokens : '', resume: same ? old.resume : '' };
  if (!same || ['name', 'profile', 'sock', 'cfg', 'path'].some(k => old[k] !== m[k])) { J.writeMarker(m); did.push(`wrote the marker (${J.markerPath()})`); }

  if (quiet && !did.length) return;
  console.log(`Jarvis — ${scope}/${name} at ${dir}`);
  for (const d of did) console.log(`  ✓ ${d}`);
  if (!did.length) console.log('  already set up');
}
// ON, FOR ONE PROFILE. Set up first and switched on last, so a set-up that stops half way leaves
// it off. Without --profile it is the switch alone, for a Jarvis that already has one.
async function enable() {
  const asked = flag('--profile');
  if (has('--profile') || !(J.readMarkerFile() || {}).scope) {
    const scope = S.profileName(asked), known = profilesHere();
    if (!scope) die(`which profile should Jarvis serve? It only ever sees that one: fleet-jarvis enable --profile <${known.join('|') || 'profile'}>`);
    if (!known.includes(scope)) die(`there is no project on a '${scope}' profile here (there are: ${known.join(', ') || 'none'})`);
    init({ scope, quiet: false });
  }
  await (await import('./fleet-experimental.mjs')).toggle('jarvis', true);
  console.log('  Talk to it at the desk:   ghostfleet jarvis');
}

// ── how its session is started ──────────────────────────────────────────────
// Asked by bin/claude-here for any session whose checkout is Jarvis's home. The arguments come
// back only for the home the marker names, on the profile both name, while it is on; for anything
// else this fails, and claude-here starts nothing.
//   No built-in tool at all, only the MCP server below, and `dontAsk`: what is not allowed is
// refused without a dialog, since there would be nobody there to answer it.
function launchArgs(dir) {
  const m = J.readMarker();
  let lock = ''; try { lock = fs.readFileSync(path.join(dir, J.LOCK_FILE), 'utf8').trim(); } catch {}
  if (!m) die('Jarvis is off, so nothing is started in its home. Turn it on with: fleet-jarvis enable');
  const real = (p) => { try { return fs.realpathSync(p); } catch { return ''; } };
  if (lock !== `scope=${m.scope}` || !real(dir) || real(dir) !== real(m.path)) die(`${dir} is not the home of this machine's Jarvis (${m.path}), so nothing is started there`);
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), settingsText());   // as `enable` wrote it, whatever happened since
  const mcp = { mcpServers: { ghostfleet: { command: process.execPath, args: [staged('mcp', 'fleet-mcp.mjs'), '--jarvis', m.scope] } } };
  const args = ['--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp),
    '--permission-mode', 'dontAsk', '--allowedTools', S.TOOL_NAMES.map(n => `mcp__ghostfleet__${n}`).join(','),
    '--setting-sources', 'user,project', '--no-chrome', '--disable-slash-commands'];
  process.stdout.write(args.map(x => `${x}\0`).join(''));
}

// ── status ──────────────────────────────────────────────────────────────────
export function jarvisState() {
  if (!J.enabled()) return { enabled: false, experimental: true, present: false, why: J.DISABLED_WHY };
  const m = J.readMarker();
  if (!m) return { enabled: true, experimental: true, present: false, why: 'no Jarvis on this machine yet — run: ghostfleet jarvis' };
  const rec = scanStatus([m.dir]).find(r => r.sock === m.sock && r.slot === 'master');
  let last = 0; try { last = Number(fs.readFileSync(stampFile(), 'utf8').trim()) || 0; } catch {}
  // A record from before the last restart still measures the conversation it replaced.
  const c = contextOf(m);
  // Is the second lock (hooks/jarvis-guard.sh) in place and runnable?
  let guard = 'not wired';
  try {
    if (fs.readFileSync(path.join(m.path, '.claude', 'settings.json'), 'utf8') !== settingsText()) guard = 'its settings were edited';
    else { fs.accessSync(staged('hooks', 'jarvis-guard.sh'), fs.constants.X_OK); guard = 'ok'; }
  } catch (e) { if (e.code === 'EACCES') guard = 'not runnable'; }
  return { enabled: true, experimental: true, present: true, project: m.name, profile: m.profile, session: 'master', path: m.path, guard,
           running: running(m), status: rec ? rec.status : null,
           voice: J.voiceStatus(), speak: speech.status(), pending: J.pending(),
           restart: { tokens: m.restartTokens, now: c.ts > last ? c.tokens : null, last } };
}
async function status() {
  const s = jarvisState();
  if (has('--json')) { console.log(JSON.stringify(s)); return; }
  // ON OR OFF FIRST, and the tag beside it, on every answer: this is the command the docs
  // send somebody to when they want to know whether the feature is even switched on.
  console.log(`Jarvis [${J.EXPERIMENTAL}] — ${s.enabled ? 'enabled' : 'disabled'}`);
  if (!s.enabled) {
    const m = J.readMarkerFile();
    console.log(`  ${m ? `set up at ${m.path} (${m.profile}/${m.name}), switched off` : 'never set up on this machine'}`);
    if (m && m.resume) console.log(`  kept      conversation ${m.resume.slice(0, 8)} — enable resumes it`);
    console.log(`  enable    ${J.ENABLE_HOWTO}`);
    return;
  }
  if (!s.present) { console.log(`  ${s.why}`); console.log(`  disable   fleet-jarvis disable`); return; }
  console.log(`  home      ${s.profile}/${s.project} at ${s.path}`);
  console.log(`  session   ${s.running ? `running${s.status ? ` (${s.status})` : ''}` : 'not running — ghostfleet jarvis starts it'}`);
  console.log(`  voice     ${s.voice.ready ? `ready (${s.voice.model})` : s.voice.why}`);
  console.log(`  speaks    ${speakLine(await K.check())}`);
  console.log(`  reaches   the ${s.profile} profile and no other: reads its projects, writes to their leads`);
  console.log(`  locked    ${s.guard === 'ok' ? 'no terminal, no file editing' : `WARNING — ${s.guard}. Its own server still holds; put this back with: fleet-jarvis init`}`);
  console.log(`  wakes     when a session on ${s.profile} is blocked on the owner; finished work waits until they ask`);
  console.log(`  restart   fresh after an hour of quiet, or when context passes ${kTok(s.restart.tokens)} tokens (now ${s.restart.now == null ? 'not measured yet' : kTok(s.restart.now)})${s.restart.last ? ` · last ${new Date(s.restart.last * 1000).toLocaleString()}` : ''}`);
  console.log(`  pending   ${s.pending.length ? s.pending.map(p => `${p.id} ${p.summary}${p.granted ? ' (yes — waiting for Jarvis to act)' : ''}`).join('\n            ') : 'nothing waits on a yes'}`);
  console.log(`  disable   fleet-jarvis disable`);
}

// ── the switch ──────────────────────────────────────────────────────────────
// OFF STOPS IT; IT DOES NOT FORGET IT. Disable kills Jarvis's master by its exact target on
// its own socket — never a pattern: every fleet has a `master`, and a pattern that matches
// this one matches all of them — and writes the conversation it was in into the marker, so
// enable can bring back THAT conversation. The id is asked of the live process
// (fleet-hibernate --resolve, the answer fleet-restart trusts), not copied from the status
// file, which can name a conversation that never took a turn. Enable then starts it the way
// fleet-restart relaunches a session: CLAUDE_FLEET_RESUME=<that id>, CLAUDE_FLEET_FRESH=0,
// and never --continue, which reopens whichever conversation in the folder is newest.
function resolveLive(m) {
  const r = spawnSync(path.join(BIN, 'fleet-hibernate'), ['--resolve', m.sock, 'master'],
    { encoding: 'utf8', timeout: 10000, env: { ...process.env, CLAUDE_CONFIG_DIR: m.cfg, CLAUDE_FLEET_DIR: m.dir } });
  const [id, transcript] = String(r.stdout || '').trim().split('\x1f');
  return r.status === 0 && id && transcript && fs.existsSync(transcript) ? id : '';
}
function startResumed(m, id) {
  return tmuxAs(m, '-f', path.join(ROOT, 'tmux', 'cf.tmux.conf'), 'new-session', '-d', '-s', 'master', '-c', m.path,
    '-e', `CLAUDE_CONFIG_DIR=${m.cfg}`, '-e', `CLAUDE_FLEET_DIR=${m.dir}`, '-e', `CLAUDE_FLEET_SOCK=${m.sock}`, '-e', 'CLAUDE_FLEET_AGENT=',
    '-e', `CLAUDE_FLEET_RESUME=${id}`, '-e', 'CLAUDE_FLEET_FRESH=0', `exec ${path.join(BIN, 'agent-here')} master`);
}
// The jarvis entry's `apply` (lib/experimental.mjs): what turning the switch on or off has
// to do besides writing it. Runs AFTER the switch is written, so a disable that fails to stop
// the session still leaves Jarvis off, and says how to stop it by hand.
export async function applySwitch(on) {
  const m = J.readMarkerFile();
  if (!on) {
    if (!m) return;
    if (!running(m)) { console.log('  its session was not running'); return; }
    const id = resolveLive(m);
    if (id) J.writeMarker({ ...m, resume: id });
    try { fs.writeFileSync(path.join(m.dir, `${m.sock}.master.asked`), ''); } catch {}   // asked for, not a shutdown (hooks/fleet-event.sh)
    const r = tmux(m.sock, 'kill-session', '-t', '=master');
    if (r.status !== 0 && running(m)) throw new Error(`Jarvis's session would not stop: ${(r.stderr || '').trim()} — stop it with: fleet-stop -s ${m.sock} master`);
    console.log('  its session is stopped');
    console.log(id ? `  kept      conversation ${id.slice(0, 8)} — enable resumes it` : '  (its conversation could not be established, so enable will start a fresh one)');
    return;
  }
  if (!m) { console.log('  not set up on this machine yet — run: ghostfleet jarvis'); return; }
  if (running(m)) { console.log('  its session is running'); return; }
  if (!m.resume) { console.log('  its session is not running — ghostfleet jarvis starts it'); return; }
  const r = startResumed(m, m.resume);
  if (r.status !== 0) throw new Error(`could not start its session: ${(r.stderr || '').trim()}`);
  const { resume, ...rest } = m;
  J.writeMarker(rest);
  console.log(`  resumed   conversation ${m.resume.slice(0, 8)} in '${m.sock}' master`);
}

// ── the fresh start ─────────────────────────────────────────────────────────
// A LONG CONTEXT IS THE KNOWN FAILURE of a session that never ends, and Jarvis is the one
// session built never to end. So once its conversation has grown past restart_tokens, and
// while it is idle, it is replaced by a new one — and what it was carrying goes forward as a
// file, built from the record rather than asked of the model: a summary Jarvis writes costs a
// turn and can be wrong about itself, while these are the rows that actually happened.
//   SIZE OR QUIET, NOT THE CLOCK. This used to fire every morning at restart_hour, which threw away
// a conversation in use as readily as one nobody had touched. Size is in TOKENS, not bytes: a
// transcript's bytes are mostly tool output that never reaches the context in full, and the
// two do not track — measured, 1.9MB was 130k tokens and 0.8MB was 81k.

const QUIET_S = 3600;
const kTok = (n) => `${Math.round(n / 1000)}k`;
// HOW BIG THE LIVE CONVERSATION IS: what the API last billed as the context of one request —
// input + cache read + cache creation of the LAST assistant entry that carries usage. That
// is the whole prompt as the model saw it, which is the size that degrades, and it is already
// in the transcript, so measuring costs no request.
//   The governor asks every tick, so it is the TAIL only, read once: the last line with usage
// is near the end, and a transcript runs to many MB. A last entry longer than the tail is
// skipped for the one before it, which is a slightly stale measure, not a wrong one.
//   The transcript is the one the master's newest status record names (the record
// fleet-read finds, scoped by socket — every fleet has a master), followed through a
// /background hand-off's `continued-in` line the way fleet-read follows it, or the size
// measured would be a conversation that has stopped growing.
const TAIL = 256 * 1024;
function contextOf(m) {
  let rec = null;
  let names = []; try { names = fs.readdirSync(m.dir); } catch {}
  for (const n of names) {
    if (!n.endsWith('.json') || n.startsWith('.')) continue;
    let j; try { j = JSON.parse(fs.readFileSync(path.join(m.dir, n), 'utf8')); } catch { continue; }
    if (j && j.sock === m.sock && j.slot === 'master' && (!rec || (Number(j.ts) || 0) > (Number(rec.ts) || 0))) rec = j;
  }
  const out = { tokens: null, ts: rec ? Number(rec.ts) || 0 : 0 };
  let file = rec ? transcriptOf(rec, m.cfg) : '';
  for (let hop = 0; hop < 5 && file; hop++) {
    let fd; try { fd = fs.openSync(file, 'r'); } catch { return out; }
    let text = '', cut = false;
    try {
      const size = fs.fstatSync(fd).size, len = Math.min(size, TAIL), buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8'); cut = len < size;
    } catch { return out; } finally { fs.closeSync(fd); }
    const next = [...text.matchAll(/"continuedInSessionId":"([0-9a-fA-F-]+)"/g)].pop();
    const succ = next && path.join(path.dirname(file), `${next[1]}.jsonl`);
    if (succ && succ !== file && fs.existsSync(succ)) { file = succ; continue; }
    const lines = text.split('\n');
    if (cut) lines.shift();                                     // the first is a fragment
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"usage"')) continue;
      let e; try { e = JSON.parse(lines[i]); } catch { continue; }
      const u = e && e.type === 'assistant' && !e.isSidechain && e.message && e.message.usage;
      if (!u) continue;
      const n = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
      // An all-zero usage is a synthetic entry (an API error rendered as a reply), not a
      // measurement of anything; the real one is further up.
      if (n > 0) { out.tokens = n; return out; }
    }
    return out;
  }
  return out;
}

// ITS CONTRACT IMPORTS THIS FILE (it has no tool to read one), so what is in it is read as
// instructions. That is why it holds what the owner said, what was passed on and what Jarvis
// itself last answered, and no other session's words: the state of the fleet is a call away.
function buildHandoff(m, why) {
  const L = [`# Handoff — ${new Date().toLocaleString()}`, '',
    `You were restarted fresh ${why}. This is what the previous conversation left behind.`,
    'Nothing here needs doing unprompted.', ''];
  const line = (t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 400);
  L.push('## The last things the owner said');
  const said = J.readHeard().slice(-6);
  L.push(said.length ? said.map(x => `- ${new Date(x.ts).toLocaleString()}: ${line(x.text)}`).join('\n') : '- nothing recorded');
  L.push('', '## What you passed to a lead in the last day');
  const passed = J.readPassed().filter(x => Date.now() - x.ts < 86400e3).slice(-10);
  L.push(passed.length ? passed.map(x => `- ${new Date(x.ts).toLocaleString()}, ${x.name}: ${line(x.words)}`).join('\n') : '- nothing');
  L.push('', '## What you last told the owner');
  const r = spawnSync(path.join(BIN, 'fleet-read'), ['-s', m.sock, 'master', '3'],
    { encoding: 'utf8', env: { ...process.env, TMUX: '', CLAUDE_CONFIG_DIR: m.cfg, CLAUDE_FLEET_DIR: m.dir, CLAUDE_FLEET_SOCK: m.sock } });
  const told = String(r.stdout || '').trim();
  L.push(told ? told.split('\n').map(l => `> ${l}`).join('\n').slice(0, 2400) : '- (no transcript to read)', '');
  return L.join('\n');
}
function restart() {
  const m = J.readMarker();
  if (!m) die('no Jarvis on this machine (fleet-jarvis init)');
  const now = Math.floor(Date.now() / 1000);
  let last = 0; try { last = Number(fs.readFileSync(stampFile(), 'utf8').trim()) || 0; } catch {}
  let why = '(by hand: fleet-jarvis restart)';
  if (has('--if-due')) {
    // Silent unless it is time: the governor logs whatever this prints, every tick. A missing
    // measure — no record, no transcript, no usage line yet — is not a big conversation.
    const c = contextOf(m);
    if (c.tokens == null) return;
    // AN HOUR OF QUIET is the usual reason. A conversation picked up after an hour pays for all
    // of it again at full price (its cache is gone by then), and one that starts fresh pays for
    // its contract and a handoff. It has to have been used: a fresh one that nobody has spoken to
    // has no usage to measure, and stops at the line above instead of restarting every hour.
    const quiet = c.ts && now - c.ts >= QUIET_S;
    if (!quiet && c.tokens < m.restartTokens) return;
    // A RECORD OLDER THAN THE LAST RESTART DESCRIBES THE CONVERSATION THAT RESTART REPLACED.
    // Until the fresh master's first event rewrites the record, the newest one still names
    // the old transcript, which is still over the line — and would restart the fresh master
    // on the next tick, and the one after that.
    if (c.ts <= last) return;
    why = quiet ? 'after an hour of quiet' : `because the conversation grew past ${kTok(m.restartTokens)} tokens (it was at ${kTok(c.tokens)})`;
    if (!running(m)) return;                                    // the next start is fresh anyway
  }
  if (!running(m)) { if (!has('--dry-run')) fs.writeFileSync(stampFile(), `${now}\n`); console.log('fleet-jarvis: not running — nothing to restart (the next start is fresh anyway)'); return; }
  // ONLY WHEN IDLE, and idle for a while. A restart mid-turn throws away the turn; one while
  // he is waiting on an answer throws away the answer. Deferred, not skipped: --if-due asks
  // again on the governor's next tick.
  const rec = scanStatus([m.dir]).find(r => r.sock === m.sock && r.slot === 'master');
  const quietFor = rec ? now - rec.ts : Infinity;
  if (!has('--force') && rec && (!['ready', 'idle'].includes(rec.status) || quietFor < 600)) {
    console.log(`fleet-jarvis: not idle (${rec.status}, last event ${quietFor}s ago) — deferred`);
    process.exitCode = 3; return;
  }
  const handoff = buildHandoff(m, why);
  if (has('--dry-run')) { process.stdout.write(handoff); return; }
  fs.writeFileSync(path.join(m.path, 'HANDOFF.md'), handoff);
  // RENAME, START, THEN KILL — never kill first. Jarvis's fleet usually holds one session,
  // and killing the last session of a tmux server kills the server: its bindings, and the
  // governor that is running this very command, which exits when its fleet disappears.
  const old = `_jarvis-old-${now}`;
  tmux(m.sock, 'rename-session', '-t', '=master', old);
  const r = tmuxAs(m, '-f', path.join(ROOT, 'tmux', 'cf.tmux.conf'), 'new-session', '-d', '-s', 'master', '-c', m.path,
    '-e', `CLAUDE_CONFIG_DIR=${m.cfg}`, '-e', `CLAUDE_FLEET_DIR=${m.dir}`, '-e', `CLAUDE_FLEET_SOCK=${m.sock}`, '-e', 'CLAUDE_FLEET_AGENT=',
    '-e', 'CLAUDE_FLEET_FRESH=1', `exec ${path.join(BIN, 'agent-here')} master`);
  if (r.status !== 0) {
    tmux(m.sock, 'rename-session', '-t', `=${old}`, 'master');   // put it back rather than leave none
    die(`could not start a fresh master: ${(r.stderr || '').trim()}`);
  }
  tmux(m.sock, 'kill-session', '-t', `=${old}`);
  fs.writeFileSync(stampFile(), `${now}\n`);
  try { fs.appendFileSync(path.join(m.dir, `${m.sock}.inbox`), `${now}\tmaster\trestarted\tfresh start ${why.replace(/^\(|\)$/g, '')} — HANDOFF.md carried forward\n`); } catch {}
  console.log(`fleet-jarvis: restarted fresh; HANDOFF.md written to ${m.path}`);
}

// ── voice ───────────────────────────────────────────────────────────────────
const MODELS = { 'large-v3-turbo-q5_0': 574, 'base.en': 148, 'small.en': 488 };
// THIS MACHINE'S TWO HALVES OF A CONVERSATION, under one command: hearing is whisper.cpp (the
// default, and what every existing "run: fleet-jarvis voice --install" means), speaking is
// Kokoro, selected with --kokoro. Two downloads, two separate yeses — install.sh asks for
// each on its own, so neither flag ever brings the other along. Plain `voice` reports both
// and exits on hearing alone, which is what install.sh has always tested it for.
export const speakLine = (k) => k.ready ? `Kokoro, installed (${k.dir})`
  : k.state === 'missing' ? `the phone's own voice — Kokoro is not installed (optional, ~350 MB): ${speech.KOKORO_FIX}`
  : k.state === 'off' ? k.why : `BROKEN — ${k.why}`;
// The VAD model is part of hearing well, not of hearing at all, so it rides on the ready line.
const vadLine = (v) => v.vad ? `, skipping silence with ${v.vad}` : ' — no VAD model, so a long note is heard without skipping its silences (fleet-jarvis voice --install fetches it)';
const brewBin = () => spawnSync('/bin/sh', ['-c', 'command -v brew'], { encoding: 'utf8' }).stdout.trim();
// CAN `voice --install` SUCCEED HERE, asked before anybody is asked to say yes to it.
// install.sh offered the ~550 MB with Enter meaning yes, and on a machine with no Homebrew
// and no cmake (a stock Linux image) the yes ended in "this machine has no such tool": a
// question whose only answer was a failure. Exit 3, the build's own code for a missing
// toolchain, with the one line that says what to install; silent 0 when the install has a
// way through (a whisper-cli already here, Homebrew, or the toolchain to build it).
function canInstall() {
  if (J.whisperBin() || brewBin()) return;
  const miss = W.missing();
  if (!miss.length) return;
  console.log(W.noToolsLine(miss));
  process.exitCode = 3;
}
async function voice() {
  if (has('--kokoro')) return kokoro();
  if (has('--can-install')) return canInstall();
  let v = J.voiceStatus();
  if (!has('--install')) {
    console.log(v.ready ? `voice ready — ${v.bin} with ${v.model}${vadLine(v)}` : `${v.why}\n  ${v.how}`);
    console.log(`speaks with ${speakLine(speech.status())}`);
    process.exitCode = v.ready ? 0 : 1; return;
  }
  // AN OPTIONAL STEP THAT CAN FAIL AND MUST SAY SO — but never takes the install down with
  // it: install.sh calls this with `|| true`. Text keeps working without any of it.
  //   NO HOMEBREW IS NOT NO VOICE. It used to be a dead end here — "build it yourself" — on
  // exactly the machines that have no Homebrew, which is most Linux ones. Now it is a build
  // from a pinned tag (lib/whisper-setup.mjs), and a missing toolchain is a stop with code 3
  // that names the one sudo line to run, because that line is the owner's to run, not ours.
  if (!J.whisperBin()) {
    const brew = brewBin();
    if (brew) {
      console.log('fleet-jarvis: brew install whisper-cpp');
      if (spawnSync(brew, ['install', 'whisper-cpp'], { stdio: 'inherit' }).status !== 0) die('brew install whisper-cpp failed');
    } else {
      const r = W.build();
      if (!r.ok) die(r.why, r.code || 1);
    }
  }
  if (!J.whisperModel()) {
    const name = flag('--model') || 'large-v3-turbo-q5_0';
    if (!MODELS[name]) die(`unknown model '${name}' (have: ${Object.keys(MODELS).join(', ')})`);
    fs.mkdirSync(J.MODEL_DIR(), { recursive: true });
    const dst = path.join(J.MODEL_DIR(), `ggml-${name}.bin`), tmp = `${dst}.part`;
    console.log(`fleet-jarvis: downloading ggml-${name}.bin (~${MODELS[name]} MB) into ${J.MODEL_DIR()}`);
    const r = spawnSync('curl', ['-fL', '--progress-bar', '-o', tmp, `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${name}.bin`], { stdio: 'inherit' });
    if (r.status !== 0) { try { fs.unlinkSync(tmp); } catch {} die('the model download failed'); }
    fs.renameSync(tmp, dst);
  }
  if (!J.vadModel()) {
    const r = W.fetchVad();
    if (!r.ok) console.log(`fleet-jarvis: ${r.why} — voice works without it, but a long note's silences are not skipped`);
  }
  // FRESH, or it reports the "not ready" it cached at the top of this function, before the
  // install it has just finished.
  v = J.voiceStatus({ fresh: true });
  console.log(v.ready ? `voice ready — ${v.bin} with ${v.model}${vadLine(v)}` : v.why);
  process.exitCode = v.ready ? 0 : 1;
}

async function kokoro() {
  if (!has('--install')) {
    const k = await K.check();
    console.log(k.ready ? `Kokoro ready — ${k.dir}` : `${k.why}${k.state === 'missing' ? `\n  ${k.how}` : ''}`);
    process.exitCode = k.ready ? 0 : 1; return;
  }
  // AN OPTIONAL STEP THAT CAN FAIL AND MUST SAY SO, like whisper's above — install.sh calls
  // it with `||` and carries on, because the phone's own voice still reads every reply.
  const r = await K.install();
  if (!r.ok) { process.stderr.write(`fleet-jarvis: ${r.why}\n`); process.exitCode = r.code || 1; return; }
  process.exitCode = 0;
}

// ── dispatch ────────────────────────────────────────────────────────────────
async function main() {
  // Every command writes the switch down if nothing has yet (lib/jarvis.mjs settleEnabled).
  try { J.settleEnabled(); } catch {}
  switch (cmd) {
    // ALIASES of `fleet-experimental enable|disable jarvis` — one implementation of the switch.
    // `disable` is an ALIAS of `fleet-experimental disable jarvis`; `enable` sets it up first when it
    // has no profile yet, and then is the same switch.
    case 'disable': return (await import('./fleet-experimental.mjs')).toggle('jarvis', false);
    case 'enable': return await enable();
    case 'launch-args': return launchArgs(path.resolve(argv[1] || '.'));
    case 'init': return init();
    case 'status': return await status();
    case 'pending': {
      const p = J.pending();
      if (has('--json')) return console.log(JSON.stringify(p));
      return console.log(p.length ? p.map(x => `${x.id}  ${x.summary}${x.granted ? '  (yes given)' : ''}`).join('\n') : 'nothing waits on a yes');
    }
    case 'grant': case 'deny': {
      const id = argv[1]; if (!id) die(`${cmd} needs a proposal id (fleet-jarvis pending)`);
      const r = J.answer(id, cmd === 'grant', 'desk');
      if (!r.ok) die(r.text);
      return console.log(`${cmd === 'grant' ? 'yes' : 'no'} to ${r.id}: ${r.summary}`);
    }
    // The hook's call. A prompt bin/fleet-send delivered is the fleet talking, whatever it
    // says, and is not recorded as him (lib/jarvis.mjs consumeDelivery).
    case 'said': { const t = readStdin(); if (!J.consumeDelivery(t)) J.recordSaid(t, flag('--from') || 'owner'); return; }
    // The mod's call, as it submits a prompt the fleet handed into Jarvis's master.
    case 'delivered': { if (!J.recordDelivery(readStdin())) process.exit(1); return; }
    case 'hear': {
      const f = argv[1]; if (!f) die('hear needs a WAV file');
      let buf; try { buf = fs.readFileSync(f); } catch (e) { die(e.message); }
      const r = J.transcribe(buf, { prompt: vocabulary() });
      if (r.error) die(r.error);
      return console.log(r.text);
    }
    case 'voice': return await voice();
    case 'restart': return restart();
    case '-h': case '--help': case 'help':
      return console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 22).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    default: die(`unknown command '${cmd}' (fleet-jarvis --help)`, 2);
  }
}
if (isMain(import.meta.url)) main().catch((e) => die(String((e && e.stack) || e)));
