#!/usr/bin/env node
// fleet-occupants [--free] [--settle <secs>] <path>...
//
// Who is standing in each of these trees — a pane on ANY tmux server of this user, or any
// process whose cwd is inside — for the shell commands that remove a worktree or hand one
// out (fleet-worktrees, fleet-spawn; fleet-clean asks through fleet-reap.mjs). The answer is lib/occupants.mjs's, which
// the grid imports directly, so every caller gets one answer. Read it for the why.
//
// Prints one line per path somebody is in, or that could not be checked:
//     <path as given><TAB><pane|proc|unknown><TAB><who><TAB><reason>
// and nothing for a path nobody is in.
// Exit: 0 nobody in any of them · 1 at least one line printed · 2 usage.
// A caller must treat ANY other outcome (no node, a crash) as "could not check": keep.
import { occupantsSettled } from '../lib/occupants.mjs';

const args = process.argv.slice(2);
let free = false, settle = 0;
const paths = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--free') free = true;
  else if (a === '--settle') settle = Number(args[++i]);
  else if (a === '--') { paths.push(...args.slice(i + 1)); break; }
  else if (a.startsWith('-')) { process.stderr.write(`fleet-occupants: unknown option ${a}\n`); process.exit(2); }
  else paths.push(a);
}
if (!paths.length || !Number.isFinite(settle) || settle < 0) {
  process.stderr.write('usage: fleet-occupants [--free] [--settle <secs>] <path>...\n');
  process.exit(2);
}
const res = occupantsSettled(paths, { free, settle });
const clean = s => String(s).replace(/[\t\n]/g, ' ');
for (const r of res) process.stdout.write(`${clean(r.path)}\t${r.kind}\t${clean(r.who)}\t${clean(r.reason)}\n`);
process.exitCode = res.length ? 1 : 0;
