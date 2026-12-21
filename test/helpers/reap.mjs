// test/helpers/reap.mjs — what a helper started ends with the helper, on every way out.
//
//     import './reap.mjs';                       every child process
//     import { reapTmux } from './reap.mjs';     ...and the tmux servers under a directory
//
// A helper's `finally` and its t.after hooks run only when it gets that far. Killed by a
// timeout it runs neither, and its servers and browsers are re-parented to init, where they
// stay: one pair for every attempt. So the cleanup also hangs on `exit` (which covers a throw
// and process.exit) and on SIGTERM, SIGINT and SIGHUP. SIGKILL cannot be handled by anyone.
//
// BY PID AND BY SOCKET, NEVER BY PATTERN: the processes are the ones whose parent chain leads
// to this one, and the tmux servers are the ones whose sockets are inside a directory the
// caller made and named. A tmux server daemonizes, so the first does not reach it.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dirs = new Set();

// Every tmux server with a socket under `dir`, wherever its TMUX_TMPDIR was inside it.
export function killTmux(dir, depth = 4) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isSocket() && path.basename(dir).startsWith('tmux-')) spawnSync('tmux', ['-S', p, 'kill-server'], { stdio: 'ignore', timeout: 5000 });
    else if (e.isDirectory() && depth > 0) killTmux(p, depth - 1);
  }
}
// Only ever a directory the caller made: never the run's own $TMUX_TMPDIR, which other groups use.
export function reapTmux(dir) { dirs.add(dir); }

// A directory the caller made, its tmux servers killed FIRST and then removed. Removed the other
// way round, its sockets went with it, and the reap above (on exit, after the helper's own
// teardown) found an empty path: every server under it lived on with no path left to reach it by,
// and with whatever it was running. A Claude sign-in's pane was one, working in the worktree the
// helper ran from. So a helper whose servers live under a folder of its own ends with rmDir(that
// folder), never with a bare fs.rmSync of it; the suite sweeps the helpers for the bare form.
//   Never the run's namespace, nor a folder holding it: that is every other group's servers too.
export function rmDir(dir) {
  if (!dir) return;
  const canon = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const run = process.env.GF_TEST_RUN ? canon(process.env.GF_TEST_RUN) : '';
  const d = canon(dir);
  if (run && (run === d || run.startsWith(d + path.sep))) throw new Error(`rmDir: ${dir} holds the run's own namespace`);
  killTmux(dir);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

function descendants() {
  let out = '';
  try { out = execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8', timeout: 5000 }); } catch { return []; }
  const kids = new Map();
  for (const line of out.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const found = [...(kids.get(process.pid) || [])];
  for (let i = 0; i < found.length; i++) found.push(...(kids.get(found[i]) || []));
  return found;
}

function reapAll() {
  for (const d of dirs) killTmux(d);
  // SIGKILL: at this point nobody is left to wait out a drain, and these are fixtures.
  for (const pid of descendants()) { try { process.kill(pid, 'SIGKILL'); } catch {} }
}

process.on('exit', reapAll);
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  // Raised again only when nobody else listens: a helper with its own handler decides how it ends.
  process.once(sig, () => { reapAll(); if (!process.listenerCount(sig)) process.kill(process.pid, sig); });
}
