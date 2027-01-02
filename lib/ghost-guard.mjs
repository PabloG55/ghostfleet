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
//   The same verdict, for another reason, is a click, a key or a screenshot a ghost makes itself,
// outside the screen tools (THE ACCOUNT'S OWN HANDS, below): refused whatever the switches say.
//
// USE THIS COMPUTER is the owner's switch that asks about no command, file, request or app tool: with
// it on, only the owner's confirmed rules, PROTECTED and the account's own hands still stop a call, and
// a script host handed what this cannot read, a walk over the browsers' sign-ins and a debugging port
// are still held; everything else runs as in a Claude Code session that skips its permissions. A press
// on the screen is asked as before (screenDecide). It is not one of the guard's settings in .ghost.json. It is
// kept in a file of its own beside the ghosts (COMPUTER_FILE), which is PROTECTED, and it reaches
// `decide` only as an argument from the server (lib/ghosts.mjs guardCheck). The hook never reads
// it, so every call it lets through that would otherwise have been held goes to the server, which
// audits each one. What PROTECTED can still promise once it is on: only the calls it can read. A
// script then runs, and a script can write whatever the account can; the one it reads before it
// runs is a script that clicks, types or captures (THE ACCOUNT'S OWN HANDS). The property that holds is
// the one the other way: with it OFF, nothing a ghost can do reaches the file. A readable write to
// it is PROTECTED. A script is `unknown`, and with the switch off `unknown` is held whatever the
// four switches say. So is a file outside the ghost's folder: a shell's startup file is a script
// that runs later, so writing one is no safer than running one. The server's own route refuses a
// ghost, and its port is PROTECTED. And a message to a ghost that has the switch on is held too,
// since one ghost could otherwise ask the other to do it.
//
// SKIP PERMISSIONS is a second switch of the owner's, only while Use this computer is on, and kept in
// that switch's own entry (skipOf). Use this computer never stopped the screen asking, nor a script
// host handed what this cannot read; with this one on, both go through and are audited, each row
// saying it was this switch. So do a new site and a press in the ghost's own browser (browserDecide),
// but for what pays there. What still asks is what it does not name: the person's mouse and
// keyboard, the owner's own confirmed rules, and anything that reaches the browsers' sign-ins (a walk
// over them, a debugging port). What is refused stays refused. A script that cannot be read whole is
// still judged on what can be (seenIn), before the switch lets it run.
//
// USE THE SCREEN (screenDecide, at the end) is the same question asked of a click or a key on a
// Windows app instead of a tool call: the target is read from the screen before anything is pressed,
// and a press on something that issues, sends, pays, deletes or voids, or on something with no name, is
// held the same way.
//
// Node builtins only. No state: the caller passes the guard settings and the context.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { stateRoot as stateRootOf } from './ghost-state.mjs';
import { hostBlocked, stubbed, stubPorts, STUB_ENV } from './ghost-net.mjs';

export const SWITCHES = ['message', 'data', 'money', 'host'];
// `holds` is how many ANSWERED ones a ghost keeps: one still waiting on the owner counts for nothing
// and is never dropped (holdsKept).
export const LIMITS = { rules: 12, allows: 40, holds: 40, words: 160, onceTtl: 1800, label: 200 };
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
  // Every Allow once not yet spent: each is a yes the owner gave to one request, any number of which may
  // wait, and what ends one is its use or its half hour (onceTtl), never how many there are.
  const once = (Array.isArray(g.once) ? g.once : []).filter(o => o && typeof o.fp === 'string' && Number.isFinite(o.at));
  const sc = g.screen && typeof g.screen === 'object' ? g.screen : {};
  const screen = Object.fromEntries(SCREEN_SWITCHES.map(k => [k, sc[k] !== false]));
  return { switches, rules, allows, once, screen };
}
// THE REQUESTS A GHOST KEEPS: every one the owner has not answered, however many and however old, and
// the last LIMITS.holds they have. The whole list was cut to its newest forty, and a request nobody
// had answered went with the rest, from the chat, the Queue and Waiting on you, without a word.
export function holdsKept(holds) {
  const done = holds.filter(h => h.state).sort((x, y) => (x.answeredAt || 0) - (y.answeredAt || 0));
  const drop = new Set(done.slice(0, Math.max(0, done.length - LIMITS.holds)));
  return drop.size ? holds.filter(h => !drop.has(h)) : holds;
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
  // The person's mouse and keyboard in one program (screenDecide, `hands`), or one named press in it.
  if (a.kind === 'screen' && a.hands === true && typeof a.process === 'string' && a.process) return { id: a.id, at, kind: 'screen', hands: true, process: a.process.slice(0, 80) };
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
  // One action on one site of a ghost's browser (browserDecide): the site is an origin, nothing after it.
  if (a.kind === 'browser' && BROWSER_ACTIONS.includes(a.action) && typeof a.origin === 'string' && /^https?:\/\/[^/?#\s\\]+$/i.test(a.origin) && a.origin.length <= 200) {
    return { id: a.id, at, kind: 'browser', origin: a.origin, action: a.action };
  }
  return null;
}

// ── USE THIS COMPUTER: which ghosts have it on ───────────────────────────────────────────────
// One file in the ghosts home, `{ <slug>: { created, at, by } }`, written only by the owner's route
// (lib/ghosts.mjs setComputer). An entry counts only for the ghost it was written for: its
// `created` must be that ghost's own (in its .ghost.json, which is PROTECTED). So a ghost removed and
// made again under the same name starts with the switch off, and no entry is ever carried over.
// No file, an unreadable one, or no entry: off.
export const COMPUTER_FILE = '.ghostfleet-computer.json';
// A GHOST'S SIGN-INS (lib/ghost-signins.mjs): `{ <slug>: { created, signins } }` beside the ghosts,
// the sites it may sign in to and where each one's secrets are kept. Written only by the owner's
// routes, and PROTECTED: a ghost that could write it could point its own password at a site of
// its choosing, or a source at a command.
export const SIGNINS_FILE = '.ghostfleet-signins.json';
// USE A BROWSER (browserDecide, at the end): `{ <slug>: { created, at, by } }` beside the ghosts,
// written only by the owner's route, PROTECTED, and counted the way Use this computer's file is.
export const BROWSER_FILE = '.ghostfleet-browser.json';
// The language the owner's app is set to, 'es' or 'en', which every ghost's CLAUDE.md names as the
// one to use until the owner has typed something (lib/ghosts.mjs setLang). PROTECTED like the
// switches: it is the owner's to say.
export const LANG_FILE = '.ghostfleet-lang';
// THE SESSIONS THAT ARE GHOSTS (lib/ghost-links.mjs): which project's lead is shown as a ghost, under
// which name. Written only by the owner's routes, and PROTECTED: a ghost that could write it could give
// a session of its choosing a name the owner trusts, or take one back.
export const SESSIONS_FILE = '.ghostfleet-sessions.json';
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
// SKIP PERMISSIONS, kept inside that same entry: `{ created, at, by, skip: { at, by } }`, written only by
// the owner's route (lib/ghosts.mjs setSkip). So it counts for that ghost only, is PROTECTED with the
// file it is in, and cannot outlive Use this computer: the switch going off drops the entry whole, and
// turning it on again writes one with no `skip`.
export function skipOf(map, slug, created) {
  if (!computerOf(map, slug, created)) return false;
  const k = map[slug].skip;
  return !!(k && typeof k === 'object' && !Array.isArray(k) && Number(k.at) > 0);
}
// WHEN IT WENT OFF, kept in the same file under a key no slug can be (a slug starts with a letter):
// `{ "_off": { <slug>: { created, at, name } } }`, `at` in milliseconds, written by setComputer when the
// switch goes from on to off. While it was on, the ghost could have put a listener of its own where
// any ghost's browser control socket is; lib/ghosts.mjs (computerHeld) reads this to refuse every
// ghost a password or a code until its socket was bound after it. computerOffAt counts an entry for
// the ghost's own `created` only; computerHeld counts every entry, a removed ghost's included, by
// time alone, and setComputer drops one once no socket is older than it.
export const COMPUTER_OFF = '_off';
export function computerOffAt(map, slug, created) {
  const o = map && map[COMPUTER_OFF] && typeof map[COMPUTER_OFF] === 'object' && !Array.isArray(map[COMPUTER_OFF]) ? map[COMPUTER_OFF] : null;
  const e = o && typeof slug === 'string' && Object.hasOwn(o, slug) ? o[slug] : null;
  return e && typeof e === 'object' && Number(e.created) > 0 && Number(e.created) === Number(created) && Number(e.at) > 0 ? Number(e.at) : 0;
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
// stateRoots: where every ghost's browser keeps its profile and control socket, asked of the one
// function that says so (lib/ghost-state.mjs stateRoot) for the account's home. The hook runs in the
// ghost's environment and the route in fleet-serve's, and that root depends on the home alone, so
// both name the same one.
// fold: whether a name in another case is the same file on the volumes the guard's files are on
// (CASE, below). keyFiles: where the secret store's key may be kept as a file (THE STORE'S KEY).
export function contextOf({ dir, home, cwd = null, ports = [], runtime = null, userHome = os.homedir() }) {
  const r = (p) => realish(path.resolve(p));
  const d = r(dir);
  const roots = [r(stateRootOf({ HOME: userHome }))];
  const h = home ? r(home) : path.dirname(d), uh = r(userHome);
  // The ghosts home first: when the others are on its volume, the one probe is written there.
  const fold = process.env.GF_GUARD_ALSO_FOLD === '1' || [h, ...roots, uh].some(caseFolds);
  return { dir: d, home: h, cwd: cwd ? r(cwd) : d, ports: ports.map(String),
           runtime: runtime ? r(runtime) : null, userHome: uh, stateRoots: roots, fold, keyFiles: keyFilesOf(uh, fold) };
}
// The real path, following every link that exists, with the part that does not exist yet put back
// on: a write through a link inside the ghost's folder is a write where the link points. The native
// call, because it also gives each part that exists in the case it is stored in: on a Mac,
// `~/.Local/Share` comes back as `~/.local/share`, where the JS one gave it back as typed.
function realish(p) {
  let head = p; const rest = [];
  for (let i = 0; i < 64; i++) {
    try { return path.join(fs.realpathSync.native(head), ...rest.reverse()); }
    catch { if (head === path.dirname(head)) break; rest.push(path.basename(head)); head = path.dirname(head); }
  }
  return p;
}
// CASE, WHEREVER THE FILESYSTEM FOLDS IT. A Mac's disk is case-insensitive by default, so
// `.Ghost.json` IS the ghost's .ghost.json, `~/.Local/Share/GhostFleet/Browsers` IS the browsers'
// state, and `FLEET-SECRET` runs fleet-secret; a guard that compared names exactly let every one of
// them through, the guard's own settings included. realish gives back the stored case of every part
// that exists, which is most of it; what it cannot is a part that does not exist YET, and that is
// exactly a write that makes one (`.GHOSTFLEET-BROWSER.JSON` before the owner ever turned a browser
// on, which the server then reads as its own file). So on such a volume every name the guard
// compares is compared folded.
//   MEASURED, NEVER ASSUMED from the platform: a Mac can have a case-sensitive volume, and Linux a
// case-insensitive folder (ext4 casefold, a mounted share). caseFolds asks for a name already in the
// folder in the other case, once per volume (by its device) per process, which writes nothing: the
// hook is a new process for every tool call, and a probe file would be a write into the account's
// home on each. Only a folder with no name that has a case gets a probe file, made and removed. One
// with neither answer folds, since the cost of folding where nothing folds is a refusal of a name
// that differs only in case from the guard's own, and the cost the other way is the guard.
//   GF_GUARD_ALSO_FOLD=1 is the suite's, so a case-sensitive runner proves the folding too. It can
// only ADD folding (test/helpers/isolated.mjs's GF_ISOLATED_ALSO_OWNER has the same shape): no value
// of it turns off a volume that folds.
const FOLDS = new Map();
export function caseFolds(p) {
  let d = path.resolve(p), st = null;
  for (let i = 0; i < 64 && !st; i++) {
    try { const s = fs.statSync(d); if (s.isDirectory()) st = s; } catch {}
    if (!st) { const up = path.dirname(d); if (up === d) break; d = up; }
  }
  if (!st) return true;
  const key = `${st.dev}`;
  if (!FOLDS.has(key)) FOLDS.set(key, measureFold(d));
  return FOLDS.get(key);
}
function measureFold(d) {
  let names = [];
  try { names = fs.readdirSync(d); } catch {}
  for (const n of names.filter(x => x.toUpperCase() !== x.toLowerCase()).slice(0, 8)) {
    const other = n === n.toUpperCase() ? n.toLowerCase() : n.toUpperCase();
    let a;
    try { a = fs.lstatSync(path.join(d, n)); } catch { continue; }   // gone since the listing
    try { const b = fs.lstatSync(path.join(d, other)); return a.dev === b.dev && a.ino === b.ino; }
    catch (e) { if (e.code === 'ENOENT') return false; }
  }
  const probe = path.join(d, `.ghostfleet-case-${crypto.randomBytes(6).toString('hex')}x`);
  let made = false;
  try {
    fs.writeFileSync(probe, '', { flag: 'wx' });
    made = true;
    const a = fs.statSync(probe);
    try { const b = fs.statSync(path.join(d, path.basename(probe).toUpperCase())); return b.dev === a.dev && b.ino === a.ino; }
    catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  } catch { return true; }
  finally { if (made) try { fs.unlinkSync(probe); } catch {} }
}
// A name as a folding volume compares it: NFKC first, so `ſ` is `s` and the Kelvin sign is `k`, and
// then through upper case, which is what folds `ß` and the dotless i the way a lower case alone does not.
export const foldCase = (s) => String(s).normalize('NFKC').toUpperCase().toLowerCase();
const same = (a, b, fold = false) => (fold ? foldCase(a) === foldCase(b) : a === b);
// The parts of `p` below `root`, or null when it is not inside it: part by part, so a fold that
// changes a name's length (ß is ss) cannot cut a path in the wrong place.
function below(p, root, fold = false) {
  if (!fold) {
    if (p === root) return [];
    const r = root.endsWith(path.sep) ? root : root + path.sep;
    return p.startsWith(r) ? p.slice(r.length).split(path.sep).filter(Boolean) : null;
  }
  const ps = p.split(path.sep).filter(Boolean), rs = root.split(path.sep).filter(Boolean);
  if (ps.length < rs.length || !rs.every((x, i) => same(x, ps[i], true))) return null;
  return ps.slice(rs.length);
}
const inside = (p, root, fold = false) => below(p, root, fold) !== null;

// What may never be written by a ghost, whoever answers: the guard and what runs it.
function protectedRoots(ctx) {
  const out = [];
  const add = (p) => { if (p) out.push(p); };
  add(path.join(ctx.home, SCREEN_FILE));
  add(path.join(ctx.home, SIGNINS_FILE));
  add(path.join(ctx.home, BROWSER_FILE));
  for (const x of ctx.stateRoots || []) add(x);
  let names = [];
  try { names = fs.readdirSync(ctx.userHome).filter(n => (ctx.fold ? foldCase(n) : n).startsWith('.claude')); } catch {}
  for (const n of new Set([...names, '.claude', '.claude.json'])) add(path.join(ctx.userHome, n));
  add(path.join(ctx.userHome, '.config', 'ghostfleet'));
  add(path.join(ctx.userHome, '.local', 'libexec', 'ghostfleet'));
  add(ctx.runtime);
  add(path.join(ctx.home, '.ghostfleet-ghosts'));
  add(path.join(ctx.home, COMPUTER_FILE));
  add(path.join(ctx.home, LANG_FILE));
  add(path.join(ctx.home, SESSIONS_FILE));
  return out;
}
// A path in the ghosts home that is some ghost's settings: its .ghost.json, its .mcp.json, or its
// .claude folder — but for this ghost's own skills, which are its to write.
function ghostSetting(p, ctx) {
  const parts = below(p, ctx.home, ctx.fold);
  if (!parts || parts.length < 2) return false;
  const [slug] = parts;
  const [f, sub] = parts.slice(1, 3).map(x => (ctx.fold ? foldCase(x) : x));
  // Its browser's folder too: the profile it is signed in with, and the socket the owner shows it by.
  if (f === '.ghost.json' || f === '.mcp.json' || f === BROWSER_DIR || /^\.claude/.test(f) && f !== '.claude') return true;
  if (f !== '.claude') return false;
  // Its own folder by its exact name: it exists, so realish has given it in its stored case (CASE).
  return !(path.join(ctx.home, slug) === ctx.dir && sub === 'skills' && parts.length >= 3);
}
// Is a write to `p` a write to the guard? `deep` is an operation on a folder and everything in it
// (rm -r, mv, chmod -R): a folder that HOLDS a protected path is protected for it.
function isProtected(p, ctx, deep = false) {
  const f = ctx.fold;
  if (protectedRoots(ctx).some(r => inside(p, r, f))) return true;
  if (ghostSetting(p, ctx)) return true;
  if (!deep) return false;
  const holds = (root) => inside(root, p, f);
  if (protectedRoots(ctx).some(holds)) return true;
  // A folder that holds a ghost's folder holds its settings.
  if (inside(ctx.home, p, f) || (below(p, ctx.home, f) || []).length === 1) return true;
  if (inside(path.join(ctx.dir, '.claude'), p, f)) return true;
  return false;
}

// WHAT NO GHOST READS EITHER: a ghost's browser folder (the profile it is signed in with, where a
// session's cookies are, and the socket the owner shows it by), and the two files that say which sites
// it signs in to and whether it has a browser. Reading is otherwise free; these are refused by name,
// in a tool's path, in a Bash word however it is spelled (relative, through `~`, `..`, a pattern that
// can match one), and as a word inside a program's text.
const SECRET_FILES = () => [SIGNINS_FILE, BROWSER_FILE];
function secretRead(p, ctx) {
  if (!p) return false;
  const f = ctx.fold;
  if ((ctx.stateRoots || []).some(r => inside(p, r, f))) return true;
  if (SECRET_FILES().some(n => inside(p, path.join(ctx.home, n), f))) return true;
  if (inside(p, path.join(ctx.dir, BROWSER_DIR), f)) return true;
  if (keyFile(p, ctx)) return true;
  const parts = below(p, ctx.home, f);
  return !!parts && parts.length >= 2 && same(parts[1], BROWSER_DIR, f);
}
// Every path secretRead guards that exists now, for a pattern to be tried against.
function secretTargets(ctx) {
  const out = [...SECRET_FILES().map(f => path.join(ctx.home, f)), path.join(ctx.dir, BROWSER_DIR), ...(ctx.stateRoots || []), ...(ctx.keyFiles || [])];
  let names = [];
  try { names = fs.readdirSync(ctx.home); } catch {}
  for (const n of names) if (!n.startsWith('.')) out.push(path.join(ctx.home, n, BROWSER_DIR));
  return out;
}
// What a walk must not hold (reachActs): the browsers' state, and the store's key where it is a file.
const walkTargets = (ctx) => [...(ctx.stateRoots || []), ...(ctx.keyFiles || []).filter(f => fs.existsSync(f))];
// THE STORE'S KEY (lib/secrets.mjs), which decrypts every secret a ghost's sign-ins keep: the
// browsers' sign-ins are worth exactly as much as it. On a Mac it is a Keychain item (the `security`
// command, KEY_SERVICE below); on Linux, and wherever GHOSTFLEET_SECRET_FILE_KEY=1, a 0600 file
// `secrets.key` in a profile's fleet folder, which a ghost runs as the same account and can read.
// It is refused as the browsers' folder is: by its path however spelled, by a pattern that can
// match it, by a walk that holds it, and by its name in any word. The places it can be: this
// process's own store, and every profile's fleet folder in the home (a ghost's key is kept in the
// fleet folder of the profile it runs as).
const KEY_NAME = 'secrets.key';
function keyFilesOf(userHome, fold) {
  const out = new Set();
  const add = (d) => { if (d) out.add(realish(path.resolve(d, KEY_NAME))); };
  add(process.env.CLAUDE_FLEET_DIR);
  if (process.env.CLAUDE_CONFIG_DIR) add(path.join(process.env.CLAUDE_CONFIG_DIR, 'fleet'));
  let names = [];
  try { names = fs.readdirSync(userHome).filter(n => (fold ? foldCase(n) : n).startsWith('.claude')); } catch {}
  for (const n of new Set([...names, '.claude-personal', '.claude'])) add(path.join(userHome, n, 'fleet'));
  return [...out];
}
const keyFile = (p, ctx) => same(path.basename(p), KEY_NAME, ctx.fold) || (ctx.keyFiles || []).some(k => inside(p, k, ctx.fold));
// One part of a pattern as a regex, read the way sh reads it: a wildcard never matches a leading
// dot, so `*` is not `.browser` and `.b*` is. A part is never more than one folder: sh's `**` is
// `*` unless globstar is set, and `shopt` is a command the guard does not know (held).
function segRe(seg) {
  let re = '';
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '[') { const j = seg.indexOf(']', i + 2); if (j < 0) re += '\\['; else { re += `[${seg.slice(i + 1, j).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`; i = j; } }
    else if (c === '{') { const j = seg.indexOf('}', i + 1); if (j < 0) re += '\\{'; else { re += `(${seg.slice(i + 1, j).split(',').map(segRe).map(r => r.source.slice(1, -1)).join('|')})`; i = j; } }
    else re += c.replace(/[.+^$()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}
const segMatches = (pat, name) => (!name.startsWith('.') || /^[.[{]/.test(pat)) && segRe(pat).test(name);
// Whether an absolute pattern can name a target or anything in it.
function patternReaches(pattern, target) {
  const ps = pattern.split('/').filter(Boolean), ts = target.split('/').filter(Boolean);
  if (ps.length < ts.length) return false;
  return ts.every((t, i) => segMatches(ps[i], t));
}
// …and the browsers' state root by the two folders that end it (lib/ghost-state.mjs STATE_PARTS),
// however much of the path before them is spelled.
const SECRET_WORD = /(^|[\s/'"=:(,])\.browser(\/|$|[\s'"),])|\.ghostfleet-(signins|browser)\.json|(^|[^A-Za-z0-9_.-])ghostfleet\/+browsers(\/|$|[^A-Za-z0-9_.-])|(^|[^A-Za-z0-9_.-])secrets\.key($|[^A-Za-z0-9_.-])/;
// …in any case where the volume folds it (CASE, above): `.Browser` is the folder `.browser` there.
const SECRET_WORD_I = new RegExp(SECRET_WORD.source, 'i');
const secretWord = (ctx, s) => (ctx.fold ? SECRET_WORD_I : SECRET_WORD).test(String(s || ''));
// A Bash word that names one: its path once resolved, what it starts with when the rest is decided as
// it runs, or the name itself anywhere in its text.
function wordReadsSecret(w, ctx, state) {
  if (!w) return false;
  // A word built as it runs keeps its written parts in `s` (what it expands to counts as nothing), so
  // `"$X"/ghostfleet/browsers/…` names the state root as plainly as the whole path does.
  if (secretWord(ctx, w.s) || w.dyn && secretWord(ctx, w.lead)) return true;
  if (w.dyn) {
    const lead = String(w.lead || '');
    if (!lead || /[$`]/.test(lead)) return false;
    const r = resolveWord({ s: lead, dyn: false, glob: /[*?[{]/.test(lead), lead }, ctx, state);
    return !r.unknown && !r.area && secretRead(r.path, ctx);
  }
  const s = String(w.s || '');
  if (!s || s.startsWith('-') && !s.includes('=')) return false;
  const v = s.includes('=') && /^-/.test(s) ? s.slice(s.indexOf('=') + 1) : s;
  const r = resolveWord({ ...w, s: v }, ctx, state);
  if (r.unknown) return false;
  if (!r.area) return secretRead(r.path, ctx);
  const pat = path.join(r.path, r.rest);
  return secretTargets(ctx).some(t => patternReaches(pat, t));
}
// A reading tool's path, or a Glob's pattern, as the tool reads it. Claude Code expands `~` and `~/…`
// to the account's home in Read, Grep and Glob, so the guard must too: resolved against the cwd
// instead, `~/.local/share/ghostfleet/browsers/…` was a folder named `~` in the ghost's own folder,
// and free. Any other `~` form (`~user`, `~+`, `~-`) is a shell's, which this does not read: null,
// and the call is held as built (toolReach).
const tildeOther = (p) => typeof p === 'string' && p.startsWith('~') && p !== '~' && !p.startsWith('~/');
function toolAbs(p, ctx) {
  if (p === '~') return ctx.userHome;
  if (p.startsWith('~/')) return path.join(ctx.userHome, p.slice(2));
  if (p.startsWith('~')) return null;
  return path.isAbsolute(p) ? p : path.resolve(ctx.cwd || ctx.dir, p);
}
// The same for a reading tool's own path, and the pattern a Glob or a Grep is limited to: by its path
// once resolved, and by its words (SECRET_WORD), whichever tool it is.
function toolReadsSecret(tool, i, ctx) {
  const paths = [i.file_path, i.notebook_path, i.path].filter(x => typeof x === 'string' && x);
  for (const p of paths) {
    if (secretWord(ctx, p)) return true;
    const abs = toolAbs(p, ctx);
    if (abs && secretRead(realish(path.resolve(abs)), ctx)) return true;
  }
  const pats = [tool === 'Glob' ? i.pattern : null, i.glob].filter(x => typeof x === 'string' && x);
  for (const g of pats) {
    if (secretWord(ctx, g)) return true;
    // A Grep glob with no folder in it is tried against every name in the tree, a folder's included.
    if (!g.includes('/') && segMatches(g, BROWSER_DIR)) return true;
    const root = typeof i.path === 'string' && i.path ? toolAbs(i.path, ctx) : (ctx.cwd || ctx.dir);
    const ga = g === '~' || g.startsWith('~/') ? toolAbs(g, ctx) : g;
    if (!root || tildeOther(g)) continue;
    const pat = path.isAbsolute(ga) ? ga : path.join(realish(path.resolve(root)), ga);
    if (secretTargets(ctx).some(t => patternReaches(pat, t))) return true;
  }
  return false;
}
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']);
// A reading tool's own walk: Grep searches everything under its path (or the folder it is in), and a
// Glob with ** does; either one rooted at a folder that holds the browsers' state is held (reachActs).
// A tool's path is never expanded, but one written the way a shell builds a path is held as well: it
// is what a ghost would write to reach something it may not name.
const SHELL_BUILT = /\$\(|`|\$\{?[A-Za-z_]/;
function toolReach(tool, i, ctx) {
  const paths = [i.file_path, i.notebook_path, i.path].filter(x => typeof x === 'string' && x);
  const pats = [i.pattern, i.glob].filter(g => tool === 'Glob' && typeof g === 'string');
  if (paths.some(p => SHELL_BUILT.test(p) || tildeOther(p)) || pats.some(g => SHELL_BUILT.test(g) || tildeOther(g))) return built();
  if (tool !== 'Grep' && !(tool === 'Glob' && typeof i.pattern === 'string' && i.pattern.includes('**'))) return null;
  const at = typeof i.path === 'string' && i.path ? toolAbs(i.path, ctx) : (ctx.cwd || ctx.dir);
  // A home the guard cannot place is held as built, here as above: a guard that threw on it would
  // answer nothing at all.
  if (!at) return built();
  let root = realish(path.resolve(at));
  // A Glob walks from the part of its pattern before the first wildcard: `~/**/x`, `/**/x` and
  // `../../**` each name their own root, whatever its path says.
  if (tool === 'Glob') {
    const g = i.pattern;
    const full = path.resolve(root, g === '~' || g.startsWith('~/') ? toolAbs(g, ctx) : g);
    const lit = [];
    for (const part of full.split(path.sep)) { if (/[*?[{]/.test(part)) break; lit.push(part); }
    root = realish(path.resolve(lit.join(path.sep) || path.sep));
  }
  return walkTargets(ctx).some(t => inside(t, root, ctx.fold)) ? sweep(root, ctx) : null;
}

// ── reading a shell command the way sh would split it ────────────────────────────────────────
// A word is {s, dyn, glob}: its text as sh would pass it, and whether any part of it is decided
// only when it runs (a variable, a command's output) or is a pattern. Anything that does not parse
// makes the whole command unknown. Command substitutions are commands too, and are read as such.
class Unreadable extends Error {}
// `known`: the variables whose value the guard knows as it checks (knownOf, loopRuns), each read as
// the literal it holds; every other variable is decided only when the command runs.
function lex(src, depth = 0, known = null) {
  if (depth > 8) throw new Unreadable('nested too deep');
  const cmds = [];
  let i = 0;
  const n = src.length;
  let cur = null;
  let heredocs = [];
  // A command after a `|` reads the one before it: `piped`, and `pipeIn`, that command, or null
  // when the `|` followed something that is not one command (a group, a loop). handsActs reads it.
  let pipeFrom;
  const start = () => {
    if (!cur) {
      cur = { words: [], redirs: [] };
      if (pipeFrom !== undefined) { cur.piped = true; cur.pipeIn = pipeFrom; pipeFrom = undefined; }
    }
    return cur;
  };
  const end = () => { if (cur && (cur.words.length || cur.redirs.length)) cmds.push(cur); cur = null; };
  const subs = [];
  const sub = (text) => { for (const c of lex(text, depth + 1, known).cmds) subs.push(c); };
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
      const inner = lex(`"${body.replace(/"/g, '\\"')}"`, depth + 1, known);
      for (const x of inner.subs) subs.push(x);
      if (known && known.has(body)) return [{ ...known.get(body), dyn: false, known: true }, e + 1];
      return [{ s: '', dyn: true }, e + 1];
    }
    if (c === "'") {
      const e = src.indexOf("'", j + 2);
      if (e < 0) throw new Unreadable('quote');
      const body = src.slice(j + 2, e);
      return [{ s: body, dyn: body.includes('\\') }, e + 1];
    }
    if (c === '"') return [null, j + 1];                      // $"…" is "…"
    if (c && /[A-Za-z_]/.test(c)) {
      let k = j + 1; while (k < n && /[A-Za-z0-9_]/.test(src[k])) k++;
      const name = src.slice(j + 1, k);
      if (known && known.has(name)) return [{ ...known.get(name), dyn: false, known: true }, k];
      return [{ s: '', dyn: true }, k];
    }
    if (c && /[0-9@*#?$!-]/.test(c)) return [{ s: '', dyn: true }, j + 2];
    return [{ s: '$', dyn: false }, j + 1];
  };
  const OPS = ';&|()<>\n';
  const word = (j) => {
    let s = '', dyn = false, glob = false, k = j, first = true;
    let lead = '';                                      // the unquoted literal it starts with
    let from = 0;                                       // where the literal after its last $ starts
    let leadDone = false;
    let pre = -1;                                       // where its first part built as it runs starts
    const mark = () => { if (pre < 0) pre = s.length; };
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
          if (d === '`') { const e = backtickEnd(m + 1); sub(unBacktick(src.slice(m + 1, e))); mark(); dyn = true; from = s.length; m = e + 1; continue; }
          if (d === '$') { const [part, e] = dollar(m); if (part) { if (part.dyn) mark(); if (part.glob) glob = true; s += part.s; dyn ||= part.dyn; if (part.dyn) from = s.length; } m = e; continue; }
          s += d; m++;
        }
        if (m >= n) throw new Unreadable('unterminated "');
        k = m + 1; continue;
      }
      if (c === '`') { leadDone = true; const e = backtickEnd(k + 1); sub(unBacktick(src.slice(k + 1, e))); mark(); dyn = true; from = s.length; k = e + 1; continue; }
      if (c === '$') {
        const [part, e] = dollar(k);
        // A variable whose value is known is that literal, as if it were written out.
        if (part && part.known) { lit(part.s); if (part.glob) glob = true; first = false; k = e; continue; }
        leadDone = true;
        if (part) { if (part.dyn) mark(); s += part.s; dyn ||= part.dyn; if (part.dyn) from = s.length; } k = e; continue;
      }
      if (c === '*' || c === '?' || c === '[') glob = true;
      if (c === '{' && /^[^}\s]*,[^}\s]*\}/.test(src.slice(k + 1)) ) glob = true;
      if (c === '~' && first && (k + 1 >= n || src[k + 1] === '/' || ' \t;&|)\n'.includes(src[k + 1]))) { lit(os.homedir()); k++; first = false; continue; }
      if (c === '~' && first) { mark(); dyn = true; from = s.length + 1; }
      lit(c); k++; first = false;
    }
    // pre: the literal it starts with, quoted or not, up to its first part built as it runs.
    return [{ s, dyn, glob, lead, pre: dyn ? s.slice(0, Math.max(pre, 0)) : s, tail: dyn ? s.slice(from) : s }, k];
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
      // The body is the command's standard input, and text it is handed (handsActs).
      if (h.cmd) (h.cmd.stdin ||= []).push(body);
      // An unquoted delimiter's body is expanded, so a command substitution in it runs.
      if (!h.quoted && /[`$]/.test(body)) {
        const inner = lex(`"${body.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\\\\([`$])/g, '\\$1')}"`, depth + 1, known);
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
      else {
        const pipe = c === '|' && src[i + 1] !== '|';
        const was = cur && (cur.words.length || cur.redirs.length) ? cur : null;
        if (pipe && was) was.pipeOut = true;
        end();
        pipeFrom = pipe ? was : undefined;
        i += (src[i + 1] === c || (c === '|' && src[i + 1] === '&')) ? 2 : 1; continue;
      }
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
      // A group after a `|` reads that pipe, every command in it.
      const into = pipeFrom; pipeFrom = undefined;
      for (const x of lex(body, depth + 1, known).cmds) { if (into !== undefined) { x.piped = true; x.pipeIn = into; } cmds.push(x); }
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
          heredocs.push({ delim: w.s, quoted, strip: op === '<<-', cmd: start() });
          i = e; continue;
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
//   { kind: 'sweep', what }                       a walk whose root holds the browsers' state (reachActs)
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
const GHOST_CLI_BARE = new Set(['principal', 'none', 'json', 'help', 'browser', 'withdraw']);
const MAILERS = new Set(['mail', 'mailx', 'sendmail', 'msmtp', 'mutt', 'neomutt', 'swaks', 'fleet-telegram', 'fleet-telegram-send', 'wa']);
// WHETHER ONE OF THEM SENDS AN EMAIL, for the words of the box and for nothing else: every one of them is held alike, and
// `mail -H`, which lists a mailbox, is not to be shown as a mail that goes out (lib/ghosts-model.mjs mailsWith). So only
// what is plain to see counts: an address last, or sendmail's -t, which reads it from the mail itself, and beside it no
// option but these and what they take. Anything else is said by the program's name, as it was.
const MAILS_WITH = { mail: 's c b a r v n i E', mailx: 's c b a r v n i E', mutt: 's c b a i e n x', neomutt: 's c b a i e n x', sendmail: 'f F r t i oi om v N', msmtp: 'a f t C' };
const ALONE = new Set(['-v', '-n', '-i', '-E', '-x', '-t', '-oi', '-om', '--']);
const ADDRESS = /^[^\s@<>,;:/-][^\s@<>,;:/]*@[^\s@<>,;:/]+$/;
function mailsOut(prog, args) {
  const known = Object.hasOwn(MAILS_WITH, prog) ? new Set([...MAILS_WITH[prog].split(' ').map(o => `-${o}`), '--']) : null, option = (a) => !!a && !a.dyn && /^-/.test(a.s);
  if (!known || args.some((a, i) => (option(a) ? !known.has(a.s) : a.dyn && !(option(args[i - 1]) && !ALONE.has(args[i - 1].s))))) return false;
  const last = args.at(-1), prev = args.at(-2);
  return (/^(sendmail|msmtp)$/.test(prog) && args.some(a => !a.dyn && a.s === '-t')) || (!!last && !last.dyn && ADDRESS.test(last.s) && (!option(prev) || ALONE.has(prev.s)));
}
const WRITERS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'truncate', 'mv', 'cp', 'ln', 'link', 'install', 'mkdir', 'touch', 'chmod', 'chown',
  'chgrp', 'chflags', 'xattr', 'tee', 'dd', 'split']);
const SENSITIVE_ENV = /^(GLOBIGNORE|FIGNORE|PATH|LD_\w*|DYLD_\w*|BASH_ENV|ENV|SHELLOPTS|BASHOPTS|PS4|PROMPT_COMMAND|IFS|CDPATH|HOME|ZDOTDIR|NODE_OPTIONS|NODE_PATH|PYTHON\w*|PERL5\w*|RUBY\w*|CURL_HOME|CURL_CA_BUNDLE|WGETRC|SSL_\w+|GIT_\w+|LESS\w*|PAGER|MANPAGER|EDITOR|VISUAL|BROWSER|TMPDIR|\w*_PROXY|\w*_proxy|CLAUDE\w*|GHOSTFLEET\w*|TMUX\w*|FLEET\w*)$/;
const TRUSTED_BIN = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/usr/sbin', '/sbin'];
const unknown = (what) => ({ kind: 'unknown', what: String(what || 'a command').slice(0, 60) });

function commandActs(cmd, ctx, state, extraArgs = false) {
  const acts = [];
  let words = cmd.words.slice();
  // What it reads on standard input (a heredoc, a here-string, a file, a pipe) and the files its
  // output goes to: handsActs reads both. Output redirections write files, whatever the command is.
  const io = { texts: [...(cmd.stdin || [])], from: [], unreadable: false, targets: [], piped: !!cmd.piped, pipeIn: cmd.pipeIn || null };
  for (const r of cmd.redirs) {
    if (r.op === '<<<') { if (r.to.dyn) io.unreadable = true; else io.texts.push(r.to.s); continue; }
    // A file read in from a path built as it runs is a read this cannot see (reachActs).
    if (r.op === '<') { io.from.push(r.to); if (r.to.dyn && builtReader(cmd.words[0])) acts.push(built()); continue; }
    if (r.op === '<&') continue;
    if (r.to.dyn || !DEV_OK.test(r.to.s)) io.targets.push(r.to);
    acts.push(...fileActs('write', r.to, ctx, state));
  }
  state.io = io;
  // The store's key by its name, in any word of the command and in what it reads as text (a heredoc
  // to a shell, `security -i`'s commands): THE STORE'S KEY.
  if ([...cmd.words, ...cmd.redirs.map(r => r.to)].some(w => namesStore(w.s) || w.dyn && namesStore(w.lead)) || io.texts.some(namesStore))
    return [...acts, STORE_KEY()];
  if ([...cmd.words, ...cmd.redirs.map(r => r.to)].some(w => wordReadsSecret(w, ctx, state))) return [...acts, { kind: 'protected', what: 'a ghost\'s browser and sign-ins' }];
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

// What a command does, and what its reads reach (reachActs): a walk into the browsers' state, or a
// file named as it runs.
function programActs(words, ctx, state, extraArgs) {
  const out = commandOf(words, ctx, state, extraArgs);
  if (out.some(a => a.kind === 'protected' || a.kind === 'hands')) return out;
  const reach = reachActs(words, ctx, state, extraArgs);
  return reach.length ? [...out, ...reach] : out;
}
function commandOf(words, ctx, state, extraArgs) {
  const w0 = words[0];
  // The screen helper named anywhere in a command, to any program (open -a, a path through a
  // variable, a copy): refused before the command is read any further.
  if (words.some(w => SCREEN_HELPER_MARK.test(w.s) || SCREEN_HELPER_MARK.test(w.lead || '') || /^Ghostfleet\s+Screen(\.app)?\/?$/i.test(w.s))) return [hands('the screen helper')];
  // A program named as it runs that is handed a keychain verb may be `security` (THE STORE'S KEY).
  if ((w0.dyn || w0.glob) && words.slice(1).some(w => !w.dyn && (KEYCHAIN_ITEM.test(foldCase(w.s)) || /^(dump|export)-keychain$/.test(foldCase(w.s))))) return [STORE_KEY()];
  if (w0.dyn || w0.glob) return [unknown('a command it builds as it runs')];
  let prog = w0.s;
  // Before anything else: a program that clicks, types or captures, by what it is or what it is
  // given, whatever folder it is in and however it is spelled.
  const own = handsActs(prog, words.slice(1), ctx, state, extraArgs);
  if (own) return own;
  if (prog.includes('/')) {
    const dir = path.dirname(prog), base = path.basename(prog);
    const trusted = TRUSTED_BIN.some(t => same(t, dir, ctx.fold)) || (ctx.runtime && same(dir, path.join(ctx.runtime, 'bin'), ctx.fold));
    if (!trusted) {
      // A FLEET COMMAND BY ANOTHER PATH (the installed ~/.local/bin wrapper, ./ a copy) is still
      // asked whether its verb is one refused outright (fleet-ghost screen, fleet-secret keys):
      // that answer is the same whichever copy runs, and as unknown alone Use this
      // computer would run it. Only a refusal is taken from the name; anything else a program
      // outside the trusted folders does stays unknown, since a name vouches for nothing.
      const named = ctx.fold ? foldCase(base) : base;
      if (REFUSES_BY_NAME.has(named)) {
        const as = programActs([{ ...w0, s: named }, ...words.slice(1)], ctx, state, extraArgs);
        if (as.some(a => a.kind === 'protected')) return as;
      }
      return [unknown(base)];
    }
    prog = base;
  }
  // A program that is refused by what it is asked to do is read in any case where the volume folds
  // it: `FLEET-SECRET` runs fleet-secret there (CASE). Only these: anything else in an odd case stays
  // unknown, which holds it, where read as its lower-case twin it might pass.
  if (ctx.fold && REFUSES_BY_NAME.has(foldCase(prog))) prog = foldCase(prog);
  const args = words.slice(1);
  // Their verbs too, the same way, though both commands read their verbs exactly: a refusal of
  // `fleet-secret KEYS` costs nothing, and the rows ask that a case variant be judged as its twin.
  const verb = (w) => (w && !w.dyn && ctx.fold && REFUSES_BY_NAME.has(prog) ? foldCase(w.s) : w?.s);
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
      // An environment this cannot vouch for is unknown, and the program run in it is STILL read:
      // `env -u CLAUDE_FLEET_SLOT fleet-ghost screen …` is the verb refused outright, not only an
      // odd environment, which Use this computer would run.
      let k = 0;
      const odd = [];
      while (k < args.length) {
        const a = args[k];
        if (a.dyn) return [unknown('env')];
        if (a.s === '-u' || a.s === '--unset') { if (args[k + 1] && SENSITIVE_ENV.test(args[k + 1].s)) odd.push(unknown(`env -u ${args[k + 1].s}`)); k += 2; continue; }
        // -i empties the environment, and with it the session fleet-ghost says it is: unknown.
        if (/^-(i|-ignore-environment)?$/.test(a.s)) { odd.push(unknown(`env ${a.s}`)); k++; continue; }
        if (/^-(0|-null)$/.test(a.s)) { k++; continue; }
        // -C moves the program out of the folder it would be judged by, and -P looks it up
        // elsewhere: odd, and what runs is still read.
        if (/^-(C|P)$|^--chdir$/.test(a.s)) { odd.push(unknown(`env ${a.s}`)); k += 2; continue; }
        if (/^--chdir=/.test(a.s)) { odd.push(unknown('env --chdir')); k++; continue; }
        // -S splits its string into the program and its words, the way sh -c would read it.
        if (/^-S$|^--split-string$/.test(a.s)) {
          const str = args[k + 1];
          if (!str || str.dyn) return [unknown('env -S')];
          const tail = args.slice(k + 2).map(w => w.dyn ? null : w.s);
          if (tail.includes(null)) return [unknown('env -S')];
          return [...odd, unknown('env -S'), ...shellActs([str.s, ...tail.map(t => `'${t.replace(/'/g, `'\\''`)}'`)].join(' '), ctx, state)];
        }
        if (/^-/.test(a.s)) return [unknown(`env ${a.s}`)];
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a.s)) { if (SENSITIVE_ENV.test(a.s.split('=')[0])) odd.push(unknown(`${a.s.split('=')[0]}=`)); k++; continue; }
        break;
      }
      return [...odd, ...(args.length > k ? programActs(args.slice(k), ctx, state, extraArgs) : [])];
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
      // What these run is not read, but a program among their words that clicks or captures is.
      return innerHands(args, ctx, state) || [unknown(prog)];
    case 'sh': case 'bash': case 'zsh': case 'dash': case 'ksh': {
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (a.dyn) return [unknown(prog)];
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(a.s)) {
          const script = args[k + 1];
          if (!script || script.dyn) return [unknown(prog)];
          // Its standard input is this command's, which the commands inside cannot see.
          return shellActs(script.s, ctx, { ...state, inherit: true });
        }
        if (!/^-/.test(a.s)) return [unknown(`${prog} ${path.basename(a.s)}`)];
      }
      return [unknown(prog)];
    }
    case 'fleet-secret': {
      const v = verb(args[0]);
      // KEYS, PER PROFILE, are the owner's to turn on or off (lib/secrets.mjs): the command refuses
      // a session it can tell is a ghost's, and a ghost can clear what it tells by, so the verb is
      // refused here by both its names (`work-profile` is the old one), with any option and
      // whatever the switches say, and so is a verb this cannot read (a variable, a glob, or one
      // xargs supplies), which might be it: unknown would run under Use this computer.
      if (v === 'keys' || v === 'work-profile' || args[0]?.dyn || args[0]?.glob || extraArgs && !args.length) return [{ kind: 'protected', what: 'fleet-secret keys' }];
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
    case 'fleet-serve': {
      // THE VERBS THAT MAKE A DEVICE (bin/fleet-serve.mjs main, "A GHOST'S SESSION MAKES NO DEVICE"):
      // `enroll` opens the window a passkey is made through, `pair` pairs a machine or lets one act
      // here (--agents), and `relay join` and `relay pair` put this machine on a relay and open its
      // pairing window. A ghost that uses this computer is the owner's account, so with any of these
      // it could make a passkey of its own and then touch it for every switch. Refused outright, in
      // any case, by any path, behind env, sh -c and xargs, with any option after the verb, Use this
      // computer on or off; and so is a verb this cannot read (a variable, a glob, one xargs
      // supplies), which might be one of them. The verb is read where the command reads it, its
      // first word (relay's: its second), so an option before it is not a verb: the command runs the
      // server then, which makes no device.
      const what = (x) => [{ kind: 'protected', what: `fleet-serve ${x}` }];
      const word = (i) => args[i] ? (args[i].dyn || args[i].glob ? null : foldCase(args[i].s)) : undefined;
      const v = word(0);
      if (v === undefined) return extraArgs ? what('with a verb xargs supplies') : [unknown('fleet-serve')];
      if (v === null) return what('with a verb it builds as it runs');
      if (v === 'enroll' || v === 'pair') return what(v);
      if (v === 'relay') {
        const sv = word(1);
        if (sv === undefined) return extraArgs ? what('relay with a verb xargs supplies') : [unknown('fleet-serve relay')];
        if (sv === null) return what('relay with a verb it builds as it runs');
        if (sv === 'join' || sv === 'pair') return what(`relay ${sv}`);
        return [unknown(`fleet-serve relay ${sv}`)];
      }
      return [unknown(`fleet-serve ${v}`)];
    }
    case 'security': return securityActs(args, extraArgs);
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
      // The owner's own switches, which a ghost could otherwise turn on by clearing what marks it as one.
      const refused = (what = 'screen') => [{ kind: 'protected', what: `fleet-ghost ${what}` }];
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (a.dyn || a.glob) return refused();
        if (/^--./.test(a.s)) { if (!a.s.includes('=') && !GHOST_CLI_BARE.has(a.s.slice(2))) k++; continue; }
        if (a.s === '-h') continue;
        return ['screen', 'browser', 'computer', 'skip'].includes(verb(a)) ? refused(verb(a)) : [];
      }
      return extraArgs ? refused() : [];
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
  if (MAILERS.has(prog)) return [{ kind: 'program', program: prog, effects: ['message'], ...(mailsOut(prog, args) ? { mails: true } : {}) }];
  if (prog === 'curl') return curlActs(args, ctx, state);
  if (prog === 'wget') return wgetActs(args, ctx, state);
  if (prog === 'http' || prog === 'https' || prog === 'xh') return httpieActs(prog, args, ctx, state);
  if (prog === 'gh') return ghActs(args);
  if (prog === 'sqlite3') return sqliteActs(args, ctx, state);
  if (prog === 'psql' || prog === 'mysql' || prog === 'mariadb') return sqlClientActs(prog, args);
  if (prog === 'redis-cli') return redisActs(args);
  if (WRAPPERS.has(prog)) return innerHands(args, ctx, state) || [unknown(prog)];
  return [unknown(prog)];
}
// Programs that run the words after them as a command, which this does not read further.
const REFUSES_BY_NAME = new Set(['fleet-ghost', 'fleet-secret', 'fleet-serve', 'security']);
// THE STORE'S KEY ON A MAC is a Keychain item of this service (lib/secrets.mjs), and the `security`
// command reads it out to anyone who runs it as the same account, which a ghost does: one
// `security find-generic-password -s ghostfleet.secrets.v1 -w` and every secret the sign-ins keep
// can be read. So `security` asked about this item is refused, with Use this computer on too, and
// so is one asked in a way this cannot tell is not about it: no service named (which matches every
// item, this one included), a service named as it runs or by xargs, an interactive `-i` or `-p`
// (its commands come from stdin), and a dump of the keychain. One naming another service is judged
// as before: unknown. The name itself is refused anywhere in a command (namesStore), in any case.
//   What this cannot see: an interpreter (`python3 -c`, `node -e`) that builds the service's name
// from pieces. That is unknown, so it is held with Use this computer off, and runs with it on.
const KEY_SERVICE = 'ghostfleet.secrets.v1';
const STORE_WORDS = /ghostfleet\.secrets\.v1|(^|[^A-Za-z0-9_.-])secrets\.key($|[^A-Za-z0-9_.-])/i;
const namesStore = (t) => typeof t === 'string' && STORE_WORDS.test(t);
const STORE_KEY = () => ({ kind: 'protected', what: "the secret store's key" });
const KEYCHAIN_ITEM = /^(find|delete|add|set)-(generic|internet)-password(-partition-list)?$/;
function securityActs(args, extraArgs) {
  if (extraArgs || args.some(a => a.dyn || a.glob)) return [STORE_KEY()];
  let k = 0;
  for (; k < args.length && /^-/.test(args[k].s); k++) if (/^-[a-zA-Z]*[ip]/.test(args[k].s)) return [STORE_KEY()];
  if (k >= args.length) return [];
  const sub = foldCase(args[k].s), rest = args.slice(k + 1);
  if (/^(dump|export)-keychain$|^export$/.test(sub)) return [STORE_KEY()];
  if (KEYCHAIN_ITEM.test(sub)) {
    let svc = null;
    for (let j = 0; j < rest.length; j++) {
      const a = rest[j].s;
      if (a === '-s') svc = rest[j + 1]?.s ?? '';
      else if (/^-s./.test(a)) svc = a.slice(2);
      else if (/^-[a-zA-Z]*s$/.test(a) && a.length > 2) svc = rest[j + 1]?.s ?? '';
    }
    if (svc === null || same(svc, KEY_SERVICE, true)) return [STORE_KEY()];
  }
  return [unknown(`security ${args[k].s}`.slice(0, 60))];
}
const WRAPPERS = new Set(['setsid', 'caffeinate', 'flock', 'unbuffer', 'ionice', 'taskset', 'chrt', 'script', 'parallel', 'strace', 'ltrace']);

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
  value: ['-s', '--reply-to', '--reply-dir', '--why', '--sender', '--sender-dir'],
  bare: ['--anyway', '--now', '--after-turn', '--nudge', '--owner', '--explain', '--read-only', '--changes', '--dequeue',
    '--would-queue', '--list-queue', '--unqueue', '--queued', '--stranded', '--requeue', '--discard', '--message', '--dispatch'],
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
  const known = knownOf(src, ctx, state);
  let parsed;
  try { parsed = lex(src, 0, known); } catch (e) { return [unknown(`a command it cannot read (${e.message})`)]; }
  const actsOf = (p, st) => {
    const acts = [];
    for (const c of p.subs) acts.push(...commandActs(c, ctx, { cwd: st.cwd }));
    for (const c of p.cmds) acts.push(...commandActs(c, ctx, st));
    return acts;
  };
  const runs = loopRuns(src, parsed, ctx, state, known);
  if (!runs.length) return actsOf(parsed, state);
  // A loop over values it can read is read once for each: what the body does with each one.
  const acts = [], seen = new Set();
  for (const [i, k] of runs.entries()) {
    let p;
    try { p = lex(src, 0, k); } catch (e) { return [unknown(`a command it cannot read (${e.message})`)]; }
    for (const a of actsOf(p, i ? { ...state } : state)) {
      const key = JSON.stringify({ ...a, mails: undefined });
      if (!seen.has(key)) { seen.add(key); acts.push(a); }
      // One command over many values is one act, and it sends an email if it does for any of them.
      else if (a.mails) acts.find(b => b.kind === a.kind && b.program === a.program).mails = true;
      // The same words for another value of the loop: what was read of that one is judged too (seenIn).
      else if (a.seen) acts.find(b => b.seen && JSON.stringify(b) === key)?.seen.push(...a.seen);
    }
  }
  return acts;
}

// ── variables the guard knows as it checks ──────────────────────────────────────────────────
// A path built as it runs is held (reachActs), but a variable whose value the guard knows at check
// time builds nothing: `cat "$HOME/notes.md"` is a read of ~/notes.md, judged as one. Known are the
// account's HOME, USER and TMPDIR, and PWD, the folder the call starts in, each only while the
// command cannot have changed it: it never names the variable except to expand it (no NAME=, no
// export, read, for or unset of it), PWD only with no cd, pushd or popd in it, and none at all
// when a `..` could climb from one. A value with a space, a quote or a pattern in it is not known.
// A ghost's settings carry no env of their own, so there is nothing else to know.
const MOVES = /(^|[\s;&|(`])(cd|pushd|popd)(?=[\s;&|)`]|$)/;
const CLIMBS = /(^|[\s/'"=:])\.\.(?=\/|[\s'"]|$)/;
function onlyExpanded(src, name, header = null) {
  let rest = src.replace(new RegExp(`\\$\\{${name}\\}|\\$${name}(?![A-Za-z0-9_])`, 'g'), '');
  if (header) rest = rest.replace(header, '');
  return !new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`).test(rest);
}
const PLAIN_VALUE = /^[^\s'"`$\\*?[\]{}]+$/;
function knownOf(src, ctx, state) {
  const out = new Map();
  if (CLIMBS.test(src)) return out;
  const values = { HOME: os.homedir(), USER: process.env.USER, TMPDIR: process.env.TMPDIR,
    PWD: MOVES.test(src) ? null : (state && state.cwd) || ctx.cwd };
  for (const [name, v] of Object.entries(values)) {
    if (typeof v !== 'string' || !PLAIN_VALUE.test(v) || name !== 'USER' && !path.isAbsolute(v)) continue;
    if (onlyExpanded(src, name)) out.set(name, { s: v });
  }
  return out;
}
// …and a for-loop's variable over a list it can read: each word a literal, or a pattern that stays
// in the ghost's own folder (`for f in *.md`). The command is then read once per value (shellActs),
// a pattern as the files it matches, and each is judged as if written out. Not bound: a list built
// as it runs, a pattern that could reach outside, a value with a space or a quote (sh would split
// it), a variable the command names any other way, and any loop in a command that moves with cd.
// More than 32 readings in all is held as before.
function loopRuns(src, parsed, ctx, state, known) {
  if (MOVES.test(src)) return [];
  const binds = [];
  for (const c of [...parsed.cmds, ...parsed.subs]) {
    const w = c.words;
    let i = 0;
    while (i < w.length && !w[i].dyn && KEYWORDS.has(w[i].s) && w[i].lead === w[i].s) i++;
    if (w.length < i + 4 || w[i].dyn || w[i].s !== 'for' || w[i].lead !== 'for') continue;
    const nameW = w[i + 1], inW = w[i + 2], list = w.slice(i + 3);
    if (nameW.dyn || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(nameW.s) || nameW.lead !== nameW.s || inW.dyn || inW.s !== 'in' || inW.lead !== 'in') continue;
    const name = nameW.s;
    if (!onlyExpanded(src, name, new RegExp(`(^|[\\s;&|(])for\\s+${name}\\s+in(?![A-Za-z0-9_])`))) return [];
    if (list.length > 16) return [];
    const values = [];
    for (const v of list) {
      if (v.dyn || !v.s || /[\s'"`$\\]/.test(v.s)) return [];
      const glob = /[*?[]/.test(v.s);
      if (glob) {
        if (/(^|\/)\.\.(\/|$)/.test(v.s)) return [];
        const r = resolveWord({ s: v.s, dyn: false, glob: true, lead: v.s }, ctx, state);
        if (r.unknown || !inside(r.path, ctx.dir)) return [];
      }
      values.push({ s: v.s, glob });
    }
    binds.push({ name, values });
  }
  if (!binds.length) return [];
  let runs = [new Map(known)];
  for (const b of binds) {
    const next = [];
    for (const m of runs) for (const v of b.values) next.push(new Map(m).set(b.name, v));
    runs = next;
    if (runs.length > 32) return [];
  }
  return runs;
}

// ── THE ACCOUNT'S OWN HANDS: a click, a key or a screenshot outside the screen tools ─────────
// Seen on the first real Windows PC: a ghost with Use this computer on, and Use the screen on but
// its tools not loaded yet, wrote a screenshot script (CopyFromScreen) and a click script (SendInput,
// then SendKeys) and ran them with powershell.exe. Its keys landed in whichever window was in
// front, which was the browser. What Use the screen promises lives in the screen tools: the banner,
// the stop when the person at the computer moves, the target read before a press, the hold on what
// issues, sends or deletes. A script of the ghost's own that presses or captures skips all of it,
// and under Use this computer a script ran unasked.
//   So it is refused the way PROTECTED is, never a card, whatever the switches say, Use this
// computer included, on every OS. What this can READ decides: a program whose only job is input or
// capture (HANDS_PROGRAMS), and the marks of it (MARKS) in the text a program is handed or in the
// script file it runs, read when the call is checked, the way a skill's file is. A Write, an Edit,
// a heredoc or an echo into a file that carries one is refused too: that is the script being made.
//   What it cannot read, handed to a Windows program or a script host (WIN_HOSTS, osascript), is held
// for the owner even with Use this computer on: an encoded command, one built from variables or fed
// from a pipe, Invoke-Expression and its kin, a script file it cannot open (not written yet, or on a
// drive it cannot see). Everything else runs as before, Windows' other programs included: an .exe
// as such is not held.
//   The screen tools are not this: their helper is started by the screen's MCP server
// (mcp/ghost-screen.mjs), never by a tool call, and a call to those tools is mcpActs'.
const hands = (what) => ({ kind: 'hands', what: String(what || 'its own clicks or keys').slice(0, 120) });
// `seen` is every text of it that COULD be read (seenOf), for Skip permissions to judge before it lets
// the rest run (seenIn). It is not enumerable, so it is never kept, sent or audited with the act, and a
// held act without it (one made another way, or copied) is never let through.
const handsHeld = (what, seen = null) => {
  const a = { kind: 'unknown', what: String(what || 'a command').slice(0, 100), hands: true };
  return seen ? Object.defineProperty(a, 'seen', { value: seen }) : a;
};
const HANDS_PROGRAMS = new Set(['xdotool', 'ydotool', 'wtype', 'xte', 'dotool', 'xvkbd', 'scrot', 'grim', 'maim', 'xwd', 'import',
  'gnome-screenshot', 'xfce4-screenshooter', 'spectacle', 'flameshot', 'ksnip', 'cliclick', 'screencapture', 'nircmd', 'nircmdc']);
const HANDS_FAMILY = /^(autohotkey|autoit3)/;          // AutoHotkey64, AutoHotkeyU32, AutoIt3_x64 …
const WIN_HOSTS = new Set(['powershell', 'pwsh', 'cmd', 'wscript', 'cscript', 'mshta', 'rundll32']);
const HOST_KIND = { powershell: 'ps', pwsh: 'ps', cmd: 'cmd', wscript: 'wsh', cscript: 'wsh', mshta: 'mshta', rundll32: 'rundll32', osascript: 'osa' };
const INTERPRETERS = /^(python[0-9.]*w?|pypy[0-9.]*|py|pyw|node|nodejs|deno|bun|ruby|perl|php[0-9.]*|lua[0-9.]*|swift|tclsh|wish|rscript|jshell|groovy|julia)$/;
const SHELL_FILES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'source', '.']);
// A word as Windows names a program: the last part of a path either way round, any case, no .exe.
const winName = (s) => String(s).split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
const fileName = (s) => String(s).split(/[\\/]/).pop();

const SCREEN_HELPER_MARK = /Ghostfleet[\\ ]+Screen\.app|\bopen\b[^\n;&|]*\s-a\s*["']?Ghostfleet[\\ ]+Screen\b|\bdev\.ghostfleet\.screen\b|\bMacOS\/ghost-screen\b/;
// THE MARKS of input and capture, in any language: the Win32 calls and .NET classes, by P/Invoke or
// not, and the automation that wraps them; System Events' keystrokes and Quartz's events on a Mac;
// X11 and Wayland's tools; and the libraries that do the same from Python or Node. A few of the
// Linux tools are English words too (grim, maim, spectacle), or a Python keyword (import): in text
// those count only spelled as a command spells them, with a flag or an image file after them.
const asCommand = (w) => new RegExp(`(?:^|[\\s;&|(\`$])${w}\\s+(?:-{1,2}[a-z]|[^\\s'"]+\\.(?:png|jpe?g|ppm|bmp|gif|webp|tiff?)\\b)|["']${w}["']\\s*,\\s*["'](?:-|[^'"]+\\.(?:png|jpe?g))`, 'm');
//   Case: user32's exports (SendInput, PrintWindow …) are matched as written, since a P/Invoke has
// to name them exactly and a web page's sendInput() or printWindow() is nobody's hands. What
// PowerShell or VBScript call in any case (CopyFromScreen, SendWait, AppActivate) is matched in any
// case, and so is SendKeys, but for Selenium's sendKeys, which types into its own browser page.
const SENDKEYS = (t) => { for (const m of t.matchAll(/\bsendkeys\b/gi)) if (m[0] !== 'sendKeys') return true; return /\bsendKeys\b/.test(t) && /WScript\.Shell/i.test(t); };
const MARKS = [
  ['SendInput', /\bSendInput\b/], ['keybd_event', /\bkeybd_event\b/], ['mouse_event', /\bmouse_event\b/],
  ['SetCursorPos', /\bSetCursorPos\b/], ['SendKeys', SENDKEYS], ['SendWait', /\bSendWait\b/i],
  ['Forms.Cursor', /\bForms\s*\.\s*Cursor\b|\[\s*Cursor\s*\]\s*::/i],
  ['CopyFromScreen', /\bCopyFromScreen\b/i], ['PrintWindow', /\bPrintWindow\b/], ['BitBlt', /\bBitBlt\b/],
  ['GraphicsCapture', /\bGraphicsCapture(Item|Picker|Session)\b/i],
  ['InvokePattern', /\bInvokePattern\b/i], ['TogglePattern', /\bTogglePattern\b/i], ['SelectionItemPattern', /\bSelectionItemPattern\b/i],
  ['DoDefaultAction', /\bDoDefaultAction\b/i], ['ValuePattern.SetValue', (t) => /\bValuePattern\b/i.test(t) && /\bSetValue\b/i.test(t)],
  ['AppActivate', /\bAppActivate\b/i], ['SetForegroundWindow', /\bSetForegroundWindow\b/],
  ['a key or click message', /\b(WM_(SYS)?KEY(DOWN|UP)|WM_(SYS)?CHAR|WM_[LRMX]BUTTON(DOWN|UP|DBLCLK)|BM_CLICK)\b/],
  ['nircmd', /\bnircmdc?\b/i], ['AutoHotkey', /\bAutoHotkey/i], ['AutoIt', /\bAutoIt(X3?|3)?\b/i],
  ['InputSimulator', /\bInputSimulator\b/i], ['InputInjector', /\bInputInjector\b/i], ['pywinauto', /\bpywinauto\b/i],
  // On a Mac, System Events presses as well as types: a UI script's `perform action`, `set value of`
  // and `select` act on another app's window as the Accessibility API does, and `set frontmost`
  // brings it forward. Reading through it (`get name of every process`) is not a press.
  ['System Events keystrokes', (t) => /System Events/i.test(t) && /\b(keystroke|key\s+code|keyCode|click)\b/i.test(t)],
  ['System Events UI scripting', (t) => /System Events/i.test(t)
    && /\bperform\s+action\b|\bset\s+(value|frontmost|focused|selected)\s+of\b|\bset\s+frontmost\b|\bselect\s+(menu\s+item|row|radio\s+button|tab\s+group|text\s+field)\b|\.perform\s*\(|\bAX(Press|Raise|Confirm|Pick|ShowMenu)\b/i.test(t)],
  ['screencapture', /\bscreencapture\b/], ['cliclick', /\bcliclick\b/],
  ['CGEvent', /\bCGEvent(Post|PostToPid|PostToPSN|Create(Keyboard|Mouse|ScrollWheel)Event|KeyboardSetUnicodeString)\b|\bCGPost(Keyboard|Mouse|ScrollWheel)Event\b/],
  ['CGWarpMouseCursorPosition', /\bCG(WarpMouseCursorPosition|DisplayMoveCursorToPoint)\b/],
  // An app brought to the front takes the person's keyboard from the window they are typing in.
  ['bringing an app to the front', (t) => (/\btell\s+(application|app)\b/i.test(t) && /\bactivate\b/i.test(t))
    || /\bApplication\s*\([^)]*\)\s*\.activate\s*\(/.test(t) || /\bactivate(WithOptions|IgnoringOtherApps)\b|\bNSRunningApplication\b[\s\S]{0,200}\.activate\s*\(/.test(t)],
  // The Accessibility API's own presses, from Swift, Objective-C, or Python's pyobjc.
  ['an Accessibility action', /\bAXUIElement(PerformAction|SetAttributeValue|PostKeyboardEvent)\b/],
  ['a screen grab', /\bCG(WindowListCreateImage|DisplayCreateImage)\w*|\bSCScreenshotManager\b|\bSCStream\w*|\bCGDisplayStream\w*|\bAVCaptureScreenInput\b/],
  ['Hammerspoon', /\bhs\.(eventtap|mouse\.(setAbsolutePosition|absolutePosition))\b/],
  ['mss', /\b(import|from)\s+mss\b|\bmss\.mss\s*\(/], ['pyscreenshot', /\bpyscreenshot\b/i],
  // The screen tools' own helper on a Mac: an app of its own that macOS has let use Accessibility
  // and Screen Recording, so a ghost that started it itself would have both without the screen
  // tools' check, banner or holds. It is started by mcp/ghost-screen.mjs and by nothing else.
  ['the screen helper', SCREEN_HELPER_MARK],
  ['xdotool', /\bxdotool\b/i], ['ydotool', /\bydotool\b/i], ['wtype', /\bwtype\b/], ['dotool', /\bdotool\b/], ['xte', /\bxte\b/],
  ['xvkbd', /\bxvkbd\b/], ['XTest', /\bXTestFake\w*/], ['uinput', /\/dev\/uinput\b/],
  ['scrot', /\bscrot\b/], ['gnome-screenshot', /\bgnome-screenshot\b/], ['xfce4-screenshooter', /\bxfce4-screenshooter\b/],
  ['flameshot', /\bflameshot\b/], ['ksnip', /\bksnip\b/], ['xwd', /\bxwd\b/],
  ['grim', asCommand('grim')], ['maim', asCommand('maim')], ['spectacle', asCommand('spectacle')],
  ['import -window', /\bimport\s+(-(window|screen|frame|silent|display|crop)\b|[^\s'"]+\.(png|jpe?g|ppm|bmp|gif|webp|tiff?)\b)|["']import["']\s*,\s*["']-(window|screen)\b/],
  ['pyautogui', /\bpyautogui\b/i], ['pynput', /\bpynput\b/i], ['ImageGrab', /\bImageGrab\b/], ['pyscreeze', /\bpyscreeze\b/i],
  ['robotjs', /\brobotjs\b/i], ['nut-js', /@nut-tree\/nut-js\b/i], ['screenshot-desktop', /\bscreenshot-desktop\b/i],
];
function markIn(text) {
  const t = String(text ?? '');
  if (!t) return null;
  for (const [name, test] of MARKS) if (typeof test === 'function' ? test(t) : test.test(t)) return name;
  return null;
}
// A mark an edit adds: one more of it after than before. An edit to a file that already names one
// (a note about the screen tools, a test) is the ghost's to make; adding one is the script being made.
const markCount = (test, t) => (typeof test === 'function' ? (test(t) ? 1 : 0) : (t.match(new RegExp(test.source, test.flags.includes('g') ? test.flags : `${test.flags}g`)) || []).length);
function markAdded(before, after) {
  const b = String(before ?? ''), a = String(after ?? '');
  for (const [name, test] of MARKS) if (markCount(test, a) > markCount(test, b)) return name;
  return null;
}

// WHAT IT CANNOT READ, in what a Windows program or a script host is handed: `with …`, the words
// the owner's card ends with. PowerShell's own (wherever powershell or pwsh is named, since one
// starts the other), Windows Script Host's, AppleScript's, and cmd's variable in a command's place.
const PS_UNREAD = [
  ['with Invoke-Expression', /\b(Invoke-Expression|iex)\b/i],
  ['with a script block it builds', /\[\s*(System\.Management\.Automation\.)?scriptblock\s*\]\s*::\s*Create\b|\.InvokeScript\b|\bNewScriptBlock\b|\$ExecutionContext\b/i],
  ['with a command it decodes', /\bFromBase64String\b|\[\s*char\s*\]\s*(0x)?\d/i],
  ['with Invoke-Command', /\b(Invoke-Command|icm)\b/i],
  ['with a command named by a variable', /(^|[;{(|\n]|&&|\|\|)\s*[&.]\s*["']?(\$|\()/m],
  ['with a program named by a variable', /\b(Start-Process|saps|start|Invoke-Item|ii)\s+(-FilePath\s+)?["']?\$/i],
  ['with code it loads from elsewhere', /\[\s*(System\.)?Reflection\.Assembly\s*\]\s*::\s*Load|\bAdd-Type\b[^\n;|]*-(Path|LiteralPath)\s+["']?[^\s"';]+\.dll\b|-(TypeDefinition|MemberDefinition)\s+["']?\$/i],
];
const WSH_UNREAD = /\bExecute(Global)?\s*[("]|\bEval\s*\(|\bnew\s+Function\s*\(|\bGetObject\s*\(\s*["']script:/i;
const OSA_UNREAD = /\brun\s+script\b|\beval\s*\(|\bFunction\s*\(/i;
// -EncodedCommand as PowerShell takes it: any start of the word (-e, -enc, -EncodedC …) or -ec,
// after -, --, / or the dashes PowerShell also reads as one.
function encoded(text) {
  for (const m of String(text).matchAll(/(?:^|[\s"'])[-/\u2013\u2014\u2015]{1,2}([a-z]+)(?=[\s:"']|$)/gi)) {
    const w = m[1].toLowerCase();
    if (w === 'ec' || 'encodedcommand'.startsWith(w)) return true;
  }
  return false;
}
// A cmd command whose name is a variable (`%X%`, `!X!`): split where cmd starts a command.
function cmdVarCommand(text) {
  for (let seg of String(text).split(/&&|\|\||[&|()\n]|\bdo\b/i)) {
    seg = seg.trim().replace(/^(\/[a-z](:\S*)?\s+)+/i, '').replace(/^@/, '').replace(/^call\s+/i, '').replace(/^start\s+(("[^"]*"|\/\S+)\s+)*/i, '');
    if (/[%!]/.test(seg.split(/\s+/)[0] || '')) return true;
  }
  return false;
}
function unreadIn(text, kind, args = false) {
  const names = /\b(powershell|pwsh)(\.exe)?\b/i.test(text);
  if (kind === 'ps' || names) {
    // -EncodedCommand is PowerShell's own argument: in a script's body, -e is some cmdlet's.
    if ((args && kind === 'ps' || names) && encoded(text)) return 'with an encoded command';
    for (const [why, re] of PS_UNREAD) if (re.test(text)) return why;
  }
  if ((kind === 'wsh' || kind === 'mshta' || kind === 'rundll32') && WSH_UNREAD.test(text)) return 'with code it runs from a string';
  if (kind === 'osa' && OSA_UNREAD.test(text)) return 'with code it runs from a string';
  if (kind === 'cmd' && cmdVarCommand(text)) return 'with a command named by a variable';
  if (/\b(https?|ftp):\/\/[^\s"']+\.(ps1|psm1|vbs|vbe|js|jse|wsf|hta|bat|cmd|sct|scpt|applescript)\b/i.test(text)) return 'with a script it downloads';
  if (/\|\s*["']?(powershell|pwsh|cmd)(\.exe)?\b/i.test(text)) return 'with a command it reads from a pipe';
  return null;
}

// THE SCRIPT FILES a text names, read when the call is checked. A name with no folder is in the
// folder the call runs in; a Windows path is where WSL mounts that drive, and \\wsl$\<distro>\ is
// this machine's own root. A path built from a variable, or on another machine, cannot be opened.
const SCRIPT_EXT = /\.(ps1|psm1|psd1|bat|cmd|vbs|vbe|js|jse|wsf|wsh|hta|ahk|ah2|au3|cs|vb|py|sh|bash|zsh|applescript|scpt|jxa|rb|pl|mjs|cjs)$/i;
// Files that only Windows runs: named anywhere, they are a Windows program's to run.
const WIN_EXT = new Set(['ps1', 'psm1', 'psd1', 'bat', 'cmd', 'vbs', 'vbe', 'jse', 'wsf', 'wsh', 'hta', 'ahk', 'ah2', 'au3']);
const AHK_EXT = /\.(ahk|ah2|au3)$/i;
const EXT_KIND = { ps1: 'ps', psm1: 'ps', psd1: 'ps', bat: 'cmd', cmd: 'cmd', vbs: 'wsh', vbe: 'wsh', jse: 'wsh', wsf: 'wsh', wsh: 'wsh', hta: 'mshta',
  applescript: 'osa', scpt: 'osa', jxa: 'osa' };
// What cmd (PATHEXT) and PowerShell (.\name) find for a name with no extension.
const PROBE_EXT = ['ps1', 'bat', 'cmd', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh'];
const extOf = (s) => (/\.([a-z0-9]+)$/i.exec(String(s)) || [, ''])[1].toLowerCase();
let wslMountRoot = null;
function wslMount() {
  if (wslMountRoot === null) {
    wslMountRoot = '/mnt';
    try { const m = /^\s*root\s*=\s*(\S+)/m.exec(fs.readFileSync('/etc/wsl.conf', 'utf8')); if (m) wslMountRoot = m[1].replace(/\/+$/, '') || '/'; } catch {}
  }
  return wslMountRoot;
}
function refPath(ref, state, host) {
  let s = String(ref ?? '').trim().replace(/^["']+|["']+$/g, '');
  if (!s || /[$%!`*?]/.test(s)) return null;
  if (/^~/.test(s)) { if (host || !/^~(\/|$)/.test(s)) return null; s = os.homedir() + s.slice(1); }
  let m;
  if ((m = /^([a-z]):[\\/]?(.*)$/i.exec(s))) return path.join(wslMount(), m[1].toLowerCase(), ...m[2].split(/[\\/]+/).filter(Boolean));
  if ((m = /^[\\/]{2}wsl(?:\$|\.localhost)[\\/][^\\/]+[\\/]?(.*)$/i.exec(s))) return path.join('/', ...m[1].split(/[\\/]+/).filter(Boolean));
  if (/^[\\/]{2}/.test(s) || /^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  s = s.replace(/\\/g, '/');
  if (path.isAbsolute(s)) return s;
  return state.cwd ? path.resolve(state.cwd, s) : null;
}
// A script's text, or null: not there, not a file, too big, or not text. PowerShell writes UTF-16
// (Out-File, Set-Content in 5.1), so a byte-order mark, or a NUL after the first byte, reads as that.
function readText(p) {
  if (!p) return null;
  let buf;
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > 4 * 1024 * 1024) return null;
    // A program (ls, python3) is a file too: its first bytes say so before the rest is read.
    const fd = fs.openSync(p, 'r');
    try {
      const head = Buffer.alloc(Math.min(st.size, 4096));
      fs.readSync(fd, head, 0, head.length, 0);
      const wide = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff) || (head.length > 1 && head[1] === 0 && head[0] !== 0);
      if (!wide && head.includes(0)) return null;
    } finally { fs.closeSync(fd); }
    buf = fs.readFileSync(p);
  } catch { return null; }
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  if (buf.length > 1 && buf[1] === 0 && buf[0] !== 0) return buf.toString('utf16le');
  return buf.includes(0) ? null : buf.toString('utf8');
}
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
// The words of a text, with a quoted string as one: where a script's name is.
function tokens(text) {
  const out = [];
  for (const m of String(text).matchAll(/"([^"]*)"|'([^']*)'|([^\s"';&|<>(),]+)/g)) {
    const t = (m[1] ?? m[2] ?? m[3] ?? '').trim().replace(/^[-/]\w+:(?!\\|\/)/, '');
    if (t) out.push(t);
  }
  return out;
}
// THE SCRIPTS A TEXT RUNS, which is not every file it names: a transcript or a CSV handed to a
// script is its data, and reading it as code refused calls that clicked nothing. So a file counts in
// a script's place only: the first word of a statement (`./x.sh`, `& .\\x.ps1`, `call x.bat`), the
// first script after a program that runs one (`python x.py`, `powershell -File x.ps1`), a module a
// script loads by a relative path, and a script only Windows runs (.ps1, .vbs …) named anywhere.
const RUNNER = /^(python[0-9.]*w?|pypy[0-9.]*|py|pyw|node|nodejs|deno|bun|ruby|perl|php[0-9.]*|lua[0-9.]*|bash|sh|zsh|dash|ksh|source|osascript|wscript|cscript|mshta|powershell|pwsh|cmd)$/;
const LEADING = new Set(['&', '.', 'call', 'start', '@', 'exec', 'source', 'nohup', 'time', 'sudo', 'then', 'do', 'else', '{', '(']);
function scriptRefs(text) {
  const out = new Set();
  const t = String(text);
  for (const w of tokens(t)) if (WIN_EXT.has(extOf(w))) out.add(w);
  for (const m of t.matchAll(/\b(?:require|import)\s*\(\s*["'](\.{1,2}\/[^"']+)["']|\bfrom\s+["'](\.{1,2}\/[^"']+)["']|^\s*import\s+["'](\.{1,2}\/[^"']+)["']/gm)) {
    const r = m[1] || m[2] || m[3];
    if (SCRIPT_EXT.test(r)) out.add(r);
  }
  for (const stmt of t.split(/&&|\|\||[;&|\n]/)) {
    const ws = tokens(stmt);
    while (ws.length && (LEADING.has(ws[0].toLowerCase()) || /^-|^\/[a-z?]{1,2}(:|$)/i.test(ws[0]))) ws.shift();
    if (ws[0] && SCRIPT_EXT.test(ws[0])) out.add(ws[0]);
    for (let k = 0; k < ws.length; k++) {
      if (!RUNNER.test(winName(ws[k]))) continue;
      const f = ws.slice(k + 1).find(x => SCRIPT_EXT.test(x));
      if (f) out.add(f);
    }
  }
  return out;
}

// Read a text for hands: { deny: what } on a mark, in it or in a script it runs; { hold: why } on
// what a Windows program or a script host could not have read (`host`); else null. `pieces` are its
// words up to its script (a host's arguments; what follows the script is the script's data) or one
// whole text (a file). `refs` are the scripts its arguments put in a script's place.
function handsText(pieces, ctx, state, { kind = null, host = false, refs = [], depth = 0, seen = new Set(), from = '' } = {}) {
  const at = from ? ` in ${from}` : '';
  const text = pieces.join('\n');
  const m = markIn(text);
  if (m) return { deny: `${m}${at}` };
  let hold = host ? unreadIn(text, kind, depth === 0 && !from) : null;
  if (hold && from) hold = `${hold} (${from})`;
  const names = new Set(refs);
  for (const p of pieces) {
    for (const t of scriptRefs(p)) names.add(t);
    if (!host) continue;
    // A name with no extension that cmd or PowerShell would find a script for, in that folder.
    const bare = kind === 'cmd' ? String(p).split(/&&|\|\||[&|()\n]/).map(s => s.trim().replace(/^(\/[a-z](:\S*)?\s+)+/i, '').replace(/^@/, '').replace(/^call\s+/i, '').split(/\s+/)[0])
      : tokens(p).filter(t => /^\.{1,2}[\\/]/.test(t));
    for (const b of bare) {
      if (!b || /\.[a-z0-9]+$/i.test(b)) continue;
      for (const e of PROBE_EXT) { const f = refPath(`${b}.${e}`, state, true); if (f && isFile(f)) { names.add(`${b}.${e}`); break; } }
    }
  }
  for (const n of names) {
    const ext = extOf(n);
    if (AHK_EXT.test(n)) return { deny: `an AutoHotkey script (${fileName(n)})` };
    const windows = host || WIN_EXT.has(ext);
    const p = refPath(n, state, windows);
    if (p && seen.has(p)) continue;
    // Four deep and 32 files a call: a script that names another is read, a project is not crawled.
    if (p && seen.size >= 32) break;
    const t = p && depth < 4 ? readText(p) : null;
    if (t === null) { if (windows && !hold) hold = `with a script it cannot open (${fileName(n)})`; continue; }
    seen.add(p);
    const r = handsText([t], ctx, state, { kind: EXT_KIND[ext] || (windows && ext === 'js' ? 'wsh' : null), host: windows, depth: depth + 1, seen, from: fileName(n) });
    if (r?.deny) return r;
    if (r?.hold && !hold) hold = r.hold;
  }
  return hold ? { hold } : null;
}

// What a command reads on its standard input: the texts, or `unreadable` when it is a pipe from
// something this cannot read, a file it cannot open, or the stdin of a shell it runs inside.
function stdinOf(state) {
  const io = state.io || {};
  if (io.unreadable) return { unreadable: true };
  const texts = [...(io.texts || [])];
  for (const w of io.from || []) {
    const t = w.dyn ? null : readText(refPath(w.s, state, false) || '');
    if (t === null) return { unreadable: true };
    texts.push(t);
  }
  if (io.piped) {
    const t = producerText(io.pipeIn, state);
    if (t === null) return { unreadable: true };
    texts.push(t);
  }
  if (!texts.length && !(io.from || []).length && !io.piped && state.inherit) return { unreadable: true };
  return { texts };
}
// What the command before a `|` writes, when that can be read: echo and printf of plain words,
// cat of files and of its own heredoc.
function producerText(cmd, state) {
  const ws = cmd ? cmd.words : null;
  if (!ws || !ws.length || ws.some(w => w.dyn || w.glob)) return null;
  const p = ws[0].s;
  if (p === 'echo' || p === 'printf') return ws.slice(1).map(w => w.s).join(' ');
  if (p !== 'cat') return null;
  const out = [...(cmd.stdin || [])];
  for (const w of ws.slice(1)) {
    if (/^-/.test(w.s)) continue;
    const t = readText(refPath(w.s, state, false) || '');
    if (t === null) return null;
    out.push(t);
  }
  return out.join('\n');
}
// Does a host take its code from standard input? PowerShell with `-` for its command or file, or
// with only switches; cmd without /c or /k; osascript with no -e and no file.
const PS_VALUE = /^(executionpolicy|ep|ex|windowstyle|w|version|v|psconsolefile|configurationname|config|inputformat|inp|if|outputformat|o|of|workingdirectory|wd|settingsfile|settings|custompipename|apartmentstate)$/;
function readsStdin(kind, lits, osaFile) {
  if (kind === 'osa') return !osaFile && !lits.includes('-e');
  if (kind === 'cmd') return !lits.some(s => /^\/[ck]$/i.test(s));
  if (kind !== 'ps') return false;
  if (lits.includes('-')) return true;
  for (let k = 0; k < lits.length; k++) {
    const s = lits[k];
    if (!/^[-/\u2013\u2014\u2015]/.test(s)) return false;
    const w = s.replace(/^[-/\u2013\u2014\u2015]+/, '').toLowerCase().split(':')[0];
    if (w && ('command'.startsWith(w) || 'file'.startsWith(w))) return lits[k + 1] === undefined;
    if (PS_VALUE.test(w) && !s.includes(':')) k++;
  }
  return true;
}

// PowerShell's script: -File (any start of it) and the word after it, or pwsh's first word that is
// no switch (powershell.exe takes that as a command instead). `at` is where it stands.
function psFile(low, lits) {
  for (let k = 0; k < lits.length; k++) {
    const s = lits[k];
    if (!/^[-/\u2013\u2014\u2015]/.test(s)) return low === 'pwsh' ? { script: s, at: k } : null;
    const [w, v] = s.replace(/^[-/\u2013\u2014\u2015]+/, '').split(/:(.*)/s);
    const lw = (w || '').toLowerCase();
    if (lw && 'file'.startsWith(lw)) return v ? { script: v, at: k } : lits[k + 1] && lits[k + 1] !== '-' ? { script: lits[k + 1], at: k + 1 } : null;
    if (lw && 'command'.startsWith(lw)) return null;
    if (PS_VALUE.test(lw) && v === undefined) k++;
  }
  return null;
}
// A Windows program, or osascript, and what it is handed: refused on a mark, held on what it could
// not have read, else null (it runs as it did before: unknown, held or run by the switches).
function hostActs(low, base, args, ctx, state, extraArgs) {
  const kind = HOST_KIND[low];
  const held = (why) => [handsHeld(`${base} ${why}`, seenOf(args, state, kind))];
  const lits = args.filter(a => !a.dyn).map(a => a.s);
  if (extraArgs || args.some(a => a.dyn || a.glob)) {
    const r = handsText(lits, ctx, state, { kind });
    if (r?.deny) return [hands(r.deny)];
    return held(extraArgs ? 'with words added as it runs' : 'with a command built from variables');
  }
  // Its script, and its words up to it: what follows a script is the script's own arguments, data.
  const refs = [];
  let upto = lits.length;
  // wscript and cscript run their first word that is not a // option, whatever it ends in.
  if (kind === 'wsh') { const k = lits.findIndex(s => !s.startsWith('//')); if (k >= 0) { refs.push(lits[k]); upto = k + 1; } }
  if (kind === 'mshta' && lits[0]) {
    if (/^(https?|ftp):/i.test(lits[0])) return held('with a page it downloads');
    if (!/^(vbscript|javascript|about):/i.test(lits[0])) refs.push(lits[0]);
    upto = 1;
  }
  let osaFile = null;
  if (kind === 'osa') {
    for (let k = 0; k < lits.length; k++) {
      if (/^-[els]$/.test(lits[k])) { k++; continue; }
      if (/^-/.test(lits[k])) continue;
      osaFile = lits[k]; refs.push(osaFile); upto = k + 1; break;
    }
  }
  if (kind === 'ps') { const f = psFile(low, lits); if (f) { refs.push(f.script); upto = f.at + 1; } }
  // As the host reads them: PowerShell and cmd join their words into one command line.
  const r = handsText([lits.slice(0, upto).join(' ')], ctx, state, { kind, host: true, refs });
  if (r?.deny) return [hands(r.deny)];
  let hold = r?.hold || null;
  if (readsStdin(kind, lits, osaFile)) {
    const s = stdinOf(state);
    if (s.unreadable) hold ||= 'with a command from a pipe or a file';
    else {
      const x = handsText(s.texts, ctx, state, { kind, host: true });
      if (x?.deny) return [hands(x.deny)];
      hold ||= x?.hold || null;
    }
  }
  return hold ? held(hold) : null;
}

// ── WHAT CAN BE READ OF A SCRIPT THAT CANNOT BE READ WHOLE (Skip permissions) ────────────────
// With Skip permissions on, a script host handed what this cannot read runs. The part it CAN read
// still decides first, so an unreadable remainder never carries a readable click, a password or the
// guard's own files through with it. seenOf gathers the texts where the hold is made, since only there
// is the folder the command is in known: every written word (what is written of a word built as it runs
// too), what an encoded command decodes to, what its standard input holds, and every script those name,
// four deep and 32 files, as handsText reads them. It reads more than handsText does on purpose: a
// script in a place it would call data is read here as well, because a refusal costs a question and
// the other mistake runs it.
function seenOf(args, state, kind = null) {
  const texts = [], files = new Set();
  const add = (t, depth, named = []) => {
    if (typeof t !== 'string' || !t) return;
    texts.push(t);
    for (const x of decodedIn(t)) texts.push(x);
    if (depth >= 4) return;
    for (const n of new Set([...named, ...scriptRefs(t)])) for (const windows of [false, true]) {
      const p = files.size < 32 ? refPath(n, state, windows) : null;
      if (!p || files.has(p) || !isFile(p)) continue;
      files.add(p);
      if (AHK_EXT.test(p)) texts.push('AutoHotkey');
      add(readText(p), depth + 1);
    }
  };
  const words = args.map(a => String(a.s ?? '')).filter(Boolean);
  // Every word that is a file of its own, whatever it ends in: `osascript ./tap "$X"` names its
  // script with no extension, and `powershell .\tap` finds one.
  const named = words.flatMap(w => [w, ...tokens(w)]).flatMap(w => [w, ...(kind && !/\.[a-z0-9]+$/i.test(w) ? PROBE_EXT.map(e => `${w}.${e}`) : [])]);
  add(words.join(' '), 0, named);
  for (const w of words) add(w, 0);
  for (const t of stdinSeen(state)) add(t, 0);
  return texts;
}
// What is written on its standard input, or by the commands piped into it, as far as it can be read:
// stdinOf answers only when all of it can.
function stdinSeen(state) {
  const io = state.io || {}, out = [...(io.texts || [])];
  const read = (w) => { const t = w && !w.dyn ? readText(refPath(w.s, state, false) || '') : null; if (t !== null) out.push(t); };
  for (const w of io.from || []) read(w);
  for (let c = io.piped ? io.pipeIn : null, k = 0; c && k < 16; c = c.pipeIn, k++) {
    out.push((c.words || []).map(w => String(w.s ?? '')).join(' '), ...(c.stdin || []));
    for (const w of c.words || []) read(w);
    for (const r of c.redirs || []) if (r.op === '<') read(r.to);
  }
  return out;
}
// -EncodedCommand is base64 of UTF-16, which is unreadable only to a person: decoded, it is read like
// any other text. Anything that does not come out as text is left as it was.
function decodedIn(text) {
  const out = [];
  for (const m of String(text).matchAll(/(?:^|[\s"'=:(])([A-Za-z0-9+/]{16,}={0,2})(?=$|[\s"');])/g)) {
    const b = Buffer.from(m[1], 'base64');
    for (const enc of ['utf16le', 'utf8']) {
      const t = b.toString(enc);
      if (t.length > 3 && /^[\t\r\n\x20-\x7e\u00a0-\u024f]+$/.test(t)) out.push(t);
    }
  }
  return out;
}
// Saved passwords, by the names what reads them has to use: a Mac's keychain, Windows' own vault, and
// the files a browser keeps them in. And the sign-ins beside them, a browser's cookies.
const PASSWORDS_READ = /\b(find|dump|export)-(generic-password|internet-password|keychain)\b|\bCredRead\w*|\bCredEnumerate\w*|\bPasswordVault\b|\bGet-(Stored)?Credential\b|\bvaultcmd\b|\bcmdkey\b|\bLogin Data\b|\blogins\.json\b|\bkey4\.db\b|\blogin\.keychain|\bhidden answer\b/i;
const SIGNINS_READ = /[\\/](Google|Chrome|Chromium|Microsoft|Edge|BraveSoftware|Firefox|Mozilla|Safari|User Data)[\\/][^\n"']*\bcookies\b|\bcookies\.sqlite\b|\bCookies\.binarycookies\b/i;
// The guard's own files and the ghosts' settings, by name: a ghost's own skills are its to use.
const GUARD_NAMED = /\.ghostfleet-[a-z]+|\.ghost\.json\b|\.mcp\.json\b|\.claude(?:-[\w.-]+|\.json\b|[\\/](?!skills\b)|(?=$|[\s"')]))|(?:~|HOME\}?|USERPROFILE\}?)[\\/]\.claude\b|[\\/]\.config[\\/]ghostfleet\b|[\\/]libexec[\\/]ghostfleet\b|\/api\/ghosts\b|\bfleet-ghost(?:\.mjs)?\s+(?:screen|browser|computer|skip)\b|\bfleet-secret(?:\.mjs)?\s+(?:keys|work-profile)\b|\bfleet-serve(?:\.mjs)?\s+(?:enroll|pair|relay)\b/i;
// …and by path, so another ghost's skills, or the account's own profile spelled in full, are not taken
// for this ghost's. The first few hundred paths of a text: past that the names above still count.
function guardPathIn(text, ctx, roots) {
  for (const w of tokens(text).filter(x => /[\\/]/.test(x)).slice(0, 400)) {
    const at = refPath(w, { cwd: ctx.cwd || ctx.dir }, false);
    const p = at && realish(path.resolve(at));
    if (p && (roots.some(r => inside(p, r, ctx.fold)) || ghostSetting(p, ctx))) return true;
  }
  return false;
}
// One confirmed rule against a text: the names it is made of, and not the method or the path, which a
// script can spell any way it likes. It asks sooner than the rule would, never later.
function ruleNames(rule, text) {
  const t = text.toLowerCase();
  if (rule.program) return new RegExp(`(^|[^\\w.-])${rule.program.split(' ')[0].replace(/[.+?^${}()|[\]\\*]/g, '\\$&')}($|[^\\w-])`, 'i').test(text);
  if (rule.host) {
    const [, h, port] = /^(.*?)(:\d+)?$/.exec(rule.host.toLowerCase());
    return t.includes(rule.host.toLowerCase()) || h === '127.0.0.1' && new RegExp(`${LOOP_HOST}${port ? `(?::|%3a)${port.slice(1)}(?![0-9])` : ''}`, 'i').test(t);
  }
  if (rule.click) { const parts = rule.click.split('*').map(x => x.trim()).filter(Boolean); return parts.length > 0 && parts.every(x => screenNorm(text).includes(x)); }
  return false;
}
// A shell command written out in an AppleScript is read as the command it is.
const shellsIn = (texts) => texts.flatMap(t => [...t.matchAll(/\bdo\s+shell\s+script\s+"((?:[^"\\]|\\.)*)"/gi)].map(m => m[1].replace(/\\(.)/g, '$1')));
const paysIn = (texts, ctx) => shellsIn(texts).some(cmd => { try { return classify('Bash', { command: cmd }, ctx).some(a => a.effects?.includes('money')); } catch { return false; } });
// The verdict on what was read: { deny } refuses the call, { ask } holds it for those reasons, and null
// lets it run.
function seenIn(texts, ctx, rules) {
  const ask = new Set(), roots = protectedRoots(ctx);
  const all = [...texts];
  for (const cmd of shellsIn(texts)) {
    let acts = [];
    try { acts = classify('Bash', { command: cmd }, ctx).map(a => protectHttp(a, ctx)); } catch {}
    const no = acts.find(a => a.kind === 'protected' || a.kind === 'hands');
    if (no) return { deny: no };
    for (const a of acts) {
      if (a.kind === 'sweep' || a.cdp) ask.add(a.cdp ? 'cdp' : 'sweep');
      for (const r of rules) if (matches(r.rule, a)) ask.add(`rule:${r.id}`);
    }
    all.push(cmd);
  }
  for (const t of all) {
    const m = markIn(t);
    if (m) return { deny: hands(m) };
    if (namesStore(t) || PASSWORDS_READ.test(t)) return { deny: { kind: 'protected', what: 'saved passwords' } };
    if (secretWord(ctx, t)) return { deny: { kind: 'protected', what: 'a ghost\'s browser and sign-ins' } };
    if (GUARD_NAMED.test(t) || guardPathIn(t, ctx, roots) || ctx.ports.some(p => new RegExp(`${LOOP_HOST}(?::|%3a)${p}(?![0-9])`, 'i').test(t))) return { deny: { kind: 'protected', what: 'Ghostfleet\'s own settings' } };
    if (cdpIn(t)) ask.add('cdp');
    if (SIGNINS_READ.test(t)) ask.add('sweep');
    for (const r of rules) if (ruleNames(r.rule, t)) ask.add(`rule:${r.id}`);
  }
  return ask.size ? { ask: [...ask] } : null;
}

// Every program passes here first (programActs): an array of acts when hands decide it, else null.
function handsActs(prog, args, ctx, state, extraArgs) {
  const base = fileName(prog);
  const low = winName(prog);
  const lits = args.filter(a => !a.dyn).map(a => a.s);
  if (HANDS_PROGRAMS.has(low) || HANDS_FAMILY.test(low)) return [hands(base)];
  if ((low === 'magick' || low === 'gm') && lits[0] === 'import') return [hands(`${base} import`)];
  if (WIN_HOSTS.has(low) || low === 'osascript') return hostActs(low, base, args, ctx, state, extraArgs);
  // Python, Node and the like (python.exe and py.exe too): the code they are handed, the script they
  // run, and their stdin when that is the script. The arguments after either are its data.
  if (INTERPRETERS.test(low)) {
    if (args.some(a => a.dyn) && !lits.length) return null;
    return runsHands(interpArgs(low, lits), ctx, state, base);
  }
  // A shell running a file (not -c, which shellActs reads as commands), or its stdin.
  if (SHELL_FILES.has(low)) {
    const at = shellArgs(low, lits);
    return at ? runsHands(at, ctx, state, base) : null;
  }
  // Any other Windows program: one that starts a host is that host from there on; one that opens a
  // file the way a double-click does (explorer.exe, wslview) runs a script it is handed. Any other
  // only opens what it is given (notepad.exe click.ps1 runs nothing), so only a mark in its words counts.
  if (/\.exe$/i.test(base) || low === 'wslview') {
    const k = args.findIndex(a => !a.dyn && WIN_HOSTS.has(winName(a.s)));
    if (k >= 0) return hostActs(winName(args[k].s), fileName(args[k].s), args.slice(k + 1), ctx, state, extraArgs);
    if (OPENERS.has(low)) {
      const refs = lits.filter(x => !/^[-/]/.test(x) && SCRIPT_EXT.test(x));
      const r = handsText(lits, ctx, state, { host: true, refs });
      return r?.deny ? [hands(r.deny)] : r?.hold ? [handsHeld(`${base} ${r.hold}`, seenOf(args, state))] : null;
    }
    const m = markIn(lits.join(' '));
    return m ? [hands(`${m}, handed to ${base}`)] : null;
  }
  // echo, printf, cat and tee into a file that can run: the script being made, as a Write's
  // content is. Into a document (a note, a PR body) it is words, and written as before.
  if (EMITTERS.has(low)) return madeHands(low, args, lits, state);
  // A script run by its path, or the screen helper's own app, however the path to it is spelled.
  if (prog.includes('/')) {
    if (isScreenHelper(refPath(prog, state, false))) return [hands('the screen helper')];
    return runsHands({ code: [], script: prog, stdin: false }, ctx, state, base);
  }
  return null;
}
// THE SCREEN HELPER'S APP on a Mac (lib/ghost-screen.mjs MAC_ID), by what it is and not by its name:
// a program inside an app whose Info.plist gives the helper's id. A link to it, or a folder named
// something else on the way, comes to the same file.
function isScreenHelper(p) {
  if (!p) return false;
  let real;
  try { real = fs.realpathSync(p); } catch { return false; }
  const m = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(real);
  if (!m) return false;
  try { return /<string>dev\.ghostfleet\.screen<\/string>/.test(fs.readFileSync(path.join(m[1], 'Contents', 'Info.plist'), 'utf8')); } catch { return false; }
}
const OPENERS = new Set(['explorer', 'wslview']);
const EMITTERS = new Set(['echo', 'printf', 'cat', 'tee']);

// Where an interpreter's program is: `code` it is handed (-c, -e …), the `script` file in a script's
// place (the first word that is no switch, after the switches that take a value), or `stdin` (`-`,
// or nothing at all). What follows either is the program's data: `python3 - data.jsonl` reads that
// file, it does not run it.
const PY_CODE = /^-[a-zA-Z]*c$/, PY_MODULE = /^-[a-zA-Z]*m$/;
const INTERP = {
  python: { code: ['-c'], value: ['-W', '-X', '-Q'] },
  node: { code: ['-e', '--eval', '-p', '--print', '-pe'], value: ['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--input-type', '--env-file', '--title', '--preload', '--cwd'] },
  ruby: { code: ['-e'], value: ['-r', '-I', '-C', '-E', '-F', '-x'] },
  perl: { code: ['-e', '-E'], value: ['-I', '-M', '-m', '-x'] },
  php: { code: ['-r'], file: ['-f'], value: ['-d', '-c', '-z'] },
  lua: { code: ['-e'], value: ['-l'] },
  other: { code: ['-e', '-c'], value: [] },
};
function interpArgs(low, lits) {
  const fam = /^(python|pypy|py$|pyw$)/.test(low) ? 'python' : /^(node|nodejs|bun|deno)$/.test(low) ? 'node' : /^ruby$/.test(low) ? 'ruby'
    : /^perl$/.test(low) ? 'perl' : /^php/.test(low) ? 'php' : /^lua/.test(low) ? 'lua' : 'other';
  const F = INTERP[fam];
  const out = { code: [], script: null, stdin: false };
  let sub = false;
  for (let k = 0; k < lits.length; k++) {
    const s = lits[k];
    if (s === '--') { out.script = lits[k + 1] || null; return out; }
    if (s === '-') { out.stdin = true; return out; }
    const eq = s.indexOf('='), name = s.startsWith('--') && eq > 0 ? s.slice(0, eq) : s;
    if (F.code.includes(name) || (fam === 'python' && PY_CODE.test(s)) || (/^(perl|ruby)$/.test(fam) && /^-[a-zA-Z]*[eE]$/.test(s))) {
      out.code.push(name !== s ? s.slice(eq + 1) : lits[k + 1] ?? ''); return out;
    }
    if (fam === 'python' && PY_MODULE.test(s)) return out;
    if ((F.file || []).includes(s)) { out.script = lits[k + 1] || null; return out; }
    if (F.value.includes(s)) { k++; continue; }
    if (/^-/.test(s)) continue;
    // deno and bun take a subcommand first: eval is code, run and the rest put a script next.
    if (/^(deno|bun)$/.test(low) && !sub && /^(run|eval|test|bench|x|exec|compile|bundle|serve|repl|task)$/.test(s)) {
      if (s === 'eval') { out.code.push(lits[k + 1] ?? ''); return out; }
      if (s === 'repl' || s === 'task') return out;
      sub = true; continue;
    }
    out.script = s; return out;
  }
  out.stdin = true;
  return out;
}
// A shell's script, or its stdin; null for -c, which shellActs reads as commands.
function shellArgs(low, lits) {
  if (low === 'source' || low === '.') return lits[0] ? { code: [], script: lits[0], stdin: false } : null;
  for (let k = 0; k < lits.length; k++) {
    const s = lits[k];
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(s)) return null;
    if (s === '-' || /^-[a-zA-Z]*s[a-zA-Z]*$/.test(s)) return { code: [], script: null, stdin: true };
    if (s === '--') return { code: [], script: lits[k + 1] || null, stdin: !lits[k + 1] };
    if (/^[-+][oO]$/.test(s)) { k++; continue; }
    if (/^[-+]/.test(s)) continue;
    return { code: [], script: s, stdin: false };
  }
  return { code: [], script: null, stdin: true };
}
// The code a program is handed, its script, and its stdin when that is its script: refused on a
// mark in any of them or in a script they run, else null.
function runsHands({ code, script, stdin }, ctx, state, base) {
  for (const c of code) {
    const r = handsText([c], ctx, state, {});
    if (r?.deny) return [hands(`${r.deny}${/ in /.test(r.deny) ? '' : `, handed to ${base}`}`)];
  }
  if (script) {
    const p = refPath(script, state, false);
    const t = p ? readText(p) : null;
    if (t !== null) {
      const r = handsText([t], ctx, state, { kind: EXT_KIND[extOf(script)] || null, seen: new Set([p]), from: fileName(script) });
      if (r?.deny) return [hands(r.deny)];
    }
  }
  if (stdin) {
    const s = stdinOf(state);
    for (const t of s.texts || []) {
      const r = handsText([t], ctx, state, {});
      if (r?.deny) return [hands(`${r.deny}${/ in /.test(r.deny) ? '' : ', in the script it reads'}`)];
    }
  }
  return null;
}

// A FILE THAT CAN RUN: a script's or a program's source by its extension, a shell's startup file, or
// a file with no extension that starts with #!. Anything else (.md, .txt, .json, .csv, .log, .html)
// is a document: a note about xdotool is not xdotool, and running a file is read when it runs.
const RUNNABLE_EXT = new Set(['ps1', 'psm1', 'psd1', 'vbs', 'vbe', 'vba', 'vb', 'js', 'jse', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts', 'wsf', 'wsh',
  'bat', 'cmd', 'hta', 'ahk', 'ah2', 'au3', 'py', 'pyw', 'sh', 'bash', 'zsh', 'ksh', 'fish', 'command', 'tool', 'applescript', 'scpt', 'jxa',
  'rb', 'pl', 'pm', 'lua', 'cs', 'csx', 'php', 'tcl', 'swift', 'go', 'r', 'jl', 'groovy', 'kts', 'java']);
const RUNNABLE_NAMES = new Set(['.bashrc', '.bash_profile', '.bash_login', '.profile', '.zshrc', '.zprofile', '.zshenv', '.zlogin', '.kshrc',
  '.login', '.xinitrc', '.xprofile', '.xsessionrc']);
function runnable(p, text) {
  const b = path.basename(String(p));
  if (RUNNABLE_NAMES.has(b)) return true;
  const e = path.extname(b).slice(1).toLowerCase();
  return e ? RUNNABLE_EXT.has(e) : /^#!/.test(String(text ?? ''));
}
// The name a target is known by: all of it, or, when it is built as it runs, what follows its last
// variable, if that settles the file's name or its extension (`$S/FINDINGS.md`, `$X.md`); else null.
function knownName(t) {
  if (!t.dyn && !t.glob) return t.s;
  if (t.glob || typeof t.tail !== 'string') return null;
  if (t.tail.includes('/')) return t.tail;
  return /\.[^./]+$/.test(t.tail) ? `x${t.tail}` : null;
}
// What echo, printf, cat or tee writes into a file, refused when that file can run and the text
// carries a mark; held when the file is named as it runs and its name does not say what it is.
function madeHands(low, args, lits, state) {
  const targets = [...(state.io?.targets || [])];
  if (low === 'tee') for (const a of args) if (a.dyn || !/^-/.test(a.s)) targets.push(a);
  if (!targets.length) return null;
  let text = null;
  if (low === 'echo' || low === 'printf') text = lits.join(' ');
  else {
    const files = low === 'cat' ? lits.filter(x => !/^-/.test(x) || x === '-') : [];
    if (!files.length || files.includes('-')) { const s = stdinOf(state); text = s.texts ? s.texts.join('\n') : null; }
    else text = files.map(f => readText(refPath(f, state, false) || '') ?? '').join('\n');
  }
  const m = text && markIn(text);
  if (!m) return null;
  for (const t of targets) { const n = knownName(t); if (n !== null && runnable(n, text)) return [hands(`${m}, written into ${fileName(n)}`)]; }
  // No `seen`: the mark was read, and only the file's name was not, so Skip permissions still asks.
  if (targets.some(t => knownName(t) === null)) return [handsHeld(`a file named as it runs, written with ${m}`)];
  return null;
}
// sudo, watch and the like run the words after them: a program among them that clicks or captures.
function innerHands(args, ctx, state) {
  for (const a of args) {
    if (a.dyn) continue;
    const first = a.s.trim().split(/\s+/)[0] || '';
    const low = winName(first);
    if (HANDS_PROGRAMS.has(low) || HANDS_FAMILY.test(low)) return [hands(fileName(first))];
    if (WIN_HOSTS.has(low) || low === 'osascript') {
      const m = markIn(args.filter(x => !x.dyn).map(x => x.s).join(' '));
      return m ? [hands(m)] : [handsHeld(`${fileName(first)} run by another program`, seenOf(args, state, HOST_KIND[low]))];
    }
  }
  return null;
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
  // An AutoHotkey or AutoIt script does nothing but press and click: writing one is the ghost's own
  // hands being made, whatever is in it (THE ACCOUNT'S OWN HANDS).
  if (op === 'write' && !r.area && AHK_EXT.test(r.path)) return [hands(`an AutoHotkey script (${path.basename(r.path)})`)];
  // A skill is the ghost's own to write, but only as words: a skill that carries a hook or a
  // command line of its own would run outside this guard. Its text is read where it can be (the
  // Write and Edit tools, below); written any other way, nobody can see what is in it.
  if (op === 'write' && inside(r.path, path.join(ctx.dir, '.claude', 'skills'), ctx.fold) && !state.content) return [unknown('a skill written without the editor')];
  // Exact, never folded: what it lets through is only the ghost's own folder, which exists, so realish
  // has already given it back in its stored case (CASE).
  if (inside(r.path, ctx.dir)) return [];
  return [{ kind: 'file', op, path: r.path }];
}
const tilde = (p, ctx) => { const b = below(p, ctx.userHome, ctx.fold); return b ? (b.length ? `~/${b.join('/')}` : '~') : p; };
const MODE_ARG = /^([ugoa]*[-+=][rwxXstugo]*,?)+$|^[0-7]{1,4}$/;
// ── WHAT A READ REACHES (docs/ghosts/browser.md, "What this cannot promise") ───────────────────
// Two holds on a command that reads files, beside the refusal of any word that names a browser's
// state (wordReadsSecret):
//   A WALK whose root holds the browsers' state root (`grep -r` from the home, `tar` of `~/.local`,
//   `find /`): it would read every session cookie into the conversation by accident, so it is held
//   as `sweep`, with Use this computer on too. A walk inside the ghost's own folder, or anywhere
//   that does not hold the root, is free.
//   A PATH BUILT AS IT RUNS (`$(…)`, a backtick, a variable: `D=.bro; cat "${D}wser/x"`): what it
//   names cannot be read here, so it is `unknown`, held unless Use this computer is on. Only the
//   words a reader takes as files count: a pattern, a jq filter, a count or a field are not paths.
// Each reader: v, its short options that take a value; lv, its long ones that take the next word;
// pv, those of them whose value is a file it reads; first, what its first operand is when it is not a
// file; walk, whether it walks a folder ('always', or the flag that makes it).
const RD = (v = '', lv = [], { pv = '', lpv = [], first = null, walk = null } = {}) => ({ v, lv: new Set([...lv, ...lpv]), pv, lpv: new Set(lpv), first, walk });
const GREP_LV = ['--regexp', '--max-count', '--after-context', '--before-context', '--context', '--directories', '--devices', '--include', '--exclude',
  '--exclude-dir', '--label', '--binary-files', '--color', '--colour'];
const RG_LV = ['--regexp', '--glob', '--iglob', '--type', '--type-not', '--type-add', '--type-clear', '--max-count', '--after-context', '--before-context',
  '--context', '--threads', '--max-columns', '--encoding', '--replace', '--sort', '--sortr', '--max-depth', '--max-filesize', '--pre', '--pre-glob',
  '--colors', '--color', '--path-separator', '--context-separator', '--field-context-separator', '--field-match-separator', '--engine',
  '--dfa-size-limit', '--regex-size-limit'];
const FILE_READERS = new Map(Object.entries({
  cat: RD(), tac: RD('s'), less: RD('bhjkpPtTxyz'), more: RD('n'), head: RD('nc'), tail: RD('ncbs'), wc: RD(), rev: RD(), comm: RD(),
  sort: RD('kotST', ['--key', '--output', '--field-separator', '--buffer-size', '--temporary-directory', '--parallel', '--random-source'], { lpv: ['--files0-from'] }),
  uniq: RD('fsw'), cut: RD('bcdf'), paste: RD('d'), column: RD('sco'), fold: RD('w'), fmt: RD('wpg'), nl: RD('bdfhilnsvw'), join: RD('12jtoaev'),
  diff: RD('ULIxXCDFS', ['--label', '--unified', '--context', '--ignore-matching-lines', '--exclude', '--starting-file', '--horizon-lines', '--line-format'],
    { pv: 'X', lpv: ['--exclude-from', '--from-file', '--to-file'] }),
  cmp: RD('in'), file: RD('mefP', [], { pv: 'mf' }), stat: RD('fc', ['--format', '--printf']), md5: RD('s', [], { first: null }),
  md5sum: RD(), shasum: RD('a'), sha1sum: RD(), sha224sum: RD(), sha256sum: RD(), sha384sum: RD(), sha512sum: RD(), cksum: RD('a'), sum: RD(),
  base64: RD('bwio', ['--wrap', '--break'], { pv: 'i', lpv: ['--input'] }), xxd: RD('lscgo'), od: RD('AtNjwS'), hexdump: RD('efns', [], { pv: 'f' }),
  strings: RD('nte'), iconv: RD('fto', ['--from-code', '--to-code', '--output']), look: RD('t', [], { first: 'string' }),
  ls: RD('Iw', ['--hide', '--ignore', '--width', '--format', '--sort', '--time-style', '--block-size', '--indicator-style', '--quoting-style', '--tabsize'], { walk: 'R' }),
  du: RD('dBtX', ['--max-depth', '--block-size', '--threshold', '--time-style'], { pv: 'X', lpv: ['--exclude-from', '--files0-from'], walk: 'always' }),
  tree: RD('LIPoHT', ['--filelimit', '--timefmt', '--charset', '--sort'], { walk: 'always' }),
  grep: RD('efmABCdD', GREP_LV, { pv: 'f', lpv: ['--file', '--exclude-from'], first: 'pattern', walk: 'r' }),
  rg: RD('efgtTmABCjMEr', RG_LV, { pv: 'f', lpv: ['--file', '--ignore-file'], first: 'pattern', walk: 'always' }),
  ag: RD('GABCmp', ['--ignore', '--depth', '--file-search-regex', '--after', '--before', '--context', '--max-count', '--pager', '--workers'],
    { lpv: ['--path-to-ignore'], first: 'pattern', walk: 'always' }),
  jq: RD('fL', ['--indent'], { pv: 'f', lpv: ['--from-file'], first: 'filter' }),
  yq: RD('opIs', ['--output-format', '--input-format', '--indent', '--split-exp'], { first: 'filter' }),
}));
FILE_READERS.set('egrep', FILE_READERS.get('grep'));
FILE_READERS.set('fgrep', FILE_READERS.get('grep'));
// The words a reader takes as files (operands, and the values of options that name one), and whether
// it walks the folders among them. null for a program that is not one of these.
function readerWords(prog, args) {
  const r = FILE_READERS.get(prog);
  if (!r) return null;
  const files = [];
  let walk = r.walk === 'always', first = r.first, end = false, follows = false;
  // jq's --args/--jsonargs: the operands after its filter are values, not files.
  let valuesOnly = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (!end && !a.dyn && a.s === '--') { end = true; continue; }
    if (!end && !a.dyn && /^--./.test(a.s)) {
      const [name] = a.s.split('=');
      if (prog === 'jq' && (name === '--args' || name === '--jsonargs')) { valuesOnly = true; continue; }
      if (prog === 'jq' && (name === '--arg' || name === '--argjson')) { k += 2; continue; }
      if (prog === 'jq' && (name === '--slurpfile' || name === '--rawfile')) { if (args[k + 2]) files.push(args[k + 2]); k += 2; continue; }
      if (r.walk === 'r' && (name === '--recursive' || name === '--dereference-recursive' || a.s === '--directories=recurse')) walk = true;
      if (r.walk === 'R' && name === '--recursive') walk = true;
      if (FOLLOW_LONG[prog]?.includes(name)) follows = true;
      if (/^--(regexp|file|from-file)$/.test(name)) first = null;
      if (a.s.includes('=')) { if (r.lpv.has(name)) files.push({ ...a, s: a.s.slice(a.s.indexOf('=') + 1) }); continue; }
      if (r.lv.has(name)) { if (r.lpv.has(name) && args[k + 1]) files.push(args[k + 1]); k++; }
      if (prog === 'rg' && name === '--files') first = null;
      continue;
    }
    if (!end && !a.dyn && /^-[^-]/.test(a.s) && !/^-[0-9]+$/.test(a.s)) {
      const flags = a.s.slice(1);
      for (let j = 0; j < flags.length; j++) {
        const f = flags[j];
        if (r.walk === 'r' && (f === 'r' || f === 'R')) walk = true;
        if (r.walk === 'R' && f === 'R') walk = true;
        if (FOLLOW_SHORT[prog]?.includes(f)) follows = true;
        // ag's -f is --follow; its pattern still comes first.
        if ((prog === 'grep' || prog === 'egrep' || prog === 'fgrep' || prog === 'rg' || prog === 'ag') && (f === 'e' || f === 'f' && prog !== 'ag')) first = null;
        if (prog === 'jq' && f === 'f') first = null;
        if (r.v.includes(f)) {
          const attached = flags.slice(j + 1);
          const val = attached ? { ...a, s: attached } : args[++k];
          if (r.pv.includes(f) && val) files.push(val);
          if (prog === 'grep' && f === 'd' && val && val.s === 'recurse') walk = true;
          break;
        }
      }
      continue;
    }
    if (first) {
      // yq's `e`/`eval` names its mode, and the expression comes after it.
      if (prog === 'yq' && !a.dyn && /^(e|eval|ea|eval-all)$/.test(a.s) && first === 'filter') { first = 'filter2'; continue; }
      first = null; continue;
    }
    if (valuesOnly) continue;
    files.push(a);
  }
  return { files, walk, cwdIfNone: walk && !files.length, follows: walk && follows };
}
// The flags that make a walk follow the links it meets (walkAct). grep's -R is GNU's
// --dereference-recursive, and -S is a Mac's follow-all.
const FOLLOW_SHORT = { grep: 'RS', egrep: 'RS', fgrep: 'RS', rg: 'L', ag: 'f', du: 'L', ls: 'L', tree: 'l' };
const FOLLOW_LONG = { grep: ['--dereference-recursive'], egrep: ['--dereference-recursive'], fgrep: ['--dereference-recursive'], rg: ['--follow'],
  ag: ['--follow'], du: ['--dereference'], ls: ['--dereference'], tree: [] };
// A Mac's cp -r is FreeBSD's -RL: measured, a link to a folder is copied as the folder. GNU's is -R.
const CP_R_FOLLOWS = process.platform !== 'linux';
// Copying and archiving: what each one reads, and whether it walks (cp -r, tar, zip -r, rsync -r, scp -r).
function copierWords(prog, args) {
  const ops = [], from = [];
  let walk = prog === 'tar', mode = null, dirC = null, k = 0, end = false;
  // deref: a flag that follows links; lowR: cp's -r; noDeref: cp's -P; keep: zip's -y.
  let deref = false, lowR = false, noDeref = false, keep = false;
  const takes = { cp: 'tS', scp: 'PiolcJSF', rsync: 'eBTf', zip: 'bt', tar: 'fCbTXIN' }[prog];
  if (takes === undefined) return null;
  const rsLong = new Set(['--rsh', '--exclude', '--include', '--exclude-from', '--include-from', '--files-from', '--filter', '--block-size', '--timeout',
    '--port', '--rsync-path', '--log-file', '--partial-dir', '--temp-dir', '--compare-dest', '--link-dest', '--copy-dest', '--chmod', '--max-size',
    '--min-size', '--bwlimit', '--password-file', '--suffix', '--backup-dir']);
  // tar's old form: its first word is the bundle (`tar czf out.tgz .`), and f takes the next word.
  if (prog === 'tar' && args[0] && !args[0].dyn && /^[A-Za-z]+$/.test(args[0].s)) {
    const b = args[0].s; mode = /[cru]/.test(b) ? 'create' : /[xt]/.test(b) ? 'read' : null; k = 1;
    for (const f of b) if (f === 'f' || f === 'C' || f === 'b' || f === 'T') { const v = args[k++]; if (f === 'f' && v) from.push({ word: v, archive: true }); if (f === 'C') dirC = v; }
  }
  for (; k < args.length; k++) {
    const a = args[k];
    if (!end && !a.dyn && a.s === '--') { end = true; continue; }
    if (!end && !a.dyn && /^--./.test(a.s)) {
      const [name] = a.s.split('=');
      if (/^--(recursive|archive)$/.test(name)) walk = true;
      if ((prog === 'cp' || prog === 'tar') && name === '--dereference') deref = true;
      if (prog === 'rsync' && /^--copy-(links|dirlinks|unsafe-links)$/.test(name)) deref = true;
      if (prog === 'zip' && name === '--symlinks') keep = true;
      if (prog === 'cp' && name === '--no-dereference') noDeref = true;
      if (prog === 'tar' && /^--(create|append|update)$/.test(name)) mode = 'create';
      if (prog === 'tar' && /^--(extract|get|list)$/.test(name)) mode = 'read';
      if (prog === 'tar' && name === '--directory') { dirC = a.s.includes('=') ? { ...a, s: a.s.slice(a.s.indexOf('=') + 1) } : args[++k]; continue; }
      if (prog === 'tar' && name === '--file') { const v = a.s.includes('=') ? { ...a, s: a.s.slice(a.s.indexOf('=') + 1) } : args[++k]; if (v) from.push({ word: v, archive: true }); continue; }
      if (!a.s.includes('=') && (rsLong.has(name) || name === '--target-directory')) k++;
      continue;
    }
    if (!end && !a.dyn && /^-[^-]/.test(a.s)) {
      const flags = a.s.slice(1);
      for (let j = 0; j < flags.length; j++) {
        const f = flags[j];
        if ((f === 'r' || f === 'R') && prog !== 'tar') walk = true;
        if (f === 'a' && (prog === 'cp' || prog === 'rsync')) walk = true;
        if ({ cp: 'L', tar: 'hL', rsync: 'Lk' }[prog]?.includes(f)) deref = true;
        if (prog === 'cp' && f === 'r') lowR = true;
        if (prog === 'cp' && f === 'P') noDeref = true;
        if (prog === 'zip' && f === 'y') keep = true;
        if (prog === 'tar' && /[cru]/.test(f)) mode = 'create';
        if (prog === 'tar' && /[xt]/.test(f)) mode = mode || 'read';
        if (takes.includes(f)) {
          const v = flags.slice(j + 1) ? { ...a, s: flags.slice(j + 1) } : args[++k];
          if (prog === 'tar' && f === 'f' && v) from.push({ word: v, archive: true });
          if (prog === 'tar' && f === 'C') dirC = v;
          break;
        }
      }
      // zip's -x and -i take every word up to the next option.
      if (prog === 'zip' && /^-[xi]$/.test(a.s)) while (k + 1 < args.length && (args[k + 1].dyn || !/^-/.test(args[k + 1].s))) k++;
      continue;
    }
    ops.push(a);
  }
  const remote = (w) => !w.dyn && /^[^/]*:/.test(w.s);
  let sources = ops;
  if (prog === 'cp' || prog === 'rsync' || prog === 'scp') sources = ops.slice(0, -1);
  if (prog === 'zip') sources = ops.slice(1);
  if (prog === 'tar') sources = mode === 'create' ? ops : [];
  sources = sources.filter(w => !remote(w));
  const archives = from.filter(x => mode !== 'create').map(x => x.word);
  // zip and scp follow every link they meet unless told not to; a Mac's cp -r does too.
  const follows = walk && (deref || prog === 'scp' || prog === 'zip' && !keep || prog === 'cp' && lowR && CP_R_FOLLOWS && !noDeref);
  return { files: [...sources, ...archives], walkRoots: walk ? sources : [], dirC, follows };
}
// Whether a pattern of folders can name `target` or a folder above it.
function patternHolds(pattern, target) {
  const ps = pattern.split('/').filter(Boolean), ts = target.split('/').filter(Boolean);
  return ps.length <= ts.length && ps.every((p, i) => segMatches(p, ts[i]));
}
const sweep = (root, ctx, follows = false) => ({ kind: 'sweep', what: tilde(root, ctx) || '/', ...(follows ? { follows: true } : {}) });
// A root it walks: held when it holds a browsers' state root, unknown when it is named as it runs.
//   A WALK THAT FOLLOWS LINKS is held wherever it starts (`follows`), the ghost's own folder too:
// one link anywhere under its root, to the home or to the state, and it reads what that root does
// not hold. A link a ghost makes to them is refused (writerActs), but the guard cannot see one
// made otherwise, by a script with Use this computer on or before this rule, and a walk is where
// one would be read. One that follows only by default, with no flag (zip -r, scp -r, a Mac's
// cp -r), is held the same way; zip -y and cp -R keep a link a link, and are free.
function walkAct(w, ctx, state, base = null, follows = false) {
  const r = resolveWord(base && !w.dyn && !path.isAbsolute(w.s) ? { ...w, s: path.join(base, w.s) } : w, ctx, state);
  if (r.unknown) return follows ? built() : unknown('a folder it names as it runs');
  const roots = walkTargets(ctx);
  const holds = r.area ? roots.some(t => patternHolds(path.join(r.path, r.rest), t)) : roots.some(t => inside(t, r.path, ctx.fold));
  // `follows` only where the root does not hold them already, so the card says which it is.
  if (holds) return sweep(r.path, ctx);
  return follows ? sweep(r.path, ctx, true) : null;
}
const BUILT = 'a path it builds as it runs';
// Its own reason (decide: 'built'), so the card can say why in words the owner can judge: a path
// built while the command runs, inside a command that reads, copies or sends files. Use this
// computer runs it, as any call this cannot read.
const built = () => ({ ...unknown(BUILT), built: true });
// The readers a path built as it runs is held for: every one that writes a file's content out, as
// it is or reworked (sorted, cut, folded, as hex, as the strings in it), and so puts its bytes into
// the conversation or hands them on; and every copier (cp, tar, zip, rsync, scp). A shorter list was
// beaten by one word: `strings` or `tac` over a built path read a cookie file `cat` was held for.
// Left out, those that print only ABOUT a file: ls, wc, stat, file, du, tree, cmp, and the sums.
// A walk (sweep) is still held for every reader above.
const BUILT_READS = new Set(['cat', 'tac', 'less', 'more', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'jq', 'yq', 'sort', 'uniq',
  'cut', 'paste', 'column', 'fold', 'fmt', 'nl', 'rev', 'comm', 'join', 'diff', 'xxd', 'od', 'hexdump', 'strings', 'iconv', 'look', 'base64']);
const builtReader = (w) => !!w && !w.dyn && !w.glob && BUILT_READS.has(path.basename(w.s));
function reachActs(words, ctx, state, extraArgs) {
  const w0 = words[0];
  if (!w0 || w0.dyn || w0.glob) return [];
  const prog = path.basename(w0.s), args = words.slice(1);
  const rd = readerWords(prog, args);
  const cp = rd ? null : copierWords(prog, args);
  if (!rd && !cp) {
    if (prog === 'find') {
      const { roots, follows } = findRoots(args);
      if (roots.some(w => w.dyn)) return [built()];
      const held = roots.map(w => walkAct(w, ctx, state, null, follows)).filter(Boolean);
      return held.slice(0, 1);
    }
    return [];
  }
  const files = rd ? rd.files : cp.files;
  // The words xargs appends are paths the command before it printed: built as it runs, the same as a
  // variable.
  if ((cp || BUILT_READS.has(prog)) && (extraArgs || files.some(w => w.dyn))) return [built()];
  if (cp && cp.dirC && cp.dirC.dyn) return [built()];
  const roots = rd ? (rd.walk ? (rd.cwdIfNone ? [{ s: '.', dyn: false, glob: false, lead: '.' }] : rd.files) : []) : cp.walkRoots;
  const base = cp && cp.dirC && !cp.dirC.dyn ? cp.dirC.s : null;
  const follows = rd ? rd.follows : cp.follows;
  for (const w of roots) { const a = walkAct(w, ctx, state, base, follows); if (a) return [a]; }
  return [];
}
// find's roots, after its own options: -H, -L and -P, a Mac's -E, -X, -d, -s, -x and -f <root>, and
// GNU's -D <what> and -O<level>. Read as roots, `find -L / -name Cookies` was a walk of its own folder.
function findRoots(args) {
  const roots = [];
  let k = 0, follows = false;
  while (k < args.length && !args[k].dyn) {
    const s = args[k].s;
    if (/^-[HLPEXdsx]+$/.test(s)) { if (s.includes('L')) follows = true; k++; continue; }
    if (s === '-f' && args[k + 1]) { roots.push(args[k + 1]); k += 2; continue; }
    if (s === '-D') { k += 2; continue; }
    if (/^-O\d*$/.test(s)) { k++; continue; }
    break;
  }
  while (k < args.length && (args[k].dyn || !/^[-(!]/.test(args[k].s))) roots.push(args[k++]);
  if (args.slice(k).some(a => !a.dyn && a.s === '-follow')) follows = true;
  if (!roots.length) roots.push({ s: '.', dyn: false, glob: false, lead: '.' });
  return { roots, follows, k };
}

function writerActs(prog, args, ctx, state) {
  const files = [], into = [];
  let endOpts = false, recursive = false, link = false, symlink = false;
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
      if (prog === 'cp' && (/^-[a-zA-Z]*s/.test(a.s) || a.s === '--symbolic-link')) symlink = true;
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
  if (prog === 'ln' || prog === 'link' || prog === 'cp' && (link || symlink)) {
    const refused = linkActs(files, into, ctx, state);
    if (refused.length) return refused;
  }
  const del = prog === 'rm' || prog === 'rmdir' || prog === 'unlink' || prog === 'shred';
  const deep = del || prog === 'mv' || mode || recursive;
  let targets = files;
  if ((prog === 'cp' || prog === 'install') && !link) targets = into.length ? [] : files.slice(-1);
  if (prog === 'split') targets = files.slice(1, 2);
  return [...targets, ...into].flatMap(f => fileActs(del ? 'delete' : 'write', f, ctx, state, deep));
}
// A LINK TO THE GUARD'S FILES IS REFUSED (ln, ln -s, link, cp -s, cp -l). Not for what it writes,
// which is a name in the ghost's folder, but for what the name then IS: `ln -s ~/.local/share ./s`
// and then `cat s/ghostfleet/browsers/…/Cookies` names nothing the guard knows, the link having been
// followed only when it ran. So the link is judged by its target: one that is a protected path, holds
// one (`~`, `~/.local`, the ghosts home), or is the browsers' state or the store's key is refused,
// in any case where the volume folds it. A target named as it runs is held as a built path; a
// link to the ghost's own files, or to any other folder, is judged as before (a write, by where).
//   The targets are what ln means by them: every operand but the last, or every operand with -t
// (one alone links it into the current folder). A symbolic link's relative target is read from
// the folder the link is in, a hard link's from the current one; both are tried.
function linkActs(files, into, ctx, state) {
  const targets = into.length ? files : files.length > 1 ? files.slice(0, -1) : files;
  const dest = into.length ? into[0] : files.length > 1 ? files[files.length - 1] : null;
  const destDir = dest && !dest.dyn ? resolveWord(dest, ctx, state) : null;
  const dirs = [];
  if (destDir && !destDir.unknown && !destDir.area) {
    let isDir = into.length > 0;
    try { isDir = isDir || fs.statSync(destDir.path).isDirectory(); } catch {}
    dirs.push(isDir ? destDir.path : path.dirname(destDir.path));
  }
  const guarded = linkGuarded(ctx);
  for (const w of targets) {
    if (w.dyn) return [built()];
    const tries = [w];
    if (!path.isAbsolute(w.s)) for (const d of dirs) tries.push({ ...w, s: path.join(d, w.s) });
    for (const t of tries) {
      const r = resolveWord(t, ctx, state);
      if (r.unknown) continue;
      const hit = r.area
        ? isProtected(r.path, ctx, false) || secretRead(r.path, ctx) || guarded.some(g => patternHolds(path.join(r.path, r.rest), g))
        : isProtected(r.path, ctx, true) || secretRead(r.path, ctx) || guarded.some(g => inside(g, r.path, ctx.fold));
      if (hit) return [{ kind: 'protected', what: `a link to ${tilde(r.path, ctx)}` }];
    }
  }
  return [];
}
// Everything a link must not point at or above: the guard's files, the browsers' state, the store's
// key, and every ghost's settings.
function linkGuarded(ctx) {
  const out = [...protectedRoots(ctx), ...secretTargets(ctx), ...(ctx.keyFiles || [])];
  let names = [];
  try { names = fs.readdirSync(ctx.home); } catch {}
  for (const n of names) if (!n.startsWith('.')) for (const f of ['.ghost.json', '.mcp.json', '.claude']) out.push(path.join(ctx.home, n, f));
  return out;
}
function findActs(args, ctx, state) {
  const fr = findRoots(args), roots = fr.roots;
  let k = fr.k;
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
// Whether a value built as it runs may name a file curl reads, from its literal start (`pre`): an
// @file is read when the value starts with @ (-d), its name is followed by @ (--data-urlencode), or
// its value after the = does (-F, and < for a file's text). Until the start says otherwise, the
// part built as it runs could be that @.
function curlBuiltFile(flag, pre) {
  if (flag === '-T' || flag === '--upload-file') return true;
  if (['-d', '--data', '--data-binary', '--data-ascii', '--json'].includes(flag)) return pre === '' || pre.startsWith('@');
  if (flag === '--data-urlencode') { const m = /[=@]/.exec(pre); return !m || m[0] === '@'; }
  if (flag === '-F' || flag === '--form') return !pre.includes('=') || /^[^=]*=([@<]|$)/.test(pre);
  return false;
}
function curlActs(args, ctx, state) {
  let method = null, head = false, data = false, upload = false, get = false;
  const urls = [], acts = [];
  const value = (flag, v) => {
    // A file it uploads, named as it runs (reachActs): -T's value, -d's @file (or a value that may
    // become one), -F's name=@file or name=<file, --data-urlencode's name@file.
    if (v.dyn && curlBuiltFile(flag, String(v.pre ?? v.lead ?? ''))) acts.push(built());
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
  // So do the browser's (browserDecide), with what is at the ref.
  if (tool.startsWith(BROWSER_TOOL)) return [{ kind: 'tool', tool, effects: [] }];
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
    return enrolActs(cdpActs(withEffects(shellActs(cmd, ctx, state)), cdpIn(cmd), ctx), enrolIn(cmd));
  }
  if (tool === 'WebFetch') return enrolActs(cdpActs(withEffects([urlAct(String(i.url || ''), 'GET', 'https')]), cdpIn(String(i.url || '')), ctx), enrolIn(String(i.url || '')));
  if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
    const p = String(i.file_path || i.notebook_path || '');
    if (!path.isAbsolute(p)) return [unknown(`${tool} with a relative path`)];
    const acts = fileActs('write', { s: p, dyn: false, glob: false, lead: p }, ctx, { ...state, content: true });
    if (acts.some(a => a.kind === 'protected' || a.kind === 'hands')) return acts;
    // A file that can run and clicks, types or captures is the ghost's own hands being made (THE
    // ACCOUNT'S OWN HANDS): judged on the whole file after the edit, or on what the edit adds when
    // that cannot be read. A document that names a mark (a note, a PR body) is words, and written.
    {
      const file = realish(path.resolve(p));
      const text = afterEdit(tool, i, file);
      const added = (tool === 'MultiEdit' ? (Array.isArray(i.edits) ? i.edits : []) : [i]).map(e => String(e?.new_string ?? e?.new_source ?? '')).join('\n');
      if (runnable(p, text ?? added)) {
        const before = tool === 'Write' ? '' : readText(file) ?? '';
        const m = text !== null ? markAdded(before, text) : markIn(added);
        if (m) return [hands(`${m}, in ${path.basename(p)}`)];
      }
    }
    if (!acts.length && inside(realish(path.resolve(p)), path.join(ctx.dir, '.claude', 'skills'), ctx.fold)) {
      const text = afterEdit(tool, i, realish(path.resolve(p)));
      if (text === null) return [unknown('a skill it cannot read')];
      if (RUNS_SOMETHING.test(text)) return [{ kind: 'protected', what: 'a skill that runs commands of its own' }];
    }
    return withEffects(acts);
  }
  if (/^mcp__/.test(tool)) return withEffects(mcpActs(tool, i, ctx));
  if (READ_TOOLS.has(tool) && toolReadsSecret(tool, i, ctx)) return [{ kind: 'protected', what: 'a ghost\'s browser and sign-ins' }];
  if (READ_TOOLS.has(tool) && [i.file_path, i.path, i.pattern, i.glob].some(v => typeof v === 'string' && DEVTOOLS_PORT_FILE.test(v))) return [cdpAct('DevToolsActivePort')];
  if (READ_TOOLS.has(tool)) { const r = toolReach(tool, i, ctx); if (r) return [r]; }
  if (QUIET_TOOLS.has(tool)) return [];
  return [unknown(tool)];
}
// A BROWSER'S DEBUGGING PORT (docs/ghosts/browser.md). A Chrome started with a debugging port
// answers anyone on this machine who asks it: `curl 127.0.0.1:<port>/json/list` lists every tab, and
// a websocket to one of them reads its cookies, types into it and runs script in it, signed in as
// whoever is signed in there. The ghosts' own browsers are reached only through the server, but the
// owner's Chrome, or a dev server's, may have one open, and a GET to a loopback address is no
// effect any switch holds. So a command that reaches a loopback port with a debugging path or a
// websocket scheme, or reads a DevToolsActivePort file (where Chrome writes the port it opened), is
// held as `cdp`: once or no, never Always, and with Use this computer on too, like a walk into
// the browsers' state (ONCE_ONLY). It is read off the call's whole text, heredocs included, as
// the reviewer's own probes were written: a port built in a script is still next to its host.
//   The port of the server that answers the holds is PROTECTED before this (protectHttp), and stays so.
const LOOP_HOST = String.raw`(?:localhost|[a-z0-9.-]*\.localhost|127(?:\.[0-9]+){0,3}|0x7f[0-9a-fx.]*|2130706433|0177[0-7.]*|0\.0\.0\.0|\[(?:[0:]*:1|::|[0:]*:ffff:(?:7f[0-9a-f]*|127\.)[0-9a-f:.]*)\]|::1)`;
const LOOP_PORT = new RegExp(String.raw`(?:^|[^a-z0-9.-])${LOOP_HOST}(?::|%3a)(?=[0-9$%{'"+\`])|\/\/0+:[0-9]`, 'i');
const CDP_MARK = /\/json(?:[/?#\s'"\`),;]|$)|\/devtools\/|\bwss?:\/\//i;
const DEVTOOLS_PORT_FILE = /devtoolsactiveport/i;
const cdpIn = (text) => DEVTOOLS_PORT_FILE.test(text) ? 'DevToolsActivePort' : LOOP_PORT.test(text) && CDP_MARK.test(text) ? 'loopback' : null;
// THE ROUTES THAT MAKE A DEVICE ON THE SERVER THAT ANSWERS THE HOLDS (fleet-serve windowGate and
// /api/auth/register): a call whose words name one, in any case, is held as `enrol`, once or no and
// never Always (ONCE_ONLY), and no allow kept before, or written by hand, covers it. With Use this
// computer on it runs, as any loopback call does: the server's own gate is what stands there
// (after the first passkey, only a passkey touched for it opens one), and the port, when it is
// written out, is PROTECTED before any of this (protectHttp). A path assembled as the script runs
// names none of these and stays a script's hold; docs/ghosts/browser.md says so.
const ENROL_ROUTE = /\/api\/(?:desk-enrol|auth\/register|phone-pair|relay\/(?:pair|join))/i;
const enrolIn = (text) => { const m = ENROL_ROUTE.exec(text); return m ? m[0].toLowerCase() : null; };
function enrolActs(acts, route) {
  if (!route || acts.some(a => a.kind === 'protected' || a.kind === 'hands')) return acts;
  return [...acts, { kind: 'unknown', what: `a route that makes a device (${route})`.slice(0, 60), enrol: true }];
}
const cdpAct = (via, where = '') => ({ kind: 'unknown', what: `a browser's debugging port${where ? ` (${where})` : ''}`.slice(0, 60), cdp: true, ...(via === 'DevToolsActivePort' ? { via } : {}) });
function cdpActs(acts, via, ctx) {
  if (!via) return acts;
  if (acts.some(a => a.kind === 'protected' || a.kind === 'hands' || protectHttp(a, ctx).kind === 'protected')) return acts;
  let marked = false;
  const out = acts.map((a) => {
    if (a.kind !== 'http' || !/^127\.0\.0\.1(:|$)|^\[/.test(a.host)) return a;
    marked = true;
    return cdpAct(via, a.host);
  });
  return marked ? out : [...out, cdpAct(via)];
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
//   `skip` is SKIP PERMISSIONS, passed the same way and only with `computer`: then what a script host is
// handed and this cannot read runs as well, marked `skip` for its row, once what can be read of it has
// been judged (seenIn). NEITHER OF THE TWO LETS SPENDING MONEY THROUGH: that is held as with both off.
//   `computer` is USE THIS COMPUTER, and only the server passes it (lib/ghosts.mjs guardCheck):
// then only a confirmed rule holds, or money, and every act something else would have held is returned as
// `ran`, for the server to audit; but a Windows program or a script host handed what this cannot
// read is still held. PROTECTED is denied either way, and so are the ghost's own hands, each with
// the `reason` the ghost is told (the hook and guardCheck both read it from here).
const NEVER = 'Nothing ran. Do not try it another way; tell the owner in one line what you wanted to do.';
export const protectedReason = (what) => `This would change what keeps you safe (${what}), so it is never allowed. ${NEVER}`;
export const handsReason = (what) => `Ghostfleet never lets you click, type or take a screenshot with a script or a program of your own (${what}). Another program's window is worked only with the screen tools, which show the person that you are working, stop when they move, and ask before what sends or deletes. Use the screen must be on; ask the owner. ${NEVER}`;
export function decide(tool, input, guard, ctx, { computer = false, skip = false } = {}) {
  const g = guardOf(guard);
  // The suite's way into a browser's loopback ports is set by the suite alone, never by a ghost.
  if (JSON.stringify(input ?? '').toUpperCase().includes(STUB_ENV))
    return { verdict: 'deny', protected: STUB_ENV, reason: protectedReason(STUB_ENV), acts: [] };
  const acts = classify(tool, input, ctx).map(a => protectHttp(a, ctx));
  const prot = acts.find(a => a.kind === 'protected');
  if (prot) return { verdict: 'deny', protected: prot.what, reason: protectedReason(prot.what), acts: [prot] };
  const own = acts.find(a => a.kind === 'hands');
  if (own) return { verdict: 'deny', protected: own.what, hands: true, reason: handsReason(own.what), acts: [own] };
  const fp = fingerprint(tool, input);
  const on = g.switches;
  const rules = g.rules.filter(r => r.state === 'on');
  const held = [], ran = [];
  // Skip permissions, for a script this cannot read whole: what it can read of it, first.
  const through = new Map();
  if (computer && skip) for (const a of acts) if (a.hands && a.seen) {
    const s = seenIn(a.seen, ctx, rules);
    if (s?.deny?.kind === 'hands') return { verdict: 'deny', protected: s.deny.what, hands: true, reason: handsReason(s.deny.what), acts: [s.deny] };
    if (s?.deny) return { verdict: 'deny', protected: s.deny.what, reason: protectedReason(s.deny.what), acts: [s.deny] };
    through.set(a, s?.ask || []);
  }
  for (const a of acts) {
    const reasons = [], ruled = [];
    // A path built as it runs, a walk into the browsers' state, and what spends money read no allow at all
    // (onceOnly): an Always kept before there was this rule, or written by hand, does not cover one either.
    // Of a script that cannot be read whole, what can be read says whether it spends.
    if (a.kind === 'unknown' && on.money && paysIn(a.seen || [], ctx)) reasons.push('money');
    if (a.cdp) reasons.push('cdp');
    else if (a.enrol) reasons.push('enrol');
    else if (a.kind === 'unknown') { if (a.built) reasons.push('built'); else if (reasons.length || !g.allows.some(x => x.kind === 'call' && x.fp === fp)) reasons.push('unknown'); }
    // A walk into the browsers' state (reachActs) is held with Use this computer on too: the harm is
    // an honest search reading every session into the conversation, which no switch makes right.
    else if (a.kind === 'sweep') reasons.push('sweep');
    else {
      for (const e of a.effects || []) if (on[e]) reasons.push(e);
      if (a.host && on.host && !hostAllowed(g, a.host)) reasons.push('host');
      if (a.kind === 'file' && !reasons.length) reasons.push('folder');
      if (a.kind === 'ghost') reasons.push('computer');
      for (const r of rules) if (matches(r.rule, a)) ruled.push(`rule:${r.id}`);
      if ((reasons.length || ruled.length) && !reasons.includes('money') && g.allows.some(x => allowCovers(x, a))) { reasons.length = 0; ruled.length = 0; }
    }
    if (computer) {
      if (ruled.length) held.push({ ...a, reasons: [...reasons.filter(r => r === 'money'), ...ruled] });
      // What a Windows program or a script host is handed and this cannot read is the owner's to
      // see, even here: it may be the ghost's own hands (THE ACCOUNT'S OWN HANDS).
      // And a browser's debugging port, whoever's browser it is.
      else if (reasons.length && a.hands && through.has(a)) {
        const ask = [...through.get(a), ...reasons.filter(r => r === 'money')];
        if (ask.length) held.push({ ...a, reasons: ask }); else ran.push({ ...a, reasons: [...new Set(reasons)], skip: true });
      } else if (reasons.length && (a.hands || a.kind === 'sweep' || a.cdp || reasons.includes('money'))) held.push({ ...a, reasons: [...new Set(reasons)] });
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
  if (a.kind === 'screen' && a.action === 'hands') return x.kind === 'screen' && x.hands === true && !!a.process && x.process === a.process;
  if (a.kind === 'screen') return x.kind === 'screen' && !!a.press && !a.blind && !!screenName(a) && x.process === a.process && x.name === screenName(a) && x.type === a.type;
  if (a.kind === 'http') return x.kind === 'http' && x.method === a.method && x.host === a.host && x.path === a.path;
  if (a.kind === 'program') return x.kind === 'program' && x.program === a.program;
  if (a.kind === 'tool') return x.kind === 'tool' && x.tool === a.tool;
  if (a.kind === 'file') return x.kind === 'file' && x.path === a.path;
  if (a.kind === 'ghost') return x.kind === 'ghost' && x.ghost === a.ghost;
  // A browser press is covered only when every kind it is has its own (browserDecide); one allow
  // covers it alone when it is one kind only.
  if (a.kind === 'browser') {
    const ks = (a.reasons || []).filter(k => BROWSER_ACTIONS.includes(k));
    return ks.length === 1 && x.kind === 'browser' && x.action === ks[0] && x.origin === (ks[0] === 'open' ? a.to : a.origin);
  }
  return false;
}
function globRe(p) { return new RegExp(`^${p.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`); }
export function matches(rule, a) {
  if (!rule) return false;
  if (rule.click && a.kind === 'browser') return !!a.press && !a.blind && !!a.name && globRe(rule.click).test(screenNorm(a.name));
  if (rule.click) return a.kind === 'screen' && a.action !== 'hands' && !!a.press && !a.blind && [a.name, a.help].some(n => n && globRe(rule.click).test(screenNorm(n)));
  if (a.kind === 'screen') return false;
  // A submit is a request too: the owner's method, host and path rules read the form's own, and the
  // one a press sent after it (browserAct `sent`).
  if (a.kind === 'browser') {
    if (rule.program || rule.tool) return false;
    return [a.form, a.sent].some(f => !!f && !!f.host && (rule.method === '*' || rule.method === f.method)
      && (rule.host === f.host || (rule.host.indexOf(':') < 0 && f.host.replace(/:\d+$/, '') === rule.host)) && globRe(rule.path || '/*').test(f.path));
  }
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
// A CALL THAT COULD REACH THE BROWSERS' SIGN-INS IS NEVER ALWAYS (docs/ghosts/browser.md §5): a walk
// whose root holds their state (sweep), a path built as the command runs (built), and a browser's
// debugging port (cdp). An Always is
// kept by the call's words, so one tap would let every later run of the same words through, and the
// next `grep -r` over the home folder reads every ghost's cookies into the conversation. Such a hold
// is answered once or no: nothing is kept for one here, lib/ghosts.mjs answerHold refuses the answer,
// decide reads no allow for one, and the card offers only the two (web/ui/ghosts.jsx HoldCard).
//   And a sign-in's first submit (login, browserDecide): its Once names the sign-in's login page, and
// an Always would be no page at all.
//   And a route that makes a device on this server (enrol, ENROL_ROUTE): an Always for it would be
// a standing yes to a ghost making itself a passkey.
//   And what pays (pay, a press; money, a request or an app's tool): the owner is asked every time. An Always
// for a press is by program and name, so one for Pay in their own browser was Pay on every site.
export const ONCE_ONLY = ['sweep', 'built', 'cdp', 'login', 'enrol', 'pay', 'money'];
export const onceOnly = (a) => !!a && (a.kind === 'sweep' || (a.kind === 'unknown' && a.built === true) || a.cdp === true || a.enrol === true
  || (Array.isArray(a.reasons) && a.reasons.some(r => ONCE_ONLY.includes(r))));
export function allowsFor(a, fp) {
  if (onceOnly(a)) return [];
  // The person's mouse and keyboard: in that program, from now on, for whatever the ghost cannot do
  // in the background there (each press still judged on its own). With no program read, this once.
  if (a.kind === 'screen' && a.action === 'hands') return a.process ? [{ kind: 'screen', hands: true, process: a.process }] : [{ kind: 'call', fp, label: screenLabel(a) }];
  // A press on a named thing: that thing in that program, from now on. One with no name is the same
  // as every other one with no name, so Always is for this exact press only.
  if (a.kind === 'screen') return screenName(a) && !a.blind ? [{ kind: 'screen', process: a.process, name: screenName(a), type: a.type }] : [{ kind: 'call', fp, label: screenLabel(a) }];
  // A browser press: that action on that site, from now on, one for each kind it was held for. One
  // with no name, or held only for the owner's own rule, is this exact press only.
  if (a.kind === 'browser') {
    const ks = (a.reasons || []).filter(k => k !== 'unknown' && !String(k).startsWith('rule:'));
    if ((a.reasons || []).includes('unknown') || !ks.length) return [{ kind: 'call', fp, label: browserLabel(a) }];
    return ks.filter(k => BROWSER_ACTIONS.includes(k)).map(k => ({ kind: 'browser', origin: k === 'open' ? a.to : a.origin, action: k }))
      .filter(x => /^https?:\/\//.test(String(x.origin || '')));
  }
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
             ...(a.help ? { help: a.help } : {}), ...(a.key ? { key: a.key } : {}), ...(a.blind ? { blind: true } : {}),
             // Three amounts are shown, and a fourth says that there are more.
             ...(a.sums ? { sums: a.sums.slice(0, 4) } : {}), ...(a.unread ? { unread: true } : {}),
             ...(a.action === 'hands' ? { does: a.does, ...(a.button === 'right' ? { button: 'right' } : {}), ...(a.double ? { double: true } : {}),
               // Only the first key is kept, and Ctrl+A then Delete on a list is a delete (mouseOnly).
               ...(!a.editable && (a.keys || []).some(k => DELETE_KEY.test(k)) ? { deletes: true } : {}) } : {}) };
  }
  if (a.kind === 'browser') {
    return { ...base, action: a.action, origin: a.origin, name: a.name, role: a.role, ...(a.to ? { to: a.to } : {}), ...(a.via ? { via: a.via } : {}),
             ...(a.key ? { key: a.key } : {}), ...(a.blind ? { blind: true } : {}),
             ...(a.form ? { form: { method: a.form.method, host: a.form.host, path: String(a.form.path).slice(0, 160) } } : {}),
             ...(a.sent ? { sent: { method: a.sent.method, host: a.sent.host, path: String(a.sent.path).slice(0, 160) } } : {}),
             ...(a.button ? { button: a.button } : {}), ...(a.choice ? { choice: a.choice } : {}),
             // A sign-in's first submit (browserDecide, login): the sign-in, the path its Once records,
             // and the page it is on, which the card shows.
             ...(typeof a.login === 'string' ? { signin: a.signin, login: a.login.slice(0, 200), page: String(a.page || '').slice(0, 200) } : {}) };
  }
  if (a.kind === 'http') return { ...base, method: a.method, host: a.host, path: String(a.path).slice(0, 160) };
  if (a.kind === 'file') return { ...base, op: a.op, path: String(a.path).slice(0, 200) };
  if (a.kind === 'program') return { ...base, program: a.program, ...(a.host ? { host: a.host } : {}), ...(a.mails ? { mails: true } : {}) };
  if (a.kind === 'tool') return { ...base, tool: a.tool };
  if (a.kind === 'ghost') return { ...base, ghost: a.ghost };
  // A walk's what is the folder its card names, so it is kept as long as a file's path is: cut at 60,
  // a ghosts home outside the account's home read "A link in “/private/var/folders/…/T/gf-”".
  // `enrol` (enrolActs) travels with it, so the card and the chat say which page it is, and not only
  // that the call could not be read.
  return { ...base, what: String(a.what || '').slice(0, a.kind === 'sweep' ? 200 : 60), ...(a.built ? { built: true } : {}), ...(a.cdp ? { cdp: true } : {}),
           ...(a.enrol ? { enrol: true } : {}), ...(a.follows ? { follows: true } : {}) };
}

// ── USE THE SCREEN: a press on a Windows app, judged by what is under it ─────────────────────
// The ghost's screen tool (mcp/ghost-screen.mjs) reads the element a click would land on, or the
// one a key would go to, BEFORE it presses anything, and asks the server (lib/ghosts.mjs
// screenCheck), which asks this. What decides is that element's name, as UI Automation reads it out
// of the app, and never what the ghost says it is clicking: a click by name and a click at a point
// are judged the same way, on the same reading.
//   Three switches (guard.screen), all on until the owner turns one off: a press on something that
// issues, authorizes or sends (`issue`); one that deletes or voids, or cancels a record (`void`);
// and one on something with no name to read (`unknown`). A press that spends money (`pay`, screenPays)
// is held like those and has no switch: the four of Ask me first are covered while Use this computer is
// on, which the screen needs, so Spends money is one the owner could not reach there. So is one on a button
// that only finishes something, Confirm or Continue, where its window shows a sum and a word of money leaving (for Confirm,
// Approve, Authorize and Submit the sum is enough), or could not be read (windowSays). The owner's own
// `{click}` rules hold on top of them. They hold with Use this computer on as well: that switch trusts
// the calls a ghost makes, and this is about the buttons it presses. SKIP PERMISSIONS is the
// one that covers them: with it on (`skip`), what a switch would have held comes back as `ran`, for
// the row that says so, and only a press that spends money, the owner's own rules and the person's mouse
// and keyboard still ask.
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
// WHAT SPENDS MONEY, one list for the screen and for a ghost's own browser (browserKinds): a button called
// only "Pay" or "Pagar" was held on a page of the ghost's own browser and pressed on the same page in the
// owner's. The browser holds any of these words, wherever it is. A desktop app says them in its menus and
// columns too (Payment history, Purchase orders, Cuentas por pagar), so the screen asks how each is used
// (screenPays): a verb is something the press does; a noun alone is the button that does it; and beside
// other words a noun is only the name of a thing.
const PAY_VERBS = ['pay', 'buy', 'checkout', 'donate', 'subscribe', 'preorder', 'pagar', 'pague', 'paga', 'pagalo', 'paguelo', 'comprar', 'compre', 'compralo',
  'pedir', 'pide', 'donar', 'suscribir', 'suscribirse', 'suscribete'];
const PAY_EITHER = ['order', 'purchase', 'compra'];
const PAY_NOUNS = ['payment', 'pago', 'pedido'];
const PAY_WORDS = new Set([...PAY_VERBS, ...PAY_EITHER, ...PAY_NOUNS]);
const PAY_PHRASES = ['check out', 'place order', 'confirmar pago', 'realizar pedido', 'finalizar compra'];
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
const screenLabel = (a) => (a.action === 'hands' ? `the mouse and keyboard, for ${screenName(a) ? `"${screenName(a)}"` : `a ${a.type || 'thing'} with no name`}`
  : a.blind ? `${a.key} in ${a.name ? `"${a.name}"` : 'a field'}` : screenName(a) ? `"${screenName(a)}"` : `a ${a.type || 'thing'} with no name`).slice(0, LIMITS.label);
// WHETHER A NAME ON THE SCREEN SAYS THAT PRESSING IT SPENDS MONEY.
//   A verb does (Pay, Buy now, Pagar, Pay $20, Proceed to checkout), unless the word after it makes it
// the name of something else (pay period, buy list, checkout date) or the words before it say it is still
// owed or only explained (Cuentas por pagar, Total a pagar, How to pay).
//   Order, purchase and compra are both. One that opens the name is the verb (Order now, Compra ahora),
// unless what follows is about one already made (Order history, Order #12, Compra de marzo).
//   A noun is the button only by itself (Payment, Pago) or after a word that completes it (Confirm
// payment, Realizar pedido): Payment history, Payment method and Registrar pago are not.
const AFTER_VERB = { pay: 'period periods stub stubs slip slips rate rates date dates day days method methods history type types grade grades scale scales run runs schedule schedules code codes frequency calendar settings cycle cycles info information',
  buy: 'list lists history price prices', checkout: 'date dates time times day branch branches commit tag revision history settings list our this these what how',
  pedir: 'ayuda permiso informacion cita soporte' };
const AFTER_NOUN = 'history historial detail details detalle detalles number numbers numero no num nro id status state estado date dates fecha summary resumen total totals form forms list lists type types '
  + 'item items line lines confirmation confirmations reference ref info information note notes by management tracking entry entries report reports settings book books request requests requisition requisitions '
  + 'receipt receipts invoice invoices price prices cost costs amount quantity qty page view search column ascending descending asc desc received shipped placed complete completed confirmed pending cancelled canceled '
  + 'delivered order orders method methods metodo metodos option options opcion opciones terms schedule schedules y de del local neta neto bruta anterior pendiente realizada realizado completada completado confirmada confirmado recibido enviado';
const PAY_ACTS = 'place make complete confirm finish finalize finalise submit send proceed continue go process approve release execute schedule confirmar confirma confirme realizar realiza realice hacer haz haga '
  + 'completar completa finalizar finaliza finalice terminar termina tramitar tramita procesar procesa procese efectuar efectua efectue enviar aprobar aprueba apruebe programar ir continuar proceder';
const PAY_BETWEEN = 'your my the a an this new to tu su mi el la un una nuevo nueva al este esta';
const setOf = (s) => new Set(s.split(' '));
const AFTER_VERB_OF = Object.fromEntries(Object.entries(AFTER_VERB).map(([k, v]) => [k, setOf(v)]));
const [AFTER_NOUNS, ACTS, BETWEEN, VERBS, EITHER, NOUNS] = [setOf(AFTER_NOUN), setOf(PAY_ACTS), setOf(PAY_BETWEEN), new Set(PAY_VERBS), new Set(PAY_EITHER), new Set(PAY_NOUNS)];
// A pay that someone gets, and what is owed or only told about: the word before, or the two before.
const PAY_GOT = setOf('net gross base equal sick overtime holiday vacation severance hourly regular total');
const PAY_TOLD = setOf('por como donde cuando cuanto');
const PAY_OWED = setOf('how ways way where when what amount total balance bill bills left remaining need have items things due valor monto saldo cuentas facturas importe cantidad neto resto');
//   And the words that say money leaves (moneyLeaves): Transfer, Withdraw, Renew, an amount. One list, which the ghost's
// own browser reads too; a word goes there, and not here. `link`: this is a link, and the screen tells no address of one.
export const screenPays = (name, { link = false } = {}) => saysPay(name) || moneyLeaves(name, { link, before: true });
function saysPay(name) {
  const s = screenNorm(name).replace(/\bcheck[\s-]+out\b/g, 'checkout').replace(/\bpre[\s-]+order\b/g, 'preorder');
  const ws = screenWordsOf(s), priced = /\b(order|purchase|compra)\b[\s:·–—-]*(us|usd|eur)?\s*[$€£]/.test(s);
  return ws.some((w, i) => {
    const next = ws[i + 1] || '', was = ws[i - 1] || '';
    if (VERBS.has(w)) {
      return !(AFTER_VERB_OF[w]?.has(next) || (w === 'pay' && PAY_GOT.has(was)) || PAY_TOLD.has(was) || ((was === 'to' || was === 'a') && PAY_OWED.has(ws[i - 2])));
    }
    const either = EITHER.has(w);
    if (!either && !NOUNS.has(w)) return false;
    // "Compra a <proveedor>" is a purchase on the books, and "Order a copy" is an order.
    if (AFTER_NOUNS.has(next) || (next === 'a' && w === 'compra')) return false;
    let k = i - 1;
    while (k >= 0 && BETWEEN.has(ws[k])) k--;
    if (k >= 0 && ACTS.has(ws[k])) return true;
    return i === 0 && (either ? priced || !/^\d/.test(next) : !next || ['now', 'ahora', 'ya'].includes(next));
  });
}
// Where a name is only a place to go or to write in: a tab called Payment, a field called Pay to. An
// address opened (lib/ghost-screen.mjs open) pays for nothing either: the button on its page does.
const PAYS_NOTHING = new Set(['TabItem', 'Edit', 'Address']);
// What a press on this element would do, as far as its words say: issue, void, pay, and unknown when
// there are no words at all. The name and its tooltip both count: an icon-only button is often
// named only by its tooltip.
//   `whole` is the name and the tooltip uncut (wholeOf), for the words that say money leaves: an act keeps 120 characters,
// and the word that pays is often the last. The words of paying there were before are read in it under Skip permissions only.
export function screenKinds(t, { whole = t, skip = false } = {}) {
  const ws = [...screenWordsOf(t?.name), ...screenWordsOf(t?.help)];
  const out = new Set();
  if (!ws.length) { out.add('unknown'); return out; }
  if (ws.some(w => ISSUE_WORDS.has(w))) out.add('issue');
  if (ws.some(w => VOID_WORDS.has(w)) || (ws.some(w => CANCEL_WORDS.has(w)) && ws.some(w => RECORD_WORDS.has(w)))) out.add('void');
  const cut = skip ? whole : t, link = t?.type === 'Hyperlink';
  if (!PAYS_NOTHING.has(t?.type) && (saysPay(cut?.name) || saysPay(cut?.help) || [whole?.name, whole?.help].some(n => moneyLeaves(n, { link, before: true })))) out.add('pay');
  return out;
}

// KEYS are presses too. Into a field that takes text, typing is typing, and moving or editing
// inside it is too; any other key there (Enter, a function key, a shortcut) does something the
// field does not say, the dialog's default button most often, so it is `blind` and held as unknown.
// Into anything else (a button, a list, a menu), only moving the focus is free: Enter, Space,
// Delete, a shortcut, and text too, press the focused element and are judged by its name.
// A Mac's Command is `cmd` (command, meta and the symbol too), and its Option is Alt, the key it is.
const MODS = ['ctrl', 'alt', 'shift', 'win', 'cmd'];
export function keyNorm(k) {
  const parts = String(k ?? '').toLowerCase().split('+').map(x => x.trim()).filter(Boolean)
    .map(x => ({ control: 'ctrl', esc: 'escape', del: 'delete', return: 'enter', windows: 'win', pgup: 'pageup', pgdn: 'pagedown',
                 command: 'cmd', meta: 'cmd', '\u2318': 'cmd', option: 'alt', opt: 'alt', '\u2325': 'alt' }[x] || x));
  const mods = MODS.filter(m => parts.includes(m));
  const rest = parts.filter(x => !MODS.includes(x));
  return [...mods, ...rest].join('+');
}
const MOVE_KEYS = new Set(['tab', 'shift+tab', 'left', 'right', 'up', 'down', 'home', 'end', 'pageup', 'pagedown', 'escape']);
const EDIT_KEYS = new Set([...MOVE_KEYS, 'backspace', 'delete', 'space', 'shift+left', 'shift+right', 'shift+up', 'shift+down', 'shift+home',
  'shift+end', 'ctrl+a', 'ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+z', 'ctrl+y', 'ctrl+left', 'ctrl+right', 'ctrl+backspace', 'ctrl+delete',
  'ctrl+home', 'ctrl+end', 'ctrl+shift+left', 'ctrl+shift+right',
  // The same edits as a Mac spells them: Command for Ctrl, Option for a word at a time.
  'cmd+a', 'cmd+c', 'cmd+v', 'cmd+x', 'cmd+z', 'shift+cmd+z', 'cmd+left', 'cmd+right', 'cmd+up', 'cmd+down', 'cmd+backspace',
  'alt+left', 'alt+right', 'alt+backspace', 'alt+delete', 'shift+cmd+left', 'shift+cmd+right', 'alt+shift+left', 'alt+shift+right']);

// A target's own words with nothing cut. `whole` is the name as the browser's engine read it, when `name` is short of it.
const wholeOf = (t) => ({ name: String((typeof t?.whole === 'string' && t.whole) || (t?.name ?? '')), help: String(t?.help ?? '') });
const cap = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);
// `watch` looks at a window again and again while the owner does a step there (lib/ghost-watch.mjs): a read.
const READ_ACTIONS = new Set(['look', 'tree', 'windows', 'focus', 'watch']);
// What a request for the person's mouse and keyboard keeps of the press it is for: never typed text.
const HANDS_KEEP = ['name', 'type', 'automationId', 'help', 'button', 'double', 'key', 'keys', 'length', 'password', 'editable', 'blind', 'sums', 'unread'];
// The one act a screen request is: what the guard judges, the hold card shows, and the audit row
// says. `press` is whether it can do anything in the app; `blind`, whether what it does can be read.
//   `hands` is the ghost asking for the person's own mouse and keyboard, which it does only when a
// press could not be made in the background (lib/ghost-screen.mjs): `press` is that press, judged on
// its own already, and `does` says which kind it was, so the box can say what the hands are for.
//   `sums` and `unread` are what its window shows when that makes it one that pays (windowSays). For Enter in a field that
// counts with Skip permissions on only (`enter`): without it Enter is asked about already, and as it always was.
export function screenAct(req = {}, { enter = false } = {}) {
  const act = plainAct(req, { enter });
  return act.press && (enter || !act.blind) ? { ...act, ...windowSays(req) } : act;
}
function plainAct(req = {}, { enter = false } = {}) {
  const r = req && typeof req === 'object' ? req : {};
  const t = r.target && typeof r.target === 'object' ? r.target : {};
  const w = r.window && typeof r.window === 'object' ? r.window : {};
  const action = ['click', 'type', 'hands', ...READ_ACTIONS].includes(r.action) ? r.action : 'unknown';
  const base = { kind: 'screen', action, name: cap(t.name, 120), type: cap(t.type, 40), automationId: cap(t.automationId, 80),
                 process: cap(w.process, 80), window: cap(w.title, 120), ...(t.help ? { help: cap(t.help, 120) } : {}) };
  if (action === 'hands') {
    const p = r.press && typeof r.press === 'object' ? r.press : {};
    const inner = screenAct({ ...p, action: p.action === 'type' ? 'type' : 'click', window: r.window }, { enter });
    const out = { kind: 'screen', action: 'hands', does: inner.action, process: base.process, window: base.window, press: true };
    for (const k of HANDS_KEEP) if (inner[k] !== undefined && inner[k] !== '' && inner[k] !== false) out[k] = inner[k];
    return { name: '', type: '', automationId: '', ...out };
  }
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
//   One held for what its window shows is for those amounts in that window: a yes to Confirm beside $20 is none beside $900.
//   `whole`: the words of one that pays and is longer than the act keeps, so a yes to "… Pay $20" is none to "… Pay $900".
export function screenFingerprint(act, req = {}, whole = '') {
  const from = act.action === 'hands' && req.press && typeof req.press === 'object' ? req.press : req;
  const text = typeof from.text === 'string' ? from.text : '';
  const body = stable({ a: act.action, p: act.process, n: act.name, h: act.help || '', t: act.type, i: act.automationId,
                        k: act.keys || [], x: act.password ? `#${act.length || 0}` : text, b: act.button || '', d: !!act.double,
                        ...(act.does ? { o: act.does, w: act.window } : {}), ...(whole ? { l: whole } : {}),
                        ...(act.sums || act.unread ? { m: act.sums || 'unread', w: act.window } : {}) });
  return crypto.createHash('sha256').update(`screen\0${body}`).digest('hex').slice(0, 16);
}
// allow or hold, with the act either way: the server audits every request, held or not.
export function screenDecide(req, guard, { skip = false } = {}) {
  const g = guardOf(guard);
  const act = screenAct(req, { enter: skip }), whole = wholeOf(req?.target);
  const kinds = act.press && act.action !== 'hands' && !act.blind && act.action !== 'unknown' ? screenKinds(act, { whole, skip }) : new Set();
  const long = kinds.has('pay') && (whole.name.length > act.name.length || whole.help.length > (act.help || '').length);
  const fp = screenFingerprint(act, req, long ? `${whole.name}\n${whole.help}` : '');
  if (!act.press) return { verdict: 'allow', act, fp };
  // THE PERSON'S MOUSE AND KEYBOARD are always asked for: no switch turns this off, since the press
  // it is for was judged already and what is asked here is whether the person's hands may be taken
  // for it. Always is for that program (allowsFor); Allow once, for this one request.
  if (act.action === 'hands') {
    if (g.allows.some(x => allowCovers(x, act)) || g.allows.some(x => x.kind === 'call' && x.fp === fp)) return { verdict: 'allow', act, fp, by: 'always' };
    return { verdict: 'hold', acts: [{ ...act, reasons: ['hands'] }], act, fp };
  }
  // ANSWERED ALREADY, and asked again only since what the window shows changed on the way to the person's mouse
  // (lib/ghost-screen.mjs press). For Enter with Skip permissions off the window decides nothing, so that yes stands.
  if (req.answered === true && !skip && windowAsked(req) === 'enter') return { verdict: 'allow', act, fp };
  const reasons = [];
  // Confirm, or Enter in a field, where the window shows that money is about to leave or could not be read.
  const leaves = !!(act.sums || act.unread);
  if (act.blind || act.action === 'unknown') { if (leaves) reasons.push('pay'); else if (g.screen.unknown) reasons.push('unknown'); }
  else {
    if (leaves) kinds.add('pay');
    // Delete on something that is not a field (a row in a list, a file, a record) deletes it.
    if (act.action === 'type' && !act.editable && (act.keys || []).some(k => k === 'delete' || k === 'shift+delete')) kinds.add('void');
    for (const k of kinds) if (k === 'pay' || g.screen[k]) reasons.push(k);
  }
  const ruled = g.rules.filter(r => r.state === 'on' && matches(r.rule, act)).map(r => `rule:${r.id}`);
  // One that pays is asked every time (onceOnly): no switch and no allow covers it.
  const pays = reasons.includes('pay');
  const always = !pays && (g.allows.some(x => allowCovers(x, act)) || g.allows.some(x => x.kind === 'call' && x.fp === fp));
  if (skip && reasons.length && !pays && !ruled.length && !always) return { verdict: 'allow', act, fp, ran: [{ ...act, reasons: [...new Set(reasons)] }] };
  reasons.push(...ruled);
  if (always) reasons.length = 0;
  return reasons.length ? { verdict: 'hold', acts: [{ ...act, reasons: [...new Set(reasons)] }], act, fp } : { verdict: 'allow', act, fp };
}

// A NO TO THE PERSON'S MOUSE AND KEYBOARD IS NOT A NO TO THE JOB. A ghost refused them for one step was
// told not to try another way, and dropped work it could have gone on with in the background. This says
// which refusals are of the mouse alone, for the words the ghost is told (lib/ghosts-model.mjs
// holdNote), and nothing here allows a press: every act must ask for the hands, by the `action`
// screenAct gives it, and the press they are for must not be one to refuse for itself.
//   That press is judged as a click would be, whatever the switches say now: with one off, or under
// Skip permissions, this box was the only one that ever named it. Paying is read as the browser reads it,
// any of its words, which is stricter than the press is held for (screenPays). A thing with no name could
// be any of them. A key in a named field (Enter in an address bar) is judged by the field's name, and the note says what to do if it was to send or delete.
const DELETE_KEY = /(^|\+)(delete|backspace)$/;
export function mouseOnly(acts, rules = []) {
  return Array.isArray(acts) && acts.length > 0 && acts.every(a => {
    if (!a || a.kind !== 'screen' || a.action !== 'hands') return false;
    // Text put in a field does nothing until something is pressed.
    if (a.does === 'type' && !a.key) return true;
    if (a.deletes || a.sums || a.unread || DELETE_KEY.test(a.key || '') || screenKinds(a).size || browserKinds(`${a.name || ''} ${a.help || ''}`).size) return false;
    const press = { ...a, action: a.does, press: true, blind: false };
    return !rules.some(r => r.state === 'on' && matches(r.rule, press));
  });
}

// ── USE A BROWSER: a press on a web page, judged by what is at the ref ───────────────────────
// The ghost's browser tool (mcp/ghost-browser.mjs, lib/ghost-browser.mjs) reads the element at the
// ref BEFORE it does anything — its name and role as the page's accessibility tree says them, whether
// it submits a form, and that form's method and action read through the prototype — and asks the
// server (lib/ghosts.mjs browserCheck), which asks this. What decides is what the tool read, never
// what the ghost says it is pressing. The same four switches decide: `send` is the message switch,
// `pay` the money switch, `delete`, `issue` and `submit` the data switch, and a new site (`open`) is
// the host switch. Always is per site and per action (docs/ghosts/browser.md §3). Skip permissions lets through
// what those four would hold, but for paying (browserDecide `skip`).
export const BROWSER_TOOL = 'mcp__ghost-browser__';
// The browser's own folder in a ghost's folder: the profile it is signed in with, and the socket the
// owner shows it by. A ghost's settings, so no tool of the ghost's reads or writes it.
export const BROWSER_DIR = '.browser';
export function readBrowser(home) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, BROWSER_FILE), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}
export const browserOf = computerOf;
// What an Always for a browser press can be for, and the switch each one is.
export const BROWSER_ACTIONS = ['submit', 'send', 'pay', 'delete', 'issue', 'open'];
const BROWSER_SWITCH = { send: 'message', pay: 'money', delete: 'data', issue: 'data', submit: 'data', open: 'host' };
const BROWSER_READS = new Set(['tree', 'look', 'wait', 'watch', 'tabs', 'focus', 'signins']);
// The words a person reads on a control that sends something to someone, or deletes something, in
// English and Spanish, beside the screen's (ISSUE_WORDS, VOID_WORDS, and PAY_WORDS for paying): a web
// page's Send goes to a person, so it is the message switch here, where the screen's is `issue`.
const SEND_WORDS = new Set(['send', 'resend', 'reply', 'post', 'publish', 'share', 'message', 'email', 'invite', 'comment', 'tweet',
  'enviar', 'envie', 'envia', 'envio', 'reenviar', 'reenvie', 'reenvio', 'responder', 'responda', 'publicar', 'publique', 'compartir',
  'comparta', 'mensaje', 'invitar', 'comentar', 'comente']);
const DELETE_WORDS = new Set([...VOID_WORDS, 'remove']);
// A field that takes text, as the tool read it (`editable`), or by its tag when an older tool did not
// say: an <input> of a kind that holds text, a <textarea>.
const NOT_TEXT = new Set(['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color', 'hidden']);
const isField = (t) => t.editable === true || t.tag === 'textarea' || (t.tag === 'input' && !NOT_TEXT.has(t.type));
// The kinds a control's own words say.
export function browserKinds(name) {
  const ws = screenWordsOf(name);
  const line = ` ${ws.join(' ')} `;
  const out = new Set();
  if (ws.some(w => SEND_WORDS.has(w))) out.add('send');
  if (ws.some(w => PAY_WORDS.has(w)) || PAY_PHRASES.some(p => line.includes(` ${p} `))) out.add('pay');
  if (ws.some(w => DELETE_WORDS.has(w)) || (ws.some(w => CANCEL_WORDS.has(w)) && ws.some(w => RECORD_WORDS.has(w)))) out.add('delete');
  if (ws.some(w => ISSUE_WORDS.has(w) && !SEND_WORDS.has(w))) out.add('issue');
  return out;
}
// WHAT IS ASKED ABOUT EVEN WHERE THE PAGE HAD BEEN SENDING THE SAME BY ITSELF (lib/ghost-browser.mjs repeated): money,
// deleting, a message to a person, and what carries a password or a card. Told by words, in a name a person reads or
// one a program writes (placeOrder, place_order, place%20order); one with its words run together is not told.
const spelled = (s) => { let d = String(s ?? ''); try { d = decodeURIComponent(d); } catch {} return d.replace(/&/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2'); };
const SECRET_FIELD = / (passwords?|passwd|pwd|passcode|contrasena|clave|cards?|tarjeta|cc|ccnum|cardnumber|cvv2?|cvc|csc|pan) /;
export const saysAct = (s) => { const k = browserKinds(spelled(s)); return k.has('pay') || k.has('send') || k.has('delete'); };
export const saysSecret = (s) => SECRET_FIELD.test(` ${screenWordsOf(spelled(s)).join(' ')} `);
// A key nobody can tell the meaning of (Enter in an editor, which is how a chat sends) counts as one that says so.
export function pressSays(req) {
  const a = browserAct(req);
  return a.blind === true || saysAct(a.name) || saysAct(a.button) || (a.via === 'shortcut' && ['delete', 'shift+delete', 'backspace'].includes(a.key));
}
export function writeSays(method, url, body) {
  const u = new URL(url), said = `${u.pathname} ${u.search} ${body}`;
  return method === 'DELETE' || MONEY_PATH.test(u.pathname) || MESSAGE_PATH.test(u.pathname) || MESSAGE_HOSTS.test(u.hostname) || saysAct(said) || saysSecret(said);
}

// WHAT PAYS WITHOUT SAYING SO ON THE BUTTON, for SKIP PERMISSIONS (browserDecide). "Continue" on a form that posts to
// /checkout/pay was held as a submit, so with submits let through it has to be known as paying by where it goes or
// by what it carries. In doubt it is paying: being asked once too often is the cost.
//   An address says it in its path (MONEY_PATH, the words a request is held by), in its query, in a name run together
// (placeorder), in its host (pay., checkout.), or by a word that says money leaves (leaving). A body says it in a word
// or a field's name, by a card's number, or by an amount (carriesAmount). Sorting is no order: `orderBy` is in half the lists there are.
const MONEY_HOST = /(^|[.-])(pay|payments?|checkout|billing)([.-]|$)/i;
const MONEY_RUN = /(place|create|submit|confirm|complete|process|capture)(order|payment|purchase)|(pay|buy)now|checkout/;
const MONEY_WORDS = new Set(['orders', 'payments', 'purchases', 'charge', 'charges', 'refund', 'refunds', 'transfer', 'transfers', 'donation', 'donations', 'subscription',
  'subscriptions', 'billing', 'pagos', 'pedidos', 'compras', 'cobro', 'cobros', 'cobrar', 'donacion', 'donaciones', 'suscripcion', 'suscripciones', 'transferencia',
  'transferencias', 'transferir', 'reembolso', 'reembolsos']);
const MONEY_ADDRESS = new Set([...MONEY_WORDS, 'carrito', 'orden', 'ordenes']);
const MONEY_CARD = / (card number|number card|cardnumber|ccnum|cc number|cvv|cvc|csc|iban|numero (de )?tarjeta) /;
const SORTED = / (order by|sort order|menu order|order (asc|desc))(?= )/g;
// WORDS THAT SAY THAT MONEY LEAVES: "Transferir", "Withdraw", "Renew" and "Place bid" went with nobody asked, since none is a
// word of PAY_WORDS. ONE LIST, read by the screen (screenPays) always and by the ghost's own browser (browserDecide) with
// SKIP PERMISSIONS on, and with it off while Spends money is on. Not in PAY_WORDS, which the browser's other readings share.
//   Whole words, so Facebook, Notebook, Tips and Reservations are none. The word after can make one the name of another
// thing (Transfer files, Renew session), as AFTER_VERB does in screenPays, past a number or a little word (Transfer 3
// files, Transferencia de archivos); and so can what a name opens with (Historial de retiro). Not where the name has a
// price. Recargar is also how Spanish says to reload: of a page it is that, and alone it asks.
//   Each family: its words, and what makes them something else.
const LEAVES = [
  ['transfer transferir transfiere transfiera transferencia',
    'file files data ownership owner photo photos picture pictures image images document documents folder folders contact contacts message messages chat chats call calls project projects repository repo '
    + 'archivo archivos datos propiedad titularidad foto fotos imagen imagenes documento documentos carpeta carpetas contacto contactos mensaje mensajes llamada llamadas proyecto proyectos repositorio'],
  ['wire', 'frame frames diagram'],
  ['withdraw withdrawal', 'application applications consent nomination submission candidacy complaint'],
  ['retirar retira retire retiro', 'filtro filtros etiqueta etiquetas permiso permisos acceso consentimiento solicitud candidatura denuncia'],
  ['deposit depositar deposita deposite deposito', 'file files archivo archivos'],
  ['topup recharge cashout', 'battery device'],
  ['recargar recarga recargue', 'pagina paginas sitio web vista ventana pestana lista contenido mapa imagen imagenes captcha navegador bateria'],
  ['renew renewal renovar renueva renueve renovacion', 'session sessions token tokens login logins sign signin auth oauth jwt csrf cookie cookies password credentials connection '
    + 'sesion sesiones inicio contrasena credenciales conexion'],
  ['upgrade', 'browser firmware connection notes'],
  ['book', 'club clubs review reviews title titles cover covers author authors description summary page pages chapter chapters'],
  ['booking reserve reservation', 'com reference'],
  ['reservar reserva reservacion', 'natural'],
  ['tip propina', 'day dia'],
  ['bid pujar puja puje ofertar oferta oferte', 'dia trabajo empleo laboral'],
  ['refund reembolsar reembolsa reembolse reembolso', 'policy policies politica politicas'],
  ['charge cobrar cobra cobre cobro', 'battery device'],
  ['abonar abona abone abono', ''],
  ['contratar contrata contrate contratacion', ''],
  // Ordenar is to order and to sort. Of a list or by something it sorts; alone, it asks.
  ['ordenar ordena ordene', 'por segun lista listas tabla columna columnas fila filas resultados elementos archivos nombre nombres fecha fechas precio precios mayor menor ascendente descendente asc desc alfabeticamente z'],
  ['invertir invierte invierta inversion', 'color colores seleccion orden eje ejes imagen imagenes matriz fila filas columna columnas pantalla texto direccion sentido lista rango roles tema horizontal horizontalmente vertical verticalmente'],
  ['invest investment', ''],
  ['sell', 'sheet'],
  ['vender vende venda', ''],
  ['swap', 'language languages idiomas color colors colour colours row rows column columns order side sides position positions panel panels pane panes image images photo photos key keys tab tabs window windows axis axes layout view'],
  ['trade trading', 'off offs show shows name names mark marks secret secrets union unions journal view hours'],
  ['stake staking', 'holder holders'],
  ['bet apostar apuesta apueste', ''],
  ['rent rental rentar rente alquilar alquila alquile alquiler', 'roll agreement'],
  ['paypal venmo zelle bizum', ''],
  ['remit remittance', 'address advice'],
  ['hire', 'date dates manager onboarding'],
  ['exchange', 'rate rates server code codes'],
  ['adquirir adquiere adquiera', ''],
  ['yapear yapea yapee yape', ''],
];
// The word BEFORE one that makes it a thing's: a battery's charge. The browser has always asked there under Skip permissions, and
// goes on doing so, which is why it is asked for (`before`).
const BEFORE = new Map([['charge', setOf('battery')]]);
const LEAVES_OF = new Map(LEAVES.flatMap(([ws, of]) => ws.split(' ').map(w => [w, new Set(of.split(' ').filter(Boolean))])));
// A SPANISH VERB CARRIES WHO AND WHAT AT ITS END, one or two together: Transferirle, Pagarme, Comprármelo. The verbs that
// pay are read here with such an ending only, since PAY_WORDS has them without one and stays as it is.
const PAYS_ENDED = new Map(['pagar', 'pague', 'paga', 'comprar', 'compre', 'compra', 'donar', 'done', 'dona', 'suscribir', 'suscribe', 'suscriba'].map(w => [w, new Set()])
  .concat(['pedir', 'pide', 'pida'].map(w => [w, AFTER_VERB_OF.pedir])));
const ENDINGS = ['me', 'te', 'se', 'le', 'les', 'nos', 'lo', 'la', 'los', 'las'];
function unended(w, find, left = 2) {
  for (const e of left ? ENDINGS : []) {
    if (!w.endsWith(e)) continue;
    const verb = w.slice(0, -e.length), at = (/([aei]r|[ae])$/.test(verb) && find(verb)) || unended(verb, find, left - 1);
    if (at) return at;
  }
  return undefined;
}
// What any of them is only the record or the settings of.
const LEAVES_TOLD = setOf('history historial detail details detalle detalles list lists lista listas settings ajustes configuracion status estado report reports reporte informe help ayuda faq info information informacion '
  + 'guide guia statistics stats estadisticas');
const LEAVES_BETWEEN = new Set([...BETWEEN, ...setOf('of de del los las mis tus sus')]);
// Send is a word for a message. With money after it, or an amount in the name, it is money.
const SENDS_MONEY = setOf('send wire enviar envia envie mandar manda mande');
const MOVES_MONEY = new Set([...SENDS_MONEY, ...setOf('transfer withdraw deposit add move transferir transfiere transfiera retirar retira retire depositar deposita deposite agregar agrega agregue anadir anade anada '
  + 'ingresar ingresa ingrese cargar carga cargue girar gira gire mover mueve mueva')]);
const MONEY_ITSELF = setOf('money funds cash dinero fondos saldo efectivo plata');
// AN AMOUNT: a number beside a currency, by its sign or its name. In the name of a control it is money whatever the verb
// (moneyLeaves): the last button of many a bank says "Confirm $20", and what it sends is a token that says nothing.
const COIN = 'usd|eur|gbp|cad|aud|chf|jpy|cny|inr|mxn|cop|ars|clp|pen|brl|uyu|bob|pyg|crc|gtq|hnl|nio|dop|btc|eth|usdt|usdc';
const PRICED = new RegExp(String.raw`\p{Sc}\s*[-+]?[.,]?\d|\d[.,]?-?\s*\p{Sc}|\b(${COIN})\b[\s:]*[-+]?[.,]?\d|\b(${COIN})\d|\d\s*(${COIN}|dollars?|euros?|pounds?|cents?|dolares|pesos|soles|centavos)\b|\b(s\/\.?|bs\.?|rs\.?)\s*\d`, 'u');
// WHAT SAYS IT ONLY IN TWO WORDS OR MORE: a plan changed, a trial started, a post boosted. None of them does alone.
const LITTLE = `(?:(?:${PAY_BETWEEN.split(' ').join('|')}|de|los|las) )*`, ENDED = `(?:${ENDINGS.join('|')}){0,2}`;
const saying = (verbs, things, not = '') => new RegExp(`\\b(?:${verbs})${ENDED} ${LITTLE}(?:${things})\\b${not}`, 'g');
const LEAVES_SAID = [
  saying('start|begin|activate|claim|get|try|iniciar|inicia|empezar|empieza|comenzar|comienza|activar|activa|obtener|obten', '(?:(?:\\d+|free|day|days|week|month|premium|pro|periodo|de) )*(?:trial|prueba)', '(?! balance)'),
  /\bfree trial\b/g, /\bprueba (?:gratis|gratuita)\b/g,
  // "Try free for 30 days": it charges after them. "Try for free" alone says no such thing.
  /\btry (?:[a-z]+ ){0,2}(?:free for (?:\d+|a|one) (?:days?|weeks?|months?)|(?:\d+|one) (?:days?|weeks?|months?) (?:for )?free)\b/g,
  /\b(?:probar|prueba|pruebe)(?:lo|la)? gratis (?:por |durante )?(?:\d+|un|una) (?:dias?|semanas?|mes|meses)\b/g,
  saying('change|switch|choose|select|activate|start|get|confirm|cambiar|cambia|cambie|actualizar|actualiza|actualice|activar|activa|active|elegir|elige|elija|mejorar|mejora',
    '(?:(?:premium|pro|plus|basic|basico|free|business|team|family|familiar|annual|anual|monthly|mensual|yearly) )*(?:plan|plans|planes)', '(?! (?:name|nombre|title|titulo|view|vista|(?:de|of) (?:estudios?|trabajo|clases?|accion|study|work|action))\\b)'),
  saying('become|hacer|haz|haga|convertir|convierte', '(?:en )?(?:premium )?(?:member|subscriber|patron|sponsor|backer|miembro|socio|socia|suscriptor|suscriptora|patrocinador|patrocinadora)'),
  saying('get|go|join|try|unlock|activate|start|hacer|haz|haga|pasar|pasa|obtener|obten|activar|activa|probar|prueba', '(?:premium|pro|plus|gold|vip)', '(?! tips?\\b)'),
  saying('boost|promote|promocionar|promociona|promocione|impulsar|impulsa|impulse', 'posts?|publicacion|publicaciones|ads?|anuncios?|listing|page|pagina|video|reel|story|historia|product|producto|event|evento|campaign|campana|content|contenido|profile|perfil'),
  /^(?:boost|promote|promocionar|impulsar)(?: now| ahora| ya)?$/g,
  saying('publish|post|run|place|launch|submit|publicar|publica|publique|lanzar|lanza|lance', 'ads?|advert|advertisement|campaign|anuncios?|campana', '(?! hoc\\b)'),
  saying('load|reload|fund|cargar|carga|cargue', '(?:gift )?(?:card|wallet|tarjeta|billetera|monedero)'),
  saying('send|give|transfer|enviar|envia|envie|mandar|manda|mande|regalar|regala|hacer|haz', '(?:\\d+ )*(?:gifts?|regalos?|giros?|bitcoins?|btc|ethereum|eth|usdt|usdc|crypto|cripto)'),
  saying('place|make|confirm|hacer|realizar', 'bets|bids|trades|apuestas'),
];
// An address says them run together too, and in the plural (/withdrawals), but for books.
const LEAVES_RUN = /^((add|send|wire|move|transfer|withdraw|deposit)(money|funds|cash)|(place|confirm|create|submit|make)(a?bid|booking|reservation|deposit|withdrawal|transfer)|(book|reserve|renew|upgrade)now|(enviar|transferir|retirar|mover)dinero|(start|free)(free)?trial|placebet|(change|switch|activate|actualizar)plan|(get|go)premium)$/;
// Whether these words say it, which `word` does first, and which of them are the name of another thing. In an ADDRESS the word beside one may come
// before it (/session/renew); what is only told of it comes after (/deposit/history), or /settings/withdraw would be none.
//   `text`: words of a window and not the name of a control. "Transfer history" on a button opens a list; over a sum, "Transfer
// details" heads the page where it is confirmed. So what is only told of one (LEAVES_TOLD) is no exception there.
function leaving(words, { address = false, priced = false, before = false, text = false } = {}) {
  const tells = (w) => !text && LEAVES_TOLD.has(w);
  const ws = words.join(' ').replace(/\btop up\b/g, 'topup').replace(/\bcash out\b/g, 'cashout').split(' ').filter(Boolean), other = new Set();
  const between = (w) => LEAVES_BETWEEN.has(w) || /^\d+$/.test(w);
  const familyOf = (w) => LEAVES_OF.get(w) || (address && w !== 'books' && (LEAVES_OF.get(w.replace(/s$/, '')) || LEAVES_OF.get(w.replace(/es$/, '')))) || unended(w, (v) => LEAVES_OF.get(v) || PAYS_ENDED.get(v));
  const line = ws.join(' ');
  let word = LEAVES_SAID.flatMap(said => [...line.matchAll(said)]).find(m => !tells(line.slice(m.index + m[0].length).trim().split(' ')[0]))?.[0] || '';
  ws.forEach((w, i) => {
    const money = MOVES_MONEY.has(w) || unended(w, (v) => MOVES_MONEY.has(v)) ? ws.slice(i + 1, i + 4).find((x, k) => MONEY_ITSELF.has(x) && !tells(ws[i + k + 2])) : '';
    if (money) { word ||= `${w} ${money}`; return; }
    if (address && LEAVES_RUN.test(w)) { word ||= w; return; }
    const of = familyOf(w);
    if (!of) return;
    let j = i + 1, k = i - 1;
    // "Book a page" books one: its exceptions stand right after it.
    while (w !== 'book' && j < ws.length && between(ws[j])) j++;
    while (k >= 0 && between(ws[k])) k--;
    const after = ws[j] || '', was = ws[k] || '';
    const told = !address && k === 0 && ws.slice(1, i).some(x => ['of', 'de', 'del'].includes(x)) && (tells(was) || ['policy', 'politica', 'politicas'].includes(was));
    if (!priced && (of.has(after) || tells(after) || told || (before && BEFORE.get(w)?.has(was)) || (address && (of.has(was) || (w === 'book' && was === 'address'))))) other.add(w);
    else word ||= w;
  });
  return { says: !!word, other, word };
}
// A BARE NUMBER is no amount (Version 2.0, 3.50), but for one shape: a word that finishes something, then a number with two
// decimals, and no more. "Confirmar 20,00" is the last button of a bank that writes its currency somewhere else.
const BARE_SUM = /^(?:confirm|confirmar|pay|continue|continuar|submit|enviar|aceptar) (?:\d{1,3}(?:[.,' ]\d{3})+|\d+)[.,]\d{2}$/;
// ON A LINK ON THE SCREEN an amount is judged by the word beside it, since nothing says where the link goes: "Confirm $20" is
// the last button of a shop that draws it as a link, and "Headphones $25" is a product's page.
const FINISHES = setOf('confirm continue accept approve finish finalize finalise complete authorize authorise send give support join install '
  + 'confirmar confirma confirme continuar continua aceptar acepta acepte aprobar aprueba apruebe finalizar finaliza finalice completar completa autorizar autoriza autorice enviar envia envie');
// What can stand between them: a little word, a number or a currency, and what an amount is called (Confirm total $20).
const AMOUNT_BETWEEN = new Set([...LEAVES_BETWEEN, ...COIN.split('|'), ...setOf('for with only just now por con solo ahora ya total amount importe monto dollars dollar euros euro pounds dolares pesos soles')]);
function finishesSum(s) {
  const at = (ws) => FINISHES.has(ws.find(w => !AMOUNT_BETWEEN.has(w) && !/^\d+$/.test(w)));
  // US$20: the letters before the sign are the currency's.
  return [...s.matchAll(new RegExp(PRICED, 'gu'))].some(m => at(screenWordsOf(s.slice(0, m.index).replace(/\b[a-z]{1,3}$/, '')).reverse()) || at(screenWordsOf(s.slice(m.index + m[0].length))));
}
// ── A WINDOW THAT SHOWS THAT MONEY IS ABOUT TO LEAVE ───────────────────────────────────────────
// A bank's flow is often Continue, a page with the sum, then Confirm, and on the screen no address tells where a button
// goes. So a name that only finishes something is judged by what its own window shows: an amount with a currency AND a word
// that says money leaves, or of paying. Neither alone says it: a price is on every shop's page, and a bank's menu says Transfer.
//   FOR CONFIRM, APPROVE, AUTHORIZE AND SUBMIT THE AMOUNT IS ENOUGH (ENOUGH): "From: Checking", "To: Ana Perez", "$250.00" has no
// word of any list, and there is always a page that a list of words misses.
//   The tool that presses finds the two in the window's tree (lib/ghost-screen.mjs readWindow) and sends these facts as
// `shows`: { read, amounts, word }, never the window's text. What is decided from them is decided here (screenDecide).
// A press that should carry them and does not (a tool from before this) is one whose window could not be read.
//   The finishing words are FINISHES and these, read only of a name that says nothing else: "Confirm now", "Procesar operación"
// and "Sí, confirmar" are, "Send file" is not. CONFIRM, APPROVE AND AUTHORIZE count as the first word of any name (FINISH_FIRST):
// "Confirmar operación" is a bank's last button, and there is always a second word that a list misses. Submit does not:
// "Submit application" stands on a job's page beside the salary. A link with an amount goes on being judged by FINISHES alone. Done, Listo, Apply, Save and Go ahead
// are not among them: Done is usually on the receipt. "De acuerdo" is read as one word.
const FINISHING = new Set([...FINISHES, ...setOf('submit ok yes si next siguiente agree acepto deacuerdo proceed proceder process procesar execute ejecutar '
  + 'sign firmar validate validar verify verificar confirmo terminar place realizar')]);
const FINISH_BETWEEN = new Set([...AMOUNT_BETWEEN, ...setOf('please favor and y i transaction operation transaccion operacion debito debit request solicitud envio')]);
const FINISH_WHOLE = new Set(['slide to confirm', 'swipe to send', 'desliza para confirmar']);
const SURE = setOf('confirm confirmar confirma confirme confirmo approve aprobar aprueba apruebe authorize authorise autorizar autoriza autorice');
const FINISH_FIRST = new RegExp(`^(?:(?:yes|si|please|por favor) )*(?:${[...SURE].join('|')})(?: |$)`);
// The finishing words of a control whose name, or tooltip when it has none, says nothing else or begins with such a one; or none.
function finishing(t) {
  const whole = wholeOf(t), line = screenWordsOf(screenNorm(whole.name) ? whole.name : whole.help).join(' ');
  const ws = line.replace(/\b(?:estoy )?de acuerdo\b/g, 'deacuerdo').split(' '), said = ws.filter(w => FINISHING.has(w));
  return FINISH_WHOLE.has(line) || FINISH_FIRST.test(line) || ws.every(w => FINISHING.has(w) || FINISH_BETWEEN.has(w) || /^\d+$/.test(w)) ? said : [];
}
// The amounts a text shows, each whole as it is written ("US$1,200.50", "1 200,50 €"): PRICED finds one by its edge.
export function amountsIn(text) {
  const s = String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\s\u0000-\u001f\u007f]+/g, ' ');
  return [...new Set([...s.matchAll(new RegExp(PRICED, 'giu'))].map((m) => {
    let from = m.index, to = m.index + m[0].length;
    if (/^\d/.test(m[0])) from = /\d(?:[\d.,'’]| (?=\d{3}(?!\d)))*$/.exec(s.slice(0, from + 1)).index;
    else if (/^\p{Sc}/u.test(m[0])) from -= /(?<![a-z])[a-z]{0,3}$/i.exec(s.slice(0, from))?.[0].length || 0;
    if (/\d$/.test(m[0])) to += /^(?:[\d.,'’]| (?=\d{3}(?!\d)))*/.exec(s.slice(to))[0].length;
    return s.slice(from, to).replace(/[\s.,'’]+$/, '').trim().slice(0, 40);
  }))];
}
// WHAT A PAGE SAYS WHERE MONEY LEAVES, AND NO BUTTON IS HELD FOR: "You send", "Cuenta destino", "Your card will be charged". A
// page of a sum and these was no page of money leaving, since LEAVES has the names of buttons. As a button's name each is
// harmless (a tab Pagos, a field Recipient), so they stand apart and only moneyWord reads them, of a page's own text.
//   Whole phrases, in this order: "We send you a code" is not "you send". Sending alone covers "you're sending". Send and Enviar
// count only as all that a text says, which is a heading; Amount, Monto, Importe and Valor as a label, four words at the most.
const PAGE_SAYS = /\b(?:you send|about to send|sending|amount to send|review (?:and )?send|recipient|payee|beneficiary|charged|debited|donation|subscription|transfers|envias|vas a enviar|enviando|destinatario|beneficiario|cuenta (?:de )?destino|debitar|debitara|se cobrara|comision|giro|transferencias|pagos|donacion|suscripcion)\b/;
const PAGE_HEADS = /^\W*(?:send|enviar)\W*$/;
const PAGE_LABELS = setOf('amount monto importe valor'), COINS = new Set(COIN.split('|'));
const pageLabel = (ws) => (ws.filter(w => !/^\d+$/.test(w) && !COINS.has(w)).length <= 4 ? ws.find(w => PAGE_LABELS.has(w)) : '');
// The word of one text that says money leaves, or ''. A text is not a button's name, so any word of paying counts ("Total a
// pagar"), so does the heading "Transfer details" (leaving `text`), and a word for sending only beside an amount, as in moneyLeaves. "In order to" orders nothing.
//   `page`: the text is the page's own, and not the name of a control in it, so PAGE_SAYS counts too.
export function moneyWord(text, { page = false } = {}) {
  const s = screenNorm(text).replace(/\bin order to\b/g, ' '), ws = screenWordsOf(s);
  return (leaving(ws, { before: true, text: true }).word || ws.find(w => PAY_WORDS.has(w)) || (PRICED.test(s) && ws.find(w => SENDS_MONEY.has(w)))
    || (page && (PAGE_SAYS.exec(s) || PAGE_HEADS.exec(s))?.[0].trim()) || (page && pageLabel(ws)) || '').slice(0, 40);
}
// A NOTICE ABOUT COOKIES, by what it says. One about privacy or consent is none: that line stands beside a bank's last button too.
export const noticeSays = (text) => /\bcookies?\b/.test(screenNorm(text));
// WHAT KIND OF FINISHING NAME IT IS, where that changes what is read around it (lib/ghost-screen.mjs readWindow). `answers`: it is
// how a notice is answered, and never Confirm or Approve. `goesOn`: it only turns the page, which a list of products has too.
// `enough`: an amount in the window is enough, with no word.
const ANSWERS = setOf('accept aceptar agree ok yes si continue'), GOES_ON = setOf('next siguiente continue');
const ENOUGH = new Set([...SURE, 'submit']);
export function finishesHow(t) {
  const ws = finishing(t), only = (set) => ws.length > 0 && ws.every(w => set.has(w));
  return { answers: only(ANSWERS), goesOn: only(GOES_ON), enough: ws.some(w => ENOUGH.has(w)) };
}
// ENTER IN A FIELD presses whatever the window makes its default. Not where Enter is how a person writes or looks for
// something: a search, an address, a message, a text of several lines, a terminal or a code editor.
//   An address to send coins to is not one to go to or to live at, and a transfer's own "Message to the payee" is no chat.
const AMOUNT_FIELD = setOf('amount amounts monto montos importe importes valor valores cantidad cantidades');
const SEARCH_FIELD = setOf('search buscar busca busqueda buscador find filter filtrar filtro');
const ADDRESS_FIELD = setOf('address direccion domicilio url street calle');
const MESSAGE_FIELD = setOf('message mensaje chat comment comentario reply respuesta responder');
const FIELD_OF_MONEY = setOf('wallet billetera monedero btc eth usdt crypto cripto recipient destinatario beneficiary beneficiario payee destination destino email correo bank banco transfer transferencia payment pago');
const WRITES_CODE = new Set(['terminal', 'iterm', 'iterm2', 'windowsterminal', 'wezterm', 'wezterm-gui', 'alacritty', 'kitty', 'ghostty', 'warp', 'hyper', 'tabby', 'putty', 'mintty', 'conemu', 'conemu64',
  'code', 'code - insiders', 'visual studio code', 'vscodium', 'codium', 'cursor', 'windsurf', 'zed', 'xcode', 'devenv', 'sublime text', 'sublime_text', 'textmate', 'nova', 'bbedit', 'notepad++', 'macvim', 'neovide', 'emacs',
  'intellij idea', 'idea', 'idea64', 'pycharm', 'pycharm64', 'webstorm', 'webstorm64', 'phpstorm', 'phpstorm64', 'goland', 'goland64', 'rider', 'rider64', 'clion', 'clion64', 'rubymine', 'rubymine64', 'android studio', 'studio64']);
const fieldWords = (t) => { const ws = screenWordsOf(t?.name); return ws.length ? ws : screenWordsOf(t?.help); };
const amountField = (t) => fieldWords(t).some(w => AMOUNT_FIELD.has(w));
function enterWrites(t, process) {
  const ws = fieldWords(t), ofMoney = ws.some(w => FIELD_OF_MONEY.has(w));
  if (t?.search === true || ws.some(w => SEARCH_FIELD.has(w)) || WRITES_CODE.has(screenNorm(process).replace(/\.exe$/, ''))) return true;
  if (amountField(t)) return false;
  return t?.multiline === true || t?.type === 'Document' || (!ofMoney && ws.some(w => ADDRESS_FIELD.has(w) || MESSAGE_FIELD.has(w)));
}
// Whether what the window shows decides this press: by its `name`, by an `enter` in a field, or '' for every other one, whose
// window is not read for it. The tool asks the same, so the two cannot differ on which presses carry the facts.
export function windowAsked(req) {
  const act = plainAct(req), t = req?.target;
  if (!act.press || act.action === 'hands' || act.action === 'unknown') return '';
  if (act.blind) return act.keys.some(k => /^(?:(?:ctrl|cmd)\+)?enter$/.test(k)) && !enterWrites(t, act.process) ? 'enter' : '';
  const whole = wholeOf(t);
  return !PAYS_NOTHING.has(act.type) && finishing(t).length > 0 && !screenKinds(act, { whole, skip: true }).has('pay') ? 'name' : '';
}
// What of those facts makes it a press that pays: { sums } or { unread }, or nothing. Past the twentieth amount none is kept;
// the tool gives the nearest to the button first.
export function windowSays(req) {
  const asked = windowAsked(req), w = req?.shows;
  if (!asked) return {};
  if (!w || typeof w !== 'object' || w.read !== true || !Array.isArray(w.amounts)) return asked === 'name' || amountField(req.target) ? { unread: true } : {};
  const sums = w.amounts.filter(x => typeof x === 'string' && PRICED.test(screenNorm(x))).map(x => cap(x, 40)).slice(0, 20);
  return sums.length && ((asked === 'name' && finishesHow(req.target).enough) || (typeof w.word === 'string' && w.word.trim())) ? { sums } : {};
}

// `opens`: a link that goes to an address (opensPage). A product in a list has its price in its name, and opening it pays
// for nothing, so there an amount alone is none. `link`: a link on the screen (finishesSum). `before`: see BEFORE.
export function moneyLeaves(name, { opens = false, link = false, before = false } = {}) {
  const s = screenNorm(name), ws = screenWordsOf(s), bare = BARE_SUM.test(s), priced = bare || PRICED.test(s);
  return (priced && ((!opens && !link) || (link && (bare || finishesSum(s))) || ws.some(w => SENDS_MONEY.has(w)))) || leaving(ws, { priced, before }).says;
}
// A link that goes nowhere is a button drawn as a link: one to a place in its own page ("#"), unless what follows is a page of
// its own (#/mug), and one with an empty address, which arrives as the address of the page it is on (`page`).
const unhashed = (u) => String(u ?? '').split('#')[0].slice(0, 2000);
const opensPage = (act, page) => !!act.href && (act.href.includes('#') ? bare(act.href) !== act.url || /#!?\/./.test(act.href) : act.href !== unhashed(page));

// AN AMOUNT IN A BODY, under a name that means money and with a number: {"amount":"20.00"} to an address that says nothing.
// Read by its letters and not parsed, so JSON, JSON inside JSON, a form, its parts, GraphQL and XML are read alike.
//   A name that counts is none (totalCount, price_id), and neither is a total of things or of time (total_pages).
const AMOUNTS = setOf('amount amounts amt price prices precio precios monto montos importe importes valor valores subtotal');
const TOTALS = setOf('total totals totales');
const COUNTS = setOf('count counts quantity quantities qty cantidad cantidades id ids');
const TOTAL_OF = setOf('number items item pages page results result rows records users files size bytes time seconds ms duration hits views clicks visits height width length hours minutes days events requests errors steps entries messages '
  + 'members votes tokens memory points elements paginas resultados registros');
// The same names with their words run together (totalamount, unitprice).
const AMOUNT_PARTS = 'amounts?|prices?|precio|monto|importe|valor|subtotal|total|count|quantity|qty|pages|items?|units?|unitario|order|line|grand|net|gross|tax|base|transfer|payment';
const AMOUNT_RUN = new RegExp(`^(?:${AMOUNT_PARTS})+$`), AMOUNT_PART = new RegExp(AMOUNT_PARTS, 'g');
function amountName(name) {
  const keys = name.split(/[.[\]]+/).filter(x => x && !/^\d+$/.test(x));
  while (keys.length > 1 && /^(value|units|cents|raw)$/i.test(keys.at(-1))) keys.pop();
  const ws = screenWordsOf(spelled(keys.at(-1))).map(w => w.replace(/(?<=[a-z])\d+$/, '')).flatMap(w => (AMOUNT_RUN.test(w) ? w.match(AMOUNT_PART) : [w]));
  if (ws.some(w => COUNTS.has(w))) return false;
  const at = ws.findIndex(w => TOTALS.has(w));
  return ws.some(w => AMOUNTS.has(w)) || (at >= 0 && !ws.slice(at + 1).some(w => TOTAL_OF.has(w)));
}
const NUMBER = String.raw`[-+]?\s*(?:[A-Z]{3}\s*)?(?:[A-Z]{0,2}[$€£¥]|S\/\.?)?\s*[-+]?(?:\d[\d.,']*|\.\d+)(?:[eE][-+]?\d+)?(?=\s*(?:[A-Z]{3}|[$€£¥])?\s*(?:["'\],}&;<)]|$)|\s)`;
const AMOUNT_AFTER = new RegExp(String.raw`^["'\]]*\s*(?:=>|[:=])[\s"'[]*(?:\{[^{}]{0,300}?\b(?:[vV]alue|units|cents|raw)["']?\s*:\s*["']?)?${NUMBER}`);
const AMOUNT_PART_AFTER = new RegExp(String.raw`^["']?(?:\r?\n[\w-]+:[^\r\n]*)*\r?\n\r?\n\s*${NUMBER}`);       // a form in parts
const AMOUNT_PAIR_AFTER = new RegExp(String.raw`^["']\s*,\s*["']value["']\s*:\s*["']?${NUMBER}`);              // {"name":"amount","value":"20"}
const AMOUNT_TAG_AFTER = new RegExp(String.raw`^[^<>]{0,100}>\s*${NUMBER}`);
const unescaped = (text) => String(text ?? '').replace(/(%[0-9a-f]{2})+/gi, (x) => { try { return decodeURIComponent(x); } catch { return ' '; } });
function carriesAmount(text) {
  const s = unescaped(text).replace(/\+/g, ' ').replace(/\\+u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\+[nrt]/g, ' ').replace(/\\+/g, '');
  for (const m of s.matchAll(/amount|amt|price|precio|total|monto|importe|valor/gi)) {
    // The whole name around it, looked for near it only: a long run of letters is not read again from each of them.
    const end = m.index + m[0].length, left = /[\w$À-ɏ.[\]-]*$/.exec(s.slice(Math.max(0, m.index - 80), m.index))[0], right = /^[\w$À-ɏ.[-]*(?:\][\w$À-ɏ.[-]*)*/.exec(s.slice(end, end + 80))[0];
    const rest = s.slice(end + right.length, end + right.length + 500), before = s.slice(Math.max(0, m.index - left.length - 40), m.index - left.length);
    if ((AMOUNT_AFTER.test(rest) || AMOUNT_PART_AFTER.test(rest) || AMOUNT_PAIR_AFTER.test(rest) || (/<(?:[\w-]+:)?$/.test(before) && AMOUNT_TAG_AFTER.test(rest))) && amountName(left + m[0] + right)) return true;
  }
  return false;
}
// Decoded a piece at a time (unescaped): one % that is none must not leave the rest unread.
const wordsIn = (text) => screenWordsOf(spelled(unescaped(text))).map(w => w.replace(/(?<=[a-z])\d+$/, ''));
function saidMoney(text, words) {
  const ws = wordsIn(text);
  const line = ` ${ws.join(' ')} `.replace(SORTED, ' ');
  const left = line.split(' ').filter(Boolean);
  return left.some(w => PAY_WORDS.has(w) || words.has(w) || MONEY_RUN.test(w)) || PAY_PHRASES.some(p => line.includes(` ${p} `)) || MONEY_CARD.test(line)
    || (/ (amount|price|total|monto|importe|precio) /.test(line) && / (currency|moneda|usd|eur) /.test(line));
}
export function addressPays(url) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  const { says, other } = leaving(wordsIn(u.pathname), { address: true });
  if (says || MONEY_HOST.test(u.hostname)) return true;
  // What is of something else there (/files/transfer) is not read as money by the other lists either.
  const path = other.size ? spelled(unescaped(u.pathname)).replace(new RegExp(`(?<![a-z0-9])(${[...other].join('|')})(?![a-z0-9])`, 'gi'), 'x') : u.pathname;
  // Each piece of the query on its own: a session's id beside "renew" says nothing of what is renewed.
  return MONEY_PATH.test(path) || saidMoney(`${path} ${u.search}`, MONEY_ADDRESS) || carriesAmount(u.search)
    || u.search.split(/[?&;=]+/).some(x => leaving(wordsIn(x), { address: true }).says);
}
export const writePays = (url, body) => addressPays(url) || saidMoney(body, MONEY_WORDS) || carriesAmount(body);

// NEVER, whatever the owner answers (lib/ghost-browser.mjs refusalOf, mirrored here so the guard needs
// nothing of the engine's): any scheme but a web page's, this computer's ghostfleet — a port it
// answers on, at any path, or any port of this machine under /api/ — and every other address of this
// computer or its network (lib/ghost-net.mjs, which both read). Kept in step by a suite row.
const WEB_SCHEMES = new Set(['http:', 'https:', 'data:', 'blob:']);
export function browserLoopback(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (/^(127|0)\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (h === '[::1]' || h === '[::]') return true;
  const m = /^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/.exec(h);
  return !!m && [0x7f, 0].includes(parseInt(m[1].padStart(4, '0').slice(0, 2), 16));
}
const browserApiPath = (p) => {
  let d = String(p || '');
  try { d = decodeURIComponent(d); } catch {}
  d = d.replace(/\/+/g, '/').toLowerCase();
  return d === '/api' || d.startsWith('/api/');
};
// null, or { why: 'scheme'|'fleet'|'local', where }. `stub`: the suite's ports.
export function browserRefusal(url, ports = [], stub = []) {
  let u;
  try { u = new URL(String(url)); } catch { return { why: 'scheme', where: 'an address it cannot read' }; }
  if (!WEB_SCHEMES.has(u.protocol)) return { why: 'scheme', where: u.protocol };
  if ((u.protocol === 'http:' || u.protocol === 'https:') && browserLoopback(u.hostname)) {
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    if (ports.map(Number).includes(port) || browserApiPath(u.pathname)) return { why: 'fleet', where: `${u.origin}${u.pathname.slice(0, 120)}` };
  }
  if ((u.protocol === 'http:' || u.protocol === 'https:') && hostBlocked(u.hostname) && !stubbed(u.hostname, u.port || (u.protocol === 'https:' ? 443 : 80), stub))
    return { why: 'local', where: u.host };
  return null;
}
const originOf = (u) => { try { const x = new URL(String(u)); return /^https?:$/.test(x.protocol) ? x.origin : ''; } catch { return ''; } };
// An address as an act keeps it: no query and no fragment, which is where a token rides.
const bare = (u) => { try { const x = new URL(String(u)); return /^https?:$/.test(x.protocol) ? `${x.origin}${x.pathname}`.slice(0, 300) : `${x.protocol}`; } catch { return ''; } };
// A link's own address, or none: a script link (`javascript:`) loads nothing, and is judged by its name.
const hrefOf = (t) => (typeof t.href === 'string' && t.href && !/^javascript:/i.test(t.href.trim()) ? t.href : '');

// The one act a browser request is: what the guard judges, the hold card shows and the audit row says.
//   `press`: whether it can do anything on a site; `to`, the site it goes to when that is another one;
// `form`, the request a submit makes, as the owner's method, host and path rules read it; `via`, what
// made it a press (a click, Enter in a field, Enter or Space on a control); `button`, for Enter in a
// field, the name of the button that Enter presses (its form's default one), which is judged by its
// words as a click on it would be; `sent`, a write the page sent after the press (lib/ghost-browser.mjs
// THE PRESS'S WRITES): the press is judged again with it, and it is a submit, whatever made it.
export function browserAct(req = {}) {
  const r = req && typeof req === 'object' ? req : {};
  const t = r.target && typeof r.target === 'object' ? r.target : {};
  const known = ['open', 'click', 'type', 'key', 'password', 'code', ...BROWSER_READS];
  const action = known.includes(r.action) ? r.action : 'unknown';
  const origin = cap(typeof r.origin === 'string' ? r.origin : '', 200);
  const base = { kind: 'browser', action, origin, url: bare(r.url), name: cap(screenNorm(t.name), 120), role: cap(t.role, 40),
                 tag: cap(t.tag, 20), type: cap(t.type, 20) };
  if (BROWSER_READS.has(action)) return { ...base, press: false };
  if (action === 'unknown') return { ...base, press: true, blind: true, what: 'an action it does not know' };
  if (action === 'open') {
    const to = originOf(r.url);
    return { ...base, press: true, url: bare(r.url), href: String(r.url || '').slice(0, 2000), to: to || cap(String(r.url || '').replace(/:.*$/s, ':'), 40) };
  }
  if (action === 'password' || action === 'code') {
    return { ...base, press: false, signin: cap(r.signin, 40), password: t.password === true, otp: t.otp === true };
  }
  if (action === 'type') {
    const length = typeof r.text === 'string' ? r.text.length : Math.max(0, Math.min(100000, Math.trunc(Number(r.length)) || 0));
    // A choice set in a select (lib/ghost-browser.mjs choose) is a press on it, as a letter pressed in it is: by
    // its name, and by what the page sends when it hears of it. What was chosen is part of what a yes is for.
    if (t.tag === 'select') {
      const sent = sentOf(r.sent);
      return { ...base, press: true, via: 'choose', length, choice: cap(typeof r.text === 'string' ? r.text : '', 120), ...(sent ? { sent } : {}) };
    }
    // `private`: a card or an identity number (lib/ghost-forms.mjs), of which the tool says only how long it is.
    return { ...base, press: false, length, password: t.password === true, otp: t.otp === true, secret: t.secret === true,
             ...(t.private === true ? { private: true } : {}), field: isField(t) };
  }
  // A click, or a key that is one.
  let via = 'click', key = '';
  if (action === 'key') {
    key = keyNorm(r.key);
    const field = isField(t) && !!(t.tag || t.role);
    if (field) {
      if (key === 'enter') {
        // Enter in a text box of a form sends the form; Enter anywhere else in a field (a text area, an
        // editor, a box no form holds) does what the page's own script says, which nothing here reads.
        if (t.tag === 'input' && t.form && typeof t.form === 'object') via = 'field';
        else return { ...base, key, press: true, blind: true };
      } else if (EDIT_KEYS.has(key)) return { ...base, key, press: false, field: true };
      else return { ...base, key, press: true, blind: true };
    } else if (!t.tag && !t.role) {
      // Nothing has the focus: a key goes to the page, whose script decides what it does.
      return MOVE_KEYS.has(key) ? { ...base, key, press: false } : { ...base, key, press: true, blind: true };
    } else if (MOVE_KEYS.has(key)) return { ...base, key, press: false };
    else if (key === 'enter' || key === 'space') via = key;
    // Any other key on a control (Delete on a row, a letter that is a shortcut) presses it, by its name.
    else via = 'shortcut';
  }
  const out = { ...base, press: true, via, ...(key ? { key } : {}) };
  if (via === 'field' && typeof t.button === 'string' && screenNorm(t.button)) out.button = cap(screenNorm(t.button), 120);
  const sent = sentOf(r.sent);
  if (sent) out.sent = sent;
  const f = t.form && typeof t.form === 'object' ? t.form : null;
  // A submit: the button that sends its form (clicked, or Enter or Space on it), or Enter in one of
  // its fields. Enter on a button that is not a submit presses that button, and sends nothing.
  const sends = f && (via === 'field' || (t.submits === true && via !== 'shortcut'));
  if (sends) {
    const method = f.method === 'post' ? 'POST' : f.method === 'dialog' ? 'DIALOG' : 'GET';
    let u = null;
    try { u = new URL(String(f.action)); } catch {}
    if (method !== 'DIALOG' && u) {
      out.form = { method, action: String(f.action).slice(0, 2000), host: canonHost(u.host) || '', path: (u.pathname || '/').slice(0, 200) };
      const to = originOf(u.href);
      if (to && to !== origin) out.to = to;
    }
    return out;
  }
  const href = via === 'click' || via === 'enter' ? hrefOf(t) : '';   // Space does not follow a link
  if (href) {
    out.href = href.slice(0, 2000);
    const to = originOf(href);
    if (to !== origin) out.to = to || cap(href.replace(/:.*$/s, ':'), 40);
  }
  return out;
}
// A write the page sent after a press, as the act keeps it: its method, and its address with no query.
// A read (READ_METHODS) is none.
function sentOf(x) {
  if (!x || typeof x !== 'object') return null;
  const method = cap(String(x.method || '').toUpperCase().replace(/[^A-Z]/g, ''), 12);
  if (!method || READ_METHODS.has(method)) return null;
  let u = null;
  try { u = new URL(String(x.url)); } catch {}
  const web = u && /^https?:$/.test(u.protocol);
  return { method, url: web ? bare(u.href) : cap(String(x.url || '').replace(/:.*$/s, ':'), 40), host: web ? canonHost(u.host) || '' : '',
           path: web ? (u.pathname || '/').slice(0, 200) : '' };
}
// The fingerprint Allow once is for: the press itself, never where on the page or the time. Not the
// write it sent either, so a Once given when that write was held lets the same press go again.
//   `whole`: as on the screen (screenFingerprint).
export function browserFingerprint(act, whole = '') {
  const body = stable({ a: act.action, o: act.origin, n: act.name, r: act.role, g: act.tag, t: act.type, k: act.key || '', v: act.via || '',
                        to: act.to || '', h: act.href ? bare(act.href) : '', f: act.form ? `${act.form.method} ${bare(act.form.action)}` : '',
                        s: act.signin || '', ...(act.choice ? { c: act.choice } : {}), ...(whole ? { l: whole } : {}) });
  return crypto.createHash('sha256').update(`browser\0${body}`).digest('hex').slice(0, 16);
}
const browserLabel = (a) => (a.name ? `"${a.name}"` : `a ${a.role || a.tag || 'control'} with no name`).slice(0, LIMITS.label);
// ctx: { ports: the fleet's (every one fleet-serve answers on), signins: { <id>: origin } (this
// ghost's sign-ins), filled: [{ signin, origin, what, at, spent? }] (a password or a code the server
// gave its browser just now, `at` in seconds), now: seconds }.
// allow, hold or deny, with the act either way: the server audits every request.
//   A control whose words say that money leaves (moneyLeaves) pays, while Spends money is on or `skip` is. Addresses and
// bodies are read for money under `skip` alone.
//   `skip` is SKIP PERMISSIONS: what a switch would have held goes through, and comes back as `ran` for the row
// that says so. What is refused, the owner's own rules and WHAT PAYS are as without it, and paying is held then
// whatever the Spends money switch says: by the control's words, those that say money leaves and an amount too (moneyLeaves), or by
// where its form or the write it sent goes and what that write carries. Only a form or a write that is no read: opening an address pays for nothing. The engine
// reads the body and says only whether it names money (`sent.money`); one that says nothing of it, a tool from before
// this or a body the browser did not give ('unread'), is asked about. One it gave and nobody can read, compressed or
// binary (`sent.unread`), goes through when nothing else says money. Either way the reasons say it (`body`).
//   A sign-in's first submit that goes this way is nobody's word on which page logs in: `spent` names the sign-in,
// whose fill is used up by it, and no login page is learned.
// How long a sign-in's password step lets its submits through, and its code's: the server keeps the
// same (lib/ghosts.mjs FILLED_S), and the browser's engine (lib/ghost-browser.mjs FILLED_MS).
export const SIGNIN_S = 300;
export function browserDecide(req, guard, ctx = {}, { skip = false } = {}) {
  const g = guardOf(guard);
  const r = req && typeof req === 'object' ? req : {};
  const act = browserAct(r);
  // WHAT THE CONTROL'S OWN WORDS SAY OF MONEY LEAVING: with Skip permissions on, and with it off while Spends money is on. In
  // the whole name, where the act keeps 120 characters of it, and under Skip permissions today's words of paying too.
  const t = r.target && typeof r.target === 'object' ? r.target : {};
  const whole = wholeOf(t).name, button = act.button ? wholeOf({ name: t.button, whole: t.buttonWhole }).name : '';
  const beyond = (all, kept) => { const n = screenNorm(all); return n.length > kept.length && browserKinds(n).has('pay'); };
  const named = (skip || g.switches.money) && act.press && act.action !== 'open' && !act.blind
    && (moneyLeaves(whole, { opens: opensPage(act, r.url), before: !skip }) || moneyLeaves(button, { before: !skip }) || (skip && (beyond(whole, act.name) || beyond(button, act.button || ''))));
  const long = named && (screenNorm(whole).length > act.name.length || screenNorm(button).length > (act.button || '').length);
  const fp = browserFingerprint(act, long ? `${whole}\n${button}` : '');
  // A key nobody can read (Enter in an editor) is held for that alone, and says nothing of what the page then sent.
  // Let through by the switch, that write is all there is to judge: for money, and for the owner's own rules.
  if (skip && act.press && act.blind) { const sent = sentOf(r.sent); if (sent) act.sent = sent; }
  const ports = (Array.isArray(ctx.ports) ? ctx.ports : []).map(Number).filter(n => Number.isInteger(n) && n > 0);
  const deny = (why, text) => ({ verdict: 'deny', why, text, act, fp });
  // Where it would go, first: a refusal holds whatever any switch or allow says.
  for (const u of [act.action === 'open' ? act.href : '', act.href, act.form && act.form.action].filter(Boolean)) {
    const no = browserRefusal(u, ports, stubPorts());
    if (no) return deny(no.why, no.why === 'fleet' ? 'this computer\'s ghostfleet, which a ghost\'s browser never reaches'
      : no.why === 'local' ? `this computer or its network (${no.where}), which a ghost's browser never reaches` : `a ${no.where} address, and a ghost's browser loads only web pages`);
  }
  if (act.action === 'open' && !/^https?:\/\//i.test(act.href || '')) return deny('scheme', 'an address that is not a web page (http or https)');
  // A SIGN-IN's secret goes only into its own site, and a password only into a password field.
  if (act.action === 'password' || act.action === 'code') {
    const mine = ctx.signins && typeof ctx.signins === 'object' && Object.hasOwn(ctx.signins, act.signin) ? ctx.signins[act.signin] : null;
    if (!mine) return deny('signin', 'that is not one of its sign-ins');
    if (!act.origin || act.origin !== mine) return deny('origin', `the field is on ${act.origin || 'a page with no site'}, not on ${mine}, the sign-in's own site`);
    if (act.action === 'password' && !act.password) return deny('field', 'that is not a password field');
    // A code only into a field that reads as one (the engine's otp: one-time-code autocomplete, or a
    // name, id or label that is a word for a code). A real code field with none of those is refused,
    // and the owner types it through Show: a code set into any other field of the sign-in's site
    // would ride the code grant below through that field's form.
    if (act.action === 'code' && !act.otp) return deny('field', 'that is not a field for a code');
    return { verdict: 'allow', act, fp };
  }
  if (!act.press) return { verdict: 'allow', act, fp };
  const unsaid = !!act.sent && typeof r.sent.money !== 'boolean';
  const unread = skip && !!act.sent && (r.sent.money === 'unread' || r.sent.unread === true);
  const formPays = skip && act.form?.method === 'POST' && addressPays(act.form.action);
  const spends = skip && (named || formPays || (!!act.sent && (unsaid || r.sent.money || addressPays(act.sent.url))));
  // THE SIGN-IN SUBMIT: the form whose password field the server filled just now, for a sign-in of
  // this same site, sent to that same site. Not held, and audited as a sign-in.
  //   THE PASSWORD SUBMIT is let through within these bounds, and only these:
  // (a) The press is in the FORM that holds the field the password tool filled: the key the browser's
  // engine names that form by, which the server recorded from the browser's own answer to the fill
  // (lib/ghosts.mjs noteFilled), and which the press carries (`signinForm.key`). Another form on the
  // same site has another key, and a caller that only says it is the ghost's browser has none.
  // (b) On the sign-in's origin, its form sent to that origin.
  // (c) Within 5 minutes of that fill.
  // (d) Once: its first submit spends it (lib/ghosts.mjs spendPassword), and a second is judged as
  // any press.
  // And a form that is NOT A SIGN-IN never is, whatever was filled into it, read from the page both as
  // the password went in and as the press goes: one with ANY field the ghost typed into (a new email
  // typed beside the current password is a settings page; a username goes in by the password tool's
  // username_ref, which is no typing), one with a field that asks for a new password
  // (autocomplete="new-password"), one with two or more password fields. A settings page's change of
  // password is all three.
  //   THE CODE SUBMIT (field: 'code') is let through within these bounds, and only these:
  // (1) The code in the submitted form was filled by the sign-in's OWN code tool (TOTP, email or SMS)
  // for THIS sign-in, and not typed by the ghost. The `filled` record names the sign-in and the field,
  // and `type` into that field afterwards voids it (the browser's engine keeps that record).
  // (2) The submit is the form that holds that filled field, on the sign-in's origin: a click on that
  // form's submit, or Enter in that field.
  // (3) It falls within 5 minutes of THAT SIGN-IN'S PASSWORD STEP, not of the code fill. A code
  // submit with no password grant for that sign-in in the last 5 minutes is held. The password's own
  // submit spends its grant, which is how the code page is reached; spent is not gone, for this.
  // (4) It is audited as 'signin', like the password step.
  // ANYTHING ELSE on that page is held as before, INCLUDING A SECOND SUBMIT AFTER THE CODE: the code
  // grant is spent by its first submit (the server marks both records spent, lib/ghosts.mjs spendCode).
  //   And neither grant covers a press that reads as sending, paying, deleting or issuing: a form that
  // asks for the password again before "Delete repository" has a filled password field, and its press
  // is judged as any press (browserKinds, below).
  //   NOR, UNDER SKIP PERMISSIONS, does the code's grant cover a form that goes to an address that says money: a bank that
  // asks for no code at the login asks for one on /transfer/confirm, under "Continue". The password's is not read so: the
  // owner named its page, and /checkout/login is one.
  //   THE LOGIN PAGE (ruling 2 (ii)): a password's grant covers only a submit to the page the sign-in
  // logs in at, which the owner names once (lib/ghost-signins.mjs learnLogin): its form's action path,
  // or, for a press that submits nothing (a script's sign-in), the path of the write it sent. A sign-in
  // with none learned asks the owner at its first such submit, Once or No and never Always (ONCE_ONLY
  // 'login'). Another page of the site that carries the password is judged as any press. The code's
  // grant is not changed by it.
  //   A press that claims the password in a form the ghost typed into (ruling 2 (i)) is held as any
  // press, and says why (`typed`): a username goes in with the password tool's username_ref.
  let typed = false;
  if (r.filled === true && typeof r.signin === 'string') {
    const code = r.field === 'code';
    const to = act.form && act.form.method !== 'DIALOG' ? { origin: originOf(act.form.action), path: act.form.path }
      : !code && act.sent && act.sent.host ? { origin: originOf(act.sent.url), path: act.sent.path } : null;
    const mine = ctx.signins && Object.hasOwn(ctx.signins, r.signin) ? ctx.signins[r.signin] : null;
    const now = Number.isFinite(ctx.now) ? ctx.now : Date.now() / 1000;
    const pressed = r.signinForm && typeof r.signinForm === 'object' ? r.signinForm : null;
    const signinLike = (f) => !!f && Number.isInteger(f.passwords) && f.passwords <= 1 && f.newPassword === false && f.typedPassword === false && f.typedAny === false;
    const last = (what) => (Array.isArray(ctx.filled) ? ctx.filled : [])
      .filter(x => x && x.signin === r.signin && x.origin === act.origin && (x.what || 'password') === what && Number.isFinite(x.at) && now - x.at < SIGNIN_S).at(-1) || null;
    const ours = (x) => !!x && !x.spent && signinLike(x.form) && typeof x.form.key === 'string' && x.form.key.length >= 32 && x.form.key === pressed?.key;
    const pw = last('password');
    const granted = !!to && signinLike(pressed) && (code ? ours(last('code')) && !!pw && !pw.coded : ours(pw));
    typed = !code && !!pressed && pressed.typedAny === true;
    const sameSite = mine && act.origin === mine && to && to.origin === mine;
    if (granted && sameSite && !named && !(code && formPays) && !browserKinds(act.name).size && !g.rules.some(x => x.state === 'on' && matches(x.rule, act))) {
      const login = ctx.logins && Object.hasOwn(ctx.logins, r.signin) && typeof ctx.logins[r.signin] === 'string' ? ctx.logins[r.signin] : '';
      if (code || login === to.path) return { verdict: 'allow', act: { ...act, signin: cap(r.signin, 40) }, fp, by: 'signin', ...(code ? { code: true } : {}) };
      // None learned: the owner says whether this is the login page, when a submit is asked at all.
      if (!login && g.switches.data) {
        const page = (() => { try { return new URL(act.url).pathname.slice(0, 200); } catch { return ''; } })();
        const first = { ...act, signin: cap(r.signin, 40), login: to.path, page, reasons: ['login', ...(unread ? ['body'] : [])] };
        if (skip && !spends) return { verdict: 'allow', act, fp, ran: [first], spent: first.signin };
        return { verdict: 'hold', acts: [first], act, fp };
      }
    }
  }
  const kinds = new Set();
  if (act.blind) kinds.add('unknown');
  else {
    if (act.form && act.form.method === 'POST') kinds.add('submit');
    if (act.to) kinds.add('open');
    // A write the page sent after the press: a submit, whatever made it (a script's fetch, a beacon).
    if (act.sent) kinds.add('submit');
    if (act.action !== 'open') {
      if (!act.name) kinds.add('unknown');
      else for (const k of browserKinds(act.name)) kinds.add(k);
      // Enter in a field presses its form's default button: that button's words, as a click on it.
      if (act.button) for (const k of browserKinds(act.button)) kinds.add(k);
      if (act.via === 'shortcut' && ['delete', 'shift+delete', 'backspace'].includes(act.key)) kinds.add('delete');
    }
  }
  const anyOn = SWITCHES.some(k => g.switches[k]);
  if (spends || named) {
    // With that switch off, a form sent by one of these words is asked about for the money, and not for the data it sends.
    if (!skip && !kinds.has('pay')) kinds.delete('submit');
    kinds.add('pay');
  }
  const reasons = [...kinds].filter(k => (k === 'unknown' ? anyOn : (skip && k === 'pay') || g.switches[BROWSER_SWITCH[k]]));
  if (spends && unsaid && !unread && !reasons.includes('unknown')) reasons.push('unknown');
  if (unread) reasons.push('body');
  const ruled = g.rules.filter(x => x.state === 'on' && matches(x.rule, act)).map(x => `rule:${x.id}`);
  reasons.push(...ruled);
  if (!reasons.length) return { verdict: 'allow', act, fp };
  // One that pays is asked every time (onceOnly): no allow covers it, nor one for each kind it is.
  const pays = reasons.includes('pay');
  if (!pays && !unread && g.allows.some(x => x.kind === 'call' && x.fp === fp)) return { verdict: 'allow', act, fp, by: 'always' };
  // Always, per site and per action: each kind this press is must have its own.
  const covered = (k) => g.allows.some(x => x.kind === 'browser' && x.action === k && x.origin === (k === 'open' ? act.to : act.origin));
  const kindsHeld = reasons.filter(k => !k.startsWith('rule:'));
  if (!pays && kindsHeld.length && !kindsHeld.includes('unknown') && kindsHeld.every(covered)) return { verdict: 'allow', act, fp, by: 'always' };
  if (skip && !pays && !ruled.length) return { verdict: 'allow', act, fp, ran: [{ ...act, reasons: [...new Set(reasons)] }] };
  return { verdict: 'hold', acts: [{ ...act, reasons: [...new Set([...reasons, ...(typed ? ['typed'] : [])])] }], act, fp };
}
