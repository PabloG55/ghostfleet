#!/usr/bin/env node
// fleet-send-file — hand a file to a session on the PAIRED machine, from a shell.
//
//   fleet-send-file <name>@<machine> <session> <file> [prompt…] [--open] [--why <line>] [--after-turn] [--anyway] [--reply-to]
//
// --open: that machine also opens the file on its own screen, behind the window in use. The file is
// delivered whether or not it could be, so the exit status is about the delivery and the last line
// says which it was.
//
// The CLI half of the fleet_send_file tool, and the SAME code: it calls the tool's own dispatch
// (mcp/fleet-dispatch.mjs callTool), so the checks, the cap, the two signed calls and the audit
// rows are the tool's and cannot drift from it. A second implementation here would be a second
// answer to "how big may a file be" — the drift this repo keeps a list of.
//
// The calling session is read from $TMUX as the tool reads it, so a run from a fleet pane is
// signed as that session; outside a fleet it is signed as `agent:-/-`, which the other machine's
// audit names as such.
import path from 'node:path';
import { callTool } from '../mcp/fleet-dispatch.mjs';

const USAGE = 'usage: fleet-send-file <name>@<machine> <session> <file> [prompt…] [--open] [--why <line>] [--after-turn] [--anyway] [--reply-to]\n'
  + '  hands <file> to <session> in the paired machine\'s project <name> (fleet_projects lists them), and tells it the path there\n'
  + '  --open  also open it on that machine\'s screen (documents only, on a Mac somebody is signed in at); the last line says whether it was';
const argv = process.argv.slice(2);
const pos = [], a = {};
for (let i = 0; i < argv.length; i++) {
  const x = argv[i];
  if (x === '-h' || x === '--help') { console.log(USAGE); process.exit(0); }
  else if (x === '--why') { if (i + 1 >= argv.length) { console.error('fleet-send-file: --why needs a line'); process.exit(2); } a.why = argv[++i]; }
  else if (x === '--open') a.open = true;
  else if (x === '--after-turn') a.after_turn = true;
  else if (x === '--anyway') a.anyway = true;
  else if (x === '--reply-to') a.reply_to = true;
  else if (x === '--') { pos.push(...argv.slice(i + 1)); break; }
  else if (x.startsWith('--')) { console.error(`fleet-send-file: unknown option ${x}\n${USAGE}`); process.exit(2); }
  else pos.push(x);
}
if (pos.length < 3) { console.error(USAGE); process.exit(2); }
const [project, session, file, ...words] = pos;
// A shell hands a relative path; the tool takes an absolute one, resolved against where this ran.
const out = await callTool('fleet_send_file', { project, session, path: path.resolve(file), ...(words.length ? { prompt: words.join(' ') } : {}), ...a });
if (out && typeof out === 'object' && out.isError) { console.error(out.text.replace(/^error: /, 'fleet-send-file: ')); process.exit(1); }
console.log(String(out));
