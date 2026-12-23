// lib/rotate.mjs — a lead's conversation ROTATES: it starts over in the same slot, seeded with
// the fleet's state, instead of running on for months.
//
//   node lib/rotate.mjs check   --dir D --sock S --slot X --id ID --transcript T   (the Stop hook)
//   node lib/rotate.mjs measure --dir D --sock S --slot X --id ID --transcript T   (print, no offer)
//   node lib/rotate.mjs handoff --dir D --sock S --slot X --id ID --transcript T [--live a,b]
//   node lib/rotate.mjs carry   --dir D --from OLD --to NEW [--copied]   (follow's carry, by hand)
//   node lib/rotate.mjs done    --dir D --sock S --slot X --from OLD --to NEW --transcript T --cwd C
//   node lib/rotate.mjs follow  --dir D --sock S --slot X --to ID --transcript T [--pid P]
//   node lib/rotate.mjs later   --dir D --sock S --slot X
//   node lib/rotate.mjs config  --dir D --sock S
//
// WHY. A master is the one session nobody stops: workers are disposable, the lead is not. Measured
// on one fleet, its master ran from early September to mid December in ONE conversation — 8,222
// turns, a 1.5 GB transcript and 242 compactions — and by the end it had lost the thread: each
// compaction is a summary of the summary before it, and the decisions the owner made in the first
// month survived only as whatever the 240th pass still mentioned. The fleet already holds that state
// in better form than any summary (the ledger, the records, the memory), so the cure is not a
// better compaction but a new conversation handed the state directly.
//
// THE LINE (DEFAULTS, below). Any one of these, all measured on the same transcript:
//   20 compactions  the 98-day master averaged about 2.5 a day, so 20 is roughly a week of a busy
//                   lead, and well past where its early decisions were summary-of-summary
//   7 days          a week, the same horizon the ledger keeps an item on the band (BAND_DAYS)
//   100 MB          about 15 MB a day on that master, so again about a week; and size is the one
//                   a resume pays for, since `claude --resume` reads the whole file
//   a full start    two automatic compactions in a row that each left the context over 60% of
//                   the size it compacts at (TIGHT, below). Such a conversation compacts every few
//                   minutes, whatever its age: measured, one lead went from 155K to 200K left of
//                   the 267K where it compacts, and compacted every 7-10 minutes
// Whichever comes first. The first three agree on "about a week" for a busy master on purpose: a
// quiet one reaches the age line long before the others, and a frantic one the size line in days.
// Each of them is a per-project value (`fleet-project set <p> rotate-at 20c,7d,100mb`); the full
// start is not, being a share of the session's own limit. `off` turns the whole offer off.
//
// OFFERED, NOT DONE. Crossing the line writes <sock>.<slot>.rotate-offer (the mod's band reads it)
// and puts one decision card on the lead's ledger (fleet-ledger ask; the Queue page and the phone
// draw it). Nothing rotates until somebody says so: a rotation ends the conversation the person is
// in the middle of, and that is theirs to time. `rotate-auto on` (per project, off by default) is
// the one exception, and it still only ever rotates between turns (lib/agent-switch.sh waits for
// the pane to read idle). "Not now" (`fleet-rotate <slot> --later`) quiets the offer until the
// conversation has grown by another quarter of each line.
//
// THE OLD CONVERSATION IS KEPT. Its transcript is never touched, its id is in the handoff and in
// <sock>.<slot>.rotations, and `fleet-open <id> --as <name>` opens it beside the new one. What moves
// is the slot's RESUME TARGET: <sock>.<slot>.last, the placement in .owner when it named the old
// id, and claude's entry in .convs.json all name the new conversation, so a crash or an /exit after
// the rotation resumes the new one (lib/slot-claim.mjs pick). The old ledger's open items are
// carried to the new one (ledger.js adoptLedger), so nothing that was owed is left in a file no
// session reads. A conversation that changes its id without a rotation takes the same along
// (follow, below).
//
// Node builtins only, like the rest of lib/.
import { isMain } from './is-main.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { liveNotes, lstartOf } from './proc-start.mjs';
import { cfgDirs, lastOf } from './slot-claim.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MB = 1024 * 1024;
const DAY = 86_400_000;

export const DEFAULTS = Object.freeze({ compactions: 20, days: 7, mb: 100 });
// "Not now" asks again after this share of each line more: 5 compactions, ~2 days, 25 MB.
export const LATER = 0.25;
// What a compaction leaves in a claude transcript: one system line per compaction.
const BOUNDARY = '"compact_boundary"';
// How much is read at a time. The env value is for the suite, which puts a marker across the edge.
const CHUNK = Number(process.env.CLAUDE_FLEET_ROTATE_CHUNK) > 64 ? Number(process.env.CLAUDE_FLEET_ROTATE_CHUNK) : 8 * MB;

const keyOf = (dir, sock, slot) => path.join(dir, `${sock}.${slot}`);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeAtomic = (f, text) => {
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, f);
};
const fileText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

// ── THE LINE ─────────────────────────────────────────────────────────────────
// `20c,7d,100mb` in any order, any subset (a missing part keeps its default); `off`; `default`.
export function parseAt(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s || s === 'default') return { ...DEFAULTS };
  if (s === 'off' || s === 'none' || s === 'never') return 'off';
  const out = { ...DEFAULTS };
  for (const part of s.split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d+(?:\.\d+)?)(c|compactions?|d|days?|mb|gb)$/.exec(part);
    if (!m) return null;
    const n = Number(m[1]);
    if (!(n > 0)) return null;
    if (m[2].startsWith('c')) out.compactions = Math.round(n);
    else if (m[2].startsWith('d')) out.days = n;
    else if (m[2] === 'gb') out.mb = n * 1024;
    else out.mb = n;
  }
  return out;
}
export const atLabel = (at) => (at === 'off' ? 'off' : `${at.compactions} compactions, ${at.days} days or ${at.mb >= 1024 ? `${+(at.mb / 1024).toFixed(1)} GB` : `${at.mb} MB`}`);

// Per project: <dir>/<sock>.rotate-at (the line) and <dir>/<sock>.rotate-auto (present = on).
export function config(dir, sock) {
  const raw = (fileText(path.join(dir, `${sock}.rotate-at`)) || '').trim();
  const at = raw ? (parseAt(raw) || { ...DEFAULTS }) : { ...DEFAULTS };
  return { at, auto: fs.existsSync(path.join(dir, `${sock}.rotate-auto`)), from: raw ? 'project' : 'default' };
}

// ── THE MEASUREMENT ──────────────────────────────────────────────────────────
// Incremental: a 1.5 GB transcript is read once, and every Stop after that reads only what was
// appended since (the cache's `offset`). A different id, or a file shorter than the offset, is a
// new conversation and starts from zero.
function countFrom(file, from, size) {
  let n = 0;
  const marks = [];                            // the byte each marker starts at
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return { n: 0, offset: from, marks }; }
  const buf = Buffer.alloc(CHUNK);
  let pos = from;
  let tail = '';
  try {
    while (pos < size) {
      const got = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - pos), pos);
      if (got <= 0) break;
      const text = tail + buf.toString('latin1', 0, got);
      let k = text.indexOf(BOUNDARY);
      while (k >= 0) { n++; marks.push(pos - tail.length + k); k = text.indexOf(BOUNDARY, k + BOUNDARY.length); }
      // A marker cut by the chunk edge is found once: the tail carries less than one marker.
      tail = text.slice(-(BOUNDARY.length - 1));
      pos += got;
    }
  } finally { fs.closeSync(fd); }
  return { n, offset: pos, marks: marks.slice(-2) };
}
// The rows of a transcript that hold one of `needles`, parsed. In reads of CHUNK, for the 1.5 GB
// one; a row is looked at whole, so a needle or a row cut by the edge of a read is found.
function* rowsWith(file, needles, { from = 0, limit = Infinity } = {}) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return; }
  try {
    const buf = Buffer.alloc(CHUNK);
    let pos = from, rest = '';
    for (;;) {
      const got = pos - from < limit ? fs.readSync(fd, buf, 0, CHUNK, pos) : 0;
      const lines = (rest + buf.toString('latin1', 0, got)).split('\n');
      rest = got > 0 ? lines.pop() : '';
      for (const l of lines) if (needles.some(n => l.includes(n))) { try { yield JSON.parse(l); } catch {} }
      if (got <= 0) return;
      pos += got;
    }
  } finally { fs.closeSync(fd); }
}

// ── A FULL START ─────────────────────────────────────────────────────────────
// How much of the context a compaction left, as a share of the size it compacted AT. Both are in
// the transcript: the boundary row's compactMetadata.preTokens is the size, which is the session's
// real ceiling whatever lib/context-window.sh gave it, and the first call after it says what was
// left. (Its postTokens is Claude's estimate of the summary; the call is what was really sent.)
// Only an automatic compaction happens at the ceiling: one typed by a person says nothing of it.
export const TIGHT = 0.6;
function leftAfter(file, mark) {
  let pre = 0, at = '';
  for (const r of rowsWith(file, [BOUNDARY, '"usage"'], { from: rowStart(file, mark), limit: 16 * MB })) {
    if (r.subtype === 'compact_boundary') {
      const cm = r.compactMetadata || {};
      if (pre || cm.trigger !== 'auto' || !(cm.preTokens > 0)) return 0;
      pre = cm.preTokens; at = String(r.timestamp || '');
      continue;
    }
    if (!pre) return 0;                        // the marker was not a boundary row's
    // A copy writes the rows a compaction kept AFTER its boundary, with the usage they had before it.
    if (r.type !== 'assistant' || r.isSidechain || r.message?.model === '<synthetic>' || String(r.timestamp || '') < at) continue;
    const u = r.message?.usage;
    if (u) return ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((n, k) => n + (Number(u[k]) || 0), 0) / pre;
  }
  return 0;
}
// Where the row holding byte `at` begins. The marker is within a few hundred bytes of it.
function rowStart(file, at) {
  const from = Math.max(0, at - 4096);
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return from; }
  try {
    const buf = Buffer.alloc(at - from);
    return from + buf.toString('latin1', 0, fs.readSync(fd, buf, 0, buf.length, from)).lastIndexOf('\n') + 1;
  } finally { fs.closeSync(fd); }
}

// ── A COPY OF ANOTHER CONVERSATION ───────────────────────────────────────────
// Claude Code can copy a conversation under a new id and go on in the copy: /branch, `--resume
// --fork-session`, and the "Copy to <account> and continue" row of its other-organization dialog.
// The copy's file is new and its context is not, so by its own first line it is new with all the
// weight of the original (one began at 159K tokens). What it continues is stamped on the rows
// copied into it, by Claude itself:
//   forkedFrom.sessionId   on every row a /branch copied
//   requestSessionId       on every reply the dialog's copy and --fork-session copied
// (/branch and --fork-session measured with a real claude; the dialog's counted on one real copy,
// 115 rows, all naming the original). Nothing else is taken for a link: not the time, slot or title.
const STAMPS = ['"forkedFrom":{', '"requestSessionId":"'];
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
function* originals(file, limit) {
  const own = path.basename(file, '.jsonl');
  for (const r of rowsWith(file, STAMPS, { limit })) {
    const id = r.forkedFrom?.sessionId || r.requestSessionId;
    if (UUID.test(id || '') && id !== own) yield { id, t: Date.parse(r.timestamp) || 0 };
  }
}
export const copiedFrom = (file, id) => { for (const o of originals(file)) if (o.id === id) return true; return false; };
// When the conversation's first turn was: the original's, when this is a copy of one. Its file is
// beside the copy; one that is gone still left its time on the row that names it.
function firstTurn(file, depth = 0) {
  const seen = [firstStamp(file)];
  if (depth < 5) for (const o of originals(file, 16 * MB)) {
    seen.push(o.t, firstTurn(path.join(path.dirname(file), `${o.id}.jsonl`), depth + 1));
    break;                                     // the first row that names one; the rest say the same
  }
  const known = seen.filter(t => t > 0);
  return known.length ? Math.min(...known) : 0;
}
function firstStamp(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return 0; }
  try {
    const buf = Buffer.alloc(256 * 1024);
    const got = fs.readSync(fd, buf, 0, buf.length, 0);
    const m = /"timestamp":"([^"]+)"/.exec(buf.toString('utf8', 0, got));
    const t = m ? Date.parse(m[1]) : NaN;
    return Number.isFinite(t) ? t : 0;
  } finally { fs.closeSync(fd); }
}
export function measure({ dir, sock, slot, id, transcript, nowMs = Date.now() }) {
  const cacheFile = `${keyOf(dir, sock, slot)}.rotation.json`;
  const prev = readJson(cacheFile) || {};
  let size = 0;
  try { size = fs.statSync(transcript).size; } catch { return null; }
  const same = prev.id === id && Number(prev.offset) <= size;
  const base = same ? { compactions: Number(prev.compactions) || 0, offset: Number(prev.offset) || 0 } : { compactions: 0, offset: 0 };
  const { n, offset, marks: found } = countFrom(transcript, base.offset, size);
  // `v`: a measurement from before copies were dated by their original has none, and is dated again.
  const first = same && prev.v === 2 ? Number(prev.first) : 0;
  const marks = [...(same && Array.isArray(prev.marks) ? prev.marks : []), ...found].slice(-2);
  const m = {
    v: 2, id, transcript, bytes: size, compactions: base.compactions + n, offset, marks,
    tight: marks.length === 2 && marks.every(k => leftAfter(transcript, k) > TIGHT),
    first: first || firstTurn(transcript) || nowMs, at: nowMs,
    ...(same && prev.later ? { later: prev.later } : {}), ...(same && prev.offered ? { offered: prev.offered } : {}),
  };
  return m;
}
const saveMeasure = (dir, sock, slot, m) => { try { writeAtomic(`${keyOf(dir, sock, slot)}.rotation.json`, JSON.stringify(m)); } catch {} };

// Which lines this conversation has crossed (empty: none). A "not now" moves each line out by
// LATER of itself, from where the conversation stood when it was said.
export function due(m, at, nowMs = Date.now()) {
  if (!m || at === 'off') return [];
  const l = m.later || null;
  const over = (v, line, base) => v >= (base == null ? line : base + line * LATER) && v >= line;
  const days = (nowMs - (m.first || nowMs)) / DAY;
  const out = [];
  if (over(m.compactions, at.compactions, l ? l.compactions : null)) out.push(`${m.compactions} compactions`);
  if (over(days, at.days, l ? (l.at - (m.first || l.at)) / DAY : null)) out.push(`${Math.floor(days)} days`);
  if (over(m.bytes / MB, at.mb, l ? l.bytes / MB : null)) out.push(sizeLabel(m.bytes));
  if (m.tight && (!l || m.compactions >= l.compactions + at.compactions * LATER)) out.push(`2 compactions in a row left it over ${TIGHT * 100}% full`);
  return out;
}
export const sizeLabel = (b) => (b >= 1024 * MB ? `${(b / 1024 / MB).toFixed(1)} GB` : b >= 10 * MB ? `${Math.round(b / MB)} MB` : `${(b / MB).toFixed(1)} MB`);

// ── THE OFFER ────────────────────────────────────────────────────────────────
// The band's marker, then one decision card. Both once per crossing: `offered` in the cache.
function offerCard(dir, sock, slot, m, why) {
  const L = loadLedgerJs();
  const ledger = L ? readJson(path.join(dir, `${m.id}.ledger`)) : null;
  const es = L && ledger && Array.isArray(ledger.items) && L.personLang(ledger) === 'es';
  const age = `${Math.max(1, Math.floor((m.at - m.first) / DAY))}`;
  const full = !m.tight ? '' : es ? ` Las dos últimas la dejaron sobre el ${TIGHT * 100}% de su límite, así que compacta otra vez en minutos.`
    : ` The last two each left it over ${TIGHT * 100}% of its limit, so it compacts again within minutes.`;
  const card = es ? {
    question: cardQuestion(slot, 'es'),
    options: { a: `Rotar ahora: fleet-rotate ${slot}`, b: `Ahora no: fleet-rotate ${slot} --later` },
    recommend: 'a',
    why: `La conversación de ${slot} lleva ${age} días, ${m.compactions} compactaciones y ${sizeLabel(m.bytes)}; cada compactación resume la anterior y se pierde el hilo.${full} Rotar la reinicia en el mismo lugar con lo pendiente, los trabajadores, las decisiones y dónde buscar. La vieja se guarda y se puede reabrir. Pasa entre turnos, nunca a mitad de uno.`,
  } : {
    question: cardQuestion(slot, 'en'),
    options: { a: `Rotate now: fleet-rotate ${slot}`, b: `Not now: fleet-rotate ${slot} --later` },
    recommend: 'a',
    why: `${slot}'s conversation is ${age} days old, with ${m.compactions} compactions and ${sizeLabel(m.bytes)}; each compaction summarises the last, and the thread gets lost.${full} Rotating restarts it in the same slot, handed the open items, live workers, recent decisions and where to look. The old one is kept and can be reopened. It happens between turns, never mid-turn.`,
  };
  const r = spawnSync(path.join(HERE, '..', 'bin', 'fleet-ledger'), ['-s', sock, '--session', m.id, 'ask'],
    { input: JSON.stringify([card]), encoding: 'utf8', timeout: 15_000, env: { ...process.env, CLAUDE_FLEET_DIR: dir } });
  const said = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n')[0];
  return { ok: r.status === 0, said, why };
}
// The card's question, by which a rotation finds the card it answers (carry, below).
export const cardQuestion = (slot, lang) => (lang === 'es' ? `¿Empezar una conversación nueva para ${slot}?` : `Start ${slot} on a fresh conversation?`);
let L_ = undefined;
function loadLedgerJs() { return L_ === undefined ? null : L_; }
async function ledgerJs() {
  if (L_ !== undefined) return L_;
  try { L_ = await import(path.join(HERE, '..', 'mods', 'ghostfleet', 'hooks', 'ledger.js')); } catch { L_ = null; }
  return L_;
}

export async function check({ dir, sock, slot, id, transcript, nowMs = Date.now(), card = true, run = null }) {
  const cfg = config(dir, sock);
  const m = measure({ dir, sock, slot, id, transcript, nowMs });
  if (!m) return { said: 'no transcript' };
  const why = due(m, cfg.at, nowMs);
  const offerFile = `${keyOf(dir, sock, slot)}.rotate-offer`;
  if (!why.length) {
    // Below the line (or a "not now" still holding): no offer stands.
    if (fs.existsSync(offerFile)) try { fs.rmSync(offerFile); } catch {}
    saveMeasure(dir, sock, slot, m);
    return { said: `below the line (${atLabel(cfg.at)}): ${m.compactions} compactions, ${sizeLabel(m.bytes)}`, m };
  }
  if (cfg.auto) {
    saveMeasure(dir, sock, slot, m);
    const r = (run || ((args) => spawnSync(path.join(HERE, '..', 'bin', 'fleet-rotate'), args,
      { encoding: 'utf8', timeout: 15_000, env: { ...process.env, CLAUDE_FLEET_DIR: dir } })))([slot, '-s', sock, '--why', why.join(', ')]);
    return { said: `auto: ${why.join(', ')} — ${String((r && r.stdout) || '').trim()}`, m, auto: true };
  }
  const offer = { id, sock, slot, why, compactions: m.compactions, bytes: m.bytes, first: m.first, at: nowMs };
  try { writeAtomic(offerFile, JSON.stringify(offer)); } catch {}
  let said = `offered: ${why.join(', ')}`;
  if (!m.offered && card) {
    await ledgerJs();
    const c = offerCard(dir, sock, slot, m, why);
    said += c.ok ? ` — ${c.said}` : ` — no card (${c.said || 'fleet-ledger failed'})`;
    m.offered = { at: nowMs, card: c.ok };
  } else if (!m.offered) m.offered = { at: nowMs, card: false };
  saveMeasure(dir, sock, slot, m);
  return { said, m, offer };
}

export function later({ dir, sock, slot, nowMs = Date.now() }) {
  const cacheFile = `${keyOf(dir, sock, slot)}.rotation.json`;
  const m = readJson(cacheFile);
  try { fs.rmSync(`${keyOf(dir, sock, slot)}.rotate-offer`, { force: true }); } catch {}
  if (!m) return 'nothing offered';
  // `offered` goes too: the next crossing is a new offer, with a card of its own.
  const { offered, ...rest } = m;
  saveMeasure(dir, sock, slot, { ...rest, later: { at: nowMs, compactions: m.compactions, bytes: m.bytes } });
  const at = config(dir, sock).at;
  if (at === 'off') return 'not now (the offer is off for this project)';
  return `not now: asked again past ${Math.ceil(m.compactions + at.compactions * LATER)} compactions or ${sizeLabel(m.bytes + at.mb * LATER * MB)}, or in about ${+(at.days * LATER).toFixed(1)} days`;
}

// ── THE HANDOFF ──────────────────────────────────────────────────────────────
// What the new conversation's first message carries. The fleet's state as the fleet records it,
// not a summary of the old conversation: a summary is the thing rotation exists to stop relying on.
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const ago = (ms, nowMs) => { const d = Math.max(0, nowMs - ms); return d >= DAY ? `${Math.floor(d / DAY)}d` : d >= 3_600_000 ? `${Math.floor(d / 3_600_000)}h` : `${Math.max(1, Math.floor(d / 60_000))}m`; };
const OWED = new Set(['open', 'waiting', 'not-done']);
const MAX_CHARS = 9000;   // Claude Code pastes past this land as an attachment the model may skim

function readRecords(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    // A record is <session id>.json; <sock>.<slot>.convs.json and the like have more dots.
    if (!n.endsWith('.json') || n.startsWith('.') || n.split('.').length !== 2) continue;
    const r = readJson(path.join(dir, n));
    if (r && r.session_id && r.sock) out.push(r);
  }
  return out;
}
function manifestTasks(dir, sock) {
  const out = new Map();
  for (const line of (fileText(path.join(dir, `${sock}.manifest.tsv`)) || '').split('\n')) {
    const f = line.split('\t');
    if (f[1]) out.set(f[1], { branch: f[2] || '', task: f[3] && f[3] !== '-' ? f[3] : '' });
  }
  return out;
}
function knowDecisions(sock, nowMs) {
  if (/^(0|off|no|false)$/i.test(process.env.CLAUDE_FLEET_KNOW || '')) return [];
  const project = String(sock).replace(/^cf-/, '');
  const r = spawnSync(path.join(HERE, '..', 'bin', 'fleet-know'), [project, '--json', '--no-sync'], { encoding: 'utf8', timeout: 8000 });
  if (r.status !== 0) return [];
  try {
    const j = JSON.parse(r.stdout);
    return (Array.isArray(j.decisions) ? j.decisions : []).map(d => ({ t: Number(d.t) || 0, text: d.text || d.what || d.decision || '', who: d.authority || '' }))
      .filter(d => d.text && (!d.t || nowMs - d.t < 30 * DAY));
  } catch { return []; }
}

export async function handoff({ dir, sock, slot, id, transcript, live = [], nowMs = Date.now(), decisions = null, m = null }) {
  const L = await ledgerJs();
  const meas = m || measure({ dir, sock, slot, id, transcript, nowMs }) || { bytes: 0, compactions: 0, first: nowMs };
  const ledger = readJson(path.join(dir, `${id}.ledger`)) || { items: [] };
  const project = String(sock).replace(/^cf-/, '');
  const who = slot === 'master' ? `this project's master (${project})` : `the session ${slot} in ${project}`;
  const lines = [];
  lines.push(`[fleet] ROTATION. You are ${who}, starting a FRESH conversation in the same slot. The last one ran for ${ago(meas.first, nowMs)}, with ${meas.compactions} compactions and ${sizeLabel(meas.bytes)}, and was rotated so the thread starts clean. It is kept, not lost:`);
  lines.push(`  id ${id}`);
  if (transcript) lines.push(`  transcript ${transcript}`);
  lines.push(`  reopen it beside you: fleet-open ${String(id).slice(0, 8)} --as ${slot}-before`);
  lines.push(`Below is the fleet's own record of where things stand — not a summary of that conversation. Check it against the commands named before acting on it.`);

  const owed = (ledger.items || []).filter(i => OWED.has(i.state));
  lines.push('', `OPEN LEDGER ITEMS (${owed.length}; carried into this conversation's ledger — fleet-ledger list):`);
  if (!owed.length) lines.push('  none');
  for (const i of owed.slice(0, 25)) {
    const tag = i.source === 'question' ? 'question for the owner' : i.source === 'user' ? "the owner's" : i.source === 'promise' ? 'your promise' : 'from the fleet';
    lines.push(`  ${i.id}  ${clip(i.text, 160)}  — ${i.state}, ${tag}, ${ago(Number(i.at) || nowMs, nowMs)}`);
  }
  if (owed.length > 25) lines.push(`  …and ${owed.length - 25} more (fleet-ledger list)`);

  const tasks = manifestTasks(dir, sock);
  const recs = readRecords(dir).filter(r => r.sock === sock && r.slot && r.slot !== slot && !r.nested_under);
  const bySlot = new Map();
  for (const r of recs) { const p = bySlot.get(r.slot); if (!p || (Number(r.ts) || 0) > (Number(p.ts) || 0)) bySlot.set(r.slot, r); }
  const names = live.length ? live : [...bySlot.keys()];
  const workers = names.filter(n => n && n !== slot && !n.startsWith('_')).sort();
  lines.push('', `LIVE WORKERS (${workers.length} — fleet-worktrees, fleet-inbox):`);
  if (!workers.length) lines.push('  none');
  for (const w of workers.slice(0, 30)) {
    const r = bySlot.get(w) || {};
    const t = tasks.get(w) || {};
    const branch = r.branch || t.branch || '';
    lines.push(`  ${w}${r.status ? `  ${r.status}` : ''}${branch ? `  ${branch}` : ''}${t.task ? `  "${clip(t.task, 140)}"` : ''}`);
  }

  const owner = L && typeof L.ownerAnswers === 'function' ? L.ownerAnswers(ledger) : [];
  const known = decisions || knowDecisions(sock, nowMs);
  const decs = [
    ...owner.map(a => ({ t: a.t, text: `${clip(a.question, 90)} → "${clip(a.answer, 120)}"`, who: 'owner' })),
    ...known.map(d => ({ t: d.t, text: clip(d.text, 200), who: d.who })),
  ].sort((a, b) => (b.t || 0) - (a.t || 0)).slice(0, 12);
  lines.push('', `RECENT DECISIONS (newest first — fleet-know ${project} has every one, with who said it):`);
  if (!decs.length) lines.push('  none recorded');
  for (const d of decs) lines.push(`  ${d.t ? new Date(d.t).toISOString().slice(0, 10) : '          '}  ${d.who ? `${d.who}: ` : ''}${d.text}`);

  const since = new Date(meas.first || nowMs).toISOString().slice(0, 10);
  lines.push('', 'WHERE TO LOOK:',
    `  fleet-know ${project}                       what it is, where it stands, what is open, decisions`,
    `  fleet-know history ${project} --since ${since}   what happened while the old conversation ran`,
    `  fleet-know find <words>                     the raw events, when the summary is not enough`,
    '  fleet-worktrees · fleet-inbox · fleet-ledger list',
    '', 'Read what you need, then carry on. Ask the owner only what none of these answer.');
  let text = lines.join('\n');
  if (text.length > MAX_CHARS) text = `${text.slice(0, MAX_CHARS - 40)}\n…(cut; the commands above have the rest)`;
  return text;
}

// ── AFTER: the ledger and the resume target follow the new conversation ──────
// `copied`: the new conversation is a copy that goes on with the old one's work (follow, below),
// so its card about rotating is still a question, and adoptLedger's rule for a copy applies.
const BUSY = 'the new ledger kept changing; nothing carried';
export async function carry({ dir, from, to, slot = 'master', nowMs = Date.now(), tries = 5, copied = false }) {
  const L = await ledgerJs();
  if (!L) return { said: 'no ledger module' };
  const oldF = path.join(dir, `${from}.ledger`);
  const newF = path.join(dir, `${to}.ledger`);
  for (let k = 0; k < tries; k++) {
    const oldT = fileText(oldF);
    if (!oldT) return { said: 'no old ledger' };
    const newT = fileText(newF);
    let old, here;
    try { old = JSON.parse(oldT); here = newT ? JSON.parse(newT) : L.emptyLedger(); } catch { return { said: 'unreadable ledger' }; }
    // The offer's own card is answered by the rotation itself: carried, it would ask the new
    // conversation whether to do what has just been done.
    const asks = new Set(['es', 'en'].map(l => cardQuestion(slot, l)));
    if (!copied) old = { ...old, items: old.items.map(i => (i.source === 'question' && OWED.has(i.state) && asks.has(String(i.text).trim())
      ? { ...i, state: 'done', closedAt: nowMs, closedBy: 'fleet', reason: `rotated to ${to}` } : i)) };
    const how = copied ? ['copied', 'a copy'] : ['rotated', 'a rotation'];
    const r = L.adoptLedger(here, old, { from: `${how[0]} from ${from}`, to: `${to} (${how[1]})`, nowMs, copied });
    if (!r) {
      if (JSON.stringify(old) !== oldT) writeAtomic(oldF, JSON.stringify(old));
      return { said: 'nothing owed' };
    }
    // Compare-and-swap, as fleet-ledger writes: the new session's mod may write its own ledger
    // at any moment, and a write that lost that race would drop what it wrote.
    if (r.here) {
      if (fileText(newF) !== newT) continue;
      writeAtomic(newF, JSON.stringify(L.scrubLedger ? L.scrubLedger(r.here) : r.here));
    }
    writeAtomic(oldF, JSON.stringify(L.scrubLedger ? L.scrubLedger(r.old) : r.old));
    return { said: `carried ${r.added} item(s)${r.left ? `; ${r.left} stay in ${from}.ledger, this one is full of open items` : ''}`, added: r.added };
  }
  return { said: BUSY };
}

// Point what the slot resumes at conversation `to`. Each of the three only when `moves` says the
// id it names now is the one being left; .last is written even when there is none (a rotation).
function retarget(k, { to, transcript, cwd, agent, sock, slot, nowMs }, moves) {
  const said = [];
  const ts = Math.floor(nowMs / 1000);
  // .last: what lib/slot-claim.mjs pick resumes when no record names the slot. Rewritten now, not
  // at the new conversation's exit: a crash never reaches SessionEnd, and the old conversation's
  // own SessionEnd (from the kill, or from the copy) wrote ITS id here a moment ago.
  if (moves.last) { writeAtomic(`${k}.last`, JSON.stringify({ id: to, ts, agent, sock, slot, cwd, transcript: transcript || '' })); said.push('last'); }
  // .owner: a deliberate placement wins over everything in pick. One that named the old
  // conversation would put it straight back; one that names something else is left alone.
  if (moves.owner) { writeAtomic(`${k}.owner`, `${to}\t${ts}\n`); said.push('owner'); }
  // .convs.json: agent-switch's per-agent map. Switching away and back must come back to THIS one.
  const convs = moves.convs && readJson(`${k}.convs.json`);
  if (convs && convs[agent]) { convs[agent] = { ...convs[agent], id: to, ts, ...(transcript ? { file: transcript } : {}) }; writeAtomic(`${k}.convs.json`, JSON.stringify(convs)); said.push('convs'); }
  return said;
}
const ownerOf = (k) => (fileText(`${k}.owner`) || '').split(/[\t\n]/)[0].trim();

// ── THE RESUME TARGET FOLLOWS A CONVERSATION THAT CHANGED ID IN PLACE ────────
// A copy (above) made inside a running session gives the slot a new conversation without a
// relaunch. Claude ends the old id first, so SessionEnd files the OLD one as what the slot ended
// on, and nothing moved it: a crash then resumed the conversation the slot had left, without
// anything said since. bin/fleet-hibernate calls this where it corrects the record, and
// only with an id it read from the note of the process running in the slot now.
//   .last and claude's entry in .convs.json name the live conversation, whatever made it live.
//   The open items and a placement (.owner) come along ONLY for a copy of the conversation being
// left (copiedFrom), made in THIS process in THIS slot, that nobody else has. A copy opened in
// another slot leaves the original where it is, with what it owes.
export async function follow({ dir, sock, slot, to, transcript, cwd = '', pid = '', nowMs = Date.now(), cfgs = cfgDirs() }) {
  const k = keyOf(dir, sock, slot);
  const last = lastOf(dir, sock, slot);
  const conv = readJson(`${k}.convs.json`)?.claude;
  const moves = { last: Boolean(last) && (last.agent || 'claude') === 'claude' && last.id !== to, convs: Boolean(conv?.id) && conv.id !== to };
  if (!moves.last && !moves.convs) return '';
  const from = moves.last ? String(last.id) : String(conv.id);
  let carried = '';
  if (pid && UUID.test(from) && copiedFrom(transcript, from) && madeHere(pid, from, moves.last ? last : null) && !heldElsewhere({ dir, sock, slot, id: from, pid, cfgs })) {
    carried = (await carry({ dir, from, to, slot, nowMs, copied: true })).said;
    // Asked again at the next turn, which .last still naming the old one is what makes happen.
    if (carried === BUSY) return carried;
    moves.owner = ownerOf(k) === from;
  }
  const said = `${sock}/${slot}: its process is in ${to}, not ${from}: ${retarget(k, { to, transcript, cwd, agent: 'claude', sock, slot, nowMs }, moves).join(', ')} moved${carried ? `; it is a copy made there: ${carried}` : ''}`;
  try { fs.appendFileSync(path.join(dir, 'slot-claim.log'), `${new Date(nowMs).toISOString().replace(/\.\d+Z$/, 'Z')} ${said}\n`); } catch {}
  return said;
}
// Did process `pid` itself run `id` before it ran the copy? It was started on it (its command
// line resumes `id`, and does not fork it on the way), or the slot's `id` ended after it began.
function madeHere(pid, id, last) {
  const cmd = String(spawnSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 }).stdout || '');
  if (cmd.includes(id) && !cmd.includes('--fork-session')) return true;
  const began = Date.parse(`${lstartOf(pid)} UTC`) / 1000;
  return Boolean(last) && began > 0 && Number(last.ts) >= began;
}
const heldElsewhere = ({ dir, sock, slot, id, pid, cfgs }) =>
  readRecords(dir).some(r => String(r.session_id) === id && (r.sock !== sock || r.slot !== slot))
  || liveNotes(cfgs).some(n => n.id === id && n.pid !== String(pid));

export function done({ dir, sock, slot, from, to, transcript, cwd = '', agent = 'claude', nowMs = Date.now() }) {
  const k = keyOf(dir, sock, slot);
  const said = retarget(k, { to, transcript, cwd, agent, sock, slot, nowMs }, { last: true, owner: Boolean(from) && ownerOf(k) === from, convs: true });
  fs.appendFileSync(`${k}.rotations`, `${JSON.stringify({ at: nowMs, from, to, transcript: transcript || '' })}\n`);
  for (const f of [`${k}.rotate-offer`, `${k}.rotation.json`]) try { fs.rmSync(f, { force: true }); } catch {}
  return `resume target moved to ${to} (${said.join(', ')})`;
}

// ── CLI ──────────────────────────────────────────────────────────────────────
function args(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) a[k] = true; else { a[k] = v; i++; } }
  }
  return a;
}
if (isMain(import.meta.url)) {
  const [verb, ...rest] = process.argv.slice(2);
  const a = args(rest);
  const now = Number(process.env.CLAUDE_FLEET_NOW_MS) || Date.now();
  const need = (...ks) => { for (const k of ks) if (!a[k] || a[k] === true) { process.stderr.write(`rotate: ${verb} needs --${k}\n`); process.exit(2); } };
  const safe = (s) => /^[A-Za-z0-9._~+-]+$/.test(String(s)) && !String(s).startsWith('.');
  if (a.sock && !safe(a.sock) || a.slot && !safe(a.slot)) { process.stderr.write('rotate: bad socket or session name\n'); process.exit(2); }
  switch (verb) {
    case 'check': {
      need('dir', 'sock', 'slot', 'id', 'transcript');
      const r = await check({ dir: a.dir, sock: a.sock, slot: a.slot, id: a.id, transcript: a.transcript, nowMs: now, card: a['no-card'] !== true });
      process.stdout.write(`${r.said}\n`);
      break;
    }
    case 'measure': {
      need('dir', 'sock', 'slot', 'id', 'transcript');
      const cfg = config(a.dir, a.sock);
      const m = measure({ dir: a.dir, sock: a.sock, slot: a.slot, id: a.id, transcript: a.transcript, nowMs: now });
      if (!m) { process.stdout.write('no transcript\n'); process.exit(1); }
      saveMeasure(a.dir, a.sock, a.slot, m);
      const why = due(m, cfg.at, now);
      process.stdout.write(`${m.compactions} compactions, ${sizeLabel(m.bytes)}, ${ago(m.first, now)} old — line ${atLabel(cfg.at)}${cfg.auto ? ', auto' : ''}: ${why.length ? `due (${why.join(', ')})` : 'not due'}\n`);
      break;
    }
    case 'handoff': {
      need('dir', 'sock', 'slot', 'id');
      const live = typeof a.live === 'string' ? a.live.split(',').filter(Boolean) : [];
      process.stdout.write(await handoff({ dir: a.dir, sock: a.sock, slot: a.slot, id: a.id, transcript: a.transcript === true ? '' : a.transcript || '', live, nowMs: now }));
      break;
    }
    case 'carry': {
      need('dir', 'from', 'to');
      process.stdout.write(`${(await carry({ dir: a.dir, from: a.from, to: a.to, slot: typeof a.slot === 'string' ? a.slot : 'master', nowMs: now, copied: a.copied === true })).said}\n`);
      break;
    }
    case 'done': {
      need('dir', 'sock', 'slot', 'from', 'to');
      process.stdout.write(`${done({ dir: a.dir, sock: a.sock, slot: a.slot, from: a.from, to: a.to, transcript: a.transcript === true ? '' : a.transcript || '', cwd: a.cwd === true ? '' : a.cwd || '', nowMs: now })}\n`);
      break;
    }
    case 'follow': {
      need('dir', 'sock', 'slot', 'to', 'transcript');
      const said = await follow({ dir: a.dir, sock: a.sock, slot: a.slot, to: a.to, transcript: a.transcript, cwd: typeof a.cwd === 'string' ? a.cwd : '', pid: typeof a.pid === 'string' ? a.pid : '', nowMs: now });
      if (said) process.stdout.write(`${said}\n`);
      break;
    }
    case 'later': {
      need('dir', 'sock', 'slot');
      process.stdout.write(`${later({ dir: a.dir, sock: a.sock, slot: a.slot, nowMs: now })}\n`);
      break;
    }
    case 'config': {
      need('dir', 'sock');
      const c = config(a.dir, a.sock);
      process.stdout.write(`${atLabel(c.at)} (${c.from})\t${c.auto ? 'auto' : 'offer'}\n`);
      break;
    }
    default:
      process.stderr.write('usage: rotate.mjs check|measure|handoff|carry|done|follow|later|config …  (see the header)\n');
      process.exit(2);
  }
}
