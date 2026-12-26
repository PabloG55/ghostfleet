#!/usr/bin/env node
// test/helpers/ending-agent.mjs — a stand-in for claude at the one moment these rows are about: its end.
//
// Linked as `claude-here` on a test's PATH, so the real bin/agent-here runs it, in a real tmux
// pane, and every way of ending it is the real one: a signal, a typed /exit, a tmux server that
// goes. It fires the REAL hook ($ENDING_HOOK) at its start and at its end, with the reasons a
// real claude 2.1.354 was measured sending, idle and mid-turn:
//   /exit, ctrl-D, ctrl-C                                            prompt_input_exit
//   SIGTERM, SIGHUP, kill-session, kill-pane, kill-server, the
//   tmux server killed by a signal                                   other
// What it does not do is say who sent the signal, because claude does not either.
//   ENDING_LINGER_MS keeps the process up that long after its SessionEnd, as an agent with a long
// transcript on a busy machine does: fleet-restart waits for it, and that wait is a row.
//   ENDING_DIES makes it end before it has started, with no hook at all: an agent that never came up.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';

const env = process.env;
if (env.ENDING_DIES) process.exit(1);
const slot = process.argv[2] || env.CLAUDE_FLEET_SLOT;
const cfg = env.CLAUDE_CONFIG_DIR;
const cwd = process.cwd();
const id = env.CLAUDE_FLEET_RESUME
  || `e0000000-0000-4000-8000-${createHash('sha1').update(`${env.CLAUDE_FLEET_SOCK}/${slot}`).digest('hex').slice(0, 12)}`;
const projects = path.join(cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
const transcript = path.join(projects, `${id}.jsonl`);
fs.mkdirSync(projects, { recursive: true });
fs.appendFileSync(transcript, JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: 'go on' } }) + '\n'
  + JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `said by ${slot}` }] } }) + '\n');
// Claude's own note of which process has which conversation open: fleet-restart believes nothing
// else, and checks its start time. `slot` and `ready` are for the rows, which wait for them to
// come and for the note to go.
const note = path.join(cfg, 'sessions', `${process.pid}.json`);
fs.mkdirSync(path.dirname(note), { recursive: true });
const procStart = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...env, LC_ALL: 'C', TZ: 'UTC' } }).trim();
const say = (ready) => {
  fs.writeFileSync(`${note}.tmp`, JSON.stringify({ pid: process.pid, sessionId: id, cwd, procStart, kind: 'interactive', slot, ready }));
  fs.renameSync(`${note}.tmp`, note);
};
say(false);

// A hook a signal ended was cut short by the end of its pane, which hangs up on everything in it.
// Written down for the row that says no session was ended that early.
const hook = (o) => {
  const r = spawnSync(env.ENDING_HOOK, { input: JSON.stringify({ session_id: id, cwd, transcript_path: transcript, ...o }),
    env: { ...env, CLAUDE_FLEET_SLOT: slot }, stdio: ['pipe', 'ignore', 'ignore'] });
  const by = r.signal || (r.status > 128 ? r.status : '');
  if (by) fs.appendFileSync(path.join(cfg, 'hooks-cut'), `${slot}:${o.hook_event_name}:${by}\n`);
};
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const up = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let over = false;
function bye(reason) {
  if (over) return;
  over = true;
  // A tmux server that is going takes a moment (3.4 more than 3.7), and a real claude takes longer
  // than this one to reach its hook. Waited for, up to half a second, so a row reads the end it is
  // about and not which of the two was quicker; one that stays up is one with other sessions on it.
  const server = Number((env.TMUX || '').split(',')[1]) || 0;
  if (reason === 'other' && server) for (let i = 0; i < 25 && up(server); i++) sleep(20);
  hook({ hook_event_name: 'SessionEnd', reason });
  try { fs.unlinkSync(note); } catch {}
  const ms = Number(env.ENDING_LINGER_MS) || 0;
  if (ms) sleep(ms);
  process.exit(reason === 'other' ? 143 : 0);
}
for (const s of ['SIGHUP', 'SIGTERM']) process.on(s, () => bye('other'));
for (const s of [process.stdin, process.stdout]) s.on('error', () => {});
process.stdin.on('data', (d) => { if (/^\/exit\s*$/m.test(String(d))) bye('prompt_input_exit'); });

hook({ hook_event_name: 'SessionStart', source: env.CLAUDE_FLEET_RESUME ? 'resume' : 'startup' });
hook({ hook_event_name: 'Stop' });
say(true);                              // its hooks are over: it can be ended without cutting one
console.log(`${slot} is ready on ${id}`);
setInterval(() => {}, 1000);
