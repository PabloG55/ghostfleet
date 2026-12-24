// lib/batch.mjs — what bin/fleet-batch decides from GitHub's answers, as plain functions of data:
// no `gh`, no git, no files. The command does the asking and the acting.
//
// The shapes are the ones `gh` really returns (gh 2.97, read from a live repo): a pull request's
// `statusCheckRollup` mixes CheckRun rows (name, status, conclusion, workflowName, detailsUrl) with
// StatusContext rows (context, state, targetUrl), in capitals; the REST check-runs of a commit say
// the same words in small letters.

// ── one check ───────────────────────────────────────────────────────────────
// SKIPPED and NEUTRAL count as passed, as they do for GitHub's own merge box.
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const OPEN_STATE = new Set(['PENDING', 'EXPECTED']);
const up = (s) => String(s || '').toUpperCase();

// -> 'pass' | 'fail' | 'pending'
export function resultOf(row) {
  if (row.state !== undefined && row.state !== null) return PASSED.has(up(row.state)) ? 'pass' : OPEN_STATE.has(up(row.state)) ? 'pending' : 'fail';
  if (up(row.status) !== 'COMPLETED') return 'pending';
  return PASSED.has(up(row.conclusion)) ? 'pass' : 'fail';
}

// The rollup as [{ name, run, result }], `run` being the Actions run id or null for a check some
// other service reports. One workflow can answer twice for a commit (a body edit runs it again):
// the newer answer stands. A push and a pull_request run of one workflow are two different
// answers, and the older of them must not vanish behind the newer, so the event is in the key.
//   NEWER IS THE HIGHER RUN ID, and the later start only within one run: a run that is queued may
// have no start time yet, and by the clock it would be older than the failure it is there to replace.
export function checksOf(rollup, runs = []) {
  const event = new Map(runs.map(r => [Number(r.databaseId), r.event || '']));
  const best = new Map();
  for (const row of rollup || []) {
    const name = row.name || row.context;
    if (!name) continue;
    const m = /\/actions\/runs\/(\d+)/.exec(row.detailsUrl || row.targetUrl || '');
    const run = m ? Number(m[1]) : null;
    const key = [name, row.workflowName || '', event.get(run) || ''].join('\n');
    const at = Date.parse(row.startedAt || '') || 0;
    const had = best.get(key);
    if (!had || (run && had.check.run && run !== had.check.run ? run > had.check.run : at >= had.at)) best.set(key, { at, check: { name, run, result: resultOf(row) } });
  }
  return [...best.values()].map(x => x.check);
}

// ── a whole run of CI ───────────────────────────────────────────────────────
// -> { state: 'green' | 'red' | 'wait', failed: [checks], why }
//
// GREEN IS NOT "EVERYTHING REPORTED SO FAR PASSED". A job that `needs:` others does not exist on
// GitHub until they are done, so halfway through a run every check there is can be green while the
// one the branch requires has not appeared. So a required check is looked for BY NAME and waited
// for; and where nothing is required, the workflow runs themselves must all have ended.
//   RED waits for the run of the failed check to end, because GitHub re-runs no job of a run that
// is still going.
export function judge({ checks, runs = [], required = [] }) {
  const open = runs.filter(r => r.status !== 'completed');
  const mine = required.length ? checks.filter(c => required.includes(c.name)) : checks;
  const failed = mine.filter(c => c.result === 'fail');
  const pending = mine.filter(c => c.result === 'pending');
  const missing = required.filter(n => !checks.some(c => c.name === n));
  const wait = (why) => ({ state: 'wait', failed, why });
  if (!checks.length && !runs.length) return wait('no check has started on it yet (if none ever does, this CI may skip draft PRs)');
  if (failed.length) {
    const busy = failed.filter(c => open.some(r => Number(r.databaseId) === c.run));
    return busy.length ? wait(`${names(busy)} failed; waiting for the rest of its run to end`) : { state: 'red', failed, why: `${names(failed)} failed` };
  }
  if (pending.length) return wait(`${mine.length - pending.length} of ${required.length || mine.length} checks passed; waiting for ${names(pending)}`);
  if (missing.length) return wait(open.length
    ? `waiting for ${missing.join(', ')}, which has not started yet`
    : `every run has ended and the required ${missing.join(', ')} never reported: this CI may not run it on a draft PR, or something outside it reports it`);
  if (!required.length && open.length) return wait(`waiting for ${[...new Set(open.map(r => r.workflowName || r.name))].join(', ')}`);
  return { state: 'green', failed, why: `${mine.length} ${required.length ? 'required ' : ''}check${mine.length === 1 ? '' : 's'} passed` };
}
// ── what a pull request's own checks say of it ──────────────────────────────
// Every check, required or not. A FAILED one is an answer, and it is about this PR; one that is still
// going, or that the branch requires and nobody reported, is no answer. GitHub says BLOCKED for both.
export function ownSays(checks, required = []) {
  return {
    failed: checks.filter(c => c.result === 'fail'),
    open: [...new Set(checks.filter(c => c.result === 'pending').map(c => c.name))],
    missing: required.filter(n => !checks.some(c => c.name === n)),
  };
}
export const names = (checks) => [...new Set(checks.map(c => c.name))].join(', ');

// The names a branch requires, from the two places GitHub keeps them: classic protection (the
// branch itself) and rulesets (rules/branches/<b>).
export function requiredOf(branch, rules) {
  const p = branch?.protection?.required_status_checks || {};
  return [...new Set([
    ...(p.contexts || []), ...(p.checks || []).map(c => c.context),
    ...(Array.isArray(rules) ? rules : []).filter(r => r.type === 'required_status_checks')
      .flatMap(r => (r.parameters?.required_status_checks || []).map(c => c.context)),
  ].filter(Boolean))];
}

// What the base's own commit says of the checks that failed. `rows` is its check runs and statuses.
// -> { red: [names], pending: [names], unknown: [names] }
export function baseSays(failed, rows) {
  const out = { red: [], pending: [], unknown: [] };
  for (const name of new Set(failed.map(c => c.name))) {
    const own = rows.filter(r => (r.name || r.context) === name).map(resultOf);
    if (own.includes('fail')) out.red.push(name);
    else if (own.includes('pending')) out.pending.push(name);
    else if (!own.length) out.unknown.push(name);
  }
  return out;
}

// ── the search ──────────────────────────────────────────────────────────────
export const halves = (list) => [list.slice(0, Math.ceil(list.length / 2)), list.slice(Math.ceil(list.length / 2))];

// The name of a branch this made, and the only names it deletes on a remote.
export const ID = /^\d{8}-[a-z0-9]{4}$/;
export const BRANCH = /^batch\/\d{8}-[a-z0-9]{4}(-[ab])*$/;
// `<id>` or `<id>-a-b` -> [id, 'a-b'], or null.
export function splitId(s) {
  const m = /^(\d{8}-[a-z0-9]{4})((?:-[ab])*)$/.exec(String(s || '').replace(/^batch\//, ''));
  return m ? [m[1], m[2].slice(1)] : null;
}
