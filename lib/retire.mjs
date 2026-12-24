// lib/retire.mjs — every finished worker of one fleet, retired in one command.
// `fleet-clean --finished` runs it; its header says who may, and what the command promises.
//
// WHY. Finished workers were retired one at a time, by a lead that had other things to do, so they
// piled up: worktrees, node_modules, containers and volumes, on two machines that both ran low on
// space because of it.
//
// IT DECIDES WHO IS FINISHED AND REMOVES NOTHING ITSELF. A worker goes through `fleet-stop
// --reclaim`, and a worktree with no session through `fleet-clean --only`: the same two commands a
// lead runs by hand, with their gates, their lease stops, the repo's pre-remove hook and the branch
// rule. So being wrong here can stop a session too early and cannot delete work those two would
// keep. Containers and volumes are the one thing they do not remove, and that part is here, over
// lib/containers.mjs.
//
// FINISHED IS NOT "SAFE TO REMOVE". The plain sweep asks whether anything would be lost; this asks
// whether anybody still needs the worker, so it is the narrower of the two: every reason below keeps
// it, and what cannot be told is a reason too.
//   - its work: lib/finished.mjs workOver, and nothing uncommitted or untracked;
//   - it is at rest: no turn, question, dialog, draft, queued or scheduled prompt, no job of its own
//     that is not a lease, no worker of its own;
//   - nobody else is in the folder, awake or asleep, in any fleet;
//   - git holds no lock on the worktree. The lock is the pin, and its reason is printed.
// NEVER BECAUSE IT IS IDLE. One with no commits and no pull request may be waiting for its lead's
// answer, with nothing on disk to say so: seen on the day this was written. Those are a list of
// their own, "nothing to show", with the command that takes one by hand.
//
//   node lib/retire.mjs --sock <socket> --dir <fleet dir> --repo <checkout> --main <branch> [--go]
//   exit 0, or 1 when --go could not retire something it set out to retire.
//
// Node builtins only: ghostfleet is a zero-dependency package.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { sh, git, plural, sleepers, everyFleetDir, sleeperText, unreadText, branchPrs, workOver } from './finished.mjs';
import { forms, inside, listPanes } from './occupants.mjs';
import { survey, describeStop, describeLeft, processTable, under } from './reaper.mjs';
import { readContainers, tie, ownVolumes, dockerSizes, docker, dockerSaid } from './containers.mjs';
import { size, measure } from './disk.mjs';
import { modState } from './mod-status.mjs';
import { parseLedger, ledgerFile, heldOnPerson } from '../mods/ghostfleet/hooks/ledger.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin');
const TAB = /^_(term|edit)-/;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const say = (s = '') => process.stdout.write(`${s}\n`);
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const names = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
const secs = (v, d) => (Number(v) > 0 ? Number(v) : d);

// ── the fleet, as it is now ──────────────────────────────────────────────────
export function worktrees(repo) {
  const out = []; let w = null;
  for (const l of git(repo, 'worktree', 'list', '--porcelain').out.split('\n')) {
    if (l.startsWith('worktree ')) out.push(w = { path: l.slice(9), br: '(detached)', lock: null, ts: forms(l.slice(9)) });
    else if (w && l.startsWith('branch ')) w.br = l.slice(7).replace(/^refs\/heads\//, '');
    else if (w && /^locked\b/.test(l)) w.lock = l.slice(7);
  }
  return out;                             // the main checkout first, as git lists it
}
// Everything a verdict is read from that is not one worktree's own. Read again for every worker
// just before it goes: whatever the dry run saw is minutes old by then.
function facts({ sock, dir, repo }) {
  // By real path: this fleet's own dir under a second spelling would read as another fleet's.
  const dirs = [...new Set(everyFleetDir(dir).map(real))], rows = [], recs = [];
  for (const d of dirs) for (const f of names(d)) {
    if (!f.endsWith('.manifest.tsv')) continue;
    for (const l of read(path.join(d, f)).split('\n')) { const [wt, session] = l.split('\t'); if (wt && session) rows.push({ sock: f.slice(0, -'.manifest.tsv'.length), dir: d, session, at: forms(wt) }); }
  }
  for (const f of names(dir)) {
    if (!f.endsWith('.json')) continue;
    let r; try { r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    if (r?.sock === sock && r.slot && r.session_id) recs.push({ slot: String(r.slot), id: String(r.session_id), word: modState(r) || String(r.status || ''), agent: Number(r.mod?.pid) || 0, cwd: String(r.cwd || ''), ts: Number(r.ts) || 0 });
  }
  recs.sort((a, b) => b.ts - a.ts);
  const kids = names(dir).filter(f => f.startsWith(`${sock}.`) && f.endsWith('.parent')).map(f => ({ child: f.slice(sock.length + 1, -'.parent'.length), of: read(path.join(dir, f)).split('\n')[0] }));
  return { trees: worktrees(repo), panes: listPanes(), ...sleepers(dirs), rows, recs, kids };
}
// The session this command is typed in. fleet-stop refuses it too; here it is a reason on the list.
function caller(sock) {
  const pane = process.env.TMUX_PANE && (process.env.TMUX || '').includes(`/${sock},`)
    ? sh('tmux', ['-u', '-L', sock, 'display-message', '-p', '-t', process.env.TMUX_PANE, '#{session_name}']).out.trim() : '';
  return [pane, process.env.CLAUDE_FLEET_SOCK === sock ? process.env.CLAUDE_FLEET_SLOT || '' : ''].filter(Boolean);
}

// ── who is in the folder ─────────────────────────────────────────────────────
// { session, live, asleep } or { keep }. One session, and one whose folder is this one everywhere it
// is written down: fleet-stop goes by where the pane stands, so a session that stands in one
// worktree and belongs to another would take the wrong one with it.
function whose(t, w, { sock, dir }) {
  const here = (at) => at.some(p => inside(p, t.ts)), mine = (x) => x.sock === sock && (!x.dir || x.dir === dir);
  const panes = w.panes.filter(p => here(forms(p.path))), beds = w.asleep.filter(a => here(a.at)), rows = w.rows.filter(r => here(r.at));
  const pane = panes.find(p => p.sock !== sock); if (pane) return { keep: `session '${pane.session}' of fleet ${pane.sock} is in it` };
  const bed = beds.find(a => !mine(a)); if (bed) return { keep: sleeperText(bed) };
  if (w.unread.length) return { keep: unreadText(w.unread) };
  const row = rows.find(r => !mine(r)); if (row) return { keep: `it belongs to fleet ${row.sock} (session '${row.session}')` };
  const tab = panes.find(p => TAB.test(p.session)); if (tab) return { keep: `a terminal tab is open in it (${tab.session})` };
  const live = new Set(panes.map(p => p.session)), asleep = new Set(beds.map(a => a.slot));
  let all = [...new Set([...live, ...asleep, ...rows.map(r => r.session)])];
  // One that died left no pane and no marker, and its record is still a card somebody may see.
  if (!all.length) all = [...new Set(w.recs.filter(r => r.cwd && here(forms(r.cwd))).map(r => r.slot))].slice(0, 1);
  if (all.length > 1) return { keep: `more than one session has this folder: ${all.join(', ')}` };
  const [session = ''] = all;
  if (!session) return { session, live: false, asleep: false };
  const away = w.panes.find(p => p.sock === sock && p.session === session && !here(forms(p.path)));
  if (away) return { keep: `its session '${session}' is standing in ${away.path}` };
  const home = w.rows.find(r => mine(r) && r.session === session && !here(r.at));
  if (home) return { keep: `session '${session}' is in it, and belongs to ${home.at[0]}` };
  return { session, live: live.has(session), asleep: asleep.has(session) };
}

// ── is it at rest: what is written down ──────────────────────────────────────
function onFile({ session: s, asleep }, w, { sock, dir, me }) {
  const f = (x) => path.join(dir, `${sock}.${s}.${x}`), has = (x) => fs.existsSync(f(x));
  if (s === 'master') return 'it is the lead';
  if (me.includes(s)) return 'this command is running in it';
  const kids = w.kids.filter(k => k.of === s && k.child !== s && (w.panes.some(p => p.sock === sock && p.session === k.child) || w.asleep.some(a => a.sock === sock && a.slot === k.child))).map(k => k.child);
  if (kids.length) return `it leads ${plural(kids.length, 'worker')} of its own: ${kids.join(', ')}`;
  if (has('parked')) return 'it is parked (fleet-resume starts it again)';
  if (has('sched')) return 'a prompt is scheduled for it';
  if (names(dir).some(n => n.startsWith(`${sock}.${s}.queue`) && !/\.(lock|drain)$/.test(n) && fs.statSync(path.join(dir, n), { throwIfNoEntry: false })?.size)) return 'a prompt is queued for it, or was never delivered';
  if (has('draft')) return 'it has an unsent draft, saved when it went to sleep';
  const recs = w.recs.filter(r => r.slot === s), word = recs[0]?.word || '';
  if (word === 'need-you' || has('needyou')) return 'it is waiting on a question or a permission';
  if (word === 'working') return 'it is working, or stopped in the middle of a turn';
  if (word === 'interrupted') return 'its last turn was interrupted';
  if (word === 'limit') return 'it stopped on a usage limit';
  const ids = new Set([...recs.map(r => r.id), ...(asleep ? [read(f('asleep')).split('\n')[0].split('\t')[1] || ''] : [])]);
  for (const id of ids) {
    if (!/^[\w-]{8,}$/.test(id)) continue;
    if (fs.existsSync(path.join(dir, `${id}.wait`))) return 'it is waiting for a background job of its own';
    let text = ''; try { text = fs.readFileSync(ledgerFile(dir, id), 'utf8'); } catch (e) { if (e.code === 'ENOENT') continue; return 'its ledger could not be read'; }
    try { JSON.parse(text); } catch { return 'its ledger could not be read'; }
    if (parseLedger(text).items.some(heldOnPerson)) return 'its ledger has a question open for a person';
  }
  return '';
}

// ── is it at rest: what its pane and its processes say ───────────────────────
// For every live one together, three looks a second apart: a spinner can be missed for one frame, and
// a hook or a status line runs a process of its own for a moment, which only a job outlasts.
//   Its agent and the servers it started share the pane's terminal; a command the agent runs is put
// in a session of its own, with none. So a job is a process under the pane that is not on the
// pane's terminal and is not a lease's. One started by a helper (a browser an MCP server drives) goes
// when the helper does; that needs the agent's own pid, and without it such a process is a job.
async function atRest(live, w, { sock, dir }) {
  const why = new Map(), gap = secs(process.env.CLAUDE_FLEET_RETIRE_GAP_MS, 1000), jobs = new Map();
  const ask = (cmd, ...a) => sh(path.join(BIN, cmd), a, { env: { ...process.env, CLAUDE_FLEET_DIR: dir }, timeout: 20000 });
  const exited = (s) => fs.existsSync(path.join(dir, `${sock}.${s}.exited`));
  for (let i = 0; i < 3; i++) {
    if (i && live.some(t => !why.has(t))) await sleep(gap);
    const rows = processTable();
    for (const t of live) {
      if (why.has(t)) continue;
      const s = t.session;
      if (!rows) { why.set(t, 'the process table could not be read, so nothing says it runs no job of its own'); continue; }
      const by = new Map(rows.map(r => [r.pid, r])), roots = w.panes.filter(p => p.sock === sock && p.session === s).map(p => p.pid), ttys = new Set(roots.map(p => by.get(p)?.tty).filter(Boolean));
      if (!ttys.size) { why.set(t, 'its pane\'s terminal could not be read, so nothing says it runs no job of its own'); continue; }
      const agent = w.recs.find(r => r.slot === s)?.agent || 0, found = new Set();
      for (const pid of under(rows, roots)) {
        const r = by.get(pid);
        if (!r || ttys.has(r.tty) || t.leased.has(pid)) continue;
        let up = by.get(r.ppid); while (up && !ttys.has(up.tty)) up = by.get(up.ppid);
        if (!agent || !by.has(agent) || up?.pid === agent) found.add(pid);
      }
      jobs.set(t, i ? new Set([...jobs.get(t)].filter(p => found.has(p))) : found);
      if (exited(s)) continue;             // its agent has gone, and the pane is held open to say so
      const q = ask('fleet-send', '-s', sock, '--would-queue', s).out.trim().split('\n').pop();
      const b = ask('fleet-agent', 'busy', s, '-s', sock).status;
      if (q === 'working' || b === 0) why.set(t, 'it is working');
      else if (q === 'need-you') why.set(t, 'it is waiting on a question or a permission');
      else if (q === 'backlog') why.set(t, 'a prompt is waiting for it');
      else if (q !== 'idle' || b !== 1) why.set(t, 'whether it is working could not be told');
      // Only its yes: claude declares no dialog of its own here, and its box below is what shows one.
      else if (!i && ask('fleet-agent', 'blocked', s, '-s', sock).status === 0) why.set(t, 'it is waiting on a question or a permission');
    }
  }
  for (const t of live) {
    if (why.has(t)) continue;
    const pids = [...jobs.get(t)];
    if (pids.length) { why.set(t, `it still runs a job of its own that is not a lease: ${named(pids)}`); continue; }
    if (exited(t.session)) continue;
    const box = ask('fleet-hibernate', '--composer', sock, t.session).out.trim();
    if (box === 'draft') why.set(t, 'something is typed in its box and not sent');
    else if (box !== 'empty') why.set(t, 'its input box could not be read, so a draft or a dialog may be on it');
  }
  return why;
}
// The programs, never their arguments: a command line can hold a password.
function named(pids) {
  const r = sh('ps', ['-o', 'comm=', '-p', pids.join(',')]);
  const what = [...new Set(r.out.split('\n').map(l => path.basename(l.trim())).filter(Boolean))].slice(0, 3).join(', ');
  return `pid ${pids[0]}${pids.length > 1 ? ` and ${pids.length - 1} more` : ''}${what ? ` (${what})` : ''}`;
}

// ── the verdict ──────────────────────────────────────────────────────────────
// Sets t.over: 'yes' | 'nothing' | 'no', and t.why, on each worktree of the fleet's repo, or only on
// the one at `only`. The cheap questions first, and nobody asks GitHub or the process list about one
// that stays anyway.
export async function judge(o, only = '') {
  const w = facts(o), { repo, main } = o;
  const trees = w.trees.slice(1).filter(t => !only || t.path === only);
  const keep = (t, why) => { t.over = 'no'; t.why = why; };
  for (const t of trees) {
    Object.assign(t, { name: path.basename(t.path), session: '', live: false, asleep: false, stops: [], leaves: [], leased: new Set() });
    if (t.path.includes('/.claude/worktrees/')) { keep(t, 'Claude\'s own worktree'); continue; }
    if (!fs.existsSync(t.path)) { keep(t, 'its folder is gone (a plain fleet-clean --go prunes the entry)'); continue; }
    if (t.lock !== null) { keep(t, `pinned: its worktree is locked${t.lock.trim() ? `, "${t.lock.trim()}"` : ', with no reason given'}`); continue; }
    const who = whose(t, w, o);
    if (who.keep) { keep(t, who.keep); continue; }
    Object.assign(t, who);
    const inner = w.trees.find(x => x !== t && inside(x.path, t.ts) && fs.existsSync(x.path));
    if (inner) { keep(t, `another worktree is inside it: ${inner.path}`); continue; }
    const rest = t.session && onFile(t, w, o);
    if (rest) { keep(t, rest); continue; }
    const st = git(t.path, 'status', '--porcelain', '--untracked-files=normal'), dirty = st.out.split('\n').filter(Boolean).length;
    if (!st.ok) { keep(t, 'git could not say whether it has uncommitted changes'); continue; }
    if (dirty) { keep(t, `${plural(dirty, 'uncommitted or untracked file')}`); continue; }
    let prs = null;
    // Two silences in a row are GitHub's answer for the whole run: each one is a timeout to sit out.
    if (t.br !== '(detached)' && o.silent < 2) { prs = branchPrs(t.path, t.br); o.silent = prs ? 0 : o.silent + 1; }
    const origin = () => (w.fetched ??= git(repo, 'fetch', '--prune', '--quiet', 'origin').ok);
    Object.assign(t, workOver(t.path, t.br, { repo, main, prs, origin }));
  }
  const left = trees.filter(t => t.over !== 'no');
  if (left.length) {
    const own = new Map(left.map(t => [t.path, t.live ? [{ sock: o.sock, session: t.session }] : []]));
    for (const s of await survey(left.map(t => t.path), { sock: o.sock, own })) {
      const t = left.find(x => x.path === s.path);
      if (s.keep) { keep(t, s.keep); continue; }
      t.stops = describeStop(s); t.leaves = describeLeft(s);
      for (const e of s.stop) for (const pid of [...e.pids, ...e.above]) t.leased.add(pid);
    }
    for (const [t, why] of await atRest(left.filter(x => x.over !== 'no' && x.live), w, o)) keep(t, why);
  }
  return { trees, all: w.trees, w };
}

// ── what goes with it ────────────────────────────────────────────────────────
// Sets on each worktree: boxes and vols (its own containers and volumes), and what is reported and
// left: others (volumes its containers use, each with the reason) and near (containers).
function belongings(trees, all) {
  const { why, list } = readContainers();
  tie(list, all);
  for (const t of trees) {
    const at = (x) => x?.path === t.path;
    t.boxes = list.filter(c => at(c.tree));
    ({ own: t.vols, left: t.others } = ownVolumes(list, t.boxes, t));
    t.near = list.flatMap(c => c.near.filter(n => at(n.tree)).map(n => `${c.name}: ${n.why}`));
  }
  return why;
}
const known = (parts) => ({ sum: parts.reduce((a, b) => a + (b ?? 0), 0), some: parts.includes(null) });
const total = ({ sum, some }) => (some ? `at least ${size(sum)} (some of it was not measured)` : size(sum));
const command = (t, sock) => (t.session ? `fleet-stop -s ${sock} --reclaim ${t.session}` : `fleet-clean -s ${sock} --only '${t.path}' --go`);

function show(t, sizes) {
  const line = (k, v) => say(`      ${k.padEnd(10)} ${v}`);
  say(`  ${t.name} — ${t.why}`);
  if (t.session) line('session', `${t.session}${t.live ? '' : t.asleep ? ' (asleep)' : ' (not running)'}`);
  line('worktree', `${t.path} · ${size(t.bytes)}`);
  line('branch', `${t.br} (deleted if git or its remote says it is merged, else kept)`);
  for (const s of t.stops) line('stops', s);
  for (const s of t.leaves) line('leaves', s);
  for (const c of t.boxes) line('container', `${c.name}${c.running ? ', running' : ''}: ${c.proof} is in the worktree · ${size(sizes.container(c.id))}`);
  for (const v of t.vols) line('volume', `${v} · ${size(sizes.volume(v))}`);
  for (const v of t.others) line('left', `volume ${v.name} · ${size(sizes.volume(v.name))}: ${v.why}; by hand: docker volume rm ${v.name}`);
  for (const n of t.near) line('left', `container ${n}`);
  if (fs.existsSync(path.join(t.path, '.ghostfleet', 'pre-remove'))) line('runs', '.ghostfleet/pre-remove, the repo\'s own teardown');
}

// ── one worker, for good ─────────────────────────────────────────────────────
// { gone: [text], freed: [bytes|null], left: [text] }. `left` is what remains of a worker that was
// started on, by name; empty is a worker that is gone whole.
function retireOne(t, o, sizes) {
  const { sock, dir, repo } = o, gone = [], freed = [], left = [];
  const root = worktrees(repo)[0].path, env = { ...process.env, CLAUDE_FLEET_DIR: dir };
  const was = t.boxes.filter(c => c.running).map(c => c.id);
  // Stopped before the folder goes: one that writes into a mount there would be writing into a folder
  // being deleted. By id, and asked again rather than believed.
  if (was.length) {
    const r = docker(['stop', ...was], 180000), now = readContainers();
    const up = now.why ? t.boxes.filter(c => c.running) : now.list.filter(c => was.includes(c.id) && c.running);
    const down = t.boxes.filter(c => was.includes(c.id) && !up.some(x => x.id === c.id)).map(c => c.name);
    if (up.length) return { gone, freed, left: [`all of it: container ${up.map(c => c.name).join(', ')} did not stop (${now.why || dockerSaid(r)}), so its session and its worktree were not touched${down.length ? `; ${down.join(', ')} did stop` : ''}`] };
  }
  // fleet-stop goes by the pane, and for a session that has none by the folder an earlier reclaim
  // wrote down. That is where this one is told which folder was judged.
  if (t.session && !t.live) try { fs.writeFileSync(path.join(dir, `${sock}.${t.session}.reclaim-kept`), `${t.path}\n`); } catch {}
  const [cmd, args] = t.session ? ['fleet-stop', ['-s', sock, '--reclaim', t.session]] : ['fleet-clean', ['-s', sock, '--only', t.path, '--go']];
  const r = spawnSync(path.join(BIN, cmd), args, { cwd: root, env, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const l of `${r.stdout || ''}${r.stderr || ''}`.split('\n')) if (l.trim()) say(`      ${l}`);

  if (t.session) {
    const there = listPanes().some(p => p.sock === sock && p.session === t.session) || fs.existsSync(path.join(dir, `${sock}.${t.session}.asleep`));
    if (there) left.push(`session ${t.session}`); else gone.push(`session ${t.session}`);
  }
  if (fs.existsSync(t.path)) {
    left.push(`worktree ${t.path} (the reason is above; ${`fleet-clean -s ${sock} --only '${t.path}' --go`} tries again)`);
    for (const c of t.boxes) left.push(`container ${c.name}${was.includes(c.id) ? ', stopped' : ''}`);
    for (const v of t.vols) left.push(`volume ${v}`);
    return { gone, freed, left };
  }
  gone.push(`worktree ${size(t.bytes)}`); freed.push(t.bytes);
  if (t.br !== '(detached)') { if (git(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${t.br}`).ok) say(`      branch ${t.br} is kept, as fleet-clean leaves it`); else gone.push(`branch ${t.br}`); }
  if (!t.boxes.length) return { gone, freed, left };
  // No -f and no -v: one that is running again is somebody's, and its volumes are asked about below.
  const errs = new Map();
  for (const c of t.boxes) { const x = docker(['rm', c.id], 60000); if (!x.ok) errs.set(c.id, dockerSaid(x)); }
  let now = readContainers();
  for (const c of t.boxes) {
    if (now.why || now.list.some(x => x.id === c.id)) left.push(`container ${c.name} (${now.why || errs.get(c.id) || 'docker rm said nothing'})`);
    else { const b = sizes.container(c.id); gone.push(`container ${c.name} ${size(b)}`); freed.push(b); }
  }
  for (const v of t.vols) {
    if (now.why || now.list.some(x => x.vols.includes(v))) { left.push(`volume ${v} (${now.why || 'a container uses it'})`); continue; }
    const x = docker(['volume', 'rm', v], 60000);
    if (x.ok || /no such volume/i.test(x.err)) { const b = sizes.volume(v); gone.push(`volume ${v} ${size(b)}`); freed.push(b); }
    else left.push(`volume ${v} (${dockerSaid(x)})`);
  }
  return { gone, freed, left };
}

// ── the command ──────────────────────────────────────────────────────────────
export async function main(o) {
  Object.assign(o, { dir: real(o.dir), silent: 0, me: caller(o.sock) });
  const { trees, all, w } = await judge(o);
  const by = (v) => trees.filter(t => t.over === v), done = by('yes'), nothing = by('nothing'), kept = by('no');
  const why = belongings(done, all);
  const sizes = done.some(t => t.boxes.length) ? dockerSizes() : { container: () => null, volume: () => null };
  for (const t of [...done, ...nothing]) t.bytes = null;
  const each = secs(process.env.CLAUDE_FLEET_DISK_DU_S, 20) * 1000;
  measure([...done, ...nothing], each, Date.now() + 10 * each);

  say(`finished (${done.length}):`);
  for (const t of done) show(t, sizes);
  if (!done.length) say('  none');
  else if (!o.go) say(`  total: ${total(known(done.flatMap(t => [t.bytes, ...t.boxes.map(c => sizes.container(c.id)), ...t.vols.map(sizes.volume)])))}`);
  if (nothing.length) {
    say(`nothing to show (${nothing.length}): reported done, no commits. It may be waiting for an answer, so it is not taken; by hand:`);
    for (const t of nothing) say(`  ${t.name} — ${t.why}${t.session ? '' : ', and no session'} · ${size(t.bytes)} · ${command(t, o.sock)}`);
  }
  say(`kept (${kept.length}):`);
  for (const t of kept) say(`  ${t.name}${t.session && t.session !== t.name ? ` (${t.session})` : ''} — ${t.why}`);
  const linked = all.slice(1), out = [...new Set([...w.panes.filter(p => p.sock === o.sock && !TAB.test(p.session) && !linked.some(t => inside(p.path, t.ts))).map(p => p.session), ...w.asleep.filter(a => a.sock === o.sock && a.dir === o.dir && !linked.some(t => a.at.some(x => inside(x, t.ts)))).map(a => a.slot)])];
  if (out.length) say(`not covered, with no worktree of this repo: ${out.join(', ')}`);
  if (o.silent > 1) say('GitHub could not be asked: what is above was judged by git alone, which cannot see a squash merge.');
  if (why) say(`containers were not checked: ${why}.`);
  say('databases inside a shared server were not checked: no lease says which one is a worktree\'s.');
  if (!o.go) return 0;

  // ONE AT A TIME, each judged again from nothing. Sizes are the ones measured above.
  let went = 0, bad = 0; const freed = [];
  if (done.length) say(`\nretiring ${plural(done.length, 'worker')}, one at a time:`);
  for (const was of done) {
    try {
      const again = await judge(o, was.path), t = again.trees[0];
      if (!t || t.over !== 'yes') { say(`  ${was.name} — kept: ${t ? t.why : 'it is not a worktree any more'}`); continue; }
      t.bytes = was.bytes;
      const no = belongings([t], again.all);
      // Its containers were on the list and now cannot be asked about: they would be left behind.
      if (no && was.boxes.length) { say(`  ${t.name} — kept: its containers cannot be checked any more (${no})`); bad++; continue; }
      say(`  ${t.name} — ${t.why}`);
      const r = retireOne(t, o, sizes);
      freed.push(...r.freed);
      if (r.gone.length) say(`      removed: ${r.gone.join(', ')}`);
      for (const v of r.left.length ? [] : t.others) say(`      left: volume ${v.name} (${v.why}; docker volume rm ${v.name})`);
      if (r.left.length) { bad++; say(`      REMAINS: ${r.left.join('; ')}`); } else went++;
    } catch (e) { bad++; say(`  ${was.name} — FAILED: ${e.message}. Look at it: ${command(was, o.sock)}`); }
  }
  say(`\nfleet-clean: retired ${went} of ${plural(done.length, 'finished worker')}${freed.length ? `, freed ${total(known(freed))}` : ''}${bad ? `; ${bad} failed, and what remains of each is above` : ''}.`);
  return bad ? 1 : 0;
}

if (isMain(import.meta.url)) {
  const a = process.argv.slice(2), opt = (k) => { const i = a.indexOf(`--${k}`); return i < 0 ? '' : a[i + 1] || ''; };
  const o = { sock: opt('sock'), dir: opt('dir'), repo: opt('repo'), main: opt('main'), go: a.includes('--go') };
  if (!o.sock || !o.dir || !o.repo || !o.main) { process.stderr.write('usage: fleet-clean --finished [--go]\n'); process.exit(2); }
  process.exit(await main(o));
}
