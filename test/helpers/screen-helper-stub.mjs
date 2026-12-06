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
// as received), ops.jsonl (each request, parsed). A file named `hand` in $STUB_DIR is a person's
// own mouse move: the next request finds it, the screen is paused, and only `watch` resumes it, as
// the real hook does. `focus` names the field that has the focus (Cliente when absent).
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

let watching = false, paused = false;
function handle(q) {
  const hand = DIR && fs.existsSync(path.join(DIR, 'hand'));
  if (hand) { fs.rmSync(path.join(DIR, 'hand'), { force: true }); if (watching) paused = true; }
  switch (q.op) {
    case 'hello': return { ok: true, version: 1, pid: process.pid, selfTest: false, interactive: true, spanish: false };
    case 'echo': return { ok: true, echo: q };
    case 'state': return { ok: true, watching, paused, hook: true };
    case 'watch': watching = true; paused = false; return { ok: true, name: q.name };
    case 'release': watching = false; return { ok: true };
    case 'windows': return { ok: true, windows: [{ ...WINDOW, minimized: false }], foreground: WINDOW.handle };
    case 'focus': return { ok: true, window: WINDOW, foreground: true };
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
      const want = DIR && fs.existsSync(path.join(DIR, 'focus')) ? fs.readFileSync(path.join(DIR, 'focus'), 'utf8').trim() : 'Cliente';
      return { ok: true, target: ELEMENTS.find(e => e.name === want) || ELEMENTS[0], window: WINDOW };
    }
    case 'click': case 'type':
      if (paused) return { ok: false, error: 'paused', text: 'the person took the screen' };
      return { ok: true };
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
