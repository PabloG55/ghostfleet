#!/usr/bin/env node
// test/helpers/screen-helper-stub.mjs — a stand-in for the Windows half of a ghost's screen
// (lib/screen/ghost-screen.ps1), for test/helpers/ghost-screen-check.mjs on a runner with no Windows.
//
// It answers the helper's own JSON lines with a fixed app: a window "Stand-in invoices" holding the
// fields Cliente, Monto and Clave (a password field) and the buttons Guardar, Emitir and one with no
// name. It never touches a screen. What it is for is what the real helper cannot show off Windows:
// the exact command line it was started with, each line exactly as it arrived on stdin, and which
// operations the ghost's side really sent (a click that was held must never reach here).
//
// Everything it learns goes into $STUB_DIR: argv.json (its argv and cwd), lines.txt (every stdin line
// as received), ops.jsonl (each request, parsed). Files in $STUB_DIR stand in for the person and the
// app, each read by the next request, as the real hook and the real app would be:
//   hand        a move of the person's own mouse: with their mouse in use (`watch` foreground) it is
//               fought, counted, and nothing stops; in the background it is nothing to the ghost.
//   esc         the person's Esc: with their mouse in use, everything is paused until `watch` again;
//               in the background it is theirs, and nothing stops.
//   keys        the person typing: the next foreground `type` sends half its text and answers
//               `typing`, as many times as the number in the file (1 when empty).
//   routes.json what each way in the background does to each thing, by name or runtime id:
//               {"Guardar": {"invoke": "unclear"}}. A named button's Invoke works, a field's Value
//               and its keys work, and the button with no name offers nothing (it is drawn by its
//               owner and only takes a real mouse): every other way answers `none`.
//   focus       names the field that has the focus (Cliente when absent).
//   no-grant    this start of the helper is refused by macOS: `hello` answers as the Mac's own does then,
//               in its own words, for as long as this process lives. Read once, as it starts.
//
// Copied to a folder named powershell.exe's way, it is also the program the WSL hop starts.
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.STUB_DIR;
const put = (f, s) => { if (DIR) fs.appendFileSync(path.join(DIR, f), s); };
if (DIR) fs.writeFileSync(path.join(DIR, 'argv.json'), JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));

const ascii = (v) => JSON.stringify(v).replace(/[\u007f-￿]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const WINDOW = { title: 'Stand-in invoices', process: 'powershell', handle: 4242 };
const ELEMENTS = [
  { name: 'Cliente', type: 'Edit', automationId: 'txtCliente', editable: true, runtimeId: '42.1', rect: [220, 160, 290, 24] },
  { name: 'Monto', type: 'Edit', automationId: 'txtMonto', editable: true, runtimeId: '42.2', rect: [220, 196, 290, 24] },
  { name: 'Clave', type: 'Edit', automationId: 'txtClave', editable: true, password: true, runtimeId: '42.3', rect: [220, 232, 290, 24] },
  { name: 'Guardar', type: 'Button', automationId: '', runtimeId: '42.4', rect: [136, 290, 110, 36] },
  { name: 'Emitir', type: 'Button', automationId: '', runtimeId: '42.5', rect: [260, 290, 110, 36] },
  { name: '', type: 'Button', automationId: '', runtimeId: '42.6', rect: [384, 290, 110, 36] },
].map(e => ({ help: '', enabled: true, password: false, offscreen: false, ...e }));
const centre = (e) => [e.rect[0] + e.rect[2] / 2, e.rect[1] + e.rect[3] / 2];
// A 1x1 PNG: look's answer carries a picture, and what is in it is not the point here.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

const has = (f) => DIR && fs.existsSync(path.join(DIR, f));
const take = (f) => { if (!has(f)) return null; const s = fs.readFileSync(path.join(DIR, f), 'utf8'); fs.rmSync(path.join(DIR, f), { force: true }); return s; };
const DEFAULT_ROUTES = (e) => (e.type === 'Button' && e.name ? { invoke: 'done' } : e.type === 'Edit' ? { value: 'done', settext: 'done', keys: 'done' } : {});
function routeOf(e, route) {
  let custom = {};
  try { custom = has('routes.json') ? JSON.parse(fs.readFileSync(path.join(DIR, 'routes.json'), 'utf8')) : {}; } catch {}
  const mine = { ...DEFAULT_ROUTES(e), ...(custom[e.name] || {}), ...(custom[e.runtimeId] || {}) };
  return mine[route] || 'none';
}
// What macOS told a helper when it started is what it goes on answering, so only a new one is let.
const REFUSED = has('no-grant');
put('starts', `${process.pid}\n`);
// `focused`: the field the person's keyboard last typed into, as the real helper focuses it first.
let watching = false, paused = false, pausedBy = '', mode = '', fought = 0, typing = 0, typedInto = '';
function handle(q) {
  if (take('hand') !== null && watching && mode === 'foreground') fought++;
  if (take('esc') !== null && watching && mode === 'foreground') { paused = true; pausedBy = 'escape'; mode = 'stopped'; }
  const k = take('keys');
  if (k !== null) typing = Number(k.trim()) || 1;
  const stop = () => (paused ? { ok: false, error: 'paused', text: 'the person pressed Esc' } : null);
  switch (q.op) {
    case 'hello': if (REFUSED) return { ok: false, error: 'no-grant', platform: 'mac', accessibility: false, recording: false, disclaimed: true,
      text: 'this Mac has not let ghostfleet\'s screen helper use Accessibility, so nothing in a window can be read or pressed. Nothing was done. Tell the owner in one line: the Edit sheet of this ghost, under Use the screen, says which switch to turn on' };
      return { ok: true, version: 2, background: true, pid: process.pid, selfTest: false, interactive: true, spanish: false };
    case 'echo': return { ok: true, echo: q };
    case 'state': return { ok: true, watching, paused, pausedBy, mode, fought, hook: true };
    case 'watch': watching = true; paused = false; pausedBy = ''; mode = q.mode === 'foreground' ? 'foreground' : 'background'; return { ok: true, name: q.name, mode };
    case 'release': watching = false; mode = ''; return { ok: true };
    case 'windows': return { ok: true, windows: [{ ...WINDOW, minimized: false }], foreground: WINDOW.handle };
    case 'focus': return { ok: true, window: WINDOW, foreground: q.activate === true, restored: false };
    case 'look': return { ok: true, png: PNG, width: 1, height: 1, origin: [0, 0], scale: 1, ...(q.window ? { window: WINDOW } : {}) };
    case 'tree': return { ok: true, window: WINDOW, elements: [{ depth: 0, name: WINDOW.title, type: 'Window' }, ...ELEMENTS.map(e => ({ ...e, depth: 1 }))] };
    case 'resolve': {
      let t;
      if (typeof q.x === 'number') t = ELEMENTS.find(e => q.x >= e.rect[0] && q.x < e.rect[0] + e.rect[2] && q.y >= e.rect[1] && q.y < e.rect[1] + e.rect[3]);
      else t = ELEMENTS.filter(e => e.name && (e.name === q.name || (q.automationId && e.automationId === q.automationId)))[q.index || 0];
      if (!t) return { ok: false, error: 'not-found', text: 'nothing there by that name' };
      return { ok: true, target: t, point: typeof q.x === 'number' ? [q.x, q.y] : centre(t), window: WINDOW };
    }
    case 'focused': {
      const named = DIR && fs.existsSync(path.join(DIR, 'focus')) ? fs.readFileSync(path.join(DIR, 'focus'), 'utf8').trim() : '';
      const want = named || ELEMENTS.find(e => e.runtimeId === typedInto)?.name || 'Cliente';
      return { ok: true, target: ELEMENTS.find(e => e.name === want) || ELEMENTS[0], window: WINDOW };
    }
    // One way in the background, on the thing the ghost was shown (found again by its runtime id).
    case 'bg': {
      if (stop()) return stop();
      const e = ELEMENTS.find(x => x.runtimeId === q.expect);
      if (!e) return { ok: false, error: 'gone', text: 'it is no longer there: look again' };
      const result = routeOf(e, q.route);
      return { ok: true, result, ...(result === 'none' ? { why: 'not offered' } : {}) };
    }
    // The person's own mouse and keyboard: only ever after `watch` foreground.
    case 'click':
      if (stop()) return stop();
      if (mode !== 'foreground') return { ok: false, error: 'not-foreground', text: 'the person\'s mouse was not taken' };
      return { ok: true, fought };
    case 'type': {
      if (stop()) return stop();
      if (mode !== 'foreground') return { ok: false, error: 'not-foreground', text: 'the person\'s keyboard was not taken' };
      typedInto = q.expect || typedInto;
      if (typing > 0) { typing--; return { ok: false, error: 'typing', sent: Math.floor(String(q.text || '').length / 2), keysSent: 0, waitMs: 1500, replaced: q.replace === true, text: 'the person is typing' }; }
      return { ok: true, fought, replaced: q.replace === true };
    }
    case 'die': process.exit(3); break;
    case 'hang': return null;
    default: return { ok: false, error: 'unknown-op', text: `no op ${q.op}` };
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    put('lines.txt', `${line}\n`);
    let q;
    try { q = JSON.parse(line); } catch { continue; }
    put('ops.jsonl', `${JSON.stringify(q)}\n`);
    const a = handle(q);
    if (a) process.stdout.write(`${ascii({ ...a, id: q.id })}\n`);
  }
});
process.stdin.on('end', () => process.exit(0));
