// lib/since-you-left.mjs — what happened while the owner was away, and when they came back.
//
//     node lib/since-you-left.mjs idle                       seconds since the owner typed anywhere
//     node lib/since-you-left.mjs card --since EPOCH [--json] the card, from files
//
// WHY THIS EXISTS. Every return started the same way: the owner typed "what happened / what is
// open for me", and a master spent a turn reading inboxes to answer it. Nothing summarized the
// time they were away, though every fact the answer needs is already on disk — the inboxes
// (fleet-digest), the merges the memory recorded, the ledger items a master holds for them,
// the PRs they held. So this is one reader of those facts, cut to the window they were gone,
// and one rule for what "gone" means. The phone's home screen, the grid and the push watcher
// all ask it, so the three cannot disagree about whether the owner is back or what they missed.
//
// AWAY IS "NOTHING TYPED FOR 30 MINUTES", PER SURFACE. A surface is where the owner types:
//   web    the phone or browser app. fleet-serve stamps it on each change the owner's own
//          device sends (a POST under a live token), never on a poll: the app polls every few
//          seconds while it is merely open, and reading is not typing.
//   grid   the TUI. The grid stamps its own keystrokes, and a keystroke into any fleet pane is
//          tmux's client_activity — the reading fleet-serve's push hold already takes
//          (readTmuxPresence) — so typing at a worker counts as being at the grid.
// The stamps live in ONE file for the machine (presence.json beside the holds), not one per
// profile: the owner is one person whichever profile's fleet they typed into.
//
// A CARD IS SHOWN ONCE PER ABSENCE PER SURFACE. Showing it stamps the surface's `looked`, and
// the next return is measured from whichever is newer, typing or looking — so an owner who
// opens the phone twice in a minute after a night away sees the card once, and one who reads
// for an hour without typing and comes back later is told what happened since that look.
// A surface that has never been stamped shows nothing: with no "when did they leave" there is
// no window to summarize, and a card about the whole history is not "since you left".
//
// THE CARD IS SHORT ON PURPOSE. Four kinds — what waits on the owner first, because that is the
// part only they can move, then what is blocked, what merged, what finished — and at most
// MAX_LINES lines, with a count of the rest. Each line names one thing and carries where it
// lives (`href` for the web app, and the session or PR for the grid) so it can be opened.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const AWAY_DEFAULT = 1800;
export const MAX_LINES = 8;
export const SURFACES = ['web', 'grid'];
// The threshold, in seconds. CLAUDE_FLEET_AWAY moves it — the suite shrinks it to seconds,
// and an owner who wants a shorter or longer absence can set it in the daemon's environment.
export function awaySecs(env = process.env) {
  const n = Number(env.CLAUDE_FLEET_AWAY);
  return Number.isFinite(n) && n > 0 ? n : AWAY_DEFAULT;
}
const nowS = () => Math.floor(Date.now() / 1000);

export function presenceFile(env = process.env) {
  return env.FLEET_PRESENCE_FILE || path.join(env.HOME || os.homedir(), '.config', 'ghostfleet', 'presence.json');
}
export function readPresence(env = process.env) {
  try {
    const j = JSON.parse(fs.readFileSync(presenceFile(env), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch { return {}; }
}
// Written beside it and renamed into place: two grids and the daemon all write this file, and
// a reader must see a whole one. Last writer wins per field because each write re-reads first.
function writePresence(fn, env = process.env) {
  const file = presenceFile(env);
  try {
    const p = readPresence(env);
    if (fn(p) === false) return p;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(p) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
    return p;
  } catch { return null; }
}
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
// A keystroke. THROTTLED: the grid calls this on every key, and a file write per key is a
// rename per key; a stamp that is ten seconds stale cannot move a thirty-minute answer.
export function markTyped(surface, t = nowS(), env = process.env) {
  if (!SURFACES.includes(surface)) return null;
  return writePresence((p) => {
    const s = (p[surface] ||= {});
    if (t - num(s.typed) < 10 && num(s.typed) <= t) return false;
    s.typed = t;
  }, env);
}
export function markLooked(surface, t = nowS(), env = process.env) {
  if (!SURFACES.includes(surface)) return null;
  return writePresence((p) => { (p[surface] ||= {}).looked = t; }, env);
}
export function markPushed(t = nowS(), env = process.env) {
  return writePresence((p) => { p.pushed = t; }, env);
}

// THE RETURN RULE, PURE. `last` is the newest of the surface's typing, its last card and any
// outside reading (tmux, for the grid). Away when that is AWAY or more seconds ago; the card
// then covers [last, now]. No `last` at all is no card (see the header).
export function returnStep({ last, now = nowS(), away = AWAY_DEFAULT }) {
  const l = num(last);
  if (!l || now - l < away) return { back: false, since: 0 };
  return { back: true, since: l };
}
// The surface's newest moment of presence, from the file and an optional outside reading.
export function lastOn(surface, p = readPresence(), extra = 0) {
  const s = p[surface] || {};
  return Math.max(num(s.typed), num(s.looked), num(extra));
}
// Asked by a surface at an open or a keystroke: is this a return, and if so since when. A
// return is recorded as looked at once, so the same absence never yields a second card.
export function checkReturn(surface, { now = nowS(), extra = 0, env = process.env } = {}) {
  const r = returnStep({ last: lastOn(surface, readPresence(env), extra), now, away: awaySecs(env) });
  if (r.back) markLooked(surface, now, env);
  return r;
}

// ── tmux: a keystroke into any fleet pane ─────────────────────────────────────
// Newest client_activity across the given sockets. tmux moves it on a keystroke and on attach,
// never on pane output, so a build printing to a pane nobody is at reads as nobody there. A
// tab between the fields, the one separator every tmux prints verbatim, and -u so a daemon
// with no locale is answered in UTF-8 (CLAUDE.md, both entries).
export function parseClientActivity(out) {
  let newest = 0;
  for (const line of String(out || '').split('\n')) {
    const at = line.split('\t')[1];
    if (/^\d+$/.test(at || '')) newest = Math.max(newest, Number(at));
  }
  return newest;
}
export function tmuxActivity(socks) {
  let newest = 0;
  for (const s of new Set(socks)) {
    try {
      const out = execFileSync('tmux', ['-u', '-L', s, 'list-clients', '-F', '#{client_pid}\t#{client_activity}'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 });
      newest = Math.max(newest, parseClientActivity(out));
    } catch {}
  }
  return newest;
}
// Seconds since the owner did anything on any surface: the push watcher's and the nudge
// fold's "away". Infinity when nothing was ever seen — away, by the only evidence there is.
export function ownerIdle({ p = readPresence(), tmux = 0, now = nowS() } = {}) {
  const last = Math.max(...SURFACES.map(s => num((p[s] || {}).typed)), num(tmux));
  return last ? Math.max(0, now - last) : Infinity;
}

// ── the card ───────────────────────────────────────────────────────────────────
const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length <= n ? s : s.slice(0, n - 1) + '…'; };
const enc = encodeURIComponent;
export const sessionHref = (project, session) => `#/p/${enc(project)}/s/${enc(session)}`;
const prHref = (repo, n) => (/^[\w.-]+\/[\w.-]+$/.test(String(repo || '')) && n ? `https://github.com/${repo}/pull/${n}` : '');
// A need-you at a usage limit is blocked on the clock, not on a person.
const atLimit = (detail) => /\blimit\b/i.test(String(detail || ''));

// THE CARD, PURE: from what the readers below return, the lines and the counts. `digest` is
// fleet-digest's buildDigest; `waiting` the masters' for-you ledger rows ({project, id, text,
// state}); `holds` lib/hold.mjs's; `merges` [{ t (s), project, repo, number, branch }].
export function buildCard({ since, now = nowS(), digest = { projects: [] }, waiting = [], holds = [], merges = [], max = MAX_LINES }) {
  const lines = [];
  // waits on you: what only the owner can move
  for (const w of waiting) {
    const asks = w.state === 'question';
    lines.push({ kind: 'waiting', project: w.project, session: 'master', item: w.id,
                 text: `${w.project} ${asks ? 'asks' : 'waits for you'}: ${clip(w.text, 90)}`, href: '#/queue' });
  }
  for (const h of holds) {
    lines.push({ kind: 'waiting', pr: h.pr, repo: h.repo,
                 text: `PR #${h.pr} (${h.repo}) is held until you release it${h.words ? `: ${clip(h.words, 60)}` : ''}`, href: prHref(h.repo, h.pr) });
  }
  const blocked = [];
  for (const p of digest.projects || []) {
    for (const s of p.sessions || []) {
      const who = `${p.name}/${s.parent ? `${s.parent}/` : ''}${s.name}`;
      if (s.status === 'need-you' && !atLimit(s.detail))
        lines.push({ kind: 'waiting', project: p.name, session: s.name, text: `${who} needs your OK${s.detail ? `: ${clip(s.detail, 70)}` : ''}`, href: sessionHref(p.name, s.name) });
      else if (s.status === 'need-you')
        blocked.push({ kind: 'blocked', project: p.name, session: s.name, text: `${who} is at its usage limit`, href: sessionHref(p.name, s.name) });
      else if (s.status === 'lost')
        blocked.push({ kind: 'blocked', project: p.name, session: s.name, text: `${who} was stopped by the machine, not by anyone`, href: sessionHref(p.name, s.name) });
    }
    for (const e of p.events || []) if (e.event === 'undelivered')
      blocked.push({ kind: 'blocked', project: p.name, session: e.session, text: `${p.name}/${e.session} could not be woken: its input box has text in it`, href: sessionHref(p.name, e.session) });
  }
  lines.push(...blocked);
  const seenPr = new Set();
  for (const m of merges) {
    const k = `${m.repo}#${m.number}`;
    if (seenPr.has(k) || m.t <= since) continue;
    seenPr.add(k);
    lines.push({ kind: 'merged', project: m.project, pr: m.number, repo: m.repo,
                 text: `PR #${m.number} merged${m.project ? ` in ${m.project}` : ''}${m.branch ? ` (${m.branch})` : ''}`, href: prHref(m.repo, m.number) });
  }
  // finished: the newest DONE per session, in the window
  const done = new Map();
  for (const p of digest.projects || []) for (const e of p.events || []) {
    if (e.event !== 'done' || e.ts <= since) continue;
    const who = e.session.includes('/') ? e.session : `${p.name}/${e.session}`;
    done.set(who, { kind: 'finished', project: p.name, session: e.session.split('/').pop(), ts: e.ts,
                    text: `${who} finished${e.detail ? `: ${clip(e.detail, 70)}` : ''}`, href: sessionHref(p.name, e.session.split('/').pop()) });
  }
  lines.push(...[...done.values()].sort((a, b) => b.ts - a.ts));
  const counts = { waiting: 0, blocked: 0, merged: 0, finished: 0 };
  for (const l of lines) counts[l.kind]++;
  const shown = lines.slice(0, max);
  return { since, at: now, counts, waits: counts.waiting, lines: shown, more: lines.length - shown.length,
           head: headline(since, now, counts) };
}
const span = (s) => (s < 5400 ? `${Math.round(s / 60)}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`);
export function headline(since, now, c) {
  const parts = [];
  if (c.waiting) parts.push(`${c.waiting} wait${c.waiting === 1 ? 's' : ''} on you`);
  if (c.blocked) parts.push(`${c.blocked} blocked`);
  if (c.merged) parts.push(`${c.merged} merged`);
  if (c.finished) parts.push(`${c.finished} finished`);
  return `Since you left (${span(Math.max(0, now - since))} ago): ${parts.length ? parts.join(' · ') : 'nothing happened'}`;
}

// ── the readers, IO ──────────────────────────────────────────────────────────
// Merges from the fleet's memory: fleet-merged's refresh records a `pr.merge` when a PR it
// knew turns MERGED, and a turn that ran `gh pr merge` records it in its turn.end. Read from
// the tail of each log only — a log is months long and the window is hours.
export function mergesSince(dirs, since, { tail = 4 << 20 } = {}) {
  const out = [];
  for (const dir of dirs) {
    const file = path.join(dir, 'know.jsonl');
    let txt = '';
    try {
      const st = fs.statSync(file);
      const fd = fs.openSync(file, 'r');
      try {
        const from = Math.max(0, st.size - tail), buf = Buffer.alloc(st.size - from);
        fs.readSync(fd, buf, 0, buf.length, from);
        txt = buf.toString('utf8');
      } finally { fs.closeSync(fd); }
    } catch { continue; }
    for (const line of txt.split('\n')) {
      if (!line.includes('merge')) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      const t = Math.floor(num(e.t) / 1000);
      if (t <= since) continue;
      if (e.kind === 'pr.merge' && e.f) out.push({ t, project: e.project, repo: e.f.repo, number: e.f.number, branch: e.f.branch });
      else if (e.kind === 'turn.end' && e.f && Array.isArray(e.f.prs))
        for (const p of e.f.prs) if (p && p.op === 'merge') out.push({ t, project: e.project, repo: p.repo || e.f.repo, number: p.number, branch: p.branch });
    }
  }
  return out.sort((a, b) => b.t - a.t);
}
// Each master's for-you ledger items, through the mod's own reader (fleet-serve heldScan is
// the same walk). A runtime without the mod has none to show, and says nothing wrong.
export async function waitingRows(list, { scan, ledger } = {}) {
  let L = ledger, S = scan;
  try { L ||= await import('../mods/ghostfleet/hooks/ledger.js'); } catch { return []; }
  try { S ||= await import('./fleet-scan.mjs'); } catch { return []; }
  const bySock = new Map(list.map(t => [t.sock, t]));
  const rows = [];
  for (const m of S.masterRecords(S.fleetDirs(list))) {
    const t = bySock.get(m.sock);
    if (!t) continue;
    let text; try { text = fs.readFileSync(L.ledgerFile(m.dir, m.sessionId), 'utf8'); } catch { continue; }
    for (const i of L.forYouItems(L.parseLedger(text), Date.now())) rows.push({ project: t.name, ...i });
  }
  return rows;
}
// The whole card, from files. `opts.waiting` lets fleet-serve hand over the rows its own
// cached scan already holds, so the list and the card read the ledger the same way.
export async function gatherCard(since, opts = {}) {
  const { buildDigest } = await import('../bin/fleet-digest.mjs');
  const { projects } = await import('./projects.mjs');
  const { fleetDirs } = await import('./fleet-scan.mjs');
  const { readHolds } = await import('./hold.mjs');
  const list = opts.list || projects();
  let tmuxOk = true;
  try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); } catch { tmuxOk = false; }
  const digest = opts.digest || buildDigest({ since, tmuxOk });
  const waiting = opts.waiting || await waitingRows(list);
  const holds = readHolds().holds || [];
  const merges = mergesSince(fleetDirs(list), since);
  return buildCard({ since, digest, waiting, holds, merges });
}
export function renderText(card) {
  const L = [card.head];
  for (const l of card.lines) L.push(`  ${l.kind === 'waiting' ? '!' : l.kind === 'blocked' ? '×' : l.kind === 'merged' ? '⇡' : '✓'} ${l.text}`);
  if (card.more > 0) L.push(`  … and ${card.more} more`);
  return L.join('\n') + '\n';
}

async function main(argv) {
  if (argv[0] === 'idle') {
    let tm = 0;
    try { const { projects } = await import('./projects.mjs'); tm = tmuxActivity(projects().map(t => t.sock)); } catch {}
    const idle = ownerIdle({ tmux: tm });
    process.stdout.write(`${Number.isFinite(idle) ? idle : -1}\n`);
    return;
  }
  if (argv[0] === 'card') {
    const i = argv.indexOf('--since');
    const since = i >= 0 ? Number(argv[i + 1]) : nowS() - awaySecs();
    const card = await gatherCard(since);
    process.stdout.write(argv.includes('--json') ? JSON.stringify(card) + '\n' : renderText(card));
    return;
  }
  process.stderr.write('usage: since-you-left.mjs idle | card --since EPOCH [--json]\n');
  process.exitCode = 2;
}
let direct = false;
try { direct = !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch {}
if (direct) await main(process.argv.slice(2));
