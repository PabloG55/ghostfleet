#!/usr/bin/env node
// fleet-reap plan [-s <socket>] [--settle <secs>] -- <worktree>...
// fleet-reap stop [-s <socket>] [--settle <secs>] -- <worktree>
//
// What still runs under the leases of a worktree that is being retired, and stopping it, for
// bin/fleet-clean (and fleet-stop --reclaim through it). lib/reaper.mjs has the whole account.
//
// plan  reads only. One line per thing it has to say, nothing for a worktree with nothing in it:
//           <path as given><TAB><keep|stop|left><TAB><text>
//       keep: the worktree must stay, and why; then nothing in it would be stopped
//       stop: a lease's job, or its compose stack, that `stop` would stop
//       left: something running there that it would not touch, and why
//       exit 0, or 2 for usage. A caller must treat ANY other outcome as "could not check": keep.
// stop  asks again, stops it, waits for the leases to be freed, and prints what was stopped and
//       what was left. Exit 0: nothing is left standing in the worktree and it may be removed ·
//       1: it must stay, and the last line, `keep<TAB><why>`, says why · 2: usage.
import { survey, retire, describeStop, describeLeft } from '../lib/reaper.mjs';

const args = process.argv.slice(2), verb = args.shift();
let sock = '', settle;
const paths = [];
const usage = (why) => { process.stderr.write(`fleet-reap: ${why}\nusage: fleet-reap <plan|stop> [-s <socket>] [--settle <secs>] -- <worktree>...\n`); process.exit(2); };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-s') sock = args[++i] || '';
  else if (a === '--settle') settle = Number(args[++i]);
  else if (a === '--') { paths.push(...args.slice(i + 1)); break; }
  else usage(`unknown option ${a}`);
}
if (verb !== 'plan' && verb !== 'stop') usage('say plan or stop');
if (!paths.length || (verb === 'stop' && paths.length !== 1)) usage('name the worktree');
if (settle !== undefined && !(settle >= 0)) usage('--settle needs seconds');

const clean = (s) => String(s).replace(/[\t\n]/g, ' ');
if (verb === 'plan') {
  for (const t of await survey(paths, { sock, settle: settle ?? 0 })) {
    const say = (kind, text) => process.stdout.write(`${clean(t.path)}\t${kind}\t${clean(text)}\n`);
    if (t.keep) { say('keep', t.keep); continue; }
    for (const s of describeStop(t)) say('stop', s);
    for (const s of describeLeft(t)) say('left', s);
  }
} else {
  const why = await retire(paths[0], { sock, settle: settle ?? 5, say: (l) => process.stdout.write(`${clean(l)}\n`) });
  if (why) process.stdout.write(`keep\t${clean(why)}\n`);
  process.exitCode = why ? 1 : 0;
}
