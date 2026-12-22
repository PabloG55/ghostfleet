// test/helpers/real-claude-watch.mjs — did this suite run reach the REAL `claude` on the machine?
//
//     node test/helpers/real-claude-watch.mjs watch <run dir> <suite pid> <real claude path> <out file>
//     node test/helpers/real-claude-watch.mjs scan  <run dir> <suite pid> <real claude path>
//
// `watch` samples the process table until it is killed and appends one line to <out file> for
// each real claude it sees that is this run's. `scan` is one sample, printed. A line is
// "<pid> <arguments>", then whether its environment could be read, then its parents up to the
// suite. NEVER ANY OF ITS ENVIRONMENT, which decides the verdict and can hold tokens.
//
// WHY A SAMPLER. The suite puts a stand-in `claude` first on PATH so a machine with Claude
// installed answers like a CI runner (run.sh, §0). That is a wall, and a wall is a promise until
// something looks at the other side of it: a group that builds its own PATH, or an absolute
// path, walks around it, and the cost is not noise but a real Claude started from a scrubbed
// HOME — which has auto-updated the shared binary under a live fleet. Nothing the suite
// asserts would notice, so this looks.
//
// WHICH ONES ARE THIS RUN'S. Other real Claudes are alive on a dev machine (the one running
// this suite, for a start), so "a claude exists" means nothing. A process counts when the suite
// is its ancestor, or its environment names the run directory (every HOME this run hands out is
// inside it). It is a claude when the executable IS the real one — its path, or the kernel's name
// for it — never when it is a shell script that merely has the name `claude`, which is what the
// stand-in and every group's stub are (the kernel names a script by its interpreter).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from '../../lib/is-main.mjs';

const sh = (cmd, args) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (e) { return String(e.stdout || ''); }
};
const linux = fs.existsSync('/proc/self/environ');
const readExe = (pid) => { try { return fs.readlinkSync(`/proc/${pid}/exe`); } catch { return ''; } };
const MARK = /(^|\s)GF_REAL_CLAUDE_OK=1(\s|$)/;
// Where an opted-in start writes its mark down, inside the run dir (run.sh, real_claude).
export const OK_DIR = 'real-claude.ok';

// One reading of the process table: pid -> { pid, ppid, comm, kname }.
//   TWO NAMES ON macOS. `comm` there is what the process was started as (`claude`, or a link's
// path), which is not the binary's path, so a claude that was running was no candidate and was
// mostly seen only as it exited: 6 of 100 quick unmarked starts were named. `ucomm` is the
// kernel's name, taken from the file the link leads to, so it says `claude.exe` for as long as
// the process lives. Linux's `comm` already is the kernel's name, so nothing is added there.
//   Both names can hold spaces, so the pid is asked for a second time BETWEEN them: the line is
// split where a process's own pid comes round again, with no guess about column widths.
export function listPs() {
  const rows = new Map();
  const cols = linux ? ['pid=', 'ppid=', 'comm='] : ['pid=', 'ppid=', 'ucomm=', 'pid=', 'comm='];
  const re = linux ? /^\s*(\d+)\s+(\d+)\s+()(.*)$/ : /^\s*(\d+)\s+(\d+)\s+(.*?)\s+\1\s+(.*)$/;
  for (const l of sh('ps', ['-A', '-ww', ...cols.flatMap((c) => ['-o', c])]).split('\n')) {
    const m = l.match(re);
    if (m) rows.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), comm: m[4], kname: m[3] });
  }
  return rows;
}
//   ATTRIBUTION BY ENVIRONMENT (for one re-parented away from the suite): /proc/<pid>/environ on
// Linux, `ps -E` on macOS. Both say the run directory, which every HOME this run hands out is in.
// '' when there is none to read: the process has gone, or ps printed only its name.
export const readEnv = (pid) => {
  const e = linux
    ? (() => { try { return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').replaceAll('\0', ' '); } catch { return ''; } })()
    : sh('ps', ['-ww', '-E', '-p', String(pid), '-o', 'command=']);
  return /^\s*(<defunct>|\([^()]*\))?\s*$/.test(e) ? '' : e;
};

// WHAT A LINE SHOWS, read without the environment: `ps` with no -E on macOS, /proc/<pid>/cmdline
// on Linux. '' when there is none to read, and the line then has the listing's `comm`.
export const readArgs = (pid) => {
  const a = linux
    ? (() => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/[\0\n]+/g, ' '); } catch { return ''; } })()
    : sh('ps', ['-ww', '-p', String(pid), '-o', 'command=']);
  return /^\s*(<defunct>|\([^()]*\))?\s*$/.test(a) ? '' : a.trim();
};

// THE VERDICT IS PER PID AND IS GIVEN ONCE. A dev machine runs dozens of real Claudes that are
// not this run's, and asking `ps -E` about each of them at every sample is a process spawn per
// claude per 0.3s for the whole run, on a machine where process creation is taxed. So whether a
// pid is this run's is decided the first time it is seen and remembered; a pid that leaves the
// table is forgotten, so a reused one is asked afresh. The ancestor rule needs no spawn at all.
export function watcher({ run, suite, real = '', list = listPs, envOf = readEnv, argsOf = readArgs,
                          asLinux = linux, exeOf = readExe, okDir = path.join(run, OK_DIR), now = Date.now }) {
  const suitePid = Number(suite);
  const verdicts = new Map();   // pid -> { mine, line }
  const envs = new Map();       // pid -> its environment as first read
  const written = new Map();    // pid -> { m: when its mark was written down, gone }
  // A candidate by name. THE KERNEL'S NAME IS TAKEN FROM THE REAL BINARY, not assumed: an install
  // may call it `claude.exe`, `claude` or a version number. The kernel keeps only the first 16
  // characters on macOS and 15 on Linux. On Linux that name is one a shell script has as much as
  // the binary, so there the executable itself (/proc/<pid>/exe) is what is compared.
  const own = real ? path.basename(real).slice(0, asLinux ? 15 : 16) : '';
  const isRealExe = (pid, { comm, kname }) => {
    if (own && kname === own) return true;
    if (!comm) return false;
    if (real && comm === real) return true;
    if (/(^|\/|\()claude\.exe\)?$/.test(comm.trim())) return true;
    if (asLinux && real && (comm === own || /(^|\/)claude$/.test(comm.trim()))) return exeOf(pid) === real;
    return false;
  };

  // AN OPTED-IN START IS ONE WITH A MARKED SHELL ABOVE IT, AND THE MARK IS READ WHERE IT LASTS.
  //   `(claude.exe)` is not a zombie: on the macOS this was measured on, a zombie is listed as
  // `<defunct>`. ps reads the process table first and each process's arguments after, and one that
  // exits in between is printed by its kernel name in parentheses — `(claude.exe)`, and its shells
  // above it `(bash)`. A real claude started by a link (`/opt/homebrew/bin/claude`, which is how
  // real_claude starts it) is listed under that path while it runs, and that path is not the
  // binary's, so when `comm` was all that was asked, the first sight of one was often that
  // moment (listPs asks the kernel's name too now; a sample can still land there). A `claude plugin --help`
  // lives under 0.1s, and a sample landed on its exit in 2 of 20 runs of the mod group alone:
  // its environment was gone, and so was its marked shell's, which exits the moment it does.
  // Each read as unmarked, so it was this run's — and the red line named a sanctioned start.
  //   So the mark is also WRITTEN DOWN, where it outlives both: the marked shell puts its own pid
  // in <run>/real-claude.ok before it starts anything (run.sh, real_claude), and whatever has that
  // shell above it is exempt without anyone's environment being read. The listing gives the parent
  // chain even for a process that has gone, so nothing here waits on a read that can lose a race.
  //   It is honoured only while that shell is alive: an entry whose pid is missing from a listing
  // begun well after it was written is retired, so the next process to get that pid is not exempt
  // by it. The margin is for a filesystem whose clock is coarser than this one's.
  //   The environment is still read for the mark (an opted-in start that does not go through that
  // shell, such as the wake bench's pane, whose claude is not under the suite anyway).
  const readWritten = (t0, rows) => {
    let names = [];
    try { names = fs.readdirSync(okDir); } catch { return; }
    for (const n of names) {
      const pid = Number(n);
      if (!Number.isInteger(pid) || pid <= 1) continue;
      let m;
      try { m = fs.statSync(path.join(okDir, n)).mtimeMs; } catch { continue; }
      let w = written.get(pid);
      if (!w || w.m !== m) { w = { m, gone: false }; written.set(pid, w); }   // a new writing, even of an old pid
      if (!w.gone && !rows.has(pid) && t0 - m > 2000) w.gone = true;
    }
  };
  const isWritten = (pid) => { const w = written.get(pid); return !!w && !w.gone; };
  const envFor = (pid) => { if (!envs.has(pid)) envs.set(pid, envOf(pid)); return envs.get(pid); };
  const markOf = (pid) => MARK.test(envFor(pid));

  return function scan() {
    const t0 = now();
    const rows = list();
    // A listing that came back empty (ps could not be started) is not a machine with no
    // processes: it would forget every verdict and retire every written mark. Skip the sample.
    if (!rows.size) return [];
    for (const pid of verdicts.keys()) if (!rows.has(pid)) verdicts.delete(pid);
    for (const pid of envs.keys()) if (!rows.has(pid)) envs.delete(pid);
    readWritten(t0, rows);
    // AN OPTED-IN START COVERS WHAT IT STARTS. `claude plugin test` is a launcher that runs one
    // `claude.exe` worker per test file, and `claude plugin validate` has a `claude.exe` child of
    // its own; the launcher carries the mark in its environment and the children do not. So a pid
    // is exempt if it or an ancestor below the suite was written down or carries the mark. Only
    // ancestors of a real claude are read, so the cost stays at one read per new pid.
    const exempt = (pid) => {
      for (let p = pid, i = 0; p > 1 && p !== suitePid && i < 11; p = rows.get(p)?.ppid, i++) {
        if (!rows.has(p)) break;
        if (isWritten(p) || markOf(p)) return true;
      }
      return false;
    };
    const verdictOf = (pid) => {
      let v = verdicts.get(pid);
      if (v) return v;
      const r = rows.get(pid);
      const e = envFor(pid);
      const under = (() => { for (let p = pid, i = 0; p > 1 && i < 64; p = rows.get(p)?.ppid, i++) if (p === suitePid) return true; return false; })();
      const mine = (under || e.includes(run)) && !exempt(pid);
      let line = '';
      if (mine) {
        // WHAT WAS SEEN, so a red line can be read without running it again: the arguments (or
        // the bare name, when there was nothing left to read), and the parents up to the suite.
        // Asked only here, of a process about to be named.
        const up = [];
        for (let p = r.ppid, i = 0; p > 1 && i < 8; p = rows.get(p)?.ppid, i++) {
          if (p === suitePid) { up.push('the suite'); break; }
          up.push(`${p} ${rows.get(p)?.comm ?? '?'}`);
        }
        line = (`${pid} ${argsOf(pid).slice(0, 160) || r.comm}` + (e ? '' : ' [environment unreadable]')
          + (up.length ? ` < ${up.join(' < ')}` : '')).replaceAll(run, '<run>');
      }
      v = { mine, line };
      verdicts.set(pid, v);
      return v;
    };
    const hits = [];
    for (const r of rows.values()) {
      if (r.pid === process.pid || !isRealExe(r.pid, r)) continue;
      const v = verdictOf(r.pid);
      if (v.mine) hits.push(v.line);
    }
    return hits;
  };
}

if (isMain(import.meta.url)) {
  const [mode, run, suite, real, out] = process.argv.slice(2);
  if (!mode || !run || !suite) { console.error('usage: real-claude-watch.mjs watch|scan <run dir> <suite pid> <real claude path> [out file]'); process.exit(2); }
  const scan = watcher({ run, suite, real });
  if (mode === 'scan') { for (const h of scan()) console.log(h); }
  else if (mode === 'watch') {
    // THE SUITE'S END IS THIS ONE'S END. run.sh kills it in its epilogue, but a run that is
    // interrupted, killed or crashes before it never gets there, and a sampler nobody ends would
    // read the process table for ever. Each sample asks whether the suite is still there.
    const alive = () => { try { process.kill(Number(suite), 0); return true; } catch (e) { return e.code === 'EPERM'; } };
    const seen = new Set();
    while (alive()) {
      for (const h of scan()) {
        const pid = h.split(' ')[0];
        if (!seen.has(pid)) { seen.add(pid); try { fs.appendFileSync(out, h + '\n'); } catch {} }
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
