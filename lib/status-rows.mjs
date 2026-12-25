// lib/status-rows.mjs — the Status page's rows: which state a project is in, the order they are listed
// in, what the strip above them adds up to, and how a paired machine's rows join this one's.
//
// Pure, and with nothing of Node in it, because three things ask it: the server (lib/status.mjs, fleet-
// serve /api/status), the demo data behind the same page (web/api.js), and the suite. One rule, so the
// demo cannot order what the real page would not.
//
// WHAT NOBODY MEASURED IS null, NEVER 0. A project whose GitHub could not be read has `prs: null`, a
// machine whose sessions could not be read has `sessions: null`, and the page says so in words. A zero
// is a reading: it was asked, and there are none.
//
// A row (every time in epoch seconds):
//   { project, profile, repo,
//     sessions: null | { total, working: [name…], need: [name…], last },
//     waiting:  { read, fresh, older, newest: null | { text, since } },   read: false = no lead keeps a list there, null = not read
//     github:   'ok' | 'none' | 'reading' | why (lib/gh-prs.mjs),  prs: null | prNumbers(),
//     deploy:   null | { at, ok, from: 'memory' | 'github' } }
export const WINDOW_S = 8 * 7 * 86400;
// A question older than this is still his, and no longer the first thing to look at.
export const FRESH_S = 3 * 86400;
export const STATES = ['wait', 'red', 'work', 'pr', 'old', 'ok', 'quiet'];

// First match wins, and the list above is the order on the page.
export function stateOf(r, now) {
  const w = r.waiting || {}, s = r.sessions, p = r.prs;
  if (s?.need.length || w.fresh) return 'wait';
  if (p && (p.main?.ci === 'red' || p.open.red)) return 'red';
  if (s?.working.length) return 'work';
  if (p?.open.total) return 'pr';
  if (w.older) return 'old';
  // NOTHING IN EIGHT WEEKS HAS TO HAVE BEEN LOOKED FOR. A repo still being read, or one that could not
  // be, may have a week of merges in it: folding it away would say something nobody knows.
  if (!s || (!p && r.github !== 'none')) return 'ok';
  const moved = (at) => !!at && now - at < WINDOW_S;
  return p?.merged || moved(p?.main?.at) || moved(s.last) || moved(r.deploy?.at) ? 'ok' : 'quiet';
}
export function sortRows(rows, now) {
  return rows.map(r => ({ ...r, state: stateOf(r, now) })).sort((a, b) =>
    STATES.indexOf(a.state) - STATES.indexOf(b.state)
    || (b.sessions?.need.length || 0) - (a.sessions?.need.length || 0)
    || (b.waiting?.fresh || 0) - (a.waiting?.fresh || 0)
    || a.project.localeCompare(b.project) || String(a.profile).localeCompare(String(b.profile)));
}

// The strip. PULL REQUESTS ARE COUNTED ONCE PER REPO: a project that is on two machines, or cloned
// twice on one, is two rows about the same pull requests. `of` is how many there were to read, so a
// total with a gap in it can say so.
export function totals(rows) {
  const read = rows.filter(r => r.sessions), repos = new Map();
  for (const r of rows) {
    if (r.github === 'none') continue;
    const k = r.repo || `${r.project}\n${r.profile}`, was = repos.get(k);
    if (!was || (r.prs?.at || 0) > (was.prs?.at || 0)) repos.set(k, r);
  }
  const seen = [...repos.values()].filter(r => r.prs), sum = (f) => seen.reduce((n, r) => n + f(r.prs.open), 0);
  return {
    waiting: rows.some(r => r.sessions || r.waiting?.read) ? rows.filter(r => r.state === 'wait').length : null,
    working: read.length ? read.reduce((n, r) => n + r.sessions.working.length, 0) : null, working_read: read.length, working_of: rows.length,
    open: seen.length ? sum(o => o.total) : null, red: sum(o => o.red), red_more: seen.some(r => r.prs.open.more), open_read: seen.length, open_of: repos.size,
  };
}

// This machine's report and what the paired ones answered: [{ key, label, last_seen, status, json }],
// or null with none paired. A MACHINE THAT IS NOT IN THE LIST IS NAMED, with which of three things it is:
//   away     it did not answer
//   old      it answered, and does not know the question: its ghostfleet is from before this page
//   failed   it knows it and could not say
// Its projects are missing from the page either way, and a page without them and without a word would
// say nothing is waiting there.
const missing = (status) => (!status || status === 401 ? 'away' : [400, 403, 404, 405].includes(status) ? 'old' : 'failed');
export function mergeStatus(local, answers, self) {
  const now = local.at;
  const done = (rows, machines) => { const sorted = sortRows(rows, now); return { ok: true, at: now, rows: sorted, machines, totals: totals(sorted) }; };
  const mine = { key: '', label: self || '', self: true, state: 'ok', read: local.read };
  if (!answers) return done(local.rows, [mine]);
  const rows = local.rows.map(r => ({ ...r, host: self, host_key: '' })), machines = [mine];
  for (const a of answers) {
    const m = { key: a.key, label: a.label, self: false, last_seen: a.last_seen };
    if (a.status !== 200 || !Array.isArray(a.json?.rows)) { machines.push({ ...m, state: missing(a.status === 200 ? 500 : a.status) }); continue; }
    // Another machine's version of this file wrote these rows. One this one cannot read costs that
    // machine its place on the page, and not the page.
    let theirs;
    try {
      theirs = a.json.rows.map(r => ({ ...r, project: `${r.project}@${a.key}`, host: a.label, host_key: a.key }));
      totals(sortRows(theirs, now));
    } catch { machines.push({ ...m, state: 'failed' }); continue; }
    machines.push({ ...m, state: 'ok', read: a.json.machines?.find(x => x.self)?.read || {} });
    rows.push(...theirs);
  }
  return done(rows, machines);
}
