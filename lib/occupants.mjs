// WHO IS STANDING IN THIS TREE — the one answer every path that removes a worktree, or hands
// one out as free, asks before it acts.
//
// THE QUESTION USED TO BE ASKED OF ONE FLEET. Every remover read the panes of its OWN tmux
// socket and nothing else, so two fleets working one repo could not see each other: a sweep
// run from one of them found the other's worktrees session-less, and because they were clean
// and fully pushed it removed every one of them in the same second, while the sessions in
// them were mid-turn. Measured: eight of eight removed, and the keep list was exactly the
// trees with a pane on the sweeping fleet's own socket plus the ones with unpushed work. The
// clean-tree gate is the only reason nothing was lost, and that is luck, not a gate.
//
// So "standing in" is asked of the MACHINE, not of a fleet, two ways:
//   (a) a pane on ANY tmux server of this user whose current path is the tree or inside it.
//       Every socket in tmux's own socket directory, not just the cf-* ones: a plain tmux
//       session in that folder is a person working there too. This half is what NAMES who
//       is there ("session 'x' on fleet y"), which is why it is asked first.
//   (b) any process whose cwd is the tree or inside it — darwin through lsof (by absolute
//       path: a PATH lookup is a stranger's lsof), Linux through /proc. This is the half
//       that catches what is not in tmux at all: a plain terminal, a subagent, a test run,
//       a dev server a worker left behind.
// (b) FAILS CLOSED. When the process list cannot be read — no lsof, a permission error, a
// /proc that is not there, a list that does not even contain this process — every tree that
// (a) did not already claim comes back as `unknown`, with why. "Nobody" is an answer this
// module gives only after looking; it never gives it because it could not look.
//
// What (b) can see is this user's processes. Another user's cwd is not readable without
// root on either platform, and a checkout under this user's home is not where one stands.
//
// `free` mode is for the listings that hand a tree out rather than delete it (fleet-worktrees
// --free, a spawn's --reuse, the grid's FREE cards). It differs in one way: a TAB — fleet-tab's
// `_term-*` / `_edit-*` sessions, and every process under one — is not an occupant there, because
// a shell left open on a checkout is not work and must not hold the folder hostage (that rule
// predates this file; fleet-worktrees made it first). For a REMOVAL a tab still counts: its
// shell's cwd would be pulled out from under it just the same.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const TAB = /^_(term|edit)-/;

// tmux's own rule for where sockets live: $TMUX_TMPDIR if set and non-empty, else /tmp, then
// tmux-<uid>. The suite's per-run TMUX_TMPDIR therefore scopes this to that run's servers.
export function socketDir(env = process.env) {
  const base = env.TMUX_TMPDIR && env.TMUX_TMPDIR !== '' ? env.TMUX_TMPDIR : '/tmp';
  return path.join(base, `tmux-${process.getuid()}`);
}

// [{sock, session, path, pid}] for every pane on every live server in the socket dir. A
// socket whose server is gone (a crashed server leaves its file behind) answers nothing,
// which is the truth: no server, no panes. Half (b) still sees anything that was in one.
export function listPanes(env = process.env) {
  const dir = socketDir(env);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const sock of names.sort()) {
    try { if (!fs.lstatSync(path.join(dir, sock)).isSocket()) continue; } catch { continue; }
    // -u on every read (CLAUDE.md): without a UTF-8 locale tmux turns the tab into `_` and
    // every row lands in the first field.
    const r = spawnSync('tmux', ['-u', '-L', sock, 'list-panes', '-a', '-F',
      '#{pane_current_path}\t#{session_name}\t#{pane_pid}'],
      { encoding: 'utf8', env, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.status !== 0 || !r.stdout) continue;
    for (const line of r.stdout.split('\n')) {
      const [p, session, pid] = line.split('\t');
      if (p && session) out.push({ sock, session, path: p, pid: Number(pid) || 0 });
    }
  }
  return out;
}

// { procs: [{pid, cwd, name}] } or { error: '<why>' }. Never an empty success it did not see.
export function listProcCwds(env = process.env) {
  const me = process.pid;
  if (process.platform === 'linux') {
    const root = env.FLEET_OCCUPANTS_PROC || '/proc';
    let ents;
    try { ents = fs.readdirSync(root); } catch (e) { return { error: `cannot read ${root} (${e.code || e.message})` }; }
    const procs = [];
    for (const d of ents) {
      if (!/^\d+$/.test(d)) continue;
      let cwd;
      try { cwd = fs.readlinkSync(path.join(root, d, 'cwd')); } catch { continue; }   // another user's, or gone
      procs.push({ pid: Number(d), cwd, name: '' });
    }
    if (!procs.some(p => p.pid === me)) return { error: `${root} did not show this process's own cwd` };
    for (const p of procs) p.nameOf = () => { try { return fs.readFileSync(path.join(root, String(p.pid), 'comm'), 'utf8').trim(); } catch { return '?'; } };
    return { procs };
  }
  if (process.platform === 'darwin') {
    const lsof = env.FLEET_OCCUPANTS_LSOF || '/usr/sbin/lsof';
    const r = spawnSync(lsof, ['-nPw', '-d', 'cwd', '-Fpcn'],
      { encoding: 'utf8', env, timeout: 15000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.error) return { error: `${lsof} could not run (${r.error.code || r.error.message})` };
    const procs = [];
    let cur = null;
    for (const line of (r.stdout || '').split('\n')) {
      const k = line[0], v = line.slice(1);
      if (k === 'p') { cur = { pid: Number(v), cwd: '', name: '' }; procs.push(cur); }
      else if (k === 'c' && cur) cur.name = v;
      else if (k === 'n' && cur) cur.cwd = v;
    }
    // lsof's exit status is not the test: it is 1 for reasons that do not matter here. That
    // it saw THIS process is — if it can see us, it can see this user's processes.
    if (!procs.some(p => p.pid === me && p.cwd)) {
      const why = `${(r.stderr || '').trim().split('\n')[0] || 'no output'}`.slice(0, 120);
      return { error: `${lsof} did not list this process (exit ${r.status}: ${why})` };
    }
    return { procs: procs.filter(p => p.cwd) };
  }
  return { error: `no way to list process cwds on ${process.platform}` };
}

function descendantsOf(roots, env) {
  // pid -> ppid, for free mode's "everything under a tab". A ps that fails leaves the set
  // empty, so tab processes count as occupants: not free, the safe answer.
  const kids = new Map();
  const r = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', env, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  for (const line of (r.stdout || '').split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const seen = new Set(roots);
  const stack = [...roots];
  while (stack.length) for (const k of kids.get(stack.pop()) || []) if (!seen.has(k)) { seen.add(k); stack.push(k); }
  return seen;
}

export function forms(p) {
  const a = String(p).replace(/\/+$/, '') || '/';
  const out = new Set([a]);
  try { out.add(fs.realpathSync(a)); } catch {}
  return [...out];
}
export const inside = (c, ts) => ts.some(t => c === t || c.startsWith(t === '/' ? '/' : t + '/'));

// occupants(paths, {free}) -> [{path, kind: 'pane'|'proc'|'unknown', who, reason}], one entry
// per path SOMEONE is standing in (or that could not be checked); a path nobody is in is
// absent. `path` is the caller's own spelling, so it can be looked up as given.
//   `ignore` (path -> Set of pids) and `list` are lib/reaper.mjs's: the processes of a leased job
// it has confirmed and is about to stop are not a reason to keep the tree, and the process list
// it judged them from is the one to answer from.
//   `own` (path -> [{ sock, session }]) answers a different question, "who ELSE is here": the
// sessions lib/retire.mjs is asking about are somebody it already knows of. Nothing that removes a
// tree passes it, so before a removal a pane is always an occupant.
export function occupants(paths, { free = false, env = process.env, ignore = null, list = null, own = null } = {}) {
  const want = paths.filter(Boolean).map(p => ({ path: p, ts: forms(p) }));
  if (!want.length) return [];
  const panes = listPanes(env);
  const pr = list || listProcCwds(env);
  const tabRoots = free ? panes.filter(p => TAB.test(p.session)).map(p => p.pid).filter(Boolean) : [];
  const tabPids = tabRoots.length ? descendantsOf(tabRoots, env) : new Set();
  const res = [];
  for (const w of want) {
    const pane = panes.find(p => (!free || !TAB.test(p.session)) && inside(p.path, w.ts) && !own?.get(w.path)?.some(o => o.sock === p.sock && o.session === p.session));
    if (pane) {
      res.push({ path: w.path, kind: 'pane', who: `${pane.sock}:${pane.session}`,
        reason: `live: session '${pane.session}' on fleet ${pane.sock}` });
      continue;
    }
    if (pr.error) {
      res.push({ path: w.path, kind: 'unknown', who: '?',
        reason: `could not check for processes standing here: ${pr.error}` });
      continue;
    }
    const proc = pr.procs.find(p => p.pid !== process.pid && !tabPids.has(p.pid) && !ignore?.get(w.path)?.has(p.pid) && inside(p.cwd, w.ts));
    if (proc) {
      const name = proc.name || (proc.nameOf ? proc.nameOf() : '') || '?';
      res.push({ path: w.path, kind: 'proc', who: `pid ${proc.pid}`, pid: proc.pid,
        reason: `a process (pid ${proc.pid}, ${name}) has its cwd here` });
    }
  }
  return res;
}

// A session that was just killed takes a moment to leave: its processes get SIGHUP and exit
// on their own schedule, and a reclaim asks this question right after the kill. So `settle`
// re-asks for up to that many seconds while the ONLY thing in the way is a process. A pane is
// a live session and does not settle; `unknown` cannot.
export function occupantsSettled(paths, { free = false, settle = 0, env = process.env } = {}) {
  let res = occupants(paths, { free, env });
  const until = Date.now() + settle * 1000;
  while (settle > 0 && res.some(r => r.kind === 'proc') && Date.now() < until) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    res = occupants(paths, { free, env });
  }
  return res;
}
