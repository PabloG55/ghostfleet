#!/usr/bin/env node
// fleet-seq — hand out the next number of a project's sequence, once, to one worktree.
//
//   fleet-seq claim   <seq> [--path P]        the number this checkout holds, allocating one if it
//                                             holds none. IDEMPOTENT, like fleet-slot claim.
//   fleet-seq next    <seq> [--path P]        allocate one MORE (a second migration in one branch)
//   fleet-seq held    [<seq>] [--path P]      this checkout's numbers: "<seq><TAB><n>"
//   fleet-seq release <seq> <n> [--path P]    give one back (the branch no longer uses it)
//   fleet-seq release --all <path>            every number a checkout holds
//   fleet-seq list    [<seq>] [--path P]      every claim in the project: "<seq><TAB><n><TAB><path>"
//   fleet-seq reclaim                         drop claims whose checkout is gone (fleet-clean runs it)
//   fleet-seq show    [--path P]              the sequences the project declares, with where each stands
//
//   --base REF   the integration branch to read used numbers from (default: origin/HEAD, then
//                origin/staging, origin/main, origin/master). --no-fetch skips refreshing it.
//
// WHY THIS EXISTS. Two workers each need "the next migration" and each takes N+1: both
// branches are green on their own, and the second to land conflicts — or worse, does not
// conflict, because the files have different names and only the NUMBER collides. Measured in
// the owner's transcripts as a recurring hand-rebase: migration numbers and numbered
// requirement rows, every time two workers touched the same sequence in one day. Nothing in
// either worktree can see the other's choice; a fleet-wide claim can.
//
// WHAT GHOSTFLEET KNOWS, AND WHAT IT DOES NOT. Like fleet-slot it allocates the INTEGER and
// nothing else. Which sequences a project has, and where their numbers already live, is the
// project's to declare, in a tracked file `.ghostfleet/sequences` (beside the pre-remove and
// post-create hooks), one per line:
//
//     # name     where the numbers already are        [width=N] [start=N]
//     migration  db/migrations/{n}_*.sql
//     req-row    docs/requirements.md:REQ-{n}
//
// The pattern is a path in the repo with `{n}` where the number is (`*` = within one path
// segment, `**` = across them). With a `:` it is `<file pattern>:<line pattern>` instead, and
// the numbers are read from the matching files' CONTENTS — a numbered row, not a numbered
// file. The declaration is read from the integration branch first, so every worktree agrees
// on it whatever its own branch carries, and from this checkout when the base has none yet.
//
// THE NEXT NUMBER is the lowest one above everything the integration branch already uses
// that no worktree holds. Above the BASE, not above every claim: a number released by a
// worktree that never landed is free again, and handing it out does not reorder anything
// that shipped. Below the base nothing is ever handed out, so a released number that has
// since been passed by a merge stays a gap rather than becoming an out-of-order migration.
// The base is fetched first (bounded; --no-fetch skips it), because a stale origin/<branch>
// would not know a number that merged an hour ago.
//
// THE ATOM IS fleet-slot's: creating <n> exclusively (O_EXCL — what `set -C` does in the
// shell) succeeds for exactly one racer, and the directory listing is the table. No lock
// file to go stale, no read-modify-write for two spawns to interleave; flock(1) does not
// ship on macOS anyway. The store is per machine, like the slots, under one directory per
// project — the project being its `origin` remote, so a worker in a linked worktree and one
// in a sibling clone of the same repo draw from the same pool, which is where the numbers
// collide. A repo with no origin is keyed by its git common dir.
//
// Node builtins only, like the rest of lib/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const STORE = process.env.CLAUDE_FLEET_SEQS || path.join(os.homedir(), '.config', 'ghostfleet', 'seq');
const DECL = '.ghostfleet/sequences';
const MAX_TRIES = 10000;

const die = (msg, code = 1) => { process.stderr.write(`fleet-seq: ${msg}\n`); process.exit(code); };
const git = (cwd, args, opts = {}) => {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024, ...opts,
    });
  } catch { return null; }
};
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// ── arguments ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const cmd = argv.shift();
const opt = { path: process.cwd(), base: '', fetch: true, all: false };
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--path') opt.path = argv[++i] ?? die('--path needs a directory', 2);
  else if (a.startsWith('--path=')) opt.path = a.slice(7);
  else if (a === '--base') opt.base = argv[++i] ?? die('--base needs a ref', 2);
  else if (a.startsWith('--base=')) opt.base = a.slice(7);
  else if (a === '--no-fetch') opt.fetch = false;
  else if (a === '--all') opt.all = true;
  else if (a === '-h' || a === '--help') { help(); process.exit(0); }
  else if (a.startsWith('-')) die(`unknown option '${a}' (try --help)`, 2);
  else pos.push(a);
}
function help() {
  const src = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n');
  const out = [];
  for (const l of src.slice(1)) { if (!l.startsWith('//')) break; if (/^\/\/ WHY THIS EXISTS/.test(l)) break; out.push(l.replace(/^\/\/ ?/, '')); }
  process.stdout.write(out.join('\n').trimEnd() + '\n');
}

// A sequence name becomes a directory name, so it is held to what is safe as one.
const validName = (s) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s || '');

// ── the project ──────────────────────────────────────────────────────────────
function checkout(p) {
  const top = git(p, ['rev-parse', '--show-toplevel']);
  if (!top) die(`not a git checkout: ${p}`);
  return real(top.trim());
}
// The pool key: the origin remote, normalised so ssh and https spellings of one repo agree.
function projectKey(top) {
  const url = (git(top, ['config', '--get', 'remote.origin.url']) || '').trim();
  let k = '';
  if (url) {
    k = url.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    k = k.replace(/^([^/:]+):/, '$1/');                 // scp form host:owner/repo
    if (k.startsWith('/') || /^[A-Za-z]:/.test(k)) k = real(url.replace(/^file:\/\//, ''));   // a local path
    else k = k.replace(/^([^/]+)/, (h) => h.toLowerCase());
  } else {
    const cd = (git(top, ['rev-parse', '--git-common-dir']) || '').trim();
    k = real(path.resolve(top, cd || '.git'));
  }
  return k.replace(/[^A-Za-z0-9._-]+/g, '~').replace(/^~+|~+$/g, '') || 'repo';
}

function baseRef(top) {
  if (opt.base) return opt.base;
  const head = (git(top, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']) || '').trim();
  if (head) return head;
  for (const b of ['origin/staging', 'origin/main', 'origin/master']) {
    if (git(top, ['rev-parse', '-q', '--verify', `${b}^{commit}`])) return b;
  }
  return '';
}
// Bounded: a claim is made at the start of a task, and a hung network must not hang it.
function refresh(top, ref) {
  if (!opt.fetch || !ref.startsWith('origin/')) return;
  git(top, ['fetch', '-q', 'origin', ref.slice('origin/'.length)], { timeout: 20000 });
}

// ── the declaration ──────────────────────────────────────────────────────────
function parseDecl(text) {
  const out = new Map();
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const [name, pattern, ...rest] = line.split(/\s+/);
    if (!validName(name) || !pattern || !pattern.includes('{n}')) {
      process.stderr.write(`fleet-seq: ignoring '${raw.trim()}' in ${DECL} (want: <name> <pattern with {n}> [width=N] [start=N])\n`);
      continue;
    }
    const d = { name, pattern, width: 0, start: 1 };
    for (const kv of rest) {
      const m = /^(width|start)=(\d{1,6})$/.exec(kv);
      if (m) d[m[1]] = Number(m[2]);
    }
    out.set(name, d);
  }
  return out;
}
function declarations(top, ref) {
  const fromBase = ref ? git(top, ['show', `${ref}:${DECL}`]) : null;
  if (fromBase != null) return { decls: parseDecl(fromBase), from: `${ref}:${DECL}` };
  try { return { decls: parseDecl(fs.readFileSync(path.join(top, DECL), 'utf8')), from: DECL }; } catch {}
  return { decls: new Map(), from: '' };
}

const esc = (s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&');
function globRe(glob, { inLine = false } = {}) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith('{n}', i)) { re += '(\\d+)'; i += 2; }
    else if (glob.startsWith('**', i)) { re += '.*'; i += 1; }
    else if (glob[i] === '*') re += inLine ? '.*?' : '[^/]*';
    else if (glob[i] === '?') re += inLine ? '.' : '[^/]';
    else if (glob[i] === '{' || glob[i] === '}') re += '\\' + glob[i];
    else re += esc(glob[i]);
  }
  return re;
}
// Every number the integration branch already uses for this sequence, as the strings found
// (the strings, so a zero-padded "0042" can say how wide the next one should be).
function usedInBase(top, ref, d) {
  if (!ref) return [];
  const files = (git(top, ['ls-tree', '-r', '--name-only', ref]) || '').split('\n').filter(Boolean);
  const cut = d.pattern.indexOf(':');
  const found = [];
  if (cut < 0) {
    const re = new RegExp(`^${globRe(d.pattern)}$`);
    for (const f of files) { const m = re.exec(f); if (m) found.push(m[1]); }
    return found;
  }
  const fre = new RegExp(`^${globRe(d.pattern.slice(0, cut))}$`);
  const lre = new RegExp(globRe(d.pattern.slice(cut + 1), { inLine: true }), 'g');
  for (const f of files) {
    if (!fre.test(f)) continue;
    const body = git(top, ['show', `${ref}:${f}`]) || '';
    for (const m of body.matchAll(lre)) found.push(m[1]);
  }
  return found;
}

// ── the store ────────────────────────────────────────────────────────────────
const seqDir = (key, name) => path.join(STORE, key, name);
function claims(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    let who = '';
    try { who = fs.readFileSync(path.join(dir, n), 'utf8').trim(); } catch { continue; }
    out.push({ n: Number(n), path: who });
  }
  return out.sort((a, b) => a.n - b.n);
}
// THE ATOM. 'wx' is O_CREAT|O_EXCL: exactly one racer creates <n>, the rest get EEXIST.
function take(dir, n, who) {
  try { fs.writeFileSync(path.join(dir, String(n)), who + '\n', { flag: 'wx' }); return true; }
  catch (e) { if (e.code === 'EEXIST') return false; throw e; }
}
const fmt = (n, width) => String(n).padStart(width || 0, '0');

function context(name) {
  const top = checkout(opt.path);
  const key = projectKey(top);
  const ref = baseRef(top);
  return { top, key, ref, name };
}
function declared(c, { fetch = false } = {}) {
  if (fetch) refresh(c.top, c.ref);
  const { decls, from } = declarations(c.top, c.ref);
  const d = decls.get(c.name);
  if (!d) {
    const have = [...decls.keys()];
    die(have.length
      ? `'${c.name}' is not a sequence this project declares (it has: ${have.join(', ')} — in ${from})`
      : `this project declares no sequences — add '${c.name} <pattern with {n}>' to ${DECL} (fleet-seq --help)`);
  }
  return d;
}

function allocate(c, d) {
  const used = usedInBase(c.top, c.ref, d);
  const floor = Math.max(d.start - 1, ...used.map(Number));
  const width = d.width || Math.max(0, ...used.filter((s) => s.length > 1 && s.startsWith('0')).map((s) => s.length));
  const dir = seqDir(c.key, d.name);
  fs.mkdirSync(dir, { recursive: true });
  const held = new Set(claims(dir).map((x) => x.n));
  // A test seam, and only that: hold every racer between choosing and taking, so the suite
  // can make two claims want the same number on purpose instead of hoping a race happens.
  const pause = Number(process.env.CLAUDE_FLEET_SEQ_RACE_MS || 0);
  if (pause > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause);
  for (let n = floor + 1, i = 0; i < MAX_TRIES; n++, i++) {
    if (held.has(n)) continue;
    if (take(dir, n, c.top)) return { n, width, floor };
  }
  die(`no free number found for '${d.name}' after ${MAX_TRIES} tries — fleet-seq reclaim, then try again`);
}

// ── commands ─────────────────────────────────────────────────────────────────
switch (cmd) {
  case 'claim':
  case 'next': {
    const name = pos[0];
    if (!validName(name)) die(`usage: fleet-seq ${cmd} <sequence> [--path P]`, 2);
    const c = context(name);
    const d = declared(c, { fetch: true });
    const dir = seqDir(c.key, d.name);
    if (cmd === 'claim') {
      const mine = claims(dir).filter((x) => x.path === c.top);
      if (mine.length) { process.stdout.write(fmt(mine[0].n, d.width || widthFor(c, d)) + '\n'); break; }
    }
    const got = allocate(c, d);
    let n = got.n;
    if (cmd === 'claim') {
      // Two claims for the SAME checkout can both allocate (each missed the other's write).
      // Converge on the lowest and hand the spare back, as fleet-slot does, or one worktree
      // would sit on two numbers and the next worker would get a gap.
      const mine = claims(dir).filter((x) => x.path === c.top);
      if (mine.length && mine[0].n < n) { try { fs.unlinkSync(path.join(dir, String(n))); } catch {} n = mine[0].n; }
    }
    process.stdout.write(fmt(n, got.width) + '\n');
    break;
  }
  case 'held':
  case 'list': {
    const name = pos[0];
    if (name && !validName(name)) die(`not a sequence name: ${name}`, 2);
    const top = checkout(opt.path);
    const key = projectKey(top);
    let names = [];
    try { names = fs.readdirSync(path.join(STORE, key)); } catch {}
    for (const s of names.filter((s) => validName(s) && (!name || s === name)).sort()) {
      for (const x of claims(seqDir(key, s))) {
        if (cmd === 'held' && x.path !== top) continue;
        process.stdout.write(cmd === 'held' ? `${s}\t${x.n}\n` : `${s}\t${x.n}\t${x.path}\n`);
      }
    }
    break;
  }
  case 'release': {
    if (opt.all) {
      const who = pos[0] ? real(pos[0]) : '';
      if (!who) die('usage: fleet-seq release --all <path>', 2);
      // The checkout may already be gone, so its project cannot be asked: every pool is read.
      for (const { dir, x } of everyClaim()) {
        if (x.path !== who && x.path !== path.resolve(pos[0])) continue;
        try { fs.unlinkSync(path.join(dir, String(x.n))); process.stdout.write(`fleet-seq: released ${path.basename(dir)} ${x.n} (was ${x.path})\n`); } catch {}
      }
      break;
    }
    const [name, num] = pos;
    if (!validName(name) || !/^\d+$/.test(num || '')) die('usage: fleet-seq release <sequence> <n> [--path P]  |  release --all <path>', 2);
    const top = checkout(opt.path);
    const dir = seqDir(projectKey(top), name);
    const f = path.join(dir, String(Number(num)));
    let who = '';
    try { who = fs.readFileSync(f, 'utf8').trim(); } catch { die(`${name} ${Number(num)} is not held by anyone`); }
    // One worktree does not give back another's number: that is the collision again.
    if (who !== top) die(`${name} ${Number(num)} is held by ${who}, not by this checkout (${top})`);
    fs.unlinkSync(f);
    process.stdout.write(`fleet-seq: released ${name} ${Number(num)}\n`);
    break;
  }
  case 'reclaim': {
    // A claim whose checkout is gone holds a number for nobody. Swept here, by fleet-clean
    // after every removal, because a worktree removed by any route — fleet-stop --reclaim, the
    // grid's x, a `git worktree remove` by hand — would otherwise keep its numbers forever.
    for (const { dir, x } of everyClaim()) {
      if (x.path && fs.existsSync(x.path)) continue;
      try { fs.unlinkSync(path.join(dir, String(x.n))); process.stdout.write(`fleet-seq: reclaimed ${path.basename(dir)} ${x.n} (checkout gone: ${x.path || '?'})\n`); } catch {}
    }
    break;
  }
  case 'show': {
    const top = checkout(opt.path);
    const c = { top, key: projectKey(top), ref: baseRef(top) };
    const { decls, from } = declarations(top, c.ref);
    if (!decls.size) { process.stdout.write(`no sequences declared (${DECL} on ${c.ref || 'no base'} or in this checkout)\n`); break; }
    process.stdout.write(`sequences from ${from} · used numbers read from ${c.ref || '(no base branch)'} · pool ${c.key}\n`);
    for (const d of decls.values()) {
      const used = usedInBase(top, c.ref, d).map(Number);
      const held = claims(seqDir(c.key, d.name));
      process.stdout.write(`  ${d.name.padEnd(12)} ${d.pattern}  ·  highest on base ${used.length ? Math.max(...used) : 'none'}  ·  held ${held.length ? held.map((x) => x.n).join(',') : 'none'}\n`);
    }
    break;
  }
  default:
    help();
    process.exit(cmd ? 2 : 0);
}

function widthFor(c, d) {
  const used = usedInBase(c.top, c.ref, d);
  return Math.max(0, ...used.filter((s) => s.length > 1 && s.startsWith('0')).map((s) => s.length));
}
function* everyClaim() {
  let keys = [];
  try { keys = fs.readdirSync(STORE); } catch { return; }
  for (const k of keys) {
    let seqs = [];
    try { seqs = fs.readdirSync(path.join(STORE, k)); } catch { continue; }
    for (const s of seqs) {
      const dir = path.join(STORE, k, s);
      for (const x of claims(dir)) yield { dir, x };
    }
  }
}
