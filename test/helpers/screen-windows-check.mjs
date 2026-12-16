#!/usr/bin/env node
// test/helpers/screen-windows-check.mjs — a ghost's screen on a real Windows desktop: the helper
// (lib/screen/) compiled from Windows' own parts, driving a stand-in app (screen-standin.ps1) through
// the same Screen a ghost's tool uses (lib/ghost-screen.mjs), every press asked of the guard's own
// screenDecide (lib/ghost-guard.mjs) in this process instead of through the server.
//
// Run by .github/workflows/screen-windows.yml on windows-latest. test/helpers/ghost-screen-check.mjs
// is the same path off Windows, against a stub; this is the half a stub cannot be.
//
// THE GHOST WORKS BEHIND THE PERSON'S WINDOW. A second window (the stand-in's -Cover) sits over the
// app and keeps the foreground, the way the person's own work would. Every background row asserts it
// is still in front and that the cursor has not moved; one that read only "it worked" would pass on a
// helper that quietly brought the app forward and clicked it with the mouse.
//
// EVERY ROW IS NAMED BEFORE ANYTHING RUNS, and one that never ran is NOT RUN, which fails the job
// like a failure does. A desktop that is not there (no one signed in, a helper that does not
// compile) would otherwise end the run early with nothing red in it.
//
// What a runner cannot be is a person: no hand can be made in software, since anything software
// sends carries the injected flag the hook goes by. The rows about the person hand the hook's own
// procedure a record without that flag (the helper's `simulate`, -SelfTest only), and everything the
// ghost itself sends goes through Windows' real hook chain.
//
// Prints one line per row, appends a table to $GITHUB_STEP_SUMMARY when it is set, keeps the looks in
// $SCREEN_ARTIFACTS, and exits 1 on any row that failed or never ran.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const S = await import(pathToFileURL(path.join(ROOT, 'lib/ghost-screen.mjs')).href);
const GG = await import(pathToFileURL(path.join(ROOT, 'lib/ghost-guard.mjs')).href);

const R = {
  hello: 'the helper compiles from Windows\' own parts and starts, in its self-test mode, speaking the background protocol',
  desktop: 'this runner has a desktop a person could be signed in at',
  open: 'the stand-in app is open, by its title',
  cover: 'the person\'s window covers the app and has the foreground',
  banner: 'working in the background: the banner says who, and that it is in the background; the person\'s mouse is not taken',
  lookSize: 'look at the covered app: a PNG of exactly its size, and the person\'s window stays in front',
  lookDrawn: 'look at the covered app: it is the app, drawn by itself, not the flat colour in front of it',
  whole: 'the whole screen is refused in the background, by the ghost\'s side and by the helper',
  tree: 'tree: the fields and buttons by name, the password field marked, the button with no text as one with no name, not by the label Windows lends it',
  typed: 'typed into Cliente and Monto in the background, by name: each allowed, each into the field the guard was shown',
  password: 'typed into Clave: the guard is told how long, never what, and the helper gets it to type',
  saved: 'Guardar in the background: it writes what the fields say (accents intact, the password only by its length), by its own default action and not by Invoke, and the answer says which way',
  untouched: 'through all of it the person\'s window kept the foreground and the cursor never moved',
  emitHeld: 'Emitir is held as one that issues: the ghost is told, nothing is pressed in any way, nothing is written',
  emitOff: 'with Issues switched off, Emitir is pressed and it runs',
  blankHeld: 'the button with no name, by a point of the covered look, is held as unknown, and nothing is written',
  blankOff: 'with Unknown switched off, the same point is pressed and it runs',
  unclear: 'Marcar takes only a real mouse: every way in the background is tried, the message arrives and does nothing, and the ghost is told so',
  asks: '… then the ghost asks for the person\'s mouse and keyboard, and until the owner answers nothing is pressed with them',
  once: 'allowed once, Marcar is clicked with the person\'s mouse: it runs, the audit says foreground, and the cursor goes back where it was',
  foreBanner: 'with the person\'s mouse: the banner says so and that Esc stops it, and the Esc safety was proved by the ghost\'s own mouse and key',
  injected: 'an injected Esc handed to the hook does not stop it',
  fight: 'a move of the person\'s mouse does not stop it: it is counted, and the banner turns to the alert',
  escape: 'a physical Esc stops it: paused, by Esc, and the banner says the screen is the person\'s',
  pausedCall: 'paused, the next press is not made in any way: the ghost is told to stop, and nothing is written',
  pausedHelper: 'paused, the helper itself refuses a press in the background and with the mouse, whatever its caller does',
  resume: 'still paused on the next call, until the person\'s next message; then it goes on in the background, the Allow once gone',
  bgEsc: 'in the background the person\'s Esc is theirs: nothing stops',
  minimized: 'a minimized app is opened again behind the others, not brought to the front',
  typing: 'while the person types the helper types nothing and says how long to wait; 1.5 s after their last key it types',
  done: 'done: the screen is the person\'s again, and the banner is gone',
  exit: 'closing its stdin ends the helper, and its hooks with it',
};
const ROWS = Object.values(R);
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
const TITLE = 'Stand-in invoices', COVER = 'Stand-in cover';
const SAVED = 'cliente=Compañía Acme Norte;monto=120.50;clave=7';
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
const near = (a, b) => !!a && !!b && Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;

let app = null, cover = null, real = null, exitCode = null;
const hardStop = setTimeout(() => { report('it did not finish in 10 minutes'); }, 10 * 60000);
const standin = (extra) => spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
  path.join(ROOT, 'test/helpers/screen-standin.ps1'), '-Out', OUT, ...extra], { stdio: ['ignore', 'pipe', 'pipe'] });

async function main() {
  if (process.platform !== 'win32') return 'this check runs on Windows only';

  // ── the stand-in app ──
  // Not windowsHide: a process started hidden has its FIRST ShowWindow made hidden whatever it asks
  // for, and in a console program that is the form's. Its Shown event still fires, and its window is
  // in no list and under no point. Measured on this runner: ready, and "no window's title has it".
  app = standin([]);
  let appErr = '';
  app.stderr.on('data', d => { appErr += d; });
  const ready = await until(() => file('ready.txt'), 60000);

  // ── the helper, through the same command line and protocol a ghost's tool uses ──
  const cmd = S.helperCommand({ platform: 'win32', selfTest: true });
  real = new S.Helper(cmd, { timeoutMs: 30000, startMs: 120000 });
  const ops = [];
  const helper = { get running() { return real.running; }, request: (op, args = {}, o) => { ops.push({ op, ...args }); return real.request(op, args, o); }, close: () => real.close() };
  const h = await helper.request('hello');
  is(R.hello, [true, true, 2, true], [h.ok, h.selfTest, h.version, h.background]);
  if (!h.ok) return `the helper did not start: ${h.text}${real.err ? ` / ${real.err.trim().slice(-600)}` : ''}`;
  is(R.desktop, [true, true], [h.interactive, h.monitors >= 1]);
  if (!h.interactive) return 'no one is signed in at this runner\'s desktop';
  if (!ready) return `the stand-in app did not open: ${appErr.trim().slice(-600)}`;

  // ── the guard, as the server would ask it; the owner's answer to `hands` as a row sets it ──
  let guard = {}, owner = null;
  const asked = [], dids = [];
  const check = (req) => {
    if (req.did) { dids.push(req); return { verdict: 'allow' }; }
    const d = GG.screenDecide(req, guard);
    const reasons = d.acts?.[0]?.reasons || [];
    asked.push({ req, verdict: d.verdict, reasons });
    if (d.verdict === 'allow') return { verdict: 'allow', ...(req.action === 'hands' ? { by: 'always' } : {}) };
    if (req.action === 'hands' && owner) { const by = owner; owner = null; return { verdict: 'allow', by }; }
    return { verdict: 'hold', reason: `held (${reasons.join(', ')}): nothing was done` };
  };
  const screen = new S.Screen({ helper, check, name: 'Steady Heron', turnFile: TURN, shots: SHOTS });
  const call = (tool, args) => screen.call(tool, args);
  const opsSince = (n, ...names) => ops.slice(n).filter(o => names.includes(o.op));
  const state = () => helper.request('state');

  const wins = await call('windows', {});
  is(R.open, [false, true], [!!wins.isError, text(wins).includes(`"${TITLE}" (powershell`)]);
  const raw = await helper.request('windows');
  const w = (raw.windows || []).find(x => x.title === TITLE) || {};

  // ── the person's window, over the app ──
  cover = standin(['-Cover']);
  const coverReady = await until(() => file('cover-ready.txt'), 60000);
  if (!coverReady) return 'the covering window did not open';
  await wait(500);
  const cw = ((await helper.request('windows')).windows || []).find(x => x.title === COVER) || {};
  const centre = [w.rect[0] + Math.round(w.rect[2] / 2), w.rect[1] + Math.round(w.rect[3] / 2)];
  const onTop = await helper.request('resolve', { x: centre[0], y: centre[1] });
  const st0 = await state();
  is(R.cover, [true, COVER], [!!cw.handle && st0.foreground === cw.handle, onTop.window?.title], JSON.stringify({ foreground: st0.foreground, cover: cw.handle, app: w.handle }));
  const cursor0 = st0.cursor;
  const untouched = [];
  const fgs = [];
  const mark = async (what) => { const s = await state(); fgs.push(s.foreground); untouched.push({ what, front: s.foreground === cw.handle, cursor: near(s.cursor, cursor0) }); };

  // ── look, covered ──
  const lw = await call('look', { window: TITLE });
  const p1 = png(lw.content?.[0]?.data);
  const st1 = await state();
  is(R.banner, ['background', 'Steady Heron is working in the background in Stand-in invoices', false],
     [st1.mode, st1.banner, opsSince(0, 'watch').some(o => o.mode === 'foreground')]);
  is(R.lookSize, [false, true, fit(w.rect?.[2] || 0, w.rect?.[3] || 0), true, cw.handle],
     [!!lw.isError, p1.png, [p1.width, p1.height], text(lw).includes(`${p1.width}×${p1.height}`), st1.foreground]);
  is(R.lookDrawn, [true, true], [p1.bytes > 1000, p1.distinct > 16], JSON.stringify(p1));
  await mark('look');
  const whole = await call('look', {});
  const wholeRaw = await helper.request('look', { whole: true });
  is(R.whole, [true, true, false, 'not-foreground'], [!!whole.isError, /say which window/.test(text(whole)), wholeRaw.ok, wholeRaw.error]);

  // ── tree ──
  const tr = await call('tree', { window: TITLE });
  const tt = text(tr);
  fs.writeFileSync(path.join(SHOTS, 'tree.txt'), `${tt}\n`);
  is(R.tree, [false, true, true, true, true, true, true],
     [!!tr.isError, tt.includes('Edit "Cliente"'), tt.includes('Edit "Monto"'), /Edit "Clave" \[password/.test(tt),
      tt.includes('Button "Guardar"'), tt.includes('Button "Emitir"'), tt.includes('Button (no name)')], tt);

  // ── type in the background, then Guardar ──
  const n0 = ops.length;
  const t1 = await call('type', { automationId: 'txtCliente', window: TITLE, text: 'Compañía Acme Norte' });
  const t2 = await call('type', { automationId: 'txtMonto', window: TITLE, text: '120.50' });
  is(R.typed, [false, false, true, true, []],
     [!!t1.isError, !!t2.isError, /into "Cliente" in "Stand-in invoices" in the background/.test(text(t1)), /into "Monto".* in the background/.test(text(t2)),
      opsSince(n0, 'click', 'type')], `${text(t1)} / ${text(t2)}`);
  await mark('typing');
  const n1 = ops.length;
  const t3 = await call('type', { automationId: 'txtClave', window: TITLE, text: 's3cr3t!' });
  const pwAsk = [...asked].reverse().find(x => x.req.action === 'type')?.req || {};
  is(R.password, [false, false, 7, true, 7],
     [!!t3.isError, 'text' in pwAsk, pwAsk.length, pwAsk.target?.password, (opsSince(n1, 'bg')[0]?.text || '').length], text(t3));
  await mark('password');
  gone('saved.txt');
  const n2 = ops.length;
  const g = await call('click', { name: 'Guardar', window: TITLE });
  // Invoke is asked first and passed over: on a WinForms button Windows' own provider sets the focus
  // to do it, which brought the app to the front. Its default action, asked of its window, does not.
  is(R.saved, [false, SAVED, true, 'background', [], ['invoke', 'toggle', 'expand', 'select', 'default']],
     [!!g.isError, (await until(() => file('saved.txt'))) || `${text(g)} / nothing written`, /in the background, by pattern LegacyIAccessible\.DoDefaultAction/.test(text(g)),
      dids.at(-1)?.did?.way, opsSince(n2, 'click', 'type'), opsSince(n2, 'bg').map(o => o.route)], text(g));
  await mark('Guardar');
  is(R.untouched, untouched.map(u => ({ what: u.what, front: true, cursor: true })), untouched, JSON.stringify({ foreground: fgs, cover: cw.handle, app: w.handle }));

  // ── Emitir: held, then allowed with the switch off ──
  const n3 = ops.length;
  const e1 = await call('click', { name: 'Emitir', window: TITLE });
  await wait(1500);
  is(R.emitHeld, [true, ['issue'], [], null],
     [!!e1.isError && /held/.test(text(e1)), asked.at(-1)?.reasons, opsSince(n3, 'bg', 'click', 'type'), file('emitted.txt')]);
  guard = { screen: { issue: false } };
  const e2 = await call('click', { name: 'Emitir', window: TITLE });
  is(R.emitOff, [false, 'emitted'], [!!e2.isError, (await until(() => file('emitted.txt'))) || text(e2)]);
  guard = {};

  // ── the button with no name, by a point of the covered look ──
  await call('look', { window: TITLE });
  const tree = await helper.request('tree', { window: TITLE });
  const blank = (tree.elements || []).find(e => e.type === 'Button' && !e.name && e.rect);
  const at = blank ? screen.toLook(blank.rect[0] + blank.rect[2] / 2, blank.rect[1] + blank.rect[3] / 2) : [0, 0];
  const n4 = ops.length;
  const u1 = await call('click', { x: at[0], y: at[1] });
  await wait(1500);
  is(R.blankHeld, [true, true, ['unknown'], [], null],
     [!!blank, !!u1.isError && /held/.test(text(u1)), asked.at(-1)?.reasons, opsSince(n4, 'bg', 'click', 'type'), file('unnamed.txt')],
     JSON.stringify((tree.elements || []).filter(e => e.depth > 0).map(e => [e.type, e.name, e.help, e.automationId, e.className, e.rect])));
  guard = { screen: { unknown: false } };
  const u2 = await call('click', { x: at[0], y: at[1] });
  is(R.blankOff, [false, 'unnamed'], [!!u2.isError, (await until(() => file('unnamed.txt'))) || text(u2)]);
  guard = {};

  // ── minimized ──
  // Here, before anything has used the person's mouse: the person's window has the foreground, which
  // is what "behind the others" is measured against, and the row reads that first. Once the ghost has
  // pressed with their mouse (Marcar, below) the app is in front because the person let it be, and on
  // this runner a window that minimizes itself while it has the foreground keeps it: measured, the
  // foreground was the app before the restore, after ShowWindow and after SetWindowPos alike.
  const stMin = await state();
  const mn = await call('click', { name: 'Minimizar', window: TITLE });
  const isMin = await until(async () => ((await helper.request('windows')).windows || []).find(x => x.title === TITLE)?.minimized === true, 3000);
  const lm = await call('look', { window: TITLE });
  const after = ((await helper.request('windows')).windows || []).find(x => x.title === TITLE) || {};
  const st4 = await state();
  is(R.minimized, [true, false, true, true, false, false],
     [stMin.foreground === cw.handle, !!mn.isError, !!isMin, /it was minimized: it is now open behind the others/.test(text(lm)), after.minimized, st4.foreground === w.handle],
     `${text(lm)} / ${JSON.stringify({ before: stMin.foreground, after: st4.foreground, cover: cw.handle, app: w.handle })}`);

  // ── Marcar: nothing in the background can press it, so the ghost asks ──
  const n5 = ops.length;
  let mk = await call('click', { name: 'Marcar', window: TITLE });
  const first = text(mk);
  for (let i = 0; i < 8 && !mk.isError && /nothingHappened: true/.test(text(mk)); i++) mk = await call('click', { name: 'Marcar', window: TITLE, nothingHappened: true });
  const routes = opsSince(n5, 'bg').map(o => o.route);
  is(R.unclear, [true, true, true, null],
     [routes.at(-1) === 'mouse', /nothing in the window changed that could be read/.test(first), !!file('posted.txt'), file('marked.txt')], `${routes.join(',')} / ${first}`);
  is(R.asks, [true, 'hands', [], null, false],
     [!!mk.isError, asked.at(-1)?.req.action, opsSince(n5, 'click', 'type'), file('marked.txt'), opsSince(n5, 'watch').some(o => o.mode === 'foreground')], text(mk));
  owner = 'once';
  const before = (await state()).cursor;
  const n6 = ops.length;
  const mk2 = await call('click', { name: 'Marcar', window: TITLE, nothingHappened: true });
  const st2 = await state();
  is(R.once, [false, 'marked', 1, { way: 'foreground', by: 'once' }, true, true],
     [!!mk2.isError, (await until(() => file('marked.txt'))) || text(mk2), opsSince(n6, 'click').length,
      (({ way, by }) => ({ way, by }))(dids.at(-1)?.did || {}), /with the person's mouse and keyboard \(allowed once by the owner\)/.test(text(mk2)), near(st2.cursor, before)],
     JSON.stringify({ said: text(mk2), before, after: st2.cursor }));
  is(R.foreBanner, ['foreground', 'Steady Heron is using your mouse and keyboard in Stand-in invoices — Esc stops it', true, true, true],
     [st2.mode, st2.banner, st2.hook, st2.oursMouse > 0, st2.oursKey > 0]);

  // ── the person's hand and their Esc, with their mouse in use ──
  const sInj = await helper.request('simulate', { device: 'keyboard', vk: 0x1B, injected: true });
  is(R.injected, [true, false, 'foreground'], [sInj.ok, sInj.paused, sInj.mode]);
  const sMove = await helper.request('simulate', { device: 'mouse', injected: false, x: 300, y: 300 });
  is(R.fight, [true, false, true, 'Steady Heron is using your mouse — Esc to stop it', true],
     [sMove.ok, sMove.paused, sMove.fought > st2.fought, sMove.banner, sMove.alert]);
  const sEsc = await helper.request('simulate', { device: 'keyboard', vk: 0x1B, injected: false });
  is(R.escape, [true, true, 'escape', 'stopped', 'Stopped — the screen is yours'], [sEsc.ok, sEsc.paused, sEsc.pausedBy, sEsc.mode, sEsc.banner]);
  gone('saved.txt');
  const n7 = ops.length;
  const pz = await call('click', { name: 'Guardar', window: TITLE });
  await wait(1000);
  is(R.pausedCall, [true, S.PAUSED, [], null], [!!pz.isError, text(pz), opsSince(n7, 'bg', 'click', 'type'), file('saved.txt')]);
  const guardar = await helper.request('resolve', { name: 'Guardar', window: TITLE });
  const direct = await helper.request('click', { x: guardar.point?.[0], y: guardar.point?.[1], expect: guardar.target?.runtimeId });
  // The way that does press Guardar in the background (its default action), so a pause that let it
  // through would write the file.
  const directBg = await helper.request('bg', { route: 'default', expect: guardar.target?.runtimeId, handle: w.handle });
  await wait(1000);
  is(R.pausedHelper, [false, 'paused', false, 'paused', null], [direct.ok, direct.error, directBg.ok, directBg.error, file('saved.txt')]);
  const pz2 = await call('click', { name: 'Guardar', window: TITLE });
  await wait(50);
  fs.writeFileSync(TURN, '');
  const back = await call('click', { name: 'Guardar', window: TITLE });
  const st3 = await state();
  is(R.resume, [S.PAUSED, false, SAVED, 'background', false],
     [text(pz2), !!back.isError, (await until(() => file('saved.txt'))) || text(back), st3.mode, st3.paused]);

  // ── in the background, the person's Esc is theirs ──
  const sEsc2 = await helper.request('simulate', { device: 'keyboard', vk: 0x1B, injected: false });
  is(R.bgEsc, [true, false, 'background'], [sEsc2.ok, sEsc2.paused, sEsc2.mode]);

  // ── the person typing while the ghost types with their keyboard ──
  const monto = await helper.request('resolve', { automationId: 'txtMonto', window: TITLE });
  await helper.request('watch', { name: 'Steady Heron', mode: 'foreground', where: TITLE });
  // Nothing typed, to bring the app forward and focus the field first: what is measured next is the
  // wait for the person, not how long Windows takes to switch windows.
  await helper.request('type', { text: '', expect: monto.target?.runtimeId, handle: w.handle, quietMs: S.QUIET_MS });
  await helper.request('simulate', { device: 'keyboard', vk: 0x41, injected: false });
  const ty1 = await helper.request('type', { text: '7', expect: monto.target?.runtimeId, handle: w.handle, quietMs: S.QUIET_MS });
  await wait(1600);
  const ty2 = await helper.request('type', { text: '7', expect: monto.target?.runtimeId, handle: w.handle, quietMs: S.QUIET_MS });
  is(R.typing, [false, 'typing', 0, true, true, 1], [ty1.ok, ty1.error, ty1.sent, ty1.waitMs > 0 && ty1.waitMs <= 1500, ty2.ok, ty2.typed], JSON.stringify({ ty1, ty2 }));

  // ── done, and the end of a session ──
  const dn = await call('done', {});
  const st5 = await state();
  is(R.done, [false, false, ''], [!!dn.isError, st5.watching, st5.banner]);
  const proc = real.proc;
  const ended = new Promise(r => { if (proc.exitCode !== null) r(proc.exitCode); else proc.once('exit', (c) => r(c)); });
  real.close();
  exitCode = await Promise.race([ended, wait(10000).then(() => 'still running after 10 s')]);
  is(R.exit, 0, exitCode);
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
  for (const p of [app, cover]) { try { if (p && p.exitCode === null) p.kill(); } catch {} }
  process.exitCode = bad ? 1 : 0;
  setTimeout(() => process.exit(bad ? 1 : 0), 4000).unref();
}

main().then((stopped) => report(stopped), (e) => report(`${e.stack || e}`));
