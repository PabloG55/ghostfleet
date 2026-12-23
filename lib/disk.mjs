// lib/disk.mjs — is the disk the checkouts are on filling up, and what on it could go.
//
// A machine went down to 737 MB free with 60 worktrees (71 GB) and 41 containers on it, most of
// them of finished work. Nothing had said the disk was filling; a spawn died in the middle of its
// checkout and that was the first anybody heard. Two answers live here:
//
//   tick    ONE WARNING PER MACHINE, before it is full. Every fleet has a governor, so every
//           governor asks, and the state is the machine's (~/.config/ghostfleet/disk), not a
//           fleet's or a profile's: the first governor to see the space go under the limit files
//           one need-you row with one lead, and fleet-serve sends the owner one push from the same
//           state. Said again only after the space came back with a margin and went again, or after
//           it fell to half of what the last warning said.
//   fits    would one more checkout of this repo fit? fleet-spawn asks before it creates anything.
//
// WHAT COULD GO IS fleet-clean'S ANSWER (`fleet-clean --list`), never a third opinion about what is
// finished. This only takes away from it: a name in a warning is read by somebody short of space
// and in a hurry, so a worktree is named when nothing in it could be lost. Out go the ones git has
// locked, the ones an asleep session will wake in, and the ones holding a commit that no remote,
// integration branch or closed pull request has (fleet-clean calls a branch finished once its PR
// merged, and a commit made there afterwards is still only here).
//
// NOTHING HERE DELETES, STOPS OR FETCHES ANYTHING.
//
// FREE SPACE IS fs.statfsSync ON THE CHECKOUT'S OWN PATH: `df` and `stat` print differently on
// macOS and Linux, and on macOS `/` is the sealed system volume, not the one the work is on.
//
//   node lib/disk.mjs tick --sock <socket> --dir <fleet dir> [--bin <dir>] [--dry-run]
//   node lib/disk.mjs open                     the warning that is open now, one line; exit 1 if none
//   node lib/disk.mjs fits --repo <checkout> --at <dir> --name <session> --sock <socket>
//                                              exit 3 and the refusal on stdout when it would not fit
//
// Node builtins only: ghostfleet is a zero-dependency package.
import { isMain } from './is-main.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projects, fleetDirFor } from './projects.mjs';
import { forms, inside, listPanes } from './occupants.mjs';

export const GB = 1e9;
export const WARN_GB = 10;            // the default limit
export const MARGIN = 1.2;            // back above the limit by this much is "there is room again"
export const ROOM = GB;               // what a new checkout needs beyond its own files
export const MOST = 5;                // things a warning names
// The inbox's session column for a row that is the machine's. A session name holds no parenthesis,
// so this can never be one's (bin/fleet-inbox reads it).
export const WHO = '(disk)';

// ── settings and state ───────────────────────────────────────────────────────
const cfg = () => path.join(os.homedir(), '.config', 'ghostfleet');
export const stateDir = () => path.join(cfg(), 'disk');
export const limitFile = () => path.join(cfg(), 'disk.warn-gb');
// Gigabytes, one number in the file. 0 is off; a file that is missing or not a number is the default.
export function limitBytes() {
  let v = '';
  try { v = fs.readFileSync(limitFile(), 'utf8').trim(); } catch {}
  return (/^\d+(\.\d+)?$/.test(v) ? Number(v) : WARN_GB) * GB;
}
const stateFile = () => path.join(stateDir(), 'state.json');
export function readState() {
  try { const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); return Array.isArray(s?.open) ? s.open.filter(e => e && Array.isArray(e.roots) && Array.isArray(e.items)) : []; }
  catch { return []; }
}
function writeState(open) {
  const f = stateFile(), tmp = `${f}.${process.pid}`;
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify({ open }, null, 1) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, f);
}
// One tick at a time on the machine, and its pid in the lock: measuring takes minutes, and a tick
// killed in the middle must not keep the next one out.
function lock() {
  const f = path.join(stateDir(), 'lock');
  const take = () => { try { fs.writeFileSync(f, String(process.pid), { flag: 'wx' }); return true; } catch (e) { if (e.code !== 'EEXIST') throw e; return false; } };
  fs.mkdirSync(stateDir(), { recursive: true });
  if (!take()) {
    let alive = false;
    try {
      const pid = Number(fs.readFileSync(f, 'utf8'));
      if (pid > 0) try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
      if (alive && Date.now() - fs.statSync(f).mtimeMs > 15 * 60e3) alive = false;       // the pid is somebody else's by now
      if (!alive) fs.unlinkSync(f);
    } catch {}
    if (alive || !take()) return null;
  }
  return () => { try { fs.unlinkSync(f); } catch {} };
}

// ── free space ───────────────────────────────────────────────────────────────
const near = (p) => { let a = path.resolve(p); while (!fs.existsSync(a) && path.dirname(a) !== a) a = path.dirname(a); return a; };
// CLAUDE_FLEET_DISK_FREE is for tests: a number of bytes, or a file holding one.
export function freeOn(p, env = process.env) {
  const fake = env.CLAUDE_FLEET_DISK_FREE;
  if (fake) {
    let v = fake;
    if (!/^\d+$/.test(v)) try { v = fs.readFileSync(fake, 'utf8').trim(); } catch { return null; }
    return /^\d+$/.test(v) ? { free: Number(v), total: 1e12 } : null;
  }
  try { const s = fs.statfsSync(near(p)); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; }
  catch { return null; }               // no statfs in this node (before 18.15), or no such mount: not known
}
function mountOf(p, dev) {
  for (let a = p; ; a = path.dirname(a)) {
    const up = path.dirname(a);
    let d; try { d = fs.statSync(up).dev; } catch { return a; }
    if (up === a || d !== dev) return a;
  }
}
// The distinct volumes under these folders. Volumes that share one pool (two APFS volumes of a
// container, two btrfs subvolumes) have a device number each and run out together: the same size
// with the same space left is one. `roots` is what names a volume from one run to the next: a
// device number can change at a reboot.
export function volumes(paths) {
  const by = new Map();
  for (const p of paths) {
    let dev; try { dev = fs.statSync(p).dev; } catch { continue; }                  // not there: no volume to speak for
    const v = by.get(dev) || by.set(dev, { devs: [dev], roots: [], at: p }).get(dev);
    const r = mountOf(fs.realpathSync(p), dev);
    if (!v.roots.includes(r)) v.roots.push(r);
  }
  const out = [];
  for (const v of by.values()) {
    const s = freeOn(v.at) || { free: null, total: null };
    const twin = s.free === null ? null : out.find(o => o.total === s.total && Math.abs(o.free - s.free) < s.total / 1000);
    if (twin) { twin.devs.push(...v.devs); twin.roots.push(...v.roots.filter(r => !twin.roots.includes(r))); }
    else out.push({ ...v, ...s });
  }
  return out;
}

// ── to warn or not ───────────────────────────────────────────────────────────
// open: the warnings still open. Returns the ones that stay, the ones that are over and the volumes
// a new warning is due for. A volume that could not be read says nothing either way.
export function decide(open, vols, limit) {
  const keep = [], over = [], due = [];
  for (const v of vols) {
    const e = open.find(o => o.roots.some(r => v.roots.includes(r)));
    if (v.free === null) { if (e) keep.push(e); continue; }
    if (e && v.free >= limit * MARGIN) { over.push({ ...e, free: v.free }); continue; }
    if (e && !(v.free < e.free && v.free <= e.free / 2)) { keep.push(e); continue; }
    if (e || v.free < limit) due.push(v);
  }
  return { keep, over, due };
}

// ── what could go ────────────────────────────────────────────────────────────
const HERE = path.dirname(fileURLToPath(import.meta.url));
function sh(cmd, args, { cwd, env = process.env, timeout = 15000 } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, timeout, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
  return { ok: r.status === 0, out: r.stdout || '', late: r.error?.code === 'ETIMEDOUT' };
}
const git = (dir, ...a) => sh('git', ['-C', dir, ...a]);
const count = (dir, ...a) => { const r = git(dir, 'rev-list', '--count', ...a); return r.ok ? Number(r.out) : null; };

// A project's folder is a repo, or holds several clones side by side.
function reposOf(p) {
  if (fs.existsSync(path.join(p, '.git'))) return [p];
  let kids = [];
  try { kids = fs.readdirSync(p, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(p, d.name)).filter(d => fs.existsSync(path.join(d, '.git'))); } catch {}
  if (kids.length) return kids;
  const r = git(p, 'rev-parse', '--show-toplevel');
  return r.ok ? [r.out.trim()] : [];
}
// Where every asleep session will wake: column 3 of its marker, in every profile's fleet dir.
function asleepIn(dirs) {
  const out = [];
  for (const d of dirs) {
    let names = []; try { names = fs.readdirSync(d); } catch {}
    for (const f of names) if (f.endsWith('.asleep'))
      try { const c = fs.readFileSync(path.join(d, f), 'utf8').split('\n')[0].split('\t')[2]; if (c) out.push(...forms(c)); } catch {}
  }
  return out;
}
// The newest closed or merged pull request of each branch, with the commit it ended on. One call a
// repo, and only when a warning is due: fleet-merged's cache holds neither closed ones nor commits.
function closedPrs(repo) {
  const url = git(repo, 'remote', 'get-url', 'origin').out.trim();
  const slug = url.replace(/^git@[^:]+:/, '').replace(/^https?:\/\/[^/]+\//, '').replace(/\.git$/, '');
  const by = new Map();
  if (!/^[^/\s]+\/[^/\s]+$/.test(slug)) return by;
  const r = sh('gh', ['pr', 'list', '--repo', slug, '--state', 'closed', '--limit', '300', '--json', 'headRefName,number,state,headRefOid']);
  try { for (const p of JSON.parse(r.out)) if (p.headRefName && !by.has(p.headRefName)) by.set(p.headRefName, { n: Number(p.number), state: p.state, head: p.headRefOid }); } catch {}
  return by;
}
// One worktree fleet-clean would remove: is there nothing in it to lose, and is its work over
// (`first`) or only pushed? null is "not named".
function judge(repo, main, { wt, br, why }, prs) {
  const head = git(wt, 'rev-parse', 'HEAD').out.trim();
  if (!head) return null;
  const refs = [`refs/remotes/origin/${main}`, `refs/heads/${main}`].filter(r => git(repo, 'show-ref', '--verify', '--quiet', r).ok);
  const pr = prs.get(br);
  const ended = !!pr?.head && (pr.head === head || git(wt, 'merge-base', '--is-ancestor', head, pr.head).ok);
  if (ended) return pr.state === 'MERGED' ? { first: true, state: 'merged', pr: pr.n, why: `PR #${pr.n} merged` } : { first: true, state: 'closed', pr: pr.n, why: `PR #${pr.n} closed` };
  if (refs.length && count(wt, head, '--not', ...refs) === 0) return { first: true, state: 'nothing', why: `nothing beyond ${main}` };
  if (count(wt, head, '--not', '--remotes', ...refs) !== 0) return null;               // a commit only this machine has, or git could not say
  if (why === 'PR merged' && !pr) return { first: true, state: 'merged', why: 'PR merged' };
  return pr ? { first: false, state: 'since', pr: pr.n, why: `pushed since PR #${pr.n}` } : { first: false, state: 'pushed', why: 'pushed, not merged' };
}
function worktrees({ list, devs, bin, until }) {
  const out = [], seen = new Set();
  const asleep = asleepIn(new Set([...list.map(fleetDirFor), ...(process.env.CLAUDE_FLEET_DIR ? [process.env.CLAUDE_FLEET_DIR] : [])]));
  for (const p of list) for (const repo of reposOf(p.path)) {
    if (Date.now() > until) return out;
    const c = git(repo, 'rev-parse', '--git-common-dir');
    if (!c.ok) continue;
    let common; try { common = fs.realpathSync(path.resolve(repo, c.out.trim())); } catch { continue; }
    if (seen.has(common)) continue;
    seen.add(common);
    let linked = []; try { linked = fs.readdirSync(path.join(common, 'worktrees')); } catch {}
    if (!linked.length) continue;
    const env = { ...process.env, CLAUDE_CONFIG_DIR: p.cfg, CLAUDE_FLEET_DIR: fleetDirFor(p), CLAUDE_FLEET_SOCK: p.sock };
    delete env.TMUX; delete env.TMUX_PANE;
    // What it printed before a timeout is still its answer, one whole line at a time.
    const said = sh('nice', ['-n', '19', path.join(bin, 'fleet-clean'), '-s', p.sock, '--list'], { cwd: repo, env, timeout: Math.min(120e3, Math.max(1000, until - Date.now())) });
    const rows = said.out.split('\n').slice(0, -1).map(l => l.split('\t')).filter(r => r.length === 3).map(([wt, br, why]) => ({ wt, br, why }));
    if (!rows.length) continue;
    const locked = new Set();
    let cur = '';
    for (const l of git(repo, 'worktree', 'list', '--porcelain').out.split('\n')) { if (l.startsWith('worktree ')) cur = l.slice(9); else if (/^locked\b/.test(l)) locked.add(cur); }
    const main = git(repo, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD').out.trim().replace(/^origin\//, '') || 'main';
    const prs = closedPrs(repo);
    for (const r of rows) {
      let dev; try { dev = fs.statSync(r.wt).dev; } catch { continue; }
      const ts = forms(r.wt);
      if (!devs.includes(dev) || locked.has(r.wt) || asleep.some(a => inside(a, ts))) continue;
      const v = judge(repo, main, r, prs);
      if (v) out.push({ kind: 'worktree', head: git(r.wt, 'rev-parse', 'HEAD').out.trim(), project: p.name, sock: p.sock, name: path.basename(r.wt), branch: r.br, path: r.wt, ts, ...v, bytes: null });
    }
  }
  return out;
}
// What an open warning named, less what has been taken up since: a folder handed to a new session,
// or with a change or a commit in it that was not there. The governor asks, once a minute and only
// while a warning is open, and what goes off the list stays off until the next one is measured.
function stillFree(items, list) {
  if (!items.length) return items;
  const at = [...asleepIn(new Set(list.map(fleetDirFor))), ...listPanes().flatMap(p => forms(p.path))];
  return items.filter((i) => {
    const ts = forms(i.path), s = git(i.path, 'status', '--porcelain');
    return !(fs.existsSync(i.path) && (at.some(a => inside(a, ts)) || !s.ok || s.out || git(i.path, 'rev-parse', 'HEAD').out.trim() !== i.head));
  });
}
// A warning with some of what it named gone: out of its count too, and out of its fleet's (`counts`,
// so that one shown only some of the projects is told only of theirs).
function without(e, items) {
  const counts = { ...e.counts };
  for (const i of e.items) if (!items.includes(i) && counts[i.sock]) counts[i.sock]--;
  return { ...e, items, counts, total: Math.max(items.length, (e.total || 0) - (e.items.length - items.length)) };
}
// Docker prints sizes, in decimal units: "1.2GB", "512MB (virtual 1.1GB)", "0B", "N/A".
export function dockerBytes(s) {
  const m = /^\s*([\d.]+)\s*([kKMGT]?)B/.exec(String(s || ''));
  return m ? Math.round(Number(m[1]) * { '': 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[m[2]]) : null;
}
// The containers and volumes of the worktrees above: a compose folder label or a bind mount inside
// one is what ties a container to it, and a volume goes with the containers that mount it when no
// other container does. No docker, or none running, is no answer and no error.
function stacks(trees, devs) {
  if (!trees.length) return [];
  const root = sh('docker', ['info', '--format', '{{.DockerRootDir}}'], { timeout: 10000 });
  if (!root.ok) return [];
  try { if (!devs.includes(fs.statSync(root.out.trim()).dev)) return []; } catch {}     // docker keeps them on another disk; a folder that is not here is inside its VM
  const ids = sh('docker', ['ps', '-aq', '--no-trunc'], { timeout: 10000 });
  const all = ids.out.split('\n').filter(Boolean);
  if (!ids.ok || !all.length) return [];
  let info; try { info = JSON.parse(sh('docker', ['inspect', ...all], { timeout: 10000 }).out); } catch { return []; }
  const cs = info.filter(c => c?.Id).map(c => {
    const at = [c.Config?.Labels?.['com.docker.compose.project.working_dir'], ...(c.Mounts || []).filter(m => m.Type === 'bind').map(m => m.Source)]
      .filter(Boolean).flatMap(p => forms(String(p).replace(/^\/host_mnt(?=\/)/, '')));      // Docker Desktop's name for the host's root
    return { id: String(c.Id), tree: trees.find(t => at.some(a => inside(a, t.ts))), vols: (c.Mounts || []).filter(m => m.Type === 'volume' && m.Name).map(m => m.Name) };
  });
  if (!cs.some(c => c.tree)) return [];
  let df = null; try { df = JSON.parse(sh('docker', ['system', 'df', '-v', '--format', '{{json .}}'], { timeout: 30000 }).out); } catch {}
  const size = (rows, hit) => { const r = (rows || []).find(hit); return r ? dockerBytes(r.Size) : null; };
  const out = [];
  for (const t of trees) {
    const mine = cs.filter(c => c.tree === t);
    if (!mine.length) continue;
    const vols = [...new Set(mine.flatMap(c => c.vols))].filter(v => !cs.some(c => c.tree !== t && c.vols.includes(v)));
    const parts = [...mine.map(c => size(df?.Containers, r => r.ID && c.id.startsWith(r.ID))), ...vols.map(v => size(df?.Volumes, r => r.Name === v))];
    out.push({ kind: 'docker', project: t.project, sock: t.sock, name: t.name, path: t.path, head: t.head, first: t.first, state: t.state, ...(t.pr ? { pr: t.pr } : {}), why: t.why, containers: mine.length, volumes: vols.length,
               bytes: parts.includes(null) ? null : parts.reduce((a, b) => a + b, 0) });
  }
  return out;
}
// `du`, one at a time at the lowest priority, inside a limit each and a limit for all of them. One
// that did not finish has no size: a 0 would sort it last and say it frees nothing.
function measure(items, each, until) {
  for (const i of items) {
    const left = Math.min(each, until - Date.now());
    if (left < 100) return;
    const r = sh('nice', ['-n', '19', 'du', '-sk', i.path], { timeout: left });
    const kb = /^\s*(\d+)/.exec(r.out);
    if (!r.late && kb) i.bytes = Number(kb[1]) * 1024;
  }
}
// The largest things that could go, the ones whose work is over first. `total` counts what was
// found, named or not.
export function reclaimable({ list = projects(), devs, bin = path.join(HERE, '..', 'bin'), env = process.env } = {}) {
  const each = (Number(env.CLAUDE_FLEET_DISK_DU_S) || 20) * 1000;
  const trees = worktrees({ list, devs, bin, until: Date.now() + 5 * 60e3 });
  const all = [...trees, ...stacks(trees, devs)];
  const until = Date.now() + 6 * each, first = trees.filter(t => t.first);
  measure(first, each, until);
  if (all.filter(i => i.first).length < MOST) measure(trees.filter(t => !t.first), each, until);
  all.sort((a, b) => Number(b.first) - Number(a.first) || (b.bytes ?? -1) - (a.bytes ?? -1) || a.path.localeCompare(b.path));
  const counts = {};
  for (const i of all) counts[i.sock] = (counts[i.sock] || 0) + 1;
  return { total: all.length, counts, items: all.slice(0, MOST).map(({ ts, first: _, ...i }) => i), all };
}

// ── the words ────────────────────────────────────────────────────────────────
export function size(b) {
  if (b === null || b === undefined) return 'not measured';
  if (b >= 9.95 * GB) return `${Math.round(b / GB)} GB`;
  if (b >= 0.9995 * GB) return `${(b / GB).toFixed(1).replace(/\.0$/, '')} GB`;
  return b < 1e6 ? 'under 1 MB' : `${Math.round(b / 1e6)} MB`;
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const itemName = (i) => (i.kind === 'docker'
  ? `${plural(i.containers, 'container')}${i.volumes ? ` and ${plural(i.volumes, 'volume')}` : ''} of ${i.project}/${i.name}`
  : `${i.project}/${i.name}`);
export const itemText = (i) => `${itemName(i)} ${i.bytes === null ? '(not measured, ' : `${size(i.bytes)} (`}${i.why})`;
export function rowText(e) {
  const what = e.items.length
    ? `Could go, largest first: ${e.items.map(itemText).join('; ')}${e.total > e.items.length ? `; and ${e.total - e.items.length} more` : ''}.`
    : 'No finished worktree was found to remove.';
  return `the disk is filling up: ${size(e.free)} free, and the warning is at ${size(e.limit)}. ${what}`;
}

// ── who hears it ─────────────────────────────────────────────────────────────
// ONE lead: of the fleet with the most to free, if it is up; otherwise of the fleet whose governor
// saw it, and failing that of the first fleet with a lead up. With none up it waits in the inbox
// of the fleet that saw it.
function leadFor(all, { sock, dir, list }) {
  const up = (s) => sh('tmux', ['-u', '-L', s, 'has-session', '-t', '=master'], { timeout: 5000 }).ok;
  const sum = new Map();
  for (const i of all) sum.set(i.sock, (sum.get(i.sock) || 0) + (i.bytes || 0));
  const order = [...[...sum].sort((a, b) => b[1] - a[1]).map(([s]) => s), sock, ...list.map(p => p.sock)];
  const s = [...new Set(order)].find(up) || sock;
  const p = list.find(x => x.sock === s);
  return { sock: s, dir: s === sock || !p ? dir : fleetDirFor(p) };
}

export function tick({ sock, dir, bin, dryRun = false, now = Date.now() }) {
  const limit = limitBytes(), said = [];
  if (!limit) { if (!dryRun && readState().length) writeState([]); return said; }
  const release = dryRun ? () => {} : lock();
  if (!release) return said;
  try {
    const list = projects(), was = readState();
    let { keep: open, over, due } = decide(was, volumes(list.map(p => p.path)), limit);
    for (const e of over) said.push(`${size(e.free)} free again, the low-disk warning is over`);
    let less = false;
    open = open.map((e) => { const items = stillFree(e.items, list); if (items.length === e.items.length) return e; less = true; return without(e, items); });
    if (!dryRun && (less || open.length + due.length !== was.length)) writeState([...open, ...was.filter(e => due.some(v => v.roots.some(r => e.roots.includes(r))))]);
    for (const v of due) {
      const found = reclaimable({ list, devs: v.devs, bin });
      const to = leadFor(found.all, { sock, dir, list });
      const e = { key: `${v.roots[0]}@${now}`, roots: v.roots, dir: v.at, free: v.free, limit, at: Math.floor(now / 1000), items: found.items, total: found.total, counts: found.counts, lead: to.sock };
      said.push(`${dryRun ? 'would tell' : 'told'} the lead of ${to.sock}: ${rowText(e)}`);
      if (dryRun) continue;
      // The state first: a tick that dies between the two loses one row, and the other way round
      // the next governor would file it again.
      open = [...open.filter(o => !o.roots.some(r => v.roots.includes(r))), e];
      writeState(open);
      fs.mkdirSync(to.dir, { recursive: true });
      fs.appendFileSync(path.join(to.dir, `${to.sock}.inbox`), `${e.at}\t${WHO}\tneed-you\t${rowText(e).replace(/[\t\n\x1f]/g, ' ')}\n`);
    }
  } finally { release(); }
  return said;
}

// The warnings open now, read against the space there is now: one is over the moment there is room
// again, whether or not a governor has run since, and a worktree somebody removed is not offered.
export function openNow() {
  const limit = limitBytes();
  if (!limit) return [];
  return readState().flatMap((e) => {
    const s = freeOn(e.dir || e.roots[0]);          // the checkout's own path: on macOS its root can read as `/`
    if (s && s.free >= limit * MARGIN) return [];
    return [{ ...without(e, e.items.filter(i => fs.existsSync(i.path))), free: s ? s.free : e.free, limit }];
  });
}

// ── would one more checkout fit ──────────────────────────────────────────────
// Its tracked files as they are on disk in the main checkout, plus room to work in. node_modules is
// linked, not copied (bin/fleet-spawn), so it is not counted. null when it cannot be known: a
// spawn is not refused on a guess.
export function fits({ repo, at }) {
  const s = freeOn(at);
  const ls = sh('git', ['-C', repo, 'ls-files', '-z'], { timeout: 30000 });
  if (!s || !ls.ok) return null;
  let files = 0;
  for (const f of new Set(ls.out.split('\0'))) if (f) try { const st = fs.lstatSync(path.join(repo, f)); if (!st.isDirectory()) files += st.blocks * 512; } catch {}
  return { ok: s.free >= files + ROOM, free: s.free, files, need: files + ROOM };
}
// The fix is in the first lines: the grid's form shows only the opening of a refusal.
export const fullText = (f, { repo, name, sock }) => [
  `fleet-spawn: not enough disk space for a new worktree: ${size(f.free)} free, ${size(f.need)} needed (${size(f.files)} of files, plus ${size(ROOM)} to work in).`,
  `  See what can go:  cd ${repo} && fleet-clean -s ${sock}   (a dry run: it removes nothing without --go)`,
  `  Start it anyway:  fleet-spawn ${name} --ignore-disk`,
  '  Nothing was created.'].join('\n');

if (isMain(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k) => { const i = rest.indexOf(`--${k}`); return i < 0 ? '' : rest[i + 1] || ''; };
  if (cmd === 'tick' && opt('sock') && opt('dir')) {
    for (const l of tick({ sock: opt('sock'), dir: opt('dir'), bin: opt('bin') || undefined, dryRun: rest.includes('--dry-run') })) console.log(l);
  } else if (cmd === 'open') {
    const now = openNow();
    for (const e of now) console.log(rowText(e));
    process.exitCode = now.length ? 0 : 1;
  } else if (cmd === 'fits' && opt('repo') && opt('at')) {
    const f = fits({ repo: opt('repo'), at: opt('at') });
    if (f && !f.ok) { console.log(fullText(f, { repo: opt('repo'), name: opt('name') || '<name>', sock: opt('sock') || '<socket>' })); process.exitCode = 3; }
  } else {
    process.stderr.write('usage: disk.mjs tick --sock <socket> --dir <fleet dir> [--bin <dir>] [--dry-run] | open | fits --repo <checkout> --at <dir> [--name <session>] [--sock <socket>]\n');
    process.exit(2);
  }
}
