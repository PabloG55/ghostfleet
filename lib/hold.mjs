// lib/hold.mjs — the holds file: PRs the owner said must not go in yet (bin/fleet-hold).
// One reader and one writer, shared by the command, the guard and the briefing.
//
// ONE FILE FOR THE MACHINE, not one per profile: a lead in any profile can run `gh pr merge`, so
// a hold only one profile could see would not hold. FLEET_HOLDS_FILE moves it, for tests; the guard
// reads the variable from the session's own environment, which a tool call cannot change.
//
// A MISSING FILE IS NO HOLDS. A FILE THAT CANNOT BE READ AS HOLDS IS NOT: it exists because
// somebody placed one, and reading garbage as "none" would let through the very merge it was
// placed against. So the reader says `ok: false`, and each caller refuses or says so.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const WORDS_MAX = 600;

export function holdsFile(env = process.env) {
  return env.FLEET_HOLDS_FILE || path.join(env.HOME || os.homedir(), '.config', 'ghostfleet', 'holds.json');
}

const isHold = (h) => h && typeof h === 'object' && typeof h.repo === 'string' && Number.isInteger(h.pr) && typeof h.words === 'string';

export function readHolds(env = process.env) {
  const file = holdsFile(env);
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) { return e.code === 'ENOENT' ? { ok: true, holds: [], file } : { ok: false, holds: [], file, why: e.code || e.message }; }
  try {
    const data = JSON.parse(raw);
    if (data && Array.isArray(data.holds) && data.holds.every(isHold)) return { ok: true, holds: data.holds, file };
  } catch { /* said below */ }
  return { ok: false, holds: [], file, why: 'not a holds file' };
}

// Written beside it and renamed into place, so a reader sees the old file or the new one.
export function writeHolds(holds, env = process.env) {
  const file = holdsFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ holds }, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

// Two sessions adding at once would each rewrite the list they read, and the second rename would
// drop the first one's hold in silence. A directory is the lock: mkdir is atomic everywhere.
export function withLock(fn, env = process.env) {
  const lock = `${holdsFile(env)}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // A holder that died leaves the directory behind; no write takes ten seconds.
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10_000) { fs.rmdirSync(lock); continue; } } catch {}
      if (i > 100) throw new Error(`the holds file is locked (${lock})`);
      wait();
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(lock); } catch {} }
}

// owner/name out of any way a GitHub remote or a -R flag is written.
export function slugOf(s) {
  const m = /(?:^|github\.com[:/]+)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(s || '').trim());
  return m ? `${m[1]}/${m[2]}` : '';
}
export const sameRepo = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

export const holdLine = (h) => `${h.repo} PR #${h.pr}${h.branch ? ` (branch ${h.branch})` : ''} — the owner's words: "${h.words}"  [added by ${h.by || 'unknown'}, ${h.at || 'unknown time'}]`;
