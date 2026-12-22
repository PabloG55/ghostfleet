// lib/lease.mjs — leases for heavy jobs, and a watchdog for the ones that hang. bin/fleet-lease
// is the command; this is all of it but the lock, which is lib/lease-lock.pl.
//
//   fleet-lease <kind> [options] -- <command> [args…]
//   fleet-lease list
//
// WHAT IT IS FOR. A machine shared by a fleet runs out before anyone decides it should: the
// whole fleet was OOM-killed three times, the load reached 83 with the disk at 98%, and an
// 18-hour gate hung without anything noticing. Leads took to typing "only start if load < 15
// and 25 GB free" into every brief, and workers enforced it with hand-written `ps | awk` wait
// loops — two of which matched their own command line and waited on themselves for good. A
// job that wraps itself in this instead waits its turn in ONE queue the whole machine shares,
// says in its own output what it is waiting for, and gives its place back however it exits.
//
// KINDS. A kind is a pool of numbered slots; holding slot N is holding the lease.
//   suite   a test suite or a gate run           2 at once, admitted against load and memory
//   gate    the same pool as suite
//   dev     a dev server                         6 at once, admitted against load and memory
//   port    a TCP port, base + N, free on bind   40 at once, never waits on load
//   db      a database slot N                    20 at once, never waits on load
// Any other name is a pool of 1 that waits on load and memory. The command gets
// FLEET_LEASE_KIND and FLEET_LEASE_SLOT, and a port lease FLEET_LEASE_PORT as well.
//
// ADMISSION. One queue per kind, first come first served: a job is admitted only from the
// front of its queue, when a slot is free and — for a gated kind — the machine is under its
// limits: 1-minute load below `load-max` and at least `free-gb` of memory available. After a
// gated admission the next one waits until the load average has had a minute to see it
// (`settle`), unless the load is under half the limit: the load average lags, and without
// this every waiter is admitted in the same second the moment the load dips once.
//
// LIMITS ARE THE MACHINE'S, not the brief's: ~/.config/ghostfleet/leases.conf, one
// `key value` per line, read on every check so an edit applies to jobs already waiting.
//   load-max 15        default: the number of CPUs
//   free-gb 25         default: a tenth of the machine's memory, at least 2
//   settle 60          seconds
//   suite.max 2        any kind: how many hold it at once
//   port.base 4700
//   hang-after 10m     the watchdog's default
// A flag on the command line (--max, --load-max, --free-gb) wins for that one job.
//
// THE LOCK is flock(2), held by a sidecar tethered to this process by a pipe — see
// lib/lease-lock.pl for why that is the one shape that survives a kill -9. A waiter holds a
// lock on its own ticket in <kind>/queue, so a dead waiter's place is visibly free and the
// next one through deletes it; a holder holds <kind>/slot.N. Nothing reads the process table
// to decide who is alive.
//
// THE WATCHDOG. A leased job that prints nothing and uses under a CPU-second for
// `--hang-after` (default 10m) is reported to its session's lead — a row in the lead's inbox
// naming the command and how long it has been idle — and to its own stderr. It is killed only
// when it was started with --kill-on-hang (exit 124, as timeout(1) does). Output and CPU are
// both measured because each alone is wrong: a compiler can be silent for minutes while
// working, and a test runner waiting on a hung child prints nothing and burns nothing — the
// 13-hour bare `wait` was exactly that. CPU is summed over the job's process group and
// everything descended from it, so a parent waiting on a busy child reads as busy.
//
// THE JOB RUNS IN ITS OWN PROCESS GROUP, so the watchdog and the guard can reach all of it
// with one signal. Interrupts and terminations sent to this process are forwarded to that
// group. Its stdin is /dev/null when ours is a terminal: a background process group that
// reads a terminal is stopped by the kernel, and a leased job is a batch job.
//
// Node builtins only, like the rest of lib/.
import { isMain } from './is-main.mjs';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCK_PL = path.join(HERE, 'lease-lock.pl');

export const KINDS = {
  suite: { max: 2, gated: true },
  dev: { max: 6, gated: true },
  port: { max: 40, gated: false, base: 4700 },
  db: { max: 20, gated: false },
};
const ALIASES = { gate: 'suite' };
export const EXIT_HUNG = 124;      // as timeout(1): the job was killed for hanging
export const EXIT_BUSY = 75;       // EX_TEMPFAIL: --no-wait and no lease to be had now

// ── configuration ─────────────────────────────────────────────────────────────
export function leasesDir(env = process.env) {
  return env.CLAUDE_FLEET_LEASES || path.join(env.HOME || os.homedir(), '.config', 'ghostfleet', 'leases');
}
export function confPath(env = process.env) {
  return env.CLAUDE_FLEET_LEASES_CONF || path.join(env.HOME || os.homedir(), '.config', 'ghostfleet', 'leases.conf');
}
export function readConf(file) {
  const out = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z0-9._-]+)\s*[= ]\s*(.+)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

// "90", "90s", "10m", "2h" -> seconds. Fractions are allowed (the suite runs on seconds).
export function parseDuration(v) {
  const m = String(v ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*(s|m|h)?$/);
  if (!m) return NaN;
  return Number(m[1]) * ({ s: 1, m: 60, h: 3600 }[m[2] || 's']);
}
export function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m${sec % 60 ? String(sec % 60).padStart(2, '0') + 's' : ''}`;
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return `${h}h${m ? String(m).padStart(2, '0') + 'm' : ''}`;
}
export function ordinal(n) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return `${n}${s}`;
}

export function kindOf(name) {
  const k = ALIASES[name] || name;
  return /^[a-z][a-z0-9-]{0,31}$/.test(k) ? k : null;
}

// The limits one job is admitted against: its flags, else the machine's file, else defaults.
export function limitsFor(kind, conf, flags = {}, machine = {}) {
  const base = KINDS[kind] || { max: 1, gated: true };
  const num = (v) => (v === undefined || v === '' ? undefined : Number(v));
  const pick = (...vs) => vs.find((v) => v !== undefined && Number.isFinite(v));
  const ncpu = machine.ncpu || os.availableParallelism?.() || os.cpus().length || 4;
  const totalGb = machine.totalGb || os.totalmem() / 2 ** 30;
  return {
    max: Math.max(1, Math.floor(pick(num(flags.max), num(conf[`${kind}.max`]), base.max))),
    gated: flags.gated ?? (conf[`${kind}.gated`] !== undefined ? conf[`${kind}.gated`] !== 'no' && conf[`${kind}.gated`] !== '0' : base.gated),
    loadMax: pick(num(flags.loadMax), num(conf['load-max']), ncpu),
    freeGb: pick(num(flags.freeGb), num(conf['free-gb']), Math.max(2, Math.round(totalGb / 10))),
    settle: pick(num(conf.settle), 60),
    base: pick(num(conf[`${kind}.base`]), base.base),
  };
}

// ── the machine ───────────────────────────────────────────────────────────────
// Memory "available" is what a new job can have without pushing something out: on Linux the
// kernel's own MemAvailable; on macOS total minus what Activity Monitor calls used (app +
// wired + compressed), because vm_stat's "free" alone counts the reclaimable file cache as
// taken and reads a healthy Mac as nearly full.
export function parseVmStat(text, memsize) {
  const page = Number((text.match(/page size of (\d+) bytes/) || [])[1]) || 4096;
  const get = (label) => {
    const m = text.match(new RegExp(`^${label}:\\s+(\\d+)`, 'm'));
    return m ? Number(m[1]) : undefined;
  };
  const anon = get('Anonymous pages'), purge = get('Pages purgeable') || 0;
  const wired = get('Pages wired down'), comp = get('Pages occupied by compressor');
  if (anon !== undefined && wired !== undefined && comp !== undefined && memsize) {
    return Math.max(0, memsize - (anon - purge + wired + comp) * page);
  }
  const free = (get('Pages free') || 0) + (get('Pages inactive') || 0) + (get('Pages speculative') || 0);
  return free * page;
}
export function machineReading(env = process.env) {
  const ncpu = os.availableParallelism?.() || os.cpus().length || 4;
  const totalGb = os.totalmem() / 2 ** 30;
  // A file standing in for the machine, read fresh each time, so a test can move the load
  // under a job that is already waiting. `load=20 free_gb=50`.
  if (env.CLAUDE_FLEET_LEASE_READING) {
    let t = '';
    try { t = fs.readFileSync(env.CLAUDE_FLEET_LEASE_READING, 'utf8'); } catch {}
    const load = Number((t.match(/load=([\d.]+)/) || [])[1]);
    const free = Number((t.match(/free_gb=([\d.]+)/) || [])[1]);
    return { load: Number.isFinite(load) ? load : 0, freeGb: Number.isFinite(free) ? free : totalGb, ncpu, totalGb };
  }
  const load = os.loadavg()[0];
  let freeGb = os.freemem() / 2 ** 30;
  if (process.platform === 'darwin') {
    try {
      const vm = execFileSync('vm_stat', { encoding: 'utf8', timeout: 5000 });
      freeGb = parseVmStat(vm, os.totalmem()) / 2 ** 30;
    } catch {}
  }
  return { load, freeGb, ncpu, totalGb };
}

// Why a job at the front of the queue may not start yet, or null when it may.
export function gateReason(r, lim, sinceAdmit) {
  if (!lim.gated) return null;
  if (r.load >= lim.loadMax) return `load ${r.load.toFixed(1)} ≥ ${lim.loadMax} (the machine's limit)`;
  if (r.freeGb < lim.freeGb) return `${r.freeGb.toFixed(1)} GB free < ${lim.freeGb} GB floor`;
  if (sinceAdmit < lim.settle && r.load >= lim.loadMax / 2) {
    return `letting the last start show in the load average (it lags a minute): ${fmtDuration(lim.settle - sinceAdmit)}`;
  }
  return null;
}

// ── the process table, for the watchdog ──────────────────────────────────────
// `time` is [DD-]HH:MM:SS on Linux (whole seconds) and [H:]MM:SS.cc on macOS.
export function parseCpuTime(s) {
  s = String(s || '').trim();
  if (!s) return 0;
  let days = 0;
  const d = s.indexOf('-');
  if (d > 0) { days = Number(s.slice(0, d)); s = s.slice(d + 1); }
  const secs = s.split(':').reduce((acc, p) => acc * 60 + Number(p), 0);
  return (Number.isFinite(secs) ? secs : 0) + days * 86400;
}
export function parsePsTable(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 4) continue;
    const [pid, ppid, pgid] = f.slice(0, 3).map(Number);
    if (!Number.isInteger(pid)) continue;
    rows.push({ pid, ppid, pgid, cpu: parseCpuTime(f[3]) });
  }
  return rows;
}
// The job: its process group, and everything descended from any member of it — a server a
// test started with setsid has left the group, and is still the job's work.
export function jobProcesses(rows, pgid) {
  const kids = new Map();
  for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r); }
  const out = new Map();
  const stack = rows.filter((r) => r.pgid === pgid);
  while (stack.length) {
    const r = stack.pop();
    if (out.has(r.pid)) continue;
    out.set(r.pid, r.cpu);
    for (const k of kids.get(r.pid) || []) stack.push(k);
  }
  return out;
}
// WHEN A PROCESS STARTED, as a number that only ever compares equal for the same process: a pid
// is handed to the next process once its own is gone, and pid + start is what tells them apart
// (lib/reaper.mjs reads it before it signals anything). Linux: the kernel's own ticks since boot,
// not ps's date, which is worked out from the clock on each call and can move by a second. macOS:
// ps, in UTC, so two callers with different TZs read one number. 0: could not be read.
export function startsOf(pids, platform = process.platform) {
  const want = [...new Set(pids)].filter((p) => Number.isInteger(p) && p > 0), out = new Map();
  if (!want.length) return out;
  if (platform === 'linux') {
    for (const pid of want) {
      try {
        const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        const t = Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[19]);     // field 22; the name may hold spaces
        if (t) out.set(pid, t);
      } catch {}
    }
    return out;
  }
  // spawnSync, not exec: ps exits 1 when one of several pids is gone, and still prints the rest.
  const r = spawnSync('ps', ['-o', 'pid=,lstart=', '-p', want.join(',')],
    { encoding: 'utf8', timeout: 5000, env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'] });
  for (const line of String(r.stdout || '').split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\S.*\S)\s*$/);
    const t = m ? Date.parse(`${m[2]} UTC`) / 1000 : 0;
    if (t) out.set(Number(m[1]), t);
  }
  return out;
}
export const startOf = (pid) => startsOf([pid]).get(pid) || 0;
function readPs() {
  try {
    return parsePsTable(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,time='], {
      encoding: 'utf8', timeout: 10000, maxBuffer: 64 * 1024 * 1024,
    }));
  } catch { return null; }
}

// Activity since the last moment the job was seen active: any output, a process that was not
// there then, or a CPU-second between them. Under a CPU-second over the whole window is idle —
// a process parked in wait(2) costs nothing, and the clock ticks of an idle event loop add up
// to far less than that in ten minutes.
export class Watch {
  constructor({ cpuEpsilon = 1 } = {}) { this.base = null; this.bytes = 0; this.eps = cpuEpsilon; }
  output(n) { this.bytes += n; }
  // procs: Map pid -> cpu seconds. Returns true when the job did something since the last mark.
  sample(procs) {
    if (!procs) return true;                 // could not read the table: never call it hung
    if (this.base === null || this.bytes > 0) { this.mark(procs); return true; }
    let spent = 0;
    for (const [pid, cpu] of procs) {
      if (!this.base.has(pid)) { this.mark(procs); return true; }
      spent += Math.max(0, cpu - this.base.get(pid));
    }
    if (spent >= this.eps) { this.mark(procs); return true; }
    return false;
  }
  mark(procs) { this.base = new Map(procs); this.bytes = 0; }
}

// ── who to tell ───────────────────────────────────────────────────────────────
// The same routing a worker's done takes (hooks/fleet-event.sh): a child of a live sub-lead
// reports into <sock>.<parent>.inbox, everything else into the fleet's <sock>.inbox, which is
// master's. A parent that is gone hands its children back to master rather than filing into an
// inbox nobody drains.
export function fleetDir(env = process.env) {
  return env.CLAUDE_FLEET_DIR || path.join(env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), '.claude'), 'fleet');
}
export function whoAmI(env = process.env) {
  let sock = env.CLAUDE_FLEET_SOCK || '';
  const t = env.TMUX || '';
  const base = t.split(',')[0].split('/').pop() || '';
  if (base.startsWith('cf-')) sock = base;
  let slot = env.CLAUDE_FLEET_SLOT || '';
  if (!slot && sock && env.TMUX_PANE && t.includes(`/${sock},`)) {
    try {
      slot = execFileSync('tmux', ['-u', '-L', sock, 'display-message', '-p', '-t', env.TMUX_PANE, '#{session_name}'],
        { encoding: 'utf8', timeout: 5000 }).trim();
    } catch {}
  }
  const ok = (s) => /^[A-Za-z0-9._~-]+$/.test(s);
  return { sock: ok(sock) ? sock : '', slot: ok(slot) && !slot.startsWith('_') ? slot : '' };
}
export function leadInbox(env = process.env, me = whoAmI(env)) {
  if (!me.sock) return null;
  const dir = fleetDir(env);
  let inbox = path.join(dir, `${me.sock}.inbox`);
  if (me.slot && me.slot !== 'master') {
    let parent = '';
    try { parent = fs.readFileSync(path.join(dir, `${me.sock}.${me.slot}.parent`), 'utf8').split('\n')[0].trim(); } catch {}
    if (parent && parent !== 'master' && /^[A-Za-z0-9._~-]+$/.test(parent)) {
      let live = false;
      try { execFileSync('tmux', ['-u', '-L', me.sock, 'has-session', '-t', `=${parent}`], { stdio: 'ignore', timeout: 5000 }); live = true; } catch {}
      if (live) inbox = path.join(dir, `${me.sock}.${parent}.inbox`);
    }
  }
  return { inbox, slot: me.slot || 'master', sock: me.sock };
}
const oneLine = (s) => String(s).replace(/[\t\r\n\x1f]+/g, ' ');
export function cmdline(argv) {
  return argv.map((a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');
}

// ── the lock sidecar ──────────────────────────────────────────────────────────
export class Locker {
  constructor() {
    this.proc = spawn('perl', [LOCK_PL], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.waiters = [];
    this.dead = false;
    this.proc.on('error', (e) => this._die(e));
    this.proc.on('exit', () => this._die(new Error('lock sidecar exited')));
    readline.createInterface({ input: this.proc.stdout }).on('line', (l) => { const w = this.waiters.shift(); if (w) w.res(l); });
    this.proc.stdin.on('error', () => {});
  }
  _die(e) {
    this.dead = true;
    for (const w of this.waiters.splice(0)) w.rej(e);
    if (this.onDeath) this.onDeath(e);
  }
  ask(line) {
    if (this.dead) return Promise.reject(new Error('lock sidecar is gone'));
    return new Promise((res, rej) => { this.waiters.push({ res, rej }); this.proc.stdin.write(line + '\n'); });
  }
  take(p) { return this.ask(`take ${p}`); }
  probe(p) { return this.ask(`probe ${p}`); }
  drop(p) { return this.ask(`drop ${p}`); }
  guard(pgid) { return this.ask(`guard ${pgid}`); }
  async close() {
    if (this.dead) return;
    try { await this.ask('done'); } catch {}
    this.onDeath = null;
    this.proc.stdin.end();
  }
}

// ── the queue ─────────────────────────────────────────────────────────────────
export const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function writeJsonAtomic(f, obj) {
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj) + '\n');
  fs.renameSync(tmp, f);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Live tickets in order, oldest first. A ticket nobody holds is a waiter that died: delete it
// here, so the next one in line is not left behind a ghost.
async function liveQueue(locker, qdir) {
  let names = [];
  try { names = fs.readdirSync(qdir).filter((n) => /^\d{13,}-\d+$/.test(n)).sort(); } catch {}
  const out = [];
  for (const n of names) {
    const f = path.join(qdir, n);
    const st = await locker.probe(f);
    if (st === 'held') out.push({ name: n, file: f, info: readJson(f) || {} });
    else if (st === 'free') { try { fs.unlinkSync(f); } catch {} }
  }
  return out;
}
async function heldSlots(locker, kdir, max) {
  const out = [];
  for (let n = 1; n <= max; n++) {
    const f = path.join(kdir, `slot.${n}`);
    if (!fs.existsSync(f)) continue;
    if ((await locker.probe(f)) === 'held') out.push({ n, info: readJson(`${f}.json`) || {} });
  }
  return out;
}
export function portFree(port) {
  return new Promise((res) => {
    const s = net.createServer();
    s.once('error', () => res(false));
    s.listen({ port, host: '127.0.0.1', exclusive: true }, () => s.close(() => res(true)));
  });
}
function where(info) {
  const w = info.worktree || info.cwd || '';
  return w ? path.basename(w) : '?';
}
// `now` omitted: the same words without the age, which is what says whether the reason changed.
function describe(info, now) {
  const age = !now ? '' : `, ${info.since ? fmtDuration((now - info.since) / 1000) : '?'}`;
  return `\`${info.cmd || '?'}\` (${info.session ? info.session + ' in ' : ''}${where(info)}${age})`;
}

// Wait for a lease and return it: { n, file, waitedMs }. Or null under --no-wait.
export async function acquire({ locker, dir, kind, limits, info, say, env = process.env, noWait = false }) {
  const kdir = path.join(dir, kind), qdir = path.join(kdir, 'queue');
  fs.mkdirSync(qdir, { recursive: true });
  // THE TICKET: locked under a private name, then renamed into the queue — a rename is
  // atomic, so nobody ever sees a ticket that is not yet held and takes it for a dead one.
  const tmp = path.join(qdir, `.t-${process.pid}-${Date.now()}`);
  if ((await locker.take(tmp)) !== 'ok') throw new Error(`cannot lock ${tmp}`);
  // Written INTO the locked file, never renamed over it: a rename replaces the inode, and
  // the lock belongs to the old one.
  fs.writeFileSync(tmp, JSON.stringify(info) + '\n');
  const ticket = path.join(qdir, `${String(Date.now()).padStart(13, '0')}-${process.pid}`);
  fs.renameSync(tmp, ticket);
  const started = Date.now();
  const poll = Number(env.CLAUDE_FLEET_LEASE_POLL || 2) * 1000;
  const every = Number(env.CLAUDE_FLEET_LEASE_SAY_EVERY || 60) * 1000;
  let lastSaid = '', lastAt = 0;
  try {
    for (;;) {
      const lim = limits();
      const now = Date.now();
      const q = await liveQueue(locker, qdir);
      const pos = q.findIndex((t) => t.file === ticket);
      let why = null, key = null;
      if (pos > 0) {
        const ahead = (t) => `${ordinal(pos + 1)} in line, behind ${t}${pos > 1 ? ` and ${pos - 1} more` : ''}`;
        why = ahead(describe(q[0].info, now)); key = ahead(describe(q[0].info));
      } else {
        let since = Infinity;
        try { since = (now - fs.statSync(path.join(dir, 'last-admit')).mtimeMs) / 1000; } catch {}
        const gate = gateReason(machineReading(env), lim, since);
        // keyed on the KIND of reason: a load moving from 17.2 to 17.3 is not news
        if (gate) { why = `first in line; ${gate}`; key = why.replace(/\d[\d.]*\w*/g, '#'); }
        else {
          for (let n = 1; n <= lim.max; n++) {
            const slot = path.join(kdir, `slot.${n}`);
            if (lim.base !== undefined && !(await portFree(lim.base + n))) continue;
            if ((await locker.take(slot)) === 'ok') {
              writeJsonAtomic(`${slot}.json`, { ...info, n, since: Date.now(), pid: process.pid });
              if (lim.gated) { try { fs.writeFileSync(path.join(dir, 'last-admit'), `${Date.now()}\n`); } catch {} }
              return { n, file: slot, waitedMs: Date.now() - started, said: lastAt > 0, limits: lim };
            }
          }
          const held = await heldSlots(locker, kdir, lim.max);
          const all = (d) => `first in line; all ${lim.max} held: ${held.map(d).join(', ') || 'by jobs starting now'}`;
          why = all((h) => describe(h.info, now)); key = all((h) => describe(h.info) + h.n);
        }
      }
      if (noWait) { say(`no ${kind} lease free now — ${why}`); return null; }
      if (key !== lastSaid || now - lastAt >= every) {
        say(`waiting for a ${kind} lease — ${why}${now - started >= 1000 ? ` · waited ${fmtDuration((now - started) / 1000)}` : ''}`);
        lastSaid = key; lastAt = now;
      }
      await sleep(poll);
    }
  } finally {
    try { fs.unlinkSync(ticket); } catch {}
    try { await locker.drop(ticket); } catch {}
  }
}

// ── run ───────────────────────────────────────────────────────────────────────
const USAGE = `usage: fleet-lease <suite|gate|dev|port|db|NAME> [options] -- <command> [args…]
       fleet-lease list
options:
  --max N            how many may hold this kind at once (default: the machine's leases.conf)
  --load-max L       admit only while the 1-minute load is below L
  --free-gb G        admit only while G GB of memory is available
  --no-gate          do not wait on load or memory, only on a free slot
  --no-wait          exit ${EXIT_BUSY} at once instead of queueing
  --hang-after DUR   report the job when it prints nothing and uses no CPU this long (10m)
  --kill-on-hang     and kill it then (exit ${EXIT_HUNG})
  --no-watch         no watchdog`;

function parseArgs(argv) {
  const o = { flags: {}, watch: true, kill: false, noWait: false, hangAfter: undefined };
  const kindArg = argv.shift();
  o.kind = kindOf(kindArg || '');
  while (argv.length) {
    const a = argv.shift();
    if (a === '--') { o.cmd = argv.splice(0); break; }
    const val = () => { if (!argv.length) throw new Error(`${a} needs a value`); return argv.shift(); };
    switch (a) {
      case '--max': o.flags.max = val(); break;
      case '--load-max': o.flags.loadMax = val(); break;
      case '--free-gb': o.flags.freeGb = val(); break;
      case '--no-gate': o.flags.gated = false; break;
      case '--no-wait': o.noWait = true; break;
      case '--hang-after': o.hangAfter = parseDuration(val()); if (!(o.hangAfter > 0)) throw new Error('--hang-after needs a duration like 10m'); break;
      case '--kill-on-hang': o.kill = true; break;
      case '--no-watch': o.watch = false; break;
      default: throw new Error(`unknown option ${a}`);
    }
  }
  if (!o.kind) throw new Error(`'${kindArg || ''}' is not a lease kind`);
  if (!o.cmd || !o.cmd.length) throw new Error('nothing to run: put the command after --');
  return o;
}

function gitTop(cwd) {
  try { return execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
}

export async function run(argv, env = process.env) {
  const say = (m) => process.stderr.write(`fleet-lease: ${m}\n`);
  let o;
  try { o = parseArgs(argv); } catch (e) { say(e.message); process.stderr.write(USAGE + '\n'); return 2; }
  const dir = leasesDir(env);
  const conf = () => readConf(confPath(env));
  const limits = () => limitsFor(o.kind, conf(), o.flags);
  const me = whoAmI(env);
  let cwd = process.cwd();
  try { cwd = fs.realpathSync(cwd); } catch {}
  const cmd = cmdline(o.cmd);
  const info = { kind: o.kind, cmd, cwd, worktree: gitTop(cwd), session: me.slot, sock: me.sock, pid: process.pid, since: Date.now() };

  let locker;
  try { locker = new Locker(); } catch (e) { say(`cannot start the lock (${e.message})`); return 1; }
  let child = null, quitting = false;
  const onSignal = (sig) => {
    if (child && child.exitCode === null) { try { process.kill(-child.pid, sig); } catch {} return; }
    quitting = true;
    process.exit(128 + (os.constants.signals[sig] || 1));     // EOF on the sidecar frees the ticket
  };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']) process.on(s, () => onSignal(s));

  let lease;
  try {
    lease = await acquire({ locker, dir, kind: o.kind, limits, info, say, env, noWait: o.noWait });
  } catch (e) {
    if (quitting) return 1;
    say(/ENOENT|spawn perl/.test(String(e.message)) || locker.dead
      ? 'perl is required for the lease lock (flock(1) does not ship on macOS)' : `cannot take a lease: ${e.message}`);
    return 1;
  }
  if (!lease) { await locker.close(); return EXIT_BUSY; }
  const lim = lease.limits;
  const port = lim.base !== undefined ? lim.base + lease.n : undefined;
  // A job that said it was waiting says when it stopped, or its output ends on "waiting".
  if (lease.said || port !== undefined) {
    say(`${o.kind} lease ${lease.n}/${lim.max}${port !== undefined ? ` — port ${port}` : ''}${lease.said ? ` after waiting ${fmtDuration(lease.waitedMs / 1000)}` : ''}`);
  }

  const childEnv = { ...env, FLEET_LEASE_KIND: o.kind, FLEET_LEASE_SLOT: String(lease.n) };
  if (port !== undefined) childEnv.FLEET_LEASE_PORT = String(port);
  try {
    child = spawn(o.cmd[0], o.cmd.slice(1), {
      env: childEnv, detached: true,
      stdio: [process.stdin.isTTY ? 'ignore' : 'inherit', 'pipe', 'pipe'],
    });
  } catch (e) { say(`cannot run ${o.cmd[0]}: ${e.message}`); await locker.close(); return 127; }
  let spawnErr = null;
  child.on('error', (e) => { spawnErr = e; });
  if (child.pid) {
    await locker.guard(child.pid).catch(() => {});
    // `start` is for whoever stops this job later, when the worktree is retired: with it, the
    // pgid here can be told from a stranger that was handed the same number.
    try { writeJsonAtomic(`${lease.file}.json`, { ...info, n: lease.n, since: Date.now(), pid: process.pid, pgid: child.pid, start: startOf(child.pid) || undefined, port }); } catch {}
  }
  locker.onDeath = () => say('the lease lock went away while the job runs — the machine no longer counts it');

  const watch = new Watch();
  child.stdout.on('data', (b) => { watch.output(b.length); process.stdout.write(b); });
  child.stderr.on('data', (b) => { watch.output(b.length); process.stderr.write(b); });
  process.stdout.on('error', () => {});

  const hangAfter = o.hangAfter ?? parseDuration(conf()['hang-after'] || '10m');
  const tickMs = Number(env.CLAUDE_FLEET_LEASE_WATCH_TICK || Math.min(15, Math.max(0.25, hangAfter / 4))) * 1000;
  let activeAt = Date.now(), reported = false, hung = false, timer = null;
  if (o.watch && child.pid) {
    timer = setInterval(() => {
      const rows = readPs();
      if (watch.sample(rows && jobProcesses(rows, child.pid))) { activeAt = Date.now(); reported = false; return; }
      const idle = (Date.now() - activeAt) / 1000;
      if (idle < hangAfter || reported) return;
      reported = true;
      const killing = o.kill;
      const detail = `\`${cmd}\` has printed nothing and used no CPU for ${fmtDuration(idle)} · ${o.kind} lease ${lease.n} · ${path.basename(info.worktree || cwd)} · pid ${child.pid}` +
        (killing ? ' · killed (--kill-on-hang)' : ' · still running; start it with --kill-on-hang to have it killed');
      say(`HUNG: ${detail}`);
      const to = leadInbox(env, me);
      if (to) {
        try { fs.appendFileSync(to.inbox, `${Math.floor(Date.now() / 1000)}\t${oneLine(to.slot)}\thung\t${oneLine(detail)}\n`); say(`reported to ${path.basename(to.inbox)}`); }
        catch (e) { say(`could not write the lead's inbox: ${e.message}`); }
      } else say('not in a fleet session, so there is no lead to tell');
      if (killing) {
        hung = true;
        try { process.kill(-child.pid, 'SIGTERM'); } catch {}
        setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, Number(env.CLAUDE_FLEET_LEASE_KILL_GRACE || 10) * 1000).unref();
      }
    }, tickMs);
  }

  const code = await new Promise((res) => {
    if (!child.pid) return res(127);
    child.on('exit', (c, sig) => res(c ?? 128 + (os.constants.signals[sig] || 1)));
  });
  if (timer) clearInterval(timer);
  // Let what the job wrote before it exited come through, but do not wait on a grandchild
  // that kept the pipe: a leaked server would hold this open for as long as it lives.
  await Promise.race([
    Promise.all([new Promise((r) => child.stdout.once('close', r)), new Promise((r) => child.stderr.once('close', r))]),
    sleep(500),
  ]);
  child.stdout.destroy(); child.stderr.destroy();
  if (spawnErr) say(`cannot run ${o.cmd[0]}: ${spawnErr.code === 'ENOENT' ? 'not found' : spawnErr.message}`);
  await locker.close();
  return hung ? EXIT_HUNG : code;
}

// ── list ──────────────────────────────────────────────────────────────────────
export async function list(env = process.env) {
  const dir = leasesDir(env);
  const conf = readConf(confPath(env));
  const r = machineReading(env);
  const g = limitsFor('suite', conf);
  const lines = [`machine  load ${r.load.toFixed(1)} (limit ${g.loadMax}) · ${r.freeGb.toFixed(1)} GB free (floor ${g.freeGb} GB) · ${r.ncpu} cpus`];
  let kinds = [];
  try { kinds = fs.readdirSync(dir).filter((k) => kindOf(k) === k && fs.statSync(path.join(dir, k)).isDirectory()).sort(); } catch {}
  const locker = new Locker();
  const now = Date.now();
  try {
    for (const k of kinds) {
      const lim = limitsFor(k, conf);
      const kdir = path.join(dir, k);
      let top = lim.max;
      try { for (const n of fs.readdirSync(kdir)) { const m = n.match(/^slot\.(\d+)$/); if (m) top = Math.max(top, Number(m[1])); } } catch {}
      const held = await heldSlots(locker, kdir, top);
      const q = await liveQueue(locker, path.join(kdir, 'queue'));
      lines.push(`${k.padEnd(8)} ${held.length}/${lim.max} held${lim.gated ? '' : ' (not gated on load)'}${q.length ? ` · ${q.length} waiting` : ''}`);
      for (const h of held) {
        lines.push(`  #${h.n}${h.info.port ? ` :${h.info.port}` : ''}  ${fmtDuration((now - (h.info.since || now)) / 1000).padStart(6)}  ${where(h.info)}${h.info.session ? ` (${h.info.session})` : ''}  ${h.info.cmd || '?'}${h.info.pgid ? `  pgid ${h.info.pgid}` : ''}`);
      }
      q.forEach((t, i) => lines.push(`  ${ordinal(i + 1)} waiting  ${fmtDuration((now - (t.info.since || now)) / 1000).padStart(6)}  ${where(t.info)}${t.info.session ? ` (${t.info.session})` : ''}  ${t.info.cmd || '?'}`));
    }
  } finally { await locker.close(); }
  if (!kinds.length) lines.push('no leases taken on this machine yet');
  return lines.join('\n');
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv[0] === 'list') {
    list().then((t) => { console.log(t); process.exit(0); }, (e) => { console.error(`fleet-lease: ${e.message}`); process.exit(1); });
  } else if (!argv.length || argv[0] === '-h' || argv[0] === '--help') {
    process.stderr.write(USAGE + '\n'); process.exit(argv.length ? 0 : 2);
  } else {
    run(argv).then((c) => process.exit(c), (e) => { console.error(`fleet-lease: ${e.stack || e.message}`); process.exit(1); });
  }
}
