// test/helpers/leftovers.mjs — the processes a suite run left behind.
//
//     node test/helpers/leftovers.mjs <run dir> <checkout> <suite pid> <pids before> [wait ms]
//
// Prints one "<pid> <command>" line for each survivor, and nothing when there is none. It kills
// nothing: naming them is the whole job, because a guess that kills is worse than a leak.
//
// A SURVIVOR is a process the suite is no longer an ancestor of (it was re-parented, so no
// teardown that walks the run's children can reach it) and that is this run's by either:
//   its environment or argv names the run directory (or one of LEFTOVERS_ALSO), which no other run has; or
//   it did not exist when the run began, it hangs off init, and its working directory or argv
//   is in this checkout. This second rule is for what hides its environment: macOS shows none
//   for Chrome or for a system binary.
// One whose environment names ANOTHER run's directory is that run's, and is left to it. So is one
// whose argv names the INSTALLED fleet under the real home: an agent that starts a run in the
// background and ends its turn has its own hook arm a watcher, re-parented, in this checkout, a
// moment after the run began. The suite runs under a HOME of its own and starts none of those.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const [run, root, suite, beforeFile, wait = '45000'] = process.argv.slice(2);
if (!run || !root || !suite) { console.error('usage: leftovers.mjs <run dir> <checkout> <suite pid> <pids before> [wait ms]'); process.exit(2); }
let before = new Set();
try { before = new Set(fs.readFileSync(beforeFile, 'utf8').split(/\s+/).filter(Boolean).map(Number)); } catch {}

const sh = (cmd, args) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (e) { return String(e.stdout || ''); }          // lsof exits 1 when one pid has gone
};
// userInfo, not $HOME: the suite's HOME is a scratch one.
const home = os.userInfo().homedir;
const installed = (r) => ['.local/libexec/ghostfleet/', '.claude', '.config/ghostfleet/'].some((d) => r.cmd.includes(`${home}/${d}`));
const linux = fs.existsSync('/proc/self/environ');
const read = (f) => { try { return fs.readFileSync(f, 'utf8').replaceAll('\0', ' '); } catch { return ''; } };

function table() {
  const rows = new Map();
  for (const line of sh('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command=']).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m) rows.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), cmd: m[3], env: '' });
  }
  if (linux) for (const r of rows.values()) r.env = read(`/proc/${r.pid}/environ`);
  else for (const line of sh('ps', ['-A', '-ww', '-E', '-o', 'pid=', '-o', 'command=']).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (m && rows.has(Number(m[1]))) rows.get(Number(m[1])).env = m[2];
  }
  return rows;
}
function cwds(pids) {
  const out = new Map();
  if (!pids.length) return out;
  if (linux) { for (const p of pids) { try { out.set(p, fs.readlinkSync(`/proc/${p}/cwd`)); } catch {} } return out; }
  let pid = 0;
  for (const l of sh('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')]).split('\n')) {
    if (l[0] === 'p') pid = Number(l.slice(1));
    else if (l[0] === 'n') out.set(pid, l.slice(1));
  }
  return out;
}

// LEFTOVERS_ALSO: more directories, ':'-separated, that are this run's. A check that makes a
// directory of its own and gives its children a TMUX_TMPDIR inside it (relay-boot-check) is in
// none of them by the run directory: a tmux server it leaves behind names only that one, which
// is how five of them went unseen. The suite names the directory it handed such a check.
const dirs = [run, ...(process.env.LEFTOVERS_ALSO || '').split(':').filter(Boolean)];
function survivors() {
  const rows = table();
  const mine = (pid) => {                    // is the suite (or this scan) above it, or is it one
    for (let p = pid, i = 0; p > 1 && i < 64; p = rows.get(p)?.ppid, i++) if (p === Number(suite) || p === process.pid) return true;
    return false;
  };
  const orphan = (r) => r.ppid === 1 || /(^|\/)systemd( |$)/.test(rows.get(r.ppid)?.cmd || '');
  const loose = [...rows.values()].filter((r) => !mine(r.pid));
  const named = loose.filter((r) => dirs.some((d) => r.cmd.includes(d) || r.env.includes(d)));
  const maybe = loose.filter((r) => !named.includes(r) && !before.has(r.pid) && orphan(r) && !installed(r) && !/\/ghostfleet-test\.\d+\./.test(r.env + r.cmd));
  const at = cwds(maybe.map((r) => r.pid));
  const inside = (d) => d === root || String(d).startsWith(root + '/');
  return [...named, ...maybe.filter((r) => inside(at.get(r.pid)) || r.cmd.includes(root + '/'))];
}

// WHAT ENDS BY ITSELF IS NOT A LEAK, so ask again until the wait is spent. A hook's watchdog
// `sleep` outlives the subshell that was killed around it by as long as its budget (30s in one
// group), and the detached watcher of a background job exits on its next look, 15s apart. A
// clean run does not wait at all.
const until = Date.now() + Number(wait);
let left = survivors();
while (left.length && Date.now() < until) {
  await new Promise((r) => setTimeout(r, 250));
  left = survivors();
}
for (const r of left) console.log(`${r.pid} ${r.cmd.slice(0, 220)}`);
