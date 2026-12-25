// lib/status.mjs — one row per project for the Status page, from what this machine already knows.
//
// fleet-serve's /api/status hands it the readings it has (the shared digest, what the leads hold for
// the owner) and this adds the two it does not: GitHub (lib/gh-prs.mjs) and the last deploy. What a row
// means, its state and its place in the list are lib/status-rows.mjs.
//
// NOTHING HERE WAITS ON SOMETHING SLOW. GitHub is asked and not awaited. The digest is awaited for
// DIGEST_WAIT_MS; past that the last one answers, for as long as it is worth reading, and the page says
// how old it is. A machine under load took longer over its digest than the page took to give up on it,
// so without this every look at it was "not measured" on exactly the day somebody was looking.
import path from 'node:path';
import { statSync } from 'node:fs';
import { scanLog, LOG, privacyFor } from './know.mjs';
import { fleetDirFor } from './projects.mjs';
import { createReader, githubRepo, originOf, prNumbers } from './gh-prs.mjs';
import { FRESH_S } from './status-rows.mjs';

export { mergeStatus } from './status-rows.mjs';
const DIGEST_WAIT_MS = 5000, DIGEST_KEEP_S = 180;
const nowS = () => Math.floor(Date.now() / 1000);
const profileOf = (p) => (!p || p === 'default' ? 'work' : p);
const keyOf = (profile, name) => `${profileOf(profile)}\0${name}`;

let kept = null;                         // the last digest that came: { at, json }
export async function digestSoon(run, { wait = DIGEST_WAIT_MS, now = nowS } = {}) {
  const got = Promise.resolve(run).then(json => { if (json && Array.isArray(json.projects)) kept = { at: json.at || now(), json }; return json; }, () => null);
  let timer;
  await Promise.race([got, new Promise(r => { timer = setTimeout(r, wait); })]);
  clearTimeout(timer);
  return kept && now() - kept.at <= DIGEST_KEEP_S ? kept : null;
}

// ── the last deploy the fleet saw ───────────────────────────────────────────────────────
// Out of the memory's own log (lib/know.mjs): a deploy somebody recorded, and the ones a turn ran. The
// log runs to tens of megabytes and only grows, so each read starts where the last ended, and only a
// line that can hold a deploy is parsed.
//   THE MEMORY'S PRIVACY IS THE MEMORY'S. A project kept private, sealed or out of it has no deploy
// here, as it has no event in /api/know/events, whoever is asking.
const logs = new Map();                  // file -> { ino, end, deploys: [{ id, key, at, ok }], gone }
const WORTH = ['"kind":"deploy"', '"deploys":[{', '"kind":"forget"'];
function deploysIn(file) {
  let st; try { st = statSync(file); } catch { return []; }
  let l = logs.get(file);
  if (!l || l.ino !== st.ino || st.size < l.end) logs.set(file, l = { ino: st.ino, end: 0, deploys: [], gone: new Set() });
  if (st.size > l.end) l.end = scanLog(file, l.end, (e) => {
    if (e.kind === 'forget') { if (e.f?.target) l.gone.add(e.f.target); return; }
    if (e.seal || (e.priv && e.priv !== 'include')) return;
    const ran = e.kind === 'deploy' ? [e.f || {}] : e.f?.deploys || [];
    if (ran.length) l.deploys.push({ id: e.id, key: keyOf(e.profile, e.project), at: Math.floor(e.t / 1000), ok: ran[ran.length - 1].ok !== false });
  }, (line) => WORTH.some(w => line.includes(w)));
  return l.deploys.filter(d => !l.gone.has(d.id));
}
export function lastDeploys(list) {
  const last = new Map();
  for (const dir of new Set(list.map(fleetDirFor)))
    for (const d of deploysIn(path.join(dir, LOG))) if (d.at >= (last.get(d.key)?.at || 0)) last.set(d.key, d);
  return new Map(list.flatMap(t => {
    const d = last.get(keyOf(t.profile, t.name));
    return d && privacyFor(fleetDirFor(t), t.sock).mode === 'include' ? [[t.sock, { at: d.at, ok: d.ok, from: 'memory' }]] : [];
  }));
}

// ── the report ──────────────────────────────────────────────────────────────────────────
const reader = createReader();
// `list` is the projects this request may be told about, and nothing outside it is read or asked about.
// `items` is what waits on the owner, as /api/waiting lists it, with `since` in seconds; `led` the
// sockets whose lead keeps such a list, or null when no list here can be read. `digest` is digestSoon's.
export function statusReport({ list, digest, items, led, gh = reader, now = nowS(), repoOf = (t) => githubRepo(originOf(t.path)), deploys = lastDeploys(list) }) {
  const repos = new Map(list.map(t => [t.sock, repoOf(t)]));
  gh.ask([...repos.values()]);
  const live = new Map((digest?.json.projects || []).map(d => [`${profileOf(d.profile)}\0${d.sock}`, d.sessions || []]));
  const reads = [];
  const rows = list.map(t => {
    const ses = live.get(`${profileOf(t.profile)}\0${t.sock}`) || null;   // a project the digest does not have was not read
    const names = (status) => ses.filter(s => s.status === status).map(s => s.name);
    const mine = items.filter(i => i.project === t.name && profileOf(i.profile) === profileOf(t.profile)).sort((a, b) => b.since - a.since);
    const fresh = mine.filter(i => now - i.since < FRESH_S).length;
    const repo = repos.get(t.sock), g = repo ? gh.get(repo) : { state: 'none', data: null };
    if (repo) reads.push(g);
    const theirs = g.data?.deploy ? { at: Math.floor(g.data.deploy.at / 1000), ok: g.data.deploy.ok, from: 'github' } : null, ours = deploys.get(t.sock) || null;
    return {
      project: t.name, profile: profileOf(t.profile), repo,
      sessions: ses && { total: ses.length, working: names('working'), need: names('need-you'), last: Math.max(0, ...ses.map(s => Number(s.ts) || 0)) },
      waiting: { read: led ? led.has(t.sock) : null, fresh, older: mine.length - fresh, newest: mine[0] ? { text: String(mine[0].text || '').slice(0, 300), since: mine[0].since } : null },
      github: g.state, prs: prNumbers(g.data, now * 1000),
      deploy: theirs && ours ? (theirs.at > ours.at ? theirs : ours) : theirs || ours,
    };
  });
  // The age of each kind of number on this machine, for the page's "where it comes from". GitHub's is
  // its oldest: "read 2 min ago" over a repo read an hour ago would be the newest one speaking for all.
  const ats = reads.filter(g => g.data).map(g => Math.floor(g.data.at / 1000));
  return { at: now, rows, read: { sessions: digest ? digest.at : null, waiting: led ? now : null, deploys: now,
    github: { at: ats.length ? Math.min(...ats) : null, repos: new Set([...repos.values()].filter(Boolean)).size, why: [...new Set(reads.map(g => g.state).filter(s => s !== 'ok'))] } } };
}
