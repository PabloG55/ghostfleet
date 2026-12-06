// lib/ghost-screen.mjs — a ghost's hands and eyes on a Windows desktop: the hop to Windows, the
// helper's protocol, and when the screen is the ghost's to use.
//
// The ghost runs in WSL on the PC whose screen it uses, so its tools (mcp/ghost-screen.mjs) cross
// to Windows through WSL's interop: `powershell.exe` started from Linux is a Windows process with
// the person's own desktop, and lib/screen/ghost-screen.ps1 compiles the helper there from
// Windows' own parts. Nothing is installed on either side.
//
// NOTHING THE GHOST SAYS RIDES THE COMMAND LINE. A command line from Linux to a Windows program is
// re-joined into one string and split again by that program's own rules, which are not a shell's:
// a quote or a backslash in a field's text would come out as a different string, or as a second
// argument. So the command line is fixed (helperCommand, and the suite checks it word for word
// against a stub), and every request goes over stdin as a JSON line with each character above
// 0x7e escaped, both ways, so no code page between the two halves can change a name.
//
// WHEN THE SCREEN IS THE GHOST'S (Screen, below). Its first call in a request TAKES the screen: a
// banner goes up and a low-level hook starts listening for a person's own hand. From then on a
// move of the mouse or a key that did not come from the ghost PAUSES it, and every call answers
// "paused" until the person's next message (a turn marker the ghost's UserPromptSubmit hook
// touches, which the ghost cannot write). It is released when it says it is done, or after
// RELEASE_MS without a call, and the banner goes with it.
//
// EVERY CALL IS ASKED FIRST (`check`): the server (lib/ghosts.mjs screenCheck) says whether the
// ghost may use the screen at all, and holds a press on something that issues, sends, deletes or
// voids, or that has no name (lib/ghost-guard.mjs screenDecide). What it is shown is what the
// helper read at the target, and the helper reads it again just before pressing: if something else
// is there by then, nothing is pressed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as spawnChild, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HELPER_SCRIPT = path.join(ROOT, 'lib', 'screen', 'ghost-screen.ps1');
export const WIN_POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
export const RELEASE_MS = 20000;
export const LOOKS_KEPT = 10;

// ── the hop ──────────────────────────────────────────────────────────────────────────────────
export function isWsl(env = process.env, read = (f) => fs.readFileSync(f, 'utf8')) {
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return true;
  try { return /microsoft|wsl/i.test(read('/proc/sys/kernel/osrelease')); } catch { return false; }
}
// powershell.exe as WSL's PATH has it (it carries Windows' own PATH by default), else where
// Windows keeps it: a WSL whose PATH was trimmed of Windows' still has the drive.
export function findPowershell(env = process.env, exists = fs.existsSync) {
  for (const d of String(env.PATH || '').split(':').filter(Boolean)) {
    const f = path.join(d, 'powershell.exe');
    if (exists(f)) return f;
  }
  return exists(WIN_POWERSHELL) ? WIN_POWERSHELL : null;
}
// WHETHER THE SCREEN PATH CAN WORK ON THIS MACHINE, in a word, for the Edit sheet's switch and the
// route that turns it on: 'ok' on Windows itself and in a WSL that can start Windows PowerShell;
// 'no-powershell' in a WSL that cannot; 'not-windows' anywhere else (a Mac, a Linux box, a company
// container). It starts no process, since the ghosts list asks it. GHOSTFLEET_SCREEN_ROOT stands a
// folder in for the machine, as GHOSTFLEET_MEMORY_ROOT does for memory: its
// proc/sys/kernel/osrelease says whether it is WSL, and the powershell.exe under its mnt/c whether
// Windows can be reached. The real machine's environment is not read under it, so a check on a
// Mac can draw the switch as it is on a Windows PC.
export function screenHere({ platform = process.platform, env = process.env, root = env.GHOSTFLEET_SCREEN_ROOT || null,
                             exists = fs.existsSync, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  if (root) {
    let wsl = false;
    try { wsl = /microsoft|wsl/i.test(read(path.join(root, 'proc/sys/kernel/osrelease'))); } catch {}
    if (!wsl) return 'not-windows';
    return exists(path.join(root, WIN_POWERSHELL)) ? 'ok' : 'no-powershell';
  }
  if (platform === 'win32') return 'ok';
  if (platform !== 'linux' || !isWsl(env, read)) return 'not-windows';
  return findPowershell(env, exists) ? 'ok' : 'no-powershell';
}
// A Linux path as Windows names it: wslpath, run with the path as its own argument (never a shell).
export function wslWinPath(p, run = (f, a) => execFileSync(f, a, { encoding: 'utf8', timeout: 10000 })) {
  const out = String(run('wslpath', ['-w', p])).replace(/\r?\n$/, '');
  if (!out || /[\r\n]/.test(out)) throw new Error(`wslpath gave no single path for ${p}`);
  return out;
}
// The fixed command line that starts the helper: { file, args, cwd }, or { error } in words.
export function helperCommand({ platform = process.platform, wsl = null, env = process.env, script = HELPER_SCRIPT, exists = fs.existsSync,
                                 winPath = wslWinPath, selfTest = false } = {}) {
  const tail = ['-Serve', ...(selfTest ? ['-SelfTest'] : [])];
  const head = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];
  if (platform === 'win32') {
    const root = env.SystemRoot || 'C:\\Windows';
    return { file: path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: [...head, script, ...tail], cwd: undefined };
  }
  const inWsl = wsl === null ? platform === 'linux' && isWsl(env) : wsl;
  if (!inWsl) return { error: 'this computer has no Windows screen: the screen tools work on a Windows PC, from its WSL' };
  const ps = findPowershell(env, exists);
  if (!ps) return { error: 'Windows PowerShell is not reachable from WSL here (interop is off, or the C: drive is not mounted)' };
  let win;
  try { win = winPath(script); } catch (e) { return { error: `the helper's path could not be given to Windows: ${e.message}` }; }
  // A Windows program started from a folder inside WSL gets a \\wsl.localhost path as its folder,
  // which some refuse; the C: drive is a folder every one of them takes.
  return { file: ps, args: [...head, win, ...tail], cwd: exists('/mnt/c') ? '/mnt/c' : undefined };
}

// ── the helper's protocol ────────────────────────────────────────────────────────────────────
export const asciiJson = (v) => JSON.stringify(v).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
export class Helper {
  constructor(cmd, { spawn = spawnChild, timeoutMs = 30000, startMs = 90000 } = {}) {
    this.cmd = cmd; this.spawn = spawn; this.timeoutMs = timeoutMs; this.startMs = startMs;
    this.proc = null; this.waiting = new Map(); this.seq = 0; this.err = ''; this.buf = '';
  }
  get running() { return !!this.proc && this.proc.exitCode === null && !this.proc.killed; }
  start() {
    if (this.running) return;
    const p = this.spawn(this.cmd.file, this.cmd.args, { cwd: this.cmd.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc = p;
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        let j = null;
        try { j = JSON.parse(line); } catch { continue; }
        const w = j && this.waiting.get(j.id);
        if (w) { this.waiting.delete(j.id); clearTimeout(w.timer); w.resolve(j); }
      }
    });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d) => { this.err = (this.err + d).slice(-2000); });
    const gone = (why) => {
      for (const [, w] of this.waiting) { clearTimeout(w.timer); w.resolve({ ok: false, error: 'helper-gone', text: `the Windows helper stopped (${why})${this.err.trim() ? `: ${this.err.trim().split('\n').slice(-3).join(' ')}` : ''}` }); }
      this.waiting.clear();
    };
    p.on('exit', (code) => gone(`exit ${code}`));
    p.on('error', (e) => gone(e.message));
    p.stdin.on('error', () => {});
  }
  request(op, args = {}, { timeoutMs = null } = {}) {
    this.start();
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(id); resolve({ ok: false, error: 'timeout', text: `the Windows helper did not answer ${op}` }); },
        timeoutMs ?? (id === 1 ? this.startMs : this.timeoutMs));
      this.waiting.set(id, { resolve, timer });
      try { this.proc.stdin.write(`${asciiJson({ ...args, op, id })}\n`); }
      catch (e) { clearTimeout(timer); this.waiting.delete(id); resolve({ ok: false, error: 'helper-gone', text: e.message }); }
    });
  }
  close() {
    if (!this.proc) return;
    try { this.proc.stdin.end(); } catch {}
    const p = this.proc; this.proc = null;
    setTimeout(() => { if (p.exitCode === null) { try { p.kill(); } catch {} } }, 3000).unref();
  }
}

// ── the screen, as the ghost's tools use it ──────────────────────────────────────────────────
export const PAUSED = 'paused: the person took the screen. Nothing was done. Stop here: say in one short line what you were doing, and end your turn. You can go on after their next message.';
const turnAt = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
const fail = (text) => ({ isError: true, content: [{ type: 'text', text }] });
const say = (text) => ({ content: [{ type: 'text', text }] });
const clip = (s, n) => String(s ?? '').slice(0, n);

// helper: a Helper (or anything with request/close); check(req) → {verdict, reason?, text?};
// turnFile: the marker the person's next message touches; shots: where looks are kept.
export class Screen {
  constructor({ helper, check, name = 'Ghost', turnFile = null, shots = null, now = () => Date.now(), releaseMs = RELEASE_MS, timers = { setTimeout, clearTimeout } }) {
    this.helper = helper; this.check = check; this.name = name; this.turnFile = turnFile; this.shots = shots;
    this.now = now; this.releaseMs = releaseMs; this.timers = timers;
    this.taken = false; this.pausedAt = 0; this.lastLook = null; this.idle = null; this.hello = null; this.lookN = 0;
  }
  async ready() {
    if (this.hello && this.helper.running !== false) return null;
    const h = await this.helper.request('hello');
    if (!h.ok) return h.text || 'the Windows helper did not start';
    if (h.interactive === false) return 'nobody is signed in at this computer\'s screen, so there is nothing to see or press';
    this.hello = h;
    // A helper that started again in the middle of a request was not watching while it was down:
    // nothing says the person did not take the screen then, so it counts as a pause.
    if (this.taken) { this.taken = false; this.pausedAt = this.now(); }
    return null;
  }
  // The screen is the ghost's for this call, or the words that say why not.
  async take() {
    const st = await this.helper.request('state');
    if (st.ok && st.paused && !this.pausedAt) this.pausedAt = this.now();
    if (this.pausedAt) {
      if (!(this.turnFile && turnAt(this.turnFile) > this.pausedAt)) return PAUSED;
      this.pausedAt = 0; this.taken = false;
    }
    if (!this.taken || !st.ok || !st.watching) {
      const w = await this.helper.request('watch', { name: this.name });
      if (!w.ok) return w.error === 'paused' ? PAUSED : w.text || 'the screen could not be taken';
      this.taken = true;
    }
    return null;
  }
  keepAlive() {
    if (this.idle) this.timers.clearTimeout(this.idle);
    this.idle = this.timers.setTimeout(() => { this.idle = null; this.release(); }, this.releaseMs);
    if (this.idle && this.idle.unref) this.idle.unref();
  }
  async release() {
    if (this.idle) { this.timers.clearTimeout(this.idle); this.idle = null; }
    if (!this.taken) return;
    this.taken = false;
    await this.helper.request('release');
  }
  // A helper answer that says the person took the screen while the ghost was at it.
  paused(r) {
    if (r && r.error === 'paused') { this.pausedAt = this.pausedAt || this.now(); this.taken = false; return true; }
    return false;
  }
  async ask(req) {
    let r;
    try { r = await this.check(req); } catch (e) { r = { verdict: 'error', text: e.message }; }
    if (r && r.verdict === 'allow') return null;
    if (r && typeof r.reason === 'string' && r.reason) return r.reason;
    return `Ghostfleet could not ask whether this may be done (${r?.text || 'no answer'}), so nothing was done. Say so in one line and stop.`;
  }
  // Points of the last look, as screen pixels.
  toScreen(x, y) {
    const L = this.lastLook;
    return [Math.round(L.origin[0] + Number(x) / L.scale), Math.round(L.origin[1] + Number(y) / L.scale)];
  }
  toLook(x, y) {
    const L = this.lastLook;
    return [Math.round((Number(x) - L.origin[0]) * L.scale), Math.round((Number(y) - L.origin[1]) * L.scale)];
  }

  async call(tool, args = {}) {
    const a = args && typeof args === 'object' ? args : {};
    if (tool === 'done') { await this.release(); return say('The screen is the person\'s again.'); }
    const notReady = await this.ready();
    if (notReady) return fail(notReady);
    const busy = await this.take();
    if (busy) return fail(busy);
    this.keepAlive();
    const out = await this.run(tool, a);
    return out;
  }

  async run(tool, a) {
    const H = this.helper;
    const window = typeof a.window === 'string' ? clip(a.window, 120) : '';
    if (tool === 'windows') {
      const no = await this.ask({ action: 'windows', target: {}, window: {} });
      if (no) return fail(no);
      const r = await H.request('windows');
      if (!r.ok) return this.paused(r) ? fail(PAUSED) : fail(r.text);
      const lines = r.windows.map(w => `- "${w.title}" (${w.process}${w.minimized ? ', minimized' : ''})${w.handle === r.foreground ? ' — in front' : ''}`);
      return say(lines.length ? `Open windows:\n${lines.join('\n')}` : 'No windows are open.');
    }
    if (tool === 'focus') {
      if (!window) return fail('say which window, by words in its title');
      const no = await this.ask({ action: 'focus', target: {}, window: { title: window } });
      if (no) return fail(no);
      const r = await H.request('focus', { window });
      if (!r.ok) return this.paused(r) ? fail(PAUSED) : fail(r.text);
      return say(`"${r.window.title}" is ${r.foreground ? 'in front' : 'not in front: Windows kept another window there'}.`);
    }
    if (tool === 'look') {
      const no = await this.ask({ action: 'look', target: {}, window: { title: window } });
      if (no) return fail(no);
      const r = await H.request('look', { window, max: 1568 });
      if (!r.ok) return this.paused(r) ? fail(PAUSED) : fail(r.text);
      this.lastLook = { origin: r.origin, scale: r.scale, width: r.width, height: r.height };
      const saved = this.keepLook(r.png);
      return { content: [{ type: 'image', data: r.png, mimeType: 'image/png' },
        { type: 'text', text: `${r.window ? `The window "${r.window.title}"` : 'The whole screen'}, ${r.width}×${r.height}.${saved ? ` Kept at ${saved}.` : ''} A click at a point uses this picture's own x and y.` }] };
    }
    if (tool === 'tree') {
      const no = await this.ask({ action: 'tree', target: {}, window: { title: window } });
      if (no) return fail(no);
      const r = await H.request('tree', { window, depth: Number(a.depth) || 12, max: 300 });
      if (!r.ok) return this.paused(r) ? fail(PAUSED) : fail(r.text);
      const lines = r.elements.filter(e => e.depth > 0).map((e) => {
        const at = e.rect && this.lastLook ? ` at ${this.toLook(e.rect[0] + e.rect[2] / 2, e.rect[1] + e.rect[3] / 2).join(',')}` : '';
        const bits = [e.enabled ? '' : 'disabled', e.password ? 'password' : '', e.automationId ? `id ${e.automationId}` : '', e.value ? `value "${clip(e.value, 60)}"` : ''].filter(Boolean);
        return `${'  '.repeat(Math.max(0, e.depth - 1))}- ${e.type} ${e.name ? `"${e.name}"` : '(no name)'}${bits.length ? ` [${bits.join(', ')}]` : ''}${at}`;
      });
      return say(`In "${r.window.title}" (${r.window.process}):\n${lines.join('\n')}${r.truncated ? '\n… and more: ask for a smaller depth.' : ''}`);
    }
    if (tool === 'click') return this.click(a, window);
    if (tool === 'type') return this.type(a);
    return fail(`no such screen tool: ${tool}`);
  }

  async click(a, window) {
    const H = this.helper;
    const by = {};
    if (Number.isFinite(Number(a.x)) && Number.isFinite(Number(a.y)) && a.x !== undefined && a.y !== undefined) {
      if (!this.lastLook) return fail('look first: a point is a point of your last look');
      [by.x, by.y] = this.toScreen(a.x, a.y);
    } else if (typeof a.name === 'string' && a.name) { by.name = clip(a.name, 120); by.window = window; }
    else if (typeof a.automationId === 'string' && a.automationId) { by.automationId = clip(a.automationId, 80); by.window = window; }
    else return fail('say what to click: its name, its automation id, or a point of your last look');
    if (Number.isInteger(a.index)) by.index = a.index;
    const at = await H.request('resolve', by);
    if (!at.ok) {
      if (this.paused(at)) return fail(PAUSED);
      if (at.error === 'ambiguous' && at.candidates) {
        return fail(`${at.text}:\n${at.candidates.map((c, i) => `${i}: ${c.type} "${c.name}"${c.automationId ? ` (id ${c.automationId})` : ''}`).join('\n')}`);
      }
      return fail(at.text);
    }
    const t = at.target, w = at.window || {};
    const req = { action: 'click', target: { name: t.name, help: t.help || '', type: t.type, automationId: t.automationId },
                  window: { title: w.title || '', process: w.process || '' }, button: a.button === 'right' ? 'right' : 'left', double: a.double === true };
    const no = await this.ask(req);
    if (no) return fail(no);
    if (!t.enabled) return fail(`${t.name ? `"${t.name}"` : 'That'} is disabled, so a click would do nothing.`);
    const r = await H.request('click', { x: at.point[0], y: at.point[1], expect: t.runtimeId, handle: w.handle || 0, button: req.button, double: req.double });
    if (!r.ok) return this.paused(r) ? fail(PAUSED) : fail(r.text);
    return say(`Clicked ${t.name ? `"${t.name}"` : `the ${t.type} with no name`}${w.title ? ` in "${w.title}"` : ''}. Look again to see what it did.`);
  }

  async type(a) {
    const H = this.helper;
    const text = typeof a.text === 'string' ? a.text : '';
    const keys = Array.isArray(a.keys) ? a.keys.filter(k => typeof k === 'string').slice(0, 20) : [];
    if (!text && !keys.length) return fail('say the text to type, or the keys to press');
    if (text.length > 2000) return fail('that is more than 2000 characters at once');
    const f = await H.request('focused');
    if (!f.ok) return this.paused(f) ? fail(PAUSED) : fail(f.text);
    const t = f.target, w = f.window || {};
    // A password field's text goes to Windows only: the server is told how long it is.
    const req = { action: 'type', target: { name: t.name, help: t.help || '', type: t.type, automationId: t.automationId, editable: t.editable === true, password: t.password === true },
                  window: { title: w.title || '', process: w.process || '' }, keys, length: text.length, ...(t.password ? {} : { text }) };
    const no = await this.ask(req);
    if (no) return fail(no);
    const r = await H.request('type', { text, keys, expect: t.runtimeId });
    if (!r.ok) return this.paused(r) ? fail(PAUSED) : fail(r.text);
    const into = t.name ? `"${t.name}"` : `the ${t.type} with no name`;
    return say(`${text ? `Typed ${text.length} characters` : ''}${text && keys.length ? ' and ' : ''}${keys.length ? `pressed ${keys.join(', ')}` : ''} into ${into}${w.title ? ` in "${w.title}"` : ''}.`);
  }

  keepLook(b64) {
    if (!this.shots) return null;
    try {
      fs.mkdirSync(this.shots, { recursive: true });
      const f = path.join(this.shots, `look-${String(++this.lookN).padStart(4, '0')}.png`);
      fs.writeFileSync(f, Buffer.from(b64, 'base64'));
      const all = fs.readdirSync(this.shots).filter(n => /^look-\d+\.png$/.test(n)).sort();
      for (const old of all.slice(0, Math.max(0, all.length - LOOKS_KEPT))) fs.rmSync(path.join(this.shots, old), { force: true });
      return f;
    } catch { return null; }
  }
  close() { if (this.idle) this.timers.clearTimeout(this.idle); this.helper.close(); }
}

// The ghost's own folder from its tool's arguments, with its name for the banner.
export function ghostName(dir) {
  try { const m = JSON.parse(fs.readFileSync(path.join(dir, '.ghost.json'), 'utf8')); return typeof m.name === 'string' && m.name ? m.name.slice(0, 40) : 'Ghost'; }
  catch { return 'Ghost'; }
}
export const TURN_FILE = (dir) => path.join(dir, '.claude', 'ghost-turn');
export const SHOTS_DIR = (dir) => path.join(dir, '.screen');
export const tmpRoot = () => os.tmpdir();
