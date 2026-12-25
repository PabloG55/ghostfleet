// lib/gh-prs.mjs — what GitHub says about a project's pull requests and CI, for the Status page
// (lib/status.mjs). Read through this machine's own `gh` login: the request is gh's, so its token is
// never in this process, and an install with nothing configured has nothing to configure.
//
// NOBODY WAITS FOR GITHUB. ask() starts what is due and returns; get() answers with what is held, or
// with why there is nothing yet. A page that waited would be as slow as the slowest repo on it, and
// blank on the day GitHub is down.
//
// ONE READ PER REPO, HOWEVER MANY ARE LOOKING. A repo is asked about at most once every EVERY_MS,
// failed tries included, and only while somebody has the page open: nothing here is on a timer. Two
// projects that are clones of one repo share its read, and so do two people.
//
// A READ IS BOUNDED, AND SAYS WHEN IT HIT THE BOUND. Pull requests come 100 a page. The first read of
// a repo goes back WINDOW_MS or MAX_PAGES pages, whichever is first; every later one stops at what the
// last had already seen, so a busy repo costs one page and not a dozen. What was left unread is kept as
// a moment (`unread`: anything last touched before it may be missing), not as a flag, because the
// window moves on: a count is short only while that moment is still inside it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const WEEKS = 8, WEEK_MS = 7 * 86400e3, WINDOW_MS = WEEKS * WEEK_MS;
export const EVERY_MS = 5 * 60e3;
export const MAX_PAGES = 20, PAGE = 100;
const OPEN_PAGE = 50;              // each open one brings its checks with it, which is the dear half of the answer
const AT_ONCE = 3;                 // a machine short of room is not given thirty gh processes
const READ_BUDGET_MS = 90e3;       // one repo's whole read, every page of it

// Why a read has no answer. The first three are the machine's and not the repo's: once one repo hears
// one of them, the others are not asked.
//   missing   there is no gh here          login    gh is signed out, or its token was refused
//   limited   GitHub's own rate limit      slow     no answer in time
//   access    this login cannot see the repo (or it is gone)      error    anything else
export const MACHINE_WIDE = new Set(['missing', 'login', 'limited']);
export function whyOf(err, stdout = '', stderr = '') {
  if (err && err.code === 'ENOENT') return 'missing';
  if (err && (err.killed || err.signal === 'SIGKILL' || err.code === 'ETIMEDOUT')) return 'slow';
  const said = `${stderr}\n${stdout}\n${(err && err.message) || ''}`;
  if (/rate limit|RATE_LIMITED|HTTP 429/i.test(said)) return 'limited';
  if ((err && err.code === 4) || /gh auth login|Bad credentials|HTTP 401/i.test(said)) return 'login';
  if (/NOT_FOUND|Could not resolve to a Repository|FORBIDDEN|SAML|not accessible by/i.test(said)) return 'access';
  return 'error';
}

// ── which repo a project is ─────────────────────────────────────────────────────────────
// owner/name on github.com, or ''. THE HOST COUNTS: the same owner/name on another forge is somebody
// else's repo on GitHub, and its numbers would be shown as this project's. An ssh config alias stands
// for github.com by its name (`github-work`, `github.com-work`), since that is how one computer uses
// two accounts; a name with a dot after `github` that is not github.com is another server.
export function githubRepo(url) {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?([^:/\s]+)(?::\d+)?[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(String(url || '').trim());
  if (!m || !/^(?:(?:www\.|ssh\.)?github\.com|github(?:\.com)?-[\w-]+)$/i.test(m[1])) return '';
  return /^[\w.-]+$/.test(m[2]) && /^[\w.-]+$/.test(m[3]) ? `${m[2]}/${m[3]}` : '';
}
// Read out of the checkout's own config file: a git process per project per look is thirty processes
// for a line that is in a file. A worktree's config is its main checkout's.
export function originOf(dir, home = os.homedir()) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    let git = path.join(d, '.git'), st = null;
    try { st = fs.statSync(git); } catch {}
    if (st) {
      try {
        if (st.isFile()) {
          git = path.resolve(d, /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(git, 'utf8'))[1]);
          try { git = path.resolve(git, fs.readFileSync(path.join(git, 'commondir'), 'utf8').trim()); } catch {}
        }
        let mine = false;
        for (const line of fs.readFileSync(path.join(git, 'config'), 'utf8').split('\n')) {
          const sec = /^\s*\[(.+?)\]/.exec(line);
          if (sec) { mine = /^\s*remote\s+"origin"\s*$/.test(sec[1]); continue; }
          const m = mine && /^\s*url\s*=\s*(.+?)\s*$/.exec(line);
          if (m) return m[1];
        }
      } catch {}
      return '';
    }
    // Never the home folder's own repo: somebody's dotfiles are not the project under them.
    const up = path.dirname(d);
    if (up === d || up === home) return '';
  }
}

// ── the request ─────────────────────────────────────────────────────────────────────────
const MERGED = `merged: pullRequests(states: MERGED, first: ${PAGE}, after: $c, orderBy: {field: UPDATED_AT, direction: DESC}) {
  pageInfo { hasNextPage endCursor } nodes { number createdAt mergedAt updatedAt } }`;
const CI = 'statusCheckRollup { state }';
const DEPLOYS = 'nodes { environment createdAt latestStatus { state } }';
const NEWEST = 'orderBy: {field: CREATED_AT, direction: DESC}';
const HEAD = `defaultBranchRef { name target { ... on Commit { committedDate ${CI} } } }
  open: pullRequests(states: OPEN, first: ${OPEN_PAGE}, orderBy: {field: UPDATED_AT, direction: DESC}) {
    totalCount nodes { number title createdAt commits(last: 1) { nodes { commit { ${CI} } } } } }
  production: deployments(environments: ["Production", "production"], first: 1, ${NEWEST}) { ${DEPLOYS} }
  deployments(first: 20, ${NEWEST}) { ${DEPLOYS} }`;
const query = (first) => `query($o: String!, $n: String!, $c: String) { repository(owner: $o, name: $n) { ${first ? HEAD : ''} ${MERGED} } }`;

// `-f` and never `-F`: -F reads a value that looks like a number as one, and a repo can be called 2048.
// github.com is named so that a GH_HOST set for another server does not send the question there.
export function ghRun(repo, cursor, ms) {
  const [o, n] = repo.split('/');
  return new Promise((resolve) => execFile('gh',
    ['api', 'graphql', '--hostname', 'github.com', '-f', `query=${query(!cursor)}`, '-f', `o=${o}`, '-f', `n=${n}`, ...(cursor ? ['-f', `c=${cursor}`] : [])],
    { encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' } },
    (err, stdout, stderr) => {
      let r = null;
      try { r = JSON.parse(stdout).data.repository; } catch {}
      resolve(r && !err ? { repo: r } : { why: whyOf(err, stdout, stderr) });
    }));
}
const callMs = () => { const s = Number(process.env.CLAUDE_FLEET_GH_TIMEOUT); return (s > 0 ? s : 20) * 1000; };

// ── what is kept of an answer ───────────────────────────────────────────────────────────
const ms = (s) => Date.parse(s) || 0;
const CI_WORD = { SUCCESS: 'green', FAILURE: 'red', ERROR: 'red', PENDING: 'running', EXPECTED: 'running' };
const ciOf = (commit) => CI_WORD[commit?.statusCheckRollup?.state] || 'none';
const DEPLOY_OK = { SUCCESS: true, ACTIVE: true, INACTIVE: true, FAILURE: false, ERROR: false };
function headOf(r) {
  const b = r.defaultBranchRef, prod = [...(r.production?.nodes || []), ...(r.deployments?.nodes || [])]
    .filter(d => d && /^prod/i.test(d.environment || '')).sort((x, y) => ms(y.createdAt) - ms(x.createdAt))[0];
  return {
    main: b ? { name: b.name, ci: ciOf(b.target), at: ms(b.target?.committedDate) } : null,
    total: r.open?.totalCount ?? 0,
    open: (r.open?.nodes || []).filter(Boolean).map(p => ({ n: p.number, title: String(p.title || '').slice(0, 200), at: ms(p.createdAt), ci: ciOf(p.commits?.nodes?.[0]?.commit) })),
    deploy: prod ? { at: ms(prod.createdAt), ok: DEPLOY_OK[prod.latestStatus?.state] ?? null } : null,
  };
}

// One repo's read, page after page. `prev` is what is held already: a whole read of it means this one
// only goes back to the newest change it had seen. One cut short by a failure left a hole nobody would
// go back for, so after it the read starts over.
//   → { data } or { why }, or both: the pages that came before the one that failed are still true, and
// a repo with nothing held shows them as "at least".
export async function readRepo(repo, { prev = null, run = ghRun, now = Date.now, maxPages = MAX_PAGES } = {}) {
  const began = now(), start = began - WINDOW_MS;
  const whole = !prev || prev.cut;
  const back = whole ? start : Math.max(start, prev.newest);
  const merged = new Map(whole ? [] : prev.merged);
  let head = null, cursor = null, newest = whole ? 0 : prev.newest, unread = whole ? 0 : prev.unread;
  for (let page = 1; ; page++) {
    const left = READ_BUDGET_MS - (now() - began);
    const r = left > 0 ? await run(repo, cursor, Math.min(callMs(), left)) : { why: 'slow' };
    if (!r.repo) return { why: r.why, ...(head && whole ? { data: { ...head, at: began, merged, newest, unread, cut: true } } : {}) };
    head ||= headOf(r.repo);
    const nodes = (r.repo.merged?.nodes || []).filter(Boolean), info = r.repo.merged?.pageInfo || {};
    for (const p of nodes) {
      newest = Math.max(newest, ms(p.updatedAt));
      merged.set(p.number, { at: ms(p.mergedAt), took: ms(p.mergedAt) - ms(p.createdAt) });
    }
    const last = nodes.length ? ms(nodes[nodes.length - 1].updatedAt) : 0;
    if (!info.hasNextPage || !nodes.length || last < back) break;
    unread = last;                       // so far; a read that gets all the way back clears it, below
    if (page >= maxPages) return { data: { ...head, at: began, merged, newest, unread, cut: false } };
    cursor = info.endCursor;
  }
  for (const [n, p] of merged) if (p.at < start) merged.delete(n);
  return { data: { ...head, at: began, merged, newest, unread: whole ? 0 : prev.unread, cut: false } };
}

// ── the reader: one per process ─────────────────────────────────────────────────────────
export function createReader({ run = ghRun, now = Date.now, every = EVERY_MS, atOnce = AT_ONCE, maxPages = MAX_PAGES } = {}) {
  const held = new Map();                // repo -> { data, why, tried, busy }
  const queue = [];
  let running = 0, down = null;          // down: { why, at }, this machine's own reason, for every repo
  const settle = (e, r) => {
    e.busy = false;
    // A read that failed takes nothing away: what was held stays, with the age it has.
    if (r.data && (!r.why || !e.data || e.data.cut)) e.data = r.data;
    e.why = r.why || '';
  };
  async function pump() {
    while (running < atOnce && queue.length) {
      const repo = queue.shift(), e = held.get(repo);
      if (down) { settle(e, { why: down.why }); continue; }
      running++;
      readRepo(repo, { prev: e.data, run, now, maxPages }).catch(() => ({ why: 'error' })).then((r) => {
        running--;
        if (MACHINE_WIDE.has(r.why)) down = { why: r.why, at: now() };
        settle(e, r);
        pump();
      });
    }
  }
  return {
    ask(repos) {
      const t = now();
      if (down && t - down.at >= every) down = null;
      for (const repo of new Set(repos)) {
        if (!repo) continue;
        let e = held.get(repo);
        if (!e) held.set(repo, e = { data: null, why: '', tried: -Infinity, busy: false });
        if (e.busy || t - e.tried < every) continue;
        e.busy = true; e.tried = t; queue.push(repo);
      }
      pump();
    },
    // state: ok | reading (nothing yet, and it is on its way) | the word for why not. `data` may be
    // there with any of them: the last good read, whose age is its own.
    get(repo) {
      const e = held.get(repo);
      if (!e) return { state: 'reading', data: null };
      return { state: e.why || (e.data ? 'ok' : 'reading'), data: e.data };
    },
    idle: () => !running && !queue.length,
  };
}

// ── the numbers a row shows ─────────────────────────────────────────────────────────────
export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const S = (x) => Math.floor(x / 1000);
// `more`: at least this many, because the read stopped at its bound with some of the window unread. The
// weeks are the last eight of seven days each, ending now, so no bar is a part of a week.
export function prNumbers(data, now = Date.now()) {
  if (!data) return null;
  const start = now - WINDOW_MS, weeks = Array(WEEKS).fill(0), took = [];
  let last = 0;
  for (const p of data.merged.values()) {
    if (p.at < start) continue;
    weeks[Math.min(WEEKS - 1, Math.floor((p.at - start) / WEEK_MS))]++;
    took.push(p.took); last = Math.max(last, p.at);
  }
  const by = (ci) => data.open.filter(p => p.ci === ci), one = (p) => (p ? { n: p.n, title: p.title, at: S(p.at) } : null);
  const mid = median(took);
  return {
    at: S(data.at), merged: took.length, more: data.unread > start, weeks, median: mid == null ? null : S(mid), last: last ? S(last) : null,
    open: { total: data.total, more: data.total > data.open.length, red: by('red').length, running: by('running').length, green: by('green').length, none: by('none').length,
            first_red: one(by('red')[0]), first: one(data.open[0]) },
    main: data.main ? { ...data.main, at: S(data.main.at) } : null,
  };
}
