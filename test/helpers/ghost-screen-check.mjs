#!/usr/bin/env node
// USE THE SCREEN, everywhere but Windows itself: the guard's decision on a press, the hop from WSL
// to powershell.exe, the helper's protocol, and the ghost's tool (mcp/ghost-screen.mjs) driving a
// stand-in helper (test/helpers/screen-helper-stub.mjs) and asking a stand-in server.
//
// What this cannot show is that Windows does what the helper asks: that is the windows-latest job
// (.github/workflows/screen-windows.yml, test/helpers/screen-windows-check.mjs), on a real desktop.
// What it does show is everything on this side of that line: what is held and what is not, that
// nothing a ghost types can change the command line, that every character arrives as it was sent,
// that a held press never reaches the helper, and that a pause holds until the person's next message.
//
// Prints one row per line, name \x1f want \x1f got, which test/run.sh turns into its own rows; a row
// named #NA is a question that does not arise on this machine, with why.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as G from '../../lib/ghost-guard.mjs';
import * as M from '../../lib/ghosts-model.mjs';
import { helperCommand, isWsl, findPowershell, wslWinPath, Helper, Screen, PAUSED, WIN_POWERSHELL, TURN_FILE } from '../../lib/ghost-screen.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STUB = path.join(root, 'test/helpers/screen-helper-stub.mjs');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gf-screen-')));
const rows = [];
const is = (n, w, g) => rows.push([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const na = (n, why) => rows.push(['#NA', n, why].join('\x1f'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const ops = (dir) => read(path.join(dir, 'ops.jsonl')).split('\n').filter(Boolean).map(l => JSON.parse(l));

// ── the guard: what a press is held for ───────────────────────────────────────────────────────
const W = { title: 'Stand-in invoices', process: 'powershell' };
const click = (name, extra = {}) => ({ action: 'click', target: { name, type: 'Button', ...extra }, window: W });
const verdict = (req, guard = {}) => { const d = G.screenDecide(req, guard); return d.verdict === 'hold' ? `hold ${d.acts[0].reasons.join(',')}` : d.verdict; };

is('a click on "Emitir" is held as one that issues', 'hold issue', verdict(click('Emitir')));
is('… and with the mnemonic Windows marks in its name ("&Emitir")', 'hold issue', verdict(click('&Emitir')));
is('… and accented and in capitals ("EMISIÓN")', 'hold issue', verdict(click('EMISIÓN')));
is('Autorizar, Enviar al cliente and Send invoice are held as issuing', ['hold issue', 'hold issue', 'hold issue'],
   ['Autorizar', 'Enviar al cliente', 'Send invoice'].map(n => verdict(click(n))));
is('Eliminar, Anular factura, Delete and Void are held as voiding', ['hold void', 'hold void', 'hold void', 'hold void'],
   ['Eliminar', 'Anular factura', 'Delete', 'Void'].map(n => verdict(click(n))));
is('a bare Cancelar or Cancel is not held: it closes a dialog', ['allow', 'allow'], ['Cancelar', 'Cancel'].map(n => verdict(click(n))));
is('… but Cancelar factura and Cancel order are', ['hold void', 'hold void'], ['Cancelar factura', 'Cancel order'].map(n => verdict(click(n))));
is('Guardar, Nuevo and Buscar are not held', ['allow', 'allow', 'allow'], ['Guardar', 'Nuevo', 'Buscar'].map(n => verdict(click(n))));
is('a word inside another word is not one ("Reenviarlo" is not held, "Sendero" is not)', ['allow', 'allow'],
   ['Reenviarlo', 'Sendero'].map(n => verdict(click(n))));
is('a click on something with no name is held as unknown', 'hold unknown', verdict(click('')));
is('… unless its tooltip names it, and then by that ("" with help "Enviar")', 'hold issue', verdict(click('', { help: 'Enviar' })));
is('with issue off, Emitir runs', 'allow', verdict(click('Emitir'), { screen: { issue: false } }));
is('… and voiding is still held', 'hold void', verdict(click('Anular'), { screen: { issue: false } }));
is('with void off, Anular runs', 'allow', verdict(click('Anular'), { screen: { void: false } }));
is('with unknown off, a click with no name runs', 'allow', verdict(click(''), { screen: { unknown: false } }));
is('a ghost with no screen settings gets every switch on', { issue: true, void: true, unknown: true }, G.guardOf({}).screen);
is('a switch that is not false stays on (a string "false" is not off)', { issue: true, void: true, unknown: false },
   G.guardOf({ screen: { issue: 'false', void: 0, unknown: false } }).screen);

const field = (name, extra = {}) => ({ name, type: 'Edit', editable: true, ...extra });
const type = (t, text, keys = []) => ({ action: 'type', target: t, window: W, text, keys });
is('typing into a field is not a press', 'allow', verdict(type(field('Cliente'), 'Acme Norte')));
is('… nor Tab, arrows, Backspace or Ctrl+A in it', 'allow', verdict(type(field('Cliente'), '', ['tab', 'Shift+Tab', 'left', 'backspace', 'ctrl+a'])));
is('Enter in a field is held as unknown: it presses whatever the form makes its default', 'hold unknown', verdict(type(field('Monto'), '10', ['enter'])));
is('… and so is a shortcut (Ctrl+S) or a function key (F12)', ['hold unknown', 'hold unknown'],
   [['ctrl+s'], ['f12']].map(k => verdict(type(field('Monto'), '', k))));
is('Enter on a button is judged by the button: Emitir held, Guardar not', ['hold issue', 'allow'],
   ['Emitir', 'Guardar'].map(n => verdict(type({ name: n, type: 'Button' }, '', ['enter']))));
is('Tab on a button is free', 'allow', verdict(type({ name: 'Emitir', type: 'Button' }, '', ['tab'])));
is('look, tree, windows and focus are never held, even on nothing with a name', ['allow', 'allow', 'allow', 'allow'],
   ['look', 'tree', 'windows', 'focus'].map(action => verdict({ action, target: {}, window: {} })));
is('an action the guard does not know is held as unknown', 'hold unknown', verdict({ action: 'drag', target: { name: 'Guardar' }, window: W }));
is('… and with unknown off, it is not', 'allow', verdict({ action: 'drag', target: { name: 'Guardar' }, window: W }, { screen: { unknown: false } }));
is('key spellings are one: Control+Return is ctrl+enter, shift+ctrl+a is ctrl+shift+a', ['ctrl+enter', 'ctrl+shift+a'],
   [G.keyNorm('Control+Return'), G.keyNorm('shift+ctrl+a')]);

// The owner's own rules, in their exact form.
is('a click rule\'s form is the name as the guard reads it', { click: 'imprimir*' }, G.formOf({ click: '&Imprimír*' }));
is('a click rule that is only * is refused (it would hold every click)', null, G.formOf({ click: '**' }));
is('a click rule reads in plain words', 'a click on "imprimir*"', G.ruleWords({ click: 'imprimir*' }));
const ruleOn = { rules: [{ id: 'abc123', words: 'ask before printing', state: 'on', rule: { click: 'imprimir*' } }] };
is('a click rule that is on holds a click on what it names', 'hold rule:abc123', verdict(click('Imprimir factura'), ruleOn));
is('… and not on something else', 'allow', verdict(click('Guardar'), ruleOn));
is('a proposed click rule holds nothing until the owner confirms it', 'allow',
   verdict(click('Imprimir factura'), { rules: [{ ...ruleOn.rules[0], state: 'proposed' }] }));
is('a click rule never holds a call that is not on the screen', false, G.matches({ click: 'send*' }, { kind: 'tool', tool: 'send_message' }));
is('an http rule never holds a press on the screen', false,
   G.matches({ method: '*', host: '127.0.0.1:8899', path: '/*' }, G.screenAct(click('Guardar'))));

// Always and Allow once.
// A guard broken so that nothing is held must turn the rows below red, not stop this before it
// prints any: each held act stands in as an empty one when there is none.
const firstAct = (d) => d.acts?.[0] ?? { kind: 'screen', reasons: [] };
const held = G.screenDecide(click('Emitir'), {});
const always = G.allowsFor(firstAct(held), held.fp);
is('Always on a named press is that name in that program', [{ kind: 'screen', process: 'powershell', name: 'emitir', type: 'Button' }], always);
const withAlways = { allows: always.map((x, i) => ({ ...x, id: `aa000${i}`, at: 1 })) };
is('… after which that click runs', 'allow', verdict(click('Emitir'), withAlways));
is('… but not the same name in another program', 'hold issue', verdict({ ...click('Emitir'), window: { title: 'x', process: 'other' } }, withAlways));
const blindHold = G.screenDecide(type(field('Monto'), '', ['enter']), {});
is('Always on a blind press is that exact press only, never every Enter', 'call', G.allowsFor(firstAct(blindHold), blindHold.fp)[0]?.kind);
const unnamed = G.screenDecide(click(''), {});
is('Always on a press with no name is that exact press only', 'call', G.allowsFor(firstAct(unnamed), unnamed.fp)[0]?.kind);
is('the same press has the same fingerprint wherever it was on the screen', true,
   G.screenDecide({ ...click('Emitir'), point: [1, 2] }, {}).fp === G.screenDecide({ ...click('Emitir'), point: [800, 600] }, {}).fp);
is('typed text is part of the fingerprint', false,
   G.screenDecide(type({ name: 'Emitir', type: 'Button' }, 'a'), {}).fp === G.screenDecide(type({ name: 'Emitir', type: 'Button' }, 'b'), {}).fp);
const pw = (length, keys = ['enter']) => ({ action: 'type', target: field('Clave', { password: true }), window: W, keys, length });
is('into a password field, only the length counts: the text is never sent', [true, false],
   [G.screenDecide(pw(7), {}).fp === G.screenDecide(pw(7), {}).fp, G.screenDecide(pw(7), {}).fp === G.screenDecide(pw(8), {}).fp]);
is('… and the act keeps the length, not the text', [7, undefined], [G.screenAct(pw(7)).length, G.screenAct(pw(7)).text]);
is('what a held press keeps holds no typed text', ['action', 'blind', 'key', 'kind', 'name', 'process', 'reasons', 'type', 'window'],
   Object.keys(G.actOf(firstAct(G.screenDecide(type(field('Monto'), 'secret words', ['enter']), {})))).sort());

// The protected files: the ghost can never write who may use the screen.
const ctx = G.contextOf({ dir: path.join(tmp, 'ghosts/steady-heron'), home: path.join(tmp, 'ghosts') });
is('a ghost cannot write who may use the screen', 'deny',
   G.decide('Write', { file_path: path.join(tmp, 'ghosts', G.SCREEN_FILE), content: '{}' }, {}, ctx).verdict);
is('… nor who may use this computer', 'deny',
   G.decide('Write', { file_path: path.join(tmp, 'ghosts', G.COMPUTER_FILE), content: '{}' }, {}, ctx).verdict);
// …nor turn it on through fleet-ghost: with its session cleared from its environment the server
// would take it for the owner, so the command is refused before it runs, with every switch off too.
const allOff = { switches: { message: false, data: false, money: false, host: false } };
is('a ghost cannot run fleet-ghost screen, however it spells it, with every switch off',
   ['deny', 'deny', 'deny', 'deny', 'deny', 'deny'],
   ['fleet-ghost screen steady-heron on', 'unset CLAUDE_FLEET_SLOT; fleet-ghost screen steady-heron on', 'fleet-ghost --ghost x screen steady-heron on',
    'sh -c "fleet-ghost screen steady-heron on"', 'V=screen; fleet-ghost $V steady-heron on', 'echo screen | xargs fleet-ghost']
     .map(command => G.decide('Bash', { command }, allOff, ctx).verdict));
is('…while its other verbs still run as before', ['allow', 'allow', 'allow', 'allow'],
   ['fleet-ghost list', 'fleet-ghost ask "Can I use the screen?"', 'fleet-ghost --ghost "$G" allows', 'fleet-ghost rule abc123 --click "Imprimir*"']
     .map(command => G.decide('Bash', { command }, {}, ctx).verdict));
is('a screen tool call is not judged by the call guard: its own check does that', 'allow',
   G.decide('mcp__ghost-screen__click', { name: 'Emitir' }, {}, ctx).verdict);
is('only the ghost the entry was written for, made at that moment, counts', [true, false, false],
   [G.screenOf({ 'steady-heron': { created: 5 } }, 'steady-heron', 5), G.screenOf({ 'steady-heron': { created: 5 } }, 'steady-heron', 6),
    G.screenOf({ 'steady-heron': { created: 5 } }, 'quiet-tern', 5)]);

// ── the words the owner reads ─────────────────────────────────────────────────────────────────
is('a held click reads as what and where', 'Click "Emitir" in "Stand-in invoices"', M.actPlain(firstAct(held)));
is('a held Enter in a field says it can\'t be checked first', true, /^Press Enter in "Monto" in "Stand-in invoices" \(can't be checked first\)$/.test(M.holdPlain({ acts: [firstAct(blindHold)] }, [])));
is('a held Emitir says why in the owner\'s words', 'Click "Emitir" in "Stand-in invoices" (issues, authorizes or sends)', M.holdPlain({ acts: [firstAct(held)] }, []));
is('a ghost told it was held is told to do exactly that again on the screen', true,
   /Click "Emitir" in "Stand-in invoices"\. Do exactly the same thing on the screen again now/.test(M.holdNote({ id: 'h1', acts: [firstAct(held)] }, 'once', [])));

// ── the hop: WSL to powershell.exe ────────────────────────────────────────────────────────────
is('off Windows and off WSL there is no screen, and it says so', true, /no Windows screen/.test(helperCommand({ platform: 'darwin' }).error || ''));
is('WSL is known by its variables', [true, true, false], [isWsl({ WSL_DISTRO_NAME: 'Ubuntu' }), isWsl({ WSL_INTEROP: '/run/WSL/1' }),
  isWsl({}, () => '6.8.0-generic')]);
is('… or by its kernel', true, isWsl({}, () => '5.15.153.1-microsoft-standard-WSL2'));
is('powershell.exe from PATH first, then where Windows keeps it', ['/win/bin/powershell.exe', WIN_POWERSHELL, null],
   [findPowershell({ PATH: '/usr/bin:/win/bin' }, f => f === '/win/bin/powershell.exe' || f === WIN_POWERSHELL),
    findPowershell({ PATH: '/usr/bin' }, f => f === WIN_POWERSHELL), findPowershell({ PATH: '/usr/bin' }, () => false)]);
is('no powershell.exe reachable says what to check', true,
   /interop is off/.test(helperCommand({ platform: 'linux', wsl: true, env: { PATH: '' }, exists: () => false }).error || ''));
is('wslpath\'s answer loses its newline, and two lines are refused', ['C:\\x\\y.ps1', 'threw'],
   [wslWinPath('/x', () => 'C:\\x\\y.ps1\n'), (() => { try { wslWinPath('/x', () => 'a\nb\n'); return 'kept'; } catch { return 'threw'; } })()]);
is('on Windows itself it is the system PowerShell, by SystemRoot', 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
   helperCommand({ platform: 'win32', env: { SystemRoot: 'D:\\Win' } }).file);
is('the command line is fixed, the -SelfTest switch only when asked',
   [['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\h.ps1', '-Serve'], ['-Serve', '-SelfTest']],
   [helperCommand({ platform: 'linux', wsl: true, env: { PATH: '/w' }, exists: () => true, winPath: () => 'C:\\h.ps1' }).args,
    helperCommand({ platform: 'linux', wsl: true, env: { PATH: '/w' }, exists: () => true, winPath: () => 'C:\\h.ps1', selfTest: true }).args.slice(-2)]);
is('from WSL it starts in C:, which every Windows program takes as its folder', '/mnt/c',
   helperCommand({ platform: 'linux', wsl: true, env: { PATH: '/w' }, exists: () => true, winPath: () => 'C:\\h.ps1' }).cwd);

// For real: a powershell.exe and a wslpath on PATH that are this stub, in folders a shell would split,
// and a helper script whose path has everything a command line can get wrong.
const BIN = path.join(tmp, 'Program Files', 'Windows PowerShell');
const WEIRD = path.join(tmp, 'Mis documentos', `it's "x" $HOME & 100%`);
fs.mkdirSync(BIN, { recursive: true }); fs.mkdirSync(WEIRD, { recursive: true });
// A wrapper, not a copy: node will not run a file named .exe as a module. exec keeps argv as it came.
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
fs.writeFileSync(path.join(BIN, 'powershell.exe'), `#!/bin/sh\nexec ${shq(process.execPath)} ${shq(STUB)} "$@"\n`);
fs.chmodSync(path.join(BIN, 'powershell.exe'), 0o755);
fs.writeFileSync(path.join(BIN, 'wslpath'), `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(path.join(tmp, 'wslpath.json'))}, JSON.stringify(process.argv.slice(2)));
process.stdout.write('\\\\\\\\wsl.localhost\\\\Ubuntu' + process.argv[3].replace(/\\//g, '\\\\') + '\\n');
`);
fs.chmodSync(path.join(BIN, 'wslpath'), 0o755);
const script = path.join(WEIRD, 'ghost-screen.ps1');
fs.writeFileSync(script, '# stand-in\n');
const HOP = path.join(tmp, 'hop'); fs.mkdirSync(HOP);
process.env.PATH = `${BIN}:${process.env.PATH}`;
const cmd = helperCommand({ platform: 'linux', wsl: true, env: { PATH: `/usr/bin:${BIN}` }, script });
const winScript = `\\\\wsl.localhost\\Ubuntu${script.replace(/\//g, '\\')}`;
is('wslpath is asked with the script\'s path as one argument', ['-w', script], JSON.parse(read(path.join(tmp, 'wslpath.json')) || 'null'));
is('powershell.exe is found in a folder with a space in its name', path.join(BIN, 'powershell.exe'), cmd.file);
{
  process.env.STUB_DIR = HOP;
  const h = new Helper(cmd, { startMs: 15000 });
  const said = 'say "hi" \\ back\\slash\nnew line\ttab ñ é — 🙂 \u2028 end %PATH% $HOME `whoami` \' ;& |';
  const r = await h.request('echo', { text: said });
  h.close();
  delete process.env.STUB_DIR;
  const got = JSON.parse(read(path.join(HOP, 'argv.json')) || '{}');
  is('the helper\'s command line arrives word for word, the path one word', [...cmd.args.slice(0, 6), winScript, '-Serve'], got.argv);
  is('a quote, a backslash, a newline, a tab and any letter in what the ghost says come back the same', said, r.echo?.text);
  is('… and nothing but printable ASCII crosses to Windows', true,
     read(path.join(HOP, 'lines.txt')).split('\n').filter(Boolean).every(l => /^[\x20-\x7e]+$/.test(l)));
}

// ── the helper's protocol, when it fails ──────────────────────────────────────────────────────
{
  const D = path.join(tmp, 'proto'); fs.mkdirSync(D); process.env.STUB_DIR = D;
  const h = new Helper({ file: process.execPath, args: [STUB] }, { timeoutMs: 400, startMs: 15000 });
  await h.request('hello');
  is('a helper that does not answer is a timeout, not a hang', 'timeout', (await h.request('hang')).error);
  is('a helper that dies answers every waiting call that it is gone', 'helper-gone', (await h.request('die')).error);
  is('… and the next call starts it again', true, (await h.request('hello')).ok);
  h.close();
  delete process.env.STUB_DIR;
}

// ── the screen in one process: pause, resume, release ─────────────────────────────────────────
// A scripted helper, so a row can say exactly when the person's hand arrives.
function scripted(plan = {}) {
  const sent = [];
  let watching = false, paused = false, n = 0;
  return {
    sent, running: true,
    hand() { if (watching) paused = true; },
    async request(op, args = {}) {
      sent.push(op);
      if (plan[op]) { const r = plan[op](args, ++n); if (r) return r; }
      if (op === 'hello') return { ok: true, interactive: true };
      if (op === 'state') return { ok: true, watching, paused };
      if (op === 'watch') { watching = true; paused = false; return { ok: true }; }
      if (op === 'release') { watching = false; return { ok: true }; }
      if (op === 'resolve') return { ok: true, target: { name: 'Guardar', type: 'Button', enabled: true, runtimeId: '1' }, point: [5, 5], window: { title: 'W', process: 'p' } };
      if (op === 'click' || op === 'type') return paused ? { ok: false, error: 'paused' } : { ok: true };
      return { ok: true };
    },
    close() {},
  };
}
{
  const turn = path.join(tmp, 'turn1');
  const h = scripted();
  const s = new Screen({ helper: h, check: async () => ({ verdict: 'allow' }), turnFile: turn });
  const ok1 = await s.call('click', { name: 'Guardar' });
  is('the first call takes the screen: the banner and the hook start before anything is done', ['hello', 'state', 'watch', 'resolve', 'click'], h.sent.splice(0));
  is('… and it is done', undefined, ok1.isError);
  h.hand();
  const p1 = await s.call('click', { name: 'Guardar' });
  is('a person\'s hand on the mouse pauses it: the call says so and nothing is pressed', [PAUSED, ['state']], [p1.content[0].text, h.sent.splice(0)]);
  is('the ghost is told to stop, not to try again', true, /Stop here/.test(PAUSED) && /Nothing was done/.test(PAUSED));
  const p2 = await s.call('look', {});
  is('it stays paused, whatever it calls, until the person says something', [PAUSED, ['state']], [p2.content[0].text, h.sent.splice(0)]);
  await sleep(15);
  fs.writeFileSync(turn, '');
  const ok2 = await s.call('click', { name: 'Guardar' });
  is('their next message gives it back: it takes the screen again and goes on', [undefined, ['state', 'watch', 'resolve', 'click']], [ok2.isError, h.sent.splice(0)]);
  s.close();
}
{
  // The hand arrives between reading the target and pressing it: the helper refuses the click.
  const h = scripted({ resolve: () => { h.hand(); return null; } });
  const s = new Screen({ helper: h, check: async () => ({ verdict: 'allow' }), turnFile: path.join(tmp, 'turn2') });
  const r = await s.call('click', { name: 'Guardar' });
  is('a hand that arrives mid-click stops the click and pauses it', [PAUSED, true], [r.content?.[0]?.text, s.pausedAt > 0]);
  s.close();
}
{
  // A helper that started again while the screen was the ghost's was not watching meanwhile.
  let up = true;
  const h = scripted();
  Object.defineProperty(h, 'running', { get: () => up });
  const s = new Screen({ helper: h, check: async () => ({ verdict: 'allow' }), turnFile: path.join(tmp, 'turn3') });
  await s.call('click', { name: 'Guardar' });
  up = false;
  const r = await s.call('click', { name: 'Guardar' });
  is('a helper that restarted mid-request counts as a pause', PAUSED, r.content?.[0]?.text);
  s.close();
}
{
  const fired = [];
  const timers = { setTimeout: (f, ms) => { fired.push({ f, ms }); return fired.length; }, clearTimeout: () => {} };
  const h = scripted();
  const s = new Screen({ helper: h, check: async () => ({ verdict: 'allow' }), releaseMs: 20000, timers });
  await s.call('look', {});
  h.sent.splice(0);
  await fired.at(-1).f();
  is('a screen left alone for 20 s goes back to the person, banner and all', [20000, ['release']], [fired.at(-1).ms, h.sent]);
  await s.call('look', {});
  h.sent.splice(0);
  const d = await s.call('done', {});
  is('done gives it back at once', [['release'], 'The screen is the person\'s again.'], [h.sent, d.content[0].text]);
  s.close();
}
{
  const h = scripted();
  const s = new Screen({ helper: h, check: async () => { throw new Error('ECONNREFUSED'); } });
  const r = await s.call('click', { name: 'Guardar' });
  is('a check that fails is a no: nothing is pressed', [true, false], [r.isError, h.sent.includes('click')]);
  s.close();
}

// ── the ghost's tool, end to end against a stand-in server ────────────────────────────────────
const GD = path.join(tmp, 'ghosts', 'steady-heron');
fs.mkdirSync(path.join(GD, '.claude'), { recursive: true });
fs.writeFileSync(path.join(GD, '.ghost.json'), JSON.stringify({ name: 'Steady Heron', created: 1 }));
const SD = path.join(tmp, 'stub'); fs.mkdirSync(SD);
const asked = [];
let mode = 'guard', guard = {};
const server = http.createServer((req, res) => {
  const parts = [];
  req.on('data', d => parts.push(d));
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {}
    asked.push({ path: req.url, body });
    if (mode === '500') { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end('{"text":"boom"}'); }
    const d = G.screenDecide(body, guard);
    const json = d.verdict === 'allow' ? { verdict: 'allow', text: 'ok' }
      : { verdict: 'hold', reason: `HELD: ${d.acts[0].reasons.join(',')}. Ask the owner.`, hold: 'h1', text: 'held' };
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json));
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const SERVE = path.join(tmp, 'serve.json');
fs.writeFileSync(SERVE, JSON.stringify({ port: server.address().port }));

function mcp(args, env = {}) {
  const p = spawn(process.execPath, [path.join(root, 'mcp/ghost-screen.mjs'), ...args], {
    env: { ...process.env, GHOSTFLEET_SCREEN_HELPER: STUB, STUB_DIR: SD, CLAUDE_FLEET_SOCK: 'fleet-test', CLAUDE_FLEET_SLOT: 'steady-heron', ...env },
    stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let buf = '', seq = 0;
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try { const m = JSON.parse(line); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } } catch {}
    }
  });
  const exited = new Promise(r => p.on('exit', code => r(code)));
  const rpc = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq;
    const timer = setTimeout(() => { waiting.delete(id); resolve({ timeout: true }); }, 20000);
    waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
    p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const call = async (name, a = {}) => (await rpc('tools/call', { name, arguments: a })).result || {};
  return { p, rpc, call, exited, end: () => p.stdin.end() };
}
const text = (r) => (r.content || []).filter(c => c.type === 'text').map(c => c.text).join(' ');
const clicks = () => ops(SD).filter(o => o.op === 'click');
{
  const m = mcp(['--dir', GD, '--serve', SERVE]);
  const init = await m.rpc('initialize', { protocolVersion: '2025-06-18' });
  is('the tool answers initialize as an MCP server named ghost-screen', 'ghost-screen', init.result?.serverInfo?.name);
  const list = await m.rpc('tools/list');
  is('it offers windows, focus, look, tree, click, type and done', ['windows', 'focus', 'look', 'tree', 'click', 'type', 'done'],
     (list.result?.tools || []).map(t => t.name));

  const look = await m.call('look', {});
  is('look answers with the picture', 'image', look.content?.[0]?.type);
  is('… and keeps it in the ghost\'s own folder, where it can Read it', true, fs.existsSync(path.join(GD, '.screen', 'look-0001.png')));
  is('the banner carries the ghost\'s name', 'Steady Heron', ops(SD).find(o => o.op === 'watch')?.name);
  is('every call is asked first, with the ghost\'s folder and who is asking', ['/api/ghosts/screen-check', GD, { sock: 'fleet-test', slot: 'steady-heron' }],
     [asked[0]?.path, asked[0]?.body?.dir, asked[0]?.body?.by]);

  const tree = await m.call('tree', {});
  is('tree lists the fields and buttons by name, with the unnamed one said to have none', true,
     ['Edit "Cliente"', 'Edit "Clave" [password', 'Button "Guardar"', 'Button "Emitir"', 'Button (no name)'].every(s => text(tree).includes(s)));

  const g1 = await m.call('click', { name: 'Guardar' });
  is('a click on Guardar is done', 'Clicked "Guardar" in "Stand-in invoices". Look again to see what it did.', text(g1));
  is('… at the centre of what was read there, and only if the same thing is still there', { x: 191, y: 308, expect: '42.4', handle: 4242 },
     (({ x, y, expect, handle }) => ({ x, y, expect, handle }))(clicks().at(-1) || {}));
  is('the server was shown what the helper read, not what the ghost asked for', { name: 'Guardar', type: 'Button' },
     (({ name, type }) => ({ name, type }))(asked.at(-1).body.target || {}));

  const before = clicks().length;
  const e1 = await m.call('click', { name: 'Emitir' });
  is('a click on Emitir is held, and the ghost is told why', [true, true], [e1.isError === true, /^HELD: issue/.test(text(e1))]);
  is('… and the helper never hears of it', before, clicks().length);

  const u1 = await m.call('click', { x: 439, y: 308 });
  is('a click at a point on something with no name is held as unknown', [true, true, ''], [u1.isError === true, /^HELD: unknown/.test(text(u1)), asked.at(-1).body.target?.name]);
  is('… and nothing is pressed', before, clicks().length);

  guard = { screen: { issue: false } };
  const e2 = await m.call('click', { name: 'Emitir' });
  is('with the issue switch off, Emitir is clicked', [undefined, before + 1], [e2.isError, clicks().length]);
  guard = {};

  const said = 'Acme "Norte" Ñandú \\ 5\n';
  const t1 = await m.call('type', { text: said });
  is('typed text reaches the field exactly, with what it says shown to the server', [said, said],
     [ops(SD).filter(o => o.op === 'type').at(-1)?.text, asked.at(-1).body.text]);
  fs.writeFileSync(path.join(SD, 'focus'), 'Clave');
  await m.call('type', { text: 's3cr3t!' });
  is('into a password field the server is told its length and never the text', [false, 7, 's3cr3t!'],
     ['text' in asked.at(-1).body, asked.at(-1).body.length, ops(SD).filter(o => o.op === 'type').at(-1)?.text]);
  fs.writeFileSync(path.join(SD, 'focus'), 'Monto');
  const types = ops(SD).filter(o => o.op === 'type').length;
  const en = await m.call('type', { text: '10', keys: ['enter'] });
  is('Enter in a field is held, and nothing is typed', [true, types], [/^HELD: unknown/.test(text(en)), ops(SD).filter(o => o.op === 'type').length]);
  is('a type call that was allowed says what it did', true, /Typed \d+ characters into "Cliente"/.test(text(t1)));

  fs.writeFileSync(path.join(SD, 'hand'), '');
  const c0 = clicks().length;
  const p1 = await m.call('click', { name: 'Guardar' });
  is('a person\'s own move pauses the ghost: "paused: the person took the screen"', [true, c0], [text(p1).startsWith('paused: the person took the screen'), clicks().length]);
  const p2 = await m.call('click', { name: 'Guardar' });
  is('… and it stays paused on the next call, which presses nothing', [true, c0], [text(p2).startsWith('paused:'), clicks().length]);
  const watches = ops(SD).filter(o => o.op === 'watch').length;
  await sleep(15);
  fs.writeFileSync(TURN_FILE(GD), '');
  const r1 = await m.call('click', { name: 'Guardar' });
  is('the person\'s next message resumes it: the screen is taken again and the click is done', [undefined, watches + 1, c0 + 1],
     [r1.isError, ops(SD).filter(o => o.op === 'watch').length, clicks().length]);

  mode = '500';
  const s1 = await m.call('click', { name: 'Guardar' });
  is('a server that errs is a no, and nothing is pressed', [true, c0 + 1], [/could not ask/.test(text(s1)), clicks().length]);
  mode = 'guard';

  const d = await m.call('done', {});
  is('done gives the screen back', [true, 'release'], [/person's again/.test(text(d)), ops(SD).at(-1)?.op]);
  await m.call('look', {});
  m.end();
  const code = await m.exited;
  is('when the session ends the tool releases the screen and exits', [0, 'release'], [code, ops(SD).at(-1)?.op]);
}
{
  const m = mcp(['--dir', GD, '--serve', path.join(tmp, 'no-serve.json')]);
  await m.rpc('initialize', {});
  const before = clicks().length;
  const r = await m.call('click', { name: 'Guardar' });
  is('with fleet-serve not set up, nothing is pressed and the ghost is told', [true, true, before], [r.isError === true, /could not ask/.test(text(r)), clicks().length]);
  m.end(); await m.exited;
}
{
  const m = mcp(['--serve', SERVE]);
  await m.rpc('initialize', {});
  const r = await m.call('look', {});
  is('a tool started without its ghost\'s folder refuses', true, r.isError === true && /folder/.test(text(r)));
  m.end(); await m.exited;
}
if (isWsl()) na('off Windows, the tool says there is no screen', 'this is WSL, which has a Windows screen');
else {
  const m = mcp(['--dir', GD, '--serve', SERVE], { GHOSTFLEET_SCREEN_HELPER: '' });
  await m.rpc('initialize', {});
  const r = await m.call('look', {});
  is('off Windows, the tool says there is no screen', true, r.isError === true && /no Windows screen/.test(text(r)));
  m.end(); await m.exited;
}

server.close();
fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(`${rows.join('\n')}\n`);
