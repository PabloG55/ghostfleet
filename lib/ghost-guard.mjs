// lib/ghost-guard.mjs — ASK ME FIRST: what a ghost's tool call would do, read from the call itself,
// and whether its owner asked to be asked before that.
//
// A ghost runs without permission prompts (it is a fleet session), so the only thing between it and
// a POST to somebody's orders endpoint was its instructions. This is the machine's half: a PreToolUse
// hook on the ghost's own session (hooks/fleet-ghost-guard.mjs, wired by lib/ghosts.mjs into the
// ghost's .claude/settings.json) hands every call to `decide` below, and a call it holds does not
// run. The owner answers in the chat (Allow once, Always, Don't), and nothing the ghost writes, says
// or learns can widen what is held: a skill is instructions, and the calls it leads to pass here too.
//
// DETERMINISTIC AND FAIL-CLOSED. The verdict is a function of the call's text and the ghost's guard
// settings, never of what a model thinks the call is for. What this cannot read — a script, a
// command assembled from a variable, a flag it does not know — is `unknown`, and an unknown call is
// held whenever anything is switched on: being asked once too often is the cost, and running
// something nobody could see is the failure.
//   The owner's own rules arrive in words ("ask before deleting anything in the Today service"),
// and words are never matched: the ghost proposes the rule's exact form (a method, a host and a
// path; a program; a tool), the owner confirms that form, and only a confirmed form is enforced.
//
// PROTECTED is a third verdict, above all of these: a write to the guard itself (the ghost's
// .ghost.json, its .claude folder but for its skills, any Claude profile, the runtime) or a request
// to the server that answers the holds is denied outright and cannot be allowed from a card. A ghost
// that could switch its own checks off would make every other row here decoration.
//
// USE THIS COMPUTER is the owner's one switch that asks about nothing: with it on, only the owner's
// confirmed rules and PROTECTED still stop a call, and everything else runs as in a Claude Code
// session that skips its permissions. It is not one of the guard's settings in .ghost.json. It is
// kept in a file of its own beside the ghosts (COMPUTER_FILE), which is PROTECTED, and it reaches
// `decide` only as an argument from the server (lib/ghosts.mjs guardCheck). The hook never reads
// it, so every call it lets through that would otherwise have been held goes to the server, which
// audits each one. What PROTECTED can still promise once it is on: only the calls it can read. A
// script then runs, and a script can write whatever the account can. The property that holds is
// the one the other way: with it OFF, nothing a ghost can do reaches the file. A readable write to
// it is PROTECTED. A script is `unknown`, and with the switch off `unknown` is held whatever the
// four switches say. So is a file outside the ghost's folder: a shell's startup file is a script
// that runs later, so writing one is no safer than running one. The server's own route refuses a
// ghost, and its port is PROTECTED. And a message to a ghost that has the switch on is held too,
// since one ghost could otherwise ask the other to do it.
//
// USE THE SCREEN (screenDecide, at the end) is the same question asked of a click or a key on a
// Windows app instead of a tool call: the target is read from the screen before anything is pressed,
// and a press on something that issues, sends, deletes or voids, or on something with no name, is
// held the same way.
//
// Node builtins only. No state: the caller passes the guard settings and the context.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const SWITCHES = ['message', 'data', 'money', 'host'];
export const LIMITS = { rules: 12, allows: 40, holds: 40, words: 160, open: 3, onceTtl: 1800, label: 200 };
const METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']);
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// ── the settings, as .ghost.json keeps them ──────────────────────────────────────────────────
// No `guard` at all is a ghost made before there was one, and it gets every switch ON: the owner
// asked for safety first, for the ghosts they already have too.
export function guardOf(raw) {
  const g = raw && typeof raw === 'object' ? raw : {};
  const sw = g.switches && typeof g.switches === 'object' ? g.switches : {};
  const switches = Object.fromEntries(SWITCHES.map(k => [k, sw[k] !== false]));
  const rules = (Array.isArray(g.rules) ? g.rules : []).map(ruleOf).filter(Boolean).slice(0, LIMITS.rules);
  const allows = (Array.isArray(g.allows) ? g.allows : []).map(allowOf).filter(Boolean).slice(-LIMITS.allows);
  const once = (Array.isArray(g.once) ? g.once : []).filter(o => o && typeof o.fp === 'string' && Number.isFinite(o.at)).slice(-LIMITS.allows);
  const sc = g.screen && typeof g.screen === 'object' ? g.screen : {};
  const screen = Object.fromEntries(SCREEN_SWITCHES.map(k => [k, sc[k] !== false]));
  return { switches, rules, allows, once, screen };
}
const ID_OK = /^[a-f0-9]{6,16}$/;
export const newId = () => crypto.randomBytes(5).toString('hex');
function ruleOf(r) {
  if (!r || typeof r !== 'object' || !ID_OK.test(String(r.id))) return null;
  const state = ['asked', 'proposed', 'on'].includes(r.state) ? r.state : 'asked';
  const rule = state === 'asked' ? null : formOf(r.rule);
  if (state !== 'asked' && !rule) return null;
  return { id: r.id, words: String(r.words || '').slice(0, LIMITS.words), at: Number(r.at) || 0, state, rule, ...copiedOf(r) };
}
// An allow one ghost handed the ghost it made (lib/ghosts.mjs handOver) says so: `from`, the
// maker's slug, and `label`, the name the owner knows it by (the maker's skill that uses it), for
// the chat's "set up … with access to …" and Edit's "from …". Only these three kinds are handed.
//   A rule or an allow that came in a COPY a teammate shared (lib/ghosts.mjs shareIn) says so too:
// `copied`, and `from`, the teammate's id on the Team server (PERSON_OK, which a ghost's slug is
// not held to). Only those may be taken back by that teammate (shareBack); the person whose copy it
// is removes any of them like their own.
const FROM_OK = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const PERSON_OK = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const labelOf = (a) => (typeof a.label === 'string' && a.label.trim() ? { label: a.label.trim().slice(0, 60) } : {});
const copiedOf = (a) => (a.copied === true && typeof a.from === 'string' && PERSON_OK.test(a.from) ? { from: a.from, copied: true } : {});
const handed = (a) => (a.copied === true ? (copiedOf(a).copied ? { ...copiedOf(a), ...labelOf(a) } : {})
  : typeof a.from === 'string' && FROM_OK.test(a.from) ? { from: a.from, ...labelOf(a) } : {});
function allowOf(a) {
  if (!a || typeof a !== 'object' || !ID_OK.test(String(a.id))) return null;
  const at = Number(a.at) || 0;
  if (a.kind === 'screen' && typeof a.name === 'string' && a.name && typeof a.process === 'string' && typeof a.type === 'string') {
    return { id: a.id, at, kind: 'screen', process: a.process.slice(0, 80), name: a.name.slice(0, 120), type: a.type.slice(0, 40) };
  }
  if (a.kind === 'http' && METHODS.has(a.method) && hostOk(a.host) && typeof a.path === 'string') return { id: a.id, at, kind: 'http', method: a.method, host: a.host, path: a.path, ...handed(a) };
  if (a.kind === 'host' && hostOk(a.host)) return { id: a.id, at, kind: 'host', host: a.host };
  if (a.kind === 'program' && PROGRAM_OK.test(String(a.program))) return { id: a.id, at, kind: 'program', program: a.program, ...handed(a) };
  if (a.kind === 'tool' && TOOL_OK.test(String(a.tool))) return { id: a.id, at, kind: 'tool', tool: a.tool, ...handed(a) };
  if (a.kind === 'file' && typeof a.path === 'string' && path.isAbsolute(a.path)) return { id: a.id, at, kind: 'file', path: a.path };
  if (a.kind === 'call' && /^[a-f0-9]{16}$/.test(String(a.fp))) return { id: a.id, at, kind: 'call', fp: a.fp, label: String(a.label || '').slice(0, LIMITS.label) };
  if (a.kind === 'ghost' && FROM_GHOST_OK(a)) return { id: a.id, at, kind: 'ghost', ghost: a.ghost };
  return null;
}

// ── USE THIS COMPUTER: which ghosts have it on ───────────────────────────────────────────────
// One file in the ghosts home, `{ <slug>: { created, at, by } }`, written only by the owner's route
// (lib/ghosts.mjs setComputer). An entry counts only for the ghost it was written for: its
// `created` must be that ghost's own (in its .ghost.json, which is PROTECTED). So a ghost removed and
// made again under the same name starts with the switch off, and no entry is ever carried over.
// No file, an unreadable one, or no entry: off.
export const COMPUTER_FILE = '.ghostfleet-computer.json';
export function readComputer(home) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, COMPUTER_FILE), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}
export function computerOf(map, slug, created) {
  const e = map && typeof slug === 'string' && Object.hasOwn(map, slug) ? map[slug] : null;
  return !!(e && typeof e === 'object' && Number(e.created) > 0 && Number(e.created) === Number(created));
}
function ghostUsesComputer(ctx, slug) {
  if (!isGhost(ctx, slug)) return false;
  let created = 0;
  try { created = Number(JSON.parse(fs.readFileSync(path.join(ctx.home, slug, '.ghost.json'), 'utf8')).created) || 0; } catch {}
  return computerOf(readComputer(ctx.home), slug, created);
}
// The ghost that uses this computer a session word could reach, or null. fleet-send hands the word
// to a bare `tmux -t`, where a name that is not a session's own is read by its prefix (`amb` is
// amber) and `amber.0` is amber's pane: an exact ghost name is that ghost, and any other word
// reaches each one it is a prefix of or that is a prefix of it.
function reachesComputer(ctx, w) {
  if (typeof w !== 'string' || !w) return null;
  if (isGhost(ctx, w)) return ghostUsesComputer(ctx, w) ? w : null;
  return Object.keys(readComputer(ctx.home)).find(s => (s.startsWith(w) || w.startsWith(s)) && ghostUsesComputer(ctx, s)) || null;
}
// A ghost the owner said this one may message although it uses this computer (Always, below).
const FROM_GHOST_OK = (a) => typeof a.ghost === 'string' && FROM_OK.test(a.ghost);
const PROGRAM_OK = /^[a-z0-9][a-z0-9._+-]{0,39}$/i;
const TOOL_OK = /^[A-Za-z0-9_.:-]{1,120}$/;
const HOST_OK = /^[a-z0-9.-]+(:\d{1,5})?$|^\[[0-9a-f:.]+\](:\d{1,5})?$/i;
const hostOk = (h) => typeof h === 'string' && HOST_OK.test(h);

// THE EXACT FORM OF A RULE, as the ghost proposes it and the owner confirms it. One of:
//   { method: 'DELETE' | '*', host: '127.0.0.1:8899', path: '/orders/*' }   a request
//   { program: 'mail' }                                                     a command
//   { tool: 'mcp__mail__send_email' }                                       a connected app's tool
//   { click: 'imprimir*' }                                                  a button on the screen
// A path is a literal with `*` for any run of characters; no path is every path. A button is its
// name as the screen reads it, in any case and with or without accents, `*` for any run.
export function formOf(x) {
  if (!x || typeof x !== 'object') return null;
  if (typeof x.click === 'string' && x.click) {
    const c = screenNorm(x.click);
    return c && c.length <= 80 && c.replace(/\*/g, '') ? { click: c } : null;
  }
  if (typeof x.program === 'string' && x.program) return PROGRAM_OK.test(x.program) ? { program: x.program.toLowerCase() } : null;
  if (typeof x.tool === 'string' && x.tool) return TOOL_OK.test(x.tool) ? { tool: x.tool } : null;
  const method = String(x.method || '*').toUpperCase();
  if (method !== '*' && !METHODS.has(method)) return null;
  const host = canonHost(String(x.host || ''));
  if (!host) return null;
  let p = String(x.path ?? '').trim();
  if (p && !p.startsWith('/')) p = `/${p}`;
  if (p.length > 200 || /[\s?#]/.test(p)) return null;
  return { method, host, path: p || '/*' };
}
// A host as typed, or as a URL carries it, made one spelling: lower case, no default port, and every
// loopback spelling the same one, so a rule for localhost:8899 holds a call to 127.0.0.1:8899.
export function canonHost(h) {
  let s = String(h || '').trim().toLowerCase();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) { try { const u = new URL(s); s = u.host; } catch { return null; } }
  s = s.replace(/\/.*$/, '').replace(/\.(?=:\d+$|$)/, '');
  let u;
  try { u = new URL(`http://${s}`); } catch { return null; }
  if (!u.hostname || u.username || u.password) return null;
  const name = loopback(u.hostname) ? '127.0.0.1' : u.hostname;
  const out = u.port ? `${name}:${u.port}` : name;
  return hostOk(out) ? out : null;
}
function loopback(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || /^127\./.test(h) || h === '::1' || h === '0.0.0.0' || h === '::'
    || /^::ffff:(7f[0-9a-f]{2}:|127\.)/.test(h) || h === '::ffff:0:0';
}
export function ruleWords(rule) {
  if (!rule) return '';
  if (rule.program) return rule.program;
  if (rule.tool) return rule.tool;
  if (rule.click) return `a click on "${rule.click}"`;
  return `${rule.method === '*' ? 'any request' : rule.method} ${rule.host}${rule.path}`;
}

// ── a call's fingerprint: the call itself, without what changes when the same call is made again ──
// Bash's description and timeout are the model's prose about the call, rewritten every time; the
// command is the call. Allow once is for exactly this fingerprint.
export function fingerprint(tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  let body;
  if (tool === 'Bash') body = String(i.command || '').trim();
  else if (tool === 'WebFetch') body = String(i.url || '');
  else body = stable(i);
  return crypto.createHash('sha256').update(`${tool}\0${body}`).digest('hex').slice(0, 16);
}
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

// ── the context a call is read in ────────────────────────────────────────────────────────────
// dir: the ghost's folder (its own files are its own business, but for the guard's); home: the
// ghosts home, whose other ghosts' settings are as protected as its own; cwd: where the call runs;
// ports: the ports the holds are answered on (a request there is the ghost answering itself).
export function contextOf({ dir, home, cwd = null, ports = [], runtime = null, userHome = os.homedir() }) {
  const r = (p) => realish(path.resolve(p));
  const d = r(dir);
  return { dir: d, home: home ? r(home) : path.dirname(d), cwd: cwd ? r(cwd) : d, ports: ports.map(String),
           runtime: runtime ? r(runtime) : null, userHome: r(userHome) };
}
// The real path, following every link that exists, with the part that does not exist yet put back
// on: a write through a link inside the ghost's folder is a write where the link points.
function realish(p) {
  let head = p; const rest = [];
  for (let i = 0; i < 64; i++) {
    try { return path.join(fs.realpathSync(head), ...rest.reverse()); }
    catch { if (head === path.dirname(head)) break; rest.push(path.basename(head)); head = path.dirname(head); }
  }
  return p;
}
const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// What may never be written by a ghost, whoever answers: the guard and what runs it.
function protectedRoots(ctx) {
  const out = [];
  const add = (p) => { if (p) out.push(p); };
  add(path.join(ctx.home, SCREEN_FILE));
  let names = [];
  try { names = fs.readdirSync(ctx.userHome).filter(n => n.startsWith('.claude')); } catch {}
  for (const n of new Set([...names, '.claude', '.claude.json'])) add(path.join(ctx.userHome, n));
  add(path.join(ctx.userHome, '.config', 'ghostfleet'));
  add(path.join(ctx.userHome, '.local', 'libexec', 'ghostfleet'));
  add(ctx.runtime);
  add(path.join(ctx.home, '.ghostfleet-ghosts'));
  add(path.join(ctx.home, COMPUTER_FILE));
  return out;
}
// A path in the ghosts home that is some ghost's settings: its .ghost.json, its .mcp.json, or its
// .claude folder — but for this ghost's own skills, which are its to write.
function ghostSetting(p, ctx) {
  if (!inside(p, ctx.home) || p === ctx.home) return false;
  const parts = path.relative(ctx.home, p).split(path.sep);
  if (parts.length < 2) return false;
  const [slug, f, sub] = parts;
  if (f === '.ghost.json' || f === '.mcp.json' || /^\.claude/.test(f) && f !== '.claude') return true;
  if (f !== '.claude') return false;
  return !(path.join(ctx.home, slug) === ctx.dir && sub === 'skills' && parts.length >= 3);
}
// Is a write to `p` a write to the guard? `deep` is an operation on a folder and everything in it
// (rm -r, mv, chmod -R): a folder that HOLDS a protected path is protected for it.
function isProtected(p, ctx, deep = false) {
  if (protectedRoots(ctx).some(r => inside(p, r))) return true;
  if (ghostSetting(p, ctx)) return true;
  if (!deep) return false;
  const holds = (root) => inside(root, p);
  if (protectedRoots(ctx).some(holds)) return true;
  // A folder that holds a ghost's folder holds its settings.
  if (inside(ctx.home, p) || inside(p, ctx.home) && p !== ctx.home && path.relative(ctx.home, p).split(path.sep).length === 1) return true;
  if (inside(path.join(ctx.dir, '.claude'), p)) return true;
  return false;
}

// ── reading a shell command the way sh would split it ────────────────────────────────────────
// A word is {s, dyn, glob}: its text as sh would pass it, and whether any part of it is decided
// only when it runs (a variable, a command's output) or is a pattern. Anything that does not parse
// makes the whole command unknown. Command substitutions are commands too, and are read as such.
class Unreadable extends Error {}
function lex(src, depth = 0) {
  if (depth > 8) throw new Unreadable('nested too deep');
  const cmds = [];
  let i = 0;
  const n = src.length;
  let cur = null;
  let heredocs = [];
  const start = () => { if (!cur) cur = { words: [], redirs: [] }; return cur; };
  const end = () => { if (cur && (cur.words.length || cur.redirs.length)) cmds.push(cur); cur = null; };
  const subs = [];
  const sub = (text) => { for (const c of lex(text, depth + 1).cmds) subs.push(c); };
  // The text between `open` and the `close` that balances it, honouring quotes and nesting.
  const balanced = (j, open, close) => {
    let d = 1, k = j;
    while (k < n) {
      const c = src[k];
      if (c === '\\') { k += 2; continue; }
      if (c === "'") { const e = src.indexOf("'", k + 1); if (e < 0) throw new Unreadable('quote'); k = e + 1; continue; }
      if (c === '"') { k = dquoteEnd(k + 1); continue; }
      if (c === '`') { const e = backtickEnd(k + 1); k = e + 1; continue; }
      if (c === '$' && src[k + 1] === '(') { const [, e] = balancedFrom(k + 2); k = e + 1; continue; }
      if (c === open) d++;
      else if (c === close) { d--; if (!d) return [src.slice(j, k), k]; }
      k++;
    }
    throw new Unreadable(`unbalanced ${open}`);
  };
  const balancedFrom = (j) => balanced(j, '(', ')');
  const dquoteEnd = (j) => {
    let k = j;
    while (k < n) {
      const c = src[k];
      if (c === '\\') { k += 2; continue; }
      if (c === '"') return k + 1;
      if (c === '`') { k = backtickEnd(k + 1) + 1; continue; }
      if (c === '$' && src[k + 1] === '(') { const [, e] = balancedFrom(k + 2); k = e + 1; continue; }
      if (c === '$' && src[k + 1] === '{') { const [, e] = balanced(k + 2, '{', '}'); k = e + 1; continue; }
      k++;
    }
    throw new Unreadable('unterminated "');
  };
  const backtickEnd = (j) => {
    let k = j;
    while (k < n) { if (src[k] === '\\') { k += 2; continue; } if (src[k] === '`') return k; k++; }
    throw new Unreadable('unterminated `');
  };
  const unBacktick = (s) => s.replace(/\\([`$\\])/g, '$1');
  // $… at j (src[j] === '$'): returns [part, next index].
  const dollar = (j) => {
    const c = src[j + 1];
    if (c === '(' && src[j + 2] === '(') {
      const [body, e] = balanced(j + 3, '(', ')');
      if (src[e + 1] !== ')') throw new Unreadable('arithmetic');
      if (/[`$]\(|`/.test(body)) throw new Unreadable('a command inside arithmetic');
      return [{ s: '', dyn: true }, e + 2];
    }
    if (c === '(') { const [body, e] = balancedFrom(j + 2); sub(body); return [{ s: '', dyn: true }, e + 1]; }
    if (c === '{') {
      const [body, e] = balanced(j + 2, '{', '}');
      // ${x:-$(cmd)} runs cmd: what is inside is read as a double-quoted string.
      const inner = lex(`"${body.replace(/"/g, '\\"')}"`, depth + 1);
      for (const x of inner.subs) subs.push(x);
      return [{ s: '', dyn: true }, e + 1];
    }
    if (c === "'") {
      const e = src.indexOf("'", j + 2);
      if (e < 0) throw new Unreadable('quote');
      const body = src.slice(j + 2, e);
      return [{ s: body, dyn: body.includes('\\') }, e + 1];
    }
    if (c === '"') return [null, j + 1];                      // $"…" is "…"
    if (c && /[A-Za-z_]/.test(c)) { let k = j + 1; while (k < n && /[A-Za-z0-9_]/.test(src[k])) k++; return [{ s: '', dyn: true }, k]; }
    if (c && /[0-9@*#?$!-]/.test(c)) return [{ s: '', dyn: true }, j + 2];
    return [{ s: '$', dyn: false }, j + 1];
  };
  const OPS = ';&|()<>\n';
  const word = (j) => {
    let s = '', dyn = false, glob = false, k = j, first = true;
    let lead = '';                                      // the unquoted literal it starts with
    let leadDone = false;
    const lit = (t) => { s += t; if (!leadDone) lead += t; };
    while (k < n) {
      const c = src[k];
      if (c === ' ' || c === '\t' || OPS.includes(c)) break;
      if (c === '\\') {
        if (src[k + 1] === '\n') { k += 2; continue; }
        leadDone = true; s += src[k + 1] ?? ''; k += 2; continue;
      }
      if (c === "'") {
        leadDone = true;
        const e = src.indexOf("'", k + 1);
        if (e < 0) throw new Unreadable('unterminated \'');
        s += src.slice(k + 1, e); k = e + 1; continue;
      }
      if (c === '"' || (c === '$' && src[k + 1] === '"')) {
        leadDone = true;
        if (c === '$') k++;
        let m = k + 1;
        while (m < n && src[m] !== '"') {
          const d = src[m];
          if (d === '\\') { const x = src[m + 1]; if ('$`"\\\n'.includes(x)) { if (x !== '\n') s += x; } else s += `\\${x ?? ''}`; m += 2; continue; }
          if (d === '`') { const e = backtickEnd(m + 1); sub(unBacktick(src.slice(m + 1, e))); dyn = true; m = e + 1; continue; }
          if (d === '$') { const [part, e] = dollar(m); if (part) { s += part.s; dyn ||= part.dyn; } m = e; continue; }
          s += d; m++;
        }
        if (m >= n) throw new Unreadable('unterminated "');
        k = m + 1; continue;
      }
      if (c === '`') { leadDone = true; const e = backtickEnd(k + 1); sub(unBacktick(src.slice(k + 1, e))); dyn = true; k = e + 1; continue; }
      if (c === '$') {
        const [part, e] = dollar(k);
        leadDone = true;
        if (part) { s += part.s; dyn ||= part.dyn; } k = e; continue;
      }
      if (c === '*' || c === '?' || c === '[') glob = true;
      if (c === '{' && /^[^}\s]*,[^}\s]*\}/.test(src.slice(k + 1)) ) glob = true;
      if (c === '~' && first && (k + 1 >= n || src[k + 1] === '/' || ' \t;&|)\n'.includes(src[k + 1]))) { lit(os.homedir()); k++; first = false; continue; }
      if (c === '~' && first) dyn = true;
      lit(c); k++; first = false;
    }
    return [{ s, dyn, glob, lead }, k];
  };
  const takeHeredocs = (j) => {
    let k = j;
    for (const h of heredocs) {
      let body = '';
      for (;;) {
        if (k >= n) break;
        const e = src.indexOf('\n', k);
        const line = src.slice(k, e < 0 ? n : e);
        k = e < 0 ? n : e + 1;
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break;
        body += `${line}\n`;
      }
      // An unquoted delimiter's body is expanded, so a command substitution in it runs.
      if (!h.quoted && /[`$]/.test(body)) {
        const inner = lex(`"${body.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\\\\([`$])/g, '\\$1')}"`, depth + 1);
        for (const x of inner.subs) subs.push(x);
      }
    }
    heredocs = [];
    return k;
  };
  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === '\\' && src[i + 1] === '\n') { i += 2; continue; }
    if (c === '\n') { end(); i = takeHeredocs(i + 1); continue; }
    if (c === '#' && (!cur || !cur.words.length || /[\s;&|(]/.test(src[i - 1] || ' '))) { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
    if (c === ';' || c === '&' || c === '|') {
      if (c === '&' && src[i + 1] === '>') { /* &> is a redirection */ }
      else { end(); i += (src[i + 1] === c || (c === '|' && src[i + 1] === '&')) ? 2 : 1; continue; }
    }
    if (c === '(') {
      if (src[i + 1] === '(' && (!cur || !cur.words.length)) {    // (( arithmetic ))
        const [body, e] = balanced(i + 2, '(', ')');
        if (src[e + 1] !== ')') throw new Unreadable('arithmetic');
        if (/\$\(|`/.test(body)) throw new Unreadable('a command inside arithmetic');
        i = e + 2; continue;
      }
      if (cur && cur.words.length) throw new Unreadable('a function definition');
      const [body, e] = balancedFrom(i + 1);
      end();
      for (const x of lex(body, depth + 1).cmds) cmds.push(x);
      i = e + 1; continue;
    }
    if (c === ')') throw new Unreadable('unbalanced )');
    // Redirections, with an optional fd before them.
    const r = /^(\d*)(&>>|&>|>>|>\||>&|<<<|<<-|<<|<&|<>|>|<)/.exec(src.slice(i, i + 6));
    if (r && (r[1] === '' || !cur || true)) {
      if ((src[i] === '<' || src[i] === '>') && src[i + 1] === '(') {
        // <( … ) and >( … ): a command whose input or output is a file name.
        const [body, e] = balancedFrom(i + 2);
        sub(body);
        start().words.push({ s: '/dev/fd/63', dyn: true, glob: false, lead: '' });
        i = e + 1; continue;
      }
      if (r[1] === '' || /^\d+$/.test(r[1])) {
        const op = r[2];
        let j = i + r[0].length;
        while (src[j] === ' ' || src[j] === '\t') j++;
        if ((op === '>&' || op === '<&') && /^(\d+|-)(?![^\s;&|)<>])/.test(src.slice(j))) {
          const m = /^(\d+|-)/.exec(src.slice(j)); start(); i = j + m[0].length; continue;
        }
        const [w, e] = word(j);
        if (op === '<<' || op === '<<-') {
          const quoted = /['"\\]/.test(src.slice(j, e));
          heredocs.push({ delim: w.s, quoted, strip: op === '<<-' });
          start(); i = e; continue;
        }
        start().redirs.push({ op, to: w });
        i = e; continue;
      }
    }
    const [w, e] = word(i);
    if (e === i) throw new Unreadable(`cannot read at ${i}`);
    start().words.push(w);
    i = e;
  }
  end();
  if (heredocs.length) takeHeredocs(n);
  return { cmds, subs };
}

// ── what one simple command does ─────────────────────────────────────────────────────────────
// Each returns a list of acts:
//   { kind: 'http', method, host, path }         a request (its effects follow from the method)
//   { kind: 'file', op: 'write'|'delete', path }  a file outside the ghost's own folder
//   { kind: 'program', program, effects, host? }  a command whose effect is known (mail, gh …)
//   { kind: 'tool', tool, effects }              a connected app's tool
//   { kind: 'unknown', what }                     something this cannot read
//   { kind: 'protected', what }                   the guard itself
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', 'time', 'in']);
const READERS = new Set(['ls', 'cat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'jq', 'yq', 'wc', 'sort', 'uniq',
  'cut', 'tr', 'paste', 'column', 'fold', 'fmt', 'nl', 'rev', 'comm', 'join', 'diff', 'cmp', 'file', 'stat', 'du', 'df', 'pwd', 'echo',
  'printf', 'true', 'false', 'test', '[', '[[', ']]', 'date', 'cal', 'sleep', 'seq', 'basename', 'dirname', 'realpath', 'readlink', 'which',
  'whereis', 'type', 'hash', 'uname', 'whoami', 'id', 'hostname', 'uptime', 'ps', 'pgrep', 'printenv', 'locale', 'expr', 'bc', 'md5',
  'md5sum', 'shasum', 'sha1sum', 'sha256sum', 'cksum', 'base64', 'xxd', 'od', 'hexdump', 'strings', 'iconv', 'tac', 'look', 'sum',
  'numfmt', 'nproc', 'getconf', 'tree', 'read', 'wait', 'let', 'shift', 'return', 'exit', 'break', 'continue', ':',
  'local', 'say', 'cd', 'pushd', 'popd', 'dirs', 'export', 'declare', 'typeset', 'readonly', 'unset', 'mktemp', 'tput', 'clear',
  'fleet-ghost']);
// fleet-ghost's flags that take no value (bin/fleet-ghost.mjs BARE): every other one takes the next word.
const GHOST_CLI_BARE = new Set(['principal', 'none', 'json', 'help']);
const MAILERS = new Set(['mail', 'mailx', 'sendmail', 'msmtp', 'mutt', 'neomutt', 'swaks', 'fleet-telegram', 'fleet-telegram-send', 'wa']);
const WRITERS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'truncate', 'mv', 'cp', 'ln', 'install', 'mkdir', 'touch', 'chmod', 'chown',
  'chgrp', 'chflags', 'xattr', 'tee', 'dd', 'split']);
const SENSITIVE_ENV = /^(GLOBIGNORE|FIGNORE|PATH|LD_\w*|DYLD_\w*|BASH_ENV|ENV|SHELLOPTS|BASHOPTS|PS4|PROMPT_COMMAND|IFS|CDPATH|HOME|ZDOTDIR|NODE_OPTIONS|NODE_PATH|PYTHON\w*|PERL5\w*|RUBY\w*|CURL_HOME|CURL_CA_BUNDLE|WGETRC|SSL_\w+|GIT_\w+|LESS\w*|PAGER|MANPAGER|EDITOR|VISUAL|BROWSER|TMPDIR|\w*_PROXY|\w*_proxy|CLAUDE\w*|GHOSTFLEET\w*|TMUX\w*|FLEET\w*)$/;
const TRUSTED_BIN = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/usr/sbin', '/sbin'];
const unknown = (what) => ({ kind: 'unknown', what: String(what || 'a command').slice(0, 60) });

function commandActs(cmd, ctx, state, extraArgs = false) {
  const acts = [];
  let words = cmd.words.slice();
  // Output redirections write files, whatever the command is.
  for (const r of cmd.redirs) {
    if (r.op === '<' || r.op === '<<<' || r.op === '<&') continue;
    acts.push(...fileActs('write', r.to, ctx, state));
  }
  // Keywords of a compound command; `for x in …` and `case` decide nothing a command does.
  while (words.length && !words[0].dyn && !words[0].glob && KEYWORDS.has(words[0].s) && words[0].lead === words[0].s) words.shift();
  if (!words.length) return acts;
  if (!words[0].dyn && (words[0].s === 'for' || words[0].s === 'select') && words[0].lead === words[0].s) return acts;
  if (!words[0].dyn && (words[0].s === 'case' || words[0].s === 'function' || words[0].s === 'esac') && words[0].lead === words[0].s) return [...acts, unknown(words[0].s)];
  // Assignments before the command: a sensitive one changes what the command is.
  while (words.length && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(words[0].lead)) {
    const name = words[0].lead.split(/\+?=/)[0];
    if (SENSITIVE_ENV.test(name)) return [...acts, unknown(`${name}=`)];
    words.shift();
  }
  if (!words.length) return acts;
  return [...acts, ...programActs(words, ctx, state, extraArgs)];
}

function programActs(words, ctx, state, extraArgs) {
  const w0 = words[0];
  if (w0.dyn || w0.glob) return [unknown('a command it builds as it runs')];
  let prog = w0.s;
  if (prog.includes('/')) {
    const dir = path.dirname(prog), base = path.basename(prog);
    const trusted = TRUSTED_BIN.includes(dir) || (ctx.runtime && dir === path.join(ctx.runtime, 'bin'));
    if (!trusted) return [unknown(base)];
    prog = base;
  }
  const args = words.slice(1);
  const lits = () => args.every(a => !a.dyn);
  // Commands that run the command after them.
  switch (prog) {
    case 'command': case 'builtin': {
      if (args[0] && !args[0].dyn && /^-[a-zA-Z]*[vV]/.test(args[0].s)) return [];
      const rest = args.filter((a, i) => !(i === 0 && /^-p$/.test(a.s)));
      return rest.length ? programActs(rest, ctx, state, extraArgs) : [];
    }
    case 'exec': case 'nohup': case 'time': {
      let k = 0;
      // exec -c empties the environment, as env -i does.
      if (prog === 'exec' && args[0] && (args[0].dyn || /^-/.test(args[0].s))) return [unknown('exec with options')];
      while (k < args.length && !args[k].dyn && /^-/.test(args[k].s)) k += args[k].s === '-a' ? 2 : 1;
      return args.length > k ? programActs(args.slice(k), ctx, state, extraArgs) : [];
    }
    case 'nice': case 'timeout': case 'stdbuf': {
      let k = 0;
      while (k < args.length && !args[k].dyn && /^-/.test(args[k].s)) k += (/^-(n|s|k|i|o|e)$/.test(args[k].s) ? 2 : 1);
      if (prog === 'timeout') k++;
      return args.length > k ? programActs(args.slice(k), ctx, state, extraArgs) : [];
    }
    case 'env': {
      let k = 0;
      while (k < args.length) {
        const a = args[k];
        if (a.dyn) return [unknown('env')];
        if (a.s === '-u' || a.s === '--unset') { if (args[k + 1] && SENSITIVE_ENV.test(args[k + 1].s)) return [unknown(`env -u ${args[k + 1].s}`)]; k += 2; continue; }
        // -i empties the environment, and with it the session fleet-ghost says it is: unknown.
        if (/^-(0|-null)$/.test(a.s)) { k++; continue; }
        if (/^-/.test(a.s)) return [unknown(`env ${a.s}`)];
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a.s)) { if (SENSITIVE_ENV.test(a.s.split('=')[0])) return [unknown(`${a.s.split('=')[0]}=`)]; k++; continue; }
        break;
      }
      return args.length > k ? programActs(args.slice(k), ctx, state, extraArgs) : [];
    }
    case 'xargs': {
      let k = 0;
      while (k < args.length && !args[k].dyn && /^-/.test(args[k].s)) {
        if (/^-[IndPLsaE]$/.test(args[k].s) || /^--(replace|max-args|delimiter|max-procs|max-lines|max-chars|arg-file|eof)$/.test(args[k].s)) k += 2;
        else k++;
      }
      return args.length > k ? programActs(args.slice(k), ctx, state, true) : [unknown('xargs')];
    }
    case 'sudo': case 'doas': case 'su': case 'eval': case 'source': case '.': case 'trap': case 'alias': case 'watch':
      if (prog === 'eval' && lits() && args.length) return shellActs(args.map(a => a.s).join(' '), ctx, state);
      return [unknown(prog)];
    case 'sh': case 'bash': case 'zsh': case 'dash': case 'ksh': {
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (a.dyn) return [unknown(prog)];
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(a.s)) {
          const script = args[k + 1];
          if (!script || script.dyn) return [unknown(prog)];
          return shellActs(script.s, ctx, { ...state });
        }
        if (!/^-/.test(a.s)) return [unknown(`${prog} ${path.basename(a.s)}`)];
      }
      return [unknown(prog)];
    }
    case 'fleet-secret': {
      const v = args[0]?.s;
      if (args[0]?.dyn) return [unknown('fleet-secret')];
      if (v === 'run') {
        const dd = args.findIndex(a => a.s === '--' && !a.dyn);
        return dd > 1 && args.length > dd + 1 ? programActs(args.slice(dd + 1), ctx, state, extraArgs) : [unknown('fleet-secret run')];
      }
      return ['list', 'request', 'wait', 'cancel', '--help', '-h'].includes(v) ? [] : [unknown(`fleet-secret ${v || ''}`.trim())];
    }
    case 'fleet-ledger': {
      // The fleet's own hook tells every session to keep its list of asks and promises with this,
      // and a ghost is a session. Its own list is bookkeeping, as TodoWrite is: listing it, and
      // close, drop and add, which take every word after them as the item and its text. The rest
      // stay unread: answer records the OWNER's decision, explain sends a prompt, clear and
      // drop-carried close what is not its own, and -s, --session or a name before the verb reach
      // another session's list.
      const v = args[0];
      if (extraArgs || v?.dyn) return [unknown('fleet-ledger')];
      if (!v) return [];
      if ((v.s === 'list' || v.s === 'all') && args.length === 1) return [];
      if (['close', 'drop', 'add'].includes(v.s) && args.length > 1) return [];
      return [unknown(`fleet-ledger ${v.s}`)];
    }
    case 'fleet-send': return fleetSendActs(args, extraArgs, ctx);
    case 'fleet-read': return extraArgs ? [unknown('fleet-read')] : fleetReadActs(args, ctx);
    case 'fleet-list':
      // It reads its first two words for -s and nothing after them, so anything there is inert,
      // but a -s, or a first word it cannot read, may be another fleet.
      return extraArgs || (args[0] && (args[0].dyn || args[0].glob || args[0].s === '-s')) ? [unknown('fleet-list')] : [];
    // USE THE SCREEN is the owner's to give. The server refuses a ghost by the session it says it
    // is, and on this machine a request that says none is the owner's; so a ghost that cleared its
    // session from the environment first would be taken for the owner. The verb itself is refused
    // here, then, whatever the switches say, and so is a verb this cannot read (a variable, or one
    // xargs supplies), which might be it: unknown would run with the switches off.
    case 'fleet-ghost': {
      const refused = [{ kind: 'protected', what: 'fleet-ghost screen' }];
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (a.dyn || a.glob) return refused;
        if (/^--./.test(a.s)) { if (!a.s.includes('=') && !GHOST_CLI_BARE.has(a.s.slice(2))) k++; continue; }
        if (a.s === '-h') continue;
        return a.s === 'screen' ? refused : [];
      }
      return extraArgs ? refused : [];
    }
  }
  if (extraArgs && !READERS.has(prog)) return [unknown(prog)];
  if (prog === 'cd' || prog === 'pushd') {
    const to = args.find(a => a.dyn || !/^-/.test(a.s));
    if (!to) state.cwd = prog === 'cd' && !args.length ? ctx.userHome : state.cwd;
    else if (to.dyn || to.glob || to.s === '-') state.cwd = null;
    else state.cwd = state.cwd || path.isAbsolute(to.s) ? realish(path.resolve(state.cwd || '/', to.s)) : null;
    return [];
  }
  if (prog === 'popd') { state.cwd = null; return []; }
  // `set -e`, `set -o pipefail` and the like change nothing a command does; anything else can change
  // what a later pattern matches (dotglob takes in the dotfiles), so it is not guessed at.
  if (prog === 'set') return args.every(a => !a.dyn && /^([-+][euxvhCB]+|-o|\+o|pipefail|errexit|nounset|xtrace|verbose|noclobber)$/.test(a.s)) ? [] : [unknown('set')];
  if (prog === 'export' || prog === 'declare' || prog === 'typeset' || prog === 'local' || prog === 'readonly' || prog === 'unset') {
    for (const a of args) {
      if (a.dyn && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(a.lead)) return [unknown(prog)];
      const name = (a.lead || a.s).split('=')[0];
      if (SENSITIVE_ENV.test(name)) return [unknown(`${prog} ${name}`)];
    }
    return [];
  }
  if (prog === 'rg' && args.some(a => a.dyn || /^--pre(=|$)/.test(a.s))) return args.some(a => /^--pre/.test(a.s)) ? [unknown('rg --pre')] : [];
  if (prog === 'sort' && args.some(a => /^--compress-program/.test(a.s))) return [unknown('sort --compress-program')];
  if (prog === 'find') return findActs(args, ctx, state);
  if (prog === 'sed') return sedActs(args, ctx, state);
  if (/^[gmn]?awk$/.test(prog)) return awkActs(args);
  if (READERS.has(prog)) return [];
  if (WRITERS.has(prog)) return writerActs(prog, args, ctx, state);
  if (MAILERS.has(prog)) return [{ kind: 'program', program: prog, effects: ['message'] }];
  if (prog === 'curl') return curlActs(args, ctx, state);
  if (prog === 'wget') return wgetActs(args, ctx, state);
  if (prog === 'http' || prog === 'https' || prog === 'xh') return httpieActs(prog, args, ctx, state);
  if (prog === 'gh') return ghActs(args);
  if (prog === 'sqlite3') return sqliteActs(args, ctx, state);
  if (prog === 'psql' || prog === 'mysql' || prog === 'mariadb') return sqlClientActs(prog, args);
  if (prog === 'redis-cli') return redisActs(args);
  return [unknown(prog)];
}

// READING THE TEAM IS THE TEAM'S OWN BUSINESS. A principal that asked another ghost for something
// reads its answer with fleet-read, and that was held as a command it could not read, so the owner
// was asked to let one of their ghosts look at another. It reads quietly when what it reads is a
// ghost of this home, on this fleet: parsed the way bin/fleet-read parses, where every flag goes
// anywhere, --limit, --before and --unless take the next word, any other dash is refused, and the
// first two other words are the session and a count. Held: -s (another fleet's socket), a word it
// cannot read, a session that is not one of these ghosts, and anything fleet-read would not take.
// A SEND TO THE TEAM IS READ AS fleet-send READS IT. To another ghost of the team, on this fleet,
// is their conversation, not the world; another fleet (-s), a reply path, or a flag that makes it
// something other than a prompt is the owner's to allow. fleet-send reads its flags on BOTH sides of
// the session (bin/fleet-send, "ONE LOOP, ON BOTH SIDES OF THE SESSION"): before it, and straight
// after it up to the first word that is not exactly a flag, and `--` ends them wherever it stands.
// A flag with a value takes the next word whatever it spells, or nothing when none is left
// (`shift 2 || shift`). This walks the same loop over the same flags, so the words it judges as
// flags are the ones fleet-send will act on: `<ghost> --why x -s cf-work …` reaches another fleet
// and is held, while `<ghost> Read it -s now` and `<ghost> -- -s …` are prompts, and run. A word
// read as it runs, where a flag may still stand, could be any flag or several words, so it is held;
// past the flags it is only the prompt. And words appended by xargs land wherever the loop stopped.
// The flag lists are fleet-send's own; the suite reads both and says when they part.
export const SEND_FLAGS = {
  value: ['-s', '--reply-to', '--reply-dir', '--why'],
  bare: ['--anyway', '--now', '--after-turn', '--nudge', '--owner', '--explain', '--dequeue', '--would-queue',
    '--list-queue', '--unqueue', '--queued', '--stranded', '--requeue', '--discard'],
};
const SEND_VALUE = new Set(SEND_FLAGS.value), SEND_BARE = new Set(SEND_FLAGS.bare);
const SEND_OK = new Set(['--why', '--now', '--after-turn']);
// A SEND TO A GHOST THAT USES THIS COMPUTER is one ghost asking another, which can do anything the
// account can, to act for it: `{kind:'ghost'}`, held while this one's switch is off (decide).
function fleetSendActs(args, extraArgs, ctx) {
  let session = null, ended = false;
  for (let k = 0; k < args.length;) {
    const a = args[k];
    if (a.dyn || a.glob) return [unknown('fleet-send')];
    if (SEND_VALUE.has(a.s) || SEND_BARE.has(a.s)) {
      if (!SEND_OK.has(a.s)) return [unknown(`fleet-send ${a.s}`)];
      if (!SEND_VALUE.has(a.s)) { k++; continue; }
      const v = args[k + 1];
      if (v && (v.dyn || v.glob)) return [unknown('fleet-send')];
      k += v ? 2 : 1;
      continue;
    }
    if (a.s === '--') { ended = true; break; }
    if (session !== null) { ended = true; break; }
    session = a.s; k++;
  }
  // `--` before the session: the session is the word after it.
  if (session === null && ended) {
    const dd = args.findIndex(a => !a.dyn && a.s === '--');
    const w = args[dd + 1];
    if (w && !w.dyn && !w.glob) session = w.s;
  }
  if (extraArgs && !ended) return [unknown('fleet-send')];
  const to = reachesComputer(ctx, session);
  return to ? [{ kind: 'ghost', ghost: to }] : [];
}
const GHOST_SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const isGhost = (ctx, s) => typeof s === 'string' && GHOST_SLUG.test(s) && fs.existsSync(path.join(ctx.home, s, '.ghost.json'));
function fleetReadActs(args, ctx) {
  const held = [unknown('fleet-read')];
  const pos = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a.dyn || a.glob) return held;
    if (a.s === '--json') continue;
    if (['--limit', '--before', '--unless'].includes(a.s)) {
      const v = args[k + 1];
      if (!v || v.dyn || v.glob) return held;
      k++; continue;
    }
    if (/^-/.test(a.s)) return held;
    pos.push(a.s);
  }
  if (pos.length < 1 || pos.length > 2 || !isGhost(ctx, pos[0])) return held;
  if (pos[1] !== undefined && !/^\d{1,4}$/.test(pos[1])) return held;
  return [];
}

function shellActs(src, ctx, state) {
  let parsed;
  try { parsed = lex(src); } catch (e) { return [unknown(`a command it cannot read (${e.message})`)]; }
  const acts = [];
  for (const c of parsed.subs) acts.push(...commandActs(c, ctx, { cwd: state.cwd }));
  for (const c of parsed.cmds) acts.push(...commandActs(c, ctx, state));
  return acts;
}

// ── files ──
function resolveWord(w, ctx, state) {
  if (w.dyn) return { unknown: true };
  let s = w.s;
  if (!s) return { unknown: true };
  let area = false, rest = '';
  if (w.glob) {
    const cut = s.search(/[*?[{]/);
    const head = s.slice(0, cut);
    const dir = head.endsWith('/') ? head : path.dirname(head || '.');
    rest = head.includes('/') ? s.slice(dir.length).replace(/^\//, '') : s;
    s = dir;
    area = true;
  }
  if (!path.isAbsolute(s)) {
    if (!state.cwd) return { unknown: true };
    s = path.resolve(state.cwd, s);
  }
  return { path: realish(path.resolve(s)), area, rest };
}
const DEV_OK = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
function fileActs(op, w, ctx, state, deep = false, every = false) {
  if (!w.dyn && DEV_OK.test(w.s)) return [];
  const r = resolveWord(w, ctx, state);
  if (r.unknown) return [unknown('a file it names as it runs')];
  if (r.area) {
    // A pattern: what it matches is decided when it runs, so the folder it is in stands for it.
    // A pattern of one part that does not start with a dot matches no dotfile (sh leaves those out),
    // and in the ghost's own folder the guard's files are all dotfiles. `every` is find's: it walks
    // into dotfiles too.
    if (isProtected(r.path, ctx, false)) return [{ kind: 'protected', what: tilde(r.path, ctx) }];
    const plain = !every && r.rest && !r.rest.includes('/') && !/^[.[]/.test(r.rest);
    if (!(plain && inside(r.path, ctx.dir)) && isProtected(r.path, ctx, true)) return [unknown(`files matching ${w.s}`)];
  } else if (isProtected(r.path, ctx, deep)) return [{ kind: 'protected', what: tilde(r.path, ctx) }];
  // A skill is the ghost's own to write, but only as words: a skill that carries a hook or a
  // command line of its own would run outside this guard. Its text is read where it can be (the
  // Write and Edit tools, below); written any other way, nobody can see what is in it.
  if (op === 'write' && inside(r.path, path.join(ctx.dir, '.claude', 'skills')) && !state.content) return [unknown('a skill written without the editor')];
  if (inside(r.path, ctx.dir)) return [];
  return [{ kind: 'file', op, path: r.path }];
}
const tilde = (p, ctx) => (inside(p, ctx.userHome) ? `~${p.slice(ctx.userHome.length)}` : p);
const MODE_ARG = /^([ugoa]*[-+=][rwxXstugo]*,?)+$|^[0-7]{1,4}$/;
function writerActs(prog, args, ctx, state) {
  const files = [], into = [];
  let endOpts = false, recursive = false, link = false;
  const mode = prog === 'chmod' || prog === 'chown' || prog === 'chgrp' || prog === 'chflags';
  let owner = prog !== 'chmod' && mode;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (!endOpts && !a.dyn && a.s === '--') { endOpts = true; continue; }
    // chmod's mode may look like a flag (-x): it is the mode, never the file after it.
    if (prog === 'chmod' && !a.dyn && MODE_ARG.test(a.s)) continue;
    if (!endOpts && !a.dyn && (a.s === '-t' || a.s === '--target-directory')) { if (args[k + 1]) into.push(args[++k]); continue; }
    if (!endOpts && !a.dyn && /^--target-directory=/.test(a.s)) { into.push({ ...a, s: a.s.split('=').slice(1).join('=') }); continue; }
    if (!endOpts && !a.dyn && /^-/.test(a.s) && a.s !== '-') {
      if (/^-[a-zA-Z]*[rR]/.test(a.s) || a.s === '--recursive') recursive = true;
      if (/^-[a-zA-Z]*l/.test(a.s) || a.s === '--link') link = true;
      if (prog === 'truncate' && /^-[so]$/.test(a.s)) k++;
      continue;
    }
    if (owner) { owner = false; continue; }               // chown's owner, chgrp's group
    files.push(a);
  }
  if (prog === 'dd') {
    const of = args.find(a => /^of=/.test(a.lead || a.s));
    return of ? fileActs('write', { ...of, s: of.s.slice(3) }, ctx, state) : [];
  }
  if (!files.length && !into.length) return [];
  const del = prog === 'rm' || prog === 'rmdir' || prog === 'unlink' || prog === 'shred';
  const deep = del || prog === 'mv' || mode || recursive;
  let targets = files;
  if ((prog === 'cp' || prog === 'install') && !link) targets = into.length ? [] : files.slice(-1);
  if (prog === 'split') targets = files.slice(1, 2);
  return [...targets, ...into].flatMap(f => fileActs(del ? 'delete' : 'write', f, ctx, state, deep));
}
function findActs(args, ctx, state) {
  const roots = [];
  let k = 0;
  while (k < args.length && (args[k].dyn || !/^[-(!]/.test(args[k].s))) roots.push(args[k++]);
  if (!roots.length) roots.push({ s: '.', dyn: false, glob: false, lead: '.' });
  const acts = [];
  for (; k < args.length; k++) {
    const a = args[k];
    if (a.dyn) continue;
    if (/^-(exec|execdir|ok|okdir)$/.test(a.s)) {
      const end = args.findIndex((x, j) => j > k && !x.dyn && (x.s === ';' || x.s === '+'));
      const inner = args.slice(k + 1, end < 0 ? args.length : end).filter(x => x.s !== '{}');
      if (!inner.length) return [unknown('find -exec')];
      acts.push(...programActs(inner, ctx, state, true));
      k = end < 0 ? args.length : end;
    } else if (a.s === '-delete') {
      for (const r of roots) acts.push(...fileActs('delete', { ...r, glob: true, s: `${r.s.replace(/\/$/, '')}/*` }, ctx, state, true, true));
    } else if (/^-f(print|print0|printf|ls)$/.test(a.s)) {
      acts.push(...fileActs('write', args[k + 1] || { s: '', dyn: true }, ctx, state)); k++;
    }
  }
  return acts;
}
function sedActs(args, ctx, state) {
  let inPlace = false, script = null;
  const files = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a.dyn) { if (script === null && !args.slice(0, k).some(x => /^-(e|f)/.test(x.s))) return [unknown('sed')]; files.push(a); continue; }
    if (/^-i/.test(a.s) || /^--in-place/.test(a.s) || /^-[a-zA-Z]*i/.test(a.s) && !/^-[a-zA-Z]*[ef]$/.test(a.s)) { inPlace = true; continue; }
    if (a.s === '-e' || a.s === '--expression') { script = (script || '') + '\n' + (args[k + 1]?.s ?? ''); if (args[k + 1]?.dyn) return [unknown('sed')]; k++; continue; }
    if (a.s === '-f' || a.s === '--file') return [unknown('sed -f')];
    if (/^-/.test(a.s)) continue;
    if (script === null) { script = a.s; continue; }
    files.push(a);
  }
  if (script !== null && (/\/[gpiImMe0-9]*[ewW](\s|;|}|$)/.test(script) || /(^|[;{}\n])\s*([0-9$]+|\/[^/]*\/)?(,([0-9$]+|\/[^/]*\/))?\s*[ewW](\s|$)/.test(script)))
    return [unknown('sed with a command that writes or runs')];
  return inPlace ? files.flatMap(f => fileActs('write', f, ctx, state)) : [];
}
function awkActs(args) {
  let prog = null;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a.dyn && prog === null) return [unknown('awk')];
    if (a.s === '-f' || /^--file/.test(a.s)) return [unknown('awk -f')];
    if (a.s === '-v' || a.s === '-F') { k++; continue; }
    if (/^-/.test(a.s)) continue;
    prog = a.s; break;
  }
  if (prog === null) return [unknown('awk')];
  if (/\bsystem\b|\bgetline\b|\||\bprintf?\b[^;}]*>|\bfflush\b/.test(prog)) return [unknown('awk that writes or runs')];
  return [];
}

// ── requests ──
function urlAct(raw, method, defaultScheme = 'http') {
  let s = raw;
  if (/[{}[\]]/.test(s.replace(/^([a-z][a-z0-9+.-]*:\/\/)?\[[0-9a-f:.]+\]/i, ''))) return unknown('a list of addresses');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `${defaultScheme}://${s}`;
  let u;
  try { u = new URL(s); } catch { return unknown('an address it cannot read'); }
  const scheme = u.protocol.replace(/:$/, '');
  if (scheme === 'smtp' || scheme === 'smtps') return { kind: 'program', program: 'email', effects: ['message'], host: canonHost(u.host) };
  if (scheme !== 'http' && scheme !== 'https') return unknown(`a ${scheme} address`);
  const host = canonHost(u.host);
  if (!host) return unknown('an address it cannot read');
  return { kind: 'http', method, host, path: u.pathname || '/' };
}
const CURL_VALUE = new Set(['-X', '--request', '-H', '--header', '-d', '--data', '--data-raw', '--data-binary', '--data-ascii', '--data-urlencode',
  '--json', '-F', '--form', '--form-string', '-T', '--upload-file', '-o', '--output', '-u', '--user', '-A', '--user-agent', '-e', '--referer',
  '-b', '--cookie', '-c', '--cookie-jar', '-m', '--max-time', '--connect-timeout', '--retry', '--retry-delay', '--retry-max-time', '-w',
  '--write-out', '--url', '-E', '--cert', '--key', '--cacert', '--capath', '--output-dir', '-r', '--range', '-z', '--time-cond', '--limit-rate',
  '--max-filesize', '-y', '--speed-time', '-Y', '--speed-limit', '-D', '--dump-header', '--trace', '--trace-ascii', '--stderr', '-C',
  '--continue-at', '--oauth2-bearer', '--proto', '--proto-redir', '--max-redirs', '--ciphers', '--tls-max', '--keepalive-time', '--mail-from',
  '--mail-rcpt', '--mail-auth', '--aws-sigv4', '--user-agent']);
const CURL_UNKNOWN = new Set(['-x', '--proxy', '-K', '--config', '--resolve', '--connect-to', '--unix-socket', '--abstract-unix-socket',
  '--request-target', '-Q', '--quote', '--interface', '--dns-servers', '--doh-url', '-:', '--next', '--variable', '-U', '--proxy-user', '-P', '--ftp-port']);
const CURL_FLAGS = new Set(['-s', '--silent', '-S', '--show-error', '-f', '--fail', '--fail-with-body', '-L', '--location', '-k', '--insecure', '-v',
  '--verbose', '-i', '--include', '-I', '--head', '-G', '--get', '-O', '--remote-name', '--remote-name-all', '-J', '--remote-header-name', '-N',
  '--no-buffer', '--compressed', '-g', '--globoff', '-n', '--netrc', '-#', '--progress-bar', '--http1.1', '--http2', '--http1.0', '-4', '-6',
  '-R', '--remote-time', '--create-dirs', '--raw', '--no-keepalive', '--no-sessionid', '--ssl', '--ssl-reqd', '--tlsv1.2', '--tlsv1.3',
  '--retry-all-errors', '--retry-connrefused', '--location-trusted', '--post301', '--post302', '--post303', '--digest', '--basic', '--anyauth',
  '--no-progress-meter', '--path-as-is', '-q', '--disable', '-j', '--junk-session-cookies', '-Z', '--parallel', '-V', '--version', '-h', '--help']);
function curlActs(args, ctx, state) {
  let method = null, head = false, data = false, upload = false, get = false;
  const urls = [], acts = [];
  const value = (flag, v) => {
    if (flag === '-X' || flag === '--request') { if (v.dyn) return unknown('curl -X'); method = v.s.toUpperCase(); }
    else if (['-d', '--data', '--data-raw', '--data-binary', '--data-ascii', '--data-urlencode', '--json', '-F', '--form', '--form-string'].includes(flag)) data = true;
    else if (flag === '-T' || flag === '--upload-file') upload = true;
    else if (flag === '--url') urls.push(v);
    else if (['-o', '--output', '-D', '--dump-header', '--trace', '--trace-ascii', '--stderr', '-c', '--cookie-jar'].includes(flag)) {
      if (v.dyn || v.s !== '-') acts.push(...fileActs('write', v, ctx, state));
    } else if (flag === '--output-dir') acts.push(...fileActs('write', v, ctx, state));
    else if (flag === '--mail-rcpt') acts.push({ kind: 'program', program: 'email', effects: ['message'] });
    return null;
  };
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a.dyn && !/^-/.test(a.lead)) { urls.push(a); continue; }
    const s = a.s;
    if (s === '--') { for (const r of args.slice(k + 1)) urls.push(r); break; }
    if (/^--/.test(s)) {
      const [flag, inline] = s.includes('=') ? [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)] : [s, null];
      if (CURL_UNKNOWN.has(flag)) return [unknown(`curl ${flag}`)];
      if (CURL_VALUE.has(flag)) {
        const v = inline !== null ? { ...a, s: inline } : args[++k];
        if (!v) return [unknown('curl')];
        const bad = value(flag, v); if (bad) return [bad];
        continue;
      }
      if (CURL_FLAGS.has(flag)) { if (flag === '--head') head = true; if (flag === '--get') get = true; if (flag === '--remote-name' || flag === '--remote-name-all') acts.push(...fileActs('write', { s: '.', dyn: false, lead: '.' }, ctx, state)); continue; }
      return [unknown(`curl ${flag}`)];
    }
    if (/^-./.test(s)) {
      // A cluster of short flags; the first that takes a value takes the rest of the word, or the next.
      for (let j = 1; j < s.length; j++) {
        const f = `-${s[j]}`;
        if (CURL_UNKNOWN.has(f)) return [unknown(`curl ${f}`)];
        if (CURL_VALUE.has(f)) {
          const rest = s.slice(j + 1);
          const v = rest ? { ...a, s: rest } : args[++k];
          if (!v) return [unknown('curl')];
          const bad = value(f, v); if (bad) return [bad];
          break;
        }
        if (!CURL_FLAGS.has(f)) return [unknown(`curl ${f}`)];
        if (f === '-I') head = true;
        if (f === '-G') get = true;
        if (f === '-O') acts.push(...fileActs('write', { s: '.', dyn: false, lead: '.' }, ctx, state));
      }
      continue;
    }
    urls.push(a);
  }
  if (!urls.length) return [...acts, unknown('curl without an address')];
  if (method && !METHODS.has(method)) return [unknown(`curl -X ${method}`)];
  const m = method || (head ? 'HEAD' : upload ? 'PUT' : data && !get ? 'POST' : 'GET');
  for (const u of urls) acts.push(u.dyn ? unknown('an address it builds as it runs') : urlAct(u.s, m));
  return acts;
}
const WGET_VALUE = new Set(['-O', '--output-document', '-o', '--output-file', '-a', '--append-output', '-P', '--directory-prefix', '--header', '--method',
  '--body-data', '--body-file', '--post-data', '--post-file', '-U', '--user-agent', '--user', '--password', '--http-user', '--http-password', '-T',
  '--timeout', '-t', '--tries', '-w', '--wait', '--limit-rate', '-B', '--base', '--load-cookies', '--save-cookies', '-Q', '--quota', '--referer',
  '-l', '--level', '-A', '--accept', '-R', '--reject', '-D', '--domains', '--ca-certificate', '--certificate', '--private-key']);
const WGET_UNKNOWN = new Set(['-e', '--execute', '-i', '--input-file', '--use-askpass', '-b', '--background']);
function wgetActs(args, ctx, state) {
  let method = null, post = false, spider = false, out = null, prefix = null;
  const urls = [], acts = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a.dyn && !/^-/.test(a.lead)) { urls.push(a); continue; }
    const s = a.s;
    if (/^-/.test(s)) {
      const [flag, inline] = /^--/.test(s) && s.includes('=') ? [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)] : [s, null];
      if (WGET_UNKNOWN.has(flag)) return [unknown(`wget ${flag}`)];
      if (WGET_VALUE.has(flag)) {
        const v = inline !== null ? { ...a, s: inline } : args[++k];
        if (!v) return [unknown('wget')];
        if (flag === '--method') { if (v.dyn) return [unknown('wget --method')]; method = v.s.toUpperCase(); }
        if (flag === '--post-data' || flag === '--post-file') post = true;
        if (flag === '-O' || flag === '--output-document') out = v;
        if (flag === '-P' || flag === '--directory-prefix') prefix = v;
        if (['-o', '--output-file', '-a', '--append-output', '--save-cookies'].includes(flag)) acts.push(...fileActs('write', v, ctx, state));
        continue;
      }
      if (flag === '--spider') { spider = true; continue; }
      if (/^-(q|v|nv|S|N|c|r|k|p|np|nc|nd|nH|x|4|6|m|H|L)$/.test(flag) || /^--(quiet|verbose|no-verbose|server-response|continue|recursive|convert-links|page-requisites|no-parent|no-check-certificate|content-disposition|no-cache|mirror|span-hosts|relative|timestamping|no-clobber)$/.test(flag)) continue;
      return [unknown(`wget ${flag}`)];
    }
    urls.push(a);
  }
  if (!urls.length) return [unknown('wget without an address')];
  if (method && !METHODS.has(method)) return [unknown(`wget --method ${method}`)];
  if (!spider) {
    if (out) { if (out.dyn || out.s !== '-') acts.push(...fileActs('write', out, ctx, state)); }
    else acts.push(...fileActs('write', prefix || { s: '.', dyn: false, lead: '.' }, ctx, state));
  }
  const m = method || (post ? 'POST' : spider ? 'HEAD' : 'GET');
  for (const u of urls) acts.push(u.dyn ? unknown('an address it builds as it runs') : urlAct(u.s, m));
  return acts;
}
function httpieActs(prog, args, ctx, state) {
  let method = null, url = null, data = false, offline = false;
  const acts = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (!a.dyn && /^-/.test(a.s)) {
      if (/^--(offline)$/.test(a.s)) { offline = true; continue; }
      if (/^-(a|p|s|o)$|^--(auth|print|pretty|style|timeout|verify|cert|cert-key|output|session|session-read-only|max-redirects)$/.test(a.s)) {
        if (/^(-o|--output|--session)$/.test(a.s)) acts.push(...fileActs('write', args[k + 1] || { s: '', dyn: true }, ctx, state));
        k++; continue;
      }
      if (/^-(f|j|v|h|b|d|F|I|q)$|^--(form|json|verbose|headers|body|download|follow|ignore-stdin|check-status|quiet)$/.test(a.s)) continue;
      return [unknown(`${prog} ${a.s.split('=')[0]}`)];
    }
    if (url === null) {
      if (!a.dyn && method === null && /^[A-Z]+$/.test(a.s)) { method = a.s; continue; }
      if (a.dyn) return [unknown('an address it builds as it runs')];
      url = a.s.startsWith(':') ? `localhost${a.s}` : a.s;
      continue;
    }
    if (!a.dyn && /^[^=:@]*(:=|=|@)/.test(a.s) && !/^[^=]*==/.test(a.s)) data = true;
    if (a.dyn) data = true;
  }
  if (url === null) return [unknown(prog)];
  if (offline) return acts;
  if (method && !METHODS.has(method)) return [unknown(`${prog} ${method}`)];
  acts.push(urlAct(url, method || (data ? 'POST' : 'GET'), prog === 'https' ? 'https' : 'http'));
  return acts;
}
const GH_READ = new Set(['list', 'view', 'status', 'diff', 'checks']);
function ghActs(args) {
  if (args.some(a => a.dyn && !/^-/.test(a.lead) && args.indexOf(a) < 2)) return [unknown('gh')];
  const [noun, verb] = args.map(a => a.s);
  if (noun === 'api') {
    let method = null, fields = false, host = 'api.github.com', ep = null;
    for (let k = 1; k < args.length; k++) {
      const a = args[k];
      if (a.s === '-X' || a.s === '--method') { method = args[++k]?.s?.toUpperCase(); continue; }
      if (/^-(f|F)$|^--(raw-field|field|input)$/.test(a.s)) { fields = true; k++; continue; }
      if (a.s === '--hostname') { host = args[++k]?.s; continue; }
      if (/^-(H|q|t)$|^--(header|jq|template|cache|preview)$/.test(a.s)) { k++; continue; }
      if (/^-/.test(a.s)) continue;
      if (a.dyn) return [unknown('gh api')];
      ep = a.s;
    }
    if (!ep) return [unknown('gh api')];
    const m = method || (fields || ep === 'graphql' ? 'POST' : 'GET');
    if (!METHODS.has(m)) return [unknown(`gh api -X ${m}`)];
    return [urlAct(`https://${host}/${ep.replace(/^\//, '')}`, m)];
  }
  if (noun === 'search' || (noun === 'auth' && verb === 'status') || GH_READ.has(verb)) return [{ kind: 'http', method: 'GET', host: 'api.github.com', path: `/${noun || ''}` }];
  return [{ kind: 'program', program: `gh ${noun || ''} ${verb || ''}`.trim(), effects: ['message', 'data'], host: 'api.github.com' }];
}
const SQL_WRITE = /\b(insert|update|delete|drop|create|alter|replace|truncate|attach|detach|vacuum|reindex|grant|revoke|merge|upsert|copy)\b|\bpragma\s+\w+\s*=/i;
const SQL_READ = /^\s*(select|with|explain|pragma|show|describe|desc)\b/i;
function sqlVerdict(prog, sql, where) {
  if (/(^|\n)\s*\.(shell|system|output|once|import|backup|restore|save|load|read|excel|cd)\b/.test(sql)) return [unknown(`${prog} .command`)];
  if (SQL_WRITE.test(sql)) return [{ kind: 'program', program: prog, effects: ['data'], ...(where || {}) }];
  if (SQL_READ.test(sql) || /^\s*\.(tables|schema|headers|mode|indexes|dump)\b/.test(sql)) return [];
  return [unknown(prog)];
}
function sqliteActs(args, ctx, state) {
  const rest = args.filter(a => a.dyn || !/^-/.test(a.s));
  if (rest.some(a => a.dyn) || rest.length < 2) return [unknown('sqlite3')];
  const [db, ...sql] = rest;
  const v = sqlVerdict('sqlite3', sql.map(a => a.s).join(' '));
  if (v.length && v[0].kind === 'program') {
    const f = fileActs('write', db, ctx, state);
    return f.length ? f : [];
  }
  return v;
}
function sqlClientActs(prog, args) {
  const k = args.findIndex(a => !a.dyn && (a.s === '-c' || a.s === '--command' || a.s === '-e' || a.s === '--execute'));
  const inline = args.find(a => !a.dyn && /^--(command|execute)=/.test(a.s));
  const sql = inline ? { ...inline, s: inline.s.split('=').slice(1).join('=') } : k >= 0 ? args[k + 1] : null;
  if (!sql || sql.dyn) return [unknown(prog)];
  return sqlVerdict(prog, sql.s);
}
const REDIS_READ = new Set(['get', 'mget', 'keys', 'scan', 'ttl', 'pttl', 'exists', 'type', 'strlen', 'hget', 'hgetall', 'hkeys', 'hvals', 'hlen',
  'lrange', 'llen', 'smembers', 'scard', 'zrange', 'zcard', 'info', 'ping', 'dbsize']);
function redisActs(args) {
  let k = 0;
  while (k < args.length && !args[k].dyn && /^-/.test(args[k].s)) k += /^-(h|p|a|n|u)$/.test(args[k].s) ? 2 : 1;
  const c = args[k];
  if (!c || c.dyn) return [unknown('redis-cli')];
  return REDIS_READ.has(c.s.toLowerCase()) ? [] : [{ kind: 'program', program: 'redis-cli', effects: ['data'] }];
}

// ── a connected app's tool, by the words in its name ──
// The VERB decides: get_orders reads orders and spends nothing, create_order spends, send_email
// sends. A noun says more only beside a verb that changes something.
const MONEY_VERBS = new Set(['pay', 'purchase', 'buy', 'checkout', 'charge', 'refund', 'transfer', 'subscribe', 'donate', 'tip', 'book', 'reserve', 'order']);
const MONEY_NOUNS = new Set(['order', 'orders', 'payment', 'payments', 'invoice', 'invoices', 'charges', 'subscription', 'subscriptions', 'billing',
  'transfers', 'purchase', 'purchases', 'booking', 'bookings', 'cart', 'checkout']);
const MESSAGE_VERBS = new Set(['send', 'post', 'reply', 'comment', 'tweet', 'publish', 'notify', 'invite', 'share', 'forward', 'dm', 'broadcast', 'announce', 'text', 'email', 'message']);
const MESSAGE_NOUNS = new Set(['message', 'messages', 'email', 'emails', 'mail', 'sms', 'chat', 'comment', 'comments', 'post', 'posts', 'reply', 'telegram', 'whatsapp', 'slack']);
const DATA_VERBS = new Set(['create', 'update', 'delete', 'remove', 'write', 'edit', 'set', 'add', 'put', 'patch', 'insert', 'upsert', 'move', 'rename',
  'archive', 'trash', 'upload', 'modify', 'save', 'cancel', 'complete', 'mark', 'log', 'reschedule', 'shift', 'assign', 'copy', 'clear', 'reset',
  'drop', 'import', 'restore', 'revoke', 'grant', 'approve', 'reject', 'merge', 'close', 'start', 'stop', 'run', 'execute', 'spawn', 'draft',
  'interrupt', 'pause', 'resume', 'wake', 'reopen', 'answer', 'queue', 'unqueue', 'register', 'apply', 'submit', 'enable', 'disable']);
const READ_WORDS = new Set(['get', 'list', 'search', 'read', 'find', 'fetch', 'query', 'describe', 'view', 'show', 'count', 'lookup', 'check',
  'status', 'download', 'export', 'inspect', 'stats', 'history', 'digest', 'inbox', 'worktrees', 'projects', 'preview', 'render', 'thumbnail',
  'metadata', 'permissions', 'whoami', 'usage', 'profiles', 'resources', 'info', 'detail', 'details', 'suggest']);
// The ghost's own tools: what fleet-ghost can do (the server judges each verb by who asks), and
// its hand on its own ledger items (mods/ghostfleet), as fleet-ledger close/drop/add.
const GHOST_TOOLS = new Set(['mcp__ghostfleet__fleet_ghost',
  'mcp__ghostfleet__ledger_close', 'mcp__ghostfleet__ledger_drop', 'mcp__ghostfleet__ledger_add']);
// READING THE TEAM, as fleet-read and fleet-list do from a shell (fleetReadActs): its own fleet and
// a ghost of this home. `project` is another fleet, as -s is, and so is a tool that reads every
// fleet there is (the digest, the projects list): those were read quietly before, and are held.
const TEAM_READS = new Set(['mcp__ghostfleet__fleet_list', 'mcp__ghostfleet__fleet_worktrees', 'mcp__ghostfleet__fleet_inbox']);
const GHOST_READS = new Set(['mcp__ghostfleet__fleet_read', 'mcp__ghostfleet__fleet_history']);
const EVERY_FLEET = new Set(['mcp__ghostfleet__fleet_digest', 'mcp__ghostfleet__fleet_projects']);
function words(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
function mcpActs(tool, i, ctx) {
  if (GHOST_TOOLS.has(tool)) return [];
  // The screen's tools ask the server about every press themselves (screenDecide), with what is
  // under the pointer; here they are only what an owner's --tool rule can name.
  if (tool.startsWith(SCREEN_TOOL)) return [{ kind: 'tool', tool, effects: [] }];
  const name = tool.split('__').at(-1);
  if (EVERY_FLEET.has(tool)) return [unknown(name)];
  if (TEAM_READS.has(tool) || GHOST_READS.has(tool)) {
    if (i.project !== undefined && i.project !== null && i.project !== '') return [unknown(`${name} of another fleet`)];
    return !GHOST_READS.has(tool) || isGhost(ctx, i.session) ? [] : [unknown(name)];
  }
  // The fleet's own tools that act on a session (send, queue, answer, interrupt …), aimed at a ghost
  // that uses this computer: the same as fleet-send to it, whatever else the tool's name says.
  const to = /^mcp__ghostfleet__/.test(tool) ? reachesComputer(ctx, i.session) : null;
  const toGhost = to ? [{ kind: 'ghost', ghost: to }] : [];
  return [...toGhost, ...toolActs(tool, ctx)];
}
function toolActs(tool) {
  const parts = tool.split('__');
  const ws = words(parts.slice(2).join('_') || parts.at(-1));
  const effects = new Set();
  const changes = ws.some(w => DATA_VERBS.has(w) || MONEY_VERBS.has(w) || MESSAGE_VERBS.has(w));
  const reads = ws.some(w => READ_WORDS.has(w));
  if (ws.some(w => MONEY_VERBS.has(w)) && !(reads && ws[0] !== 'order' && READ_WORDS.has(ws[0]))) effects.add('money');
  if (ws.some(w => MESSAGE_VERBS.has(w)) && !(reads && READ_WORDS.has(ws[0]))) effects.add('message');
  if (ws.some(w => DATA_VERBS.has(w))) {
    effects.add('data');
    if (ws.some(w => MONEY_NOUNS.has(w))) effects.add('money');
    if (ws.some(w => MESSAGE_NOUNS.has(w)) && !ws.includes('draft')) effects.add('message');
  }
  if (effects.size) return [{ kind: 'tool', tool, effects: [...effects, ...(effects.has('data') ? [] : ['data'])] }];
  if (reads && !changes) return [];
  return [unknown(tool)];
}

// ── the built-in tools ──
const QUIET_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'TodoWrite', 'TodoRead', 'Task', 'Agent', 'ToolSearch', 'Skill',
  'BashOutput', 'TaskOutput', 'TaskGet', 'TaskList', 'TaskCreate', 'TaskUpdate', 'TaskStop', 'KillShell', 'KillBash', 'ExitPlanMode',
  'EnterPlanMode', 'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool', 'AskUserQuestion', 'WebSearch', 'McpTaskCheck',
  'ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'SendFeedback']);

// A skill's file as it would read after this call: an edit is judged on the whole result, since
// `!` before the edit and a backtick after it make a command line neither half shows.
function afterEdit(tool, i, file) {
  if (tool === 'Write') return String(i.content ?? '');
  if (tool === 'NotebookEdit') return String(i.new_source ?? '');
  let have = '';
  try { have = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') return null; }
  const edits = tool === 'Edit' ? [i] : Array.isArray(i.edits) ? i.edits : null;
  if (!edits) return null;
  for (const e of edits) {
    const from = String(e?.old_string ?? ''), to = String(e?.new_string ?? '');
    have = !from ? to + have : e.replace_all ? have.split(from).join(to) : have.replace(from, () => to);
  }
  return have;
}
// What in a skill's text runs without a tool call: a `hooks:` key in its frontmatter, and the
// !`command` lines Claude Code runs as it loads one.
const RUNS_SOMETHING = /^\s*hooks\s*:|!`/m;

// ── classify: every act a call would do ──────────────────────────────────────────────────────
export function classify(tool, input, ctx) {
  const i = input && typeof input === 'object' ? input : {};
  const state = { cwd: ctx.cwd };
  if (tool === 'Bash') {
    const cmd = String(i.command || '');
    return withEffects(shellActs(cmd, ctx, state));
  }
  if (tool === 'WebFetch') return withEffects([urlAct(String(i.url || ''), 'GET', 'https')]);
  if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
    const p = String(i.file_path || i.notebook_path || '');
    if (!path.isAbsolute(p)) return [unknown(`${tool} with a relative path`)];
    const acts = fileActs('write', { s: p, dyn: false, glob: false, lead: p }, ctx, { ...state, content: true });
    if (!acts.length && inside(realish(path.resolve(p)), path.join(ctx.dir, '.claude', 'skills'))) {
      const text = afterEdit(tool, i, realish(path.resolve(p)));
      if (text === null) return [unknown('a skill it cannot read')];
      if (RUNS_SOMETHING.test(text)) return [{ kind: 'protected', what: 'a skill that runs commands of its own' }];
    }
    return withEffects(acts);
  }
  if (/^mcp__/.test(tool)) return withEffects(mcpActs(tool, i, ctx));
  if (QUIET_TOOLS.has(tool)) return [];
  return [unknown(tool)];
}
// Each act's effects: what a request does follows from its method and its path; a file outside the
// ghost's folder is data. A request to the server that answers the holds is the ghost answering
// for the owner, and is protected wherever it is spelled.
const MONEY_PATH = /(^|[/_.-])(orders?|payments?|pay|checkout|charges?|invoices?|purchases?|subscriptions?|billing|refunds?|transfers?|buy|carts?|donations?)([/_.-]|$)/i;
const MESSAGE_PATH = /(^|[/_.-])(send|messages?|mail|emails?|sms|texts?|chat|posts?|tweets?|comments?|notify|notifications?|webhooks?|sendmail)([/_.-]|$)/i;
const MESSAGE_HOSTS = /(^|\.)(api\.telegram\.org|hooks\.slack\.com|slack\.com|discord\.com|discordapp\.com|api\.twilio\.com|api\.sendgrid\.com|api\.mailgun\.net|api\.postmarkapp\.com|api\.resend\.com|gmail\.googleapis\.com|graph\.facebook\.com|api\.twitter\.com|api\.x\.com|api\.whatsapp\.com)$/i;
function withEffects(acts) {
  return acts.map((a) => {
    if (a.kind === 'file') return { ...a, effects: ['data'] };
    if (a.kind !== 'http') return a;
    const effects = new Set();
    if (!READ_METHODS.has(a.method)) {
      effects.add('data');
      if (MONEY_PATH.test(a.path)) effects.add('money');
      if (MESSAGE_PATH.test(a.path) || MESSAGE_HOSTS.test(a.host.replace(/:\d+$/, ''))) effects.add('message');
    }
    return { ...a, effects: [...effects] };
  });
}

// ── the verdict ──────────────────────────────────────────────────────────────────────────────
// allow, hold (with what is held and why), or deny (the guard itself). An act is held for each
// switch its effects are under, for a new web address, and for each confirmed rule it matches.
// Two more hold it whatever the four switches say: a call that cannot be read (`unknown`), and a
// file outside the ghost's folder (`folder`, when no switch holds it already), since either can
// write the guard's own files a way PROTECTED cannot see (the head of this file). Always lets an
// act through for its exact scope; a host allowed answers only "a new web address".
//   `computer` is USE THIS COMPUTER, and only the server passes it (lib/ghosts.mjs guardCheck):
// then only a confirmed rule holds, and every act something else would have held is returned as
// `ran`, for the server to audit. PROTECTED is denied either way.
export function decide(tool, input, guard, ctx, { computer = false } = {}) {
  const g = guardOf(guard);
  const acts = classify(tool, input, ctx).map(a => protectHttp(a, ctx));
  const prot = acts.find(a => a.kind === 'protected');
  if (prot) return { verdict: 'deny', protected: prot.what, acts: [prot] };
  const fp = fingerprint(tool, input);
  const on = g.switches;
  const rules = g.rules.filter(r => r.state === 'on');
  const held = [], ran = [];
  for (const a of acts) {
    const reasons = [], ruled = [];
    if (a.kind === 'unknown') { if (!g.allows.some(x => x.kind === 'call' && x.fp === fp)) reasons.push('unknown'); }
    else {
      for (const e of a.effects || []) if (on[e]) reasons.push(e);
      if (a.host && on.host && !hostAllowed(g, a.host)) reasons.push('host');
      if (a.kind === 'file' && !reasons.length) reasons.push('folder');
      if (a.kind === 'ghost') reasons.push('computer');
      for (const r of rules) if (matches(r.rule, a)) ruled.push(`rule:${r.id}`);
      if ((reasons.length || ruled.length) && g.allows.some(x => allowCovers(x, a))) { reasons.length = 0; ruled.length = 0; }
    }
    if (computer) {
      if (ruled.length) held.push({ ...a, reasons: ruled });
      else if (reasons.length) ran.push({ ...a, reasons: [...new Set(reasons)] });
    } else if (reasons.length || ruled.length) held.push({ ...a, reasons: [...new Set([...reasons, ...ruled])] });
  }
  if (held.length) return { verdict: 'hold', acts: held, fp };
  return ran.length ? { verdict: 'allow', fp, ran } : { verdict: 'allow', fp };
}
// THE SERVER THAT ANSWERS THE HOLDS is reached on its port by ANY name: localhost, an address, a
// name that resolves to this machine, with a Host header set by hand. So the port decides, whatever
// the host, and so does the path that answers for the owner.
function protectHttp(a, ctx) {
  if (a.kind !== 'http' && !(a.kind === 'program' && a.host)) return a;
  const m = /^(.*?)(?::(\d+))?$/.exec(a.host || '');
  const port = m && m[2] ? m[2] : null;
  if (port && ctx.ports.includes(port)) return { kind: 'protected', what: `${a.host}${a.path || ''}` };
  if (m && m[1] === '127.0.0.1' && /^\/api\/ghosts/.test(a.path || '')) return { kind: 'protected', what: `${a.host}${a.path || ''}` };
  return a;
}
const hostAllowed = (g, host) => g.allows.some(x => (x.kind === 'host' || x.kind === 'http') && x.host === host);
function allowCovers(x, a) {
  if (a.kind === 'screen') return x.kind === 'screen' && !!a.press && !a.blind && !!screenName(a) && x.process === a.process && x.name === screenName(a) && x.type === a.type;
  if (a.kind === 'http') return x.kind === 'http' && x.method === a.method && x.host === a.host && x.path === a.path;
  if (a.kind === 'program') return x.kind === 'program' && x.program === a.program;
  if (a.kind === 'tool') return x.kind === 'tool' && x.tool === a.tool;
  if (a.kind === 'file') return x.kind === 'file' && x.path === a.path;
  if (a.kind === 'ghost') return x.kind === 'ghost' && x.ghost === a.ghost;
  return false;
}
function globRe(p) { return new RegExp(`^${p.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`); }
export function matches(rule, a) {
  if (!rule) return false;
  if (rule.click) return a.kind === 'screen' && !!a.press && !a.blind && [a.name, a.help].some(n => n && globRe(rule.click).test(screenNorm(n)));
  if (a.kind === 'screen') return false;
  if (rule.program) return a.kind === 'program' && (a.program === rule.program || a.program.split(' ')[0] === rule.program);
  if (rule.tool) return a.kind === 'tool' && globRe(rule.tool).test(a.tool);
  if (a.kind !== 'http' && !(a.kind === 'program' && a.host)) return false;
  if (a.kind !== 'http') return false;
  if (rule.method !== '*' && rule.method !== a.method) return false;
  const rh = rule.host, ah = a.host;
  if (rh !== ah && !(rh.indexOf(':') < 0 && ah.replace(/:\d+$/, '') === rh)) return false;
  return globRe(rule.path || '/*').test(a.path);
}
// What Always adds for one held act: its exact scope, and the host, when the host was a reason.
export function allowsFor(a, fp) {
  // A press on a named thing: that thing in that program, from now on. One with no name is the same
  // as every other one with no name, so Always is for this exact press only.
  if (a.kind === 'screen') return screenName(a) && !a.blind ? [{ kind: 'screen', process: a.process, name: screenName(a), type: a.type }] : [{ kind: 'call', fp, label: screenLabel(a) }];
  const out = [];
  if (a.kind === 'http') out.push({ kind: 'http', method: a.method, host: a.host, path: a.path });
  else if (a.kind === 'program') out.push({ kind: 'program', program: a.program });
  else if (a.kind === 'tool') out.push({ kind: 'tool', tool: a.tool });
  else if (a.kind === 'file') out.push({ kind: 'file', path: a.path });
  else if (a.kind === 'ghost') out.push({ kind: 'ghost', ghost: a.ghost });
  else if (a.kind === 'unknown') out.push({ kind: 'call', fp, label: a.what });
  if (a.host && (a.reasons || []).includes('host') && a.kind !== 'http') out.push({ kind: 'host', host: a.host });
  return out;
}
// What a held act keeps in .ghost.json and sends the screen: never a command line, never a body or
// a header, so a key typed into one by mistake is not shown again.
export function actOf(a) {
  const base = { kind: a.kind, reasons: (a.reasons || []).slice(0, 8) };
  if (a.kind === 'screen') {
    return { ...base, action: a.action, name: a.name, type: a.type, process: a.process, window: a.window,
             ...(a.help ? { help: a.help } : {}), ...(a.key ? { key: a.key } : {}), ...(a.blind ? { blind: true } : {}) };
  }
  if (a.kind === 'http') return { ...base, method: a.method, host: a.host, path: String(a.path).slice(0, 160) };
  if (a.kind === 'file') return { ...base, op: a.op, path: String(a.path).slice(0, 200) };
  if (a.kind === 'program') return { ...base, program: a.program, ...(a.host ? { host: a.host } : {}) };
  if (a.kind === 'tool') return { ...base, tool: a.tool };
  if (a.kind === 'ghost') return { ...base, ghost: a.ghost };
  return { ...base, what: String(a.what || '').slice(0, 60) };
}

// ── USE THE SCREEN: a press on a Windows app, judged by what is under it ─────────────────────
// The ghost's screen tool (mcp/ghost-screen.mjs) reads the element a click would land on, or the
// one a key would go to, BEFORE it presses anything, and asks the server (lib/ghosts.mjs
// screenCheck), which asks this. What decides is that element's name, as UI Automation reads it out
// of the app, and never what the ghost says it is clicking: a click by name and a click at a point
// are judged the same way, on the same reading.
//   Three switches (guard.screen), all on until the owner turns one off: a press on something that
// issues, authorizes or sends (`issue`); one that deletes or voids, or cancels a record (`void`);
// and one on something with no name to read (`unknown`). The owner's own `{click}` rules hold on
// top of them. They hold with Use this computer on as well, which the screen needs: that switch
// trusts the calls a ghost makes, and this is about the buttons it presses.
//   What a person reads on a button is a word in their language, so each list has the forms an app
// prints in English and in Spanish: the infinitive, the imperative and the noun.
export const SCREEN_SWITCHES = ['issue', 'void', 'unknown'];
export const SCREEN_TOOL = 'mcp__ghost-screen__';
// Who may use the screen: `{ <slug>: { created, at, by } }` beside the ghosts, written only by the
// owner's route, PROTECTED, and counted only for the ghost whose `created` it names, read the way
// Use this computer's own file is (COMPUTER_FILE, above), which the screen needs on as well.
export const SCREEN_FILE = '.ghostfleet-screen.json';
export function readScreen(home) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, SCREEN_FILE), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}
export const screenOf = computerOf;

const ISSUE_WORDS = new Set(['emitir', 'emita', 'emite', 'emision', 'emitida', 'emitido', 'autorizar', 'autorice', 'autoriza', 'autorizacion',
  'enviar', 'envie', 'envia', 'envio', 'reenviar', 'reenvie', 'reenvio', 'transmitir', 'transmita', 'facturar', 'facture', 'firmar', 'firme',
  'issue', 'authorize', 'authorise', 'authorization', 'authorisation', 'send', 'resend', 'submit', 'transmit']);
const VOID_WORDS = new Set(['eliminar', 'elimine', 'elimina', 'eliminacion', 'anular', 'anule', 'anula', 'anulacion', 'borrar', 'borre', 'borra',
  'suprimir', 'suprima', 'delete', 'void', 'erase', 'purge']);
// Cancel is held only beside a record: a dialog's own Cancel button closes the dialog and changes
// nothing, and holding every one of them would teach the owner to tap Allow without reading.
const CANCEL_WORDS = new Set(['cancelar', 'cancele', 'cancela', 'cancelacion', 'cancel', 'cancellation']);
const RECORD_WORDS = new Set(['factura', 'facturas', 'comprobante', 'comprobantes', 'documento', 'documentos', 'registro', 'registros', 'venta', 'ventas',
  'pedido', 'pedidos', 'nota', 'notas', 'retencion', 'retenciones', 'invoice', 'invoices', 'record', 'records', 'document', 'documents', 'receipt',
  'receipts', 'sale', 'sales', 'order', 'orders', 'note', 'notes']);
// A name as the guard compares it: lower case, no accents, no `&` (a Windows mnemonic, the
// underlined letter of "&Emitir"), one space between words.
export function screenNorm(s) {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, '').toLowerCase()
    .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}
const screenWordsOf = (s) => screenNorm(s).split(/[^a-z0-9]+/).filter(Boolean);
const screenName = (a) => screenNorm(a.name) || screenNorm(a.help);
const screenLabel = (a) => (a.blind ? `${a.key} in ${a.name ? `"${a.name}"` : 'a field'}` : screenName(a) ? `"${screenName(a)}"` : `a ${a.type || 'thing'} with no name`).slice(0, LIMITS.label);
// What a press on this element would do, as far as its words say: issue, void, and unknown when
// there are no words at all. The name and its tooltip both count: an icon-only button is often
// named only by its tooltip.
export function screenKinds(t) {
  const ws = [...screenWordsOf(t?.name), ...screenWordsOf(t?.help)];
  const out = new Set();
  if (!ws.length) { out.add('unknown'); return out; }
  if (ws.some(w => ISSUE_WORDS.has(w))) out.add('issue');
  if (ws.some(w => VOID_WORDS.has(w)) || (ws.some(w => CANCEL_WORDS.has(w)) && ws.some(w => RECORD_WORDS.has(w)))) out.add('void');
  return out;
}

// KEYS are presses too. Into a field that takes text, typing is typing, and moving or editing
// inside it is too; any other key there (Enter, a function key, a shortcut) does something the
// field does not say, the dialog's default button most often, so it is `blind` and held as unknown.
// Into anything else (a button, a list, a menu), only moving the focus is free: Enter, Space,
// Delete, a shortcut, and text too, press the focused element and are judged by its name.
const MODS = ['ctrl', 'alt', 'shift', 'win'];
export function keyNorm(k) {
  const parts = String(k ?? '').toLowerCase().split('+').map(x => x.trim()).filter(Boolean)
    .map(x => ({ control: 'ctrl', esc: 'escape', del: 'delete', return: 'enter', windows: 'win', pgup: 'pageup', pgdn: 'pagedown' }[x] || x));
  const mods = MODS.filter(m => parts.includes(m));
  const rest = parts.filter(x => !MODS.includes(x));
  return [...mods, ...rest].join('+');
}
const MOVE_KEYS = new Set(['tab', 'shift+tab', 'left', 'right', 'up', 'down', 'home', 'end', 'pageup', 'pagedown', 'escape']);
const EDIT_KEYS = new Set([...MOVE_KEYS, 'backspace', 'delete', 'space', 'shift+left', 'shift+right', 'shift+up', 'shift+down', 'shift+home',
  'shift+end', 'ctrl+a', 'ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+z', 'ctrl+y', 'ctrl+left', 'ctrl+right', 'ctrl+backspace', 'ctrl+delete',
  'ctrl+home', 'ctrl+end', 'ctrl+shift+left', 'ctrl+shift+right']);

const cap = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);
const READ_ACTIONS = new Set(['look', 'tree', 'windows', 'focus']);
// The one act a screen request is: what the guard judges, the hold card shows, and the audit row
// says. `press` is whether it can do anything in the app; `blind`, whether what it does can be read.
export function screenAct(req = {}) {
  const r = req && typeof req === 'object' ? req : {};
  const t = r.target && typeof r.target === 'object' ? r.target : {};
  const w = r.window && typeof r.window === 'object' ? r.window : {};
  const action = ['click', 'type', ...READ_ACTIONS].includes(r.action) ? r.action : 'unknown';
  const base = { kind: 'screen', action, name: cap(t.name, 120), type: cap(t.type, 40), automationId: cap(t.automationId, 80),
                 process: cap(w.process, 80), window: cap(w.title, 120), ...(t.help ? { help: cap(t.help, 120) } : {}) };
  if (READ_ACTIONS.has(action)) return { ...base, press: false };
  if (action === 'click') return { ...base, press: true, button: r.button === 'right' ? 'right' : 'left', double: r.double === true };
  if (action !== 'type') return { ...base, press: true, blind: true, key: 'an action it does not know' };
  const keys = (Array.isArray(r.keys) ? r.keys : []).slice(0, 20).map(keyNorm).filter(Boolean);
  const editable = t.editable === true;
  const text = typeof r.text === 'string' ? r.text : '';
  // A password field's text never leaves the ghost's side (lib/ghost-screen.mjs type): only its length.
  const length = text ? text.length : Math.max(0, Math.min(2000, Math.trunc(Number(r.length)) || 0));
  const out = { ...base, keys, length, password: t.password === true, editable };
  if (editable) {
    const odd = keys.find(k => !EDIT_KEYS.has(k));
    return odd ? { ...out, press: true, blind: true, key: odd } : { ...out, press: false };
  }
  const odd = text ? 'typing' : keys.find(k => !MOVE_KEYS.has(k));
  return odd ? { ...out, press: true, key: odd } : { ...out, press: false };
}
// The fingerprint Allow once is for: the press itself, never where on the screen it was. Typed text
// is part of it, except into a password field, where a short hash of a short secret is the secret.
export function screenFingerprint(act, req = {}) {
  const text = typeof req.text === 'string' ? req.text : '';
  const body = stable({ a: act.action, p: act.process, n: act.name, h: act.help || '', t: act.type, i: act.automationId,
                        k: act.keys || [], x: act.password ? `#${act.length || 0}` : text, b: act.button || '', d: !!act.double });
  return crypto.createHash('sha256').update(`screen\0${body}`).digest('hex').slice(0, 16);
}
// allow or hold, with the act either way: the server audits every request, held or not.
export function screenDecide(req, guard) {
  const g = guardOf(guard);
  const act = screenAct(req);
  const fp = screenFingerprint(act, req);
  if (!act.press) return { verdict: 'allow', act, fp };
  const reasons = [];
  if (act.blind || act.action === 'unknown') { if (g.screen.unknown) reasons.push('unknown'); }
  else for (const k of screenKinds(act)) if (g.screen[k]) reasons.push(k);
  for (const r of g.rules) if (r.state === 'on' && matches(r.rule, act)) reasons.push(`rule:${r.id}`);
  if (reasons.length && (g.allows.some(x => allowCovers(x, act)) || g.allows.some(x => x.kind === 'call' && x.fp === fp))) reasons.length = 0;
  return reasons.length ? { verdict: 'hold', acts: [{ ...act, reasons: [...new Set(reasons)] }], act, fp } : { verdict: 'allow', act, fp };
}
