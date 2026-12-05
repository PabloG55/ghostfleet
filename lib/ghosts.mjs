// lib/ghosts.mjs — GHOSTS: named fleet sessions, each in a folder of its own, for somebody who
// has never used a terminal (web/ui/ghosts.jsx). One ghost is one agent; the word "agent" is
// already taken here (bin/fleet-agent says which coding CLI a session runs). The daemon's half;
// lib/ghosts-model.mjs says what a valid one is.
//
// A GHOST IS NOTHING NEW TO THE FLEET, and that is the design. It is:
//   - a folder, <ghosts home>/<slug>/, holding CLAUDE.md (its name and role, in a block this file
//     owns), HEARTBEAT.md (what a heartbeat checks) and .ghost.json (name, colour, role, principal,
//     created, the ids of its automations);
//   - a session of that name on ONE fleet, the ghosts project, registered in the projects file
//     like any other — so it is on the board and the map, it has a status, a card, a need-you,
//     an inbox row, it hibernates when idle and a message wakes it;
//   - its schedules, ordinary automations (lib/automations.mjs) that send it a prompt.
// The session is started by fleet-companion --as (bin/fleet-companion): the one command that
// already starts a session in a folder that is not a worktree, under the fleet's own profile.
//
// ONE PATH FOR EVERY CALLER. `route` below is every /api/ghosts* answer, and it is the only thing
// that changes a ghost: the screen calls it through fleet-serve, `fleet-ghost` (and so the
// fleet_ghost MCP tool, which runs it) calls the same routes over the daemon's localhost listener.
// The daemon is the one place this can live, because the automations a heartbeat or a routine
// becomes are held in ITS memory (lib/automations.mjs reads its file once): a command writing that
// file itself would be overwritten by the daemon's next save.
//
// THE PRINCIPAL never sleeps: <fleet dir>/<sock>.<slug>.stays-up, which fleet-hibernate's veto
// reads (session_exempt_file). Every other ghost sleeps by the fleet's usual thresholds.
//
// Where: CLAUDE_FLEET_GHOSTS_HOME (default ~/ghosts) is the folder, registered as the
// project CLAUDE_FLEET_GHOSTS_PROJECT (default `ghosts`), on the profile
// CLAUDE_FLEET_GHOSTS_PROFILE — else `personal` when that profile exists, else the default one.
// CLAUDE_FLEET_GHOSTS_MAX (default 12) is how many there may be.
//
// Node builtins only, like the rest of lib/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projects, cfgFor } from './projects.mjs';
import * as M from './ghosts-model.mjs';
import * as secrets from './secrets.mjs';
import * as G from './ghost-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin');
const META = '.ghost.json';
// What says the home folder is this feature's: written when the feature makes the folder (or
// finds it empty), and required before anything in it is read or written. A ~/ghosts somebody
// already keeps their own files in is never adopted — the refusal names the variable that moves it.
const HOME_MARK = '.ghostfleet-ghosts';
const REMOVED = '.removed';

export const ghostsHome = () => path.resolve(process.env.CLAUDE_FLEET_GHOSTS_HOME || path.join(os.homedir(), 'ghosts'));
export const projectName = () => process.env.CLAUDE_FLEET_GHOSTS_PROJECT || 'ghosts';
export function maxGhosts() {
  const n = Number(process.env.CLAUDE_FLEET_GHOSTS_MAX);
  return Number.isInteger(n) && n > 0 ? n : M.MAX_GHOSTS;
}
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const fail = (status, text) => Object.assign(new Error(text), { status });
const nowS = () => Math.floor(Date.now() / 1000);
function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

export function wantProfile() {
  if (process.env.CLAUDE_FLEET_GHOSTS_PROFILE) return process.env.CLAUDE_FLEET_GHOSTS_PROFILE;
  return fs.existsSync(cfgFor('personal')) ? 'personal' : 'work';
}

// The ghosts project as the projects file has it, or null when it is not registered yet. A project
// of that name somewhere else is not ours, and is never taken over.
export function ghostsProject(list = projects()) {
  const rows = list.filter(p => p.name === projectName());
  if (!rows.length) return null;
  const home = real(ghostsHome());
  const t = rows.find(p => real(p.path) === home);
  if (!t) throw fail(409, `a project called '${projectName()}' is already registered at ${rows[0].path}, not at ${home} — set CLAUDE_FLEET_GHOSTS_HOME to it, or CLAUDE_FLEET_GHOSTS_PROJECT to another name`);
  return { ...t, fleetDir: path.join(t.cfg, 'fleet') };
}

const run = (file, args, env) => new Promise((resolve) => {
  execFile(file, args, { encoding: 'utf8', env, timeout: 60000, maxBuffer: 4 * 1024 * 1024 },
    (e, out, err) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, text: `${out || ''}${err || ''}`.trim() }));
});

// The environment a fleet command gets for this project, said out loud (mcp/fleet-dispatch.mjs
// invocation, for the reason given there: a daemon's own values are plausible and wrong). PATH
// leads with this checkout's bin, because a fleet with no server yet takes this one's env as its
// global one, and its first session runs `agent-here` from it.
function fleetEnv(t) {
  const env = { ...process.env, TMUX: '', PATH: `${BIN}${path.delimiter}${process.env.PATH || ''}` };
  delete env.TMUX_PANE; delete env.CLAUDE_FLEET_SLOT;
  if (t) Object.assign(env, { CLAUDE_FLEET_SOCK: t.sock, CLAUDE_CONFIG_DIR: t.cfg, CLAUDE_FLEET_DIR: path.join(t.cfg, 'fleet'),
                              CLAUDE_FLEET_PROFILE: t.profile, CLAUDE_FLEET_SCOPE: t.name, CLAUDE_FLEET_ROOT: t.path });
  return env;
}

// Registered through fleet-project add, the command every project is registered by — WITHOUT
// --start: a ghosts fleet has no lead of its own to start; its sessions are the ghosts.
export async function ensureProject() {
  homeIsOurs(true);
  const have = ghostsProject();
  if (have) return have;
  const home = ghostsHome();
  const r = await run(path.join(BIN, 'fleet-project'), ['add', home, '--name', projectName(), '--profile', wantProfile()], fleetEnv(null));
  const t = ghostsProject();
  if (!t) throw fail(500, `could not register ${home} as the project '${projectName()}': ${r.text || `exit ${r.code}`}`);
  return t;
}
function homeIsOurs(create = false) {
  const home = ghostsHome();
  if (fs.existsSync(path.join(home, HOME_MARK))) return true;
  let names = null;
  try { names = fs.readdirSync(home); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!create) return false;
  if (names && names.filter(n => n !== '.DS_Store').length)
    throw fail(409, `${home.replace(os.homedir(), '~')} already holds files Ghosts did not put there, so it is not used — set CLAUDE_FLEET_GHOSTS_HOME to another folder`);
  fs.mkdirSync(home, { recursive: true });
  writeAtomic(path.join(home, HOME_MARK), 'This folder holds ghosts (ghostfleet). Each one is a folder with a .ghost.json.\n');
  return true;
}
function needProject() {
  const t = ghostsProject();
  if (!t) throw fail(409, 'there are no ghosts yet: make one first');
  return t;
}

const dirOf = (slug) => path.join(ghostsHome(), slug);
const readMeta = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, META), 'utf8')); } catch { return null; } };
const writeMeta = (dir, meta) => writeAtomic(path.join(dir, META), `${JSON.stringify(meta, null, 2)}\n`);
const ids = (v) => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);
// WHERE A GHOST'S INTRODUCTION STANDS (setup below): the question it is waiting on, and what was
// answered to the ones before, so its chat can be drawn again as it was, on any device, after a
// reload, and after it is finished. Kept in .ghost.json beside the ghost and nowhere in a browser.
//   name: the name typed, or null when it was kept; color: the one tapped; role: what was typed,
// '' when the question was skipped, null while it is not answered; at: when each step was reached.
// A ghost made any other way (the CLI, the tool, an older screen) has none, and is simply set up.
function setupOf(v) {
  if (!v || typeof v !== 'object' || !M.SETUP_STEPS.includes(v.step)) return null;
  return { step: v.step, from: typeof v.from === 'string' ? v.from : '', name: typeof v.name === 'string' ? v.name : null,
           color: M.GHOST_COLORS.includes(v.color) ? v.color : null, role: typeof v.role === 'string' ? v.role : null,
           at: Array.isArray(v.at) ? v.at.map(Number).filter(Number.isFinite).slice(0, M.SETUP_STEPS.length) : [] };
}

// Every ghost on disk, oldest first. A folder is a ghost when it holds .ghost.json whose slug is
// the folder's own name; anything else in the home is somebody's file and is left alone.
export function list() {
  if (!homeIsOurs()) return [];
  let names = [];
  try { names = fs.readdirSync(ghostsHome(), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!M.SLUG_OK.test(n)) continue;
    const m = readMeta(dirOf(n));
    if (!m || m.slug !== n || typeof m.name !== 'string') continue;
    out.push({ name: m.name, slug: m.slug, color: M.GHOST_COLORS.includes(m.color) ? m.color : 'teal',
               about: String(m.about || '').slice(0, M.LIMITS.about), role: String(m.role || ''),
               madeBy: typeof m.madeBy === 'string' && M.SLUG_OK.test(m.madeBy) ? m.madeBy : null,
               principal: m.principal === true, created: Number(m.created) || 0, heartbeat: Number(m.heartbeat) || 0,
               heartbeatId: typeof m.heartbeatId === 'string' ? m.heartbeatId : null, routines: ids(m.routines), seq: Number(m.seq) || 0,
               setup: setupOf(m.setup), asks: (Array.isArray(m.asks) ? m.asks : []).map(M.askOf).filter(Boolean),
               guard: G.guardOf(m.guard), holds: (Array.isArray(m.holds) ? m.holds : []).map(holdOf).filter(Boolean),
               learned: (Array.isArray(m.skills) ? m.skills : []).map(learnedOf).filter(Boolean) });
  }
  return out.sort((a, b) => a.created - b.created || a.slug.localeCompare(b.slug));
}
// A call held for the owner (guardCheck): what it would do (lib/ghost-guard.mjs actOf, never the
// command line), its fingerprint for Allow once, and the owner's answer once there is one.
function holdOf(v) {
  if (!v || typeof v !== 'object' || !/^[a-f0-9]{12}$/.test(String(v.id))) return null;
  const acts = Array.isArray(v.acts) ? v.acts.filter(a => a && typeof a === 'object' && typeof a.kind === 'string').slice(0, 6) : [];
  if (!acts.length) return null;
  return { id: v.id, at: Number(v.at) || 0, fp: String(v.fp || ''), tool: String(v.tool || '').slice(0, 120), acts,
           state: ['once', 'always', 'no'].includes(v.state) ? v.state : null, answeredAt: Number(v.answeredAt) || 0, ran: Number(v.ran) || 0 };
}
// A skill as the chat remembers it: when it was first seen, and when it went, if it did.
function learnedOf(v) {
  if (!v || typeof v !== 'object' || !SKILL_DIR_OK.test(String(v.dir))) return null;
  return { dir: v.dir, title: String(v.title || v.dir).slice(0, 80), at: Number(v.at) || 0, ...(Number(v.gone) ? { gone: Number(v.gone) } : {}) };
}
function one(slug) {
  const a = typeof slug === 'string' ? list().find(x => x.slug === slug) : null;
  if (!a) throw fail(404, `there is no ghost '${slug}'`);
  return a;
}
// Its block in CLAUDE.md, rewritten from what the metadata says now; the rest of the file kept.
function rewriteClaudeMd(a) {
  const f = path.join(dirOf(a.slug), 'CLAUDE.md');
  let have = '';
  try { have = fs.readFileSync(f, 'utf8'); } catch {}
  writeAtomic(f, M.withBlock(have, a));
}
const update = (a, patch) => { const dir = dirOf(a.slug); writeMeta(dir, { ...readMeta(dir), ...patch }); return { ...a, ...patch }; };

export const exemptFile = (t, slug) => path.join(t.fleetDir, `${t.sock}.${slug}.stays-up`);
const markExempt = (t, a) => { fs.mkdirSync(t.fleetDir, { recursive: true }); writeAtomic(exemptFile(t, a.slug), `principal ghost ${a.name} (lib/ghosts.mjs)\n`); };

// ONE PRINCIPAL: this one (or none, with null), and every other ghost told it is not — in its
// metadata, its CLAUDE.md and the fleet's marker, so they cannot disagree for longer than this call.
export function setPrincipal(t, slug) {
  if (slug !== null) one(slug);
  for (const a of list()) {
    const on = a.slug === slug;
    if (a.principal !== on) rewriteClaudeMd(update(a, { principal: on }));
    if (on) markExempt(t, a); else fs.rmSync(exemptFile(t, a.slug), { force: true });
  }
}

// ── TRUSTED ONCE, FOR EVERY GHOST ────────────────────────────────────────────────────────────
// A folder claude has never been asked about does not start into a prompt. It opens on "Is this
// a project you created or one you trust?" with "No, exit" selected, so the first Enter anything
// sends (a message, a heartbeat) ends the session. A worker never meets it: claude asks of a
// worktree's main checkout, which was trusted once by hand (fleet-hibernate, trust_candidates).
// A ghost's folder is in no repository. So the answer is recorded before the first start, as
// codex-here and agy-here record theirs: hasTrustDialogAccepted on the ghosts HOME, in the
// .claude.json of the profile the sessions run under. Measured on 2.1.334 with the real binary:
// a record on the parent is honoured for a folder outside any repository, so one record covers
// every ghost. fleet-hibernate's ancestor walk reads it the same way, and it will not sleep a
// session whose folder has no record. Asserted again on every start, since claude rewrites
// this file whole.
//   UNDER CLAUDE'S OWN LOCK. claude saves this file through proper-lockfile, whose lock is the
// directory <file>.lock. Holding it means a save of claude's cannot land between this read and
// this write and lose one or the other. The new file is written beside the old one with its mode
// (0600) and renamed in, so a reader never sees half of it. A file that is not JSON is left
// alone: the start then meets the dialog, and fleet-companion says so.
const LOCK_STALE_MS = 10000;               // proper-lockfile's default: an older lock is a dead holder's
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function takeLock(dir) {
  for (let waited = 0; waited <= 3000; waited += 50) {
    try { fs.mkdirSync(dir); return true; } catch (e) { if (e.code !== 'EEXIST') return false; }
    try { if (Date.now() - fs.statSync(dir).mtimeMs > LOCK_STALE_MS) { fs.rmdirSync(dir); continue; } } catch {}
    pause(50);
  }
  return false;
}
export function trustHome(cfg) {
  if (!cfg || !fs.existsSync(cfg)) return 'no config dir';
  const file = path.join(cfg, '.claude.json');
  const keys = [...new Set([real(ghostsHome()), ghostsHome()])];
  const lock = `${file}.lock`;
  if (!takeLock(lock)) return 'locked';
  try {
    let j = {}, mode = 0o600;
    try { mode = fs.statSync(file).mode & 0o777; j = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') return 'unreadable'; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return 'unreadable';
    const p = j.projects && typeof j.projects === 'object' && !Array.isArray(j.projects) ? j.projects : {};
    if (keys.every(k => p[k]?.hasTrustDialogAccepted === true)) return 'already';
    for (const k of keys) p[k] = { ...(p[k] || {}), hasTrustDialogAccepted: true };
    j.projects = p;
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    try { fs.writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`, { mode }); fs.chmodSync(tmp, mode); fs.renameSync(tmp, file); }
    catch { fs.rmSync(tmp, { force: true }); return 'unwritable'; }
    return 'recorded';
  } finally { try { fs.rmdirSync(lock); } catch {} }
}

// Start a ghost's session: fleet-companion --as, in its folder, on the ghosts fleet. `resume`
// starts on the folder's own conversation (a machine restart closed the session), otherwise a
// fresh one. The principal's marker is put back first, since a stop sweeps the session's markers.
//   Its block in CLAUDE.md is written again first, so a ghost made before the block last changed
// (how it talks, how it asks) starts on what the screen says now, not on what it said then.
//   Its .claude/skills is made too, before the session, for a ghost made before it was. Claude Code
// watches that folder for skills added mid-session only when it existed at startup: a skill written
// into a folder made later (by the ghost itself, or another) reads "Unknown skill" until a restart.
export async function startSession(t, slug, { resume = false } = {}) {
  const a = one(slug);
  rewriteClaudeMd(a);
  skillsDir(dirOf(a.slug));
  guardSettings(dirOf(a.slug));
  if (a.principal) markExempt(t, a);
  trustHome(t.cfg);
  const r = await run(path.join(BIN, 'fleet-companion'), ['-s', t.sock, '--as', slug, ...(resume ? ['--resume'] : []), dirOf(slug)], fleetEnv(t));
  return { ok: r.code === 0, text: r.text };
}
function skillsDir(dir) { fs.mkdirSync(path.join(dir, '.claude', 'skills'), { recursive: true }); }

// ── ASK ME FIRST: the hook on the ghost's own session ────────────────────────────────────────
// <ghost>/.claude/settings.json carries one PreToolUse hook, hooks/fleet-ghost-guard.mjs, which
// reads every call the ghost makes and asks guardCheck below about any call a switch or a rule is
// on for. Written when a ghost is made, at every start, and once per ghost by the first view this
// daemon draws — so a ghost made before there was a guard, and running now, is guarded from its
// next call: Claude Code reads the hooks in a project's settings on every call (measured on a
// running session: a hook added mid-session fired on the next call, and its deny held in bypass
// mode). The ghost cannot write this file; the guard refuses any write under .claude but skills.
//   The command fails CLOSED: if node or the script cannot run at all, `exit 2` blocks the call.
const HOOK = path.join(ROOT, 'hooks', 'fleet-ghost-guard.mjs');
const serveConfigFile = () => process.env.GHOSTFLEET_SERVE_CONFIG || path.join(os.homedir(), '.config', 'ghostfleet', 'serve.json');
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export const hookCommand = (dir) => `${shq(process.execPath)} ${shq(HOOK)} --dir ${shq(dir)} --serve ${shq(serveConfigFile())}`
  + ` || { echo 'Ghostfleet could not check this call, so it did not run.' >&2; exit 2; }`;
export function guardSettings(dir) {
  const f = path.join(dir, '.claude', 'settings.json');
  let j = {};
  let have = null;
  try { have = fs.readFileSync(f, 'utf8'); j = JSON.parse(have); } catch {}
  if (!j || typeof j !== 'object' || Array.isArray(j)) j = {};
  const hooks = j.hooks && typeof j.hooks === 'object' && !Array.isArray(j.hooks) ? j.hooks : {};
  const others = (Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : []).filter(e => !JSON.stringify(e ?? null).includes('fleet-ghost-guard'));
  const mine = { matcher: '*', hooks: [{ type: 'command', command: hookCommand(dir), timeout: 60 }] };
  const text = `${JSON.stringify({ ...j, hooks: { ...hooks, PreToolUse: [mine, ...others] } }, null, 2)}\n`;
  if (have === text) return false;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  writeAtomic(f, text);
  return true;
}
const guarded = new Set();

// ── SKILLS: what the ghost wrote into its own .claude/skills ─────────────────────────────────
// Read from the folder, never from what the ghost says it made: a skill is a folder with a
// SKILL.md, named and described by that file's frontmatter. A skill is instructions; it cannot
// widen Ask me first (the calls it leads to pass the same hook) and cannot carry a hook or a
// command line of its own (the guard refuses writing one).
const SKILL_DIR_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const skillsRoot = (slug) => path.join(dirOf(slug), '.claude', 'skills');
function frontmatter(text) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  const lines = m ? m[1].split(/\r?\n/) : [];
  return (key) => {
    const i = lines.findIndex(l => new RegExp(`^${key}\\s*:`).test(l));
    if (i < 0) return '';
    let v = lines[i].replace(new RegExp(`^${key}\\s*:\\s*`), '').trim();
    if (/^[>|][-+]?$/.test(v)) v = lines.slice(i + 1).filter((l, k, all) => all.slice(0, k + 1).every(x => /^\s+\S|^\s*$/.test(x))).join(' ');
    return v.replace(/^(["'])(.*)\1$/, '$2').trim();
  };
}
export function skillsOf(slug) {
  const root = skillsRoot(slug);
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && SKILL_DIR_OK.test(d.name)).map(d => d.name); } catch { return []; }
  const out = [];
  for (const n of dirs) {
    let text;
    try { text = fs.readFileSync(path.join(root, n, 'SKILL.md'), 'utf8').slice(0, 16384); } catch { continue; }
    const field = frontmatter(text);
    let born = 0;
    try { const st = fs.statSync(path.join(root, n)); born = Math.floor((st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs) / 1000); } catch {}
    out.push({ dir: n, title: M.skillTitle(field('name') || n), line: M.skillLine(field('description')), born });
  }
  return out.sort((x, y) => x.born - y.born || x.dir.localeCompare(y.dir));
}
// The first time a skill is seen it is written down, with when it was made, so the chat can say
// "Learned a new skill" at that point in the conversation on every device and after a reload; one
// that went is kept, marked gone, since it was learned all the same.
function noteSkills(a, now = nowS()) {
  const have = skillsOf(a.slug);
  const known = new Map(a.learned.map(x => [x.dir, x]));
  let changed = false;
  const next = a.learned.map((x) => {
    const live = have.some(h => h.dir === x.dir);
    if (!live && !x.gone) { changed = true; return { ...x, gone: now }; }
    if (live && x.gone) { changed = true; const { gone, ...rest } = x; return { ...rest, at: now }; }
    return x;
  });
  for (const h of have) {
    if (known.has(h.dir)) continue;
    changed = true;
    next.push({ dir: h.dir, title: h.title, at: Math.min(now, Math.max(a.created || 0, h.born || now)) });
  }
  if (changed) update(a, { skills: next.slice(-M.LIMITS.asks) });
  return changed;
}
async function stopSession(t, slug) {
  const r = await run(path.join(BIN, 'fleet-stop'), ['-s', t.sock, slug], fleetEnv(t));
  return { ok: r.code === 0, text: r.text };
}

// ── schedules: automations, saved through the engine's own save ──────────────────────────────
// `auto` is lib/automations.mjs's engine (save, remove, get, on). A schedule asked for while
// automations are off is REFUSED, never dropped: a ghost saved without the heartbeat somebody set
// is a heartbeat that silently never runs.
function needAutomations(auto) {
  if (!auto || !auto.on()) throw fail(409, 'a heartbeat or a routine is an automation, and automations are switched off — turn them on (fleet-experimental enable automations) or leave the schedule empty');
}
function saved(r, what) {
  if (r?.status === 200 && r.json?.automation?.id) return r.json.automation;
  throw fail(r?.status && r.status >= 400 ? r.status : 500, `${what}: ${r?.json?.text || 'not saved'}`);
}
function heartbeatFor(a, t, auto, minutes, client) {
  const raw = M.heartbeatAutomation({ ...a, heartbeat: minutes }, t.name);
  return saved(auto.save(a.heartbeatId && auto.get(a.heartbeatId) ? { ...raw, id: a.heartbeatId } : raw, client), 'the heartbeat');
}
function routineFor(a, t, auto, routine, n, client) {
  return saved(auto.save(M.routineAutomation(a, routine, t.name, n), client), `routine ${n}`);
}
const describe = (x) => (x ? { id: x.id, name: x.name, trigger: x.trigger, prompt: x.steps?.[0]?.prompt || '', enabled: x.enabled !== false } : null);

// ── what a caller may do ─────────────────────────────────────────────────────────────────────
// `caller` is the fleet session a request came from ({sock, slot}, from fleet-ghost's env), or
// null for the owner at the screen or a terminal of their own. A GUARD AGAINST A RUNAWAY, NOT A
// SANDBOX: anything running as the owner can already stop any session; what this stops is a ghost
// that loops through its own team taking the principal, or itself, out with it.
function mayRemove(t, a, caller) {
  if (!caller) return;
  if (caller.sock === t.sock && caller.slot === a.slug) throw fail(403, `a ghost cannot remove itself — ask the owner to remove ${a.name} from the Ghosts screen`);
  if (a.principal) throw fail(403, `${a.name} is the principal, and only the owner removes it, from the Ghosts screen`);
}

// ── the operations ───────────────────────────────────────────────────────────────────────────
export async function create(raw, { auto = null, client = null, caller = null, start = startSession, setup = false } = {}) {
  const existing = list();
  if (existing.length >= maxGhosts())
    throw fail(409, `there are already ${existing.length} ghosts, the most this machine runs (CLAUDE_FLEET_GHOSTS_MAX=${maxGhosts()}): remove one before making another`);
  const a = M.normalizeGhost(raw, existing, { roleOptional: setup });
  if (a.heartbeat || a.routines.length) needAutomations(auto);
  const t = await ensureProject();
  const dir = dirOf(a.slug);
  if (fs.existsSync(dir)) throw fail(409, `${dir} already exists — pick another name`);
  fs.mkdirSync(dir, { recursive: true });
  const created = nowS();
  // Which ghost made it, when one did (fleet-ghost from its own session): its first request to the
  // helper is the helper's setting up, and the helper's chat says so instead of "asked".
  const madeBy = caller && caller.sock === t.sock && caller.slot ? caller.slot : null;
  let meta = { name: a.name, slug: a.slug, color: a.color, about: a.about, role: a.role, principal: false, created, madeBy,
               heartbeat: 0, heartbeatId: null, routines: [], seq: 0,
               ...(setup ? { setup: { step: 'name', from: a.name, name: null, color: null, role: null, at: [created] } } : {}) };
  writeMeta(dir, meta);
  writeAtomic(path.join(dir, 'HEARTBEAT.md'), M.heartbeatMd(a));
  writeAtomic(path.join(dir, 'CLAUDE.md'), M.claudeMd({ ...a, principal: false }));
  skillsDir(dir);
  guardSettings(dir);
  if (a.principal) setPrincipal(t, a.slug);
  const problems = [];
  let me = one(a.slug);
  if (a.heartbeat) {
    try { me = update(me, { heartbeat: a.heartbeat, heartbeatId: heartbeatFor(me, t, auto, a.heartbeat, client).id }); }
    catch (e) { problems.push(e.message); }
  }
  for (const r of a.routines) {
    try { const n = me.seq + 1; me = update(me, { seq: n, routines: [...me.routines, routineFor(me, t, auto, r, n, client).id] }); }
    catch (e) { problems.push(e.message); }
  }
  const s = start ? await start(t, a.slug) : { ok: true, text: 'not started' };
  return { ghost: one(a.slug), project: t.name, started: s.ok, text: s.text, problems };
}

export async function edit(slug, patch, { auto = null, client = null } = {}) {
  const a = one(slug), t = needProject();
  const next = { ...a, ...M.normalizeEdit(patch, a, list()) };
  update(a, { name: next.name, color: next.color, about: next.about, role: next.role });
  rewriteClaudeMd(next);
  if (next.principal && next.name !== a.name) markExempt(t, next);
  // The automations carry the ghost's name, so a rename renames them too (same id, same schedule).
  if (next.name !== a.name && auto) {
    for (const id of [a.heartbeatId, ...a.routines].filter(Boolean)) {
      const x = auto.get(id);
      if (x) auto.save({ ...x, name: x.name.replace(a.name, next.name) }, client);
    }
  }
  return one(slug);
}

// ── a ghost introduced in its own chat ───────────────────────────────────────────────────────
// No form: opening Ghosts with none makes "Ghost" (body {}), New ghost makes the next one (body
// {new:true}), and each then asks for its name, its colour and, optionally, what it is for, as
// messages of its own in its chat (web/ui/ghosts.jsx GhostIntro). Each answer comes back here as
// {slug, answer:{step, …}} and is applied through edit(), the path `fleet-ghost edit` takes, so a
// name or a colour given in the chat is the same change as one given anywhere else.
//   NOTHING IS STARTED UNTIL THE LAST ANSWER. Opening the page to look, or leaving halfway, costs
// no session and no turn; the session starts once its CLAUDE.md says everything it was told.
//   An answer to a question that is not the one waiting (a second tab, a double tap) is refused
// with 409 and changes nothing; the screen reads the ghost again and draws where it really is.
export async function setup(body = {}, { auto = null, client = null, start = startSession, send = null } = {}) {
  if (typeof body.slug !== 'string') {
    const have = list();
    // Opened with none in two tabs at once: the second finds the first's ghost, not "Ghost 2".
    if (have.length && body.new !== true) return { ghost: have[0], made: false, started: null };
    const r = await create({ name: M.bornName(have), color: M.nextColor(have), role: '', principal: !have.length },
                           { auto, client, start: null, setup: true });
    return { ghost: r.ghost, made: true, started: null };
  }
  const a = one(body.slug), s = a.setup;
  const ans = body.answer && typeof body.answer === 'object' ? body.answer : {};
  if (!s || s.step === 'done') throw fail(409, `${a.name} is already set up`);
  if (ans.step !== s.step) throw fail(409, `${a.name} is waiting for its ${s.step}, not its ${ans.step || 'nothing'}`);
  const at = [...s.at, nowS()];
  let next;
  if (s.step === 'name') {
    if (ans.keep === true) next = { ...s, step: 'color', name: null, at };
    else next = { ...s, step: 'color', name: (await edit(a.slug, { name: ans.name }, { auto, client })).name, at };
  } else if (s.step === 'color') {
    next = { ...s, step: 'role', color: (await edit(a.slug, { color: ans.color }, { auto, client })).color, at };
  } else if (ans.skip === true) {
    next = { ...s, step: 'done', role: '', at };
  } else {
    if (!String(ans.role ?? '').trim()) throw fail(400, 'say what it should help with, or skip the question');
    next = { ...s, step: 'done', role: (await edit(a.slug, { role: ans.role, about: M.aboutOf(ans.role) }, { auto, client })).role, at };
  }
  update(one(a.slug), { setup: next });
  const t = next.step === 'done' && start ? needProject() : null;
  const started = t ? await start(t, a.slug) : null;
  // WHAT IT WAS ASKED TO HELP WITH IS ALSO ITS FIRST MESSAGE. Kept only as its role, a request
  // typed there ("make a helper that reads this endpoint") was answered "Done. Just talk to me"
  // and nothing was done. Sent once its session is up (fleet-companion returns at its prompt),
  // through the composer's own send, so it is the owner's message like any other; the chat draws
  // it once, under the question (GhostChat hideMsg).
  if (started && started.ok && next.role && send) await send(t, a.slug, next.role);
  return { ghost: one(a.slug), made: false, started };
}

// ── a question for the owner, in a box in the ghost's chat ───────────────────────────────────
// The ghost asks (fleet-ghost ask, from its own session: `caller` says which one), the owner
// answers in the box, and the answer reaches the ghost as the owner's next message, through
// `send` — the composer's own fleet_send, so it is queued behind a running turn like any message.
// ONE WAITING QUESTION PER GHOST: the box is the bottom of its chat, and a second one would push
// the first off it. A ghost that asks again before an answer is told to wait.
//   A KEY NEVER ENTERS THE CONVERSATION. Its box posts the value here and it goes straight into
// the secret store of the ghost's own profile (lib/secrets.mjs, the store fleet-secret reads in
// that session), by the request-and-answer the store already has; what the ghost is sent, what
// .ghost.json keeps and what the audit row says is the name it was saved under.
const askId = () => crypto.randomBytes(6).toString('hex');
export async function ask(body = {}, { caller = null } = {}) {
  const t = needProject();
  if (caller && caller.sock !== t.sock) throw fail(403, 'only a ghost asks the owner a question, from its own session');
  const a = one(caller ? caller.slot : body.slug);
  const q = String(body.question ?? '').replace(/\s+/g, ' ').trim();
  if (!q) throw fail(400, 'say the question');
  if (q.length > M.LIMITS.question) throw fail(400, `a question is at most ${M.LIMITS.question} characters: ask one thing`);
  const label = body.key === undefined || body.key === null || body.key === false ? null : String(body.key === true ? '' : body.key).replace(/\s+/g, ' ').trim().slice(0, M.LIMITS.keyLabel);
  if (label !== null && !label) throw fail(400, 'a key needs a friendly name, like --key "Weather key"');
  // CHOICES ARE TAPPED, NOT READ. A question that carried its options as "1) … 2) … 3) …" asked
  // the owner to read a list and type one back; each option is a button instead (web/ui/ghosts.jsx
  // AskCard), and a question that still numbers its own is refused with the way to say it.
  const raw = Array.isArray(body.choices) ? body.choices : body.choices == null ? [] : [body.choices];
  const choices = [...new Set(raw.map(c => String(c ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean))];
  if (choices.some(c => c.length > M.LIMITS.choice)) throw fail(400, `a choice is a few plain words, at most ${M.LIMITS.choice} characters`);
  if (choices.length > M.LIMITS.choices) throw fail(400, `at most ${M.LIMITS.choices} choices: ask about fewer things at once`);
  if (choices.length === 1) throw fail(400, 'one choice is not a choice: give two or more with --choice, or ask without any');
  if (label !== null && choices.length) throw fail(400, 'a key is typed, never picked: ask for it without choices');
  if (/(^|\s)(1[.)]|\(1\))\s.+\s(2[.)]|\(2\))\s/.test(q))
    throw fail(400, 'the question lists its own options: give each one as --choice "…" (a few plain words) and keep the question to one short line');
  const waiting = a.asks.find(x => !x.answered);
  if (waiting) throw fail(409, `the owner has not answered "${waiting.q}" yet: wait for it, it comes as their next message`);
  // Refused when asked, not after the owner has typed it: a ghost told now can say it cannot use
  // a key here, where one told later had the owner's key typed into a box for nothing.
  if (label) try { secrets.usableDir(t.fleetDir); }
  catch (e) { throw fail(409, `this computer keeps no keys for ghosts (${e.message}): never ask for the key in the chat; tell the owner you cannot use one here`); }
  const x = { id: askId(), q, key: label ? { label, name: M.keyName(label) } : null, choices, at: nowS(), answered: null, said: null };
  update(a, { asks: [...a.asks, x].slice(-M.LIMITS.asks) });
  return { ghost: a, ask: x };
}

export async function answerAsk(body = {}, { caller = null, send = null } = {}) {
  if (caller) throw fail(403, 'only the owner answers a ghost\'s question');
  const a = one(body.slug), t = needProject();
  const x = a.asks.find(k => k.id === body.id);
  if (!x) throw fail(404, `${a.name} has no question '${body.id}'`);
  if (x.answered) throw fail(409, 'that question is already answered');
  let answered, said;
  if (body.skip === true) { answered = { kind: 'skip' }; said = 'Skipped.'; }
  else if (x.key) {
    const value = body.value;
    if (typeof value !== 'string' || !value.trim()) throw fail(400, 'type the key, or skip the question');
    let dir;
    try { dir = secrets.usableDir(t.fleetDir); } catch (e) { throw fail(409, `${a.name} cannot keep a key: ${e.message}`); }
    // The store's own way in, start to finish here: a request the box answers at once, never left
    // pending, so the fleet's other asking modal has nothing to show.
    let s;
    try {
      const r = secrets.createRequest(dir, { name: x.key.name, why: x.q, session: a.slug, sock: t.sock, timeout: 120 });
      s = secrets.answerRequest(dir, { id: r.id, value });
    } catch (e) { throw fail(400, `the key was not saved: ${e.message}`); }
    answered = { kind: 'saved', name: s.name }; said = `Saved as ${s.name}.`;
  } else {
    const text = String(body.text ?? '').trim();
    if (!text) throw fail(400, 'write the answer, or skip the question');
    if (text.length > M.LIMITS.answer) throw fail(400, `an answer is at most ${M.LIMITS.answer} characters`);
    answered = { kind: 'text', text }; said = text;
  }
  const sent = send ? await send(t, a.slug, said) : { ok: true };
  if (!sent.ok) throw fail(502, `${a.name} did not get the answer: ${sent.text || 'the message was not delivered'}`);
  const done = { ...x, answered: { ...answered, at: nowS() }, said };
  update(one(a.slug), { asks: one(a.slug).asks.map(k => (k.id === x.id ? done : k)) });
  return { ghost: one(a.slug), ask: done };
}

// ── ASK ME FIRST: the checks, the holds and the owner's answers ──────────────────────────────
// guardCheck is the one place a call is decided. The hook (hooks/fleet-ghost-guard.mjs) reads the
// call too, but only to skip the round trip when nothing is on for it; here it is read again with
// what .ghost.json says now, an Allow once is spent, and a hold is written for the chat to show.
//   Owner-only verbs refuse any caller: a ghost may propose the exact form of a rule it was asked
// to write, and nothing else here. And a ghost cannot reach these routes another way: a request to
// this server's port is one of the things the guard refuses outright.
const ownerOnly = (caller, what) => { if (caller) throw fail(403, `only the owner ${what}, from the Ghosts screen`); };
const guardNow = (a) => G.guardOf(readMeta(dirOf(a.slug))?.guard);
const saveGuard = (a, g) => update(a, { guard: g });
export async function guardCheck(body = {}, { caller = null, ports = [] } = {}) {
  const t = needProject();
  const want = typeof body.dir === 'string' && body.dir ? real(body.dir) : null;
  const a = want ? list().find(x => real(dirOf(x.slug)) === want) : null;
  if (!a) throw fail(404, 'that folder is not a ghost\'s');
  if (caller && (caller.sock !== t.sock || caller.slot !== a.slug)) throw fail(403, 'a ghost asks about its own calls only');
  const tool = String(body.tool_name || '');
  const input = body.tool_input && typeof body.tool_input === 'object' ? body.tool_input : {};
  const ctx = G.contextOf({ dir: dirOf(a.slug), home: ghostsHome(), cwd: typeof body.cwd === 'string' && path.isAbsolute(body.cwd) ? body.cwd : dirOf(a.slug),
                            runtime: ROOT, ports: [...new Set([...ports, 8787].filter(Boolean).map(String))] });
  const g = guardNow(a);
  const d = G.decide(tool, input, g, ctx);
  if (d.verdict === 'allow') return { a, verdict: 'allow', text: 'nothing to ask' };
  if (d.verdict === 'deny') {
    return { a, verdict: 'deny', text: `refused: ${d.protected}`,
             reason: `This would change what keeps you safe (${d.protected}), so it is never allowed. Nothing ran. Do not try it another way; tell the owner in one line what you wanted to do.` };
  }
  const now = nowS();
  const live = g.once.filter(o => now - o.at < G.LIMITS.onceTtl);
  const once = live.find(o => o.fp === d.fp);
  if (once) {
    // Spent here, before the call runs: two copies of the same call made at once get one run.
    saveGuard(a, { ...g, once: live.filter(o => o !== once) });
    update(one(a.slug), { holds: one(a.slug).holds.map(h => (h.id === once.hold ? { ...h, ran: now } : h)) });
    return { a, verdict: 'allow', text: 'allowed once' };
  }
  const open = a.holds.filter(h => !h.state);
  const same = open.find(h => h.fp === d.fp);
  if (same) return { a, verdict: 'hold', hold: same, reason: M.heldReason(same, g.rules), text: `still waiting: ${M.holdPlain(same, g.rules)}` };
  if (open.length >= G.LIMITS.open) return { a, verdict: 'hold', reason: M.busyReason(open.length), text: 'held; too many already waiting' };
  const h = { id: askId(), at: now, fp: d.fp, tool: tool.slice(0, 120), acts: d.acts.map(G.actOf), state: null, answeredAt: 0, ran: 0 };
  update(a, { holds: [...a.holds, h].slice(-G.LIMITS.holds) });
  return { a, verdict: 'hold', hold: h, reason: M.heldReason(h, g.rules), text: `held: ${M.holdPlain(h, g.rules)}` };
}

const allowKey = (x) => [x.kind, x.method, x.host, x.path, x.program, x.tool, x.fp].map(v => v ?? '').join('|');
export async function answerHold(body = {}, { caller = null, send = null } = {}) {
  ownerOnly(caller, 'answers what a ghost asked to do');
  const a = one(body.slug), t = needProject();
  const h = a.holds.find(x => x.id === body.id);
  if (!h) throw fail(404, `${a.name} is not waiting on '${body.id}'`);
  if (h.state) throw fail(409, 'that is already answered');
  const answer = body.answer;
  if (!['once', 'always', 'no'].includes(answer)) throw fail(400, 'the answer is once, always or no');
  const g = guardNow(a), now = nowS();
  let next = g;
  if (answer === 'once') next = { ...g, once: [...g.once.filter(o => now - o.at < G.LIMITS.onceTtl && o.fp !== h.fp), { fp: h.fp, hold: h.id, at: now }] };
  if (answer === 'always') {
    const have = new Set(g.allows.map(allowKey));
    const fresh = h.acts.flatMap(x => G.allowsFor(x, h.fp)).filter(x => !have.has(allowKey(x)) && have.add(allowKey(x)))
      .map(x => ({ id: G.newId(), at: now, ...x }));
    next = { ...g, allows: [...g.allows, ...fresh].slice(-G.LIMITS.allows) };
  }
  // The answer is kept before the ghost is told: a note that does not arrive leaves the box answered
  // and the allow in place, and says so, where the other order would leave the ghost waiting on a
  // box that still asks.
  const done = { ...h, state: answer, answeredAt: now };
  saveGuard(a, next);
  update(one(a.slug), { holds: one(a.slug).holds.map(x => (x.id === h.id ? done : x)) });
  let warning = null;
  if (send) {
    const s = await send(t, a.slug, M.holdNote(h, answer, g.rules));
    if (!s.ok) warning = `${a.name} was not told: ${s.text || 'the message was not delivered'}`;
  }
  return { ghost: one(a.slug), hold: done, warning };
}

export function setSwitches(body = {}, { caller = null } = {}) {
  ownerOnly(caller, 'changes what a ghost asks first');
  const a = one(body.slug), g = guardNow(a);
  const sw = body.switches && typeof body.switches === 'object' ? body.switches : {};
  const switches = { ...g.switches };
  for (const k of G.SWITCHES) if (typeof sw[k] === 'boolean') switches[k] = sw[k];
  saveGuard(a, { ...g, switches });
  return { ghost: one(a.slug), switches };
}

export async function addRule(body = {}, { caller = null, send = null } = {}) {
  ownerOnly(caller, 'writes a rule');
  const a = one(body.slug), t = needProject(), g = guardNow(a);
  const words = String(body.words ?? '').replace(/\s+/g, ' ').trim();
  if (!words) throw fail(400, 'say what it should ask before');
  if (words.length > G.LIMITS.words) throw fail(400, `a rule is at most ${G.LIMITS.words} characters`);
  if (g.rules.length >= G.LIMITS.rules) throw fail(409, `${a.name} already has ${G.LIMITS.rules} rules, the most one ghost has`);
  const r = { id: G.newId(), words, at: nowS(), state: 'asked', rule: null };
  saveGuard(a, { ...g, rules: [...g.rules, r] });
  let warning = null;
  if (send) {
    const s = await send(t, a.slug, M.ruleNote(r.id, words), { after_turn: true });
    if (!s.ok) warning = `${a.name} was not asked to write it: ${s.text || 'the note was not sent'}`;
  }
  return { ghost: one(a.slug), rule: r, warning };
}
// The exact form, proposed by the ghost that was asked (or by the owner, from a terminal). It is
// shown to the owner as it is and enforced only once they confirm it.
export function proposeRule(body = {}, { caller = null } = {}) {
  const t = needProject();
  if (caller && caller.sock !== t.sock) throw fail(403, 'only a ghost proposes its own rules');
  const a = one(caller ? caller.slot : body.slug), g = guardNow(a);
  const r = g.rules.find(x => x.id === body.id);
  if (!r) throw fail(404, `${a.name} has no rule '${body.id}' waiting to be written`);
  if (r.state === 'on') throw fail(409, 'that rule is already confirmed: the owner can remove it and write it again');
  const rule = G.formOf(body.rule);
  if (!rule) throw fail(400, 'a rule is --method (or "*") with --host host:port and --path, or --program name, or --tool name');
  const next = { ...r, state: 'proposed', rule };
  saveGuard(a, { ...g, rules: g.rules.map(x => (x.id === r.id ? next : x)) });
  return { ghost: one(a.slug), rule: next };
}
export function confirmRule(body = {}, { caller = null } = {}) {
  ownerOnly(caller, 'confirms a rule');
  const a = one(body.slug), g = guardNow(a);
  const r = g.rules.find(x => x.id === body.id);
  if (!r) throw fail(404, `${a.name} has no rule '${body.id}'`);
  if (r.state !== 'proposed') throw fail(409, r.state === 'on' ? 'that rule is already on' : `${a.name} has not written that rule yet`);
  const next = { ...r, state: 'on' };
  saveGuard(a, { ...g, rules: g.rules.map(x => (x.id === r.id ? next : x)) });
  return { ghost: one(a.slug), rule: next };
}
export function removeRule(body = {}, { caller = null } = {}) {
  ownerOnly(caller, 'removes a rule');
  const a = one(body.slug), g = guardNow(a);
  if (!g.rules.some(x => x.id === body.id)) throw fail(404, `${a.name} has no rule '${body.id}'`);
  saveGuard(a, { ...g, rules: g.rules.filter(x => x.id !== body.id) });
  return { ghost: one(a.slug) };
}
export function removeAllow(body = {}, { caller = null } = {}) {
  ownerOnly(caller, 'takes back an allow');
  const a = one(body.slug), g = guardNow(a);
  if (!g.allows.some(x => x.id === body.id)) throw fail(404, `${a.name} has no allow '${body.id}'`);
  saveGuard(a, { ...g, allows: g.allows.filter(x => x.id !== body.id) });
  return { ghost: one(a.slug) };
}

// ── a ghost hands the ghost it made what the owner already allowed it ────────────────────────
// Live, a principal that the owner had let read their Today service made a helper to read it
// every night, and the helper's first call put a box in front of the owner for a service they had
// already approved. So the maker may hand the helper a copy of one of its own Always allows, and
// this decides whether it may, from who is asking (`caller`, from fleet-ghost's session) and never
// from anything the ghost says:
//   - only the ghost that made it (`madeBy`), and only in the helper's first half hour, while the
//     maker is setting it up (M.SETUP_WINDOW, the same window the chat's "set up" line uses);
//   - only an Always the OWNER gave the maker, copied exactly: one it was handed itself is not
//     the owner's word about the maker, and anything broader is a thing the owner never said;
//   - a copy, the helper's own, marked `from` the maker: listed in its Edit, where taking it back
//     leaves the maker's alone. The route writes one audit row per hand-over: maker (`by`), the
//     helper, and the rule, never more than the method, host and path.
// What the maker names is one of its allows by id, or the exact form (as `fleet-ghost rule` takes).
const HANDED = new Set(['http', 'program', 'tool']);
const sameAllow = (x, y) => x.kind === y.kind && (x.kind === 'http' ? x.method === y.method && x.host === y.host && x.path === y.path
  : x.kind === 'program' ? x.program === y.program : x.tool === y.tool);
const ownerGave = (g) => g.allows.filter(x => HANDED.has(x.kind) && !x.from);
// What the owner calls it: the maker's skill that uses it, by the name the chat already gives that
// skill ("Learned Today service"); none, and the screen names the host, the program or the app.
function knownAs(slug, x) {
  const loop = x.kind === 'http' && /^127\.0\.0\.1:(\d+)$/.exec(x.host);
  const needles = x.kind === 'http' ? [x.host, ...(loop ? [`localhost:${loop[1]}`] : [])] : [x.kind === 'program' ? x.program : x.tool];
  for (const s of skillsOf(slug)) {
    let text = '';
    try { text = fs.readFileSync(path.join(skillsRoot(slug), s.dir, 'SKILL.md'), 'utf8').slice(0, 16384); } catch { continue; }
    if (needles.some(n => text.includes(n))) return s.title;
  }
  return null;
}
export function handOver(body = {}, { caller = null } = {}) {
  const t = needProject();
  if (!caller || caller.sock !== t.sock) throw fail(403, 'only a ghost hands over what the owner allowed it, from its own session, to a ghost it made');
  const maker = one(caller.slot), made = one(body.slug);
  if (made.slug === maker.slug || made.madeBy !== maker.slug) throw fail(403, `${maker.name} did not make ${made.name}: a ghost hands over only to a ghost it made`);
  if (nowS() - (made.created || 0) >= M.SETUP_WINDOW)
    throw fail(403, `${made.name} was made more than ${M.SETUP_WINDOW / 60} minutes ago: a ghost hands over only while it sets up the one it made. Now the owner answers ${made.name}'s own box`);
  const mine = ownerGave(guardNow(maker));
  let x = null;
  if (typeof body.id === 'string' && body.id) {
    x = mine.find(k => k.id === body.id);
    if (!x) throw fail(403, `'${body.id}' is not something the owner allowed ${maker.name}: \`fleet-ghost allows\` lists what you can hand over`);
  } else {
    const r = body.rule && typeof body.rule === 'object' ? body.rule : {};
    const want = r.program ? { kind: 'program', program: String(r.program).toLowerCase() } : r.tool ? { kind: 'tool', tool: String(r.tool) }
      : { kind: 'http', method: String(r.method || '*').toUpperCase(), host: G.canonHost(String(r.host || '')), path: String(r.path ?? '') };
    x = mine.find(k => sameAllow(k, want));
    if (!x) throw fail(403, `the owner never allowed ${maker.name} exactly that, so it is not yours to hand over: \`fleet-ghost allows\` lists what is, and only those, exactly as they are`);
  }
  const g = guardNow(made);
  const rule = G.ruleWords(x.kind === 'http' ? x : x.kind === 'program' ? { program: x.program } : { tool: x.tool });
  if (g.allows.some(k => sameAllow(k, x))) return { maker, made, rule, already: true };
  const { id: _id, at: _at, ...form } = x;
  const label = knownAs(maker.slug, x);
  const copy = { id: G.newId(), at: nowS(), ...form, from: maker.slug, ...(label ? { label } : {}) };
  if (g.allows.length >= G.LIMITS.allows) throw fail(409, `${made.name} already has ${G.LIMITS.allows} things it may do without asking, the most one ghost keeps`);
  saveGuard(made, { ...g, allows: [...g.allows, copy] });
  return { maker, made, rule, allow: copy, already: false };
}

// Remove deletes the skill's folder, and only a folder: a real directory directly in the ghost's
// skills, never a link to somewhere else and never a path.
export async function removeSkill(body = {}, { caller = null, send = null } = {}) {
  ownerOnly(caller, 'removes a skill');
  const a = one(body.slug), t = needProject();
  const name = String(body.dir ?? '');
  const s = SKILL_DIR_OK.test(name) ? skillsOf(a.slug).find(x => x.dir === name) : null;
  if (!s) throw fail(404, `${a.name} has no skill '${name}'`);
  const root = skillsRoot(a.slug), dir = path.join(root, name);
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink() || path.dirname(real(dir)) !== real(root)) throw fail(409, 'that skill is not a folder of its own, so it was left alone');
  fs.rmSync(dir, { recursive: true, force: true });
  noteSkills(one(a.slug));
  let warning = null;
  if (send) {
    const r = await send(t, a.slug, M.skillGoneNote(s.title), { after_turn: true });
    if (!r.ok) warning = `${a.name} was not told: ${r.text || 'the note was not sent'}`;
  }
  return { ghost: one(a.slug), skill: s, warning };
}

export async function setHeartbeat(slug, minutes, text, { auto = null, client = null } = {}) {
  const a = one(slug), t = needProject();
  const n = M.normalizeHeartbeat(minutes);
  if (typeof text === 'string' && text.trim()) writeAtomic(path.join(dirOf(slug), 'HEARTBEAT.md'), M.heartbeatMd({ heartbeatText: text.trim().slice(0, M.LIMITS.heartbeat) }));
  if (!n) {
    if (a.heartbeatId && auto) auto.remove(a.heartbeatId, client);
    return update(a, { heartbeat: 0, heartbeatId: null });
  }
  needAutomations(auto);
  return update(a, { heartbeat: n, heartbeatId: heartbeatFor(a, t, auto, n, client).id });
}

export async function addRoutine(slug, raw, { auto = null, client = null } = {}) {
  const a = one(slug), t = needProject();
  if (a.routines.length >= M.LIMITS.routines) throw fail(409, `${a.name} already has ${M.LIMITS.routines} routines, the most one ghost has`);
  const r = M.normalizeRoutine(raw);
  needAutomations(auto);
  const n = a.seq + 1;
  const x = routineFor(a, t, auto, r, n, client);
  update(a, { seq: n, routines: [...a.routines, x.id] });
  return describe(x);
}

export async function removeRoutine(slug, id, { auto = null, client = null } = {}) {
  const a = one(slug);
  if (!a.routines.includes(id)) throw fail(404, `${a.name} has no routine '${id}' — fleet-ghost list shows the ids`);
  if (auto) auto.remove(id, client);
  return update(a, { routines: a.routines.filter(x => x !== id) });
}

// Removed is not deleted: the session is stopped, its schedules go, and its folder — its notes,
// its files — is moved under <home>/.removed/, where nothing lists it and nothing is lost.
export async function remove(slug, { auto = null, client = null, caller = null } = {}) {
  const a = one(slug), t = needProject();
  mayRemove(t, a, caller);
  const s = await stopSession(t, slug);
  for (const id of [a.heartbeatId, ...a.routines].filter(Boolean)) if (auto) auto.remove(id, client);
  fs.rmSync(exemptFile(t, slug), { force: true });
  const to = path.join(ghostsHome(), REMOVED, `${slug}-${nowS()}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(dirOf(slug), to);
  return { name: a.name, stopped: s.ok, kept: to.replace(os.homedir(), '~') };
}

// ── the routes: GET /api/ghosts, POST /api/ghosts/<verb> ─────────────────────────────────────
// deps: { auto, grid(t) → {json:{cards}}|{error}, assertion() → null|{error}|{…}, client, caller,
//         serialize(fn), audit(row), start(t, slug, opts) }. Returns {status, json}.
// `new` and `remove` start or stop a process on this machine, so they take a fresh passkey as
// fleet_spawn and fleet_stop do — a local request (fleet-ghost, the desktop at localhost) carries
// local trust in its place. A refusal is 428 with needs:'passkey', never 401, which the phone reads
// as a dead session token.
const VERBS = ['new', 'setup', 'edit', 'principal', 'heartbeat', 'routine-add', 'routine-remove', 'start', 'remove', 'ask', 'ask-answer',
  'guard', 'guard-check', 'hold-answer', 'rule-add', 'rule-propose', 'rule-confirm', 'rule-remove', 'allow-remove', 'skill-remove', 'hand'];
const PASSKEY = new Set(['new', 'remove']);
// setup starts a session only with its last answer, so only that answer asks for the passkey:
// making "Ghost" when the page opens writes a folder and starts nothing.
const needsPasskey = (verb, body) => PASSKEY.has(verb) || (verb === 'setup' && body?.answer?.step === 'role');
const http = (status, json) => ({ status, json: { ok: status < 400, ...json } });

export async function route({ method, p, body = {}, deps }) {
  if (p !== '/api/ghosts' && !p.startsWith('/api/ghosts/')) return null;
  const { auto = null, client = null, caller = null, serialize = (fn) => fn(), audit = () => {}, start = startSession, send = null, ports = [] } = deps;
  const ctx = { auto, client, caller, start, send, ports };
  try {
    if (p === '/api/ghosts' && method === 'GET') return http(200, await view(deps));
    if (method !== 'POST') return http(405, { text: 'POST only' });
    const verb = p.slice('/api/ghosts/'.length);
    if (!VERBS.includes(verb)) return http(404, { text: `no such endpoint: ${p}` });
    if (needsPasskey(verb, body)) {
      const a = deps.assertion ? deps.assertion() : null;
      if (!a || a.error) return http(428, { needs: 'passkey', text: a?.error || `this ${verb === 'remove' ? 'stops' : 'starts'} a session on this machine, so it needs a fresh passkey assertion in X-Fleet-Assertion` });
    }
    const slug = typeof body.slug === 'string' ? body.slug : null;
    const out = await serialize(async () => {
      switch (verb) {
        case 'new': {
          const r = await create(body.ghost || {}, ctx);
          return { subject: r.ghost.slug, ok: r.started, json: { started: r.started, ghost: r.ghost, problems: r.problems,
            text: r.started ? `${r.ghost.name} is starting` : `${r.ghost.name} was made, but its session did not start: ${r.text}`,
            ...(r.problems.length ? { warning: r.problems.join(' · ') } : {}) } };
        }
        case 'setup': {
          const r = await setup(body, ctx);
          const s = r.started;
          return { subject: r.ghost.slug, ok: !s || s.ok, json: { ghost: r.ghost, made: r.made, started: s ? s.ok : null,
            text: s ? (s.ok ? `${r.ghost.name} is starting` : `${r.ghost.name} is set up, but its session did not start: ${s.text}`)
              : r.made ? `${r.ghost.name} was made` : `${r.ghost.name} is changed` } };
        }
        case 'edit': {
          const before = one(slug).about;
          const a = await edit(slug, body.patch || {}, ctx);
          // What it does, changed by the owner (a ghost that edits one writes its role too): the
          // ghost is told by a note, since the line is all that changed and its role still says
          // the old job.
          let warning = null;
          if (!caller && send && a.about && a.about !== before) {
            const s = await send(needProject(), a.slug, M.aboutNote(a.about), { after_turn: true });
            if (!s.ok) warning = `${a.name} was not told: ${s.text || 'the note was not sent'}`;
          }
          return { subject: slug, json: { ghost: a, text: `${a.name} is changed`, ...(warning ? { warning } : {}) } };
        }
        case 'principal': {
          const t = needProject();
          setPrincipal(t, slug);
          return { subject: slug || '-', json: { text: slug ? `${one(slug).name} is the principal and stays up` : 'no ghost is the principal' } };
        }
        case 'heartbeat': {
          const a = await setHeartbeat(slug, body.minutes, body.text, ctx);
          return { subject: slug, json: { ghost: a, text: a.heartbeat ? `${a.name}'s heartbeat runs every ${a.heartbeat} minutes` : `${a.name} has no heartbeat` } };
        }
        case 'routine-add': { const r = await addRoutine(slug, body.routine || {}, ctx); return { subject: slug, json: { routine: r, text: `routine ${r.id} saved` } }; }
        case 'routine-remove': { await removeRoutine(slug, String(body.id || ''), ctx); return { subject: slug, json: { text: `routine ${body.id} removed` } }; }
        case 'start': {
          const s = await start(needProject(), one(slug).slug, { resume: true });
          if (!s.ok) throw fail(409, s.text || 'it did not start');
          return { subject: slug, json: { text: s.text } };
        }
        case 'remove': { const r = await remove(slug, ctx); return { subject: slug, json: { text: `${r.name} is removed; its folder is kept at ${r.kept}` } }; }
        case 'ask': {
          const r = await ask(body, ctx);
          return { subject: r.ghost.slug, json: { ask: r.ask, text: `asked the owner${r.ask.key ? ` for ${r.ask.key.label}` : ''}: their answer comes as their next message${r.ask.key ? `, saying the name it is saved under (${r.ask.key.name})` : ''}` } };
        }
        case 'ask-answer': {
          // The text names what was saved, never what was typed: it is what the audit row keeps.
          const r = await answerAsk(body, ctx);
          const k = r.ask.answered;
          return { subject: r.ghost.slug, json: { ask: r.ask, text: k.kind === 'skip' ? 'skipped' : k.kind === 'saved' ? `saved as ${k.name}` : 'answered' } };
        }
        case 'guard-check': {
          const r = await guardCheck(body, ctx);
          return { subject: r.a.slug, ok: r.verdict === 'allow', json: { verdict: r.verdict, ...(r.reason ? { reason: r.reason } : {}), ...(r.hold ? { hold: r.hold.id } : {}), text: r.text } };
        }
        case 'hold-answer': {
          const r = await answerHold(body, ctx);
          const said = { once: 'allowed once', always: 'allowed from now on', no: 'not allowed' }[r.hold.state];
          return { subject: r.ghost.slug, json: { hold: r.hold, text: said, ...(r.warning ? { warning: r.warning } : {}) } };
        }
        case 'guard': { const r = setSwitches(body, ctx); return { subject: r.ghost.slug, json: { switches: r.switches, text: 'saved' } }; }
        case 'rule-add': {
          const r = await addRule(body, ctx);
          return { subject: r.ghost.slug, json: { rule: r.rule, text: `${r.ghost.name} is writing it as a rule`, ...(r.warning ? { warning: r.warning } : {}) } };
        }
        case 'rule-propose': { const r = proposeRule(body, ctx); return { subject: r.ghost.slug, json: { rule: r.rule, text: `proposed: asks before ${G.ruleWords(r.rule.rule)}; the owner confirms it` } }; }
        case 'rule-confirm': { const r = confirmRule(body, ctx); return { subject: r.ghost.slug, json: { rule: r.rule, text: `on: asks before ${G.ruleWords(r.rule.rule)}` } }; }
        case 'rule-remove': { const r = removeRule(body, ctx); return { subject: r.ghost.slug, json: { text: 'rule removed' } }; }
        case 'allow-remove': { const r = removeAllow(body, ctx); return { subject: r.ghost.slug, json: { text: 'it asks again' } }; }
        // One hand-over, one audit row: the maker is its `by`, the helper its subject, the rule its
        // output.
        case 'hand': {
          const r = handOver(body, ctx);
          return { subject: r.made.slug, json: { ...(r.allow ? { allow: r.allow } : {}),
            text: r.already ? `${r.made.name} already has it: ${r.rule}` : `${r.maker.name} handed ${r.made.name}: ${r.rule}` } };
        }
        case 'skill-remove': {
          const r = await removeSkill(body, ctx);
          return { subject: r.ghost.slug, json: { text: `${r.skill.title} is removed`, ...(r.warning ? { warning: r.warning } : {}) } };
        }
      }
      return null;
    });
    audit({ verb: `ghost_${verb.replace('-', '_')}`, subject: out.subject, ok: out.ok !== false, output: out.json.text });
    return http(200, out.json);
  } catch (e) {
    const status = e.status || 500;
    try { audit({ verb: `ghost_${String(p.split('/').pop()).replace('-', '_')}`, subject: typeof body.slug === 'string' ? body.slug : '-', ok: false, output: e.message }); } catch {}
    return http(status, { text: e.message || 'internal error' });
  }
}

// Every ghost, with its session's status from the fleet's own grid, and its schedules spelled out.
// A ghost with no card is `stopped`: the machine closed it (a restart) or its start failed, and
// the screen offers a start rather than a chat into nothing.
async function view({ auto = null, grid = null, serialize = (fn) => fn() }) {
  let t = null, conflict = null;
  try { t = ghostsProject(); } catch (e) { conflict = e.message; }
  const g = t && grid ? await grid(t) : null;
  const cards = g && !g.error ? (g.json?.cards || []) : [];
  const now = Math.floor(Date.now() / 1000);
  // Every ghost guarded, the ones that were running before there was a guard included; and every
  // skill written down the first time it is seen. Both are writes, so they go through the queue
  // every other change takes.
  const fresh = list().filter(a => !guarded.has(`${ROOT}\0${a.slug}`) || skillsOf(a.slug).length !== a.learned.filter(x => !x.gone).length
    || a.learned.some(x => !x.gone && !fs.existsSync(path.join(skillsRoot(a.slug), x.dir, 'SKILL.md'))));
  if (fresh.length) {
    await serialize(async () => {
      for (const x of fresh) {
        const a = list().find(y => y.slug === x.slug);
        if (!a) continue;
        try { guardSettings(dirOf(a.slug)); guarded.add(`${ROOT}\0${a.slug}`); } catch {}
        try { noteSkills(a, now); } catch {}
      }
    });
  }
  const rows = list().map((a) => {
    const k = cards.find(x => x && x.name === a.slug) || null;
    // An introduction that has just ended asked for its session; until the card is in, that
    // ghost is starting, not stopped, on every screen and in every tab (the server's clock, so a
    // phone whose clock is off agrees with the desk).
    const born = a.setup?.step === 'done' && now - (a.setup.at.at(-1) || 0) < 60;
    // Told what to help with, it is at work the moment its session is in: Working, not Starting,
    // so the answer is never followed by a quiet screen.
    // A call held for the owner is the ghost waiting on them, whatever its pane says: the turn that
    // made the call ended on it.
    const waiting = a.holds.some(h => !h.state);
    const { switches, rules, allows } = a.guard;
    return { name: a.name, slug: a.slug, color: a.color, about: a.about, role: a.role, principal: a.principal, created: a.created,
             heartbeat: a.heartbeat, heartbeatId: a.heartbeatId, madeBy: a.madeBy, setup: a.setup, asks: a.asks,
             guard: { switches, rules: rules.map(r => ({ ...r, says: r.rule ? G.ruleWords(r.rule) : null })), allows },
             holds: a.holds.map(({ fp, ...h }) => h), skills: skillsOf(a.slug).map(({ born, ...x }) => x), learned: a.learned,
             routines: a.routines.map(id => describe(auto && auto.get(id)) || { id, missing: true }),
             status: waiting && k && !k.lost ? 'need-you' : !k ? (born ? (a.setup.role ? 'working' : 'starting') : 'stopped') : k.lost ? 'lost' : k.asleep ? 'asleep' : (k.status || 'unknown'),
             age: k ? Number(k.age) || 0 : null, msg: k && typeof k.msg === 'string' ? k.msg.slice(0, 160) : '', card: k };
  });
  return { project: t ? t.name : projectName(), home: ghostsHome().replace(os.homedir(), '~'), max: maxGhosts(),
           automations: !!(auto && auto.on()), ghosts: rows, conflict, grid_error: g && g.error ? String(g.error) : null };
}
