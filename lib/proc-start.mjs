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
// ONE COMPARISON, FOUR ANSWERS (startVerdict), because "could not tell" is safe in opposite
// directions for the people who ask:
//   same     the note's start time is this pid's
//   other    it is not: the pid was reused, and the note is a dead process's
//   absent   the note names no start time
//   unread   it names one and this pid's could not be read (no /proc, no `ps`)
// Every caller refuses `other`. What each does with the last two is its own, and on purpose:
//   startMatches (the mod's reload)       believes `absent`, as it always did, and not `unread`
//   liveNotes (bin/fleet-hibernate)       believes only `same`: it puts sessions to sleep and
//                                         says which conversation to resume, and a wrong yes
//                                         there costs a conversation
//   noteIsLive (lib/slot-claim.mjs)       believes all but `other`: it asks whether a running
//                                         pid HOLDS a conversation, and a wrong no there puts
//                                         two writers on one transcript
//
// The shell asks through the CLI, once for every note there is and not once per pid:
//   node lib/proc-start.mjs notes <profile dir>…    pid<US>profile<US>sessionId<US>cwd<US>kind
//
// FLEET_PROC_ROOT moves /proc, and only for the suite: a macOS run has no /proc, and the
// Linux row has to be able to go red there too.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';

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

// The same for many pids in one `ps`: pid (a string) -> lstart. Separate -o flags, since procps
// can read `pid=,lstart=` as one column's header; spawnSync, since ps exits 1 when any pid of the
// list is gone and still prints the rest.
export function lstartsOf(pids) {
  const out = new Map();
  if (!pids.length) return out;
  const r = spawnSync('ps', ['-o', 'pid=', '-o', 'lstart=', '-p', pids.join(',')],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000, maxBuffer: 16 << 20, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } });
  for (const line of String(r.stdout || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\S.*)$/.exec(line);
    if (m) out.set(m[1], squash(m[2]));
  }
  return out;
}

const isTicks = s => /^\d+$/.test(s);
export function startVerdict(pid, procStart, { ticks = ticksOf, lstart = lstartOf } = {}) {
  const want = squash(procStart ?? '');
  if (!want) return 'absent';
  const have = isTicks(want) ? ticks(pid) : lstart(pid);
  return !have ? 'unread' : have === want ? 'same' : 'other';
}

// true when the note's start time is this pid's, in whichever shape the note was written.
export function startMatches(pid, procStart, clocks) {
  return ['same', 'absent'].includes(startVerdict(pid, procStart, clocks));
}

// Every note under these profiles that is provably about the process running now, in the order
// the profiles were given. A field holding a control character is no path or id of ours, and
// would break the row the shell reads it from.
export function liveNotes(cfgs) {
  const found = [];
  for (const cfg of new Set(cfgs)) {
    let names = [];
    try { names = fs.readdirSync(path.join(cfg, 'sessions')); } catch { continue; }
    for (const n of names) {
      const pid = /^(\d+)\.json$/.exec(n)?.[1];
      if (!pid) continue;
      let j; try { j = JSON.parse(fs.readFileSync(path.join(cfg, 'sessions', n), 'utf8')); } catch { continue; }
      if (String(j?.pid ?? '') !== pid || !j.sessionId || !j.procStart) continue;
      const row = { pid, cfg, id: String(j.sessionId), cwd: String(j.cwd ?? ''), kind: String(j.kind ?? ''), start: squash(j.procStart) };
      if (!/[\x00-\x1f]/.test(row.cfg + row.id + row.cwd + row.kind)) found.push(row);
    }
  }
  const lstarts = lstartsOf(found.filter(r => !isTicks(r.start)).map(r => r.pid));
  return found.filter(r => startVerdict(r.pid, r.start, { lstart: p => lstarts.get(p) || '' }) === 'same');
}

if (isMain(import.meta.url)) {
  const [cmd, ...cfgs] = process.argv.slice(2);
  if (cmd !== 'notes') { process.stderr.write('usage: proc-start.mjs notes <profile dir>…\n'); process.exit(2); }
  process.stdout.write(liveNotes(cfgs.filter(Boolean)).map(r => [r.pid, r.cfg, r.id, r.cwd, r.kind].join('\x1f') + '\n').join(''));
}
