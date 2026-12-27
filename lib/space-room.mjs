// lib/space-room.mjs — A SPACE WHOSE DISK IS NEARLY FULL. A person's space on a server has a share of
// the disk and no more (ee/ghosts-team/host/disk.sh), and nothing of theirs outside it.
//
// AT THE LAST BYTE NOTHING STOPS WITH A WORD: a turn goes on, and what it writes is lost, its own
// record included (measured with a real session: a file it was told to keep was not there, and the
// chat looked as always). So the line is drawn before that, where there is still room to act:
//   - what nobody is there for waits: a check-in, a routine (bin/fleet-serve.mjs), and a new ghost
//     (lib/ghost-capacity.mjs). Each is refused in words;
//   - what the person writes always goes through. On a phone a ghost is the only way they have to
//     delete anything, so refusing them too would leave a space nobody could empty;
//   - and the ghost is told, with every prompt, so it says so and offers what to delete
//     (hooks/fleet-ghost-owner.mjs).
// On any other computer this is null, and lib/disk.mjs does the warning. Node builtins only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inSpace } from './space.mjs';

export const MB = 1024 * 1024;
// 200 MB, or a tenth of a small share.
export const lineOf = (total) => Math.min(200 * MB, total * 0.1);
export function spaceRoom({ home = os.homedir(), space = inSpace, statfs = fs.statfsSync } = {}) {
  if (!space()) return null;
  try {
    const s = statfs(home), total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    return total > 0 ? { total, free, low: free < lineOf(total) } : null;
  } catch { return null; }
}
// THE SPACE'S MEMORY GUARD ENDED SOMETHING (ee/ghosts-team/space/room.mjs): it leaves the time in this file, just
// before, so that whoever finds a program gone can tell why. `at` is when it was found gone.
export const memoryMark = (home = os.homedir()) => path.join(home, '.cache', 'ghostfleet-memory-ended');
export function memoryEnded({ at = Date.now(), home = os.homedir(), space = inSpace } = {}) {
  if (!space()) return false;
  try { return Math.abs(at - fs.statSync(memoryMark(home)).mtimeMs) < 5000; } catch { return false; }
}
const n = (bytes, lang) => (bytes >= 1000 * MB
  ? `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(bytes / 1024 / MB)} GB` : `${Math.round(bytes / MB)} MB`);
export const roomWords = (r) => ({
  en: `Your space is almost full: ${n(r.free, 'en')} left of ${n(r.total, 'en')}. Ask a ghost to delete what you do not need. Until then nothing new starts by itself.`,
  es: `Tu espacio está casi lleno: quedan ${n(r.free, 'es')} de ${n(r.total, 'es')}. Pídele a un ghost que borre lo que no necesites. Hasta entonces, nada nuevo empieza por sí solo.`,
});
// What the ghost is told beside a prompt. For the ghost, so in English like the rest of what it is given.
export const roomNote = (r) => `[ghostfleet] This space is almost full: ${n(r.free, 'en')} left of ${n(r.total, 'en')}. Files you write may be cut short or lost. `
  + 'Tell the person that first, in their language and in plain words. Then say which of your files take the most room (du, largest first) and offer to delete some. '
  + 'Delete only what they agree to. Write nothing large until there is room.';
