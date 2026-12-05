#!/usr/bin/env node
// test/helpers/screen-windows-check.mjs — a ghost's screen on a real Windows desktop: the helper
// (lib/screen/) compiled from Windows' own parts, driving a stand-in app (screen-standin.ps1) through
// the same Screen a ghost's tool uses (lib/ghost-screen.mjs), every press asked of the guard's own
// screenDecide (lib/ghost-guard.mjs) in this process instead of through the server.
//
// Run by .github/workflows/screen-windows.yml on windows-latest. test/helpers/ghost-screen-check.mjs
// is the same path off Windows, against a stub; this is the half a stub cannot be.
//
// EVERY ROW IS NAMED BEFORE ANYTHING RUNS, and one that never ran is NOT RUN, which fails the job
// like a failure does. A desktop that is not there (no one signed in, a helper that does not
// compile) would otherwise end the run early with nothing red in it.
//
// What a runner cannot be is a person: no hand can be made in software, since anything software
// sends carries the injected flag the hook goes by. The pause rows hand the hook's own procedure a
// mouse record without that flag (the helper's `simulate`, -SelfTest only), and everything the
// ghost itself sends goes through Windows' real hook chain.
//
// Prints one line per row, appends a table to $GITHUB_STEP_SUMMARY when it is set, keeps the looks in
// $SCREEN_ARTIFACTS, and exits 1 on any row that failed or never ran.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const S = await import(pathToFileURL(path.join(ROOT, 'lib/ghost-screen.mjs')).href);
const GG = await import(pathToFileURL(path.join(ROOT, 'lib/ghost-guard.mjs')).href);

const ROWS = [
  'the helper compiles from Windows\' own parts and starts, in its self-test mode',
  'this runner has a desktop a person could be signed in at',
  'the stand-in app is open, by its title',
  'taking the screen: the hook is in, and the banner says who is using it and how to stop it',
  'look at a window: a PNG of exactly its size',
  'look at a window: there is something in the picture, not one flat colour',
  'look at the whole screen: a PNG of the screen\'s size',
  'tree: the fields and buttons by name, the password field marked, the button with no text as one with no name, not by the label Windows lends it',
  'typed into Cliente and Monto: each allowed, each into the field the guard was shown',
  'typed into Clave: the guard is told how long, never what, and the helper gets it to type',
  'Guardar: allowed, and it writes what the fields say (accents intact, the password only by its length)',
  'Emitir is held as one that issues: the ghost is told, the helper is never asked to press, nothing is written',
  'with Issues switched off, Emitir is pressed and it runs',
  'the button with no name, by a point of the look, is held as unknown, and nothing is written',
  'with Unknown switched off, the same point is pressed and it runs',
  'the ghost\'s own input never pauses it: its presses reached the hook as injected and as its own',
  'an injected record handed to the hook\'s procedure does not pause it',
  'a record without the injected flag (a hand) pauses it, and the banner says the screen is the person\'s',
  'paused, the next press is not made: the ghost is told to stop, and nothing is written',
  'paused, the helper itself refuses a press, whatever its caller does',
  'still paused on the next call, until the person\'s next message; then it goes on',
  'done: the screen is the person\'s again, and the banner is gone',
  'closing its stdin ends the helper, and its hooks with it',
];
const results = new Map();
// `note`: what a failed row also prints, to say why without another run.
function is(name, want, got, note) {
  if (!ROWS.includes(name)) throw new Error(`a row nobody declared: ${name}`);
  results.set(name, { ok: JSON.stringify(want) === JSON.stringify(got), want, got, note });
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-screen-'));
const OUT = path.join(tmp, 'app');
fs.mkdirSync(OUT);
const SHOTS = process.env.SCREEN_ARTIFACTS || path.join(tmp, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const TURN = path.join(tmp, 'ghost-turn');
const TITLE = 'Stand-in invoices';
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const file = (n) => { try { return fs.readFileSync(path.join(OUT, n), 'utf8'); } catch { return null; } };
const gone = (n) => fs.rmSync(path.join(OUT, n), { force: true });
async function until(f, ms = 5000) { for (let t = 0; t < ms; t += 100) { const v = await f(); if (v) return v; await wait(100); } return f(); }
function png(b64) {
  const b = Buffer.from(b64 || '', 'base64');
  if (b.length < 33 || !b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { png: false, bytes: b.length };
  const idat = [];
  for (let o = 8; o + 8 <= b.length;) { const n = b.readUInt32BE(o), t = b.toString('ascii', o + 4, o + 8); if (t === 'IDAT') idat.push(b.subarray(o + 8, o + 8 + n)); o += 12 + n; }
  let distinct = 0;
  try { distinct = new Set(zlib.inflateSync(Buffer.concat(idat))).size; } catch {}
  return { png: true, width: b.readUInt32BE(16), height: b.readUInt32BE(20), bytes: b.length, distinct };
}
const fit = (w, h, max = 1568) => { const s = Math.min(1, max / Math.max(w, h)); return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]; };
const text = (r) => (r?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');

let app = null, real = null, exitCode = null;
const hardStop = setTimeout(() => { report('it did not finish in 8 minutes'); }, 8 * 60000);

async function main() {
  if (process.platform !== 'win32') return 'this check runs on Windows only';

  // ── the stand-in app ──
  // Not windowsHide: a process started hidden has its FIRST ShowWindow made hidden whatever it asks
  // for, and in a console program that is the form's. Its Shown event still fires, and its window is
  // in no list and under no point. Measured on this runner: ready, and "no window's title has it".
  app = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(ROOT, 'test/helpers/screen-standin.ps1'), '-Out', OUT], { stdio: ['ignore', 'pipe', 'pipe'] });
  let appErr = '';
  app.stderr.on('data', d => { appErr += d; });
  const ready = await until(() => file('ready.txt'), 60000);

  // ── the helper, through the same command line and protocol a ghost's tool uses ──
  const cmd = S.helperCommand({ platform: 'win32', selfTest: true });
  real = new S.Helper(cmd, { timeoutMs: 30000, startMs: 120000 });
  const ops = [];
  const helper = { get running() { return real.running; }, request: (op, args = {}, o) => { ops.push({ op, ...args }); return real.request(op, args, o); }, close: () => real.close() };
  const h = await helper.request('hello');
  is(ROWS[0], [true, true, 1], [h.ok, h.selfTest, h.version]);
  if (!h.ok) return `the helper did not start: ${h.text}${real.err ? ` / ${real.err.trim().slice(-600)}` : ''}`;
  is(ROWS[1], [true, true], [h.interactive, h.monitors >= 1]);
  if (!h.interactive) return 'no one is signed in at this runner\'s desktop';
  if (!ready) return `the stand-in app did not open: ${appErr.trim().slice(-600)}`;

  // ── the guard, as the server would ask it ──
  let guard = {};
  const asked = [];
  const check = (req) => {
    const d = GG.screenDecide(req, guard);
    asked.push({ req, verdict: d.verdict, reasons: d.acts?.[0]?.reasons || [] });
    return d.verdict === 'allow' ? { verdict: 'allow' } : { verdict: 'hold', reason: `held (${(d.acts?.[0]?.reasons || []).join(', ')}): nothing was done` };
  };
  const screen = new S.Screen({ helper, check, name: 'Steady Heron', turnFile: TURN, shots: SHOTS });
  const call = (tool, args) => screen.call(tool, args);
  const opsSince = (n, op) => ops.slice(n).filter(o => o.op === op);

  const wins = await call('windows', {});
  is(ROWS[2], [false, true], [!!wins.isError, text(wins).includes(`"${TITLE}" (powershell`)]);
  const st0 = await helper.request('state');
  is(ROWS[3], [true, true, false, 'Steady Heron is using the screen — move the mouse to stop'], [st0.watching, st0.hook, st0.paused, st0.banner]);

  // ── look ──
  const raw = await helper.request('windows');
  const w = (raw.windows || []).find(x => x.title === TITLE) || {};
  const lw = await call('look', { window: TITLE });
  const p1 = png(lw.content?.[0]?.data);
  is(ROWS[4], [false, true, fit(w.rect?.[2] || 0, w.rect?.[3] || 0), true],
     [!!lw.isError, p1.png, [p1.width, p1.height], text(lw).includes(`${p1.width}×${p1.height}`)]);
  is(ROWS[5], [true, true], [p1.bytes > 1000, p1.distinct > 16]);
  const whole = await call('look', {});
  const p2 = png(whole.content?.[0]?.data);
  is(ROWS[6], [false, true, fit(h.virtual?.[2] || 0, h.virtual?.[3] || 0), true],
     [!!whole.isError, p2.png, [p2.width, p2.height], p2.distinct > 16]);
  // The window's look again, so the points below are the window's.
  await call('look', { window: TITLE });

  // ── tree ──
  const tr = await call('tree', { window: TITLE });
  const tt = text(tr);
  fs.writeFileSync(path.join(SHOTS, 'tree.txt'), `${tt}\n`);
  is(ROWS[7], [false, true, true, true, true, true, true],
     [!!tr.isError, tt.includes('Edit "Cliente"'), tt.includes('Edit "Monto"'), /Edit "Clave" \[password/.test(tt),
      tt.includes('Button "Guardar"'), tt.includes('Button "Emitir"'), tt.includes('Button (no name)')], tt);

  // ── type, then Guardar ──
  const focusTo = (name) => until(async () => (await helper.request('focused')).target?.name === name, 3000);
  const into = async (aid, name, value) => {
    const c = await call('click', { automationId: aid, window: TITLE });
    const f = await focusTo(name);
    const t = await call('type', { text: value });
    return { clicked: !c.isError, focused: !!f, typed: !t.isError, said: text(t) };
  };
  const a1 = await into('txtCliente', 'Cliente', 'Compañía Acme Norte');
  const a2 = await into('txtMonto', 'Monto', '120.50');
  is(ROWS[8], [[true, true, true], [true, true, true], true],
     [[a1.clicked, a1.focused, a1.typed], [a2.clicked, a2.focused, a2.typed], /into "Cliente" in "Stand-in invoices"/.test(a1.said) && /into "Monto"/.test(a2.said)]);
  const n0 = ops.length;
  const a3 = await into('txtClave', 'Clave', 's3cr3t!');
  const pwAsk = [...asked].reverse().find(x => x.req.action === 'type')?.req || {};
  is(ROWS[9], [true, false, 7, true, 7],
     [a3.typed, 'text' in pwAsk, pwAsk.length, pwAsk.target?.password, (opsSince(n0, 'type')[0]?.text || '').length]);
  gone('saved.txt');
  const g = await call('click', { name: 'Guardar', window: TITLE });
  is(ROWS[10], [false, 'cliente=Compañía Acme Norte;monto=120.50;clave=7'],
     [!!g.isError, (await until(() => file('saved.txt'))) || `${text(g)} / nothing written`]);

  // ── Emitir: held, then allowed with the switch off ──
  const n1 = ops.length;
  const e1 = await call('click', { name: 'Emitir', window: TITLE });
  await wait(1500);
  is(ROWS[11], [true, ['issue'], [], null],
     [!!e1.isError && /held/.test(text(e1)), asked.at(-1)?.reasons, opsSince(n1, 'click'), file('emitted.txt')]);
  guard = { screen: { issue: false } };
  const e2 = await call('click', { name: 'Emitir', window: TITLE });
  is(ROWS[12], [false, 'emitted'], [!!e2.isError, (await until(() => file('emitted.txt'))) || text(e2)]);
  guard = {};

  // ── the button with no name, by a point of the look ──
  const tree = await helper.request('tree', { window: TITLE });
  const blank = (tree.elements || []).find(e => e.type === 'Button' && !e.name && e.rect);
  const at = blank ? screen.toLook(blank.rect[0] + blank.rect[2] / 2, blank.rect[1] + blank.rect[3] / 2) : [0, 0];
  const n2 = ops.length;
  const u1 = await call('click', { x: at[0], y: at[1] });
  await wait(1500);
  is(ROWS[13], [true, true, ['unknown'], [], null],
     [!!blank, !!u1.isError && /held/.test(text(u1)), asked.at(-1)?.reasons, opsSince(n2, 'click'), file('unnamed.txt')],
     JSON.stringify((tree.elements || []).filter(e => e.depth > 0).map(e => [e.type, e.name, e.help, e.automationId, e.className, e.rect])));
  guard = { screen: { unknown: false } };
  const u2 = await call('click', { x: at[0], y: at[1] });
  is(ROWS[14], [false, 'unnamed'], [!!u2.isError, (await until(() => file('unnamed.txt'))) || text(u2)]);
  guard = {};

  // ── the person's hand ──
  const st1 = await helper.request('state');
  is(ROWS[15], [false, true, true], [st1.paused, st1.ours > 0, st1.injected >= st1.ours]);
  const sInj = await helper.request('simulate', { injected: true });
  is(ROWS[16], [true, false, true], [sInj.ok, sInj.paused, sInj.injected > st1.injected]);
  const sHand = await helper.request('simulate', { injected: false });
  is(ROWS[17], [true, true, 'mouse', 'Paused — the screen is yours'], [sHand.ok, sHand.paused, sHand.pausedBy, sHand.banner]);
  gone('saved.txt');
  const n3 = ops.length;
  const pz = await call('click', { name: 'Guardar', window: TITLE });
  await wait(1000);
  is(ROWS[18], [true, S.PAUSED, [], null], [!!pz.isError, text(pz), opsSince(n3, 'click'), file('saved.txt')]);
  const guardar = (await helper.request('resolve', { name: 'Guardar', window: TITLE })).point || [0, 0];
  const direct = await helper.request('click', { x: guardar[0], y: guardar[1] });
  await wait(1000);
  is(ROWS[19], [false, 'paused', null], [direct.ok, direct.error, file('saved.txt')]);
  const pz2 = await call('click', { name: 'Guardar', window: TITLE });
  await wait(50);
  fs.writeFileSync(TURN, '');
  const back = await call('click', { name: 'Guardar', window: TITLE });
  is(ROWS[20], [S.PAUSED, false, 'cliente=Compañía Acme Norte;monto=120.50;clave=7'],
     [text(pz2), !!back.isError, (await until(() => file('saved.txt'))) || text(back)]);

  // ── done, and the end of a session ──
  const dn = await call('done', {});
  const st2 = await helper.request('state');
  is(ROWS[21], [false, false, ''], [!!dn.isError, st2.watching, st2.banner]);
  const proc = real.proc;
  const ended = new Promise(r => { if (proc.exitCode !== null) r(proc.exitCode); else proc.once('exit', (c) => r(c)); });
  real.close();
  exitCode = await Promise.race([ended, wait(10000).then(() => 'still running after 10 s')]);
  is(ROWS[22], 0, exitCode);
  return null;
}

let reported = false;
function report(stopped) {
  if (reported) return;
  reported = true;
  clearTimeout(hardStop);
  let bad = 0;
  const lines = [];
  const md = ['| | row |', '|---|---|'];
  for (const name of ROWS) {
    const r = results.get(name);
    const mark = !r ? 'NOT RUN' : r.ok ? 'ok' : 'FAIL';
    if (mark !== 'ok') bad++;
    lines.push(`${mark.padEnd(7)} ${name}`);
    if (r && !r.ok) lines.push(`        want ${JSON.stringify(r.want)}\n        got  ${JSON.stringify(r.got)}${r.note ? `\n        note ${String(r.note).replace(/\n/g, '\n             ')}` : ''}`);
    md.push(`| ${mark === 'ok' ? '✅' : mark === 'FAIL' ? '❌' : '⏹ not run'} | ${name.replace(/\|/g, '\\|')} |`);
  }
  if (stopped) lines.push(`stopped early: ${stopped}`);
  if (real?.err?.trim()) lines.push(`helper stderr: ${real.err.trim().slice(-1500)}`);
  lines.push(`${ROWS.length} rows, ${bad} failed or not run`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### A ghost's screen on Windows\n\n${stopped ? `Stopped early: ${stopped}\n\n` : ''}${md.join('\n')}\n`); } catch {}
  }
  try { real?.close(); } catch {}
  try { if (app && app.exitCode === null) app.kill(); } catch {}
  process.exitCode = bad ? 1 : 0;
  setTimeout(() => process.exit(bad ? 1 : 0), 4000).unref();
}

main().then((stopped) => report(stopped), (e) => report(`${e.stack || e}`));
