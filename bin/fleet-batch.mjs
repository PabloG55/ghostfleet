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
import { cfgFor } from '../lib/projects.mjs';

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'fleet-batch <pr> <pr> … [--go] | status [<id>] | step <id> [--admin] | stop <id>   (--help says more)';
const PR_FIELDS = 'number,url,state,isDraft,title,body,baseRefName,headRefName,headRefOid,mergeable,mergeStateStatus,mergeCommit';
// How long GitHub is given to notice what was just done, between two looks.
const PAUSE = Number(process.env.CLAUDE_FLEET_BATCH_PAUSE_MS ?? 2000);

class Stop extends Error {}
const say = (s = '') => process.stdout.write(`${s}\n`);
const short = (sha) => String(sha || '').slice(0, 7);
const list = (nums) => nums.map(n => `#${n}`).join(' ');
const indent = (s, by = '      ') => s.split('\n').map(l => (l ? by + l : l)).join('\n');
const nap = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// ── running things ──────────────────────────────────────────────────────────
// A git run from inside a hook carries that hook's repository in these, and they beat the cwd.
const ENV = { ...process.env };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete ENV[k];
let TOP = process.cwd();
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
  return { sock, dir, cwd, env };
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
const fetchRefs = (...refs) => must(git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', ...refs), 'could not fetch from the remote');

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-batch-'));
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
const store = () => path.join(ME.dir, 'batches');
const fileOf = (id) => path.join(store(), `${id}.json`);
function save(st) {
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
    const p = run('git', ['push', '--quiet', `--force-with-lease=refs/heads/${r.branch}:${there}`, 'origin', `${r.sha}:refs/heads/${r.branch}`], { timeout: 1_800_000 });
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
  if (!r.result && r.prs.length === 1) { r.result = 'red'; r.why = `${list(r.prs)} is red with nothing else in the batch: ${r.failed.join(', ')}`; }
  if (r.result) note(st, `${runId(st, r)}: ${r.why}`);
  else {
    // Both halves on one tip, so that what they say can be put side by side.
    const tip = baseTip(st.base);
    r.kids = halves(r.prs).map((prs, i) => { const k = newRun(st, [r.key, 'ab'[i]].filter(Boolean).join('-'), prs); k.base = tip; return k.key; });
    note(st, `${runId(st, r)}: still red on ${r.failed.join(', ')}. Split: ${r.kids.map(k => `${list(st.runs[k].prs)} as ${st.id}-${k}`).join(', and ')}`);
  }
  sweep(st);
  return '';
}
function restart(st, r, why) {
  for (const k of Object.keys(st.runs)) if (r.kids && k !== r.key && k.startsWith(r.key ? `${r.key}-` : '')) { drop(st, st.runs[k].branch); delete st.runs[k]; }
  Object.assign(r, { phase: 'new', base: '', sha: '', tree: '', rerun: {}, result: null, kids: null, flaky: undefined });
  note(st, why);
}
// What two finished halves say of the whole, from the smallest up.
function settle(st) {
  for (const r of Object.values(st.runs).filter(x => x.kids && !x.result).sort((x, y) => y.key.length - x.key.length)) {
    const [a, b] = r.kids.map(k => st.runs[k]);
    if (!a.result || !b.result) continue;
    if (a.result !== 'green' || b.result !== 'green') r.result = [a, b].some(x => x.result === 'base-red') ? 'base-red' : 'red';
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

// ── GREEN: merge every one of them, at the head that was tested ─────────────
function mergeAll(st, r, admin) {
  const left = () => r.prs.filter(n => !r.merged.some(m => m.n === n));
  const inOut = () => `merged: ${r.merged.length ? r.merged.map(m => `#${m.n} (${short(m.commit)})`).join(' ') : 'none'}. Not merged: ${list(left())}`;
  const { views, moved } = look(st, left());
  already(st, r, views);
  if (moved.length) {
    if (r.key) dropPart(st, r, `refused: ${moved.join('; ')}. ${inOut()}. Start a new batch`);
    else end(st, `refused: ${moved.join('; ')}`);
    return;
  }
  const again = () => {
    const s = strangers(st, r);
    if (!s || !left().length) return false;
    const rest = left(), done = r.merged;
    st.done.push(...done); r.merged = []; r.prs = rest;
    restart(st, r, `${st.base} moved to ${short(s.tip)} (${s.others.length} commit${s.others.length === 1 ? '' : 's'} that ${s.others.length === 1 ? 'is' : 'are'} not of this batch), and ${list(rest)} ${rest.length === 1 ? 'was' : 'were'} not tested on that. ${done.length ? `Merged before it moved: ${list(done.map(m => m.n))}. ` : 'Nothing was merged. '}Testing again on the new tip`);
    start(st, r);
    return true;
  };
  if (again()) return;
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
      if (again()) return;
      allowed(st, [n]);
    }
    first = false;
    // The message is the PR's own words and nothing GitHub would compose around them.
    const v = until(() => prView(st.repo, n), x => x.mergeable !== 'UNKNOWN');
    // After the words were read, so that what the checks said is said of these words or of newer ones.
    const [[, o]] = own([n]);
    const past = [...o.open.map(c => `${c} (still going)`), ...o.missing.map(c => `${c} (no result)`)];
    if (admin && past.length) note(st, `#${n}: --admin goes past its own ${past.join(', ')}`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-batch-body-')), body = path.join(dir, 'body.md');
    fs.writeFileSync(body, v.body || '');
    let c, after;
    for (let i = 0; i < 3; i++) {
      c = gh('pr', 'merge', String(n), '-R', st.repo, '--squash', '--match-head-commit', st.prs[n].head,
        '--subject', `${v.title} (#${n})`, '--body-file', body, ...(admin ? ['--admin'] : []));
      // GitHub says this for a moment after the merge before it. Only that is tried again.
      if (c.ok || !/base branch was modified/i.test(c.err) || strangers(st, r)) break;
      nap(PAUSE);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    after = c.ok ? until(() => prView(st.repo, n), x => x.state === 'MERGED') : prView(st.repo, n);
    if (after.state !== 'MERGED' || !after.mergeCommit) {
      const why = c.ok ? 'GitHub took the merge and the PR is still open (a merge queue?)' : c.err;
      note(st, `stopped at #${n}: ${why}`);
      throw new Stop(`#${n} was not merged. ${inOut()}.\n  Step again when that is settled: it goes on from there`);
    }
    r.merged.push({ n, commit: after.mergeCommit.oid });
    note(st, `merged #${n} as ${short(after.mergeCommit.oid)}`);
  }

  // Squashing one by one can end somewhere else than merging them did, so it is looked at.
  fetchRefs(`refs/heads/${st.base}`);
  const tip = baseTip(st.base), last = r.merged.at(-1).commit;
  const treeOf = (c) => must(git('rev-parse', `${c}^{tree}`), 'could not read the merged tree');
  if (treeOf(tip) === r.tree) note(st, `${st.base} at ${short(tip)} is exactly the tree that was tested`);
  else {
    const files = lines(git('diff', '--name-only', r.tree, treeOf(tip)).out);
    note(st, `${st.base} at ${short(tip)} is NOT the tree that was tested: ${files.length} file${files.length === 1 ? '' : 's'} differ (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''})`
      + (treeOf(last) === r.tree ? `. This batch's own last merge, ${short(last)}, was; the rest came after it` : '. Look at it before you build on it'));
  }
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

function plan(repo, nums) {
  const ok = [], rows = [], by = new Map();
  let base = '';
  const gates = { on: [], off: [], none: [], unread: [] };
  for (const n of nums) {
    const why = [];
    const got = gh('pr', 'view', String(n), '-R', repo, '--json', PR_FIELDS);
    if (!got.ok) { rows.push({ n, why: [`could not be read: ${got.err.split('\n')[0]}`] }); continue; }
    const v = JSON.parse(got.out);
    if (v.state !== 'OPEN') { rows.push({ n, v, why: [`is ${v.state.toLowerCase()}`] }); continue; }
    base ||= v.baseRefName;
    if (v.isDraft) why.push('is a draft');
    if (v.baseRefName !== base) why.push(`targets ${v.baseRefName}, and the batch goes to ${base}`);
    if (v.mergeable === 'CONFLICTING') why.push(`conflicts with ${v.baseRefName}`);
    const g = review(v.url);
    gates[g.gate].push(n);
    const word = guardSays(repo, n, v.headRefOid);
    if (word) { by.set(word, [...(by.get(word) || []), n]); why.push('is refused by the merge guard, below'); }
    // The guard has said this too. Asked of the record as well, because "on" must never pass unread.
    else if (g.gate === 'on' && !g.passed) why.push(`has no review PASS at ${short(v.headRefOid)}`);
    const { failed } = ownChecks(repo, n, v.headRefOid);
    if (failed.length) why.push(`has a failed check of its own: ${names(failed)}. Fix it, or re-run it`);
    rows.push({ n, v, why, g });
    if (!why.length) ok.push({ n, head: v.headRefOid, title: v.title, url: v.url, status: v.mergeStateStatus });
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

const die = (msg, rc) => { process.stderr.write(`fleet-batch: ${msg}\n`); process.exit(rc); };
const argv = process.argv.slice(2);
const flags = argv.filter(a => a.startsWith('-')), pos = argv.filter(a => !a.startsWith('-'));
const only = (...ok) => { const bad = flags.find(f => !ok.includes(f)); if (bad) die(bad === '--admin' ? '--admin is said to the command that merges: fleet-batch step <id> --admin' : `unknown option ${bad}\nusage: ${USAGE}`, 2); };
const idArg = (s) => splitId(s) || die(`a batch id is needed (fleet-batch status lists them)\nusage: ${USAGE}`, 2);
try {
  if (pos[0] === 'step') { only('--admin'); step(idArg(pos[1]), flags.includes('--admin')); }
  else if (pos[0] === 'status') { only(); status(pos[1] ? idArg(pos[1]) : null); }
  else if (pos[0] === 'stop') { only(); stop(idArg(pos[1])); }
  else {
    only('--go');
    const nums = [...new Set(pos.map(p => p.replace(/^#/, '')))];
    const bad = nums.find(n => !/^[1-9]\d*$/.test(n));
    if (bad !== undefined || !nums.length) die(`${bad === undefined ? 'which PRs?' : `'${bad}' is not a PR number`}\nusage: ${USAGE}`, 2);
    begin(nums.map(Number), flags.includes('--go'));
  }
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  die(e.message, 1);
}
