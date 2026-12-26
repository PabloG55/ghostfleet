#!/usr/bin/env node
// lib/client-build.mjs — what the phone client's build must produce, and the stamp that versions it.
//
//     node lib/client-build.mjs --check <root> [<web>]   # the built client in <web> (default <root>/web)
//                                                       # is what its source builds, and its stamp holds
//     node lib/client-build.mjs --fresh <root>           # exit 0 when <root>/web's build is current
//
// THE CLIENT IS BUILT, NOT COMMITTED. web/phone.js, web/phone.css and web/preact.js are vite's output
// and web/sw.js is web/src/sw.js with its version stamped in; none of the four is in git. They are
// built where the client leaves the repo: cf-sync before it stages a runtime, prepublishOnly before a
// publish, CI before the suite, and test/run.sh when they are missing or older than their sources.
// scripts/build-client.mjs is the build; this file is what the build, cf-sync and the suite all ask,
// so the three cannot disagree about what a good build is.
//
// It lives in lib/ and not beside the build in scripts/ because cf-sync asks it of the tree it is
// about to stage, and that tree may be an unpacked npm package: lib/ ships and is synced, and the
// checker that judges a build has to be the one that came with it.

import { isMain } from './is-main.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// THE LIST IS THE BUILD'S. vite emits the first three (vite.config.mjs names them, with no hash in
// the name: sw.js's SHELL list spells them out by hand); the build writes the fourth. The build
// refuses when vite emits a set that differs from this, in either direction, so a config change that
// adds or drops a file has to be made here too, where the .gitignore, pack-sweep and cf-sync read it.
export const VITE_OUTPUTS = ['phone.js', 'phone.css', 'preact.js'];
export const OUTPUTS = [...VITE_OUTPUTS, 'sw.js'];
// Relative to web/.
export const ENTRY = 'src/phone.jsx';
export const SW_SOURCE = 'src/sw.js';
// The one line of web/src/sw.js the build replaces. An exact line, so that a stamp can be taken back
// out again (unstamp) and the template it was made from recovered byte for byte.
export const PLACEHOLDER = "const VERSION = 'ghostfleet-unbuilt';";
const STAMPED = /^const VERSION = 'ghostfleet-v([0-9a-f]{12})';$/m;
const stampedLine = (hash) => `const VERSION = 'ghostfleet-v${hash}';`;

// The precache list, read from the worker: the files the stamp is a digest of. './' is the page's
// own URL (index.html is listed by name beside it), so it names no file of its own.
export function shellOf(sw) {
  const block = (/const SHELL = \[([\s\S]*?)\n\];/.exec(String(sw || '')) || [])[1];
  if (block == null) return null;
  return [...block.matchAll(/'(\.\/[^']*)'/g)].map(m => m[1].slice(2)).filter(Boolean);
}

// THE STAMP: the first 12 hex of a sha256 over the worker's template and the bytes of every other
// file it precaches, each with its name. Every input is a byte the phone fetches or the code that
// fetches it, so the version moves exactly when what a phone would run moves:
//   - one byte of any precached file, or of the worker's own logic, and the name is new;
//   - nothing changed, and the name, and so the whole of web/sw.js, is byte-identical, and a phone
//     that checks for an update finds none.
// The worker's own stamped line is not an input (it is the output), so the template stands in for it.
// `read(f)` returns a file's bytes relative to web/; a missing one throws, because a stamp that
// quietly skipped a file would be a version that does not move when that file arrives.
export function stampOf(template, read) {
  const files = shellOf(template);
  if (!files) throw new Error('web/src/sw.js has no `const SHELL = [ … ];` to read the precache list from');
  const h = crypto.createHash('sha256');
  h.update('sw.js\0');
  h.update(template);
  for (const f of files.filter(f => f !== 'sw.js').sort()) {
    let b;
    try { b = read(f); } catch { throw new Error(`sw.js precaches ./${f} and there is no such file to stamp`); }
    h.update('\0' + f + '\0');
    h.update(b);
  }
  return h.digest('hex').slice(0, 12);
}

export function stamp(template, hash) {
  const parts = String(template).split(PLACEHOLDER);
  if (parts.length !== 2) {
    throw new Error(`web/src/sw.js must hold \`${PLACEHOLDER}\` exactly once (it holds it ${parts.length - 1} times): it is the line the build stamps`);
  }
  return parts[0] + stampedLine(hash) + parts[1];
}

// A built worker back into { hash, template }: the inverse of stamp(), or null for a worker that
// carries no stamp (hand-numbered, or never built).
export function unstamp(built) {
  const s = String(built);
  const m = STAMPED.exec(s);
  if (!m) return null;
  return { hash: m[1], template: s.slice(0, m.index) + PLACEHOLDER + s.slice(m.index + m[0].length) };
}

const dirReader = (dir) => (f) => fs.readFileSync(path.join(dir, f));
// Built files from `out`, everything else from `web`: how the build reads a client it has assembled in
// a scratch directory before any of it replaces web/'s copy.
export const overlayReader = (web, out) => (f) =>
  fs.readFileSync(path.join(OUTPUTS.includes(f) ? out : web, f));

// ── the stamp holds ───────────────────────────────────────────────────────────────────────────
// What the shipped web/sw.js says it is equals what the bytes beside it hash to, and it is its
// source plus the stamp. Returns the problems found, [] when there are none. The second question
// is the one a stale tree asks: web/src/sw.js edited and not rebuilt, so web/sw.js is an older
// worker whose own stamp may still be self-consistent.
export function stampProblems(web, { read = dirReader(web), source = path.join(web, SW_SOURCE) } = {}) {
  let built;
  try { built = read('sw.js').toString('utf8'); } catch { return ['sw.js was not built (there is no web/sw.js)']; }
  const u = unstamp(built);
  if (!u) {
    return built.includes(PLACEHOLDER)
      ? ['sw.js is the unbuilt source: it still says ghostfleet-unbuilt']
      : ["sw.js carries no stamp (no `const VERSION = 'ghostfleet-v<12 hex>'`)"];
  }
  const out = [];
  if (source && fs.existsSync(source) && fs.readFileSync(source, 'utf8') !== u.template) {
    out.push('sw.js is not web/src/sw.js plus its stamp: the source changed after the build, so rebuild');
  }
  let want;
  try { want = stampOf(u.template, read); } catch (e) { return [...out, e.message]; }
  if (want !== u.hash) out.push(`sw.js is stamped ${u.hash}, and the bytes it precaches hash to ${want}`);
  return out;
}

// ── which modules went into a bundle ──────────────────────────────────────────────────────────
// vite's bundler (rolldown) heads each module it inlines with one whole line, `// <path>`, the path
// relative to where the build ran. It drops the source's own comments (all but `//!` ones), so such
// a line is its label and not prose. The vite before it wrote `//#region <path>`; that form is
// recognised only to say what is wrong, because an input list read from the wrong form is EMPTY,
// and an empty list is a changed lib/ file that rebuilds nothing.
export const bundledModules = (js) => [...String(js).matchAll(/^\/\/ (\S+\/\S+)$/gm)].map(m => m[1]);
const OLD_LABEL = /^\/\/#region /m;

// ── the build emitted the app, not merely something ───────────────────────────────────────────
// A build can exit 0 and emit nothing (CLAUDE.md: vite's default drops an entry's exports, the
// tree-shaker removes everything only they reached, and it says "✓ built"). So the output is held
// against names the SOURCE defines, read from the source each time rather than listed here, so the
// list cannot go stale and a renamed screen is not a red row about a name nobody uses any more:
//   - phone.js: the bundler's label for the entry, and `function X(` for every function the entry declares
//     at its top level (Root, Phone, … — the app itself, not preact);
//   - phone.css: the first three custom properties or classes each stylesheet the entry imports
//     defines. A source outside `web` (brand/tokens.css) is checked where it is present: an npm
//     package and a runtime carry web/ and not brand/, and the build itself, which always has
//     brand/, has already checked it;
//   - preact.js: every name phone.js imports from it is one it exports.
// `web` is where the sources are read; `out` is where the built files are read.
export function buildProblems(web, out = web) {
  const read = (f) => { try { return fs.readFileSync(path.join(out, f), 'utf8'); } catch { return null; } };
  const problems = [];
  const built = Object.fromEntries(VITE_OUTPUTS.map(f => [f, read(f)]));
  for (const f of VITE_OUTPUTS) {
    if (built[f] == null) problems.push(`${f} was not built`);
    else if (!built[f].trim()) problems.push(`${f} was built EMPTY`);
  }
  let entry;
  try { entry = fs.readFileSync(path.join(web, ENTRY), 'utf8'); } catch { return [...problems, `cannot read the source it was built from (web/${ENTRY})`]; }

  const js = built['phone.js'] || '';
  if (!bundledModules(js).includes(`web/${ENTRY}`)) {
    const root = path.dirname(path.resolve(web));
    // A linked node_modules is another checkout's: installing into it would change that one.
    let own = '';
    try { if (fs.lstatSync(path.join(root, 'node_modules')).isSymbolicLink()) own = `rm ${path.join(root, 'node_modules')} && `; } catch {}
    problems.push(OLD_LABEL.test(js)
      ? `phone.js is labelled //#region, which an older vite than package.json pins writes, so what it bundled cannot be read. Install the locked one: ${own}pnpm install --dir ${root}   (or: ${own}npm install --prefix ${root})`
      : `phone.js has no module label for web/${ENTRY}: the entry was not bundled`);
  }
  const fns = [...entry.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm)].map(m => m[1]);
  if (!fns.length) problems.push('web/src/phone.jsx declares no top-level function to look for, so nothing could be checked');
  const lost = fns.filter(n => !new RegExp(`\\bfunction ${n.replace(/\$/g, '\\$')}\\(`).test(js));
  if (lost.length) problems.push(`phone.js lacks what web/src/phone.jsx defines: ${lost.join(', ')}`);

  const css = built['phone.css'] || '';
  for (const m of entry.matchAll(/^import\s+['"]([^'"]+\.css)['"]/gm)) {
    const src = path.resolve(web, path.dirname(ENTRY), m[1]);
    const inside = src.startsWith(path.resolve(web) + path.sep);
    let text;
    try { text = fs.readFileSync(src, 'utf8'); } catch {
      if (inside) problems.push(`cannot read ${m[1]}, which web/src/phone.jsx imports`);
      continue;
    }
    const tokens = [...new Set([...text.replace(/\/\*[\s\S]*?\*\//g, '')
      .matchAll(/--[A-Za-z][\w-]*(?=\s*:)|\.[A-Za-z][\w-]*(?=[^{};]*\{)/g)].map(t => t[0]))].slice(0, 3);
    if (!tokens.length) { problems.push(`${m[1]} defines no class or custom property to look for`); continue; }
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const missing = tokens.filter(t => !new RegExp(t.startsWith('--') ? `${esc(t)}\\s*:` : `${esc(t)}(?![\\w-])`).test(css));
    if (missing.length) problems.push(`phone.css lacks what ${m[1]} defines: ${missing.join(', ')}`);
  }

  const pre = built['preact.js'] || '';
  const imported = [...js.matchAll(/^import\s*\{([^}]*)\}\s*from\s*["']\.\/preact\.js["']/gm)]
    .flatMap(m => m[1].split(',').map(s => s.trim().split(/\s+as\s+/)[0]).filter(Boolean));
  const exported = new Set([...pre.matchAll(/^export\s*\{([^}]*)\}/gm)]
    .flatMap(m => m[1].split(',').map(s => { const p = s.trim().split(/\s+as\s+/); return p[p.length - 1]; }).filter(Boolean)));
  if (!imported.length) problems.push('phone.js imports nothing from ./preact.js');
  const absent = imported.filter(n => !exported.has(n));
  if (absent.length) problems.push(`phone.js imports from preact.js what it does not export: ${absent.join(', ')}`);
  return problems;
}

// ── is the build in web/ current? ─────────────────────────────────────────────────────────────
// For test/run.sh, which builds before any group reads the client when this says it is not. By
// modification time: every output exists, and no input is newer than the oldest of them. A git
// checkout writes each file it changes with the time of the checkout, so moving between branches
// reads as stale exactly when it changed something. The inputs are web/ (sources and the precached
// files alike: both reach the stamp), the stylesheet outside it, the lib/ modules phone.js says it
// bundled, and what decides how the build runs.
export function freshness(root) {
  const web = path.join(root, 'web');
  let oldest = Infinity;
  for (const f of OUTPUTS) {
    let st;
    try { st = fs.statSync(path.join(web, f)); } catch { return { state: 'missing', why: `web/${f} is not built` }; }
    oldest = Math.min(oldest, st.mtimeMs);
  }
  const inputs = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (!(d === web && OUTPUTS.includes(e.name))) inputs.push(p);
    }
  };
  walk(web);
  let phone = '';
  try { phone = fs.readFileSync(path.join(web, 'phone.js'), 'utf8'); } catch {}
  const bundled = bundledModules(phone);
  // No label for the entry: the list of lib/ inputs cannot be read from this file, so nothing
  // could say one of them changed. Never current, whatever the times say.
  if (!bundled.includes(`web/${ENTRY}`)) return { state: 'stale', why: 'web/phone.js does not say what it bundled' };
  for (const m of bundled) if (m.startsWith('lib/')) inputs.push(path.join(root, m));
  for (const f of ['brand/tokens.css', 'vite.config.mjs', 'package.json', 'pnpm-lock.yaml',
                   'scripts/build-client.mjs', 'lib/client-build.mjs']) inputs.push(path.join(root, f));
  let newest = null;
  for (const p of inputs) {
    let m; try { m = fs.statSync(p).mtimeMs; } catch { continue; }
    if (m > oldest && (!newest || m > newest.m)) newest = { p, m };
  }
  return newest ? { state: 'stale', why: `${path.relative(root, newest.p)} is newer than the build` } : { state: 'fresh', why: '' };
}

// ── the command line ──────────────────────────────────────────────────────────────────────────
// "Am I the script being run" by REAL path on both sides. import.meta.url is the resolved file and
// argv[1] is the path as typed, so through a symlink (/tmp is one on macOS) a plain comparison said
// no, the command line below never ran, and `--check` exited 0 having checked nothing: a pass for
// any client at all, from the very check cf-sync stages on. Measured in the suite's own scratch
// tree, where a byte changed under the stamp was "refused" with exit 0 and no output.
if (isMain(import.meta.url)) {
  const [cmd, rootArg, webArg] = process.argv.slice(2);
  const root = path.resolve(rootArg || '.');
  if (cmd === '--fresh') {
    const f = freshness(root);
    process.stdout.write(f.state === 'fresh' ? 'fresh\n' : `${f.state}: ${f.why}\n`);
    process.exit(f.state === 'fresh' ? 0 : 1);
  }
  if (cmd === '--check') {
    const web = path.resolve(webArg || path.join(root, 'web'));
    const problems = [...buildProblems(web), ...stampProblems(web)];
    if (problems.length) {
      for (const p of problems) process.stderr.write(`client-build: ${p}\n`);
      process.exit(1);
    }
    // The version, on success and only then: callers take a pass to be exit 0 AND this line, so
    // a run that checked nothing (the bug above) cannot be mistaken for one that passed.
    const u = unstamp(fs.readFileSync(path.join(web, 'sw.js'), 'utf8'));
    process.stdout.write(`ghostfleet-v${u.hash}\n`);
    process.exit(0);
  }
  process.stderr.write('usage: client-build.mjs --check <root> [<web>] | --fresh <root>\n');
  process.exit(2);
}
