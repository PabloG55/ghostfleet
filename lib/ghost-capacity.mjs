// lib/ghost-capacity.mjs — HOW MANY GHOSTS FIT: memory decides, not a count.
//
// A ghost is a claude session and the processes it starts (lib/ghosts.mjs), and what one costs
// is the resident memory of that whole tree. So a NEW ghost, or a start, is let in only while
//     available − reserve ≥ estimate
// and a ghost already running is never stopped for memory: this gates what has not started yet.
//
// AVAILABLE is what could be handed to one more process without anything being pushed out:
//   - inside a cgroup v2 limit (a team member's space runs under `--memory`), the limit less its
//     working set: memory.max − (memory.current − inactive_file). memory.current counts the page
//     cache too, and the kernel drops that before it kills anything. Measured in a 2 GB container
//     that had read one 600 MB file: memory.current 1827 MB, 600 MB of it inactive_file, so
//     max − current said 220 MB free (a refusal) where 820 MB really were. A space that has been
//     up a while has read a lot of files, and the plain difference would end up refusing every
//     ghost with nothing running. `docker stats` subtracts the same field for the same reason.
//     The tighter of that and the host's own figure, since a limit above what the host has free
//     is not memory anyone can have;
//   - in a space whose cgroups say nothing (gVisor shows the older layout, with no memory.max), its
//     /proc/meminfo, which there is the space's own: MemTotal is the limit. Read as a host's it kept
//     1 GB of the 2 back, and one ghost fitted where four do;
//   - on a Linux host, /proc/meminfo's MemAvailable (the kernel's own estimate of exactly this);
//   - on macOS, Activity Monitor's arithmetic on vm_stat's counters: the total less App memory
//     (anonymous − purgeable), Wired and Compressed. NOT os.freemem(), which is free pages only
//     and read 1.3 GB on a healthy 64 GB Mac; and not the two figures it was compared with, on
//     the same machine at the same moment: free + inactive + purgeable + speculative said
//     21.6 GB and memory_pressure's "free percentage" 41.6 GB, where Activity Monitor's formula
//     said 14.4 GB. Inactive pages include anonymous ones that have to be compressed or swapped
//     to be had, so both of those count memory twice on a Mac that is already compressing.
//
// ESTIMATE is the median resident size of the running ghosts' process trees (the pane's process
// and everything under it: claude, its MCP servers, the shell its tools run), measured each time;
// never less than FLOOR, which is also the whole estimate when none runs. Measured on the Mac
// this was written on: 24 claude trees from 389 MB to 1.59 GB, median 517 MB.
//
// RESERVE is what the machine keeps for itself: on a host max(1 GB, 10% of its memory); inside a
// limit max(256 MB, 10% of the limit), since a 1 GB reserve in a 2 GB space is half of it.
//
// Every reader takes a root, so the suite can hand it a machine captured on disk
// (test/fixtures/memory/: a Mac's vm_stat, three 2 GB containers and an unlimited one) instead of
// this one. GHOSTFLEET_MEMORY_ROOT does the same for a whole daemon. Node builtins only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { inSpace } from './space.mjs';
import { roomWords } from './space-room.mjs';

export const MB = 1024 * 1024;
export const GB = 1024 * MB;
export const FLOOR = 400 * MB;

const readText = (root, p) => { try { return fs.readFileSync(path.join(root, p), 'utf8'); } catch { return null; } };
const num = (s) => { const n = Number(String(s ?? '').trim()); return Number.isFinite(n) ? n : null; };
const kv = (text) => {
  const m = new Map();
  for (const l of String(text || '').split('\n')) { const i = l.search(/[\s:]/); if (i > 0) m.set(l.slice(0, i), l.slice(i + 1).trim()); }
  return m;
};

// /proc/meminfo, in bytes: { total, available } or null.
export function meminfo(text) {
  const m = kv(text);
  const kb = (k) => { const v = /^(\d+)\s*kB$/.exec(m.get(k) || ''); return v ? Number(v[1]) * 1024 : null; };
  const total = kb('MemTotal:') ?? kb('MemTotal'), available = kb('MemAvailable:') ?? kb('MemAvailable');
  return total && available != null ? { total, available } : null;
}

// The tightest cgroup v2 memory limit over this process, walking up from its own cgroup: a
// container's namespace shows `0::/`, a systemd slice on a host its path. null when none is set.
export function cgroupLimit(root = '/') {
  const self = readText(root, 'proc/self/cgroup');
  const line = (self || '').split('\n').find(l => l.startsWith('0::'));
  if (line == null) return null;
  let rel = line.slice(3).trim() || '/';
  let best = null;
  for (;;) {
    const dir = path.join('sys/fs/cgroup', rel);
    const max = (readText(root, path.join(dir, 'memory.max')) || '').trim();
    const cur = num(readText(root, path.join(dir, 'memory.current')));
    if (max && max !== 'max' && num(max) && cur != null) {
      const stat = kv(readText(root, path.join(dir, 'memory.stat')));
      const cache = Number(stat.get('inactive_file')) || 0;
      const limit = num(max), used = Math.max(0, cur - cache);
      const c = { limit, used, current: cur, cache, available: Math.max(0, limit - used) };
      if (!best || c.available < best.available) best = c;
    }
    if (rel === '/' || rel === '' || rel === '.') break;
    rel = path.dirname(rel);
  }
  return best;
}

// vm_stat's counters as Activity Monitor adds them up. total is hw.memsize.
export function vmStat(text, total) {
  const ps = Number(/page size of (\d+) bytes/.exec(text || '')?.[1]) || 0;
  const m = new Map();
  for (const l of String(text || '').split('\n')) {
    const x = /^"?([^":]+)"?:\s+(\d+)\.?$/.exec(l.trim());
    if (x) m.set(x[1].trim(), Number(x[2]));
  }
  const g = (k) => m.get(k);
  if (!ps || !total || g('Pages wired down') == null) return null;
  const anon = g('Anonymous pages'), purge = g('Pages purgeable') || 0, comp = g('Pages occupied by compressor') || 0;
  if (anon == null) {
    // An older vm_stat without the anonymous count: the sum of what can be reclaimed, which reads
    // high (see the top), rather than nothing at all.
    const free = ['Pages free', 'Pages inactive', 'Pages purgeable', 'Pages speculative'].reduce((s, k) => s + (g(k) || 0), 0);
    return { total, available: Math.min(total, free * ps) };
  }
  const used = (Math.max(0, anon - purge) + g('Pages wired down') + comp) * ps;
  return { total, available: Math.max(0, total - used) };
}

// What this machine (or this space) has for one more process. scope: 'space' under a limit,
// 'host' otherwise. null when nothing could be read: the caller then lets the start through and
// says it could not tell, rather than refusing every ghost on a machine it cannot measure.
export function readMemory({ root = process.env.GHOSTFLEET_MEMORY_ROOT || '/', platform = process.platform, space = inSpace } = {}) {
  const fixture = root !== '/';
  const host = (() => {
    const mi = meminfo(readText(root, 'proc/meminfo'));
    if (mi) return mi;
    const mac = fixture ? readText(root, 'vm_stat') != null : platform === 'darwin';
    if (!mac) return null;
    try {
      const text = fixture ? readText(root, 'vm_stat') : execFileSync('vm_stat', { encoding: 'utf8', timeout: 5000 });
      const total = fixture ? num(readText(root, 'hw.memsize')) : os.totalmem();
      return vmStat(text, total);
    } catch { return null; }
  })();
  const cg = fixture || platform === 'linux' ? cgroupLimit(root) : null;
  if (cg) return { scope: 'space', total: cg.limit, available: Math.min(cg.available, host ? host.available : Infinity), limit: cg.limit };
  if (host && space()) return { scope: 'space', total: host.total, available: host.available, limit: host.total };
  return host ? { scope: 'host', total: host.total, available: host.available } : null;
}

export const reserveFor = (mem) => (mem.scope === 'space' ? Math.max(256 * MB, 0.1 * mem.total) : Math.max(GB, 0.1 * mem.total));

// ── what each ghost costs ────────────────────────────────────────────────────────────────────
// Every process as { pid, ppid, rss (bytes) }. Linux reads /proc/<pid>/status (no ps needed in a
// slim image); macOS asks ps, whose rss is in KiB. A fixture root holds either proc/ or a `ps` file.
export function processTable({ root = process.env.GHOSTFLEET_MEMORY_ROOT || '/', platform = process.platform } = {}) {
  const fixture = root !== '/';
  const psText = fixture ? readText(root, 'ps') : null;
  if (psText != null || (!fixture && platform === 'darwin')) {
    let text = psText;
    if (text == null) { try { text = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8', timeout: 5000 }); } catch { return []; } }
    return text.split('\n').map(l => l.trim().split(/\s+/).map(Number)).filter(r => r.length >= 3 && r.every(Number.isFinite))
      .map(([pid, ppid, rss]) => ({ pid, ppid, rss: rss * 1024 }));
  }
  let names = [];
  try { names = fs.readdirSync(path.join(root, 'proc')).filter(n => /^\d+$/.test(n)); } catch { return []; }
  const out = [];
  for (const n of names) {
    const s = kv(readText(root, path.join('proc', n, 'status')));
    const ppid = Number(s.get('PPid:') ?? s.get('PPid'));
    const rss = /^(\d+)\s*kB$/.exec(s.get('VmRSS:') || s.get('VmRSS') || '');
    if (Number.isFinite(ppid)) out.push({ pid: Number(n), ppid, rss: rss ? Number(rss[1]) * 1024 : 0 });
  }
  return out;
}

// The resident size of pid and everything under it.
export function treeRss(table, pid) {
  const kids = new Map();
  for (const r of table) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r); }
  const top = table.find(r => r.pid === pid);
  if (!top) return 0;
  let sum = 0;
  const seen = new Set(), stack = [top];
  while (stack.length) {
    const x = stack.pop();
    if (seen.has(x.pid)) continue;
    seen.add(x.pid); sum += x.rss;
    for (const k of kids.get(x.pid) || []) stack.push(k);
  }
  return sum;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return !s.length ? 0 : s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

// THE RULE. mem from readMemory (or null), trees the sizes of the running ghosts that could be
// measured, running how many have a live session (measured or not), count how many ghosts there
// are, cap the owner's optional CLAUDE_FLEET_GHOSTS_MAX. ok says whether one more may start.
//   RUNNING IS THE SESSIONS, NOT THE TREES. A tree that cannot be measured (ps failed or timed out,
// a pane's pid missing from the table, a /proc the container will not let us read) is a ghost that
// is still running: counted from the trees, two live ghosts read as none, and the refusal told the
// owner that something else was holding the memory. `measured` says how many of them were sized,
// so `used` below it is a lower bound and is said as one.
export function admit({ mem, trees = [], running = trees.length, count = 0, cap = null, disk = null }) {
  const used = trees.reduce((s, x) => s + x, 0);
  const estimate = Math.max(FLOOR, median(trees));
  const n = { running: Math.max(running, trees.length), measured: trees.length };
  if (cap && count >= cap) return { ok: false, why: 'cap', cap, count, ...n, used, estimate, known: !!mem };
  // A space whose disk is almost full (lib/space-room.mjs), asked where a ghost is made and not where one
  // is brought back: the ghost that is already there is who can empty it.
  if (disk && disk.low) return { ok: false, why: 'disk', scope: 'space', ...n, used, estimate, known: true, left: disk.free, total: disk.total };
  if (!mem) return { ok: true, why: null, known: false, ...n, used, estimate };
  const reserve = reserveFor(mem);
  const left = Math.max(0, mem.available - reserve);
  return { ok: left >= estimate, why: left >= estimate ? null : 'memory', known: true, scope: mem.scope, ...n,
           used, estimate, reserve, available: mem.available, total: mem.total, left, fits: Math.floor(left / estimate), ...(cap ? { cap, count } : {}) };
}

// ── the words ────────────────────────────────────────────────────────────────────────────────
// A size as a person reads it: GB to one decimal ("2.1 GB", in Spanish "2,1 GB"), and under a GB
// whole MB to the nearest ten ("120 MB"), because "0.1 GB" left is a figure nobody can act on.
// web/ui/ghosts.jsx gb() is the same rule, and the suite holds the two to the same answers.
export const gb = (bytes, lang = 'en') => {
  const b = Number(bytes) || 0, mb = Math.round(b / MB / 10) * 10;
  if (mb < 1000) return `${mb} MB`;
  return `${new Intl.NumberFormat(lang === 'es' ? 'es' : 'en', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(b / GB)} GB`;
};

// The refusal, both languages: what is full, what the ghosts use, and what to do about it.
export function fullWords(c) {
  if (c.why === 'disk') return roomWords({ free: c.left, total: c.total });
  if (c.why === 'cap') return {
    en: `there are already ${c.count} ghosts, the most the owner allows here (CLAUDE_FLEET_GHOSTS_MAX=${c.cap}): remove one before making another`,
    es: `ya hay ${c.count} ghosts, lo máximo que el dueño permite aquí (CLAUDE_FLEET_GHOSTS_MAX=${c.cap}): quita uno antes de crear otro`,
  };
  const where = c.scope === 'space' ? { en: 'this space', es: 'este espacio' } : { en: 'this machine', es: 'esta máquina' };
  const n = c.running;
  // Full with no ghost running: the advice to stop a ghost would be advice about nothing. Only
  // when no ghost has a session: one that could not be measured is running all the same.
  if (!n) return {
    en: `Memory is full: a new ghost needs about ${gb(c.estimate)}, more than the ${gb(c.left)} ${where.en} has left. `
      + `No ghost is running, so something else is using the memory: close it, or give ${where.en} more memory.`,
    es: `La memoria está llena: un ghost nuevo necesita unos ${gb(c.estimate, 'es')}, más de los ${gb(c.left, 'es')} que le quedan a ${where.es}. `
      + `No hay ningún ghost en marcha, así que otra cosa está usando la memoria: ciérrala, o dale más memoria a ${where.es}.`,
  };
  // What the running ghosts use: about the sum when every one was measured, at least it when some
  // could not be, and no figure at all when none could.
  const measured = c.measured ?? n;
  const use = !measured
    ? { en: n === 1 ? '1 ghost is running' : `${n} ghosts are running`, es: n === 1 ? '1 ghost está en marcha' : `${n} ghosts están en marcha` }
    : measured < n
      ? { en: `${n === 1 ? '1 ghost uses' : `${n} ghosts use`} at least ${gb(c.used)}`, es: `${n === 1 ? '1 ghost usa' : `${n} ghosts usan`} al menos ${gb(c.used, 'es')}` }
      : { en: `${n === 1 ? '1 ghost uses' : `${n} ghosts use`} about ${gb(c.used)}`, es: `${n === 1 ? '1 ghost usa' : `${n} ghosts usan`} unos ${gb(c.used, 'es')}` };
  return {
    en: `Memory is full: ${use.en}, and a new one needs about ${gb(c.estimate)}, `
      + `more than the ${gb(c.left)} ${where.en} has left. Stop or remove a ghost, or give ${where.en} more memory.`,
    es: `La memoria está llena: ${use.es}, y uno nuevo necesita unos ${gb(c.estimate, 'es')}, `
      + `más de los ${gb(c.left, 'es')} que le quedan a ${where.es}. Detén o quita un ghost, o dale más memoria a ${where.es}.`,
  };
}
