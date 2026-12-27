// lib/sched-marker.mjs: the file that says a message is scheduled for a session, <fleet dir>/<sock>.<session>.sched.
//
// ONE NAME, HERE, because it had two. The grid writes the file with the socket in its name, since every project
// has a session called master. lib/limit-resume.mjs looked for <session>.sched, which nobody writes, so its rule
// that a session with a scheduled message is left alone never held: at the reset it sent its own `continue`, and
// the scheduled one came on top. bin/fleet-schedule cleaned up that same name and left the real file lying.
//   {"at": <epoch>, "msg": "...", "pid": <the waiting bin/fleet-schedule>, "held": true}
// `held` is written by fleet-schedule itself, past the time, while a question keeps the message back.
import fs from 'node:fs';
import path from 'node:path';

export const schedFile = (dir, sock, session) => path.join(dir, `${sock}.${session}.sched`);
export function readSched(dir, sock, session) {
  try { const m = JSON.parse(fs.readFileSync(schedFile(dir, sock, session), 'utf8')); return m && typeof m === 'object' ? m : null; } catch { return null; }
}
// Still to come: its time is ahead, or it is held and the process that holds it runs.
export function schedPending(m, now = Math.floor(Date.now() / 1000)) {
  if (!m) return false;
  if (m.at > now) return true;
  if (!m.held || !(m.pid > 0)) return false;
  try { process.kill(m.pid, 0); return true; } catch { return false; }
}
