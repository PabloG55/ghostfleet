// lib/finished.mjs — the facts "is this work over" is decided from, each read in one place.
//
// bin/fleet-clean owns the decision and asks here for the two things git alone cannot tell it;
// lib/retire.mjs (`fleet-clean --finished`) and lib/disk.mjs (what a low-disk warning names) read
// the same facts from the same functions, so none of the three can hold its own opinion.
//
// A MERGED PULL REQUEST IS A FACT ABOUT COMMITS, NOT ABOUT A BRANCH NAME. A squash merge puts one
// new commit on the integration branch and deletes the branch on the remote, so from that moment
// the finished commits are on no remote at all, exactly like a commit made afterwards that only
// this machine has. The name says "merged" for both. What separates them is the commit the pull
// request ended on, which only GitHub knows: everything up to it is merged, everything past it is
// here and nowhere else.
//
// A SLEEPING SESSION HAS NO PANE AND NO PROCESS, so lib/occupants.mjs cannot see it. Its marker is
// all there is of it: <fleet dir>/<socket>.<session>.asleep, whose third column is the folder it
// wakes in. Every profile has its own fleet dir, and all of them are read, the set lib/projects.mjs
// gives every other cross-profile reader.
//
// NOT KNOWN IS NOT "NO". A marker that cannot be read could name any tree, and a GitHub that does
// not answer has not said that anything merged. Both come back as such, and the caller keeps.
//
//   node lib/finished.mjs gate --dir <fleet dir> --repo <checkout> --main <branch> [--ask]
//       stdin: <worktree>\t<branch>\t<1 when fleet-merged lists the branch>, one per line
//       stdout: <worktree>\t<kind>\t<text>, at most one line of each kind for a worktree
//         keep   stays whatever its work looks like (somebody wakes there, or that is not known)
//         after  its work is not all merged, or that could not be told
//         done   its pull request merged with everything that is here in it
//         pushed no pull request says so, but every commit is on a remote branch (--ask only)
//       --ask: these worktrees were named, not swept, so GitHub is asked about each branch even
//       when the cached list does not have it.
//       exit 0; anything else is "could not check", and the caller keeps everything.
//
// Node builtins only: ghostfleet is a zero-dependency package.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { projects } from './projects.mjs';
import { profileDirs } from './fleet-scan.mjs';
import { forms, inside } from './occupants.mjs';

export function sh(cmd, args, { cwd, env = process.env, timeout = 15000, killSignal = 'SIGTERM' } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, timeout, killSignal, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  return { ok: r.status === 0, status: r.status, out: r.stdout || '', err: r.stderr || '', late: r.error?.code === 'ETIMEDOUT', missing: r.error?.code === 'ENOENT' };
}
export const git = (dir, ...a) => sh('git', ['-C', dir, ...a]);
// How many commits, or null when git could not say.
export const count = (dir, ...a) => { const r = git(dir, 'rev-list', '--count', ...a); return r.ok ? Number(r.out) : null; };
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ── who is asleep, and where they wake ───────────────────────────────────────
// { asleep: [{ sock, slot, dir, at }], unread: [paths] }. `at` is every spelling of the folder.
// A fleet dir that is not there has nobody in it; one that cannot be listed might.
export function sleepers(dirs) {
  const asleep = [], unread = [];
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch (e) { if (e.code !== 'ENOENT') unread.push(d); continue; }
    for (const f of names) {
      if (!f.endsWith('.asleep')) continue;
      const p = path.join(d, f), who = f.slice(0, -'.asleep'.length), cut = who.lastIndexOf('.');
      // One listed and then not there is a session that woke in between: its pane is somebody
      // else's question, asked before this one, so here it is only "not known".
      let cols; try { cols = fs.readFileSync(p, 'utf8').split('\n')[0].split('\t'); } catch { unread.push(p); continue; }
      let cwd = cols[2] || '';
      if (!cwd) try { cwd = JSON.parse(fs.readFileSync(path.join(d, `${cols[1]}.json`), 'utf8')).cwd || ''; } catch {}
      if (cut < 1 || !cwd) { unread.push(p); continue; }
      asleep.push({ sock: who.slice(0, cut), slot: who.slice(cut + 1), dir: d, at: forms(cwd) });
    }
  }
  return { asleep, unread };
}
export const everyFleetDir = (own) => profileDirs(own, projects());
export const sleeperText = (s) => `session '${s.slot}' of fleet ${s.sock} is asleep and wakes here`;
export const unreadText = (unread) => `could not read who is asleep: ${unread[0]}${unread.length > 1 ? ` (and ${unread.length - 1} more)` : ''}`;

// ── what GitHub says about a branch ──────────────────────────────────────────
const FIELDS = 'headRefName,number,state,headRefOid';
// Bounded, and with a signal it cannot ignore: node waits for a child that outlives its timeout.
const gh = (args, cwd) => { const s = Number(process.env.CLAUDE_FLEET_GH_TIMEOUT); return sh('gh', args, { cwd, timeout: (s > 0 ? s : 15) * 1000, killSignal: 'SIGKILL' }); };
// The pull requests in gh's answer, newest first as gh lists them, or null when it gave none that
// can be read: a failure, a timeout, no gh.
function prsIn(r) {
  if (!r.ok) return null;
  let rows; try { rows = JSON.parse(r.out); } catch { return null; }
  if (!Array.isArray(rows)) return null;
  return rows.filter(p => p?.headRefName && Number(p.number) > 0).map(p => ({ branch: p.headRefName, n: Number(p.number), state: String(p.state || ''), head: String(p.headRefOid || '') }));
}
// owner/name of origin. The remote as it is configured, when the resolved one is no GitHub address
// (a mirror set with insteadOf).
export function slugOf(repo) {
  for (const a of [['remote', 'get-url', 'origin'], ['config', '--get', 'remote.origin.url']]) {
    const s = git(repo, ...a).out.trim().replace(/^git@[^:]+:/, '').replace(/^ssh:\/\/[^/]+\//, '').replace(/^https?:\/\/[^/]+\//, '').replace(/\.git$/, '');
    if (/^[^/\s]+\/[^/\s]+$/.test(s)) return s;
  }
  return '';
}
// Every closed or merged one of the repo's latest 300, in one call. fleet-merged's cache has the
// branch names and neither the commits nor the ones closed without merging.
export function closedPrs(repo) {
  const slug = slugOf(repo);
  return slug ? prsIn(gh(['pr', 'list', '--repo', slug, '--state', 'closed', '--limit', '300', '--json', FIELDS])) : null;
}
// Every one a branch ever had, whatever its state. Asked from inside the worktree, so gh picks the
// repository the way it does for whoever works there. gh matches the branch name and a fork can use
// the same one, which is why every answer is compared by commit before it is believed.
export function branchPrs(wt, branch) {
  const all = prsIn(gh(['pr', 'list', '--head', branch, '--state', 'all', '--limit', '50', '--json', FIELDS], wt));
  return all && all.filter(p => p.branch === branch);
}
function prCommits(wt, n) {
  const r = gh(['pr', 'view', String(n), '--json', 'commits'], wt);
  try { return JSON.parse(r.out).commits.map(c => String(c.oid || '')).filter(Boolean); } catch { return []; }
}

// ── which commits are where ──────────────────────────────────────────────────
export const mainRefs = (repo, main) => [`refs/remotes/origin/${main}`, `refs/heads/${main}`].filter(r => git(repo, 'show-ref', '--verify', '--quiet', r).ok);
// The commits of HEAD that are not in `not`, or null when git could not say.
export function commitsPast(wt, ...not) {
  const r = git(wt, 'rev-list', 'HEAD', ...(not.length ? ['--not', ...not] : []));
  return r.ok ? r.out.split('\n').filter(Boolean) : null;
}
// ...less the ones that were in these pull requests. The commit a pull request ended on may not be
// in this clone (somebody else pushed the last one): then GitHub is asked for its commits.
export function pastPrs(wt, commits, prs) {
  let left = commits;
  for (const p of prs) {
    if (!left.length) break;
    if (/^[0-9a-f]{40,64}$/.test(p.head) && git(wt, 'cat-file', '-e', `${p.head}^{commit}`).ok) {
      const r = git(wt, 'rev-list', 'HEAD', '--not', p.head);
      if (!r.ok) return null;
      const past = new Set(r.out.split('\n'));
      left = left.filter(c => past.has(c));
    } else { const its = new Set(prCommits(wt, p.n)); left = left.filter(c => !its.has(c)); }
  }
  return left;
}

// ── is the work of one worktree over ─────────────────────────────────────────
// How many commits were made on this branch, in this clone, since it was last created or pointed
// somewhere else: the one thing that tells a branch whose work landed from one that never had any.
// Both have nothing beyond the integration branch, and a worker still waiting for its first answer
// looks exactly like the second.
function madeHere(wt, br) {
  const r = git(wt, 'log', '-g', '--format=%gs', `refs/heads/${br}`, '--');
  let n = 0;
  for (const s of r.ok ? r.out.split('\n') : []) {
    if (/^(branch: (Created|Reset)|reset: moving to (?!HEAD$))/.test(s)) break;
    // Only what makes a commit. A pull or a merge that fast-forwards is somebody else's work
    // arriving, and a worker that only did that has made nothing.
    if (/^(commit|cherry-pick|revert|am)\b/.test(s)) n++;
  }
  return n;
}
// { over: 'yes' | 'nothing' | 'no', why }, for `fleet-clean --finished`. Stricter than the plain
// sweep, which asks whether anything would be LOST: work that is pushed and not merged is safe to
// take off this disk and is not finished.
//   prs     what GitHub says the branch has (branchPrs), or null when it did not say. Then git
//           alone decides, and `why` says so: it can see work that landed as it was, and cannot
//           see a squash, which is kept.
//   origin  () => true once origin's branches were read again just now. Asked only for a pull
//           request closed without merging, whose commits must still be somewhere.
export function workOver(wt, br, { repo, main, prs, origin }) {
  const no = (why) => ({ over: 'no', why }), yes = (why) => ({ over: 'yes', why });
  if (br === '(detached)') return no('it is on no branch, so nothing says what its work became');
  const head = git(wt, 'rev-parse', 'HEAD').out.trim(), [into] = mainRefs(repo, main);
  const past = into && commitsPast(wt, into), here = commitsPast(wt, '--remotes');
  if (!head || !past || !here) return no(`git could not say which of its commits are in ${main}`);
  const open = prs?.find(p => !['MERGED', 'CLOSED'].includes(p.state));
  if (open) return no(`PR #${open.n} is open`);
  const merged = (prs || []).filter(p => p.state === 'MERGED'), closed = (prs || []).filter(p => p.state === 'CLOSED');
  const at = (l) => l.find(p => p.head === head) || l[0], made = madeHere(wt, br);
  const alone = prs ? '' : ' (GitHub could not be asked; this is git alone)';
  if (!past.length) {
    // Nothing beyond the integration branch. A pull request of this NAME is not evidence by itself:
    // the name may be an earlier worker's.
    if (merged.length && (made || at(merged).head === head)) return yes(`PR #${at(merged).n} merged`);
    if (made || (closed.length && at(closed).head === head)) return yes(`all of its work is in ${main}${alone}`);
    const was = [...merged, ...closed][0];
    return { over: 'nothing', why: `no commits of its own${was ? `, and PR #${was.n} of that branch name ended on another commit` : prs ? ' and no PR' : alone}` };
  }
  const rest = pastPrs(wt, past, merged);
  const left = rest && pastPrs(wt, rest, closed);
  if (!left) return no(`git could not say which commits came after PR #${at([...merged, ...closed]).n}`);
  const local = left.filter(c => here.includes(c)).length;
  const where = local === left.length ? ` exist${local === 1 ? 's' : ''} only on this machine` : local ? ` (${local} only on this machine)` : '';
  if (left.length) {
    const p = [...merged, ...closed].sort((a, b) => b.n - a.n)[0];
    if (!p) return no(`${plural(left.length, 'commit')} not in ${main}${local ? `, ${local === left.length ? '' : `${local} of them `}only on this machine` : ''}, and no PR${alone}`);
    return no(`PR #${p.n} ${p.state === 'MERGED' ? 'merged' : 'was closed'}, but ${plural(left.length, 'commit')} made after it${where || ` ${left.length === 1 ? 'is' : 'are'} not in ${main}`}`);
  }
  if (!rest.length) return yes(`PR #${at(merged).n} merged`);
  const n = at(closed).n;
  if (!origin()) return no(`PR #${n} was closed without merging, and whether its commits are still on the remote could not be checked`);
  const lost = commitsPast(wt, '--remotes=origin');
  if (!lost) return no(`PR #${n} was closed without merging, and git could not say where its commits are`);
  if (lost.length) return no(`PR #${n} was closed without merging, and ${plural(lost.length, 'commit')} ${lost.length === 1 ? 'is' : 'are'} on no branch of the remote`);
  return yes(`PR #${n} was closed without merging, and every commit is still on the remote`);
}

// One worktree fleet-merged called merged, or that was named: what git alone would get wrong.
// [kind, text], or null for "nothing to add", which leaves it to fleet-clean's own git checks.
function mergedOrNot({ wt, br, merged }, { repo, main, ask, closed }) {
  if (br === '(detached)') return null;
  const here = commitsPast(wt, '--remotes', ...mainRefs(repo, main));
  if (here && !here.length) return merged ? ['done', 'PR merged'] : ask && commitsPast(wt, '--remotes')?.length === 0 ? ['pushed', 'every commit is on the remote'] : null;
  let prs = null;
  if (!ask) prs = (closed() || []).filter(p => p.branch === br && p.state === 'MERGED');
  if (!prs?.length) prs = branchPrs(wt, br);
  if (!prs) return merged ? ['after', 'its PR merged, but GitHub could not say which commit it ended on'] : null;
  prs = prs.filter(p => p.state === 'MERGED');
  if (!prs.length) return merged ? ['after', 'its PR merged, but GitHub could not say which commit it ended on'] : null;
  const left = here && pastPrs(wt, here, prs);
  if (!left) return ['after', `PR #${prs[0].n} merged, but git could not say which commits came after it`];
  if (!left.length) return ['done', 'PR merged'];
  return ['after', `PR #${prs[0].n} merged, but ${plural(left.length, 'commit')} made after it exist${left.length === 1 ? 's' : ''} only on this machine`];
}

export function gate(trees, { dir, repo, main, ask = false }) {
  const { asleep, unread } = sleepers(everyFleetDir(dir));
  let list; const closed = () => (list === undefined ? (list = closedPrs(repo)) : list);
  const out = [];
  for (const t of trees) {
    const ts = forms(t.wt), s = asleep.find(a => a.at.some(c => inside(c, ts)));
    if (s) out.push([t.wt, 'keep', sleeperText(s)]);
    else if (unread.length) out.push([t.wt, 'keep', unreadText(unread)]);
    if (s || unread.length || !(t.merged || ask)) continue;      // it stays: nothing to ask GitHub about
    const v = mergedOrNot(t, { repo, main, ask, closed });
    if (v) out.push([t.wt, ...v]);
  }
  return out;
}

if (isMain(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k) => { const i = rest.indexOf(`--${k}`); return i < 0 ? '' : rest[i + 1] || ''; };
  if (cmd !== 'gate' || !opt('dir') || !opt('repo') || !opt('main')) {
    process.stderr.write('usage: finished.mjs gate --dir <fleet dir> --repo <checkout> --main <branch> [--ask]   (worktrees on stdin)\n');
    process.exit(2);
  }
  const trees = fs.readFileSync(0, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')).map(([wt, br, m]) => ({ wt, br, merged: m === '1' }));
  for (const r of gate(trees, { dir: opt('dir'), repo: opt('repo'), main: opt('main'), ask: rest.includes('--ask') })) {
    process.stdout.write(r.map(c => String(c).replace(/[\t\n]/g, ' ')).join('\t') + '\n');
  }
}
