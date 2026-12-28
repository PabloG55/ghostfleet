#!/usr/bin/env node
// CLAUDE'S BYPASS CONSENT, ANSWERED FROM THE APP WHILE A GHOST'S START WAITS FOR IT — on a scratch
// daemon, against Claude's own captures of that consent (2.1.332, and 2.1.352 which draws what
// 2.1.350 drew).
//
// On a machine where Claude had never run in bypass mode, a ghost's first start showed the consent
// and the app's sheet offered «No, salir» and «Sí, acepto». Pressed, the answer went into the
// daemon's write queue, where the start was holding the queue while it waited for the ghost's
// prompt: the buttons stayed busy for the whole wait, the start gave up with fleet-companion's
// English line ("is running but showed no prompt in 30s. Its last line: enter to confirm · esc to
// cancel"), and only then did the answer reach the pane. What this holds:
//   - the answer reaches the consent WHILE the start still waits, the pane takes "Yes, I accept",
//     and the start comes back started;
//   - an answer a stuck menu does not move to comes back marked `unmoved` (the app says that in
//     its own words), and nothing is chosen;
//   - a start nobody answers gives up in the owner's language, saying the ghost is waiting for an
//     answer in its chat, with no slug and no line of Claude's menu in it; the same for a ghost
//     made by New, whose start is the same wait;
//   - a yes to one permission question goes to that one only, by the app's own call, when the next is there at
//     once and each tmux call takes 0.2 s more; and one Claude shows no sign of taking comes back marked `unknown`.
//
// Everything is real but the session: fleet-serve, lib/ghosts.mjs, the MCP dispatch and
// bin/fleet-answer are this checkout's. fleet-companion is a stand-in that opens a pane drawing a
// real capture, which behaves as Claude's menu does (Down and Up move the ❯, Enter chooses what it
// is on, a digit does nothing), and then waits as fleet-companion does: for a prompt, or until its
// wait is over, with fleet-companion's own give-up line. "Yes, I accept" draws Claude's prompt.
//
// Prints one row per line, name \x1f want \x1f got. CONSENT_CHECK_SOURCE=<dir> copies the runtime
// from there instead of this checkout, which is how these rows are watched going red.
import './isolated.mjs';
import { reapTmux, rmDir } from './reap.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { request } from './serve-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-consent-')));
reapTmux(tmp);
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const RT = path.join(tmp, 'rt'), HOME = path.join(tmp, 'home'), GH = path.join(tmp, 'ghosts');
const CFG = path.join(HOME, '.config/ghostfleet');
const MODE = path.join(tmp, 'mode'), KEYS = path.join(tmp, 'keys'), RAN = path.join(tmp, 'ran');
const MEMDIR = path.join(tmp, 'memory');
// The daemon's tmux waits this many seconds before each call, while the file says so.
const SLOW = path.join(tmp, 'slow'), SHIM = path.join(tmp, 'shim');
fs.mkdirSync(SHIM); fs.writeFileSync(SLOW, '');
fs.writeFileSync(path.join(SHIM, 'tmux'), `#!/bin/sh\ns=$(cat '${SLOW}' 2>/dev/null); [ -z "$s" ] || sleep "$s"\nexec '${execFileSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim()}' "$@"\n`, { mode: 0o755 });
const env = { ...process.env, HOME, TMUX_TMPDIR: tmp, TMUX: '', CLAUDE_FLEET_AWAKE: 'off', SHELL: '/bin/sh', ENV: '',
  GHOSTFLEET_SERVE_CONFIG: path.join(tmp, 'serve.json'), GHOSTFLEET_SERVE_AUDIT: path.join(tmp, 'audit.jsonl') };
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_FLEET_') && k !== 'CLAUDE_FLEET_AWAKE') delete env[k];
delete env.CLAUDE_CONFIG_DIR; delete env.GHOSTFLEET_SECRET_KEYCHAIN;
Object.assign(env, { CLAUDE_FLEET_GHOSTS_HOME: GH, CLAUDE_FLEET_GHOSTS_PROFILE: 'work', GHOSTFLEET_SECRET_FILE_KEY: '1',
  CLAUDE_FLEET_GHOSTS_KEEP: 'off', GHOSTFLEET_MEMORY_ROOT: MEMDIR });
let server;

async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    let v; try { v = await fn(); } catch { v = false; }
    if (v || Date.now() > end) return v;
    await sleep(100);
  }
}
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

// Claude's consent menu, drawn from a real capture: the ❯ moves on Down and Up, a digit is ignored,
// Enter chooses what the ❯ is on. A third argument makes it a STUCK one, whose arrows do nothing. "Yes, I accept" then draws Claude's prompt (the rules, the input
// and its bypass footer); "No, exit" ends the pane, as Claude ends.
const MENU = path.join(tmp, 'menu.cjs');
fs.writeFileSync(MENU, `const fs = require('fs');
const [file, log, stuck] = process.argv.slice(2);
const lines = fs.readFileSync(file, 'utf8').replace(/\\x1b\\[[0-?]*[ -/]*[@-~]/g, '').split('\\n');
const at = lines.findIndex(l => /^\\s*❯\\s+\\S/.test(l));
const rows = []; for (let i = at; i < lines.length && lines[i].trim() && !/to confirm/i.test(lines[i]); i++) rows.push(i);
const indent = lines[at].indexOf('❯'), labels = rows.map(i => lines[i].replace(/^\\s*❯?\\s*/, ''));
let sel = 0;
const draw = () => { rows.forEach((i, k) => { lines[i] = ' '.repeat(indent) + (k === sel ? '❯ ' : '  ') + labels[k]; });
  process.stdout.write('\\x1b[2J\\x1b[H' + lines.join('\\r\\n')); };
const note = (s) => fs.appendFileSync(log, s + '\\n');
process.stdin.setRawMode(true); draw();
process.stdin.on('data', (b) => {
  for (const k of String(b).match(/\\x1b[[O][AB]|[\\s\\S]/g)) {
    if (/^\\x1b[[O]B$/.test(k)) { if (!stuck) sel = Math.min(sel + 1, rows.length - 1); draw(); }
    else if (/^\\x1b[[O]A$/.test(k)) { if (!stuck) sel = Math.max(sel - 1, 0); draw(); }
    else if (k === '\\r' || k === '\\n') {
      note('CHOSE [' + labels[sel] + '] AT ' + Date.now());
      if (labels[sel] !== 'Yes, I accept') process.exit(0);
      const rule = '─'.repeat(78);
      process.stdout.write('\\x1b[2J\\x1b[H' + ['', rule, '❯ ', rule, '  ⏵⏵ bypass permissions on (shift+tab to cycle)'].join('\\r\\n'));
      setInterval(() => {}, 600000); return;
    }
    else note('IGNORED [' + k + ']');
  }
});
`);
// fleet-companion --as, for these rows: MODE holds "<capture> <seconds>" (a pane on that consent,
// and that long a wait), or nothing (started, no pane). Its wait and its give-up line are
// bin/fleet-companion's (STARTED MEANS AT A PROMPT).
const COMPANION = path.join(tmp, 'companion.cjs');
fs.writeFileSync(COMPANION, `const fs = require('fs'), { spawnSync } = require('child_process');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(RAN)}, 'fleet-companion ' + a.join(' ') + '\\n');
const sock = a[a.indexOf('-s') + 1], slug = a[a.indexOf('--as') + 1];
let mode = ''; try { mode = fs.readFileSync(${JSON.stringify(MODE)}, 'utf8').trim(); } catch {}
if (!mode) { console.log("fleet-companion: started '" + slug + "'"); process.exit(0); }
const [capture, wait, stuck = ''] = mode.split(' ');
const tm = (...x) => spawnSync('tmux', ['-L', sock, ...x], { encoding: 'utf8' });
tm('kill-session', '-t', '=' + slug);
tm('new-session', '-d', '-s', slug, '-x', '80', '-y', '24', "'" + process.execPath + "' '" + ${JSON.stringify(MENU)} + "' '" + capture + "' '" + ${JSON.stringify(KEYS)} + "' " + stuck);
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const end = Date.now() + Number(wait) * 1000;
let pane = '';
while (Date.now() < end) {
  pane = tm('capture-pane', '-p', '-t', slug).stdout || '';
  if (/permissions on/.test(pane)) { console.log("fleet-companion: started '" + slug + "' (its folder's conversation)"); process.exit(0); }
  nap(250);
}
const last = pane.split('\\n').filter(l => l.trim()).pop() || '';
console.error("fleet-companion: '" + slug + "' is running but showed no prompt in " + wait + 's. Its last line: ' + last.slice(0, 160));
process.exit(1);
`);

const fixture = (f) => path.join(root, 'test/fixtures', f);
const CAPTURES = [['2.1.332', 'claude-bypass-consent-80col-2.1.332.txt'], ['2.1.352', 'claude-bypass-consent-80col-2.1.352.txt']];
const ES_WAITING = (n) => `${n} está esperando tu respuesta para empezar: Claude pregunta si puede trabajar sin preguntarte antes de cada paso. Respóndele en el chat de ${n}.`;
const EN_WAITING = (n) => `${n} is waiting for your answer before it starts: Claude asks whether it may work without asking you before each step. Answer it in ${n}'s chat.`;
// Claude's other question before a start, about its permission mode, which fleet-companion waits out the same way.
const MODE_WAITING = { es: (n) => `${n} está esperando tu respuesta para empezar: Claude pregunta si debe decidir por su cuenta cuándo preguntarte, en cada sesión nueva. Respóndele en el chat de ${n}.`,
  en: (n) => `${n} is waiting for your answer before it starts: Claude asks whether it should decide by itself when to ask you, in every new session. Answer it in ${n}'s chat.` };

try {
  fs.mkdirSync(CFG, { recursive: true }); fs.mkdirSync(path.join(HOME, '.claude/fleet'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'acme-api'));
  fs.writeFileSync(path.join(CFG, 'projects'), `acme-api\t${tmp}/acme-api\twork\n`);
  fs.writeFileSync(path.join(CFG, 'local-trust'), 'on\n');
  fs.cpSync(path.join(root, 'test/fixtures/memory/linux-host'), MEMDIR, { recursive: true });
  const src = process.env.CONSENT_CHECK_SOURCE || root;
  for (const d of ['bin', 'hooks', 'lib', 'mcp', 'mods', 'tmux', 'web']) fs.cpSync(path.join(src, d), path.join(RT, d), { recursive: true });
  fs.copyFileSync(path.join(src, 'install.sh'), path.join(RT, 'install.sh'));
  fs.writeFileSync(path.join(RT, 'bin', 'fleet-companion'), `#!/bin/sh\nexec '${process.execPath}' '${COMPANION}' "$@"\n`, { mode: 0o755 });
  for (const cmd of ['fleet-stop', 'fleet-send'])
    fs.writeFileSync(path.join(RT, 'bin', cmd), `#!/bin/sh\nprintf '%s %s\\n' '${cmd}' "$*" >> '${RAN}'\necho ok\n`, { mode: 0o755 });

  const free = net.createServer();
  await new Promise(r => free.listen(0, '127.0.0.1', r));
  const port = free.address().port;
  await new Promise(r => free.close(r));
  const base = `http://127.0.0.1:${port}`, origin = `http://localhost:${port}`;
  execFileSync(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs'), 'init', '--bind', '127.0.0.1', '--port', String(port), '--rp-id', 'localhost', '--origin', origin], { env, stdio: 'pipe' });
  const c = JSON.parse(fs.readFileSync(env.GHOSTFLEET_SERVE_CONFIG));
  c.rate = { window: 60, read: 4000, write: 4000, auth: 4000, challenge: 4000 };
  fs.writeFileSync(env.GHOSTFLEET_SERVE_CONFIG, JSON.stringify(c));
  const log = fs.openSync(path.join(tmp, 'server.log'), 'w');
  server = spawn(process.execPath, [path.join(RT, 'bin/fleet-serve.mjs')], { env: { ...env, PATH: `${SHIM}:${env.PATH}` }, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  if (!await until(() => request(base, 'GET', '/healthz').then(r => r.status === 200, () => false), 15000)) throw new Error('scratch server never answered');
  const H = { host: `localhost:${port}`, origin };
  const api = (method, route, body) => request(base, method, route, { headers: H, body });
  const lang = (l) => api('POST', '/api/ghosts/lang', { lang: l });

  // One ghost, made with no pane to wait on.
  fs.writeFileSync(MODE, '');
  const made = await api('POST', '/api/ghosts/new', { ghost: { name: 'Held Wren', color: 'teal', role: 'Keep an eye on the billing-svc alerts.' } });
  const slug = made.json?.ghost?.slug;
  if (made.status !== 200 || !slug) throw new Error(`the ghost was not made: ${made.status} ${made.text.slice(0, 200)}`);
  const project = 'ghosts';
  const end = () => { try { execFileSync('tmux', ['-L', 'cf-ghosts', 'kill-session', '-t', `=${slug}`], { env, stdio: 'ignore' }); } catch {} };

  // ── the answer goes in while the start waits for it ──────────────────────────────────────
  for (const [ver, cap] of CAPTURES) {
    end(); fs.writeFileSync(KEYS, '');
    fs.writeFileSync(MODE, `${fixture(cap)} 12`);
    let settledAt = 0;
    const startP = api('POST', '/api/ghosts/start', { slug }).then(r => { settledAt = Date.now(); return r; });
    // What the app sees: the pane, and the prompt the server reads on it, with its fingerprint.
    const pane = await until(async () => { const r = await api('GET', `/api/pane?project=${project}&session=${slug}`);
      return r.json?.prompt?.screen === 'bypass' ? r.json : null; }, 8000);
    const fp = pane?.prompt?.fingerprint || '';
    const asked = Date.now();
    const ans = await api('POST', '/api/verb', { tool: 'fleet_answer', args: { project, session: slug, text: '2', no_enter: true, expect: fp } });
    const answered = Date.now();
    const start = await startP;
    is(`${ver}: the server reads Claude's consent on the pane as the consent`, 'bypass', pane?.prompt?.screen || null);
    // When the PANE took it, against when the start came back: a start that sees Claude's prompt
    // returns a moment after the answer lands, before the answer's own reply is in.
    const [, chose, chosenAt] = read(KEYS).match(/CHOSE \[(.*)\] AT (\d+)/) || [];
    is(`${ver}: «Sí, acepto» reaches the consent WHILE the start still waits for it, and the start comes back started`,
       { answer: 200, landed: 'while the start waited', chose: 'Yes, I accept', started: 200, within: true },
       { answer: ans.status, landed: chosenAt && settledAt && Number(chosenAt) <= settledAt ? 'while the start waited' : 'after the start came back',
         chose: chose || null, started: start.status, within: answered - asked < 6000 });
  }

  // ── an answer the menu does not take ─────────────────────────────────────────────────────
  // A stuck menu: fleet-answer's Down does not move the ❯, so it presses no Enter (exit 5). The app
  // is told it was not taken (`unmoved`), to say so in its own words; nothing was chosen.
  {
    end(); fs.writeFileSync(KEYS, '');
    fs.writeFileSync(MODE, `${fixture(CAPTURES[0][1])} 8 stuck`);
    const startP = api('POST', '/api/ghosts/start', { slug });
    const pane = await until(async () => { const r = await api('GET', `/api/pane?project=${project}&session=${slug}`);
      return r.json?.prompt?.screen === 'bypass' ? r.json : null; }, 8000);
    const ans = await api('POST', '/api/verb', { tool: 'fleet_answer', args: { project, session: slug, text: '2', no_enter: true, expect: pane?.prompt?.fingerprint || '' } });
    is('an answer a stuck menu does not take comes back marked as not taken, and nothing is chosen',
       { status: 409, unmoved: true, chose: null }, { status: ans.status, unmoved: ans.json?.unmoved ?? null, chose: (read(KEYS).match(/CHOSE \[(.*)\]/) || [])[1] || null });
    await startP;
  }

  // ── a permission question, by the call the app makes for its Yes ─────────────────────────
  // {text: "1", no_enter: false} and the question's print. The Enter behind that number said yes to the next
  // question, which was not on the phone yet (lib/one-key.mjs). The daemon's tmux is the slow one here.
  {
    const ask = async (how, slow) => {
      end(); fs.writeFileSync(KEYS, '');
      execFileSync('tmux', ['-L', 'cf-ghosts', 'new-session', '-d', '-s', slug, '-x', '120', '-y', '40',
        `'${process.execPath}' '${path.join(root, 'test/helpers/two-questions-tui.mjs')}' '${fixture('claude-permission-bash.txt')}' '${KEYS}' '${JSON.stringify(how)}'`], { env, stdio: 'ignore' });
      const pane = await until(async () => { const r = await api('GET', `/api/pane?project=${project}&session=${slug}`);
        return r.json?.prompt?.kind === 'permission' ? r.json : null; }, 8000);
      fs.writeFileSync(SLOW, String(slow));
      const ans = await api('POST', '/api/verb', { tool: 'fleet_answer', args: { project, session: slug, text: '1', no_enter: false, expect: pane?.prompt?.fingerprint || '' } });
      fs.writeFileSync(SLOW, ''); await sleep(600);
      const next = (await api('GET', `/api/pane?project=${project}&session=${slug}`)).json?.prompt?.command || '';
      return { status: ans.status, unknown: ans.json?.unknown ?? null, answered: read(KEYS).split('\n').filter(l => /^\d+: /.test(l)).join(' + ') || 'nothing', waits: /other\.txt/.test(next) ? 'the next one' : next ? 'the same one' : 'none' };
    };
    is('the app\'s Yes answers the question it was given to, and the next one, there at once, is still waiting',
       { status: 200, unknown: null, answered: '1: 1 by its number', waits: 'the next one' }, await ask({ then: ['notes.txt', 'other.txt'], grace: 150 }, 0.2));
    is('a Yes with the same question still there after it comes back marked as not known, and nothing was chosen',
       { status: 409, unknown: true, answered: 'nothing', waits: 'the same one' }, await ask({ deaf: ['1'] }, ''));
  }

  // ── a start nobody answers gives up in the owner's language ──────────────────────────────
  const [, cap332] = CAPTURES[0];
  for (const [l, want] of [['es', ES_WAITING('Held Wren')], ['en', EN_WAITING('Held Wren')]]) {
    await lang(l);
    end(); fs.writeFileSync(KEYS, '');
    fs.writeFileSync(MODE, `${fixture(cap332)} 3`);
    const r = await api('POST', '/api/ghosts/start', { slug });
    is(`a start left on the consent gives up in the owner's language (${l}), saying what it waits for, and not as a failure`, { status: 200, text: want }, { status: r.status, text: r.json?.text || r.text });
    is(`...with none of fleet-companion's words, the slug, or Claude's menu line in it (${l})`, false,
       /fleet-companion|showed no prompt|enter to confirm|esc to cancel/i.test(r.json?.text || '') || (r.json?.text || '').includes(slug));
    is(`...and the pane is left on the consent, where it can still be answered (${l})`, 'bypass',
       (await api('GET', `/api/pane?project=${project}&session=${slug}`)).json?.prompt?.screen || null);
  }
  for (const l of ['es', 'en']) {
    await lang(l);
    end(); fs.writeFileSync(MODE, `${fixture('claude-auto-default-56col.txt')} 3`);
    const r = await api('POST', '/api/ghosts/start', { slug });
    is(`a start left on the question about the permission mode says that one, and is not called slow (${l})`, { status: 200, text: MODE_WAITING[l]('Held Wren') }, { status: r.status, text: r.json?.text || r.text });
  }
  const audit = read(env.GHOSTFLEET_SERVE_AUDIT).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(x => x && x.verb === 'ghost_start' && x.result !== 'ran').pop();
  is('the audit row keeps fleet-companion\'s own words beside the owner\'s line', true, /showed no prompt in 3s/.test(audit?.output || ''));

  // New: a ghost whose first start is left on the consent says the same, in Spanish.
  await lang('es');
  end(); fs.writeFileSync(MODE, `${fixture(cap332)} 3`);
  const fresh = await api('POST', '/api/ghosts/new', { ghost: { name: 'Quiet Tern', color: 'amber', role: 'Tidy the acme-web backlog.' } });
  is('a ghost made by New, its start left on the consent: said in Spanish, as made but waiting', { status: 200, started: false, text: ES_WAITING('Quiet Tern') },
     { status: fresh.status, started: fresh.json?.started ?? null, text: fresh.json?.text || null });
  try { execFileSync('tmux', ['-L', 'cf-ghosts', 'kill-session', '-t', `=${fresh.json?.ghost?.slug || 'quiet-tern'}`], { env, stdio: 'ignore' }); } catch {}
  end();
} catch (e) {
  is('consent-answer-check ran to the end', 'yes', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '));
} finally {
  try { server?.kill('SIGTERM'); } catch {}
  try { execFileSync('tmux', ['-L', 'cf-ghosts', 'kill-server'], { env, stdio: 'ignore' }); } catch {}
  process.stdout.write(rows.join('\n') + '\n');
  rmDir(tmp);
}
