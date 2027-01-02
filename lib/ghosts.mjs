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
// HOW MANY: as many as the memory holds (lib/ghost-capacity.mjs). CLAUDE_FLEET_GHOSTS_MAX is the
// owner's own cap on top of that, and unset there is none.
//
// Node builtins only, like the rest of lib/.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projects, cfgFor } from './projects.mjs';
import * as M from './ghosts-model.mjs';
import * as secrets from './secrets.mjs';
import * as G from './ghost-guard.mjs';
import * as C from './ghost-capacity.mjs';
import { spaceRoom } from './space-room.mjs';
import { inSpace } from './space.mjs';
import { screenState, macBuild, macApp, macCommand, refusedWhat, refusedWhileOn, refusedWords, MAC_NAME } from './ghost-screen.mjs';
import { VAULT_NAMES } from './ghost-vaults.mjs';
import * as B from './ghost-bundle.mjs';
import * as SI from './ghost-signins.mjs';
import * as SMS from './otp-sms.mjs';
import * as GB from './ghost-browser.mjs';
import * as ST from './ghost-state.mjs';
import * as W from './ghost-watch.mjs';
import * as LN from './ghost-learn.mjs';
import { atPrompt, claudeSigninReason, FIRST_RUN, loginTaken, RAN_OUT, screenSaid } from './account-login-shape.mjs';
import { accountPane, accountPanePrivate, startAccountLogin, SCREEN_SETTLED } from './account-logins.mjs';
import { promptSummary } from './permission-dialog.mjs';
import { opensOnAsk } from './org-dialog.mjs';
import { readLinks } from './ghost-links.mjs';
import { plainBorders } from './titled-border.mjs';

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
// The owner's cap, or null: unset, the only limit is memory.
export function maxGhosts() {
  const n = Number(process.env.CLAUDE_FLEET_GHOSTS_MAX);
  return Number.isInteger(n) && n > 0 ? n : null;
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
  // The language file may be there first: the app tells it on its first look, before any ghost exists.
  if (names && names.filter(n => n !== '.DS_Store' && n !== G.LANG_FILE).length)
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
           at: Array.isArray(v.at) ? v.at.map(Number).filter(Number.isFinite).slice(0, M.SETUP_STEPS.length) : [],
           // Its introduction is over and its first start is not: it has not been told what to help with yet, and does
           // not say that it is on it (web/ui/ghost-waits.js introEnd).
           ...(v.step === 'done' && v.begins === true ? { begins: true } : {}) };
}
function begun(slug) {
  const a = list().find(x => x.slug === slug);
  if (!a?.setup?.begins) return;
  const { begins, ...setup } = a.setup;
  update(a, { setup });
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
               learned: (Array.isArray(m.skills) ? m.skills : []).map(learnedOf).filter(Boolean),
               run: runOf(m.run), restarts: (Array.isArray(m.restarts) ? m.restarts : []).map(restartOf).filter(Boolean),
               crashed: crashedOf(m.crashed), waiting: waitingOf(m.waiting), signin: signinOf(m.signin), opening: openingOf(m.opening), screenRefused: screenRefusedOf(m.screenRefused), watch: M.watchOf(m.watch), copiedFrom: copiedOf(m.copiedFrom),
               reload: reloadOf(m.reload), reloaded: (Array.isArray(m.reloaded) ? m.reloaded : []).map(reloadedOf).filter(Boolean) });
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
// What the keeper (keep, below) writes: whether it should be running, its recent restarts, the
// give-up after three, and a restart held back for memory.
const lines = (v) => (Array.isArray(v) ? v.map(x => String(x).slice(0, 160)).slice(-8) : []);
function runOf(v) {
  if (!v || typeof v !== 'object' || typeof v.want !== 'boolean') return null;
  return { want: v.want, at: Number(v.at) || 0, by: String(v.by || '').slice(0, 20) };
}
function restartOf(v) {
  if (!v || typeof v !== 'object' || !Number(v.at)) return null;
  return { at: Number(v.at), why: v.why === 'exited' ? 'exited' : 'gone', ok: v.ok === true, text: String(v.text || '').slice(0, 300), tail: lines(v.tail) };
}
function crashedOf(v) {
  if (!v || typeof v !== 'object' || !Number(v.at)) return null;
  return { at: Number(v.at), n: Number(v.n) || 0, tail: lines(v.tail) };
}
function waitingOf(v) {
  if (!v || typeof v !== 'object' || !Number(v.at)) return null;
  return { at: Number(v.at), why: v.why === 'cap' ? 'cap' : 'memory', en: String(v.en || '').slice(0, 400), es: String(v.es || '').slice(0, 400) };
}
// A restart asked for because a setting only a new session loads has changed (askReload): since
// when, what changed, how many asks it holds (a newer one than the restart under way is restarted
// for again), and when the restart itself began, 0 while it waits for the turn to end.
function reloadOf(v) {
  if (!v || typeof v !== 'object' || !Number(v.at)) return null;
  const why = (Array.isArray(v.why) ? v.why : []).filter(w => RELOAD_WHY.includes(w));
  return why.length ? { at: Number(v.at), why, n: Number(v.n) || 1, go: Number(v.go) || 0 } : null;
}
// One it finished, for the chat (view): when it was asked for, which is where the chat said it was
// coming, and what it loaded. The line that said "restarts" then says "restarted", in its place.
function reloadedOf(v) {
  if (!v || typeof v !== 'object' || !Number(v.at)) return null;
  const why = (Array.isArray(v.why) ? v.why : []).filter(w => RELOAD_WHY.includes(w));
  return why.length ? { at: Number(v.at), why } : null;
}
// A copy a teammate shared (shareIn): who shared it, the name their ghost had, when, and the
// offer it came in on the Team server. A snapshot: nothing is ever sent to it again but take-backs.
function copiedOf(v) {
  if (!v || typeof v !== 'object' || typeof v.by !== 'string' || !B.PERSON_OK.test(v.by)) return null;
  return { by: v.by, name: String(v.name || v.by).slice(0, 60), ghost: String(v.ghost || '').slice(0, M.LIMITS.name), at: Number(v.at) || 0,
           ...(typeof v.offer === 'string' && /^[a-f0-9]{12,32}$/.test(v.offer) ? { offer: v.offer } : {}) };
}
// Its Claude is not signed in (keep, below): since when, and the detector's own words for it.
// `role`: what it was told to help with is held until it is up signed in (setup, keep). `ran`: it was
// signed in, and that ran out, which a screen says in other words than for one that never was.
function signinOf(v) {
  if (!v || typeof v !== 'object' || !Number(v.at)) return null;
  const why = String(v.why || 'Claude account sign-in').slice(0, 80);
  return { at: Number(v.at), why, ...(v.role === true ? { role: true } : {}), ...(why === RAN_OUT ? { ran: true } : {}) };
}
// Claude asks something of its own before it starts (CLAUDE'S OWN QUESTION, below): since when, which
// question, and `state`: 'asking'; 'no', it was answered with one that ends it; or 'up', answered since, with
// `role` still to say: what it was told to help with, which never reached it.
function openingOf(v) {
  if (!v || typeof v !== 'object' || !Number(v.at)) return null;
  return { at: Number(v.at), why: v.why === 'mode' ? 'mode' : 'consent', state: ['no', 'up'].includes(v.state) ? v.state : 'asking', ...(v.role === true ? { role: true } : {}) };
}
// macOS refused its screen helper though the Mac's switch for it is on (screenCheck): since when, and
// which one. Kept until its helper is let, or its owner turns Use the screen off or on.
function screenRefusedOf(v) {
  if (!v || typeof v !== 'object' || !Number(v.at)) return null;
  return { at: Number(v.at), what: refusedWhat(v.what) };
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
// Whose names are taken: the ghosts', and those of the sessions that are ghosts (lib/ghost-links.mjs), which
// are in no list() because nothing that walks one may touch them.
const named = () => [...list(), ...readLinks(ghostsHome())];
// Its block in CLAUDE.md, rewritten from what the metadata says now; the rest of the file kept.
const claudeMdOf = (a) => { try { return fs.readFileSync(path.join(dirOf(a.slug), 'CLAUDE.md'), 'utf8'); } catch { return ''; } };
function rewriteClaudeMd(a) {
  writeAtomic(path.join(dirOf(a.slug), 'CLAUDE.md'), M.withBlock(claudeMdOf(a), { ...a, computer: usesComputer(a), skip: skipsAsking(a), screen: usesScreen(a), browser: usesBrowser(a), lang: ownerLang(), lessons: LN.lessonsFor(dirOf(a.slug)) }));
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
    if (a.principal !== on) { rewriteClaudeMd(update(a, { principal: on })); askReload(t, a, 'principal'); }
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
//   A GHOST THAT USES THE SCREEN is recorded on its own folder too (`dirs`). The parent's record is
// enough for the dialog, and not for the screen's tool: claude counts a folder's own
// .claude/settings.json enabledMcpjsonServers only when that exact folder is trusted, and without it
// the tool waits on an approval nobody is there to give. Measured on 2.1.336 with `claude mcp list`:
// "Pending approval" with the parent recorded, "Connected" with the folder recorded.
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
// One change to the profile's .claude.json, made the way Claude makes its own: under its lock,
// written beside the file and renamed over it, in the file's own mode. `change(j)` edits the
// object in place and says whether it changed anything; nothing changed is nothing written.
function editClaudeJson(cfg, change) {
  if (!cfg || !fs.existsSync(cfg)) return 'no config dir';
  const file = path.join(cfg, '.claude.json');
  const lock = `${file}.lock`;
  if (!takeLock(lock)) return 'locked';
  try {
    let j = {}, mode = 0o600;
    try { mode = fs.statSync(file).mode & 0o777; j = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') return 'unreadable'; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return 'unreadable';
    if (!change(j)) return 'already';
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    try { fs.writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`, { mode }); fs.chmodSync(tmp, mode); fs.renameSync(tmp, file); }
    catch { fs.rmSync(tmp, { force: true }); return 'unwritable'; }
    return 'recorded';
  } finally { try { fs.rmdirSync(lock); } catch {} }
}
export function trustHome(cfg, dirs = []) {
  const keys = [...new Set([real(ghostsHome()), ghostsHome(), ...dirs.flatMap(d => [real(d), d])])];
  return editClaudeJson(cfg, (j) => {
    const p = j.projects && typeof j.projects === 'object' && !Array.isArray(j.projects) ? j.projects : {};
    if (keys.every(k => p[k]?.hasTrustDialogAccepted === true)) return false;
    for (const k of keys) p[k] = { ...(p[k] || {}), hasTrustDialogAccepted: true };
    j.projects = p;
    return true;
  });
}
// CLAUDE'S FIRST RUN, ANSWERED WITH ITS DEFAULT. Where Claude has never run, its config has no
// `hasCompletedOnboarding`, and every session there opens on the theme picker and waits for a key
// nobody at a ghost's keyboard presses (claude-first-run-theme-*): its start fails after the whole
// wait, and the sign-in behind the picker is never reached. Measured on 2.1.336 under an empty
// config dir and no account: Enter on the picker (its default, "Auto (match terminal)") writes NO
// `theme` key, and a config holding only `hasCompletedOnboarding: true` opens on a ready prompt
// with "Not logged in · run /login" in its footer — the picker answered with the same default,
// and a pane /login can be typed into. So that flag is all this writes: a theme the person picked
// stays theirs, and there is no theme name here to go stale.
export function onboardHome(cfg) {
  return editClaudeJson(cfg, (j) => {
    if (j.hasCompletedOnboarding === true) return false;
    j.hasCompletedOnboarding = true;
    return true;
  });
}

// Start a ghost's session: fleet-companion --as, in its folder, on the ghosts fleet. `resume`
// starts on the folder's own conversation (a machine restart closed the session), otherwise a
// fresh one. The principal's marker is put back first, since a stop sweeps the session's markers.
//   Its block in CLAUDE.md is written again first, so a ghost made before the block last changed
// (how it talks, how it asks) starts on what the screen says now, not on what it said then.
//   Its .claude/skills is made too, before the session, for a ghost made before it was. Claude Code
// watches that folder for skills added mid-session only when it existed at startup: a skill written
// into a folder made later (by the ghost itself, or another) reads "Unknown skill" until a restart.
//   The writes are prepareStart, apart, so the keeper can make them in the queue every other change
// takes and then wait for the prompt OUTSIDE it (keep, below): `prepared` says they are made.
export function prepareStart(t, slug) {
  const a = one(slug);
  rewriteClaudeMd(a);
  skillsDir(dirOf(a.slug));
  guardSettings(dirOf(a.slug));
  if (a.principal) markExempt(t, a);
  trustHome(t.cfg, usesScreen(a) || usesBrowser(a) ? [dirOf(a.slug)] : []);
  onboardHome(t.cfg);
}
export async function startSession(t, slug, { resume = false, prepared = false } = {}) {
  if (!prepared) prepareStart(t, slug);
  const r = await run(path.join(BIN, 'fleet-companion'), ['-s', t.sock, '--as', slug, ...(resume ? ['--resume'] : []), dirOf(slug)], fleetEnv(t));
  return { ok: r.code === 0, text: r.text };
}
function skillsDir(dir) { fs.mkdirSync(path.join(dir, '.claude', 'skills'), { recursive: true }); }
// A START THAT GAVE UP, SAID TO THE OWNER IN THE OWNER'S LANGUAGE. fleet-companion gives up on a
// session that drew no prompt in its wait with a line of its own ("'<slug>' is running but showed
// no prompt in 30s. Its last line: enter to confirm · esc to cancel"), and that line went to the
// screen as it was: English, a slug, and the last line of a menu, on a Spanish phone, for the
// commonest reason there is on a fresh machine — Claude's consent to bypass permissions, which
// waits for the owner and which the start was waiting on in turn. The pane says which it is: on
// the consent, the line says the ghost is waiting for the owner's answer, which is in its chat;
// anything else is a start that was not ready in time. Only that give-up is said here; the
// audit row keeps fleet-companion's own words beside it (route, `output`).
const NO_PROMPT = /^fleet-companion: '.*' is running but showed no prompt in (\d+)s/m;
const GAVE_UP = {
  consent: {
    en: (n) => `${n} is waiting for your answer before it starts: Claude asks whether it may work without asking you before each step. Answer it in ${n}'s chat.`,
    es: (n) => `${n} está esperando tu respuesta para empezar: Claude pregunta si puede trabajar sin preguntarte antes de cada paso. Respóndele en el chat de ${n}.`,
  },
  mode: {
    en: (n) => `${n} is waiting for your answer before it starts: Claude asks whether it should decide by itself when to ask you, in every new session. Answer it in ${n}'s chat.`,
    es: (n) => `${n} está esperando tu respuesta para empezar: Claude pregunta si debe decidir por su cuenta cuándo preguntarte, en cada sesión nueva. Respóndele en el chat de ${n}.`,
  },
  no: {
    en: (n) => `${n} is stopped: you answered "No, exit" to Claude. Start it when you want, and Claude asks you again.`,
    es: (n) => `${n} está detenido: le respondiste «No, salir» a Claude. Inícialo cuando quieras y Claude te vuelve a preguntar.`,
  },
  slow: {
    en: (n, secs) => `${n} opened, but was not ready after ${secs} seconds. Try again in a moment.`,
    es: (n, secs) => `${n} se abrió, pero no estaba listo después de ${secs} segundos. Vuelve a intentarlo en un momento.`,
  },
};
export function gaveUpLine(t, a, s) {
  const m = s && !s.ok ? NO_PROMPT.exec(String(s.text || '')) : null;
  const lang = ownerLang() === 'es' ? 'es' : 'en';
  if (s && !s.ok && !m && t && a && opensAfter(t, a.slug, s)?.shut) return GAVE_UP.no[lang](a.name);
  if (!m || !t || !a) return null;
  let pane = '';
  try { pane = execFileSync('tmux', ['-L', t.sock, 'capture-pane', '-p', '-t', a.slug], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch {}
  // Neither is a prompt fleet-companion takes for one: it goes on waiting until its time is up.
  const line = { bypass: 'consent', 'default-mode': 'mode' }[promptSummary(pane)?.screen];
  return line ? GAVE_UP[line][lang](a.name) : GAVE_UP.slow[lang](a.name, m[1]);
}
// The start's result with that line beside it, as `said`, for the route to say in place of its own.
const withSaid = (t, a, s) => (s ? { ...s, said: gaveUpLine(t, a, s) } : s);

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
//   USE THE SCREEN adds its tools here while it is on, and takes them out when it is off (its .mcp.json,
// and their name in enabledMcpjsonServers, which is what lets a session start them without asking). The
// ghost writes neither: .mcp.json and .claude are PROTECTED.
//   USE A BROWSER adds its tools the same way (ghost-browser, in .mcp.json and in
// enabledMcpjsonServers) while it is on, and takes them out when it is off. Its folder (.browser,
// where the profile it is signed in with lives) is left as it is: turning it on again finds it.
//   EVERY GHOST HAS ONE MORE on the same event: hooks/fleet-ghost-owner.mjs, which marks when the owner
// themselves last wrote (.claude/ghost-owner), told from a note, an automation or another agent by the
// words the delivery puts first. It is what ends a watch when the owner writes first
// (lib/ghost-watch.mjs), what says an open question was dealt with in the chat (ask), and what lifts the
// person's Esc on the screen (lib/ghost-screen.mjs held). That last one had a hook and a file of its own,
// dated by every prompt, a note of ghostfleet's included: both are taken out of a ghost that has them.
export function guardSettings(dir, { screen = null, browser = null } = {}) {
  const on = screen ?? screenFor(dir);
  const web = browser ?? browserFor(dir);
  const f = path.join(dir, '.claude', 'settings.json');
  let j = {};
  let have = null;
  try { have = fs.readFileSync(f, 'utf8'); j = JSON.parse(have); } catch {}
  if (!j || typeof j !== 'object' || Array.isArray(j)) j = {};
  const hooks = j.hooks && typeof j.hooks === 'object' && !Array.isArray(j.hooks) ? j.hooks : {};
  const others = (Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : []).filter(e => !JSON.stringify(e ?? null).includes('fleet-ghost-guard'));
  const mine = { matcher: '*', hooks: [{ type: 'command', command: hookCommand(dir), timeout: 60 }] };
  const next = { ...j, hooks: { ...hooks, PreToolUse: [mine, ...others] } };
  const prompts = (Array.isArray(hooks.UserPromptSubmit) ? hooks.UserPromptSubmit : []).filter(e => ![TURN_MARK, OWNER_HOOK].some(m => JSON.stringify(e ?? null).includes(m)));
  const wrote = { hooks: [{ type: 'command', command: ownerCommand(dir), timeout: 10 }] };
  next.hooks.UserPromptSubmit = [wrote, ...prompts];
  try { fs.rmSync(path.join(dir, '.claude', TURN_MARK), { force: true }); } catch {}
  const servers = (Array.isArray(j.enabledMcpjsonServers) ? j.enabledMcpjsonServers : []).filter(x => x !== SCREEN_SERVER && x !== BROWSER_SERVER);
  const ours = [...(on ? [SCREEN_SERVER] : []), ...(web ? [BROWSER_SERVER] : [])];
  if (ours.length || servers.length) next.enabledMcpjsonServers = [...servers, ...ours];
  else delete next.enabledMcpjsonServers;
  const mcp = screenWiring(dir, on, web);
  const text = `${JSON.stringify(next, null, 2)}\n`;
  if (have === text) return mcp;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  writeAtomic(f, text);
  return true;
}
const SCREEN_SERVER = 'ghost-screen';
const TURN_MARK = 'ghost-turn';
const MCP_SCREEN = path.join(ROOT, 'mcp', 'ghost-screen.mjs');
const BROWSER_SERVER = 'ghost-browser';
const MCP_BROWSER = path.join(ROOT, 'mcp', 'ghost-browser.mjs');
const OWNER_HOOK = 'fleet-ghost-owner';
export const ownerCommand = (dir) => `${shq(process.execPath)} ${shq(path.join(ROOT, 'hooks', `${OWNER_HOOK}.mjs`))} --dir ${shq(dir)} 2>/dev/null || true`;
// The ghost's .mcp.json, with the screen's server and the browser's in it or not, and every other
// server left as it is.
function screenWiring(dir, on, web = false) {
  const f = path.join(dir, '.mcp.json');
  let have = null, j = {};
  try { have = fs.readFileSync(f, 'utf8'); j = JSON.parse(have); } catch {}
  if (!j || typeof j !== 'object' || Array.isArray(j)) j = {};
  if (have === null && !on && !web) return false;
  const servers = j.mcpServers && typeof j.mcpServers === 'object' && !Array.isArray(j.mcpServers) ? { ...j.mcpServers } : {};
  delete servers[SCREEN_SERVER];
  delete servers[BROWSER_SERVER];
  if (on) servers[SCREEN_SERVER] = { type: 'stdio', command: process.execPath, args: [MCP_SCREEN, '--dir', dir, '--serve', serveConfigFile()] };
  if (web) servers[BROWSER_SERVER] = { type: 'stdio', command: process.execPath, args: [MCP_BROWSER, '--dir', dir, '--serve', serveConfigFile()] };
  const text = `${JSON.stringify({ ...j, mcpServers: servers }, null, 2)}\n`;
  if (have === text) return false;
  writeAtomic(f, text);
  return true;
}
// Whether the ghost in this folder has Use the screen on, read from the files the owner's route
// writes: its own .ghost.json for when it was made, and the screen file for the switch.
function screenFor(dir) {
  const m = readMeta(dir);
  return !!(m && typeof m.slug === 'string' && G.screenOf(G.readScreen(path.dirname(dir)), m.slug, m.created));
}
const guarded = new Set();

// ── SKILLS: what the ghost wrote into its own .claude/skills ─────────────────────────────────
// Read from the folder, never from what the ghost says it made: a skill is a folder with a
// SKILL.md, named and described by that file's frontmatter. A skill is instructions; it cannot
// widen Ask me first (the calls it leads to pass the same hook) and cannot carry a hook or a
// command line of its own (the guard refuses writing one).
const SKILL_DIR_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const skillsRoot = (slug) => path.join(dirOf(slug), '.claude', 'skills');
const frontmatter = B.frontmatter;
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

// ── ROOM FOR ONE MORE: memory, read here and decided in lib/ghost-capacity.mjs ───────────────
// What each running ghost costs is its pane's process tree, so the ghosts fleet's panes are read
// by name: a tab at the tmux boundary and -u on the read (CLAUDE.md, the \x1f and locale entries).
// A failed read that is not "no server" is null, never "nothing is running": under load a tmux
// that timed out would otherwise read as every ghost dead (keep, below).
const NO_SERVER = /no server running|error connecting|no such file|can't find socket/i;
function tmuxRows(t, args) {
  try {
    const out = execFileSync('tmux', ['-u', '-L', t.sock, ...args], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
    return out.split('\n').filter(Boolean).map(l => l.split('\t'));
  } catch (e) {
    return NO_SERVER.test(String(e.stderr || '')) ? [] : null;
  }
}
// null is "could not read", which is not "no sessions": the caller keeps what it last knew.
const panesOf = (t) => { const r = tmuxRows(t, ['list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}']); return r && new Map(r.map(([n, p]) => [n, Number(p)])); };
let capKept = null;
// The expensive half is read at most every two seconds: every open screen polls the list, and each
// read runs ps (or walks /proc) and, on a Mac, vm_stat. A gate asks for a fresh one.
//   WHICH GHOSTS HAVE A SESSION IS NEVER FROM THE CACHE. The sessions are one cheap tmux read, taken
// on every call, and the cached figures are kept only while the same ghosts have the same panes.
// Keyed on the clock alone, a ghost started inside the window was still counted as none: the foot
// said "No ghosts running" beside a ghost marked Working, until the next poll after the window.
//   A READ THAT FAILED KEEPS WHAT WAS LAST KNOWN, never "none": a tmux that timed out under load
// would otherwise say that nothing is running (the comment above tmuxRows).
//   THE OWNER'S CAP COUNTS GHOSTS, so it is asked only where one is made (cap: true, the default).
// A start, a restart or a wake brings back a ghost that is already counted, and with the cap at
// its most every one of them would be refused, the only ghost's first start included.
export function capacity(t = projectOrNull(), { fresh = false, cap = true } = {}) {
  const now = Date.now();
  const ghosts = list();
  const panes = t ? panesOf(t) : new Map();
  const sock = t && t.sock;
  if (!panes && cap && capKept && capKept.sock === sock) return capKept.c;
  const seen = panes || new Map();
  const mine = ghosts.filter(a => seen.has(a.slug));
  const sig = `${ghosts.length}|${mine.map(a => `${a.slug}:${seen.get(a.slug)}`).join(',')}`;
  if (!fresh && cap && capKept && now - capKept.at < 2000 && capKept.sock === sock && capKept.sig === sig) return capKept.c;
  const table = mine.length ? C.processTable() : [];
  // Running is every ghost with a session; only the trees that could be measured are sized.
  const trees = mine.map(a => C.treeRss(table, seen.get(a.slug))).filter(x => x > 0);
  const c = C.admit({ mem: C.readMemory(), trees, running: mine.length, count: ghosts.length, cap: cap ? maxGhosts() : null, disk: cap ? spaceRoom() : null });
  if (cap) capKept = { at: now, sock, sig, c };
  return c;
}
function projectOrNull() { try { return ghostsProject(); } catch { return null; } }
// What the screen is told: the figures and whether it is full, never the words (it has its own,
// in both languages, web/ui/words).
export const memoryOf = (c) => ({ known: c.known, full: !c.ok, why: c.why, scope: c.scope || null, used: c.used, left: c.left ?? null,
  estimate: c.estimate, reserve: c.reserve ?? null, available: c.available ?? null, total: c.total ?? null, running: c.running,
  measured: c.measured ?? c.running, fits: c.fits ?? null, cap: c.cap ?? null });
// REFUSED WITH 409 AND THE WORDS: what is full, what the ghosts use, what to do, in English and
// Spanish, and the figures, so a screen draws its own sheet from them.
function needRoom(t, { cap = true } = {}) {
  const c = capacity(t, { fresh: true, cap });
  if (c.ok) return c;
  const w = C.fullWords(c);
  throw Object.assign(fail(409, w.en), { json: { text_es: w.es, memory: memoryOf(c) } });
}
// A WAKE IS A START. A hibernated ghost has no process and holds no memory; waking it starts one,
// so bin/fleet-hibernate asks this (through lib/ghost-wake.mjs) before it wakes a ghost, by the
// rule every other start takes. Memory only: a wake adds no ghost to count. Full, the marker
// stays, nothing is started, and the words go back to whoever asked (a send, the phone, a tap).
export function wakeRoom({ sock }) {
  const c = capacity({ sock }, { fresh: true, cap: false });
  return c.ok ? { ok: true } : { ok: false, ...C.fullWords(c) };
}

// ── A GHOST THAT SHOULD BE RUNNING ───────────────────────────────────────────────────────────
// .ghost.json `run`: {want, at, by}. Written when a start through Ghosts comes up (made, set up,
// started by the owner, brought back here) and when one is seen running with no record yet, so a
// ghost from before this was written is covered from the first look. It is a FILE, not this
// daemon's memory, because the restart it has to survive is the machine's or the container's:
// the tmux server is gone then and so is everything this process knew.
//   AN EXPLICIT STOP IS NEVER UNDONE. bin/fleet-stop leaves <fleet dir>/<sock>.<slot>.stopped,
// and that file, newer than the last start, turns `want` off; only a start clears it. A sleep is
// the fleet's own (an .asleep marker, written before its kill) and a message wakes it, so it is
// never a crash either.
const stoppedFile = (t, slug) => path.join(t.fleetDir, `${t.sock}.${slug}.stopped`);
const markerAt = (f) => { try { return Math.floor(fs.statSync(f).mtimeMs / 1000); } catch { return 0; } };
// What a start came to, written down; and what keeps it from working, when its pane says Claude
// has no account here (keep, NOT SIGNED IN). Read whether the start answered or not: a signed-out
// Claude draws a ready prompt, so its start succeeds, and a first run draws none, so its start
// fails with its session still up on the picker. Either way it is said, once, as a sign-in.
function began(t, slug, by, r) {
  if (!r) return null;
  const a = list().find(x => x.slug === slug);
  const asks = signinOnPane(t, slug), unsaid = a?.opening?.role ? { role: true } : {};
  const signin = asks ? { signin: { at: nowS(), why: asks, ...unsaid }, opening: null } : {};
  if (!r.ok) {
    if (a && asks) update(a, signin);
    else if (a) opened(a, opensAfter(t, slug, r), by);
    return asks;
  }
  fs.rmSync(stoppedFile(t, slug), { force: true });
  if (a) update(a, { run: { want: true, at: nowS(), by }, ...(by === 'owner' ? { crashed: null, restarts: [], waiting: null, signin: null } : {}),
                     ...(a.opening ? { opening: a.opening.role ? { ...a.opening, state: 'up' } : null } : {}), ...signin });
  return asks;
}
// ── CLAUDE'S OWN QUESTION, BEFORE IT STARTS ──────────────────────────────────────────────────
// Claude asks its owner two things ahead of its first prompt (lib/org-dialog.mjs opensOnAsk): the consent
// to run without asking first, on every computer where it never ran that way, and once whether auto mode
// becomes the default. A new person's first ghost stands on the first of them. Its start waited half a
// minute and gave up, and nothing was written down: the list said "Ready"; whoever answered later got a
// ghost that had never been told what to help with; and "No, exit" was taken for a crash, so the keeper
// put the same question back three times and then said that the ghost had crashed. So `opening` says it:
//   - asking: it waits on its owner, however long that takes. One need-you, like any ghost that waits
//     (fleet-serve ghostOpeningEvents); no strike; and after a machine restart it is asked again under
//     the same wait, which does not ring twice;
//   - answered: kept as any other, and told what it was made to help with, by the keeper (decide);
//   - answered with a No that ends it: its owner's own stop. It is started again by them alone, and is
//     asked again then, with what it was told still to be said.
// IT IS ANSWERED BY ITS OWNER. Nothing here writes the consent down or presses a key for it.
//   What its pane says of that: the question it is on (`asks`), the one it closed on (`shut`, a pane
// agent-here holds after its Claude ended), and whether a prompt is drawn. null: could not be read.
const HELD_NOTICE = /^\s*this session has exited/m;
export function opensOn(t, slug) {
  let pane;
  try { pane = accountPane(t.sock, slug, t.fleetDir); } catch { return null; }
  const end = pane.search(HELD_NOTICE);
  if (end >= 0) return { asks: null, shut: opensOnAsk(pane.slice(0, end)), ready: false };
  const asks = opensOnAsk(pane);
  return { asks, shut: null, ready: !asks && boxState(t.sock, `=${slug}:`) !== 2 };
}
// After a start that did not come up: its pane or, with none left, what fleet-companion saw last.
const CLOSED_ON = /^fleet-companion: '.*' closed on Claude's own question \((consent|mode)\)/m;
function opensAfter(t, slug, r, opens = opensOn) {
  const m = CLOSED_ON.exec(String(r?.text || ''));
  return m ? { asks: null, shut: m[1], ready: false } : opens(t, slug);
}
// Written down: under the wait it already had, if it was asking, and with what is still to be said to it.
function opened(a, o, by, role = false) {
  if (!o || !(o.asks || o.shut)) return null;
  const was = a.opening, opening = { at: was?.state === 'asking' ? was.at : nowS(), why: o.asks || o.shut, state: o.asks ? 'asking' : 'no', ...(role || was?.role ? { role: true } : {}) };
  update(a, { opening, signin: null, waiting: null, run: { want: !!o.asks, at: nowS(), by } });
  return opening;
}
export const keeping = () => process.env.CLAUDE_FLEET_GHOSTS_KEEP !== 'off';

// ── KEEP: bring back a ghost that died ────────────────────────────────────────────────────────
// Run by fleet-serve every few seconds, through the same queue every change takes. A ghost that
// should be running and has no live session is started again on its own conversation (--resume):
//   - dead is no session at all (its pane's process was killed, the machine restarted) or a pane
//     held open by agent-here after the agent exited (the .exited marker; that session is ended
//     by its id first, or the start is refused as "already running");
//   - after BACKOFF[n] seconds from when it was found dead, n being its restarts in the last
//     WINDOW: 5 s, 30 s, 2 min. A third restart that dies too is the end of it: the ghost stays
//     stopped, its card says it crashed 3 times with the last lines its pane showed, and
//     fleet-serve raises ONE need-you (ghostCrashEvents). Only the owner's Start clears that;
//   - only while memory has room (needRoom's rule). Full, it does not try: it says so on the card
//     ("waiting for memory") and in one audit row, and starts it once there is room;
//   - ONE START PER CALL, so the memory read before the next one includes the last;
//   - every restart is an audit row: who (the keeper), when, why (exited or gone) and how it went;
//   - NOT SIGNED IN IS NOT A CRASH. A Claude with no account on this machine can stop on its
//     sign-in picker (test/fixtures/claude-account-login-*), or, where Claude has never run, on the
//     theme picker before it (claude-first-run-theme-*), and never draw a prompt, so its start failed
//     after the whole wait, every time, and each one was taken as a strike: three strikes about half
//     a minute apart and a "crashed" card for something no restart can fix. One that finished its
//     first run and has no account draws a prompt and says so only in its footer
//     (claude-logged-out-start-*): its start succeeds, and it sat there "idle", answering nothing.
//     The pane says which it is (lib/account-login-shape.mjs claudeSigninReason): a dead ghost's
//     held pane is asked first, and every start's pane once it answers, failed or not (began, settle).
//     Asking for a sign-in, it is NOT restarted and NOT counted: its card says it needs a sign-in,
//     fleet-serve raises ONE need-you (ghostSigninEvents), and its session, when there is one, is
//     left where it is, since that pane is where the sign-in is done. It is cleared when its pane
//     stops asking (signed in), or by the owner's Start; only then does the keeper keep it again;
//   - A START IS NOT WAITED FOR IN THE QUEUE. fleet-companion waits up to half a minute for the
//     prompt, and that wait ran inside the queue every change to a ghost takes, one start per tick:
//     one ghost that would not come up held every other ghost's restart, and the owner's taps,
//     behind it. Now the decision and the record are made in the queue (`serialize`) and the wait
//     is not; a ghost whose start is out is skipped by every other call until it answers, so two
//     calls never start one ghost twice, and the next ghost's restart goes on beside it, when the
//     memory fits both (ONE START PER CALL's reason, above, kept for starts that overlap).
// A machine restart is the same thing for every ghost at once: all that wanted to run come back,
// one per call, and an owner-stopped or a sleeping one stays as it was.
export const BACKOFF = [5, 30, 120];
export const WINDOW = 600;
const down = new Map();              // `${sock}\0${slug}` -> when it was first seen dead (seconds)
const starting = new Set();          // `${sock}\0${slug}` whose start is out (the wait for its prompt)
let deciding = false;                // a call's decision is queued or running: the next tick skips
const scrub = (l) => String(l).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(os.homedir(), '~').trimEnd().slice(0, 160);
// THE LAST LINES THE AGENT SAID, for a crashed ghost's card: what its pane showed, less what is
// not the agent's. Not the composer's empty frame (rules and a bare prompt), not agent-here's own
// "this session has exited" notice, and not the SHELL'S JOB NOTICE for the signal that ended it,
// which is bash talking about its child and differs by platform:
//     macOS  …/agent-here: line 206: 4521 Terminated: 15          "$launcher" "$@"
//     Linux  Terminated                 "$launcher" "$@"
// The Mac's was once rewritten to "Terminated: 15" and kept; the Linux one, which has no path and
// no number, matched nothing and put launcher syntax on the owner's card. So both are dropped, in
// every shape: Terminated or Killed, with ": N" or without, alone or followed by the command, with
// or without bash's own "script: line N: pid" before it. An agent's line that starts with the same
// word ("Killed the stale worker") is the agent's, and stays.
const JOB_NOTICE = /^\s*(?:\[\d+\][+-]?\s+)?(?:\d+\s+)?(?:Terminated|Killed)(?::\s*\d+)?(?:\s+.*"\$launcher".*)?\s*$/;
export function paneLines(text) {
  return plainBorders(String(text || '').split('\n')).map(scrub)
    .filter(l => l.trim() && !/^[\s─━═❯>]*$/.test(l)
      && !/agent-here: line \d+:/.test(l) && !/"\$launcher"/.test(l) && !JOB_NOTICE.test(l)
      && !/this session has exited|press Enter to resume|fleet-restart --reopen|^\s*resuming…/.test(l)).slice(-8);
}
function tailOf(t, id) {
  try {
    // -J joins what the pane's width wrapped, so a long line is one line here as it was said.
    return paneLines(execFileSync('tmux', ['-L', t.sock, 'capture-pane', '-p', '-J', '-t', id], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch { return []; }
}
// Said first, for the session's own SessionEnd: it cannot tell this kill from a computer shutting
// down (hooks/fleet-event.sh), and a ghost alone on its server would come back as a lost card.
function killHeld(t, id, slug) {
  try { fs.writeFileSync(path.join(t.fleetDir, `${t.sock}.${slug}.asked`), ''); } catch {}
  try { execFileSync('tmux', ['-L', t.sock, 'kill-session', '-t', id], { timeout: 5000, stdio: 'ignore' }); } catch {}
}
// Where a ghost stands for the keeper and the screen: 'up', 'asleep', or 'dead' (with the held
// session's id when its pane is still there).
function lifeOf(t, slug, sessions) {
  const id = sessions.get(slug);
  if (fs.existsSync(path.join(t.fleetDir, `${t.sock}.${slug}.asleep`))) return { state: 'asleep' };
  if (id && !fs.existsSync(path.join(t.fleetDir, `${t.sock}.${slug}.exited`))) return { state: 'up' };
  return { state: 'dead', held: id || null };
}
// ASKING FOR A SIGN-IN, read off the session's pane by the account sign-in's own reader, which
// honours its gate: while a sign-in is being submitted in that pane nothing may capture it, and
// that is a sign-in under way, so it reads as still asking. Anything else it cannot read is null.
// Every screen of a Claude with no account counts (claudeSigninReason): the sign-in screens, the
// signed-out footer under a ready prompt, and the first run's theme picker.
export function signinOnPane(t, name) {
  let pane;
  try { pane = accountPane(t.sock, name, t.fleetDir); }
  catch (e) { return /sign-in is being submitted/.test(e.message || '') ? 'Claude account sign-in' : null; }
  return claudeSigninReason(pane);
}

// ── CLAUDE ON THIS MACHINE: is it signed in, and where a sign-in is done ─────────────────────
// WHETHER IT HAS AN ACCOUNT, as Claude itself says: `claude auth status --json`, under the ghosts'
// own profile. Measured on 2.1.336: `{"loggedIn": false, …}` with exit 1 signed out, `loggedIn:
// true` with exit 0 signed in; so the JSON is read whatever the exit. `loggedIn` is all that is
// kept: the rest of what it prints can name the account, and goes nowhere. Anything else — no
// claude here, one without the command, no answer in time — is null, UNKNOWN, which nothing reads
// as signed out: a sign-in is never raised by itself on a guess.
//   One read at a time, kept ACCOUNT_TTL for the keeper; `fresh` (the sheet waiting to see the
// sign-in land) still shares a read under ACCOUNT_FRESH, so a page polling cannot spawn a claude
// per request.
const ACCOUNT_TTL = 15000, ACCOUNT_FRESH = 1500;
let accountKept = null;   // { cfg, at, pending, out }
const claudeCfg = (t) => (t ? t.cfg : cfgFor(wantProfile()));
export function claudeAccount(t = projectOrNull(), { fresh = false } = {}) {
  const cfg = claudeCfg(t), k = accountKept;
  if (k && k.cfg === cfg && (k.pending || Date.now() - k.at < (fresh ? ACCOUNT_FRESH : ACCOUNT_TTL))) return k.out;
  // The updater stays off: a probe that let it run replaced the shared claude under live sessions.
  const env = { ...fleetEnv(t), CLAUDE_CONFIG_DIR: cfg, DISABLE_AUTOUPDATER: '1' };
  const out = new Promise((resolve) => {
    execFile('claude', ['auth', 'status', '--json'], { encoding: 'utf8', env, timeout: 20000, maxBuffer: 1 << 20 }, (e, stdout) => {
      let signedIn = null;
      try { const j = JSON.parse(stdout); if (typeof j.loggedIn === 'boolean') signedIn = j.loggedIn; } catch {}
      resolve({ signedIn });
    });
  });
  const kept = { cfg, at: Date.now(), pending: true, out };
  accountKept = kept;
  out.then(() => { kept.at = Date.now(); kept.pending = false; });
  return out;
}
// THIS MAC'S OTHER CLAUDE. On macOS Claude keeps its sign-in in the Keychain under a name made from
// CLAUDE_CONFIG_DIR as it is spelled: unset, `Claude Code-credentials`; set to ~/.claude, that name
// with the first 8 hex of the path's sha256 after it; with a trailing slash, a third (measured on
// 2.1.332 and 2.1.352, with a `security` that only wrote down what it was asked). Every ghost runs
// with its profile's dir set (agent-here), so a person who signed in with a plain `claude` in a
// terminal has a Claude here that is signed in and ghosts that are not, and both are telling the
// truth. Linux and WSL keep it in <dir>/.credentials.json, which every spelling reads: one sign-in.
// The ghosts are not pointed at the other entry (every Mac that signed in from the app would read
// signed out); the sheet says why it asks, in words. Asked only by the sheet, never by the keeper.
export function plainClaudeSignedIn(t) {
  const env = { ...fleetEnv(t), DISABLE_AUTOUPDATER: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  return new Promise((resolve) => {
    execFile('claude', ['auth', 'status', '--json'], { encoding: 'utf8', env, timeout: 20000, maxBuffer: 1 << 20 }, (e, stdout) => {
      try { resolve(JSON.parse(stdout).loggedIn === true); } catch { resolve(false); }
    });
  });
}
// THE SIGN-IN'S OWN PANE. A sign-in is typed into a Claude, and on a new machine there is none to
// type it into: no ghost has been made yet, or its session is down. So the sign-in starts a Claude
// of its own in the ghosts fleet, in the ghosts home, and the keeper ends it once Claude reads
// signed in (keep). Never a ghost's pane: /login typed there is a turn in that ghost's own
// conversation, and its pane is restarted after the sign-in anyway. Named so no ghost can be
// called it: a slug is [a-z][a-z0-9-]* (ghosts-model.mjs slugOf), and this holds an underscore.
export const SIGNIN_PANE = 'claude_signin';
const SIGNIN_PANE_MAX = 1800;   // left this long with nobody finishing, it is ended all the same
function paneSince(t, name) {
  const rows = tmuxRows(t, ['list-sessions', '-F', '#{session_name}\t#{session_created}']);
  const row = rows && rows.find(([n]) => n === name);
  return row ? Number(row[1]) || 0 : null;
}
// SIGNED IN AGAIN, over a sign-in that Claude still counts as one. It does so of one that has run out until
// some Claude uses it (measured, 2.1.354: `auth status` says signed in, the first turn or start on it finds
// out, and says signed out from then on), and of one the person wants to change. So its answer says nothing
// about this sign-in: not that there is nothing to do, and not that it worked. What says how it ended is its
// own pane (loginTaken), and the pane is marked, so that the keeper does not end it for a sign-in that was
// there before. The mark is the session's own, and goes with it: nothing is left behind by one left halfway.
//   Nor is anything else: measured there too, a sign-in left halfway, one whose code was refused and one whose
// pane was ended each leave what Claude had stored as it was, to the byte and the second.
const AGAIN = '@signin_again';
function signinPane(t) {
  const row = (tmuxRows(t, ['list-sessions', '-F', `#{session_name}\t#{session_created}\t#{${AGAIN}}`]) || []).find(([n]) => n === SIGNIN_PANE);
  return row ? { since: Number(row[1]) || 0, again: row[2] === '1' } : null;
}
const markAgain = (t, on) => {
  try { execFileSync('tmux', ['-L', t.sock, 'set-option', ...(on ? [] : ['-u']), '-t', `=${SIGNIN_PANE}:`, AGAIN, ...(on ? ['1'] : [])], { timeout: 5000, stdio: 'ignore' }); return true; } catch { return false; }
};
let renewedAt = 0;        // when one last ended signed in (ms), for the sheet that waits to hear it
let renewing = null;      // the look that found it, while it is being written down
// Its pane says that it is signed in: the ghosts it ran out on are written down as waiting, so that the
// keeper starts them again as it does after a first sign-in, and the pane goes.
export function signinTaken(t, { audit = () => {}, serialize = (fn) => fn(), signin = signinOnPane, end = stopSession } = {}) {
  if (renewing) return renewing;
  const look = async () => {
    let text;
    try { text = accountPane(t.sock, SIGNIN_PANE, t.fleetDir); } catch { return false; }   // a code is being typed into it, or it is gone
    if (!loginTaken(text)) return false;
    await serialize(async () => noteRanOut(t, signin));
    accountKept = null;
    renewedAt = Date.now();
    // Said once: a pane that does not end is an ordinary signed-in one from here, not a new sign-in every tick.
    markAgain(t, false);
    const s = await end(t, SIGNIN_PANE);
    audit({ verb: 'ghost_signin', subject: SIGNIN_PANE, ok: s.ok, output: 'Claude is signed in again: the sign-in\'s pane is ended' });
    return true;
  };
  const p = look();
  renewing = p;
  const clear = () => { if (renewing === p) renewing = null; };
  p.then(clear, clear);
  return p;
}
// A GHOST WHOSE SIGN-IN RAN OUT IS UP, and says so only in its last answer, which the keeper does not read:
// reading every pane every five seconds is a process for each. Whoever does read them says which one to look
// at (sawRanOut: the roster, and the watch behind the pushes), and it is looked at once and written down.
const ranSeen = new Map();     // slug -> since when, in seconds
const RAN_KEPT = 5000;         // the sheet asks every few seconds, and each look is a process for every ghost that is up
let ranRead = { at: 0, sock: '', slugs: [] };
// Only a ghost's, and one not written down yet: another session of the ghosts' project is nobody's here to look at,
// and to be named here takes its own need-you away (fleet-serve ghostSaidSignin).
export function sawRanOut(slug, at = nowS()) {
  if (!ranSeen.has(slug) && list().some(a => a.slug === slug && !a.signin)) ranSeen.set(slug, at);
  return ranSeen.get(slug) ?? at;
}
export const seenRanOut = () => [...ranSeen.keys()];
function noteRanOut(t, signin, slugs = null) {
  const up = new Set((tmuxRows(t, ['list-sessions', '-F', '#{session_name}']) || []).map(([n]) => n)), did = [];
  for (const a of list()) {
    if (a.signin || !up.has(a.slug) || (slugs && !slugs.has(a.slug))) continue;
    const why = signin(t, a.slug);
    if (why !== RAN_OUT) continue;
    update(a, { signin: { at: ranSeen.get(a.slug) || nowS(), why } });
    did.push({ slug: a.slug, signin: why });
  }
  // Looked at, whatever came of it: whoever sees it again says so again.
  for (const s of slugs || ranSeen.keys()) ranSeen.delete(s);
  ranRead.at = 0;
  return did;
}
//   WITHOUT BYPASS. A session's launcher bypasses permissions by default, and on a machine where
// Claude never ran that way, `--dangerously-skip-permissions` opens on Claude's consent screen
// ("Bypass Permissions mode", with "No, exit" selected) before anything else. Nobody is at this
// pane's keyboard, it is no ghost's screen the app could ask on, and the screen is no sign-in, so
// nothing was typed and the sheet stayed on "Getting Claude ready…": measured on a fresh install,
// the only way into Claude from the app never reached its sign-in page. This pane types /login
// and is ended once Claude reads signed in; it does no work, so it asks nothing about bypass. A
// ghost is still started the launcher's way, and the consent is asked on its own screen.
async function signinPaneUp(t) {
  if (paneSince(t, SIGNIN_PANE) != null) return { ok: true };
  trustHome(t.cfg);
  onboardHome(t.cfg);
  const r = await run(path.join(BIN, 'fleet-companion'), ['-s', t.sock, '--as', SIGNIN_PANE, '--no-bypass', ghostsHome()], fleetEnv(t));
  return { ok: r.code === 0, text: r.text };
}
// SIGN IN, from a sheet: what the sheet needs to show its three steps — the sign-in page to open,
// and the record its code is finished against. The finish is NOT here: it is the account sign-in's
// own verb (fleet_account_login_finish), behind the same fresh passkey it asks everywhere else.
//   A COLD CLAUDE GETS TIME. This asked five times, a second apart, and on "not asking" ended the
// pane and refused: a Claude that took longer than that to draw its first screen (a machine's first
// Claude, a cold disk, an update on first launch) could never be signed in from the app, since every
// Try again started it cold again. Now the pane is LOOKED AT until it asks for a sign-in, for up to
// SIGNIN_WAIT, and the sheet stays on "Getting Claude ready…" the whole time:
//   - asking (claudeSigninReason, Claude's own word that it has no account), the sign-in is started
//     in it, with the time that is left for its link to be drawn (startAccountLogin);
//   - the deadline passed on a pane that is STILL DRAWING (it changed within SCREEN_SETTLED, or has
//     drawn nothing at all yet) is left as it is: it is said as slow, and Try again goes on from
//     where it is instead of from a cold start;
//   - the deadline passed on a pane that has SETTLED on a screen that asks nothing a sign-in can
//     answer is ended (unless a code is being typed into it), so Try again starts one that can, and
//     the screen is described (screenSaid) in the refusal and its audit row.
//   fleet-companion's own wait is for a composer, and a Claude stopped on a sign-in screen draws
// none: its "showed no prompt" over a pane still up is not a failed start, so the pane, not its exit,
// says whether Claude came up.
//   EVERY REFUSAL SAYS WHICH IT IS, as `reason` beside its text, for the sheet's words: no-start
// (Claude did not come up, or closed), other-screen (it is up on a screen that is no sign-in), slow
// (it did not get there in time), elsewhere (a code is being sent into it from another screen).
//   NOT SIGNED OUT IS NOT "NOT KNOWN". Claude's `auth status` answering nothing (null) is not read as
// signed out: nothing is typed into the pane unless the pane itself says it has no account, and a
// signed-in Claude's first screen says nothing of the kind (claude-signed-in-start-2.1.332-*).
//   ONE AT A TIME. A second sheet (another tab, the phone) waits for the first's answer and gets the
// same sign-in, rather than typing /login into a pane the first is reading.
export const SIGNIN_WAIT = 45000;
//   AGAIN IS ASKED FOR IN SO MANY WORDS (`again`): without them the answer to a Claude that is signed in is
// that it is, as it always was. One that is asked for while the other kind is starting waits for it, since
// that one may end in "signed in", which answers nothing here.
let signinOpening = null, openingAgain = false;
export function openSignin(opts = {}) {
  if (signinOpening) {
    if (!opts.again || openingAgain) return signinOpening;
    const next = () => openSignin(opts);
    return signinOpening.then(next, next);
  }
  const p = openSigninOnce(opts);
  signinOpening = p; openingAgain = !!opts.again;
  const clear = () => { if (signinOpening === p) { signinOpening = null; openingAgain = false; } };
  p.then(clear, clear);
  return p;
}
const refuse = (reason, text, screen = '') => Object.assign(new Error(`${text}${screen ? `. Claude is showing: ${screen}` : ''}`),
  { status: 409, json: { reason, ...(screen ? { screen } : {}) } });
async function openSigninOnce({ again = false, account = claudeAccount, login = startAccountLogin, pane = signinPaneUp, wait = 500, end = stopSession,
  deadline = SIGNIN_WAIT, project = null, plain = process.platform === 'darwin' ? plainClaudeSignedIn : null } = {}) {
  const t = project || await ensureProject();
  if (!again && (await account(t, { fresh: true })).signedIn === true) return { signedIn: true };
  const other = plain && !again ? Promise.resolve(plain(t)).catch(() => false) : Promise.resolve(false);
  const until = Date.now() + deadline;
  const up = await pane(t);
  const alive = () => paneSince(t, SIGNIN_PANE) != null && !fs.existsSync(path.join(t.fleetDir, `${t.sock}.${SIGNIN_PANE}.exited`));
  const lastSaid = (text) => scrub(String(text || 'it did not answer').trim().split('\n').pop());
  if (!up.ok && !alive()) throw refuse('no-start', `Claude did not open for the sign-in: ${lastSaid(up.text)}`);
  // Unmarked, the keeper would end it for the sign-in that is there: said now, rather than under a pasted code.
  if (again && !markAgain(t, true)) throw refuse('no-start', 'Claude opened for the sign-in, and its pane could not be marked');
  let seen = null, since = Date.now(), r = null;
  for (;;) {
    if (!alive()) {
      const tail = tailOf(t, SIGNIN_PANE);
      throw refuse('no-start', `Claude closed before its sign-in${tail.length ? `: ${tail.at(-1)}` : ''}`);
    }
    let text = null;
    try { text = accountPane(t.sock, SIGNIN_PANE, t.fleetDir); }
    catch (e) { if (/being submitted/.test(e.message || '')) throw refuse('elsewhere', 'a code is being sent into Claude\'s sign-in from another screen'); }
    if (text != null && text !== seen) { seen = text; since = Date.now(); }
    if (text != null && (claudeSigninReason(text) || (again && atPrompt(text)))) {
      r = await login([t], { project: t.name, session: SIGNIN_PANE, sock: t.sock }, { wait: Math.max(5000, until - Date.now()), again });
      if (r.json.ok) break;
      if (r.json.reason === 'elsewhere') throw refuse('elsewhere', r.json.text);
      // Its own deadline spent with no link drawn: where it stopped is its answer, and how long it
      // has been there says whether it is still on its way.
      if (r.json.reason === 'no-link') {
        try { seen = accountPane(t.sock, SIGNIN_PANE, t.fleetDir); } catch {}
        since = Date.now() - (Number(r.json.settled) || 0);
      }
    }
    if (Date.now() >= until) break;
    await new Promise(res => setTimeout(res, wait));
  }
  if (!r || !r.json.ok) {
    // Signed in meanwhile (another tab finished first): nothing is asked any more, and that is done.
    if (!again && (await account(t, { fresh: true })).signedIn === true) return { signedIn: true };
    let text = null;
    try { text = accountPane(t.sock, SIGNIN_PANE, t.fleetDir); } catch {}
    const screen = text != null ? screenSaid(text) : (r?.json.screen || '');
    const blank = text != null && !text.trim();
    const drawing = blank || Date.now() - since < SCREEN_SETTLED || (r?.json.reason === 'busy');
    if (drawing) throw refuse('slow', `Claude did not reach its sign-in in ${Math.round(deadline / 1000)} s and is still starting`, blank ? '' : screen);
    // Settled on a screen that asks nothing a sign-in can answer: stopped on some other screen. It is
    // ended, unless a code is being typed into it, so the sheet's Try again starts a pane that can
    // sign in rather than asking the same stuck one again until SIGNIN_PANE_MAX (an install from
    // before the pane went without bypass left one on Claude's consent screen, and this is its way out).
    if (!accountPanePrivate(t.fleetDir, t.sock, SIGNIN_PANE)) await end(t, SIGNIN_PANE);
    throw refuse('other-screen', r?.json.reason === 'no-link' ? 'Claude did not show its sign-in link' : 'Claude is up, but not on a sign-in screen', screen);
  }
  const rec = JSON.parse(fs.readFileSync(path.join(t.cfg, 'fleet', 'logins', `${r.json.id}.json`), 'utf8'));
  return { signedIn: false, id: rec.id, url: rec.authorize, expires: rec.expires, project: t.name, session: SIGNIN_PANE,
    ...((await other) === true ? { otherSignin: true } : {}), ...(again ? { renewed: renewedAt } : {}) };
}
// What the sheet and the first open read: signed in or not (or unknown), and who waits for it.
//   `ranOut`: a ghost's last answer was that the sign-in ran out, whatever Claude says of itself, so nothing
// says "connected" over a ghost that cannot work. Not while the keeper is only getting round to starting one
// again after a sign-in: signed in, and written down as waiting, is that.
//   `renewed`: when a sign-in made again last ended signed in. The sheet that made it was told what that was as it
// opened (openSigninOnce), and waits for it to change.
function ranOutNow(t) {
  if (!t) return [];
  // One that was seen since is looked at now: what was read before it is not an answer about it.
  if (ranRead.sock === t.sock && Date.now() - ranRead.at < RAN_KEPT && seenRanOut().every(s => ranRead.slugs.includes(s))) return ranRead.slugs;
  const up = new Set((tmuxRows(t, ['list-sessions', '-F', '#{session_name}']) || []).map(([n]) => n));
  const slugs = list().filter(a => !a.signin && up.has(a.slug) && signinOnPane(t, a.slug) === RAN_OUT).map(a => a.slug);
  for (const s of slugs) sawRanOut(s);
  ranRead = { at: Date.now(), sock: t.sock, slugs };
  return slugs;
}
async function claudeView({ account = claudeAccount, fresh = false, serialize = (fn) => fn(), audit = () => {} } = {}) {
  const t = projectOrNull(), pane = t ? signinPane(t) : null;
  if (pane?.again) await signinTaken(t, { serialize, audit });
  const { signedIn } = await account(t, { fresh });
  const now = ranOutNow(t), all = list(), held = !!(pane?.again && signinPane(t));
  const ranOut = all.some(a => (a.signin ? a.signin.ran && (signedIn !== true || held) : now.includes(a.slug)));
  return { signedIn, waiting: all.filter(a => a.signin || now.includes(a.slug)).map(a => ({ slug: a.slug, name: a.name })),
    ...(ranOut ? { ranOut } : {}), ...(renewedAt ? { renewed: renewedAt } : {}) };
}
// ── RESTART TO LOAD A CHANGE ─────────────────────────────────────────────────────────────────
// SOME SETTINGS REACH A GHOST ONLY THROUGH A NEW SESSION. Use the screen's tools are an MCP server
// (.mcp.json, guardSettings), which Claude Code connects when it starts; and CLAUDE.md, where its
// name, its role and whether it is the principal are written, is read once, at startup too.
// Measured on 2.1.336 with a real claude: CLAUDE.md rewritten mid-session, the session went on
// answering from the copy it started with, and saw the new one only as a note that the file had
// changed. Turning Use the screen on said "from its next start", and nothing ever started it
// again: the switch was on, its .mcp.json was written, and the ghost had no screen tools, so it
// tried to do the job another way. Nobody using a ghost should have to know there is such a thing
// as a start.
//   So a change of that kind, made while the ghost's session is up, ASKS FOR A RESTART (askReload)
// and the keeper makes it: on the SAME CONVERSATION (--resume, the folder's own, as after a
// machine restart), so the chat and what the ghost remembers are the same before and after;
//   - NEVER MID-TURN. It waits until the pane has read idle on RELOAD_IDLE looks in a row, one
//     keeper tick apart: no spinner (fleet-agent busy), no dialog (fleet-agent blocked) and
//     nothing typed in its box, which is also where a message being pasted shows. A turn's first
//     second can read idle before its spinner is drawn, which is why one look is not enough;
//   - NOTHING SENT MEANWHILE IS LOST. From the ask until the new session is up there is a
//     <sock>.<slot>.reload marker, which bin/fleet-send honours: a prompt is queued, never typed
//     into the session about to go, and the queue is not drained into it. The keeper drains it
//     once the new session is at its prompt. The marker is touched on every tick that waits, so
//     one left by a daemon that died is stale within minutes and fleet-send stops honouring it;
//   - A GHOST THAT IS NOT UP IS NOT RESTARTED: asleep, stopped or dead, its next start (a wake,
//     the owner's Start, the keeper) reads the files as they are now;
//   - A CHANGE THAT TAKES EFFECT ON THE NEXT CALL asks for nothing: Use this computer turned on,
//     the Ask me first switches, rules and allows are read by the guard on every call, a heartbeat
//     and a routine are automations, and a skill is picked up by the session that is running;
//   - USE THIS COMPUTER TURNED OFF is read on the next call too, but what the ghost started while it
//     was on is not: its browser tool, and whatever the session runs. The restart ends the browser
//     as Use a browser off does, and the restarted tool binds its control socket anew, which is what
//     lets a password or a code be filled again (computerHeld). Another ghost's switch going off
//     asks the same restart of every ghost with a socket: theirs may have been listened at too;
//   - with the keeper switched off (CLAUDE_FLEET_GHOSTS_KEEP=off) nothing restarts a ghost on its
//     own, by that switch's definition, and the change waits for its next start as it did.
// Each restart is an audit row, by the keeper, naming what it loaded.
export const RELOAD_WHY = ['screen', 'browser', 'name', 'role', 'principal', 'computer', 'language', 'steps', 'lessons'];
export const RELOAD_IDLE = 2;
export const reloadFile = (t, slug) => path.join(t.fleetDir, `${t.sock}.${slug}.reload`);
const quiet = new Map();             // `${sock}\0${slug}` -> idle looks in a row while a restart waits
function touchReload(t, slug, why) { fs.mkdirSync(t.fleetDir, { recursive: true }); writeAtomic(reloadFile(t, slug), `${why.join(' ')}\n`); }
function clearReload(t, a) {
  if (readMeta(dirOf(a.slug))?.reload) update(a, { reload: null });
  fs.rmSync(reloadFile(t, a.slug), { force: true });
  quiet.delete(`${t.sock}\0${a.slug}`);
}
// 'restarting' (asked: the keeper restarts it), 'not running' (its next start reads the change) or
// 'not kept' (the keeper is off, or tmux did not answer: its next start, as it always was).
function askReload(t, a, why) {
  if (!t || !keeping()) return 'not kept';
  const rows = tmuxRows(t, ['list-sessions', '-F', '#{session_name}\t#{session_id}']);
  if (!rows) return 'not kept';
  if (lifeOf(t, a.slug, new Map(rows.map(([n, id]) => [n, id]))).state !== 'up') return 'not running';
  const r = reloadOf(readMeta(dirOf(a.slug))?.reload);
  const next = { at: r ? r.at : nowS(), why: [...new Set([...(r ? r.why : []), why])], n: (r ? r.n : 0) + 1, go: r ? r.go : 0 };
  update(a, { reload: next });
  touchReload(t, a.slug, next.why);
  return 'restarting';
}
// What a restart loaded, for its audit row.
function reloadWords(why, a) {
  return why.map(w => w === 'screen' ? `Use the screen ${usesScreen(a) ? 'on' : 'off'}` : w === 'browser' ? `Use a browser ${usesBrowser(a) ? 'on' : 'off'}`
    : w === 'computer' ? `Use this computer ${usesComputer(a) ? 'on' : 'off'}`
    : w === 'language' ? 'the language it answers in'
    : w === 'steps' ? 'watching a page while the owner does a step'
    : w === 'lessons' ? 'what the owner taught it'
    : w === 'principal' ? (a.principal ? 'it is the principal' : 'it is no longer the principal') : `its new ${w}`).join(', ');
}
// THE BOX IS READ BY lib/input-state.sh, NOT BY A COPY OF IT. This file had its own reader over
// `capture-pane -p`, which drops attributes, so the dim `Try "…"` an untouched session shows in
// its empty box read as typed words: the look was never idle, the restart waited for idle looks
// that could not come, and every message queued behind the restart marker waited with it. The
// shell reader already reads the pane with attributes and drops dim runs (lib/undim.awk), so
// the look asks it: 0 empty, 1 typed, 2 no box found.
const INPUT_STATE = path.join(ROOT, 'lib', 'input-state.sh');
const UNDIM = path.join(ROOT, 'lib', 'undim.awk');
export function boxState(sock, id, { script = INPUT_STATE, undim = UNDIM } = {}) {
  try {
    execFileSync('bash', ['-c', '. "$1" && _input_state "$2" "$3"', 'x', script, sock, id],
      { env: { ...process.env, CF_UNDIM: undim }, timeout: 5000, stdio: ['ignore', 'ignore', 'ignore'] });
    return 0;
  } catch (e) { return typeof e.status === 'number' ? e.status : 2; }
}
// ONE LOOK at a pane a restart waits on. "Cannot tell" from the detectors is idle, as everywhere a
// session is waited on (lib/session-idle.sh); a box that cannot be found is too, since busy and
// blocked are what say a turn is running. Only words in the box hold it on their own.
export async function idleLook(t, slug) {
  const env = fleetEnv(t);
  if ((await run(path.join(BIN, 'fleet-agent'), ['busy', slug, '-s', t.sock], env)).code === 0) return false;
  if ((await run(path.join(BIN, 'fleet-agent'), ['blocked', slug, '-s', t.sock], env)).code === 0) return false;
  // By its session's id, as every other read here: a bare name is a prefix to tmux.
  const id = new Map((tmuxRows(t, ['list-sessions', '-F', '#{session_name}\t#{session_id}']) || []).map(([n, x]) => [n, x])).get(slug);
  if (!id) return false;
  return boxState(t.sock, id) !== 1;
}
// What was queued for it meanwhile, delivered to the new session: fleet-send's own drain, which
// answers 3 while the pane still reads busy (a new session can be drawing its first frames).
async function drainQueue(t, slug) {
  for (let i = 0; i < 30; i++) {
    const r = await run(path.join(BIN, 'fleet-send'), ['-s', t.sock, '--dequeue', slug], fleetEnv(t));
    if (r.code !== 3) return r;
    await new Promise(res => setTimeout(res, 1000));
  }
  return { code: 3, text: 'still busy' };
}

// WHAT IT WAS MADE TO HELP WITH, held while Claude had no account (setup) and said once it is up
// signed in: fleet-send's own path, as the first message after setup is, and the owner's words (--owner)
// as that one is.
export async function sendHeldRole(t, slug) {
  const a = list().find(x => x.slug === slug), role = a && a.setup && a.setup.role;
  if (!role) return { code: 0 };
  return run(path.join(BIN, 'fleet-send'), ['-s', t.sock, '--owner', '--', slug, role], fleetEnv(t));
}
export async function keep({ start = startSession, prepare = prepareStart, audit = () => {}, now = nowS, signin = signinOnPane,
                             room = (t) => capacity(t, { fresh: true, cap: false }), serialize = (fn) => fn(),
                             look = idleLook, drain = drainQueue, account = claudeAccount, say = sendHeldRole, opens = opensOn,
                             end = stopSession } = {}) {
  if (deciding) return [];
  deciding = true;
  let plan, t;
  try {
    // The looks are taken OUTSIDE the queue: each is a few processes, and the queue is where the
    // owner's taps wait. Only ghosts whose restart is waiting are looked at.
    t = projectOrNull();
    const looks = new Map();
    for (const a of t ? list().filter(x => x.reload && !starting.has(`${t.sock}\0${x.slug}`)) : []) {
      try { looks.set(a.slug, await look(t, a.slug)); } catch { looks.set(a.slug, false); }
    }
    // CLAUDE ON THIS MACHINE, read outside the queue too, and only while something waits on it: a
    // ghost that needs a sign-in, or the sign-in's own pane.
    let pane = t ? signinPane(t) : null;
    // One made AGAIN ends by its own words, and until then no ghost is stopped for it: what Claude says of
    // itself is about the sign-in that was there before (signinPane).
    let held = !!t && (openingAgain || !!pane?.again);
    if (pane?.again && await signinTaken(t, { audit, serialize, signin, end })) { pane = null; held = openingAgain; }
    const since = pane ? pane.since : null;
    let signedIn = null;
    if (t && (since != null || list().some(x => x.signin))) { try { signedIn = (await account(t)).signedIn; } catch {} }
    // ITS PANE GOES once Claude reads signed in, never while a code is being typed into it (the
    // finish's privacy mark), and after SIGNIN_PANE_MAX whatever it shows.
    const late = since != null && nowS() - since > SIGNIN_PANE_MAX;
    if (since != null && ((signedIn === true && !held && !accountPanePrivate(t.fleetDir, t.sock, SIGNIN_PANE)) || late)) {
      const s = await end(t, SIGNIN_PANE), done = signedIn === true && !held;
      audit({ verb: 'ghost_signin', subject: SIGNIN_PANE, ok: s.ok, output: done ? 'Claude is signed in: the sign-in\'s pane is ended' : 'the sign-in\'s pane was left unfinished: ended' });
      // The ghosts it ran out on, which nobody may have read since: written down now, and started again below.
      if (done) await serialize(async () => noteRanOut(t, signin));
      if (late) held = openingAgain;
    }
    plan = await serialize(() => decide({ prepare, audit, now, signin, room, looks, opens, signedIn: held ? null : signedIn }));
  }
  finally { deciding = false; }
  const held = async (tt, d) => {
    if (!d.role) { if (d.opened || (d.signedIn && d.started !== false)) await serialize(async () => begun(d.slug)); return; }
    const s = await say(tt, d.slug);
    if (s.code === 0) await serialize(async () => begun(d.slug));
    audit({ verb: d.opened ? 'ghost_start' : 'ghost_signin', subject: d.slug, ok: s.code === 0, output: s.code === 0 ? `what it was made to help with, held while Claude ${d.opened ? 'asked its owner something first' : 'had no account'}, is sent`
      : `what it was made to help with was not sent: ${scrub(s.text || 'no answer')}` });
  };
  if (!plan || !plan.go) {
    for (const d of plan ? plan.did : []) if (t) await held(t, d);
    return plan ? plan.did : [];
  }
  const go = plan.go;
  starting.add(go.key);
  let r, out;
  try { r = await start(go.t, go.slug, { resume: true, prepared: true }); }
  catch (e) { r = { ok: false, text: String(e && e.message || e) }; }
  try { out = await serialize(() => (go.reload ? settleReload : go.signin ? settleSignin : settle)(go, r, { audit, signin, opens })); }
  finally { starting.delete(go.key); }
  if (go.reload && out.some(x => x.drain)) await drain(go.t, go.slug);
  for (const d of [...plan.did, ...out]) await held(go.t, d);
  return [...plan.did, ...out];
}
// A START AFTER THE SIGN-IN: up and no longer asking is the ghost back at work, said once, and no
// strike either way. Still asking is waiting again, as it was.
//   Up on a question of Claude's own is no failed start, whoever made it (CLAUDE'S OWN QUESTION), nor is one
// its owner ended there.
function declined(a, o, audit, role = false) {
  opened(a, o, 'declined', role);
  update(a, { restarts: [], crashed: null });
  audit({ verb: 'ghost_start', subject: a.slug, ok: false, output: `its owner's answer to Claude's own question (${o.shut}) ended it: stopped, and started again by them alone` });
  return { slug: a.slug, declined: true };
}
function waitsOpening(go, a, r, opens, audit, by, role = false) {
  const o = opensAfter(go.t, a.slug, r, opens);
  if (o?.shut) return [declined(a, o, audit, role)];
  if (!o?.asks) return null;
  opened(a, o, by, role);
  audit({ verb: 'ghost_start', subject: a.slug, ok: false, output: `it waits for its owner's answer to Claude's own question (${o.asks}) before it starts: not counted as a crash` });
  return [{ slug: a.slug, opening: o.asks }];
}
function settleSignin(go, r, { audit, signin, opens }) {
  const { t, key, slug, at } = go;
  down.delete(key);
  const a = list().find(x => x.slug === slug);
  if (!a) return [];
  const asks = signin(t, slug);
  if (asks) {
    update(a, { signin: { at, why: asks, ...(go.signin.role ? { role: true } : {}) } });
    audit({ verb: 'ghost_signin', subject: slug, ok: false, output: `${asks}: started again after Claude was signed in, and still asking` });
    return [{ slug, signin: asks }];
  }
  const q = r.ok ? null : waitsOpening(go, a, r, opens, audit, 'signin', go.signin.role);
  if (q) return q;
  if (!r.ok) {
    audit({ verb: 'ghost_signin', subject: slug, ok: false, output: `Claude is signed in, but it did not start: ${scrub(r.text || 'no answer')}` });
    return [{ slug, signedIn: true, started: false }];
  }
  update(a, { run: { want: true, at: nowS(), by: 'signin' } });
  fs.rmSync(stoppedFile(t, slug), { force: true });
  audit({ verb: 'ghost_signin', subject: slug, ok: true, output: 'Claude is signed in on this machine: started again on its own conversation' });
  return [{ slug, signedIn: true, started: true, ...(go.signin.role ? { role: true } : {}) }];
}
// IN THE QUEUE: what each ghost needs, every write that follows from it, and at most one start
// handed back to be made outside it.
function decide({ prepare, audit, now, signin, room, looks = new Map(), opens = opensOn, signedIn = null }) {
  const t = projectOrNull();
  if (!t) return null;
  const rows = tmuxRows(t, ['list-sessions', '-F', '#{session_name}\t#{session_id}']);
  if (!rows) return null;                                 // tmux did not answer: decide nothing
  const sessions = new Map(rows.map(([n, id]) => [n, id]));
  const did = [];
  const at = now();
  // UP, AND ITS SIGN-IN RAN OUT, as whoever read its pane said (sawRanOut): read once more, and written down.
  if (ranSeen.size) for (const d of noteRanOut(t, signin, new Set(ranSeen.keys()))) {
    audit({ verb: 'ghost_signin', subject: d.slug, ok: false, output: `${d.signin}: it cannot answer until Claude is signed in again` });
    did.push(d);
  }
  for (const a of list()) {
    if (a.setup && a.setup.step !== 'done') continue;    // being introduced: no session yet, by design
    const key = `${t.sock}\0${a.slug}`;
    if (starting.has(key)) continue;                     // its start is out: it is neither up nor dead yet
    const life = lifeOf(t, a.slug, sessions);
    // THE LANGUAGE RULE IT WAS GIVEN IS AN OLDER ONE (M.oldTalk): its CLAUDE.md is written again, once,
    // since that ends the match, and a session that is up restarts to read it, as for a new role. A
    // folder that cannot be written is left for its next start, which says so (prepareStart).
    if (M.oldTalk(claudeMdOf(a))) {
      try { rewriteClaudeMd(a); askReload(t, a, 'language'); did.push({ slug: a.slug, language: true }); continue; } catch {}
    }
    // The same for one told nothing of a step that is the owner's (M.oldSteps): its session has neither
    // the words nor, until it starts again, the tool.
    if (M.oldSteps(claudeMdOf(a))) {
      try { rewriteClaudeMd(a); askReload(t, a, 'steps'); did.push({ slug: a.slug, steps: true }); continue; } catch {}
    }
    // And for one told that what pays is not asked first (M.oldPays), which it is.
    if (M.oldPays(claudeMdOf(a))) {
      try { rewriteClaudeMd(a); askReload(t, a, 'computer'); did.push({ slug: a.slug, pays: true }); continue; } catch {}
    }
    // And for one whose screen tool does not read what the window shows before it presses Confirm (M.oldSums).
    if (M.oldSums(claudeMdOf(a))) {
      try { rewriteClaudeMd(a); askReload(t, a, 'screen'); did.push({ slug: a.slug, sums: true }); continue; } catch {}
    }
    // And for one whose Skip permissions did not reach its own browser yet (M.oldSkips).
    if (M.oldSkips(claudeMdOf(a))) {
      try { rewriteClaudeMd(a); askReload(t, a, 'computer'); did.push({ slug: a.slug, skips: true }); continue; } catch {}
    }
    // A RESTART ASKED FOR (RESTART TO LOAD A CHANGE): made once the turn is over, and dropped when
    // the session is no longer up, since whatever starts it next reads the change.
    if (a.reload) {
      if (life.state !== 'up') {
        clearReload(t, a);
        did.push({ slug: a.slug, reload: 'dropped' });
      } else if (a.reload.why.every(w => w === 'lessons') && !a.reload.go && (waitsOnOwner(a) || looks.get(a.slug) === false)) {
        // A turn began, or something of its came to wait on the owner, after the restart was asked for: it may
        // have a page open by now, and a lesson is no reason to start it again under that. Asked for again
        // later, with every question asked again (learnTick).
        clearReload(t, a);
        try { const s = LN.readState(dirOf(a.slug)); if (s && !s.broken) LN.writeState(dirOf(a.slug), { ...s, load: s.load || 'night' }); } catch {}
        did.push({ slug: a.slug, reload: 'later' });
      } else {
        touchReload(t, a.slug, a.reload.why);
        const n = looks.get(a.slug) === true ? (quiet.get(key) || 0) + 1 : 0;
        quiet.set(key, n);
        if (n >= RELOAD_IDLE) {
          quiet.delete(key);
          update(a, { reload: { ...a.reload, go: nowS() } });
          killHeld(t, sessions.get(a.slug), a.slug);
          prepare(t, a.slug);
          return { did, go: { t, key, slug: a.slug, at, wall: nowS(), reload: { why: a.reload.why, n: a.reload.n, asked: a.reload.at } } };
        }
      }
    }
    // CLAUDE'S OWN QUESTION (above): read while one waits, and off every pane held after its Claude ended.
    const o = (a.opening && life.state === 'up') || life.held ? opens(t, a.slug) : null;
    if (life.state === 'dead' && o?.shut) {
      killHeld(t, life.held, a.slug);
      down.delete(key);
      // The start it was given to has written it down already, when its pane was held: said once.
      if (a.opening?.state !== 'no' || a.run?.want !== false) did.push(declined(a, o, audit));
      continue;
    }
    if (a.opening && life.state === 'up') {
      if (o?.asks) { if (a.opening.state !== 'asking' || a.opening.why !== o.asks) opened(a, o, 'seen'); continue; }
      const asks = o ? signin(t, a.slug) : null;
      if (!o || (!asks && !o.ready)) continue;          // not read, or answered and still drawing: the next look
      const role = a.opening.role ? { role: true } : {};
      down.delete(key);
      update(a, { opening: null, run: { want: true, at: nowS(), by: 'owner' }, ...(asks ? { signin: { at, why: asks, ...role } } : {}) });
      audit({ verb: 'ghost_start', subject: a.slug, ok: !asks, output: `Claude's own question is answered: ${asks ? `${asks}, before it can work` : 'it is at its prompt'}` });
      did.push({ slug: a.slug, ...(asks ? { signin: asks } : { opened: true, ...role }) });
      continue;
    }
    // SIGNED IN ON THIS MACHINE, and not in its own pane: the sign-in sheet's pane (SIGNIN_PANE),
    // or another session's. A ghost whose pane still asks once Claude reads signed in (a picker
    // nobody answered, a footer drawn before the account existed), or whose session is gone, is
    // started again, by itself, on its own conversation — what the owner's Start would have done,
    // without anyone having to know to press it. One that signed in in its own pane stops asking,
    // and is kept again below, as it always was. A ghost the owner stopped stays stopped.
    if (a.signin && signedIn === true && life.state !== 'asleep') {
      const asks = life.state === 'up' || life.held ? signin(t, a.slug) : null;
      if (life.state === 'dead' && (!a.run || !a.run.want)) {
        update(a, { signin: null });
        did.push({ slug: a.slug, signedIn: true });
        continue;
      }
      if (life.state === 'dead' || asks) {
        if (life.state === 'dead' && !room(t).ok) continue;   // the memory rule below, said there
        if (sessions.has(a.slug)) killHeld(t, sessions.get(a.slug), a.slug);
        update(a, { signin: null, waiting: null });
        prepare(t, a.slug);
        return { did, go: { t, key, slug: a.slug, at, wall: nowS(), signin: { role: !!a.signin.role } } };
      }
    }
    if (life.state !== 'dead') {
      down.delete(key);
      // Running with no record, or started some other way after a stop (a wake, a reopen, the
      // command line): it is meant to run now. A tie with the stop's own second goes to the stop.
      // Started outside Ghosts, it had no start of ours to read (began), so its pane is read here, once.
      if (life.state === 'up' && (!a.run || !a.run.want) && markerAt(stoppedFile(t, a.slug)) < nowS()) {
        update(a, { run: { want: true, at: nowS(), by: 'seen' } });
        const asks = a.signin ? null : signin(t, a.slug);
        if (asks) {
          update(a, { signin: { at, why: asks } });
          audit({ verb: 'ghost_signin', subject: a.slug, ok: false, output: `${asks}: found running with no account here, so it is not kept as working` });
          did.push({ slug: a.slug, signin: asks });
          continue;
        }
        const first = opens(t, a.slug);
        if (first?.asks) { opened(a, first, 'seen'); did.push({ slug: a.slug, opening: first.asks }); continue; }
      }
      if (life.state === 'up' && a.waiting) update(a, { waiting: null });
      // SIGNED IN: the pane it was left on no longer asks. Only a ghost waiting for one is read.
      if (life.state === 'up' && a.signin && !signin(t, a.slug)) {
        update(a, { signin: null });
        audit({ verb: 'ghost_signin', subject: a.slug, ok: true, output: 'signed in: kept again' });
        did.push({ slug: a.slug, signedIn: true, ...(a.signin.role ? { role: true } : {}) });
      }
      continue;
    }
    if (!a.run || !a.run.want) { down.delete(key); continue; }
    const stopped = markerAt(stoppedFile(t, a.slug));
    if (stopped && stopped >= (a.run.at || 0)) {
      update(a, { run: { want: false, at: stopped, by: 'stop' }, waiting: null, watch: null, ...(a.opening ? { opening: { ...a.opening, state: 'no' } } : {}) });
      down.delete(key);
      did.push({ slug: a.slug, kept: 'stopped' });
      continue;
    }
    if (a.crashed || a.signin) continue;                 // each waits for the owner, not for a restart
    // A held pane that asks for a sign-in: the agent is not crashing, it has no account here.
    const asks = life.held ? signin(t, a.slug) : null;
    if (asks) {
      update(a, { signin: { at, why: asks }, waiting: null });
      audit({ verb: 'ghost_signin', subject: a.slug, ok: false, output: `${asks}: not restarted, and not counted as a crash` });
      down.delete(key);
      did.push({ slug: a.slug, signin: asks });
      continue;
    }
    if (!down.has(key)) down.set(key, at);
    const tries = a.restarts.filter(r => at - r.at < WINDOW);
    if (tries.length >= BACKOFF.length) {
      const tail = life.held ? tailOf(t, life.held) : (tries.at(-1)?.tail || []);
      if (life.held) killHeld(t, life.held, a.slug);
      update(a, { crashed: { at, n: tries.length, tail: tail.length ? tail : (tries.at(-1)?.text ? [scrub(tries.at(-1).text)] : []) }, waiting: null });
      audit({ verb: 'ghost_crashed', subject: a.slug, ok: false, output: `crashed ${tries.length} times in ${WINDOW / 60} minutes: left stopped for the owner` });
      down.delete(key);
      did.push({ slug: a.slug, crashed: tries.length });
      continue;
    }
    if (at - down.get(key) < BACKOFF[tries.length]) continue;
    const c = room(t);
    if (!c.ok) {
      if (!a.waiting) {
        const w = C.fullWords(c);
        update(a, { waiting: { at, why: c.why, en: w.en, es: w.es } });
        audit({ verb: 'ghost_restart', subject: a.slug, ok: false, output: `waiting for memory, not restarted: ${w.en}` });
        did.push({ slug: a.slug, waiting: c.why });
      }
      continue;
    }
    // A START STILL OUT has not taken its memory yet (its Claude is still loading), so the read
    // above counts that memory as free: this one goes only if it fits beside every start that is
    // out, by the same estimate. Otherwise it waits for them to answer, and writes nothing: it is
    // coming back, as its card says, as soon as the memory read is a true one again.
    if (starting.size && c.known && c.left < c.estimate * (starting.size + 1)) continue;
    const why = life.held ? 'exited' : 'gone';
    const tail = life.held ? tailOf(t, life.held) : [];
    if (life.held) killHeld(t, life.held, a.slug);
    prepare(t, a.slug);
    // `wall` is when it was handed out, on the wall clock fleet-stop's file is stamped by: a stop
    // made while the start is out is newer than it (settle).
    return { did, go: { t, key, slug: a.slug, at, wall: nowS(), why, tail, tries } };
  }
  return { did, go: null };
}
// IN THE QUEUE again, once the start has answered: what it came to, written down.
function settle(go, r, { audit, signin, opens }) {
  const { t, key, slug, at, wall, why, tail, tries } = go;
  down.delete(key);
  const a = list().find(x => x.slug === slug);
  if (!a) return [];                                      // removed while it was starting
  // Somebody else brought it back first (a wake, a reopen): it is up, and nothing failed.
  if (!r.ok && /already running|is asleep/.test(r.text || '')) return [];
  // STOPPED WHILE IT STARTED: the owner's stop is newer than this start, and wins. What came up
  // is ended, and the next call reads the stop as a stop.
  if (markerAt(stoppedFile(t, slug)) >= wall) {
    if (r.ok) killHeld(t, `=${slug}`, slug);
    return [{ slug, kept: 'stopped' }];
  }
  // A start that came up on the sign-in screen is the same thing as a held pane asking for one:
  // no prompt, and no restart will ever bring one. Not a strike; its session stays where it is.
  // One that came up on a ready prompt with the signed-out footer is up, and can do nothing: the
  // same, and its session is where /login is typed.
  const asks = signin(t, slug);
  if (asks) {
    update(a, { signin: { at, why: asks }, waiting: null, ...(r.ok ? { run: { want: true, at: nowS(), by: 'restart' } } : {}) });
    if (r.ok) fs.rmSync(stoppedFile(t, slug), { force: true });
    audit({ verb: 'ghost_signin', subject: slug, ok: false, output: `${asks}: its restart came up ${r.ok ? 'signed out' : 'asking for it'}, so it is not counted as a crash` });
    return [{ slug, signin: asks }];
  }
  const q = r.ok ? null : waitsOpening(go, a, r, opens, audit, 'restart');
  if (q) return q;
  // run.at is the wall clock, not `now`: it is weighed against fleet-stop's file, whose time is
  // the file system's. `now` paces the backoff and nothing else.
  update(a, { restarts: [...tries, { at, why, ok: r.ok, text: scrub(r.text || ''), tail }].slice(-BACKOFF.length), waiting: null,
              run: { want: true, at: r.ok ? nowS() : a.run.at, by: r.ok ? 'restart' : a.run.by } });
  if (r.ok) fs.rmSync(stoppedFile(t, slug), { force: true });
  audit({ verb: 'ghost_restart', subject: slug, ok: r.ok,
          output: `${why === 'exited' ? 'its agent exited' : 'its session was gone'}; restart ${tries.length + 1} of ${BACKOFF.length}: ${r.ok ? 'back on its own conversation' : r.text || 'it did not start'}` });
  return [{ slug, restarted: r.ok, why, n: tries.length + 1 }];
}

// IN THE QUEUE, once a restart to load a change has answered. Its marker goes, and what was
// queued meanwhile is drained (keep), unless the change was asked for AGAIN while it restarted:
// what came up may have read the files before that one landed, so it is restarted once more, and
// the marker stays until then.
function settleReload(go, r, { audit, signin, opens }) {
  const { t, slug, wall, at } = go;
  const a = list().find(x => x.slug === slug);
  if (!a) { fs.rmSync(reloadFile(t, slug), { force: true }); return []; }
  const what = reloadWords(go.reload.why, a);
  if (markerAt(stoppedFile(t, slug)) >= wall) {             // the owner's stop is newer, and wins
    if (r.ok) killHeld(t, `=${slug}`, slug);
    clearReload(t, a);
    return [{ slug, kept: 'stopped' }];
  }
  const up = r.ok || /already running/.test(r.text || '');
  const again = up && a.reload && a.reload.n > go.reload.n;
  if (again) update(a, { reload: { ...a.reload, go: 0 } });
  else {
    clearReload(t, a);
    if (up) update(a, { reloaded: [...a.reloaded, { at: go.reload.asked || at, why: go.reload.why }].slice(-8) });
  }
  const asks = signin(t, slug);
  if (asks) {
    update(a, { signin: { at, why: asks }, ...(r.ok ? { run: { want: true, at: nowS(), by: 'reload' } } : {}) });
    audit({ verb: 'ghost_signin', subject: slug, ok: false, output: `${asks}: its restart to load ${what} came up ${r.ok ? 'signed out' : 'asking for it'}` });
    return [{ slug, signin: asks, drain: !again }];
  }
  const q = r.ok ? null : waitsOpening(go, a, r, opens, audit, 'reload');
  if (q) return q;
  if (r.ok) update(a, { run: { want: true, at: nowS(), by: 'reload' } });
  audit({ verb: 'ghost_restart', subject: slug, ok: up,
          output: up ? `restarted on its own conversation to load ${what}${again ? ', and again for a change made meanwhile' : ''}`
            : `restarting to load ${what}, it did not come up: ${scrub(r.text || 'no prompt')}` });
  // Not up: its marker is gone, so nothing is held for it, and the keeper brings it back as a
  // ghost that died (decide), which reads the change too.
  return [{ slug, reloaded: up, why: go.reload.why, drain: up && !again }];
}

// ── the operations ───────────────────────────────────────────────────────────────────────────
export async function create(raw, { auto = null, client = null, caller = null, start = startSession, setup = false, first = false, roleOptional = setup } = {}) {
  const existing = named();
  needRoom(projectOrNull());
  const a = M.normalizeGhost(raw, existing, { roleOptional });
  if (a.heartbeat || a.routines.length) needAutomations(auto);
  const t = await ensureProject();
  // `first`: only while there is none. Asked here and not before the wait above, since from here to its folder
  // nothing else runs.
  if (first && list().length) throw fail(409, 'there is a ghost already');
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
  writeAtomic(path.join(dir, 'CLAUDE.md'), M.claudeMd({ ...a, principal: false, lang: ownerLang() }));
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
  const s = withSaid(t, a, start ? await start(t, a.slug) : { ok: true, text: 'not started' });
  if (start) began(t, a.slug, 'create', s);
  return { ghost: one(a.slug), project: t.name, started: s.ok, text: s.text, said: s.said, problems };
}

export async function edit(slug, patch, { auto = null, client = null, caller = null } = {}) {
  const a = one(slug), t = needProject();
  const next = { ...a, ...M.normalizeEdit(patch, a, named()) };
  update(a, { name: next.name, color: next.color, about: next.about, role: next.role });
  rewriteClaudeMd(next);
  if (next.principal && next.name !== a.name) markExempt(t, next);
  // Its name and its role are in its CLAUDE.md, which a running session does not read again
  // (RESTART TO LOAD A CHANGE). The line under its name is told by a note instead (aboutNote),
  // and a ghost writes that line itself on its first turn, so it restarts nothing.
  for (const w of ['name', 'role']) if (next[w] !== a[w]) askReload(t, next, w);
  if (!caller && next.about && next.about !== a.about) noteEdit(a, next.about);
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
    // Both may have found none, and then the second is refused, because by then there is one. That is the same answer:
    // "pick another name" on a first open was said to somebody who had picked nothing. Its name does not tell the two
    // apart: a session made a ghost in between takes one, and the second tab was then offered the next.
    const r = await create({ name: M.bornName(named()), color: M.nextColor(named()), role: '', principal: !have.length },
                           { auto, client, start: null, setup: true, first: body.new !== true })
      .catch((e) => { const first = body.new !== true && e.status === 409 ? list()[0] : null; if (!first) throw e; return { ghost: first, late: true }; });
    if (r.late) return { ghost: r.ghost, made: false, started: null };
    return { ghost: r.ghost, made: true, started: null };
  }
  const a = one(body.slug), s = a.setup;
  const ans = body.answer && typeof body.answer === 'object' ? body.answer : {};
  if (!s || s.step === 'done') throw fail(409, `${a.name} is already set up`);
  if (ans.step !== s.step) throw fail(409, `${a.name} is waiting for its ${s.step}, not its ${ans.step || 'nothing'}`);
  // Its last answer starts its session, so memory is asked before anything is written: refused,
  // the question stays where it was and the screen puts it back.
  if (s.step === 'role' && start) needRoom(projectOrNull(), { cap: false });   // counted when it was made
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
  update(one(a.slug), { setup: next.step === 'done' && start ? { ...next, begins: true } : next });
  const t = next.step === 'done' && start ? needProject() : null;
  const started = t ? withSaid(t, one(a.slug), await start(t, a.slug)) : null;
  const asks = t ? began(t, a.slug, 'create', started) : null;
  // WHAT IT WAS ASKED TO HELP WITH IS ALSO ITS FIRST MESSAGE. Kept only as its role, a request
  // typed there ("make a helper that reads this endpoint") was answered "Done. Just talk to me"
  // and nothing was done. Sent once its session is up (fleet-companion returns at its prompt),
  // through the composer's own send, so it is the owner's message like any other; the chat draws
  // it once, under the question (GhostChat hideMsg).
  //   NOT TO A CLAUDE WITH NO ACCOUNT. One that came up signed out answers it with "Not logged in"
  // and it is gone: held instead, beside the sign-in it waits for, and the keeper sends it once
  // the ghost is back up signed in (keep, sendHeldRole).
  //   NOR TO ONE THAT STANDS ON A QUESTION OF CLAUDE'S OWN, for as long as its owner takes: held the same way.
  if (asks && next.role) update(one(a.slug), { signin: { ...(one(a.slug).signin || { at: nowS(), why: asks }), role: true } });
  else if (t && next.role && one(a.slug).opening) update(one(a.slug), { opening: { ...one(a.slug).opening, role: true } });
  else if (started && started.ok && !asks) {
    const s = next.role && send ? await send(t, a.slug, next.role) : null;
    if (!s || s.ok !== false) begun(a.slug);
  }
  return { ghost: one(a.slug), made: false, started };
}

// ── a question for the owner, in a box in the ghost's chat ───────────────────────────────────
// The ghost asks (fleet-ghost ask, from its own session: `caller` says which one), the owner
// answers in the box, and the answer reaches the ghost as the owner's next message, through
// `send` — the composer's own fleet_send, so it is queued behind a running turn like any message.
// ONE WAITING QUESTION PER GHOST: the box is the bottom of its chat, and a second one would push
// the first off it. A ghost that asks again before an answer is told to wait.
//   AN OWNER ANSWERS IN THE CHAT TOO, and the box never knew: one question stayed open for good, and
// every later one was refused by it, so the ghost told its owner it could not ask. So a question the
// owner has written after no longer holds the next (`dealt`), and a ghost can take its own back
// (withdrawAsk). Either way the box closes as `withdrawn`, which is not an answer: nothing says the owner
// said yes to it, and none of its choices can be pressed again.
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
  // A BROWSER ASK (`fleet-ghost ask --browser`) is for the owner to take the ghost's browser (a
  // captcha, a step it cannot pass): its two choices are its own, and its Show the browser is the
  // owner's press (answerAsk).
  const browser = body.browser === true;
  if (browser && (label !== null || raw.length)) throw fail(400, `a browser ask has its own two choices, ${BROWSER_CHOICES.join(' and ')}, and is never for a key`);
  if (browser && !usesBrowser(a)) throw fail(409, 'Use a browser is off for you, so there is no browser to show: tell the owner in one line what you needed');
  const choices = browser ? [...BROWSER_CHOICES] : [...new Set(raw.map(c => String(c ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean))];
  if (choices.some(c => c.length > M.LIMITS.choice)) throw fail(400, `a choice is a few plain words, at most ${M.LIMITS.choice} characters`);
  if (choices.length > M.LIMITS.choices) throw fail(400, `at most ${M.LIMITS.choices} choices: ask about fewer things at once`);
  if (choices.length === 1) throw fail(400, 'one choice is not a choice: give two or more with --choice, or ask without any');
  if (label !== null && choices.length) throw fail(400, 'a key is typed, never picked: ask for it without choices');
  if (/(^|\s)(1[.)]|\(1\))\s.+\s(2[.)]|\(2\))\s/.test(q))
    throw fail(400, 'the question lists its own options: give each one as --choice "…" (a few plain words) and keep the question to one short line');
  const waiting = a.asks.find(x => !x.answered);
  const dealt = !!waiting && dealtWith(a, waiting);
  if (waiting && !dealt) throw fail(409, `the owner has not answered "${waiting.q}" yet: wait for it, it comes as their next message. If you no longer need it, take it back first: fleet-ghost ask --withdraw`);
  // Refused when asked, not after the owner has typed it: a ghost told now can say it cannot use
  // a key here, where one told later had the owner's key typed into a box for nothing. Keys are on
  // for every profile unless the owner turned them off for this one (lib/secrets.mjs).
  if (label) try { secrets.usableDir(t.fleetDir); }
  catch (e) {
    if (!e.keysOff) throw e;
    throw fail(409, `${secrets.KEYS_OFF}. Never ask for the key in the chat; tell the owner you cannot use one here`);
  }
  const x = { id: askId(), q, key: label ? { label, name: M.keyName(label) } : null, choices, at: nowS(), answered: null, said: null, ...(browser ? { browser: true } : {}) };
  update(a, { asks: [...a.asks.map(k => (dealt && k.id === waiting.id ? takenBack(k) : k)), x].slice(-M.LIMITS.asks) });
  return { ghost: a, ask: x, ...(dealt ? { closed: waiting } : {}) };
}
// The owner wrote to the ghost after it asked: dealt with in the chat, whatever its box says.
const dealtWith = (a, x) => Math.floor(W.ownerAt(dirOf(a.slug)) / 1000) > x.at;
// WHAT EVERY GHOST HERE WAITS ON ITS OWNER FOR, by id: the acts it was stopped at and the question it
// asked. For an alert on the owner's phone, sent from here or from a machine paired with this one, so
// nothing of what is asked is in it. Read off the ghosts' own files: no session is looked at.
//   Throws when the folder is there and cannot be read: list() is empty then, and no ghost is not the same
// as no request left open.
const readable = () => { try { fs.readdirSync(ghostsHome()); } catch (e) { if (e.code !== 'ENOENT') throw e; } };
export const openRequests = () => (readable(), list()).flatMap(a => [
  ...a.holds.filter(h => !h.state).map(h => ({ id: h.id, slug: a.slug, kind: 'hold', at: h.at })),
  ...a.asks.filter(x => !x.answered && !dealtWith(a, x)).map(x => ({ id: x.id, slug: a.slug, kind: 'ask', at: x.at }))]);
const takenBack = (x) => ({ ...x, answered: { kind: 'withdrawn', at: nowS() }, said: null });
// A ghost takes back the question it has open: its own, from its own session, and no other way in. The
// owner has Skip for theirs. It touches no box of the guard's (`holds`), which are the owner's to answer
// whatever the ghost now thinks. A key's box makes its request to the secret store only when it is
// answered (answerAsk), so one taken back leaves none waiting there, and a value typed into it as it
// closes is refused before it is kept.
export function withdrawAsk(body = {}, { caller = null } = {}) {
  const t = needProject();
  if (!caller || caller.sock !== t.sock) throw fail(403, 'only the ghost that asked takes its question back, from its own session');
  const a = one(caller.slot);
  const x = a.asks.find(k => !k.answered);
  if (!x) throw fail(409, 'you have no question open');
  update(a, { asks: a.asks.map(k => (k.id === x.id ? takenBack(k) : k)) });
  return { ghost: a, ask: x };
}

export async function answerAsk(body = {}, { caller = null, send = null, shown: pre = null } = {}) {
  if (caller) throw fail(403, 'only the owner answers a ghost\'s question');
  const pressed = new Date();
  const a = one(body.slug), t = needProject();
  const x = a.asks.find(k => k.id === body.id);
  if (!x) throw fail(404, `${a.name} has no question '${body.id}'`);
  if (x.answered?.kind === 'withdrawn') throw failEs(409, `${a.name} took that question back, so nothing was sent`, `${a.name} retiró esa pregunta, así que no se envió nada`);
  if (x.answered) throw fail(409, 'that question is already answered');
  let answered, said, shown = null;
  if (body.skip === true) { answered = { kind: 'skip' }; said = 'Skipped.'; }
  else if (x.browser) {
    // Show the browser, pressed by the owner in the ghost's own ask: shown first (a window where this
    // machine has a display, the live view where it has none), and only then answered, so a show that
    // fails leaves the question open with the reason.
    const text = String(body.text ?? '').trim();
    if (text !== x.choices[0]) throw fail(400, `answer ${x.choices[0]}, or skip it: ${x.choices[1]}`);
    shown = pre ?? await showBrowser(a, null);
    answered = { kind: 'text', text };
    said = M.browserShown;
  } else if (x.key) {
    const value = body.value;
    if (typeof value !== 'string' || !value.trim()) throw fail(400, 'type the key, or skip the question');
    let dir;
    try { dir = secrets.usableDir(t.fleetDir); }
    catch (e) { if (!e.keysOff) throw e; throw failEs(409, secrets.KEYS_OFF, secrets.KEYS_OFF_ES); }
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
  // Their word, before the ghost has it: it goes on as soon as it does (lib/ghost-watch.mjs ANSWER_FILE).
  W.markAnswered(dirOf(a.slug), pressed);
  const sent = send ? await send(t, a.slug, said) : { ok: true };
  if (!sent.ok) throw fail(502, `${a.name} did not get the answer: ${sent.text || 'the message was not delivered'}`);
  const done = { ...x, answered: { ...answered, at: nowS() }, said };
  update(one(a.slug), { asks: one(a.slug).asks.map(k => (k.id === x.id ? done : k)) });
  return { ghost: one(a.slug), ask: done, ...(shown ? { shown } : {}) };
}

// The show a browser ask's Show the browser asks for, done before the answer goes into the queue
// every write takes: a window can take seconds to come up, and nothing else should wait on it.
// Null for any other answer, which answerAsk words and checks itself.
async function browserAskShow(body = {}, { caller = null } = {}) {
  if (caller || body.skip === true || typeof body.slug !== 'string') return null;
  const a = list().find(x => x.slug === body.slug);
  const x = a && a.asks.find(k => k.id === body.id);
  if (!x || !x.browser || x.answered || String(body.text ?? '').trim() !== x.choices[0]) return null;
  return showBrowser(a, null);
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

// ── THE OWNER'S LANGUAGE ─────────────────────────────────────────────────────────────────────
// The language the app is set to is the client's (web/ui/lang.js), so the client says it: when the
// owner changes it in Settings, and each time the app opens (web/src/adapter-extras.js). It is kept
// in a file beside the ghosts (G.LANG_FILE), written here and only here, and every ghost's CLAUDE.md
// names it (M.talkIn) as what to speak BEFORE the owner has typed anything: from then on a ghost
// answers in the language of what they last typed, and this decides nothing. CLAUDE.md is read when
// a session starts, so a ghost that is up is restarted to load it, by the restart every other
// setting of this kind uses (askReload, 'language').
// Unknown (no file, or anything but es/en) names none, and until then it goes by its own role's.
//
// A CHOICE AND A GUESS. An owner who never picked a language in Settings still has an app in one:
// the browser's, or the page around a relay frame's. That is a guess, and a desk browser in English
// beside a phone in Spanish would flip every ghost, and restart it, each time the owner moved from
// one to the other. So the client says which it is (`guess: true`), and the file keeps it: "es" is a
// choice, "es guess" a guess. A guess is taken only when nothing is known yet and never replaces
// anything, an earlier guess included; a choice always wins, and the last choice is the language.
const readLang = () => {
  try {
    const [v, kind] = fs.readFileSync(path.join(ghostsHome(), G.LANG_FILE), 'utf8').trim().split(/\s+/);
    return M.OWNER_LANGS[v] ? { lang: v, guess: kind === 'guess' } : null;
  } catch { return null; }
};
export const ownerLang = () => readLang()?.lang ?? null;

// ── IT LEARNS FROM ITS OWNER'S CORRECTIONS (lib/ghost-learn.mjs) ─────────────────────────────
// That file reads, decides and keeps; here is what it needs of a ghost, and the owner's two routes. They
// are the owner's alone (ownerOnly), and a ghost's own calls to this server are refused before that
// (lib/ghost-guard.mjs protectHttp).
//   Off with CLAUDE_FLEET_GHOSTS_LEARN=off, and wherever the keeper is off: nothing would start a ghost
// again to read what it learned.
export const learning = () => process.env.CLAUDE_FLEET_GHOSTS_LEARN !== 'off' && keeping();
// Something of the ghost's that waits on the owner: a call it was held at, a question, a step of theirs on a page.
const waitsOnOwner = (a) => a.holds.some(h => !h.state) || a.asks.some(x => !x.answered) || !!watching(a);
// The owner's own edit of the line that says what it does, read with their messages of that day.
function noteEdit(a, about) {
  const dir = dirOf(a.slug), s = LN.readState(dir);
  if (!s || s.broken || !s.on) return;
  try { LN.writeState(dir, { ...s, edits: [...s.edits, { id: `edit-${askId()}`, at: Date.now(), text: about }].slice(-10) }); } catch {}
}
// Its text is written again now, and its session loads it when that costs the owner nothing (LN.tick).
function relearn(a) { try { rewriteClaudeMd(a); } catch {} }
// The summaries told in the last `ms`, for a paired machine's push watch (lib/paired-push.mjs): which ghost and
// which summary, never what is in it. Read off the ghosts' own files, so a restart of fleet-serve loses none.
export const toldLately = (ms, now = Date.now()) => list().flatMap((a) => {
  const s = LN.readState(dirOf(a.slug));
  return (s && !s.broken ? s.days : []).filter(d => Number(d.told) > now - ms).map(d => ({ slug: a.slug, id: d.id }));
});
export function setLearn(body = {}, { caller = null } = {}) {
  ownerOnly(caller, 'turns learning on or off');
  if (typeof body.on !== 'boolean') throw fail(400, 'say on: true or false');
  const a = one(body.slug), dir = dirOf(a.slug), now = Date.now(), s = LN.readState(dir) || LN.blank(now);
  if (s.broken) throw fail(500, 'what it learned could not be read, so nothing was changed');
  LN.writeState(dir, LN.setOn(s, body.on, now));
  relearn(a);
  return { ghost: a, on: body.on, lessons: LN.viewOf(LN.readState(dir), now) };
}
export function answerLesson(body = {}, { caller = null } = {}) {
  ownerOnly(caller, 'keeps or undoes what a ghost learned');
  const a = one(body.slug), dir = dirOf(a.slug), now = Date.now(), s = LN.readState(dir);
  if (!s || s.broken) throw fail(404, `${a.name} has learned nothing yet`);
  const r = LN.answerLesson(s, { id: String(body.id ?? ''), act: body.do }, now);
  LN.writeState(dir, r.state);
  relearn(a);
  return { ghost: a, act: body.do, on: r.lesson.on, lessons: LN.viewOf(r.state, now) };
}
export async function learnTick({ serialize = (fn) => fn(), audit = () => {}, told = () => {}, room = (t) => capacity(t, { fresh: true, cap: false }).ok,
                                  look = idleLook, browser = browserModeOf, ...more } = {}) {
  const t = projectOrNull();
  if (!t) return [];
  const rows = list().filter(a => !a.setup || a.setup.step === 'done').map(a => ({ slug: a.slug, name: a.name, dir: dirOf(a.slug), asks: a.asks, holds: a.holds }));
  const up = (r) => { const s = tmuxRows(t, ['list-sessions', '-F', '#{session_name}\t#{session_id}']); return s && lifeOf(t, r.slug, new Map(s.map(([n, id]) => [n, id]))).state === 'up'; };
  return LN.tick({ rows, cfg: t.cfg, serialize, audit, room: () => room(t), wrote: (r) => W.ownerAt(r.dir),
    // Asleep or stopped, there is no turn. A tmux that did not answer is not "no turn".
    busy: async (r) => { const u = up(r); return u === null || (u && !(await look(t, r.slug))); },
    calm: async (r) => { const a = list().find(x => x.slug === r.slug); return !!a && !waitsOnOwner(a) && ['off', 'stopped'].includes(await browser(a, usesBrowser(a))); },
    rewrite: (r) => relearn(one(r.slug)), restart: (r) => askReload(t, one(r.slug), 'lessons'),
    told: (r, day) => told({ slug: r.slug, name: r.name, project: t.name, sock: t.sock, line: LN.toldLine(r.name, day, ownerLang()) }), ...more });
}
export function setLang(body = {}, { caller = null } = {}) {
  ownerOnly(caller, 'sets the language');
  const lang = typeof body.lang === 'string' ? body.lang.trim().toLowerCase().slice(0, 2) : '';
  if (!M.OWNER_LANGS[lang]) throw fail(400, 'say lang: "es" or "en"');
  const guess = body.guess === true, have = readLang();
  if (guess && have) return { lang: have.lang, changed: [] };
  const put = () => { fs.mkdirSync(ghostsHome(), { recursive: true }); writeAtomic(path.join(ghostsHome(), G.LANG_FILE), `${lang}${guess ? ' guess' : ''}\n`); };
  if (have?.lang === lang) { if (have.guess) put(); return { lang, changed: [] }; }
  put();
  const t = ghostsProject(), changed = [];
  for (const a of list()) { rewriteClaudeMd(a); askReload(t, a, 'language'); changed.push(a.slug); }
  return { lang, changed };
}

// ── USE THIS COMPUTER ────────────────────────────────────────────────────────────────────────
// Which ghosts ask about nothing is kept beside them, in one file of the ghosts home
// (lib/ghost-guard.mjs COMPUTER_FILE), and never in a ghost's own .ghost.json. That file is
// PROTECTED for every ghost, and this route, which refuses any ghost, is the only thing that writes
// it. An entry names the ghost's `created`, so it counts for that ghost only: one removed and made
// again under the same name starts with it off.
const computerNow = () => G.readComputer(ghostsHome());
const usesComputer = (a, map = computerNow()) => G.computerOf(map, a.slug, a.created);
const skipsAsking = (a, map = computerNow()) => G.skipOf(map, a.slug, a.created);
// WHEN A SOCKET WAS MADE: its birthtime where the platform keeps one (a Mac; Linux through statx, on
// a filesystem that records it), else its ctime. A touch or a chmod moves ctime and never
// birthtime, so where there is one a socket looks new only by being bound again. null: none there.
export function boundAt(sock) {
  let s = null;
  try { s = fs.lstatSync(sock); } catch { return null; }
  return s.birthtimeMs > 0 ? { ms: s.birthtimeMs, by: 'birthtime' } : { ms: s.ctimeMs, by: 'ctime' };
}
// ANY GHOST THAT IS THE ACCOUNT, NOT ONLY THIS ONE. While a ghost has Use this computer on it runs
// anything as the owner, and every ghost's control socket is a file of this account: it can unlink
// another ghost's as easily as its own, listen at that path and read the token beside it. So a
// password or a code is refused for EVERY ghost while ANY ghost has the switch on. Turning it off
// ends neither that listener nor the browsers it sat in front of, so a ghost whose socket was bound
// before any switch went off is refused too, until its browser binds anew: the engine does so at
// every launch (lib/ghost-browser.mjs serveControl), and the off asks that restart of every ghost
// with a socket (computerWentOff). A ghost removed with the switch on counts as turned off.
// What this cannot close: a process left running past the switch can bind again after it (or, where
// only ctime is kept, touch the socket) and pass (docs/ghosts/browser.md §5).
// null, or { name, on } for the refusal's words (lib/ghost-signins.mjs computerRefusal): which ghost,
// and whether its switch is still on. This ghost's own switch is named first.
const offsOf = (map) => (map && map[G.COMPUTER_OFF] && typeof map[G.COMPUTER_OFF] === 'object' && !Array.isArray(map[G.COMPUTER_OFF])
  ? Object.fromEntries(Object.entries(map[G.COMPUTER_OFF]).filter(([, e]) => e && typeof e === 'object' && Number(e.at) > 0)) : {});
const socketOf = (a) => boundAt(ST.SOCK_OF(browserState(a)));
function computerHeld(a) {
  const map = computerNow(), ghosts = [a, ...list().filter(x => x.slug !== a.slug)];
  const on = ghosts.find(x => usesComputer(x, map));
  if (on) return { name: on.name, on: true };
  const b = socketOf(a);
  if (!b) return null;
  // Date.now() counts whole milliseconds and a birthtime fractions of one: a socket bound in the
  // millisecond the switch went off, just before, would otherwise read as after it.
  const offs = offsOf(map), late = Object.keys(offs).filter(s => !(b.ms > Number(offs[s].at) + 1));
  if (!late.length) return null;
  // A removed ghost is in no list, so its entry keeps the name it had.
  const s = late.includes(a.slug) ? a.slug : late[0];
  return { name: (typeof offs[s].name === 'string' && offs[s].name) || ghosts.find(x => x.slug === s)?.name || s, on: false };
}
// A switch went off (or its ghost was removed while on): keep when, so computerHeld refuses every
// socket bound before it, and ask each other ghost with a socket for the restart that binds a new
// one. An entry stays while some ghost's socket is older than it, and no longer: past that it
// refuses nothing. Returns the ghosts whose restart it asked for and got.
function computerWentOff(t, map, a, ghosts) {
  const sockets = ghosts.map(socketOf).filter(Boolean);
  const offs = Object.fromEntries(Object.entries(offsOf(map)).filter(([, e]) => sockets.some(b => !(b.ms > Number(e.at) + 1))));
  if (a) offs[a.slug] = { created: a.created, at: Date.now(), name: a.name };
  if (Object.keys(offs).length) map[G.COMPUTER_OFF] = offs; else delete map[G.COMPUTER_OFF];
  return a ? ghosts.filter(x => x.slug !== a.slug && socketOf(x) && askReload(t, x, 'computer') === 'restarting') : [];
}
export function setComputer(body = {}, { caller = null, client = null } = {}) {
  ownerOnly(caller, 'lets a ghost use this computer');
  const a = one(body.slug);
  if (typeof body.on !== 'boolean') throw fail(400, 'say on: true or on: false');
  if (!(a.created > 0)) throw fail(409, `${a.name} has no date it was made, so this cannot be kept for it alone`);
  const have = computerNow(), ghosts = list();
  const was = usesComputer(a, have);
  // Only entries that still count are carried: a ghost gone, or made again since, loses its own.
  // When each went off is kept for as long as it can refuse something (computerWentOff).
  const counts = (s, f) => { const x = ghosts.find(y => y.slug === s); return !!x && f(x); };
  const next = Object.fromEntries(Object.entries(have).filter(([s]) => counts(s, x => usesComputer(x, have))));
  // Skip permissions lives in this entry (setSkip): on again while it is on keeps it, and off drops it
  // with the entry, so the next on starts without it.
  if (body.on) next[a.slug] = { created: a.created, at: nowS(), by: client && typeof client.id === 'string' ? client.id.slice(0, 64) : 'local',
    ...(was && skipsAsking(a, have) ? { skip: have[a.slug].skip } : {}) };
  else delete next[a.slug];
  next[G.COMPUTER_OFF] = have[G.COMPUTER_OFF];
  // The moment it went off: only a switch that was on has one, and every other ghost's browser
  // started before it is asked to start again.
  const others = computerWentOff(projectOrNull(), next, was && !body.on ? a : null, ghosts);
  writeAtomic(path.join(ghostsHome(), G.COMPUTER_FILE), `${JSON.stringify(next, null, 2)}\n`);
  if (!body.on) endWatch(a, 'screen');
  rewriteClaudeMd(a);
  // Off ends its browser the way Use a browser off does: a restart on the same chat, whose tool
  // binds its socket anew (RESTART TO LOAD A CHANGE). On starts nothing.
  const restart = was && !body.on ? askReload(projectOrNull(), a, 'computer') : 'unchanged';
  return { ghost: one(a.slug), on: body.on, restart, others: others.map(x => ({ slug: x.slug, name: x.name })) };
}
// ── SKIP PERMISSIONS ─────────────────────────────────────────────────────────────────────────
// Use this computer still asks before a press that sends or deletes, on the screen or in the ghost's own
// browser, before a new site there, and before a script it cannot read. This second switch stops asking about those too (lib/ghost-guard.mjs, SKIP PERMISSIONS), and
// the owner turns it on by itself, since someone who let a ghost run commands has not said it may
// press Send. It is kept inside the ghost's own entry of COMPUTER_FILE, so it cannot be on while Use
// this computer is off, and it goes when that does, in the same write.
//   No session is restarted: the guard reads it on every call, and it loads no tool.
export function setSkip(body = {}, { caller = null, client = null } = {}) {
  ownerOnly(caller, 'lets a ghost skip permissions');
  const a = one(body.slug);
  if (typeof body.on !== 'boolean') throw fail(400, 'say on: true or on: false');
  const map = computerNow();
  if (!usesComputer(a, map)) {
    if (body.on) throw fail(409, `Skip permissions works only while Use this computer is on, and it is off for ${a.name}`);
    return { ghost: a, on: false };
  }
  const { skip, ...entry } = map[a.slug];
  const next = { ...map, [a.slug]: body.on ? { ...entry, skip: { at: nowS(), by: client && typeof client.id === 'string' ? client.id.slice(0, 64) : 'local' } } : entry };
  writeAtomic(path.join(ghostsHome(), G.COMPUTER_FILE), `${JSON.stringify(next, null, 2)}\n`);
  rewriteClaudeMd(a);
  return { ghost: one(a.slug), on: body.on };
}
// A ghost acting on a teammate that uses this computer (its role, its schedules, its heartbeat, an
// allow handed to it) would be telling something with the account's reach what to do. Refused,
// unless the ghost asking has it on itself, and so could do as much already; a ghost's own changes
// to itself are its own.
function notOnComputer(caller, slug, what) {
  if (!caller || typeof slug !== 'string') return;
  const map = computerNow(), ghosts = list();
  const target = ghosts.find(x => x.slug === slug);
  if (!target || !usesComputer(target, map) || caller.slot === slug) return;
  const me = ghosts.find(x => x.slug === caller.slot);
  if (me && usesComputer(me, map)) return;
  throw fail(403, `${target.name} uses this computer, so only the owner ${what} it, from the Ghosts screen`);
}

// ── USE THE SCREEN ───────────────────────────────────────────────────────────────────────────
// Whether a ghost may use this computer's screen is kept beside the ghosts in a file of its own
// (lib/ghost-guard.mjs SCREEN_FILE), PROTECTED for every ghost and written only by setScreen,
// which refuses any ghost. An entry names the ghost's `created`, so it counts for that ghost only.
// It works only while the owner also lets that ghost use this computer (COMPUTER_FILE): the screen
// is the account's own hands, and a ghost that may not run what it likes on this machine may not
// press what it likes on it either.
const screenNow = () => G.readScreen(ghostsHome());
const usesScreen = (a, map = screenNow()) => G.screenOf(map, a.slug, a.created);
// Whether the screen path can work here (lib/ghost-screen.mjs screenState): { here, mac? }. WSL
// stats Windows' drive to answer and a Mac asks its helper, both slow for a list read this often, so
// the machine's own answer is kept a minute; `fresh` (the Mac's setup sheet, waiting for the owner's
// switches) asks again. A stand-in machine (GHOSTFLEET_SCREEN_ROOT) is asked every time, so a check
// can change it between two reads.
let hereKept = null;
export function screenStateNow({ now = Date.now(), fresh = false } = {}) {
  if (process.env.GHOSTFLEET_SCREEN_ROOT) return screenState();
  if (fresh || !hereKept || now - hereKept.at > 60000) hereKept = { at: now, st: screenState() };
  return hereKept.st;
}
export const screenHereNow = (now = Date.now()) => screenStateNow({ now }).here;
const SETTINGS = 'System Settings → Privacy & Security';
const HERE_WORDS = { 'not-windows': 'this machine has no screen to use: Use the screen works for a ghost that runs on a Mac, or in WSL on a Windows PC, on that computer',
  'no-powershell': 'Windows PowerShell cannot be started from this WSL (interop is off, or the C: drive is not mounted), so the screen cannot be reached',
  'mac-setup': `${MAC_NAME} needs two switches on in ${SETTINGS} first: Accessibility, and Screen & System Audio Recording`,
  'mac-tools': `${MAC_NAME} is made on this Mac with Apple's command line tools, which are not installed: run xcode-select --install in Terminal, then try again`,
  'mac-old': 'Use the screen on a Mac needs macOS 14 or later' };
// THE MAC'S SETUP, from the owner's own button in the sheet the shut switch opens: the helper made
// from this source if it is not, macOS asked to list it under the switch that is still off (it may
// ask the owner in a box of its own), and System Settings opened at that switch, on this Mac. The
// switch itself is the owner's to turn on: nothing here does it, or could. A stand-in machine makes
// and asks nothing, and GHOSTFLEET_SCREEN_OPEN stands in for the opener, so a check can see which
// pane would have opened without opening one.
const PANES = { accessibility: 'Privacy_Accessibility', recording: 'Privacy_ScreenCapture' };
const PANE_WORDS = { accessibility: 'Accessibility', recording: 'Screen & System Audio Recording' };
export function screenSetup(body = {}, { caller = null, run = execFileSync } = {}) {
  ownerOnly(caller, 'sets up the screen helper');
  let st = screenStateNow({ fresh: true });
  if (!st.mac) throw Object.assign(fail(409, HERE_WORDS[st.here] || 'this machine is not a Mac'), { json: { here: st.here } });
  if (st.here === 'mac-old' || st.here === 'mac-tools') throw Object.assign(fail(409, HERE_WORDS[st.here]), { json: { here: st.here, mac: st.mac } });
  const stand = !!process.env.GHOSTFLEET_SCREEN_ROOT;
  const did = [];
  if (st.mac.built !== 'current' && !stand) {
    const b = macBuild({ app: macApp(), run });
    if (!b.ok) throw Object.assign(fail(500, b.text), { json: { here: st.here, mac: st.mac } });
    did.push(`made ${MAC_NAME}`);
    st = screenStateNow({ fresh: true });
  }
  const which = PANES[body.open] ? body.open : !st.mac.accessibility ? 'accessibility' : !st.mac.recording ? 'recording' : null;
  if (which) {
    if (!stand) { const c = macCommand(macApp(), ['--request', which]); try { run(c.file, c.args, { timeout: 15000, stdio: ['ignore', 'ignore', 'ignore'] }); } catch {} }
    const opener = process.env.GHOSTFLEET_SCREEN_OPEN || '/usr/bin/open';
    try { run(opener, [`x-apple.systempreferences:com.apple.preference.security?${PANES[which]}`], { timeout: 10000, stdio: ['ignore', 'ignore', 'ignore'] }); }
    catch (e) { throw Object.assign(fail(500, `System Settings did not open: ${e.message}`), { json: { here: st.here, mac: st.mac } }); }
    did.push(`opened ${SETTINGS} → ${PANE_WORDS[which]}`);
  }
  st = screenStateNow({ fresh: true });
  return { ...st, opened: which, text: did.length ? did.join(', then ') : `${MAC_NAME} is set up, with both switches on` };
}
function writeScreen(map) { writeAtomic(path.join(ghostsHome(), G.SCREEN_FILE), `${JSON.stringify(map, null, 2)}\n`); }
export function setScreen(body = {}, { caller = null, client = null } = {}) {
  ownerOnly(caller, 'lets a ghost use the screen');
  const a = one(body.slug);
  if (typeof body.on !== 'boolean') throw fail(400, 'say on: true or on: false');
  if (!(a.created > 0)) throw fail(409, `${a.name} has no date it was made, so this cannot be kept for it alone`);
  // On only where it can work; off always, since it takes nothing from anyone.
  const here = body.on ? screenHereNow() : 'ok';
  if (here !== 'ok') throw Object.assign(fail(409, HERE_WORDS[here] || here), { json: { here } });
  const have = screenNow(), ghosts = list();
  // Only entries that still count are carried: a ghost gone, or made again since, loses its own.
  const next = Object.fromEntries(Object.entries(have).filter(([s]) => { const x = ghosts.find(y => y.slug === s); return x && usesScreen(x, have); }));
  if (body.on) next[a.slug] = { created: a.created, at: nowS(), by: client && typeof client.id === 'string' ? client.id.slice(0, 64) : 'local' };
  else delete next[a.slug];
  const was = usesScreen(a, have);
  writeScreen(next);
  if (a.screenRefused) update(a, { screenRefused: null });
  if (!body.on) endWatch(a, 'screen');
  rewriteClaudeMd(a);
  guardSettings(dirOf(a.slug), { screen: body.on });
  // Its folder's own trust is what lets the screen's tool connect (trustHome), recorded now and
  // not only by a start of ours: a sleeping ghost is woken by the fleet, which knows nothing of it.
  const t = projectOrNull();
  if (body.on && t) trustHome(t.cfg, [dirOf(a.slug)]);
  // Its tools come and go with its session (RESTART TO LOAD A CHANGE): one that is up is
  // restarted on the same chat to load them, or to drop them. A switch set to what it already
  // was changes nothing, and restarts nothing.
  const restart = was === body.on ? 'unchanged' : askReload(t, a, 'screen');
  return { ghost: one(a.slug), on: body.on, computer: usesComputer(a), restart };
}
// The ghost's screen tool asks here before every call (mcp/ghost-screen.mjs): allow, hold, or
// refused because the ghost may not use the screen now. Each one is an audit row in words: what
// it was, in which window, and for typing how many characters and what they were, but never what
// went into a password field, which the tool does not even send.
//   After a press the tool says here which way it went (`did`), and that is a row of its own: done in
// the background, by a UI Automation pattern or a window message, or with the person's mouse and
// keyboard, and then whether the owner allowed it once or for that program. It allows nothing.
export async function screenCheck(body = {}, { caller = null } = {}) {
  const t = needProject();
  const want = typeof body.dir === 'string' && body.dir ? real(body.dir) : null;
  const a = want ? list().find(x => real(dirOf(x.slug)) === want) : null;
  if (!a) throw fail(404, 'that folder is not a ghost\'s');
  if (caller && (caller.sock !== t.sock || caller.slot !== a.slug)) throw fail(403, 'a ghost asks about its own screen only');
  if (body.did && typeof body.did === 'object') return { a, verdict: 'allow', verb: 'screen_did', text: didWords(body, { enter: skipsAsking(a) }) };
  const act = G.screenAct(body, { enter: skipsAsking(a) });
  const words = screenWords(act, body);
  const refuse = (why, text) => ({ a, verdict: 'deny', text: `refused: ${text}: ${words}`,
    reason: `${why} Nothing was done on the screen. Do not try another way; tell the owner in one line what you wanted to do.` });
  if (!usesScreen(a)) return refuse('The owner has not let you use the screen.', 'Use the screen is off');
  if (!usesComputer(a)) return refuse('The screen works only while the owner also lets you use this computer, and that is off.', 'Use this computer is off');
  if (typeof body.refused === 'string') return screenRefused(a, body.refused);
  // Its tool refused a password manager's window (lib/ghost-screen.mjs barred), before this was asked and
  // whatever is said here: this is the row that says so. Never the window's title, which is a sign-in's name.
  if (typeof body.vault === 'string') {
    const which = VAULT_NAMES.has(body.vault) ? `a password manager's window (${body.vault})` : 'a window of an app that could not be told, which could be a password manager\'s';
    return { a, verdict: 'deny', verb: 'screen_vault', reason: 'A ghost never looks inside a password manager.', text: `refused: ${which}: ${VAULT_ASKED[body.action] || 'use it'}` };
  }
  // Its helper got past macOS to ask this, which ends a refusal kept for it: for Accessibility by
  // asking at all, for Screen Recording by saying it has it.
  if (a.screenRefused && (a.screenRefused.what === 'accessibility' || body.sees === true)) update(a, { screenRefused: null });
  const g = guardNow(a);
  const d = G.screenDecide(body, g, { skip: skipsAsking(a) });
  // Skip permissions: what a switch would have held goes through, and its row says it was this one.
  if (d.verdict === 'allow' && d.ran) return { a, verdict: 'allow', verb: 'skip_ran', text: `went through under Skip permissions: ${M.holdPlain({ acts: d.ran.map(G.actOf) }, g.rules)}` };
  // `by` is how the person's mouse and keyboard came to be allowed, which the tool says in its
  // answer and in the row of what it did.
  if (d.verdict === 'allow') return { a, verdict: 'allow', text: words, ...(act.action === 'hands' ? { by: d.by || 'always' } : {}) };
  const r = holdOrOnce(a, g, d, `${G.SCREEN_TOOL}${act.action}`);
  // A held press is audited with what was typed too: the hold's words name the press, not the text.
  const detail = typingWords(act, body);
  return { a, ...r, ...(r.verdict === 'allow' && act.action === 'hands' ? { by: 'once' } : {}),
           text: r.verdict === 'allow' ? `${r.text}: ${words}` : `${r.text}${detail ? `: ${detail}` : ''}` };
}
const VAULT_ASKED = { look: 'look at it', tree: 'read it', click: 'press in it', type: 'type in it', focus: 'open it', open: 'open its page', watch: 'watch it' };
// macOS REFUSED THE GHOST'S OWN HELPER, as its tool reports. What the Mac says of its switches is read
// now, not from the minute's memory. With that switch off, the Edit sheet names it, and the words send
// the owner there. With it on, the sheet's own check and the ghost's helper disagree: nothing the
// owner can turn on would help, so the ghost is told that, and the refusal is kept, so the sheet says
// it too instead of showing a switch that is on over a helper that is refused.
function screenRefused(a, refused) {
  const what = refusedWhat(refused), { mac } = screenStateNow({ fresh: true });
  const on = refusedWhileOn(what, mac);
  if (on || a.screenRefused) update(a, { screenRefused: on ? { at: nowS(), what } : null });
  return { a, verdict: 'deny', verb: 'screen_refused', reason: refusedWords(what, mac),
           text: `macOS refused its screen helper ${PANE_WORDS[what]}, ${on ? 'though that switch is on' : 'and that switch is off or the helper has to be set up again'}` };
}
// THE WAY A PRESS WENT, in words, from what the tool reports: its own words for the press (the same
// ones its check row had) and the way. Every field is clipped and only known words are kept, so a
// report can only say one of the ways there are.
const DID_HOW = new Set(['Invoke', 'Toggle', 'SelectionItem.Select', 'ExpandCollapse', 'Value.SetValue', 'LegacyIAccessible.DoDefaultAction',
  'BM_CLICK', 'WM_SETTEXT', 'EM_REPLACESEL', 'WM_LBUTTONDOWN/UP', 'WM_LBUTTONDBLCLK', 'WM_RBUTTONDOWN/UP', 'WM_KEYDOWN/WM_CHAR',
  // A Mac's, all through the app's own accessibility.
  'AXPress', 'AXPick', 'AXConfirm', 'AXOpen', 'AXSelected', 'AXDisclosing', 'AXValue', 'AXSelectedText', 'AXConfirm/AXCancel']);
export function didWay(did = {}) {
  if (did.way === 'background') {
    const route = did.route === 'pattern' ? 'pattern' : did.route === 'accessibility' ? 'accessibility' : 'message';
    const how = DID_HOW.has(did.how) ? did.how : '';
    return `background (${route}${how ? ` ${how}` : ''})${did.effect === 'unclear' ? ', nothing readable changed' : ''}`;
  }
  if (did.way === 'foreground') return `foreground, with the person's mouse and keyboard (allowed ${did.by === 'always' ? 'for this program' : 'once'} by the owner)`;
  return 'not done';
}
function didWords(body, how) {
  const act = G.screenAct({ ...body, did: undefined }, how);
  const what = act.action === 'unknown' ? 'A press on the screen' : M.screenPlain(act);
  return `${what}: ${didWay(body.did)}`.slice(0, 400);
}
function screenWords(act, body) {
  const detail = typingWords(act, body);
  return `${M.screenPlain(act)}${detail ? `: ${detail}` : ''}`;
}
// For typing: how much, and what, except into a password field, where only how much.
function typingWords(act, body) {
  if (act.action !== 'type') return '';
  const n = act.length || 0;
  const keys = act.keys && act.keys.length ? `, then ${act.keys.join(', ')}` : '';
  if (!n) return keys.slice(2) || 'nothing';
  if (act.password) return `${n} characters into a password field (not kept)${keys}`;
  const text = typeof body.text === 'string' ? body.text.replace(/[\u0000-\u001f\u007f]/g, ' ') : '';
  return `${n} characters, "${text.length > 160 ? `${text.slice(0, 160)}…` : text}"${keys}`;
}
// ── USE A BROWSER ────────────────────────────────────────────────────────────────────────────
// Whether a ghost has a browser of its own is kept beside the ghosts (lib/ghost-guard.mjs
// BROWSER_FILE), PROTECTED for every ghost and written only by setBrowser, which refuses any ghost.
// An entry names the ghost's `created`, so it counts for that ghost only. It does not need Use this
// computer: the browser is the ghost's own and out of sight, and every press on a page is asked of
// the guard here (browserCheck) whatever that switch says. docs/ghosts/browser.md is the contract.
const browserNow = () => G.readBrowser(ghostsHome());
const usesBrowser = (a, map = browserNow()) => G.browserOf(map, a.slug, a.created);
function browserFor(dir) {
  const m = readMeta(dir);
  return !!(m && typeof m.slug === 'string' && G.browserOf(G.readBrowser(path.dirname(dir)), m.slug, m.created));
}
function writeBrowser(map) { writeAtomic(path.join(ghostsHome(), G.BROWSER_FILE), `${JSON.stringify(map, null, 2)}\n`); }
// Whether this machine can show a window: a Mac, or a display to open one on (lib/ghost-browser.mjs
// canShowWindow). One with none shows the live view instead. GHOSTFLEET_BROWSER_DISPLAY (0 or 1)
// stands in for the machine, so a check can ask either way on any machine.
export function browserDisplay(env = process.env, platform = process.platform) {
  if (env.GHOSTFLEET_BROWSER_DISPLAY === '0') return false;
  if (env.GHOSTFLEET_BROWSER_DISPLAY === '1') return true;
  return platform === 'darwin' || !!(env.DISPLAY || env.WAYLAND_DISPLAY);
}
// Whether a browser is installed here, read once a minute: the roster is read often, and finding one
// stats a handful of paths. A stand-in machine (GHOSTFLEET_BROWSER_ROOT) is read every time.
let browserKept = null;
function browserHereNow(now = Date.now()) {
  if (process.env.GHOSTFLEET_BROWSER_ROOT || !browserKept || now - browserKept.at > 60000) browserKept = { at: now, here: GB.browserHere() };
  return browserKept.here;
}
export function setBrowser(body = {}, { caller = null, client = null } = {}) {
  ownerOnly(caller, 'lets a ghost use a browser');
  const a = one(body.slug);
  if (typeof body.on !== 'boolean') throw fail(400, 'say on: true or on: false');
  if (!(a.created > 0)) throw fail(409, `${a.name} has no date it was made, so this cannot be kept for it alone`);
  const have = browserNow(), ghosts = list();
  // Only entries that still count are carried: a ghost gone, or made again since, loses its own.
  const next = Object.fromEntries(Object.entries(have).filter(([s]) => { const x = ghosts.find(y => y.slug === s); return x && usesBrowser(x, have); }));
  if (body.on) next[a.slug] = { created: a.created, at: nowS(), by: client && typeof client.id === 'string' ? client.id.slice(0, 64) : 'local' };
  else delete next[a.slug];
  const was = usesBrowser(a, have);
  writeBrowser(next);
  if (!body.on) endWatch(a, 'browser');
  rewriteClaudeMd(a);
  guardSettings(dirOf(a.slug), { browser: body.on });
  // Its folder's trust is what lets a session start its tools without asking (trustHome).
  const t = projectOrNull();
  if (body.on && t) trustHome(t.cfg, [dirOf(a.slug)]);
  // Its tools are an MCP server, which a session loads when it starts (RESTART TO LOAD A CHANGE).
  const restart = was === body.on ? 'unchanged' : askReload(t, a, 'browser');
  return { ghost: one(a.slug), on: body.on, restart };
}
export const BROWSER_CHOICES = M.BROWSER_CHOICES;

// THE SIGN-IN SUBMIT (lib/ghost-guard.mjs browserDecide): a password this server filled into a
// ghost's browser for one of its sign-ins (browser-fill, in route below) lets the first submit of THAT
// form, on that sign-in's own site, through unheld within a few minutes; a code it filled for that
// sign-in lets the code's form through once, within those same minutes of the password. Kept here,
// in memory, with the form the browser said it filled (its key, and what it held): what the tool
// says at a press is only believed when this server filled that very form, and the key came back
// from the browser's control socket, not from whoever asked for the fill.
const FILLED_S = G.SIGNIN_S;
const filledFor = new Map();   // slug -> [{ signin, origin, what: 'password' | 'code', at, form, spent?, coded? }]
const formOf = (f) => (f && typeof f === 'object' && typeof f.key === 'string' && /^[0-9a-f]{32}$/.test(f.key)
  ? { key: f.key, passwords: Number.isInteger(f.passwords) ? f.passwords : -1, newPassword: f.newPassword === true, typedPassword: f.typedPassword === true,
      typedAny: f.typedAny === true } : null);
function noteFilled(slug, signin, origin, what, now = nowS(), form = null) {
  if (typeof slug !== 'string' || typeof signin !== 'string' || typeof origin !== 'string' || !['password', 'code'].includes(what)) return;
  const have = (filledFor.get(slug) || []).filter(x => now - x.at < FILLED_S && !(x.signin === signin && x.origin === origin && x.what === what));
  filledFor.set(slug, [...have, { signin, origin, what, at: now, form: formOf(form) }].slice(-8));
}
const filledOf = (slug, now = nowS()) => (filledFor.get(slug) || []).filter(x => now - x.at < FILLED_S);
// The password grant is spent by its first submit: a second is judged as any press. Spent is not
// gone: a code that comes after it still counts its minutes from that password step.
function spendPassword(slug, signin, origin) {
  filledFor.set(slug, (filledFor.get(slug) || []).map(x => (x.signin === signin && x.origin === origin && x.what === 'password' ? { ...x, spent: true } : x)));
}
// The code grant is spent by its first submit, and the password step it rode on with it (`coded`): a
// second submit after the code, or another code from the same password step, is judged as any press.
// A new password step starts a new one.
function spendCode(slug, signin, origin) {
  filledFor.set(slug, (filledFor.get(slug) || []).map(x => (x.signin === signin && x.origin === origin ? { ...x, spent: true, ...(x.what === 'password' ? { coded: true } : {}) } : x)));
}

// The ghost's browser tool asks here before every call (mcp/ghost-browser.mjs): allow, hold, or
// refused. Each one is an audit row in words: what it was, on which site, and for typing how many
// characters and what they were, but never what went into a password, code or secret field, which
// the tool does not even send. A `did` after a press is one more row, and allows nothing. Every
// answer carries `ports`: every port this server answers on, which no page of that browser may reach.
export async function browserCheck(body = {}, { caller = null, ports = [] } = {}) {
  const t = needProject();
  const want = typeof body.dir === 'string' && body.dir ? real(body.dir) : null;
  const a = want ? list().find(x => real(dirOf(x.slug)) === want) : null;
  if (!a) throw fail(404, 'that folder is not a ghost\'s');
  if (caller && (caller.sock !== t.sock || caller.slot !== a.slug)) throw fail(403, 'a ghost asks about its own browser only');
  const fleet = [...new Set([...ports, 8787].map(Number).filter(n => Number.isInteger(n) && n > 0))].sort((x, y) => x - y);
  if (body.did && typeof body.did === 'object') return { a, verdict: 'allow', verb: 'browser_did', ports: fleet, text: browserDidWords(body) };
  const act = G.browserAct(body);
  const words = browserWords(act, body);
  if (!usesBrowser(a)) {
    return { a, verdict: 'deny', ports: fleet, text: `refused: Use a browser is off: ${words}`,
             reason: 'The owner has not let you use a browser. Nothing was done. Do not try another way; tell the owner in one line what you wanted to do.' };
  }
  const g = guardNow(a);
  const skip = skipsAsking(a);
  const d = G.browserDecide(body, g, { ports: fleet, signins: SI.signinOrigins(ghostsHome(), a), logins: SI.signinLogins(ghostsHome(), a), filled: filledOf(a.slug), now: nowS() }, { skip });
  // With Skip permissions on a yes is for this press or this write alone (`each`): the engine asks about every
  // write, since the first may be a page's analytics and the next one the order.
  const each = skip ? { each: true } : {};
  // What that switch let through, in a row of its own. `by` is never `once`, which would let the press's writes
  // go unasked. A sign-in's first submit spends its fill here, and teaches no login page (answerHold does).
  if (d.verdict === 'allow' && d.ran) {
    if (d.spent) spendPassword(a.slug, d.spent, d.act.origin);
    return { a, verdict: 'allow', verb: 'skip_ran', by: 'skip', ...each, ports: fleet, text: `went through under Skip permissions: ${M.holdPlain({ acts: d.ran.map(G.actOf) }, g.rules)}`.slice(0, 500) };
  }
  if (d.verdict === 'allow') {
    // Spent here, before anything waits, so two presses at once cannot both have it.
    if (d.by === 'signin') (d.code ? spendCode : spendPassword)(a.slug, d.act.signin, d.act.origin);
    if (d.by === 'signin') return { a, verdict: 'allow', verb: 'browser_signin', by: 'signin', ports: fleet, text: `${d.code ? 'a sign-in\'s code' : 'a sign-in'}: ${words}` };
    return { a, verdict: 'allow', ports: fleet, ...(d.by ? { by: d.by } : {}), ...each, text: words };
  }
  if (d.verdict === 'deny') {
    return { a, verdict: 'deny', ports: fleet, text: `refused (${d.why}): ${d.text}: ${words}`,
             reason: `Ghostfleet never lets your browser do this: ${d.text}. Nothing was done. Do not try another way; tell the owner in one line what you wanted to do.` };
  }
  const since = Number(body.since) > 0 ? Number(body.since) / 1000 : 0;
  const r = holdOrOnce(a, g, d, `${G.BROWSER_TOOL}${act.action}`, { since });
  const typed = browserTyped(act, body);
  // `by: once` tells the engine the owner's Once was spent on this press, so what the page sends
  // after it is not judged again (lib/ghost-browser.mjs THE PRESS'S WRITES): it would find no Once.
  return { a, ...r, ...(r.verdict === 'allow' ? { by: 'once' } : {}), ports: fleet, text: r.verdict === 'allow' ? `${r.text}: ${words}` : `${r.text}${typed ? `: ${typed}` : ''}` };
}
function browserWords(act, body) {
  const typed = browserTyped(act, body);
  const signin = (act.action === 'password' || act.action === 'code') && act.signin ? ` (sign-in ${act.signin})` : '';
  const url = act.action === 'open' && act.url ? `: ${act.url}` : '';
  return `${M.browserPlain(act)}${signin}${url}${typed ? `: ${typed}` : ''}`.slice(0, 500);
}
// For typing: how much, and what, except into a password, code or secret field, where only how much.
function browserTyped(act, body) {
  if (act.action !== 'type' || act.via === 'choose') return '';
  const n = act.length || 0;
  if (!n) return 'nothing';
  if (act.password || act.otp || act.secret || act.private) return `${n} characters into a ${act.password ? 'password' : act.otp ? 'code' : act.secret ? 'secret' : 'private'} field (not kept)`;
  const text = typeof body.text === 'string' ? body.text.replace(/[\u0000-\u001f\u007f]/g, ' ') : '';
  return `${n} characters, "${text.length > 160 ? `${text.slice(0, 160)}…` : text}"`;
}
// THE WAY A PRESS WENT: what the tool reports after it, in words, and only known words.
const bareUrl = (u) => { try { const x = new URL(String(u)); return /^https?:$/.test(x.protocol) ? `${x.origin}${x.pathname}`.slice(0, 200) : x.protocol; } catch { return ''; } };
function browserDidWords(body) {
  const act = G.browserAct({ ...body, did: undefined });
  const d = body.did;
  const effect = { navigated: 'the page went to', changed: 'something on the page changed', none: 'nothing readable on the page changed',
                   refused: 'it tried to load a page a ghost\'s browser never may, and nothing was loaded',
                   unknown: 'what it did is not known: the page did not say in the time a press has',
                   // A fill the engine refused (lib/ghost-browser.mjs unfilled): the owner's one word of it.
                   unfilled: 'not filled: its form would have sent it in the page\'s address (a GET form)' }[d.effect] || 'it did not say what it did';
  const to = d.effect === 'navigated' && d.url ? ` ${bareUrl(d.url)}` : '';
  const refused = Array.isArray(d.refused) && d.refused.length
    ? ` (refused: ${d.refused.slice(0, 5).map(x => String(x && x.where || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120)).join(', ')})` : '';
  // What the page sent after the press and the engine stopped before it left (held or refused).
  const sent = (list) => list.slice(0, 5).map(x => `${String(x && x.method || '').replace(/[^A-Z]/g, '').slice(0, 12)} ${String(x && x.where || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120)}`).join(', ');
  const stopped = Array.isArray(d.stopped) && d.stopped.length
    ? ` (${d.stop === 'refused' ? 'refused' : d.stop === 'late' ? 'stopped, not answered in time,' : 'held'} before it left: ${sent(d.stopped)})` : '';
  // And what it could not be sure to have stopped: first, so the length kept of this never cuts it off.
  const lost = Array.isArray(d.lost) && d.lost.length ? ` (whether it left is not known, the browser did not confirm that it was stopped: ${sent(d.lost)})` : '';
  return `${M.browserPlain(act)}: ${effect}${to}${lost}${refused}${stopped}`.slice(0, 400);
}

// THE OWNER TAKES THE BROWSER (docs/ghosts/browser.md §5), through the control socket the ghost's own
// browser tool answers on (<state>/control.sock, lib/ghost-state.mjs). This server is its one client,
// and only for the owner: by their press (browser-show), or by their Show the browser in the ghost's
// own ask. One JSON line out, carrying the token of the tool's launch read from its 0600 file now (a
// relaunch makes a new one), one back, and a timeout either way.
export const browserState = (a) => ST.stateDir(a.slug, a.created);
function controlCall(a, msg, { timeout = 15000 } = {}) {
  const state = browserState(a);
  let token = '';
  try { token = fs.readFileSync(ST.TOKEN_OF(state), 'utf8').trim(); } catch { return Promise.resolve({ down: 'no-token' }); }
  return new Promise((resolve) => {
    let done = false, buf = '';
    const c = net.connect(ST.SOCK_OF(state));
    const end = (v) => { if (done) return; done = true; clearTimeout(timer); c.destroy(); resolve(v); };
    const timer = setTimeout(() => end({ down: 'timeout' }), timeout);
    c.setEncoding('utf8');
    c.on('connect', () => c.write(`${JSON.stringify({ ...msg, token })}\n`));
    c.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i < 0) { if (buf.length > 1 << 16) end({ ok: false, why: 'bad-answer' }); return; }
      let j = null;
      try { j = JSON.parse(buf.slice(0, i)); } catch {}
      end(j && typeof j === 'object' && !Array.isArray(j) ? j : { ok: false, why: 'bad-answer' });
    });
    c.on('error', (e) => end({ down: e.code || 'error' }));
    c.on('close', () => end({ down: 'closed' }));
  });
}
// ── A WATCH ON A PAGE WHILE THE OWNER DOES THEIR STEP (lib/ghost-watch.mjs) ──────────────────
// The ghost's tool server looks at the page; this keeps the one record of the watch, says whether it is
// still the ghost's, and is the only sender of the message that wakes it. Three things may be asked, and
// only by the ghost's own session about itself:
//   start   kept in .ghost.json in place of any other: one watch per ghost
//   end     taken out with nothing said: the owner wrote first, or the ghost went back to that page
//   fire    the message, once. Compared and cleared here, inside the queue every write takes, so two
//           askers (a session restarted while the old one was going) cannot both wake it, and a watch
//           that was replaced, taken out, or whose switch is off wakes nobody
// Nothing here gives leave for anything: the message is a note (lib/ghosts-model.mjs watchNote), and
// every press after it is asked of the guard as any press is.
const mayWatch = (a, tool) => (tool === 'screen' ? usesScreen(a) && usesComputer(a) : tool === 'browser' && usesBrowser(a));
const endWatch = (a, tool) => { const w = M.watchOf(readMeta(dirOf(a.slug))?.watch); if (w && (!tool || w.tool === tool)) update(a, { watch: null }); };
export async function watchPage(body = {}, { caller = null, send = null } = {}) {
  const t = needProject();
  const want = typeof body.dir === 'string' && body.dir ? real(body.dir) : null;
  const a = want ? list().find(x => real(dirOf(x.slug)) === want) : null;
  if (!a) throw fail(404, 'that folder is not a ghost\'s');
  if (!caller || caller.sock !== t.sock || caller.slot !== a.slug) throw fail(403, 'a ghost watches a page for itself only, from its own session');
  const have = a.watch, now = Date.now();
  if (body.op === 'start') {
    if (!mayWatch(a, body.tool)) throw fail(409, `the owner has not let you use ${body.tool === 'browser' ? 'a browser' : 'the screen'}, so there is nothing to watch with`);
    const minutes = Number(body.minutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > M.WATCH.most) throw fail(400, `minutes is from 1 to ${M.WATCH.most}`);
    const w = M.watchOf({ ...body, at: now, until: now + Math.round(minutes * 60000) });
    if (!w || !w.reason) throw fail(400, 'say what the watch is for');
    update(a, { watch: w });
    return { a, watch: w, replaced: !!have && have.until > now, text: `watching ${w.tool === 'browser' ? 'a page in its browser' : 'a window'} for up to ${minutes} min, for a step of the owner's: "${w.reason}"` };
  }
  if (!['end', 'fire'].includes(body.op)) throw fail(400, 'op is start, end or fire');
  if (!have || have.id !== body.id) return { a, sent: false, text: 'that watch is over already: nothing was sent' };
  if (body.op === 'end') { update(a, { watch: null }); return { a, sent: false, text: 'the watch ended: nothing was sent' }; }
  if (!M.WATCH_ENDS.includes(body.kind)) throw fail(400, 'say how it ended');
  const quiet = !mayWatch(a, have.tool) ? 'its switch is off' : W.ownerAt(dirOf(a.slug)) > have.at ? 'the owner wrote first' : null;
  if (quiet) { update(a, { watch: null }); return { a, sent: false, text: `the watch ended, and ${quiet}: nothing was sent` }; }
  // Told before it is cleared: a message that did not arrive leaves the watch in place, and its tool
  // server asks again.
  if (!send) throw fail(501, 'waking a ghost needs the server');
  const s = await send(t, a.slug, M.watchNote(have, body.kind, { paused: !!W.pauseOf(dirOf(a.slug)) }), { after_turn: true, app: true });
  if (!s.ok) throw fail(502, `${a.name} was not told: ${s.text || 'the note was not sent'}`);
  update(one(a.slug), { watch: null });
  return { a, sent: true, text: `the watch ended (${body.kind}): ${a.name} was told` };
}
// The owner wrote to a ghost through this server: marked now, where its session's own hook marks it only
// when the message is read, which for one sent into a long turn is minutes later. `at` is when they sent
// it: a delivery takes seconds, and a watch the ghost started on reading it would end by its own message.
export function ownerWrote(slug, text, at = new Date()) {
  if (!M.SLUG_OK.test(String(slug)) || !M.ownerTyped(text)) return false;
  return fs.existsSync(path.join(dirOf(slug), META)) && W.markOwner(dirOf(slug), at);
}
// Whether its chat says it is watching: a live record, and nothing from the owner since.
const watching = (a, now = Date.now()) => (a.watch && a.watch.until > now && W.ownerAt(dirOf(a.slug)) <= a.watch.at ? { at: Math.floor(a.watch.at / 1000), until: Math.floor(a.watch.until / 1000), tool: a.watch.tool } : null);

const clock = (d = new Date()) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const notUp = (a) => `${a.name} is not running, so its browser is not open: it can be shown once ${a.name} is up and has used it`;
// The mode the browser is in, for the roster: off (Use a browser is off), stopped (no browser is up,
// or no session to ask), or what its tool says.
async function browserModeOf(a, on) {
  if (!on) return 'off';
  const state = browserState(a);
  if (!state || !fs.existsSync(ST.SOCK_OF(state))) return 'stopped';
  const r = await controlCall(a, { op: 'state' }, { timeout: 1500 });
  if (r.down || r.ok === false || !r.running) return 'stopped';
  return ['headless', 'visible', 'view'].includes(r.mode) ? r.mode : 'headless';
}
// `how`: window, view, or null for whichever this machine can (a window where it has a display).
async function showBrowser(a, how) {
  if (!usesBrowser(a)) throw fail(409, `Use a browser is off for ${a.name}, so there is no browser to show`);
  const mode = how === 'view' || how === 'window' ? how : browserDisplay() ? 'window' : 'view';
  if (mode === 'window' && !browserDisplay()) {
    throw Object.assign(fail(409, 'this machine has no display to show a window on: show the live view instead'), { json: { needs: 'view' } });
  }
  const r = await controlCall(a, { op: 'show', how: mode }, { timeout: GB.startMs() + 30000 });
  if (r.down) throw fail(409, notUp(a));
  if (r.ok === false) {
    const text = typeof r.text === 'string' && r.text ? r.text.slice(0, 300) : `it said ${String(r.why || 'no').slice(0, 40)}`;
    throw Object.assign(fail(409, `the browser was not shown: ${text}`), { json: { ...(r.why ? { why: String(r.why).slice(0, 40) } : {}), ...(r.why === 'no-display' ? { needs: 'view' } : {}) } });
  }
  return typeof r.mode === 'string' ? r.mode : mode === 'window' ? 'visible' : 'view';
}
export async function browserShow(body = {}, { caller = null } = {}) {
  ownerOnly(caller, 'shows a ghost\'s browser');
  const a = one(body.slug);
  if (body.how !== undefined && body.how !== null && !['window', 'view'].includes(body.how)) throw fail(400, 'how is window or view');
  const mode = await showBrowser(a, body.how ?? null);
  return { ghost: a, mode, text: `the owner took over ${a.name}'s browser at ${clock()}, ${mode === 'view' ? 'in the live view' : 'in a window'}` };
}
export async function browserHide(body = {}, { caller = null } = {}) {
  ownerOnly(caller, 'gives a ghost its browser back');
  const a = one(body.slug);
  const r = await controlCall(a, { op: 'hide' }, { timeout: GB.startMs() + 30000 });
  if (r.down) throw fail(409, notUp(a));
  if (r.ok === false) throw fail(409, `the browser was not put back: ${String(r.text || r.why || 'no answer').slice(0, 300)}`);
  return { ghost: a, mode: typeof r.mode === 'string' ? r.mode : 'headless', text: `the owner gave ${a.name}'s browser back at ${clock()}` };
}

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
  const d = G.decide(tool, input, g, ctx, { computer: usesComputer(a), skip: skipsAsking(a) });
  // Under Use this computer, what would have been held runs, and the route keeps one audit row of
  // it in words (never the command line): what it was, and why it would have been asked. A call that
  // only Skip permissions let through says so instead: with Use this computer alone it was asked.
  if (d.verdict === 'allow' && d.ran) {
    const skip = d.ran.some(x => x.skip);
    return { a, verdict: 'allow', ran: skip ? 'skip_ran' : 'computer_ran',
             text: `${skip ? 'went through under Skip permissions' : 'ran under Use this computer'}: ${M.holdPlain({ acts: d.ran.map(G.actOf) }, g.rules)}` };
  }
  if (d.verdict === 'allow') return { a, verdict: 'allow', text: 'nothing to ask' };
  if (d.verdict === 'deny') {
    return { a, verdict: 'deny', text: d.hands ? `refused, its own clicks or keys: ${d.protected}` : `refused: ${d.protected}`, reason: d.reason };
  }
  return { a, ...holdOrOnce(a, g, d, tool) };
}
// A call the guard held (a tool call, or a press on the screen): let through once if the owner
// said Allow once to exactly it, else written down as waiting on them, once. ANY NUMBER MAY WAIT: a
// fourth was refused here, so a ghost with three open boxes could ask for nothing else, and sat.
//   `since`: from when a press in the ghost's browser is on a page that is not the one before it, because its
// session ended or the ghost filled it in again (lib/ghost-browser.mjs renew). A yes is for one press on the page
// as it was, and a Once is kept by what the press is, which on the page that came back is the same: the "Continue"
// allowed for the old one would have sent the new one. So a yes to a box from before then is dropped, and the
// owner is asked again in a box that says why. A box still open from before is the one box for it, from now on.
// A box is dated in whole seconds, so one from that very second counts as from before: asked once more, at worst.
function holdOrOnce(a, g, d, tool, { since = 0 } = {}) {
  const now = nowS();
  const askedAt = (id) => one(a.slug).holds.find(h => h.id === id)?.at ?? 0;
  const past = (o) => since > 0 && o.fp === d.fp && askedAt(o.hold) <= Math.floor(since);
  const all = g.once.filter(o => now - o.at < G.LIMITS.onceTtl), live = all.filter(o => !past(o)), dropped = all.length > live.length;
  if (dropped) { g = { ...g, once: live }; saveGuard(a, g); }
  const once = live.find(o => o.fp === d.fp);
  if (once) {
    // Spent here, before the call runs: two copies of the same call made at once get one run.
    saveGuard(a, { ...g, once: live.filter(o => o !== once) });
    update(one(a.slug), { holds: one(a.slug).holds.map(h => (h.id === once.hold ? { ...h, ran: now } : h)) });
    return { verdict: 'allow', text: 'allowed once' };
  }
  // Read again here: `a` is from before the check, and a list written back from it would lose what
  // was asked or answered since.
  const holds = one(a.slug).holds, open = holds.filter(h => !h.state);
  const same = open.find(h => h.fp === d.fp);
  if (same && since > 0 && same.at <= Math.floor(since)) {
    const anew = { ...same, at: now, acts: withAgain(same.acts) };
    update(one(a.slug), { holds: holds.map(h => (h === same ? anew : h)) });
    return { verdict: 'hold', hold: anew, reason: M.heldReason(anew, g.rules, { open: open.length, again: true }), text: `still waiting, now for a new page: ${M.holdPlain(anew, g.rules)}` };
  }
  if (same) return { verdict: 'hold', hold: same, reason: M.heldReason(same, g.rules, { open: open.length, again: true }), text: `still waiting: ${M.holdPlain(same, g.rules)}` };
  const h = { id: askId(), at: now, fp: d.fp, tool: tool.slice(0, 120), acts: dropped ? withAgain(d.acts.map(G.actOf)) : d.acts.map(G.actOf), state: null, answeredAt: 0, ran: 0 };
  update(a, { holds: G.holdsKept([...holds, h]) });
  return { verdict: 'hold', hold: h, reason: M.heldReason(h, g.rules, { open: open.length + 1 }), text: `held: ${M.holdPlain(h, g.rules)}` };
}

const withAgain = (acts) => acts.map(x => ({ ...x, reasons: [...new Set([...(x.reasons || []), 'again'])].slice(0, 8) }));

// Two Always answers are the same allow only when every field that says what it covers is the same:
// one for a press on the screen is its program, name and type, or its program alone for the person's
// mouse and keyboard. Without those, every screen allow read as the first one, and the second was dropped.
const allowKey = (x) => [x.kind, x.method, x.host, x.path, x.program, x.tool, x.fp, x.process, x.name, x.type, x.hands, x.origin, x.action].map(v => v ?? '').join('|');
export async function answerHold(body = {}, { caller = null, send = null } = {}) {
  ownerOnly(caller, 'answers what a ghost asked to do');
  const pressed = new Date();
  const a = one(body.slug), t = needProject();
  const h = a.holds.find(x => x.id === body.id);
  if (!h) throw fail(404, `${a.name} is not waiting on '${body.id}'`);
  if (h.state) throw fail(409, 'that is already answered');
  const answer = body.answer;
  if (!['once', 'always', 'no'].includes(answer)) throw fail(400, 'the answer is once, always or no');
  // One that could reach the browsers' sign-ins is asked every time (lib/ghost-guard.mjs onceOnly):
  // refused before anything is kept, so the hold still asks. A card from before this offered Always.
  // A sign-in's first submit (lib/ghost-guard.mjs browserDecide, login) is asked once too: its Once
  // names the login page, which an Always could not. So is what pays.
  const login = h.acts.find(x => x.kind === 'browser' && (x.reasons || []).includes('login') && typeof x.login === 'string');
  if (answer === 'always' && h.acts.some(G.onceOnly)) throw fail(409, login ? 'this can only be allowed once: it says which page is the sign-in\'s login, and only that page is let through from then on'
    : h.acts.some(x => x.enrol === true) ? 'this can only be allowed once: it reaches a page that adds a passkey or a device here, so it is asked every time'
    : h.acts.some(x => (x.reasons || []).some(r => r === 'pay' || r === 'money')) ? 'this can only be allowed once: it spends money, so it is asked every time'
    : 'this can only be allowed once: it could read the browsers\' sign-ins, so it is asked every time');
  const g = guardNow(a), now = nowS();
  let next = g;
  // Its Once is kept on the sign-in, never as a Once for the press: the password's grant lets the
  // press through when the ghost presses it again, and a Once kept too would let a second one through.
  if (answer === 'once' && login && !SI.learnLogin(ghostsHome(), a, login.signin, login.origin, login.login))
    throw fail(409, 'that sign-in was changed or removed since this was asked, so no login page was kept: say no, and it asks again');
  if (answer === 'once' && !login) next = { ...g, once: [...g.once.filter(o => now - o.at < G.LIMITS.onceTtl && o.fp !== h.fp), { fp: h.fp, hold: h.id, at: now }] };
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
  W.markAnswered(dirOf(a.slug), pressed);
  let warning = null;
  if (send) {
    const s = await send(t, a.slug, M.holdNote(h, answer, g.rules, { mouse: G.mouseOnly(h.acts, g.rules) }));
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
  // The screen's own three (lib/ghost-guard.mjs screenDecide), beside the four.
  const sc = body.screen && typeof body.screen === 'object' ? body.screen : {};
  const screen = { ...g.screen };
  for (const k of G.SCREEN_SWITCHES) if (typeof sc[k] === 'boolean') screen[k] = sc[k];
  saveGuard(a, { ...g, switches, screen });
  return { ghost: one(a.slug), switches, screen };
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
    const s = await send(t, a.slug, M.ruleNote(r.id, words, usesScreen(a)), { after_turn: true });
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
  if (!rule) throw fail(400, 'a rule is --method (or "*") with --host host:port and --path, or --program name, or --tool name, or --click name');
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

// ── a copy for a teammate (Ghosts for companies: ee/team/server/share.mjs) ────────────────────
// One person shares a ghost they made with one teammate on the same Team server, as a COPY: the
// same job, skills and rules, made in the teammate's own space, with none of the maker's data.
// The Team server carries a bundle (lib/ghost-bundle.mjs) from the maker's space to the
// teammate's and nothing else: there is no path between two spaces, and these three verbs are
// reached only through the space's gate (ee/ghosts-team/space/gate.mjs /gate/share/*), which the
// browser's relay is never let near. Each is the owner's: a ghost cannot share itself, take in a
// copy, or take anything back.
//   shareOut  the bundle of one ghost of this space's own. A copy is not its holder's to pass on:
//             only the person who made a ghost shares it.
//   shareIn   the ghost made from a bundle, by create() like any other (the memory gate, the
//             name, the automations its routines become), with each skill's files written into a
//             folder that did not exist, and every copied rule and allow marked `from` the maker.
//             Its switches are a new ghost's; nothing the maker had switched is carried.
//   shareBack the maker's take-back, which can only NARROW the copy: it removes allows the maker
//             gave (the copy asks again). An Ask-first rule is not taken back this way, since
//             removing one would let the copy do without asking what it asks about now; and
//             nothing is ever added. Every id must be the maker's, or nothing changes.
const failEs = (status, en, es) => Object.assign(fail(status, en), { json: { text_es: es } });
export function shareOut(body = {}, { caller = null, auto = null } = {}) {
  ownerOnly(caller, 'shares a ghost');
  const a = one(body.slug);
  if (a.copiedFrom) throw failEs(403, `${a.name} is a copy ${a.copiedFrom.name} shared with you: only the person who made a ghost shares it`,
    `${a.name} es una copia que ${a.copiedFrom.name} compartió contigo: solo quien hizo un ghost lo comparte`);
  if (a.setup && a.setup.step !== 'done') throw failEs(409, `${a.name} is still being set up`, `${a.name} todavía se está configurando`);
  const pre = `${a.name} · `;
  const routines = [];
  for (const id of a.routines) {
    const x = auto && auto.get(id);
    if (!x || !x.trigger) continue;
    const own = String(x.name || '').startsWith(pre) ? String(x.name).slice(pre.length).trim() : '';
    const tr = x.trigger;
    routines.push({ mode: tr.mode, days: tr.days, date: tr.date, at: tr.at, prompt: x.steps?.[0]?.prompt || '',
                    ...(own && !/^routine \d+$/.test(own) ? { about: own } : {}) });
  }
  const g = guardNow(a);
  const bundle = B.checkBundle({
    v: B.VERSION, ghost: { name: a.name, color: a.color, about: a.about, role: a.role },
    skills: B.readSkills(skillsRoot(a.slug)), routines,
    rules: g.rules.filter(r => r.state === 'on' && r.rule).map(r => ({ id: r.id, words: r.words, rule: r.rule })),
    allows: g.allows.filter(x => HANDED.has(x.kind)).map(({ at, from, copied, ...x }) => x),
  });
  return { ghost: a, bundle };
}

export async function shareIn(body = {}, { auto = null, client = null, caller = null, start = startSession } = {}) {
  ownerOnly(caller, 'takes in a ghost a teammate shared');
  const b = B.checkBundle(body.bundle);
  const f = body.from && typeof body.from === 'object' ? body.from : {};
  const by = typeof f.id === 'string' && B.PERSON_OK.test(f.id) ? f.id : null;
  if (!by) throw fail(400, 'a shared ghost says who shared it');
  const byName = String(f.name || '').replace(/\s+/g, ' ').trim().slice(0, 60) || by;
  const offer = typeof body.offer === 'string' && /^[a-f0-9]{12,32}$/.test(body.offer) ? body.offer : null;
  const name = typeof body.name === 'string' && body.name.trim() ? body.name : b.ghost.name;
  const r = await create({ name, color: b.ghost.color, about: b.ghost.about, role: b.ghost.role, routines: b.routines },
                         { auto, client, start: null, roleOptional: true });
  const slug = r.ghost.slug, root = skillsRoot(slug);
  try {
    for (const s of b.skills) {
      const top = path.join(root, s.dir);
      fs.mkdirSync(top);
      for (const x of s.files) {
        // checkBundle refused any path that is not a plain relative name; this is the same
        // question asked again where the file is written, of the path as it will be written.
        const to = path.resolve(top, x.path);
        if (!to.startsWith(top + path.sep)) throw fail(422, `${s.dir}/${x.path} is outside its skill's folder`);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, x.text, { flag: 'wx', mode: 0o644 });
      }
    }
  } catch (e) {
    await remove(slug, { auto, client }).catch(() => {});
    throw e;
  }
  const now = nowS();
  const a = one(slug), g = guardNow(a);
  saveGuard(a, { ...g,
    rules: b.rules.map(x => ({ id: x.id, words: x.words, at: now, state: 'on', rule: x.rule, from: by, copied: true })),
    allows: b.allows.map(x => ({ ...x, at: now, from: by, copied: true })) });
  update(one(slug), { copiedFrom: { by, name: byName, ghost: b.ghost.name, at: now, ...(offer ? { offer } : {}) } });
  const t = needProject();
  const s = withSaid(t, one(slug), start ? await start(t, slug) : { ok: true, text: 'not started' });
  if (start) began(t, slug, 'create', s);
  return { ghost: one(slug), from: { id: by, name: byName }, source: b.ghost.name, started: s.ok, text: s.text, said: s.said, problems: r.problems };
}

export function shareBack(body = {}, { caller = null } = {}) {
  ownerOnly(caller, 'takes back what was shared');
  const a = one(body.slug);
  const by = typeof body.from === 'string' ? body.from : '';
  if (!a.copiedFrom || !by || a.copiedFrom.by !== by) throw fail(403, `${a.name} is not a copy ${by || 'that person'} shared, so there is nothing of theirs to take back`);
  const want = [...new Set((Array.isArray(body.ids) ? body.ids : []).filter(x => typeof x === 'string'))].slice(0, G.LIMITS.allows + G.LIMITS.rules);
  if (!want.length) throw fail(400, 'say which of what was shared to take back');
  const g = guardNow(a);
  const theirs = (x) => x.copied === true && x.from === by;
  const taken = [], already = [];
  for (const id of want) {
    const rule = g.rules.find(x => x.id === id), allow = g.allows.find(x => x.id === id);
    if (rule) throw fail(403, theirs(rule)
      ? `"${rule.words}" is an Ask first rule: taking it back would let ${a.name} do that without asking. Only the person whose copy it is removes one`
      : `that rule is not one ${a.copiedFrom.name} gave ${a.name}`);
    if (!allow) { already.push(id); continue; }
    if (!theirs(allow)) throw fail(403, `that is not something ${a.copiedFrom.name} gave ${a.name}, so it is not theirs to take back`);
    taken.push(allow);
  }
  if (taken.length) saveGuard(a, { ...g, allows: g.allows.filter(x => !taken.includes(x)) });
  return { ghost: one(a.slug), by: a.copiedFrom.name, taken: taken.map(x => ({ id: x.id, says: G.ruleWords(x.kind === 'http' ? x : x.kind === 'program' ? { program: x.program } : { tool: x.tool }) })), already };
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
  { const map = screenNow(); if (Object.hasOwn(map, slug)) { delete map[slug]; writeScreen(map); } }
  { const map = browserNow(); if (Object.hasOwn(map, slug)) { delete map[slug]; writeBrowser(map); } }
  filledFor.delete(slug);
  fs.rmSync(exemptFile(t, slug), { force: true });
  // Its browser's state goes with it: the profile is the sessions it was signed in with, and a ghost
  // made again under this name is keyed by its new date and starts fresh (lib/ghost-state.mjs).
  // The rest of its folder is kept, as below; this is not its work.
  { const st = browserState(a); if (st) fs.rmSync(st, { recursive: true, force: true }); }
  const to = path.join(ghostsHome(), REMOVED, `${slug}-${nowS()}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(dirOf(slug), to);
  // Removed with Use this computer on, it counts as turned off: a listener it left at another
  // ghost's socket is still there (computerHeld).
  const map = computerNow(), wasOn = usesComputer(a, map);
  if (Object.hasOwn(map, slug) || wasOn) {
    delete map[slug];
    computerWentOff(t, map, wasOn ? a : null, list());
    writeAtomic(path.join(ghostsHome(), G.COMPUTER_FILE), `${JSON.stringify(map, null, 2)}\n`);
  }
  return { name: a.name, stopped: s.ok, kept: to.replace(os.homedir(), '~') };
}

// ── the routes: GET /api/ghosts, POST /api/ghosts/<verb> ─────────────────────────────────────
// deps: { auto, grid(t) → {json:{cards}}|{error}, assertion() → null|{error}|{…},
//         passkey() → null|{error}|{…}, client, caller, serialize(fn), audit(row), start(t, slug, opts) }.
// Returns {status, json}.
// `new` and `remove` start or stop a process on this machine, so they take a fresh passkey as
// fleet_spawn and fleet_stop do — a local request (fleet-ghost, the desktop at localhost) carries
// local trust in its place (`assertion`). The owner's switches that hand a ghost more than a session
// take `passkey` instead, which local trust never answers (PASSKEY_ON). A refusal is 428 with
// needs:'passkey', never 401, which the phone reads as a dead session token.
export const VERBS = ['new', 'setup', 'edit', 'principal', 'heartbeat', 'routine-add', 'routine-remove', 'start', 'stop-turn', 'remove', 'ask', 'ask-answer',
  'guard', 'guard-check', 'hold-answer', 'rule-add', 'rule-propose', 'rule-confirm', 'rule-remove', 'allow-remove', 'skill-remove', 'hand',
  'computer', 'skip', 'screen', 'screen-check', 'screen-setup', 'share-out', 'share-in', 'share-back', 'signin',
  // A ghost's own browser (lib/ghost-browser.mjs): the owner's switch, the check before every call,
  // and the owner taking it and giving it back.
  'browser', 'browser-check', 'browser-show', 'browser-hide',
  // The ghost's own two: a watch on a page the owner has a step in, and its open question taken back.
  'watch', 'ask-withdraw',
  // A ghost's sign-ins to sites (lib/ghost-signins.mjs), none of them a PAIR_VERB.
  ...SI.VERBS,
  // The doors texts come in by for sign-in codes, and this Mac's Messages (lib/otp-sms.mjs).
  ...SMS.VERBS,
  // What it learned from its owner's corrections: the switch, and Keep or Undo on one (lib/ghost-learn.mjs).
  'learn', 'lesson',
  // The language the owner's app is set to, told to every ghost (setLang).
  'lang'];
// WHAT A PAIRED MACHINE MAY DO TO A GHOST HERE (fleet-serve, PAIRED HOSTS): talk to it and keep it
// going, never change what it is. Making one and introducing it (setup), starting a stopped one and
// stopping a turn, answering a call it held and a question it asked: each is what the owner does
// in its chat. Everything else is a setting of the ghost — its name and colour, Ask me first, its
// rules, its Always list, its skills, its schedules, which one stays up, whether it may use this
// computer — or removes it, and stays with the machine it runs on, so another machine can never
// widen what this one's ghosts may do. `new` is the CLI's one-shot make-and-start, never the
// screen's, so it stays here too. Read by the home host before it forwards and by this host before
// it serves: one list, two checks. The live view of a ghost's browser (browser-view) crosses too:
// it is the owner using the browser the ghost has, not a setting of it, and fleet-serve answers it
// itself (lib/ghost-view.mjs), never this module's route.
// Showing a ghost's browser and giving it back are the owner's hands on it, as answering its ask is
// (and Show the browser in that ask is one): they cross. Use a browser itself is a setting, and stays.
// Keep and Undo on a lesson are answers in its chat, where the summary is, and can widen nothing (a lesson is
// text); whether it learns at all is a setting, and stays.
export const PAIR_VERBS = new Set(['setup', 'start', 'stop-turn', 'hold-answer', 'ask-answer', 'lesson', 'browser-view', 'browser-show', 'browser-hide']);
// share-in makes and starts a ghost as `new` does. The share verbs are not PAIR_VERBS: a copy is
// made, sent and taken back only through the Team server, never by another machine.
const PASSKEY = new Set(['new', 'remove', 'share-in']);
// Signing in to Claude AGAIN is over a sign-in that may work, so it takes the passkey its finish takes, and
// is the owner's alone to begin. A first one takes none here, as below.
const signsAgain = (verb, body) => verb === 'signin' && body?.again === true;
// setup starts a session only with its last answer, so only that answer asks for the passkey:
// making "Ghost" when the page opens writes a folder and starts nothing. Use this computer hands a
// ghost the whole account, so turning it on does too; turning it off takes nothing away from anyone. Use the screen
// hands it the person's mouse and keyboard, so turning that on does too. Use a browser lets it act
// on the web as the sites it is signed in to, and reading this Mac's Messages (sms-mac) reads every
// text that comes in: both on need one too, and both off need none. Skip permissions stops the asking
// Use this computer leaves, so its on is a step of its own.
//   LOCAL TRUST NEVER STANDS IN FOR THESE. Local trust is any process of the owner's account
// that reaches the loopback, and a ghost that uses this computer is one: with local trust answering
// for the passkey, `node -e fetch(...)` from its own shell turned on a browser, this Mac's Messages,
// or Use this computer for itself or a teammate, and the route's `by` check never saw it. So each
// on takes a passkey touched for it now (deps.passkey, fleet-serve freshPasskey), at the desk too.
// Use the screen is among them because it is part of Use this computer: it works only while that
// is on (screenCheck), and it widens it to the person's own mouse and keyboard.
const PASSKEY_ON = new Set(['computer', 'skip', 'screen', 'browser', 'sms-mac']);
// The three switches about the screen's presses (setSwitches `screen`) are the other way round: on
// asks, so OFF is what lets more through, and off is what takes the passkey.
const screenLoosened = (verb, body) => verb === 'guard' && !!body?.screen && typeof body.screen === 'object' && G.SCREEN_SWITCHES.some(k => body.screen[k] === false);
const switchOn = (verb, body) => (PASSKEY_ON.has(verb) && body?.on === true) || screenLoosened(verb, body);
// A ghost asking to turn one on (its `by`) is refused for being a ghost, in the words its own verb
// refuses it with (ownerOnly), before a passkey is asked of it: "needs a passkey" would read as a
// step it could take.
const SWITCH_WHAT = { computer: 'lets a ghost use this computer', skip: 'lets a ghost skip permissions', guard: 'changes what a ghost asks first', screen: 'lets a ghost use the screen', browser: 'lets a ghost use a browser',
  'sms-mac': 'decides whether this Mac\'s Messages is read' };
const needsPasskey = (verb, body) => PASSKEY.has(verb) || (verb === 'setup' && body?.answer?.step === 'role') || switchOn(verb, body) || signsAgain(verb, body);
// The team's changes to another ghost, refused when that ghost uses this computer (notOnComputer).
const TEAM_CHANGES = { setup: 'sets up', edit: 'changes', principal: 'makes principal', heartbeat: 'sets the heartbeat of',
  'routine-add': 'gives routines to', 'routine-remove': 'takes routines from', hand: 'hands allows to' };
const http = (status, json) => ({ status, json: { ok: status < 400, ...json } });

export async function route({ method, p, body = {}, deps }) {
  if (p !== '/api/ghosts' && !p.startsWith('/api/ghosts/')) return null;
  const { auto = null, client = null, caller = null, serialize = (fn) => fn(), audit: audit0 = () => {}, start = startSession, send = null, ports = [] } = deps;
  const ctx = { auto, client, caller, start, send, ports };
  let confirmed = null;
  const audit = (row) => audit0(confirmed ? { ...row, confirmed } : row);
  try {
    if (p === '/api/ghosts' && method === 'GET') return http(200, await view(deps));
    if (p === '/api/ghosts/claude' && method === 'GET') return http(200, await claudeView({ account: deps.account || claudeAccount, fresh: true, serialize, audit }));
    // The Mac's setup sheet, waiting to see the owner's switches land: asked again each time.
    if (p === '/api/ghosts/screen-here' && method === 'GET') return http(200, screenStateNow({ fresh: true }));
    if (method !== 'POST') return http(405, { text: 'POST only' });
    const verb = p.slice('/api/ghosts/'.length);
    if (!VERBS.includes(verb)) return http(404, { text: `no such endpoint: ${p}` });
    if (switchOn(verb, body)) ownerOnly(caller, SWITCH_WHAT[verb]);
    if (signsAgain(verb, body)) ownerOnly(caller, 'signs in to Claude again');
    if (needsPasskey(verb, body)) {
      // A caller that offers no passkey of its own gets none: never the session's assertion instead.
      // EACH NAMES ITS PURPOSE, `<verb> ghost`, as the phone does (web/src/adapter-extras.js): an
      // assertion touched for another is refused with a 400 that asks for it again, and the row
      // writes this route's word, never the caller's (fleet-serve headerAssertion).
      const want = `${verb} ghost`;
      const a = switchOn(verb, body) ? (deps.passkey ? deps.passkey(want) : null) : deps.assertion ? deps.assertion(want) : null;
      if (a?.why === 'purpose') return http(400, { needs: 'passkey', why: 'purpose', text: a.error });
      // A switch turned on by a passkey touched now: its rows say so, as every passkey-gated route's
      // do (`passkey:<purpose>`), and never 'local', which this request may also carry and which
      // turned nothing on.
      if (a && !a.error && switchOn(verb, body)) confirmed = `passkey:${typeof a.purpose === 'string' && a.purpose ? a.purpose.slice(0, 40) : 'unnamed'}`;
      if (!a || a.error) return http(428, { needs: 'passkey', text: a?.error || (verb === 'computer' ? 'this lets a ghost use this computer without asking, so it needs a fresh passkey assertion in X-Fleet-Assertion'
        : verb === 'skip' ? 'this lets a ghost press and run what it would have asked about, so it needs a fresh passkey assertion in X-Fleet-Assertion'
        : verb === 'guard' ? 'this lets a ghost press that on the screen without asking, so it needs a fresh passkey assertion in X-Fleet-Assertion'
        : verb === 'screen' ? 'this lets a ghost use the screen, so it needs a fresh passkey assertion in X-Fleet-Assertion'
        : verb === 'browser' ? 'this lets a ghost use a browser of its own, signed in as you, so it needs a fresh passkey assertion in X-Fleet-Assertion'
        : verb === 'sms-mac' ? 'this lets ghostfleet read every text that comes in to this Mac, so it needs a fresh passkey assertion in X-Fleet-Assertion'
        : verb === 'signin' ? 'this signs in to Claude again on this machine, so it needs a fresh passkey assertion in X-Fleet-Assertion'
        : `this ${verb === 'remove' ? 'stops' : 'starts'} a session on this machine, so it needs a fresh passkey assertion in X-Fleet-Assertion`) });
    }
    const slug = typeof body.slug === 'string' ? body.slug : null;
    // A GHOST'S SIGN-INS (lib/ghost-signins.mjs), outside the one-at-a-time queue below: a fill can
    // wait minutes for an emailed code, and the owner's writes queue inside. Its row's words are the
    // verb's `output` where it has one, and no answer of it carries a value.
    if (SI.VERBS.includes(verb)) {
      let out;
      try { out = await SI.route(verb, body, { caller, client, serialize, list, one, needProject, dirOf, home: ghostsHome, ownerOnly, control: controlCall, computerOn: computerHeld }); }
      catch (e) {
        audit({ verb: `ghost_${verb.replace('-', '_')}`, subject: e.subject || slug || '-', ok: false, output: e.message });
        // Its Spanish too, where the refusal has one (keys turned off): the owner's sign-in sheet
        // shows it (web/ui/ghost-logins.jsx said).
        return http(e.status || 500, { text: e.message || 'internal error', ...(typeof e.why === 'string' ? { why: e.why } : {}),
          ...(typeof e.json?.text_es === 'string' ? { text_es: e.json.text_es } : {}) });
      }
      audit({ verb: `ghost_${verb.replace('-', '_')}`, subject: out.subject, ok: true, output: out.output ?? out.json.text });
      // The password or code this server just filled into a ghost's browser: that form's first submit,
      // on the sign-in's own site, goes through unheld within a few minutes, and its code's once
      // (browserCheck, THE SIGN-IN SUBMIT).
      const f = out.filled;
      if (verb === 'browser-fill' && f && (f.what === 'password' || f.what === 'code')) noteFilled(out.subject, f.signin, f.origin, f.what, nowS(), f.form);
      return http(200, out.json);
    }
    // THE DOORS FOR TEXTS (lib/otp-sms.mjs): the owner's, on this machine. The token a door is
    // opened with is in sms-token's answer once and never in its row.
    if (SMS.VERBS.includes(verb)) {
      let out;
      try { out = await SMS.route(verb, body, { caller, ownerOnly, url: deps.origin || '' }); }
      catch (e) {
        audit({ verb: `ghost_${verb.replaceAll('-', '_')}`, subject: e.subject || '-', ok: false, output: e.message });
        return http(e.status || 500, { text: e.message || 'internal error' });
      }
      audit({ verb: `ghost_${verb.replaceAll('-', '_')}`, subject: out.subject, ok: true, output: out.output });
      return http(200, out.json);
    }
    // THE OWNER TAKES A GHOST'S BROWSER, and gives it back: outside the queue every write takes, since
    // a window can take seconds to come up. One row each, in words, with the time.
    if (verb === 'browser-show' || verb === 'browser-hide') {
      const r = verb === 'browser-show' ? await browserShow(body, ctx) : await browserHide(body, ctx);
      audit({ verb: `ghost_${verb.replace('-', '_')}`, subject: r.ghost.slug, ok: true, output: r.text });
      return http(200, { mode: r.mode, text: r.text });
    }
    const shown = verb === 'ask-answer' ? await browserAskShow(body, ctx) : null;
    // hand names its helper as `slug` too (handOver); a principal with none named changes the old one.
    if (TEAM_CHANGES[verb]) {
      const target = verb === 'principal' && !slug ? list().find(x => x.principal)?.slug : slug;
      await serialize(async () => notOnComputer(caller, target, TEAM_CHANGES[verb]));
    }
    // SIGN IN TO CLAUDE, from the sheet (web/ui/claude-signin.jsx): starts the sign-in in its own
    // pane and hands back the page to open and the record to finish against. No passkey here, as
    // Start takes none: nothing is signed in until the code is finished, and that finish is the
    // account sign-in's verb, which asks for a fresh one. The URL stays out of the audit.
    //   ITS WAIT IS NOT IN THE QUEUE. It looks at Claude for up to SIGNIN_WAIT, and every change to a
    // ghost and the keeper's restarts take that queue (A START IS NOT WAITED FOR IN THE QUEUE, above):
    // the project is made in it, and the wait for Claude is not.
    if (verb === 'signin') {
      const t = await serialize(async () => ensureProject());
      const r = await openSignin({ project: t, again: signsAgain(verb, body), account: deps.account || claudeAccount, ...(deps.signinPane ? { pane: deps.signinPane } : {}),
        ...(deps.signinWait ? { deadline: deps.signinWait } : {}) });
      const json = r.signedIn ? { signedIn: true, text: 'Claude is signed in on this machine' } : { ...r, text: 'sign-in ready' };
      audit({ verb: 'ghost_signin', subject: SIGNIN_PANE, ok: true, output: json.text });
      return http(200, json);
    }
    const out = await serialize(async () => {
      switch (verb) {
        case 'new': {
          const r = await create(body.ghost || {}, ctx);
          return { subject: r.ghost.slug, ok: r.started, json: { started: r.started, ghost: r.ghost, problems: r.problems,
            text: r.started ? `${r.ghost.name} is starting` : r.said || `${r.ghost.name} was made, but its session did not start: ${r.text}`,
            ...(r.problems.length ? { warning: r.problems.join(' · ') } : {}) } };
        }
        case 'setup': {
          const r = await setup(body, ctx);
          const s = r.started;
          return { subject: r.ghost.slug, ok: !s || s.ok, json: { ghost: r.ghost, made: r.made, started: s ? s.ok : null,
            text: s ? (s.ok ? `${r.ghost.name} is starting` : s.said || `${r.ghost.name} is set up, but its session did not start: ${s.text}`)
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
          return { subject: slug, json: { ghost: a, text: a.reload ? `${a.name} is changed, and restarts on the same chat to take it in` : `${a.name} is changed`, ...(warning ? { warning } : {}) } };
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
          const t = needProject(), a = one(slug);
          needRoom(t, { cap: false });
          // A pane agent-here holds open after its agent exited is a session by that name, and
          // fleet-companion refuses a name that is running: it is ended by its id first.
          const life = lifeOf(t, a.slug, new Map((tmuxRows(t, ['list-sessions', '-F', '#{session_name}\t#{session_id}']) || []).map(([n, id]) => [n, id])));
          if (life.state === 'dead' && life.held) killHeld(t, life.held, a.slug);
          const s = await start(t, a.slug, { resume: true });
          // Up on the sign-in screen: said as that, and written down as the keeper would, so the
          // roster says the same and the keeper leaves it where it is.
          const asks = s.ok ? null : signinOnPane(t, a.slug);
          const what = (w) => w === FIRST_RUN ? 'Claude\'s first-run setup' : `a ${w}`;
          if (asks) {
            update(one(a.slug), { signin: { at: nowS(), why: asks }, crashed: null, restarts: [], waiting: null });
            throw fail(409, `${a.name} came up asking for ${what(asks)}: Claude is not signed in on this machine. Sign in, then start it again.`);
          }
          if (!s.ok) {
            const said = gaveUpLine(t, a, s);
            // Up, and waiting for them, or closed by their own No: neither is a failure, and what was said to
            // Claude or is asked by it is in its chat.
            if (opened(one(a.slug), opensAfter(t, a.slug, s), 'owner')) return { subject: slug, ok: false, output: said ? `${said} (${scrub(s.text)})` : null, json: { ghost: one(a.slug), text: said || s.text } };
            throw Object.assign(fail(409, said || s.text || 'it did not start'), said ? { output: `${said} (${scrub(s.text)})` } : {});
          }
          // Up, and signed out: started, and said as what it is, since it cannot answer anything.
          const out = began(t, a.slug, 'owner', s);
          return { subject: slug, json: { text: out ? `${a.name} is up, but Claude is not signed in on this machine: sign in from its session (/login).` : s.text } };
        }
        // ITS STOP: the turn it is on, ended the way a session's Stop ends one (fleet_interrupt), and
        // nothing more — the ghost stays up and answers the next message. A route of its own rather
        // than the session's verb so it can cross a pairing as a ghost's, not as every session's.
        case 'stop-turn': {
          const a = one(slug);
          if (!deps.interrupt) throw fail(501, 'stopping a turn needs the server');
          const s = await deps.interrupt(needProject(), a.slug);
          if (!s.ok) throw fail(409, s.text || `${a.name}'s turn did not stop`);
          return { subject: a.slug, json: { text: s.text || `${a.name} stopped` } };
        }
        case 'remove': { const r = await remove(slug, ctx); return { subject: slug, json: { text: `${r.name} is removed; its folder is kept at ${r.kept}` } }; }
        case 'ask': {
          const r = await ask(body, ctx);
          return { subject: r.ghost.slug, json: { ask: r.ask, text: `asked the owner${r.ask.key ? ` for ${r.ask.key.label}` : ''}: their answer comes as their next message${r.ask.key ? `, saying the name it is saved under (${r.ask.key.name})` : ''}${r.closed ? '. Your earlier question was still open, and they have written since, so its box is closed with no answer' : ''}` } };
        }
        case 'ask-withdraw': {
          const r = withdrawAsk(body, ctx);
          return { subject: r.ghost.slug, json: { text: 'your question is taken back: its box is closed, with no answer' } };
        }
        case 'watch': {
          const r = await watchPage(body, ctx);
          return { subject: r.a.slug, json: { ...(r.watch ? { watch: r.watch, replaced: r.replaced } : { sent: r.sent }), text: r.text } };
        }
        case 'ask-answer': {
          // The text names what was saved, never what was typed: it is what the audit row keeps.
          const r = await answerAsk(body, { ...ctx, shown });
          const k = r.ask.answered;
          // Show the browser, in the ghost's own ask: the takeover is a row of its own, as the press is.
          if (r.shown) audit({ verb: 'ghost_browser_show', subject: r.ghost.slug, ok: true,
            output: `the owner took over ${r.ghost.name}'s browser at ${clock()}, ${r.shown === 'view' ? 'in the live view' : 'in a window'}, answering its ask` });
          return { subject: r.ghost.slug, json: { ask: r.ask, ...(r.shown ? { shown: r.shown } : {}), text: k.kind === 'skip' ? 'skipped' : k.kind === 'saved' ? `saved as ${k.name}` : 'answered' } };
        }
        case 'guard-check': {
          const r = await guardCheck(body, ctx);
          return { subject: r.a.slug, ok: r.verdict === 'allow', ...(r.ran ? { verb: r.ran } : {}), json: { verdict: r.verdict, ...(r.reason ? { reason: r.reason } : {}), ...(r.hold ? { hold: r.hold.id } : {}), text: r.text } };
        }
        case 'hold-answer': {
          const r = await answerHold(body, ctx);
          const said = { once: 'allowed once', always: 'allowed from now on', no: 'not allowed' }[r.hold.state];
          return { subject: r.ghost.slug, json: { hold: r.hold, text: said, ...(r.warning ? { warning: r.warning } : {}) } };
        }
        // Its row says which way it went and never the lesson: the audit is kept outside the ghost's profile.
        case 'learn': { const r = setLearn(body, ctx); return { subject: r.ghost.slug, json: { on: r.on, lessons: r.lessons, text: `Learn from corrections: ${r.on ? 'on' : 'off'}` } }; }
        case 'lesson': { const r = answerLesson(body, ctx); return { subject: r.ghost.slug, json: { lessons: r.lessons, text: r.act === 'keep' ? 'a lesson is kept' : r.on ? 'a lesson is back in use' : 'a lesson is undone' } }; }
        case 'lang': { const r = setLang(body, ctx); return { subject: '-', json: { lang: r.lang, text: `language: ${r.lang}` } }; }
        case 'guard': { const r = setSwitches(body, ctx); return { subject: r.ghost.slug, json: { switches: r.switches, screen: r.screen, text: 'saved' } }; }
        // Who and when are the audit row's own (client, ts); its output says which way it went.
        case 'computer': {
          const r = setComputer(body, ctx);
          // The others it restarts, to start their browsers anew (computerWentOff), are named too.
          const names = r.others.map(x => x.name), also = names.length
            ? ` ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} restart` : `${names[0]} restarts`} too, to start ${names.length > 1 ? 'their browsers' : 'its browser'} anew` : '';
          const text = (r.restart === 'restarting' ? `Use this computer: off. ${r.ghost.name} restarts on the same chat, once it is not in the middle of something`
            : r.on ? 'Use this computer: on' : 'Use this computer: off') + (also ? `.${also}` : '');
          return { subject: r.ghost.slug, json: { computer: r.on, restarting: r.restart === 'restarting', others: r.others.map(x => x.slug), text } };
        }
        case 'skip': {
          const r = setSkip(body, ctx);
          return { subject: r.ghost.slug, json: { skip: r.on, text: `Skip permissions: ${r.on ? 'on' : 'off'}` } };
        }
        case 'screen': {
          const r = setScreen(body, ctx);
          // Its tools are an MCP server, which a session loads when it starts: one that is up is
          // restarted on the same chat to load them (askReload). Every call is refused the moment
          // the switch is off, whatever the session has loaded; the restart takes them off its list.
          const name = r.ghost.name, later = r.computer ? '' : ', and they work once Use this computer is on too';
          const text = r.restart === 'restarting'
            ? (r.on ? `Use the screen: on. ${name} restarts on the same chat to load its screen tools, once it is not in the middle of something${later}`
              : `Use the screen: off. ${name} restarts on the same chat to drop its screen tools, once it is not in the middle of something`)
            : r.restart === 'not kept' && r.on ? `Use the screen: on. ${name} has its screen tools when it next starts${later}`
            : r.on ? `Use the screen: on${later ? `. Its tools work once Use this computer is on too` : ''}` : 'Use the screen: off';
          return { subject: r.ghost.slug, json: { screen: r.on, computer: r.computer, restarting: r.restart === 'restarting', text } };
        }
        case 'browser': {
          const r = setBrowser(body, ctx);
          const name = r.ghost.name;
          const text = r.restart === 'restarting'
            ? (r.on ? `Use a browser: on. ${name} restarts on the same chat to load its browser, once it is not in the middle of something`
              : `Use a browser: off. ${name} restarts on the same chat to drop its browser, once it is not in the middle of something`)
            : r.restart === 'not kept' && r.on ? `Use a browser: on. ${name} has its browser when it next starts`
            : `Use a browser: ${r.on ? 'on' : 'off'}`;
          return { subject: r.ghost.slug, json: { on: r.on, restart: r.restart, restarting: r.restart === 'restarting', text } };
        }
        // One row per call the ghost's browser makes, held or not, and one per press after it is done.
        case 'browser-check': {
          const r = await browserCheck(body, ctx);
          return { subject: r.a.slug, ok: r.verdict === 'allow', ...(r.verb ? { verb: r.verb } : {}),
                   json: { verdict: r.verdict, ports: r.ports, ...(r.reason ? { reason: r.reason } : {}), ...(r.hold ? { hold: r.hold.id } : {}), ...(r.by ? { by: r.by } : {}), ...(r.each ? { each: true } : {}), text: r.text } };
        }
        // The Mac's helper made, and System Settings opened at the switch the owner turns on.
        case 'screen-setup': {
          const r = screenSetup(body, ctx);
          return { subject: '-', json: { here: r.here, mac: r.mac, opened: r.opened, text: r.text } };
        }
        // One row per thing done on the screen, held or not: the audit is the record of it.
        case 'screen-check': {
          const r = await screenCheck(body, ctx);
          return { subject: r.a.slug, ok: r.verdict === 'allow', ...(r.verb ? { verb: r.verb } : {}),
                   json: { verdict: r.verdict, ...(r.reason ? { reason: r.reason } : {}), ...(r.hold ? { hold: r.hold.id } : {}), ...(r.by ? { by: r.by } : {}), text: r.text } };
        }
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
        // A copy for a teammate: the bundle out of this space, a copy into it, and a take-back.
        // The audit row names the ghost, who shared it and what was taken; never a file's text.
        case 'share-out': {
          const r = shareOut(body, ctx);
          const w = B.summaryOf(r.bundle);
          return { subject: r.ghost.slug, json: { bundle: r.bundle, summary: w,
            text: `${r.ghost.name} is ready to share: ${w.skills.length} skill(s), ${w.routines.length} routine(s), ${w.rules.length} rule(s), ${w.allows.length} allow(s)` } };
        }
        case 'share-in': {
          const r = await shareIn(body, ctx);
          return { subject: r.ghost.slug, ok: r.started, json: { ghost: r.ghost, started: r.started, problems: r.problems,
            text: r.started ? `${r.ghost.name} is a copy of ${r.from.name}'s ${r.source}, and is starting`
              : r.said || `${r.ghost.name} is a copy of ${r.from.name}'s ${r.source}, but its session did not start: ${r.text}`,
            ...(r.problems.length ? { warning: r.problems.join(' · ') } : {}) } };
        }
        case 'share-back': {
          const r = shareBack(body, ctx);
          return { subject: r.ghost.slug, json: { taken: r.taken, already: r.already,
            text: r.taken.length ? `${r.by} took back from ${r.ghost.name}: ${r.taken.map(x => x.says).join('; ')}` : `nothing of ${r.by}'s was left to take back` } };
        }
        case 'skill-remove': {
          const r = await removeSkill(body, ctx);
          return { subject: r.ghost.slug, json: { text: `${r.skill.title} is removed`, ...(r.warning ? { warning: r.warning } : {}) } };
        }
      }
      return null;
    });
    audit({ verb: `ghost_${(out.verb || verb).replace('-', '_')}`, subject: out.subject, ok: out.ok !== false, output: out.output || out.json.text });
    return http(200, out.json);
  } catch (e) {
    const status = e.status || 500;
    try { audit({ verb: `ghost_${String(p.split('/').pop()).replace('-', '_')}`, subject: typeof body.slug === 'string' ? body.slug : '-', ok: false, output: e.output || e.message }); } catch {}
    return http(status, { text: e.message || 'internal error', ...(e.json || {}) });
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
  const here = screenStateNow();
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
  const computer = computerNow();
  const screenMap = screenNow();
  // Each browser's mode, asked of its own tool (browserModeOf) for every ghost at once, so one that
  // is slow to answer costs the roster one short wait, not one per ghost.
  const browserMap = browserNow();
  const modes = Object.fromEntries(await Promise.all(list().map(async a => [a.slug, await browserModeOf(a, usesBrowser(a, browserMap)).catch(() => 'stopped')])));
  const rows = list().map((a) => {
    const card = cards.find(x => x && x.name === a.slug) || null;
    // Its owner said No to Claude's own question, and the keeper has not ended its pane yet: stopped already.
    const shut = !!(card && card.exited && a.opening), k = shut ? null : card;
    // What its pane shows now goes before what was written down: the question is on it for half a minute before a
    // start gives up on it, and an answer is written down at the keeper's next look.
    const opening = k?.opens ? { ...(a.opening || { at: now }), why: k.opens, state: 'asking' } : k && a.opening?.state === 'asking' ? { ...a.opening, state: 'up' } : a.opening;
    // An introduction that has just ended asked for its session; until the card is in, that
    // ghost is starting, not stopped, on every screen and in every tab (the server's clock, so a
    // phone whose clock is off agrees with the desk). Only until the card is in: one whose card says
    // that its session is gone is the keeper's (kept, below), in its first minute as after it.
    const born = a.setup?.step === 'done' && !shut && a.opening?.state !== 'no' && now - (a.setup.at.at(-1) || 0) < 60;
    // Told what to help with, it is at work the moment its session is in: Working, not Starting,
    // so the answer is never followed by a quiet screen.
    // A call held for the owner is the ghost waiting on them, whatever its pane says: it may be at
    // work on something else meanwhile, and its chat shows that.
    const waiting = a.holds.some(h => !h.state);
    // DEAD AND WANTED is the keeper's (keep, above): it is coming back, waiting for memory, or it
    // crashed three times and waits for the owner. A pane held after its agent exited is a card
    // like any other, so `exited` is dead too. Without the keeper (an owner who switched it off)
    // a dead ghost is stopped, as it always was.
    const dead = !k || k.lost || k.exited;
    // RESTARTING TO LOAD A CHANGE (keep): from the kill until its new session answers it has no
    // card, or the card of a session that is going, and it is neither stopped nor coming back from
    // a crash. Until then, while it finishes its turn, its card says what it is doing.
    const reloading = !!(a.reload && a.reload.go);
    const kept = reloading || !dead || shut || (a.setup && a.setup.step !== 'done') ? null
      : a.crashed ? 'crashed' : a.signin ? 'signin' : !keeping() ? null : a.waiting ? 'memory' : a.run && a.run.want && !k?.asleep ? 'restarting' : null;
    // NEEDS SIGN-IN, up or not: the keeper found it asking (keep), or its card does now (the grid
    // reads every idle claude's pane with the same detector). Before a question it asked, since a
    // ghost with no account can do nothing with the answer.
    const signin = !kept && k && !k.lost && (a.signin || k.login_reason);
    // One whose sign-in ran out, before the keeper has written it down: it is told to, and the row says it now.
    const ran = !a.signin && signin === RAN_OUT ? { at: sawRanOut(a.slug), why: RAN_OUT, ran: true } : null;
    const { switches, rules, allows } = a.guard;
    return { name: a.name, slug: a.slug, color: a.color, about: a.about, role: a.role, principal: a.principal, created: a.created,
             heartbeat: a.heartbeat, heartbeatId: a.heartbeatId, madeBy: a.madeBy, copiedFrom: a.copiedFrom, setup: a.setup, asks: a.asks,
             guard: { switches, rules: rules.map(r => ({ ...r, says: r.rule ? G.ruleWords(r.rule) : null })), allows,
                      computer: usesComputer(a, computer), ...(usesComputer(a, computer) ? { computerAt: Number(computer[a.slug].at) || 0 } : {}),
                      skip: skipsAsking(a, computer),
                      screen: a.guard.screen, usesScreen: usesScreen(a, screenMap),
                      ...(a.screenRefused && usesScreen(a, screenMap) ? { screenRefused: a.screenRefused } : {}), usesBrowser: usesBrowser(a, browserMap) },
             browser: { mode: modes[a.slug] || 'off' }, watch: k && !k.lost && !k.exited ? watching(a) : null,
             holds: a.holds.map(({ fp, ...h }) => h), skills: skillsOf(a.slug).map(({ born, ...x }) => x), learned: a.learned,
             lessons: learning() ? LN.viewOf(LN.readState(dirOf(a.slug)) || LN.blank(now * 1000), now * 1000) : null,
             routines: a.routines.map(id => describe(auto && auto.get(id)) || { id, missing: true }),
             status: reloading ? 'reloading' : kept && !(born && !k) ? kept : signin ? 'signin' : waiting && k && !k.lost ? 'need-you' : !k ? (born ? (a.setup.role ? 'working' : 'starting') : 'stopped') : k.lost ? 'lost' : k.asleep ? 'asleep' : (k.status || 'unknown'),
             ...(a.reload ? { reload: { why: a.reload.why, at: a.reload.at, now: reloading } } : {}), reloaded: a.reloaded,
             ...(a.crashed ? { crashed: a.crashed } : {}), ...(opening ? { opening } : {}), ...(a.signin || ran ? { signin: a.signin || ran } : {}), ...(SI.smsWaitOf(a.slug) ? { sms: SI.smsWaitOf(a.slug) } : {}), ...(kept === 'memory' ? { waitingFor: { en: a.waiting.en, es: a.waiting.es } } : {}),
             age: k ? Number(k.age) || 0 : null, msg: k && typeof k.msg === 'string' ? k.msg.slice(0, 160) : '', card: k };
  });
  return { project: t ? t.name : projectName(), home: ghostsHome().replace(os.homedir(), '~'), memory: memoryOf(capacity(t)),
           automations: !!(auto && auto.on()), screen_here: here.here, ...(here.mac ? { screen_mac: here.mac } : {}),
           // A ghost's own browser (docs/ghosts/browser.md §9): whether one is installed here, the words
           // for what to install when not, and whether this machine can show it as a window.
           browser_here: browserHereNow(), ...(browserHereNow() === 'ok' ? {} : { browser_install: GB.installWords() }), browser_display: browserDisplay(), ...(inSpace() ? { space: true } : {}),
           ghosts: rows, conflict, grid_error: g && g.error ? String(g.error) : null };
}
