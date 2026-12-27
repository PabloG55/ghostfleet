// lib/ghost-links.mjs — A SESSION AS A GHOST: a project's lead that is already open, shown on the
// Ghosts screen with a name and a colour of its own. It is the same session and the same
// conversation, never a copy, and nothing about it changes.
//
// WHY IT IS NOT A GHOST TO lib/ghosts.mjs. A ghost is a folder with a .ghost.json and a session on
// the ghosts fleet, and everything that walks those folders acts on them: it writes the guard into
// their settings, starts them, restarts them when they die, counts their memory, moves the folder
// away when one is removed. This session has a project, a folder and a fleet of its own, and none of
// that may happen to it. So a link is one entry in one file beside the ghosts, and `list()` there
// never sees it.
//
//   ~/ghosts/.ghostfleet-sessions.json   { <slug>: { name, color, about, project, sock, session, at } }
//
// Written only by the owner's routes below, and PROTECTED from every ghost (lib/ghost-guard.mjs
// SESSIONS_FILE). NOTHING IS WRITTEN ANYWHERE ELSE: not in the session's folder, not beside its
// fleet's markers, not in its tmux options. Making the link and undoing it are two writes of this file,
// so the session is not restarted, not told, and is reached by everything that reached it before. Its
// permissions stay as they were, but for one thing every ghost has: what pays asks its owner, every time
// (lib/ghost-pays.mjs), and that is read from this file too.
//
// WHAT AN ENTRY HAS TO SAY TO COUNT. The project it names must be registered, on the socket it names and
// on the ghosts' own profile. An entry that fails any of these is left out of the list, and nothing
// is put in its place: a project of that name on another profile is somebody else's. The entry stays in
// the file, so a project that comes back finds its ghost again.
//   A SESSION THAT IS NOT OPEN IS STILL LISTED, as `closed`: a ghost that went without a word reads as a
// fault, and the owner can always undo the link. A fleet that could not be read is `unknown`, never
// `closed`.
//
// WHAT THE LIST SAYS ABOUT IT is an allowlist (CARD). The roster is also what `fleet-ghost list --json`
// prints, and any ghost may run that with no box, so a row has no last message, no scheduled prompt and
// no label: each can hold words of the conversation, and what this session knows leaves it only as an
// answer it writes.
//
// Node builtins only, like the rest of lib/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SESSIONS_FILE } from './ghost-guard.mjs';
import * as M from './ghosts-model.mjs';

export { SESSIONS_FILE };
// A project's lead, and only that: a worker's name can pass to a new session with another conversation,
// and the link would follow the name.
export const LEAD = 'master';
export const LINK_VERBS = ['link', 'link-edit', 'unlink'];
const fail = (status, text) => Object.assign(new Error(text), { status });

// ── the file ────────────────────────────────────────────────────────────────────────────────
const fileOf = (home) => path.join(home, SESSIONS_FILE);
const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
// One entry as this file writes them, or null: a hand-edited one that is short of anything it needs is no
// entry, rather than one filled in.
function entryOf(slug, v) {
  if (!M.SLUG_OK.test(slug) || !v || typeof v !== 'object' || Array.isArray(v)) return null;
  const name = text(v.name, M.LIMITS.name);
  if (!name || !['project', 'sock', 'session'].every(k => typeof v[k] === 'string' && v[k])) return null;
  if (v.session !== LEAD) return null;
  return { slug, name, color: M.GHOST_COLORS.includes(v.color) ? v.color : M.GHOST_COLORS[0], about: text(v.about, M.LIMITS.about),
           project: v.project, sock: v.sock, session: v.session, at: Number(v.at) || 0 };
}
// Every entry, oldest first. No file is no links. A file that cannot be read or parsed is no links to
// a READER, and an error to a writer (`strict`), which would otherwise save over what it could not read.
export function readLinks(home, { strict = false } = {}) {
  let j;
  try { j = JSON.parse(fs.readFileSync(fileOf(home), 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT' || !strict) return [];
    throw fail(500, `${SESSIONS_FILE} could not be read, so nothing was changed: ${e.message}`);
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) {
    if (strict) throw fail(500, `${SESSIONS_FILE} does not hold what it should, so nothing was changed`);
    return [];
  }
  return Object.entries(j).map(([slug, v]) => entryOf(slug, v)).filter(Boolean).sort((a, b) => a.at - b.at || (a.slug < b.slug ? -1 : 1));
}
function writeLinks(home, entries) {
  const file = fileOf(home), tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const j = Object.fromEntries(entries.map(({ slug, ...e }) => [slug, e]));
  try { fs.writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`, { mode: 0o600 }); fs.renameSync(tmp, file); }
  catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

// ── which session an entry is ───────────────────────────────────────────────────────────────
// The projects a link may name: on the ghosts' own profile (`cfg`, so `work` and `default` are one),
// and never the ghosts project, whose sessions are ghosts already.
const within = (list, { cfg, ghostSock }) => list.filter(t => t.cfg === cfg && t.sock !== ghostSock);
const targetOf = (e, list, where) => within(list, where).find(t => t.name === e.project && t.sock === e.sock) || null;
// How this server's other routes find that project: by name, unless another profile's project of the
// same name is the one a name finds (fleet-serve resolveProject takes the first), and then by its socket.
const addrOf = (t, all) => (all.find(x => x.name === t.name)?.sock === t.sock ? t.name : t.sock);

// ── the fleet's word on it ──────────────────────────────────────────────────────────────────
// What a card may say here. The words of a status are these and no others: one this does not know is
// `unknown`, never passed on.
const STATUS = new Set(['need-you', 'working', 'ready', 'parked', 'idle', 'starting', 'unknown', 'limit', 'interrupted']);
// `closed` is no card at all (the owner stopped it) and a card whose agent has exited alike.
const statusOf = (k) => (!k ? 'closed' : k.lost ? 'lost' : k.asleep ? 'asleep' : k.exited ? 'closed' : STATUS.has(k.status) ? k.status : 'unknown');
const cardOf = (k) => ({ name: k.name, status: STATUS.has(k.status) ? k.status : 'unknown', agent: /^[a-z0-9_-]{1,24}$/.test(k.agent || '') ? k.agent : null,
                         age: Number.isFinite(k.age) ? k.age : null, asleep: !!k.asleep, lost: !!k.lost, exited: !!k.exited, lead: true });
// Its fleet's grid, as { card } or { error }: a grid that could not be read says nothing about whether the
// session is there, and is never read as "gone".
async function look(t, session, grid, opt) {
  let g;
  try { g = await grid(t, opt); } catch (e) { g = { error: e.message }; }
  if (!g || g.error) return { error: String(g?.error || 'no answer') };
  return { card: (g.json?.cards || []).find(c => c && c.name === session && c.lead) || null };
}
// WHAT A GHOST HAS AND THIS HAS NOT, said as empty rather than left out: every reader of the roster
// (fleet-ghost list, a phone still running an older client) walks these lists on every row.
const NONE = { role: '', principal: false, heartbeat: 0, setup: null, routines: [], asks: [], holds: [], skills: [], learned: [], lessons: null };
// A few grids at a time: each is a process that runs tmux, and a profile can have many projects.
const GRIDS_AT_ONCE = 3;
async function eachOf(list, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(GRIDS_AT_ONCE, list.length) }, async () => { while (next < list.length) { const i = next++; out[i] = await fn(list[i]); } }));
  return out;
}

// ── the rows the Ghosts screen lists ────────────────────────────────────────────────────────
// `where` is { home, cfg, ghostSock }; `list` the projects this server shows; `taken` the ghosts' own
// slugs, since a folder made by hand under a link's name is the ghost of that name.
export async function linkedRows({ where, list, grid, taken = [] }) {
  const mine = new Set(taken);
  const found = readLinks(where.home).map(e => ({ e, t: targetOf(e, list, where) })).filter(x => x.t && !mine.has(x.e.slug));
  return eachOf(found, async ({ e, t }) => {
    const { card, error } = await look(t, e.session, grid);
    return { ...NONE, name: e.name, slug: e.slug, color: e.color, about: e.about, created: e.at, linked: true, msg: '',
             project: addrOf(t, list), project_name: t.name, session: e.session,
             status: error ? 'unknown' : statusOf(card), age: card && Number.isFinite(card.age) ? card.age : null, card: card ? cardOf(card) : null };
  });
}

// ── the sessions that can become one ────────────────────────────────────────────────────────
// Every lead that is open on the ghosts' profile and is not a ghost already. One the machine lost or
// whose agent has exited is not open; one that sleeps is, and wakes at the next message as always.
//   IT RUNS CLAUDE CODE, as every ghost does. What pays always asks its owner (lib/ghost-pays.mjs), and that
// asking is Claude Code's: another agent would have paid without a word.
const isOpen = (k) => !!k && !k.lost && !k.exited;
const isClaude = (k) => !k.agent || k.agent === 'claude';
export async function openLeads({ where, list, grid }) {
  const linked = new Set(readLinks(where.home).map(e => e.sock));
  const rows = await eachOf(within(list, where).filter(t => !linked.has(t.sock)), async (t) => {
    const { card } = await look(t, LEAD, grid);
    return isOpen(card) && isClaude(card) ? { project: addrOf(t, list), project_name: t.name, session: LEAD, status: statusOf(card), age: Number.isFinite(card.age) ? card.age : null } : null;
  });
  return rows.filter(Boolean);
}

// WHETHER THERE IS ANYTHING TO OFFER, for the roster, which is read every few seconds: from the status files the
// caller has read already (`rows`, { sock, slot }), and never from a grid, which is a process for each project.
// It is a hint and no more. A leftover file says yes where openLeads then finds nobody, and the screen says so.
export function mayOffer({ where, list, rows }) {
  const linked = new Set(readLinks(where.home).map(e => e.sock)), leads = new Set(rows.filter(r => r.slot === LEAD).map(r => r.sock));
  return within(list, where).some(t => leads.has(t.sock) && !linked.has(t.sock));
}

// ── the owner's three changes ───────────────────────────────────────────────────────────────
// `existing` is the ghosts there are, so a name is new to both kinds at once.
export async function link(body, { where, list, grid, existing = [], ensure = async () => {}, now = () => Math.floor(Date.now() / 1000) }) {
  const have = readLinks(where.home, { strict: true });
  const want = typeof body?.project === 'string' ? body.project : '';
  // THE SAME WORDS WHATEVER THE REASON: a session of another profile is answered exactly as one that does
  // not exist, so nothing here says there is one.
  const none = () => fail(404, 'there is no open session of that project to make a ghost of');
  if (!want) throw fail(400, 'say which project\'s session');
  if (body.session != null && body.session !== LEAD) throw fail(400, 'only a project\'s lead can be a ghost, not one of its workers');
  const t = within(list, where).find(x => addrOf(x, list) === want);
  if (!t) throw none();
  const old = have.find(e => e.sock === t.sock);
  if (old) throw fail(409, `that session is a ghost already: ${old.name}`);
  const g = M.normalizeGhost({ name: body.name, color: body.color, about: body.about }, [...existing, ...have], { roleOptional: true });
  const { card, error } = await look(t, LEAD, grid, { fresh: true });
  if (error) throw fail(503, 'its fleet could not be read just now, so nothing was changed: try again');
  if (!isOpen(card)) throw none();
  if (!isClaude(card)) throw fail(409, 'only a session that runs Claude Code can be a ghost');
  await ensure();
  const e = { slug: g.slug, name: g.name, color: g.color, about: g.about, project: t.name, sock: t.sock, session: LEAD, at: now() };
  writeLinks(where.home, [...have, e]);
  return e;
}
const oneOf = (have, slug) => {
  const e = have.find(x => x.slug === slug);
  if (!e) throw fail(404, 'there is no such ghost made from a session');
  return e;
};
export function editLink(body, { where, existing = [] }) {
  const have = readLinks(where.home, { strict: true }), e = oneOf(have, body?.slug);
  const { name, color, about } = body.patch && typeof body.patch === 'object' ? body.patch : {};
  const patch = Object.fromEntries(Object.entries({ name, color, about }).filter(([, v]) => v !== undefined));
  const next = { ...e, ...M.normalizeEdit(patch, e, [...existing, ...have]) };
  writeLinks(where.home, have.map(x => (x === e ? next : x)));
  return next;
}
// Back to a plain session: its entry goes, and that was all there was.
export function unlink(body, { where }) {
  const have = readLinks(where.home, { strict: true }), e = oneOf(have, body?.slug);
  writeLinks(where.home, have.filter(x => x !== e));
  return e;
}
