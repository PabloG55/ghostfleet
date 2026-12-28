// test/helpers/leftovers.mjs — the processes a suite run left behind.
//
//     node test/helpers/leftovers.mjs <run dir> <checkout> <suite pid> <pids before> [wait ms]
//
// Prints one "<pid> <command> [<what is known>]" line for each survivor, and nothing when there is
// none. It kills nothing: naming them is the whole job, because a guess that kills is worse than a leak.
//   WHAT IS KNOWN is what says whose it was: its state (T is stopped: a SIGTERM waits there for
// good), its age, the group it was started in, its parent when that is not init, and a browser's
// profile folder. The command alone did not: a headless Chrome reads the same whoever started it,
// and its profile came after the cut. The group is by time: <run dir>/groups.at has one
// "<second> TAB <group>" line for each group (test/run.sh group()), and LEFTOVERS_NOW is the second
// this was asked at, on the same clock. Both are whole seconds, so two groups that change over
// within one of its start are both named.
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
//
// Exit 3 with one line when it could not look at all: a user without an entry in the machine's list
// of users (a container run with a bare number) has no real home to leave alone.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const asked = Date.now();
const [run, root, suite, beforeFile, wait = '45000'] = process.argv.slice(2);
if (!run || !root || !suite) { console.error('usage: leftovers.mjs <run dir> <checkout> <suite pid> <pids before> [wait ms]'); process.exit(2); }
let before = new Set();
try { before = new Set(fs.readFileSync(beforeFile, 'utf8').split(/\s+/).filter(Boolean).map(Number)); } catch {}

const sh = (cmd, args) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (e) { return String(e.stdout || ''); }          // lsof exits 1 when one pid has gone
};
// userInfo, not $HOME: the suite's HOME is a scratch one.
let home;
try { home = os.userInfo().homedir; }
catch { console.log(`this user (${process.getuid?.()}) has no entry in the machine's list of users, so whose home is the real one cannot be said`); process.exit(3); }
const installed = (r) => ['.local/libexec/ghostfleet/', '.claude', '.config/ghostfleet/'].some((d) => r.cmd.includes(`${home}/${d}`));
const linux = fs.existsSync('/proc/self/environ');
const read = (f) => { try { return fs.readFileSync(f, 'utf8').replaceAll('\0', ' '); } catch { return ''; } };

// [[dd-]hh:]mm:ss, the one spelling of an age both ps have.
const seconds = (t) => { const [d, r] = t.includes('-') ? t.split('-') : [0, t]; return r.split(':').reduce((n, x) => n * 60 + Number(x), 0) + Number(d) * 86400; };
function table() {
  const rows = new Map();
  for (const line of sh('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'stat=', '-o', 'etime=', '-o', 'command=']).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d:-]+)\s+(.*)$/);
    if (m) rows.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), stat: m[3], age: seconds(m[4]), cmd: m[5], env: '' });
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
function startedIn(r) {
  const now = Number(process.env.LEFTOVERS_NOW || NaN) + (Date.now() - asked) / 1000;
  const groups = read(`${run}/groups.at`).split('\n').map((l) => l.split('\t')).filter((l) => l.length === 2).map(([at, name]) => ({ at: Number(at), name }));
  const began = now - r.age;
  return groups.filter((g, i) => g.at <= began + 1 && (groups[i + 1]?.at ?? Infinity) >= began - 1).map((g) => `"${g.name}"`).join(' or ');
}
for (const r of left) {
  const group = startedIn(r), profile = r.cmd.match(/--user-data-dir=(\S+)/)?.[1];
  console.log(`${r.pid} ${r.cmd.slice(0, 160)} [${[`state ${r.stat}`, `${r.age} s old`, group && `started in ${group}`,
    r.ppid > 1 && `child of ${r.ppid}`, profile && `profile ${profile}`].filter(Boolean).join('; ')}]`);
}
