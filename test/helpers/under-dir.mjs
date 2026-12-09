// test/helpers/under-dir.mjs — which processes still hold something under a directory.
//
//     node test/helpers/under-dir.mjs <dir>
//
// Prints "<pid> <command>" for each process whose working directory, or whose open unix socket
// (a tmux server's listening socket), is under <dir>, and nothing when there is none. It is the
// question a check's cleanup has to answer "no" to: the check made <dir>, so anything still
// holding a path in it is the check's, whatever its argv or environment says. Kills nothing.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] && (fs.existsSync(process.argv[2]) ? fs.realpathSync(process.argv[2]) : path.resolve(process.argv[2]));
if (!dir) { console.error('usage: under-dir.mjs <dir>'); process.exit(2); }
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return String(e.stdout || ''); } };
const under = (p) => p === dir || p.startsWith(dir + '/');
const hit = new Set();
// -U: unix sockets; -d cwd: working directories. -F n: one name per line, after its pid.
for (const args of [['-nP', '-U', '-Fpn'], ['-nP', '-d', 'cwd', '-Fpn']]) {
  let pid = 0;
  for (const l of sh('lsof', args).split('\n')) {
    if (l[0] === 'p') pid = Number(l.slice(1));
    else if (l[0] === 'n' && under(l.slice(1).replace(/ type=.*$/, ''))) hit.add(pid);
  }
}
for (const pid of [...hit].sort((a, b) => a - b)) {
  console.log(`${pid} ${sh('ps', ['-ww', '-o', 'command=', '-p', String(pid)]).trim().slice(0, 200)}`);
}
