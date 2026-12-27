// ee/ghosts-team/space/room.mjs: keeps a little of a space's disk back, and its own log short.
// Under the ghostfleet Team License (ee/LICENSE). The gate runs it; entry.sh asks it once at a start.
//
// A person's share of the disk ends at a byte. What is running then goes on and loses what it writes:
// Claude's record of the conversation, the mark that a question was answered, the new runtime an
// upgrade brings. So 64 MB of the share are held in a file, and given back the moment the rest is gone.
// What filled the disk has been refused by then (a write past the end fails and its program stops),
// so the room is there for the small writes that come after it. The file is made again once there is
// room for it and as much twice over, so that it is never what fills the disk.
//   The warning is another line, drawn before this one (lib/space-room.mjs).
import { isMain } from '../../../lib/is-main.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MB = 1024 * 1024;
export const HELD = 64 * MB, OUT = 8 * MB, LOG_MOST = 8 * MB, LOG_KEEP = MB;
export const heldFile = (home) => path.join(home, '.cache', 'ghostfleet-room');

// 'given' | 'held' | null (nothing to do, or it could not).
export function roomTick({ home = os.homedir(), statfs = fs.statfsSync, held = HELD } = {}) {
  const f = heldFile(home);
  let free, have = 0;
  try { const s = statfs(home); free = s.bavail * s.bsize; } catch { return null; }
  try { have = fs.statSync(f).size; } catch {}
  if (have && free < OUT) { try { fs.unlinkSync(f); return 'given'; } catch { return null; } }
  if (have < held && free > 3 * held + OUT) {
    // Written and not only sized: a file with a hole in it holds nothing.
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
      const fd = fs.openSync(f, 'w', 0o600), b = Buffer.alloc(MB, 1);
      try { for (let i = 0; i < held; i += MB) fs.writeSync(fd, b); } finally { fs.closeSync(fd); }
      return 'held';
    } catch { try { fs.unlinkSync(f); } catch {} }
  }
  return null;
}
// fleet-serve writes its log for as long as a space lives. It is opened to append, so cutting it here
// is seen by the program that has it open.
export function logTick(file, { most = LOG_MOST, keep = LOG_KEEP } = {}) {
  try {
    const size = fs.statSync(file).size;
    if (size <= most) return false;
    const fd = fs.openSync(file, 'r+');
    try {
      const b = Buffer.alloc(keep), n = fs.readSync(fd, b, 0, keep, size - keep), nl = b.indexOf(10);
      fs.ftruncateSync(fd, 0); fs.writeSync(fd, b, nl + 1, n - nl - 1, 0);
    } finally { fs.closeSync(fd); }
    return true;
  } catch { return false; }
}
export function keepRoom({ home = os.homedir(), log = path.join(home, '.cache', 'fleet-serve.log'), say = (s) => console.log(s) } = {}) {
  let n = 0;
  const tick = () => { const r = roomTick({ home }); if (r === 'given') say('space: its disk is full; the room held back was given'); if (n++ % 30 === 0) logTick(log); };
  tick();
  const t = setInterval(tick, 2000); t.unref();
  return () => clearInterval(t);
}
// entry.sh, before it writes anything: a full space must still start, and take a new runtime.
if (isMain(import.meta.url)) { try { const s = fs.statfsSync(os.homedir()); if (s.bavail * s.bsize < HELD) fs.rmSync(heldFile(os.homedir()), { force: true }); } catch {} }
