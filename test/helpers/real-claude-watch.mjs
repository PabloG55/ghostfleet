// test/helpers/real-claude-watch.mjs — did this suite run reach the REAL `claude` on the machine?
//
//     node test/helpers/real-claude-watch.mjs watch <run dir> <suite pid> <real claude path> <out file>
//     node test/helpers/real-claude-watch.mjs scan  <run dir> <suite pid> <real claude path>
//
// `watch` samples the process table until it is killed and appends one "<pid> <command>" line
// to <out file> for each real claude it sees that is this run's. `scan` is one sample, printed.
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
// inside it). It is a claude when the executable IS the real one — its path, or macOS's
// `(claude.exe)` — never when it is a shell script that merely has the name `claude`, which is
// what the stand-in and every group's stub are.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const [mode, run, suite, real, out] = process.argv.slice(2);
if (!mode || !run || !suite) { console.error('usage: real-claude-watch.mjs watch|scan <run dir> <suite pid> <real claude path> [out file]'); process.exit(2); }
const sh = (cmd, args) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (e) { return String(e.stdout || ''); }
};
const linux = fs.existsSync('/proc/self/environ');
// A candidate by name; on Linux `comm` is only the 15-character name a shell script has as much
// as the binary, so there the executable itself (/proc/<pid>/exe) is what is compared.
const isRealExe = (pid, comm) => {
  if (!comm) return false;
  if (real && comm === real) return true;
  if (/(^|\/|\()claude\.exe\)?$/.test(comm.trim())) return true;
  if (linux && real && /(^|\/)claude$/.test(comm.trim())) { try { return fs.readlinkSync(`/proc/${pid}/exe`) === real; } catch { return false; } }
  return false;
};
// THE VERDICT IS PER PID AND IS GIVEN ONCE. A dev machine runs dozens of real Claudes that are
// not this run's, and asking `ps -E` about each of them at every sample is a process spawn per
// claude per 0.3s for the whole run, on a machine where process creation is taxed. So whether a
// pid is this run's is decided the first time it is seen and remembered; a pid that leaves the
// table is forgotten, so a reused one is asked afresh. The ancestor rule needs no spawn at all.
//   ATTRIBUTION BY ENVIRONMENT (for one re-parented away from the suite): /proc/<pid>/environ on
// Linux, `ps -E` on macOS. Both say the run directory, which every HOME this run hands out is in.
const verdicts = new Map();   // pid -> { mine, cmd }
const envOf = (pid) => linux
  ? (() => { try { return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').replaceAll('\0', ' '); } catch { return ''; } })()
  : sh('ps', ['-ww', '-E', '-p', String(pid), '-o', 'command=']);

export function scan() {
  const rows = new Map();
  for (const l of sh('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'comm=']).split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m) rows.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), comm: m[3] });
  }
  for (const pid of verdicts.keys()) if (!rows.has(pid)) verdicts.delete(pid);
  const hits = [];
  for (const r of rows.values()) {
    if (r.pid === process.pid || !isRealExe(r.pid, r.comm)) continue;
    let v = verdicts.get(r.pid);
    if (!v) {
      const under = (() => { for (let p = r.pid, i = 0; p > 1 && i < 64; p = rows.get(p)?.ppid, i++) if (p === Number(suite)) return true; return false; })();
      if (under) v = { mine: true, cmd: sh('ps', ['-ww', '-p', String(r.pid), '-o', 'command=']).trim().slice(0, 160) || r.comm };
      else { const e = envOf(r.pid); v = { mine: e.includes(run), cmd: e.slice(0, 160) || r.comm }; }
      verdicts.set(r.pid, v);
    }
    if (v.mine) hits.push(`${r.pid} ${v.cmd.replace(run, '<run>')}`);
  }
  return hits;
}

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
