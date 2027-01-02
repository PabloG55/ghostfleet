// lib/merge-line.mjs — the merge line: the setting, the file a line is kept in, and the lock.
// What a line DOES with a pull request is bin/fleet-batch.mjs; nothing here asks GitHub or git.
//
// A LINE IS ONE REPOSITORY AND ONE BASE BRANCH, for the whole computer, in a folder of its own:
//   ~/.local/share/ghostfleet/lines/<repo and base>/
//     line.json   what waits, what is being tested, what left and why
//     clone/      its own clone, made from the remote
//     trees/      the throwaway worktrees of that clone
//     batches/    the state of the batch that runs
// NEVER IN THE PROJECT'S FOLDER: what moves a line may be a background program, and macOS does not let
// one read ~/Documents. The root is spelled from HOME and nothing else, for the reason
// lib/ghost-state.mjs gives: a service and a login shell do not have the same variables.
import { isMain } from './is-main.mjs';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ── the setting ─────────────────────────────────────────────────────────────
// Markers beside the project's others, written by `fleet-project set`:
//   <sock>.merge-line            present = on
//   <sock>.merge-line-size       how many start a batch
//   <sock>.merge-line-minutes    how long the oldest waits for company
export const SIZE = 4, MINUTES = 30;
export const validSize = (v) => /^[1-9]\d?$/.test(String(v));
export const validMinutes = (v) => /^\d{1,4}$/.test(String(v)) && Number(v) <= 1440;
function valueOf(file, valid, fallback) {
  let v = ''; try { v = fs.readFileSync(file, 'utf8').split('\n')[0].trim(); } catch {}
  return valid(v) ? Number(v) : fallback;
}
export function settingsOf(dir, sock) {
  const f = path.join(dir, `${sock}.merge-line`);
  return { on: Boolean(sock) && fs.existsSync(f), size: valueOf(`${f}-size`, validSize, SIZE), minutes: valueOf(`${f}-minutes`, validMinutes, MINUTES) };
}

// ── where ───────────────────────────────────────────────────────────────────
export const linesRoot = (env = process.env) => path.join(env.HOME || os.homedir(), '.local', 'share', 'ghostfleet', 'lines');
// The hash keeps apart two names that are the same once what a path cannot hold is taken out of them.
export function lineDir(repo, base, env = process.env) {
  const id = `${String(repo).toLowerCase()} ${base}`;
  return path.join(linesRoot(env), `${id.replace(/[^\w.-]+/g, '~').slice(0, 60)}-${crypto.createHash('sha256').update(id).digest('hex').slice(0, 8)}`);
}
export function allLines(env = process.env) {
  let names = []; try { names = fs.readdirSync(linesRoot(env)).sort(); } catch {}
  return names.map(n => path.join(linesRoot(env), n)).filter(d => fs.existsSync(path.join(d, 'line.json')));
}

// ── the file ────────────────────────────────────────────────────────────────
const blank = () => ({ v: 1, repo: '', base: '', project: null, url: '', push: '', config: [], entries: [], batch: '', sweep: [], reds: {}, left: [], baseRed: null });
// No file is an empty line. One that is there and cannot be read is not: it holds pull requests.
export function readLine(dir) {
  const f = path.join(dir, 'line.json');
  let raw; try { raw = fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return blank(); throw e; }
  try { return { ...blank(), ...JSON.parse(raw) }; } catch { throw new Error(`${f} cannot be read`); }
}
// EVERY CHANGE READS THE FILE AGAIN, under a lock held for that change alone: an `add` lands while
// a tick is in the middle of a pass, and a tick that wrote back what it read at its start would lose it.
export function editLine(dir, fn) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const free = take(dir, 'file', 10_000);
  if (!free) throw new Error(`${path.join(dir, 'line.json')} is being written by something else`);
  try {
    const L = readLine(dir); fn(L);
    const f = path.join(dir, 'line.json');
    fs.writeFileSync(`${f}.tmp`, `${JSON.stringify(L, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(`${f}.tmp`, f);
    return L;
  } finally { free(); }
}

// ── the lock ────────────────────────────────────────────────────────────────
// WHOEVER MAKES <name>.lock.<highest + 1> HOLDS IT, and the highest is never removed. A lock that is
// deleted and made again has a moment in which two takers, both having read the same dead pid, each
// delete what the other just made; here a dead holder is stepped OVER, and one link(2) decides.
//   A pid alone does not say a holder lives: a killed tick's number goes to some other program, and
// the line would wait for that one for good. So when the process was born is written beside it.
const born = (pid) => (spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).stdout || '').trim();
let mine = '';
function held(text) {
  let h; try { h = JSON.parse(text); } catch { return false; }
  if (!h || !h.pid) return false;
  try { process.kill(h.pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  const now = h.born ? born(h.pid) : '';
  // Linux works that time out from the uptime, and two answers can be a second apart.
  return !now || !(Math.abs(Date.parse(now) - Date.parse(h.born)) > 5000);
}
// -> a function that lets go, or null when something alive holds it after `wait` ms.
export function take(dir, name, wait = 0) {
  const at = (g) => path.join(dir, `${name}.lock.${g}`);
  const all = () => fs.readdirSync(dir).map(f => (f.startsWith(`${name}.lock.`) ? Number(f.slice(name.length + 6)) : NaN)).filter(Number.isInteger);
  const tmp = path.join(dir, `.${name}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
  const until = Date.now() + wait;
  mine ||= JSON.stringify({ pid: process.pid, born: born(process.pid) });
  try {
    for (;;) {
      const top = Math.max(0, ...all());
      let text = ''; try { if (top) text = fs.readFileSync(at(top), 'utf8'); } catch { continue; }
      if (held(text)) {
        if (Date.now() >= until) return null;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); continue;
      }
      const g = top + 1;
      fs.writeFileSync(tmp, mine, { mode: 0o600 });
      try { fs.linkSync(tmp, at(g)); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
      // Somebody took and passed this number while it was being made: theirs is the one that counts.
      if (Math.max(...all()) > g) { fs.rmSync(at(g), { force: true }); continue; }
      for (const old of all()) if (old < g) fs.rmSync(at(old), { force: true });
      return () => { const f = `${tmp}.free`; fs.writeFileSync(f, 'free'); fs.renameSync(f, at(g)); };
    }
  } finally { fs.rmSync(tmp, { force: true }); }
}

// ── when a line moves ───────────────────────────────────────────────────────
export const late = (e, minutes, now = Date.now()) => now - Date.parse(e.added) >= minutes * 60_000;
// One that is held, or waits for its review, counts towards the start it was first found at and then
// no more, until what stops it is gone: else one PR on hold for a week would leave the line always
// due, and every other would go in by itself the minute it was added.
export function due(entries, { size, minutes }, now = Date.now()) {
  const on = entries.filter(e => !(e.wait && e.over));
  return on.length >= size || on.some(e => late(e, minutes, now));
}

// ── what left ───────────────────────────────────────────────────────────────
// One record for each pull request that left: merged, returned, or person (it waits for a person).
// Kept in the file and marked once it has been printed, so a tick that dies in between loses none.
const KEEP = 50;
export function leave(L, rec) {
  const i = L.entries.findIndex(e => e.n === rec.pr), e = i >= 0 ? L.entries.splice(i, 1)[0] : {};
  let { what, why } = rec;
  if (rec.red) {
    L.reds[rec.pr] = (L.reds[rec.pr] || 0) + 1;
    if (L.reds[rec.pr] >= 2) { what = 'person'; why = `sent back twice for a red check: ${why}`; }
  }
  if (what === 'merged') delete L.reds[rec.pr];
  const { red, ...rest } = rec;
  L.left.push({ at: new Date().toISOString(), repo: L.repo, base: L.base, project: L.project?.sock || '', title: e.title, url: e.url, head: e.head, by: e.by, ...rest, what, why });
  const said = L.left.filter(r => r.said);
  if (said.length > KEEP) { const drop = new Set(said.slice(0, said.length - KEEP)); L.left = L.left.filter(r => !drop.has(r)); }
}
// The newest word on each that is not in the line again.
export function outside(L) {
  const last = new Map();
  for (const r of L.left) if (r.pr) { last.delete(r.pr); last.set(r.pr, r); }
  return [...last.values()].filter(r => r.what !== 'merged' && !r.cleared && !L.entries.some(e => e.n === r.pr));
}

//   node lib/merge-line.mjs config <fleet dir> <sock>     on|off \x1f size \x1f minutes
//   node lib/merge-line.mjs valid size|minutes <value>    exit 0 when it is one
if (isMain(import.meta.url)) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'config' && b) { const s = settingsOf(a, b); process.stdout.write(`${[s.on ? 'on' : 'off', s.size, s.minutes].join('\x1f')}\n`); }
  else if (cmd === 'valid') process.exit((a === 'size' ? validSize : validMinutes)(b) ? 0 : 1);
  else { process.stderr.write('usage: merge-line.mjs config <fleet dir> <sock> | valid size|minutes <value>\n'); process.exit(2); }
}
