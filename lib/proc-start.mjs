// lib/proc-start.mjs — is this note about THIS process? Its pid, and the start time it records.
//
// Claude writes <profile>/sessions/<pid>.json about itself, with `procStart`: when the process
// started. A pid is reused and a crashed Claude leaves its note behind, so a note under the
// right number can be about a process that died last week; the start time is what tells them
// apart. It comes in TWO SHAPES, and each has to be compared with its own clock:
//
//   macOS   "Mon Dec 21 13:58:11 2026"   `ps -o lstart=` under LC_ALL=C TZ=UTC (measured: the
//                                         note is UTC on a Mac whose local zone is not)
//   Linux   "53799519"                    /proc/<pid>/stat field 22, the start time in clock
//                                         ticks since boot
//
// Comparing the Linux one with `ps -o lstart=` never matches, so every note was rejected and a
// dry run of `fleet-mod reload` on a Linux host listed every live session as "no Claude process
// in the pane": all of them, on every pass, with nothing to say that the comparison was the
// cause. So the shape decides the clock: all digits is ticks, anything else is lstart.
//
// A note with no procStart is believed on its pid alone, as it always was here. A note that
// names a start time this process cannot be read for (no /proc, no `ps`) is NOT believed: the
// claim was made and could not be checked, and the safe direction is "not this process".
//
// FLEET_PROC_ROOT moves /proc, and only for the suite: a macOS run has no /proc, and the
// Linux row has to be able to go red there too.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const squash = s => String(s).replace(/\s+/g, ' ').trim();

// Field 22 of /proc/<pid>/stat. The command name (field 2) is in parentheses and may itself
// hold spaces and parentheses, so the fields are counted from the LAST ')'.
export function statStart(text) {
  const t = String(text || ''), i = t.lastIndexOf(')');
  if (i < 0) return '';
  const f = t.slice(i + 1).trim().split(/\s+/);   // f[0] is field 3
  return /^\d+$/.test(f[19] || '') ? f[19] : '';
}

export function ticksOf(pid, root = process.env.FLEET_PROC_ROOT || '/proc') {
  try { return statStart(fs.readFileSync(path.join(root, String(pid), 'stat'), 'utf8')); } catch { return ''; }
}

export function lstartOf(pid) {
  try {
    return squash(execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }));
  } catch { return ''; }
}

// true when the note's start time is this pid's, in whichever shape the note was written.
export function startMatches(pid, procStart, { ticks = ticksOf, lstart = lstartOf } = {}) {
  if (procStart === undefined || procStart === null || procStart === '') return true;
  const want = squash(procStart);
  const have = /^\d+$/.test(want) ? ticks(pid) : lstart(pid);
  return Boolean(have) && have === want;
}
