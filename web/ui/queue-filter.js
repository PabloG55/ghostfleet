// web/ui/queue-filter.js — which project each of the Queue's items is under: its chips, what is chosen,
// and one project's own share of it, for the Queue tab of that project's page.
// Framework-free, so the suite asks it directly.
//
// A PROJECT IS ITS ADDRESS AND ITS PROFILE. Two profiles can each have an `acme-web`, and so can two
// machines: a paired one's is addressed `acme-web@vm` (ui.jsx splitAddr), and the profile is on the
// row beside it. Keyed by the name alone, two projects were one chip with both counts, and an item
// numbered the same in each was one item to the screen.
export const ALL = 'all', GHOSTS = 'ghosts';
export const projectKey = (r) => `p/${r.profile || ''}/${r.project || ''}`;
// WHAT AN ANSWER TO AN ITEM NAMES AS ITS PROJECT: the fleet the item is on, by its socket, since the
// server takes the first project of a name (fleet-serve resolveProject). A paired machine's socket is
// its own, so it goes with that machine's key, read off the item's address. An item that carries no
// socket (a server from before it did, the team app) is answered by its project's name.
export const itemProject = (r) => {
  if (!r.sock) return r.project;
  const at = String(r.project || '').lastIndexOf('@');
  return at > 0 ? r.sock + r.project.slice(at) : r.sock;
};

// One chip per project with something in the list. By name, so a chip stays where it is as items come
// and go: in the list's own order, answering the oldest item moved every chip under the finger.
//   `profile` only where the same address is in more than one, as the sidebar heads its groups by
// profile only then (shell.jsx profileGroups).
export function projectChips(rows) {
  const by = new Map();
  for (const r of rows || []) {
    const k = projectKey(r), c = by.get(k);
    if (c) c.n++; else by.set(k, { key: k, project: r.project || '', profile: r.profile || '', n: 1 });
  }
  const chips = [...by.values()], twice = (c) => chips.some(x => x !== c && x.project === c.project);
  return chips.map(c => ({ ...c, profile: twice(c) ? c.profile || 'work' : '' }))
    .sort((a, b) => a.project.localeCompare(b.project) || a.profile.localeCompare(b.profile));
}

// THE SIGN-INS THE COUNTS TAKE IN. They are drawn above the list, so left out, a project whose one item
// was a sign-in had no chip and All said one fewer than it showed. Only one still open: the server
// also lists those finished and those run out, which wait on nobody. Not a ghost's Claude account
// either when that ghost is in the list for the same thing (ghost-waits.js), or one need is two.
//   A sign-in recorded without a profile takes the one its project has in the list.
export const openSignIn = (r, nowMs = Date.now()) => r.status === 'needs-login' || (r.status === 'pending' && (r.kind === 'connector' || !r.expires || r.expires > nowMs));
export function countedSignIns(signIns, items, waits, ghosts = new Set(), nowMs = Date.now()) {
  const said = new Set((waits || []).filter(w => w.kind === 'signin').map(w => `${w.g.host_key || ''}/${w.g.slug}`));
  return (signIns || []).filter(r => openSignIn(r, nowMs) && !(r.kind === 'account' && ghosts.has(r.project) && said.has(`${r.host_key || ''}/${r.session}`)))
    .map(r => ({ ...r, profile: r.profile || (items || []).find(i => i.project === r.project)?.profile || '' }));
}
// THE SESSIONS STOPPED ON THE OTHER-ORGANIZATION DIALOG, one row per profile with sessions in several
// projects. `under` (asked with a { project, profile }) narrows each to one project's, and a row with none left is no card.
export const stoppedIn = (rows, under = null) => (rows || [])
  .map(r => ({ ...r, sessions: (r.sessions || []).filter(s => !under || under({ project: s.project, profile: r.profile })) }))
  .filter(r => r.sessions.length);
// What those cards add to the chips: a card is under every project it has a session of, once in each,
// so a chip still counts the cards it shows.
export const stoppedChips = (rows) => stoppedIn(rows).flatMap(r => [...new Set(r.sessions.map(s => s.project))].map(project => ({ project, profile: r.profile })));
// A card's sessions by what is to be done on their dialog, which names two accounts: both directions
// can be stopped at once, and each has a row of its own to pick. The ones to do once come first.
const ORG_ROWS = ['keep', 'copy', 'confirm', ''];
export function orgGroups(sessions) {
  const by = new Map();
  for (const s of sessions || []) {
    const row = ORG_ROWS.includes(s.row) ? s.row : '', key = [row, s.from || '', s.to || ''].join('\n');
    if (!by.has(key)) by.set(key, { key, row, from: s.from || '', to: s.to || '', sessions: [] });
    by.get(key).sessions.push(s);
  }
  return [...by.values()].sort((a, b) => ORG_ROWS.indexOf(a.row) - ORG_ROWS.indexOf(b.row));
}
// The project the ghosts live in, on each machine: its sessions are the ghosts, so what waits there is
// theirs and stands in All, not under a chip named `ghosts` beside the one named Ghosts.
const ghostHome = (g, data) => (g.host_key ? `${g.project || data?.project}@${g.host_key}` : g.project || data?.project);
export const ghostProjects = (data) => new Set([data?.project, ...(data?.ghosts || []).map(g => ghostHome(g, data))].filter(Boolean));

// ONE PROJECT'S PAGE, as the Queue tells projects apart. Its address (`#/p/acme-web`) has no profile, and
// the page is the FIRST project of that name (fleet-serve resolveProject), so the profile is that row's in
// the project list, or the one its own sessions were read with before the list is in. null until either
// is: a count made without it would take in the other profile's items and then drop them.
export function pageProject(name, projects, grid) {
  const row = (projects || []).find(p => p.name === name) || grid;
  return row ? { project: name, profile: row.profile || 'work' } : null;
}
// WHAT THAT PAGE'S TAB HOLDS: the rows, sign-ins and ghosts' waits that are this project's, by the key the
// chips use, so its count and its chip's cannot differ. A row that names no profile (an older machine's,
// the demo's) is the page's, as an address without one is.
//   The Queue puts what the ghosts wait for under a chip of their own and never under a project's. Here it
// is on the page of the project they live in, or that page would say nothing waits while a ghost does.
//   The sessions stopped on the other-organization dialog are one card here too, with this project's alone
// on it, and it counts one however many it lists: the count is the cards under it.
export function projectShare(place, { items = [], logins = [], stopped = [], waits = [], ghosts = null }) {
  if (!place) return { rows: [], logins: [], stopped: [], waits: [], n: 0 };
  const here = (r) => projectKey({ ...r, profile: r.profile || place.profile }) === projectKey(place);
  const share = { rows: items.filter(here), logins: logins.filter(here), stopped: stoppedIn(stopped, here), waits: waits.filter(w => ghostHome(w.g, ghosts) === place.project) };
  return { ...share, n: share.rows.length + share.logins.length + share.stopped.length + share.waits.length };
}

// THE CHOICE, REMEMBERED IN THIS BROWSER: which project a person is on is theirs and this device's.
// A store that throws (a private window, a full one) leaves the chips working and forgetting.
const STORE = 'gf.queue.filter';
export const readChoice = () => { try { return localStorage.getItem(STORE) || ALL; } catch { return ALL; } };
export const keepChoice = (k) => { try { localStorage.setItem(STORE, k); } catch {} };
