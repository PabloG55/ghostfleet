#!/usr/bin/env node
// test/helpers/pushed-files-check.mjs <dir>
//
// What a push's plan and its verdict do with each thing GitHub can answer about the pull request
// behind it. The answers are test/fixtures/github/pull-request-run.json: the real ones about a real
// merge, cut down to the fields that are read, with names standing for its commits. Each case
// changes ONE thing in them, so a row goes red when the one line it is about is taken out.
//   A small server hands them out as GitHub would ($GITHUB_API_URL, which Actions sets too), since
// half the cases are about how an answer arrives: refused, cut off, never. The plan is asked in a
// checkout two commits deep and the verdict in one of a single commit, as the workflow's are.
//
// Prints a line per case: <case> TAB <plan> TAB <verdict> TAB <the reason the plan's log gives>.
//   plan      smoke or whole, and how many shards on Linux and on macOS
//   verdict   green or red, for a push given the smoke set as its plan whatever the plan job said
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = path.resolve(process.argv[2]);
const REPO = 'acme/acme-api';
const SMOKE = '1 2';                                       // the small suite's, by hand

// Nothing of the run this sits in: on a runner it has a repository, a token and a plan of its own.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|GH_|CF_|GIT_|PLAN_RESULT$)/.test(k)));
Object.assign(ENV, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' });
for (const w of ['AUTHOR', 'COMMITTER']) Object.assign(ENV, { [`GIT_${w}_NAME`]: 't', [`GIT_${w}_EMAIL`]: 't@t' });

// ── a repository with two merges in it ───────────────────────────────────────
const origin = path.join(DIR, 'origin');
const git = (...a) => execFileSync('git', a, { cwd: origin, env: ENV, encoding: 'utf8' }).trim();
const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(origin, f)), { recursive: true }); fs.writeFileSync(path.join(origin, f), s); };
fs.mkdirSync(origin, { recursive: true });
for (const f of ['affected.mjs', 'shard-plan.mjs', 'shard-verdict.sh'].map((x) => `test/helpers/${x}`).concat('lib/is-main.mjs')) {
  put(f, '');
  fs.copyFileSync(path.join(ROOT, f), path.join(origin, f));
}
const names = ['syntax', 'no real project name in the tree', 'one', 'two', 'three', 'four'];
put('test/run.sh', ['#!/usr/bin/env bash', 'group() { :; }',
  ...names.flatMap((n, i) => [`group "${n}"`, i < 2 ? 'true' : '. "$ROOT/lib/common.sh"']), '# ── epilogue', ''].join('\n'));
for (const t of ['shard-times.tsv', 'shard-times.macos.tsv']) put(`test/${t}`, names.map((n, i) => `${i < 2 ? 1 : 600}\t${n}\n`).join(''));
put('lib/common.sh', 'X=1\n');
put('docs/guide.md', '# a guide\n');
git('init', '-q', '-b', 'staging');
const commit = (msg) => { git('add', '-A'); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD'); };
const older = commit('older');
put('docs/guide.md', '# a longer guide\n');
const before = commit('before');
// A pull request up to date with the branch, GitHub's merge of it, and the squash that was pushed.
const merged = (branch, file) => {
  git('checkout', '-q', '-b', `${branch}-head`, before);
  fs.appendFileSync(path.join(origin, file), 'more\n');
  const head = commit(branch), tree = git('rev-parse', 'HEAD^{tree}');
  const merge = git('commit-tree', tree, '-p', before, '-p', head, '-m', 'merge');
  const pushed = git('commit-tree', tree, '-p', before, '-m', 'squash');
  git('branch', branch, pushed);
  return { branch, head, tree, merge, pushed, before };
};
const WHOLE = merged('whole', 'lib/common.sh');            // most groups read it: the whole suite
const PART = merged('part', 'docs/guide.md');              // prose: the smoke set
const clone = (to, branch, depth) => { execFileSync('git', ['clone', '-q', '--depth', String(depth), '--branch', branch, `file://${origin}`, to], { env: ENV }); return to; };
const two = new Map([WHOLE, PART].map((m) => [m, clone(path.join(DIR, `two-${m.branch}`), m.branch, 2)]));

// ── the cases ────────────────────────────────────────────────────────────────
// edit: what is different in the answers. how: how one of them arrives. once: only the first time.
const run = (a) => a.runs.workflow_runs[0];
const job = (a, name) => a.jobs.jobs.find((j) => j.name === name);
const X = 'f'.repeat(40);
const another = (a, more) => { a.runs.workflow_runs.push({ ...structuredClone(run(a)), id: 7, ...more }); a.runs.total_count++; };
const CASES = {
  'same files': {},
  'run from an older base': { edit: (a) => { a.merge.parents[0].sha = older; } },
  'token refused': { env: { GH_TOKEN: 'not-for-this' }, how: { all: 'token' } },
  'one failure on the way': { how: { runs: 'error' }, once: true },
  'older red run': { edit: (a) => another(a, { run_number: 1, conclusion: 'failure', run_started_at: '2026-01-01T00:00:00Z' }) },

  'another tree': { edit: (a) => { run(a).head_commit.tree_id = X; } },
  'run tested another tree': { edit: (a) => { a.merge.tree.sha = X; } },
  'run tested another head': { edit: (a) => { a.merge.parents[1].sha = X; } },
  'run tested another pull request': { edit: (a) => { run(a).referenced_workflows[0].ref = 'refs/pull/1/merge'; } },
  'run names no merge': { edit: (a) => { run(a).referenced_workflows = []; } },
  'head without the staging of before': { edit: (a) => { a.compare.merge_base_commit.sha = older; } },
  'run was a part': { of: PART },
  'base not to be had': { edit: (a) => { a.merge.parents[0].sha = X; } },
  'run red': { edit: (a) => { run(a).conclusion = 'failure'; } },
  'run cancelled': { edit: (a) => { run(a).conclusion = 'cancelled'; } },
  'run still going': { edit: (a) => { Object.assign(run(a), { status: 'in_progress', conclusion: null }); } },
  'platform red': { edit: (a) => { job(a, 'test (macos-latest)').conclusion = 'failure'; } },
  'platform cancelled': { edit: (a) => { job(a, 'test (ubuntu-24.04)').conclusion = 'cancelled'; } },
  'platform skipped': { edit: (a) => { job(a, 'test (ubuntu-latest)').conclusion = 'skipped'; } },
  'platform still going': { edit: (a) => { Object.assign(job(a, 'test (macos-latest)'), { status: 'in_progress', conclusion: null }); } },
  'platform missing': { edit: (a) => { job(a, 'test (ubuntu-24.04)').name = 'test (another)'; } },
  'shard red': { edit: (a) => { job(a, 'shards (macos-latest) / shard 3').conclusion = 'failure'; } },
  'newer red run': { edit: (a) => another(a, { run_number: 9999, conclusion: 'failure', run_started_at: '2028-01-01T00:00:00Z' }) },
  'older run started again': { edit: (a) => another(a, { run_number: 1, run_started_at: '2028-01-01T00:00:00Z' }) },
  'runs not all listed': { edit: (a) => { a.runs.total_count = 101; } },
  'run of another event': { edit: (a) => { run(a).event = 'workflow_dispatch'; } },
  'run of another workflow': { edit: (a) => { run(a).path = '.github/workflows/other.yml'; } },
  'run of a fork': { edit: (a) => { run(a).head_repository.full_name = 'someone/acme-api'; } },
  'fork': { edit: (a) => { a.pulls[0].head.repo.full_name = 'someone/acme-api'; } },
  'no pull request': { edit: (a) => { a.pulls = []; } },
  'pull request not merged': { edit: (a) => { a.pulls[0].merged_at = null; } },
  'pull request into another branch': { edit: (a) => { a.pulls[0].base.ref = 'main'; } },
  'pull request of another commit': { edit: (a) => { a.pulls[0].merge_commit_sha = X; } },
  'no staging of before': { before: '' },
  'another checkout': { env: { GITHUB_SHA: X } },

  'refused': { how: { pulls: 'refused' } },
  'empty': { how: { merge: 'empty' } },
  'cut off': { how: { jobs: 'cut' } },
  'no JSON': { how: { compare: 'html' } },
  'too late': { how: { runs: 'late' }, env: { CF_ASK_MS: '1500' } },
  'another shape': { edit: (a) => { a.pulls = { message: 'hello' }; } },
};

// ── GitHub ───────────────────────────────────────────────────────────────────
const real = fs.readFileSync(path.join(ROOT, 'test/fixtures/github/pull-request-run.json'), 'utf8');
const cases = Object.entries(CASES).map(([name, c]) => {
  const m = c.of || WHOLE;
  const answers = JSON.parse(real.replace(/<(pushed|head|before|merge|tree)>/g, (_, k) => m[k]));
  c.edit?.(answers);
  return { name, m, how: {}, env: {}, before, ...c, answers, asked: [] };
});
const routeOf = (c, url) => [
  ['pulls', `commits/${c.m.pushed}/pulls`], ['runs', 'actions/workflows/test.yml/runs'], ['jobs', `actions/runs/${c.answers.runs.workflow_runs[0].id}/jobs`],
  ['compare', `compare/${c.before}...${c.m.head}`], ['merge', `git/commits/${c.m.merge}`],
].find(([, p]) => url.pathname.endsWith(`/repos/${REPO}/${p}`))?.[0];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const c = cases[Number(url.pathname.split('/')[1])];
  const route = c && routeOf(c, url);
  const body = JSON.stringify(c?.answers[route]) || '';
  c?.asked.push(route);
  const first = c?.asked.filter((r) => r === route).length === 1;
  const how = c && (c.how.all || (c.once && !first ? '' : c.how[route]));
  const send = (status, s, length = Buffer.byteLength(s)) => { res.writeHead(status, { 'content-type': 'application/json', 'content-length': length }); res.write(s); };
  if (!route) { send(404, '{}'); return res.end(); }
  if (how === 'late') return undefined;
  if (how === 'cut') { send(200, body.slice(0, body.length >> 1), body.length); return setTimeout(() => res.destroy(), 20); }
  if (how === 'refused' || (how === 'token' && req.headers.authorization)) send(403, '{"message":"API rate limit exceeded"}');
  else if (how === 'error') send(502, '');
  else send(200, how === 'empty' ? '' : how === 'html' ? '<html>' : body);
  return res.end();
});

// ── the plan and the verdict ─────────────────────────────────────────────────
const sh = (cwd, env, cmd, ...args) => new Promise((done) => {
  const p = spawn(cmd, args, { cwd, env: { ...ENV, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => done({ code, out }));
});
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const plan = async (c, i, event) => {
  const f = path.join(DIR, `plan-${i}-${event}`);
  const r = await sh(two.get(c.m), { ...pushEnv(c, i), GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: f, GITHUB_STEP_SUMMARY: `${f}.md` }, process.execPath, 'test/helpers/affected.mjs', 'ci');
  const o = Object.fromEntries(read(f).split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const shards = ['ubuntu', 'macos'].map((p) => (o[`shards-${p}`] ? JSON.parse(o[`shards-${p}`]).length : '?')).join('/');
  const line = (/^(the smoke set|the whole suite), because (.*): \d+ .*groups$/m.exec(r.out) || []);
  const kind = o.groups === SMOKE ? 'smoke' : o.groups === '' ? 'whole' : `groups ${o.groups}`;
  // The log, the job's summary and the plan itself have to say the same.
  const told = line[1] === `the ${kind}${kind === 'smoke' ? ' set' : ' suite'}` && read(`${f}.md`).includes(line[0]);
  return { plan: `${kind} ${shards}`, why: told ? line[2] : `NOT SAID: ${r.out}`.replace(/\s+/g, ' '), out: r.out };
};
const records = (groups) => {                              // what one shard that ran <groups> leaves
  const d = path.join(DIR, `ran-${groups.replace(/ /g, '-')}`, 'groups-run-ubuntu-latest-1-of-1');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'groups-run.txt'), groups.split(' ').map((n) => `${n}\t${names[n - 1]}\n`).join('') + '9\t#end\n');
  return path.dirname(d);
};
const verdict = async (c, i, event, groups = SMOKE) => {
  const at = clone(path.join(DIR, `one-${i}-${event}-${groups.length}`), c.m.branch, 1);
  const r = await sh(at, { ...pushEnv(c, i), GITHUB_EVENT_NAME: event, PLAN_RESULT: 'success', CF_PLAN: groups },
    'bash', 'test/helpers/shard-verdict.sh', 'ubuntu-latest', 'success', records(groups));
  return { verdict: r.code ? 'red' : 'green', out: r.out };
};
function pushEnv(c, i) {
  const ev = path.join(DIR, `event-${i}.json`);
  fs.writeFileSync(ev, JSON.stringify({ before: c.before }));
  return { GITHUB_API_URL: `http://127.0.0.1:${server.address().port}/${i}`, GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: REPO,
    GITHUB_REF: 'refs/heads/staging', GITHUB_SHA: c.m.pushed, GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/test.yml@refs/heads/staging`, GITHUB_EVENT_PATH: ev, ...c.env };
}

await new Promise((up) => { server.listen(0, '127.0.0.1', up); });
const lines = [];
const todo = cases.map((c, i) => async () => {
  const p = await plan(c, i, 'push');
  c.asked.length = 0;                                      // `once` counts afresh for the verdict
  const v = await verdict(c, i, 'push');
  lines.push([c.name, p.plan, v.verdict, p.why].join('\t'));
});
// The same push and the same green run, with a plan that leaves out half of the smoke set.
const same = cases[0];
todo.push(async () => {
  const v = await verdict(same, 0, 'push', '1');
  lines.push(['plan without the smoke set', '-', v.verdict, (/::error::(.*)/.exec(v.out) || [])[1]].join('\t'));
});
// A PULL REQUEST ASKS NOBODY. Its own copies of the two cases, so what they were asked is theirs.
for (const of of [WHOLE, PART]) {
  const i = cases.length;
  const c = { ...same, name: `a pull request, ${of.branch}`, m: of, asked: [] };
  cases.push(c);
  todo.push(async () => {
    const p = await plan(c, i, 'pull_request');
    const v = await verdict(c, i, 'pull_request');
    const said = [/THE WHOLE SUITE \(6 groups\), because:|2 of 6 groups, ~/.exec(p.out), /2 of 6 groups\*\*, the ones this pull request's diff can reach/.exec(v.out)].every(Boolean);
    lines.push([c.name, p.plan, v.verdict, `${said ? 'in its own words' : 'IN OTHER WORDS'}, ${c.asked.length} questions`].join('\t'));
  });
}
// A few at a time: each is a handful of short processes.
await Promise.all(Array.from({ length: 4 }, async () => { while (todo.length) await todo.shift()(); }));
server.closeAllConnections?.();
server.close();
console.log(lines.join('\n'));
