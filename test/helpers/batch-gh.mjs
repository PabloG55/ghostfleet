// test/helpers/batch-gh.mjs — a `gh` for test/helpers/batch-check.mjs, standing for GitHub over a
// bare repository on disk. Not a command of the product.
//
// ITS ANSWERS HAVE GITHUB'S SHAPES, read from a live repo with gh 2.97 and copied: the fields of
// `pr view --json`, the two kinds of row in a statusCheckRollup, `run list`, the branch's protection,
// a commit's check-runs in small letters, and the words of a refused merge. What it is asked for
// and does not know is an error, never an empty answer, so a call the command starts making is seen.
//
// THE CI IS READ OFF THE COMMIT, not scripted per scenario: `test` fails on a tree that holds a
// bad-* file, or both left.txt and right.txt, or broken.txt, and on the first attempt only when it
// holds flaky.txt. So a verdict is about what was really pushed; a batch built wrong gets the wrong one.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const F = process.env.BATCH_GH;
const W = JSON.parse(fs.readFileSync(F, 'utf8'));
const save = () => fs.writeFileSync(F, JSON.stringify(W, null, 1));
const args = process.argv.slice(2);
const die = (msg, rc = 1) => { process.stderr.write(`${msg}\n`); process.exit(rc); };
const git = (a, input) => {
  const r = spawnSync('git', ['-C', W.bare, ...a], { encoding: 'utf8', input, env: { ...process.env, GIT_AUTHOR_NAME: 'hub', GIT_AUTHOR_EMAIL: 'hub@t', GIT_COMMITTER_NAME: 'hub', GIT_COMMITTER_EMAIL: 'hub@t' } });
  return { ok: r.status === 0, out: (r.stdout || '').trim() };
};
const tip = (ref) => git(['rev-parse', '--verify', '-q', ref]).out;

const VALUED = ['-R', '--repo', '--json', '-q', '--jq', '--base', '--head', '--title', '--body-file', '--subject', '--match-head-commit', '--state', '--limit', '--commit', '-X'];
const flag = {}, pos = [];
for (let i = 0; i < args.length; i++) {
  if (VALUED.includes(args[i])) flag[args[i]] = args[++i];
  else if (args[i].startsWith('-')) flag[args[i]] = true;
  else pos.push(args[i]);
}
const body = flag['--body-file'] ? fs.readFileSync(flag['--body-file'], 'utf8') : undefined;
fs.appendFileSync(`${F}.log`, JSON.stringify({ args, body }) + '\n');
const repo = flag['-R'] || flag['--repo'] || W.repo;
if (repo !== W.repo) die(`GraphQL: Could not resolve to a Repository with the name '${repo}'. (repository)`);

function answer(data) {
  const q = flag['-q'] || flag['--jq'];
  if (!q) { process.stdout.write(JSON.stringify(data)); return; }
  const r = spawnSync('jq', ['-r', q], { input: JSON.stringify(data), encoding: 'utf8' });
  process.stdout.write(r.stdout); process.exit(r.status);
}

// ── CI ──────────────────────────────────────────────────────────────────────
const files = (sha) => git(['ls-tree', '-r', '--name-only', sha]).out.split('\n');
function passes(sha, attempt) {
  const f = files(sha);
  return !(f.some(x => x.startsWith('bad-')) || (f.includes('left.txt') && f.includes('right.txt')) || f.includes('broken.txt') || (f.includes('flaky.txt') && attempt === 1));
}
// `phase`: queued (nothing on GitHub yet), half (the first job is done and the one the branch
// requires does not exist yet, as with any job that `needs:` another), done.
function runOf(sha) {
  if (!W.runs[sha]) { W.runs[sha] = { id: 9000 + Object.keys(W.runs).length, attempt: 1 }; save(); }
  const r = W.runs[sha];
  return { ...r, done: W.phase === 'done', ok: passes(sha, r.attempt) };
}
const at = (s) => `2026-01-01T00:00:${String(s).padStart(2, '0')}Z`;
function rollup(sha) {
  if (W.phase === 'queued') return [];
  const r = runOf(sha), url = `https://github.com/${W.repo}/actions/runs/${r.id}/job/1`;
  const job = (name, status, conclusion) => ({ __typename: 'CheckRun', name, workflowName: 'ci', status, conclusion, detailsUrl: url, startedAt: at(r.attempt), completedAt: at(r.attempt + 1) });
  return [
    { __typename: 'StatusContext', context: 'license/cla', state: 'SUCCESS', startedAt: at(1), targetUrl: 'https://cla.example/x' },
    job('plan', 'COMPLETED', 'SUCCESS'),
    ...(r.done ? [job('test', 'COMPLETED', r.ok ? 'SUCCESS' : 'FAILURE'), job('docs', 'COMPLETED', 'SKIPPED')] : []),
  ];
}
// A PR's OWN checks, at its own head: `own` on the PR, [{ name, run, says }], `says` a conclusion or ''
// for one that is queued, which has no start time yet.
const ownRows = (p) => (p.own || []).map(o => ({ __typename: 'CheckRun', name: o.name, workflowName: o.name, status: o.says ? 'COMPLETED' : 'QUEUED', conclusion: o.says,
  detailsUrl: `https://github.com/${W.repo}/actions/runs/${o.run}/job/1`, startedAt: o.says ? at(o.run % 50) : '0001-01-01T00:00:00Z', completedAt: o.says ? at(o.run % 50 + 1) : '0001-01-01T00:00:00Z' }));
function runsOf(sha) {
  const p = Object.values(W.prs).find(x => x.last === sha && !x.draft);
  return p ? (p.own || []).map(o => ({ databaseId: o.run, attempt: Object.values(W.runs).find(r => r.id === o.run)?.attempt || 1, event: 'pull_request', headSha: sha, name: o.name, workflowName: o.name, status: o.says ? 'completed' : 'queued', conclusion: o.says.toLowerCase() })) : W.phase === 'queued' ? [] : [runRow(sha)];
}
function runRow(sha) {
  const r = runOf(sha);
  return { databaseId: r.id, attempt: r.attempt, event: 'pull_request', headSha: sha, name: 'ci', workflowName: 'ci',
    status: r.done ? 'completed' : 'in_progress', conclusion: r.done ? (r.ok ? 'success' : 'failure') : '' };
}

// ── pull requests ───────────────────────────────────────────────────────────
const squashed = (p, head) => git(['merge-tree', '--write-tree', tip(`refs/heads/${p.base}`), head]);
function view(p) {
  const head = (p.state === 'OPEN' && tip(`refs/heads/${p.head}`)) || p.last;
  if (head !== p.last) { p.last = head; git(['update-ref', `refs/pull/${p.number}/head`, head]); save(); }
  const can = p.state === 'OPEN' ? squashed(p, head).ok : null;
  return { number: p.number, url: `https://github.com/${W.repo}/pull/${p.number}`, state: p.state, isDraft: !!p.draft, title: p.title, body: p.body,
    baseRefName: p.base, headRefName: p.head, headRefOid: head, isCrossRepository: !!p.fork,
    mergeable: can === null ? 'UNKNOWN' : can ? 'MERGEABLE' : 'CONFLICTING',
    mergeStateStatus: can === null ? 'UNKNOWN' : !can ? 'DIRTY' : p.status || 'CLEAN',
    mergeCommit: p.merged ? { oid: p.merged } : null, statusCheckRollup: p.draft ? rollup(head) : ownRows(p) };
}
const pick = (o) => Object.fromEntries(flag['--json'].split(',').map(k => { if (!(k in o)) die(`Unknown JSON field: "${k}"`); return [k, o[k]]; }));
const find = (s) => W.prs[String(s).replace(/^.*\/pull\//, '')] || die(`GraphQL: Could not resolve to a PullRequest with the number of ${s}. (repository.pullRequest)`);
// The caller killed at this very moment: the thing is done on GitHub and nobody wrote it down.
const dies = (what) => { if (W.kill !== what) return; W.kill = ''; save(); process.kill(process.ppid, 'SIGKILL'); };
// Somebody else's commit lands on the base.
function stranger(base) {
  const t = tip(`refs/heads/${base}`), blob = git(['hash-object', '-w', '--stdin'], 'x').out;
  const tree = git(['mktree'], `${git(['ls-tree', t]).out}\n100644 blob ${blob}\tstranger-${t.slice(0, 6)}\n`).out;
  git(['update-ref', `refs/heads/${base}`, git(['commit-tree', tree, '-p', t, '-m', 'somebody else']).out]);
}

const [noun, verb, sel] = pos;
if (noun === 'pr' && verb === 'view') answer(pick(view(find(sel))));
else if (noun === 'pr' && verb === 'list') {
  answer(Object.values(W.prs).filter(p => p.head === flag['--head'] && p.state === flag['--state'].toUpperCase()).map(p => pick(view(p))));
} else if (noun === 'pr' && verb === 'create') {
  const head = tip(`refs/heads/${flag['--head']}`);
  if (!head) die('pull request create failed: GraphQL: Head sha can\'t be blank, Head ref must be a branch (createPullRequest)');
  const n = W.next++;
  W.prs[n] = { number: n, title: flag['--title'], body, base: flag['--base'], head: flag['--head'], last: head, state: 'OPEN', draft: !!flag['--draft'] };
  git(['update-ref', `refs/pull/${n}/head`, head]); save();
  dies('create');
  process.stdout.write(`https://github.com/${W.repo}/pull/${n}\n`);
} else if (noun === 'pr' && verb === 'close') {
  const p = find(sel); view(p); p.state = 'CLOSED'; save();
} else if (noun === 'pr' && verb === 'merge') {
  const p = find(sel), v = view(p);
  const not = (why) => die(`X Pull request ${W.repo}#${p.number} is not mergeable: ${why}`);
  if (v.state !== 'OPEN') die(`! Pull request ${W.repo}#${p.number} was already merged`, 0);
  if (W.refuse?.[p.number]) die(W.refuse[p.number]);
  if (v.mergeStateStatus === 'DIRTY') not('the merge commit cannot be cleanly created.');
  if (v.mergeStateStatus === 'BLOCKED' && !flag['--admin']) not('the base branch policy prohibits the merge.');
  if (flag['--match-head-commit'] && flag['--match-head-commit'] !== v.headRefOid) die('GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)');
  const base = tip(`refs/heads/${p.base}`);
  p.merged = git(['commit-tree', squashed(p, v.headRefOid).out.split('\n')[0], '-p', base, '-F', '-'], `${flag['--subject']}\n\n${body}`).out;
  git(['update-ref', `refs/heads/${p.base}`, p.merged]);
  p.state = 'MERGED';
  for (const [n, own] of Object.entries(W.turns?.[p.number] || {})) W.prs[n].own = own;
  save();
  if (W.moves?.[p.number]) git(['update-ref', ...W.moves[p.number]]);
  if (W.stranger === p.number) stranger(p.base);
  dies(`merge ${p.number}`);
} else if (noun === 'run' && verb === 'list') answer(runsOf(flag['--commit']).map(pick));
else if (noun === 'run') {
  const [sha, r] = Object.entries(W.runs).find(([, x]) => x.id === Number(sel)) || die('HTTP 404: Not Found');
  if (verb === 'view') answer(pick(runRow(sha)));
  else if (verb === 'rerun') {
    if (runRow(sha).status !== 'completed') die(`run ${sel} cannot be rerun; This workflow is already running`);
    r.attempt++; save(); dies('rerun');
  }
} else if (noun === 'api') {
  let m;
  if ((m = /^repos\/[^/]+\/[^/]+\/branches\/([^/]+)$/.exec(verb))) {
    const on = W.required.length > 0;
    answer({ name: decodeURIComponent(m[1]), protected: on, protection: { enabled: on, required_status_checks: { enforcement_level: on ? 'non_admins' : 'off', contexts: W.required, checks: W.required.map(context => ({ context, app_id: null })) } } });
  } else if (/\/rules\/branches\//.test(verb)) W.rules ? answer(W.rules) : die('gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)');
  else if ((m = /\/commits\/([0-9a-f]+)\/check-runs/.exec(verb))) answer({ check_runs: W.baseRuns ? [{ name: 'test', status: 'completed', conclusion: passes(m[1], 1) ? 'success' : 'failure' }] : [] });
  else if (/\/commits\/[0-9a-f]+\/status/.test(verb)) answer({ state: 'pending', statuses: [] });
  else die(`gh: Not Found (HTTP 404) ${verb}`);
} else die(`the stand-in gh does not know: ${args.join(' ')}`);
