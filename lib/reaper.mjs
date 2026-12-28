// lib/reaper.mjs — what still runs for a worktree that is being retired, and stopping it.
// bin/fleet-reap.mjs is the command; bin/fleet-clean asks it, and so does fleet-stop --reclaim,
// which removes worktrees through fleet-clean.
//
// WHY. A worktree was removed and what it had started was not: its dev server kept its port, its
// compose stack kept running, and the leases they held were still counted against the machine.
// Then the occupancy check came (lib/occupants.mjs) and kept every such tree instead, because a
// server standing in it is a process with its cwd there. That is right about a stranger and wrong
// about the tree's own leased job, which nobody was ever going to stop by hand.
//
// WHAT IS STOPPED IS WHAT A LEASE RECORDS, and nothing is found by reading command lines.
// fleet-lease writes down, for each lease, the worktree it was taken in and the process group of
// its job. A lease is considered only while the kernel says it is held (lib/lease-lock.pl), only
// when its recorded worktree IS this one (a worktree nested inside it is another worktree), and
// only when the fleet it was taken from is this one.
//
// A NUMBER IS NOT A PROCESS. A pid is handed out again once its process is gone, so the recorded
// group is signalled only after its leader is confirmed to be the recorded one: by its start time
// (whole seconds on macOS, so not alone), and by being the runner's own child for as long as the
// runner lives. A lease taken before start times were recorded has the second and its cwd in the
// worktree to go by, and with the runner gone too, nothing. The members of a confirmed group are the job's by construction: the job was
// started in a session of its own, and only that session's processes can join a group in it. It is
// confirmed again before each signal. Whatever cannot be confirmed is left, said, keeps its lease
// and keeps the worktree.
//
// TERM FIRST, AND TIME TO USE IT. A suite takes its own tmux servers down in its exit trap, and
// those servers have left the group, so nothing here could reach them. KILL follows only for what
// is still in the group after the grace, and only that group is ever signalled.
//
// WHAT IS OUTSIDE THE GROUP is not signalled. Two kinds of it are likely to go once the job does:
// a process that is nobody's child any more (daemonized, or its parent died) and started after
// the job, which may be the job's own to take down; and the orphaned shell the lease was taken
// from, whose session is gone and which waits for it. Those do not stop the job being asked to
// finish. If one is still there afterwards the worktree is kept and the process is named. Anybody
// else standing in the tree, and a job of the tree's still waiting in line for a lease, means
// nothing is stopped at all, because the tree is not going anywhere.
//
// A COMPOSE STACK is the docker daemon's child, so no group reaches it. Its own label names the
// folder it was brought up from. It is the job's when that folder is in this worktree and on the
// same path as the job's cwd, and the container started after the lease did. Containers are
// stopped by id, never by project name: two worktrees whose compose files set one `name:` share
// one project, and `docker compose stop` would take both down. They are stopped before the group
// is signalled, while the lease is still held, so a stop that fails keeps the lease too, and a
// foreground `docker compose up` is not killed with its containers left behind. Stopped, not
// removed: containers, networks and volumes stay, and that is the owner's to delete.
//   A stack with no lease is reported and left, like any port whose holder has none.
//
// Node builtins only, like the rest of lib/.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  Locker, leasesDir, kindOf, readJson, jobProcesses, startsOf, startOf, portFree, fmtDuration,
} from './lease.mjs';
import { occupants, listPanes, listProcCwds, forms, inside } from './occupants.mjs';
import { runner, listeners } from './ports.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const real = (p) => { try { return fs.realpathSync(p); } catch { return p ? path.resolve(p) : ''; } };
const seconds = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== '' ? Number(v) : d);
const COMPOSE_DIR = 'com.docker.compose.project.working_dir';
const COMPOSE_NAME = 'com.docker.compose.project';

// ── reading ───────────────────────────────────────────────────────────────────
// Every live process, or null when ps could not say. A zombie is gone: only its parent's wait()
// is left of it, and it can hold neither a port nor a folder.
export function processTable() {
  const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,stat=,tty='],
    { encoding: 'utf8', timeout: 10000, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
  const rows = [];
  for (const line of String(r.stdout || '').split('\n')) {
    const [pid, ppid, pgid, stat, tty] = line.trim().split(/\s+/);
    if (!stat || stat.startsWith('Z')) continue;
    rows.push({ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), tty: /^\?*$/.test(tty || '') ? '' : tty, cpu: 0 });
  }
  return rows.some((p) => p.pid === process.pid) ? rows : null;
}
// This process and everything under it.
export function under(rows, roots) {
  const kids = new Map();
  for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r.pid); }
  const seen = new Set(roots), todo = [...roots];
  while (todo.length) for (const k of kids.get(todo.pop()) || []) if (!seen.has(k)) { seen.add(k); todo.push(k); }
  return seen;
}
const members = (rows, pgid) => rows.filter((r) => r.pgid === pgid);

// The groups a signal must never go to: this process's own, and every ancestor's.
function callerGroups(rows) {
  const by = new Map(rows.map((r) => [r.pid, r])), out = new Set();
  for (let r = by.get(process.pid), i = 0; r && i < 256; r = by.get(r.ppid), i++) { out.add(r.pgid); out.add(r.pid); }
  return out;
}

// Every lease on the machine that is held right now, { leases: [{kind, n, file, info}] }, and
// the jobs still waiting in line for one, { waiting: [{kind, info}] }. The lock says whether, the
// record says whose. { error } with every record there is when the locks could not be asked.
// Reads only: `fleet-lease list` also clears dead tickets as it goes, and a dry run must not.
async function heldLeases(env) {
  const dir = leasesDir(env), all = [];
  const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  for (const kind of ls(dir).filter((k) => kindOf(k) === k)) {
    const kd = path.join(dir, kind);
    for (const name of ls(kd)) {
      const m = name.match(/^slot\.(\d+)$/);
      if (m) all.push({ kind, n: Number(m[1]), file: path.join(kd, name) });
    }
    for (const name of ls(path.join(kd, 'queue'))) if (/^\d{13,}-\d+$/.test(name)) all.push({ kind, file: path.join(kd, 'queue', name) });
  }
  if (!all.length) return { leases: [], waiting: [] };
  const read = (l) => ({ ...l, info: readJson(l.n ? `${l.file}.json` : l.file) || {} });
  const locker = new Locker();
  try {
    const held = [];
    for (const l of all) if ((await locker.probe(l.file)) === 'held') held.push(read(l));
    return { leases: held.filter((l) => l.n), waiting: held.filter((l) => !l.n) };
  } catch (e) {
    return { error: e.message, leases: all.filter((l) => l.n).map(read), waiting: [] };
  } finally { await locker.close(); }
}
// Still this holder's? Not once the lock is free, or the slot is somebody else's by now.
async function stillHeld(locker, l) {
  return (await locker.probe(l.file)) === 'held' && (readJson(`${l.file}.json`) || {}).pid === l.info.pid;
}

// The checkout a folder is in: the nearest one at or above it that holds a `.git`.
function checkoutOf(p) {
  for (let d = p, i = 0; d && i < 128; i++) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const up = path.dirname(d);
    if (up === d) return '';
    d = up;
  }
  return '';
}
const isOf = (info, ts) => (info.worktree ? ts.includes(real(info.worktree)) : !!info.cwd && ts.includes(checkoutOf(real(info.cwd))));

const leaseText = (l) => `${l.kind} lease ${l.n}${l.info.port ? ` (:${l.info.port})` : ''}, \`${l.info.cmd || '?'}\`` +
  ` (${l.info.session ? `${l.info.session}, ` : ''}${l.info.since ? fmtDuration((Date.now() - l.info.since) / 1000) : '?'}` +
  `${l.info.pgid ? `, process group ${l.info.pgid}` : ''})`;

// ── one lease: stop it, or leave it and why ──────────────────────────────────
function judge(l, { sock, rows, cwds, mine, ts }) {
  const { info } = l, pgid = info.pgid;
  if (info.sock && info.sock !== sock) return { why: `it belongs to fleet ${info.sock}` };
  if (!pgid) return { why: 'it has not recorded its process yet', leaving: true };
  if (!Number.isInteger(pgid) || pgid < 2) return { why: `its record names no usable process group (${pgid})` };
  const leader = rows.find((r) => r.pid === pgid);
  if (!leader) return { why: `its recorded process (pid ${pgid}) is gone, so what holds it cannot be confirmed`, leaving: true };
  const start = startOf(pgid);
  const child = leader.ppid === info.pid, runs = rows.some((r) => r.pid === info.pid);
  const confirmed = info.start ? start === info.start && (child || !runs)
    : child && !!cwds.get(pgid) && inside(cwds.get(pgid), ts);
  if (!start || !confirmed || leader.pgid !== pgid) {
    return { why: `pid ${pgid} cannot be confirmed as the process it recorded (${info.start && start !== info.start ? 'it started at another time, so the number was reused' : 'it is not the job its runner started here'})` };
  }
  if (mine.has(pgid)) return { why: 'this command is running under it' };
  // Everything of the job's, for the question "is anybody else here": the group, what descends
  // from it, and the runner with its lock sidecar, which leave on their own once the job has.
  const pids = new Set(jobProcesses(rows, pgid).keys());
  // And what started the runner: a shell whose session is gone waits for it, and goes with it.
  const above = new Set();
  if (leader.ppid === info.pid) {
    pids.add(info.pid);
    for (const r of rows) if (r.ppid === info.pid) pids.add(r.pid);
    const by = new Map(rows.map((r) => [r.pid, r]));
    for (let r = by.get(by.get(info.pid)?.ppid), i = 0; r && r.pid !== 1 && i < 256; r = by.get(r.ppid), i++) above.add(r.pid);
  }
  return { stop: { lease: l, pgid, start, pids, above, seen: new Map([[pgid, start]]) } };
}

// Is this one nobody's child any more? Its parent is pid 1, or the user's systemd, which is who
// adopts an orphan in a Linux login session.
function orphan(r) {
  if (r.ppid === 1) return true;
  if (process.platform !== 'linux') return false;
  try { return fs.readFileSync(`/proc/${r.ppid}/comm`, 'utf8').trim() === 'systemd'; } catch { return false; }
}

// ── compose ───────────────────────────────────────────────────────────────────
// Running containers that carry a compose folder: { list } or { error }. No docker, no daemon or
// no permission to ask means this user has no stack running here. A docker that hangs or fails
// some other way is not an answer.
function composeContainers(run) {
  if (!run.has('docker')) return { list: [] };
  const ps = run('docker', ['ps', '-q', '--no-trunc', '--filter', `label=${COMPOSE_DIR}`], { timeout: 10000 });
  if (ps.status !== 0) {
    if (!ps.timedOut && /cannot connect|daemon running|error during connect|connection refused|permission denied/i.test(ps.err)) return { list: [] };
    return { error: ps.timedOut ? 'docker ps timed out' : `docker ps failed (${ps.err.trim().split('\n')[0].slice(0, 120) || `exit ${ps.status}`})` };
  }
  const ids = ps.out.split('\n').map((s) => s.trim()).filter(Boolean);
  if (!ids.length) return { list: [] };
  // Its exit status is not the test: one container gone since the listing makes it 1.
  const ins = run('docker', ['inspect', ...ids], { timeout: 10000 });
  let info;
  try { info = JSON.parse(ins.out); } catch { return { error: 'docker inspect gave no answer that could be read' }; }
  return { list: info.filter((c) => c?.Id && c?.Config?.Labels?.[COMPOSE_DIR]).map((c) => ({
    id: String(c.Id), name: String(c.Name || '').replace(/^\//, ''),
    project: String(c.Config.Labels[COMPOSE_NAME] || ''), dir: real(c.Config.Labels[COMPOSE_DIR]),
    started: Date.parse(c.State?.StartedAt || '') || 0,
    ports: [...new Set(Object.values(c.NetworkSettings?.Ports || {}).flatMap((b) => (b || []).map((x) => Number(x?.HostPort))).filter(Boolean))].sort((a, b) => a - b),
  })) };
}
const related = (a, b) => a === b || inside(a, [b]) || inside(b, [a]);
// The job whose stack this is, among the leases being stopped; the latest that qualifies.
const SKEW = 2000;                       // ms: the record is written just after the job starts
const jobOf = (c, stops) => stops.filter((s) => related(real(s.lease.info.cwd), c.dir) && c.started >= s.lease.info.since - SKEW)
  .sort((a, b) => b.lease.info.since - a.lease.info.since)[0];
const stackText = (cs) => `compose stack '${cs[0].project || path.basename(cs[0].dir)}' (${cs.map((c) => `${c.name || c.id.slice(0, 12)}${c.ports.map((p) => ` :${p}`).join('')}`).join(', ')})`;
function byStack(cs) {
  const m = new Map();
  for (const c of cs) { const k = `${c.project}\0${c.dir}`; if (!m.has(k)) m.set(k, []); m.get(k).push(c); }
  return [...m.values()];
}
function sortStacks(t, docker) {
  t.stacks = []; t.loose = [];
  for (const c of docker.list || []) {
    if (!t.ts.includes(checkoutOf(c.dir))) continue;
    (jobOf(c, t.stop) ? t.stacks : t.loose).push(c);
  }
}

// ── what a tree holds ────────────────────────────────────────────────────────
function look(paths, held, { sock, env, own }) {
  // The list first and the table second: a process in the list and not in the table has exited.
  const list = listProcCwds(env), rows = processTable();
  const cwds = new Map((list.procs || []).map((p) => [p.pid, p.cwd]));
  const mine = rows && callerGroups(rows);
  const panes = own ? listPanes(env) : [];
  const trees = paths.map((p) => {
    const t = { path: p, ts: forms(p), stop: [], keep: '', leaving: false, others: [], stacks: [], loose: [], ignore: new Set() };
    for (const l of held.leases) {
      if (!isOf(l.info, t.ts)) continue;
      const v = held.error ? { why: `the lease lock could not be asked whether it is held: ${held.error}` }
        : !rows ? { why: 'the process table could not be read' }
        : judge(l, { sock, rows, cwds, mine, ts: t.ts });
      if (v.stop) { t.stop.push(v.stop); for (const pid of v.stop.pids) t.ignore.add(pid); continue; }
      t.keep ||= `${leaseText(l)} is left: ${v.why}`;
      t.leaving ||= !!v.leaving;
    }
    // Freeing a lease would only start the next job in line, in the tree being removed.
    const next = held.waiting.find((w) => isOf(w.info, t.ts));
    if (next && !t.keep) {
      t.keep = `a job here is waiting in line for a ${next.kind} lease (\`${next.info.cmd || '?'}\`, pid ${next.info.pid || '?'})`;
      t.leaving = true;                    // one whose session was just killed goes with it
    }
    if (!rows) return t;
    const at = new Map(rows.map((r) => [r.pid, r]));
    for (const pid of cwds.keys()) if (!at.has(pid)) t.ignore.add(pid);
    const its = panes.filter((p) => own.get(t.path)?.some((o) => o.sock === p.sock && o.session === p.session)).map((p) => p.pid);
    if (its.length) for (const pid of under(rows, its)) t.ignore.add(pid);
    if (!t.stop.length) return t;
    // Who else stands here, by the topmost process of each that does: a daemonized server's own
    // children are its, not strangers.
    const here = (pid) => cwds.has(pid) && inside(cwds.get(pid), t.ts);
    const tops = new Map();
    for (const pid of cwds.keys()) {
      if (!here(pid) || t.ignore.has(pid) || pid === process.pid) continue;
      let top = at.get(pid);
      for (let i = 0; i < 256 && at.has(top.ppid) && here(top.ppid) && !t.ignore.has(top.ppid); i++) top = at.get(top.ppid);
      if (!tops.has(top.pid)) tops.set(top.pid, []);
      tops.get(top.pid).push(pid);
    }
    const first = Math.min(...t.stop.map((s) => s.start)), starts = startsOf([...tops.keys()]);
    for (const [top, pids] of tops) {
      if (!orphan(at.get(top)) || !(starts.get(top) >= first || t.stop.some((s) => s.above.has(top)))) continue;
      for (const pid of pids) t.ignore.add(pid);
      t.others.push(top);
    }
    return t;
  });
  const ignore = new Map(trees.map((t) => [t.path, t.ignore]));
  const occ = new Map(occupants(paths, { env, list, ignore, own }).map((o) => [o.path, o]));
  for (const t of trees) {
    const o = occ.get(t.path);
    // A live session is the reason a person knows; a lease that is left comes before the bare
    // pid of its own runner, which would otherwise be all the line said.
    if (o && (o.kind === 'pane' || !t.keep)) { t.keep = o.reason; t.leaving = o.kind === 'proc'; t.pid = o.pid; }
  }
  return trees;
}

const portsOf = (pid, env) => {
  if (!pid) return '';
  const ps = listeners(runner(env), process.platform).rows.filter((r) => r.pid === pid).map((r) => `:${r.port}`);
  return ps.length ? `, and listens on ${ps.join(', ')} with no lease` : '';
};

// survey(paths, { sock, settle }) -> one per path: { path, keep, stop, stacks, loose, others }
//   keep    why the tree must stay and nothing in it is stopped, or ''
//   stop    the leases to stop · stacks their containers
//   loose   containers with no lease · others processes that may be a job's own
// `settle`: a session killed a moment ago takes its processes with it on their own schedule, and
// a lease whose runner just died is freed within seconds; so ask again, for that long, while that
// is all that stands in the way.
// `own` (path -> [{ sock, session }]): what ELSE is here besides these sessions and what they run,
// for a caller that has not stopped them yet (lib/retire.mjs). `retire` below never takes it.
export async function survey(paths, { sock = '', settle = 0, env = process.env, own = null } = {}) {
  const until = Date.now() + settle * 1000;
  let trees;
  for (;;) {
    trees = look(paths, await heldLeases(env), { sock, env, own });
    if (!trees.some((t) => t.leaving) || Date.now() >= until) break;
    await sleep(250);
  }
  const docker = composeContainers(runner(env));
  for (const t of trees) {
    if (t.keep) { t.keep += portsOf(t.pid, env); continue; }
    sortStacks(t, docker);
    if (docker.error && t.stop.length) t.keep = `whether its leased job has a compose stack up could not be checked: ${docker.error}`;
  }
  return trees;
}
export const describeStop = (t) => [
  ...byStack(t.stacks).map((cs) => `${stackText(cs)}, started under the ${jobOf(cs[0], t.stop).lease.kind} lease`),
  ...t.stop.map((s) => leaseText(s.lease)),
];
export const describeLeft = (t) => [
  ...byStack(t.loose).map((cs) => `${stackText(cs)}: no lease of this worktree covers it, so it keeps running`),
  ...t.others.map((pid) => `pid ${pid}, which is outside the job's process group: it is not signalled, and the worktree is kept if it is still here once the job has stopped`),
];

// ── stopping ──────────────────────────────────────────────────────────────────
// Is the group with this number still the one that was confirmed? Yes while its leader is, and
// also once the leader has gone, while any process seen in it is in it still: the kernel does not
// hand out a number that a group is using. What is in it now is remembered for the next time.
function sameGroup(e, now) {
  const starts = startsOf([e.pgid, ...now.map((r) => r.pid)]);
  if (![...starts].some(([pid, st]) => e.seen.get(pid) === st)) return false;
  for (const r of now) if (starts.has(r.pid)) e.seen.set(r.pid, starts.get(r.pid));
  return true;
}
// 'gone' | 'there' | 'unknown'
function groupState(e) {
  const rows = processTable();
  if (!rows) return 'unknown';
  const now = members(rows, e.pgid);
  return now.length && sameGroup(e, now) ? 'there' : 'gone';
}
function signalGroup(e, sig) {
  const st = groupState(e);                // the instant before the signal, every time
  if (st !== 'there') return st;
  try { process.kill(-e.pgid, sig); } catch (x) { return x.code === 'ESRCH' ? 'gone' : x.code || x.message; }
  return 'there';
}
async function waitGone(e, ms) {
  const until = Date.now() + ms;
  let st;
  while ((st = groupState(e)) !== 'gone' && Date.now() < until) await sleep(100);
  return st;
}
async function stopGroup(e, graceMs) {
  const t0 = Date.now(), took = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
  let st = signalGroup(e, 'SIGTERM');
  if (st === 'gone') return { ok: true, how: 'it had already exited' };
  if (st !== 'there') return { ok: false, how: st === 'unknown' ? 'the process table could not be read, so nothing was sent' : `TERM failed: ${st}` };
  if ((await waitGone(e, graceMs)) === 'gone') return { ok: true, how: `TERM, and it exited in ${took()}` };
  st = signalGroup(e, 'SIGKILL');
  if (st === 'gone') return { ok: true, how: `TERM, and it exited in ${took()}` };
  if (st !== 'there') return { ok: false, how: `it did not exit on TERM, and KILL was not sent: ${st}` };
  return (await waitGone(e, 5000)) === 'gone' ? { ok: true, how: `still there ${fmtDuration(graceMs / 1000)} after TERM, so KILL` }
    : { ok: false, how: 'it is still there after TERM and KILL' };
}

// Stop these containers, by id. Whether they stopped is asked of docker again rather than read
// off the exit status: one removed in between (`--rm`) is an error, and is gone. Returns what is
// wrong, or ''.
function stopContainers(cs, run, say) {
  const failed = [];
  for (const stack of byStack(cs)) {
    const r = run('docker', ['stop', ...stack.map((c) => c.id)], { timeout: 120000 });
    const after = composeContainers(run);
    const up = after.error ? stack : stack.filter((c) => after.list.some((x) => x.id === c.id));
    if (!up.length) { say(`stopped ${stackText(stack)}, with docker stop; its containers and volumes are kept`); continue; }
    failed.push(`${stackText(up)} did not stop (${after.error || r.err.trim().split('\n')[0].slice(0, 160) || (r.timedOut ? 'docker stop timed out' : `docker stop exit ${r.status}`)})`);
  }
  return failed.join('; ');
}

// Stop what the leases of this worktree run and see the leases freed. Returns '' when nothing is
// left standing in the tree, so it may be removed, or the reason it must stay. Surveys again
// first: whatever the caller was told is seconds old.
export async function retire(p, { sock = '', settle = 5, env = process.env, say = () => {} } = {}) {
  const [t] = await survey([p], { sock, settle, env });
  if (t.keep) return t.keep;
  for (const l of describeLeft(t)) say(`left: ${l}`);
  const run = runner(env);
  const stuck = stopContainers(t.stacks, run, say);
  if (stuck) return `${stuck}, so its lease is kept too`;

  const graceMs = seconds(env.CLAUDE_FLEET_REAP_GRACE, 10) * 1000;
  const failed = [];
  for (const e of t.stop) {
    const r = await stopGroup(e, graceMs);
    if (r.ok) { e.how = r.how; continue; }
    failed.push(`${leaseText(e.lease)} could not be stopped: ${r.how}`);
  }
  const done = t.stop.filter((e) => e.how);
  if (done.length) {
    const locker = new Locker();
    try {
      const until = Date.now() + 5000;
      for (const e of done) {
        let held;
        while ((held = await stillHeld(locker, e.lease)) && Date.now() < until) await sleep(100);
        if (held) failed.push(`${leaseText(e.lease)}: its job was stopped, but its runner (pid ${e.lease.info.pid}) still holds the lease`);
        else say(`stopped ${leaseText(e.lease)}: ${e.how}; the lease is free`);
        // Its port, unless the slot already went to the next in line, whose port it now is.
        const port = e.lease.info.port;
        if (!held && port && !(await portFree(port)) && (await locker.probe(e.lease.file)) !== 'held') {
          const all = listeners(run, process.platform), who = all.rows.find((x) => x.port === port);
          const by = who ? ` by pid ${who.pid}` : all.foreign.includes(port) ? " by a process of somebody else's" : '';
          say(`left: :${port} is still taken${by}, which was not in the job's process group and has no lease`);
        }
      }
    } catch (x) { failed.push(`whether its leases were freed could not be checked: ${x.message}`); }
    finally { await locker.close(); }
  }
  if (failed.length) return failed.join('; ');
  // A job that was still bringing its stack up when it was first asked about.
  if (t.stop.length) {
    const docker = composeContainers(run);
    if (docker.error) return `whether its compose stack is down could not be checked: ${docker.error}`;
    sortStacks(t, docker);
    const again = stopContainers(t.stacks, run, say);
    if (again) return again;
  }
  // And nobody, of any kind, in the tree: this time nothing is ignored.
  const until = Date.now() + settle * 1000;
  for (;;) {
    const [o] = occupants([p], { env });
    if (!o) return '';
    if (o.kind !== 'proc' || Date.now() >= until) return o.reason + portsOf(o.pid, env);
    await sleep(250);
  }
}
