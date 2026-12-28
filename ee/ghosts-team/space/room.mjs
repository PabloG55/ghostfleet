// ee/ghosts-team/space/room.mjs: a space's last bit of disk and of memory, and its log kept short.
// Under the ghostfleet Team License (ee/LICENSE). The gate runs it; entry.sh asks it once at a start.
//
// A person's share of the disk ends at a byte. What is running then goes on and loses what it writes:
// Claude's record of the conversation, the mark that a question was answered, the new runtime an
// upgrade brings. So 64 MB of the share are held in a file, and given back the moment the rest is gone.
// What filled the disk has been refused by then (a write past the end fails and its program stops),
// so the room is there for the small writes that come after it. The file is made again once there is
// room for it and as much twice over, so that it is never what fills the disk.
//   The warning is another line, drawn before this one (lib/space-room.mjs).
//
// MEMORY. In gVisor the kernel that ends a program when memory is gone is the machine's, and it picks
// among gVisor's own processes. For a program that filled memory by itself that was the program; for
// one that READ into memory (a file, a page, a download) it was gVisor, three times of three, and
// every ghost of the person with it. So the biggest program is ended here, a little before.
import { isMain } from '../../../lib/is-main.mjs';
import { memoryMark } from '../../../lib/space-room.mjs';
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
// The programs a space is: ending one of these ends more than it.
const KEEP = /(^|[/ ])(gate\.mjs|fleet-serve|tini|docker-init|tmux|entry\.sh)\b/;
const CLAUDE = /(^|\/)claude( |$)/;
export const MEM_OUT = 256 * MB;
// When to look again: before a program that eats a gigabyte a second (a read does 800 MB) can have used
// half of what is left. So the look that finds less than MEM_OUT still finds half of it, and a space at
// rest is looked at about once a second and not all the time: in gVisor a look counts every page.
export const memWait = (free) => Math.min(2000, Math.max(60, Math.round((free - MEM_OUT / 2) / 2 / (1024 * MB) * 1000)));
export function programs(proc = '/proc') {
  const out = [];
  for (const d of fs.readdirSync(proc)) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const args = fs.readFileSync(path.join(proc, d, 'cmdline'), 'utf8').replace(/\0/g, ' ').trim();
      const m = /^VmRSS:\s+(\d+) kB/m.exec(fs.readFileSync(path.join(proc, d, 'status'), 'utf8'));
      if (m) out.push({ pid: Number(d), args, rss: Number(m[1]) * 1024 });
    } catch {}
  }
  return out;
}
// The biggest one that is not the space itself; a ghost's own session only when nothing else is big.
export function toEnd(list, self = process.pid) {
  const l = list.filter((p) => p.pid !== 1 && p.pid !== self && !KEEP.test(p.args)).sort((a, b) => b.rss - a.rss);
  return l.find((p) => !CLAUDE.test(p.args) && p.rss >= 64 * MB) || l[0] || null;
}
export function memTick({ proc = '/proc', kill = process.kill, out = MEM_OUT, self, mark = () => {} } = {}) {
  let free; try { free = Number(/^MemAvailable:\s+(\d+) kB/m.exec(fs.readFileSync(path.join(proc, 'meminfo'), 'utf8'))[1]) * 1024; } catch { return { free: null, ended: null }; }
  if (free >= out) return { free, ended: null };
  const p = toEnd(programs(proc), self);
  if (!p) return { free, ended: null };
  try { mark(); } catch {}
  try { kill(p.pid, 'SIGKILL'); return { free, ended: p }; } catch { return { free, ended: null }; }
}
export function keepRoom({ home = os.homedir(), log = path.join(home, '.cache', 'fleet-serve.log'), say = (s) => console.log(s) } = {}) {
  let n = 0;
  const tick = () => { const r = roomTick({ home }); if (r === 'given') say('space: its disk is full; the room held back was given'); if (n++ % 30 === 0) logTick(log); };
  tick();
  const t = setInterval(tick, 2000); t.unref();
  let m = null;
  const mem = () => {
    // The time, for what asks why a program is gone: a ghost's browser tells its ghost (lib/ghost-browser.mjs).
    const { free, ended } = memTick({ mark: () => fs.writeFileSync(memoryMark(home), '') });
    if (ended) say(`space: its memory was nearly gone; ended ${path.basename(ended.args.split(' ')[0])} (${Math.round(ended.rss / MB)} MB)`);
    // What was ended takes a moment to give its memory back; ending a second one meanwhile helps nobody.
    if (free !== null) { m = setTimeout(mem, ended ? 400 : memWait(free)); m.unref(); }
  };
  mem();
  return () => { clearInterval(t); clearTimeout(m); };
}
// entry.sh, before it writes anything: a full space must still start, and take a new runtime.
if (isMain(import.meta.url)) { try { const s = fs.statfsSync(os.homedir()); if (s.bavail * s.bsize < HELD) fs.rmSync(heldFile(os.homedir()), { force: true }); } catch {} }
