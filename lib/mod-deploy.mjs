#!/usr/bin/env node
// lib/mod-deploy.mjs — after a deploy, every live session is brought onto the new mod by itself.
//
//   mod-deploy.mjs kick  [--profile DIR]   cf-sync's last step: start a sweep if the mod changed
//   mod-deploy.mjs run   [--profile DIR]   the sweep (what kick starts, detached)
//   mod-deploy.mjs status [--profile DIR]  this profile's last deploy, as recorded
//   mod-deploy.mjs on | off                the switch (fleet-mod auto-reload); on by default
//
// WHY. A running Claude keeps the plugins it loaded at start, and a deploy is a cf-sync of the
// runtime the mod is read from in place. `fleet-mod reload` (lib/mod-reload.mjs) brings a
// session onto new code, but nothing ran it: a worker started at night was still on the old
// mod the next morning, hours after a fix to how a worker's message reaches its lead had been
// deployed, and it typed its message into the lead's input box on top of a half-typed answer.
//
// WHERE IT RUNS: started by cf-sync, detached, not by the governor. cf-sync is the one moment
// that knows the runtime's code changed, and it is how every deploy happens (install.sh and
// `ghostfleet update` run it too). The governor is per project, switched off per project, and
// only restarted when somebody re-enters that project, so a governor started before a deploy
// runs the old code anyway, and a fleet without one would never be reached. kick reads one
// file and spawns: it never blocks cf-sync and never fails it.
//
// WHAT TRIGGERS IT: THE RUNTIME'S MOD CODE ID, AND NOTHING ELSE. A deploy is a value of
// runtimeCode() (shape.js codeId over the runtime's mod) that this profile has not swept for.
// A session's record changing is never a trigger, a reload writes exactly such a record, and a
// trigger on it is how a reload becomes the next deploy. cf-sync with the same mod code is no
// deploy at all and writes nothing.
//
// EXACTLY ONE RELOAD PER SESSION PER DEPLOY. Each session's key is written to the state file
// BEFORE it is acted on, and a key already there is never acted on again in that deploy: not
// when its record does not come, not when the sweep is killed between the write and the
// keystroke and started again. A reload that did not take is a ✗ in the report, never a
// second /reload-plugins. A reload sent to many sessions at once once went round the mod's
// own delivery and spent usage; so, as in `fleet-mod reload`, it is one session at a time,
// read back before the next, and `/reload-plugins` is a local command that starts no turn.
//
// WHAT IT TOUCHES: the rules of `fleet-mod reload --apply`, decided by its decide(). Only an
// idle session with an empty input box; a restart (by id, the same conversation) only for a
// Claude too old to reload; never the session that ran the deploy while its turn is running it
// (the first pass, which runs inside that turn). Each session is planned again right before it
// is acted on, and its input box asked once more right before the keystroke.
//
// A SESSION THAT CANNOT BE TOUCHED NOW IS NOT SKIPPED FOR GOOD. Busy, a dialog, something
// typed: it waits, and the sweep asks again every TICK_S seconds, so it is reloaded the first
// pass after it goes idle. The deploy is done when every live Claude session in scope carries
// the runtime's code (or cannot: not installed, too old with no conversation id, its one
// reload failed). Past MAX_S it gives up and says which are left.
//
// SILENCE IS NOT SUCCESS. Each fleet's inbox gets one line after the first pass ("reloaded N
// sessions onto the new mod; M waiting (busy)"), and one more when the waiting ones are done
// or the sweep gives up. Two lines per fleet per deploy at most: never one per session.
//
// SCOPE: THE PROFILE THAT DEPLOYED, keyed by CLAUDE_CONFIG_DIR (cf-sync passes its own). Every
// profile reads the same runtime, so ALL_PROFILES is the one-line switch to sweep them all.
//
// Node builtins only, like the rest of lib/.
import { isMain } from './is-main.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { plan, apply, runtimeCode } from './mod-reload.mjs';
import { startMatches, ticksOf, lstartOf } from './proc-start.mjs';
import { pidAlive } from './mod-status.mjs';

// THE ONE-LINE SWITCH: false sweeps only the profile that deployed; true, every profile.
export const ALL_PROFILES = false;

const TICK_S = Number(process.env.FLEET_MOD_DEPLOY_TICK) || 15;
const MAX_S = Number(process.env.FLEET_MOD_DEPLOY_MAX) || 24 * 3600;
const HOME = os.homedir();
const SELF = fileURLToPath(import.meta.url);

// ── THE SWITCH ────────────────────────────────────────────────────────────────────────
// On unless turned off: a file holding `off` beside the other switches (CLAUDE_FLEET_
// EXPERIMENTAL_DIR moves it, for the suite), or CLAUDE_FLEET_MOD_AUTORELOAD=off for one run.
// Read every pass, so turning it off stops a sweep that is running.
const switchFile = () => path.join(process.env.CLAUDE_FLEET_EXPERIMENTAL_DIR || path.join(HOME, '.config', 'ghostfleet'), 'mod-autoreload');
const OFF = /^(0|off|no|false)$/i;
export function enabled() {
  if (OFF.test(process.env.CLAUDE_FLEET_MOD_AUTORELOAD || '')) return false;
  try { return !OFF.test(fs.readFileSync(switchFile(), 'utf8').trim()); } catch { return true; }
}
export function setEnabled(on) {
  fs.mkdirSync(path.dirname(switchFile()), { recursive: true });
  fs.writeFileSync(switchFile(), on ? 'on\n' : 'off\n');
}

// ── THE STATE: one file per scope, the deploy it is sweeping and who has been sent what ──
const realOf = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
export const profileOf = (p = process.env.CLAUDE_CONFIG_DIR) => realOf(p || path.join(HOME, '.claude'));
export function statePath(profile) {
  return ALL_PROFILES
    ? path.join(process.env.CLAUDE_FLEET_EXPERIMENTAL_DIR || path.join(HOME, '.config', 'ghostfleet'), 'mod-deploy.json')
    : path.join(profile, 'fleet', 'mod-deploy.json');
}
const readState = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function writeState(f, st) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const t = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(t, JSON.stringify(st, null, 1) + '\n');
  fs.renameSync(t, f);
}
// A sweep is alive when its pid is, AND that pid started when the sweep said it did: a pid is
// reused, and a name is no evidence of anything.
const myStart = () => ticksOf(process.pid) || lstartOf(process.pid);
const sweepAlive = st => Boolean(st && st.pid && pidAlive(Number(st.pid)) && st.procStart && startMatches(Number(st.pid), st.procStart));

// ── WHAT A ROW MEANS FOR THE DEPLOY ──────────────────────────────────────────────────
// A skip that ends by itself (the session goes idle, the box is emptied, the dialog answered)
// is waiting, and asked again next pass. Any other skip will not change on its own.
const WAIT = [
  [/^busy/, 'busy'], [/^needs you$/, 'needs you'], [/typed in its input box/, 'typing'],
  [/no input box/, 'no input box'], [/running this command/, 'busy'],
];
export const waitWord = why => (WAIT.find(([re]) => re.test(why || '')) || [])[1] || '';
const live = r => r.agent === 'claude' && r.pid;
const key = r => `${r.sock}/${r.slot}`;

// One fleet's standing, from a fresh plan and what this deploy has sent.
export function tally(rows, sent) {
  const t = { live: 0, onCode: 0, reloaded: 0, waiting: {}, nWaiting: 0, failed: [], cannot: [] };
  for (const r of rows.filter(live)) {
    t.live++;
    const s = sent[key(r)];
    if (r.action === 'on-mod') { t.onCode++; if (s) t.reloaded++; continue; }
    if (s) { t.failed.push(`${r.slot} (${(s.result || '✗ never read back').replace(/^✗ /, '')})`); continue; }
    const w = r.action === 'skip' ? waitWord(r.why) : 'next pass';
    if (w) { t.waiting[w] = (t.waiting[w] || 0) + 1; t.nWaiting++; } else t.cannot.push(`${r.slot} (${r.why})`);
  }
  return t;
}
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const waitList = t => Object.entries(t.waiting).map(([w, n]) => `${n} ${w}`).join(', ');
const tail = t => (t.failed.length ? `; ${t.failed.length} failed: ${t.failed.join(', ')}` : '')
  + (t.cannot.length ? `; ${t.cannot.length} cannot: ${t.cannot.join(', ')}` : '');
// The first line, after the first pass; and the last, when nothing is waiting any more.
export function firstLine(t) {
  if (!t.reloaded && !t.nWaiting && !t.failed.length && !t.cannot.length)
    return `mod deploy: all ${plural(t.live, 'session')} already on the new mod`;
  return `mod deploy: reloaded ${plural(t.reloaded, 'session')} onto the new mod; ${t.nWaiting} waiting`
    + (t.nWaiting ? ` (${waitList(t)})` : '') + tail(t);
}
export function lastLine(t, gaveUp = '') {
  if (gaveUp) return `mod deploy: ${gaveUp}; ${t.onCode} of ${plural(t.live, 'session')} on the new mod, ${t.nWaiting} still waiting (${waitList(t)})${tail(t)}`;
  return `mod deploy: done — ${t.onCode} of ${plural(t.live, 'session')} on the new mod (${t.reloaded} reloaded by this deploy)${tail(t)}`;
}

function inbox(dir, sock, msg) {
  try { fs.appendFileSync(path.join(dir, `${sock}.inbox`), `${Math.floor(Date.now() / 1000)}\tfleet\tmod\t${msg}\n`); } catch {}
  console.log(`${new Date().toISOString()} ${sock}: ${msg}`);
}

// ── THE SWEEP ─────────────────────────────────────────────────────────────────────────
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const byFleet = rows => rows.reduce((m, r) => (m.get(r.sock) || m.set(r.sock, []).get(r.sock)).push(r) && m, new Map());

export function run({ profile = profileOf(), code = runtimeCode() } = {}) {
  const file = statePath(profile);
  const scope = ALL_PROFILES ? '' : profile;
  if (!code) { console.log('mod deploy: the runtime\'s mod code cannot be read; nothing to sweep for'); return 0; }
  let st = readState(file);
  if (st && st.code === code && (st.done || (sweepAlive(st) && Number(st.pid) !== process.pid))) return 0;
  if (st && st.code !== code && sweepAlive(st)) {
    // The sweep for the deploy before this one notices the code moved at its next check and
    // stops; wait for it, so two sweeps never act at once.
    for (let i = 0; i < 240 && sweepAlive(st); i++) sleep(500);
    if (sweepAlive(st)) { console.log(`mod deploy: the previous sweep (pid ${st.pid}) did not stop; not starting`); return 1; }
  }
  // The same deploy, its sweep gone (killed, a reboot): carry on with what it already sent.
  st = st && st.code === code ? st : { code, started: Date.now(), sent: {}, told: {} };
  Object.assign(st, { pid: process.pid, procStart: myStart(), done: false });
  writeState(file, st);
  const mine = () => { const now = readState(file); return now && now.code === code && Number(now.pid) === process.pid; };
  const envSelf = { sock: path.basename((process.env.TMUX || '').split(',')[0] || ''), slot: process.env.CLAUDE_FLEET_SLOT || '' };
  console.log(`${new Date().toISOString()} mod deploy ${code.slice(0, 12)}: sweeping ${scope || 'every profile'}`);

  for (let pass = 1; ; pass++) {
    // The deploy session's turn is running this on the first pass, and only then.
    const self = pass === 1 ? envSelf : null;
    const stop = () => !enabled() || runtimeCode() !== code || !mine();
    if (stop()) break;
    for (const r of plan({ code, profile: scope, self }).filter(x => x.action === 'reload' || x.action === 'restart')) {
      if (st.sent[key(r)] || stop()) continue;
      // Planned again right before it is touched: it may have started a turn since the walk.
      const [now] = plan({ code, profile: scope, self, only: key(r) });
      if (!now || (now.action !== 'reload' && now.action !== 'restart')) continue;
      st.sent[key(r)] = { at: Date.now(), action: now.action };
      writeState(file, st);                      // written BEFORE the keystroke: never twice
      apply([now], code);
      st.sent[key(r)].result = now.result || '';
      writeState(file, st);
      console.log(`${new Date().toISOString()} ${key(r)}: ${now.action} ${now.result}`);
    }
    const fleets = byFleet(plan({ code, profile: scope, self }));
    let open = 0;
    const late = Date.now() - st.started > MAX_S * 1000;
    for (const [sock, rows] of fleets) {
      const t = tally(rows, st.sent);
      if (!t.live) continue;
      const told = st.told[sock] || '';
      if (!told) {
        inbox(rows[0].dir, sock, firstLine(t));
        st.told[sock] = t.nWaiting ? 'first' : 'final';
      } else if (told === 'first' && !t.nWaiting) {
        inbox(rows[0].dir, sock, lastLine(t));
        st.told[sock] = 'final';
      } else if (told === 'first' && late) {
        inbox(rows[0].dir, sock, lastLine(t, `gave up after ${Math.round(MAX_S / 3600)}h`));
        st.told[sock] = 'final';
      }
      if (st.told[sock] !== 'final') open++;
    }
    writeState(file, st);
    if (!open) { st.done = true; writeState(file, st); console.log(`${new Date().toISOString()} mod deploy ${code.slice(0, 12)}: done`); return 0; }
    sleep(TICK_S * 1000);
  }
  // Stopped from outside: the switch was turned off, or another deploy took over.
  if (!enabled() && mine()) {
    for (const [sock, rows] of byFleet(plan({ code, profile: scope, self: null }))) {
      if (st.told[sock] !== 'first') continue;
      inbox(rows[0].dir, sock, lastLine(tally(rows, st.sent), 'stopped: auto reload was turned off'));
      st.told[sock] = 'final';
    }
    st.done = true; writeState(file, st);
  }
  console.log(`${new Date().toISOString()} mod deploy ${code.slice(0, 12)}: stopped (${enabled() ? 'superseded' : 'turned off'})`);
  return 0;
}

// cf-sync's step. Decides from the state file alone whether this is a deploy, and if so starts
// the sweep in its own session, output to a log, and returns at once.
export function kick({ profile = profileOf(), code = runtimeCode() } = {}) {
  if (!enabled()) return 'off';
  if (!code) return 'no code';
  const st = readState(statePath(profile));
  if (st && st.code === code && (st.done || sweepAlive(st))) return 'nothing new';
  const log = path.join(ALL_PROFILES ? path.dirname(statePath(profile)) : path.join(profile, 'fleet'), 'mod-deploy.log');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const fd = fs.openSync(log, 'a');
  spawn(process.execPath, [SELF, 'run', '--profile', profile], { detached: true, stdio: ['ignore', fd, fd] }).unref();
  fs.closeSync(fd);
  return 'started';
}

export function status(profile = profileOf()) {
  const st = readState(statePath(profile));
  if (!st) return `mod deploy: no deploy recorded for ${profile}`;
  const now = runtimeCode();
  const sent = Object.entries(st.sent || {});
  return [`mod deploy: ${st.code.slice(0, 12)}${now && now !== st.code ? ` (the runtime is now ${now.slice(0, 12)})` : ''}`
    + ` — ${st.done ? 'done' : sweepAlive(st) ? `sweeping (pid ${st.pid})` : 'not running'}, auto reload ${enabled() ? 'on' : 'off'}`,
    ...sent.map(([k, s]) => `  ${k}  ${s.action}  ${s.result || '(no result)'}`)].join('\n');
}

if (isMain(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  let profile = '';
  for (let i = 0; i < rest.length; i++) if (rest[i] === '--profile' && rest[i + 1]) profile = rest[++i];
  const prof = profileOf(profile || undefined);
  if (cmd === 'kick') { try { console.log(`mod deploy: ${kick({ profile: prof })}`); } catch (e) { console.log(`mod deploy: not started (${e.message})`); } process.exit(0); }
  if (cmd === 'run') process.exit(run({ profile: prof }));
  if (cmd === 'status') { console.log(status(prof)); process.exit(0); }
  if (cmd === 'on' || cmd === 'off') { setEnabled(cmd === 'on'); console.log(`auto reload after a deploy: ${cmd}`); process.exit(0); }
  process.stderr.write('usage: mod-deploy.mjs kick|run|status [--profile DIR] | on | off\n');
  process.exit(2);
}
