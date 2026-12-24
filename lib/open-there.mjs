// lib/open-there.mjs — a file the paired machine sent is opened on THIS machine's screen, when asked.
//
// THE ASK. "Send me that PDF and open it on my Mac." fleet_send_file (mcp/fleet-remote.mjs) puts the
// file on the other machine; with `open` it is also opened there, by the machine it landed on, in the
// app its owner uses for that kind of file. The asker is another machine, so nothing it says is
// believed here: this file decides what may open, from the copy that very request stored, and the
// asker cannot name a path.
//
// OPENING IS NOT READING. A document handed to its app is shown; a script, an installer, a page or a
// shortcut handed to the same opener RUNS. So it is a short list of document types (OPENS), never a
// list of bad ones, and the name and the bytes have to agree: the name picks the app, and the bytes
// are what that app will be given.
//
// IT NEVER TAKES THE SCREEN. The owner works on that machine all day. A Mac's `open -g` opens the
// window behind the one in use. Nothing on Linux or in Windows makes that promise: xdg-open, wslview
// and explorer.exe have no such flag, and whether the new window takes the keyboard is the desktop's
// choice. So there the file is delivered and not opened, and the answer says why.
//
// THE APP INHERITS THE OPENER'S ENVIRONMENT (open(1) says so), and the opener's is the daemon's:
// launchd's short one on a good day, a fleet pane's whole environment when somebody started
// fleet-serve by hand. Neither is a spreadsheet's business, so the opener gets a small one of its own.
//
// THE COPY IS MARKED AS DOWNLOADED FIRST (com.apple.quarantine, what a browser writes). It came from
// another machine, and with the mark macOS and Office treat it as they treat a download: their own
// checks run, and Office keeps active content off. A copy that cannot be marked is not opened.
//
// NOTHING HERE HOLDS THE DAEMON. Every program is run async, with an argument list and a time limit,
// and what a zip may unpack to while it is being checked is capped.
//
// "Opened" is what the system's opener confirmed by exiting 0, and no more than that.
//
// Node builtins only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { sniffImage } from './attach.mjs';
import { isWsl, macSignedIn } from './ghost-screen.mjs';

export const OPEN_MS = 10000;             // the opener's: it returns once the app has the file
const HELPER_MS = 3000;                   // the mark, and asking systemd what it knows
export const AGAIN_MS = 10 * 60 * 1000;   // how long a confirmed open answers for the same file
const UNPACK_MAX = 8 * 1024 * 1024;       // what one Office file may unpack to while it is checked, in all
const ZIP_ENTRIES_MAX = 5000;

// ── what may open ───────────────────────────────────────────────────────────────────────────
const image = (kind) => (b) => (sniffImage(b) === kind ? '' : MISMATCH);
const MISMATCH = 'mismatch';
export const OPENS = {
  pdf: (b) => (b.toString('latin1', 0, 5) === '%PDF-' ? '' : MISMATCH),
  png: image('png'), jpg: image('jpg'), jpeg: image('jpg'), webp: image('webp'), heic: image('heic'),
  gif: (b) => (/^GIF8[79]a/.test(b.toString('latin1', 0, 6)) ? '' : MISMATCH),
  txt: text, csv: text,
  docx: office('wordprocessingml.document'), xlsx: office('spreadsheetml.sheet'), pptx: office('presentationml.presentation'),
};
const LIST = Object.keys(OPENS).filter(t => t !== 'jpeg').join(', ');

// PLAIN TEXT, in whatever 8-bit encoding: no control bytes, which every binary format has early on.
// A Mac opens a .txt in an editor whatever is in it; what is refused by its first characters is text
// that is some OTHER kind of file wearing the name.
function text(b) {
  for (const c of b) if ((c < 0x20 && c !== 9 && c !== 10 && c !== 12 && c !== 13) || c === 0x7f) return MISMATCH;
  const head = b.toString('latin1', 0, 4096).replace(/^\u00ef\u00bb\u00bf/, '').trimStart();
  return /^(#!|<[!?/a-z]|%!|%PDF-|\{\\rtf|\[desktop entry\]|\[internetshortcut\])/i.test(head) ? MISMATCH : '';
}

// AN OFFICE FILE IS A ZIP, and what kind it is stands in its content-types part, not in its name: a
// macro document renamed to .docx still says so there, whatever its macro part is called. Refused:
//   - a macro, a VBA project or an ActiveX control (content types, and the names they go by);
//   - an attached template, which is always a file OUTSIDE this one and may carry the macros this one
//     does not (the relationship type is refused outright: the format has no internal one);
//   - an embedded OLE object, which has an app of its own to run it;
//   - a file embedded in it, unless it is one more document that could be opened here by itself.
// THAT LAST ONE IS EVERY CHART. Office keeps a chart's numbers as a whole .xlsx inside the deck or the
// report, so refusing what is embedded refused the files a person most wants to see. It is let by when a
// relationship of type "package" names it and its bytes pass this same check for their own type, one
// level deep: a document inside the one inside is refused. What sits in embeddings/ with nothing naming
// it is refused too, since nothing says what it is for. UNPACK_MAX is one budget for all of it, or a
// deck of a hundred workbooks would be a hundred budgets.
// An ordinary link to a web page is a relationship too, of a type of its own, and is fine.
const TOO_BIG = 'it unpacks to more than can be checked';
function office(main) {
  return (b, budget = { left: UNPACK_MAX }, inside = false) => {
    const zip = zipEntries(b);
    if (!zip) return MISMATCH;
    const take = (n) => { const s = unpack(b, zip.get(n), budget.left); budget.left -= s.length; return s; };
    try {
      if (!zip.has('[content_types].xml')) return MISMATCH;
      const names = [...zip.keys()];
      // A type declared for an extension that no part here has is nobody's type. SheetJS, which writes
      // the .xlsx most web apps export, declares the macro workbook's for .bin in every file it makes.
      const types = plain(xml(take('[content_types].xml')).replace(tag('default'), (m, attrs) => {
        const ext = attributes(attrs).extension || '';
        return /^[a-z0-9]+$/.test(ext) && !names.some(n => n.endsWith(`.${ext}`)) ? '' : m;
      }));
      const parts = names.filter(n => n.includes('.rels')).map(n => ({ n, raw: xml(take(n)) }));
      const rel = (type) => parts.some(r => new RegExp(`/relationships/${type}\\b`).test(plain(r.raw)));
      if (/macro|vbaproject|activex/.test(types) || names.some(n => /vbaproject|macrosheets\/|activex\//.test(n)))
        return 'it carries a macro or a control that runs code';
      if (rel('attachedtemplate')) return 'it loads a template from outside the file';
      if (/oleobject/.test(types) || rel('oleobject')) return 'it has an OLE object in it';
      const named = new Set(parts.flatMap(r => packages(r, zip)));
      const under = names.filter(n => /(^|\/)embeddings\/./.test(n) && !n.endsWith('/'));
      if (inside && (named.size || under.length)) return 'it has another file embedded in it';
      if (under.some(n => !named.has(n))) return 'it has a file embedded in it that nothing in it refers to';
      for (const n of named) {
        const ext = path.posix.extname(n).slice(1);
        if (!['docx', 'xlsx', 'pptx'].includes(ext)) return 'it has a file embedded in it that is not a Word, Excel or PowerPoint document';
        const why = OPENS[ext](take(n), budget, true);
        if (why) return why === TOO_BIG ? why : `a document embedded in it is refused: ${why === MISMATCH ? 'its name and its contents do not agree' : why}`;
      }
      return types.includes(`application/vnd.openxmlformats-officedocument.${main}.main+xml`) ? '' : MISMATCH;
    } catch (e) {
      return e.code === 'ERR_BUFFER_TOO_LARGE' ? TOO_BIG : 'it is an Office file that could not be read to check it';
    }
  };
}
// The parts of this zip that one .rels part names as embedded packages. Every mention of the type has to
// be a relationship read here in full, from a part that is there to one that is there: anything else is
// markup this did not follow, and is refused as unreadable rather than taken for no package at all.
function packages({ n, raw }, zip) {
  const said = (plain(raw).match(/\/relationships\/package\b/g) || []).length;
  if (!said) return [];
  const at = /^(.*?)_rels\/([^/]*)\.rels$/.exec(n), out = [];
  for (const [, attrs] of raw.replace(/<!--[\s\S]*?-->/g, '').matchAll(tag('relationship'))) {
    const a = attributes(attrs);
    if (!/\/relationships\/package$/.test(a.type || '')) continue;
    if (!at || !zip.has(at[1] + at[2]) || (a.targetmode || 'internal') !== 'internal') break;
    const to = path.posix.join('/', a.target?.startsWith('/') ? '' : at[1], decodeURIComponent(a.target || '')).slice(1);
    if (zip.has(to)) out.push(to);
  }
  if (out.length !== said) throw new Error('a package that could not be followed');
  return out;
}
// One element by its name, whatever its prefix, and what it says, undone and in one case.
const tag = (name) => new RegExp(`<(?:[\\w.-]+:)?${name}((?:\\s+[\\w:.-]+\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))+)\\s*/?>`, 'gi');
function attributes(s) {
  const a = {};
  for (const [, k, x, y] of s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[k.toLowerCase()] = plain(x ?? y);
  return a;
}
// A part as text. What would let the same markup read differently in Office than here (another encoding,
// a DTD, a CDATA section) is refused, not guessed at.
function xml(buf) {
  const s = buf.toString('utf8');
  if (s.includes('\0') || /<!(doctype|\[cdata)/i.test(s) || /encoding\s*=\s*["'](?!(utf-8|us-ascii|ascii)["'])/i.test(s) || !/<([\w.-]+:)?(types|relationships)\b/i.test(s))
    throw new Error('unreadable part');
  return s;
}
// ...as a pattern can be held to it: character references undone, one case.
function plain(s) {
  const ch = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '?');
  return s.replace(/&#x([0-9a-f]+);/gi, (_, h) => ch(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => ch(Number(d))).toLowerCase();
}
// The zip's own table of what is in it, by lower-cased name, or null for anything that is not a plain
// zip from its first byte to its last. A name listed twice is refused: two readers could pick two.
function zipEntries(b) {
  try {
    if (b.readUInt32LE(0) !== 0x04034b50) return null;
    let end = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff) && end < 0; i--)
      if (b.readUInt32LE(i) === 0x06054b50 && i + 22 + b.readUInt16LE(i + 20) === b.length) end = i;
    if (end < 0) return null;
    const n = b.readUInt16LE(end + 10), at = b.readUInt32LE(end + 16);
    if (n > ZIP_ENTRIES_MAX || at + b.readUInt32LE(end + 12) !== end) return null;
    const out = new Map();
    let p = at;
    for (let i = 0; i < n; i++) {
      if (b.readUInt32LE(p) !== 0x02014b50) return null;
      const len = b.readUInt16LE(p + 28);
      let name = b.toString('utf8', p + 46, p + 46 + len);
      try { name = decodeURIComponent(name); } catch {}
      name = name.replace(/\\/g, '/').toLowerCase();
      if (out.has(name)) return null;
      out.set(name, { method: b.readUInt16LE(p + 10), size: b.readUInt32LE(p + 20), at: b.readUInt32LE(p + 42) });
      p += 46 + len + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    }
    return p === end ? out : null;
  } catch { return null; }
}
// Never more than `max` bytes out, whatever the zip says about itself: node stops the inflate there.
function unpack(b, e, max) {
  if (b.readUInt32LE(e.at) !== 0x04034b50) throw new Error('no such part');
  const from = e.at + 30 + b.readUInt16LE(e.at + 26) + b.readUInt16LE(e.at + 28);
  const raw = b.subarray(from, from + e.size);
  if (e.method === 0 && raw.length <= max) return raw;
  if (e.method === 0 || max < 1) throw Object.assign(new Error('too big'), { code: 'ERR_BUFFER_TOO_LARGE' });
  if (e.method !== 8) throw new Error('packed in a way that is not read here');
  return zlib.inflateRawSync(raw, { maxOutputLength: max });
}

// '' when this file is a document that may open here, or why not. `here` is this machine's name: the
// words are read on the other one, where "this machine" would be the wrong one.
export function typeRefused(file, buf, here) {
  const ext = path.extname(file).slice(1);
  const check = Object.hasOwn(OPENS, ext) ? OPENS[ext] : null;
  if (!check) return `${here} does not open ${ext === 'bin' ? 'a file with no type in its name' : `.${ext} files`} (it opens ${LIST})`;
  const why = check(buf);
  return why === MISMATCH ? `its name says .${ext} and its contents are not that` : why;
}

// ── the machine ─────────────────────────────────────────────────────────────────────────────
// GHOSTFLEET_OPENER_FILE replaces every fact below with a JSON file ({platform, wsl, signedIn,
// desktop, opener, marker, limit}), read at each ask, so the suite can be any machine and hand the file to a
// stand-in. Set and unreadable, there is no opener at all: it never falls through to the real one.
function machine(env) {
  const f = env.GHOSTFLEET_OPENER_FILE;
  if (f) {
    let j = {};
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    return { platform: String(j.platform || 'unknown'), wsl: !!j.wsl, signedIn: !!j.signedIn, desktop: async () => !!j.desktop,
             opener: String(j.opener || ''), marker: String(j.marker || ''), limit: Number(j.limit) || OPEN_MS };
  }
  return { platform: process.platform, wsl: process.platform === 'linux' && isWsl(env), signedIn: process.platform === 'darwin' && macSignedIn(),
           desktop: () => hasDesktop(env), opener: '/usr/bin/open', marker: '/usr/bin/xattr', limit: OPEN_MS };
}
// A systemd user service that came up at boot was never told about the desktop that started after it,
// so its own environment is not the answer; the user's service manager is told by the desktop itself.
async function hasDesktop(env, ask = run) {
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return true;
  const r = await ask('systemctl', ['--user', 'show-environment'], { env, timeout: HELPER_MS });
  return r.ok && /^(WAYLAND_)?DISPLAY=./m.test(r.out);
}
// Why no window can be opened here, or ''.
async function noScreen(m, here) {
  if (m.platform === 'darwin') return m.signedIn ? '' : `nobody is signed in at ${here}'s screen as the user its ghostfleet runs as`;
  if (m.wsl) return `${here} is Windows with ghostfleet in WSL, and nothing there opens a window without the risk of it taking the screen from whoever is using it`;
  if (m.platform !== 'linux') return `ghostfleet does not know how to open a file on ${here}`;
  return await m.desktop()
    ? `${here} runs Linux, and nothing there opens a window without the risk of it taking the screen from whoever is using it`
    : `${here} has no screen: no desktop is running there`;
}

// ── the opener ──────────────────────────────────────────────────────────────────────────────
const openerEnv = (env) => ({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  ...Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE'].filter(k => env[k]).map(k => [k, env[k]])) });
// {ok, late, out, said}: never throws, and is over in `timeout` whatever the program does.
function run(cmd, args, { env, timeout }) {
  return new Promise((resolve) => {
    const k = execFile(cmd, args, { env, cwd: '/', encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 }, (e, out, err) =>
      resolve({ ok: !e, late: !!(e && e.killed), out: String(out || ''),
                said: String(err || (e && (e.code || e.message)) || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200) }));
    k.stdin?.on('error', () => {});
    k.stdin?.end();
  });
}
async function openNow(file, here, env) {
  const m = machine(env);
  const no = await noScreen(m, here);
  if (no) return { opened: false, why: no };
  const e = openerEnv(env);
  // 0081 is what a browser writes: downloaded, and not yet looked at by anybody.
  const mark = await run(m.marker, ['-w', 'com.apple.quarantine', `0081;${Math.floor(Date.now() / 1000).toString(16)};ghostfleet;`, file], { env: e, timeout: HELPER_MS });
  if (!mark.ok) return { opened: false, why: `it could not be marked as downloaded, which ${here} does before opening anything (${mark.late ? 'no answer' : mark.said})` };
  const r = await run(m.opener, ['-g', file], { env: e, timeout: m.limit });
  if (r.ok) return { opened: true };
  return { opened: false, why: r.late ? `${here}'s opener gave no answer in ${m.limit / 1000} s, so whether it opened is not known` : `${here}'s opener refused it (${r.said})` };
}

// ONE WINDOW FOR ONE FILE. A caller that got no answer sends again, as a new signed request with a new
// copy, which the replay table has no reason to refuse. So a CONFIRMED open answers for the same file
// from the same asker for AGAIN_MS. An open that failed, or was refused, answers for nothing: the next
// ask tries. One that is still going is waited for, so two at the same moment open one window.
const asks = new Map();   // key -> { at, done: Promise<{opened, why}> }
export async function openStored({ file, from, here, env = process.env, now = Date.now, open = openNow }) {
  try {
    if (!fs.lstatSync(file).isFile()) return { opened: false, why: 'the stored copy is not a plain file' };
    const buf = fs.readFileSync(file);
    const no = typeRefused(file, buf, here);
    if (no) return { opened: false, why: no };
    const key = JSON.stringify([from, path.extname(file), crypto.createHash('sha256').update(buf).digest('hex')]);
    for (let was; (was = asks.get(key));) {
      if ((await was.done).opened && now() - was.at < AGAIN_MS)
        return { opened: false, why: `the same file was already opened on ${here} ${Math.max(0, Math.round((now() - was.at) / 1000))} s ago, and is not opened twice within ${AGAIN_MS / 60000} minutes` };
      if (asks.get(key) === was) asks.delete(key);
    }
    for (const [k, a] of asks) if (now() - a.at >= AGAIN_MS) asks.delete(k);
    const mine = { at: now(), done: open(file, here, env).catch(e => ({ opened: false, why: `it could not be opened (${e.code || e.message})` })) };
    asks.set(key, mine);
    const r = await mine.done;
    if (!r.opened && asks.get(key) === mine) asks.delete(key);
    return r;
  } catch (e) {
    return { opened: false, why: `it could not be checked (${e.code || e.message})` };
  }
}
export const testing = { hasDesktop, noScreen, openerEnv, UNPACK_MAX, ZIP_ENTRIES_MAX };
