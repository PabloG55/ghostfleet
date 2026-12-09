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
const isRealExe = (comm) => {
  if (!comm) return false;
  if (real && comm === real) return true;
  return /(^|\/|\()claude\.exe\)?$/.test(comm.trim());
};

export function scan() {
  const rows = new Map();
  for (const l of sh('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'comm=']).split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m) rows.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), comm: m[3] });
  }
  const cand = [...rows.values()].filter((r) => isRealExe(r.comm) && r.pid !== process.pid);
  if (!cand.length) return [];
  const under = (pid) => { for (let p = pid, i = 0; p > 1 && i < 64; p = rows.get(p)?.ppid, i++) if (p === Number(suite)) return true; return false; };
  const hits = [];
  for (const r of cand) {
    let mine = under(r.pid), cmd = r.comm;
    if (!mine) {                       // re-parented: its environment says whose it is
      const e = sh('ps', ['-ww', '-E', '-p', String(r.pid), '-o', 'command=']);
      mine = e.includes(run);
      cmd = e.slice(0, 160) || cmd;
    } else cmd = sh('ps', ['-ww', '-p', String(r.pid), '-o', 'command=']).trim().slice(0, 160) || cmd;
    if (mine) hits.push(`${r.pid} ${cmd.replace(run, '<run>')}`);
  }
  return hits;
}

if (mode === 'scan') { for (const h of scan()) console.log(h); }
else if (mode === 'watch') {
  const seen = new Set();
  for (;;) {
    for (const h of scan()) {
      const pid = h.split(' ')[0];
      if (!seen.has(pid)) { seen.add(pid); try { fs.appendFileSync(out, h + '\n'); } catch {} }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}
