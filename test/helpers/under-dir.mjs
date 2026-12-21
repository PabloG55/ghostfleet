// test/helpers/under-dir.mjs — which processes still hold something under a directory.
//
//     node test/helpers/under-dir.mjs [--tree] <dir> [<dir>...]
//
// Prints "<pid> <command>" for each process whose working directory, or whose open unix socket
// (a tmux server's listening socket), is under <dir>, and nothing when there is none. It is the
// question a check's cleanup has to answer "no" to: the check made <dir>, so anything still
// holding a path in it is the check's, whatever its argv or environment says. Kills nothing.
//   Several directories are asked in one pass, which is one lsof rather than one per directory.
//   --tree adds every descendant of each process found, which is what a tmux server is running in
// its panes. A pane's process need hold nothing under <dir> itself: the Claude sign-in's started
// in a folder of the daemon's choosing, and the server it ran under was the only thing that did.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const tree = args[0] === '--tree';
const dirs = (tree ? args.slice(1) : args).filter(Boolean).map((d) => (fs.existsSync(d) ? fs.realpathSync(d) : path.resolve(d)));
if (!dirs.length) { console.error('usage: under-dir.mjs [--tree] <dir> [<dir>...]'); process.exit(2); }
const sh = (cmd, a) => { try { return execFileSync(cmd, a, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return String(e.stdout || ''); } };
const under = (p) => dirs.some((dir) => p === dir || p.startsWith(dir + '/'));
const hit = new Set();
// -U: unix sockets; -d cwd: working directories. -F n: one name per line, after its pid.
for (const a of [['-nP', '-U', '-Fpn'], ['-nP', '-d', 'cwd', '-Fpn']]) {
  let pid = 0;
  for (const l of sh('lsof', a).split('\n')) {
    if (l[0] === 'p') pid = Number(l.slice(1));
    else if (l[0] === 'n' && under(l.slice(1).replace(/ type=.*$/, ''))) hit.add(pid);
  }
}
hit.delete(process.pid);
if (tree && hit.size) {
  const kids = new Map();
  for (const line of sh('ps', ['-A', '-o', 'pid=', '-o', 'ppid=']).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)/);
    if (m) { const pp = Number(m[2]); if (!kids.has(pp)) kids.set(pp, []); kids.get(pp).push(Number(m[1])); }
  }
  const todo = [...hit];
  while (todo.length) for (const k of kids.get(todo.pop()) || []) if (!hit.has(k) && k !== process.pid) { hit.add(k); todo.push(k); }
}
for (const pid of [...hit].sort((a, b) => a - b)) {
  const cmd = sh('ps', ['-ww', '-o', 'command=', '-p', String(pid)]).trim();
  if (cmd) console.log(`${pid} ${cmd.slice(0, 200)}`);
}
