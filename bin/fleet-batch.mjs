#!/usr/bin/env node
// fleet-batch — see bin/fleet-batch for what it does, what it refuses and who may run it.
// The decisions are lib/batch.mjs; here is the asking and the acting.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRANCH, ID, baseSays, checksOf, halves, judge, names, ownSays, requiredOf, splitId } from '../lib/batch.mjs';
import { slugOf } from '../lib/hold.mjs';
import { mainCheckout, repoSlug, resolveProject } from '../lib/know.mjs';
import * as Line from '../lib/merge-line.mjs';
import { cfgFor } from '../lib/projects.mjs';

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'fleet-batch <pr> <pr> … [--go] | status [<id>] | step <id> [--admin] | stop <id> | add <pr> … | line | out <pr> | tick   (--help says more)';
const PR_FIELDS = 'number,url,state,isDraft,title,body,baseRefName,headRefName,headRefOid,mergeable,mergeStateStatus,mergeCommit';
// How long GitHub is given to notice what was just done, between two looks.
const PAUSE = Number(process.env.CLAUDE_FLEET_BATCH_PAUSE_MS ?? 2000);

class Stop extends Error {}
// A tick's stdout is data and nothing else, so what it says of itself goes to stderr.
let OUT = process.stdout;
const say = (s = '') => OUT.write(`${s}\n`);
const short = (sha) => String(sha || '').slice(0, 7);
const list = (nums) => nums.map(n => `#${n}`).join(' ');
const indent = (s, by = '      ') => s.split('\n').map(l => (l ? by + l : l)).join('\n');
const nap = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// ── running things ──────────────────────────────────────────────────────────
// A git run from inside a hook carries that hook's repository in these, and they beat the cwd.
const ENV = { ...process.env };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete ENV[k];
let TOP = '/';
try { TOP = process.cwd(); } catch {}
// Set while a line is moved (the merge line, below): its folder, in place of the checkout's ways.
let LINE = '';
function run(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', cwd: TOP, env: ENV, maxBuffer: 1 << 28, timeout: 180_000, stdio: ['pipe', 'pipe', 'pipe'], input: '', ...o });
  return { ok: r.status === 0, rc: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() || (r.error ? r.error.message : '') || (r.stdout || '').trim() };
}
const git = (...a) => run('git', a);
const gh = (...a) => run('gh', a);
const must = (r, what) => { if (!r.ok) throw new Stop(`${what}: ${r.err || `exit ${r.rc}`}`); return r.out; };
function ghJson(args, what) {
  const out = must(gh(...args), what);
  try { return JSON.parse(out); } catch { throw new Stop(`${what}: GitHub's answer could not be read`); }
}
const lines = (s) => s.split('\n').filter(Boolean);
// A title is somebody else's text, and an escape sequence in it would reach this terminal.
const plain = (s) => String(s || '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');

// ── whose session, whose fleet ──────────────────────────────────────────────
// The live tmux server before an inherited variable, as the guard and fleet-review read it. A
// person in a plain terminal has neither: then the project this checkout belongs to says which
// fleet's review gate and records count.
function identity() {
  const live = path.basename((process.env.TMUX || '').split(',')[0]);
  let sock = live.startsWith('cf-') ? live : process.env.CLAUDE_FLEET_SOCK || '';
  let dir = process.env.CLAUDE_FLEET_DIR || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'fleet');
  if (!sock) {
    const p = resolveProject({ cwd: TOP });
    if (p.known) { sock = p.sock; if (!process.env.CLAUDE_FLEET_DIR) dir = path.join(cfgFor(p.profile), 'fleet'); }
  }
  // At their own keyboard a person is not a worker, wherever they stand (the same test
  // fleet-know uses). Holds and the review gate still apply to them.
  const person = !process.env.CLAUDE_FLEET_SLOT && !process.env.CLAUDECODE && Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const cwd = person ? mainCheckout(TOP) || TOP : process.cwd();
  // WHERE THE SESSION WAS STARTED, as well as where it stands: a worker that changed folder is
  // still a worker. The guard judges two folders, the cwd and CLAUDE_PROJECT_DIR; a hook is given
  // the second by Claude Code and a command is not, so the pane's own start folder stands in.
  let started = '';
  if (!person) {
    const at = process.env.TMUX && process.env.TMUX_PANE
      ? run('tmux', ['-u', '-S', process.env.TMUX.split(',')[0], 'display-message', '-p', '-t', process.env.TMUX_PANE, '#{session_path}']).out : '';
    started = run('bash', ['-c', '. "$0" || exit 1; for d; do is_linked "$d" && { printf %s "$d"; exit 0; }; done; exit 0',
      path.join(RUNTIME, 'lib/boundary.sh'), process.env.CLAUDE_PROJECT_DIR || '', at]).out;
  }
  const env = { ...ENV, CLAUDE_FLEET_DIR: dir, CLAUDE_PROJECT_DIR: started };
  if (sock) env.CLAUDE_FLEET_SOCK = sock;
  return { sock, dir, cwd, env, person, started };
}

// ── THE MERGE GUARD, ASKED AND NOT COPIED ───────────────────────────────────
// hooks/fleet-guard.sh stands in front of the tool calls a session makes, and a `gh pr merge` run
// from in here is not one: unasked, this command would be the way past it. So it is handed the
// exact call it would have judged, as Claude Code hands it. Exit 0 lets it through and 2 refuses,
// with the reason. Anything else is no answer, and no answer is a refusal.
//   The guard lets everything through when jq is missing, so jq is asked for first.
let ME = null;
function guardSays(repo, n, head) {
  if (!run('jq', ['--version']).ok) return 'jq is not installed, so the merge guard cannot be asked. Nothing is merged unchecked.';
  const command = `gh pr merge ${n} -R ${repo} --squash --match-head-commit ${head}`;
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: ME.cwd, tool_input: { command } });
  const r = run('bash', [path.join(RUNTIME, 'hooks/fleet-guard.sh')], { input, cwd: ME.cwd, env: ME.env });
  if (r.rc === 0) return '';
  return r.rc === 2 && r.err ? r.err : `the merge guard could not be asked (exit ${r.rc}): ${r.err}`;
}
// The guard's words once for the PRs they are about, not once per PR.
function refusals(repo, prs) {
  const by = new Map();
  for (const p of prs) { const w = guardSays(repo, p.n, p.head); if (w) by.set(w, [...(by.get(w) || []), p.n]); }
  return by;
}
const guardWords = (by) => [...by].map(([w, nums]) => `  the merge guard, on ${list(nums)}:\n${indent(w)}`).join('\n');

// What the review record says, from the record's own reader.
function review(url) {
  if (!ME.sock) return { gate: 'none' };
  const r = run('bash', [path.join(RUNTIME, 'bin/fleet-review'), 'status', url], { env: ME.env });
  const m = /review gate (on|off)/.exec(r.out);
  return { gate: m ? m[1] : 'unread', passed: r.ok };
}

// ── GitHub and the remote ───────────────────────────────────────────────────
const prView = (repo, n) => ghJson(['pr', 'view', String(n), '-R', repo, '--json', PR_FIELDS], `could not read PR #${n}`);
// Looks again, a few times, until `ok` is content: GitHub answers UNKNOWN or OPEN for a moment
// after a merge. The last answer is returned either way.
function until(look, ok) {
  for (let i = 0; ; i++) { const v = look(); if (ok(v) || i >= 5) return v; nap(PAUSE); }
}
const remoteTip = (branch) => must(git('ls-remote', 'origin', `refs/heads/${branch}`), `could not ask the remote for ${branch}`).split(/\s/)[0] || '';
function baseTip(base) { const t = remoteTip(base); if (!t) throw new Stop(`${base} is not on the remote`); return t; }
// Objects only: --refmap= keeps the checkout's own origin/* refs as they were, and FETCH_HEAD too.
//   A line's clone is its own, and does keep them: with no ref to say what it has, each fetch would
// bring the whole history again.
const fetchRefs = (...refs) => (LINE ? must(git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', ...refs.map(r => `+${r}:${r.replace(/^refs\/heads\//, 'refs/remotes/origin/')}`)), 'could not fetch from the remote') : must(git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', ...refs), 'could not fetch from the remote'));

// ── the merge, tried in a worktree of its own ───────────────────────────────
// -> { in: [n], out: [{ n, why }], sha, tree }. The user's checkout is never touched: the worktree is
// made under the temp dir and removed here, whatever happens. The repository's hooks are off for
// these local steps (a commit-msg rule has nothing to say about a throwaway merge, and
// a husky hook in a folder with no node_modules would fail and read as a conflict); the push, which
// is what leaves the machine, runs them.
const TMP = /[/\\]fleet-batch-[A-Za-z0-9]{6}$/;
function dropTree(dir) {
  if (!dir || !TMP.test(dir)) return;
  git('worktree', 'remove', '--force', path.join(dir, 'wt'));
  fs.rmSync(dir, { recursive: true, force: true });
}
const live = new Set();
process.on('exit', () => { for (const d of live) dropTree(d); });
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(130));

function build(base, baseName, prs, label, made = () => {}) {
  fetchRefs(`refs/heads/${baseName}`, ...prs.map(p => `refs/pull/${p.n}/head`));
  for (const p of prs) if (!git('cat-file', '-e', `${p.head}^{commit}`).ok) throw new Stop(`#${p.n} is no longer at ${short(p.head)}: its head moved while this was starting. Run it again`);
  const dir = fs.mkdtempSync(path.join(LINE ? treesOf() : os.tmpdir(), 'fleet-batch-'));
  const wt = path.join(dir, 'wt');
  live.add(dir); made(dir);
  try {
    const off = ['-c', 'core.hooksPath=/dev/null', '-c', 'rerere.enabled=false'];
    must(git(...off, 'worktree', 'add', '--quiet', '--detach', wt, base), 'could not make the temporary worktree');
    const at = (...a) => run('git', [...off, ...a], { cwd: wt });
    const ok = [], out = [];
    for (const p of prs) {
      const r = at('merge', '--quiet', '--no-ff', '--no-edit', '--no-verify', '--no-gpg-sign', '-m', `${label}: PR #${p.n} at ${p.head}`, p.head);
      if (r.ok) { ok.push(p); continue; }
      const files = lines(at('diff', '--name-only', '--diff-filter=U').out);
      // No unmerged file is no conflict: a missing identity, a full disk. Not something to blame on the PR.
      if (!files.length) throw new Stop(`could not merge #${p.n} on the throwaway branch: ${r.err}`);
      at('merge', '--abort');
      const touches = (q) => lines(at('diff', '--name-only', `${base}...${q.head}`).out).some(f => files.includes(f));
      const who = ok.filter(touches).map(q => q.n);
      out.push({ n: p.n, why: `conflicts with ${who.length ? list(who) : baseName} in ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}` });
    }
    return { in: ok.map(p => p.n), out, sha: must(at('rev-parse', 'HEAD'), 'rev-parse'), tree: must(at('rev-parse', 'HEAD^{tree}'), 'rev-parse') };
  } finally { dropTree(dir); live.delete(dir); made(''); }
}

// ── the state file ──────────────────────────────────────────────────────────
// Written before each thing that cannot be taken back, so that a `step` after a crash finds what
// was about to happen and asks GitHub whether it did.
const store = () => path.join(LINE || ME.dir, 'batches');
const treesOf = () => path.join(LINE, 'trees');
const fileOf = (id) => path.join(store(), `${id}.json`);
function save(st) {
  if (st.keep) { st.keep(); return; }
  const f = fileOf(st.id);
  fs.mkdirSync(store(), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, `${JSON.stringify(st, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(`${f}.tmp`, f);
}
function load(id) {
  let raw; try { raw = fs.readFileSync(fileOf(id), 'utf8'); } catch { throw new Stop(`there is no batch ${id} here (${store()})`); }
  let st; try { st = JSON.parse(raw); } catch { throw new Stop(`${fileOf(id)} cannot be read`); }
  return st;
}
// Two steps at once would each merge. A directory is the lock, with the pid of who holds it, so
// one left by a killed step is taken over and one held by a live step is not.
function locked(id, fn) {
  const lock = `${fileOf(id)}.lock`, pid = path.join(lock, 'pid');
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    let who = 0; try { who = Number(fs.readFileSync(pid, 'utf8')); } catch {}
    let alive = false; try { alive = who > 0 && (process.kill(who, 0), true); } catch (e) { alive = e.code === 'EPERM'; }
    // No pid yet is a lock being taken this moment; give it one look more.
    if (alive || i > 1) throw new Stop(`another step of ${id} is running${who ? ` (pid ${who})` : ` (or remove ${lock})`}`);
    if (who) fs.rmSync(lock, { recursive: true, force: true }); else nap(200);
  }
  fs.writeFileSync(pid, String(process.pid));
  try { return fn(); } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}
const note = (st, s) => { st.notes.push({ at: new Date().toISOString(), s }); save(st); say(`  ${s}`); };

const runId = (st, r) => st.id + (r.key ? `-${r.key}` : '');
const newRun = (st, key, prs) => (st.runs[key] = { key, prs, branch: `batch/${st.id}${key ? `-${key}` : ''}`, phase: 'new', rerun: {}, result: null, kids: null, merged: [] });
const leaves = (st) => Object.values(st.runs).filter(r => !r.result && !r.kids);
const prsOf = (st, nums) => nums.map(n => ({ n, head: st.prs[n].head }));

// ── one CI run: the branch, the draft PR ────────────────────────────────────
function start(st, r) {
  if (r.phase === 'new') {
    r.base ||= baseTip(st.base); save(st);
    const b = build(r.base, st.base, prsOf(st, r.prs), `batch ${runId(st, r)}`, (d) => { st.tmp = d; save(st); });
    for (const o of b.out) { st.left.push(o); note(st, `#${o.n} is left out now: it ${o.why}`); }
    r.prs = b.in;
    if (!r.prs.length) {
      Object.assign(r, { result: 'empty', why: `none of them merges on ${st.base} ${short(r.base)} any more` });
      drop(st, r.branch); sweep(st); return;
    }
    Object.assign(r, { sha: b.sha, tree: b.tree, phase: 'built' }); save(st);
  }
  if (r.phase === 'built') push(st, r);
  if (r.phase === 'pushed') open(st, r);
}
function push(st, r) {
  if (!BRANCH.test(r.branch)) throw new Stop(`${r.branch} is not a name this command pushes`);
  let made = st.made.find(m => m.branch === r.branch);
  if (!made) { made = { branch: r.branch, sha: '' }; st.made.push(made); }
  const there = remoteTip(r.branch);
  if (there !== r.sha) {
    if (there && there !== made.sha) throw new Stop(`${r.branch} is on the remote at ${short(there)}, which this did not push`);
    // Recorded before the push: a crash after it finds its own commit there, not a stranger's.
    Object.assign(made, { sha: r.sha, was: there, drop: false, gone: false }); save(st);
    // From the checkout, so a pre-push hook runs where the project's tools are installed.
    // From a line's clone it runs no hook at all: every head in it was already pushed by its owner.
    const p = run('git', ['push', '--quiet', ...(LINE ? ['--no-verify'] : []), `--force-with-lease=refs/heads/${r.branch}:${there}`, 'origin', `${r.sha}:refs/heads/${r.branch}`], { timeout: 1_800_000 });
    if (!p.ok) { made.sha = there; save(st); throw new Stop(`the push of ${r.branch} was refused: ${p.err}`); }
  }
  r.phase = 'pushed'; save(st);
}
function draftsOf(st, branch) {
  return ghJson(['pr', 'list', '-R', st.repo, '--head', branch, '--state', 'open', '--json', 'number,headRefName,isCrossRepository'], `could not list the draft PR of ${branch}`)
    .filter(p => p.headRefName === branch && !p.isCrossRepository).map(p => p.number);
}
function open(st, r) {
  // Asked first, not remembered: a crash after `pr create` leaves a PR this file knows nothing of.
  let n = draftsOf(st, r.branch)[0];
  if (!n) {
    const body = [
      '**A throwaway. It is never merged, and closes by itself.**', '',
      `It tests these pull requests together, on \`${st.base}\` at ${r.base}, in one CI run:`, '',
      ...r.prs.map(x => `- #${x} at ${st.prs[x].head}`), '',
      `Made by \`fleet-batch\` (batch \`${runId(st, r)}\`). When it is green, each pull request above is merged on its own, at the head listed here. This one is then closed and its branch deleted.`, '',
    ].join('\n');
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-batch-body-')), 'body.md');
    fs.writeFileSync(f, body);
    const c = gh('pr', 'create', '-R', st.repo, '--draft', '--base', st.base, '--head', r.branch,
      '--title', `Batch ${runId(st, r)}: ${r.prs.length} PR${r.prs.length === 1 ? '' : 's'} tested together, never merged`, '--body-file', f);
    fs.rmSync(path.dirname(f), { recursive: true, force: true });
    n = Number((/\/pull\/(\d+)/.exec(c.out) || [])[1]) || 0;
    if (!c.ok || !n) throw new Stop(`the draft PR for ${r.branch} was not opened: ${c.err || c.out}`);
  }
  Object.assign(r, { draft: n, phase: 'open' }); save(st);
  say(`  ${runId(st, r)}: ${list(r.prs)} on ${st.base} ${short(r.base)}, draft PR #${n}`);
}

// ── cleaning up ─────────────────────────────────────────────────────────────
// Only what `made` says this made, and only while it is still what this pushed.
function drop(st, branch) { const m = st.made.find(x => x.branch === branch); if (m) { m.drop = true; save(st); } }
function sweep(st) {
  if (st.tmp) { dropTree(st.tmp); st.tmp = ''; save(st); }
  for (const m of st.made.filter(x => x.drop && !x.gone)) {
    if (!BRANCH.test(m.branch)) { say(`  ${m.branch} is not a name this command deletes, so it is left`); continue; }
    try {
      for (const n of draftsOf(st, m.branch)) must(gh('pr', 'close', String(n), '-R', st.repo), `could not close the draft PR #${n}`);
      const there = remoteTip(m.branch);
      if (there && there !== m.sha && there !== m.was) { m.gone = 'left'; note(st, `${m.branch} was left on the remote: somebody pushed ${short(there)} to it`); continue; }
      // A deletion publishes nothing, so there is nothing for a pre-push hook to look at.
      if (there) must(git('push', '--quiet', '--no-verify', `--force-with-lease=refs/heads/${m.branch}:${there}`, 'origin', `:refs/heads/${m.branch}`), `could not delete ${m.branch}`);
      m.gone = true; save(st);
    } catch (e) { if (!(e instanceof Stop)) throw e; say(`  not cleaned up yet, the next step tries again: ${e.message}`); }
  }
}
// OVER IS FOR GOOD: given up by hand, or refused whole. A part of it can be green and stay on file as
// green, so it is this, and not a run's own result, that every later step looks at first. A red
// batch that ended by naming somebody is not over: its green halves still go in by their own names.
function end(st, why) {
  st.over = why; st.ended = new Date().toISOString();
  for (const r of leaves(st)) r.result = 'dropped';
  for (const m of st.made) m.drop = true;
  save(st); sweep(st);
}
const inOf = (st) => [...st.done, ...Object.values(st.runs).flatMap(r => r.merged)].map(m => m.n);
function overWords(st) {
  const yes = inOf(st), no = Object.keys(st.prs).map(Number).filter(n => !yes.includes(n));
  return `${st.id}: over since ${st.ended.slice(0, 16).replace('T', ' ')} UTC, ${st.over}. ${yes.length ? `Merged before that: ${list(yes)}` : 'Nothing of it was merged'}${yes.length && no.length ? `. Not merged: ${list(no)}` : ''}.`
    + (no.length ? `\n  No step merges any of it now, with --admin either. When you want ${list(no)} in after all, ${no.length > 1 ? `start a new batch: fleet-batch ${no.join(' ')}` : 'merge it by itself'}` : '');
}
// One part of a batch that is not over: the others are left as they are.
function dropPart(st, r, why) {
  r.result = 'dropped'; r.why = why; process.exitCode = 1;
  note(st, `${runId(st, r)}: ${why}`); drop(st, r.branch); sweep(st);
}

// ── reading one CI run ──────────────────────────────────────────────────────
let needed = null;
function requiredChecks(st) {
  if (needed) return needed;
  const at = encodeURIComponent(st.base);
  const branch = ghJson(['api', `repos/${st.repo}/branches/${at}`], `could not ask which checks ${st.base} requires`);
  // Rulesets are not on every plan: a 403 or 404 there is "none", anything else is no answer.
  const r = gh('api', `repos/${st.repo}/rules/branches/${at}`);
  let rules = [];
  if (r.ok) { try { rules = JSON.parse(r.out); } catch {} } else if (!/HTTP 40[34]/.test(r.err)) throw new Stop(`could not ask which checks ${st.base} requires: ${r.err}`);
  return (needed = requiredOf(branch, rules));
}
// Checks belong to a commit, so they are read for one: -> { at, checks, runs }, `at` being the head
// GitHub shows. Just after a push that is still the old one, with the old one's checks.
function checksAt(repo, n, sha) {
  const v = ghJson(['pr', 'view', String(n), '-R', repo, '--json', 'headRefOid,statusCheckRollup'], `could not read the checks of PR #${n}`);
  if (v.headRefOid !== sha) return { at: v.headRefOid, checks: [], runs: [] };
  const runs = ghJson(['run', 'list', '-R', repo, '--commit', sha, '--limit', '100', '--json', 'databaseId,attempt,status,conclusion,event,name,workflowName'], 'could not list the workflow runs');
  return { at: sha, checks: checksOf(v.statusCheckRollup, runs), runs };
}
function read(st, r) {
  const { at, checks, runs } = checksAt(st.repo, r.draft, r.sha);
  if (at !== r.sha) return { state: 'wait', failed: [], runs, why: `GitHub shows PR #${r.draft} at ${short(at)}, not yet at ${short(r.sha)}` };
  if (st.alone && !checks.length && !runs.length) return { state: 'wait', failed: [], runs, why: 'it has no check at all, so nothing says that it works' };
  return { ...judge({ checks, runs, required: requiredChecks(st) }), runs };
}
// THE PR'S OWN CHECKS, BESIDE THE BATCH'S. The batch's CI proves the merged code. It says nothing of a
// PR's own title and body, which become the message on the base: a check that reads the text read the
// draft's. GitHub answers BLOCKED for a check that failed and for one that never ran alike, and
// --admin goes past both, so which of the two it is has to be asked here.
function ownChecks(repo, n, head, required) {
  const { at, checks } = checksAt(repo, n, head);
  if (at !== head) throw new Stop(`#${n} moved from ${short(head)} to ${short(at)} while its checks were being read. Run it again`);
  return ownSays(checks, required);
}
function baseRows(st, sha) {
  const ask = (p, q) => lines(must(gh('api', '--paginate', `repos/${st.repo}/commits/${sha}/${p}?per_page=100`, '--jq', q), `could not read ${st.base}'s own checks`)).map(l => JSON.parse(l));
  return [...ask('check-runs', '.check_runs[] | {name, status, conclusion} | @json'), ...ask('status', '.statuses[] | {context, state} | @json')];
}

// ── the next move of one CI run ─────────────────────────────────────────────
// -> a sentence while there is nothing to do but wait, '' when something moved.
function advance(st, r) {
  if (r.phase !== 'open') { start(st, r); return ''; }
  const v = read(st, r);
  if (v.state === 'wait') return v.why;
  if (v.state === 'green') {
    const flaky = [...new Set(Object.values(r.rerun).flatMap(x => x.names))];
    if (flaky.length) { r.flaky = flaky; note(st, `${runId(st, r)}: ${flaky.join(', ')} failed once and passed when its failed jobs were re-run. A flaky check: nobody is blamed`); }
    r.result = 'green'; r.why = v.why; note(st, `${runId(st, r)}: green (${v.why})`);
    if (r.key) { drop(st, r.branch); sweep(st); }
    return '';
  }
  return red(st, r, v);
}
// -> as advance(). `v.failed` are the checks that failed, `v.runs` the workflow runs of that commit.
function red(st, r, v) {
  // RED, ONCE PER WORKFLOW RUN: its failed jobs again. The attempt seen now is written down before the
  // call, so a crash on either side of it is told apart by whether GitHub's number has gone up.
  let waiting = '';
  for (const id of new Set(v.failed.map(c => c.run).filter(Boolean))) {
    const now = v.runs.find(x => Number(x.databaseId) === id)?.attempt || 1;
    const had = (r.rerun[id] ||= { attempt: now, names: [...new Set(v.failed.filter(c => c.run === id).map(c => c.name))], asked: false, tries: 0 });
    if (now > had.attempt || had.gaveUp) continue;
    if (!had.asked) {
      save(st);
      const c = gh('run', 'rerun', String(id), '-R', st.repo, '--failed');
      if (!c.ok) {
        const is = ghJson(['run', 'view', String(id), '-R', st.repo, '--json', 'attempt,status'], `could not read run ${id}`);
        if (is.attempt <= had.attempt && is.status === 'completed') {
          if (++had.tries < 2) { save(st); throw new Stop(`${had.names.join(', ')} failed and could not be re-run: ${c.err}`); }
          had.gaveUp = c.err; note(st, `${runId(st, r)}: ${had.names.join(', ')} failed and could not be re-run (${c.err})`); continue;
        }
      }
      had.asked = true; note(st, `${runId(st, r)}: ${had.names.join(', ')} failed. Its failed jobs are being re-run once, in case it is a flaky one`);
    }
    waiting = `waiting for the re-run of ${had.names.join(', ')}`;
  }
  if (waiting) return waiting;
  const foreign = v.failed.filter(c => !c.run);
  if (foreign.length) note(st, `${runId(st, r)}: ${names(foreign)} is not a GitHub Actions job, so it was not re-run`);

  const b = baseSays(v.failed, baseRows(st, r.base));
  if (b.red.length) {
    r.result = 'base-red';
    r.why = `${st.base} itself is red on ${b.red.join(', ')} at ${short(r.base)}, so nobody is blamed. Mend ${st.base} first`;
  } else if (b.pending.length) return `${names(v.failed)} failed; waiting for ${st.base}'s own ${b.pending.join(', ')} at ${short(r.base)}, to rule it out`;
  r.failed = [...new Set(v.failed.map(c => c.name))]; r.unknown = b.unknown;
  r.logs = [...new Set(v.failed.map(c => c.run).filter(Boolean))].map(id => `https://github.com/${st.repo}/actions/runs/${id}`);
  drop(st, r.branch);
  // Its own halves are green: it is there to find which of them clash, and is not split again.
  if (!r.result && r.whole) { r.result = 'red'; r.why = `${list(r.prs)} together are red on ${r.failed.join(', ')}`; }
  if (!r.result && r.prs.length === 1) { r.result = 'red'; r.why = `${list(r.prs)} is red with nothing else in the batch: ${r.failed.join(', ')}`; }
  if (r.result) note(st, `${runId(st, r)}: ${r.why}`);
  else {
    // Both halves on one tip, so that what they say can be put side by side.
    //   A line merges no half by itself, so its halves stay on the base the red was seen on: on a base
    // that is always moving, a newer tip would prove no clash and have the whole tested again, for ever.
    const tip = st.line ? r.base : baseTip(st.base);
    r.kids = halves(r.prs).map((prs, i) => { const k = newRun(st, [r.key, 'ab'[i]].filter(Boolean).join('-'), prs); k.base = tip; return k.key; });
    note(st, `${runId(st, r)}: still red on ${r.failed.join(', ')}. Split: ${r.kids.map(k => `${list(st.runs[k].prs)} as ${st.id}-${k}`).join(', and ')}`);
  }
  sweep(st);
  return '';
}
function restart(st, r, why) {
  for (const k of Object.keys(st.runs)) if (r.kids && k !== r.key && k.startsWith(r.key ? `${r.key}-` : '')) { drop(st, st.runs[k].branch); delete st.runs[k]; }
  Object.assign(r, { phase: 'new', base: '', sha: '', tree: '', rerun: {}, result: null, kids: null, hunt: undefined, flaky: undefined });
  note(st, why);
}
// What two finished halves say of the whole, from the smallest up.
function settle(st) {
  for (const r of Object.values(st.runs).filter(x => x.kids && !x.result).sort((x, y) => y.key.length - x.key.length)) {
    if (r.hunt) { hunt(st, r); continue; }
    const [a, b] = r.kids.map(k => st.runs[k]);
    if (!a.result || !b.result) continue;
    if (a.result !== 'green' || b.result !== 'green') r.result = [a, b].some(x => x.result === 'base-red') ? 'base-red' : 'red';
    else if (st.line && a.base === r.base) { r.hunt = { sides: [a.prs, b.prs], depth: 0, kids: null }; hunt(st, r); }
    else if (a.base === r.base) {
      r.result = 'clash';
      r.why = r.prs.length === 2 ? `${list(a.prs)} and ${list(b.prs)} clash: each is green alone, and together they fail ${r.failed.join(', ')}`
        : `${list(a.prs)} are green together and ${list(b.prs)} are green together, and all of them fail ${r.failed.join(', ')}. Something in one half clashes with something in the other; which, this did not find out`;
      note(st, `${runId(st, r)}: ${r.why}`);
      // The halves were compared on one base; on another, the red may have been the old base's.
    } else restart(st, r, `${runId(st, r)}: both halves are green, but on a newer ${st.base} than the red run, so that proves no clash. All of ${list(r.prs)} are tested again on the new tip`);
  }
  save(st);
}

// WHICH TWO CLASH, in a line. Two halves are green and red together, so a pull request of one fails
// with one of the other: half of one side is tested with all of the other side, until each side is one.
// A person who is told of two halves looks for it; a line that was not told which would put the
// same four together again.
function hunt(st, r) {
  const h = r.hunt, [x, y] = (h.kids || []).map(k => st.runs[k]);
  if (h.kids) {
    if (!x.result || !y.result) return;
    if ([x, y].some(k => k.result === 'base-red')) { r.result = 'base-red'; r.why = [x, y].find(k => k.result === 'base-red').why; return; }
    const hit = [x, y].findIndex(k => k.result === 'red');
    if (hit < 0) h.lost = true; else h.sides[h.side] = h.parts[hit];
  }
  const found = h.sides.every(s => s.length === 1);
  if (found || h.lost) {
    r.result = 'clash'; r.pair = h.sides.flat();
    r.why = found ? `${list(h.sides[0])} and ${list(h.sides[1])} fail only together: ${r.failed.join(', ')}. Each is green without the other`
      : `${list(r.pair)} fail only together: ${r.failed.join(', ')}. No two of them do by themselves`;
    note(st, `${runId(st, r)}: ${r.why}`);
    return;
  }
  // The halves were green and have no halves of their own, so the names under the first are free.
  const at = [r.key, ...Array(++h.depth).fill('a')].filter(Boolean).join('-');
  h.side = h.sides[0].length > 1 ? 0 : 1; h.parts = halves(h.sides[h.side]);
  h.kids = h.parts.map((part, i) => {
    const with_ = [...part, ...h.sides[1 - h.side]];
    return Object.assign(newRun(st, `${at}-${'ab'[i]}`, r.prs.filter(n => with_.includes(n))), { whole: true, base: r.base }).key;
  });
  note(st, `${runId(st, r)}: green in halves and red together. Looking for the two that clash: ${h.kids.map(k => list(st.runs[k].prs)).join(', and ')}`);
}

// ── is it still what was tested ─────────────────────────────────────────────
// -> { views, moved: [sentences] }. A PR already merged at its tested head is not one that moved:
// that is a step which died after the merge, and mergeAll reads it as done.
function look(st, nums) {
  const views = {}, moved = [];
  for (const n of nums) {
    const v = (views[n] = prView(st.repo, n)), head = st.prs[n].head;
    if (v.headRefOid !== head) moved.push(`#${n} moved from ${short(head)} to ${short(v.headRefOid)}, so what it holds now was not tested`);
    else if (v.state === 'MERGED') continue;
    else if (v.state !== 'OPEN') moved.push(`#${n} is ${v.state.toLowerCase()} now`);
    else if (v.isDraft) moved.push(`#${n} is a draft now`);
    else if (v.baseRefName !== st.base) moved.push(`#${n} targets ${v.baseRefName} now, not ${st.base}`);
  }
  return { views, moved };
}
// What a step that died after a merge did not write down.
function already(st, r, views) {
  for (const n of r.prs) if (!r.merged.some(m => m.n === n) && views[n]?.state === 'MERGED' && views[n].headRefOid === st.prs[n].head && views[n].mergeCommit) {
    r.merged.push({ n, commit: views[n].mergeCommit.oid }); note(st, `#${n} is already merged, as ${short(views[n].mergeCommit.oid)}`);
  }
}
function allowed(st, nums) {
  const by = refusals(st.repo, prsOf(st, nums));
  if (by.size) throw new Stop(`refused, and nothing more was done.\n${guardWords(by)}`);
}
// The commits on the base since this run's own tip that are not this batch's merges, or null for none.
function strangers(st, r) {
  const tip = baseTip(st.base);
  if (tip === (r.merged.at(-1)?.commit || r.base)) return null;
  fetchRefs(`refs/heads/${st.base}`);
  const since = git('merge-base', '--is-ancestor', r.base, tip).ok ? lines(must(git('rev-list', '--first-parent', `${r.base}..${tip}`), 'rev-list')) : [tip];
  const others = since.filter(c => !r.merged.some(m => m.commit === c));
  return others.length ? { tip, others } : null;
}

const leftOf = (r) => r.prs.filter(n => !r.merged.some(m => m.n === n));
// Somebody else's commit is on the base: what is left was not tested on that, so it is tested again.
function retest(st, r) {
  const s = strangers(st, r);
  if (!s || !leftOf(r).length) return false;
  const rest = leftOf(r), done = r.merged;
  st.done.push(...done); r.merged = []; r.prs = rest;
  restart(st, r, `${st.base} moved to ${short(s.tip)} (${s.others.length} commit${s.others.length === 1 ? '' : 's'} that ${s.others.length === 1 ? 'is' : 'are'} not of this batch), and ${list(rest)} ${rest.length === 1 ? 'was' : 'were'} not tested on that. ${done.length ? `Merged before it moved: ${list(done.map(m => m.n))}. ` : 'Nothing was merged. '}Testing again on the new tip`);
  start(st, r);
  return true;
}
// One merge, at the head that was tested, with the PR's own words and nothing GitHub would compose
// around them. -> { commit }, or { why } when it is not in.
function mergeOne(st, r, v, admin) {
  const n = v.number, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-batch-body-')), body = path.join(dir, 'body.md');
  fs.writeFileSync(body, v.body || '');
  let c;
  for (let i = 0; i < 3; i++) {
    c = gh('pr', 'merge', String(n), '-R', st.repo, '--squash', '--match-head-commit', st.prs[n].head,
      '--subject', `${v.title} (#${n})`, '--body-file', body, ...(admin ? ['--admin'] : []));
    // GitHub says this for a moment after the merge before it. Only that is tried again.
    if (c.ok || !/base branch was modified/i.test(c.err) || strangers(st, r)) break;
    nap(PAUSE);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  const after = c.ok ? until(() => prView(st.repo, n), x => x.state === 'MERGED') : prView(st.repo, n);
  if (after.state !== 'MERGED' || !after.mergeCommit) return { why: c.ok ? 'GitHub took the merge and the PR is still open (a merge queue?)' : c.err };
  return { commit: after.mergeCommit.oid };
}
// Squashing one by one can end somewhere else than merging them did, so it is looked at.
function sameTree(st, r) {
  fetchRefs(`refs/heads/${st.base}`);
  const tip = baseTip(st.base), last = r.merged.at(-1).commit;
  const treeOf = (c) => must(git('rev-parse', `${c}^{tree}`), 'could not read the merged tree');
  if (treeOf(tip) === r.tree) { note(st, `${st.base} at ${short(tip)} is exactly the tree that was tested`); return; }
  const files = lines(git('diff', '--name-only', r.tree, treeOf(tip)).out);
  note(st, `${st.base} at ${short(tip)} is NOT the tree that was tested: ${files.length} file${files.length === 1 ? '' : 's'} differ (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''})`
    + (treeOf(last) === r.tree ? `. This batch's own last merge, ${short(last)}, was; the rest came after it` : '. Look at it before you build on it'));
}

// ── GREEN: merge every one of them, at the head that was tested ─────────────
function mergeAll(st, r, admin) {
  const left = () => leftOf(r);
  const inOut = () => `merged: ${r.merged.length ? r.merged.map(m => `#${m.n} (${short(m.commit)})`).join(' ') : 'none'}. Not merged: ${list(left())}`;
  const { views, moved } = look(st, left());
  already(st, r, views);
  if (moved.length) {
    if (r.key) dropPart(st, r, `refused: ${moved.join('; ')}. ${inOut()}. Start a new batch`);
    else end(st, `refused: ${moved.join('; ')}`);
    return;
  }
  if (retest(st, r)) return;
  if (left().length) allowed(st, left());
  // Before BLOCKED is looked at, which would send the caller to --admin for a check --admin does not lift.
  const own = (nums) => {
    const says = nums.map(n => [n, ownChecks(st.repo, n, st.prs[n].head, requiredChecks(st))]);
    const red = says.filter(([, o]) => o.failed.length);
    if (!red.length) return says;
    const why = red.map(([n, o]) => `#${n} has a failed check of its own: ${names(o.failed)}`).join('; ');
    if (r.merged.length) note(st, `stopped: ${why}`);
    throw new Stop(`the batch is green, and ${why}. ${inOut()}.\n`
      + `  The batch proved the merged code, not what a PR's own checks say of it, its title and body among them, so --admin does not go past this.\n`
      + `  Fix it, or re-run it, and step again. A fix that moves the PR's head needs a new batch`);
  };
  own(left());
  // GitHub's own refusals that can be seen coming, looked for before the first merge and not after.
  const blocked = left().map(n => [n, until(() => prView(st.repo, n), v => v.mergeStateStatus !== 'UNKNOWN').mergeStateStatus])
    .filter(([, s]) => s === 'DIRTY' || (!admin && (s === 'BLOCKED' || s === 'BEHIND')));
  if (blocked.length) throw new Stop(`the batch is green, and GitHub would refuse ${blocked.map(([n, s]) => `#${n} (${s})`).join(', ')}. ${inOut()}.\n`
    + `  BLOCKED is a required check or approval missing on the PR itself; BEHIND, a branch that has to be up to date first.\n`
    + `  Settle that and step again, or, if your rights allow it, fleet-batch step ${runId(st, r)} --admin`);

  let first = true;
  for (const n of left()) {
    if (!first) {
      if (retest(st, r)) return;
      allowed(st, [n]);
    }
    first = false;
    const v = until(() => prView(st.repo, n), x => x.mergeable !== 'UNKNOWN');
    // After the words were read, so that what the checks said is said of these words or of newer ones.
    const [[, o]] = own([n]);
    const past = [...o.open.map(c => `${c} (still going)`), ...o.missing.map(c => `${c} (no result)`)];
    if (admin && past.length) note(st, `#${n}: --admin goes past its own ${past.join(', ')}`);
    const m = mergeOne(st, r, v, admin);
    if (!m.commit) {
      note(st, `stopped at #${n}: ${m.why}`);
      throw new Stop(`#${n} was not merged. ${inOut()}.\n  Step again when that is settled: it goes on from there`);
    }
    r.merged.push({ n, commit: m.commit });
    note(st, `merged #${n} as ${short(m.commit)}`);
  }
  sameTree(st, r);
  r.result = 'merged'; drop(st, r.branch); save(st); sweep(st);
}

// ── saying where it is ──────────────────────────────────────────────────────
function outcome(st) {
  if (st.over) { say(overWords(st)); return; }
  const root = st.runs[''];
  const done = inOf(st);
  const all = Object.values(st.runs);
  if (root.result === 'merged') { say(`${st.id}: done. Merged ${list(done)} into ${st.base}`); return; }
  if (!root.result) return;
  const said = all.filter(r => r.why && ['red', 'clash', 'base-red', 'dropped', 'empty'].includes(r.result));
  say(`${st.id}: ${root.result === 'empty' ? 'nothing is left to test' : 'the batch was red'}${done.length ? `. Merged: ${list(done)}` : ', and nothing was merged'}.`);
  for (const r of said) {
    say(`  ${r.why}`);
    for (const u of r.logs || []) say(`    ${u}`);
    if (r.unknown?.length && r.result === 'red') say(`    ${st.base} has no result of its own for ${r.unknown.join(', ')}, so it could not be ruled out`);
  }
  for (const r of all.filter(x => x.result === 'green' && x.key)) say(`  ${list(r.prs)} came out green${r.prs.length > 1 ? ' together' : ''}: fleet-batch step ${runId(st, r)}  checks again and merges ${r.prs.length > 1 ? 'them' : 'it'}`);
}
function waits(st, whys) {
  for (const [r, why] of whys) say(`  ${runId(st, r)} (${list(r.prs)}${r.draft ? `, draft PR #${r.draft}` : ''}): still running, ${why}`);
  const one = whys.find(([r]) => r.draft)?.[0];
  if (one) say(`When its checks end, step it:\n  gh pr checks ${one.draft} -R ${st.repo} --watch    (in the background)\n  fleet-batch step ${st.id}`);
}

// ── the verbs ───────────────────────────────────────────────────────────────
function here() {
  const top = git('rev-parse', '--show-toplevel');
  if (!top.ok) throw new Stop('not in a git checkout');
  TOP = top.out;
  // `remote get-url` applies url.insteadOf, which can rewrite GitHub's address to something else.
  const repo = slugOf(git('remote', 'get-url', 'origin').out) || repoSlug(TOP);
  if (!repo) throw new Stop('this checkout has no GitHub remote called origin');
  ME = identity();
  return repo;
}

// What is asked of one PR before it goes in a batch, or in the line. `base`: where the others go, if
// there are others. -> { n, v, why: [sentences], g: the review's word, word: the guard's }
function ask(repo, n, base, fields = PR_FIELDS) {
  const got = gh('pr', 'view', String(n), '-R', repo, '--json', fields);
  if (!got.ok) return { n, why: [`could not be read: ${got.err.split('\n')[0]}`] };
  const v = JSON.parse(got.out), why = [];
  if (v.state !== 'OPEN') return { n, v, why: [`is ${v.state.toLowerCase()}`] };
  if (v.isDraft) why.push('is a draft');
  if (base && v.baseRefName !== base) why.push(`targets ${v.baseRefName}, and the batch goes to ${base}`);
  if (v.mergeable === 'CONFLICTING') why.push(`conflicts with ${v.baseRefName}`);
  const g = review(v.url), word = guardSays(repo, n, v.headRefOid);
  if (word) why.push('is refused by the merge guard, below');
  // The guard has said this too. Asked of the record as well, because "on" must never pass unread.
  else if (g.gate === 'on' && !g.passed) why.push(`has no review PASS at ${short(v.headRefOid)}`);
  const { failed } = ownChecks(repo, n, v.headRefOid);
  if (failed.length) why.push(`has a failed check of its own: ${names(failed)}. Fix it, or re-run it`);
  return { n, v, why, g, word };
}

function plan(repo, nums) {
  const ok = [], rows = [], by = new Map();
  let base = '';
  const gates = { on: [], off: [], none: [], unread: [] };
  for (const n of nums) {
    const r = ask(repo, n, base), { v, g, word } = r;
    rows.push(r);
    if (!g) continue;
    base ||= v.baseRefName;
    gates[g.gate].push(n);
    if (word) by.set(word, [...(by.get(word) || []), n]);
    if (!r.why.length) ok.push({ n, head: v.headRefOid, title: v.title, url: v.url, status: v.mergeStateStatus });
  }
  say(`${repo}, into ${base || '?'}:`);
  for (const r of rows) {
    say(`  ${r.why.length ? '✗' : '✓'} #${r.n}${r.v ? ` ${plain(r.v.title)} (${short(r.v.headRefOid)})` : ''}${r.why.length ? `\n      ${r.why.join('; ')}` : r.g.passed ? ', reviewed: PASS at this head' : ''}`);
  }
  if (by.size) say(guardWords(by));
  if (gates.none.length) say('  review gate: no fleet has this repo, so there is no PASS to read');
  if (gates.off.length) say(`  review gate: off${gates.on.length ? ` for ${list(gates.off)}` : ''}, so no PASS is asked for`);
  if (gates.unread.length) say(`  review gate: could not be read for ${list(gates.unread)}`);
  const slow = ok.filter(p => p.status === 'BLOCKED' || p.status === 'BEHIND');
  if (slow.length) say(`  GitHub would refuse ${slow.map(p => `#${p.n} (${p.status})`).join(', ')} today: a check, an approval or an update missing on the PR itself. A green batch does not replace that; --admin on step goes past it, where your rights allow it, unless a check of the PR's own has failed`);
  return { ok, base };
}

function begin(nums, go) {
  const repo = here();
  const { ok, base } = plan(repo, nums);
  const few = (k, left) => { if (k.length < 2) throw new Stop(`${k.length ? `only #${k[0]} is left, and one PR has a CI run of its own: merge it by itself` : 'nothing here can go in a batch'}. Nothing was pushed${left ? '' : ' and nothing was merged'}`); };
  few(ok.map(p => p.n));
  const id = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(8).toString('hex').slice(0, 4)}`;
  const tip = baseTip(base);
  const b = build(tip, base, ok, `batch ${id}`);
  for (const o of b.out) say(`  left out: #${o.n} ${o.why}`);
  few(b.in);
  say(`  together: ${list(b.in)} merge cleanly on ${base} ${short(tip)}`);
  if (!go) { say(`Dry run: nothing was pushed. To start it:\n  fleet-batch ${b.in.join(' ')} --go`); return; }

  const st = { v: 1, id, repo, base, created: new Date().toISOString(), by: process.env.CLAUDE_FLEET_SLOT || (process.env.CLAUDECODE ? 'a Claude session' : 'the terminal'),
    prs: Object.fromEntries(ok.map(p => [p.n, { head: p.head, title: p.title, url: p.url }])), left: b.out, runs: {}, made: [], done: [], notes: [], over: '', tmp: '' };
  Object.assign(newRun(st, '', b.in), { base: tip, sha: b.sha, tree: b.tree, phase: 'built' });
  save(st);
  say(`Batch ${id}:`);
  try { locked(id, () => start(st, st.runs[''])); }
  catch (e) { if (e instanceof Stop) e.message += `\n  Nothing was merged. fleet-batch step ${id} tries again, fleet-batch stop ${id} gives it up`; throw e; }
  waits(st, [[st.runs[''], 'its CI has just been asked for']]);
}

function step(id, admin) {
  const [rid, key] = id;
  const repo = here();
  locked(rid, () => {
    const st = load(rid);
    if (st.repo !== repo) throw new Stop(`${rid} is a batch of ${st.repo}: run this from a checkout of it`);
    sweep(st);
    if (st.over) throw new Stop(overWords(st));
    const want = st.runs[key];
    if (!want) throw new Stop(`${rid} has no part ${key}`);
    if (want.result === 'dropped') throw new Stop(`${runId(st, want)}: ${want.why}`);
    // A half goes in only when it is asked for by its own name.
    if (want.result === 'green') mergeAll(st, want, admin);
    let whys = [];
    // Bounded: a red run splits, its halves are pushed, and then there is only CI to wait for.
    for (let i = 0; i < 20 && !st.over && leaves(st).length; i++) {
      if (i === 0) {
        const at = leaves(st).map(r => [r, look(st, r.prs)]), moved = at.flatMap(([, l]) => l.moved);
        // While the batch is being tested it is refused whole. Once it has ended, what is still running
        // is a half somebody asked for by name, and the other halves have nothing to do with it.
        if (moved.length && !st.runs[''].result) { end(st, `refused: ${moved.join('; ')}`); break; }
        for (const [r, l] of at) if (l.moved.length) dropPart(st, r, `refused: ${l.moved.join('; ')}. Start a new batch`);
        allowed(st, at.filter(([r]) => !r.result).flatMap(([r, l]) => r.prs.filter(n => l.views[n].state === 'OPEN')));
      }
      whys = leaves(st).map(r => [r, advance(st, r)]);
      settle(st);
      const root = st.runs[''];
      if (root.result === 'green') { whys = []; mergeAll(st, root, admin); }
      if (whys.length && whys.every(([, w]) => w)) break;
    }
    const still = whys.filter(([r, w]) => w && !r.result && !r.kids);
    if (!st.over && leaves(st).length) waits(st, leaves(st).map(r => [r, (still.find(([x]) => x === r) || [])[1] || 'its CI has just been asked for']));
    outcome(st);
    if (st.over) process.exitCode = 1;
  });
}

function status(id) {
  const repo = here();
  let all = [];
  if (id) all = [load(id[0])];
  else {
    let files = []; try { files = fs.readdirSync(store()).filter(f => ID.test(f.replace(/\.json$/, ''))).sort(); } catch {}
    all = files.map(f => { try { return JSON.parse(fs.readFileSync(path.join(store(), f), 'utf8')); } catch { return null; } }).filter(s => s && s.repo === repo);
    const going = all.filter(s => !s.over && leaves(s).length);
    all = going.length ? going : all.slice(-1);
    if (!all.length) { say(`no batch of ${repo} here`); return; }
  }
  for (const st of all) {
    say(`${st.id}: ${list(Object.keys(st.prs))} into ${st.base}, started ${st.created} by ${st.by}`);
    for (const o of st.left) say(`  left out: #${o.n} ${o.why}`);
    for (const n of st.notes) say(`  ${n.at.slice(0, 16).replace('T', ' ')}  ${n.s}`);
    if (st.repo !== repo) { say(`  a batch of ${st.repo}: its checks are read from a checkout of it`); continue; }
    needed = null;
    for (const r of st.over ? [] : leaves(st)) {
      const v = r.phase === 'open' ? read(st, r) : { state: 'wait', why: 'not on GitHub yet' };
      say(`  ${runId(st, r)} (${list(r.prs)}${r.draft ? `, draft PR #${r.draft}` : ''}): ${v.state === 'wait' ? 'still running, ' : `${v.state}, `}${v.why}`);
      if (v.state !== 'wait' || r.phase !== 'open') say(`  the next move is there to make: fleet-batch step ${st.id}`);
    }
    const root = st.runs[''];
    if (!st.over && root.result === 'green') say(`  green, and not all merged yet: fleet-batch step ${st.id}`);
    outcome(st);
  }
}

function stop([rid]) {
  const repo = here();
  locked(rid, () => {
    const st = load(rid);
    if (st.repo !== repo) throw new Stop(`${rid} is a batch of ${st.repo}: run this from a checkout of it`);
    if (!st.over && st.runs[''].result !== 'merged') end(st, 'given up by hand');
    else sweep(st);
    // Given up first and asked after, so that a GitHub that does not answer keeps nobody from giving up.
    for (const r of Object.values(st.runs).filter(x => x.result === 'green')) {
      try { already(st, r, look(st, r.prs).views); } catch (e) {
        if (!(e instanceof Stop)) throw e;
        say(`  GitHub could not be asked whether more of ${list(r.prs)} went in than is written here: ${e.message}`);
      }
    }
    outcome(st);
  });
}

// ── THE MERGE LINE ──────────────────────────────────────────────────────────
// Reviewed PRs wait in lib/merge-line.mjs's file, and `tick` makes the next move of every line of
// this computer. It uses the batch above for the testing and the splitting, and differs in this:
//   - nobody is there to be told. So a red batch is taken to its end: whoever it names is returned,
//     the others stay where they were, in front, and go in the next batch;
//   - what stops one PR stops that one. What is left was not tested without it, so it is
//     tested again and not merged on the old result;
//   - it stands in a clone of its own and never in the project's folder.
const LINE_FIELDS = `${PR_FIELDS},isCrossRepository`;
const lineOf = () => Line.readLine(LINE);
const edit = (fn) => Line.editLine(LINE, fn);
const first = (words) => words.split('\n').slice(0, 2).map(s => s.trim()).filter(Boolean).join(' ');

// WHO ASKS THE GUARD: the lead of the project the line belongs to, whoever's terminal or timer this
// is. The live tmux server beats the socket by name in the guard, so none is handed on; and the pane
// is named, because with none the guard would take whichever session of that server was last used.
//   The clone is where it stands, a checkout with no work in it. NOT A BARE ONE: the guard finds no
// repository in a bare clone, and lets every merge through there.
function asLead({ sock, dir }, clone) {
  const env = { ...ENV, CLAUDE_FLEET_DIR: dir, CLAUDE_FLEET_SOCK: sock, CLAUDE_FLEET_SLOT: 'master', CLAUDE_PROJECT_DIR: '', TMUX_PANE: '=master:' };
  delete env.TMUX;
  return { sock, dir, cwd: clone, env, person: false, started: '' };
}
// The clone, made here and filled by the first fetch. Safe to do again after a tick that died in it.
function openLine(dir, L) {
  const clone = path.join(dir, 'clone');
  for (const d of ['trees', 'batches']) fs.mkdirSync(path.join(dir, d), { recursive: true, mode: 0o700 });
  LINE = dir; TOP = dir; needed = null;
  // No template: it can carry hooks, and no hook has anything to say in here.
  if (!fs.existsSync(path.join(clone, '.git', 'HEAD'))) must(run('git', ['init', '--quiet', '--template=', clone]), "could not make the line's clone");
  TOP = clone;
  if (!L.push || L.push === L.url) git('config', '--local', '--unset-all', 'remote.origin.pushurl');
  const want = [['remote.origin.url', L.url], ...(L.push && L.push !== L.url ? [['remote.origin.pushurl', L.push]] : []), ...L.config];
  for (const key of new Set(want.map(([k]) => k))) {
    const vals = want.filter(([k]) => k === key).map(([, v]) => v);
    if (git('config', '--local', '--get-all', key).out === vals.join('\n')) continue;
    git('config', '--local', '--unset-all', key);
    for (const v of vals) must(git('config', '--local', '--add', key, v), `could not set ${key} in the line's clone`);
  }
  ME = asLead(L.project, clone);
}
// How this checkout reaches its remote and signs a commit, for a clone that cannot look here later.
function reach() {
  const config = ['user.name', 'user.email'].map(k => [k, git('config', '--get', k).out]).filter(([, v]) => v);
  for (const rec of git('config', '--local', '-z', '--get-regexp', '^(credential\\.|core\\.sshcommand$)').out.split('\0').filter(Boolean)) {
    const i = rec.indexOf('\n'); config.push(i < 0 ? [rec, 'true'] : [rec.slice(0, i), rec.slice(i + 1)]);
  }
  return { url: must(git('remote', 'get-url', 'origin'), 'could not read the address of origin'), push: git('remote', 'get-url', '--push', 'origin').out, config };
}

// ── add, line, out ──────────────────────────────────────────────────────────
// The linked worktree this session belongs to, or '' for the lead and for a person.
function workerAt(me) {
  if (me.person) return '';
  if (me.started) return me.started;
  return run('bash', ['-c', '. "$0" && is_linked "$1"', path.join(RUNTIME, 'lib/boundary.sh'), me.cwd]).ok ? me.cwd : '';
}
function ownsPr(me, at, v) {
  if (v.isCrossRepository) return false;
  if (run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: at }).out === v.headRefName) return true;
  let rows = ''; try { rows = fs.readFileSync(path.join(me.dir, `${me.sock}.manifest.tsv`), 'utf8'); } catch {}
  const slot = process.env.CLAUDE_FLEET_SLOT;
  return Boolean(slot) && rows.split('\n').some(l => { const [, who, branch] = l.split('\t'); return who === slot && branch === v.headRefName; });
}
const addedBy = () => process.env.CLAUDE_FLEET_SLOT || (process.env.CLAUDECODE ? 'a Claude session' : 'the terminal');

function add(nums) {
  const repo = here(), me = ME, top = TOP;
  if (!me.sock) throw new Stop('no project of ghostfleet has this checkout, and the merge line is a setting of a project (fleet-project list)');
  const cfg = Line.settingsOf(me.dir, me.sock);
  if (!cfg.on) throw new Stop(`the merge line is off for this project, and nothing was added. A lead or a person turns it on:\n  fleet-project set -s ${me.sock} merge-line on`);
  const at = workerAt(me), how = reach();
  const own = resolveProject({ sock: me.sock });
  const project = { sock: me.sock, dir: path.resolve(me.dir), name: own.known ? own.name : me.sock.replace(/^cf-/, '') };
  let bad = 0;
  const no = (n, why) => { bad++; say(`✗ #${n} ${why}`); };
  for (const n of nums) {
    LINE = ''; TOP = top; ME = me;
    const got = gh('pr', 'view', String(n), '-R', repo, '--json', LINE_FIELDS);
    if (!got.ok) { no(n, `could not be read: ${got.err.split('\n')[0]}`); continue; }
    const seen = JSON.parse(got.out), base = seen.baseRefName, dir = Line.lineDir(repo, base);
    if (at) {
      // WITH THE GATE ON a worker may add its own: a PASS at that head is asked for below, and adding
      // merges nothing. With it off nobody has looked at the PR but the one who wrote it.
      if (review(seen.url).gate !== 'on') { no(n, 'was not added: this session is a worker, and the review gate is off, so nobody is known to have looked at it. Hand it to the lead: report the PR number, and the lead adds it'); continue; }
      if (!ownsPr(me, at, seen)) { no(n, 'was not added: a worker adds its own PR and no other. Hand it to the lead'); continue; }
    }
    const L = Line.readLine(dir);
    if (L.project && L.project.sock !== project.sock && (L.entries.length || L.batch)) { no(n, `was not added: the line of ${repo} into ${base} belongs to the project ${L.project.name} while something waits in it. Add it from there`); continue; }
    if ((L.reds[n] || 0) >= 2 && !me.person) { no(n, 'was not added: it came back twice for a red check, and waits for a person. They add it again from their own terminal'); continue; }
    openLine(dir, { ...L, ...how, project });
    const r = ask(repo, n, '', LINE_FIELDS);
    if (r.why.length) { no(n, `${r.v ? `${plain(r.v.title)} (${short(r.v.headRefOid)})\n      ` : ''}${r.why.join('; ')}${r.word ? `\n  the merge guard:\n${indent(r.word)}` : ''}`); continue; }
    const { v } = r, fork = Boolean(v.isCrossRepository);
    let place = 0, had = false;
    edit((l) => {
      Object.assign(l, { repo, base, project, ...how });
      if (me.person) delete l.reds[n];
      const old = l.entries.find(e => e.n === n);
      had = old?.head === v.headRefOid;
      if (!had) {
        // At another head it is another thing to test, and takes its place at the end.
        l.entries = l.entries.filter(e => e.n !== n);
        l.entries.push({ n, head: v.headRefOid, title: plain(v.title), url: v.url, added: new Date().toISOString(), by: addedBy(), ...(fork ? { note: 'it comes from a fork, which the line never tests and never merges' } : {}) });
      }
      place = l.entries.findIndex(e => e.n === n) + 1;
    });
    say(`✓ #${n} ${plain(v.title)} (${short(v.headRefOid)}) ${had ? 'is already' : 'is'} in the line of ${repo} into ${base}, number ${place}`);
    if (fork) say('      it comes from a fork: the line never tests and never merges it. It waits for a person');
  }
  LINE = '';
  say(`The line starts a batch when it holds ${cfg.size}, or when its oldest has waited ${cfg.minutes} minutes. fleet-batch line says where it is`);
  if (bad) process.exitCode = 1;
}

const clock = (iso) => `${String(iso).slice(0, 16).replace('T', ' ')} UTC`;
function forMinutes(iso) { const m = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000)); return m < 120 ? `${m} min` : `${Math.floor(m / 60)} h`; }
// The lines of the repository this stands in; anywhere else, every line of this computer.
function linesHere() {
  const top = git('rev-parse', '--show-toplevel');
  const repo = top.ok ? slugOf(git('remote', 'get-url', 'origin').out) || repoSlug(top.out) : '';
  return Line.allLines().map(dir => ({ dir, L: Line.readLine(dir) })).filter(({ L }) => L.repo && (!repo || L.repo.toLowerCase() === repo.toLowerCase()));
}
function showLine() {
  const all = linesHere();
  if (!all.length) { say('no merge line here yet: fleet-batch add <pr> makes one'); return; }
  for (const { dir, L } of all) {
    const cfg = Line.settingsOf(L.project.dir, L.project.sock);
    say(`${L.repo}, into ${L.base} (project ${L.project.name}): ${cfg.on ? `a batch starts at ${cfg.size}, or after ${cfg.minutes} minutes` : `the merge line is off, so nothing moves. fleet-project set -s ${L.project.sock} merge-line on`}`);
    if (L.baseRed) say(`  the line waits: ${L.baseRed.why}`);
    const testing = L.entries.filter(e => L.batch && e.batch === L.batch), waiting = L.entries.filter(e => !testing.includes(e));
    if (testing.length) {
      let st = null; try { st = JSON.parse(fs.readFileSync(path.join(dir, 'batches', `${L.batch}.json`), 'utf8')); } catch {}
      say(`  being tested, batch ${L.batch}: ${list(testing.map(e => e.n))}`);
      for (const r of st ? leaves(st) : []) say(`    ${list(r.prs)}${r.draft ? `: https://github.com/${L.repo}/pull/${r.draft}` : ', not on GitHub yet'}`);
    }
    if (waiting.length) say('  waiting:');
    for (const e of waiting) {
      say(`    #${e.n} ${e.title} (${short(e.head)}), added by ${e.by} ${clock(e.added)}, ${forMinutes(e.added)} ago`);
      const why = e.wait || e.note; if (why) say(indent(why, '        '));
    }
    if (!L.entries.length) say('  nothing waits');
    const back = Line.outside(L);
    for (const [what, title] of [['returned', 'sent back:'], ['person', 'waiting for a person:']]) {
      const rows = back.filter(r => r.what === what); if (!rows.length) continue;
      say(`  ${title}`);
      for (const r of rows) { say(`    #${r.pr} ${r.title} (${short(r.head)}), ${clock(r.at)}: ${r.why}`); for (const u of r.runs || []) say(`        ${u}`); }
    }
  }
}
function takeOut(nums) {
  here();
  const at = workerAt(ME), all = linesHere();
  for (const n of nums) {
    const hit = all.find(({ L }) => L.entries.some(e => e.n === n)) || all.find(({ L }) => Line.outside(L).some(r => r.pr === n));
    if (!hit) { say(`✗ #${n} is not in the line`); process.exitCode = 1; continue; }
    if (at && !ownsPr(ME, at, ghJson(['pr', 'view', String(n), '-R', hit.L.repo, '--json', LINE_FIELDS], `could not read PR #${n}`))) { say(`✗ #${n} stays: a worker takes out its own PR and no other`); process.exitCode = 1; continue; }
    let tested = false;
    Line.editLine(hit.dir, (l) => {
      tested = l.entries.some(e => e.n === n && l.batch && e.batch === l.batch);
      l.entries = l.entries.filter(e => e.n !== n);
      for (const r of l.left) if (r.pr === n) r.cleared = true;
    });
    say(`✓ #${n} is out of the line${tested ? '. It was being tested: the others are tested again without it' : ''}`);
  }
}

// ── tick: one look at one PR ────────────────────────────────────────────────
const gone = (pr, why, more = {}) => ({ pr, what: 'returned', why, ...more });
// What GitHub shows of it. -> a record when it leaves the line by that alone, or null.
function leaves1(e, v, base) {
  if (v.isCrossRepository) return { pr: e.n, what: 'person', why: `#${e.n} comes from a fork, and the line never tests and never merges one. A person decides` };
  if (v.state === 'MERGED' && v.mergeCommit) return { pr: e.n, what: 'merged', why: v.headRefOid === e.head ? 'merged at the head that was added' : 'merged by somebody else, at another head than was added', commit: v.mergeCommit.oid };
  if (v.headRefOid !== e.head) return gone(e.n, `#${e.n} moved from ${short(e.head)} to ${short(v.headRefOid)} after it was added. Add it again when the new head is ready`);
  if (v.state !== 'OPEN') return gone(e.n, `#${e.n} is ${v.state.toLowerCase()} now`);
  if (v.isDraft) return gone(e.n, `#${e.n} is a draft now`);
  if (v.baseRefName !== base) return gone(e.n, `#${e.n} targets ${v.baseRefName} now, not ${base}`);
  if (v.mergeable === 'CONFLICTING') return gone(e.n, `#${e.n} conflicts with ${base}`);
  return null;
}
// A hold, a missing PASS. -> why it waits, or ''.
function mayNot(repo, e, v) {
  const word = guardSays(repo, e.n, e.head);
  if (word) return first(word);
  const g = review(v.url);
  return g.gate === 'unread' ? 'its review record could not be read' : g.gate === 'on' && !g.passed ? `it has no review PASS at ${short(e.head)}` : '';
}
// One PR as a run of CI of its own, so that its red is read by the rules of a batch's: re-run once,
// then held against the base. What was re-run is kept with the entry, and the rest is asked anew.
function byItself(L, e) {
  const r = { key: '', prs: [e.n], branch: '', phase: 'open', draft: e.n, sha: e.head, base: baseTip(L.base), rerun: e.rerun || {}, result: null, kids: null, merged: [] };
  const st = { id: `#${e.n}`, line: true, alone: true, repo: L.repo, base: L.base, prs: { [e.n]: { head: e.head } }, runs: { '': r }, made: [], notes: [], done: [], left: [], over: '', tmp: '',
    keep: () => edit((l) => { const x = l.entries.find(y => y.n === e.n); if (x) x.rerun = r.rerun; }) };
  return { st, r };
}
const redRecord = (r, pr, why) => gone(pr, `${why}${r.unknown?.length ? `. The base has no result of its own for ${r.unknown.join(', ')}, so it could not be ruled out` : ''}`, { red: true, checks: r.failed, runs: r.logs });
// What keeps it out of GitHub's own merge. -> { rec }, { wait }, { baseRed }, or {}
function ready(L, e, v) {
  const { at, checks, runs } = checksAt(L.repo, e.n, e.head);
  if (at !== e.head) return { wait: `GitHub shows it at ${short(at)}` };
  const { failed } = ownSays(checks);
  if (failed.length) {
    if (failed.some(c => runs.some(x => Number(x.databaseId) === c.run && x.status !== 'completed'))) return { wait: `${names(failed)} failed on it; waiting for the rest of that run to end` };
    const { st, r } = byItself(L, e), why = red(st, r, { failed, runs });
    if (r.result === 'base-red') return { baseRed: { why: r.why, checks: r.failed } };
    return r.result ? { rec: redRecord(r, e.n, `#${e.n} has a failed check of its own: ${r.failed.join(', ')}`) } : { wait: why || `waiting for the re-run of ${names(failed)}` };
  }
  if (v.mergeStateStatus === 'BLOCKED') return { wait: `GitHub would refuse it today (BLOCKED): ${checks.length ? 'a required check or an approval is missing on the PR itself' : 'it has no check at all, and the branch requires one or an approval'}` };
  if (v.mergeStateStatus === 'BEHIND') return { wait: 'GitHub would refuse it today (BEHIND): its branch has to be brought up to date with the base first' };
  return {};
}

// ── tick: what a pass writes down ───────────────────────────────────────────
// Records, and why others wait ({ n: why }), in one write. `over`: these were counted for a start.
function put(recs, waits = {}, fn = () => {}) {
  return edit((l) => {
    for (const [n, why] of Object.entries(waits)) { const e = l.entries.find(x => x.n === Number(n)); if (e) { if (why) e.wait = why; else { delete e.wait; delete e.over; } } }
    for (const r of recs) if (r.what === 'merged' || l.entries.some(e => e.n === r.pr)) Line.leave(l, r);
    fn(l);
  });
}
// The batch is over for the line. Written first, with the batch on the list of what is still to be
// tidied, so a tick that dies here leaves a draft PR for the next one and not a batch nobody ends.
function finish(st, recs, waits, why, fn = () => {}) {
  put(recs, waits, (l) => {
    l.batch = ''; if (!l.sweep.includes(st.id)) l.sweep.push(st.id);
    for (const e of l.entries) delete e.batch;
    fn(l);
  });
  tidy(st, why);
}
function tidy(st, why = 'its tick ended before it did') {
  if (!st.over) end(st, why); else sweep(st);
  if (st.made.some(m => !m.gone)) return;
  edit((l) => { l.sweep = l.sweep.filter(id => id !== st.id); });
  fs.rmSync(fileOf(st.id), { force: true });
}
// THE BASE IS RED: nobody is returned and nothing is started until it is not. Said once.
function baseIsRed({ why, checks }) {
  return (l) => {
    const same = l.saidRed === checks.join('\n');
    l.baseRed = { why, checks }; l.saidRed = checks.join('\n');
    if (!same) l.left.push({ at: new Date().toISOString(), repo: l.repo, base: l.base, project: l.project.sock, what: 'base-red', why, checks });
  };
}
function stillRed(L) {
  if (!L.baseRed) return false;
  const b = baseSays(L.baseRed.checks.map(name => ({ name })), baseRows(L, baseTip(L.base)));
  if (b.red.length || b.pending.length) return true;
  // No result at all on a newer tip is not green: it may be tried, and is not news if it is red again.
  edit((l) => { l.baseRed = null; if (!b.unknown.length) delete l.saidRed; });
  return false;
}

// ── tick: nothing is being tested ───────────────────────────────────────────
function idle(cfg) {
  let L = lineOf();
  const recs = [], waits = {}, here_ = [];
  for (const e of L.entries) {
    let v; try { v = ghJson(['pr', 'view', String(e.n), '-R', L.repo, '--json', LINE_FIELDS], 'it could not be read'); }
    catch (x) { if (!(x instanceof Stop)) throw x; waits[e.n] = x.message; continue; }
    const r = leaves1(e, v, L.base);
    if (r) recs.push(r); else here_.push({ e, v });
  }
  L = put(recs, waits);
  if (!here_.length || stillRed(L)) return;
  // -> why it waits, '' when nothing stops it, or null when it left
  let base = null;
  const check = ({ e, v }, full) => {
    const w = mayNot(L.repo, e, v); if (w || !full) return w;
    const r = ready(L, e, v);
    if (r.rec) { put([r.rec]); return null; }
    if (r.baseRed) base = r.baseRed;
    return r.wait || (r.baseRed ? r.baseRed.why : '');
  };
  // What was stopped is asked again at every pass, and the rest only when there is a start to make.
  const stopped = {};
  for (const x of here_.filter(y => y.e.wait)) stopped[x.e.n] = check(x, true);
  L = put([], Object.fromEntries(Object.entries(stopped).filter(([, w]) => w !== null)));
  const inLine = (x) => L.entries.some(e => e.n === x.e.n && e.head === x.e.head);
  if (!base && Line.due(L.entries, cfg)) {
    const fresh = here_.filter(x => !(x.e.n in stopped));
    for (const x of fresh) stopped[x.e.n] = check(x, false);
    let ok = here_.filter(x => stopped[x.e.n] === '');
    // One by itself is judged by its own checks below. Several are asked first whether GitHub would have them.
    if (ok.length > 1) for (const x of ok.filter(y => fresh.includes(y))) stopped[x.e.n] = check(x, true);
    ok = ok.filter(x => stopped[x.e.n] === '');
    L = put([], Object.fromEntries(Object.entries(stopped).filter(([, w]) => w !== null)), (l) => { for (const e of l.entries) if (e.wait) e.over = true; });
    ok = ok.filter(inLine);
    if (!base && ok.length > 1) { startBatch(L, ok); return; }
    if (!base && ok.length === 1) { if (cfg.size === 1 || Line.late(ok[0].e, cfg.minutes)) base = alone(L, ok[0].e); }
  }
  if (base) put([], {}, baseIsRed(base));
}
// ONE PR, ITS TIME UP AND NOBODY WITH IT: a batch of one would test what its own CI has tested.
// -> the base's red, when that is what it was
function alone(L, e) {
  const { st, r } = byItself(L, e);
  const wait = advance(st, r), says = (note_) => edit((l) => { const x = l.entries.find(y => y.n === e.n); if (x) x.note = note_; });
  if (r.result === 'base-red') return { why: r.why, checks: r.failed };
  if (r.result === 'red') { put([redRecord(r, e.n, `#${e.n} is red on ${r.failed.join(', ')}`)]); return null; }
  if (r.result !== 'green') { says(`alone in the line, so it goes in by its own checks: ${wait || 'its failed jobs are being re-run'}`); return null; }
  const v = until(() => prView(L.repo, e.n), x => x.mergeable !== 'UNKNOWN' && x.mergeStateStatus !== 'UNKNOWN');
  const rec = leaves1(e, v, L.base);
  if (rec) { put([rec]); return null; }
  const stop = mayNot(L.repo, e, v) || (v.mergeable !== 'MERGEABLE' ? 'GitHub does not say yet whether it merges cleanly' : ['BLOCKED', 'BEHIND'].includes(v.mergeStateStatus) ? ready(L, e, v).wait : '');
  if (stop) { put([], { [e.n]: stop }); return null; }
  if (!lineOf().entries.some(x => x.n === e.n && x.head === e.head)) return null;
  mergeInto(st, r, v);
  return null;
}
// The merge itself, and what comes of it in the line. -> did it go in
function mergeInto(st, r, v) {
  const m = mergeOne(st, r, v, false);
  if (m.commit) {
    r.merged.push({ n: v.number, commit: m.commit });
    note(st, `merged #${v.number} as ${short(m.commit)}`);
    put([mergedRecord(st, v.number, m.commit)]);
    return true;
  }
  refused(v.number, m.why);
  return false;
}
const mergedRecord = (st, n, commit) => ({ pr: n, what: 'merged', why: st.alone ? 'alone in the line, and its own checks are green' : 'tested in a batch, and green', commit, head: st.prs[n].head, ...(st.prs[n].title ? { title: st.prs[n].title, url: st.prs[n].url } : {}) });
// GitHub refused what it did not announce. Once is a moment's trouble; for ever would be a CI run each time.
function refused(n, why) {
  edit((l) => {
    const e = l.entries.find(x => x.n === n); if (!e) return;
    e.refused = (e.refused || 0) + 1; e.wait = `GitHub did not merge it: ${first(why)}`;
    if (e.refused >= 2) Line.leave(l, { pr: n, what: 'person', why: `GitHub refused to merge it twice: ${first(why)}` });
  });
}

// ── tick: a batch ───────────────────────────────────────────────────────────
function startBatch(L, ok) {
  const id = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(8).toString('hex').slice(0, 4)}`;
  const tip = baseTip(L.base), b = build(tip, L.base, ok.map(({ e }) => ({ n: e.n, head: e.head })), `batch ${id}`);
  const recs = b.out.map(o => gone(o.n, `#${o.n} ${o.why}`));
  if (b.in.length < 2) { put(recs); return; }
  const st = { v: 1, id, line: true, repo: L.repo, base: L.base, created: new Date().toISOString(), by: 'the merge line',
    prs: Object.fromEntries(ok.filter(({ e }) => b.in.includes(e.n)).map(({ e }) => [e.n, { head: e.head, title: e.title, url: e.url }])), left: [], runs: {}, made: [], done: [], notes: [], over: '', tmp: '' };
  Object.assign(newRun(st, '', b.in), { base: tip, sha: b.sha, tree: b.tree, phase: 'built' });
  save(st);
  put(recs, {}, (l) => { l.batch = id; for (const e of l.entries) if (b.in.includes(e.n)) { e.batch = id; delete e.note; } });
  say(`Batch ${id}:`);
  start(st, st.runs['']);
}
// Those of the batch that cannot go on with it. -> { recs, waits, out: anyone at all, baseRed }
function troubles(st, nums, merging) {
  const L = lineOf(), recs = [], waits = {}; let out = false, baseRed = null;
  for (const n of nums) {
    const e = L.entries.find(x => x.n === n && x.batch === st.id);
    if (!e) { out = true; continue; }                                    // taken out, or added again at another head
    const see = () => ghJson(['pr', 'view', String(n), '-R', st.repo, '--json', LINE_FIELDS], `could not read PR #${n}`);
    const v = merging ? until(see, x => x.state !== 'OPEN' || (x.mergeable !== 'UNKNOWN' && x.mergeStateStatus !== 'UNKNOWN')) : see();
    if (v.state === 'MERGED' && v.headRefOid === e.head) continue;       // by a tick that died after it
    const rec = leaves1(e, v, st.base); if (rec) { recs.push(rec); continue; }
    const w = mayNot(st.repo, e, v); if (w) { waits[n] = w; continue; }
    if (!merging) continue;
    const r = ready(st, e, v);
    if (r.rec) recs.push(r.rec); else if (r.baseRed) baseRed = r.baseRed; else if (r.wait) waits[n] = r.wait;
  }
  return { recs, waits, baseRed, any: out || Boolean(baseRed) || recs.length > 0 || Object.keys(waits).length > 0 };
}
// What is left was tested WITH the one that stops, and not without: back to the line with it.
function regroup(st, t) {
  finish(st, t.recs, t.waits, 'one of it could not go on, so the others are tested again without it', t.baseRed ? baseIsRed(t.baseRed) : undefined);
}
function mergeLine(st, r) {
  for (let i = 0; ; i++) {
    already(st, r, look(st, leftOf(r)).views);
    put(r.merged.filter(m => lineOf().entries.some(e => e.n === m.n && e.batch === st.id)).map(m => mergedRecord(st, m.n, m.commit)));
    if (!leftOf(r).length) break;
    if (retest(st, r)) return;
    // All of them before the first merge, and each again right before its own.
    const t = troubles(st, i ? leftOf(r).slice(0, 1) : leftOf(r), true);
    if (t.any) { regroup(st, t); return; }
    if (!mergeInto(st, r, prView(st.repo, leftOf(r)[0]))) { regroup(st, { recs: [], waits: {} }); return; }
  }
  sameTree(st, r);
  r.result = 'merged'; save(st);
  finish(st, [], {}, 'all of it is merged', (l) => { delete l.saidRed; });
}
// Left out because it conflicts with a base that moved, or with one before it.
function dropped(st) { if (st.left.length) { put(st.left.map(o => gone(o.n, `#${o.n} ${o.why}`))); st.left = []; if (lineOf().batch === st.id) save(st); } }
function stepBatch(L) {
  let st; try { st = load(L.batch); } catch (e) {
    if (!(e instanceof Stop)) throw e;
    edit((l) => { l.batch = ''; for (const x of l.entries) delete x.batch; }); return;
  }
  const root = st.runs[''];
  sweep(st);
  if (!st.over && !root.result) { const t = troubles(st, root.prs, false); if (t.any) { regroup(st, t); return; } }
  for (let i = 0; i < 20 && !st.over && !root.result; i++) {
    const whys = leaves(st).map(r => advance(st, r));
    settle(st);
    dropped(st);
    if (whys.length && whys.every(Boolean)) break;
  }
  if (st.over) { finish(st, [], {}, st.over); return; }
  if (root.result === 'green') { mergeLine(st, root); dropped(st); return; }
  if (!root.result) return;
  const recs = [];
  if (root.result === 'red' || root.result === 'clash') for (const r of Object.values(st.runs)) {
    if (r.whole) continue;
    if (r.result === 'red' && r.prs.length === 1) recs.push(redRecord(r, r.prs[0], `#${r.prs[0]} is red with nothing else in the batch: ${r.failed.join(', ')}`));
    if (r.result === 'clash') for (const n of r.pair) recs.push(gone(n, r.why, { with: r.pair.filter(x => x !== n), checks: r.failed, runs: r.logs }));
  }
  const bad = Object.values(st.runs).find(r => r.result === 'base-red' && r.failed);
  finish(st, recs, {}, `it was ${root.result}`, root.result === 'base-red' && bad ? baseIsRed({ why: bad.why, checks: bad.failed }) : undefined);
}

// ── tick: every line ────────────────────────────────────────────────────────
// -> false when another tick is at this line, which then makes the move.
function pass(dir) {
  let L = Line.readLine(dir);
  const cfg = L.project ? Line.settingsOf(L.project.dir, L.project.sock) : { on: false };
  if (!cfg.on || !(L.entries.length || L.batch || L.sweep.length || L.left.some(r => !r.said))) return;
  const free = Line.take(dir, 'tick');
  if (!free) return;
  try {
    try {
      L = Line.readLine(dir);
      if (L.entries.length || L.batch || L.sweep.length) {
        openLine(dir, L);
        // Left by a tick that was killed: whoever holds the lock is the only one in there.
        for (const t of fs.readdirSync(treesOf())) dropTree(path.join(treesOf(), t));
        git('worktree', 'prune');
        for (const ref of lines(git('for-each-ref', '--format=%(refname)', 'refs/pull').out)) if (!L.entries.some(e => ref === `refs/pull/${e.n}/head`)) git('update-ref', '-d', ref);
        for (const f of fs.readdirSync(store())) if (![L.batch, ...L.sweep].some(id => id && f.startsWith(id))) fs.rmSync(path.join(store(), f), { recursive: true, force: true });
        fetchRefs(`refs/heads/${L.base}`);
        for (const id of L.sweep) { let st; try { st = load(id); } catch { edit((l) => { l.sweep = l.sweep.filter(x => x !== id); }); continue; } tidy(st); }
        if (L.batch) stepBatch(L); else idle(cfg);
      }
    } finally {
      const news = Line.readLine(dir).left.filter(r => !r.said);
      for (const r of news) fs.writeSync(1, `${JSON.stringify(r)}\n`);
      if (news.length) Line.editLine(dir, (l) => { for (const r of l.left) if (news.some(x => x.at === r.at && x.pr === r.pr && x.what === r.what)) r.said = true; });
    }
  } finally { free(); }
}
function tick() {
  OUT = process.stderr;
  for (const dir of Line.allLines()) {
    try { pass(dir); }
    // One line's trouble is not the next one's. It is tried again at the next tick.
    catch (e) { process.exitCode = 1; process.stderr.write(`fleet-batch: ${path.basename(dir)}: ${e instanceof Stop ? e.message : e.stack}\n`); }
    finally { LINE = ''; TOP = '/'; ME = null; }
  }
}

const die = (msg, rc) => { process.stderr.write(`fleet-batch: ${msg}\n`); process.exit(rc); };
const argv = process.argv.slice(2);
const flags = argv.filter(a => a.startsWith('-')), pos = argv.filter(a => !a.startsWith('-'));
const only = (...ok) => { const bad = flags.find(f => !ok.includes(f)); if (bad) die(bad === '--admin' ? '--admin is said to the command that merges: fleet-batch step <id> --admin' : `unknown option ${bad}\nusage: ${USAGE}`, 2); };
const idArg = (s) => splitId(s) || die(`a batch id is needed (fleet-batch status lists them)\nusage: ${USAGE}`, 2);
function prArgs(words) {
  const nums = [...new Set(words.map(p => p.replace(/^#/, '')))], bad = nums.find(n => !/^[1-9]\d*$/.test(n));
  if (bad !== undefined || !nums.length) die(`${bad === undefined ? 'which PRs?' : `'${bad}' is not a PR number`}\nusage: ${USAGE}`, 2);
  return nums.map(Number);
}
try {
  if (pos[0] === 'step') { only('--admin'); step(idArg(pos[1]), flags.includes('--admin')); }
  else if (pos[0] === 'status') { only(); status(pos[1] ? idArg(pos[1]) : null); }
  else if (pos[0] === 'stop') { only(); stop(idArg(pos[1])); }
  else if (pos[0] === 'add') { only(); add(prArgs(pos.slice(1))); }
  else if (pos[0] === 'out') { only(); takeOut(prArgs(pos.slice(1))); }
  else if (pos[0] === 'line' && pos.length === 1) { only(); showLine(); }
  else if (pos[0] === 'tick' && pos.length === 1) { only(); tick(); }
  else { only('--go'); begin(prArgs(pos), flags.includes('--go')); }
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  die(e.message, 1);
}
